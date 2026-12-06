-- ============================================
-- POINTAGE PAR QR CODE EN BOUTIQUE (6 déc. 2026, demande de Cédric)
-- ============================================
-- Un QR code IMPRIMÉ par magasin (affiche à coller près de la caisse). Le
-- salarié le scanne avec l'appareil photo de son téléphone : Orgaly note
-- l'heure de son arrivée, puis de son départ. Pas de GPS (Conseil d'État,
-- 15 déc. 2017, n° 403776 : la géolocalisation pour contrôler les horaires
-- est illicite quand un autre moyen existe). Un scan est validé tout seul ;
-- une saisie à la main reste « en attente » du gérant (oubli de scan).
-- Les heures de paie restent calculées à partir du PLANNING, jamais du
-- pointage : le pointage sert seulement à repérer les écarts.

-- Fonction réservée au début : interrupteur « Pointage QR » de la fiche
-- entreprise du pilotage (comme la Paie et les Magasins)
ALTER TABLE company
  ADD COLUMN IF NOT EXISTS qr_clock_enabled BOOLEAN NOT NULL DEFAULT FALSE;

-- Quand le gérant est averti (Paramètres → Pointage) : écart avec le
-- planning en minutes, et les cas qui l'intéressent :
--   late        arrivée après l'heure prévue
--   early       départ avant l'heure prévue
--   missing_out départ pas pointé (vu le lendemain)
--   unplanned   pointage un jour sans créneau de travail au planning
-- (+ early_in et late_out depuis le 6 déc. : voir clock_qr_2.schema.sql)
ALTER TABLE company
  ADD COLUMN IF NOT EXISTS clock_alert_minutes SMALLINT NOT NULL DEFAULT 15
    CHECK (clock_alert_minutes BETWEEN 1 AND 240),
  ADD COLUMN IF NOT EXISTS clock_alert_cases TEXT[] NOT NULL
    DEFAULT ARRAY['late', 'early', 'missing_out', 'unplanned'];

-- La pause se scanne-t-elle ? (choix du gérant, Paramètres → Pointage)
--   FALSE (par défaut) : 2 scans par jour (arrivée, départ) ; la pause
--                        prévue au planning est déduite du temps pointé,
--                        même si le salarié a scanné en partant en pause
--   TRUE               : le salarié scanne aussi en partant en pause et en
--                        revenant ; la vraie pause est déduite (s'il oublie,
--                        celle du planning)
-- Le planning n'est jamais modifié : la pause est seulement lue.
ALTER TABLE company
  ADD COLUMN IF NOT EXISTS clock_pause_scan BOOLEAN NOT NULL DEFAULT FALSE;

-- Code imprimé dans le QR de chaque magasin (adresse /pointer/<code>).
-- Créé à la première ouverture de Paramètres → Pointage ; « Changer le QR »
-- en tire un nouveau : l'ancienne affiche (ou sa photo) ne marche plus.
-- clock_code_at : date du code, imprimée sur l'affiche (« QR du … »).
ALTER TABLE sites
  ADD COLUMN IF NOT EXISTS clock_code VARCHAR(32),
  ADD COLUMN IF NOT EXISTS clock_code_at TIMESTAMPTZ;
CREATE UNIQUE INDEX IF NOT EXISTS idx_sites_clock_code ON sites(clock_code) WHERE clock_code IS NOT NULL;

-- Chaque scan, tel quel (la preuve) : l'heure vient du serveur, jamais du
-- téléphone. day = jour à Paris. kind alterne arrivée / départ dans la
-- journée (1er scan = arrivée, 2e = départ, 3e = retour de pause…).
CREATE TABLE IF NOT EXISTS clock_events (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id  UUID NOT NULL REFERENCES company(id) ON DELETE CASCADE,
  user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  site_id     UUID REFERENCES sites(id) ON DELETE SET NULL,
  day         DATE NOT NULL,
  at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  kind        VARCHAR(10) NOT NULL CHECK (kind IN ('arrivée', 'départ')),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_clock_events_user_day ON clock_events(user_id, day);

-- La ligne du jour (table timesheets) résume les scans : première arrivée,
-- dernier départ, pauses = temps entre un départ et le retour suivant.
--   source       saisie (tapée à la main), qr (faite par les scans),
--                corrigé (ligne des scans modifiée ensuite par le gérant)
--   site_id      magasin du scan (NULL pour une saisie à la main)
--   alerts_seen  écarts déjà vus par le gérant (bouton « Vu »)
ALTER TABLE timesheets
  ADD COLUMN IF NOT EXISTS source VARCHAR(10) NOT NULL DEFAULT 'saisie'
    CHECK (source IN ('saisie', 'qr', 'corrigé')),
  ADD COLUMN IF NOT EXISTS site_id UUID REFERENCES sites(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS alerts_seen TEXT[] NOT NULL DEFAULT '{}';
