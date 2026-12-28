'use strict';
// Executado somente no runner descartável do GitHub, nunca como rotina de deploy.
if (process.env.GITHUB_ACTIONS !== 'true') throw new Error('Teste exclusivo do GitHub Actions.');
const { randomUUID, randomBytes } = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const assert = require('node:assert/strict');
const { createMysqlService, databaseResources } = require('../src/worker/mysqlService');
const { encryptConfigPayload } = require('../src/api/utils/rollback');
const exec = promisify(execFile);
(async () => {
  const id = randomUUID();
  const key = randomBytes(32).toString('hex');
  const env = { MYSQL_DATABASE: 'itau', MYSQL_USER: 'app', MYSQL_PASSWORD: randomBytes(24).toString('hex'), MYSQL_ROOT_PASSWORD: randomBytes(32).toString('hex') };
  const snapshot = encryptConfigPayload(env, key);
  const service = createMysqlService({ configKey: key, models: { ManagedDatabase: { async findOne() { return snapshot; } } } });
  const app = { id };
  const names = databaseResources(id);
  const clientNetwork = `infracode-test-${id}`;
  try {
    await service.ensureDatabase({}, app);
    await exec('docker', ['network', 'create', clientNetwork]);
    await exec('docker', ['run', '--rm', '--network', names.network, '--network', clientNetwork, 'mysql:8.0', 'true']);
    await service.runMigrations({ id: randomUUID() }, app, 'mysql:8.0', {
      DB_HOST: 'mysql', DB_PORT: '3306', DB_USER: 'app', DB_NAME: 'itau', DB_PASSWORD: env.MYSQL_PASSWORD,
    }, ['sh', '-c', 'MYSQL_PWD="$DB_PASSWORD" exec mysql -h "$DB_HOST" -u "$DB_USER" "$DB_NAME" -e "CREATE TABLE persistence_check(id INT PRIMARY KEY); INSERT INTO persistence_check VALUES (1);"']);
    await service.ensureDatabase({}, app);
    const result = await exec('docker', ['exec', names.container, 'sh', '-c', 'MYSQL_PWD="$MYSQL_PASSWORD" exec mysql -u"$MYSQL_USER" "$MYSQL_DATABASE" -N -e "SELECT COUNT(*) FROM persistence_check"']);
    assert.equal(result.stdout.trim(), '1');
    const info = JSON.parse((await exec('docker', ['container', 'inspect', names.container])).stdout)[0];
    assert.equal(Object.keys(info.HostConfig.PortBindings || {}).length, 0);
    console.log('MySQL real: migração isolada, credenciais e persistência verificadas.');
  } finally {
    // Nomes aleatórios criados por este teste, apenas no runner descartável.
    await exec('docker', ['rm', '-f', names.container]).catch(() => {});
    await exec('docker', ['volume', 'rm', names.volume]).catch(() => {});
    await exec('docker', ['network', 'rm', names.network]).catch(() => {});
    await exec('docker', ['network', 'rm', clientNetwork]).catch(() => {});
  }
})().catch(() => { console.error('Teste de integração MySQL gerenciado falhou.'); process.exitCode = 1; });
