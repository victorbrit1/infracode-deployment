const { Router } = require('express');
const applicationController = require('../controllers/applicationController');
const requireAuth = require('../middlewares/requireAuth');

const router = Router();

router.use(requireAuth);
router.post('/', applicationController.create);
router.get('/', applicationController.list);
router.get('/:id', applicationController.show);
router.put('/:id', applicationController.update);
router.put('/:id/deploy-config', applicationController.configureDeploy);
router.delete('/:id', applicationController.remove);

module.exports = router;
