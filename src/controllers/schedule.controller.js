const db = require('../config/db');
const { toLocalDateString } = require('../utils/date');
const { recomputeUsedLeave } = require('../services/leaveBalance.service');
const { loadHolidayRules } = require('../services/holidays.service');
const { extraMinutesForDay } = require('../services/meetingHours.service');
const { generateSchedulePdf, periodDays, MONTHS: MONTH_NAMES } = require('../services/schedulePdf.service');
const { findSite, storedSiteId, listSites, siteContext } = require('../services/sites.service');
const { visibleSql, userScope, canTouchShift, NOT_YOURS } = require('../services/siteScope.service');

// ─────────────────────────────────────────────
// UTILITAIRES
// ─────────────────────────────────────────────

// Le solde de congés est déduit du planning : toute modification d'un jour
// (ajout, remplacement, suppression d'un congé) le recalcule. Un échec ici
// ne doit pas annuler la modification du planning déjà enregistrée.
const refreshLeaveBalance = async (userId, companyId, date) => {
  try {
    const year = typeof date === 'string'
      ? Number(date.slice(0, 4))
      : date.getFullYear();
    await recomputeUsedLeave(userId, companyId, year);
  } catch (err) {
    console.error('Recalcul du solde de congés :', err);
  }
};

// Calcule la durée nette travaillée (heures totales - pauses) en minutes
const computeNetMinutes = (startTime, endTime, breaks = []) => {
  const toMinutes = (t) => {
    const [h, m] = t.split(':').map(Number);
    return h * 60 + m;
  };
  const totalMinutes  = toMinutes(endTime) - toMinutes(startTime);
  const breakMinutes  = breaks.reduce((sum, b) => {
    return sum + (toMinutes(b.end_time) - toMinutes(b.start_time));
  }, 0);
  return Math.max(0, totalMinutes - breakMinutes);
};

// Enrichit les créneaux avec leurs pauses et la durée nette
const enrichShifts = async (shifts) => {
  if (shifts.length === 0) return [];

  const shiftIds    = shifts.map((s) => s.id);
  const breaksResult = await db.query(
    `SELECT * FROM shift_breaks WHERE shift_id = ANY($1) ORDER BY start_time`,
    [shiftIds]
  );

  const breaksByShift = {};
  breaksResult.rows.forEach((b) => {
    if (!breaksByShift[b.shift_id]) breaksByShift[b.shift_id] = [];
    breaksByShift[b.shift_id].push(b);
  });

  // Couleur d'un créneau de travail = celle de l'horaire type aux mêmes
  // heures de début et de fin (null si saisi à la main : couleur neutre).
  const companyIds = [...new Set(shifts.map((s) => s.company_id))];
  const templates = (await db.query(
    'SELECT company_id, start_time, end_time, color FROM shift_templates WHERE company_id = ANY($1)',
    [companyIds]
  )).rows;
  const hhmm = (t) => String(t).slice(0, 5);
  const colorOf = (s) => {
    if ((s.type || 'travail') !== 'travail') return null;
    const match = templates.find((t) => t.company_id === s.company_id
      && hhmm(t.start_time) === hhmm(s.start_time) && hhmm(t.end_time) === hhmm(s.end_time));
    return match?.color ?? null;
  };

  return shifts.map((s) => {
    const breaks     = breaksByShift[s.id] ?? [];
    const netMinutes = computeNetMinutes(s.start_time, s.end_time, breaks);
    return {
      ...s,
      date:        toLocalDateString(s.date),
      breaks,
      color:       colorOf(s),
      net_hours:   parseFloat((netMinutes / 60).toFixed(2)),
      net_minutes: netMinutes,
    };
  });
};

// ─────────────────────────────────────────────
// LECTURE — ADMIN (tous les employés)
// ─────────────────────────────────────────────

