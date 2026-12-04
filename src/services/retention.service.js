const db = require('../config/db');
const { sendMail, FRONTEND_URL, DEMO_EMAIL_DOMAIN } = require('../config/mailer');
const { brandedEmail, detailsTable } = require('./emailLayout');
const { escapeHtml } = require('../utils/html');
const { frDate } = require('../utils/date');

// ─────────────────────────────────────────────
// SUPPRESSION DES COMPTES INACTIFS (RGPD) — décision de Cédric du 4 déc. 2026
// ─────────────────────────────────────────────
// - Inactive = personne de l'entreprise (gérant ou salarié) ne s'est servi
//   d'Orgaly depuis 2 ans (company.last_active_at, voir touchCompany).
// - Jamais concernées : la démo, les entreprises offertes à vie (SAS LLDB),
//   celles qui ont un abonnement payant en cours (Orgaly ou option IA).
// - E-mail au gérant 30 jours avant (CGU art. 11 : préavis de 30 jours), rappel
//   7 jours avant ; copie à Cédric. Se connecter suffit pour tout garder.
// - Le jour venu : l'entreprise et tout ce qu'elle contient sont effacés ; une
//   petite fiche (nom, e-mail du gérant, acceptation des CGU/CGV) est gardée
//   5 ans (deleted_companies). Rien n'est touché chez Stripe : les factures y
//   restent 10 ans (obligation légale).
// - Inscription jamais terminée (gérant sans entreprise) : effacée après 90 jours.
// CNIL (sept. 2025) : supprimer après 2 ans sans aucune action est proportionné,
// en prévenant avant.

const INACTIVE_MONTHS        = 24;
const NOTICE_DAYS            = 30;
const REMINDER_DAYS          = 7;
const UNFINISHED_SIGNUP_DAYS = 90;
const ARCHIVE_YEARS          = 5;
const CONTACT_EMAIL = process.env.CONTACT_EMAIL || 'contact@myorgaly.fr';

// ── Dernière activité ──────────────────────────────────────────────────
// Appelée à chaque requête d'un gérant ou d'un salarié connecté (middleware
// auth) et à chaque connexion. Écrit au plus une fois par heure et par
// entreprise ; n'attend pas la base et ne bloque jamais la requête. Remet à
// zéro un avertissement de suppression en cours.
const TOUCH_EVERY_MS = 3600 * 1000;
const lastTouch = new Map(); // companyId → heure de la dernière écriture

const touchCompany = (companyId) => {
  if (!companyId) return;
  const now = Date.now();
  if (now - (lastTouch.get(companyId) || 0) < TOUCH_EVERY_MS) return;
  lastTouch.set(companyId, now);
  db.query(
    `UPDATE company
     SET last_active_at = NOW(),
         deletion_notice_at = NULL, deletion_reminder_at = NULL, deletion_planned_at = NULL
     WHERE id = $1 AND (last_active_at < NOW() - INTERVAL '1 hour' OR deletion_notice_at IS NOT NULL)`,
    [companyId]
  ).catch((err) => {
    // Nouvel essai dans une heure (pas à chaque requête : pas d'avalanche d'erreurs)
    console.error('Dernière activité de l\'entreprise :', err.message);
  });
};

// ── Entreprises qui peuvent être supprimées ────────────────────────────
// $1 = domaine des adresses de la démo
const ELIGIBLE = `(
  NOT c.free_forever
  AND c.plan <> 'pro'
  AND c.stripe_ai_subscription_id IS NULL
  AND NOT EXISTS (
    SELECT 1 FROM users d WHERE d.company_id = c.id AND lower(d.email) LIKE '%' || $1
  )
)`;

