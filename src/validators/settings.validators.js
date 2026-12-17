const { z } = require('zod');
const { HOLIDAY_KEYS } = require('../services/leaves.service');

// Nombre optionnel borné : '' ou null = champ ignoré. Les bornes basses sont
// les minimums légaux (Code du travail) : une convention collective ou un
// accord d'entreprise peut prévoir plus favorable, jamais moins.
const boundedNumber = (label, min, max, minMessage) => z.preprocess(
  (val) => (val === '' || val === null ? undefined : val),
  z.coerce.number({ error: `${label} doit être un nombre.` })
    .min(min, minMessage)
    .max(max, `${label} : ${String(max).replace('.', ',')} maximum.`)
    .optional()
);

const OVERTIME_MIN_MESSAGE = 'La majoration des heures sup ne peut pas être inférieure à +10 % (1,10), minimum légal (article L3121-33 du Code du travail).';

const updateSettingsSchema = z.object({
  defaultWeeklyHours: boundedNumber('La durée hebdomadaire', 1, 48,
    'La durée hebdomadaire doit être d\'au moins 1 h.'),
  leaveAccrualPerMonth: boundedNumber('L\'acquisition de congés', 2.08, 5,
    'Le minimum légal est de 2,08 jours ouvrés par mois, soit 5 semaines par an (article L3141-3 du Code du travail).'),
  overtimeTier1Rate: boundedNumber('La majoration du palier 1', 1.1, 3, OVERTIME_MIN_MESSAGE),
  overtimeTier2Rate: boundedNumber('La majoration du palier 2', 1.1, 3, OVERTIME_MIN_MESSAGE),
  overtimeTier2ThresholdHours: boundedNumber('Le seuil du palier 2', 35, 48,
    'Le seuil du palier 2 doit être d\'au moins 35 h.'),
  managerInSchedule:   z.boolean({ error: 'Valeur invalide.' }).optional(),
  // Poste du gérant connecté (planning, règles de présence, IA) ; '' = « Gérant »
  managerJobTitle: z.string({ error: 'Poste invalide.' }).trim()
    .max(100, 'Poste : 100 caractères maximum.')
    .optional(),
  meetingsCountAsWork: z.boolean({ error: 'Valeur invalide.' }).optional(),
  teamScheduleVisible: z.boolean({ error: 'Valeur invalide.' }).optional(),
  // Lundi de Pentecôte = journée de solidarité (travaillé) plutôt que férié
  pentecostMondayWorked: z.boolean({ error: 'Valeur invalide.' }).optional(),
  // Jours fériés (16-17 déc. 2026) : par magasin (null = principal) et par
  // année, les fériés où la boutique est ouverte ; les autres sont fermés.
  // Liste complète du réglage : elle remplace l'ancienne.
  holidaySettings: z.array(z.object({
    siteId: z.string().uuid({ error: 'Magasin invalide.' }).nullable(),
    year: z.number({ error: 'Année invalide.' }).int().min(2020, 'Année invalide.').max(2100, 'Année invalide.'),
    openHolidays: z.array(z.enum(HOLIDAY_KEYS, { error: 'Jour férié inconnu.' }), { error: 'Jours fériés invalides.' })
      .max(HOLIDAY_KEYS.length),
  }), { error: 'Jours fériés invalides.' })
    .max(500, 'Trop de réglages de jours fériés.')
    .optional(),
  // Convention collective : IDCC à 4 chiffres (9999 = aucune), '' = effacer
  idcc: z.string({ error: 'IDCC invalide.' }).trim()
    .regex(/^(\d{4})?$/, 'L\'IDCC est un numéro à 4 chiffres (ex. 1996).')
    .optional(),
  collectiveAgreement: z.string({ error: 'Intitulé invalide.' }).trim()
    .max(150, 'Intitulé de la convention : 150 caractères maximum.')
    .optional(),
  // Lundi → dimanche, '1' = ouvert ; au moins un jour ouvert
  openDays: z.string({ error: 'Jours d\'ouverture invalides.' })
    .regex(/^[01]{7}$/, 'Jours d\'ouverture invalides.')
    .refine((v) => v.includes('1'), 'Cochez au moins un jour d\'ouverture.')
    .optional(),
  primaryColor: z.string().trim()
    .regex(/^#[0-9A-Fa-f]{6}$/, 'Couleur invalide (format hex, ex. #1C4ED8).')
    .optional().or(z.literal('')),
});

module.exports = { updateSettingsSchema };
