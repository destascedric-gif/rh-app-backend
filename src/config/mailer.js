const FRONTEND_URL = process.env.FRONTEND_URL || 'http://localhost:5173';

const FROM_EMAIL = process.env.SMTP_FROM_EMAIL || process.env.SMTP_USER;
const FROM_NAME  = process.env.SMTP_FROM_NAME || 'Orgaly';

// Envoi via l'API HTTP de Brevo (https, port 443) plutôt que par SMTP :
// certains hébergeurs (Railway notamment) bloquent silencieusement les ports
// SMTP sortants (587 et 465), ce qui fait planter/pendre l'envoi indéfiniment
// sans jamais lever d'erreur exploitable.
// Adresses du compte de démonstration (scripts/demo-seed.js) : elles
// n'existent pas, aucun e-mail ne doit partir vers elles.
const DEMO_EMAIL_DOMAIN = '@demo.myorgaly.fr';
const { logActivity } = require('../services/activityLog.service');

// replyTo (facultatif) : adresse à laquelle « Répondre » écrira (formulaire
// de contact du site : la personne qui a écrit ; récap de paie : le gérant).
// Récap de paie (6 déc. 2026) : cc (copie, facultative), attachments
// ([{ name, content: Buffer }]) et senderName (« Boulangerie X via Orgaly »).
const sendMail = async ({ to, subject, html, replyTo, cc, attachments, senderName }) => {
  if (String(to).toLowerCase().endsWith(DEMO_EMAIL_DOMAIN)) {
    console.log(`E-mail non envoyé (compte de démonstration) : ${subject}`);
    return { skipped: true };
  }

  const res = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: {
      'api-key': process.env.BREVO_API_KEY,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({
      sender: { name: senderName || FROM_NAME, email: FROM_EMAIL },
      to: [{ email: to }],
      ...(cc && !String(cc).toLowerCase().endsWith(DEMO_EMAIL_DOMAIN) ? { cc: [{ email: cc }] } : {}),
      subject,
      htmlContent: html,
      ...(replyTo ? { replyTo } : {}),
      ...(attachments?.length ? {
        attachment: attachments.map((a) => ({ name: a.name, content: Buffer.from(a.content).toString('base64') })),
      } : {}),
    }),
  });

  if (!res.ok) {
    const body = await res.text().catch(() => '');
    logActivity({ action: 'EMAIL', status: 'error', httpStatus: res.status });
    throw new Error(`Échec de l'envoi via Brevo (${res.status}) : ${body}`);
  }

  logActivity({ action: 'EMAIL', status: 'ok', httpStatus: res.status });
  return res.json();
};

module.exports = { sendMail, FRONTEND_URL, DEMO_EMAIL_DOMAIN };
