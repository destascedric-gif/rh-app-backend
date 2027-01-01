const db = require('../config/db');
const { toLocalDateString } = require('../utils/date');
const { weeklyExtras } = require('./payroll.service');
const { getMeetingExtraMinutesByDay } = require('./meetingHours.service');
const { getFrenchHolidays, frenchHolidayList } = require('./leaves.service');
const { loadHolidayRules } = require('./holidays.service');
const { siteContext } = require('./sites.service');
const { silaeAlerts, columnOf } = require('./silaeExport.service');
const { rulesFor } = require('./contractRules');

// ─────────────────────────────────────────────
// RÉCAP DE PAIE POUR L'EXPERT-COMPTABLE (6 déc. 2026)
// Les éléments variables de paie d'un mois, salarié par salarié :
//   - heures travaillées, heures supplémentaires et complémentaires : d'après
//     le PLANNING (jamais le pointage), semaine par semaine, pour les semaines
//     (lundi → dimanche) qui se terminent dans le mois, comme l'ancienne paie ;
//   - absences du mois civil : d'après le planning et les congés validés ;
//   - primes, acomptes et remarques saisis par le gérant ;
//   - entrées et sorties du mois (date d'embauche, date de départ) ;
//   - jours fériés (16 déc. 2026) : fermés (chômés, payés, non récupérables)
//     ou ouverts, et les heures faites un jour férié, salarié par salarié ;
//   - fichiers Silae (31 déc. 2026, si l'entreprise a la fonction) : matricule
//     des salariés, type des primes, tickets restaurant.
// Le même objet sert à l'écran, au PDF, au fichier Excel et à la copie
// gardée à l'envoi (payroll_recaps.data) : ne changer sa forme qu'avec soin,
// les anciennes copies doivent toujours se relire (diffRecaps).
// ─────────────────────────────────────────────

const RECAP_FORMAT = 1;

const MONTHS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin',
  'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
const MONTHS_SHORT = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin',
  'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];

const round2 = (n) => Math.round(n * 100) / 100;

// Qui n'a pas de bulletin de paie : jamais dans le récap (« Non salarié » : gérant
// entrepreneur individuel ou majoritaire de SARL ; valeur prévue par la fiche contrat)
const NOT_IN_PAYROLL = ['Freelance', 'Non salarié'];
const NOT_IN_PAYROLL_SQL = `(${NOT_IN_PAYROLL.map((t) => `'${t}'`).join(', ')})`;
// Gérant payé au fixe : compte gérant sans contrat de travail (vide ou « Dirigeant »).
// Un gérant en CDI ou CDD garde ses heures et heures sup comme un salarié.
const isFixedPay = (u) => u.role === 'admin' && (!u.contract_type || u.contract_type === 'Dirigeant');
const pad = (n) => String(n).padStart(2, '0');

// 'YYYY-MM' → { year, month } ou null
const parseMonth = (value) => {
  const m = /^(\d{4})-(\d{2})$/.exec(String(value ?? ''));
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  if (month < 1 || month > 12 || year < 2020 || year > 2100) return null;
  return { year, month };
};

const monthKey = (year, month) => `${year}-${pad(month)}`;
const monthLabel = (year, month) => `${MONTHS[month - 1]} ${year}`;

// Date 'YYYY-MM-DD' + n jours
const addDays = (dateStr, n) => {
  const d = new Date(`${dateStr}T12:00:00`);
  d.setDate(d.getDate() + n);
  return toLocalDateString(d);
};

// Semaines (lundi → dimanche) rattachées à un mois : celles qui se
// terminent dans le mois. La semaine à cheval sur la fin du mois compte le
// mois suivant, avec ses heures supplémentaires.
const weeksOfMonth = (month, year) => {
  const lastDay = new Date(year, month, 0);
  const firstSunday = new Date(year, month - 1, 1);
  firstSunday.setDate(1 + ((7 - firstSunday.getDay()) % 7));
  const weeks = [];
  for (let sunday = new Date(firstSunday); sunday <= lastDay; sunday.setDate(sunday.getDate() + 7)) {
    const monday = new Date(sunday);
    monday.setDate(sunday.getDate() - 6);
    weeks.push({ start: toLocalDateString(monday), end: toLocalDateString(sunday) });
  }
  return weeks;
};

