const db = require('../config/db');
const { sendMail, FRONTEND_URL, DEMO_EMAIL_DOMAIN } = require('../config/mailer');
const { brandedEmail } = require('../services/emailLayout');
const { escapeHtml } = require('../utils/html');
const { frDate } = require('../utils/date');
const {
  computeRecap, diffRecaps, parseMonth, monthLabel, NOT_IN_PAYROLL_SQL,
} = require('../services/payrollRecap.service');
const { buildRecapPdf, buildRecapXlsx, fileBase } = require('../services/recapExport.service');

// ─────────────────────────────────────────────
// RÉCAP DE PAIE POUR L'EXPERT-COMPTABLE (6 déc. 2026)
// Réservé au gérant (le responsable d'un magasin n'a pas accès à la paie).
// ─────────────────────────────────────────────

// Envois par entreprise et par 24 h (protection contre un usage abusif de
// l'envoi d'e-mails ; un gérant n'en fait qu'un ou deux par mois)
const MAX_SENDS_PER_DAY = 10;

const monthOrNull = (value) => {
  const parsed = parseMonth(value);
  if (!parsed) return null;
  // Pas plus d'un an dans le futur
  const now = new Date();
  if (parsed.year * 12 + parsed.month > (now.getFullYear() + 1) * 12 + now.getMonth() + 1) return null;
  return parsed;
};
const firstDay = ({ year, month }) => `${year}-${String(month).padStart(2, '0')}-01`;

const sentRows = async (companyId, m) => (await db.query(
  `SELECT version, sent_at, sent_to, copy_to, simulated
   FROM payroll_recaps WHERE company_id = $1 AND month = $2
   ORDER BY version DESC`,
  [companyId, firstDay(m)]
)).rows;

const sentRow = async (companyId, m, version) => (await db.query(
  `SELECT version, data, sent_at, sent_to, copy_to, simulated
   FROM payroll_recaps WHERE company_id = $1 AND month = $2
   ${version ? 'AND version = $3' : ''}
   ORDER BY version DESC LIMIT 1`,
  version ? [companyId, firstDay(m), version] : [companyId, firstDay(m)]
)).rows[0] ?? null;

const accountantOf = async (companyId) => {
  const c = (await db.query(
    'SELECT accountant_firm, accountant_email, accountant_contact, recap_reminder FROM company WHERE id = $1',
    [companyId]
  )).rows[0] ?? {};
  return {
    accountantFirm: c.accountant_firm || null,
    accountantEmail: c.accountant_email || null,
    accountantContact: c.accountant_contact || null,
    reminder: c.recap_reminder || null,
  };
};

const sentView = (row) => ({
  version: row.version,
  sentAt: row.sent_at,
  sentTo: row.sent_to,
  copyTo: row.copy_to || null,
  simulated: row.simulated,
});

// GET /api/recap?month=2026-11
const getRecap = async (req, res) => {
  const { companyId } = req.user;
  const m = monthOrNull(req.query.month);
  if (!m) return res.status(400).json({ message: 'Mois invalide.' });

  const recap = await computeRecap(companyId, m.year, m.month);
  if (!recap) return res.status(404).json({ message: 'Entreprise introuvable.' });
  const sent = await sentRows(companyId, m);
  const last = sent.length ? await sentRow(companyId, m, sent[0].version) : null;
  res.json({
    recap,
    sent: sent.map(sentView),
    changes: last ? diffRecaps(last.data, recap) : [],
    accountant: await accountantOf(companyId),
  });
};

