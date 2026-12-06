-- ─────────────────────────────────────────────
-- RÉCAP DE PAIE POUR L'EXPERT-COMPTABLE (6 déc. 2026, choix de Cédric)
-- Remplace les bulletins indicatifs : Orgaly prépare chaque mois les éléments
-- variables de paie (heures, heures sup, absences, primes, acomptes, entrées et
-- sorties) et le gérant les envoie à son comptable, qui fait les bulletins.
-- Aucune donnée existante n'est modifiée : uniquement des ajouts.
-- ─────────────────────────────────────────────

-- Expert-comptable de l'entreprise (Paramètres → Expert-comptable)
ALTER TABLE company ADD COLUMN IF NOT EXISTS accountant_firm    VARCHAR(150);
ALTER TABLE company ADD COLUMN IF NOT EXISTS accountant_email   VARCHAR(255);
ALTER TABLE company ADD COLUMN IF NOT EXISTS accountant_contact VARCHAR(150);
-- Rappel mensuel d'envoi au gérant : NULL = pas de rappel ; 'd20' / 'd25' =
-- le 20 / le 25 du mois ; 'last' = dernier jour du mois ; 'n1' / 'n5' = le 1er
-- / le 5 du mois suivant (récap du mois écoulé)
ALTER TABLE company ADD COLUMN IF NOT EXISTS recap_reminder     VARCHAR(8);
-- Mois (1er jour) du dernier rappel envoyé : jamais deux rappels pour un mois
ALTER TABLE company ADD COLUMN IF NOT EXISTS recap_reminded_for DATE;

-- Date de départ d'un salarié (dernier jour du contrat), demandée quand le
-- gérant le désactive s'il a déjà eu un créneau de travail. Effacée s'il est
-- réactivé.
ALTER TABLE users ADD COLUMN IF NOT EXISTS departure_date DATE;

-- Primes, acomptes et remarques d'un salarié pour un mois
CREATE TABLE IF NOT EXISTS payroll_items (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id  UUID NOT NULL REFERENCES company(id) ON DELETE CASCADE,
  user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  month       DATE NOT NULL,                       -- 1er jour du mois
  kind        VARCHAR(10) NOT NULL CHECK (kind IN ('prime', 'acompte', 'remarque')),
  label       VARCHAR(120),                        -- « Prime de fin d'année »
  amount      NUMERIC(10, 2),                      -- brut (prime) ou net versé (acompte)
  note        VARCHAR(300),                        -- remarque libre
  created_by  UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at  TIMESTAMP DEFAULT NOW(),
  updated_at  TIMESTAMP DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_payroll_items_month ON payroll_items(company_id, month);

-- Récaps envoyés : copie exacte de ce qui est parti (version 1, puis les
-- versions corrigées), pour la retrouver et voir ce qui a changé depuis
CREATE TABLE IF NOT EXISTS payroll_recaps (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id  UUID NOT NULL REFERENCES company(id) ON DELETE CASCADE,
  month       DATE NOT NULL,                       -- 1er jour du mois
  version     INTEGER NOT NULL,
  data        JSONB NOT NULL,                      -- le récap tel qu'envoyé
  sent_at     TIMESTAMP NOT NULL DEFAULT NOW(),
  sent_by     UUID REFERENCES users(id) ON DELETE SET NULL,
  sent_to     VARCHAR(255) NOT NULL,
  copy_to     VARCHAR(255),
  message     TEXT,
  simulated   BOOLEAN NOT NULL DEFAULT FALSE,      -- démo : rien n'est vraiment parti
  UNIQUE (company_id, month, version)
);
CREATE INDEX IF NOT EXISTS idx_payroll_recaps_month ON payroll_recaps(company_id, month);
