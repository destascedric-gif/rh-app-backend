const express  = require('express');
const router   = express.Router();
const auth     = require('../middleware/auth');
const isAdmin  = require('../middleware/isAdmin');
const isAdminOrManager = require('../middleware/isAdminOrManager');
const validate = require('../middleware/validate');
const { createPresenceRuleSchema } = require('../validators/presenceRules.validators');
const ctrl     = require('../controllers/presenceRules.controller');

// Règles de présence par poste : réservées au gérant ; le responsable d'un
// magasin les lit (alertes de son planning)
router.use(auth);

router.get   ('/',    isAdminOrManager, ctrl.getPresenceRules);
router.post  ('/',    isAdmin, validate(createPresenceRuleSchema), ctrl.createPresenceRule);
router.delete('/:id', isAdmin, ctrl.deletePresenceRule);

module.exports = router;