// PDF ou Excel : le récap actuel, ou une version envoyée (?version=2)
const loadForFile = async (req) => {
  const { companyId } = req.user;
  const m = monthOrNull(req.query.month);
  if (!m) return { error: [400, 'Mois invalide.'] };
  const version = req.query.version ? Number(req.query.version) : null;
  if (version !== null && (!Number.isInteger(version) || version < 1)) return { error: [400, 'Version invalide.'] };
  if (version) {
    const row = await sentRow(companyId, m, version);
    if (!row) return { error: [404, 'Version introuvable.'] };
    const previous = version > 1 ? await sentRow(companyId, m, version - 1) : null;
    return {
      data: row.data,
      meta: { version, sentAt: row.sent_at, replacesSentAt: previous?.sent_at ?? null },
      name: `${fileBase(row.data)}-version-${version}`,
    };
  }
  const data = await computeRecap(companyId, m.year, m.month);
  if (!data) return { error: [404, 'Entreprise introuvable.'] };
  return { data, meta: {}, name: fileBase(data) };
};

// GET /api/recap/pdf?month=2026-11[&version=1]
const downloadPdf = async (req, res) => {
  const r = await loadForFile(req);
  if (r.error) return res.status(r.error[0]).json({ message: r.error[1] });
  const pdf = await buildRecapPdf(r.data, r.meta);
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `${req.query.inline ? 'inline' : 'attachment'}; filename="${r.name}.pdf"`);
  res.send(pdf);
};

// GET /api/recap/xlsx?month=2026-11[&version=1]
const downloadXlsx = async (req, res) => {
  const r = await loadForFile(req);
  if (r.error) return res.status(r.error[0]).json({ message: r.error[1] });
  const xlsx = buildRecapXlsx(r.data, r.meta);
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${r.name}.xlsx"`);
  res.send(xlsx);
};

// ── Primes, acomptes, remarques ─────────────────────────────────────────

// POST /api/recap/items
const createItem = async (req, res) => {
  const { companyId, id: adminId } = req.user;
  const { month, userId, kind, label, amount, note } = req.body;
  const m = monthOrNull(month);
  if (!m) return res.status(400).json({ message: 'Mois invalide.' });
  const emp = (await db.query(
    `SELECT u.id FROM users u JOIN company c ON c.id = u.company_id
     WHERE u.id = $1 AND u.company_id = $2
       AND (u.role = 'employee' OR (u.role = 'admin' AND c.manager_in_schedule))
       AND (u.contract_type IS NULL OR u.contract_type NOT IN ${NOT_IN_PAYROLL_SQL})`, [userId, companyId]
  )).rows[0];
  if (!emp) return res.status(404).json({ message: 'Salarié introuvable.' });
  const count = (await db.query(
    'SELECT COUNT(*)::int AS n FROM payroll_items WHERE company_id = $1 AND user_id = $2 AND month = $3',
    [companyId, userId, firstDay(m)]
  )).rows[0].n;
  if (count >= 20) return res.status(400).json({ message: '20 lignes au plus par salarié et par mois.' });

  const row = (await db.query(
    `INSERT INTO payroll_items (company_id, user_id, month, kind, label, amount, note, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     RETURNING id, user_id, kind, label, amount, note`,
    [companyId, userId, firstDay(m), kind, kind === 'remarque' ? null : (label ?? null),
     kind === 'remarque' ? null : amount, note ?? null, adminId]
  )).rows[0];
  res.status(201).json({ item: row });
};

// PUT /api/recap/items/:id
const updateItem = async (req, res) => {
  const { companyId } = req.user;
  const { kind, label, amount, note } = req.body;
  const row = (await db.query(
    `UPDATE payroll_items SET kind = $1, label = $2, amount = $3, note = $4, updated_at = NOW()
     WHERE id = $5 AND company_id = $6
     RETURNING id, user_id, kind, label, amount, note`,
    [kind, kind === 'remarque' ? null : (label ?? null), kind === 'remarque' ? null : amount, note ?? null,
     req.params.id, companyId]
  )).rows[0];
  if (!row) return res.status(404).json({ message: 'Ligne introuvable.' });
  res.json({ item: row });
};

