'use strict';
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const fs = require('node:fs/promises');
const { cloneApplicationRepo } = require('./cloneRepo');
const { buildImageTag, buildDockerLabels } = require('../api/utils/rollback');
const exec = promisify(execFile);
function builderName(operation) {
  if (!/^[0-9a-f-]{36}$/.test(operation.id)) throw new Error('ID de build inválido.');
  return `infracode-build-${operation.id}`;
}
async function cleanupBuild(operation, execImpl = exec) {
  await execImpl('docker', ['buildx', 'rm', '--force', builderName(operation)], { timeout: 30000 }).catch(() => {});
}
async function prepareDeployment(operation, application, { execImpl = exec, cloneImpl = cloneApplicationRepo } = {}) {
  let clone;
  try {
    const runtime = JSON.parse(operation.runtimeConfig);
    const requestedCommitSha = operation.commitSha && !/^0+$/.test(operation.commitSha) ? operation.commitSha : undefined;
    clone = await cloneImpl({ ...application.get({ plain: true }), repositoryUrl: runtime.repositoryUrl, deploymentBranch: operation.branch, requestedCommitSha });
    if (requestedCommitSha && clone.commitSha !== requestedCommitSha) throw new Error('O build não corresponde ao commit solicitado.');
    if (!clone.hasDockerfile) throw new Error('Dockerfile obrigatório na raiz.');
    const tag = buildImageTag(application.id, operation.id, clone.commitSha);
    const labels = buildDockerLabels({ applicationId: application.id, deploymentId: operation.id, commitSha: clone.commitSha, operationType: 'deploy' });
    const builder = builderName(operation);
    await execImpl('docker', ['buildx', 'create', '--name', builder, '--driver', 'docker-container',
      '--driver-opt', 'memory=512m,cpu-period=100000,cpu-quota=100000,restart-policy=no'], { timeout: 30000 });
    const args = ['buildx', 'build', '--builder', builder, '--load', '--progress', 'plain', '-t', tag];
    for (const [k, v] of Object.entries(labels)) args.push('--label', `${k}=${v}`);
    const result = await execImpl('docker', [...args, clone.workDir], { timeout: 600000, maxBuffer: 8 * 1024 * 1024 });
    const image = await execImpl('docker', ['image', 'inspect', '--format', '{{.Id}}', tag], { timeout: 10000 });
    await operation.update({ commitSha: clone.commitSha, imageTag: tag, imageRef: image.stdout.trim(), imageDigest: image.stdout.trim(), logs: `${operation.logs}\n${result.stdout}\n${result.stderr}`.slice(-50000) });
  } finally {
    await cleanupBuild(operation, execImpl);
    if (clone) await fs.rm(clone.workDir, { recursive: true, force: true });
  }
}
module.exports = { prepareDeployment, cleanupBuild };
