'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { createDockerClient } = require('../../worker/dockerClient');
const { repairLegacyProxyRoutes } = require('../../worker/stableProxyRoutes');
const { createWebhookTestModels } = require('./helpers/webhookModels');
const { buildContainerName, DOCKER_LABELS } = require('../utils/rollback');

test('Docker endpoint uses the container name across address changes and refuses another network', async () => {
  const name = buildContainerName(randomUUID(), randomUUID());
  let ip = '172.27.0.6';
  let network = 'apps';
  const client = createDockerClient({ network: 'apps', execFileImpl: async () => ({ stdout: JSON.stringify({
    Id: 'a'.repeat(64), Name: `/${name}`, State: { Running: true }, Config: { Labels: {} },
    NetworkSettings: { Networks: { [network]: { IPAddress: ip } } },
  }) }) });
  assert.equal((await client.getContainerEndpoint(name, 3000)).host, name);
  ip = '172.27.0.5';
  assert.equal((await client.getContainerEndpoint(name, 3000)).host, name);
  network = 'unrelated';
  await assert.rejects(client.getContainerEndpoint(name, 3000), { code: 'DOCKER_NETWORK_UNAVAILABLE' });
});

test('legacy route repair changes only the active owned container target and preserves publication metadata', async () => {
  const models = createWebhookTestModels();
  const routes = new Map();
  const containers = new Map();
  const calls = [];
  async function seed({ operation = null, mismatch = false, foreign = false, running = true, stable = false } = {}) {
    const app = await models.Application.create({ activeOperationId: operation, publicPort: 32768 });
    const id = randomUUID();
    const name = buildContainerName(app.id, id);
    await models.Deployment.create({ id, applicationId: app.id, status: 'succeeded', containerName: name,
      runtimeConfig: JSON.stringify({ port: 3000 }) });
    await app.update({ activeDeploymentId: id });
    routes.set(app.id, { applicationId: app.id, deploymentId: mismatch ? randomUUID() : id, containerName: name,
      host: stable ? name : '172.27.0.6', port: 3000 });
    containers.set(name, { id: name, name, running, labels: {
      [DOCKER_LABELS.MANAGED]: 'true', [DOCKER_LABELS.APPLICATION_ID]: foreign ? randomUUID() : app.id,
      [DOCKER_LABELS.DEPLOYMENT_ID]: id,
    } });
    return app;
  }
  const app = await seed();
  const blocked = await seed({ operation: randomUUID() });
  const candidate = await seed({ mismatch: true });
  const foreign = await seed({ foreign: true });
  const stopped = await seed({ running: false });
  await seed({ stable: true });
  const options = { models, dockerClient: {
    inspectContainer: async name => containers.get(name),
    getContainerEndpoint: async (name, port) => ({ host: name, port }),
  }, proxyAdapter: {
    getActiveTarget: async id => routes.get(id),
    switchTraffic: async target => { calls.push(target); routes.set(target.applicationId, target); },
  } };
  assert.deepEqual(await repairLegacyProxyRoutes(options), { repaired: 1, failed: 0 });
  assert.equal(routes.get(app.id).host, routes.get(app.id).containerName);
  assert.equal(routes.get(app.id).deploymentId, app.activeDeploymentId);
  assert.equal((await models.Application.findOne({ where: { id: app.id } })).publicPort, 32768);
  assert.equal(calls.length, 1);
  for (const item of [blocked, candidate, foreign, stopped]) assert.equal(routes.get(item.id).host, '172.27.0.6');
  assert.deepEqual(await repairLegacyProxyRoutes(options), { repaired: 0, failed: 0 });
});
