const db = require('../config/db');

// ─────────────────────────────────────────────
// MAGASINS (multi-magasins, 5 déc. 2026)
// site_id NULL = magasin principal de l'entreprise (voir sites.schema.sql).
// ─────────────────────────────────────────────

// Couleurs proposées aux magasins : distinctes de celles des horaires types
// (bleu, ambre, vert, violet) pour ne pas confondre magasin et créneau.
const SITE_COLORS = ['#0E8A8A', '#C2416B', '#6B7A2F', '#5B5BD6', '#8C6A4F', '#D9603B'];

const MAX_SITES = 20;

// Crée le magasin principal s'il manque (entreprise inscrite après la mise en
// place des magasins). Sans effet s'il existe déjà.
const ensureMainSite = async (companyId, client = db) => {
  await client.query(
    `INSERT INTO sites (company_id, name, address, siret, color, is_main)
     SELECT c.id,
            LEFT(COALESCE(NULLIF(TRIM(c.city), ''), c.name), 60),
            NULLIF(CONCAT_WS(', ', NULLIF(TRIM(c.address), ''),
                             NULLIF(TRIM(CONCAT_WS(' ', c.postal_code, c.city)), '')), ''),
            c.siret, $2, TRUE
     FROM company c
     WHERE c.id = $1
       AND NOT EXISTS (SELECT 1 FROM sites s WHERE s.company_id = c.id AND s.is_main)
     ON CONFLICT DO NOTHING`,
    [companyId, SITE_COLORS[0]]
  );
};

// Magasins de l'entreprise, le principal d'abord. Jours d'ouverture du
// principal = ceux de l'entreprise. Pour chacun : salariés actifs rattachés
// (magasin principal du salarié) et salariés qui peuvent y venir en renfort.
const listSites = async (companyId) => {
  await ensureMainSite(companyId);
  const { rows } = await db.query(
    `WITH main AS (SELECT id FROM sites WHERE company_id = $1 AND is_main)
     SELECT s.id, s.name, s.address, s.siret, s.color, s.is_main, s.position,
            COALESCE(s.open_days, c.open_days) AS open_days,
            s.manager_id,
            NULLIF(TRIM(CONCAT_WS(' ', m.first_name, m.last_name)), '') AS manager_name,
            (SELECT COUNT(*)::int FROM users u
              WHERE u.company_id = $1 AND u.role = 'employee' AND u.is_active
                AND COALESCE(u.site_id, (SELECT id FROM main)) = s.id) AS employee_count,
            (SELECT COUNT(*)::int FROM user_sites us JOIN users u ON u.id = us.user_id
              WHERE us.site_id = s.id AND u.is_active) AS backup_count
     FROM sites s
     JOIN company c ON c.id = s.company_id
     LEFT JOIN users m ON m.id = s.manager_id
     WHERE s.company_id = $1
     ORDER BY s.is_main DESC, s.position, s.created_at`,
    [companyId]
  );
  return rows;
};

// Id du magasin principal (le crée au besoin)
const mainSiteId = async (companyId, client = db) => {
  await ensureMainSite(companyId, client);
  return (await client.query(
    'SELECT id FROM sites WHERE company_id = $1 AND is_main', [companyId]
  )).rows[0]?.id ?? null;
};

// Le magasin appartient-il à l'entreprise ? Renvoie sa ligne ou null.
const findSite = async (companyId, siteId, client = db) => {
  if (!siteId) return null;
  return (await client.query(
    'SELECT id, is_main FROM sites WHERE id = $1 AND company_id = $2', [siteId, companyId]
  )).rows[0] ?? null;
};

// Valeur à enregistrer dans une colonne site_id : NULL pour le magasin
// principal (règle de lecture de sites.schema.sql), l'id sinon.
const storedSiteId = (site) => (site && !site.is_main ? site.id : null);

const isMultiSiteEnabled = async (companyId) => Boolean((await db.query(
  'SELECT multi_site_enabled FROM company WHERE id = $1', [companyId]
)).rows[0]?.multi_site_enabled);

