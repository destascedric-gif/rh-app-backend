-- ============================================
-- JOURS FÉRIÉS : BOUTIQUE OUVERTE OU FERMÉE (16 déc. 2026)
-- ============================================
-- open_holidays : clés des jours fériés où la boutique est OUVERTE, chaque
-- année (jour_an, lundi_paques, fete_travail, victoire_1945, ascension,
-- lundi_pentecote, fete_nationale, assomption, toussaint, armistice, noel).
-- Absent de la liste (par défaut) : férié FERMÉ (chômé) →
--   - pas compté dans les congés payés ni les RTT,
--   - ni repos ni absence : jour payé, heures non récupérables (L3133-2/3),
--   - personne n'y est planifié par l'IA.
-- Dans la liste : férié OUVERT → jour normal : un congé ce jour-là compte,
-- un repos est un repos, les heures travaillées sont signalées au comptable.
--
-- Première pose de la colonne : les entreprises existantes partent de leur
-- planning (un férié où quelqu'un a travaillé = ouvert). Dates de 2025 à
-- début 2027 écrites en dur (calculées par frenchHolidayList).
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'company' AND column_name = 'open_holidays'
  ) THEN
    ALTER TABLE company ADD COLUMN open_holidays TEXT[] NOT NULL DEFAULT '{}';

    UPDATE company c SET open_holidays = sub.keys
    FROM (
      SELECT s.company_id, array_agg(DISTINCT h.key ORDER BY h.key) AS keys
      FROM shifts s
      JOIN (VALUES
        ('jour_an', DATE '2025-01-01'), ('jour_an', DATE '2026-01-01'), ('jour_an', DATE '2027-01-01'),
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
      GROUP BY s.company_id
    ) sub
    WHERE sub.company_id = c.id;
  END IF;
END $$;
