const { z } = require('zod');
const { requiredString } = require('./common');
const { HEX_COLOR } = require('../services/shiftColors');

// Champ texte facultatif : '' ou null = effacé (null), absent = inchangé
const clearable = (schema) => z.preprocess(
  (val) => (typeof val === 'string' && val.trim() === '' ? null : val),
  schema.nullable().optional()
);

// Fiche d'un magasin (Paramètres → Magasins). En modification, un champ
// absent garde sa valeur ; un champ vidé est effacé (sauf le nom).
const siteFields = {
  name:      requiredString('Le nom du magasin').pipe(z.string().max(60, 'Nom trop long (60 caractères au plus).')),
  address:   clearable(z.string().trim().max(255, 'Adresse trop longue (255 caractères au plus).')),
  // SIRET : 14 chiffres, espaces acceptés à la saisie
  siret:     clearable(z.string().transform((v) => v.replace(/\s/g, ''))
    .pipe(z.string().regex(/^\d{14}$/, 'Le SIRET doit faire 14 chiffres.'))),
  color:     clearable(z.string().regex(HEX_COLOR, 'Couleur invalide.')),
  openDays:  z.string({ error: 'Jours d\'ouverture invalides.' })
    .regex(/^[01]{7}$/, 'Jours d\'ouverture invalides.')
    .refine((v) => v.includes('1'), 'Cochez au moins un jour d\'ouverture.')
    .optional(),
  managerId: clearable(z.string().uuid('Responsable invalide.')),
};

const createSiteSchema = z.object(siteFields);
const updateSiteSchema = z.object({ ...siteFields, name: siteFields.name.optional() });

// Magasin d'un salarié (fiche salarié, invitation). siteId : '' ou null =
// magasin principal de l'entreprise ; absent = inchangé.
const userSiteFields = {
  siteId:        clearable(z.string().uuid('Magasin invalide.')),
  backupSiteIds: z.array(z.string().uuid('Magasin invalide.'), { error: 'Magasins de renfort invalides.' })
    .max(50, 'Trop de magasins.').optional(),
};

module.exports = { createSiteSchema, updateSiteSchema, userSiteFields };
