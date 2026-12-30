'use strict';

const { randomBytes } = require('node:crypto');
const { isValidUuid, encryptConfigPayload, decryptConfigPayload } = require('../utils/rollback');
const { canDeploy, validSignature, sameRepository, successfulTemplate } = require('../utils/githubWebhook');

function createWebhookController(models) {
  const pathFor = id => `/api/webhooks/github/${id}`;
  const configKey = () => process.env.INFRACODE_CONFIG_KEY;
  async function serialize(app, webhook, transaction) {
    const lastDelivery = await models.WebhookDelivery.findOne({ where: { applicationId: app.id }, order: [['sequence', 'DESC']], transaction });
    const configurationChanged = Boolean(webhook && (!sameRepository(webhook.repositoryUrl, app.repositoryUrl) || webhook.branch !== app.deploymentBranch));
    return {
      enabled: Boolean(webhook?.enabled && !configurationChanged), configurationChanged, path: pathFor(app.id),
      branch: app.deploymentBranch, secretConfigured: Boolean(webhook),
      lastDelivery: lastDelivery ? {
        id: lastDelivery.externalId, commitSha: lastDelivery.commitSha, status: lastDelivery.status,
        reason: lastDelivery.reason, deploymentId: lastDelivery.deploymentId, createdAt: lastDelivery.createdAt,
      } : null,
    };
  }
  return {
    async show(req, res) {
      if (!isValidUuid(req.params.id)) return res.status(404).json({ error: 'Aplicação não encontrada.' });
      const app = await models.Application.findOne({ where: { id: req.params.id, userId: req.user.id } });
      if (!app) return res.status(404).json({ error: 'Aplicação não encontrada.' });
      const webhook = await models.ApplicationWebhook.findOne({ where: { applicationId: app.id } });
      return res.json(await serialize(app, webhook));
    },
    async configure(req, res) {
      if (!isValidUuid(req.params.id)) return res.status(404).json({ error: 'Aplicação não encontrada.' });
      const { enabled, rotateSecret = false } = req.body || {};
      if (typeof enabled !== 'boolean' || typeof rotateSecret !== 'boolean') return res.status(400).json({ error: 'Informe enabled e rotateSecret como booleanos.' });
      const result = await models.sequelize.transaction(async transaction => {
        const app = await models.Application.findOne({ where: { id: req.params.id, userId: req.user.id }, transaction, lock: transaction.LOCK.UPDATE });
        if (!app) return { status: 404, error: 'Aplicação não encontrada.' };
        if ((enabled || rotateSecret) && !canDeploy(req.user.email)) return { status: 403, error: 'Seu usuário não está autorizado a publicar aplicações nesta VPS.' };
        if ((enabled || rotateSecret) && (configKey() || '').length < 32) return { status: 503, error: 'Chave de snapshots não configurada na VPS.' };
        if (enabled && !await successfulTemplate(models, app, transaction)) return { status: 409, error: 'Conclua um deploy manual deste repositório antes de ativar o deploy automático.' };
        let webhook = await models.ApplicationWebhook.findOne({ where: { applicationId: app.id }, transaction });
        let secret;
        if ((enabled && !webhook) || rotateSecret) secret = randomBytes(32).toString('hex');
        const fields = { enabled, repositoryUrl: app.repositoryUrl, branch: app.deploymentBranch };
        if (secret) {
          const encrypted = encryptConfigPayload({ WEBHOOK_SECRET: secret }, configKey());
          Object.assign(fields, { encryptedPayload: encrypted.encryptedPayload, checksum: encrypted.checksum });
        }
        if (webhook) await webhook.update(fields, { transaction });
        else if (secret) webhook = await models.ApplicationWebhook.create({ applicationId: app.id, ...fields }, { transaction });
        // Revocation is durable: re-enabling cannot resurrect old accepted pushes.
        if (!enabled || rotateSecret) await models.WebhookDelivery.update({ status: 'ignored', reason: 'Webhook desativado ou segredo substituído.' }, { where: { applicationId: app.id, status: 'pending' }, transaction });
        return { status: 200, ...await serialize(app, webhook, transaction), ...(secret ? { secret } : {}) };
      });
      return res.status(result.status).json(result);
    },
    async receive(req, res) {
      if (!isValidUuid(req.params.id)) return res.status(404).json({ error: 'Webhook não encontrado.' });
      if (!Buffer.isBuffer(req.body)) return res.status(415).json({ error: 'Use Content-Type: application/json.' });
      const result = await models.sequelize.transaction(async transaction => {
        const app = await models.Application.findOne({ where: { id: req.params.id }, transaction, lock: transaction.LOCK.UPDATE });
        if (!app) return { status: 404, error: 'Webhook não encontrado.' };
        const webhook = await models.ApplicationWebhook.findOne({ where: { applicationId: app.id }, transaction });
        if (!webhook) return { status: 404, error: 'Webhook não encontrado.' };
        let secret;
        try { secret = decryptConfigPayload(webhook.encryptedPayload, configKey(), webhook.checksum).WEBHOOK_SECRET; }
        catch { return { status: 503, error: 'Configuração do webhook indisponível.' }; }
        if (!validSignature(req.body, req.headers['x-hub-signature-256'], secret)) return { status: 401, error: 'Assinatura do webhook inválida.' };
        let payload;
        try { payload = JSON.parse(req.body.toString('utf8')); } catch { return { status: 400, error: 'JSON inválido.' }; }
        if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return { status: 400, error: 'Payload inválido.' };
        const event = req.headers['x-github-event'];
        if (event === 'ping') return { status: 200, message: 'Webhook validado.', enabled: webhook.enabled };
        if (event !== 'push') return { status: 200, ignored: true, reason: 'Evento não suportado.' };
        if (!webhook.enabled) return { status: 200, ignored: true, reason: 'Deploy automático desativado.' };
        if (!sameRepository(webhook.repositoryUrl, app.repositoryUrl) || webhook.branch !== app.deploymentBranch) return { status: 200, ignored: true, reason: 'Repositório ou branch alterados. Salve novamente a configuração do webhook.' };
        if (!sameRepository(payload.repository?.html_url, app.repositoryUrl) ||
          typeof payload.repository?.full_name !== 'string' ||
          !sameRepository(`https://github.com/${payload.repository.full_name}`, app.repositoryUrl)) return { status: 403, error: 'Repositório diferente do configurado.' };
        if (payload.ref !== `refs/heads/${app.deploymentBranch}` || payload.deleted === true) return { status: 200, ignored: true, reason: 'Branch diferente ou excluída.' };
        if (typeof payload.after !== 'string' || !/^[a-f0-9]{40}$/.test(payload.after) || /^0+$/.test(payload.after)) return { status: 400, error: 'Commit inválido.' };
        if (!isValidUuid(req.headers['x-github-delivery'])) return { status: 400, error: 'X-GitHub-Delivery inválido.' };
        const externalId = req.headers['x-github-delivery'].trim().toLowerCase();
        const owner = await models.User.findOne({ where: { id: app.userId }, transaction });
        if (!owner || !canDeploy(owner.email)) return { status: 403, error: 'Proprietário sem autorização para deploy.' };
        const existing = await models.WebhookDelivery.findOne({ where: { applicationId: app.id, externalId }, transaction });
        if (existing) return { status: 200, duplicate: true, deliveryId: existing.id, deploymentId: existing.deploymentId };
        const delivery = await models.WebhookDelivery.create({ applicationId: app.id, externalId, commitSha: payload.after,
          repositoryUrl: app.repositoryUrl, branch: app.deploymentBranch, status: 'pending' }, { transaction });
        return { status: 202, deliveryId: delivery.id, message: 'Push recebido e salvo para deploy automático.' };
      });
      return res.status(result.status).json(result);
    },
  };
}

module.exports = { createWebhookController };
