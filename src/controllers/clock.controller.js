const QRCode = require('qrcode');
const db = require('../config/db');
const clock = require('../services/clock.service');
const { generateClockPoster } = require('../services/clockPoster.service');

// ─────────────────────────────────────────────
// POINTAGE PAR QR CODE (6 déc. 2026) — voir services/clock.service.js
// ─────────────────────────────────────────────

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const fail = (res, err) => {
  if (err instanceof clock.ClockError) {
    return res.status(err.status).json({ message: err.message, reason: err.reason });
  }
  console.error(err);
  return res.status(500).json({ message: 'Erreur serveur.' });
};

// Date en lettres, heure de Paris : « 6 décembre 2026 », « 1er mars 2027 »
const frLongDate = (date) => {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('fr-FR', {
    timeZone: 'Europe/Paris', day: 'numeric', month: 'long', year: 'numeric',
  }).formatToParts(new Date(date)).map((p) => [p.type, p.value]));
  return `${parts.day === '1' ? '1er' : parts.day} ${parts.month} ${parts.year}`;
};

// POST /api/clock/scan { code } — le salarié (ou le gérant) a scanné le QR
const scan = async (req, res) => {
  try {
    res.json(await clock.scan(req.user, req.body?.code));
  } catch (err) {
    fail(res, err);
  }
};

// POST /api/clock/undo { eventId } — scan par erreur (5 minutes)
const undo = async (req, res) => {
  const eventId = String(req.body?.eventId ?? '');
  if (!UUID_RE.test(eventId)) return res.status(404).json({ message: 'Pointage introuvable.' });
  try {
    await clock.undo(req.user, eventId);
    res.json({ ok: true });
  } catch (err) {
    fail(res, err);
  }
};

// GET /api/clock/settings (gérant) — QR de chaque magasin et alertes
const getSettings = async (req, res) => {
  const { companyId } = req.user;
  try {
    const c = (await db.query(
      'SELECT clock_alert_minutes, clock_alert_cases, clock_pause_scan FROM company WHERE id = $1', [companyId]
    )).rows[0];
    const sites = await clock.clockSites(companyId);
    // Aperçu du QR (dessin SVG) pour la fenêtre Paramètres → Pointage
    const withQr = await Promise.all(sites.map(async (s) => ({
      ...s,
      code_on: frLongDate(s.code_at),
      qr_svg: await QRCode.toString(s.url, { type: 'svg', margin: 0, errorCorrectionLevel: 'M', color: { dark: '#1C1A17', light: '#FFFFFF' } }),
    })));
    res.json({
      alert_minutes: c.clock_alert_minutes,
      alert_cases: c.clock_alert_cases,
      pause_scan: c.clock_pause_scan,
      sites: withQr,
    });
  } catch (err) {
    fail(res, err);
  }
};

// PUT /api/clock/settings { alertMinutes, alertCases, pauseScan } (gérant)
const updateSettings = async (req, res) => {
  const { companyId } = req.user;
  const minutes = Number(req.body?.alertMinutes);
  const cases = req.body?.alertCases;
  const pauseScan = req.body?.pauseScan;
  if (!clock.ALERT_MINUTES.includes(minutes)) return res.status(400).json({ message: 'Durée invalide.' });
  if (!Array.isArray(cases) || cases.some((k) => !clock.ALERT_CASES.includes(k))) {
    return res.status(400).json({ message: 'Choix invalide.' });
  }
  if (pauseScan !== undefined && typeof pauseScan !== 'boolean') return res.status(400).json({ message: 'Choix invalide.' });
  try {
    const row = (await db.query(
      `UPDATE company SET clock_alert_minutes = $2, clock_alert_cases = $3::text[], clock_pause_scan = COALESCE($4, clock_pause_scan)
       WHERE id = $1 RETURNING clock_alert_minutes AS alert_minutes, clock_alert_cases AS alert_cases,
                 clock_pause_scan AS pause_scan`,
      [companyId, minutes, clock.ALERT_CASES.filter((k) => cases.includes(k)), pauseScan ?? null]
    )).rows[0];
    res.json(row);
  } catch (err) {
    fail(res, err);
  }
};

