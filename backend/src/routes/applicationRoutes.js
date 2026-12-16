const { Router } = require('express');
const applicationController = require('../controllers/applicationController');

const router = Router();

router.post('/', applicationController.create);
router.get('/', applicationController.list);
router.get('/:id', applicationController.show);
router.put('/:id', applicationController.update);

module.exports = router;