// GET /api/schedule/admin?start=2025-06-01&end=2025-06-30&userId=xxx
// Retourne les créneaux de tous les employés (ou d'un seul si userId fourni)
const getAdminSchedule = async (req, res) => {
  const { companyId } = req.user;
  const { start, end, userId } = req.query;

  if (!start || !end) {
    return res.status(400).json({ message: 'Paramètres start et end requis.' });
  }

  try {
    let query = `
      SELECT s.*,
             u.first_name, u.last_name, u.photo_url, u.job_title
      FROM shifts s
      JOIN users u ON u.id = s.user_id
      WHERE s.company_id = $1
        AND s.date BETWEEN $2 AND $3`;

    const params = [companyId, start, end];

    // Responsable d'un magasin : les personnes de son planning seulement
    // (avec leurs jours dans les autres magasins, affichés « À … »)
    if (req.scopeSiteId) {
      params.push(req.scopeSiteId);
      query += ` AND ${visibleSql('u', `$${params.length}`)}`;
    }

    if (userId) {
      params.push(userId);
      query += ` AND s.user_id = $${params.length}`;
    }

    query += ' ORDER BY s.date, u.last_name, u.first_name';

    const result = await db.query(query, params);
    const enriched = await enrichShifts(result.rows);

    res.json(enriched);
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Erreur serveur.' });
  }
};

// ─────────────────────────────────────────────
// LECTURE — EMPLOYÉ (son planning perso)
// ─────────────────────────────────────────────

// GET /api/schedule/my?start=2025-06-01&end=2025-06-30
const getMySchedule = async (req, res) => {
  const { id: userId, companyId } = req.user;
  const { start, end } = req.query;

  if (!start || !end) {
    return res.status(400).json({ message: 'Paramètres start et end requis.' });
  }

  try {
    const result = await db.query(
      `SELECT * FROM shifts
       WHERE user_id = $1 AND company_id = $2
         AND date BETWEEN $3 AND $4
       ORDER BY date`,
      [userId, companyId, start, end]
    );

    const enriched = await enrichShifts(result.rows);

    // Plusieurs magasins (étape 6) : un jour de travail dans un autre magasin
    // que le sien porte ce magasin (nom, couleur, adresse pour l'itinéraire).
    // Avec un seul magasin, rien ne change.
    const ctx = await siteContext(companyId);
    if (ctx) {
      const me = (await db.query('SELECT site_id FROM users WHERE id = $1', [userId])).rows[0];
      const home = ctx.effective(me?.site_id ?? null);
      for (const s of enriched) {
        const site = ctx.byId.get(ctx.effective(s.site_id));
        if ((s.type || 'travail') === 'travail' && site && site.id !== home) {
          s.visit = { name: site.name, color: site.color, address: site.address };
        }
      }
    }
    res.json(enriched);
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Erreur serveur.' });
  }
};

// ─────────────────────────────────────────────
// LECTURE — PLANNING DE L'ÉQUIPE (vu par un employé)
// ─────────────────────────────────────────────

