'use strict';

const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {
  DOCKER_LABELS,
  DEFAULT_LIMITS,
  isValidSafeIdentifier,
  isValidExactImageRef,
  isValidContainerName,
  redactSecrets,
} = require('../api/utils/rollback');

const execFileAsync = promisify(execFile);
const CONTAINER_ID_REGEX = /^[0-9a-f]{12,64}$/i;
const DOCKER_NETWORK_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;

function createWorkerError(code, message, cause = null) {
  const error = new Error(message);
  error.code = code;
  if (cause) error.cause = cause;
  return error;
}

function isValidContainerRef(value) {
  return isValidContainerName(value) || (typeof value === 'string' && CONTAINER_ID_REGEX.test(value.trim()));
}

function verifyManagedResource(labels, expectedApplicationId, expectedDeploymentId = null) {
  const normalizedLabels = labels && typeof labels === 'object' ? labels : {};

  if (normalizedLabels[DOCKER_LABELS.MANAGED] !== 'true') {
    throw createWorkerError(
      'UNMANAGED_RESOURCE',
      'Operação bloqueada: recurso Docker não possui label infracode.managed=true.',
    );
  }

  if (
    expectedApplicationId &&
    normalizedLabels[DOCKER_LABELS.APPLICATION_ID] !== String(expectedApplicationId)
  ) {
    throw createWorkerError(
      'FOREIGN_APPLICATION_RESOURCE',
      'Operação bloqueada: recurso Docker pertence a outra aplicação.',
    );
  }

  if (
    expectedDeploymentId &&
    normalizedLabels[DOCKER_LABELS.DEPLOYMENT_ID] !== String(expectedDeploymentId)
  ) {
    throw createWorkerError(
      'DEPLOYMENT_LABEL_MISMATCH',
      'Operação bloqueada: recurso Docker não corresponde ao deployment esperado.',
    );
  }

  return true;
}

function extractDigest(imageRef) {
  const atIndex = imageRef.lastIndexOf('@');
  if (atIndex >= 0) {
    return imageRef.slice(atIndex + 1);
  }
  return imageRef;
}

function isNotFoundDockerError(error) {
  const combined = `${error?.stderr || ''} ${error?.message || ''}`.toLowerCase();
  return (
    combined.includes('no such object') ||
    combined.includes('no such image') ||
    combined.includes('no such container') ||
    combined.includes('not found')
  );
}

