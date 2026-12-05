const express  = require('express');
const router   = express.Router();
const auth     = require('../middleware/auth');
const isAdmin  = require('../middleware/isAdmin');
const validate = require('../middleware/validate');
const { createSiteSchema, updateSiteSchema } = require('../validators/sites.validators');
const ctrl     = require('../controllers/sites.controller');

// Magasins (multi-magasins, 5 déc. 2026) : réservés au gérant
router.use(auth, isAdmin);

router.get   ('/',    ctrl.getSites);
router.post  ('/',    validate(createSiteSchema), ctrl.createSite);
router.put   ('/:id', validate(updateSiteSchema), ctrl.updateSite);
router.delete('/:id', ctrl.deleteSite);

module.exports = router;
