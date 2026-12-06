-- ============================================
-- POINTAGE QR, suite (6 déc. 2026) : bouton « Mettre le planning à l'heure
-- pointée » dans les écarts du tableau de bord
-- ============================================
-- À appliquer APRÈS clock_qr.schema.sql (déjà en ligne depuis le 6 déc.).
-- Deux cas d'écart de plus (Paramètres → Pointage) :
--   early_in  arrivée en avance (décoché par défaut : beaucoup arrivent tôt
--             sans commencer à travailler)
--   late_out  départ après l'heure prévue (coché par défaut : heures en plus)
-- Les entreprises qui ont encore le réglage d'origine (les 4 cas cochés,
-- jamais modifié) reçoivent late_out ; un réglage choisi par le gérant
-- n'est pas touché. Rien n'est effacé.
ALTER TABLE company
  ALTER COLUMN clock_alert_cases SET DEFAULT ARRAY['late', 'early', 'late_out', 'missing_out', 'unplanned'];

UPDATE company
SET clock_alert_cases = ARRAY['late', 'early', 'late_out', 'missing_out', 'unplanned']
WHERE clock_alert_cases = ARRAY['late', 'early', 'missing_out', 'unplanned']::text[];
