-- ============================================
-- SUPPRESSION DES COMPTES INACTIFS (RGPD, 4 déc. 2026)
-- ============================================
-- Décision de Cédric (4 déc. 2026) : une entreprise dont personne (gérant ou
-- salarié) ne s'est servi d'Orgaly depuis 2 ans est supprimée, après un
-- e-mail au gérant 30 jours avant et un rappel 7 jours avant
-- (src/services/retention.service.js). Jamais concernées : la démo, les
-- entreprises offertes à vie (free_forever, SAS LLDB) et celles qui ont un
-- abonnement payant en cours. CNIL : 2 ans sans aucune action = durée
-- proportionnée, en prévenant avant.

-- Dernière utilisation d'Orgaly par quelqu'un de l'entreprise (mise à jour au
-- plus une fois par heure). Les entreprises déjà inscrites partent de la date
-- d'ajout de la colonne : aucune suppression possible avant 2 ans.
ALTER TABLE company ADD COLUMN IF NOT EXISTS last_active_at       TIMESTAMPTZ NOT NULL DEFAULT NOW();
-- Avertissement envoyé, rappel envoyé, date de suppression annoncée.
-- Remis à zéro dès que quelqu'un de l'entreprise se sert d'Orgaly.
ALTER TABLE company ADD COLUMN IF NOT EXISTS deletion_notice_at   TIMESTAMPTZ;
ALTER TABLE company ADD COLUMN IF NOT EXISTS deletion_reminder_at TIMESTAMPTZ;
ALTER TABLE company ADD COLUMN IF NOT EXISTS deletion_planned_at  TIMESTAMPTZ;

-- Petite fiche gardée 5 ans après la suppression (politique de
-- confidentialité : preuve de l'acceptation des CGU et CGV, « durée de
-- l'inscription, puis 5 ans »). Plus aucune donnée des salariés.
CREATE TABLE IF NOT EXISTS deleted_companies (
  id                 BIGSERIAL PRIMARY KEY,
  former_company_id  UUID NOT NULL,
  company_name       VARCHAR(255),
  admin_email        VARCHAR(255),
  cgu_accepted_at    TIMESTAMP,
  cgu_version        VARCHAR(20),
  cgv_accepted_at    TIMESTAMP,
  cgv_version        VARCHAR(20),
  last_active_at     TIMESTAMPTZ,
  reason             VARCHAR(20) NOT NULL DEFAULT 'inactif',
  deleted_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_deleted_companies_deleted ON deleted_companies(deleted_at);
