'use strict';
const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const { sanitizeIdFragment } = require('../api/utils/rollback');
const configDir = process.env.INFRACODE_PROXY_CONFIG_DIR || '/runtime/proxy';
const server = http.createServer(async (req, res) => {
  const match = req.url.match(/^\/(apps|__route)\/([a-zA-Z0-9-]+)(\/.*|\?.*|$)/);
  if (!match) { res.writeHead(404).end(); return; }
  try {
    const target = JSON.parse(await fs.readFile(path.join(configDir, `app-${sanitizeIdFragment(match[2], 32)}.json`), 'utf8'));
    if (match[1] === '__route') { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(target)); return; }
    const upstream = http.request({ hostname: target.host, port: target.port, method: req.method,
      path: match[3] || '/', headers: { ...req.headers, 'x-forwarded-prefix': `/apps/${match[2]}` } }, (reply) => {
      res.writeHead(reply.statusCode, { ...reply.headers, 'x-infracode-deployment': target.deploymentId });
      reply.pipe(res);
    });
    upstream.setTimeout(30000, () => upstream.destroy());
    upstream.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end(); });
    req.on('aborted', () => upstream.destroy());
    req.pipe(upstream);
  } catch { res.writeHead(404).end(); }
});
if (require.main === module) server.listen(8080, '0.0.0.0');
module.exports = { server };
