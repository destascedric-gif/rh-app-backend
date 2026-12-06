const crypto = require('crypto');
const db = require('../config/db');
const { listSites } = require('./sites.service');
const { homeSql } = require('./siteScope.service');

// ─────────────────────────────────────────────────────────────
// POINTAGE PAR QR CODE EN BOUTIQUE (6 déc. 2026, demande de Cédric)
// Un QR imprimé par magasin. Le salarié le scanne avec son téléphone :
// Orgaly note l'heure (celle du serveur, à Paris), en alternant arrivée et
// départ dans la journée. La ligne du jour de « timesheets » est refaite à
// partir des scans et validée d'emblée. Les heures de PAIE restent celles du
// planning : le pointage sert seulement à repérer les écarts (alertes).
// Voir models/clock_qr.schema.sql.
// ─────────────────────────────────────────────────────────────

const PARIS_NOW = "(NOW() AT TIME ZONE 'Europe/Paris')";
// Deux scans à moins de 2 minutes : le second est ignoré (double scan)
const DUPLICATE_SECONDS = 120;
// Un scan peut être annulé par le salarié pendant 5 minutes
const UNDO_SECONDS = 300;

const ALERT_CASES = ['late', 'early', 'missing_out', 'unplanned'];
const ALERT_MINUTES = [5, 10, 15, 30, 60];

// Code du QR : 16 caractères au hasard (96 bits), impossible à deviner
const newCode = () => crypto.randomBytes(12).toString('base64url');

// Adresse imprimée dans le QR (toujours www, comme l'agenda : évite une
// redirection de myorgaly.fr vers www.myorgaly.fr au moment du scan)
const clockUrl = (code) => `${(process.env.FRONTEND_URL || 'https://www.myorgaly.fr')
  .replace(/\/+$/, '').replace('://myorgaly.fr', '://www.myorgaly.fr')}/pointer/${code}`;

const isQrClockEnabled = async (companyId) => Boolean((await db.query(
  'SELECT qr_clock_enabled FROM company WHERE id = $1', [companyId]
)).rows[0]?.qr_clock_enabled);

// Magasins qui ont un QR : tous si la fonction Magasins est active, sinon le
// seul magasin principal. Donne un code à ceux qui n'en ont pas encore.
const clockSites = async (companyId) => {
  const multi = (await db.query('SELECT multi_site_enabled FROM company WHERE id = $1', [companyId])).rows[0]?.multi_site_enabled;
  let sites = await listSites(companyId);
  if (!multi) sites = sites.filter((s) => s.is_main);
  const out = [];
  for (const s of sites) {
    let { clock_code: code, clock_code_at: codeAt } = (await db.query(
      'SELECT clock_code, clock_code_at FROM sites WHERE id = $1', [s.id]
    )).rows[0] ?? {};
    if (!code) {
      code = (await db.query(
        `UPDATE sites SET clock_code = COALESCE(clock_code, $2), clock_code_at = COALESCE(clock_code_at, NOW())
         WHERE id = $1 RETURNING clock_code`,
        [s.id, newCode()]
      )).rows[0].clock_code;
      codeAt = new Date();
    }
    out.push({ id: s.id, name: s.name, address: s.address, color: s.color, is_main: s.is_main, code, code_at: codeAt, url: clockUrl(code) });
  }
  return out;
};

// « Changer le QR » : nouveau code, l'ancienne affiche ne marche plus
const renewCode = async (companyId, siteId) => (await db.query(
  `UPDATE sites SET clock_code = $3, clock_code_at = NOW() WHERE id = $1 AND company_id = $2 RETURNING id, clock_code`,
  [siteId, companyId, newCode()]
)).rows[0] ?? null;

// ── Ligne du jour refaite à partir des scans ─────────────────
// Les scans l'emportent sur une saisie à la main du salarié ; une ligne
// corrigée par le gérant n'est plus touchée (les scans restent gardés).

const toMin = (hhmm) => {
  const [h, m] = String(hhmm).split(':').map(Number);
  return h * 60 + m;
};

