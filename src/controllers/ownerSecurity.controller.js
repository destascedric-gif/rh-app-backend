// Double authentification du compte propriétaire (28 nov. 2026) : réglée
// depuis la page de pilotage (onglet Sécurité). Voir totp.service.js.
// En cas de téléphone perdu : `npm.cmd run proprietaire` (backend-propre)
// envoie un lien pour choisir un nouveau mot de passe ET coupe la double
// authentification, à réactiver ensuite.
const db = require('../config/db');
const { newSecret, verifyCode, setupInfo } = require('../services/totp.service');

const load = async (id) => (await db.query(
  'SELECT id, email, totp_secret, totp_pending_secret, totp_enabled_at, totp_last_step FROM platform_owners WHERE id = $1',
  [id]
)).rows[0];

// GET /api/owner/2fa
const getStatus = async (req, res) => {
  try {
    const o = await load(req.user.id);
    res.json({ enabled: Boolean(o?.totp_enabled_at), enabledAt: o?.totp_enabled_at ?? null });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Erreur serveur.' });
  }
};

// POST /api/owner/2fa/setup — nouvelle clé proposée (pas encore active)
const startSetup = async (req, res) => {
  try {
    const o = await load(req.user.id);
    if (!o) return res.status(404).json({ message: 'Compte introuvable.' });
    if (o.totp_enabled_at) return res.status(409).json({ message: 'La double authentification est déjà active.' });
    const { secret, stored } = newSecret();
    await db.query('UPDATE platform_owners SET totp_pending_secret = $2 WHERE id = $1', [o.id, stored]);
    res.json(await setupInfo(secret, o.email));
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Erreur serveur.' });
  }
};

// POST /api/owner/2fa/enable { code } — premier code lu dans l'application :
// prouve que le téléphone a bien enregistré la clé, puis l'active
const enable = async (req, res) => {
  try {
    const o = await load(req.user.id);
    if (!o?.totp_pending_secret) return res.status(400).json({ message: 'Recommencez : cliquez d\'abord sur « Activer ».' });
    const step = verifyCode(o.totp_pending_secret, req.body.code);
    if (step === null) return res.status(400).json({ message: 'Code incorrect. Tapez le code affiché en ce moment dans l\'application.' });
    await db.query(
      `UPDATE platform_owners
       SET totp_secret = totp_pending_secret, totp_pending_secret = NULL,
           totp_enabled_at = NOW(), totp_last_step = $2
       WHERE id = $1`,
      [o.id, step]
    );
    res.json({ enabled: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Erreur serveur.' });
  }
};

// POST /api/owner/2fa/disable { code } — coupe la double authentification
// (code demandé : quelqu'un qui aurait seulement la session ne peut pas la couper)
const disable = async (req, res) => {
  try {
    const o = await load(req.user.id);
    if (!o?.totp_enabled_at) return res.json({ enabled: false });
    const step = verifyCode(o.totp_secret, req.body.code, o.totp_last_step);
    if (step === null) return res.status(400).json({ message: 'Code incorrect. Tapez le code affiché en ce moment dans l\'application.' });
    await db.query(
      `UPDATE platform_owners
       SET totp_secret = NULL, totp_pending_secret = NULL, totp_enabled_at = NULL, totp_last_step = NULL
       WHERE id = $1`,
      [o.id]
    );
    res.json({ enabled: false });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Erreur serveur.' });
  }
};

module.exports = { getStatus, startSetup, enable, disable };
