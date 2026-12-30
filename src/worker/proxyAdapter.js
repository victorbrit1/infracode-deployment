'use strict';

const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { randomBytes } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const {
  isValidSafeIdentifier,
  isValidContainerName,
  sanitizeIdFragment,
} = require('../api/utils/rollback');
const { createWorkerError } = require('./dockerClient');

const execFileAsync = promisify(execFile);
const SAFE_HOST_REGEX = /^[a-zA-Z0-9.:-]+$/;

async function writeFileAtomic(filePath, content) {
  const tmpPath = `${filePath}.tmp.${process.pid}.${randomBytes(6).toString('hex')}`;
  await fs.writeFile(tmpPath, content, { encoding: 'utf8', mode: 0o644 });
  await fs.rename(tmpPath, filePath);
}

function renderUpstreamConfig({ upstreamName, host, port, deploymentId, containerName }) {
  return [
    `# Managed by InfraCode - deployment=${deploymentId} container=${containerName}`,
    `upstream ${upstreamName} {`,
    `  server ${host}:${port};`,
    `}`,
    '',
  ].join('\n');
}

function createFileNginxProxyAdapter({
  configDir = process.env.INFRACODE_PROXY_CONFIG_DIR || path.resolve(process.cwd(), 'runtime/proxy'),
  reloadCommand = null,
  reloadTimeoutMs = 15000,
  execFileImpl = execFileAsync,
  controlUrl = process.env.INFRACODE_PROXY_CONTROL_URL,
  allowFileOnly = false,
  ensurePublicProxy,
} = {}) {
  if (!controlUrl && !allowFileOnly) throw new Error('Configure um proxy ativo; simulação por arquivo deve ser explícita.');
  function getPaths(applicationId) {
    if (!isValidSafeIdentifier(applicationId)) {
      throw createWorkerError('INVALID_APPLICATION_ID', 'Identificador de aplicação inválido para proxy.');
    }
    const safeApp = sanitizeIdFragment(applicationId, 32);
    return {
      upstreamName: `infracode_app_${safeApp.replace(/-/g, '_')}`,
      confPath: path.join(configDir, `app-${safeApp}.conf`),
      statePath: path.join(configDir, `app-${safeApp}.json`),
    };
  }

  async function readOptionalFile(filePath) {
    try {
      return await fs.readFile(filePath, 'utf8');
    } catch (error) {
      if (error?.code === 'ENOENT') return null;
      throw error;
    }
  }

  async function switchTraffic({ applicationId, deploymentId, containerName, host, port }) {
    if (!isValidSafeIdentifier(deploymentId)) {
      throw createWorkerError('INVALID_DEPLOYMENT_ID', 'Identificador de deploy inválido para proxy.');
    }
    if (!isValidContainerName(containerName)) {
      throw createWorkerError('INVALID_CONTAINER_NAME', 'Nome de container inválido para proxy.');
    }
    if (typeof host !== 'string' || !SAFE_HOST_REGEX.test(host.trim())) {
      throw createWorkerError('INVALID_UPSTREAM_HOST', 'Host de destino inválido para proxy.');
    }
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw createWorkerError('INVALID_UPSTREAM_PORT', 'Porta de destino inválida para proxy.');
    }

    const { upstreamName, confPath, statePath } = getPaths(applicationId);
    if (ensurePublicProxy) await ensurePublicProxy(applicationId);
    await fs.mkdir(configDir, { recursive: true });

    const previousConf = await readOptionalFile(confPath);
    const previousState = await readOptionalFile(statePath);

    const nextConf = renderUpstreamConfig({
      upstreamName,
      host: host.trim(),
      port,
      deploymentId,
      containerName,
    });
    const nextState = JSON.stringify(
      {
        applicationId,
        deploymentId,
        containerName,
        host: host.trim(),
        port,
        switchedAt: new Date().toISOString(),
      },
      null,
      2,
    );

    if (!controlUrl) await writeFileAtomic(confPath, nextConf);
    await writeFileAtomic(statePath, nextState);

    if (Array.isArray(reloadCommand) && reloadCommand.length > 0) {
      const [bin, ...args] = reloadCommand;
      try {
        await execFileImpl(bin, args, { timeout: reloadTimeoutMs });
      } catch (error) {
        if (previousConf !== null) {
          await writeFileAtomic(confPath, previousConf).catch(() => {});
        } else {
          await fs.rm(confPath, { force: true }).catch(() => {});
        }
        if (previousState !== null) {
          await writeFileAtomic(statePath, previousState).catch(() => {});
        } else {
          await fs.rm(statePath, { force: true }).catch(() => {});
        }
        throw createWorkerError(
          'PROXY_SWITCH_FAILED',
          `Falha ao recarregar proxy reverso: ${error?.stderr || error?.message || 'erro desconhecido'}`,
          error,
        );
      }
    }

    if (controlUrl) {
      try {
        const response = await fetch(`${controlUrl}/__route/${applicationId}`, { signal: AbortSignal.timeout(5000) });
        const actual = await response.json();
        if (!response.ok || actual.deploymentId !== deploymentId) throw new Error('Proxy não confirmou a versão.');
      } catch (error) {
        if (previousState) await writeFileAtomic(statePath, previousState);
        else await fs.rm(statePath, { force: true });
        throw createWorkerError('PROXY_SWITCH_UNCERTAIN', 'Proxy não confirmou a troca; destino precisa ser reconciliado.', error);
      }
    }

    return {
      upstreamName,
      confPath,
      statePath,
      host: host.trim(),
      port,
    };
  }

  async function getActiveTarget(applicationId) {
    if (controlUrl) {
      const response = await fetch(`${controlUrl}/__route/${applicationId}`, { signal: AbortSignal.timeout(5000) });
      if (response.status === 404) return null;
      if (!response.ok) throw new Error('Proxy indisponível.');
      return response.json();
    }
    const { statePath } = getPaths(applicationId);
    const raw = await readOptionalFile(statePath);
    if (!raw) return null;
    try {
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }

  return {
    switchTraffic,
    getActiveTarget,
  };
}

module.exports = {
  createFileNginxProxyAdapter,
};
