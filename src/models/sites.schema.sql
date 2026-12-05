-- ============================================
-- MULTI-MAGASINS (5 déc. 2026, demande de Cédric)
-- ============================================
-- Une entreprise (une raison sociale) peut avoir plusieurs magasins. Avec un
-- seul magasin, rien ne change à l'écran : les choix « magasin » n'apparaissent
-- qu'à partir du deuxième, et seulement si Cédric a activé la fonction pour
-- l'entreprise (interrupteur du pilotage, comme la Paie).
--
-- Règle de lecture : site_id NULL = MAGASIN PRINCIPAL de l'entreprise. Les
-- salariés, créneaux, règles et semaines types d'avant gardent donc NULL et
-- n'ont pas à être recopiés ; seuls les éléments des autres magasins portent
-- leur site_id.
--
-- Heures de la semaine, heures sup, congés et paie restent calculés par
-- salarié, tous magasins confondus.

-- Fonction réservée au début aux entreprises activées dans le pilotage
ALTER TABLE company
  ADD COLUMN IF NOT EXISTS multi_site_enabled BOOLEAN NOT NULL DEFAULT FALSE;

-- Les magasins. is_main : le magasin principal (un seul par entreprise).
--   open_days  : NULL pour le magasin principal (il suit company.open_days,
--                réglé comme avant) ; renseigné pour les autres magasins.
--   siret      : facultatif, imprimé sur les bulletins des salariés du magasin
--   manager_id : responsable du magasin (un salarié), facultatif
CREATE TABLE IF NOT EXISTS sites (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id  UUID NOT NULL REFERENCES company(id) ON DELETE CASCADE,
  name        VARCHAR(60)  NOT NULL,
  address     VARCHAR(255),
  siret       VARCHAR(14),
  color       VARCHAR(7),
  open_days   VARCHAR(7) CHECK (open_days ~ '^[01]{7}$'),
  is_main     BOOLEAN NOT NULL DEFAULT FALSE,
  manager_id  UUID REFERENCES users(id) ON DELETE SET NULL,
  position    SMALLINT NOT NULL DEFAULT 0,
  created_at  TIMESTAMP DEFAULT NOW(),
  updated_at  TIMESTAMP DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_sites_company ON sites(company_id);
-- Un seul magasin principal par entreprise
CREATE UNIQUE INDEX IF NOT EXISTS idx_sites_one_main ON sites(company_id) WHERE is_main;
-- Un responsable gère un seul magasin
CREATE UNIQUE INDEX IF NOT EXISTS idx_sites_one_manager ON sites(manager_id) WHERE manager_id IS NOT NULL;

-- Magasin principal du salarié (NULL = magasin principal de l'entreprise)
ALTER TABLE users
  ADD COLUMN IF NOT EXISTS site_id UUID REFERENCES sites(id);

-- Magasins où le salarié peut aussi venir en renfort
CREATE TABLE IF NOT EXISTS user_sites (
  user_id  UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  site_id  UUID NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, site_id)
);

-- Magasin où se passe le créneau (NULL = magasin principal). Toujours un
-- seul créneau par jour et par personne (contrainte de shifts inchangée).
ALTER TABLE shifts
  ADD COLUMN IF NOT EXISTS site_id UUID REFERENCES sites(id);
CREATE INDEX IF NOT EXISTS idx_shifts_site ON shifts(site_id) WHERE site_id IS NOT NULL;

-- Bulletin de paie : magasin du salarié au moment de la génération
-- { name, address, siret }, imprimé en en-tête (un bulletin ne change pas
-- si le magasin change ensuite). NULL avec un seul magasin.
ALTER TABLE payslips
  ADD COLUMN IF NOT EXISTS establishment JSONB;

-- Règles de présence et semaines types : propres à un magasin
ALTER TABLE presence_rules
  ADD COLUMN IF NOT EXISTS site_id UUID REFERENCES sites(id) ON DELETE CASCADE;
ALTER TABLE week_templates
  ADD COLUMN IF NOT EXISTS site_id UUID REFERENCES sites(id) ON DELETE CASCADE;

-- Magasin principal de chaque entreprise déjà inscrite : nommé d'après sa
-- ville (à défaut, son nom), avec son adresse et son SIRET. Les nouvelles
-- entreprises reçoivent le leur à la première lecture des magasins
-- (services/sites.service.js).
INSERT INTO sites (company_id, name, address, siret, color, is_main)
SELECT c.id,
       LEFT(COALESCE(NULLIF(TRIM(c.city), ''), c.name), 60),
       NULLIF(CONCAT_WS(', ', NULLIF(TRIM(c.address), ''),
                        NULLIF(TRIM(CONCAT_WS(' ', c.postal_code, c.city)), '')), ''),
       c.siret,
       '#0E8A8A',
       TRUE
FROM company c
WHERE NOT EXISTS (SELECT 1 FROM sites s WHERE s.company_id = c.id AND s.is_main);
