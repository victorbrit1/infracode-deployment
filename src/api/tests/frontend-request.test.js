'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function loadFrontend(fetchImpl) {
  const context = vm.createContext({
    document: { querySelector: () => ({ innerHTML: '' }) },
    window: { addEventListener() {} },
    fetch: (url, options) => {
      // Keep the initial session check pending while exercising the actual frontend helper.
      if (url === '/api/auth/me') return new Promise(() => {});
      return fetchImpl(url, options);
    },
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../../front/app.js'), 'utf8'), context);
  return vm.runInContext('apiRequest', context);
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
