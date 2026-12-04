const { sendMail, FRONTEND_URL } = require('../config/mailer');
const { escapeHtml } = require('../utils/html');
const { brandedEmail, detailsTable } = require('./emailLayout');
const { frDate } = require('../utils/date');

// « 1er janvier 2027 », « 5 janvier 2027 »
const formatDate = (d) => frDate(d, { day: 'numeric', month: 'long', year: 'numeric' });

// Email envoyé à l'employé quand sa demande est approuvée
const sendLeaveApproved = async ({ email, firstName, leaveType, startDate, endDate, workingDays }) => {
  await sendMail({
    to: email,
    subject: `✅ Demande de congé approuvée`,
    html: brandedEmail({
      title: `Bonjour ${escapeHtml(firstName)},`,
      bodyHtml: `<p style="margin:0 0 8px">Votre demande de congé a été <strong>approuvée</strong>.</p>
        ${detailsTable([
          ['Type', escapeHtml(leaveType)],
          ['Du', formatDate(startDate)],
          ['Au', formatDate(endDate)],
          ['Durée', `${escapeHtml(workingDays)} jour(s) ouvré(s)`],
        ])}
        <p style="margin:12px 0 0">Bonnes vacances !</p>`,
      button: { label: 'Voir mes congés', url: `${FRONTEND_URL}/mes-conges` },
    }),
  });
};

// Email envoyé à l'employé quand sa demande est refusée
const sendLeaveRefused = async ({ email, firstName, leaveType, startDate, endDate, adminNote }) => {
  await sendMail({
    to: email,
    subject: `❌ Demande de congé refusée`,
    html: brandedEmail({
      title: `Bonjour ${escapeHtml(firstName)},`,
      bodyHtml: `<p style="margin:0 0 8px">Votre demande de congé a été <strong>refusée</strong>.</p>
        ${detailsTable([
          ['Type', escapeHtml(leaveType)],
          ['Du', formatDate(startDate)],
          ['Au', formatDate(endDate)],
          ['Motif', adminNote ? escapeHtml(adminNote) : ''],
        ])}
        <p style="margin:12px 0 0">N'hésitez pas à en parler avec votre responsable.</p>`,
      button: { label: 'Voir mes congés', url: `${FRONTEND_URL}/mes-conges` },
    }),
  });
};

// Email envoyé à l'admin quand un employé soumet une demande
const sendLeaveRequestToAdmin = async ({ adminEmail, employeeName, leaveType, startDate, endDate, workingDays, reason }) => {
  await sendMail({
    to: adminEmail,
    subject: `📋 Nouvelle demande de congé — ${employeeName}`,
    html: brandedEmail({
      title: 'Nouvelle demande de congé',
      bodyHtml: detailsTable([
        ['Salarié', escapeHtml(employeeName)],
        ['Type', escapeHtml(leaveType)],
        ['Du', formatDate(startDate)],
        ['Au', formatDate(endDate)],
        ['Durée', `${escapeHtml(workingDays)} jour(s) ouvré(s)`],
        ['Motif', reason ? escapeHtml(reason) : ''],
      ]),
      button: { label: 'Traiter la demande', url: `${FRONTEND_URL}/admin/leaves` },
    }),
  });
};

module.exports = { sendLeaveApproved, sendLeaveRefused, sendLeaveRequestToAdmin };