// DELETE /api/recap/items/:id
const deleteItem = async (req, res) => {
  const { companyId } = req.user;
  const r = await db.query('DELETE FROM payroll_items WHERE id = $1 AND company_id = $2', [req.params.id, companyId]);
  if (r.rowCount === 0) return res.status(404).json({ message: 'Ligne introuvable.' });
  res.json({ message: 'Ligne supprimée.' });
};

// ── Envoi au comptable ──────────────────────────────────────────────────

const parisDateTime = (d) => frDate(new Date(d), {
  day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit', timeZone: 'Europe/Paris',
}).replace(':', ' h ');

const recapEmail = ({ label, companyName, message, version, previousSentAt, changes, admin }) => {
  const paragraphs = String(message || '').trim()
    ? String(message).trim().split(/\n{2,}/).map((p) => `<p style="margin:0 0 12px">${escapeHtml(p).replace(/\n/g, '<br>')}</p>`).join('')
    : `<p style="margin:0 0 12px">Bonjour,<br>Vous trouverez ci-joint les éléments de paie de ${escapeHtml(label)}.</p>`;
  const correction = version > 1 ? `
    <div style="margin:4px 0 14px;padding:12px 14px;background:#FFF7E6;border-radius:10px;color:#5C3D00">
      <strong>Version corrigée n° ${version}</strong> : elle remplace celle envoyée le ${escapeHtml(parisDateTime(previousSentAt))}.
      ${changes.length ? `<br>Ce qui a changé :
      <ul style="margin:6px 0 0;padding-left:18px">${changes.map((c) => `<li><strong>${escapeHtml(c.name)}</strong> · ${escapeHtml(c.field)} : ${escapeHtml(c.before)} → <strong>${escapeHtml(c.after)}</strong></li>`).join('')}</ul>` : '<br>Aucun chiffre n\'a changé.'}
    </div>` : '';
  const bodyHtml = `${correction}${paragraphs}
    <p style="margin:14px 0 0;font-size:13px;color:#7A8194">
      En pièces jointes : le récap en PDF et le même contenu en fichier Excel.<br>
      Envoyé par ${escapeHtml(admin.name)} (${escapeHtml(companyName)}) avec Orgaly. Pour lui répondre, utilisez simplement « Répondre ».
    </p>`;
  return brandedEmail({ title: `Éléments de paie · ${escapeHtml(label)}`, bodyHtml });
};

