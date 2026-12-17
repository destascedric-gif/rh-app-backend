// 2e compte de démonstration Orgaly : une boulangerie fictive à DEUX
// magasins (Combs-la-Ville et Lieusaint), pour montrer le multi-magasins en
// prospection (accord de Cédric, 5 déc. 2026). La démo pharmacie reste à un
// seul magasin : en France, un pharmacien ne possède qu'une officine.
//
//   npm run demo-boulangerie
//
// Comme « npm run demo » : crée le compte s'il n'existe pas, sinon le remet à
// neuf (toutes ses données effacées puis recréées autour de la date du jour).
//
// Mot de passe : le MÊME que la démo pharmacie (copié depuis son compte
// gérant), pour n'avoir qu'un mot de passe à retenir. La démo pharmacie doit
// donc exister avant (npm run demo). Rien n'est écrit dans Identifiants/.
//
// Comptes (adresses en @demo.myorgaly.fr : jamais d'e-mail envoyé) :
//   boulangerie@…         gérant (Patrick Lemoine), voit les deux magasins
//   boulangerie.ines@…    responsable du magasin de Lieusaint
//   boulangerie.camille@… vendeuse de Combs, en renfort à Lieusaint
//
// Réglages posés directement (le pilotage ne les change pas pour une démo) :
// multi-magasins, paie, option IA et pointage par QR code activés.
require('dotenv').config();
const db = require('../src/config/db');
const { DEMO_EMAIL_DOMAIN } = require('../src/config/mailer');
const { toLocalDateString } = require('../src/utils/date');
const { recomputeUsedLeave } = require('../src/services/leaveBalance.service');
const { seedRecap } = require('./demo-recap');
const { DEFAULT_LEAVE_ACCRUAL, getFrenchHolidays, HOLIDAY_KEYS } = require('../src/services/leaves.service');

// Jours fériés : la boulangerie ouvre, sauf le 1er janvier, le 1er mai et Noël
const OPEN_HOLIDAYS = HOLIDAY_KEYS.filter((k) => !['jour_an', 'fete_travail', 'noel'].includes(k));
const closedHoliday = (day) => getFrenchHolidays(Number(day.slice(0, 4)), { openHolidays: OPEN_HOLIDAYS }).has(day);
const { clockSites, rebuildDay } = require('../src/services/clock.service');

const PHARMACY_ADMIN_EMAIL = `gerant${DEMO_EMAIL_DOMAIN}`;
const ADMIN_EMAIL = `boulangerie${DEMO_EMAIL_DOMAIN}`;
const emailOf = (first) =>
  `boulangerie.${first.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')}${DEMO_EMAIL_DOMAIN}`;

// SIRET fictifs : même SIREN pour les deux magasins (une seule entreprise),
// et un SIREN qui ne passe pas la clé de contrôle (Luhn) : il ne peut pas
// être celui d'une vraie entreprise.
const COMPANY = {
  name: 'Boulangerie L\'Épi d\'Or (démo)',
  address: '3 rue du Moulin', postal_code: '77380', city: 'Combs-la-Ville',
  sector: 'Boulangerie', siret: '81234567800015',
  // Magasin principal : fermé le lundi (jour de repos classique en boulangerie)
  open_days: '0111111',
};
const SECOND_SITE = {
  name: 'Lieusaint', address: '4 rue de la Gare, 77127 Lieusaint', siret: '81234567800023',
  color: '#C2416B', open_days: '1111110', // fermé le dimanche
};
const MAIN_COLOR = '#0E8A8A';

// Horaires types (communs aux deux magasins), 7 h de travail chacun, pause
// comprise : 5 jours = 35 h. Couleurs de la palette de shiftColor.js.
const SLOTS = {
  M: { name: 'Matin',      start: '06:30', end: '14:00', brk: ['10:00', '10:30'], color: '#3457D5' },
  A: { name: 'Après-midi', start: '13:00', end: '20:30', brk: ['16:00', '16:30'], color: '#B9791E' },
  F: { name: 'Fournil',    start: '04:00', end: '11:30', brk: ['08:00', '08:30'], color: '#1F7A5A' },
  L: { name: 'Labo',       start: '06:00', end: '13:30', brk: ['10:00', '10:30'], color: '#8A3FB0' },
};
const toMin = (t) => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
const breakMinutes = (slot) => toMin(slot.brk[1]) - toMin(slot.brk[0]);

