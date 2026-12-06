// Version en vigueur des documents contractuels, enregistrée avec chaque
// acceptation. À changer (même valeur côté frontend, src/legal/legalInfo.js)
// à chaque modification substantielle des CGU ou des CGV.
const CGU_VERSION = '2026-12-06'; // articles 1, 7 et 8 : récap de paie au lieu des bulletins indicatifs (6 déc. 2026)
const CGV_VERSION = '2026-12-06'; // article 9 : récap de paie au lieu des bulletins indicatifs (6 déc. 2026)

// Texte de la case « J'accepte les CGV » de la page de paiement Stripe
// (4 déc. 2026, demande de Cédric). Stripe affiche la case et refuse le
// paiement tant qu'elle n'est pas cochée (consent_collection). Le lien est en
// Markdown, comme Stripe le demande. Pas de date dans le texte : la page /cgv
// affiche sa propre date (« Version en vigueur au … », commune aux pages
// légales) ; la version acceptée (CGV_VERSION) est notée par le webhook.
// Exige l'adresse des CGV dans le tableau de bord Stripe (Paramètres →
// Informations publiques), sinon Stripe refuse d'ouvrir la page de paiement.
const cgvCheckboxText = (siteUrl) =>
  `J'accepte les [conditions générales de vente](${siteUrl}/cgv) d'Orgaly.`;

module.exports = { CGU_VERSION, CGV_VERSION, cgvCheckboxText };
