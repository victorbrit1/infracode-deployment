'use strict';
const { randomUUID } = require('node:crypto');
const defaultModels = require('../models');
const { encryptConfigPayload, parseRuntimeConfig, buildContainerName } = require('../utils/rollback');
function createDeployController(models = defaultModels) {
  return async function requestDeploy(req, res) {
    const body = req.body || {};
    const allowed = (process.env.INFRACODE_DEPLOY_USERS || '').split(',').map((s) => s.trim()).filter(Boolean);
    if (!allowed.includes(req.user.email)) return res.status(403).json({ error: 'Seu usuário não está autorizado a executar código nesta VPS.' });
    if (body.volumes || body.command || body.mounts) return res.status(400).json({ error: 'Apenas aplicações sem volumes ou comando personalizado são suportadas.' });
    let snapshot;
    try { snapshot = encryptConfigPayload(body.env || {}, process.env.INFRACODE_CONFIG_KEY); }
    catch { return res.status(400).json({ error: 'Configuração inválida ou chave de snapshots ausente no servidor.' }); }
    const key = req.headers['idempotency-key'];
    if (typeof key !== 'string' || !/^[a-zA-Z0-9._:-]{8,128}$/.test(key)) return res.status(400).json({ error: 'Idempotency-Key obrigatório.' });
    const result = await models.sequelize.transaction(async (transaction) => {
      const app = await models.Application.findOne({ where: { id: req.params.id, userId: req.user.id }, transaction, lock: transaction.LOCK.UPDATE });
      if (!app) return { status: 404, error: 'Aplicação não encontrada.' };
      const existing = await models.Deployment.findOne({ where: { applicationId: app.id, idempotencyKey: key }, transaction });
      if (existing) return { status: 200, id: existing.id };
      if (app.activeOperationId) return { status: 409, error: 'Já existe uma operação em andamento.' };
      if (!/^https:\/\/github\.com\/[a-zA-Z0-9_-]+\/[a-zA-Z0-9._-]+$/.test(app.repositoryUrl || '')) return { status: 400, error: 'Repositório público GitHub obrigatório.' };
      const config = await models.DeploymentConfig.create({ applicationId: app.id, ...snapshot, envKeys: JSON.stringify(snapshot.envKeys) }, { transaction });
      const id = randomUUID();
      const runtimeConfig = parseRuntimeConfig({ port: app.deploymentPort, envKeys: snapshot.envKeys });
      runtimeConfig.repositoryUrl = app.repositoryUrl;
      await models.Deployment.create({ id, applicationId: app.id, operationType: 'deploy', previousActiveDeploymentId: app.activeDeploymentId, requestedByUserId: req.user.id,
        branch: app.deploymentBranch, commitSha: '0'.repeat(40), imageTag: 'pending', imageRef: 'pending', containerName: buildContainerName(app.id, id), status: 'queued',
        runtimeConfig: JSON.stringify(runtimeConfig), configSecretRef: config.id, schemaCompatibility: 'unknown', idempotencyKey: key }, { transaction });
      await app.update({ activeOperationId: id }, { transaction });
      return { status: 202, id };
    });
    return res.status(result.status).json(result);
  };
}
module.exports = { createDeployController };
