'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function loadFrontend(fetchImpl, documentImpl = { querySelector: () => ({ innerHTML: '' }) }) {
  const context = vm.createContext({
    document: documentImpl,
    window: { addEventListener() {}, confirm: () => true },
    location: { origin: 'http://192.0.2.10:5173' },
    URL,
    fetch: (url, options) => {
      // Keep the initial session check pending while exercising the actual frontend helper.
      if (url === '/api/auth/me') return new Promise(() => {});
      return fetchImpl(url, options);
    },
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../../front/app.js'), 'utf8'), context);
  const api = vm.runInContext('apiRequest', context);
  api.publicUrl = vm.runInContext('publicApplicationUrl', context);
  api.renderWebhook = vm.runInContext('renderWebhookSettings', context);
  return api;
}

test('frontend rollback requests preserve JSON headers, body and idempotency key', async () => {
  const apiRequest = loadFrontend(async (url, options) => {
    assert.equal(url, '/api/applications/example/rollbacks');
    const request = new Request(`http://localhost${url}`, options);
    assert.equal(request.headers.get('content-type'), 'application/json');
    assert.equal(request.headers.get('idempotency-key'), 'rb-regression-test');
    assert.equal(request.credentials, 'same-origin');
    assert.deepEqual(await request.json(), { confirmed: true, targetDeploymentId: 'previous' });
    return new Response(JSON.stringify({ queued: true }), { status: 202 });
  });
  const result = await apiRequest('/api/applications/example/rollbacks', {
    method: 'POST',
    headers: { 'Idempotency-Key': 'rb-regression-test' },
    body: JSON.stringify({ confirmed: true, targetDeploymentId: 'previous' }),
  });
  assert.equal(result.status, 202);
  assert.equal(result.data.queued, true);
});

test('frontend requests allow explicit content types and do not add JSON headers to GET', async () => {
  const apiRequest = loadFrontend(async (url, options) => {
    const headers = new Headers(options.headers);
    assert.equal(headers.get('content-type'), url === '/custom' ? 'text/plain' : null);
    return new Response('{}');
  });
  await apiRequest('/custom', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: 'value' });
  await apiRequest('/list');
});

test('application link uses its own port and the root path', () => {
  const api = loadFrontend(async () => new Response('{}'));
  assert.equal(api.publicUrl(52123), 'http://192.0.2.10:52123/');
});

test('proxy HTML errors are reported as API unavailability instead of authentication failures', async () => {
  const api = loadFrontend(async () => new Response('<html>Bad Gateway</html>', { status: 502 }));
  const result = await api('/api/auth/login', { method: 'POST', body: '{}' });
  assert.equal(result.ok, false);
  assert.match(result.data.error, /API está indisponível.*502/);
});

test('webhook UI saves its toggle, displays the public URL and exposes a newly generated secret for copying', async () => {
  const elements = new Map();
  const section = { isConnected: true, innerHTML: '', querySelector: selector => elements.get(selector) };
  for (const id of ['webhook-enabled', 'save-webhook', 'rotate-webhook', 'webhook-message', 'webhook-last-delivery', 'webhook-secret', 'webhook-secret-box']) {
    elements.set(`#${id}`, { checked: false, disabled: false, hidden: true, value: '', listeners: {},
      addEventListener(event, handler) { this.listeners[event] = handler; } });
  }
  const requests = [];
  const api = loadFrontend(async (url, options) => {
    requests.push({ url, options });
    if (options.method === 'PUT') {
      assert.deepEqual(JSON.parse(options.body), { enabled: true, rotateSecret: false });
      return new Response(JSON.stringify({ enabled: true, secretConfigured: true, secret: 'one-time-generated-secret', lastDelivery: null }));
    }
    return new Response(JSON.stringify({ enabled: false, branch: 'main', secretConfigured: false, path: '/api/webhooks/github/app-id', lastDelivery: null }));
  }, { querySelector: () => section });
  await api.renderWebhook('app-id');
  assert.match(section.innerHTML, /http:\/\/192.0.2.10:5173\/api\/webhooks\/github\/app-id/);
  elements.get('#webhook-enabled').checked = true;
  await elements.get('#save-webhook').listeners.click();
  assert.equal(requests.length, 2);
  assert.equal(elements.get('#webhook-secret').value, 'one-time-generated-secret');
  assert.equal(elements.get('#webhook-secret-box').hidden, false);
  assert.equal(elements.get('#rotate-webhook').disabled, false);
  assert.match(elements.get('#webhook-message').textContent, /ativado/);
});
