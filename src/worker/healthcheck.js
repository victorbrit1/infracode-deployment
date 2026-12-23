'use strict';

const { DEFAULT_LIMITS, redactSecrets } = require('../api/utils/rollback');
const { createWorkerError } = require('./dockerClient');

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForContainerHealthy({
  dockerClient,
  containerId,
  containerName,
  port,
  path = DEFAULT_LIMITS.healthcheckPath,
  timeoutMs = DEFAULT_LIMITS.healthcheckTimeoutMs,
  intervalMs = DEFAULT_LIMITS.healthcheckIntervalMs,
  requestTimeoutMs = DEFAULT_LIMITS.healthcheckRequestTimeoutMs,
  fetchImpl = globalThis.fetch,
  nowImpl = () => Date.now(),
  sleepImpl = defaultSleep,
}) {
  if (typeof fetchImpl !== 'function') {
    throw createWorkerError('HEALTHCHECK_UNAVAILABLE', 'Cliente HTTP indisponível para healthcheck.');
  }

  const deadline = nowImpl() + timeoutMs;
  const containerRef = containerId || containerName;
  let attempts = 0;
  let lastError = 'Nenhuma resposta saudável recebida.';
  let lastStatus = null;

  while (nowImpl() < deadline) {
    attempts += 1;
    const info = await dockerClient.inspectContainer(containerRef);
    if (!info || !info.running) {
      const statusText = info ? `${info.status} (exitCode=${info.exitCode})` : 'ausente';
      throw createWorkerError(
        'CONTAINER_EXITED',
        `Container encerrou durante verificação de saúde (${statusText}).`,
      );
    }

    const endpoint = await dockerClient.getContainerEndpoint(containerRef, port);
    const url = `http://${endpoint.host}:${endpoint.port}${path}`;
    const remainingMs = Math.max(100, deadline - nowImpl());
    const perRequestTimeout = Math.min(requestTimeoutMs, remainingMs);

    try {
      const response = await fetchImpl(url, {
        method: 'GET',
        signal: AbortSignal.timeout(perRequestTimeout),
      });
      lastStatus = response.status;
      if (response.status >= 200 && response.status < 400) {
        return {
          healthy: true,
          status: response.status,
          attempts,
          url,
          host: endpoint.host,
          port: endpoint.port,
        };
      }
      lastError = `HTTP ${response.status}`;
    } catch (error) {
      lastError = redactSecrets(error?.message || 'Falha de conexão no healthcheck.');
    }

    const waitMs = Math.min(intervalMs, Math.max(0, deadline - nowImpl()));
    if (waitMs > 0) {
      await sleepImpl(waitMs);
    }
  }

  const suffix = lastStatus !== null ? `Último status HTTP: ${lastStatus}.` : `Último erro: ${lastError}.`;
  throw createWorkerError(
    'HEALTHCHECK_TIMEOUT',
    `Verificação de saúde expirou após ${timeoutMs}ms (${attempts} tentativas). ${suffix}`,
  );
}

module.exports = {
  waitForContainerHealthy,
};
