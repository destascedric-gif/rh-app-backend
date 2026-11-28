-- ============================================
-- SÉCURITÉ DES COMPTES (28 nov. 2026, suite de l'audit)
-- ============================================
-- Date du dernier changement de mot de passe : toute connexion ouverte
-- AVANT cette date est refusée (les autres appareils sont déconnectés).
-- Arrondie à la seconde par le code (les jetons de connexion sont datés à
-- la seconde près).
ALTER TABLE users           ADD COLUMN IF NOT EXISTS password_changed_at TIMESTAMPTZ;
ALTER TABLE platform_owners ADD COLUMN IF NOT EXISTS password_changed_at TIMESTAMPTZ;

-- Double authentification du compte propriétaire (page de pilotage) : code
-- à 6 chiffres d'une application d'authentification (Google Authenticator,
-- Microsoft Authenticator…). Clé secrète chiffrée (src/services/totp.service.js).
-- totp_pending_secret : clé proposée, pas encore confirmée par un premier code.
-- totp_last_step : dernier code accepté (un même code ne sert qu'une fois).
ALTER TABLE platform_owners ADD COLUMN IF NOT EXISTS totp_secret         TEXT;
ALTER TABLE platform_owners ADD COLUMN IF NOT EXISTS totp_pending_secret TEXT;
ALTER TABLE platform_owners ADD COLUMN IF NOT EXISTS totp_enabled_at     TIMESTAMPTZ;
ALTER TABLE platform_owners ADD COLUMN IF NOT EXISTS totp_last_step      BIGINT;
