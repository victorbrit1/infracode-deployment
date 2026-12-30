import { createServer, request as httpRequest } from 'node:http';
import { readFile } from 'node:fs/promises';

const files = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/index.html', ['index.html', 'text/html; charset=utf-8']],
  ['/styles.css', ['styles.css', 'text/css; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/favicon.svg', ['favicon.svg', 'image/svg+xml']],
]);

const port = Number(process.env.FRONT_PORT || 5173);
const host = process.env.FRONT_HOST || '127.0.0.1';
const apiUrl = new URL(process.env.API_URL || 'http://127.0.0.1:3000');

function proxyToApi(request, response) {
  const upstream = httpRequest(
    {
      hostname: apiUrl.hostname,
      port: apiUrl.port || 80,
      path: request.url,
      method: request.method,
      headers: {
        ...request.headers,
        host: apiUrl.host,
      },
    },
    (upstreamResponse) => {
      response.writeHead(upstreamResponse.statusCode || 502, upstreamResponse.headers);
      upstreamResponse.pipe(response);
    },
  );

  upstream.on('error', () => {
    response.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
    response.end(JSON.stringify({ error: 'Backend indisponível. Inicie a API com npm run dev.' }));
  });

  request.pipe(upstream);
}

createServer(async (request, response) => {
  const path = request.url?.split('?')[0] || '/';

  if (path.startsWith('/api/') || path === '/health') {
    proxyToApi(request, response);
    return;
  }

  const file = files.get(path);
  if (!file) {
    response.writeHead(404).end();
    return;
  }

  try {
    const content = await readFile(new URL(file[0], import.meta.url));
    response.writeHead(200, { 'Content-Type': file[1] }).end(content);
  } catch {
    response.writeHead(500).end();
  }
}).listen(port, host, () => {
  console.log(`InfraCode Front disponível em http://${host}:${port} (API: ${apiUrl.origin})`);
});
