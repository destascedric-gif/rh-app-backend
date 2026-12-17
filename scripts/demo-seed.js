// Compte de démonstration Orgaly : une pharmacie fictive, prête à être
// montrée à un prospect (gérant + employés, planning, congés, pointages).
//
//   npm run demo
//
// Crée le compte s'il n'existe pas, sinon le remet à neuf : toutes ses
// données sont effacées puis recréées autour de la date du jour, pour que la
// démo ait toujours l'air vivante. Le mot de passe est conservé d'une remise à
// neuf à l'autre ; il n'est généré qu'à la création et écrit dans
// Identifiants/demo-identifiants.txt (dossier Orgaly dans OneDrive, hors des
// dépôts git ; voir CREDENTIALS_FILE).
//
// Les adresses en @demo.myorgaly.fr ne reçoivent jamais d'e-mail (mailer.js).
require('dotenv').config();
const fs     = require('fs');
const os     = require('os');
const path   = require('path');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const db     = require('../src/config/db');
const { DEMO_EMAIL_DOMAIN } = require('../src/config/mailer');
const { toLocalDateString } = require('../src/utils/date');
const { recomputeUsedLeave } = require('../src/services/leaveBalance.service');
const { seedRecap } = require('./demo-recap');
const { DEFAULT_LEAVE_ACCRUAL, getFrenchHolidays } = require('../src/services/leaves.service');

const ADMIN_EMAIL = `gerant${DEMO_EMAIL_DOMAIN}`;
const EMPLOYEE_EMAIL = `sarah${DEMO_EMAIL_DOMAIN}`;
// Depuis le 7 déc. 2026, le code vit dans C:\Orgaly-code, hors OneDrive : le
// dossier Identifiants n'est plus forcément à côté du code. On le cherche à côté
// du code (ancien rangement), puis dans le dossier Orgaly de OneDrive.
// DEMO_CREDENTIALS_FILE (.env) permet d'imposer un autre chemin.
const CREDENTIALS_FILE = (() => {
  if (process.env.DEMO_CREDENTIALS_FILE) return process.env.DEMO_CREDENTIALS_FILE;
  const candidates = [
    path.join(__dirname, '..', '..', 'Identifiants', 'demo-identifiants.txt'),
    path.join(os.homedir(), 'OneDrive', 'Documents', 'Orgaly', 'Identifiants', 'demo-identifiants.txt'),
  ];
  return candidates.find((f) => fs.existsSync(f))
    || candidates.find((f) => fs.existsSync(path.dirname(f)))
    || candidates[0];
})();

const COMPANY = {
  name: 'Pharmacie des Tilleuls (démo)',
  address: '12 rue des Tilleuls', postal_code: '77380', city: 'Combs-la-Ville', sector: 'Pharmacie',
};

// Horaires types de la pharmacie (ouverte du lundi au samedi, 9h30 – 19h),
// chacun avec sa pause et sa couleur (palette de shiftColors.js)
const SLOTS = {
  O: { name: 'Ouverture', start: '09:30', end: '18:30', brk: ['12:30', '13:30'], color: '#3457D5' },
  F: { name: 'Fermeture', start: '10:00', end: '19:00', brk: ['13:30', '14:30'], color: '#B9791E' },
};
// Demi-journées saisies à la main (pas des horaires types, donc couleur
// « Autre horaire ») : elles complètent les semaines au bon nombre d'heures.
const HALF_DAYS = {
  D: { start: '10:00', end: '13:00' }, // 3 h : 4 journées + D = 35 h
  Q: { start: '10:00', end: '14:00' }, // 4 h : 3 journées + Q = 28 h
};
const breakMinutes = (slot) => {
  const toMin = (t) => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
  return toMin(slot.brk[1]) - toMin(slot.brk[0]);
};

