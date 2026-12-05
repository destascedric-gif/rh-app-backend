const db = require('../config/db');
const {
  SITE_COLORS, MAX_SITES, listSites, findSite, isMultiSiteEnabled,
} = require('../services/sites.service');
const { syncSubscriptionQuantity } = require('../services/billing.service');

// ─────────────────────────────────────────────
// MAGASINS (multi-magasins, 5 déc. 2026) — Paramètres → Magasins
// Réservé au gérant. Ajouter un magasin demande que Cédric ait activé la
// fonction pour l'entreprise (pilotage) ; lire et modifier le magasin
// principal marche toujours.
// ─────────────────────────────────────────────

const sendSites = async (res, companyId, status = 200) => {
  res.status(status).json({
    enabled: await isMultiSiteEnabled(companyId),
    colors:  SITE_COLORS,
    sites:   await listSites(companyId),
  });
};

// Nom déjà pris par un autre magasin de l'entreprise (majuscules ignorées)
const nameTaken = async (companyId, name, exceptId = null) => Boolean((await db.query(
  `SELECT 1 FROM sites WHERE company_id = $1 AND LOWER(TRIM(name)) = LOWER(TRIM($2))
     AND ($3::uuid IS NULL OR id <> $3)`,
  [companyId, name, exceptId]
)).rows[0]);

// Le responsable doit être un salarié actif de l'entreprise, qui ne gère pas
// déjà un autre magasin. Renvoie un message d'erreur ou null.
const managerProblem = async (companyId, managerId, siteId = null) => {
  if (!managerId) return null;
  const u = (await db.query(
    "SELECT id FROM users WHERE id = $1 AND company_id = $2 AND role = 'employee' AND is_active",
    [managerId, companyId]
  )).rows[0];
  if (!u) return 'Responsable introuvable parmi les salariés actifs.';
  const other = (await db.query(
    'SELECT name FROM sites WHERE manager_id = $1 AND ($2::uuid IS NULL OR id <> $2)',
    [managerId, siteId]
  )).rows[0];
  if (other) return `Cette personne est déjà responsable du magasin « ${other.name} ».`;
  return null;
};

// GET /api/sites — { enabled, colors, sites }
// Responsable d'un magasin : noms, couleurs et jours d'ouverture seulement
// (pour son planning : « À Combs », pastilles), sans SIRET ni effectifs
const getSites = async (req, res) => {
  if (req.scopeSiteId) {
    const sites = (await listSites(req.user.companyId)).map((x) => ({
      id: x.id, name: x.name, color: x.color, is_main: x.is_main, open_days: x.open_days, address: x.address,
    }));
    return res.json({ enabled: true, colors: SITE_COLORS, sites });
  }
  await sendSites(res, req.user.companyId);
};

// POST /api/sites — { name, address?, siret?, color?, openDays?, managerId? }
const createSite = async (req, res) => {
  const { companyId } = req.user;
  const { name, address, siret, color, openDays, managerId } = req.body;

  if (!(await isMultiSiteEnabled(companyId))) {
    return res.status(403).json({ message: "Les magasins multiples ne sont pas activés pour votre entreprise." });
  }
  const sites = await listSites(companyId);
  if (sites.length >= MAX_SITES) {
    return res.status(400).json({ message: `Au plus ${MAX_SITES} magasins.` });
  }
  if (await nameTaken(companyId, name)) {
    return res.status(409).json({ message: 'Un magasin porte déjà ce nom.' });
  }
  const problem = await managerProblem(companyId, managerId);
  if (problem) return res.status(400).json({ message: problem });

  // Couleur libre par défaut, jours d'ouverture de l'entreprise par défaut
  const used = new Set(sites.map((s) => s.color));
  const autoColor = SITE_COLORS.find((c) => !used.has(c)) ?? SITE_COLORS[sites.length % SITE_COLORS.length];
  const main = sites.find((s) => s.is_main);
  await db.query(
    `INSERT INTO sites (company_id, name, address, siret, color, open_days, manager_id, position)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [companyId, name, address ?? null, siret ?? null, color ?? autoColor,
      openDays ?? main?.open_days ?? '1111100', managerId ?? null, sites.length]
  );
  // Plafond de 79 € HT par magasin : abonnement Stripe réaligné
  await syncSubscriptionQuantity(companyId);
  await sendSites(res, companyId, 201);
};

// PUT /api/sites/:id — mêmes champs, tous facultatifs
const updateSite = async (req, res) => {
  const { companyId } = req.user;
  const site = await findSite(companyId, req.params.id);
  if (!site) return res.status(404).json({ message: 'Magasin introuvable.' });

  const { name, address, siret, color, openDays, managerId } = req.body;
  if (name !== undefined && await nameTaken(companyId, name, site.id)) {
    return res.status(409).json({ message: 'Un magasin porte déjà ce nom.' });
  }
  const problem = await managerProblem(companyId, managerId, site.id);
  if (problem) return res.status(400).json({ message: problem });

  // undefined = inchangé ; null = effacé
  const set = [];
  const values = [];
  const put = (col, val) => { if (val !== undefined) { values.push(val); set.push(`${col} = $${values.length}`); } };
  put('name', name);
  put('address', address);
  put('siret', siret);
  put('color', color);
  put('manager_id', managerId);
  // Magasin principal : ses jours d'ouverture sont ceux de l'entreprise
  if (!site.is_main) put('open_days', openDays);

  const client = await db.connect();
  try {
    await client.query('BEGIN');
    if (set.length) {
      values.push(site.id);
      await client.query(`UPDATE sites SET ${set.join(', ')}, updated_at = NOW() WHERE id = $${values.length}`, values);
    }
    if (site.is_main && openDays !== undefined) {
      await client.query('UPDATE company SET open_days = $1 WHERE id = $2', [openDays, companyId]);
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
  await sendSites(res, companyId);
};

// DELETE /api/sites/:id — seulement un magasin secondaire vide (ni salarié
// rattaché, ni créneau). Les règles de présence et semaines types du magasin
// partent avec lui.
const deleteSite = async (req, res) => {
  const { companyId } = req.user;
  const site = await findSite(companyId, req.params.id);
  if (!site) return res.status(404).json({ message: 'Magasin introuvable.' });
  if (site.is_main) return res.status(400).json({ message: 'Le magasin principal ne peut pas être supprimé.' });

  const { rows: [use] } = await db.query(
    `SELECT (SELECT COUNT(*)::int FROM users  WHERE site_id = $1) AS employees,
            (SELECT COUNT(*)::int FROM shifts WHERE site_id = $1) AS shifts`,
    [site.id]
  );
  if (use.employees > 0) {
    return res.status(409).json({ message: 'Des salariés sont rattachés à ce magasin : changez d\'abord leur magasin principal.' });
  }
  if (use.shifts > 0) {
    return res.status(409).json({ message: 'Ce magasin a des créneaux dans le planning : il ne peut pas être supprimé.' });
  }
  await db.query('DELETE FROM sites WHERE id = $1 AND company_id = $2', [site.id, companyId]);
  await syncSubscriptionQuantity(companyId);
  await sendSites(res, companyId);
};

module.exports = { getSites, createSite, updateSite, deleteSite };
