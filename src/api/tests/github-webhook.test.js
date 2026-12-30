'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHmac, randomUUID } = require('node:crypto');
const { createApp } = require('../server');
const { encryptConfigPayload, decryptConfigPayload } = require('../utils/rollback');
const { createWebhookTestModels } = require('./helpers/webhookModels');
const { dispatchWebhookDeliveries } = require('../../worker/webhookQueue');

const KEY = 'webhook-test-config-key-with-at-least-32-chars';
const SHA = 'a'.repeat(40);

async function fixture(t, { initialDeploy = true } = {}) {
  const before = { key: process.env.INFRACODE_CONFIG_KEY, users: process.env.INFRACODE_DEPLOY_USERS };
  process.env.INFRACODE_CONFIG_KEY = KEY;
  process.env.INFRACODE_DEPLOY_USERS = 'owner@example.com';
  const models = createWebhookTestModels();
  const { app } = createApp({ models });
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    for (const [name, value] of [['INFRACODE_CONFIG_KEY', before.key], ['INFRACODE_DEPLOY_USERS', before.users]]) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
  });
  const registration = await fetch(`${baseUrl}/api/auth/register`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Owner', email: 'owner@example.com', password: 'Password-123456!' }) });
  assert.equal(registration.status, 201);
  const cookie = registration.headers.get('set-cookie').split(';')[0];
  const owner = (await registration.json()).user;
  const application = await models.Application.create({ userId: owner.id, name: 'Nginx', repositoryUrl: 'https://github.com/org/site' });
  const snapshot = await models.DeploymentConfig.create({ applicationId: application.id,
    ...encryptConfigPayload({ NODE_ENV: 'production', DB_PASSWORD: 'private-db-secret' }, KEY) });
  const active = await models.Deployment.create({ applicationId: application.id, status: 'succeeded', commitSha: '1'.repeat(40),
    configSecretRef: snapshot.id, runtimeConfig: JSON.stringify({ repositoryUrl: application.repositoryUrl, port: 80, envKeys: ['NODE_ENV', 'DB_PASSWORD'],
      mysql: { database: 'app', applicationId: application.id, migrationCommand: ['npm', 'run', 'migrate'] } }) });
  if (initialDeploy) await application.update({ activeDeploymentId: active.id });
  const settings = `/api/applications/${application.id}/webhook`;
  const webhookPath = `/api/webhooks/github/${application.id}`;
  const configure = async body => {
    const response = await fetch(`${baseUrl}${settings}`, { method: 'PUT', headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: response.status, ...await response.json() };
  };
  const configured = initialDeploy ? await configure({ enabled: true }) : null;
  if (configured) assert.equal(configured.status, 200);
  const payload = { ref: 'refs/heads/main', after: SHA, deleted: false, repository: { html_url: application.repositoryUrl, full_name: 'org/site' } };
  async function send({ body = payload, event = 'push', delivery = randomUUID(), secret = configured?.secret, signature, contentType = 'application/json' } = {}) {
    const raw = typeof body === 'string' ? body : JSON.stringify(body);
    const response = await fetch(`${baseUrl}${webhookPath}`, { method: 'POST', headers: { 'Content-Type': contentType,
      'X-GitHub-Event': event, 'X-GitHub-Delivery': delivery,
      'X-Hub-Signature-256': signature ?? `sha256=${createHmac('sha256', secret || 'wrong').update(raw).digest('hex')}` }, body: raw });
    return { status: response.status, ...await response.json() };
  }
  return { models, baseUrl, application, active, snapshot, cookie, settings, configure, configured, payload, send };
}

test('webhook settings require ownership, deploy authorization and a successful manual deployment', async t => {
  const f = await fixture(t, { initialDeploy: false });
  assert.equal((await fetch(`${f.baseUrl}${f.settings}`)).status, 401);
  assert.equal((await f.configure({ enabled: 'true' })).status, 400);
  assert.equal((await f.configure({ enabled: true })).status, 409);
  process.env.INFRACODE_DEPLOY_USERS = '';
  assert.equal((await f.configure({ enabled: true })).status, 403);
  assert.equal((await f.configure({ enabled: false })).status, 200);
  await f.application.update({ userId: randomUUID() });
  assert.equal((await f.configure({ enabled: false })).status, 404);
});

test('signed pushes preserve original bytes, reject tampering and deduplicate concurrent redeliveries', async t => {
  const f = await fixture(t);
  assert.equal((await f.send({ signature: 'sha256=bad' })).status, 401);
  assert.equal((await f.send({ secret: 'wrong-secret' })).status, 401);
  assert.equal((await f.send({ body: '{broken json' })).status, 400);
  assert.equal((await f.send({ body: 'null' })).status, 400);
  assert.equal((await f.send({ contentType: 'text/plain' })).status, 415);
  const raw = JSON.stringify({ ...f.payload, note: 'café com açúcar '.repeat(1000) }, null, 2);
  const delivery = randomUUID();
  const results = await Promise.all([f.send({ body: raw, delivery }), f.send({ body: raw, delivery })]);
  assert.deepEqual(results.map(result => result.status).sort(), [200, 202]);
  assert.equal(f.models.stores.WebhookDelivery.size, 1);
  assert.equal(f.models.stores.Deployment.size, 1);
  assert.equal((await f.send({ event: 'ping' })).status, 200);
  const state = await (await fetch(`${f.baseUrl}${f.settings}`, { headers: { Cookie: f.cookie } })).json();
  assert.equal(state.secret, undefined);
  assert.equal(state.encryptedPayload, undefined);
  assert.equal(state.lastDelivery.status, 'pending');
  const stored = [...f.models.stores.ApplicationWebhook.values()][0];
  assert.equal(JSON.stringify(stored).includes(f.configured.secret), false);
});

test('only authorized pushes from the configured repository and branch enter the durable queue', async t => {
  const f = await fixture(t);
  assert.equal((await f.send({ event: 'pull_request' })).ignored, true);
  assert.equal((await f.send({ body: { ...f.payload, ref: 'refs/tags/v1' } })).ignored, true);
  assert.equal((await f.send({ body: { ...f.payload, ref: 'refs/heads/dev' } })).ignored, true);
  assert.equal((await f.send({ body: { ...f.payload, deleted: true } })).ignored, true);
  assert.equal((await f.send({ body: { ...f.payload, after: '0'.repeat(40) } })).status, 400);
  assert.equal((await f.send({ delivery: 'invalid-delivery' })).status, 400);
  assert.equal((await f.send({ body: { ...f.payload, repository: { html_url: f.application.repositoryUrl, full_name: 'evil/other' } } })).status, 403);
  process.env.INFRACODE_DEPLOY_USERS = '';
  assert.equal((await f.send()).status, 403);
  assert.equal(f.models.stores.WebhookDelivery.size, 0);
});

test('worker serializes pushes across restarts, pins commits and reuses encrypted configuration and managed MySQL', async t => {
  const f = await fixture(t);
  await f.application.update({ activeOperationId: randomUUID() });
  assert.equal((await f.send()).status, 202);
  assert.equal((await f.send({ body: { ...f.payload, after: 'b'.repeat(40) } })).status, 202);
  await dispatchWebhookDeliveries(f.models, KEY);
  assert.equal(f.models.stores.Deployment.size, 1);
  await f.application.update({ activeOperationId: null });
  await Promise.all([dispatchWebhookDeliveries(f.models, KEY), dispatchWebhookDeliveries(f.models, KEY)]);
  const deliveries = [...f.models.stores.WebhookDelivery.values()];
  assert.deepEqual(deliveries.map(delivery => delivery.status), ['queued', 'pending']);
  const deployment = f.models.stores.Deployment.get(deliveries[0].deploymentId);
  assert.equal(deployment.commitSha, SHA);
  assert.equal(deployment.configSecretRef, f.snapshot.id);
  assert.equal(deployment.previousActiveDeploymentId, f.active.id);
  assert.deepEqual(JSON.parse(deployment.runtimeConfig).mysql.migrationCommand, ['npm', 'run', 'migrate']);
  assert.equal(decryptConfigPayload(f.snapshot.encryptedPayload, KEY, f.snapshot.checksum).DB_PASSWORD, 'private-db-secret');
  assert.equal(JSON.stringify(deployment).includes('private-db-secret'), false);
  await f.application.update({ activeOperationId: null });
  await dispatchWebhookDeliveries(f.models, KEY);
  assert.equal(f.models.stores.Deployment.get([...f.models.stores.WebhookDelivery.values()][1].deploymentId).commitSha, 'b'.repeat(40));
});

test('disable and secret rotation revoke pending deliveries and invalidate the old secret', async t => {
  const f = await fixture(t);
  await f.send();
  await f.configure({ enabled: false });
  assert.equal([...f.models.stores.WebhookDelivery.values()][0].status, 'ignored');
  assert.equal((await f.send()).ignored, true);
  const rotation = await f.configure({ enabled: true, rotateSecret: true });
  assert.notEqual(rotation.secret, f.configured.secret);
  assert.equal((await f.send()).status, 401);
  assert.equal((await f.send({ secret: rotation.secret })).status, 202);
  process.env.INFRACODE_DEPLOY_USERS = '';
  await dispatchWebhookDeliveries(f.models, KEY);
  assert.equal([...f.models.stores.WebhookDelivery.values()].at(-1).status, 'ignored');
  assert.equal(f.models.stores.Deployment.size, 1);
});

test('worker ignores pending pushes when repository, branch or snapshot changes invalidate the template', async t => {
  const f = await fixture(t);
  await f.send();
  await f.application.update({ deploymentBranch: 'dev' });
  await dispatchWebhookDeliveries(f.models, KEY);
  assert.match([...f.models.stores.WebhookDelivery.values()][0].reason, /branch alterados/);
  assert.equal((await f.send()).ignored, true);
  await f.application.update({ deploymentBranch: 'main' });
  await f.send();
  await dispatchWebhookDeliveries(f.models, 'wrong-key');
  assert.match([...f.models.stores.WebhookDelivery.values()].at(-1).reason, /Snapshot/);
  await f.application.update({ repositoryUrl: 'https://github.com/org/new-repo' });
  assert.equal((await f.configure({ enabled: true })).status, 409);
});