// GET /api/schedule/team?start=2026-10-01&end=2026-10-31
// Seulement si le gérant l'a autorisé (Paramètres → Planning). Les données
// sont nettoyées ici, jamais à l'écran : un congé ou une absence devient
// « absent » (aucun motif), sans note, pause ni heures.
const getTeamSchedule = async (req, res) => {
  const { companyId } = req.user;
  const { start, end } = req.query;

  if (!start || !end) {
    return res.status(400).json({ message: 'Paramètres start et end requis.' });
  }

  try {
    const company = (await db.query(
      'SELECT team_schedule_visible, manager_in_schedule FROM company WHERE id = $1',
      [companyId]
    )).rows[0];
    if (!company?.team_schedule_visible) {
      return res.status(403).json({ message: 'Le planning de l\'équipe n\'est pas partagé par votre gérant.' });
    }

    let people = (await db.query(
      `SELECT id, first_name, last_name, site_id,
              CASE WHEN role = 'admin' THEN COALESCE(NULLIF(job_title, ''), 'Gérant') ELSE job_title END AS job_title
       FROM users
       WHERE company_id = $1 AND is_active = TRUE
         AND (role = 'employee' OR (role = 'admin' AND $2))
       ORDER BY schedule_order NULLS LAST, (role = 'admin') DESC, last_name, first_name`,
      [companyId, company.manager_in_schedule]
    )).rows;

    const result = await db.query(
      `SELECT s.id, s.user_id, s.company_id, s.date, s.start_time, s.end_time, s.type, s.site_id,
              u.first_name, u.last_name
       FROM shifts s
       JOIN users u ON u.id = s.user_id
       WHERE s.company_id = $1 AND s.date BETWEEN $2 AND $3 AND s.user_id = ANY($4)
       ORDER BY s.date`,
      [companyId, start, end, people.map((p) => p.id)]
    );
    let enriched = await enrichShifts(result.rows);

    // Plusieurs magasins (étape 6) : l'équipe de SON magasin, plus celle du
    // magasin où il va en renfort sur la période affichée, plus les renforts
    // qui viennent dans ces magasins. Pastille du magasin sur les créneaux
    // faits ailleurs que dans le sien. Avec un seul magasin, rien ne change.
    const ctx = await siteContext(companyId);
    const marks = new Map(); // id du créneau → { name, color }
    if (ctx) {
      const me = (await db.query('SELECT site_id FROM users WHERE id = $1', [req.user.id])).rows[0];
      const home = ctx.effective(me?.site_id ?? null);
      const isWork = (s) => (s.type || 'travail') === 'travail';
      const shown = new Set([home]);
      for (const s of enriched) {
        if (s.user_id === req.user.id && isWork(s)) shown.add(ctx.effective(s.site_id));
      }
      const keep = new Set(people
        .filter((p) => p.id === req.user.id
          || shown.has(ctx.effective(p.site_id))
          || enriched.some((s) => s.user_id === p.id && isWork(s) && shown.has(ctx.effective(s.site_id))))
        .map((p) => p.id));
      const homeOf = (p) => ctx.effective(p.site_id);
      people = people
        .filter((p) => keep.has(p.id))
        // Son magasin d'abord, l'ordre du gérant gardé ensuite
        .sort((a, b) => Number(homeOf(a) !== home) - Number(homeOf(b) !== home))
        .map((p) => {
          const site = ctx.byId.get(homeOf(p));
          return site && site.id !== home ? { ...p, fromSite: { name: site.name, color: site.color } } : p;
        });
      enriched = enriched.filter((s) => keep.has(s.user_id));
      for (const s of enriched) {
        const site = ctx.byId.get(ctx.effective(s.site_id));
        if (isWork(s) && site && site.id !== home) marks.set(s.id, { name: site.name, color: site.color });
      }
    }
    people = people.map(({ site_id: _siteId, ...p }) => p);

    const shifts = enriched.map((s) => ({
      id:         s.id,
      user_id:    s.user_id,
      date:       s.date,
      start_time: s.start_time,
      end_time:   s.end_time,
      type:       s.type === 'conge' || s.type === 'absence' ? 'absent' : (s.type || 'travail'),
      color:      s.color,
      first_name: s.first_name,
      last_name:  s.last_name,
      ...(marks.has(s.id) ? { siteMark: marks.get(s.id) } : {}),
    }));

    res.json({ people, shifts });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Erreur serveur.' });
  }
};

// ─────────────────────────────────────────────
// CRÉATION D'UN CRÉNEAU — ADMIN
// ─────────────────────────────────────────────

