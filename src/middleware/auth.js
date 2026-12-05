const jwt = require('jsonwebtoken');
const db  = require('../config/db');
const { touchCompany } = require('../services/retention.service');

// Vérifie que le token JWT est valide, puis (audit du 28 nov. 2026) que le
// compte existe toujours et n'a pas été désactivé : avant, un salarié retiré
// de l'équipe gardait l'accès jusqu'à 7 jours sur un appareil déjà connecté
// (planning, congés…). Le propriétaire d'Orgaly est revérifié par isOwner.
const authMiddleware = async (req, res, next) => {
  const authHeader = req.headers.authorization;

  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ message: 'Token manquant ou invalide.' });
  }

  const token = authHeader.split(' ')[1];

  let decoded;
  try {
    decoded = jwt.verify(token, process.env.JWT_SECRET);
  } catch (err) {
    return res.status(401).json({ message: 'Token expiré ou invalide.' });
  }
  // Jeton à usage particulier (étape du code de double authentification) :
  // jamais accepté comme connexion
  if (decoded.purpose) {
    return res.status(401).json({ message: 'Token expiré ou invalide.' });
  }

  let managedSiteId = null;
  if (decoded.role !== 'owner') {
    try {
      // stale : connexion ouverte avant le dernier changement de mot de passe
      // (les autres appareils sont déconnectés quand on change son mot de passe)
      // managed_site_id (multi-magasins, 5 déc. 2026) : magasin dont ce
      // salarié est le responsable, si la fonction est activée pour
      // l'entreprise (droits limités à ce magasin, voir isAdminOrManager)
      const row = (await db.query(
        `SELECT u.is_active,
                (u.password_changed_at IS NOT NULL AND u.password_changed_at > to_timestamp($2)) AS stale,
                CASE WHEN u.role = 'employee' THEN (
                  SELECT s.id FROM sites s JOIN company c ON c.id = s.company_id
                  WHERE s.manager_id = u.id AND s.company_id = u.company_id AND c.multi_site_enabled
                  ORDER BY s.is_main DESC, s.position LIMIT 1
                ) END AS managed_site_id
         FROM users u WHERE u.id = $1`,
        [decoded.id, decoded.iat || 0]
      )).rows[0];
      if (!row || !row.is_active) {
        return res.status(401).json({ message: 'Ce compte a été désactivé. Contactez votre responsable.' });
      }
      if (row.stale) {
        return res.status(401).json({ message: 'Votre mot de passe a été changé : reconnectez-vous.' });
      }
      managedSiteId = row.managed_site_id ?? null;
      // Dernière activité de l'entreprise (suppression des comptes inactifs
      // depuis 2 ans, 4 déc. 2026) : sans attendre, au plus une fois par heure
      touchCompany(decoded.companyId);
    } catch (err) {
      console.error(err);
      return res.status(500).json({ message: 'Erreur serveur.' });
    }
  }

  req.user = decoded; // { id, email, role, companyId }
  if (decoded.role !== 'owner') req.user.managedSiteId = managedSiteId;
  next();
};

module.exports = authMiddleware;
