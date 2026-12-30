'use strict';

require('dotenv').config();

const path = require('path');
const express = require('express');
const cors = require('cors');
const defaultModels = require('./models');
const { createAuthController } = require('./controllers/authController');
const { createAuthRoutes } = require('./routes/authRoutes');
const { createRequireAuth } = require('./middlewares/requireAuth');
const { createApplicationController } = require('./controllers/applicationController');
const { createRollbackController } = require('./controllers/rollbackController');
const { createDeployController } = require('./controllers/deployController');
const { createApplicationRoutes } = require('./routes/applicationRoutes');
const { createWebhookController } = require('./controllers/webhookController');

const FRONT_DIR = path.resolve(__dirname, '..', 'front');

function createApp({
  models = defaultModels,
  sessionTtlMs,
  rememberSessionTtlMs,
  frontendOrigin = process.env.FRONTEND_ORIGIN || 'http://127.0.0.1:5173',
} = {}) {
  const app = express();
  const authController = createAuthController(models, { sessionTtlMs, rememberSessionTtlMs });
  const authRoutes = createAuthRoutes(authController);
  const requireAuth = createRequireAuth(models);
  const webhookController = createWebhookController(models);
  const applicationController = createApplicationController(models);
  const rollbackController = createRollbackController(models);
  const applicationRoutes = createApplicationRoutes({
    applicationController,
    rollbackController,
    requireAuth,
    requestDeploy: createDeployController(models),
    webhookController,
  });

  app.use(
    cors({
      origin: frontendOrigin,
      credentials: true,
    }),
  );

  app.use('/api', (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    next();
  });

  app.post('/api/webhooks/github/:id', express.raw({ type: 'application/json', limit: '2mb', inflate: false }), webhookController.receive);
  app.use(express.json({ limit: '10kb' }));

  const healthHandler = async (req, res) => {
    await models.sequelize.authenticate();
    return res.json({ status: 'ok', ok: true, database: 'mysql' });
  };

  app.get('/health', healthHandler);
  app.get('/api/health', healthHandler);
  app.get('/api/deploy-readiness', requireAuth, async (req, res) => {
    const reasons = [];
    if ((process.env.INFRACODE_CONFIG_KEY || '').length < 32) reasons.push('Chave de snapshots não configurada na VPS.');
    const allowed = (process.env.INFRACODE_DEPLOY_USERS || '').split(',').map((value) => value.trim());
    if (!allowed.includes(req.user.email)) reasons.push('Seu e-mail não está autorizado a publicar aplicações nesta VPS.');
    let workerActive = false;
    try {
      const [rows] = await models.sequelize.query("SELECT IS_USED_LOCK('infracode-worker-v1') AS owner");
      workerActive = Boolean(rows[0]?.owner);
    } catch { /* Indisponibilidade é informada na resposta, sem expor dados de conexão. */ }
    if (!workerActive) reasons.push('Worker de deploy não está ativo.');
    res.setHeader('Cache-Control', 'no-store');
    return res.json({ ready: reasons.length === 0, reasons, workerActive });
  });
  app.use('/api/auth', authRoutes);
  app.use('/api/applications', applicationRoutes);

  app.use('/api', (req, res) => res.status(404).json({ error: 'Rota não encontrada.' }));

  app.use(express.static(FRONT_DIR));

  app.use((req, res) => res.status(404).json({ error: 'Rota não encontrada.' }));

  app.use((err, req, res, next) => {
    if (err.type === 'entity.parse.failed') {
      return res.status(400).json({ error: 'JSON inválido.' });
    }
    if (err.type === 'entity.too.large') {
      return res.status(413).json({ error: 'Corpo da requisição excede o limite permitido.' });
    }
    if (err.type === 'encoding.unsupported') {
      return res.status(415).json({ error: 'Codificação do corpo não suportada.' });
    }
    console.error(err);
    return res.status(500).json({ error: 'Erro interno ao processar a requisição.' });
  });

  return { app, authController };
}

async function startServer({
  port = Number(process.env.PORT || 3000),
  host = process.env.HOST || '127.0.0.1',
  models = defaultModels,
  seedDemo = true,
} = {}) {
  await models.sequelize.authenticate();

  const { app, authController } = createApp({ models });
  if (seedDemo) {
    await authController.ensureDemoUser();
  }

  const server = await new Promise((resolve) => {
    const instance = app.listen(port, host, () => resolve(instance));
  });

  console.log(`InfraCode API disponível em http://${host}:${port}`);
  return { app, server, authController };
}

if (require.main === module) {
  startServer().catch((error) => {
    console.error('Não foi possível conectar ao MySQL. Confira o .env e se o MySQL está rodando.');
    console.error(error.message);
    process.exit(1);
  });
}

module.exports = { createApp, startServer };
