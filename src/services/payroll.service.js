// ─────────────────────────────────────────────
// HEURES MAJORÉES (récap de paie pour le comptable)
// Depuis le 6 déc. 2026, Orgaly ne fait plus de bulletins (ni cotisations,
// ni salaire net) : il prépare les éléments variables de paie pour
// l'expert-comptable (voir payrollRecap.service.js). Il ne reste ici que le
// décompte des heures supplémentaires et complémentaires d'une semaine.
// ─────────────────────────────────────────────

// Durée légale du travail : seuil des heures supplémentaires
const LEGAL_WEEKLY_HOURS = 35;
// Temps partiel : heures complémentaires (article L3123-29) majorées de
// +10 % dans la limite du dixième de la durée du contrat, +25 % au-delà

/**
 * Heures majorées d'une semaine, décomptées semaine par semaine comme le
 * veut le Code du travail (une semaine courte ne compense jamais une
 * semaine longue).
 * - Temps plein (contrat ≥ 35 h) : au-delà du contrat, palier 1 jusqu'au
 *   seuil (43 h par défaut), palier 2 au-delà. Les heures entre 35 h et un
 *   contrat de 39 h sont déjà comprises dans le salaire mensualisé.
 * - Temps partiel : au-delà du contrat et jusqu'à 35 h, heures
 *   complémentaires (+10 % puis +25 %) ; au-delà de 35 h, paliers des
 *   heures supplémentaires.
 */
const weeklyExtras = (hours, weeklyHours, tier2Threshold) => {
  const out = { tier1: 0, tier2: 0, complementaryLow: 0, complementaryHigh: 0 };
  if (weeklyHours >= LEGAL_WEEKLY_HOURS) {
    out.tier1 = Math.max(0, Math.min(hours, tier2Threshold) - weeklyHours);
    out.tier2 = Math.max(0, hours - Math.max(tier2Threshold, weeklyHours));
  } else {
    const complementary = Math.max(0, Math.min(hours, LEGAL_WEEKLY_HOURS) - weeklyHours);
    out.complementaryLow  = Math.min(complementary, weeklyHours / 10);
    out.complementaryHigh = complementary - out.complementaryLow;
    out.tier1 = Math.max(0, Math.min(hours, tier2Threshold) - LEGAL_WEEKLY_HOURS);
    out.tier2 = Math.max(0, hours - Math.max(tier2Threshold, LEGAL_WEEKLY_HOURS));
  }
  return out;
};

module.exports = { weeklyExtras, LEGAL_WEEKLY_HOURS };
