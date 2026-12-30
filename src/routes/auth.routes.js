const express      = require('express');
const router       = express.Router();
const auth         = require('../middleware/auth');
const isAdmin      = require('../middleware/isAdmin');
const { authLimiter } = require('../middleware/rateLimit');
const validate      = require('../middleware/validate');
const {
  setupAdminSchema,
  setupCompanySchema,
  loginSchema,
  loginCodeSchema,
  inviteEmployeeSchema,
  acceptInviteSchema,
  changePasswordSchema,
  forgotPasswordSchema,
  resetPasswordSchema,
} = require('../validators/auth.validators');
const ctrl         = require('../controllers/auth.controller');

// ── Inscription d'une nouvelle entreprise (pas de token requis) ──
router.post('/setup/admin',    authLimiter, validate(setupAdminSchema),   ctrl.setupAdmin);   // Étape 1 : créer l'admin
router.post('/setup/company',  auth, validate(setupCompanySchema),        ctrl.setupCompany); // Étape 2 : infos entreprise

// ── Connexion ─────────────────────────────────────────
router.post('/login', authLimiter, validate(loginSchema), ctrl.login);
// 2e étape du propriétaire si la double authentification est active
router.post('/login/code', authLimiter, validate(loginCodeSchema), ctrl.loginCode);

// Connexion prolongée à chaque ouverture d'Orgaly (30 déc. 2026)
router.post('/refresh', auth, ctrl.refresh);

// ── Compte (utilisateur connecté) ────────────────────
router.put('/change-password', auth, validate(changePasswordSchema), ctrl.changePassword);

// ── Mot de passe oublié (pas de session) ─────────────
router.post('/forgot-password', authLimiter, validate(forgotPasswordSchema), ctrl.forgotPassword);
router.post('/reset-password',  authLimiter, validate(resetPasswordSchema),  ctrl.resetPassword);

// ── Invitations (admin seulement) ────────────────────
router.post('/invite',              auth, isAdmin, validate(inviteEmployeeSchema), ctrl.inviteEmployee); // Créer + inviter un employé
router.post('/invite/:id/resend',   auth, isAdmin, ctrl.resendInvite);                                    // Renvoyer l'invitation
router.post('/accept-invite',       authLimiter, validate(acceptInviteSchema), ctrl.acceptInvite);        // Employé crée son mdp

module.exports = router;
