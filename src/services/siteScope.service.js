const db = require('../config/db');

// ─────────────────────────────────────────────────────────────
// Responsable de magasin (multi-magasins, étape 5, 5 déc. 2026)
// Droits validés par Cédric : planning, congés et pointages de SON magasin ;
// ni salaires, ni paie, ni abonnement, ni réglages, ni ajout ou
// désactivation de salariés. req.scopeSiteId (middleware isAdminOrManager)
// vaut null pour le gérant (toute l'entreprise) et l'id du magasin pour un
// responsable : chaque contrôleur ouvert au responsable s'en sert.
// ─────────────────────────────────────────────────────────────

// Magasin principal effectif d'un salarié (site_id vide = magasin principal)
const homeSql = (u = 'u') =>
  `COALESCE(${u}.site_id, (SELECT ms.id FROM sites ms WHERE ms.company_id = ${u}.company_id AND ms.is_main))`;
// Magasin effectif d'un créneau
const shiftSiteSql = (s = 's') =>
  `COALESCE(${s}.site_id, (SELECT ms.id FROM sites ms WHERE ms.company_id = ${s}.company_id AND ms.is_main))`;

// Personnes que le responsable voit dans son planning : ses salariés, ceux
// qui peuvent y venir en renfort et ceux qui y ont déjà un créneau
const visibleSql = (u, param) => `(${homeSql(u)} = ${param}
   OR EXISTS (SELECT 1 FROM user_sites us WHERE us.user_id = ${u}.id AND us.site_id = ${param})
   OR EXISTS (SELECT 1 FROM shifts vs WHERE vs.user_id = ${u}.id AND ${shiftSiteSql('vs')} = ${param}))`;

// { id, first_name, home, visible } ou null si la personne n'est pas de l'entreprise
const userScope = async (companyId, siteId, userId, client = db) => (await client.query(
  `SELECT u.id, u.first_name, (${homeSql('u')} = $3) AS home, ${visibleSql('u', '$3')} AS visible
   FROM users u WHERE u.id = $1 AND u.company_id = $2`,
  [userId, companyId, siteId]
)).rows[0] ?? null;

// Un responsable peut-il toucher ce créneau ? Travail : seulement dans son
// magasin. Repos, congé, absence : seulement pour ses salariés.
const canTouchShift = async (companyId, siteId, shiftId, client = db) => (await client.query(
  `SELECT 1 FROM shifts s JOIN users u ON u.id = s.user_id
   WHERE s.id = $1 AND s.company_id = $2
     AND CASE WHEN COALESCE(s.type, 'travail') = 'travail' THEN ${shiftSiteSql('s')} = $3
              ELSE ${homeSql('u')} = $3 END`,
  [shiftId, companyId, siteId]
)).rows.length > 0;

const NOT_YOURS = 'Réservé au gérant : ce salarié ou ce créneau n\'est pas de votre magasin.';

module.exports = { homeSql, shiftSiteSql, visibleSql, userScope, canTouchShift, NOT_YOURS };