// POST /api/schedule
// Body: { userId, date, startTime, endTime, note, breaks: [{startTime, endTime, label}] }
const createShift = async (req, res) => {
  const { companyId, id: adminId } = req.user;
  const { userId, date, startTime, endTime, note, breaks = [], type = 'travail', siteId } = req.body;

  // Vérifie que l'employé appartient à l'entreprise
  const empCheck = await db.query(
    'SELECT id, first_name, site_id FROM users WHERE id = $1 AND company_id = $2',
    [userId, companyId]
  );
  if (empCheck.rows.length === 0) {
    return res.status(404).json({ message: 'Employé introuvable.' });
  }
  const emp = empCheck.rows[0];

  // Responsable : seulement dans son magasin, pour les personnes de son
  // planning ; repos, congé ou absence seulement pour ses salariés ; jamais
  // à la place d'un jour posé ailleurs (repos, congé… d'un renfort)
  if (req.scopeSiteId) {
    const scope = await userScope(companyId, req.scopeSiteId, userId);
    if (!scope?.visible || (siteId && siteId !== req.scopeSiteId) || (type !== 'travail' && !scope.home)) {
      return res.status(403).json({ message: NOT_YOURS });
    }
    if (!scope.home) {
      const existing = (await db.query(
        "SELECT COALESCE(type, 'travail') AS type FROM shifts WHERE user_id = $1 AND date = $2", [userId, date]
      )).rows[0];
      if (existing && existing.type !== 'travail') {
        return res.status(409).json({ message: `${emp.first_name} n'est pas disponible ce jour-là (${existing.type === 'repos' ? 'repos' : 'congé ou absence'}).` });
      }
    }
    req.body.siteId = req.scopeSiteId;
  }

  // Magasin du créneau (multi-magasins, 5 déc. 2026). Choisi (onglet d'un
  // magasin) : vérifié ; sinon le magasin principal du salarié. NULL = magasin
  // principal de l'entreprise. Un seul créneau par jour et par personne : on
  // ne remplace pas en silence un créneau de travail posé dans un autre magasin.
  const wantedSite = req.scopeSiteId ?? siteId;
  const chosen = Boolean(wantedSite);
  let site = emp.site_id;
  if (chosen) {
    const found = await findSite(companyId, wantedSite);
    if (!found) return res.status(404).json({ message: 'Magasin introuvable.' });
    site = storedSiteId(found);
    const other = (await db.query(
      `SELECT st.name FROM shifts s
       LEFT JOIN sites st ON st.id = COALESCE(s.site_id, (SELECT id FROM sites WHERE company_id = s.company_id AND is_main))
       WHERE s.user_id = $1 AND s.date = $2 AND COALESCE(s.type, 'travail') = 'travail'
         AND s.site_id IS DISTINCT FROM $3::uuid`,
      [userId, date, site]
    )).rows[0];
    if (other && type === 'travail') {
      return res.status(409).json({
        message: `${emp.first_name} travaille déjà ${other.name ? `à ${other.name}` : 'dans un autre magasin'} ce jour-là : `
          + 'un seul créneau par jour. Modifiez-le depuis le planning de ce magasin.',
      });
    }
  }

  const client = await db.connect();
  try {
    await client.query('BEGIN');

    // Crée le créneau (ON CONFLICT remplace si même jour/employé ; sans
    // magasin choisi, le créneau remplacé garde son magasin)
    const shiftResult = await client.query(
      `INSERT INTO shifts (user_id, company_id, date, start_time, end_time, note, type, created_by, site_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (user_id, date)
       DO UPDATE SET start_time = $4, end_time = $5, note = $6, type = $7, updated_at = NOW(),
                     site_id = CASE WHEN $10 THEN $9 ELSE shifts.site_id END
       RETURNING *`,
      [userId, companyId, date, startTime, endTime, note, type, adminId, site, chosen]
    );

    const shift = shiftResult.rows[0];

    // Supprime les anciennes pauses et recrée
    await client.query('DELETE FROM shift_breaks WHERE shift_id = $1', [shift.id]);

    for (const b of breaks) {
      await client.query(
        `INSERT INTO shift_breaks (shift_id, start_time, end_time, label)
         VALUES ($1, $2, $3, $4)`,
        [shift.id, b.start_time, b.end_time, b.label ?? 'Pause']
      );
    }

    await client.query('COMMIT');
    await refreshLeaveBalance(userId, companyId, shift.date);

    // Retourne le créneau enrichi
    const [enriched] = await enrichShifts([shift]);
    res.status(201).json(enriched);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error(err);
    res.status(500).json({ message: 'Erreur serveur.' });
  } finally {
    client.release();
  }
};

// ─────────────────────────────────────────────
// MODIFICATION D'UN CRÉNEAU — ADMIN
// ─────────────────────────────────────────────

