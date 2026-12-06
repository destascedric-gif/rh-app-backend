// Récap de paie dans les démos (6 déc. 2026) : un expert-comptable inventé
// (adresse en @demo.myorgaly.fr : aucun e-mail ne part jamais vers elle) et
// quelques primes, acomptes et remarques sur le mois que la page ouvre par
// défaut (le mois en cours à partir du 15, sinon le mois précédent).
const { DEMO_EMAIL_DOMAIN } = require('../src/config/mailer');

const defaultRecapMonth = (today = new Date()) => {
  const d = today.getDate() >= 15
    ? new Date(today.getFullYear(), today.getMonth(), 1)
    : new Date(today.getFullYear(), today.getMonth() - 1, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`;
};

// examples : [{ userId, kind: 'prime'|'acompte'|'remarque', label, amount, note }]
const seedRecap = async (db, companyId, adminId, examples) => {
  await db.query('DELETE FROM payroll_recaps WHERE company_id = $1', [companyId]);
  await db.query('DELETE FROM payroll_items WHERE company_id = $1', [companyId]);
  await db.query(
    `UPDATE company SET accountant_firm = 'Cabinet Martin Expertise (démo)',
            accountant_email = $2, accountant_contact = 'Mme Laurent, gestionnaire de paie', recap_reminder = 'd25',
            recap_reminded_for = NULL
     WHERE id = $1`,
    [companyId, `paie.cabinet-martin${DEMO_EMAIL_DOMAIN}`]
  );
  const month = defaultRecapMonth();
  for (const e of examples) {
    if (!e.userId) continue;
    await db.query(
      `INSERT INTO payroll_items (company_id, user_id, month, kind, label, amount, note, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [companyId, e.userId, month, e.kind, e.label ?? null, e.amount ?? null, e.note ?? null, adminId]
    );
  }
};

module.exports = { seedRecap, defaultRecapMonth };
