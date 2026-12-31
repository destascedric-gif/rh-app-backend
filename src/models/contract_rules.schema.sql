-- ─────────────────────────────────────────────
-- FICHE SALARIÉ SELON LE CONTRAT (31 déc. 2026, demande de Cédric)
-- À appliquer AVANT de mettre le serveur en ligne : la fiche lit la nouvelle
-- colonne. Règles : src/services/contractRules.js.
-- ─────────────────────────────────────────────

-- Fin du contrat (CDD, alternance) ou du stage ; vide pour un CDI, un
-- freelance, ou un remplacement sans date connue
ALTER TABLE users ADD COLUMN IF NOT EXISTS contract_end_date DATE;

-- Fiche du gérant qui figure au planning : dirigeant avec fiche de paie, ou
-- non salarié (gérant majoritaire de SARL, entreprise individuelle)
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_contract_type_check;
ALTER TABLE users ADD CONSTRAINT users_contract_type_check
  CHECK (contract_type IN ('CDI', 'CDD', 'Alternance', 'Stage', 'Freelance', 'Dirigeant', 'Non salarié'));

-- Un freelance n'a pas d'heures : Orgaly mettait 35 h à tout le monde à
-- l'invitation. Seuls ces deux champs sont vidés, seulement pour eux.
UPDATE users SET weekly_hours = NULL, work_time = NULL
 WHERE contract_type = 'Freelance' AND (weekly_hours IS NOT NULL OR work_time IS NOT NULL);