// POST /api/recap/send  { month, message, copyToMe }
const sendRecap = async (req, res) => {
  const { companyId, id: adminId } = req.user;
  const { month, message, copyToMe } = req.body;
  const m = monthOrNull(month);
  if (!m) return res.status(400).json({ message: 'Mois invalide.' });

  const accountant = await accountantOf(companyId);
  if (!accountant.accountantEmail) {
    return res.status(400).json({ message: 'Indiquez d\'abord l\'adresse de votre expert-comptable (Paramètres → Expert-comptable).' });
  }
  const recent = (await db.query(
    "SELECT COUNT(*)::int AS n FROM payroll_recaps WHERE company_id = $1 AND sent_at > NOW() - INTERVAL '24 hours'",
    [companyId]
  )).rows[0].n;
  if (recent >= MAX_SENDS_PER_DAY) {
    return res.status(429).json({ message: 'Trop d\'envois aujourd\'hui. Réessayez demain.' });
  }

  const recap = await computeRecap(companyId, m.year, m.month);
  if (!recap) return res.status(404).json({ message: 'Entreprise introuvable.' });
  if (recap.employees.length === 0) return res.status(400).json({ message: 'Aucun salarié dans ce récap.' });

  const admin = (await db.query(
    'SELECT email, first_name, last_name FROM users WHERE id = $1 AND company_id = $2', [adminId, companyId]
  )).rows[0];
  const adminName = [admin.first_name, admin.last_name].filter(Boolean).join(' ') || admin.email;
  const last = await sentRow(companyId, m);
  const version = (last?.version ?? 0) + 1;
  const sentAt = new Date();
  const meta = { version, sentAt: sentAt.toISOString(), replacesSentAt: last?.sent_at ?? null };
  const changes = last ? diffRecaps(last.data, recap) : [];
  const label = monthLabel(m.year, m.month);
  const copyTo = copyToMe ? admin.email : null;

  // Démo : rien ne part (adresses inventées, comptes partagés)
  const simulated = String(admin.email).toLowerCase().endsWith(DEMO_EMAIL_DOMAIN);
  if (!simulated) {
    const [pdf, xlsx] = [await buildRecapPdf(recap, meta), buildRecapXlsx(recap, meta)];
    const name = fileBase(recap) + (version > 1 ? `-version-${version}` : '');
    try {
      await sendMail({
        to: accountant.accountantEmail,
        cc: copyTo,
        replyTo: { email: admin.email, name: adminName },
        senderName: `${recap.company.name} via Orgaly`.replace(/["<>]/g, '').slice(0, 70),
        subject: `Éléments de paie de ${label} · ${recap.company.name}${version > 1 ? ' · version corrigée' : ''}`,
        html: recapEmail({ label, companyName: recap.company.name, message, version, previousSentAt: last?.sent_at, changes, admin: { name: adminName } }),
        attachments: [{ name: `${name}.pdf`, content: pdf }, { name: `${name}.xlsx`, content: xlsx }],
      });
    } catch (err) {
      console.error('Envoi du récap de paie :', err.message);
      return res.status(502).json({ message: 'L\'e-mail n\'a pas pu partir. Réessayez dans quelques minutes.' });
    }
  }

  try {
    await db.query(
      `INSERT INTO payroll_recaps (company_id, month, version, data, sent_at, sent_by, sent_to, copy_to, message, simulated)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [companyId, firstDay(m), version, recap, sentAt, adminId, accountant.accountantEmail, copyTo, message || null, simulated]
    );
  } catch (err) {
    if (err.code === '23505') return res.status(409).json({ message: 'Un autre envoi vient d\'être fait. Rechargez la page.' });
    throw err;
  }

  res.json({
    message: simulated
      ? 'Compte de démonstration : le récap est enregistré comme envoyé, mais aucun e-mail n\'est parti.'
      : `Récap envoyé à ${accountant.accountantEmail}.`,
    sent: { version, sentAt, sentTo: accountant.accountantEmail, copyTo, simulated },
  });
};

// ── Paramètres → Expert-comptable ───────────────────────────────────────

// GET /api/recap/settings
const getRecapSettings = async (req, res) => {
  res.json(await accountantOf(req.user.companyId));
};

// PUT /api/recap/settings
const updateRecapSettings = async (req, res) => {
  const { companyId } = req.user;
  const b = req.body;
  const keep = (v) => (v === undefined ? null : v); // absent = inchangé
  const flag = (v) => v !== undefined;
  await db.query(
    `UPDATE company SET
       accountant_firm    = CASE WHEN $2 THEN $3 ELSE accountant_firm END,
       accountant_email   = CASE WHEN $4 THEN $5 ELSE accountant_email END,
       accountant_contact = CASE WHEN $6 THEN $7 ELSE accountant_contact END,
       recap_reminder     = CASE WHEN $8 THEN $9 ELSE recap_reminder END
     WHERE id = $1`,
    [companyId, flag(b.accountantFirm), keep(b.accountantFirm), flag(b.accountantEmail), keep(b.accountantEmail),
     flag(b.accountantContact), keep(b.accountantContact), flag(b.reminder), keep(b.reminder)]
  );
  res.json({ message: 'Enregistré.', settings: await accountantOf(companyId) });
};

module.exports = {
  getRecap, downloadPdf, downloadXlsx, createItem, updateItem, deleteItem, sendRecap,
  getRecapSettings, updateRecapSettings, FRONTEND_URL,
};