// events : [{ kind, hm: 'HH:MM', site_id }] dans l'ordre. Première arrivée,
// dernier départ (si le nombre de scans est pair). Pause :
//  - pause non scannée (réglage par défaut) : pauses prévues au planning ce
//    jour-là, pour la partie comprise entre l'arrivée et le départ (un
//    salarié parti à midi n'a pas la pause de 12 h 30 en moins) ;
//  - pause scannée (company.clock_pause_scan) : temps entre un départ et le
//    retour suivant ; s'il n'a scanné que 2 fois, pauses du planning.
// plannedBreaks : [[début, fin]] en minutes depuis minuit.
const summarize = (events, plannedBreaks = [], pauseScan = false) => {
  if (!events.length) return null;
  const clockIn = events[0].hm;
  const complete = events.length % 2 === 0;
  const clockOut = complete ? events[events.length - 1].hm : null;
  let breakMinutes = 0;
  if (pauseScan && events.length > 2) {
    for (let i = 1; i + 1 < events.length; i += 2) {
      breakMinutes += Math.max(0, toMin(events[i + 1].hm) - toMin(events[i].hm));
    }
  } else {
    const from = toMin(clockIn);
    const to = clockOut ? toMin(clockOut) : Infinity;
    for (const [b0, b1] of plannedBreaks) {
      breakMinutes += Math.max(0, Math.min(b1, to) - Math.max(b0, from));
    }
  }
  let totalHours = null;
  if (clockOut) {
    const minutes = toMin(clockOut) - toMin(clockIn) - breakMinutes;
    totalHours = minutes > 0 ? parseFloat((minutes / 60).toFixed(2)) : 0;
  }
  return { clockIn, clockOut, breakMinutes, totalHours, siteId: events[0].site_id };
};

const dayEvents = async (client, userId, day) => (await client.query(
  `SELECT id, kind, site_id, to_char(at AT TIME ZONE 'Europe/Paris', 'HH24:MI') AS hm,
          EXTRACT(EPOCH FROM (NOW() - at))::int AS age
   FROM clock_events WHERE user_id = $1 AND day = $2 ORDER BY at`,
  [userId, day]
)).rows;

// Pauses du créneau de travail prévu ce jour-là : [[début, fin]] en minutes
const plannedBreaks = async (client, userId, day) => (await client.query(
  `SELECT (EXTRACT(EPOCH FROM b.start_time) / 60)::int AS b0, (EXTRACT(EPOCH FROM b.end_time) / 60)::int AS b1
   FROM shifts s JOIN shift_breaks b ON b.shift_id = s.id
   WHERE s.user_id = $1 AND s.date = $2 AND COALESCE(s.type, 'travail') = 'travail'`,
  [userId, day]
)).rows.map((r) => [r.b0, r.b1]);

// Refait la ligne du jour (exportée pour la démo boulangerie)
const rebuildDay = async (client, { userId, companyId, day }) => {
  const events = await dayEvents(client, userId, day);
  const pauseScan = (await client.query(
    'SELECT clock_pause_scan FROM company WHERE id = $1', [companyId]
  )).rows[0]?.clock_pause_scan === true;
  const sum = summarize(events, await plannedBreaks(client, userId, day), pauseScan);
  if (!sum) {
    // Plus aucun scan ce jour-là (scan annulé) : la ligne faite par les
    // scans disparaît ; une ligne corrigée par le gérant reste
    await client.query(
      "DELETE FROM timesheets WHERE user_id = $1 AND date = $2 AND source = 'qr'", [userId, day]
    );
    return;
  }
  await client.query(
    `INSERT INTO timesheets (user_id, company_id, date, clock_in, clock_out, break_minutes, total_hours, status, source, site_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'validé', 'qr', $8)
     ON CONFLICT (user_id, date) DO UPDATE SET
       clock_in = EXCLUDED.clock_in, clock_out = EXCLUDED.clock_out,
       break_minutes = EXCLUDED.break_minutes, total_hours = EXCLUDED.total_hours,
       status = 'validé', source = 'qr', site_id = EXCLUDED.site_id
     WHERE timesheets.source <> 'corrigé'`,
    [userId, companyId, day, sum.clockIn, sum.clockOut, sum.breakMinutes, sum.totalHours, sum.siteId]
  );
};

// ── Scan ─────────────────────────────────────────────────────

class ClockError extends Error {
  constructor(status, reason, message) {
    super(message);
    this.status = status;
    this.reason = reason;
  }
}

// Créneau de travail prévu ce jour-là (pour l'écran du salarié)
const plannedShift = async (client, userId, day) => (await client.query(
  `SELECT to_char(start_time, 'HH24:MI') AS start, to_char(end_time, 'HH24:MI') AS "end"
   FROM shifts WHERE user_id = $1 AND date = $2 AND COALESCE(type, 'travail') = 'travail'`,
  [userId, day]
)).rows[0] ?? null;