// ── Textes ──────────────────────────────────────────────────────────────

// 201.5 → « 201 h 30 » ; 154 → « 154 h »
const fmtHours = (h) => {
  const total = Math.round((Number(h) || 0) * 60);
  const hh = Math.floor(total / 60);
  const mm = total % 60;
  return mm ? `${hh} h ${pad(mm)}` : `${hh} h`;
};
// 201.5 → « 201,50 » (PDF, Excel : heures en décimales)
const fmtDecimal = (n) => (Number(n) || 0).toFixed(2).replace('.', ',');
const fmtEuros = (n) => `${(Number(n) || 0).toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).replace(/ | /g, ' ')} €`;

const dayNum = (dateStr) => Number(dateStr.slice(8, 10));
const dayLabel = (dateStr) => (dayNum(dateStr) === 1 ? '1er' : String(dayNum(dateStr)));
const monthShortOf = (dateStr) => MONTHS_SHORT[Number(dateStr.slice(5, 7)) - 1];
// « 12 nov. »
const shortDate = (dateStr) => `${dayLabel(dateStr)} ${monthShortOf(dateStr)}`;
// « 12 novembre 2026 »
const longDate = (dateStr) => `${dayLabel(dateStr)} ${MONTHS[Number(dateStr.slice(5, 7)) - 1]} ${dateStr.slice(0, 4)}`;

// Plages de dates → « du 16 au 18 nov. », « le 27 nov. », « les 5 et 6 nov. »
const rangeLabel = ({ start, end }) => {
  if (start === end) return `le ${shortDate(start)}`;
  const sameMonth = start.slice(0, 7) === end.slice(0, 7);
  if (addDays(start, 1) === end) {
    return sameMonth ? `les ${dayLabel(start)} et ${shortDate(end)}` : `les ${shortDate(start)} et ${shortDate(end)}`;
  }
  return sameMonth ? `du ${dayLabel(start)} au ${shortDate(end)}` : `du ${shortDate(start)} au ${shortDate(end)}`;
};
const rangesLabel = (ranges) => ranges.map(rangeLabel).join(', ');

// Dates (triées) → plages de jours qui se suivent
const toRanges = (dates) => {
  const out = [];
  for (const d of [...dates].sort()) {
    const last = out[out.length - 1];
    if (last && addDays(last.end, 1) === d) last.end = d;
    else out.push({ start: d, end: d });
  }
  return out;
};

// ── Absences ────────────────────────────────────────────────────────────
// Unité : jours ouvrés (lundi → vendredi hors fériés) pour les congés payés
// et les RTT, comme les soldes de congés d'Orgaly ; jours calendaires pour le
// reste (arrêt maladie, congé maternité / paternité, sans solde…). Les dates
// exactes sont toujours données : c'est sur elles que le comptable s'appuie.
const ABSENCE_TYPES = {
  'Congés payés':                { key: 'cp',        label: 'Congés payés',                unit: 'ouvres' },
  RTT:                           { key: 'rtt',       label: 'RTT',                         unit: 'ouvres' },
  'Congé maladie':               { key: 'maladie',   label: 'Arrêt maladie',               unit: 'calendaires' },
  'Congé sans solde':            { key: 'sanssolde', label: 'Congé sans solde',            unit: 'calendaires' },
  'Congé maternité / paternité': { key: 'parental',  label: 'Congé maternité / paternité', unit: 'calendaires' },
};
// Jour noté au planning sans demande de congé validée : « Congé » ou
// « Absence » tout court (31 déc. 2026). La note du planning n'est jamais
// reprise dans le récap (choix de Cédric : « MALADE » sur un jour que la
// gérante a voulu compter en congé n'a rien à faire chez le comptable)
const PLANNING_CONGE   = { key: 'autre_conge',   label: 'Congé',   unit: 'calendaires' };
const PLANNING_ABSENCE = { key: 'autre_absence', label: 'Absence', unit: 'calendaires' };
const ABSENCE_ORDER = ['cp', 'rtt', 'maladie', 'parental', 'sanssolde', 'autre_conge', 'autre_absence'];

