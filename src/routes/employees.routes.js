const express  = require('express');
const router   = express.Router();
const auth     = require('../middleware/auth');
const isAdmin  = require('../middleware/isAdmin');
const isAdminOrManager = require('../middleware/isAdminOrManager');
const validate = require('../middleware/validate');
const requirePayroll = require('../middleware/requirePayroll');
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

// ── Liste & fiche ──────────────────────────────────────
router.get   ('/',    isAdminOrManager, ctrl.getEmployees);        // Liste tous les employés
// Déclarée avant "/:id" pour ne pas être capturée par ce paramètre.
router.put   ('/order', isAdmin, validate(reorderEmployeesSchema), ctrl.reorderEmployees); // Ordre dans le planning
router.get   ('/:id', isAdmin, ctrl.getEmployee);         // Fiche détaillée
router.put   ('/:id', isAdmin, validate(updateEmployeeSchema), ctrl.updateEmployee); // Modifier la fiche
router.delete('/:id', isAdmin, ctrl.deactivateEmployee);  // Désactiver (soft delete)
router.put   ('/:id/reactivate', isAdmin, ctrl.reactivateEmployee); // Réactiver

// ── Onglets de la fiche ───────────────────────────────
router.get   ('/:id/payslips',   isAdmin, requirePayroll, ctrl.getPayslips);   // Bulletins de paie (si la paie est activée)
router.get   ('/:id/documents',  isAdmin, ctrl.getDocuments);  // Documents
router.post  ('/:id/documents',  isAdmin, validate(addDocumentSchema), ctrl.addDocument);   // Ajouter un doc
router.get   ('/:id/timesheets', isAdmin, ctrl.getTimesheets); // Pointage
router.post  ('/:id/timesheets', isAdmin, validate(timesheetSchema), ctrl.addTimesheet);  // Ajouter une entrée
router.put   ('/:id/timesheets/:timesheetId', isAdmin, validate(updateTimesheetSchema), ctrl.updateTimesheet); // Modifier une entrée
router.delete('/:id/timesheets/:timesheetId', isAdmin, ctrl.deleteTimesheet); // Supprimer une entrée
router.patch ('/:id/timesheets/:timesheetId/status', isAdminOrManager, validate(reviewTimesheetSchema), ctrl.reviewTimesheet); // Valider/refuser
router.get   ('/:id/monthly-summary', isAdmin, ctrl.getMonthlySummary); // Récap mensuel

module.exports = router;
