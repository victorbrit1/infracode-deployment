'use strict';
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const fs = require('node:fs/promises');
const { cloneApplicationRepo } = require('./cloneRepo');
const { buildImageTag, buildDockerLabels } = require('../api/utils/rollback');
const exec = promisify(execFile);
async function prepareDeployment(operation, application) {
  let clone;
  try {
    const runtime = JSON.parse(operation.runtimeConfig);
    clone = await cloneApplicationRepo({ ...application.get({ plain: true }), repositoryUrl: runtime.repositoryUrl, deploymentBranch: operation.branch });
    if (!clone.hasDockerfile) throw new Error('Dockerfile obrigatório na raiz.');
    const tag = buildImageTag(application.id, operation.id, clone.commitSha);
    const labels = buildDockerLabels({ applicationId: application.id, deploymentId: operation.id, commitSha: clone.commitSha, operationType: 'deploy' });
    const args = ['build', '--memory', '512m', '--cpu-period', '100000', '--cpu-quota', '100000', '-t', tag];
    for (const [k, v] of Object.entries(labels)) args.push('--label', `${k}=${v}`);
    const result = await exec('docker', [...args, clone.workDir], { timeout: 600000, maxBuffer: 8 * 1024 * 1024, env: { ...process.env, DOCKER_BUILDKIT: '0' } });
    const image = await exec('docker', ['image', 'inspect', '--format', '{{.Id}}', tag], { timeout: 10000 });
    await operation.update({ commitSha: clone.commitSha, imageTag: tag, imageRef: image.stdout.trim(), imageDigest: image.stdout.trim(), logs: `${operation.logs}\n${result.stdout}\n${result.stderr}`.slice(-50000) });
  } finally { if (clone) await fs.rm(clone.workDir, { recursive: true, force: true }); }
}
module.exports = { prepareDeployment };
