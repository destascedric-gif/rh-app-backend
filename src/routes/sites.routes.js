const express  = require('express');
const router   = express.Router();
const auth     = require('../middleware/auth');
const isAdmin  = require('../middleware/isAdmin');
const isAdminOrManager = require('../middleware/isAdminOrManager');
const validate = require('../middleware/validate');
const { createSiteSchema, updateSiteSchema } = require('../validators/sites.validators');
const ctrl     = require('../controllers/sites.controller');

// Magasins (multi-magasins, 5 déc. 2026) : réservés au gérant ; le responsable
// d'un magasin lit seulement la liste (noms, couleurs, jours d'ouverture)
router.use(auth);

router.get   ('/',    isAdminOrManager, ctrl.getSites);
router.post  ('/',    isAdmin, validate(createSiteSchema), ctrl.createSite);
router.put   ('/:id', isAdmin, validate(updateSiteSchema), ctrl.updateSite);
router.delete('/:id', isAdmin, ctrl.deleteSite);

module.exports = router;
