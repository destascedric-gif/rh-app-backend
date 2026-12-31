const { z } = require('zod');
const { requiredString, optionalText, optionalEnum, optionalEmail, optionalTime, numberLike, optionalDate, optionalNumber } = require('./common');
const { userSiteFields } = require('./sites.validators');

const CONTRACT_TYPES = ['CDI', 'CDD', 'Alternance', 'Stage', 'Freelance'];
const WORK_TIMES = ['Temps plein', 'Temps partiel'];
const DOCUMENT_TYPES = ['contrat', 'avenant', 'autre'];

// PUT /:id — mise à jour partielle (COALESCE côté SQL), donc tout est optionnel,
// mais un enum envoyé doit rester une valeur valide.
const updateEmployeeSchema = z.object({
  firstName:    optionalText(),
  lastName:     optionalText(),
  email:        optionalEmail(),
  phone:        optionalText(),
  jobTitle:     optionalText(),
  department:   optionalText(),
  contractType: optionalEnum(CONTRACT_TYPES, 'Le type de contrat'),
  workTime:     optionalEnum(WORK_TIMES, 'Le temps de travail'),
  weeklyHours:  optionalNumber('Les heures hebdomadaires'),
  hireDate:     optionalDate('La date d\'embauche'),
  grossSalary:  optionalNumber('Le salaire brut'),
  birthDate:    optionalDate('La date de naissance'),
  // Matricule de paie (fichiers Silae) : absent = inchangé, vide = effacé
  payrollNumber: z.string({ error: 'Le matricule est invalide.' }).trim().max(20, 'Le matricule : 20 caractères au plus.').optional(),
  // Multi-magasins (5 déc. 2026)
  ...userSiteFields,
});

const addDocumentSchema = z.object({
  name:    requiredString('Le nom du document'),
  type:    z.enum(DOCUMENT_TYPES, { error: 'Type de document invalide.' }),
  // Lien web seulement (jamais « javascript: » : le lien est ouvert d'un clic)
  fileUrl: requiredString('Le fichier').refine((v) => /^https?:\/\//i.test(v), 'Le lien du fichier doit commencer par https://'),
  fileSize: numberLike(),
});

// POST .../timesheets — création (date obligatoire)
const timesheetSchema = z.object({
  date:         requiredString('La date'),
  clockIn:      optionalTime('L\'heure d\'entrée'),
  clockOut:     optionalTime('L\'heure de sortie'),
  breakMinutes: numberLike(),
  note:         optionalText(),
});

// PUT .../timesheets/:id — modification (la date ne change pas)
const updateTimesheetSchema = z.object({
  clockIn:      optionalTime('L\'heure d\'entrée'),
  clockOut:     optionalTime('L\'heure de sortie'),
  breakMinutes: numberLike(),
  note:         optionalText(),
});

const reviewTimesheetSchema = z.object({
  status: z.enum(['validé', 'refusé'], { error: 'Statut invalide. Valeurs : validé, refusé.' }),
});

// PUT /order — liste des id, du haut vers le bas du planning
const reorderEmployeesSchema = z.object({
  order: z.array(requiredString('Chaque identifiant')).min(1, 'La liste est vide.'),
});

module.exports = {
  updateEmployeeSchema,
  addDocumentSchema,
  timesheetSchema,
  updateTimesheetSchema,
  reviewTimesheetSchema,
  reorderEmployeesSchema,
};
