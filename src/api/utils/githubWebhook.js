'use strict';

const { createHmac, timingSafeEqual } = require('node:crypto');
const { parseGithubRepository } = require('./validation');

function canDeploy(email) {
  return (process.env.INFRACODE_DEPLOY_USERS || '').split(',').map(value => value.trim()).filter(Boolean).includes(email);
}

// GitHub signs the original bytes, before JSON parsing or any reserialization.
function validSignature(rawBody, signature, secret) {
  if (!Buffer.isBuffer(rawBody) || typeof signature !== 'string' || !/^sha256=[a-f0-9]{64}$/.test(signature)) return false;
  const expected = createHmac('sha256', secret).update(rawBody).digest();
  return timingSafeEqual(expected, Buffer.from(signature.slice(7), 'hex'));
}

function sameRepository(a, b) {
  const first = parseGithubRepository(a);
  const second = parseGithubRepository(b);
  return Boolean(first && second && first.url.toLowerCase() === second.url.toLowerCase());
}

async function successfulTemplate(models, app, transaction) {
  if (!app.activeDeploymentId) return null;
  const deployment = await models.Deployment.findOne({
    where: { id: app.activeDeploymentId, applicationId: app.id, status: 'succeeded' }, transaction,
  });
  if (!deployment) return null;
  let runtime;
  try { runtime = JSON.parse(deployment.runtimeConfig); } catch { return null; }
  if (!sameRepository(runtime.repositoryUrl, app.repositoryUrl)) return null;
  const snapshot = await models.DeploymentConfig.findOne({
    where: { id: deployment.configSecretRef, applicationId: app.id }, transaction,
  });
  return snapshot ? { deployment, runtime, snapshot } : null;
}

module.exports = { canDeploy, validSignature, sameRepository, successfulTemplate };