// Colonnes d'absence du fichier Excel (même ordre)
const ABSENCE_COLUMNS = [
  { key: 'cp',            header: 'Congés payés (j ouvrés)' },
  { key: 'rtt',           header: 'RTT (j ouvrés)' },
  { key: 'maladie',       header: 'Arrêt maladie (j calendaires)' },
  { key: 'parental',      header: 'Maternité / paternité (j calendaires)' },
  { key: 'sanssolde',     header: 'Sans solde (j calendaires)' },
  { key: 'autre',         header: 'Autres absences (j calendaires)' },
];

// Heures faites un jour férié : « Férié travaillé : 14 juil. (Fête nationale), 7 h »
const holidayWorkedText = (h) => (h.mayDay
  ? `1er mai travaillé : ${fmtHours(h.hours)}, payé double (art. L3133-6)`
  : `Férié travaillé : ${shortDate(h.date)} (${h.name}), ${fmtHours(h.hours)}`);

// Fériés du mois (un jour d'ouverture habituel), pour la note au comptable :
// « Noël (25 déc.) : boutique fermée, jour chômé et payé » ; '' sans férié
const holidaysNote = (holidays = []) => {
  if (!holidays.length) return '';
  const closed = holidays.filter((h) => h.open === false);
  const open = holidays.filter((h) => h.open === true);
  const mixed = holidays.filter((h) => h.open === null && h.sites);
  const list = (l) => l.map((h) => `${h.name} (${shortDate(h.date)})`).join(', ');
  const names = (l) => l.map((x) => x.name).join(', ');
  const parts = mixed.map((h) => `${h.name} (${shortDate(h.date)}) : fermé à ${names(h.sites.filter((x) => !x.open))}, ouvert à ${names(h.sites.filter((x) => x.open))}`);
  if (closed.length) parts.push(`${closed.length > 1 ? 'Jours fériés chômés' : 'Jour férié chômé'}, boutique fermée : ${list(closed)}. Non travaillé, payé, ni repos ni absence ; heures non récupérables (art. L3133-2 et L3133-3)`);
  if (open.length) parts.push(`${open.length > 1 ? 'Jours fériés' : 'Jour férié'} où la boutique est ouverte : ${list(open)}. Heures travaillées dans « Remarques » ; un congé payé ce jour-là compte`);
  if (mixed.length && !closed.length) parts.push('Là où la boutique est fermée, le jour férié est chômé et payé, ni repos ni absence ; heures non récupérables (art. L3133-2 et L3133-3)');
  return `${parts.join('. ')}.`;
};

const absenceText = (a) => `${a.label} · ${String(a.days).replace('.', ',')} j${a.unit === 'ouvres' ? ` ouvré${a.days > 1 ? 's' : ''}` : ''} (${rangesLabel(a.ranges)})`;

// ── Calcul ──────────────────────────────────────────────────────────────

const loadCompany = async (companyId) => (await db.query(
  `SELECT name, siret, address, postal_code, city, idcc, collective_agreement,
          default_weekly_hours, open_days, overtime_tier1_rate, overtime_tier2_rate, overtime_tier2_threshold_hours,
          accountant_firm, accountant_email, accountant_contact, recap_reminder, manager_in_schedule,
          silae_enabled
   FROM company WHERE id = $1`,
  [companyId]
)).rows[0] ?? null;

const pct = (rate, fallback) => Math.round(((Number(rate) || fallback) - 1) * 100);

