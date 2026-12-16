import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { DEMO_USER, SESSION_COOKIE_NAME, hashPassword, verifyPassword } from './auth.mjs';
import { createMySqlAdapter, ensureMySqlSchema } from './db.mjs';
import { getDbConfig, loadEnv } from './env.mjs';
import { createAppServer } from './server.mjs';

function extractCookiePair(setCookieHeader) {
  assert.ok(setCookieHeader, 'expected Set-Cookie header');
  const firstSegment = setCookieHeader.split(';')[0];
  assert.ok(firstSegment.startsWith(`${SESSION_COOKIE_NAME}=`));
  return firstSegment;
}

function createFakeMySqlPool() {
  const users = new Map();
  const sessions = new Map();
  const loginEvents = [];
  const ddlQueries = [];

  return {
    ddlQueries,
    async query(sql, params = []) {
      const normalized = sql.trim().replace(/\s+/g, ' ');
      if (normalized.startsWith('CREATE TABLE')) {
        ddlQueries.push(normalized);
        return [[], []];
      }
      if (normalized === 'SELECT 1') {
        return [[{ 1: 1 }], []];
      }
      if (normalized.startsWith('SELECT id, email, success, reason, ip_address, user_agent, created_at FROM login_events')) {
        const [userId, limit] = params;
        const rows = loginEvents
          .filter((event) => event.user_id === userId)
          .sort((a, b) => b.created_at.getTime() - a.created_at.getTime())
          .slice(0, Number(limit));
        return [rows, []];
      }
      throw new Error(`Unexpected query: ${normalized}`);
    },
    async execute(sql, params = []) {
      const normalized = sql.trim().replace(/\s+/g, ' ');

      if (normalized.startsWith('SELECT id, name, email, password_hash, created_at, updated_at, last_login_at FROM users')) {
        const email = String(params[0]).toLowerCase();
        const found = [...users.values()].find((user) => user.email.toLowerCase() === email);
        return [found ? [found] : [], []];
      }

      if (normalized.startsWith('INSERT INTO users')) {
        const [id, name, email, password_hash, created_at, updated_at, last_login_at] = params;
        const duplicate = [...users.values()].find((user) => user.email.toLowerCase() === String(email).toLowerCase());
        if (duplicate) {
          const error = new Error(`Duplicate entry '${email}' for key 'uq_users_email'`);
          error.code = 'ER_DUP_ENTRY';
          error.errno = 1062;
          throw error;
        }
        users.set(id, { id, name, email, password_hash, created_at, updated_at, last_login_at });
        return [{ affectedRows: 1 }, []];
      }

      if (normalized.startsWith('UPDATE users SET last_login_at = ?, updated_at = ?')) {
        const [last_login_at, updated_at, id] = params;
        const user = users.get(id);
        if (user) {
          user.last_login_at = last_login_at;
          user.updated_at = updated_at;
        }
        return [{ affectedRows: user ? 1 : 0 }, []];
      }

      if (normalized.startsWith('INSERT INTO sessions')) {
        const [id, user_id, token_hash, user_agent, ip_address, created_at, last_seen_at, expires_at] = params;
        sessions.set(id, {
          id,
          user_id,
          token_hash,
          user_agent,
          ip_address,
          created_at,
          last_seen_at,
          expires_at,
          revoked_at: null,
        });
        return [{ affectedRows: 1 }, []];
      }

      if (normalized.startsWith('SELECT s.id AS session_id')) {
        const [token_hash, nowDate] = params;
        const nowMs = nowDate.getTime();
        const match = [...sessions.values()].find(
          (session) =>
            session.token_hash === token_hash &&
            session.revoked_at === null &&
            session.expires_at.getTime() > nowMs,
        );
        if (!match) return [[], []];
        const user = users.get(match.user_id);
        if (!user) return [[], []];
        return [[{
          session_id: match.id,
          expires_at: match.expires_at,
          id: user.id,
          name: user.name,
          email: user.email,
          created_at: user.created_at,
          last_login_at: user.last_login_at,
        }], []];
      }

      if (normalized.startsWith('UPDATE sessions SET last_seen_at = ?')) {
        const [last_seen_at, sessionId] = params;
        const session = sessions.get(sessionId);
        if (session) session.last_seen_at = last_seen_at;
        return [{ affectedRows: session ? 1 : 0 }, []];
      }

      if (normalized.startsWith('UPDATE sessions SET revoked_at = ?')) {
        const [revoked_at, token_hash] = params;
        let affectedRows = 0;
        for (const session of sessions.values()) {
          if (session.token_hash === token_hash && session.revoked_at === null) {
            session.revoked_at = revoked_at;
            affectedRows += 1;
          }
        }
        return [{ affectedRows }, []];
      }

      if (normalized.startsWith('DELETE FROM sessions WHERE expires_at <= ?')) {
        const [nowDate] = params;
        const nowMs = nowDate.getTime();
        let affectedRows = 0;
        for (const [id, session] of sessions.entries()) {
          if (session.expires_at.getTime() <= nowMs) {
            sessions.delete(id);
            affectedRows += 1;
          }
        }
        return [{ affectedRows }, []];
      }

      if (normalized.startsWith('INSERT INTO login_events')) {
        const [id, user_id, email, success, reason, ip_address, user_agent, created_at] = params;
        loginEvents.push({ id, user_id, email, success, reason, ip_address, user_agent, created_at });
        return [{ affectedRows: 1 }, []];
      }

      throw new Error(`Unexpected execute: ${normalized}`);
    },
    async end() {},
  };
}

