-- ============================================
-- JOURS FÉRIÉS : BOUTIQUE OUVERTE OU FERMÉE (16-17 déc. 2026)
-- ============================================
-- Un réglage par magasin et par année : open_holidays = clés des jours
-- fériés où la boutique est OUVERTE (jour_an, lundi_paques, fete_travail,
-- victoire_1945, ascension, lundi_pentecote, fete_nationale, assomption,
-- toussaint, armistice, noel). Absente de la liste : férié FERMÉ (chômé) →
--   - pas compté dans les congés payés ni les RTT,
--   - ni repos ni absence : jour payé, heures non récupérables (L3133-2/3),
--   - personne n'y est planifié par l'IA.
-- Dans la liste : férié OUVERT → jour normal : un congé ce jour-là compte,
-- un repos est un repos, les heures travaillées sont signalées au comptable.
--
-- Règle de lecture (holidays.service.js) :
--   - site_id NULL = magasin principal (comme partout, voir sites.schema.sql) ;
--   - une année sans ligne reprend la dernière année réglée avant elle
--     (« l'année suivante copie la précédente », demande de Cédric) ;
--   - un autre magasin sans ligne pour cette année ni avant suit le magasin
--     principal ; le magasin principal sans ligne : tous les fériés fermés.
CREATE TABLE IF NOT EXISTS holiday_settings (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id    UUID NOT NULL REFERENCES company(id) ON DELETE CASCADE,
  site_id       UUID REFERENCES sites(id) ON DELETE CASCADE,
  year          SMALLINT NOT NULL CHECK (year BETWEEN 2020 AND 2100),
  open_holidays TEXT[] NOT NULL DEFAULT '{}',
  updated_at    TIMESTAMP DEFAULT NOW()
);
-- Une ligne par (entreprise, magasin, année) ; NULL = magasin principal
CREATE UNIQUE INDEX IF NOT EXISTS holiday_settings_one
  ON holiday_settings (company_id, COALESCE(site_id, '00000000-0000-0000-0000-000000000000'::uuid), year);

-- Première pose : les entreprises existantes partent de leur planning (un
-- férié où quelqu'un a travaillé = ouvert), une ligne pour le magasin
-- principal à la première année concernée. Dates de 2025 et 2026 écrites en
-- dur (calculées par frenchHolidayList).
INSERT INTO holiday_settings (company_id, site_id, year, open_holidays)
SELECT s.company_id, NULL, MIN(EXTRACT(YEAR FROM h.d))::smallint,
       array_agg(DISTINCT h.key ORDER BY h.key)
FROM shifts s
JOIN (VALUES
  ('jour_an', DATE '2025-01-01'), ('jour_an', DATE '2026-01-01'),
  ('lundi_paques', DATE '2025-04-21'), ('lundi_paques', DATE '2026-04-06'),
  ('fete_travail', DATE '2025-05-01'), ('fete_travail', DATE '2026-05-01'),
  ('victoire_1945', DATE '2025-05-08'), ('victoire_1945', DATE '2026-05-08'),
  ('ascension', DATE '2025-05-29'), ('ascension', DATE '2026-05-14'),
  ('lundi_pentecote', DATE '2025-06-09'), ('lundi_pentecote', DATE '2026-05-25'),
  ('fete_nationale', DATE '2025-07-14'), ('fete_nationale', DATE '2026-07-14'),
  ('assomption', DATE '2025-08-15'), ('assomption', DATE '2026-08-15'),
  ('toussaint', DATE '2025-11-01'), ('toussaint', DATE '2026-11-01'),
  ('armistice', DATE '2025-11-11'), ('armistice', DATE '2026-11-11'),
  ('noel', DATE '2025-12-25'), ('noel', DATE '2026-12-25')
) AS h(key, d) ON h.d = s.date
WHERE COALESCE(s.type, 'travail') = 'travail'
  AND NOT EXISTS (SELECT 1 FROM holiday_settings x WHERE x.company_id = s.company_id)
GROUP BY s.company_id;
