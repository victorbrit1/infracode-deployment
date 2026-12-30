'use strict';

require('dotenv').config();

const path = require('node:path');
const models = require('../api/models');
const { createDockerClient } = require('./dockerClient');
const { createFileNginxProxyAdapter } = require('./proxyAdapter');
const { createRollbackExecutor } = require('./rollbackExecutor');
const { prepareDeployment, cleanupBuild } = require('./buildDeployment');
const { acquireWorkerLock } = require('./workerLock');
const { createPublicProxyManager } = require('./publicProxy');
const { createMysqlService } = require('./mysqlService');
const { dispatchWebhookDeliveries } = require('./webhookQueue');
const { repairLegacyProxyRoutes } = require('./stableProxyRoutes');

function parseReloadCommand(raw) {
  if (!raw || typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.length > 0 && parsed.every((item) => typeof item === 'string' && item.trim())) {
      return parsed;
    }
  } catch {
    throw new Error('INFRACODE_PROXY_RELOAD_CMD deve ser um array JSON de argumentos, ex.: ["nginx","-s","reload"].');
  }
  throw new Error('INFRACODE_PROXY_RELOAD_CMD inválido.');
}

async function startWorker() {
  await models.sequelize.authenticate();
  if (!process.env.INFRACODE_CONFIG_KEY || process.env.INFRACODE_CONFIG_KEY.length < 32) throw new Error('INFRACODE_CONFIG_KEY exige pelo menos 32 caracteres.');
  // Lock de sessão MySQL: só um executor pode construir, recuperar ou limpar recursos.
  const releaseLock = await acquireWorkerLock(models.sequelize);

  const dockerClient = createDockerClient({
    dockerBin: process.env.DOCKER_BIN || 'docker',
    network: process.env.INFRACODE_DOCKER_NETWORK || '',
    commandTimeoutMs: Number(process.env.INFRACODE_DOCKER_TIMEOUT_MS || 30000),
  });

  const proxyAdapter = createFileNginxProxyAdapter({
    configDir: process.env.INFRACODE_PROXY_CONFIG_DIR || path.resolve(process.cwd(), 'runtime/proxy'),
    reloadCommand: parseReloadCommand(process.env.INFRACODE_PROXY_RELOAD_CMD),
    ensurePublicProxy: createPublicProxyManager({ models,
      network: process.env.INFRACODE_DOCKER_NETWORK,
      volume: process.env.INFRACODE_PROXY_VOLUME,
      image: process.env.INFRACODE_RUNTIME_IMAGE || 'infracode-deployment:dev',
    }),
  });

  const executor = createRollbackExecutor({
    models,
    dockerClient,
    proxyAdapter,
    configKey: process.env.INFRACODE_CONFIG_KEY || '',
    leaseMs: Number(process.env.INFRACODE_WORKER_LEASE_MS || 60000),
    retainVersions: Math.max(1, Number(process.env.INFRACODE_RETAIN_VERSIONS || 3)),
    prepareDeployment,
    cleanupBuild,
    mysqlService: createMysqlService({ models, configKey: process.env.INFRACODE_CONFIG_KEY }),
  });

  let stopped = false;
  let nextRouteRepair = 0;
  const running = (async () => {
    while (!stopped) {
      if (Date.now() >= nextRouteRepair) {
        nextRouteRepair = Date.now() + 60000;
        try {
          const result = await repairLegacyProxyRoutes({ models, dockerClient, proxyAdapter });
          if (result.repaired) console.log(`Rotas antigas atualizadas para DNS Docker: ${result.repaired}.`);
          if (result.failed) console.error('Algumas rotas antigas não puderam ser verificadas; nova tentativa será feita.');
        } catch { console.error('Falha ao verificar rotas antigas; nova tentativa será feita.'); }
      }
      try { await dispatchWebhookDeliveries(models, process.env.INFRACODE_CONFIG_KEY); }
      catch { console.error('Falha ao preparar deploys automáticos; nova tentativa será feita.'); }
      try { await executor.pollOnce(); } catch { console.error('Falha no ciclo do worker; nova tentativa será feita.'); }
      if (!stopped) await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  })();
  const handle = { async stop() { stopped = true; await running; } };

  console.log('InfraCode Rollback Worker iniciado.');

  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    await handle.stop();
    await releaseLock();
    await models.sequelize.close().catch(() => {});
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  return { executor, handle };
}

if (require.main === module) {
  startWorker().catch((error) => {
    console.error('Falha ao iniciar o InfraCode Rollback Worker:', error.message);
    process.exit(1);
  });
}

module.exports = { startWorker, parseReloadCommand };
