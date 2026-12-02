-- ============================================
-- APPLICATION RH - PAIE SUR DEMANDE
-- ============================================

-- Paie sur demande (2 déc. 2026, choix de Cédric) : le module Paie (bulletins
-- indicatifs) est caché par défaut, pour qu'aucun client ne prenne ces
-- bulletins pour de vraies fiches de paie. Cédric l'active entreprise par
-- entreprise depuis le pilotage (fiche entreprise, interrupteur « Paie »),
-- après avoir prévenu lui-même le gérant que les bulletins sont indicatifs.
-- Couper la paie n'efface rien : les bulletins déjà générés restent en base
-- et réapparaissent si la paie est réactivée.
ALTER TABLE company
  ADD COLUMN IF NOT EXISTS payroll_enabled BOOLEAN NOT NULL DEFAULT FALSE;
