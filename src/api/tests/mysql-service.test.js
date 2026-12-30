'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs/promises');
const { createMysqlService, databaseResources } = require('../../worker/mysqlService');
const { encryptConfigPayload } = require('../utils/rollback');
const { mysqlSettings, mysqlEnvironment } = require('../utils/mysqlSettings');
const id = '11111111-1111-4111-8111-111111111111';
const key = 'test-mysql-key-with-at-least-32-characters';
const credentials = { MYSQL_DATABASE: 'itau', MYSQL_USER: 'app', MYSQL_PASSWORD: 'secret-app-password', MYSQL_ROOT_PASSWORD: 'secret-root-password' };
function fixture({ healthFails = false, foreign = false } = {}) {
  const objects = new Map();
  const calls = [];
  const files = [];
  const encrypted = encryptConfigPayload(credentials, key);
  const row = { encryptedPayload: encrypted.encryptedPayload, checksum: encrypted.checksum };
  const labels = (args) => Object.fromEntries(args.flatMap((v, i) => v === '--label' ? [args[i + 1].split('=')] : []));
  const service = createMysqlService({ configKey: key, attempts: 2, sleep: async () => {},
    models: { ManagedDatabase: { async findOne() { return row; } } },
    execImpl: async (bin, args) => {
      calls.push(args);
      if (args[1] === 'inspect') {
        const info = objects.get(`${args[0]}:${args[2]}`);
        if (!info) throw new Error('No such object');
        return { stdout: JSON.stringify([info]) };
      }
      if (args[1] === 'create') {
        objects.set(`${args[0]}:${args.at(-1)}`, { Labels: foreign ? {} : labels(args) });
      } else if (args[0] === 'run') {
        const file = args[args.indexOf('--env-file') + 1];
        files.push(file);
        const env = (await fs.readFile(file, 'utf8')).trim().split('\n');
        if (process.platform !== 'win32') assert.equal((await fs.stat(file)).mode & 0o077, 0);
        const name = args[args.indexOf('--name') + 1];
        objects.set(`container:${name}`, { Config: { Labels: labels(args), Env: env }, State: { Running: true }, Mounts: [{ Name: databaseResources(id).volume, Destination: '/var/lib/mysql' }] });
      } else if (args[0] === 'exec' && healthFails) throw new Error('not ready');
      return { stdout: '1', stderr: '' };
    },
  });
  return { service, calls, files, objects };
}
test('managed MySQL creates private labeled resources once and reuses its persistent volume', async () => {
  const { service, calls, files } = fixture();
  const names = await service.ensureDatabase({}, { id });
  assert.equal((await service.ensureDatabase({}, { id })).volume, names.volume);
  assert.equal(calls.filter((args) => args[0] === 'run').length, 1);
  assert.equal(calls.some((args) => args.includes('--publish') || args.includes('-p')), false);
  assert.ok(calls.some((args) => args[0] === 'network' && args.includes('--internal')));
  assert.equal(JSON.stringify(calls).includes(credentials.MYSQL_PASSWORD), false);
  for (const file of files) await assert.rejects(fs.access(file));
});
test('MySQL readiness timeout preserves all data resources', async () => {
  const { service, calls } = fixture({ healthFails: true });
  await assert.rejects(service.ensureDatabase({}, { id }), { code: 'MYSQL_PROVISION_FAILED' });
  assert.equal(calls.some((args) => ['rm', 'prune'].includes(args[0])), false);
});
test('foreign MySQL resources are never adopted or deleted', async () => {
  const { service, calls } = fixture({ foreign: true });
  await service.ensureDatabase({}, { id });
  await assert.rejects(service.ensureDatabase({}, { id }), { code: 'MYSQL_PROVISION_FAILED' });
  assert.equal(calls.some((args) => args[0] === 'rm'), false);
});
test('MySQL mapping uses the generated app password, never the root password', () => {
  const settings = mysqlSettings({ database: 'itau', mapping: { password: 'MYSQL_APP_PASSWORD' }, migrationCommand: ['npm', 'run', 'db:migrate'] });
  const env = mysqlEnvironment(settings, credentials);
  assert.equal(env.MYSQL_APP_PASSWORD, credentials.MYSQL_PASSWORD);
  assert.equal(env.DB_HOST, 'mysql');
  assert.equal(Object.values(env).includes(credentials.MYSQL_ROOT_PASSWORD), false);
  assert.throws(() => mysqlSettings({ database: '../bad' }));
  assert.throws(() => mysqlSettings({ migrationCommand: 'npm run db:migrate' }));
  assert.throws(() => mysqlSettings({ mapping: { host: 'DUPLICATE', port: 'DUPLICATE' } }));
});

test('recovery removes only the owned migration job, never its MySQL volume or server', async () => {
  const { service, calls, objects } = fixture();
  const operation = { id: '22222222-2222-4222-8222-222222222222' };
  const name = `infracode-migrate-${operation.id}`;
  objects.set(`container:${name}`, { Config: { Labels: {
    'infracode.managed': 'true', 'infracode.application.id': id,
    'infracode.deployment.id': operation.id, 'infracode.role': 'migration',
  } } });
  await service.cleanupMigration(operation, { id });
  assert.deepEqual(calls.at(-1), ['rm', '-f', name]);
  objects.get(`container:${name}`).Config.Labels['infracode.role'] = 'mysql';
  await assert.rejects(service.cleanupMigration(operation, { id }), /outro recurso/);
  assert.equal(calls.filter((args) => args[0] === 'rm').length, 1);
});
