'use strict';

const { Router } = require('express');
const defaultAuthController = require('../controllers/authController');

function createAuthRoutes(authController = defaultAuthController) {
  const router = Router();

  router.post('/register', authController.register);
  router.post('/login', authController.login);
  router.get('/me', authController.me);
  router.get('/session', authController.me);
  router.post('/logout', authController.logout);
  router.get('/history', authController.history);

  return router;
}

const router = createAuthRoutes();

module.exports = router;
module.exports.createAuthRoutes = createAuthRoutes;