// Magasins vus côté salarié (étape 6 : Mon planning, planning de l'équipe,
// agenda du téléphone). null si la fonction est coupée ou s'il n'y a qu'un
// magasin : rien ne change alors pour le salarié. Sinon :
//   byId.get(id)   → { id, name, color, address, siret, is_main }
//   effective(id)  → magasin réel d'un salarié ou d'un créneau (NULL = principal)
const siteContext = async (companyId) => {
  if (!(await isMultiSiteEnabled(companyId))) return null;
  const sites = await listSites(companyId);
  if (sites.length < 2) return null;
  const mainId = sites.find((s) => s.is_main)?.id ?? null;
  const byId = new Map(sites.map((s) => [s.id, {
    id: s.id, name: s.name, color: s.color, address: s.address, siret: s.siret, is_main: s.is_main,
  }]));
  return { byId, mainId, effective: (siteId) => siteId ?? mainId };
};

// Magasin principal et renforts d'un salarié (fiche salarié, invitation).
// siteId : undefined = inchangé, null = magasin principal de l'entreprise.
// backupSiteIds : undefined = inchangés, [] = aucun. Le magasin principal du
// salarié est retiré des renforts. Vérifie d'abord que chaque magasin
// appartient à l'entreprise, puis enregistre. Renvoie un message d'erreur
// (rien n'est enregistré) ou null.
const setUserSites = async ({ client = db, companyId, userId, siteId, backupSiteIds }) => {
  if (siteId === undefined && backupSiteIds === undefined) return null;

  let site = null;
  if (siteId) {
    site = await findSite(companyId, siteId, client);
    if (!site) return 'Magasin introuvable.';
  }
  let backups = null;
  if (backupSiteIds !== undefined) {
    const ids = [...new Set(backupSiteIds)];
    const found = ids.length === 0 ? [] : (await client.query(
      'SELECT id FROM sites WHERE company_id = $1 AND id = ANY($2::uuid[])', [companyId, ids]
    )).rows;
    if (found.length !== ids.length) return 'Magasin de renfort introuvable.';
    backups = ids;
  }

  if (siteId !== undefined) {
    const before = (await client.query(
      'SELECT site_id FROM users WHERE id = $1 AND company_id = $2', [userId, companyId]
    )).rows[0];
    const next = storedSiteId(site);
    await client.query('UPDATE users SET site_id = $1 WHERE id = $2 AND company_id = $3',
      [next, userId, companyId]);
    // Changement de magasin : ses créneaux à venir posés dans l'ancien
    // magasin le suivent (le passé reste où il a eu lieu)
    if (before && (before.site_id ?? null) !== next) {
      await client.query(
        `UPDATE shifts SET site_id = $1, updated_at = NOW()
         WHERE user_id = $2 AND company_id = $3 AND date >= CURRENT_DATE
           AND site_id IS NOT DISTINCT FROM $4::uuid`,
        [next, userId, companyId, before.site_id ?? null]
      );
    }
  }
  // Magasin principal effectif du salarié (NULL = principal de l'entreprise)
  const home = (await client.query(
    `SELECT COALESCE(u.site_id, (SELECT id FROM sites WHERE company_id = $2 AND is_main)) AS id
     FROM users u WHERE u.id = $1`, [userId, companyId]
  )).rows[0]?.id ?? null;

  if (backups) {
    await client.query('DELETE FROM user_sites WHERE user_id = $1', [userId]);
    const keep = backups.filter((id) => id !== home);
    if (keep.length) {
      await client.query(
        'INSERT INTO user_sites (user_id, site_id) SELECT $1, UNNEST($2::uuid[]) ON CONFLICT DO NOTHING',
        [userId, keep]
      );
    }
  } else if (home) {
    // Nouveau magasin principal qui était un renfort : ce n'est plus un renfort
    await client.query('DELETE FROM user_sites WHERE user_id = $1 AND site_id = $2', [userId, home]);
  }
  return null;
};

module.exports = {
  SITE_COLORS, MAX_SITES, ensureMainSite, listSites, mainSiteId, findSite, storedSiteId, isMultiSiteEnabled,
  setUserSites, siteContext,
};
