const express  = require('express');
const router   = express.Router();
const auth     = require('../middleware/auth');
const isAdminOrManager = require('../middleware/isAdminOrManager');
const validate = require('../middleware/validate');
const {
  createWeekTemplateSchema, updateWeekTemplateSchema, applyWeekTemplateSchema, clearWeekSchema,
} = require('../validators/weekTemplates.validators');
const ctrl     = require('../controllers/weekTemplates.controller');

// Semaines types du planning : le gérant, et le responsable d'un magasin
// pour son magasin (le contrôleur impose son magasin)
router.use(auth, isAdminOrManager);

router.get   ('/',      ctrl.getWeekTemplates);
router.post  ('/apply', validate(applyWeekTemplateSchema), ctrl.applyWeekTemplate);
router.post  ('/clear', validate(clearWeekSchema), ctrl.clearWeek);
router.post  ('/',      validate(createWeekTemplateSchema), ctrl.createWeekTemplate);
router.put   ('/:id',   validate(updateWeekTemplateSchema), ctrl.updateWeekTemplate);
router.delete('/:id',   ctrl.deleteWeekTemplate);

module.exports = router;
