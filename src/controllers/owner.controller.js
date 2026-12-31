const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const db = require('../config/db');
const { DEMO_EMAIL_DOMAIN } = require('../config/mailer');
const { PRICING, FREE_EMPLOYEES, computePrice, syncSubscriptionQuantity } = require('../services/billing.service');

// Prix calculé d'une entreprise (tarifs du 13 nov. 2026) : rien n'est encore
// encaissé, c'est ce qu'elle paierait. Gratuite pour toujours (SAS LLDB) ou
// en période d'essai : 0 € à payer aujourd'hui, prix « normal » gardé à côté.
const withPrice = (c) => {
  // Plafond de 79 € HT par magasin quand les multi-magasins sont activés
  const price = computePrice(c.employees + (c.pending_invites || 0), c.multi_site_enabled ? c.sites : 1);
  const inTrial = Boolean(c.trial_ends_at && new Date(c.trial_ends_at) > new Date());
  return {
    ...c,
    price_month: c.free_forever ? 0 : price.monthly,
    billing_state: c.free_forever ? 'offert' : price.monthly === 0 ? 'gratuit' : inTrial ? 'essai' : 'payant',
  };
};
const { labelOf, RETENTION_DAYS } = require('../services/activityLog.service');
const { deleteCompany } = require('../services/retention.service');
const { getLast24h, getDailyHistory } = require('../services/healthHistory.service');

// ─────────────────────────────────────────────
// PAGE DE PILOTAGE — réservée au propriétaire d'Orgaly
// Uniquement des chiffres globaux par entreprise : jamais le détail des
// salariés, plannings ou congés des clients.
// ─────────────────────────────────────────────

const PERIODS = { 7: 7, 30: 30, 365: 365 };

// Le compte de démonstration n'est pas un client : exclu des chiffres
const REAL_COMPANY = `c.id NOT IN (
  SELECT u.company_id FROM users u
  WHERE u.company_id IS NOT NULL AND lower(u.email) LIKE '%' || $1
)`;