// Équipe. site : 'L' = Lieusaint, sinon Combs (magasin principal). Semaines
// du lundi au dimanche, deux semaines qui alternent (A, B). Codes : M/A/F/L =
// horaire type, R = repos, '-' = magasin fermé (rien d'écrit). En minuscule :
// jour passé dans L'AUTRE magasin (Camille vient en renfort à Lieusaint le
// lundi, quand Combs est fermé, et le samedi).
const TEAM = [
  // Combs-la-Ville
  { first: 'Sarah',   last: 'Benali',   job: 'Vendeuse',  contract: 'CDI', time: 'Temps plein', hours: 35, salary: 1850, hire: '2021-06-01',
    weeks: ['-MMRAAM', '-AAMMRM'] },
  { first: 'Camille', last: 'Roux',     job: 'Vendeuse',  contract: 'CDI', time: 'Temps plein', hours: 35, salary: 1850, hire: '2023-02-13',
    weeks: ['mAAMRmR', 'mMRAMmR'], backup: true },
  { first: 'Julien',  last: 'Moreau',   job: 'Boulanger', contract: 'CDI', time: 'Temps plein', hours: 35, salary: 2300, hire: '2018-09-03',
    weeks: ['-FFFRFF', '-FFRFFF'] },
  { first: 'Mehdi',   last: 'Lefèvre',  job: 'Pâtissier', contract: 'CDI', time: 'Temps plein', hours: 35, salary: 2200, hire: '2020-01-06',
    weeks: ['-LLRLLL', '-LRLLLL'] },
  // Lieusaint (Inès en est la responsable)
  { first: 'Inès',    last: 'Fontaine', job: 'Vendeuse',  contract: 'CDI', time: 'Temps plein', hours: 35, salary: 1950, hire: '2019-04-15',
    weeks: ['AMRAMA-', 'MAMRAM-'], site: 'L', manager: true },
  { first: 'Thomas',  last: 'Girard',   job: 'Boulanger', contract: 'CDI', time: 'Temps plein', hours: 35, salary: 2250, hire: '2022-10-03',
    weeks: ['FFFRFF-', 'FFRFFF-'], site: 'L' },
  { first: 'Léa',     last: 'Petit',    job: 'Apprentie vendeuse', contract: 'Alternance', time: 'Temps partiel', hours: 28, salary: 1000, hire: '2025-09-01',
    weeks: ['RAMMAR-', 'RMAARA-'], site: 'L' },
];

const addDays = (d, n) => { const r = new Date(d); r.setDate(r.getDate() + n); return r; };
const iso = (d) => toLocalDateString(d);
const mondayOf = (d) => { const r = new Date(d); r.setHours(12, 0, 0, 0); return addDays(r, -((r.getDay() + 6) % 7)); };
const hhmm = (min) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;

const wipeCompany = async (companyId) => {
  // Même ordre que la démo pharmacie (références sans suppression en
  // cascade d'abord), puis ce qui est propre aux magasins.
  await db.query('DELETE FROM documents WHERE company_id = $1', [companyId]);
  await db.query('DELETE FROM clock_events WHERE company_id = $1', [companyId]);
  await db.query('DELETE FROM timesheets WHERE company_id = $1', [companyId]);
  await db.query('DELETE FROM leave_requests WHERE company_id = $1', [companyId]);
  await db.query('DELETE FROM shifts WHERE company_id = $1', [companyId]);
  await db.query('DELETE FROM meetings WHERE company_id = $1', [companyId]);
  await db.query('DELETE FROM payslips WHERE company_id = $1', [companyId]);
  await db.query('DELETE FROM week_templates WHERE company_id = $1', [companyId]);
  await db.query('DELETE FROM presence_rules WHERE company_id = $1', [companyId]);
  await db.query("DELETE FROM users WHERE company_id = $1 AND role = 'employee'", [companyId]);
  await db.query('DELETE FROM shift_templates WHERE company_id = $1', [companyId]);
  await db.query('DELETE FROM sites WHERE company_id = $1 AND NOT is_main', [companyId]);
};

