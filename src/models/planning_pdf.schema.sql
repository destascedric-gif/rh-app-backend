-- ============================================
-- APPLICATION RH - PDF DU PLANNING (2 déc. 2026)
-- ============================================

-- Accès au bouton « PDF du mois » du planning, entreprise par entreprise :
-- d'abord le compte démo et SAS LLDB (règle de Cédric : réserver l'accès
-- avant de mettre une nouvelle fonction en ligne), puis tout le monde.
-- Le serveur lit cette colonne sans planter si elle n'existe pas encore
-- (fonction simplement cachée), mais l'appliquer à la base en ligne avant
-- le push reste la règle. Ne se modifie pas depuis l'appli.
ALTER TABLE company
  ADD COLUMN IF NOT EXISTS planning_pdf_enabled BOOLEAN NOT NULL DEFAULT FALSE;
