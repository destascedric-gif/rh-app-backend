const Anthropic = require('@anthropic-ai/sdk');
const db = require('../config/db');
const { gatherFacts } = require('../services/aiPlanning/facts');
const { checkPlanning, PROTECTED_TYPES } = require('../services/aiPlanning/rules');
const {
  generatePlanning, fakeAiEnabled, AiPlanningUnavailableError, AiPlanningFailedError, estimateCost, MODEL,
} = require('../services/aiPlanning/generate');
const { recordGeneration, markApplied, countMonthGenerations } = require('../services/aiUsage.service');
const { AI_MONTHLY_GENERATIONS } = require('../services/billing.service');
const { siteContext, storedSiteId } = require('../services/sites.service');
const { userScope } = require('../services/siteScope.service');

// ─────────────────────────────────────────────
// PLANNING GÉNÉRÉ PAR IA (11 nov. 2026) — règles validées par Cédric :
// Notes/Planning par IA - règles.md
// ─────────────────────────────────────────────

// Accès à la génération par IA, entreprise par entreprise
const requireAiAccess = async (req, res, next) => {
  try {
    const row = (await db.query('SELECT ai_planning_enabled FROM company WHERE id = $1', [req.user.companyId])).rows[0];
    if (!row?.ai_planning_enabled) {
      return res.status(403).json({ message: 'La génération du planning par IA n\'est pas activée pour votre entreprise.' });
    }
    next();
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Erreur serveur.' });
  }
};

// Magasin planifié (multi-magasins, 5 déc. 2026). Un seul magasin : null,
// toute l'entreprise comme avant. À partir de deux : le magasin de l'onglet
// (siteId), imposé pour un responsable (le sien). Renvoie { site } ou
// { error: [status, message] }.
const planningSite = async (req, siteId) => {
  const ctx = await siteContext(req.user.companyId);
  if (!ctx) return { site: null };
  const id = req.scopeSiteId ?? siteId;
  if (!id) return { error: [400, 'Choisissez d\'abord l\'onglet d\'un magasin : l\'IA prépare le planning magasin par magasin.'] };
  const s = ctx.byId.get(id);
  if (!s) return { error: [404, 'Magasin introuvable.'] };
  const open = (await db.query(
    `SELECT COALESCE(s.open_days, c.open_days, '1111100') AS open_days
     FROM sites s JOIN company c ON c.id = s.company_id WHERE s.id = $1`, [s.id]
  )).rows[0]?.open_days;
  return {
    site: {
      id: s.id, name: s.name, isMain: s.is_main, openDays: open,
      names: new Map([...ctx.byId.values()].map((x) => [x.id, x.name])),
    },
  };
};

// Mois demandé dans ?year=2027&month=1
const readMonth = (query) => {
  const year = Number(query.year);
  const month = Number(query.month);
  if (!Number.isInteger(year) || year < 2020 || year > 2100 || !Number.isInteger(month) || month < 1 || month > 12) return null;
  return { year, month };
};

