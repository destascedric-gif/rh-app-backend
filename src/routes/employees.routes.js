const express  = require('express');
const router   = express.Router();
const auth     = require('../middleware/auth');
const isAdmin  = require('../middleware/isAdmin');
const isAdminOrManager = require('../middleware/isAdminOrManager');
const validate = require('../middleware/validate');
const {
  updateEmployeeSchema,
  addDocumentSchema,
  timesheetSchema,
  updateTimesheetSchema,
  reviewTimesheetSchema,
  reorderEmployeesSchema,
} = require('../validators/employees.validators');
const ctrl     = require('../controllers/employees.controller');

// Toutes les routes nécessitent d'être connecté
router.use(auth);

// ── Auto-service pointage (l'employé gère ses propres heures) ──
// Déclarées avant "/:id" pour ne pas être capturées par ce paramètre.
router.get   ('/me',                           ctrl.getMe);   // Ma fiche (page « Mon compte »)
router.get   ('/me/timesheets',                ctrl.getMyTimesheets);
router.post  ('/me/timesheets',                validate(timesheetSchema), ctrl.addMyTimesheet);
router.put   ('/me/timesheets/:timesheetId',   validate(updateTimesheetSchema), ctrl.updateMyTimesheet);
router.delete('/me/timesheets/:timesheetId',   ctrl.deleteMyTimesheet);

// Pointages en attente de validation, toute l'entreprise (tableau de bord)
router.get   ('/timesheets/pending', isAdminOrManager, ctrl.getPendingTimesheets);
// Pointages de l'équipe sur une semaine (page « Pointages », 7 déc. 2026)
router.get   ('/timesheets/week', isAdminOrManager, ctrl.getWeekTimesheets);

// ── Liste & fiche ──────────────────────────────────────
router.get   ('/',    isAdminOrManager, ctrl.getEmployees);        // Liste tous les employés
// Déclarée avant "/:id" pour ne pas être capturée par ce paramètre.
router.put   ('/order', isAdmin, validate(reorderEmployeesSchema), ctrl.reorderEmployees); // Ordre dans le planning
router.get   ('/:id', isAdmin, ctrl.getEmployee);         // Fiche détaillée
router.put   ('/:id', isAdmin, validate(updateEmployeeSchema), ctrl.updateEmployee); // Modifier la fiche
router.get   ('/:id/departure', isAdmin, ctrl.getDepartureInfo); // A-t-il travaillé ? (date de départ à demander)
router.delete('/:id', isAdmin, ctrl.deactivateEmployee);  // Désactiver (soft delete), avec la date de départ
router.delete('/:id/permanent', isAdmin, ctrl.deleteEmployeePermanently); // Supprimer une fiche vide (créée par erreur)
router.put   ('/:id/reactivate', isAdmin, ctrl.reactivateEmployee); // Réactiver

// ── Onglets de la fiche ───────────────────────────────
router.get   ('/:id/documents',  isAdmin, ctrl.getDocuments);  // Documents
router.post  ('/:id/documents',  isAdmin, validate(addDocumentSchema), ctrl.addDocument);   // Ajouter un doc
router.get   ('/:id/timesheets', isAdmin, ctrl.getTimesheets); // Pointage
router.post  ('/:id/timesheets', isAdmin, validate(timesheetSchema), ctrl.addTimesheet);  // Ajouter une entrée
router.put   ('/:id/timesheets/:timesheetId', isAdmin, validate(updateTimesheetSchema), ctrl.updateTimesheet); // Modifier une entrée
router.delete('/:id/timesheets/:timesheetId', isAdmin, ctrl.deleteTimesheet); // Supprimer une entrée
router.patch ('/:id/timesheets/:timesheetId/status', isAdminOrManager, validate(reviewTimesheetSchema), ctrl.reviewTimesheet); // Valider/refuser
router.get   ('/:id/monthly-summary', isAdmin, ctrl.getMonthlySummary); // Récap mensuel

module.exports = router;