async function startTestServer(options = {}) {
  const pool = options.pool || createFakeMySqlPool();
  await ensureMySqlSchema(pool);
  const database = createMySqlAdapter(pool, {
    host: '127.0.0.1',
    port: 3306,
    database: 'infracode',
    user: 'infracode_app',
  });
  const { server, auth } = await createAppServer({ ...options, database });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  return {
    baseUrl,
    pool,
    database,
    auth,
    async close() {
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

describe('auth backend & MySQL adapter persistence', () => {
  it('loads MySQL credentials from .env without overriding existing env vars', () => {
    const dir = mkdtempSync(join(tmpdir(), 'infracode-env-test-'));
    const envPath = join(dir, '.env');
    const savedKeys = ['DB_HOST', 'DB_PORT', 'DB_NAME', 'DB_USER', 'DB_PASSWORD'];
    const backup = Object.fromEntries(savedKeys.map((key) => [key, process.env[key]]));

    try {
      for (const key of savedKeys) delete process.env[key];
      process.env.DB_HOST = '10.0.0.5';

      writeFileSync(
        envPath,
        [
          '# Comentario',
          'DB_HOST=127.0.0.1',
          'DB_PORT=3307',
          'DB_NAME=infracode_custom',
          'DB_USER=workbench_user',
          'DB_PASSWORD="Senha#Segura"',
        ].join('\n'),
      );

      loadEnv(envPath);
      const config = getDbConfig();
      assert.equal(config.host, '10.0.0.5');
      assert.equal(config.port, 3307);
      assert.equal(config.database, 'infracode_custom');
      assert.equal(config.user, 'workbench_user');
      assert.equal(config.password, 'Senha#Segura');
    } finally {
      for (const key of savedKeys) {
        if (backup[key] === undefined) delete process.env[key];
        else process.env[key] = backup[key];
      }
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('hashes and verifies passwords with unique random salts', async () => {
    const hash1 = await hashPassword('segredo-123');
    const hash2 = await hashPassword('segredo-123');

    assert.notEqual(hash1, hash2);
    assert.ok(hash1.startsWith('scrypt$'));
    assert.equal(await verifyPassword('segredo-123', hash1), true);
    assert.equal(await verifyPassword('errada', hash1), false);
  });

  it('creates MySQL tables, authenticates demo user, persists session across server restarts, and records login history', async () => {
    const sharedPool = createFakeMySqlPool();
    const instance1 = await startTestServer({ pool: sharedPool });
    let sessionCookie = '';

    try {
      assert.equal(sharedPool.ddlQueries.length, 3);
      assert.match(sharedPool.ddlQueries[0], /CREATE TABLE IF NOT EXISTS users/);
      assert.match(sharedPool.ddlQueries[1], /CREATE TABLE IF NOT EXISTS sessions/);
      assert.match(sharedPool.ddlQueries[2], /CREATE TABLE IF NOT EXISTS login_events/);

      const health = await fetch(`${instance1.baseUrl}/api/health`);
      assert.equal(health.status, 200);
      assert.deepEqual(await health.json(), { ok: true, database: 'mysql' });

      const unauth = await fetch(`${instance1.baseUrl}/api/auth/me`);
      assert.equal(unauth.status, 401);

      const badLogin = await fetch(`${instance1.baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: DEMO_USER.email, password: 'wrong-password' }),
      });
      assert.equal(badLogin.status, 401);

      const goodLogin = await fetch(`${instance1.baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: DEMO_USER.email, password: DEMO_USER.password, remember: true }),
      });
      assert.equal(goodLogin.status, 200);
      const setCookie = goodLogin.headers.get('set-cookie');
      assert.match(setCookie, /HttpOnly/i);
      assert.match(setCookie, /SameSite=Lax/i);
      assert.match(setCookie, /Max-Age=\d+/i);
      sessionCookie = extractCookiePair(setCookie);

      const loginBody = await goodLogin.json();
      assert.equal(loginBody.authenticated, true);
      assert.equal(loginBody.user.email, DEMO_USER.email);
      assert.ok(typeof loginBody.user.lastLoginAt === 'number');
    } finally {
      await instance1.close();
    }

    // Restart server backed by the same MySQL pool state
    const instance2 = await startTestServer({ pool: sharedPool });
    try {
      const me = await fetch(`${instance2.baseUrl}/api/auth/me`, {
        headers: { Cookie: sessionCookie },
      });
      assert.equal(me.status, 200);
      const meBody = await me.json();
      assert.equal(meBody.authenticated, true);
      assert.equal(meBody.user.email, DEMO_USER.email);

      const history = await fetch(`${instance2.baseUrl}/api/auth/history`, {
        headers: { Cookie: sessionCookie },
      });
      assert.equal(history.status, 200);
      const historyBody = await history.json();
      assert.equal(historyBody.events.length, 2);
      assert.equal(historyBody.events[0].success, true);
      assert.equal(historyBody.events[1].success, false);

      const logout = await fetch(`${instance2.baseUrl}/api/auth/logout`, {
        method: 'POST',
        headers: { Cookie: sessionCookie },
      });
      assert.equal(logout.status, 200);
      assert.match(logout.headers.get('set-cookie') || '', /Max-Age=0/i);

      const afterLogout = await fetch(`${instance2.baseUrl}/api/auth/me`, {
        headers: { Cookie: sessionCookie },
      });
      assert.equal(afterLogout.status, 401);
    } finally {
      await instance2.close();
    }
  });

  it('registers a new user, rejects duplicates with 409, and authenticates after restart', async () => {
    const sharedPool = createFakeMySqlPool();
    const instance1 = await startTestServer({ pool: sharedPool, seedDemo: false });
    try {
      const invalid = await fetch(`${instance1.baseUrl}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Ana', email: 'ana@empresa.com', password: '123' }),
      });
      assert.equal(invalid.status, 400);

      const created = await fetch(`${instance1.baseUrl}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Ana Silva', email: 'ANA@Empresa.com', password: 'senha-segura' }),
      });
      assert.equal(created.status, 201);
      const createdBody = await created.json();
      assert.equal(createdBody.user.name, 'Ana Silva');
      assert.equal(createdBody.user.email, 'ana@empresa.com');

      const duplicate = await fetch(`${instance1.baseUrl}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Outra Ana', email: 'ana@empresa.com', password: 'outra-senha' }),
      });
      assert.equal(duplicate.status, 409);
    } finally {
      await instance1.close();
    }

    const instance2 = await startTestServer({ pool: sharedPool, seedDemo: false });
    try {
      const login = await fetch(`${instance2.baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'ana@empresa.com', password: 'senha-segura', remember: false }),
      });
      assert.equal(login.status, 200);
      assert.doesNotMatch(login.headers.get('set-cookie') || '', /Max-Age=/i);
      const loginBody = await login.json();
      assert.equal(loginBody.user.name, 'Ana Silva');
    } finally {
      await instance2.close();
    }
  });

  it('rejects expired sessions and serves static frontend files', async () => {
    const instance = await startTestServer({
      sessionTtlMs: 25,
      rememberSessionTtlMs: 25,
    });

    try {
      const home = await fetch(`${instance.baseUrl}/`);
      assert.equal(home.status, 200);
      assert.match(home.headers.get('content-type') || '', /text\/html/i);

      const login = await fetch(`${instance.baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: DEMO_USER.email, password: DEMO_USER.password }),
      });
      assert.equal(login.status, 200);
      const cookie = extractCookiePair(login.headers.get('set-cookie'));

      await new Promise((resolve) => setTimeout(resolve, 60));

      const expired = await fetch(`${instance.baseUrl}/api/auth/me`, {
        headers: { Cookie: cookie },
      });
      assert.equal(expired.status, 401);
    } finally {
      await instance.close();
    }
  });
});