// POST /api/clock/sites/:siteId/renew (gérant) — « Changer le QR »
const renew = async (req, res) => {
  const { siteId } = req.params;
  if (!UUID_RE.test(siteId)) return res.status(404).json({ message: 'Magasin introuvable.' });
  try {
    const row = await clock.renewCode(req.user.companyId, siteId);
    if (!row) return res.status(404).json({ message: 'Magasin introuvable.' });
    res.json({ ok: true });
  } catch (err) {
    fail(res, err);
  }
};

// GET /api/clock/sites/:siteId/poster (gérant) — affiche A4 en PDF
const poster = async (req, res) => {
  const { companyId } = req.user;
  const { siteId } = req.params;
  if (!UUID_RE.test(siteId)) return res.status(404).json({ message: 'Magasin introuvable.' });
  try {
    const sites = await clock.clockSites(companyId);
    const site = sites.find((s) => s.id === siteId);
    if (!site) return res.status(404).json({ message: 'Magasin introuvable.' });
    const company = (await db.query('SELECT name, clock_pause_scan FROM company WHERE id = $1', [companyId])).rows[0];
    const pdf = await generateClockPoster({
      companyName: company.name,
      siteName: sites.length > 1 ? site.name : null,
      url: site.url,
      createdOn: frLongDate(site.code_at),
      pauseScan: company.clock_pause_scan,
    });
    const label = sites.length > 1 ? ` - ${site.name}` : '';
    const ascii = label.normalize('NFD').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '');
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition',
      `attachment; filename="Affiche-pointage${ascii ? `-${ascii}` : ''}.pdf"; filename*=UTF-8''${encodeURIComponent(`Affiche de pointage${label}.pdf`)}`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(pdf);
  } catch (err) {
    fail(res, err);
  }
};

// GET /api/clock/alerts (gérant ou responsable) — écarts avec le planning
const alerts = async (req, res) => {
  try {
    res.json(await clock.listAlerts({
      companyId: req.user.companyId,
      scopeSiteId: req.scopeSiteId ?? null,
      managerId: req.user.id,
    }));
  } catch (err) {
    fail(res, err);
  }
};

// PATCH /api/clock/alerts/:timesheetId/seen { cases } (gérant ou responsable)
const seen = async (req, res) => {
  const { timesheetId } = req.params;
  if (!UUID_RE.test(timesheetId)) return res.status(404).json({ message: 'Pointage introuvable.' });
  try {
    const ok = await clock.markSeen({
      companyId: req.user.companyId,
      scopeSiteId: req.scopeSiteId ?? null,
      managerId: req.user.id,
      timesheetId,
      cases: req.body?.cases,
    });
    if (!ok) return res.status(404).json({ message: 'Pointage introuvable.' });
    res.json({ ok: true });
  } catch (err) {
    fail(res, err);
  }
};

// GET  /api/clock/alerts/:timesheetId/adjust  — aperçu (fenêtre de confirmation)
// POST /api/clock/alerts/:timesheetId/adjust  — met le planning à l'heure pointée
// (gérant ou responsable du magasin)
const adjust = async (req, res) => {
  const { timesheetId } = req.params;
  if (!UUID_RE.test(timesheetId)) return res.status(404).json({ message: 'Pointage introuvable.' });
  try {
    res.json(await clock.adjustToClock({
      companyId: req.user.companyId,
      scopeSiteId: req.scopeSiteId ?? null,
      managerId: req.user.id,
      timesheetId,
      apply: req.method === 'POST',
    }));
  } catch (err) {
    fail(res, err);
  }
};

module.exports = { scan, undo, getSettings, updateSettings, renew, poster, alerts, seen, adjust };