// Récap d'un mois. Renvoie l'objet complet (voir l'en-tête du fichier).
const computeRecap = async (companyId, year, month) => {
  const company = await loadCompany(companyId);
  if (!company) return null;

  const monthStart = `${year}-${pad(month)}-01`;
  const monthEnd = toLocalDateString(new Date(year, month, 0));
  const weeks = weeksOfMonth(month, year);
  const weeksStart = weeks[0].start;
  const weeksEnd = weeks[weeks.length - 1].end;
  // Un salarié qui part après le dernier dimanche du mois : ses derniers
  // jours (semaine incomplète) comptent avec son dernier mois
  const rangeEnd = addDays(weeksEnd, 7) > monthEnd ? addDays(weeksEnd, 7) : monthEnd;
  const rangeStart = weeksStart < monthStart ? weeksStart : monthStart;

  const tier1Rate = Number(company.overtime_tier1_rate) || 1.25;
  const tier2Rate = Number(company.overtime_tier2_rate) || 1.5;
  const threshold = Number(company.overtime_tier2_threshold_hours) || 43;

  // Qui peut figurer dans le récap (31 déc. 2026, demande de Cédric) : les
  // salariés, plus le gérant quand il a coché « Le gérant apparaît dans le
  // planning » (il travaille en boutique, comme la gérante de SAS LLDB ; payé
  // au fixe, voir isFixedPay) ; jamais un freelance, qui n'est pas payé sur bulletin
  const users = (await db.query(
    `SELECT id, role, first_name, last_name, job_title, contract_type, work_time, weekly_hours, gross_salary,
            hire_date, departure_date, is_active, site_id, payroll_number
     FROM users
     WHERE company_id = $1
       AND (role = 'employee' OR (role = 'admin' AND $2::boolean))
       AND (contract_type IS NULL OR contract_type NOT IN ${NOT_IN_PAYROLL_SQL})
     ORDER BY lower(last_name), lower(first_name)`,
    [companyId, Boolean(company.manager_in_schedule)]
  )).rows;

  // Créneaux de travail (pauses déduites) et jours d'absence de la période
  const shifts = (await db.query(
    `SELECT s.user_id, s.date, s.type,
            EXTRACT(EPOCH FROM (s.end_time - s.start_time)) / 60
              - COALESCE((SELECT SUM(EXTRACT(EPOCH FROM (b.end_time - b.start_time)) / 60)
                          FROM shift_breaks b WHERE b.shift_id = s.id), 0) AS minutes,
            (SELECT r.leave_type FROM leave_requests r
              WHERE r.user_id = s.user_id AND r.status = 'approuvé'
                AND s.date BETWEEN r.start_date AND r.end_date
              ORDER BY r.reviewed_at DESC NULLS LAST LIMIT 1) AS leave_type
     FROM shifts s
     WHERE s.company_id = $1 AND s.type IN ('travail', 'conge', 'absence')
       AND s.date BETWEEN $2 AND $3`,
    [companyId, rangeStart, rangeEnd]
  )).rows;

  const byUser = new Map();
  for (const s of shifts) {
    const list = byUser.get(s.user_id) ?? [];
    list.push({ ...s, date: toLocalDateString(s.date), minutes: Math.max(0, parseFloat(s.minutes) || 0) });
    byUser.set(s.user_id, list);
  }

  // Plusieurs magasins : chaque salarié dans son magasin principal
  const ctx = await siteContext(companyId);

  // Jours fériés (17 déc. 2026) : ouverts ou fermés selon le magasin
  // principal du salarié et l'année. Un férié fermé n'est pas un jour ouvré
  // des congés payés et RTT ; un férié ouvert compte comme un jour normal.
  const holidayRules = await loadHolidayRules(companyId);
  const monthList = frenchHolidayList(year, { pentecostMondayWorked: holidayRules.pentecostMondayWorked })
    .filter((h) => h.date >= monthStart && h.date <= monthEnd);
  const holidayByDate = new Map(monthList.map((h) => [h.date, h]));
  const isWorkingDayFor = (siteId) => {
    const closed = getFrenchHolidays(year, holidayRules.optionsFor(siteId));
    return (d) => {
      const dow = new Date(`${d}T12:00:00`).getDay();
      return dow !== 0 && dow !== 6 && !closed.has(d);
    };
  };
  // Fériés du mois pour la note au comptable : tombés un jour d'ouverture
  // habituel (un dimanche férié ne change rien), avec, s'il y a plusieurs
  // magasins et qu'ils ne font pas pareil, le choix de chacun
  const openDays = company.open_days || '1111100';
  const weekdayIdx = (d) => (new Date(`${d}T12:00:00`).getDay() + 6) % 7;
  const holidaySites = ctx ? [...ctx.byId.values()] : [{ id: null, name: null }];
  const monthHolidays = monthList
    .filter((h) => openDays[weekdayIdx(h.date)] === '1')
    .map((h) => {
      const bySite = holidaySites.map((st) => ({ name: st.name, open: holidayRules.openKeys(st.id, year).includes(h.key) }));
      const same = bySite.every((x) => x.open === bySite[0].open);
      return same
        ? { date: h.date, name: h.name, open: bySite[0].open }
        : { date: h.date, name: h.name, open: null, sites: bySite };
    });
  // SIRET du magasin : utile au comptable quand chaque magasin est un établissement
  const sites = ctx ? [...ctx.byId.values()].map((s) => ({ id: s.id, name: s.name, color: s.color, siret: s.siret || null })) : [];

  // Primes, acomptes, remarques du mois
  const items = (await db.query(
    `SELECT id, user_id, kind, label, amount, note, silae_code, item_date, quantity
     FROM payroll_items WHERE company_id = $1 AND month = $2
     ORDER BY created_at`,
    [companyId, monthStart]
  )).rows;

  const employees = [];
  const alerts = [];

  for (const u of users) {
    const hire = u.hire_date ? toLocalDateString(u.hire_date) : null;
    const dep = u.departure_date ? toLocalDateString(u.departure_date) : null;
    const userShifts = byUser.get(u.id) ?? [];

    // Qui figure dans le récap du mois ?
    if (dep && dep < monthStart) continue;          // parti avant le mois
    if (hire && hire > monthEnd) continue;          // embauché après le mois
    const inWeeks = userShifts.some((s) => s.type === 'travail' && s.date >= weeksStart && s.date <= weeksEnd);
    const inMonth = userShifts.some((s) => s.date >= monthStart && s.date <= monthEnd);
    const userItems = items.filter((i) => i.user_id === u.id);
    if (!u.is_active && !dep && !inWeeks && !inMonth && userItems.length === 0) continue; // désactivé sans activité
    if (u.role === 'admin' && !inWeeks && !inMonth && userItems.length === 0) continue;  // gérant qui n'a pas travaillé ce mois-ci

    // Semaines prises en compte (plus la semaine incomplète de son départ)
    const empWeeks = weeks.map((w) => ({ ...w }));
    if (dep && dep >= monthStart && dep <= monthEnd && dep > weeksEnd) {
      empWeeks.push({ start: addDays(weeksEnd, 1), end: dep });
    }
    const counts = (d) => (!hire || d >= hire) && (!dep || d <= dep);

    // Minutes de travail par jour (+ réunions hors créneau si l'entreprise les compte)
    const minutesByDay = {};
    for (const s of userShifts) {
      if (s.type !== 'travail' || !counts(s.date)) continue;
      minutesByDay[s.date] = (minutesByDay[s.date] ?? 0) + s.minutes;
    }
    const lastWeekEnd = empWeeks[empWeeks.length - 1].end;
    const meetingMinutes = await getMeetingExtraMinutesByDay(u.id, companyId, weeksStart, lastWeekEnd);
    for (const [day, minutes] of Object.entries(meetingMinutes)) {
      if (counts(day)) minutesByDay[day] = (minutesByDay[day] ?? 0) + minutes;
    }

    const contractHours = Number(u.weekly_hours) || Number(company.default_weekly_hours) || 35;
    const extras = { tier1: 0, tier2: 0, complementaryLow: 0, complementaryHigh: 0 };
    let hours = 0;
    const weekRows = empWeeks.map((w) => {
      const h = Object.entries(minutesByDay)
        .filter(([day]) => day >= w.start && day <= w.end)
        .reduce((sum, [, m]) => sum + m, 0) / 60;
      // Un stagiaire n'a pas de contrat de travail : jamais d'heures sup
      if (rulesFor(u.contract_type).overtime) {
        const e = weeklyExtras(h, contractHours, threshold);
        for (const k of Object.keys(extras)) extras[k] += e[k];
      }
      hours += h;
      return { start: w.start, end: w.end, hours: round2(h) };
    });

    // Absences du mois civil (jours ouvrés : fériés fermés du magasin du salarié)
    const isWorkingDay = isWorkingDayFor(u.site_id ?? null);
    const absenceDays = new Map(); // key → { type, dates }
    for (const s of userShifts) {
      if (s.type === 'travail' || s.date < monthStart || s.date > monthEnd || !counts(s.date)) continue;
      const type = ABSENCE_TYPES[s.leave_type] ?? (s.type === 'conge' ? PLANNING_CONGE : PLANNING_ABSENCE);
      const entry = absenceDays.get(type.key) ?? { type, dates: new Set() };
      entry.dates.add(s.date);
      absenceDays.set(type.key, entry);
    }
    const absences = [...absenceDays.values()]
      .sort((a, b) => ABSENCE_ORDER.indexOf(a.type.key) - ABSENCE_ORDER.indexOf(b.type.key))
      .map(({ type, dates }) => {
        const list = [...dates].sort();
        const days = type.unit === 'ouvres' ? list.filter(isWorkingDay).length : list.length;
        return {
          key: type.key, label: type.label, unit: type.unit, days,
          ranges: toRanges(list),
        };
      });

    // Heures faites un jour férié (ouvert, ou fermé mais quand même planifié) :
    // au comptable de voir la majoration éventuelle (convention) ; le 1er mai
    // travaillé est payé double (article L3133-6 du Code du travail)
    const holidaysWorked = Object.entries(minutesByDay)
      .filter(([day, m]) => m > 0 && day >= monthStart && day <= monthEnd && holidayByDate.has(day))
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([day, m]) => ({ date: day, name: holidayByDate.get(day).name, hours: round2(m / 60), mayDay: day.slice(5) === '05-01' }));

    // Gérant sans contrat de travail : rémunération fixe, quel que soit son temps au planning
    // (Cédric, 31 déc. 2026) : ni heures, ni heures sup, ni absences dans le récap
    const fixedPay = isFixedPay(u);

    const entry = hire && hire >= monthStart && hire <= monthEnd ? hire : null;
    const exit = dep && dep >= monthStart && dep <= monthEnd ? dep : null;
    const siteId = ctx ? ctx.effective(u.site_id ?? null) : null;

    const emp = {
      id: u.id,
      firstName: u.first_name,
      lastName: u.last_name,
      jobTitle: u.job_title || null,
      contractType: u.contract_type || null,
      workTime: u.work_time || null,
      weeklyHours: fixedPay ? null : contractHours,
      siteId,
      hireDate: hire,
      departureDate: dep,
      entry,
      exit,
      fixedPay,
      monthlySalary: fixedPay && u.gross_salary ? Number(u.gross_salary) : null,
      hours: fixedPay ? null : round2(hours),
      overtime: fixedPay ? { tier1: 0, tier2: 0 } : { tier1: round2(extras.tier1), tier2: round2(extras.tier2) },
      complementary: fixedPay ? { low: 0, high: 0 } : { low: round2(extras.complementaryLow), high: round2(extras.complementaryHigh) },
      absences: fixedPay ? [] : absences,
      holidaysWorked: fixedPay ? [] : holidaysWorked,
      items: userItems.map((i) => ({
        id: i.id, kind: i.kind, label: i.label || null,
        amount: i.amount === null ? null : Number(i.amount), note: i.note || null,
        ...(i.kind === 'tickets' ? { quantity: i.quantity } : {}),
        ...(i.silae_code ? { silaeCode: i.silae_code } : {}),
        ...(i.item_date ? { date: toLocalDateString(i.item_date) } : {}),
      })),
      weeks: fixedPay ? [] : weekRows,
      // Silae : matricule, et jours travaillés du mois civil au planning (le
      // nombre de tickets restaurant proposé au gérant)
      ...(company.silae_enabled ? {
        matricule: u.payroll_number || null,
        workedDays: Object.entries(minutesByDay).filter(([d, m]) => m > 0 && d >= monthStart && d <= monthEnd).length,
      } : {}),
    };
    employees.push(emp);
    if (fixedPay) continue;   // pas de point à vérifier sur ses créneaux

    // Points à vérifier
    const name = `${u.first_name} ${u.last_name}`;
    const worked = Object.keys(minutesByDay).length > 0;
    if (!worked && absences.length === 0 && (u.is_active || exit)) {
      alerts.push({ kind: 'no_shift', userId: u.id, text: `Aucun créneau au planning pour ${name} sur ces semaines.` });
    }
    if (dep && userShifts.some((s) => s.type === 'travail' && s.date > dep)) {
      alerts.push({ kind: 'after_departure', userId: u.id, text: `${name} a des créneaux après son départ (${shortDate(dep)}) : ils ne sont pas comptés.` });
    }
  }

  // Demandes de congé encore en attente sur le mois : pas comptées
  const pending = (await db.query(
    `SELECT r.id, r.user_id, r.leave_type, r.start_date, r.end_date, u.first_name, u.last_name
     FROM leave_requests r JOIN users u ON u.id = r.user_id
     WHERE r.company_id = $1 AND r.status = 'en_attente'
       AND r.start_date <= $3 AND r.end_date >= $2
     ORDER BY r.start_date`,
    [companyId, monthStart, monthEnd]
  )).rows;
  for (const r of pending) {
    const range = rangeLabel({ start: toLocalDateString(r.start_date), end: toLocalDateString(r.end_date) });
    alerts.push({
      kind: 'pending_leave', userId: r.user_id, requestId: r.id,
      text: `Congé en attente : ${r.first_name} ${r.last_name}, ${range}. Il n'est pas compté tant qu'il n'est pas accepté.`,
    });
  }

  const rates = {
    tier1: pct(tier1Rate, 1.25), tier2: pct(tier2Rate, 1.5), threshold,
    complementaryLow: 10, complementaryHigh: 25,
  };
  if (company.silae_enabled) alerts.push(...silaeAlerts(employees, rates));

  const sum = (fn) => round2(employees.reduce((s, e) => s + fn(e), 0));
  const itemSum = (kind) => round2(employees.reduce((s, e) => s + e.items
    .filter((i) => i.kind === kind).reduce((t, i) => t + (i.amount || 0), 0), 0));

  return {
    format: RECAP_FORMAT,
    ...(company.silae_enabled ? { silae: true } : {}),
    month: monthKey(year, month),
    label: monthLabel(year, month),
    computedAt: new Date().toISOString(),
    period: { monthStart, monthEnd, weeksStart, weeksEnd },
    company: {
      name: company.name,
      siret: company.siret || null,
      address: [company.address, [company.postal_code, company.city].filter(Boolean).join(' ')].filter((x) => x && String(x).trim()).join(', ') || null,
      idcc: company.idcc || null,
      collectiveAgreement: company.collective_agreement || null,
    },
    rates,
    sites,
    // Fériés du mois tombés un jour d'ouverture habituel : fermé = chômé
    holidays: monthHolidays,
    employees,
    totals: {
      hours: sum((e) => e.hours),
      tier1: sum((e) => e.overtime.tier1),
      tier2: sum((e) => e.overtime.tier2),
      complementaryLow: sum((e) => e.complementary.low),
      complementaryHigh: sum((e) => e.complementary.high),
      extra: sum((e) => e.overtime.tier1 + e.overtime.tier2 + e.complementary.low + e.complementary.high),
      primes: itemSum('prime'),
      acomptes: itemSum('acompte'),
    },
    alerts,
  };
};