const main = async () => {
  const pharmacy = (await db.query(
    'SELECT password_hash FROM users WHERE email = $1', [PHARMACY_ADMIN_EMAIL]
  )).rows[0];
  if (!pharmacy) {
    throw new Error('Démo pharmacie introuvable : lancez d\'abord « npm run demo » (la boulangerie reprend son mot de passe).');
  }
  const passwordHash = pharmacy.password_hash;

  const existing = (await db.query(
    'SELECT id, company_id FROM users WHERE email = $1', [ADMIN_EMAIL]
  )).rows[0];

  let companyId;
  let adminId;
  if (existing) {
    ({ company_id: companyId, id: adminId } = existing);
    await wipeCompany(companyId);
    await db.query('UPDATE users SET password_hash = $1 WHERE id = $2', [passwordHash, adminId]);
    await db.query(
      `UPDATE company SET name = $1, address = $2, postal_code = $3, city = $4, sector = $5, siret = $6,
              plan = 'pro', primary_color = DEFAULT,
              default_weekly_hours = DEFAULT, leave_accrual_per_month = $8,
              overtime_tier1_rate = DEFAULT, overtime_tier2_rate = DEFAULT,
              overtime_tier2_threshold_hours = DEFAULT,
              manager_in_schedule = DEFAULT, meetings_count_as_work = DEFAULT,
              team_schedule_visible = DEFAULT, open_days = $9,
              pentecost_monday_worked = DEFAULT,
              idcc = '0843', collective_agreement = 'Boulangerie-pâtisserie (entreprises artisanales)',
              multi_site_enabled = TRUE, ai_planning_enabled = TRUE,
              qr_clock_enabled = TRUE, clock_alert_minutes = DEFAULT, clock_alert_cases = DEFAULT,
              clock_pause_scan = DEFAULT
       WHERE id = $7`,
      [COMPANY.name, COMPANY.address, COMPANY.postal_code, COMPANY.city, COMPANY.sector, COMPANY.siret,
       companyId, DEFAULT_LEAVE_ACCRUAL, COMPANY.open_days]
    );
    console.log('Démo boulangerie existante : données remises à neuf.');
  } else {
    companyId = (await db.query(
      `INSERT INTO company (name, address, postal_code, city, sector, siret, plan, leave_accrual_per_month,
                           idcc, collective_agreement, open_days,
                           multi_site_enabled, ai_planning_enabled, qr_clock_enabled)
       VALUES ($1, $2, $3, $4, $5, $6, 'pro', $7, '0843', 'Boulangerie-pâtisserie (entreprises artisanales)', $8,
               TRUE, TRUE, TRUE)
       RETURNING id`,
      [COMPANY.name, COMPANY.address, COMPANY.postal_code, COMPANY.city, COMPANY.sector, COMPANY.siret,
       DEFAULT_LEAVE_ACCRUAL, COMPANY.open_days]
    )).rows[0].id;
    adminId = (await db.query(
      `INSERT INTO users (company_id, first_name, last_name, email, password_hash, role, invite_accepted,
                          job_title, phone, cgu_accepted_at, cgu_version)
       VALUES ($1, 'Patrick', 'Lemoine', $2, $3, 'admin', TRUE, 'Artisan boulanger, gérant', '01 99 00 12 34', NOW(), 'demo')
       RETURNING id`,
      [companyId, ADMIN_EMAIL, passwordHash]
    )).rows[0].id;
    console.log('Démo boulangerie créée.');
  }

  // ── Magasins ───────────────────────────────────────────
  // Principal (Combs-la-Ville) : créé ou remis à neuf ; ses jours d'ouverture
  // sont ceux de l'entreprise (open_days NULL, voir sites.schema.sql).
  const mainSite = (await db.query(
    `INSERT INTO sites (company_id, name, address, siret, color, is_main)
     VALUES ($1, 'Combs-la-Ville', $2, $3, $4, TRUE)
     ON CONFLICT (company_id) WHERE is_main
     DO UPDATE SET name = EXCLUDED.name, address = EXCLUDED.address, siret = EXCLUDED.siret,
                   color = EXCLUDED.color, open_days = NULL, manager_id = NULL, updated_at = NOW()
     RETURNING id`,
    [companyId, `${COMPANY.address}, ${COMPANY.postal_code} ${COMPANY.city}`, COMPANY.siret, MAIN_COLOR]
  )).rows[0].id;
  const lieusaintId = (await db.query(
    `INSERT INTO sites (company_id, name, address, siret, color, open_days, position)
     VALUES ($1, $2, $3, $4, $5, $6, 1) RETURNING id`,
    [companyId, SECOND_SITE.name, SECOND_SITE.address, SECOND_SITE.siret, SECOND_SITE.color, SECOND_SITE.open_days]
  )).rows[0].id;
  // Jours fériés : ouverts sauf le 1er janvier, le 1er mai et Noël, dans les
  // deux magasins (Lieusaint suit le magasin principal), depuis l'an dernier
  await db.query('DELETE FROM holiday_settings WHERE company_id = $1', [companyId]);
  await db.query(
    'INSERT INTO holiday_settings (company_id, site_id, year, open_holidays) VALUES ($1, NULL, $2, $3)',
    [companyId, new Date().getFullYear() - 1, OPEN_HOLIDAYS]
  );

  // site_id enregistré : NULL = magasin principal
  const stored = (code) => (code === 'L' ? lieusaintId : null);
  const otherSite = (home) => (home === 'L' ? null : lieusaintId);
  const isOpen = (site, dayIndex) => // dayIndex : 0 = lundi
    (site === 'L' ? SECOND_SITE.open_days : COMPANY.open_days)[dayIndex] === '1';

  // ── Horaires types ─────────────────────────────────────
  await db.query(
    `INSERT INTO shift_templates (company_id, name, start_time, end_time, break_start, break_end, color)
     SELECT $1, s.name, s.start_time::time, s.end_time::time, s.break_start::time, s.break_end::time, s.color
     FROM json_to_recordset($2) AS s(name text, start_time text, end_time text, break_start text, break_end text, color text)`,
    [companyId, JSON.stringify(Object.values(SLOTS).map((s) => ({
      name: s.name, start_time: s.start, end_time: s.end, break_start: s.brk[0], break_end: s.brk[1], color: s.color,
    })))]
  );

  // ── Équipe ─────────────────────────────────────────────
  const ids = {};
  for (const [i, p] of TEAM.entries()) {
    ids[p.first] = (await db.query(
      `INSERT INTO users (company_id, first_name, last_name, email, password_hash, role, invite_accepted,
                          job_title, hire_date, gross_salary, contract_type, work_time, weekly_hours, phone, site_id)
       VALUES ($1,$2,$3,$4,$5,'employee',TRUE,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
      [companyId, p.first, p.last, emailOf(p.first), passwordHash, p.job, p.hire, p.salary,
       p.contract, p.time, p.hours, `06 39 98 00 ${String(20 + i).padStart(2, '0')}`, stored(p.site)]
    )).rows[0].id;
    if (p.backup) {
      await db.query('INSERT INTO user_sites (user_id, site_id) VALUES ($1, $2)', [ids[p.first], otherSite(p.site)]);
    }
    if (p.manager) {
      await db.query('UPDATE sites SET manager_id = $1 WHERE id = $2', [ids[p.first], stored(p.site) ?? mainSite]);
    }
  }

  // ── Congés (dates autour du lundi de la semaine en cours) ──
  const thisMonday = mondayOf(new Date());
  const firstMonday = addDays(thisMonday, -28);
  const leaves = [
    // Passés ou à venir, approuvés
    { who: 'Sarah',  type: 'Congés payés',  from: addDays(thisMonday, -13), to: addDays(thisMonday, -9), status: 'approuvé', reason: 'Vacances' },
    { who: 'Mehdi',  type: 'Congé maladie', from: addDays(thisMonday, -4),  to: addDays(thisMonday, -4), status: 'approuvé' },
    { who: 'Thomas', type: 'Congés payés',  from: addDays(thisMonday, 15),  to: addDays(thisMonday, 19), status: 'approuvé', reason: 'Vacances' },
    // À traiter : Léa (Lieusaint, la responsable Inès peut répondre) et
    // Julien (Combs, seul le gérant la voit)
    { who: 'Léa',    type: 'Congés payés',  from: addDays(thisMonday, 14),  to: addDays(thisMonday, 17), status: 'en_attente', reason: 'Vacances en famille' },
    { who: 'Julien', type: 'Congés payés',  from: addDays(thisMonday, 22),  to: addDays(thisMonday, 26), status: 'en_attente' },
  ];
  const onLeave = (who, date) => leaves.find((l) => l.status === 'approuvé' && l.who === who && date >= l.from && date <= l.to);

  // ── Planning : 4 semaines passées + semaine en cours + 3 à venir ──
  for (let w = 0; w < 8; w++) {
    const monday = addDays(firstMonday, w * 7);
    for (let d = 0; d < 7; d++) {
      const date = addDays(monday, d);
      for (const p of TEAM) {
        const code = p.weeks[w % 2][d];
        if (code === '-') continue; // magasin fermé
        if (closedHoliday(iso(date))) continue; // férié fermé : ni travail ni repos
        const away = code !== code.toUpperCase(); // jour dans l'autre magasin
        const leave = onLeave(p.first, date);
        if (leave) {
          if (!isOpen(p.site, d)) continue;
          await db.query(
            `INSERT INTO shifts (user_id, company_id, date, start_time, end_time, note, type, created_by, site_id)
             VALUES ($1,$2,$3,'00:00','23:59',$4,$5,$6,$7)`,
            [ids[p.first], companyId, iso(date), leave.type,
             leave.type === 'Congé maladie' ? 'absence' : 'conge', adminId, stored(p.site)]
          );
          continue;
        }
        if (code === 'R') {
          await db.query(
            `INSERT INTO shifts (user_id, company_id, date, start_time, end_time, type, created_by, site_id)
             VALUES ($1,$2,$3,'00:00','23:59','repos',$4,$5)`,
            [ids[p.first], companyId, iso(date), adminId, stored(p.site)]
          );
          continue;
        }
        const slot = SLOTS[code.toUpperCase()];
        const shiftId = (await db.query(
          `INSERT INTO shifts (user_id, company_id, date, start_time, end_time, type, created_by, site_id)
           VALUES ($1,$2,$3,$4,$5,'travail',$6,$7) RETURNING id`,
          [ids[p.first], companyId, iso(date), slot.start, slot.end, adminId,
           away ? otherSite(p.site) : stored(p.site)]
        )).rows[0].id;
        await db.query(
          `INSERT INTO shift_breaks (shift_id, start_time, end_time, label) VALUES ($1,$2,$3,'Pause')`,
          [shiftId, slot.brk[0], slot.brk[1]]
        );
      }
    }
  }

  // ── Réunion (Combs, mardi prochain, pendant le fournil et le labo) ──
  const meetingId = (await db.query(
    `INSERT INTO meetings (company_id, title, date, start_time, end_time, note, created_by)
     VALUES ($1, 'Point commandes', $2, '11:00', '11:30', 'Commandes spéciales de la semaine', $3) RETURNING id`,
    [companyId, iso(addDays(thisMonday, 8)), adminId]
  )).rows[0].id;
  await db.query(
    'INSERT INTO meeting_participants (meeting_id, user_id) SELECT $1, unnest($2::uuid[])',
    [meetingId, [ids.Julien, ids.Mehdi]]
  );

  // ── Demandes de congé ──────────────────────────────────
  const workingDays = (from, to) => {
    let n = 0;
    for (let d = new Date(from); d <= to; d = addDays(d, 1)) if (d.getDay() !== 0 && d.getDay() !== 6) n++;
    return n;
  };
  for (const l of leaves) {
    const reqId = (await db.query(
      `INSERT INTO leave_requests (user_id, company_id, leave_type, start_date, end_date, working_days, reason,
                                   status, reviewed_by, reviewed_at, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
      [ids[l.who], companyId, l.type, iso(l.from), iso(l.to), workingDays(l.from, l.to), l.reason ?? null,
       l.status, l.status === 'approuvé' ? adminId : null, l.status === 'approuvé' ? addDays(l.from, -10) : null,
       addDays(l.from, -12)]
    )).rows[0].id;
    if (l.who === 'Sarah' && l.status === 'approuvé') {
      await db.query(
        `INSERT INTO leave_notifications (user_id, request_id, message, is_read) VALUES ($1,$2,$3,FALSE)`,
        [ids.Sarah, reqId, `✅ Votre demande de ${l.type} (${l.from.toLocaleDateString('fr-FR')} → ${l.to.toLocaleDateString('fr-FR')}) a été approuvée.`]
      );
    }
  }

  // ── Pointages par QR code des 2 dernières semaines (6 déc. 2026) ──
  // Chacun scanne l'affiche de son magasin en arrivant et en partant, à
  // quelques minutes de l'heure prévue (pas d'alerte). Cinq écarts récents
  // pour le tableau de bord : Sarah en retard, Léa partie en avance, Thomas
  // resté 35 min de plus (bouton « Mettre à l'heure pointée »), Julien
  // qui a oublié de pointer son départ, Mehdi venu un jour de repos. Camille
  // a oublié de scanner : sa dernière journée est saisie à la main, en
  // attente du gérant.
  const qrSites = await clockSites(companyId);
  const siteIdOf = (shiftSiteId) => shiftSiteId ?? qrSites.find((x) => x.is_main).id;
  const atParis = (date, min) => `${iso(date)} ${hhmm(min)}`;
  const scanAt = async (who, date, min, kind, siteId) => db.query(
    `INSERT INTO clock_events (company_id, user_id, site_id, day, at, kind, created_at)
     VALUES ($1, $2, $3, $4, ($5::timestamp AT TIME ZONE 'Europe/Paris'), $6, ($5::timestamp AT TIME ZONE 'Europe/Paris'))`,
    [companyId, ids[who], siteId, iso(date), atParis(date, min), kind]
  );
  const today = new Date();
  today.setHours(12, 0, 0, 0);
  const since = addDays(today, -14);
  const shiftsOf = async (who) => (await db.query(
    `SELECT date, start_time, end_time, site_id FROM shifts
     WHERE user_id = $1 AND type = 'travail' AND date >= $2 AND date < $3 ORDER BY date`,
    [ids[who], iso(since), iso(today)]
  )).rows;
  const sameDay = (a, b) => iso(a) === iso(b);
  const ARRIVE = [-4, -2, 1, -6, 0, 3, -1, -3];
  const LEAVE = [2, 6, 0, 11, 4, 1, 8, 3];
  for (const p of TEAM) {
    const who = p.first;
    const shifts = await shiftsOf(who);
    const last = shifts[shifts.length - 1];
    for (const [i, s] of shifts.entries()) {
      const date = new Date(s.date);
      const siteId = siteIdOf(s.site_id);
      const start = toMin(s.start_time.slice(0, 5));
      const end = toMin(s.end_time.slice(0, 5));
      const isLast = s === last;
      if (who === 'Camille' && isLast) {
        await db.query(
          `INSERT INTO timesheets (user_id, company_id, date, clock_in, clock_out, break_minutes, total_hours, note, status)
           VALUES ($1,$2,$3,$4,$5,30,$6,'Téléphone déchargé','en_attente')`,
          [ids[who], companyId, iso(date), hhmm(start), hhmm(end), Math.round(((end - start - 30) / 60) * 100) / 100]
        );
        continue;
      }
      let inAt = start + ARRIVE[i % ARRIVE.length];
      let outAt = end + LEAVE[i % LEAVE.length];
      if (who === 'Sarah' && isLast) inAt = start + 24;
      if (who === 'Léa' && isLast) outAt = end - 40;
      if (who === 'Thomas' && isLast) outAt = end + 35;
      await scanAt(who, date, inAt, 'arrivée', siteId);
      if (!(who === 'Julien' && isLast)) await scanAt(who, date, outAt, 'départ', siteId);
      await rebuildDay(db, { userId: ids[who], companyId, day: iso(date) });
    }
    // Mehdi, un jour de repos de la semaine passée : pointé sans créneau
    if (who === 'Mehdi') {
      const worked = new Set(shifts.map((s) => iso(new Date(s.date))));
      for (let k = 2; k <= 7; k++) {
        const date = addDays(today, -k);
        if (worked.has(iso(date)) || date.getDay() === 1 || sameDay(date, today)) continue; // Combs fermé le lundi
        await scanAt(who, date, toMin('06:02'), 'arrivée', siteIdOf(null));
        await scanAt(who, date, toMin('11:31'), 'départ', siteIdOf(null));
        await rebuildDay(db, { userId: ids[who], companyId, day: iso(date) });
        break;
      }
    }
  }

  // ── Soldes de congés calculés à partir du planning ────
  const year = new Date().getFullYear();
  for (const id of Object.values(ids)) await recomputeUsedLeave(id, companyId, year);

  // ── Récap de paie : expert-comptable inventé, une prime, un acompte ──
  await seedRecap(db, companyId, adminId, [
    { userId: ids.Julien, kind: 'prime', label: 'Prime de fin d\'année', amount: 150 },
    { userId: ids.Julien, kind: 'acompte', amount: 200, note: 'versé le 15 du mois' },
    { userId: ids.Mehdi, kind: 'remarque', note: 'Mutuelle : dispense à partir du mois prochain' },
  ]);

  console.log([
    '',
    'Démo boulangerie prête (même mot de passe que la démo pharmacie) :',
    `  Gérant (deux magasins)     : ${ADMIN_EMAIL}`,
    `  Responsable de Lieusaint   : ${emailOf('Inès')}`,
    `  Vendeuse en renfort        : ${emailOf('Camille')}`,
  ].join('\n'));
};

main()
  .catch((err) => { console.error(err.message || err); process.exitCode = 1; })
  .finally(() => db.end());
