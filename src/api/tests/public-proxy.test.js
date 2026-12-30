'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createPublicProxyManager } = require('../../worker/publicProxy');
test('public proxy allocates an available port once and reuses it across deployments', async () => {
  const id = '11111111-1111-4111-8111-111111111111';
  const calls = [];
  const ports = [];
  let exists = false;
  const ensure = createPublicProxyManager({
    models: { Application: { async findOne() { return { async update(fields) { ports.push(fields.publicPort); } }; } } },
    network: 'apps', volume: 'proxy-routes',
    execImpl: async (bin, args) => {
      calls.push(args);
      if (args[0] === 'run') { exists = true; return { stdout: 'container-id' }; }
      if (!exists) throw new Error('No such container');
      return { stdout: JSON.stringify([{ State: { Running: true }, Config: { Labels: {
        'infracode.managed': 'true', 'infracode.application.id': id, 'infracode.role': 'public-proxy',
      } }, NetworkSettings: { Ports: { '8080/tcp': [{ HostPort: '52123' }] } } }]) };
    },
  });
  assert.equal(await ensure(id), 52123);
  assert.equal(await ensure(id), 52123);
  assert.deepEqual(ports, [52123, 52123]);
  assert.equal(calls.filter((args) => args[0] === 'run').length, 1);
  const run = calls.find((args) => args[0] === 'run');
  assert.equal(run[run.indexOf('--publish') + 1], '8080');
  assert.equal(calls.some((args) => args[0] === 'rm'), false);
});
test('public proxy does not reuse a resource owned by another application', async () => {
  const ensure = createPublicProxyManager({ models: {}, network: 'apps', volume: 'routes',
    execImpl: async () => ({ stdout: JSON.stringify([{ Config: { Labels: {} } }]) }),
  });
  await assert.rejects(ensure('11111111-1111-4111-8111-111111111111'), /outro recurso/);
});
