'use strict';

// Only the disposable GitHub Actions database; never run against a VPS database.
if (process.env.GITHUB_ACTIONS !== 'true' || process.env.INFRACODE_WEBHOOK_INTEGRATION !== '1') throw new Error('Teste exclusivo do CI descartável.');
const assert = require('node:assert/strict');
const { randomBytes, randomUUID, createHmac } = require('node:crypto');
const models = require('../../models');
const { createApp } = require('../../server');
const { encryptConfigPayload } = require('../../utils/rollback');
const { dispatchWebhookDeliveries } = require('../../../worker/webhookQueue');

(async () => {
  process.env.INFRACODE_CONFIG_KEY = randomBytes(32).toString('hex');
  const email = `webhook-ci-${randomUUID()}@example.com`;
  process.env.INFRACODE_DEPLOY_USERS = email;
  const { app } = createApp({ models });
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const registration = await fetch(`${base}/api/auth/register`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, name: 'Webhook CI', password: randomBytes(24).toString('hex') }) });
    assert.equal(registration.status, 201);
    const cookie = registration.headers.get('set-cookie').split(';')[0];
    const user = (await registration.json()).user;
    const application = await models.Application.create({ userId: user.id, name: 'Webhook CI', repositoryUrl: 'https://github.com/org/site', deploymentBranch: 'main', deploymentPort: 80 });
    const config = await models.DeploymentConfig.create({ applicationId: application.id,
      ...encryptConfigPayload({ NODE_ENV: 'production' }, process.env.INFRACODE_CONFIG_KEY), envKeys: JSON.stringify(['NODE_ENV']) });
    const source = await models.Deployment.create({ applicationId: application.id, operationType: 'deploy', branch: 'main',
      requestedByUserId: user.id, commitSha: '1'.repeat(40), imageTag: 'infracode-ci:source', imageRef: `sha256:${'a'.repeat(64)}`,
      status: 'succeeded', configSecretRef: config.id,
      runtimeConfig: JSON.stringify({ port: 80, repositoryUrl: application.repositoryUrl, envKeys: ['NODE_ENV'] }) });
    await application.update({ activeDeploymentId: source.id });
    const configured = await fetch(`${base}/api/applications/${application.id}/webhook`, { method: 'PUT', headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled: true }) });
    assert.equal(configured.status, 200);
    const { secret, path } = await configured.json();
    const delivery = randomUUID();
    const commitSha = '2'.repeat(40);
    const body = JSON.stringify({ ref: 'refs/heads/main', after: commitSha,
      repository: { html_url: application.repositoryUrl, full_name: 'org/site' } });
    const headers = { 'Content-Type': 'application/json', 'X-GitHub-Event': 'push', 'X-GitHub-Delivery': delivery,
      'X-Hub-Signature-256': `sha256=${createHmac('sha256', secret).update(body).digest('hex')}` };
    const responses = await Promise.all([fetch(`${base}${path}`, { method: 'POST', headers, body }), fetch(`${base}${path}`, { method: 'POST', headers, body })]);
    assert.deepEqual(responses.map(response => response.status).sort(), [200, 202]);
    assert.equal(await models.WebhookDelivery.count({ where: { applicationId: application.id } }), 1);
    await application.update({ activeOperationId: source.id });
    await dispatchWebhookDeliveries(models, process.env.INFRACODE_CONFIG_KEY);
    assert.equal((await models.WebhookDelivery.findOne({ where: { applicationId: application.id } })).status, 'pending');
    await application.update({ activeOperationId: null });
    await Promise.all([dispatchWebhookDeliveries(models, process.env.INFRACODE_CONFIG_KEY), dispatchWebhookDeliveries(models, process.env.INFRACODE_CONFIG_KEY)]);
    const received = await models.WebhookDelivery.findOne({ where: { applicationId: application.id } });
    assert.equal(received.status, 'queued');
    const queued = await models.Deployment.findByPk(received.deploymentId);
    assert.equal(queued.commitSha, commitSha);
    assert.equal(queued.configSecretRef, config.id);
    assert.equal(await models.Deployment.count({ where: { applicationId: application.id } }), 2);
    await application.reload();
    assert.equal(application.activeOperationId, queued.id);
    console.log('Webhook com MySQL real: assinatura, deduplicação concorrente e fila transacional verificadas.');
  } finally {
    await new Promise(resolve => server.close(resolve));
    await models.sequelize.close();
  }
})().catch(error => { console.error('Falha na integração do webhook:', error.message); process.exitCode = 1; });
