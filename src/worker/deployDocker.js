'use strict';

const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const fs = require('node:fs/promises');
const path = require('node:path');
const { cloneByApplicationId } = require('./cloneRepo');

const execFileAsync = promisify(execFile);

function sanitizeDockerSegment(value, fallback = 'app') {
  const cleaned = String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[-._]+|[-._]+$/g, '');

  return cleaned || fallback;
}

function buildDockerNames({ applicationId, commitSha, deployId }) {
  const appSlug = sanitizeDockerSegment(applicationId, 'app');
  const shortSha = sanitizeDockerSegment(commitSha, 'latest');
  const stamp = sanitizeDockerSegment(deployId, Date.now().toString());

  return {
    imageTag: `infracode/${appSlug}:${shortSha}-${stamp}`,
    containerName: `infracode-app-${appSlug}`,
  };
}

async function deployContainer(cloneResult, options = {}) {
  if (!cloneResult || !cloneResult.applicationId || !cloneResult.workDir) {
    throw new Error('Resultado da clonagem inválido. Informe applicationId e workDir.');
  }

  const dockerfilePath = path.join(cloneResult.workDir, 'Dockerfile');
  const dockerfileExists = await fs
    .access(dockerfilePath)
    .then(() => true)
    .catch(() => false);

  if (!cloneResult.hasDockerfile || !dockerfileExists) {
    throw new Error(`Dockerfile não encontrado em: ${cloneResult.workDir}`);
  }

  const { imageTag, containerName } = buildDockerNames({
    applicationId: cloneResult.applicationId,
    commitSha: cloneResult.commitSha,
    deployId: cloneResult.deployId,
  });

  const logs = [];

  const buildResult = await execFileAsync('docker', [
    'build',
    '-t', imageTag,
    cloneResult.workDir,
  ]);
  if (buildResult.stdout) logs.push(buildResult.stdout.trim());
  if (buildResult.stderr) logs.push(buildResult.stderr.trim());

  try {
    const rmResult = await execFileAsync('docker', ['rm', '-f', containerName]);
    if (rmResult.stdout) logs.push(rmResult.stdout.trim());
  } catch {
    
  }

  const runArgs = [
    'run',
    '-d',
    '--name', containerName,
    '--restart', options.restartPolicy || 'unless-stopped',
  ];

  const containerPort = Number(cloneResult.port);
  const hasValidContainerPort =
    Number.isInteger(containerPort) && containerPort >= 1 && containerPort <= 65535;

  const hostPort = options.hostPort ? Number(options.hostPort) : containerPort;
  const hasValidHostPort =
    Number.isInteger(hostPort) && hostPort >= 1 && hostPort <= 65535;

  if (hasValidContainerPort && hasValidHostPort) {
    runArgs.push('-p', `${hostPort}:${containerPort}`);
  }

  if (options.env && typeof options.env === 'object') {
    for (const [key, value] of Object.entries(options.env)) {
      if (key && value !== undefined && value !== null) {
        runArgs.push('-e', `${key}=${String(value)}`);
      }
    }
  }

  runArgs.push(imageTag);

  const runResult = await execFileAsync('docker', runArgs);
  const containerId = runResult.stdout.trim();
  if (runResult.stdout) logs.push(runResult.stdout.trim());
  if (runResult.stderr) logs.push(runResult.stderr.trim());

  return {
    applicationId: cloneResult.applicationId,
    name: cloneResult.name,
    imageTag,
    containerName,
    containerId,
    commitSha: cloneResult.commitSha,
    deployId: cloneResult.deployId,
    containerPort: hasValidContainerPort ? containerPort : null,
    hostPort: hasValidContainerPort && hasValidHostPort ? hostPort : null,
    logs: logs.filter(Boolean).join('\n'),
  };
}

async function deployByApplicationId(models, applicationId, options = {}) {
  const cloneResult = await cloneByApplicationId(models, applicationId, options.baseDir);
  const deployResult = await deployContainer(cloneResult, options);

  return {
    clone: cloneResult,
    deploy: deployResult,
  };
}

module.exports = {
  sanitizeDockerSegment,
  buildDockerNames,
  deployContainer,
  deployByApplicationId,
};