// ── Ce qui a changé entre deux récaps (copie envoyée → récap actuel) ─────

const itemText = (i) => {
  if (i.kind === 'prime') return `${i.label || 'Prime'} ${fmtEuros(i.amount)}${i.note ? ` (${i.note})` : ''}`;
  if (i.kind === 'acompte') return `${fmtEuros(i.amount)}${i.note ? ` (${i.note})` : ''}`;
  if (i.kind === 'tickets') return String(i.quantity);
  return i.note || '';
};

const extraText = (e) => {
  const parts = [];
  if (e.tier1) parts.push(`${fmtHours(e.tier1)} à +${e.rates.tier1} %`);
  if (e.tier2) parts.push(`${fmtHours(e.tier2)} à +${e.rates.tier2} %`);
  return parts.join(', ') || 'aucune';
};
const complementaryText = (c) => {
  const parts = [];
  if (c.low) parts.push(`${fmtHours(c.low)} à +10 %`);
  if (c.high) parts.push(`${fmtHours(c.high)} à +25 %`);
  return parts.join(', ') || 'aucune';
};

// « Excep : Prime de fin d'année ; PPV_MT : Prime de partage (31 déc.) »
const silaeColumnsText = (e) => e.items.filter((i) => i.kind === 'prime' && columnOf(i.silaeCode))
  .map((i) => `${columnOf(i.silaeCode)} : ${i.label || 'Prime'}${i.date ? ` (${shortDate(i.date)})` : ''}`).join(' ; ') || 'aucune';