// Équipe : semaine type du lundi au samedi (O/F = horaire type, D/Q =
// demi-journée, R = repos), décalée d'un jour chaque semaine pour varier le
// planning. Semaine type = durée du contrat (35 h, 28 h, 24 h). Pendant les
// « overtime » (n° de semaine, 4 = semaine en cours), la demi-journée devient
// une journée entière : 40 h, soit 5 h supplémentaires (ou des heures
// complémentaires pour un temps partiel) — de quoi montrer les deux cas.
const TEAM = [
  { first: 'Sarah',  last: 'Benali',   email: EMPLOYEE_EMAIL, job: 'Préparatrice en pharmacie', contract: 'CDI', time: 'Temps plein', hours: 35, salary: 2150, hire: '2022-09-01', week: 'FOFRDF', overtime: [4, 6] },
  { first: 'Julie',  last: 'Moreau',   job: 'Pharmacienne adjointe',     contract: 'CDI', time: 'Temps plein', hours: 35, salary: 3400, hire: '2019-03-15', week: 'OFRFDO', overtime: [] },
  { first: 'Mehdi',  last: 'Lefèvre',  job: 'Préparateur en pharmacie',  contract: 'CDI', time: 'Temps plein', hours: 35, salary: 2150, hire: '2021-01-04', week: 'FRODFO', overtime: [1, 4, 6] },
  { first: 'Camille', last: 'Roux',    job: 'Préparatrice en pharmacie', contract: 'CDI', time: 'Temps plein', hours: 35, salary: 2200, hire: '2023-05-02', week: 'RFODOF', overtime: [3] },
  { first: 'Inès',   last: 'Fontaine', job: 'Apprentie préparatrice',    contract: 'Alternance', time: 'Temps partiel', hours: 28, salary: 1100, hire: '2025-09-01', week: 'ORFRQF', overtime: [4] },
  { first: 'Thomas', last: 'Girard',   job: 'Rayonniste',                contract: 'CDD', time: 'Temps partiel', hours: 24, salary: 1450, hire: '2026-04-01', week: 'RORFRF', overtime: [] },
];

const addDays = (d, n) => { const r = new Date(d); r.setDate(r.getDate() + n); return r; };
const iso = (d) => toLocalDateString(d);
const mondayOf = (d) => { const r = new Date(d); r.setHours(12, 0, 0, 0); return addDays(r, -((r.getDay() + 6) % 7)); };

// Mot de passe déjà noté dans demo-identifiants.txt : repris tel quel quand
// le compte est créé sur une base neuve (base d'essai locale, 28 nov. 2026),
// pour ne jamais écraser le fichier ni changer le mot de passe de la démo.
const savedPassword = () => {
  try {
    const line = fs.readFileSync(CREDENTIALS_FILE, 'utf8').split(/\r?\n/).find((l) => /^Mot de passe/i.test(l));
    return line ? line.split(':').slice(1).join(':').trim() || null : null;
  } catch {
    return null;
  }
};

const readablePassword = () =>
  `Tilleuls-${crypto.randomInt(1000, 10000)}-${crypto.randomBytes(2).toString('hex')}`;

const wipeCompany = async (companyId) => {
  // Références vers les utilisateurs sans suppression en cascade : d'abord
  await db.query('DELETE FROM documents WHERE company_id = $1', [companyId]);
  await db.query('DELETE FROM leave_requests WHERE company_id = $1', [companyId]);
  await db.query('DELETE FROM shifts WHERE company_id = $1', [companyId]);
  await db.query('DELETE FROM meetings WHERE company_id = $1', [companyId]);
  await db.query('DELETE FROM payslips WHERE company_id = $1', [companyId]);
  await db.query('DELETE FROM payroll_recaps WHERE company_id = $1', [companyId]);
  await db.query("DELETE FROM users WHERE company_id = $1 AND role = 'employee'", [companyId]);
  await db.query('DELETE FROM shift_templates WHERE company_id = $1', [companyId]);
};

