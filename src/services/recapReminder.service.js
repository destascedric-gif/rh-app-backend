const db = require('../config/db');
const { sendMail, FRONTEND_URL, DEMO_EMAIL_DOMAIN } = require('../config/mailer');
const { brandedEmail } = require('./emailLayout');
const { escapeHtml } = require('../utils/html');
const { monthLabel } = require('./payrollRecap.service');

// ─────────────────────────────────────────────
// RAPPEL MENSUEL D'ENVOI DU RÉCAP DE PAIE (6 déc. 2026)
// Le gérant choisit dans Paramètres → Expert-comptable quand être prévenu :
//   d20 / d25 : le 20 / le 25 du mois (récap du mois en cours, que le
//               comptable attend souvent avant le jour de paie) ;
//   last      : le dernier jour du mois (mois en cours) ;
//   n1 / n5   : le 1er / le 5 du mois suivant (mois écoulé).
// Un seul e-mail par mois, seulement si le récap de ce mois n'est pas déjà
// parti, entre 8 h et 20 h (heure de Paris), et jamais plus de 3 jours après
// la date choisie (un réglage fait en retard ne prévient pas pour un mois déjà
// passé). Tourne toutes les heures sur le serveur en ligne seulement.
// ─────────────────────────────────────────────

const CATCH_UP_DAYS = 3;

// Date et heure à Paris : { year, month, day, hour }
const parisNow = (now = new Date()) => {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23',
  }).formatToParts(now).map((p) => [p.type, p.value]));
  return { year: Number(parts.year), month: Number(parts.month), day: Number(parts.day), hour: Number(parts.hour) };
};

const daysInMonth = (year, month) => new Date(year, month, 0).getDate();

// Pour un réglage et une date du jour (Paris) : le mois concerné et la date
// du rappel, ou null si aujourd'hui n'est pas dans la fenêtre du rappel
const dueReminder = (code, { year, month, day }) => {
  const prev = month === 1 ? { year: year - 1, month: 12 } : { year, month: month - 1 };
  let target;
  let dueDay;
  if (code === 'd20') { target = { year, month }; dueDay = 20; }
  else if (code === 'd25') { target = { year, month }; dueDay = 25; }
  else if (code === 'last') { target = { year, month }; dueDay = daysInMonth(year, month); }
  else if (code === 'n1') { target = prev; dueDay = 1; }
  else if (code === 'n5') { target = prev; dueDay = 5; }
  else return null;
  // « Dernier jour du mois » : la fenêtre déborde sur le début du mois suivant
  if (code === 'last' && day <= CATCH_UP_DAYS) {
    return { target: prev, dueDay: daysInMonth(prev.year, prev.month) };
  }
  if (day < dueDay || day > dueDay + CATCH_UP_DAYS) return null;
  return { target, dueDay };
};

const runRecapReminders = async (now = new Date()) => {
  const paris = parisNow(now);
  if (paris.hour < 8 || paris.hour >= 20) return 0;

  const companies = (await db.query(
    `SELECT c.id, c.name, c.recap_reminder, to_char(c.recap_reminded_for, 'YYYY-MM') AS reminded_month, c.accountant_firm
     FROM company c
     WHERE c.recap_reminder IS NOT NULL`
  )).rows;

  let sent = 0;
  for (const c of companies) {
    const due = dueReminder(c.recap_reminder, paris);
    if (!due) continue;
    const monthStart = `${due.target.year}-${String(due.target.month).padStart(2, '0')}-01`;
    if (c.reminded_month === monthStart.slice(0, 7)) continue; // déjà prévenu pour ce mois

    const wasSent = (await db.query(
      'SELECT 1 FROM payroll_recaps WHERE company_id = $1 AND month = $2 LIMIT 1', [c.id, monthStart]
    )).rows.length > 0;

    // Noté d'abord : jamais deux rappels pour le même mois, même si l'envoi échoue
    await db.query(
      'UPDATE company SET recap_reminded_for = GREATEST(COALESCE(recap_reminded_for, $2::date), $2::date) WHERE id = $1',
      [c.id, monthStart]
    );
    if (wasSent) continue;

    const admins = (await db.query(
      `SELECT email, first_name FROM users
       WHERE company_id = $1 AND role = 'admin' AND is_active = TRUE AND lower(email) NOT LIKE '%' || $2`,
      [c.id, DEMO_EMAIL_DOMAIN]
    )).rows;
    const label = monthLabel(due.target.year, due.target.month);
    const url = `${FRONTEND_URL}/admin/payroll?mois=${monthStart.slice(0, 7)}`;
    for (const a of admins) {
      try {
        await sendMail({
          to: a.email,
          subject: `Récap de paie de ${label} à envoyer à votre comptable`,
          html: brandedEmail({
            title: `Le récap de ${escapeHtml(label)} est prêt`,
            bodyHtml: `<p style="margin:0 0 12px">Bonjour ${escapeHtml(a.first_name || '')},</p>
              <p style="margin:0 0 12px">C'est le moment d'envoyer les éléments de paie de ${escapeHtml(label)} à ${escapeHtml(c.accountant_firm || 'votre expert-comptable')}.
              Vérifiez les heures, ajoutez les primes ou les acomptes, puis cliquez sur « Envoyer au comptable ».</p>`,
            button: { label: 'Ouvrir le récap de paie', url },
            note: 'Vous recevez ce rappel parce que vous l\'avez demandé dans Paramètres → Expert-comptable.',
          }),
        });
        sent += 1;
      } catch (err) {
        console.error('Rappel du récap de paie :', err.message);
      }
    }
  }
  return sent;
};

const startRecapReminders = () => {
  const forced = process.env.RECAP_REMINDER_JOB;
  const enabled = forced === '1' || (forced !== '0' && Boolean(process.env.RAILWAY_ENVIRONMENT_ID));
  if (!enabled) return;
  const run = () => runRecapReminders().catch((err) => console.error('Rappels du récap de paie :', err.message));
  setTimeout(run, 2 * 60 * 1000).unref();
  setInterval(run, 3600 * 1000).unref();
};

module.exports = { runRecapReminders, startRecapReminders, dueReminder, parisNow };