// GET /api/ai-planning/facts?year=…&month=… — ce qu'Orgaly sait avant de
// générer : habitudes, compteur d'écart, points à signaler au gérant.
const getFacts = async (req, res) => {
  const period = readMonth(req.query);
  if (!period) return res.status(400).json({ message: 'Mois invalide.' });
  try {
    const { site, error } = await planningSite(req, req.query.siteId || undefined);
    if (error) return res.status(error[0]).json({ message: error[1] });
    const facts = await gatherFacts(db, req.user.companyId, period, { site });
    res.json({
      month: facts.month,
      range: facts.range,
      warnings: facts.habits.warnings,
      people: facts.habits.people.map((p) => ({
        userId: p.userId,
        firstName: p.firstName,
        jobTitle: p.jobTitle,
        isManager: p.isManager,
        contractHours: p.contractHours,
        meanHours: p.meanHours,
        gapHours: p.gapHours,
        contractConfirmed: p.contractConfirmed,
      })),
      existingCount: facts.existing.length,
      presenceRules: facts.presenceRules,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Erreur serveur.' });
  }
};

// POST /api/ai-planning/confirm-contract — { userId }
// « Oui, la fiche est juste » : on retient la durée du contrat confirmée,
// la question n'est plus posée (tant que le contrat ne change pas).
const confirmContract = async (req, res) => {
  const { companyId } = req.user;
  try {
    // Responsable : seulement les salariés de son magasin
    if (req.scopeSiteId) {
      const scope = await userScope(companyId, req.scopeSiteId, req.body.userId);
      if (!scope?.home) return res.status(403).json({ message: 'Réservé au gérant : ce salarié n\'est pas de votre magasin.' });
    }
    const result = await db.query(
      `UPDATE users SET planning_hours_confirmed = weekly_hours
       WHERE id = $1 AND company_id = $2 AND is_active = TRUE
       RETURNING id, planning_hours_confirmed`,
      [req.body.userId, companyId]
    );
    if (!result.rows[0]) return res.status(404).json({ message: 'Salarié introuvable.' });
    res.json({ message: 'C\'est noté : la question ne sera plus posée pour ce salarié.' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Erreur serveur.' });
  }
};

// Limite de l'option IA (15 nov. 2026) : 10 générations réussies par
// entreprise et par mois calendaire, comptées dans ai_generations.
// Une seule génération à la fois par entreprise (sinon deux clics
// rapprochés pourraient dépasser la limite).
const inProgress = new Set(); // companyId

const usageOf = async (companyId) => {
  const used = await countMonthGenerations(companyId);
  return { used, limit: AI_MONTHLY_GENERATIONS, remaining: Math.max(0, AI_MONTHLY_GENERATIONS - used) };
};

// GET /api/ai-planning/usage — générations utilisées ce mois-ci
const getUsage = async (req, res) => {
  try {
    res.json(await usageOf(req.user.companyId));
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Erreur serveur.' });
  }
};

// POST /api/ai-planning/generate — { year, month, mode, requests, previous?, refinement? }
// Renvoie une proposition (rien n'est écrit) : { slots, problems, counts, notes, attempts }
const generate = async (req, res) => {
  const { companyId } = req.user;
  const { year, month, mode, requests, previous, refinement } = req.body;
  if (!process.env.ANTHROPIC_API_KEY && !fakeAiEnabled()) {
    return res.status(503).json({ message: 'La génération par IA n\'est pas encore activée.' });
  }
  if (inProgress.has(companyId)) {
    return res.status(429).json({ message: 'Une génération est déjà en cours. Attendez qu\'elle se termine.' });
  }
  inProgress.add(companyId);
  try {
    const usage = await usageOf(companyId);
    if (usage.remaining <= 0) {
      return res.status(429).json({
        message: `Les ${usage.limit} générations de ce mois-ci ont été utilisées. Elles seront de nouveau disponibles le 1er du mois prochain.`,
        code: 'AI_MONTHLY_LIMIT',
        usage,
      });
    }
    await runGeneration(req, res, usage);
  } catch (err) {
    console.error(err);
    if (!res.headersSent) res.status(500).json({ message: 'Erreur serveur.' });
  } finally {
    inProgress.delete(companyId);
  }
};

const runGeneration = async (req, res, usage) => {
  const { companyId } = req.user;
  const { year, month, mode, requests, previous, refinement } = req.body;
  const { site, error } = await planningSite(req, req.body.siteId);
  if (error) return res.status(error[0]).json({ message: error[1] });
  // Pilotage : chaque génération est enregistrée (coût, durée, résultat),
  // réussie ou non ; pas celles de la fausse IA d'essai.
  const meter = {};
  const startedAt = Date.now();
  const record = (status, error) => {
    if (fakeAiEnabled()) return null;
    return recordGeneration({
      companyId,
      month: `${year}-${String(month).padStart(2, '0')}`,
      status,
      model: meter.model || MODEL,
      attempts: meter.attempts || 0,
      usage: meter.usage,
      costUsd: meter.usage ? estimateCost(meter.usage) : 0,
      durationMs: Date.now() - startedAt,
      refinement: Boolean(previous && refinement),
      error,
    });
  };
  try {
    const facts = await gatherFacts(db, companyId, { year, month }, { site });
    const result = await generatePlanning(facts, { mode, requests, previous, refinement, meter });
    await record('proposee');
    const used = usage.used + (fakeAiEnabled() ? 0 : 1);
    res.json({
      usage: { used, limit: usage.limit, remaining: Math.max(0, usage.limit - used) },
      slots: result.slots,
      problems: result.problems,
      counts: result.counts,
      notes: result.notes,
      attempts: result.attempts,
      warnings: facts.habits.warnings,
    });
  } catch (err) {
    record('echec', err.message);
    if (err instanceof AiPlanningUnavailableError) return res.status(503).json({ message: err.message });
    if (err instanceof AiPlanningFailedError) return res.status(502).json({ message: err.message });
    if (err instanceof Anthropic.RateLimitError) {
      return res.status(503).json({ message: 'L\'IA est très demandée en ce moment. Réessayez dans une minute.' });
    }
    // Crédit Anthropic épuisé (recharge automatique désactivée) : message clair
    // pour le gérant, signalé dans les journaux pour Cédric
    if (err instanceof Anthropic.APIError && /credit balance/i.test(err.message || '')) {
      console.error('[planning IA] crédit Anthropic épuisé');
      return res.status(503).json({ message: 'L\'IA est momentanément indisponible. Réessayez plus tard.' });
    }
    if (err instanceof Anthropic.APIError || err instanceof Anthropic.APIConnectionError) {
      console.error('[planning IA]', err.status, err.message);
      return res.status(502).json({ message: 'L\'IA n\'a pas pu répondre. Réessayez dans quelques instants.' });
    }
    console.error(err);
    res.status(500).json({ message: 'Erreur serveur.' });
  }
};

// POST /api/ai-planning/apply — { year, month, mode, slots }
// Écrit la proposition validée par le gérant. Tout est revérifié ici : les
// congés et absences ne sont jamais touchés, les cases déjà posées sont
// gardées en mode « empty », et une erreur bloquante empêche l'écriture.
const apply = async (req, res) => {
  const { companyId, id: adminId } = req.user;
  const { year, month, mode, slots } = req.body;

  let toWrite;
  let site = null;
  try {
    const planned = await planningSite(req, req.body.siteId);
    if (planned.error) return res.status(planned.error[0]).json({ message: planned.error[1] });
    site = planned.site;
    const facts = await gatherFacts(db, companyId, { year, month }, { site });
    const existing = new Map(facts.existing.map((s) => [`${s.userId}|${s.date}`, s]));
    toWrite = slots
      .filter((s) => {
        const current = existing.get(`${s.userId}|${s.date}`);
        // Jamais un congé, une absence ni un jour dans un autre magasin
        return !current || (mode === 'replace' && !PROTECTED_TYPES.includes(current.type) && !current.elsewhere);
      })
      .map((s) => (s.type === 'repos' ? { ...s, startTime: '00:00', endTime: '23:59', breaks: [] } : s));
    const check = checkPlanning({ facts, proposal: toWrite });
    const blocking = check.problems.filter((p) => p.level === 'bloquant');
    if (blocking.length > 0) {
      return res.status(400).json({ message: 'Ce planning ne respecte pas toutes les règles : corrigez-le avant de l\'appliquer.', problems: blocking });
    }
    toWrite = toWrite.map((s) => ({ ...s, replaces: existing.has(`${s.userId}|${s.date}`) }));
  } catch (err) {
    console.error(err);
    return res.status(500).json({ message: 'Erreur serveur.' });
  }

  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const counts = { added: 0, replaced: 0 };
    for (const s of toWrite) {
      // Magasin du créneau : celui qu'on planifie (plusieurs magasins), sinon
      // le magasin du salarié. Un créneau de travail posé entre-temps dans un
      // autre magasin n'est jamais écrasé.
      const shift = (await client.query(
        `INSERT INTO shifts (user_id, company_id, date, start_time, end_time, note, type, created_by, site_id)
         VALUES ($1, $2, $3, $4, $5, NULL, $6, $7,
                 CASE WHEN $8 THEN $9::uuid ELSE (SELECT site_id FROM users WHERE id = $1) END)
         ON CONFLICT (user_id, date)
         DO UPDATE SET start_time = $4, end_time = $5, note = NULL, type = $6, updated_at = NOW(),
                       site_id = EXCLUDED.site_id
         WHERE shifts.type NOT IN ('conge', 'absence')
           AND (NOT $8 OR COALESCE(shifts.type, 'travail') <> 'travail' OR shifts.site_id IS NOT DISTINCT FROM $9::uuid)
         RETURNING id`,
        [s.userId, companyId, s.date, s.startTime, s.endTime, s.type, adminId,
          Boolean(site), site ? storedSiteId({ id: site.id, is_main: site.isMain }) : null]
      )).rows[0];
      if (!shift) continue; // un congé posé entre-temps : on n'y touche pas
      await client.query('DELETE FROM shift_breaks WHERE shift_id = $1', [shift.id]);
      for (const b of s.type === 'travail' ? s.breaks : []) {
        await client.query(
          'INSERT INTO shift_breaks (shift_id, start_time, end_time, label) VALUES ($1, $2, $3, $4)',
          [shift.id, b.start_time, b.end_time, b.label || 'Pause']
        );
      }
      counts[s.replaces ? 'replaced' : 'added'] += 1;
    }
    await client.query('COMMIT');
    markApplied(companyId, `${year}-${String(month).padStart(2, '0')}`);
    res.json(counts);
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error(err);
    res.status(500).json({ message: 'Erreur serveur.' });
  } finally {
    client.release();
  }
};

module.exports = {
  requireAiAccess, getFacts, getUsage, confirmContract, generate, apply, readMonth,
};
