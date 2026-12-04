const db = require('../config/db');

// Paie sur demande (2 déc. 2026) : les routes de la paie sont refusées (403)
// aux entreprises dont la paie n'est pas activée (company.payroll_enabled,
// interrupteur « Paie » de la fiche entreprise du pilotage).
const requirePayroll = async (req, res, next) => {
  try {
    const row = (await db.query('SELECT payroll_enabled FROM company WHERE id = $1', [req.user.companyId])).rows[0];
    if (!row?.payroll_enabled) {
      return res.status(403).json({ message: "La paie n'est pas activée pour votre entreprise." });
    }
    next();
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Erreur serveur.' });
  }
};

module.exports = requirePayroll;