const payText = (e) => (e.fixedPay
  ? `fixe${e.monthlySalary ? ` (${fmtEuros(e.monthlySalary)} brut par mois)` : ''}`
  : `à l'heure (${fmtHours(e.hours)} travaillées)`);

// Liste de changements lisibles : [{ name, field, before, after }]
const diffRecaps = (before, after) => {
  if (!before || !after) return [];
  const changes = [];
  const oldById = new Map(before.employees.map((e) => [e.id, e]));
  const newById = new Map(after.employees.map((e) => [e.id, e]));
  const name = (e) => `${e.firstName} ${e.lastName}`;
  const push = (e, field, b, a) => { if (b !== a) changes.push({ userId: e.id, name: name(e), field, before: b, after: a }); };

  for (const e of after.employees) {
    const o = oldById.get(e.id);
    if (!o) { changes.push({ userId: e.id, name: name(e), field: 'Salarié', before: 'absent du récap', after: 'ajouté au récap' }); continue; }
    if (o.fixedPay || e.fixedPay) {
      push(e, 'Rémunération', payText(o), payText(e));
    }
    if (!o.fixedPay && !e.fixedPay) push(e, 'Heures travaillées', fmtHours(o.hours), fmtHours(e.hours));
    if (!o.fixedPay || !e.fixedPay) push(e, 'Heures sup.', extraText({ ...o.overtime, rates: before.rates }), extraText({ ...e.overtime, rates: after.rates }));
    if (!o.fixedPay || !e.fixedPay) push(e, 'Heures compl.', complementaryText(o.complementary), complementaryText(e.complementary));
    if (!o.fixedPay || !e.fixedPay) push(e, 'Absences', o.absences.map(absenceText).join(' ; ') || 'aucune', e.absences.map(absenceText).join(' ; ') || 'aucune');
    const kindText = (emp, kind) => emp.items.filter((i) => i.kind === kind).map(itemText).join(' ; ') || 'aucun';
    push(e, 'Primes', kindText(o, 'prime'), kindText(e, 'prime'));
    push(e, 'Acomptes', kindText(o, 'acompte'), kindText(e, 'acompte'));
    push(e, 'Tickets restaurant', kindText(o, 'tickets'), kindText(e, 'tickets'));
    push(e, 'Remarques', kindText(o, 'remarque'), kindText(e, 'remarque'));
    push(e, 'Entrée', o.entry ? shortDate(o.entry) : 'aucune', e.entry ? shortDate(e.entry) : 'aucune');
    push(e, 'Sortie', o.exit ? shortDate(o.exit) : 'aucune', e.exit ? shortDate(e.exit) : 'aucune');
    // Ce que les fichiers Silae ont en plus (copie envoyée avec eux seulement)
    if (before.silae && after.silae) {
      push(e, 'Matricule', o.matricule || 'aucun', e.matricule || 'aucun');
      push(e, 'Colonnes Silae', silaeColumnsText(o), silaeColumnsText(e));
    }
    // Copies envoyées avant le 16 déc. 2026 : pas de fériés, rien à comparer
    if (o.holidaysWorked) {
      push(e, 'Fériés travaillés', o.holidaysWorked.map(holidayWorkedText).join(' ; ') || 'aucun',
        (e.holidaysWorked ?? []).map(holidayWorkedText).join(' ; ') || 'aucun');
    }
  }
  for (const o of before.employees) {
    if (!newById.has(o.id)) changes.push({ userId: o.id, name: name(o), field: 'Salarié', before: 'dans le récap', after: 'retiré du récap' });
  }
  return changes;
};

module.exports = {
  NOT_IN_PAYROLL, NOT_IN_PAYROLL_SQL, isFixedPay,
  computeRecap, diffRecaps, weeksOfMonth, parseMonth, monthKey, monthLabel,
  fmtHours, fmtDecimal, fmtEuros, shortDate, longDate, rangeLabel, rangesLabel, absenceText, itemText,
  holidayWorkedText, holidaysNote,
  ABSENCE_COLUMNS, MONTHS,
};
