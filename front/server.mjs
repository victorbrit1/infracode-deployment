import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';

const files = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/styles.css', ['styles.css', 'text/css; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
]);

const port = Number(process.env.PORT || 5173);

createServer(async (request, response) => {
  const path = request.url?.split('?')[0];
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
}).listen(port, '127.0.0.1', () => {
  console.log(`InfraCode disponível em http://127.0.0.1:${port}`);
});
