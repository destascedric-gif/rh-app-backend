const { frDate } = require('../utils/date');

// Version en vigueur des documents contractuels, enregistrée avec chaque
// acceptation. À changer (même valeur côté frontend, src/legal/legalInfo.js)
// à chaque modification substantielle des CGU ou des CGV.
const CGU_VERSION = '2026-12-04'; // article 11 : comptes inutilisés pendant 2 ans (4 déc. 2026)
const CGV_VERSION = '2026-11-19';

// Texte de la case « J'accepte les CGV » de la page de paiement Stripe
// (4 déc. 2026, demande de Cédric). Stripe affiche la case et refuse le
// paiement tant qu'elle n'est pas cochée (consent_collection). Le lien est en
// Markdown, comme Stripe le demande. Exige l'adresse des CGV dans le tableau
// de bord Stripe (Paramètres → Informations publiques), sinon Stripe refuse
// d'ouvrir la page de paiement.
const cgvVersionLabel = () =>
  frDate(`${CGV_VERSION}T12:00:00Z`, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const cgvCheckboxText = (siteUrl) =>
  `J'accepte les [conditions générales de vente](${siteUrl}/cgv) d'Orgaly (version du ${cgvVersionLabel()}).`;

module.exports = { CGU_VERSION, CGV_VERSION, cgvCheckboxText };
