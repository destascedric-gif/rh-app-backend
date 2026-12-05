const db = require('../config/db');
const { toLocalDateString } = require('../utils/date');
const { findSite } = require('../services/sites.service');
const { visibleSql, NOT_YOURS } = require('../services/siteScope.service');

// Responsable d'un magasin (5 déc. 2026) : toujours son magasin, quel que
// soit l'onglet demandé ; il ne modifie que les semaines types de son magasin
const scopedSite = (req) => req.scopeSiteId ?? req.body.siteId;
const ownTemplate = async (req, id) => !req.scopeSiteId || (await db.query(
  'SELECT 1 FROM week_templates WHERE id = $1 AND company_id = $2 AND site_id = $3',
  [id, req.user.companyId, req.scopeSiteId]
)).rows.length > 0;

// ─────────────────────────────────────────────
// SEMAINES TYPES (11 nov. 2026)
// Une semaine de planning enregistrée sous un nom, à recopier en un clic.
// Règles de sécurité (validées avec Cédric) :
// - les congés et absences ne sont jamais enregistrés ni écrasés ;
// - un salarié parti (désactivé) est ignoré ;
// - « empty » ne remplit que les cases vides ; « replace » remplace les
//   créneaux et repos déjà posés (jamais un congé ou une absence) ; les
//   cases que la semaine type laisse vides ne sont jamais vidées.
// ─────────────────────────────────────────────

const COLUMNS = 'id, name, slots, site_id, created_at, updated_at';
const PROTECTED_TYPES = ['conge', 'absence'];

