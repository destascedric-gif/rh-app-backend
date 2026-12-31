const express  = require('express');
const router   = express.Router();
const auth     = require('../middleware/auth');
const isAdmin  = require('../middleware/isAdmin');
const validate = require('../middleware/validate');
const {
  createItemSchema, updateItemSchema, sendRecapSchema, recapSettingsSchema,
} = require('../validators/recap.validators');
const ctrl     = require('../controllers/recap.controller');

// Récap de paie pour l'expert-comptable (6 déc. 2026) : réservé au gérant
// (le responsable d'un magasin n'a pas accès à la paie)
router.use(auth, isAdmin);

router.get   ('/',           ctrl.getRecap);       // ?month=2026-11
router.get   ('/pdf',        ctrl.downloadPdf);    // ?month=2026-11[&version=1][&inline=1]
router.get   ('/xlsx',       ctrl.downloadXlsx);   // ?month=2026-11[&version=1]
router.get   ('/silae/:file', ctrl.downloadSilae); // heures | acomptes | variables ?month=2026-11[&version=1]
router.post  ('/items',      validate(createItemSchema), ctrl.createItem);
router.put   ('/items/:id',  validate(updateItemSchema), ctrl.updateItem);
router.delete('/items/:id',  ctrl.deleteItem);
router.post  ('/send',       validate(sendRecapSchema), ctrl.sendRecap);
router.get   ('/settings',   ctrl.getRecapSettings);
router.put   ('/settings',   validate(recapSettingsSchema), ctrl.updateRecapSettings);

module.exports = router;
