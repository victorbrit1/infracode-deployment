'use strict';
const { randomUUID, randomBytes } = require('node:crypto');
const defaultModels = require('../models');
const { encryptConfigPayload, decryptConfigPayload, parseRuntimeConfig, buildContainerName } = require('../utils/rollback');
const { mysqlSettings, mysqlEnvironment } = require('../utils/mysqlSettings');
function createDeployController(models = defaultModels) {
  return async function requestDeploy(req, res) {
    const body = req.body || {};
    const allowed = (process.env.INFRACODE_DEPLOY_USERS || '').split(',').map((s) => s.trim()).filter(Boolean);
    if (!allowed.includes(req.user.email)) return res.status(403).json({ error: 'Seu usuário não está autorizado a executar código nesta VPS.' });
    if (body.volumes || body.command || body.mounts) return res.status(400).json({ error: 'Apenas aplicações sem volumes ou comando personalizado são suportadas.' });
    let snapshot;
    let mysql;
    try { mysql = mysqlSettings(body.mysql); } catch (error) { return res.status(400).json({ error: error.message }); }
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
      if (mysql) {
        if (Object.values(mysql.mapping).some((key) => Object.hasOwn(body.env || {}, key))) return { status: 400, error: 'Remova as variáveis MySQL do JSON; elas são preenchidas automaticamente.' };
        let db = await models.ManagedDatabase.findOne({ where: { applicationId: app.id }, transaction });
        if (db && db.databaseName !== mysql.database) return { status: 409, error: 'O banco já foi provisionado com outro nome; não é permitido substituí-lo.' };
        if (!db) {
          const credentials = { MYSQL_DATABASE: mysql.database, MYSQL_USER: 'app',
            MYSQL_PASSWORD: randomBytes(24).toString('hex'), MYSQL_ROOT_PASSWORD: randomBytes(32).toString('hex') };
          const encrypted = encryptConfigPayload(credentials, process.env.INFRACODE_CONFIG_KEY);
          db = await models.ManagedDatabase.create({ applicationId: app.id, databaseName: mysql.database,
            encryptedPayload: encrypted.encryptedPayload, checksum: encrypted.checksum }, { transaction });
        }
        const credentials = decryptConfigPayload(db.encryptedPayload, process.env.INFRACODE_CONFIG_KEY, db.checksum);
        const managedEnv = mysqlEnvironment(mysql, credentials);
        snapshot = encryptConfigPayload({ ...(body.env || {}), ...managedEnv }, process.env.INFRACODE_CONFIG_KEY);
      }
      const config = await models.DeploymentConfig.create({ applicationId: app.id, ...snapshot, envKeys: JSON.stringify(snapshot.envKeys) }, { transaction });
      const id = randomUUID();
      const runtimeConfig = parseRuntimeConfig({ port: app.deploymentPort, envKeys: snapshot.envKeys });
      runtimeConfig.repositoryUrl = app.repositoryUrl;
      if (mysql) runtimeConfig.mysql = { ...mysql, applicationId: app.id };
      await models.Deployment.create({ id, applicationId: app.id, operationType: 'deploy', previousActiveDeploymentId: app.activeDeploymentId, requestedByUserId: req.user.id,
        branch: app.deploymentBranch, commitSha: '0'.repeat(40), imageTag: 'pending', imageRef: 'pending', containerName: buildContainerName(app.id, id), status: 'queued',
        runtimeConfig: JSON.stringify(runtimeConfig), configSecretRef: config.id, schemaCompatibility: 'unknown', idempotencyKey: key }, { transaction });
      await app.update({ activeOperationId: id, mysqlSettings: mysql ? JSON.stringify(mysql) : null }, { transaction });
      return { status: 202, id };
    });
    return res.status(result.status).json(result);
  };
}
module.exports = { createDeployController };
