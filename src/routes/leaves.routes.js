const express  = require('express');
const router   = express.Router();
const auth     = require('../middleware/auth');
const isAdmin  = require('../middleware/isAdmin');
const isAdminOrManager = require('../middleware/isAdminOrManager');
const validate = require('../middleware/validate');
const { submitRequestSchema, reviewRequestSchema } = require('../validators/leaves.validators');
const ctrl     = require('../controllers/leaves.controller');

router.use(auth); // Toutes les routes nécessitent d'être connecté

// ── Employé ───────────────────────────────────────────
router.get ('/balance',                  ctrl.getMyBalance);    // Mon solde
router.get ('/my-requests',             ctrl.getMyRequests);   // Mes demandes
router.post('/request',                 validate(submitRequestSchema), ctrl.submitRequest);   // Soumettre une demande
router.get ('/notifications',           ctrl.getNotifications); // Mes notifications
router.patch('/notifications/read-all', ctrl.markAllRead);     // Marquer tout lu

// ── Admin ─────────────────────────────────────────────
router.get  ('/admin/requests',          isAdminOrManager, ctrl.getAllRequests);      // Toutes les demandes
router.patch('/admin/requests/:id',      isAdminOrManager, validate(reviewRequestSchema), ctrl.reviewRequest);       // Approuver / refuser
router.get  ('/admin/balances',          isAdminOrManager, ctrl.getAllBalances);      // Soldes CP de toute l'équipe
router.get  ('/admin/balances/:userId',  isAdminOrManager, ctrl.getEmployeeBalance);  // Solde d'un employé

module.exports = router;
