const express  = require('express');
const router   = express.Router();
const auth     = require('../middleware/auth');
const isOwner  = require('../middleware/isOwner');
const validate = require('../middleware/validate');
const { authLimiter } = require('../middleware/rateLimit');
const { ownerSetupSchema } = require('../validators/owner.validators');
const { creditEventSchema } = require('../validators/owner.ai.validators');
const ctrl     = require('../controllers/owner.controller');

// Choix du mot de passe depuis le lien reçu par e-mail (sans session)
router.post('/setup', authLimiter, validate(ownerSetupSchema), ctrl.setupPassword);

// Page de pilotage : propriétaire d'Orgaly uniquement
router.get('/stats', auth, isOwner, ctrl.getStats);
router.get('/activity', auth, isOwner, ctrl.getActivity);
router.get('/health', auth, isOwner, ctrl.getHealth);
router.get('/health/history', auth, isOwner, ctrl.getHealthHistory);
router.get('/companies/:id', auth, isOwner, ctrl.getCompany);
// Interrupteur de l'option « IA avancée » d'une entreprise
router.patch('/companies/:id/ai', auth, isOwner, ctrl.setCompanyAi);
// Interrupteur « Paie » d'une entreprise (paie sur demande, 2 déc. 2026)
router.patch('/companies/:id/payroll', auth, isOwner, ctrl.setCompanyPayroll);
router.patch('/companies/:id/multi-site', auth, isOwner, ctrl.setCompanyMultiSite);
router.patch('/companies/:id/qr-clock', auth, isOwner, ctrl.setCompanyQrClock);
// Fermeture du compte à la demande du client : suppression définitive (4 déc. 2026)
router.delete('/companies/:id', auth, isOwner, ctrl.removeCompany);
// Intelligence artificielle (dépenses, crédit estimé) et visites du site
router.get('/ai', auth, isOwner, ctrl.getAi);
router.post('/ai/credit', auth, isOwner, validate(creditEventSchema), ctrl.addAiCredit);
router.delete('/ai/credit/:id', auth, isOwner, ctrl.deleteAiCredit);
router.get('/visits', auth, isOwner, ctrl.getVisits);

// Double authentification du compte propriétaire (28 nov. 2026)
const security = require('../controllers/ownerSecurity.controller');
const { codeSchema } = require('../validators/owner.validators');
router.get('/2fa', auth, isOwner, security.getStatus);
router.post('/2fa/setup', auth, isOwner, security.startSetup);
router.post('/2fa/enable', authLimiter, auth, isOwner, validate(codeSchema), security.enable);
router.post('/2fa/disable', authLimiter, auth, isOwner, validate(codeSchema), security.disable);

module.exports = router;
