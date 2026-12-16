import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  AuthError,
  SESSION_COOKIE_NAME,
  createAuthService,
  parseCookies,
  serializeClearSessionCookie,
  serializeSessionCookie,
} from './auth.mjs';
import { createDatabase } from './db.mjs';
import { getDbConfig, loadEnv } from './env.mjs';

const staticFiles = new Map([
  ['/', ['../front/index.html', 'text/html; charset=utf-8']],
  ['/index.html', ['../front/index.html', 'text/html; charset=utf-8']],
  ['/styles.css', ['../front/styles.css', 'text/css; charset=utf-8']],
  ['/app.js', ['../front/app.js', 'text/javascript; charset=utf-8']],
]);

const MAX_JSON_BODY_BYTES = 16 * 1024;

function isSecureRequest(request) {
  return Boolean(request.socket?.encrypted || request.headers['x-forwarded-proto'] === 'https');
}

function getClientIp(request) {
  const forwarded = request.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) {
    return forwarded.split(',')[0].trim();
  }
  return request.socket?.remoteAddress || null;
}

function sendJson(response, status, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders,
  });
  response.end(body);
}

async function readJsonBody(request) {
  let totalBytes = 0;
  const chunks = [];

  for await (const chunk of request) {
    totalBytes += chunk.length;
    if (totalBytes > MAX_JSON_BODY_BYTES) {
      throw new AuthError(413, 'Corpo da requisição excede o limite permitido.');
    }
    chunks.push(chunk);
  }

  if (chunks.length === 0) return {};

  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new AuthError(400, 'JSON inválido.');
    }
    return parsed;
  } catch (error) {
    if (error instanceof AuthError) throw error;
    throw new AuthError(400, 'JSON inválido.');
  }
}

export async function createAppServer({
  database: providedDatabase,
  dbConfig,
  seedDemo = true,
  sessionTtlMs,
  rememberSessionTtlMs,
} = {}) {
  loadEnv();
  const ownsDatabase = !providedDatabase;
  const database = providedDatabase || (await createDatabase(dbConfig));
  const auth = createAuthService(database, { sessionTtlMs, rememberSessionTtlMs });

  try {
    if (seedDemo) {
      await auth.ensureDemoUser();
    }
  } catch (error) {
    if (ownsDatabase) {
      await database.close().catch(() => {});
    }
    throw error;
  }

  const server = createServer(async (request, response) => {
    const method = request.method || 'GET';
    const url = new URL(request.url || '/', 'http://127.0.0.1');
    const path = url.pathname;
    const secure = isSecureRequest(request);
    const cookies = parseCookies(request.headers.cookie);
    const sessionToken = cookies.get(SESSION_COOKIE_NAME) || '';

    try {
      if (path === '/api/health') {
        if (method !== 'GET') {
          sendJson(response, 405, { error: 'Método não permitido.' }, { Allow: 'GET' });
          return;
        }
        await database.ping();
        sendJson(response, 200, { ok: true, database: database.dialect || 'mysql' });
        return;
      }

      if (path === '/api/auth/register') {
        if (method !== 'POST') {
          sendJson(response, 405, { error: 'Método não permitido.' }, { Allow: 'POST' });
          return;
        }
        const body = await readJsonBody(request);
        const result = await auth.register({
          name: body.name,
          email: body.email,
          password: body.password,
          remember: body.remember !== false,
          ipAddress: getClientIp(request),
          userAgent: request.headers['user-agent'] || null,
        });
        sendJson(
          response,
          201,
          { authenticated: true, user: result.user },
          {
            'Set-Cookie': serializeSessionCookie(result.sessionToken, result.maxAgeSeconds, {
              secure,
              persistent: result.persistent,
            }),
          },
        );
        return;
      }

      if (path === '/api/auth/login') {
        if (method !== 'POST') {
          sendJson(response, 405, { error: 'Método não permitido.' }, { Allow: 'POST' });
          return;
        }
        const body = await readJsonBody(request);
        const result = await auth.login({
          email: body.email,
          password: body.password,
          remember: body.remember !== false,
          ipAddress: getClientIp(request),
          userAgent: request.headers['user-agent'] || null,
        });
        sendJson(
          response,
          200,
          { authenticated: true, user: result.user },
          {
            'Set-Cookie': serializeSessionCookie(result.sessionToken, result.maxAgeSeconds, {
              secure,
              persistent: result.persistent,
            }),
          },
        );
        return;
      }

      if (path === '/api/auth/me' || path === '/api/auth/session') {
        if (method !== 'GET') {
          sendJson(response, 405, { error: 'Método não permitido.' }, { Allow: 'GET' });
          return;
        }
        const session = await auth.getSession(sessionToken);
        if (!session) {
          const headers = sessionToken ? { 'Set-Cookie': serializeClearSessionCookie({ secure }) } : {};
          sendJson(response, 401, { authenticated: false, error: 'Sessão inválida ou expirada.' }, headers);
          return;
        }
        sendJson(response, 200, { authenticated: true, user: session.user, expiresAt: session.expiresAt });
        return;
      }

      if (path === '/api/auth/logout') {
        if (method !== 'POST') {
          sendJson(response, 405, { error: 'Método não permitido.' }, { Allow: 'POST' });
          return;
        }
        await auth.logout(sessionToken);
        sendJson(
          response,
          200,
          { ok: true },
          { 'Set-Cookie': serializeClearSessionCookie({ secure }) },
        );
        return;
      }

      if (path === '/api/auth/history') {
        if (method !== 'GET') {
          sendJson(response, 405, { error: 'Método não permitido.' }, { Allow: 'GET' });
          return;
        }
        const session = await auth.getSession(sessionToken);
        if (!session) {
          sendJson(response, 401, { authenticated: false, error: 'Autenticação necessária.' });
          return;
        }
        const limit = url.searchParams.get('limit');
        const events = await auth.listLoginEvents(session.user.id, limit);
        sendJson(response, 200, { events });
        return;
      }

      if (path.startsWith('/api/')) {
        sendJson(response, 404, { error: 'Rota não encontrada.' });
        return;
      }

      if (method !== 'GET' && method !== 'HEAD') {
        response.writeHead(405, { Allow: 'GET, HEAD' }).end();
        return;
      }

      const file = staticFiles.get(path);
      if (!file) {
        response.writeHead(404).end();
        return;
      }

      const content = await readFile(new URL(file[0], import.meta.url));
      response.writeHead(200, {
        'Content-Type': file[1],
        'X-Content-Type-Options': 'nosniff',
      });
      response.end(method === 'HEAD' ? undefined : content);
    } catch (error) {
      if (error instanceof AuthError) {
        sendJson(response, error.status, { error: error.message });
        return;
      }
      console.error('Erro inesperado no servidor:', error);
      sendJson(response, 500, { error: 'Erro interno do servidor.' });
    }
  });

  if (ownsDatabase) {
    server.on('close', () => {
      database.close().catch(() => {});
    });
  }

  return { server, database, auth };
}