// PUT /api/schedule/:id
const updateShift = async (req, res) => {
  const { companyId } = req.user;
  const { id }        = req.params;
  const { startTime, endTime, note, breaks = [], type = 'travail', siteId } = req.body;

  // Responsable : un créneau de son magasin (ou un repos/congé de ses
  // salariés) ; un renfort reste « au travail »
  if (req.scopeSiteId) {
    const ok = await canTouchShift(companyId, req.scopeSiteId, id);
    const owner = ok && (await db.query('SELECT user_id FROM shifts WHERE id = $1', [id])).rows[0];
    const scope = owner && await userScope(companyId, req.scopeSiteId, owner.user_id);
    if (!ok || (type !== 'travail' && !scope?.home)) return res.status(403).json({ message: NOT_YOURS });
    // Le responsable ne déplace pas un créneau vers un autre magasin
    if (siteId && siteId !== req.scopeSiteId) return res.status(403).json({ message: NOT_YOURS });
  }

  // Magasin (7 déc. 2026, demande de Cédric) : le gérant peut changer le
  // magasin d'un créneau depuis la fenêtre « Modifier le créneau ». Sans
  // siteId, le créneau garde son magasin.
  const moveSite = Boolean(siteId) && !req.scopeSiteId;
  let newSite = null;
  if (moveSite) {
    const found = await findSite(companyId, siteId);
    if (!found) return res.status(404).json({ message: 'Magasin introuvable.' });
    newSite = storedSiteId(found);
  }

  const client = await db.connect();
  try {
    await client.query('BEGIN');

    const result = await client.query(
      `UPDATE shifts
       SET start_time = $1, end_time = $2, note = $3, type = $4, updated_at = NOW(),
           site_id = CASE WHEN $7 THEN $8::uuid ELSE site_id END
       WHERE id = $5 AND company_id = $6
       RETURNING *`,
      [startTime, endTime, note, type, id, companyId, moveSite, newSite]
    );

    if (result.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ message: 'Créneau introuvable.' });
    }

    // Recrée les pauses
    await client.query('DELETE FROM shift_breaks WHERE shift_id = $1', [id]);
    for (const b of breaks) {
      await client.query(
        `INSERT INTO shift_breaks (shift_id, start_time, end_time, label)
         VALUES ($1, $2, $3, $4)`,
        [id, b.start_time, b.end_time, b.label ?? 'Pause']
      );
    }

    await client.query('COMMIT');
    await refreshLeaveBalance(result.rows[0].user_id, companyId, result.rows[0].date);

    const [enriched] = await enrichShifts([result.rows[0]]);
    res.json(enriched);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error(err);
    res.status(500).json({ message: 'Erreur serveur.' });
  } finally {
    client.release();
  }
};

// ─────────────────────────────────────────────
// SUPPRESSION D'UN CRÉNEAU — ADMIN
// ─────────────────────────────────────────────

// DELETE /api/schedule/:id
const deleteShift = async (req, res) => {
  const { companyId } = req.user;
  const { id }        = req.params;

  if (req.scopeSiteId && !(await canTouchShift(companyId, req.scopeSiteId, id))) {
    return res.status(403).json({ message: NOT_YOURS });
  }

  try {
    const result = await db.query(
      'DELETE FROM shifts WHERE id = $1 AND company_id = $2 RETURNING id, user_id, date',
      [id, companyId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ message: 'Créneau introuvable.' });
    }
    await refreshLeaveBalance(result.rows[0].user_id, companyId, result.rows[0].date);

    res.json({ message: 'Créneau supprimé.' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Erreur serveur.' });
  }
};

// ─────────────────────────────────────────────
// PDF DU PLANNING D'UN MOIS (gérant, 2 déc. 2026)
// ─────────────────────────────────────────────

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const timeToMin = (t) => {
  const [h, m] = String(t).slice(0, 5).split(':').map(Number);
  return h * 60 + m;
};

// Date d'édition en heure de Paris : « 2 décembre 2026 », « 1er mars 2027 »
const editedOnText = (date = new Date()) => {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('fr-FR', {
    timeZone: 'Europe/Paris', day: 'numeric', month: 'long', year: 'numeric',
  }).formatToParts(date).map((p) => [p.type, p.value]));
  return `${parts.day === '1' ? '1er' : parts.day} ${parts.month} ${parts.year}`;
};

