const express  = require('express');
const router   = express.Router();
const auth     = require('../middleware/auth');
const isAdminOrManager = require('../middleware/isAdminOrManager');
const validate = require('../middleware/validate');
const { confirmContractSchema, generateSchema, applySchema } = require('../validators/aiPlanning.validators');
const ctrl     = require('../controllers/aiPlanning.controller');

// Planning généré par IA : réservé au gérant (et, avec plusieurs magasins,
// au responsable pour son magasin : décision de Cédric du 5 déc. 2026), et
// aux entreprises qui y ont accès (company.ai_planning_enabled)
router.use(auth, isAdminOrManager, ctrl.requireAiAccess);

router.get ('/facts',            ctrl.getFacts);
router.get ('/usage',            ctrl.getUsage);                             // générations utilisées ce mois-ci
router.post('/confirm-contract', validate(confirmContractSchema), ctrl.confirmContract);
router.post('/generate',         validate(generateSchema), ctrl.generate);   // proposition, rien n'est écrit
router.post('/apply',            validate(applySchema), ctrl.apply);         // écrit la proposition validée

module.exports = router;
