// ─────────────────────────────────────────────
// SERVICE CONGÉS — Calculs métier
// Règle légale française : 2,5 jours ouvrables
// acquis par mois de travail effectif, soit
// 2,08 jours ouvrés (Orgaly décompte en jours
// ouvrés : lundi → vendredi, hors fériés)
// ─────────────────────────────────────────────

// Jours ouvrés de congés payés acquis par mois (minimum légal)
const DEFAULT_LEAVE_ACCRUAL = 2.08;

// Les 11 jours fériés (métropole), avec la clé du réglage « ouvert / fermé »
// (table holiday_settings, par magasin et par année). Même liste que
// frontend-propre/src/utils/holidays.js.
const HOLIDAY_KEYS = [
  'jour_an', 'lundi_paques', 'fete_travail', 'victoire_1945', 'ascension', 'lundi_pentecote',
  'fete_nationale', 'assomption', 'toussaint', 'armistice', 'noel',
];

// Liste datée des jours fériés d'une année : [{ key, date, name }], triée.
// Le lundi de Pentecôte est férié, sauf si l'entreprise en fait sa journée
// de solidarité (company.pentecost_monday_worked) : jour travaillé normal.
const frenchHolidayList = (year, { pentecostMondayWorked = false } = {}) => {
  // Calcul Pâques (algorithme de Meeus/Jones/Butcher)
  const easterMs = getEasterDate(year).getTime();
  const afterEaster = (days) => new Date(easterMs + days * 86400000).toISOString().slice(0, 10);
  const list = [
    { key: 'jour_an',         date: `${year}-01-01`, name: "Jour de l'an" },
    { key: 'lundi_paques',    date: afterEaster(1),  name: 'Lundi de Pâques' },
    { key: 'fete_travail',    date: `${year}-05-01`, name: 'Fête du Travail' },
    { key: 'victoire_1945',   date: `${year}-05-08`, name: 'Victoire 1945' },
    { key: 'ascension',       date: afterEaster(39), name: 'Ascension' },
    { key: 'lundi_pentecote', date: afterEaster(50), name: 'Lundi de Pentecôte' },
    { key: 'fete_nationale',  date: `${year}-07-14`, name: 'Fête nationale' },
    { key: 'assomption',      date: `${year}-08-15`, name: 'Assomption' },
    { key: 'toussaint',       date: `${year}-11-01`, name: 'Toussaint' },
    { key: 'armistice',       date: `${year}-11-11`, name: 'Armistice' },
    { key: 'noel',            date: `${year}-12-25`, name: 'Noël' },
  ];
  return list
    .filter((h) => !(pentecostMondayWorked && h.key === 'lundi_pentecote'))
    .sort((a, b) => (a.date < b.date ? -1 : 1));
};

// Jours fériés CHÔMÉS (dates 'AAAA-MM-JJ').
// openHolidays : clés des fériés où la boutique est ouverte (Paramètres →
// Planning → Jours fériés), ou fonction année → clés (réglage par année,
// voir holidays.service.js). Un férié ouvert est un jour normal pour les
// congés : un congé posé ce jour-là compte (service-public.fr F682). Sans
// openHolidays : tous les fériés.
const getFrenchHolidays = (year, { pentecostMondayWorked = false, openHolidays = [] } = {}) => {
  const open = typeof openHolidays === 'function' ? openHolidays(year) : openHolidays;
  return new Set(
    frenchHolidayList(year, { pentecostMondayWorked })
      .filter((h) => !open.includes(h.key))
      .map((h) => h.date)
  );
};

const getEasterDate = (year) => {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day   = ((h + l - 7 * m + 114) % 31) + 1;
  // Construction en UTC (pas le constructeur local) : la suite du calcul
  // (Ascension, Pentecôte...) additionne des jours exacts en millisecondes
  // puis relit la date via toISOString() (UTC) — un point de départ en heure
  // locale décalerait tous les jours fériés mobiles d'un jour dans un fuseau
  // en avance sur UTC (ex. Europe/Paris), et ferait rater le vrai jour férié.
  return new Date(Date.UTC(year, month - 1, day));
};

/**
 * Calcule le nombre de jours ouvrés entre deux dates (inclus)
 * En excluant les samedis, dimanches et jours fériés chômés (fermés) de
 * l'entreprise : un férié où la boutique est ouverte compte comme un jour
 * de congé (holidayOptions.openHolidays)
 */
const countWorkingDays = (startDate, endDate, holidayOptions = {}) => {
  const start    = new Date(startDate);
  const end      = new Date(endDate);
  // Fériés de chaque année traversée (une demande fin décembre → janvier)
  const holidaysByYear = new Map();
  const holidaysOf = (y) => {
    if (!holidaysByYear.has(y)) holidaysByYear.set(y, getFrenchHolidays(y, holidayOptions));
    return holidaysByYear.get(y);
  };

  let count = 0;
  const current = new Date(start);

  while (current <= end) {
    const dayOfWeek  = current.getDay();
    const dateStr    = current.toISOString().slice(0, 10);
    const isWeekend  = dayOfWeek === 0 || dayOfWeek === 6;
    const isHoliday  = holidaysOf(Number(dateStr.slice(0, 4))).has(dateStr);

    if (!isWeekend && !isHoliday) count++;
    current.setDate(current.getDate() + 1);
  }

  return count;
};

/**
 * Calcule le solde de congés payés acquis selon la règle légale française :
 * 5 semaines par an, soit 2,08 jours ouvrés par mois de travail effectif
 * = 25 jours ouvrés/an par défaut (personnalisable via les paramètres de
 * l'entreprise, jamais en dessous de ce minimum)
 * @param {Date} hireDate         — date d'embauche
 * @param {number} year           — année de référence (période juin N-1 → mai N)
 * @param {number} [accrualPerMonth=2.08] — jours ouvrés acquis par mois travaillé
 */
const computeLegalBalance = (hireDate, year, accrualPerMonth = DEFAULT_LEAVE_ACCRUAL) => {
  const hire = new Date(hireDate);

  // Période de référence légale : 1er juin N-1 → 31 mai N
  const periodStart = new Date(year - 1, 5, 1);  // 1er juin N-1
  const periodEnd   = new Date(year, 4, 31);      // 31 mai N

  // Début réel = max(date embauche, début période)
  const effectiveStart = hire > periodStart ? hire : periodStart;

  if (effectiveStart > periodEnd) return 0; // Pas encore embauché

  // Nombre de mois complets travaillés dans la période
  let months = 0;
  const cursor = new Date(effectiveStart);

  while (cursor <= periodEnd) {
    months++;
    cursor.setMonth(cursor.getMonth() + 1);
  }

  // N jours par mois, plafonné à 12 mois
  return Math.min(months * accrualPerMonth, accrualPerMonth * 12);
};

module.exports = {
  countWorkingDays, computeLegalBalance, getFrenchHolidays, frenchHolidayList, HOLIDAY_KEYS, DEFAULT_LEAVE_ACCRUAL,
};
