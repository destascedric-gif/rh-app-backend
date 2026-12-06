const { z } = require('zod');

// Récap de paie pour l'expert-comptable (6 déc. 2026)

const MONTH = z.string({ error: 'Mois invalide.' }).regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Mois invalide.');

// '' ou null = rien
const optionalText = (max, label) => z.preprocess(
  (v) => (typeof v === 'string' && v.trim() === '' ? null : v),
  z.string({ error: `${label} invalide.` }).trim().max(max, `${label} : ${max} caractères au plus.`).nullable().optional()
);
const optionalAmount = z.preprocess(
  (v) => (v === '' || v === null || v === undefined ? null : typeof v === 'string' ? v.replace(',', '.').replace(/\s/g, '') : v),
  z.coerce.number({ error: 'Montant invalide.' })
    .positive('Le montant doit être supérieur à 0.')
    .max(100000, 'Montant trop élevé.')
    .transform((n) => Math.round(n * 100) / 100)
    .nullable()
);

// Prime : libellé + montant brut ; acompte : montant net versé (+ précision) ;
// remarque : un texte libre
const itemBase = z.object({
  kind:   z.enum(['prime', 'acompte', 'remarque'], { error: 'Type invalide.' }),
  label:  optionalText(120, 'Libellé'),
  amount: optionalAmount,
  note:   optionalText(300, 'Remarque'),
});
const checkItem = (v, ctx) => {
  if (v.kind === 'prime' && !v.label) ctx.addIssue({ code: 'custom', message: 'Indiquez le nom de la prime.' });
  if (v.kind !== 'remarque' && !v.amount) ctx.addIssue({ code: 'custom', message: 'Indiquez le montant.' });
  if (v.kind === 'remarque' && !v.note) ctx.addIssue({ code: 'custom', message: 'Écrivez la remarque.' });
};

const createItemSchema = itemBase.extend({
  month:  MONTH,
  userId: z.string({ error: 'Salarié invalide.' }).uuid('Salarié invalide.'),
}).superRefine(checkItem);

const updateItemSchema = itemBase.superRefine(checkItem);

const sendRecapSchema = z.object({
  month:     MONTH,
  message:   z.string({ error: 'Message invalide.' }).max(2000, 'Message : 2 000 caractères au plus.').optional().default(''),
  copyToMe:  z.boolean({ error: 'Valeur invalide.' }).optional().default(true),
});

// Paramètres → Expert-comptable. Absent = inchangé ; '' = effacé.
const clearable = (schema) => z.preprocess(
  (v) => (typeof v === 'string' && v.trim() === '' ? null : v),
  schema.nullable().optional()
);
const recapSettingsSchema = z.object({
  accountantFirm:    clearable(z.string().trim().max(150, 'Nom du cabinet : 150 caractères au plus.')),
  accountantEmail:   clearable(z.string().trim().toLowerCase().email('Adresse e-mail invalide.').max(255)),
  accountantContact: clearable(z.string().trim().max(150, 'Interlocuteur : 150 caractères au plus.')),
  reminder:          clearable(z.enum(['d20', 'd25', 'last', 'n1', 'n5'], { error: 'Rappel invalide.' })),
});

module.exports = { createItemSchema, updateItemSchema, sendRecapSchema, recapSettingsSchema };
