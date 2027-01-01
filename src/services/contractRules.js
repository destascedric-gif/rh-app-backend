// Ce qu'on demande pour chaque contrat (31 déc. 2026, demande de Cédric) : le
// type de contrat décide des autres données de la fiche. Même table côté site :
// src/utils/contractRules.js (libellés) ; changer les deux ensemble.
//
// - CDD, alternance, stage : une date de fin (art. L1242-12 du Code du travail
//   pour le CDD ; facultative ici, un remplacement peut ne pas en avoir).
// - Alternance : toujours à temps plein, les heures d'école comprises.
// - Stage : heures de présence, ni heures supplémentaires ni congés payés
//   acquis (pas de contrat de travail).
// - Freelance : il facture ses missions ; ni heures, ni salaire, ni congés.
// - Gérant qui figure au planning (compte gérant seulement) : « Dirigeant »
//   (président de SAS, gérant minoritaire de SARL : fiche de paie, rémunération
//   fixe, pas de contrat de travail) ou « Non salarié » (gérant majoritaire,
//   entreprise individuelle : pas de fiche de paie). Un gérant qui a aussi un
//   vrai contrat de travail prend CDI ou CDD.
//
// payroll : figure dans le récap de paie du comptable.
const { toLocalDateString } = require('../utils/date');

const EMPLOYEE = { workTime: true, hours: true, end: false, pay: true, birthDate: true, paidLeave: true, overtime: true, payroll: true };
const RULES = {
  CDI:        EMPLOYEE,
  CDD:        { ...EMPLOYEE, end: true },
  Alternance: { ...EMPLOYEE, workTime: false, end: true },
  Stage:      { ...EMPLOYEE, workTime: false, end: true, paidLeave: false, overtime: false },
  Freelance:  { ...EMPLOYEE, workTime: false, hours: false, pay: false, birthDate: false, paidLeave: false, overtime: false, payroll: false },
  Dirigeant:  { ...EMPLOYEE, workTime: false, hours: false, paidLeave: false, overtime: false },
};
RULES['Non salarié'] = RULES.Freelance;

const MANAGER_TYPES = ['Dirigeant', 'Non salarié', 'CDI', 'CDD'];
const MANAGER_ONLY = ['Dirigeant', 'Non salarié'];

// Contrat pas encore renseigné : traité comme un salarié ordinaire
const rulesFor = (contractType) => RULES[contractType] ?? EMPLOYEE;

const day = (d) => (d ? (d instanceof Date ? toLocalDateString(d) : String(d).slice(0, 10)) : null);

// Garde seulement les données utiles à ce contrat (les autres deviennent
// vides) et vérifie l'indispensable. data : contractType, workTime,
// weeklyHours, hireDate, contractEndDate, grossSalary, birthDate ; role : celui
// du compte (le gérant a ses propres choix).
// → { error } (message pour le gérant) ou { data }
const applyContract = ({ role = 'employee', ...input }) => {
  if (!input.contractType) return { error: 'Choisissez le type de contrat.' };
  if (role === 'admin' ? !MANAGER_TYPES.includes(input.contractType) : MANAGER_ONLY.includes(input.contractType)) {
    return { error: 'Ce type de contrat ne va pas avec ce compte.' };
  }
  const rules = rulesFor(input.contractType);
  const data = {
    ...input,
    workTime: rules.workTime ? input.workTime || null : input.contractType === 'Alternance' ? 'Temps plein' : null,
    weeklyHours: rules.hours && Number(input.weeklyHours) > 0 ? Number(input.weeklyHours) : null,
    hireDate: day(input.hireDate),
    contractEndDate: rules.end ? day(input.contractEndDate) : null,
    grossSalary: rules.pay ? input.grossSalary ?? null : null,
    birthDate: rules.birthDate ? day(input.birthDate) : null,
  };
  if (data.workTime === 'Temps partiel' && !data.weeklyHours) {
    return { error: 'Indiquez les heures par semaine de ce temps partiel.' };
  }
  if (data.weeklyHours > 60) return { error: 'Les heures par semaine : 60 au plus.' };
  if (data.hireDate && data.contractEndDate && data.contractEndDate < data.hireDate) {
    return { error: 'La date de fin est avant la date de début.' };
  }
  return { data };
};

module.exports = { rulesFor, applyContract };