const longDate = (d) => frDate(d, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Paris' });

const activeAdmins = async (companyId) => (await db.query(
  `SELECT email, first_name FROM users
   WHERE company_id = $1 AND role = 'admin' AND is_active = TRUE
   ORDER BY created_at`,
  [companyId]
)).rows;

// ── E-mails ────────────────────────────────────────────────────────────
// E-mail au gérant (reminder = rappel 7 jours avant). « Répondre » écrit à
// Orgaly (demande d'export des données).
const sendNoticeToAdmin = ({ admin, companyName, plannedAt, reminder }) => {
  const date = longDate(plannedAt);
  return sendMail({
    to: admin.email,
    replyTo: { email: CONTACT_EMAIL, name: 'Orgaly' },
    subject: `${reminder ? 'Rappel : v' : 'V'}otre espace Orgaly sera supprimé le ${date}`,
    html: brandedEmail({
      title: `Bonjour ${escapeHtml(admin.first_name || '')},`,
      bodyHtml: `
        <p style="margin:0 0 10px">${reminder ? 'Dernier rappel. ' : ''}Personne ne s'est connecté à l'espace Orgaly de <strong>${escapeHtml(companyName)}</strong> depuis près de 2 ans. Pour protéger les données de votre équipe (RGPD), Orgaly supprime les espaces inutilisés depuis 2 ans.</p>
        <p style="margin:0 0 10px">Le <strong>${date}</strong>, votre espace et toutes ses données (salariés, plannings, congés, pointages, bulletins) seront définitivement effacés.</p>
        <p style="margin:0"><strong>Pour le garder, il suffit de vous connecter avant cette date.</strong></p>`,
      button: { label: 'Me connecter', url: `${FRONTEND_URL}/login` },
      note: 'Pour récupérer vos données avant, répondez à cet e-mail. Si vous n\'utilisez plus Orgaly, vous n\'avez rien à faire.',
    }),
  });
};

// Copie à Cédric : « Répondre » écrit au gérant (pour le relancer)
const sendCopyToOwner = ({ kind, companyName, admins, lastActiveAt, plannedAt }) => {
  const subjects = {
    notice:   `[Orgaly] Avertissement de suppression envoyé — ${companyName}`,
    reminder: `[Orgaly] Rappel de suppression envoyé — ${companyName}`,
    deleted:  `[Orgaly] Entreprise supprimée (inactive depuis 2 ans) — ${companyName}`,
  };
  const intro = {
    notice:   'Cette entreprise n\'a pas utilisé Orgaly depuis près de 2 ans : son gérant vient de recevoir l\'avertissement de suppression.',
    reminder: 'Le gérant vient de recevoir le rappel (7 jours avant la suppression).',
    deleted:  'Cette entreprise et toutes ses données ont été supprimées. Seule la petite fiche (nom, e-mail du gérant, acceptation des CGU/CGV) est gardée 5 ans. Rien n\'a été touché chez Stripe.',
  };
  const first = admins[0];
  return sendMail({
    to: CONTACT_EMAIL,
    ...(first && kind !== 'deleted' ? { replyTo: { email: first.email, name: first.first_name || first.email } } : {}),
    subject: subjects[kind],
    html: brandedEmail({
      title: escapeHtml(subjects[kind].replace('[Orgaly] ', '')),
      bodyHtml: `<p style="margin:0 0 10px">${intro[kind]}</p>${detailsTable([
        ['Entreprise', escapeHtml(companyName)],
        ['Gérant', admins.map((a) => escapeHtml(a.email)).join('<br>') || 'aucun'],
        ['Dernière activité', lastActiveAt ? longDate(lastActiveAt) : ''],
        [kind === 'deleted' ? 'Supprimée le' : 'Suppression prévue le', longDate(kind === 'deleted' ? new Date() : plannedAt)],
      ])}`,
      note: kind === 'deleted' ? null
        : 'Rien ne sera supprimé si quelqu\'un de l\'entreprise se connecte avant cette date. « Répondre » écrit au gérant.',
    }),
  });
};

// Envoie l'e-mail à chaque gérant actif ; vrai si au moins un est parti
// (ou s'il n'y a aucun gérant à prévenir).
const notifyAdmins = async (admins, args) => {
  if (!admins.length) return true;
  let sent = 0;
  for (const admin of admins) {
    try {
      await sendNoticeToAdmin({ admin, ...args });
      sent += 1;
    } catch (err) {
      console.error('Avertissement de suppression :', err.message);
    }
  }
  return sent > 0;
};

const copyToOwner = (args) => sendCopyToOwner(args)
  .catch((err) => console.error('Copie de l\'avertissement à Orgaly :', err.message));

// ── Étapes ─────────────────────────────────────────────────────────────

// 0. Avertissement en cours alors que l'entreprise n'est plus concernée
//    (abonnement pris, offerte à vie…) : annulé, pour qu'un nouvel
//    avertissement soit envoyé si elle le redevient un jour.
const cancelObsoleteNotices = () => db.query(
  `UPDATE company c
   SET deletion_notice_at = NULL, deletion_reminder_at = NULL, deletion_planned_at = NULL
   WHERE c.deletion_notice_at IS NOT NULL AND NOT ${ELIGIBLE}`,
  [DEMO_EMAIL_DOMAIN]
);

// 1. Avertissement 30 jours avant les 2 ans. Date annoncée : les 2 ans, ou
//    30 jours après l'e-mail s'il part en retard (préavis toujours complet).
const sendNotices = async () => {
  const { rows } = await db.query(
    `SELECT c.id, c.name, c.last_active_at,
            GREATEST(c.last_active_at + make_interval(months => $2),
                     NOW() + make_interval(days => $3)) AS planned_at
     FROM company c
     WHERE c.deletion_notice_at IS NULL
       AND c.last_active_at < NOW() - make_interval(months => $2) + make_interval(days => $3)
       AND ${ELIGIBLE}`,
    [DEMO_EMAIL_DOMAIN, INACTIVE_MONTHS, NOTICE_DAYS]
  );
  for (const c of rows) {
    const admins = await activeAdmins(c.id);
    const ok = await notifyAdmins(admins, { companyName: c.name, plannedAt: c.planned_at, reminder: false });
    if (!ok) continue; // e-mail pas parti : nouvel essai au prochain passage, rien n'est supprimé
    const upd = await db.query(
      `UPDATE company SET deletion_notice_at = NOW(), deletion_planned_at = $2
       WHERE id = $1 AND deletion_notice_at IS NULL
         AND last_active_at < NOW() - make_interval(months => $3) + make_interval(days => $4)
       RETURNING id`,
      [c.id, c.planned_at, INACTIVE_MONTHS, NOTICE_DAYS]
    );
    if (!upd.rowCount) continue; // quelqu'un s'est connecté entre-temps
    console.log(`Comptes inactifs : avertissement envoyé (${c.id}), suppression prévue le ${longDate(c.planned_at)}`);
    await copyToOwner({ kind: 'notice', companyName: c.name, admins, lastActiveAt: c.last_active_at, plannedAt: c.planned_at });
  }
};

// 2. Rappel 7 jours avant la date annoncée
const sendReminders = async () => {
  const { rows } = await db.query(
    `SELECT c.id, c.name, c.last_active_at, c.deletion_planned_at
     FROM company c
     WHERE c.deletion_notice_at IS NOT NULL AND c.deletion_reminder_at IS NULL
       AND c.deletion_planned_at > NOW()
       AND c.deletion_planned_at <= NOW() + make_interval(days => $2)
       AND ${ELIGIBLE}`,
    [DEMO_EMAIL_DOMAIN, REMINDER_DAYS]
  );
  for (const c of rows) {
    const admins = await activeAdmins(c.id);
    const ok = await notifyAdmins(admins, { companyName: c.name, plannedAt: c.deletion_planned_at, reminder: true });
    if (!ok) continue;
    const upd = await db.query(
      `UPDATE company SET deletion_reminder_at = NOW()
       WHERE id = $1 AND deletion_notice_at IS NOT NULL AND deletion_reminder_at IS NULL
       RETURNING id`,
      [c.id]
    );
    if (!upd.rowCount) continue;
    console.log(`Comptes inactifs : rappel envoyé (${c.id})`);
    await copyToOwner({ kind: 'reminder', companyName: c.name, admins, lastActiveAt: c.last_active_at, plannedAt: c.deletion_planned_at });
  }
};

// 3. Suppression le jour annoncé, seulement si l'avertissement est parti il y
//    a au moins 30 jours et que personne ne s'est servi d'Orgaly depuis 2 ans.
const DELETABLE = `
  c.deletion_planned_at <= NOW()
  AND c.deletion_notice_at <= NOW() - make_interval(days => $3)
  AND c.last_active_at < NOW() - make_interval(months => $2)
  AND ${ELIGIBLE}`;

// Supprime une entreprise et tout ce qu'elle contient (ON DELETE CASCADE :
// salariés, plannings, congés, pointages, bulletins, documents, journal…), en
// gardant la petite fiche 5 ans. lockQuery ({ text, values }) relit
// l'entreprise sous verrou (FOR UPDATE) et revérifie qu'on peut la supprimer :
// aucune ligne = rien n'est fait. Renvoie { id, name, last_active_at, admins }
// ou null. Sert aussi à la fermeture sur demande (pilotage).
const deleteCompany = async (id, reason, lockQuery) => {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const locked = (await client.query(lockQuery.text, lockQuery.values)).rows[0];
    if (!locked) {
      await client.query('ROLLBACK');
      return null;
    }
    const admins = (await client.query(
      `SELECT email, first_name FROM users
       WHERE company_id = $1 AND role = 'admin' ORDER BY is_active DESC, created_at`,
      [id]
    )).rows;
    await client.query(
      `INSERT INTO deleted_companies
         (former_company_id, company_name, admin_email, cgu_accepted_at, cgu_version,
          cgv_accepted_at, cgv_version, last_active_at, reason)
       SELECT c.id, c.name, a.email, a.cgu_accepted_at, a.cgu_version,
              c.cgv_accepted_at, c.cgv_version, c.last_active_at, $2
       FROM company c
       LEFT JOIN LATERAL (
         SELECT email, cgu_accepted_at, cgu_version FROM users
         WHERE company_id = c.id AND role = 'admin'
         ORDER BY cgu_accepted_at NULLS LAST, created_at LIMIT 1
       ) a ON TRUE
       WHERE c.id = $1`,
      [id, reason]
    );
    await client.query('DELETE FROM company WHERE id = $1', [id]);
    await client.query('COMMIT');
    lastTouch.delete(id);
    return { ...locked, admins };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
};

const deleteInactiveCompanies = async () => {
  const { rows } = await db.query(
    `SELECT c.id FROM company c WHERE ${DELETABLE}`,
    [DEMO_EMAIL_DOMAIN, INACTIVE_MONTHS, NOTICE_DAYS]
  );
  for (const { id } of rows) {
    let deleted = null;
    try {
      deleted = await deleteCompany(id, 'inactif', {
        text: `SELECT c.id, c.name, c.last_active_at FROM company c
               WHERE c.id = $4 AND ${DELETABLE} FOR UPDATE`,
        values: [DEMO_EMAIL_DOMAIN, INACTIVE_MONTHS, NOTICE_DAYS, id],
      });
    } catch (err) {
      console.error(`Suppression d'une entreprise inactive (${id}) :`, err.message);
    }
    if (deleted) {
      console.log(`Comptes inactifs : entreprise supprimée (${id})`);
      await copyToOwner({ kind: 'deleted', companyName: deleted.name, admins: deleted.admins, lastActiveAt: deleted.last_active_at });
    }
  }
};

// 4. Inscription jamais terminée (le gérant n'a pas créé son entreprise)
const deleteUnfinishedSignups = async () => {
  const r = await db.query(
    `DELETE FROM users
     WHERE company_id IS NULL AND role = 'admin'
       AND created_at < NOW() - make_interval(days => $1)`,
    [UNFINISHED_SIGNUP_DAYS]
  );
  if (r.rowCount) console.log(`Comptes inactifs : ${r.rowCount} inscription(s) jamais terminée(s) effacée(s)`);
};

// 5. Fiches des entreprises supprimées : effacées après 5 ans
const purgeOldArchives = () => db.query(
  'DELETE FROM deleted_companies WHERE deleted_at < NOW() - make_interval(years => $1)',
  [ARCHIVE_YEARS]
);

let running = false;
const runRetention = async () => {
  if (running) return;
  running = true;
  try {
    await cancelObsoleteNotices();
    await sendNotices();
    await sendReminders();
    await deleteInactiveCompanies();
    await deleteUnfinishedSignups();
    await purgeOldArchives();
  } catch (err) {
    console.error('Suppression des comptes inactifs :', err.message);
  } finally {
    running = false;
  }
};

// Tourne seulement sur le serveur en ligne (Railway), pas sur un serveur
// lancé sur un ordinateur (son .env vise la base en ligne). RETENTION_JOB=1
// le force (essais sur une base d'essai), RETENTION_JOB=0 le coupe.
// 1 minute après le démarrage, puis toutes les 6 heures.
const startRetention = () => {
  const forced = process.env.RETENTION_JOB;
  const enabled = forced === '1' || (forced !== '0' && Boolean(process.env.RAILWAY_ENVIRONMENT_ID));
  if (!enabled) return;
  setTimeout(runRetention, Number(process.env.RETENTION_FIRST_RUN_MS) || 60 * 1000).unref();
  setInterval(runRetention, 6 * 3600 * 1000).unref();
};

module.exports = {
  INACTIVE_MONTHS, NOTICE_DAYS, REMINDER_DAYS, UNFINISHED_SIGNUP_DAYS, ARCHIVE_YEARS,
  touchCompany, deleteCompany, runRetention, startRetention,
};
