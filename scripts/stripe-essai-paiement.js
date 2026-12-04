// Ouvre une page de paiement Stripe EN MODE TEST, réglée comme le vrai site
// (case « J'accepte les CGV », texte au-dessus du bouton, TVA, adresse), pour
// la regarder ou faire un essai avant de pousser une modification du
// paiement (leçon du 19 nov. 2026 : toujours essayer en mode test).
//
//   node scripts/stripe-essai-paiement.js            (affiche l'adresse de la page)
//   node scripts/stripe-essai-paiement.js --fermer <id cs_test_…>   (ferme la page)
//
// Refuse de tourner avec une clé live (sk_live_) : aucun vrai paiement possible.
// Ne touche à aucune base de données. Carte de test : 4242 4242 4242 4242.
require('dotenv').config();
delete process.env.DATABASE_URL; // sécurité : ce script ne doit jamais viser la base en ligne
const Stripe = require('stripe');
const { CGV_VERSION, cgvCheckboxText } = require('../src/config/legal');
const { checkoutMessage } = require('../src/services/billing.service');

const SITE = process.env.ESSAI_SITE_URL || 'https://www.myorgaly.fr';

const main = async () => {
  const key = process.env.STRIPE_SECRET_KEY || '';
  if (!key.startsWith('sk_test_')) {
    throw new Error('Il faut une clé de TEST Stripe (sk_test_…) dans le .env : ce script refuse la clé live.');
  }
  const stripe = new Stripe(key);

  const closeIndex = process.argv.indexOf('--fermer');
  if (closeIndex !== -1) {
    const id = process.argv[closeIndex + 1];
    const s = await stripe.checkout.sessions.expire(id);
    console.log(`Page ${s.id} fermée (statut : ${s.status}).`);
    return;
  }

  const price = process.env.STRIPE_PRICE_PRO_MONTHLY;
  if (!price) throw new Error('STRIPE_PRICE_PRO_MONTHLY manquant dans le .env.');

  // Exemple : 6 salariés, dont 3 offerts → 3 payants, au mois
  const session = await stripe.checkout.sessions.create({
    mode:                 'subscription',
    line_items:           [{ price, quantity: 3 }],
    locale:               'fr',
    billing_address_collection: 'required',
    tax_id_collection:    { enabled: true },
    allow_promotion_codes: true,
    consent_collection:   { terms_of_service: 'required' },
    custom_text: {
      submit: { message: checkoutMessage('base', 'month', 6) },
      terms_of_service_acceptance: { message: cgvCheckboxText(SITE) },
    },
    metadata:             { cgvVersion: CGV_VERSION, essai: 'oui' },
    success_url:          `${SITE}/abonnement?statut=succes`,
    cancel_url:           `${SITE}/abonnement?statut=annule`,
  });
  console.log(`Page de paiement de TEST : ${session.url}`);
  console.log(`Pour la fermer ensuite : node scripts/stripe-essai-paiement.js --fermer ${session.id}`);
};

main().catch((err) => {
  console.error(`Échec : ${err.message}`);
  process.exit(1);
});
