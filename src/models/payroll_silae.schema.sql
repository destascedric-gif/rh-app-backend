-- ─────────────────────────────────────────────
-- FICHIERS D'IMPORT POUR SILAE (31 déc. 2026, demande de Cédric)
-- Silae est le logiciel de paie du comptable. En plus du récap (PDF + Excel),
-- Orgaly prépare trois fichiers Excel à importer dans Silae : heures,
-- acomptes, variables de paie. À appliquer après payroll_recap.schema.sql.
-- Aucune donnée existante n'est modifiée : uniquement des ajouts.
-- ─────────────────────────────────────────────

-- Fonction réservée au début : interrupteur « Silae » de la fiche entreprise
-- du pilotage (comme les Magasins et le Pointage QR)
ALTER TABLE company ADD COLUMN IF NOT EXISTS silae_enabled BOOLEAN NOT NULL DEFAULT FALSE;

-- Matricule de paie du salarié (« EMP0001 ») : c'est avec lui que Silae
-- reconnaît le salarié. Donné par le comptable, saisi dans la fiche.
ALTER TABLE users ADD COLUMN IF NOT EXISTS payroll_number VARCHAR(20);
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_payroll_number
  ON users(company_id, upper(payroll_number)) WHERE payroll_number IS NOT NULL;

-- Primes : colonne du fichier « Variables de paie » (codes dans
-- silaeExport.service.js ; NULL = seulement dans le récap) et date (prime de
-- partage de la valeur). Tickets restaurant : un nombre.
ALTER TABLE payroll_items ADD COLUMN IF NOT EXISTS silae_code VARCHAR(20);
ALTER TABLE payroll_items ADD COLUMN IF NOT EXISTS item_date  DATE;
ALTER TABLE payroll_items ADD COLUMN IF NOT EXISTS quantity   SMALLINT;
ALTER TABLE payroll_items DROP CONSTRAINT IF EXISTS payroll_items_kind_check;
ALTER TABLE payroll_items ADD CONSTRAINT payroll_items_kind_check
  CHECK (kind IN ('prime', 'acompte', 'tickets', 'remarque'));
