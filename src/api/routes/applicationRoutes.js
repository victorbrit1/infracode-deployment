'use strict';

const { Router } = require('express');
const defaultApplicationController = require('../controllers/applicationController');
const defaultRollbackController = require('../controllers/rollbackController');
const defaultRequireAuth = require('../middlewares/requireAuth');
const { createDeployController } = require('../controllers/deployController');
const { createWebhookController } = require('../controllers/webhookController');

function createApplicationRoutes({
  applicationController = defaultApplicationController,
  rollbackController = defaultRollbackController,
  requireAuth = defaultRequireAuth,
  requestDeploy = createDeployController(),
  webhookController = createWebhookController(require('../models')),
} = {}) {
  const router = Router();

  router.use(requireAuth);
  router.post('/', applicationController.create);
  router.get('/', applicationController.list);
  router.get('/:id', applicationController.show);
  router.put('/:id', applicationController.update);
  router.put('/:id/deploy-config', applicationController.configureDeploy);
  router.get('/:id/webhook', webhookController.show);
  router.put('/:id/webhook', webhookController.configure);
  router.get('/:id/deployments', rollbackController.listDeployments);
  router.post('/:id/deployments', requestDeploy);
  router.get('/:id/deployments/:deploymentId', rollbackController.showDeployment);
  router.post('/:id/rollbacks', rollbackController.requestRollback);
  router.delete('/:id', applicationController.remove);

  return router;
}

const router = createApplicationRoutes();

module.exports = router;
module.exports.createApplicationRoutes = createApplicationRoutes;
