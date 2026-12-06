const express  = require('express');
const rateLimit = require('express-rate-limit');
const router   = express.Router();
const auth     = require('../middleware/auth');
const isAdmin  = require('../middleware/isAdmin');
const isAdminOrManager = require('../middleware/isAdminOrManager');
const { isQrClockEnabled } = require('../services/clock.service');
const ctrl     = require('../controllers/clock.controller');

// Pointage par QR code (6 déc. 2026) : fonction réservée aux entreprises
// activées dans le pilotage (interrupteur « Pointage QR »). Le scan fait sa
// propre vérification (message adapté sur le téléphone du salarié).
const requireQrClock = async (req, res, next) => {
  try {
    if (!(await isQrClockEnabled(req.user.companyId))) {
      return res.status(403).json({ message: "Le pointage par QR code n'est pas activé pour votre entreprise." });
    }
    next();
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Erreur serveur.' });
  }
};

// Scans : 40 par quart d'heure et par salarié, largement assez
const scanLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 40,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => `clock-${req.user?.id ?? req.ip}`,
  validate: { keyGeneratorIpFallback: false },
  message: { message: 'Trop de scans. Réessayez dans quelques minutes.' },
});

router.use(auth);

router.post ('/scan', scanLimiter, ctrl.scan);
router.post ('/undo', scanLimiter, ctrl.undo);
router.get  ('/settings', isAdmin, requireQrClock, ctrl.getSettings);
router.put  ('/settings', isAdmin, requireQrClock, ctrl.updateSettings);
router.post ('/sites/:siteId/renew', isAdmin, requireQrClock, ctrl.renew);
router.get  ('/sites/:siteId/poster', isAdmin, requireQrClock, ctrl.poster);
// Liste vide (pas d'erreur) quand la fonction est coupée : la cloche la lit sur chaque page
router.get  ('/alerts', isAdminOrManager, ctrl.alerts);
router.patch('/alerts/:timesheetId/seen', isAdminOrManager, requireQrClock, ctrl.seen);
// « Mettre le planning à l'heure pointée » : aperçu puis application
router.get  ('/alerts/:timesheetId/adjust', isAdminOrManager, requireQrClock, ctrl.adjust);
router.post ('/alerts/:timesheetId/adjust', isAdminOrManager, requireQrClock, ctrl.adjust);

module.exports = router;
