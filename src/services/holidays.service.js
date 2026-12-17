const db = require('../config/db');

// ─────────────────────────────────────────────
// JOURS FÉRIÉS OUVERTS OU FERMÉS, PAR MAGASIN ET PAR ANNÉE (17 déc. 2026)
// Réglage : Paramètres → Planning → Jours fériés (table holiday_settings).
// Même règle de lecture que frontend-propre/src/utils/holidays.js :
//   - une année sans ligne reprend la dernière année réglée avant elle ;
//   - avant la première année réglée : la première année réglée ;
//   - un autre magasin sans ligne pour cette année ni avant : le magasin
//     principal ; le magasin principal sans aucune ligne : tous fermés.
// ─────────────────────────────────────────────

/**
 * Règles d'une entreprise, sans lecture de la base.
 * @param {object}   p
 * @param {boolean}  p.pentecostMondayWorked lundi de Pentecôte = journée de solidarité
 * @param {object[]} p.rows       lignes holiday_settings { site_id, year, open_holidays }
 * @param {string}   p.mainSiteId id du magasin principal (il peut aussi être noté NULL)
 */
const makeHolidayRules = ({ pentecostMondayWorked = false, rows = [], mainSiteId = null } = {}) => {
  const norm = (siteId) => (siteId && siteId !== mainSiteId ? siteId : null);
  const list = rows.map((r) => ({ site: norm(r.site_id), year: Number(r.year), open: r.open_holidays ?? [] }))
    .sort((a, b) => a.year - b.year);

  // Clés des fériés ouverts d'un magasin pour une année
  const openKeys = (siteId, year) => {
    const site = norm(siteId);
    const own = list.filter((r) => r.site === site);
    const before = own.filter((r) => r.year <= year);
    if (before.length) return before[before.length - 1].open;
    if (site !== null) return openKeys(null, year);
    return own.length ? own[0].open : [];
  };

  // Options de getFrenchHolidays / countWorkingDays pour un magasin
  const optionsFor = (siteId) => ({ pentecostMondayWorked, openHolidays: (year) => openKeys(siteId, year) });

  return { pentecostMondayWorked, mainSiteId, openKeys, optionsFor };
};

// Règles d'une entreprise lues dans la base (q : db ou un client de transaction)
const loadHolidayRules = async (companyId, q = db) => {
  const company = (await q.query('SELECT pentecost_monday_worked FROM company WHERE id = $1', [companyId])).rows[0];
  const rows = (await q.query(
    'SELECT site_id, year, open_holidays FROM holiday_settings WHERE company_id = $1 ORDER BY year',
    [companyId]
  )).rows;
  const main = (await q.query('SELECT id FROM sites WHERE company_id = $1 AND is_main', [companyId])).rows[0];
  return makeHolidayRules({
    pentecostMondayWorked: Boolean(company?.pentecost_monday_worked),
    rows,
    mainSiteId: main?.id ?? null,
  });
};

// Lignes du réglage pour l'écran Paramètres : [{ siteId, year, openHolidays }]
// (siteId null = magasin principal)
const listHolidaySettings = async (companyId) => (await db.query(
  'SELECT site_id, year, open_holidays FROM holiday_settings WHERE company_id = $1 ORDER BY year, site_id NULLS FIRST',
  [companyId]
)).rows.map((r) => ({ siteId: r.site_id, year: Number(r.year), openHolidays: r.open_holidays }));

// Remplace tout le réglage d'une entreprise (Enregistrer dans Paramètres).
// rows : [{ siteId, year, openHolidays }], déjà validées (clés connues).
// Un magasin d'une autre entreprise : erreur. Renvoie true si quelque chose
// a changé (les congés posés un jour férié doivent alors être recalculés).
const saveHolidaySettings = async (companyId, rows) => {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const sites = (await client.query('SELECT id, is_main FROM sites WHERE company_id = $1', [companyId])).rows;
    const byId = new Map(sites.map((s) => [s.id, s]));
    const stored = new Map();
    for (const r of rows) {
      if (r.siteId && !byId.has(r.siteId)) {
        const err = new Error('Magasin introuvable.');
        err.status = 400;
        throw err;
      }
      const site = r.siteId && !byId.get(r.siteId).is_main ? r.siteId : null;
      const keys = [...new Set(r.openHolidays)].sort();
      stored.set(`${site ?? ''}|${r.year}`, { site, year: r.year, keys });
    }
    const text = (list) => list.map((x) => `${x.site ?? ''}|${x.year}|${x.keys.join(',')}`).sort().join(';');
    const before = (await client.query(
      'SELECT site_id, year, open_holidays FROM holiday_settings WHERE company_id = $1', [companyId]
    )).rows.map((r) => ({ site: r.site_id, year: Number(r.year), keys: [...r.open_holidays].sort() }));
    const after = [...stored.values()];
    if (text(before) === text(after)) {
      await client.query('ROLLBACK');
      return false;
    }
    await client.query('DELETE FROM holiday_settings WHERE company_id = $1', [companyId]);
    for (const x of after) {
      await client.query(
        'INSERT INTO holiday_settings (company_id, site_id, year, open_holidays) VALUES ($1, $2, $3, $4)',
        [companyId, x.site, x.year, x.keys]
      );
    }
    await client.query('COMMIT');
    return true;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
};

module.exports = { makeHolidayRules, loadHolidayRules, listHolidaySettings, saveHolidaySettings };