// GET /api/schedule/admin/pdf?month=2026-12&layout=ensemble|semaines&period=semaines|mois&userIds=id1,id2
// layout : « ensemble » (vue d'ensemble) ou « semaines » (semaine par
// semaine) ; period : semaines complètes (lundi → dimanche, par défaut) ou
// du 1er au dernier jour du mois ; userIds : salariés choisis dans le menu
// des employés (tous sinon) ; siteId : planning d'un seul magasin (onglet
// du magasin, entreprise à plusieurs magasins).
const getSchedulePdf = async (req, res) => {
  const { companyId } = req.user;
  const month = String(req.query.month ?? '');
  const layout = req.query.layout ?? 'semaines';
  const period = req.query.period ?? 'semaines';

  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
    return res.status(400).json({ message: 'Mois invalide.' });
  }
  if (!['ensemble', 'semaines'].includes(layout) || !['semaines', 'mois'].includes(period)) {
    return res.status(400).json({ message: 'Mise en page ou période invalide.' });
  }
  const wanted = String(req.query.userIds ?? '').split(',').filter((id) => UUID_RE.test(id));
  // Responsable : toujours le PDF de son magasin
  const siteParam = req.scopeSiteId ?? (req.query.siteId ? String(req.query.siteId) : null);
  if (siteParam && !UUID_RE.test(siteParam)) {
    return res.status(400).json({ message: 'Magasin invalide.' });
  }

  // Ouvert à toutes les entreprises (choix de Cédric, 2 déc. 2026)
  const company = (await db.query(
    `SELECT c.name, c.primary_color, c.open_days, c.pentecost_monday_worked, c.meetings_count_as_work,
            c.multi_site_enabled
     FROM company c WHERE c.id = $1`,
    [companyId]
  )).rows[0];
  if (!company) return res.status(404).json({ message: 'Entreprise introuvable.' });

  // Plusieurs magasins (5 déc. 2026) : PDF d'un magasin, ou de tous avec la
  // pastille du magasin sur chaque créneau
  const sites = company.multi_site_enabled ? await listSites(companyId) : [];
  const multi = sites.length > 1;
  const site = siteParam ? sites.find((x) => x.id === siteParam) ?? null : null;
  if (siteParam && !site) return res.status(404).json({ message: 'Magasin introuvable.' });
  const mainId = sites.find((x) => x.is_main)?.id ?? null;
  const siteById = new Map(sites.map((x) => [x.id, x]));
  const siteOfShift = (s) => s.site_id ?? mainId;
  const isWork = (s) => (s.type || 'travail') === 'travail';

  const [year, mon] = month.split('-').map(Number);
  const days = periodDays(year, mon, period);
  const start = days[0];
  const end = days[days.length - 1];

  // Personnes du planning, dans l'ordre de l'écran (même liste que
  // GET /api/employees?planning=1 : le gérant s'il est dans le planning)
  const people = (await db.query(
    `SELECT u.id, u.first_name, u.last_name, u.role, u.is_active, u.weekly_hours, u.site_id,
            CASE WHEN u.role = 'admin' THEN COALESCE(NULLIF(u.job_title, ''), 'Gérant') ELSE u.job_title END AS job_title
     FROM users u
     JOIN company c ON c.id = u.company_id
     WHERE u.company_id = $1
       AND (u.role = 'employee' OR (u.role = 'admin' AND c.manager_in_schedule))
     ORDER BY u.schedule_order NULLS LAST, (u.role = 'admin') DESC, u.last_name, u.first_name`,
    [companyId]
  )).rows;

  let shifts = await enrichShifts((await db.query(
    'SELECT * FROM shifts WHERE company_id = $1 AND date BETWEEN $2 AND $3',
    [companyId, start, end]
  )).rows);

  // Magasin : ses salariés et ceux qui viennent y travailler ; un créneau
  // dans un autre magasin est marqué « away » (compté dans le total)
  let planning = people;
  if (site) {
    const workingHere = new Set(shifts.filter((s) => isWork(s) && siteOfShift(s) === site.id).map((s) => s.user_id));
    planning = people.filter((p) => (p.site_id ?? mainId) === site.id || workingHere.has(p.id));
    shifts = shifts.map((s) => {
      if (!isWork(s) || siteOfShift(s) === site.id) return s;
      const other = siteById.get(siteOfShift(s));
      return { ...s, away: { name: other?.name ?? 'un autre magasin', color: other?.color ?? null } };
    });
  } else if (multi) {
    shifts = shifts.map((s) => {
      const mark = isWork(s) ? siteById.get(siteOfShift(s)) : null;
      return mark ? { ...s, siteMark: { name: mark.name, color: mark.color } } : s;
    });
  }

  // Salariés partis : seulement s'ils ont encore des créneaux sur la période
  const withShifts = new Set(shifts.map((s) => s.user_id));
  let shown = planning.filter((p) => p.is_active !== false || withShifts.has(p.id));
  if (wanted.length > 0) shown = shown.filter((p) => wanted.includes(p.id));
  if (shown.length === 0) {
    return res.status(400).json({ message: 'Aucun salarié à mettre dans le PDF.' });
  }

  const meetings = (await db.query(
    `SELECT m.id, m.title, m.date, m.start_time, m.end_time,
            COALESCE(array_agg(mp.user_id::text) FILTER (WHERE mp.user_id IS NOT NULL), '{}') AS participants
     FROM meetings m
     LEFT JOIN meeting_participants mp ON mp.meeting_id = m.id
     WHERE m.company_id = $1 AND m.date BETWEEN $2 AND $3
     GROUP BY m.id`,
    [companyId, start, end]
  )).rows.map((m) => ({ ...m, date: toLocalDateString(m.date) }));

  // Réunions hors créneau comptées comme travail, si l'entreprise l'a
  // choisi : même calcul que la colonne Total de la vue Semaine
  const extraMinutes = {};
  if (company.meetings_count_as_work) {
    for (const p of shown) {
      const byDay = {};
      for (const m of meetings) {
        if (m.participants.includes(p.id)) (byDay[m.date] ??= []).push([timeToMin(m.start_time), timeToMin(m.end_time)]);
      }
      for (const [day, intervals] of Object.entries(byDay)) {
        const shift = shifts.find((s) => s.user_id === p.id && s.date === day);
        (extraMinutes[p.id] ??= {})[day] = extraMinutesForDay(intervals, shift, shift?.breaks ?? []);
      }
    }
  }

  const templates = (await db.query(
    'SELECT name, start_time, end_time, color FROM shift_templates WHERE company_id = $1 ORDER BY start_time, name',
    [companyId]
  )).rows;

  // Couleur de l'entreprise (l'ancienne valeur par défaut = bleu d'Orgaly,
  // comme normalizePrimaryColor côté écran)
  const primary = !company.primary_color || company.primary_color.toUpperCase() === '#1C4ED8'
    ? '#3457D5' : company.primary_color;

  // Jours d'ouverture : ceux du magasin ; « tous les magasins » : un jour
  // n'est fermé que si tous le sont (comme l'onglet Tous de l'écran)
  const openDays = site ? site.open_days
    : multi ? [0, 1, 2, 3, 4, 5, 6].map((i) => (sites.some((x) => (x.open_days ?? '')[i] === '1') ? '1' : '0')).join('')
    : company.open_days;

  // Jours fériés fermés : ceux du magasin ; « tous les magasins » : un férié
  // n'est fermé que si tous les magasins le sont
  const holidayRules = await loadHolidayRules(companyId);
  const holidayOptions = site ? holidayRules.optionsFor(site.id)
    : multi ? { pentecostMondayWorked: holidayRules.pentecostMondayWorked,
      openHolidays: (y) => [...new Set(sites.flatMap((x) => holidayRules.openKeys(x.id, y)))] }
    : holidayRules.optionsFor(null);

  const pdf = await generateSchedulePdf({
    layout, period, year, month: mon,
    company: { ...company, primary_color: primary, open_days: openDays },
    holidayOptions,
    site: site ? { name: site.name, color: site.color } : null,
    sites: multi && !site ? sites.map((x) => ({ name: x.name, color: x.color })) : null,
    people: shown,
    shifts,
    extraMinutes,
    templates,
    meetings,
    filtered: wanted.length > 0,
    editedOn: editedOnText(),
  });

  const title = `Planning ${MONTH_NAMES[mon - 1]} ${year}${site ? ` - ${site.name}` : ''}`;
  // Nom de fichier de secours sans accents ni espaces (vieux navigateurs)
  const ascii = site ? `-${site.name.normalize('NFD').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '')}` : '';
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition',
    `attachment; filename="Planning-${month}${ascii}.pdf"; filename*=UTF-8''${encodeURIComponent(`${title}.pdf`)}`);
  res.setHeader('Cache-Control', 'no-store');
  res.send(pdf);
};

module.exports = {
  getSchedulePdf,
  getAdminSchedule,
  getMySchedule,
  getTeamSchedule,
  createShift,
  updateShift,
  deleteShift,
};
