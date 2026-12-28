'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { createFileNginxProxyAdapter } = require('../../worker/proxyAdapter');
const listen = (server) => new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const close = (server) => new Promise((resolve) => server.close(resolve));
test('live proxy serves only the atomically selected version and confirms it over HTTP', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'infracode-live-'));
  process.env.INFRACODE_PROXY_CONFIG_DIR = dir;
  const { server } = require('../../worker/liveProxy');
  const upstream = http.createServer((req, res) => res.end('application-response'));
  await listen(upstream);
  await listen(server);
  try {
    const controlUrl = `http://127.0.0.1:${server.address().port}`;
    const adapter = createFileNginxProxyAdapter({ configDir: dir, controlUrl });
    const app = '11111111-1111-4111-8111-111111111111';
    const target = { applicationId: app, deploymentId: 'deploy-1', containerName: 'infracode-app-test-deploy-version', host: '127.0.0.1', port: upstream.address().port };
    await adapter.switchTraffic(target);
    const response = await fetch(`${controlUrl}/apps/${app}/`);
    assert.equal(response.headers.get('x-infracode-deployment'), 'deploy-1');
    assert.equal(await response.text(), 'application-response');
    await adapter.switchTraffic({ ...target, deploymentId: 'deploy-2' });
    assert.equal((await adapter.getActiveTarget(app)).deploymentId, 'deploy-2');
    assert.equal((await fs.readdir(dir)).length, 1);
    assert.throws(() => createFileNginxProxyAdapter({ configDir: dir }), /proxy ativo/);
  } finally { await close(server); await close(upstream); await fs.rm(dir, { recursive: true, force: true }); }
});

test('dedicated application ports preserve root paths, assets and query strings', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'infracode-root-'));
  const { createProxyServer } = require('../../worker/liveProxy');
  const applicationId = '11111111-1111-4111-8111-111111111111';
  const received = [];
  const upstream = http.createServer((req, res) => { received.push(req.url); res.end(req.url); });
  const proxy = createProxyServer({ applicationId, directory: dir });
  await listen(upstream);
  await listen(proxy);
  try {
    await fs.writeFile(path.join(dir, `app-${applicationId.slice(0, 32)}.json`), JSON.stringify({ host: '127.0.0.1', port: upstream.address().port, deploymentId: 'version-1' }));
    for (const route of ['/', '/login', '/styles.css?v=2', '/api/items?limit=10']) {
      const response = await fetch(`http://127.0.0.1:${proxy.address().port}${route}`);
      assert.equal(await response.text(), route);
    }
    assert.deepEqual(received, ['/', '/login', '/styles.css?v=2', '/api/items?limit=10']);
  } finally { await close(proxy); await close(upstream); await fs.rm(dir, { recursive: true, force: true }); }
});