// 'AAAA-MM-JJ' + n jours (calcul en UTC : pas de décalage d'heure d'été)
const addDays = (iso, n) => {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const isMonday = (iso) => new Date(`${iso}T12:00:00Z`).getUTCDay() === 1;
const hhmm = (t) => String(t).slice(0, 5);

// ── Magasins (multi-magasins, 5 déc. 2026) ──
// Chaque case d'une semaine type porte son magasin (siteId) : celui du
// créneau, ou celui du salarié pour un repos. Depuis l'onglet d'un magasin,
// on n'enregistre, ne remplit et ne vide que ce magasin. Un créneau de
// travail posé dans un autre magasin n'est jamais remplacé (« elsewhere »).

// Magasins de l'entreprise : principal, ensemble des id, magasin de chaque salarié
const siteContext = async (companyId, client = db) => {
  const sites = (await client.query('SELECT id, is_main FROM sites WHERE company_id = $1', [companyId])).rows;
  const main = sites.find((x) => x.is_main)?.id ?? null;
  const homes = new Map((await client.query(
    'SELECT id, site_id FROM users WHERE company_id = $1', [companyId]
  )).rows.map((u) => [u.id, u.site_id ?? main]));
  const ids = new Set(sites.map((x) => x.id));
  return {
    main,
    // Magasin effectif d'une case : le sien s'il existe encore, sinon celui du salarié
    slotSite: (slot) => (slot.siteId && ids.has(slot.siteId) ? slot.siteId : homes.get(slot.userId) ?? main),
    shiftSite: (siteId) => siteId ?? main,
    homeOf: (userId) => homes.get(userId) ?? main,
  };
};

// Magasin choisi (onglet) : { id, is_main } ou null ; 404 s'il n'est pas à l'entreprise
const chosenSite = async (companyId, siteId) => {
  if (!siteId) return { site: null };
  const site = await findSite(companyId, siteId);
  return site ? { site } : { error: 'Magasin introuvable.' };
};

// Contenu d'une semaine (lundi → dimanche) : créneaux de travail et repos des
// salariés encore actifs, sans les congés ni les absences. Avec siteId : les
// créneaux de travail de ce magasin et les repos de ses salariés.
const readWeekSlots = async (companyId, weekStart, siteId = null) => {
  const shifts = (await db.query(
    `WITH main AS (SELECT id FROM sites WHERE company_id = $1 AND is_main)
     SELECT * FROM (
       SELECT s.id, s.user_id, s.date, s.start_time, s.end_time, COALESCE(s.type, 'travail') AS type,
              (s.date - $2::date) AS weekday,
              CASE WHEN COALESCE(s.type, 'travail') = 'travail'
                   THEN COALESCE(s.site_id, (SELECT id FROM main))
                   ELSE COALESCE(u.site_id, (SELECT id FROM main)) END AS site_id
       FROM shifts s
       JOIN users u ON u.id = s.user_id
       WHERE s.company_id = $1 AND s.date BETWEEN $2::date AND $3::date
         AND u.is_active = TRUE
         AND COALESCE(s.type, 'travail') IN ('travail', 'repos')
     ) w
     WHERE $4::uuid IS NULL OR w.site_id = $4::uuid
     ORDER BY w.date`,
    [companyId, weekStart, addDays(weekStart, 6), siteId]
  )).rows;
  if (shifts.length === 0) return [];

  const breaks = (await db.query(
    'SELECT shift_id, start_time, end_time, label FROM shift_breaks WHERE shift_id = ANY($1) ORDER BY start_time',
    [shifts.map((s) => s.id)]
  )).rows;

  return shifts.map((s) => ({
    userId:    s.user_id,
    weekday:   Number(s.weekday),
    type:      s.type,
    startTime: hhmm(s.start_time),
    endTime:   hhmm(s.end_time),
    breaks:    s.type === 'travail'
      ? breaks.filter((b) => b.shift_id === s.id)
        .map((b) => ({ start_time: hhmm(b.start_time), end_time: hhmm(b.end_time), label: b.label || 'Pause' }))
      : [],
    ...(s.site_id ? { siteId: s.site_id } : {}),
  }));
};

// GET /api/week-templates — avec leur contenu (pour l'aperçu)
const getWeekTemplates = async (req, res) => {
  const { companyId } = req.user;
  try {
    const result = await db.query(
      `SELECT ${COLUMNS} FROM week_templates
       WHERE company_id = $1 AND ($2::uuid IS NULL OR site_id IS NULL OR site_id = $2::uuid)
       ORDER BY name`,
      [companyId, req.scopeSiteId ?? null] // responsable : les siennes et celles de « Tous »
    );
    res.json(result.rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Erreur serveur.' });
  }
};

// POST /api/week-templates — enregistre la semaine qui commence à weekStart
const createWeekTemplate = async (req, res) => {
  const { companyId } = req.user;
  const { name, weekStart } = req.body;
  const siteId = scopedSite(req);
  if (!isMonday(weekStart)) return res.status(400).json({ message: 'La semaine doit commencer un lundi.' });

  try {
    const { site, error } = await chosenSite(companyId, siteId);
    if (error) return res.status(404).json({ message: error });
    const slots = await readWeekSlots(companyId, weekStart, site?.id ?? null);
    if (slots.length === 0) {
      return res.status(400).json({ message: 'Cette semaine ne contient aucun créneau ni repos à enregistrer.' });
    }
    // site_id : magasin de l'onglet où la semaine type a été enregistrée (NULL = « Tous »)
    const result = await db.query(
      `INSERT INTO week_templates (company_id, name, slots, site_id) VALUES ($1, $2, $3, $4) RETURNING ${COLUMNS}`,
      [companyId, name, JSON.stringify(slots), site?.id ?? null]
    );
    res.status(201).json(result.rows[0]);
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Erreur serveur.' });
  }
};

// PUT /api/week-templates/:id — renommer et/ou remplacer le contenu
const updateWeekTemplate = async (req, res) => {
  const { companyId } = req.user;
  const { id } = req.params;
  const { name, weekStart } = req.body;
  const siteId = scopedSite(req);
  if (weekStart && !isMonday(weekStart)) return res.status(400).json({ message: 'La semaine doit commencer un lundi.' });

  try {
    if (!(await ownTemplate(req, id))) return res.status(403).json({ message: NOT_YOURS });
    const { site, error } = await chosenSite(companyId, siteId);
    if (error) return res.status(404).json({ message: error });
    let slots = null;
    if (weekStart) {
      slots = await readWeekSlots(companyId, weekStart, site?.id ?? null);
      if (slots.length === 0) {
        return res.status(400).json({ message: 'Cette semaine ne contient aucun créneau ni repos à enregistrer.' });
      }
    }
    const result = await db.query(
      `UPDATE week_templates
       SET name = COALESCE($1, name), slots = COALESCE($2::jsonb, slots), updated_at = NOW()
       WHERE id = $3 AND company_id = $4
       RETURNING ${COLUMNS}`,
      [name || null, slots ? JSON.stringify(slots) : null, id, companyId]
    );
    if (!result.rows[0]) return res.status(404).json({ message: 'Semaine type introuvable.' });
    res.json(result.rows[0]);
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Erreur serveur.' });
  }
};

// DELETE /api/week-templates/:id
const deleteWeekTemplate = async (req, res) => {
  const { companyId } = req.user;
  const { id } = req.params;
  try {
    if (!(await ownTemplate(req, id))) return res.status(403).json({ message: NOT_YOURS });
    const result = await db.query(
      'DELETE FROM week_templates WHERE id = $1 AND company_id = $2 RETURNING id',
      [id, companyId]
    );
    if (!result.rows[0]) return res.status(404).json({ message: 'Semaine type introuvable.' });
    res.json({ message: 'Semaine type supprimée.' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Erreur serveur.' });
  }
};

// POST /api/week-templates/apply
// Body : { weekStart, mode: 'empty' | 'replace', templateId } ou { …, copyPrevious: true }
// siteId (onglet d'un magasin) : seulement les cases de ce magasin.
// Réponse : { added, replaced, kept, protected, ignored, elsewhere }
const applyWeekTemplate = async (req, res) => {
  const { companyId, id: adminId } = req.user;
  const { weekStart, mode, templateId, copyPrevious, slots: givenSlots } = req.body;
  const siteId = scopedSite(req);
  if (!isMonday(weekStart)) return res.status(400).json({ message: 'La semaine doit commencer un lundi.' });

  let slots;
  let site;
  try {
    const chosen = await chosenSite(companyId, siteId);
    if (chosen.error) return res.status(404).json({ message: chosen.error });
    site = chosen.site;
    if (givenSlots) {
      // « Annuler » après avoir vidé la semaine : on remet ce qui a été effacé
      slots = givenSlots;
    } else if (templateId) {
      const tpl = (await db.query(
        'SELECT slots FROM week_templates WHERE id = $1 AND company_id = $2',
        [templateId, companyId]
      )).rows[0];
      if (!tpl) return res.status(404).json({ message: 'Semaine type introuvable.' });
      slots = tpl.slots || [];
    } else {
      slots = await readWeekSlots(companyId, addDays(weekStart, -7), site?.id ?? null);
      if (slots.length === 0) {
        return res.status(400).json({ message: 'La semaine précédente est vide : rien à copier.' });
      }
    }
  } catch (err) {
    console.error(err);
    return res.status(500).json({ message: 'Erreur serveur.' });
  }

  const client = await db.connect();
  try {
    // Responsable : seulement les personnes de son planning
    const active = new Set((await client.query(
      `SELECT u.id FROM users u WHERE u.company_id = $1 AND u.is_active = TRUE
         AND ($2::uuid IS NULL OR ${visibleSql('u', '$2::uuid')})`,
      [companyId, req.scopeSiteId ?? null]
    )).rows.map((r) => r.id));

    const existing = new Map((await client.query(
      `SELECT user_id, date, COALESCE(type, 'travail') AS type, site_id FROM shifts
       WHERE company_id = $1 AND date BETWEEN $2::date AND $3::date`,
      [companyId, weekStart, addDays(weekStart, 6)]
    )).rows.map((r) => [`${r.user_id}|${toLocalDateString(r.date)}`, r]));
    const ctx = await siteContext(companyId, client);

    const counts = { added: 0, replaced: 0, kept: 0, protected: 0, ignored: 0, elsewhere: 0 };
    await client.query('BEGIN');

    for (const slot of slots) {
      // Onglet d'un magasin : les cases des autres magasins ne sont pas concernées
      const slotSite = ctx.slotSite(slot);
      if (site && slotSite !== site.id) continue;
      if (!active.has(slot.userId)) { counts.ignored += 1; continue; }
      const date = addDays(weekStart, slot.weekday);
      const current = existing.get(`${slot.userId}|${date}`);
      if (current && PROTECTED_TYPES.includes(current.type)) { counts.protected += 1; continue; }
      // Déjà au travail dans un autre magasin ce jour-là : on n'y touche pas
      if (current && current.type === 'travail' && ctx.shiftSite(current.site_id) !== slotSite) {
        counts.elsewhere += 1;
        continue;
      }
      // Responsable : le repos d'un renfort (posé par son magasin) reste
      if (req.scopeSiteId && current && current.type !== 'travail' && ctx.homeOf(slot.userId) !== req.scopeSiteId) {
        counts.elsewhere += 1;
        continue;
      }
      if (current && mode === 'empty') { counts.kept += 1; continue; }

      const stored = slotSite && slotSite !== ctx.main ? slotSite : null;
      const shift = (await client.query(
        `INSERT INTO shifts (user_id, company_id, date, start_time, end_time, note, type, created_by, site_id)
         VALUES ($1, $2, $3, $4, $5, NULL, $6, $7, $8)
         ON CONFLICT (user_id, date)
         DO UPDATE SET start_time = $4, end_time = $5, note = NULL, type = $6, site_id = $8, updated_at = NOW()
         RETURNING id`,
        [slot.userId, companyId, date, slot.startTime, slot.endTime, slot.type, adminId, stored]
      )).rows[0];
      await client.query('DELETE FROM shift_breaks WHERE shift_id = $1', [shift.id]);
      for (const b of slot.type === 'travail' ? slot.breaks || [] : []) {
        await client.query(
          'INSERT INTO shift_breaks (shift_id, start_time, end_time, label) VALUES ($1, $2, $3, $4)',
          [shift.id, b.start_time, b.end_time, b.label || 'Pause']
        );
      }
      counts[current ? 'replaced' : 'added'] += 1;
    }

    await client.query('COMMIT');
    res.json(counts);
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error(err);
    res.status(500).json({ message: 'Erreur serveur.' });
  } finally {
    client.release();
  }
};

// POST /api/week-templates/clear — { weekStart, userIds, siteId? }
// siteId (onglet d'un magasin) : seulement les créneaux de ce magasin et les
// repos de ses salariés.
// Vide la semaine (12 nov. 2026, demande de Cédric) : supprime les créneaux
// et repos des salariés indiqués (ceux affichés dans le planning). Les
// congés et absences ne sont jamais effacés. Renvoie ce qui a été effacé,
// au format des semaines types, pour pouvoir l'annuler.
const clearWeek = async (req, res) => {
  const { companyId } = req.user;
  const { weekStart, userIds } = req.body;
  const siteId = scopedSite(req);
  if (!isMonday(weekStart)) return res.status(400).json({ message: 'La semaine doit commencer un lundi.' });
  const { site, error } = await chosenSite(companyId, siteId);
  if (error) return res.status(404).json({ message: error });

  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const shifts = (await client.query(
      `SELECT * FROM (
         SELECT s.id, s.user_id, s.start_time, s.end_time, COALESCE(s.type, 'travail') AS type,
                (s.date - $2::date) AS weekday,
                CASE WHEN COALESCE(s.type, 'travail') = 'travail'
                     THEN COALESCE(s.site_id, (SELECT id FROM sites WHERE company_id = $1 AND is_main))
                     ELSE COALESCE(u.site_id, (SELECT id FROM sites WHERE company_id = $1 AND is_main)) END AS site_id
         FROM shifts s
         JOIN users u ON u.id = s.user_id
         WHERE s.company_id = $1 AND s.date BETWEEN $2::date AND $3::date
           AND s.user_id = ANY($4::uuid[])
           AND COALESCE(s.type, 'travail') IN ('travail', 'repos')
         FOR UPDATE OF s
       ) w
       WHERE $5::uuid IS NULL OR w.site_id = $5::uuid`,
      [companyId, weekStart, addDays(weekStart, 6), userIds, site?.id ?? null]
    )).rows;
    const ids = shifts.map((s) => s.id);
    const breaks = ids.length ? (await client.query(
      'SELECT shift_id, start_time, end_time, label FROM shift_breaks WHERE shift_id = ANY($1) ORDER BY start_time',
      [ids]
    )).rows : [];
    if (ids.length) await client.query('DELETE FROM shifts WHERE id = ANY($1) AND company_id = $2', [ids, companyId]);
    await client.query('COMMIT');

    res.json({
      deleted: ids.length,
      slots: shifts.map((s) => ({
        userId: s.user_id,
        weekday: Number(s.weekday),
        type: s.type,
        startTime: hhmm(s.start_time),
        endTime: hhmm(s.end_time),
        breaks: s.type === 'travail'
          ? breaks.filter((b) => b.shift_id === s.id)
            .map((b) => ({ start_time: hhmm(b.start_time), end_time: hhmm(b.end_time), label: b.label || 'Pause' }))
          : [],
        ...(s.site_id ? { siteId: s.site_id } : {}),
      })),
    });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error(err);
    res.status(500).json({ message: 'Erreur serveur.' });
  } finally {
    client.release();
  }
};

module.exports = {
  getWeekTemplates, createWeekTemplate, updateWeekTemplate, deleteWeekTemplate, applyWeekTemplate, clearWeek,
};