function formatDatabaseStartupError(error, dbConfig) {
  const target = `${dbConfig.user || '(sem usuário)'}@${dbConfig.host}:${dbConfig.port}/${dbConfig.database}`;
  if (error?.code === 'ECONNREFUSED') {
    return `Não foi possível conectar ao MySQL em ${target}. Verifique se o servidor MySQL está em execução.`;
  }
  if (error?.code === 'ER_ACCESS_DENIED_ERROR') {
    return `Acesso negado ao MySQL para ${target}. Confira DB_USER e DB_PASSWORD no arquivo .env (ou execute database/schema.sql no MySQL Workbench).`;
  }
  if (error?.code === 'ER_BAD_DB_ERROR') {
    return `Banco "${dbConfig.database}" não encontrado em ${target}. Execute database/schema.sql no MySQL Workbench.`;
  }
  return `Falha ao inicializar conexão MySQL (${target}): ${error?.message || error}`;
}

export async function startServer({
  port,
  host,
  dbConfig,
} = {}) {
  loadEnv();
  const resolvedPort = Number(port ?? process.env.PORT ?? 5173);
  const resolvedHost = host ?? process.env.HOST ?? '127.0.0.1';
  const resolvedDbConfig = getDbConfig(dbConfig);

  let created;
  try {
    created = await createAppServer({ dbConfig: resolvedDbConfig });
  } catch (error) {
    throw new Error(formatDatabaseStartupError(error, resolvedDbConfig), { cause: error });
  }

  const { server, database, auth } = created;
  await new Promise((resolveListen) => server.listen(resolvedPort, resolvedHost, resolveListen));
  const address = server.address();
  const listeningPort = typeof address === 'object' && address ? address.port : resolvedPort;
  console.log(
    `InfraCode disponível em http://${resolvedHost}:${listeningPort} (MySQL: ${resolvedDbConfig.user}@${resolvedDbConfig.host}:${resolvedDbConfig.port}/${resolvedDbConfig.database})`,
  );
  return { server, database, auth, port: listeningPort, host: resolvedHost };
}

const currentFilePath = resolve(fileURLToPath(import.meta.url));
const invokedFilePath = process.argv[1] ? resolve(process.argv[1]) : '';
const isDirectExecution = Boolean(invokedFilePath) && (
  process.platform === 'win32'
    ? currentFilePath.toLowerCase() === invokedFilePath.toLowerCase()
    : currentFilePath === invokedFilePath
);
if (isDirectExecution) {
  startServer().catch((error) => {
    console.error(error.message || error);
    process.exit(1);
  });
}
