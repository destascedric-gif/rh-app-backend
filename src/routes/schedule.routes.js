const express  = require('express');
const router   = express.Router();
const auth     = require('../middleware/auth');
const isAdminOrManager = require('../middleware/isAdminOrManager');
const validate = require('../middleware/validate');
const { createShiftSchema, updateShiftSchema } = require('../validators/schedule.validators');
const ctrl     = require('../controllers/schedule.controller');

router.use(auth);

// ── Employé ───────────────────────────────────────────
router.get('/my', ctrl.getMySchedule);              // Mon planning perso
router.get('/team', ctrl.getTeamSchedule);          // Planning de l'équipe, si le gérant l'autorise

// ── Admin (et responsable de magasin, limité à son magasin) ──
router.get ('/admin',      isAdminOrManager, ctrl.getAdminSchedule); // Planning tous employés
router.get ('/admin/pdf',  isAdminOrManager, ctrl.getSchedulePdf);   // PDF du planning d'un mois
router.post('/',           isAdminOrManager, validate(createShiftSchema), ctrl.createShift);      // Créer un créneau
router.put ('/:id',        isAdminOrManager, validate(updateShiftSchema), ctrl.updateShift);      // Modifier un créneau
router.delete('/:id',      isAdminOrManager, ctrl.deleteShift);      // Supprimer un créneau

module.exports = router;