function createDockerClient({
  dockerBin = process.env.DOCKER_BIN || 'docker',
  network = process.env.INFRACODE_DOCKER_NETWORK || '',
  commandTimeoutMs = Number(process.env.INFRACODE_DOCKER_TIMEOUT_MS || 30000),
  execFileImpl = execFileAsync,
} = {}) {
  const safeNetwork = network && DOCKER_NETWORK_REGEX.test(network.trim()) ? network.trim() : '';

  async function runDocker(args, { timeoutMs = commandTimeoutMs, secretValues = [] } = {}) {
    try {
      const result = await execFileImpl(dockerBin, args, {
        timeout: timeoutMs,
        maxBuffer: 2 * 1024 * 1024,
      });
      return {
        stdout: String(result?.stdout || '').trim(),
        stderr: String(result?.stderr || '').trim(),
      };
    } catch (error) {
      const redacted = new Error(redactSecrets(error?.stderr || error?.message || 'Erro ao executar Docker.', secretValues));
      redacted.stderr = redactSecrets(error?.stderr || '', secretValues);
      redacted.stdout = redactSecrets(error?.stdout || '', secretValues);
      redacted.code = error?.code;
      redacted.killed = Boolean(error?.killed);
      throw redacted;
    }
  }

  async function inspectImage(imageRef) {
    if (!isValidExactImageRef(imageRef)) {
      throw createWorkerError('INVALID_IMAGE_REF', 'Referência de imagem Docker inválida (exige ID ou digest sha256).');
    }

    try {
      const { stdout } = await runDocker(['image', 'inspect', '--format', '{{json .}}', imageRef]);
      const data = JSON.parse(stdout);
      const id = data?.Id || null;
      const repoDigests = Array.isArray(data?.RepoDigests) ? data.RepoDigests : [];
      const repoTags = Array.isArray(data?.RepoTags) ? data.RepoTags : [];
      const labels = data?.Config?.Labels || {};
      const expectedDigest = extractDigest(imageRef);

      const matchesExact =
        id === expectedDigest ||
        repoDigests.includes(imageRef) ||
        repoDigests.some((digest) => digest.endsWith(`@${expectedDigest}`));

      if (!matchesExact) {
        throw createWorkerError(
          'IMAGE_DIGEST_MISMATCH',
          'A imagem encontrada no Docker não corresponde exatamente ao ID/digest registrado.',
        );
      }

      return { id, repoDigests, repoTags, labels, volumes: data?.Config?.Volumes || {} };
    } catch (error) {
      if (error.code === 'IMAGE_DIGEST_MISMATCH' || error.code === 'INVALID_IMAGE_REF') {
        throw error;
      }
      if (isNotFoundDockerError(error)) {
        return null;
      }
      throw createWorkerError('DOCKER_INSPECT_IMAGE_FAILED', error.message, error);
    }
  }

  async function inspectContainer(containerRef) {
    if (!isValidContainerRef(containerRef)) {
      throw createWorkerError('INVALID_CONTAINER_REF', 'Identificador de container inválido.');
    }

    try {
      const { stdout } = await runDocker(['container', 'inspect', '--format', '{{json .}}', containerRef]);
      const data = JSON.parse(stdout);
      const networks = data?.NetworkSettings?.Networks || {};
      const networkIps = {};
      for (const [netName, netInfo] of Object.entries(networks)) {
        if (netInfo?.IPAddress) {
          networkIps[netName] = netInfo.IPAddress;
        }
      }
      return {
        id: data?.Id || null,
        name: typeof data?.Name === 'string' ? data.Name.replace(/^\//, '') : containerRef,
        running: Boolean(data?.State?.Running),
        status: data?.State?.Status || 'unknown',
        exitCode: typeof data?.State?.ExitCode === 'number' ? data.State.ExitCode : null,
        labels: data?.Config?.Labels || {},
        networkIps,
      };
    } catch (error) {
      if (isNotFoundDockerError(error)) {
        return null;
      }
      throw createWorkerError('DOCKER_INSPECT_CONTAINER_FAILED', error.message, error);
    }
  }

  async function runContainer({
    containerName,
    imageRef,
    labels,
    port,
    env = {},
    limits = {},
    networkOverride = safeNetwork,
    additionalNetworks = [],
  }) {
    if (!isValidContainerName(containerName)) {
      throw createWorkerError('INVALID_CONTAINER_NAME', 'Nome de container inválido.');
    }
    if (!isValidExactImageRef(imageRef)) {
      throw createWorkerError('INVALID_IMAGE_REF', 'Referência de imagem inválida.');
    }
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw createWorkerError('INVALID_PORT', 'Porta interna do container inválida.');
    }

    verifyManagedResource(
      labels,
      labels?.[DOCKER_LABELS.APPLICATION_ID],
      labels?.[DOCKER_LABELS.DEPLOYMENT_ID],
    );

    const memory = limits.memoryLimit || DEFAULT_LIMITS.memory;
    const cpus = limits.cpuLimit || DEFAULT_LIMITS.cpus;
    const pidsLimit = String(limits.pidsLimit || DEFAULT_LIMITS.pidsLimit);
    const stopTimeout = String(limits.stopTimeoutSeconds || DEFAULT_LIMITS.stopTimeoutSeconds);

    const args = [
      'run',
      '-d',
      '--name',
      containerName,
      '--restart',
      'no',
      '--memory',
      memory,
      '--cpus',
      String(cpus),
      '--pids-limit',
      pidsLimit,
      '--stop-timeout',
      stopTimeout,
    ];

    if (networkOverride) {
      if (!DOCKER_NETWORK_REGEX.test(networkOverride)) {
        throw createWorkerError('INVALID_DOCKER_NETWORK', 'Nome de rede Docker inválido.');
      }
      args.push('--network', networkOverride);
    }
    for (const network of additionalNetworks) {
      if (!DOCKER_NETWORK_REGEX.test(network)) throw createWorkerError('INVALID_DOCKER_NETWORK', 'Rede MySQL inválida.');
      args.push('--network', network);
    }

    for (const [key, value] of Object.entries(labels)) {
      args.push('--label', `${key}=${value}`);
    }

    const secretValues = Object.values(env || {}).filter((val) => typeof val === 'string' && val.length >= 4);
    const envEntries = Object.entries(env || {});
    let tempDir = null;
    let envFilePath = null;

    try {
      if (envEntries.length > 0) {
        tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'infracode-env-'));
        await fs.chmod(tempDir, 0o700);
        envFilePath = path.join(tempDir, 'runtime.env');
        const envContent = `${envEntries.map(([k, v]) => `${k}=${v}`).join('\n')}\n`;
        await fs.writeFile(envFilePath, envContent, { mode: 0o600 });
        args.push('--env-file', envFilePath);
      }

      args.push(imageRef);

      const { stdout } = await runDocker(args, { secretValues });
      const containerId = stdout.split('\n').pop().trim();
      if (!containerId) {
        throw createWorkerError('CONTAINER_START_FAILED', 'Docker não retornou o ID do container iniciado.');
      }

      return { containerId, containerName };
    } catch (error) {
      if (error.code === 'CONTAINER_START_FAILED') throw error;
      throw createWorkerError('CONTAINER_START_FAILED', error.message, error);
    } finally {
      if (envFilePath) {
        await fs.rm(envFilePath, { force: true }).catch(() => {});
      }
      if (tempDir) {
        await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
      }
    }
  }

  async function finalizeContainerRestartPolicy(containerRef, applicationId) {
    const info = await inspectContainer(containerRef);
    if (!info) {
      throw createWorkerError('CONTAINER_NOT_FOUND', 'Container não encontrado para atualizar restart policy.');
    }
    verifyManagedResource(info.labels, applicationId);
    await runDocker(['update', '--restart', 'unless-stopped', info.id || containerRef]);
    return { updated: true };
  }

  async function stopContainer(
    containerRef,
    applicationId,
    { timeoutSeconds = DEFAULT_LIMITS.stopTimeoutSeconds, expectedDeploymentId = null } = {},
  ) {
    const info = await inspectContainer(containerRef);
    if (!info) {
      return { stopped: false, reason: 'not_found' };
    }
    verifyManagedResource(info.labels, applicationId, expectedDeploymentId);
    await runDocker(['stop', '--time', String(timeoutSeconds), info.id || containerRef]);
    return { stopped: true, containerId: info.id };
  }

  async function removeContainer(containerRef, applicationId, { expectedDeploymentId = null } = {}) {
    const info = await inspectContainer(containerRef);
    if (!info) {
      return { removed: false, reason: 'not_found' };
    }
    verifyManagedResource(info.labels, applicationId, expectedDeploymentId);
    // Nunca utiliza -v / --volumes: preserva volumes e dados da aplicação.
    await runDocker(['rm', '--force', info.id || containerRef]);
    return { removed: true, containerId: info.id };
  }

  async function removeImage(imageRef, applicationId) {
    const info = await inspectImage(imageRef);
    if (!info) {
      return { removed: false, reason: 'not_found' };
    }
    verifyManagedResource(info.labels, applicationId);
    await runDocker(['image', 'rm', info.id || imageRef]);
    return { removed: true, imageId: info.id };
  }

  async function listApplicationContainers(applicationId) {
    if (!isValidSafeIdentifier(applicationId)) {
      throw createWorkerError('INVALID_APPLICATION_ID', 'Identificador de aplicação inválido.');
    }
    const { stdout } = await runDocker([
      'ps',
      '-a',
      '--filter',
      `label=${DOCKER_LABELS.MANAGED}=true`,
      '--filter',
      `label=${DOCKER_LABELS.APPLICATION_ID}=${applicationId}`,
      '--format',
      '{{json .}}',
    ]);
    if (!stdout) return [];
    return stdout
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  }

  async function getContainerEndpoint(containerRef, internalPort) {
    const info = await inspectContainer(containerRef);
    if (!info) {
      throw createWorkerError('CONTAINER_NOT_FOUND', 'Container não encontrado ao resolver endereço.');
    }
    if (safeNetwork && !info.networkIps[safeNetwork]) {
      throw createWorkerError('DOCKER_NETWORK_UNAVAILABLE', 'Container fora da rede de publicação configurada.');
    }
    // IPs can change after a restart. Docker DNS resolves the current address on
    // the configured user-defined network, including for existing public proxies.
    const host = safeNetwork ? info.name : Object.values(info.networkIps)[0] || info.name;
    return {
      host,
      port: internalPort,
      containerName: info.name,
      containerId: info.id,
    };
  }

  return {
    inspectImage,
    inspectContainer,
    runContainer,
    finalizeContainerRestartPolicy,
    stopContainer,
    removeContainer,
    removeImage,
    listApplicationContainers,
    getContainerEndpoint,
    verifyManagedResource,
  };
}

module.exports = {
  createDockerClient,
  verifyManagedResource,
  createWorkerError,
};