const main = async () => {
  const existing = await db.query(
    'SELECT id, company_id, password_hash FROM users WHERE email = $1', [ADMIN_EMAIL]
  );

  let password = null;
  let passwordHash;
  let companyId;
  let adminId;

  if (existing.rows[0]) {
    ({ company_id: companyId, id: adminId, password_hash: passwordHash } = existing.rows[0]);
    await wipeCompany(companyId);
    await db.query(
      `UPDATE company SET name = $1, address = $2, postal_code = $3, city = $4, sector = $5,
              plan = 'pro', primary_color = DEFAULT,
              default_weekly_hours = DEFAULT, leave_accrual_per_month = $7,
              overtime_tier1_rate = DEFAULT, overtime_tier2_rate = DEFAULT,
              overtime_tier2_threshold_hours = DEFAULT,
              manager_in_schedule = DEFAULT, meetings_count_as_work = DEFAULT,
              team_schedule_visible = DEFAULT,
              -- La pharmacie de démo ouvre du lundi au samedi (le planning
              -- d'exemple a des créneaux le samedi ; avant : samedi fermé
              -- par défaut, d'où des « Jour fermé » partout)
              open_days = '1111110',
              pentecost_monday_worked = DEFAULT,
              idcc = '1996', collective_agreement = 'Pharmacie d''officine'
       WHERE id = $6`,
      [COMPANY.name, COMPANY.address, COMPANY.postal_code, COMPANY.city, COMPANY.sector, companyId, DEFAULT_LEAVE_ACCRUAL]
    );
    // Fériés : tous fermés (aucun réglage), la pharmacie de démo ne fait pas de garde
    await db.query('DELETE FROM holiday_settings WHERE company_id = $1', [companyId]);
    console.log('Compte de démonstration existant : données remises à neuf.');
  } else {
    const saved = savedPassword();
    password = saved ? null : readablePassword(); // null = fichier déjà à jour
    passwordHash = await bcrypt.hash(saved || password, 12);
    // Plan Pro : la démo compte plus de 5 employés, et l'ajout d'un employé
    // doit rester possible pendant une présentation.
    companyId = (await db.query(
      `INSERT INTO company (name, address, postal_code, city, sector, plan, leave_accrual_per_month,
                           idcc, collective_agreement, open_days)
       VALUES ($1, $2, $3, $4, $5, 'pro', $6, '1996', 'Pharmacie d''officine', '1111110') RETURNING id`,
      [COMPANY.name, COMPANY.address, COMPANY.postal_code, COMPANY.city, COMPANY.sector, DEFAULT_LEAVE_ACCRUAL]
    )).rows[0].id;
    adminId = (await db.query(
      `INSERT INTO users (company_id, first_name, last_name, email, password_hash, role, invite_accepted,
                          job_title, phone, cgu_accepted_at, cgu_version)
       VALUES ($1, 'Claire', 'Martin', $2, $3, 'admin', TRUE, 'Pharmacienne titulaire', '01 60 00 00 00', NOW(), 'demo')
       RETURNING id`,
      [companyId, ADMIN_EMAIL, passwordHash]
    )).rows[0].id;
    console.log('Compte de démonstration créé.');
  }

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
    const email = p.email ?? `${p.first.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')}${DEMO_EMAIL_DOMAIN}`;
    ids[p.first] = (await db.query(
      `INSERT INTO users (company_id, first_name, last_name, email, password_hash, role, invite_accepted,
                          job_title, hire_date, gross_salary, contract_type, work_time, weekly_hours, phone)
       VALUES ($1,$2,$3,$4,$5,'employee',TRUE,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
      [companyId, p.first, p.last, email, passwordHash, p.job, p.hire, p.salary,
       p.contract, p.time, p.hours, `06 12 34 56 ${String(10 + i).padStart(2, '0')}`]
    )).rows[0].id;
  }

  // ── Planning : 4 semaines passées + semaine en cours + 3 à venir ──
  const thisMonday = mondayOf(new Date());
  const firstMonday = addDays(thisMonday, -28);

  const leaves = [
    // Congé passé, approuvé (Sarah = compte employé de démo)
    { who: 'Sarah',  type: 'Congés payés', from: addDays(thisMonday, -14), to: addDays(thisMonday, -10), status: 'approuvé', reason: 'Vacances' },
    // Arrêt maladie récent, approuvé
    { who: 'Inès',   type: 'Congé maladie', from: addDays(thisMonday, -6), to: addDays(thisMonday, -6), status: 'approuvé' },
    // Congé à venir, approuvé
    { who: 'Julie',  type: 'Congés payés', from: addDays(thisMonday, 14), to: addDays(thisMonday, 18), status: 'approuvé', reason: 'Vacances de la Toussaint' },
    // Demandes à traiter (alimentent le tableau de bord et la cloche)
    { who: 'Mehdi',  type: 'Congés payés', from: addDays(thisMonday, 21), to: addDays(thisMonday, 25), status: 'en_attente', reason: 'Mariage de mon frère' },
    { who: 'Thomas', type: 'RTT',          from: addDays(thisMonday, 9),  to: addDays(thisMonday, 9),  status: 'en_attente' },
  ];
  const onLeave = (who, date) => leaves.find((l) => l.status === 'approuvé' && l.who === who && date >= l.from && date <= l.to);

  const closedHoliday = (day) => getFrenchHolidays(Number(day.slice(0, 4))).has(day);
  for (let w = 0; w < 8; w++) {
    const monday = addDays(firstMonday, w * 7);
    for (let d = 0; d < 6; d++) {
      const date = addDays(monday, d);
      for (const p of TEAM) {
        const leave = onLeave(p.first, date);
        if (leave) {
          const type = leave.type === 'Congé maladie' ? 'absence' : 'conge';
          await db.query(
            `INSERT INTO shifts (user_id, company_id, date, start_time, end_time, note, type, created_by)
             VALUES ($1,$2,$3,'00:00','23:59',$4,$5,$6)`,
            [ids[p.first], companyId, iso(date), leave.type, type, adminId]
          );
          continue;
        }
        // Jour férié (tous fermés à la pharmacie de démo) : ni travail ni repos
        if (closedHoliday(iso(date))) continue;
        let code = p.week[(d + w) % 6];
        if (HALF_DAYS[code] && p.overtime.includes(w)) code = 'O';
        if (code === 'R') {
          await db.query(
            `INSERT INTO shifts (user_id, company_id, date, start_time, end_time, type, created_by)
             VALUES ($1,$2,$3,'00:00','23:59','repos',$4)`,
            [ids[p.first], companyId, iso(date), adminId]
          );
          continue;
        }
        if (HALF_DAYS[code]) {
          const half = HALF_DAYS[code];
          await db.query(
            `INSERT INTO shifts (user_id, company_id, date, start_time, end_time, type, created_by)
             VALUES ($1,$2,$3,$4,$5,'travail',$6)`,
            [ids[p.first], companyId, iso(date), half.start, half.end, adminId]
          );
          continue;
        }
        const slot = SLOTS[code];
        const shiftId = (await db.query(
          `INSERT INTO shifts (user_id, company_id, date, start_time, end_time, type, created_by)
           VALUES ($1,$2,$3,$4,$5,'travail',$6) RETURNING id`,
          [ids[p.first], companyId, iso(date), slot.start, slot.end, adminId]
        )).rows[0].id;
        await db.query(
          `INSERT INTO shift_breaks (shift_id, start_time, end_time, label) VALUES ($1,$2,$3,'Pause')`,
          [shiftId, slot.brk[0], slot.brk[1]]
        );
      }
    }
  }

  // ── Réunions (affichées sous le créneau des participants) ──
  const meetings = [
    { title: 'Réunion d\'équipe', date: addDays(thisMonday, 1), start: '14:00', end: '15:00',
      who: ['Sarah', 'Julie', 'Mehdi', 'Camille'], note: 'Point sur la semaine et les promotions' },
    { title: 'Point commandes', date: addDays(thisMonday, 10), start: '13:30', end: '14:00',
      who: ['Julie', 'Camille'] },
  ];
  for (const m of meetings) {
    const meetingId = (await db.query(
      `INSERT INTO meetings (company_id, title, date, start_time, end_time, note, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
      [companyId, m.title, iso(m.date), m.start, m.end, m.note ?? null, adminId]
    )).rows[0].id;
    await db.query(
      'INSERT INTO meeting_participants (meeting_id, user_id) SELECT $1, unnest($2::uuid[])',
      [meetingId, m.who.map((w) => ids[w])]
    );
  }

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
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10, $11) RETURNING id`,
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

  // ── Pointages de Sarah sur les 2 dernières semaines ───
  const shifts = (await db.query(
    `SELECT date, start_time, end_time FROM shifts
     WHERE user_id = $1 AND type = 'travail' AND date >= $2 AND date < $3 ORDER BY date`,
    [ids.Sarah, iso(addDays(thisMonday, -14)), iso(new Date())]
  )).rows;
  for (const [i, s] of shifts.entries()) {
    const slot = Object.values(SLOTS).find((x) => s.start_time.startsWith(x.start) && s.end_time.startsWith(x.end));
    const brk = slot ? breakMinutes(slot) : 0;
    const [sh, sm] = s.start_time.split(':').map(Number);
    const [eh, em] = s.end_time.split(':').map(Number);
    const total = ((eh * 60 + em) - (sh * 60 + sm) - brk) / 60;
    await db.query(
      `INSERT INTO timesheets (user_id, company_id, date, clock_in, clock_out, break_minutes, total_hours, status)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [ids.Sarah, companyId, toLocalDateString(s.date), s.start_time, s.end_time, brk, total,
       i === shifts.length - 1 ? 'en_attente' : 'validé'] // le dernier reste à valider
    );
  }

  // ── Soldes de congés calculés à partir du planning ────
  const year = new Date().getFullYear();
  for (const id of Object.values(ids)) await recomputeUsedLeave(id, companyId, year);

  // ── Récap de paie : expert-comptable inventé, une prime, un acompte ──
  await seedRecap(db, companyId, adminId, [
    { userId: ids.Mehdi, kind: 'prime', label: 'Prime de fin d\'année', amount: 150 },
    { userId: ids.Mehdi, kind: 'acompte', amount: 200, note: 'versé le 15 du mois' },
    { userId: ids.Camille, kind: 'remarque', note: 'Mutuelle : dispense à partir du mois prochain' },
  ]);

  // ── Identifiants ───────────────────────────────────────
  if (password) {
    fs.writeFileSync(CREDENTIALS_FILE, [
      'Compte de démonstration Orgaly — myorgaly.fr',
      '',
      `Gérant  : ${ADMIN_EMAIL}`,
      `Employée : ${EMPLOYEE_EMAIL} (Sarah Benali)`,
      `Mot de passe (le même pour les deux) : ${password}`,
      '',
      'Remettre la démo à neuf : dans backend-propre, lancer « npm run demo ».',
      'Le mot de passe ne change pas lors d\'une remise à neuf.',
      '',
    ].join('\r\n'));
    console.log(`Identifiants écrits dans ${CREDENTIALS_FILE}`);
  } else {
    console.log('Mot de passe inchangé (voir demo-identifiants.txt).');
  }
};

main()
  .catch((err) => { console.error(err); process.exitCode = 1; })
  .finally(() => db.end());
