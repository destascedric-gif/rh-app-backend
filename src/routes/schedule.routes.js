const express  = require('express');
const router   = express.Router();
const auth     = require('../middleware/auth');
const isAdmin  = require('../middleware/isAdmin');
const validate = require('../middleware/validate');
const { createShiftSchema, updateShiftSchema } = require('../validators/schedule.validators');
const ctrl     = require('../controllers/schedule.controller');

router.use(auth);

// ── Employé ───────────────────────────────────────────
router.get('/my', ctrl.getMySchedule);              // Mon planning perso
router.get('/team', ctrl.getTeamSchedule);          // Planning de l'équipe, si le gérant l'autorise

// ── Admin ─────────────────────────────────────────────
router.get ('/admin',      isAdmin, ctrl.getAdminSchedule); // Planning tous employés
router.get ('/admin/pdf',  isAdmin, ctrl.getSchedulePdf);   // PDF du planning d'un mois (accès par entreprise)
router.post('/',           isAdmin, validate(createShiftSchema), ctrl.createShift);      // Créer un créneau
router.put ('/:id',        isAdmin, validate(updateShiftSchema), ctrl.updateShift);      // Modifier un créneau
router.delete('/:id',      isAdmin, ctrl.deleteShift);      // Supprimer un créneau

module.exports = router;
