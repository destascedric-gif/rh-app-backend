const { z } = require('zod');
const { requiredString, optionalText, optionalEnum, optionalEmail, optionalTime, numberLike, clearableText, clearableDate, clearableNumber } = require('./common');
const { userSiteFields } = require('./sites.validators');

const CONTRACT_TYPES = ['CDI', 'CDD', 'Alternance', 'Stage', 'Freelance'];
const WORK_TIMES = ['Temps plein', 'Temps partiel'];
const DOCUMENT_TYPES = ['contrat', 'avenant', 'autre'];

// PUT /:id — mise à jour partielle : un champ absent ne change pas, un champ
// vide est effacé (sauf prénom, nom et e-mail). Le contrat décide ensuite des
// champs gardés (services/contractRules.js).
const updateEmployeeSchema = z.object({
  firstName:    optionalText(),
  lastName:     optionalText(),
  email:        optionalEmail(),
  phone:        clearableText(),
  jobTitle:     clearableText(),
  department:   clearableText(),
  // « Dirigeant » et « Non salarié » : fiche du gérant seulement (contractRules.js)
  contractType: optionalEnum([...CONTRACT_TYPES, 'Dirigeant', 'Non salarié'], 'Le type de contrat'),
  workTime:     optionalEnum(WORK_TIMES, 'Le temps de travail'),
  weeklyHours:  clearableNumber('Les heures par semaine'),
  hireDate:     clearableDate('La date de début'),
  contractEndDate: clearableDate('La date de fin'),
  grossSalary:  clearableNumber('La rémunération'),
  birthDate:    clearableDate('La date de naissance'),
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
  CONTRACT_TYPES,
  WORK_TIMES,
};
