'use strict';
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { decryptConfigPayload } = require('../api/utils/rollback');
const exec = promisify(execFile);
function databaseResources(id) {
  if (!/^[0-9a-f-]{36}$/.test(id)) throw new Error('ID MySQL inválido.');
  return { container: `infracode-mysql-${id}`, network: `infracode-db-${id}`, volume: `infracode-data-${id}` };
}
async function withEnvFile(env, action) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'infracode-mysql-'));
  try {
    await fs.chmod(dir, 0o700);
    const file = path.join(dir, 'env');
    if (Object.entries(env).some(([k, v]) => !/^[A-Z_][A-Z0-9_]*$/.test(k) || /[\r\n\0]/.test(String(v)))) throw new Error('Ambiente inválido.');
    await fs.writeFile(file, Object.entries(env).map(([k, v]) => `${k}=${v}`).join('\n') + '\n', { mode: 0o600 });
    return await action(file);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
}
function createMysqlService({ models, configKey, execImpl = exec,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), attempts = 90 } = {}) {
  const docker = (args, options = {}) => execImpl('docker', args, { timeout: 30000, maxBuffer: 1024 * 1024, ...options });
  async function inspect(type, name) {
    try { return JSON.parse((await docker([type, 'inspect', name])).stdout)[0]; }
    catch (error) {
      if (/no such|not found/i.test(`${error.stderr || ''} ${error.message}`)) return null;
      throw error;
    }
  }
  function verify(info, id) {
    const labels = info.Config?.Labels || info.Labels || {};
    if (labels['infracode.managed'] !== 'true' || labels['infracode.application.id'] !== id
      || labels['infracode.role'] !== 'mysql') throw new Error('Recurso MySQL pertence a outro projeto.');
  }
  async function ensureDatabase(operation, application) {
    const id = application.id;
    const names = databaseResources(id);
    try {
      const row = await models.ManagedDatabase.findOne({ where: { applicationId: id } });
      if (!row) throw new Error('Credenciais indisponíveis.');
      const env = decryptConfigPayload(row.encryptedPayload, configKey, row.checksum);
      const labels = ['--label', 'infracode.managed=true', '--label', `infracode.application.id=${id}`, '--label', 'infracode.role=mysql'];
      for (const [type, name] of [['network', names.network], ['volume', names.volume]]) {
        const info = await inspect(type, name);
        if (info) verify(info, id);
        else await docker([type, 'create', ...labels, ...(type === 'network' ? ['--internal'] : []), name]);
      }
      let container = await inspect('container', names.container);
      if (container) {
        verify(container, id);
        if (!(container.Mounts || []).some((mount) => mount.Name === names.volume && mount.Destination === '/var/lib/mysql')) throw new Error('Volume divergente.');
        const current = Object.fromEntries((container.Config.Env || []).map((v) => { const i = v.indexOf('='); return [v.slice(0, i), v.slice(i + 1)]; }));
        if (Object.entries(env).some(([key, value]) => current[key] !== value)) throw new Error('Credenciais divergentes.');
        if (!container.State.Running) await docker(['start', names.container]);
      } else {
        await withEnvFile(env, (file) => docker(['run', '-d', '--name', names.container, '--restart', 'unless-stopped',
          ...labels, '--network', names.network, '--network-alias', 'mysql', '--mount', `type=volume,source=${names.volume},target=/var/lib/mysql`,
          '--env-file', file, '--memory', '512m', '--cpus', '1', '--pids-limit', '256', 'mysql:8.0']));
      }
      for (let i = 0; i < attempts; i++) {
        try {
          await docker(['exec', names.container, 'sh', '-c', 'MYSQL_PWD="$MYSQL_PASSWORD" exec mysql -u"$MYSQL_USER" "$MYSQL_DATABASE" -e "SELECT 1"'], { timeout: 5000 });
          return names;
        } catch { if (i + 1 < attempts) await sleep(2000); }
      }
      throw new Error('Timeout MySQL.');
    } catch {
      const error = new Error('Falha ao preparar MySQL privado. Dados e volume foram preservados. Confira disponibilidade, permissões e credenciais gerenciadas.');
      error.code = 'MYSQL_PROVISION_FAILED';
      throw error;
    }
  }
  async function cleanupMigration(operation, application) {
    const name = `infracode-migrate-${operation.id}`;
    const info = await inspect('container', name);
    if (!info) return;
    if (info.Config?.Labels?.['infracode.managed'] !== 'true'
      || info.Config.Labels['infracode.application.id'] !== application.id
      || info.Config.Labels['infracode.deployment.id'] !== operation.id
      || info.Config.Labels['infracode.role'] !== 'migration') throw new Error('Migração pertence a outro recurso.');
    await docker(['rm', '-f', name]);
  }
  async function runMigrations(operation, application, imageRef, env, command) {
    if (!command.length) return;
    const names = databaseResources(application.id);
    const name = `infracode-migrate-${operation.id}`;
    try {
      await withEnvFile(env, (file) => docker(['run', '--rm', '--name', name,
        '--label', 'infracode.managed=true', '--label', `infracode.application.id=${application.id}`,
        '--label', `infracode.deployment.id=${operation.id}`, '--label', 'infracode.role=migration',
        '--network', names.network, '--env-file', file, '--memory', '256m', '--cpus', '0.5', '--pids-limit', '128',
        '--entrypoint', command[0], imageRef, ...command.slice(1)], { timeout: 120000 }));
    } catch {
      throw Object.assign(new Error('Migração falhou. A versão anterior e o volume MySQL foram preservados; alterações de schema não são revertidas automaticamente.'), { code: 'MYSQL_MIGRATION_FAILED' });
    } finally {
      try { await cleanupMigration(operation, application); }
      catch { throw Object.assign(new Error('Não foi possível confirmar o encerramento da migração. Operação bloqueada para recuperação.'), { code: 'MYSQL_MIGRATION_UNCERTAIN' }); }
    }
  }
  return { ensureDatabase, runMigrations, cleanupMigration };
}
module.exports = { createMysqlService, databaseResources };
