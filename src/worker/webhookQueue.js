'use strict';

const { randomUUID } = require('node:crypto');
const { buildContainerName, decryptConfigPayload, parseRuntimeConfig } = require('../api/utils/rollback');
const { canDeploy, sameRepository, successfulTemplate } = require('../api/utils/githubWebhook');

async function dispatchWebhookDeliveries(models, configKey) {
  const pending = await models.WebhookDelivery.findAll({ where: { status: 'pending' },
    include: [{ model: models.Application, as: 'application', attributes: [], required: true, where: { activeOperationId: null } }],
    order: [['sequence', 'ASC']], limit: 100 });
  for (const candidate of pending) {
    await models.sequelize.transaction(async transaction => {
      // Same application lock as manual deploy, rollback, webhook reception and settings.
      const app = await models.Application.findOne({ where: { id: candidate.applicationId }, transaction, lock: transaction.LOCK.UPDATE });
      const delivery = await models.WebhookDelivery.findOne({ where: { id: candidate.id, status: 'pending' }, transaction });
      if (!app || !delivery) return;
      const webhook = await models.ApplicationWebhook.findOne({ where: { applicationId: app.id }, transaction });
      const owner = await models.User.findOne({ where: { id: app.userId }, transaction });
      const ignore = reason => delivery.update({ status: 'ignored', reason }, { transaction });
      if (!webhook?.enabled || !owner || !canDeploy(owner.email)) return ignore('Deploy automático desativado ou proprietário sem autorização.');
      if (!sameRepository(delivery.repositoryUrl, app.repositoryUrl) || !sameRepository(webhook.repositoryUrl, app.repositoryUrl) || delivery.branch !== app.deploymentBranch || webhook.branch !== app.deploymentBranch) return ignore('Repositório ou branch alterados após o push.');
      if (app.activeOperationId) return; // Keep the delivery durable until the operation finishes.
      const template = await successfulTemplate(models, app, transaction);
      if (!template) return ignore('Deploy bem-sucedido com configuração reutilizável indisponível.');
      try { decryptConfigPayload(template.snapshot.encryptedPayload, configKey, template.snapshot.checksum); }
      catch { return ignore('Snapshot de configuração indisponível.'); }
      const runtime = parseRuntimeConfig({ ...template.runtime, port: app.deploymentPort });
      runtime.repositoryUrl = app.repositoryUrl;
      const id = randomUUID();
      await models.Deployment.create({ id, applicationId: app.id, operationType: 'deploy',
        previousActiveDeploymentId: app.activeDeploymentId, requestedByUserId: app.userId,
        branch: delivery.branch, commitSha: delivery.commitSha, imageTag: 'pending', imageRef: 'pending',
        containerName: buildContainerName(app.id, id), status: 'queued', runtimeConfig: JSON.stringify(runtime),
        configSecretRef: template.snapshot.id, schemaCompatibility: 'unknown',
        idempotencyKey: `github:${delivery.externalId}`,
        logs: `Deploy automático: push GitHub ${delivery.externalId}, commit ${delivery.commitSha}.`,
      }, { transaction });
      await app.update({ activeOperationId: id }, { transaction });
      await delivery.update({ status: 'queued', deploymentId: id }, { transaction });
    });
  }
}

module.exports = { dispatchWebhookDeliveries };
