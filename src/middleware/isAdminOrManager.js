// À utiliser APRÈS authMiddleware (multi-magasins, étape 5, 5 déc. 2026).
// Laisse passer le gérant (req.scopeSiteId = null : toute l'entreprise) et le
// responsable d'un magasin (req.scopeSiteId = son magasin) ; le contrôleur
// limite ensuite les données à ce magasin (services/siteScope.service.js).
const isAdminOrManager = (req, res, next) => {
  if (req.user?.role === 'admin') {
    req.scopeSiteId = null;
    return next();
  }
  if (req.user?.role === 'employee' && req.user.managedSiteId) {
    req.scopeSiteId = req.user.managedSiteId;
    return next();
  }
  return res.status(403).json({ message: 'Accès réservé à l\'administrateur.' });
};

module.exports = isAdminOrManager;