// POST /api/owner/setup  { token, password }
// Choix du mot de passe depuis le lien envoyé par scripts/create-owner.js
const setupPassword = async (req, res) => {
  const { token, password } = req.body;
  const tokenHash = crypto.createHash('sha256').update(String(token)).digest('hex');

  try {
    const owner = (await db.query(
      'SELECT id FROM platform_owners WHERE setup_token_hash = $1 AND setup_expires > NOW()',
      [tokenHash]
    )).rows[0];
    if (!owner) {
      return res.status(400).json({ message: 'Ce lien n\'est plus valable. Demandez-en un nouveau.' });
    }

    const passwordHash = await bcrypt.hash(password, 12);
    await db.query(
      `UPDATE platform_owners
       SET password_hash = $1, setup_token_hash = NULL, setup_expires = NULL,
           password_changed_at = date_trunc('second', NOW())
       WHERE id = $2`,
      [passwordHash, owner.id]
    );
    res.json({ message: 'Mot de passe enregistré. Vous pouvez vous connecter.' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Erreur serveur.' });
  }
};

// GET /api/owner/stats?days=30
const getStats = async (req, res) => {
  const days = PERIODS[req.query.days] ?? 30;
  const demo = DEMO_EMAIL_DOMAIN;

  try {
    const [totals, series, plans, companies] = await Promise.all([
      db.query(
        `SELECT
           (SELECT count(*) FROM company c WHERE ${REAL_COMPANY})::int AS companies,
           (SELECT count(*) FROM company c WHERE ${REAL_COMPANY}
              AND c.created_at >= NOW() - make_interval(days => $2))::int AS new_companies,
           (SELECT count(*) FROM users u JOIN company c ON c.id = u.company_id
              WHERE ${REAL_COMPANY} AND u.role = 'employee' AND u.is_active)::int AS employees,
           (SELECT count(*) FROM users u JOIN company c ON c.id = u.company_id
              WHERE ${REAL_COMPANY} AND u.role = 'employee' AND u.is_active
                AND u.created_at >= NOW() - make_interval(days => $2))::int AS new_employees,
           (SELECT count(*) FROM company c WHERE ${REAL_COMPANY} AND c.plan = 'pro')::int AS pro_companies`,
        [demo, days]
      ),
      // Inscriptions : par jour (7 ou 30 jours) ou par mois (12 mois)
      days === 365
        ? db.query(
          `SELECT to_char(m, 'YYYY-MM-01') AS bucket,
                  (SELECT count(*) FROM company c WHERE ${REAL_COMPANY}
                     AND date_trunc('month', c.created_at) = m)::int AS count
           FROM generate_series(date_trunc('month', NOW()) - interval '11 months',
                                date_trunc('month', NOW()), interval '1 month') AS m
           ORDER BY m`,
          [demo]
        )
        : db.query(
          `SELECT to_char(d, 'YYYY-MM-DD') AS bucket,
                  (SELECT count(*) FROM company c WHERE ${REAL_COMPANY}
                     AND c.created_at::date = d::date)::int AS count
           FROM generate_series(CURRENT_DATE - ($2::int - 1), CURRENT_DATE, interval '1 day') AS d
           ORDER BY d`,
          [demo, days]
        ),
      db.query(
        `SELECT c.plan, count(*)::int AS count FROM company c WHERE ${REAL_COMPANY} GROUP BY c.plan`,
        [demo]
      ),
      // Activité : dernière trace connue dans le planning, les congés, le
      // pointage ou l'équipe (le journal des actions viendra s'y ajouter)
      db.query(
        `SELECT c.id, c.name, c.created_at, c.plan, c.free_forever, c.ai_planning_enabled, c.ai_option_requested_at, c.multi_site_enabled, c.qr_clock_enabled, c.silae_enabled,
                GREATEST((SELECT count(*) FROM sites st WHERE st.company_id = c.id), 1)::int AS sites,
              c.created_at + make_interval(months => ${PRICING.trialMonths}) AS trial_ends_at,
                (SELECT count(*) FROM users u
                   WHERE u.company_id = c.id AND u.role = 'employee' AND u.is_active)::int AS employees,
                (SELECT count(*) FROM shifts s
                   WHERE s.company_id = c.id AND s.created_at >= NOW() - interval '30 days')::int AS shifts_30d,
                -- Mois de planning créés : mois qui ont au moins un créneau de travail
                (SELECT count(DISTINCT date_trunc('month', s.date)) FROM shifts s
                   WHERE s.company_id = c.id AND COALESCE(s.type, 'travail') = 'travail')::int AS planning_months,
                (SELECT to_char(max(s.date), 'YYYY-MM-DD') FROM shifts s
                   WHERE s.company_id = c.id AND COALESCE(s.type, 'travail') = 'travail') AS planning_until,
                GREATEST(
                  (SELECT max(s.updated_at) FROM shifts s WHERE s.company_id = c.id),
                  (SELECT max(l.updated_at) FROM leave_requests l WHERE l.company_id = c.id),
                  (SELECT max(t.created_at) FROM timesheets t WHERE t.company_id = c.id),
                  (SELECT max(u.updated_at) FROM users u WHERE u.company_id = c.id),
                  (SELECT max(a.created_at) FROM activity_log a WHERE a.company_id = c.id AND a.action <> 'EMAIL')
                ) AS last_activity
         FROM company c
         WHERE ${REAL_COMPANY}
         ORDER BY last_activity DESC NULLS LAST, c.created_at DESC`,
        [demo]
      ),
    ]);

    const companiesPriced = companies.rows.map(withPrice);
    const planCount = (p) => plans.rows.find((r) => r.plan === p)?.count ?? 0;
    const proCount = planCount('pro');

    res.json({
      days,
      totals: { ...totals.rows[0], revenue_month: null },
      series: series.rows,
      plans: { free: totals.rows[0].companies - proCount, pro: proCount },
      pricing: PRICING,
      // À 3 salariés, le prochain rend l'abonnement payant
      near_limit: companiesPriced
        .filter((c) => !c.free_forever && c.employees === FREE_EMPLOYEES)
        .map((c) => ({ id: c.id, name: c.name, employees: c.employees })),
      companies: companiesPriced,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Erreur serveur.' });
  }
};

// Journal sans le compte démo, ni les e-mails (comptés dans la santé)
const DEMO_COMPANIES = `(SELECT u.company_id FROM users u
  WHERE u.company_id IS NOT NULL AND lower(u.email) LIKE '%' || $1)`;

const ROLE_LABELS = { admin: 'gérant', employee: 'employé' };

// GET /api/owner/activity?status=all|error|refused&company=<id>&limit=100
const getActivity = async (req, res) => {
  const status = ['error', 'refused'].includes(req.query.status) ? req.query.status : null;
  const limit = Math.min(Number(req.query.limit) || 100, 500);
  const params = [DEMO_EMAIL_DOMAIN, limit];
  let filters = '';
  if (status) { params.push(status); filters += ` AND a.status = $${params.length}`; }
  if (/^[0-9a-f-]{36}$/i.test(req.query.company ?? '')) { params.push(req.query.company); filters += ` AND a.company_id = $${params.length}`; }

  try {
    const result = await db.query(
      // Auteur : prénom et initiale du nom seulement (minimisation des
      // données ; mentionné dans la politique de confidentialité, 15 nov. 2026)
      `SELECT a.id, a.created_at, a.action, a.status, a.http_status, a.actor_role, c.name AS company,
              CASE WHEN u.id IS NULL THEN NULL
                   ELSE trim(concat(initcap(u.first_name), ' ', NULLIF(upper(left(u.last_name, 1)), '') || '.')) END AS actor
       FROM activity_log a
       LEFT JOIN company c ON c.id = a.company_id
       LEFT JOIN users u ON u.id = a.user_id
       WHERE a.action <> 'EMAIL'
         AND (a.company_id IS NULL OR a.company_id NOT IN ${DEMO_COMPANIES})${filters}
       ORDER BY a.created_at DESC
       LIMIT $2`,
      params
    );

    // Vrai nombre d'actions de chaque jour affiché (4 déc. 2026) : avant, le
    // titre « Lundi 1er déc. · N actions » ne comptait que les lignes chargées,
    // donc le dernier jour de la liste était sous-compté. Mêmes filtres, jours
    // de Paris, du jour de la plus ancienne ligne chargée à aujourd'hui.
    const dayTotals = {};
    const oldest = result.rows[result.rows.length - 1]?.created_at;
    if (oldest) {
      const totalsParams = [...params];
      totalsParams[1] = oldest; // $2 : date de la plus ancienne ligne (au lieu de la limite)
      const totals = await db.query(
        `SELECT to_char(a.created_at AT TIME ZONE 'Europe/Paris', 'YYYY-MM-DD') AS day,
                count(*)::int AS total,
                count(*) FILTER (WHERE a.status <> 'ok')::int AS issues
         FROM activity_log a
         WHERE a.action <> 'EMAIL'
           AND (a.company_id IS NULL OR a.company_id NOT IN ${DEMO_COMPANIES})${filters}
           AND a.created_at >= (date_trunc('day', $2::timestamptz AT TIME ZONE 'Europe/Paris') AT TIME ZONE 'Europe/Paris')
         GROUP BY 1`,
        totalsParams
      );
      totals.rows.forEach((t) => { dayTotals[t.day] = { total: t.total, issues: t.issues }; });
    }

    res.json({
      retention_days: RETENTION_DAYS,
      day_totals: dayTotals,
      entries: result.rows.map((r) => ({
        id: r.id,
        created_at: r.created_at,
        company: r.company,
        role: ROLE_LABELS[r.actor_role] ?? null,
        actor: r.actor || null,
        label: labelOf(r.action, r.status),
        status: r.status,
        http_status: r.http_status,
      })),
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Erreur serveur.' });
  }
};

// GET /api/owner/health — dernières 24 heures
const getHealth = async (req, res) => {
  try {
    const counts = (await db.query(
      `SELECT
         count(*) FILTER (WHERE status = 'error' AND action <> 'EMAIL'
                          AND created_at >= NOW() - interval '24 hours')::int AS errors_24h,
         count(*) FILTER (WHERE action = 'EMAIL' AND status = 'ok'
                          AND created_at >= date_trunc('day', NOW()))::int AS emails_today,
         count(*) FILTER (WHERE action = 'EMAIL' AND status = 'error'
                          AND created_at >= NOW() - interval '24 hours')::int AS email_errors_24h,
         max(created_at) FILTER (WHERE status = 'error' AND action <> 'EMAIL') AS last_error_at
       FROM activity_log`
    )).rows[0];
    const timing = await getLast24h();
    res.json({
      online: true,
      uptime_s: Math.round(process.uptime()),
      requests_24h: timing.requests,
      avg_ms: timing.avgMs,
      errors_24h: counts.errors_24h,
      last_error_at: counts.last_error_at,
      emails_today: counts.emails_today,
      email_errors_24h: counts.email_errors_24h,
      email_daily_limit: 300,
      series: timing.series,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Erreur serveur.' });
  }
};

// GET /api/owner/health/history?days=7|30|90 — historique jour par jour
const getHealthHistory = async (req, res) => {
  const days = [7, 30, 90].includes(Number(req.query.days)) ? Number(req.query.days) : 30;
  try {
    res.json(await getDailyHistory(days));
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Erreur serveur.' });
  }
};

// GET /api/owner/companies/:id — fiche d'une entreprise : uniquement des
// nombres (jamais les noms des salariés, horaires, motifs…)
const UUID_RE = /^[0-9a-f-]{36}$/i;
const getCompany = async (req, res) => {
  const { id } = req.params;
  if (!UUID_RE.test(id)) return res.status(404).json({ message: 'Entreprise introuvable.' });

  try {
    const company = (await db.query(
      `SELECT c.id, c.name, c.created_at, c.plan, c.free_forever, c.ai_planning_enabled, c.ai_option_requested_at, c.multi_site_enabled, c.qr_clock_enabled, c.silae_enabled,
              GREATEST((SELECT count(*) FROM sites st WHERE st.company_id = c.id), 1)::int AS sites,
              c.stripe_ai_subscription_id IS NOT NULL AS ai_billed_via_stripe,
              c.last_active_at, c.deletion_notice_at, c.deletion_reminder_at, c.deletion_planned_at,
              c.created_at + make_interval(months => ${PRICING.trialMonths}) AS trial_ends_at,
              (SELECT count(*) FROM users u WHERE u.company_id = c.id AND u.role = 'employee' AND u.is_active AND u.invite_accepted)::int AS employees,
              (SELECT count(*) FROM users u WHERE u.company_id = c.id AND u.role = 'employee' AND u.is_active AND NOT u.invite_accepted)::int AS pending_invites,
              (SELECT count(*) FROM users u WHERE u.company_id = c.id AND u.role = 'employee' AND NOT u.is_active)::int AS inactive_employees,
              (SELECT count(*) FROM users u WHERE u.company_id = c.id AND u.role = 'admin')::int AS managers,
              (SELECT count(*) FROM shifts s WHERE s.company_id = c.id AND s.created_at >= NOW() - interval '30 days')::int AS shifts_30d,
              (SELECT count(DISTINCT date_trunc('month', s.date)) FROM shifts s WHERE s.company_id = c.id AND COALESCE(s.type, 'travail') = 'travail')::int AS planning_months,
              (SELECT to_char(max(s.date), 'YYYY-MM-DD') FROM shifts s WHERE s.company_id = c.id AND COALESCE(s.type, 'travail') = 'travail') AS planning_until,
              (SELECT count(*) FROM leave_requests l WHERE l.company_id = c.id AND l.created_at >= NOW() - interval '30 days')::int AS leaves_30d,
              (SELECT count(*) FROM timesheets t WHERE t.company_id = c.id AND t.created_at >= NOW() - interval '30 days')::int AS timesheets_30d,
              (SELECT count(*) FROM payroll_recaps pr WHERE pr.company_id = c.id AND pr.sent_at >= NOW() - interval '30 days' AND NOT pr.simulated)::int AS recaps_30d,
              (SELECT count(*) FROM meetings m WHERE m.company_id = c.id AND m.created_at >= NOW() - interval '30 days')::int AS meetings_30d,
              GREATEST(
                (SELECT max(s.updated_at) FROM shifts s WHERE s.company_id = c.id),
                (SELECT max(l.updated_at) FROM leave_requests l WHERE l.company_id = c.id),
                (SELECT max(t.created_at) FROM timesheets t WHERE t.company_id = c.id),
                (SELECT max(u.updated_at) FROM users u WHERE u.company_id = c.id),
                (SELECT max(a.created_at) FROM activity_log a WHERE a.company_id = c.id AND a.action <> 'EMAIL')
              ) AS last_activity
       FROM company c
       WHERE c.id = $2 AND ${REAL_COMPANY}`,
      [DEMO_EMAIL_DOMAIN, id]
    )).rows[0];
    if (!company) return res.status(404).json({ message: 'Entreprise introuvable.' });

    const [weeks, actions] = await Promise.all([
      // Actions par semaine, 12 dernières semaines (journal des actions)
      db.query(
        `SELECT to_char(w, 'YYYY-MM-DD') AS bucket,
                (SELECT count(*) FROM activity_log a
                   WHERE a.company_id = $1 AND a.action <> 'EMAIL'
                     AND a.created_at >= w AND a.created_at < w + interval '7 days')::int AS count
         FROM generate_series(date_trunc('week', NOW()) - interval '11 weeks',
                              date_trunc('week', NOW()), interval '1 week') AS w
         ORDER BY w`,
        [id]
      ),
      // Actions les plus fréquentes sur 30 jours
      db.query(
        `SELECT action, count(*)::int AS count
         FROM activity_log
         WHERE company_id = $1 AND action <> 'EMAIL' AND status = 'ok'
           AND created_at >= NOW() - interval '30 days'
         GROUP BY action ORDER BY count DESC LIMIT 8`,
        [id]
      ),
    ]);

    const aiGenerationsMonth = await aiUsage.countMonthGenerations(id);
    res.json({
      company: { ...withPrice(company), ai_generations_month: aiGenerationsMonth },
      pricing: PRICING,
      weeks: weeks.rows,
      top_actions: actions.rows.map((a) => ({ label: labelOf(a.action, 'ok'), count: a.count })),
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Erreur serveur.' });
  }
};

// PATCH /api/owner/companies/:id/ai  { enabled: true|false } — interrupteur
// « IA avancée » de la fiche entreprise (16 nov. 2026) : Cédric active
// l'option lui-même après une demande. Couper l'option efface aussi la date
// de demande, pour que le gérant puisse la redemander plus tard.
const setCompanyAi = async (req, res) => {
  const { id } = req.params;
  if (!UUID_RE.test(id)) return res.status(404).json({ message: 'Entreprise introuvable.' });
  if (typeof req.body?.enabled !== 'boolean') return res.status(400).json({ message: 'Valeur invalide.' });

  try {
    const result = await db.query(
      `UPDATE company c
       SET ai_planning_enabled = $3,
           ai_option_requested_at = CASE WHEN $3 THEN c.ai_option_requested_at ELSE NULL END
       WHERE c.id = $2 AND ${REAL_COMPANY}
       RETURNING ai_planning_enabled, ai_option_requested_at`,
      [DEMO_EMAIL_DOMAIN, id, req.body.enabled]
    );
    if (!result.rows[0]) return res.status(404).json({ message: 'Entreprise introuvable.' });
    res.json(result.rows[0]);
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Erreur serveur.' });
  }
};

// PATCH /api/owner/companies/:id/multi-site  { enabled: true|false } —
// interrupteur « Magasins » de la fiche entreprise (5 déc. 2026) : la
// gestion de plusieurs magasins est réservée au début aux entreprises que
// Cédric active. Couper n'efface rien : les magasins déjà créés restent en
// base (seul l'ajout d'un nouveau magasin est refusé).
const setCompanyMultiSite = async (req, res) => {
  const { id } = req.params;
  if (!UUID_RE.test(id)) return res.status(404).json({ message: 'Entreprise introuvable.' });
  if (typeof req.body?.enabled !== 'boolean') return res.status(400).json({ message: 'Valeur invalide.' });

  try {
    const result = await db.query(
      `UPDATE company c
       SET multi_site_enabled = $3
       WHERE c.id = $2 AND ${REAL_COMPANY}
       RETURNING multi_site_enabled`,
      [DEMO_EMAIL_DOMAIN, id, req.body.enabled]
    );
    if (!result.rows[0]) return res.status(404).json({ message: 'Entreprise introuvable.' });
    // Le plafond dépend du nombre de magasins : abonnement Stripe réaligné
    await syncSubscriptionQuantity(id);
    res.json(result.rows[0]);
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Erreur serveur.' });
  }
};

// PATCH /api/owner/companies/:id/qr-clock  { enabled: true|false } —
// interrupteur « Pointage QR » de la fiche entreprise (6 déc. 2026) : le
// pointage par QR code imprimé est réservé au début aux entreprises que
// Cédric active. Couper n'efface rien (scans et pointages gardés) ; les QR
// déjà imprimés ne marchent plus tant que c'est coupé.
const setCompanyQrClock = async (req, res) => {
  const { id } = req.params;
  if (!UUID_RE.test(id)) return res.status(404).json({ message: 'Entreprise introuvable.' });
  if (typeof req.body?.enabled !== 'boolean') return res.status(400).json({ message: 'Valeur invalide.' });

  try {
    const result = await db.query(
      `UPDATE company c
       SET qr_clock_enabled = $3
       WHERE c.id = $2 AND ${REAL_COMPANY}
       RETURNING qr_clock_enabled`,
      [DEMO_EMAIL_DOMAIN, id, req.body.enabled]
    );
    if (!result.rows[0]) return res.status(404).json({ message: 'Entreprise introuvable.' });
    res.json(result.rows[0]);
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Erreur serveur.' });
  }
};

// PATCH /api/owner/companies/:id/silae  { enabled: true|false } —
// interrupteur « Silae » de la fiche entreprise (31 déc. 2026) : fichiers
// d'import pour le logiciel de paie du comptable, réservés au début aux
// entreprises que Cédric active. Couper n'efface rien (matricules gardés).
const setCompanySilae = async (req, res) => {
  const { id } = req.params;
  if (!UUID_RE.test(id)) return res.status(404).json({ message: 'Entreprise introuvable.' });
  if (typeof req.body?.enabled !== 'boolean') return res.status(400).json({ message: 'Valeur invalide.' });

  try {
    const result = await db.query(
      `UPDATE company c
       SET silae_enabled = $3
       WHERE c.id = $2 AND ${REAL_COMPANY}
       RETURNING silae_enabled`,
      [DEMO_EMAIL_DOMAIN, id, req.body.enabled]
    );
    if (!result.rows[0]) return res.status(404).json({ message: 'Entreprise introuvable.' });
    res.json(result.rows[0]);
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Erreur serveur.' });
  }
};

// DELETE /api/owner/companies/:id  { confirmName } — fermeture du compte à
// la demande du client (CGU art. 11, DPA art. 9 : données effacées au plus
// tard 90 jours après la fermeture ; 4 déc. 2026). Suppression immédiate et
// définitive, comme pour un compte inactif depuis 2 ans : même petite fiche
// gardée 5 ans. Le nom de l'entreprise doit être retapé. Refusée tant qu'un
// abonnement payant court (à résilier d'abord dans Stripe, sinon Stripe
// continuerait à prélever). Démo exclue.
const sameName = (a, b) => String(a ?? '').trim().replace(/\s+/g, ' ').toLowerCase()
  === String(b ?? '').trim().replace(/\s+/g, ' ').toLowerCase();

const removeCompany = async (req, res) => {
  const { id } = req.params;
  if (!UUID_RE.test(id)) return res.status(404).json({ message: 'Entreprise introuvable.' });

  try {
    const company = (await db.query(
      `SELECT c.name, c.plan, c.stripe_ai_subscription_id FROM company c
       WHERE c.id = $2 AND ${REAL_COMPANY}`,
      [DEMO_EMAIL_DOMAIN, id]
    )).rows[0];
    if (!company) return res.status(404).json({ message: 'Entreprise introuvable.' });
    if (company.plan === 'pro' || company.stripe_ai_subscription_id) {
      return res.status(409).json({
        message: 'Cette entreprise a encore un abonnement payant en cours. Résiliez-le d\'abord dans Stripe (avec effet immédiat), puis recommencez.',
      });
    }
    if (!sameName(req.body?.confirmName, company.name)) {
      return res.status(400).json({ message: 'Le nom tapé ne correspond pas au nom de l\'entreprise.' });
    }

    const deleted = await deleteCompany(id, 'demande', {
      text: `SELECT c.id, c.name, c.last_active_at FROM company c
             WHERE c.id = $2 AND ${REAL_COMPANY}
               AND c.plan <> 'pro' AND c.stripe_ai_subscription_id IS NULL
             FOR UPDATE`,
      values: [DEMO_EMAIL_DOMAIN, id],
    });
    if (!deleted) return res.status(409).json({ message: 'Suppression impossible : rechargez la page et réessayez.' });
    console.log(`Entreprise supprimée à la demande du client (${id})`);
    res.json({ deleted: true, name: deleted.name });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Erreur serveur.' });
  }
};

// ── Intelligence artificielle : dépenses et crédit (11 nov. 2026) ──
const aiUsage = require('../services/aiUsage.service');
const visits = require('../services/visits.service');

// GET /api/owner/ai?days=30
const getAi = async (req, res) => {
  const days = PERIODS[req.query.days] ?? 30;
  try {
    res.json(await aiUsage.getAiStats(days));
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Erreur serveur.' });
  }
};

// POST /api/owner/ai/credit — { kind: 'recharge' | 'releve', amount }
const addAiCredit = async (req, res) => {
  try {
    await aiUsage.addCreditEvent(req.body.kind, req.body.amount);
    res.status(201).json(await aiUsage.getCredit());
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Erreur serveur.' });
  }
};

// DELETE /api/owner/ai/credit/:id — effacer une saisie erronée
const deleteAiCredit = async (req, res) => {
  try {
    const row = await aiUsage.deleteCreditEvent(req.params.id);
    if (!row) return res.status(404).json({ message: 'Saisie introuvable.' });
    res.json(await aiUsage.getCredit());
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Erreur serveur.' });
  }
};

// ── Visites du site (11 nov. 2026) ──
// GET /api/owner/visits?days=30
const getVisits = async (req, res) => {
  const days = PERIODS[req.query.days] ?? 30;
  try {
    res.json(await visits.getVisitStats(days));
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Erreur serveur.' });
  }
};

module.exports = {
  setupPassword, getStats, getActivity, getHealth, getHealthHistory, getCompany, setCompanyAi, setCompanyMultiSite, setCompanyQrClock, setCompanySilae, removeCompany, getAi, addAiCredit, deleteAiCredit, getVisits,
};