// Renvoie { kind, time, duplicate, event_id, can_undo, site, planned, pause_scan, first_name }
const scan = async (user, code) => {
  if (user.role === 'owner') throw new ClockError(403, 'owner', 'Le pointage est réservé aux salariés.');
  const site = (await db.query(
    `SELECT s.id, s.name, s.color, s.is_main, s.company_id, c.qr_clock_enabled, c.multi_site_enabled, c.clock_pause_scan
     FROM sites s JOIN company c ON c.id = s.company_id
     WHERE s.clock_code = $1`,
    [String(code || '').slice(0, 32)]
  )).rows[0];
  if (!site) {
    throw new ClockError(404, 'unknown', "Ce QR code ne marche plus. Demandez à votre responsable la nouvelle affiche.");
  }
  if (site.company_id !== user.companyId) {
    throw new ClockError(403, 'other_company', "Ce QR code est celui d'une autre entreprise.");
  }
  if (!site.qr_clock_enabled) {
    throw new ClockError(403, 'disabled', "Le pointage par QR code n'est pas activé pour votre entreprise.");
  }
  // Fonction Magasins coupée : seul le QR du magasin principal reste valable
  if (!site.is_main && !site.multi_site_enabled) {
    throw new ClockError(404, 'unknown', "Ce QR code ne marche plus. Demandez à votre responsable la nouvelle affiche.");
  }

  const client = await db.connect();
  try {
    await client.query('BEGIN');
    // Un scan à la fois par salarié (deux scans simultanés = un seul)
    const me = (await client.query(
      'SELECT first_name FROM users WHERE id = $1 AND company_id = $2 AND is_active FOR UPDATE',
      [user.id, user.companyId]
    )).rows[0];
    if (!me) throw new ClockError(403, 'inactive', 'Compte introuvable.');
    const day = (await client.query(`SELECT to_char(${PARIS_NOW}::date, 'YYYY-MM-DD') AS d`)).rows[0].d;
    const events = await dayEvents(client, user.id, day);
    const last = events[events.length - 1];

    let event;
    let duplicate = false;
    if (last && last.age < DUPLICATE_SECONDS) {
      event = last;
      duplicate = true;
    } else {
      const kind = events.length % 2 === 0 ? 'arrivée' : 'départ';
      event = (await client.query(
        `INSERT INTO clock_events (company_id, user_id, site_id, day, kind)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id, kind, to_char(at AT TIME ZONE 'Europe/Paris', 'HH24:MI') AS hm, 0 AS age`,
        [user.companyId, user.id, site.id, day, kind]
      )).rows[0];
      await rebuildDay(client, { userId: user.id, companyId: user.companyId, day });
    }
    const planned = await plannedShift(client, user.id, day);
    await client.query('COMMIT');
    return {
      kind: event.kind,
      time: event.hm,
      day,
      duplicate,
      event_id: event.id,
      can_undo: event.age < UNDO_SECONDS,
      site: { name: site.name, color: site.color, show: Boolean(site.multi_site_enabled) && !site.is_main },
      planned,
      pause_scan: site.clock_pause_scan === true,
      first_name: me.first_name,
    };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};

// « Annuler » (scan par erreur), seulement le dernier scan de la journée et
// pendant 5 minutes
const undo = async (user, eventId) => {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT 1 FROM users WHERE id = $1 FOR UPDATE', [user.id]);
    const ev = (await client.query(
      `SELECT e.id, to_char(e.day, 'YYYY-MM-DD') AS day,
              EXTRACT(EPOCH FROM (NOW() - e.at))::int AS age,
              NOT EXISTS (SELECT 1 FROM clock_events n WHERE n.user_id = e.user_id AND n.day = e.day AND n.at > e.at) AS is_last
       FROM clock_events e WHERE e.id = $1 AND e.user_id = $2`,
      [eventId, user.id]
    )).rows[0];
    if (!ev) throw new ClockError(404, 'unknown', 'Pointage introuvable.');
    if (!ev.is_last || ev.age > UNDO_SECONDS) {
      throw new ClockError(409, 'too_late', 'Trop tard pour annuler : demandez à votre responsable de corriger.');
    }
    await client.query('DELETE FROM clock_events WHERE id = $1', [ev.id]);
    await rebuildDay(client, { userId: user.id, companyId: user.companyId, day: ev.day });
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};

// ── Écarts avec le planning (alertes du gérant) ─────────────

const CASE_LABELS = {
  late: 'Arrivée en retard',
  early: 'Départ en avance',
  missing_out: 'Départ non pointé',
  unplanned: 'Pas prévu au planning',
};

// Écarts des 31 derniers jours, pas encore vus. scopeSiteId : responsable
// d'un magasin (pointages faits dans son magasin, sans les siens).
const listAlerts = async ({ companyId, scopeSiteId = null, managerId = null }) => {
  const cfg = (await db.query(
    `SELECT clock_alert_minutes AS minutes, clock_alert_cases AS cases, qr_clock_enabled,
            to_char(${PARIS_NOW}::date, 'YYYY-MM-DD') AS today
     FROM company WHERE id = $1`,
    [companyId]
  )).rows[0];
  if (!cfg?.qr_clock_enabled || !cfg.cases?.length) return [];

  const { rows } = await db.query(
    `SELECT t.id, to_char(t.date, 'YYYY-MM-DD') AS date,
            to_char(t.clock_in, 'HH24:MI') AS clock_in, to_char(t.clock_out, 'HH24:MI') AS clock_out,
            t.alerts_seen,
            u.id AS employee_id, u.first_name || ' ' || u.last_name AS employee_name, u.photo_url,
            to_char(s.start_time, 'HH24:MI') AS planned_start, to_char(s.end_time, 'HH24:MI') AS planned_end,
            t.site_id, st.name AS site_name, st.color AS site_color
     FROM timesheets t
     JOIN users u ON u.id = t.user_id
     LEFT JOIN shifts s ON s.user_id = t.user_id AND s.date = t.date AND COALESCE(s.type, 'travail') = 'travail'
     LEFT JOIN sites st ON st.id = t.site_id
     WHERE t.company_id = $1 AND t.source = 'qr'
       AND t.date >= ${PARIS_NOW}::date - 31 AND t.date <= ${PARIS_NOW}::date
       AND ($2::uuid IS NULL OR (COALESCE(t.site_id, ${homeSql('u')}) = $2::uuid AND u.id <> $3))
     ORDER BY t.date DESC, t.clock_in DESC`,
    [companyId, scopeSiteId, managerId]
  );

  const m = cfg.minutes;
  const alerts = [];
  for (const r of rows) {
    const found = [];
    const planned = r.planned_start && r.planned_end;
    if (planned && r.clock_in && toMin(r.clock_in) - toMin(r.planned_start) > m) {
      found.push({ key: 'late', minutes: toMin(r.clock_in) - toMin(r.planned_start) });
    }
    if (planned && r.clock_out && toMin(r.planned_end) - toMin(r.clock_out) > m) {
      found.push({ key: 'early', minutes: toMin(r.planned_end) - toMin(r.clock_out) });
    }
    if (!r.clock_out && r.date < cfg.today) found.push({ key: 'missing_out' });
    if (!planned) found.push({ key: 'unplanned' });
    const shown = found
      .filter((f) => cfg.cases.includes(f.key) && !(r.alerts_seen || []).includes(f.key))
      .map((f) => ({ ...f, label: CASE_LABELS[f.key] }));
    if (shown.length) {
      const { alerts_seen: _seen, ...rest } = r;
      alerts.push({ ...rest, cases: shown });
    }
  }
  return alerts;
};

// « Vu » : ces écarts ne sont plus signalés pour cette journée
const markSeen = async ({ companyId, scopeSiteId = null, managerId = null, timesheetId, cases }) => {
  const keys = (Array.isArray(cases) ? cases : []).filter((k) => ALERT_CASES.includes(k));
  if (!keys.length) return false;
  const r = await db.query(
    `UPDATE timesheets t
     SET alerts_seen = ARRAY(SELECT DISTINCT unnest(t.alerts_seen || $4::text[]))
     FROM users u
     WHERE t.id = $1 AND t.company_id = $2 AND u.id = t.user_id
       AND ($3::uuid IS NULL OR (COALESCE(t.site_id, ${homeSql('u')}) = $3::uuid AND u.id <> $5))
     RETURNING t.id`,
    [timesheetId, companyId, scopeSiteId, keys, managerId]
  );
  return r.rows.length > 0;
};

module.exports = {
  ALERT_CASES, ALERT_MINUTES, CASE_LABELS, ClockError,
  isQrClockEnabled, clockSites, renewCode, clockUrl, scan, undo, listAlerts, markSeen, summarize, rebuildDay,
};
