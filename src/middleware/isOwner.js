const db = require('../config/db');

// À utiliser APRÈS authMiddleware : réservé au propriétaire d'Orgaly
// (page de pilotage). Le compte est revérifié en base à chaque appel, pour
// qu'un accès retiré le soit immédiatement.
const isOwner = async (req, res, next) => {
  if (req.user?.role !== 'owner') {
    return res.status(403).json({ message: 'Accès réservé au propriétaire d\'Orgaly.' });
  }
  try {
    // Connexion ouverte avant le dernier changement de mot de passe : refusée
    const result = await db.query(
      `SELECT 1 FROM platform_owners
       WHERE id = $1 AND password_hash IS NOT NULL
         AND (password_changed_at IS NULL OR password_changed_at <= to_timestamp($2))`,
      [req.user.id, req.user.iat || 0]
    );
    if (result.rows.length === 0) {
      return res.status(403).json({ message: 'Accès réservé au propriétaire d\'Orgaly.' });
    }
    next();
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Erreur serveur.' });
  }
};

module.exports = isOwner;
