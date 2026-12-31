const bcrypt   = require('bcryptjs');
const jwt      = require('jsonwebtoken');
const crypto   = require('crypto');
const db       = require('../config/db');
const { sendMail, FRONTEND_URL } = require('../config/mailer');
const { CGU_VERSION } = require('../config/legal');
const { syncSubscriptionQuantity } = require('../services/billing.service');
const { DEFAULT_LEAVE_ACCRUAL } = require('../services/leaves.service');
const { forgetTodayVisits } = require('../services/visits.service');
const { touchCompany } = require('../services/retention.service');
const { escapeHtml } = require('../utils/html');
const { brandedEmail } = require('../services/emailLayout');
const { verifyCode } = require('../services/totp.service');
const { setUserSites } = require('../services/sites.service');
const { applyContract } = require('../services/contractRules');

// ─────────────────────────────────────────────
// UTILITAIRES
// ─────────────────────────────────────────────

// Durée de connexion des gérants et des salariés SANS ouvrir Orgaly (30 déc.
// 2026) : chaque ouverture la fait repartir de zéro (POST /api/auth/refresh).
// Le compte est revérifié à chaque appel (middleware/auth.js) : un salarié
// désactivé ou un mot de passe changé coupe l'accès tout de suite.
const SESSION_DURATION = '30d';

// Génère un JWT pour un utilisateur. Le propriétaire d'Orgaly (pilotage)
// garde une durée fixe, plus courte : JWT_EXPIRES_IN, 7 jours par défaut.
const generateToken = (user) => {
  return jwt.sign(
    { id: user.id, email: user.email, role: user.role, companyId: user.company_id },
    process.env.JWT_SECRET,
    { expiresIn: user.role === 'owner' ? (process.env.JWT_EXPIRES_IN || '7d') : SESSION_DURATION }
  );
};

// Envoi de l'email de réinitialisation du mot de passe
const sendResetPasswordEmail = async (email, firstName, resetToken) => {
  const resetUrl = `${FRONTEND_URL}/reinitialiser-mot-de-passe?token=${resetToken}`;

  await sendMail({
    to: email,
    subject: 'Votre nouveau mot de passe Orgaly',
    html: brandedEmail({
      title: `Bonjour ${escapeHtml(firstName)},`,
      bodyHtml: '<p style="margin:0">Vous avez demandé à changer le mot de passe de votre compte Orgaly. Cliquez sur le bouton ci-dessous pour en choisir un nouveau.</p>',
      button: { label: 'Choisir un nouveau mot de passe', url: resetUrl },
      note: 'Ce lien est valable 1 heure. Si vous n\'avez rien demandé, ignorez cet e-mail : votre mot de passe actuel reste valable.',
    }),
  });
};

// Envoi de l'email d'invitation (companyName : nom de l'entreprise qui invite)
const sendInviteEmail = async (email, firstName, inviteToken, companyName) => {
  const inviteUrl = `${FRONTEND_URL}/accept-invite?token=${inviteToken}`;
  const company = companyName ? escapeHtml(companyName) : 'Votre employeur';

  await sendMail({
    to: email,
    subject: companyName ? `${companyName} vous invite sur Orgaly` : 'Votre accès à Orgaly',
    html: brandedEmail({
      title: `Bonjour ${escapeHtml(firstName)},`,
      bodyHtml: `<p style="margin:0 0 10px">${company} utilise Orgaly pour le planning, les congés et les heures de l'équipe.</p>
        <p style="margin:0">Créez votre mot de passe pour retrouver votre planning et faire vos demandes de congé, sur votre téléphone comme sur un ordinateur.</p>`,
      button: { label: 'Créer mon mot de passe', url: inviteUrl },
      note: 'Ce lien est valable 48 heures. Si vous ne connaissez pas cette entreprise, ignorez cet e-mail.',
    }),
  });
};

// Connexion réussie du propriétaire d'Orgaly : jeton + profil
const ownerSession = async (req, owner) => {
  await db.query('UPDATE platform_owners SET last_login_at = NOW() WHERE id = $1', [owner.id]);
  forgetTodayVisits(req); // ses visites du jour ne comptent pas
  return {
    token: generateToken({ id: owner.id, email: owner.email, role: 'owner', company_id: null }),
    user: { id: owner.id, firstName: owner.name, lastName: '', email: owner.email, role: 'owner', companyId: null },
  };
};

// POST /api/auth/login/code — 2e étape de connexion du propriétaire quand la
// double authentification est active : code à 6 chiffres de l'application
const loginCode = async (req, res) => {
  const { challenge, code } = req.body;
  res.locals.actor = { role: 'owner' }; // non journalisé
  let decoded;
  try {
    decoded = jwt.verify(challenge, process.env.JWT_SECRET);
  } catch {
    return res.status(401).json({ message: 'Délai dépassé : reprenez la connexion depuis le début.' });
  }
  if (decoded.purpose !== 'owner-2fa') {
    return res.status(401).json({ message: 'Délai dépassé : reprenez la connexion depuis le début.' });
  }
  try {
    const owner = (await db.query(
      `SELECT id, email, name, totp_secret, totp_last_step FROM platform_owners
       WHERE id = $1 AND password_hash IS NOT NULL AND totp_enabled_at IS NOT NULL`,
      [decoded.id]
    )).rows[0];
    if (!owner) return res.status(401).json({ message: 'Délai dépassé : reprenez la connexion depuis le début.' });
    const step = verifyCode(owner.totp_secret, code, owner.totp_last_step);
    if (step === null) return res.status(401).json({ message: 'Code incorrect. Tapez le code affiché en ce moment dans votre application.' });
    // Un code ne sert qu'une fois (UPDATE conditionnel : pas de double usage simultané)
    const used = await db.query(
      `UPDATE platform_owners SET totp_last_step = $2
       WHERE id = $1 AND (totp_last_step IS NULL OR totp_last_step < $2) RETURNING id`,
      [owner.id, step]
    );
    if (!used.rows.length) return res.status(401).json({ message: 'Code déjà utilisé : attendez le suivant.' });
    res.json(await ownerSession(req, owner));
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Erreur serveur.' });
  }
};

const companyNameOf = async (companyId) =>
  (await db.query('SELECT name FROM company WHERE id = $1', [companyId])).rows[0]?.name || null;

// ─────────────────────────────────────────────
// ÉTAPE 1 : CRÉATION DU COMPTE ADMIN (inscription d'une nouvelle entreprise)
// ─────────────────────────────────────────────

// POST /api/auth/setup/admin
const setupAdmin = async (req, res) => {
  const { firstName, lastName, email, password, phone } = req.body;

  try {
    // Vérifie que l'email n'existe pas déjà
    const existing = await db.query('SELECT id FROM users WHERE email = $1', [email]);
    if (existing.rows.length > 0) {
      return res.status(409).json({ message: 'Cet email est déjà utilisé.' });
    }

    // Hash du mot de passe
    const passwordHash = await bcrypt.hash(password, 12);

    // Création de l'admin (sans company_id pour l'instant)
    const result = await db.query(
      `INSERT INTO users (first_name, last_name, email, password_hash, role, phone, invite_accepted,
                          cgu_accepted_at, cgu_version)
       VALUES ($1, $2, $3, $4, 'admin', $5, TRUE, NOW(), $6)
       RETURNING id, email, role`,
      [firstName, lastName, email, passwordHash, phone, CGU_VERSION]
    );

    const admin = result.rows[0];

    // On retourne un token temporaire pour continuer le setup
    const token = generateToken({ ...admin, company_id: null });

    res.status(201).json({ message: 'Compte admin créé.', token });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Erreur serveur.' });
  }
};

// ─────────────────────────────────────────────
// ÉTAPE 2 : INFORMATIONS ENTREPRISE
// ─────────────────────────────────────────────

// POST /api/auth/setup/company
const setupCompany = async (req, res) => {
  const { name, siret, address, city, postalCode, sector } = req.body;
  const adminId = req.user.id;

  // SIRET optionnel : une chaîne vide viole la contrainte UNIQUE dès qu'une
  // deuxième entreprise le laisse aussi vide (NULL, lui, n'entre jamais en
  // conflit avec un autre NULL).
  const cleanSiret = siret && siret.trim() ? siret.trim() : null;

  try {
    // Étape réservée au gérant qui vient de s'inscrire et n'a pas encore
    // d'entreprise (audit du 28 nov. 2026 : un salarié ou un gérant déjà
    // installé pouvait sinon créer une entreprise et quitter la sienne)
    const me = (await db.query('SELECT role, company_id FROM users WHERE id = $1', [adminId])).rows[0];
    if (!me || me.role !== 'admin') {
      return res.status(403).json({ message: 'Accès réservé à l\'administrateur.' });
    }
    if (me.company_id) {
      return res.status(409).json({ message: 'Votre entreprise est déjà créée.' });
    }

    // Création de l'entreprise
    const companyResult = await db.query(
      `INSERT INTO company (name, siret, address, city, postal_code, sector, leave_accrual_per_month)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id`,
      [name, cleanSiret, address, city, postalCode, sector, DEFAULT_LEAVE_ACCRUAL]
    );

    const companyId = companyResult.rows[0].id;

    // Rattachement de l'admin à l'entreprise
    await db.query(
      'UPDATE users SET company_id = $1 WHERE id = $2',
      [companyId, adminId]
    );

    // Nouveau token avec companyId
    const userResult = await db.query('SELECT * FROM users WHERE id = $1', [adminId]);
    const admin = userResult.rows[0];
    const token = generateToken(admin);

    res.status(201).json({
      message: 'Entreprise créée.',
      token,
      companyId,
      user: {
        id: admin.id,
        firstName: admin.first_name,
        lastName: admin.last_name,
        email: admin.email,
        role: admin.role,
        companyId: admin.company_id,
      },
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Erreur serveur.' });
  }
};

// ─────────────────────────────────────────────
// CONNEXION
// ─────────────────────────────────────────────

// POST /api/auth/login
const login = async (req, res) => {
  const { email, password } = req.body;

  try {
    const result = await db.query(
      'SELECT * FROM users WHERE email = $1 AND is_active = TRUE',
      [email]
    );

    const user = result.rows[0];

    // Propriétaire d'Orgaly (page de pilotage) : compte à part, sans
    // entreprise, même page de connexion que les clients
    if (!user) {
      const owner = (await db.query(
        'SELECT id, email, name, password_hash, totp_enabled_at FROM platform_owners WHERE email = $1 AND password_hash IS NOT NULL',
        [email]
      )).rows[0];
      if (owner && await bcrypt.compare(password, owner.password_hash)) {
        res.locals.actor = { role: 'owner' }; // non journalisé
        // Double authentification active : le mot de passe ne suffit pas, il
        // faut ensuite le code de l'application (POST /api/auth/login/code)
        if (owner.totp_enabled_at) {
          const challenge = jwt.sign(
            { id: owner.id, purpose: 'owner-2fa' },
            process.env.JWT_SECRET,
            { expiresIn: '5m' }
          );
          return res.json({ needCode: true, challenge });
        }
        return res.json(await ownerSession(req, owner));
      }
    }

    if (!user) {
      return res.status(401).json({ message: 'Identifiants incorrects.' });
    }

    // Journal : la tentative est rattachée au compte, réussie ou non
    res.locals.actor = { id: user.id, companyId: user.company_id, role: user.role };

    if (!user.invite_accepted) {
      return res.status(403).json({ message: 'Vous devez d\'abord accepter votre invitation.' });
    }

    const passwordMatch = await bcrypt.compare(password, user.password_hash);
    if (!passwordMatch) {
      return res.status(401).json({ message: 'Identifiants incorrects.' });
    }

    // Une personne qui a un compte n'est pas un visiteur à convaincre :
    // ses visites du jour sur les pages publiques sont retirées du compteur
    forgetTodayVisits(req);
    touchCompany(user.company_id); // dernière activité (comptes inactifs)

    const token = generateToken(user);

    res.json({
      token,
      user: {
        id: user.id,
        firstName: user.first_name,
        lastName: user.last_name,
        email: user.email,
        role: user.role,
        companyId: user.company_id,
      },
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Erreur serveur.' });
  }
};

// POST /api/auth/refresh — Orgaly rouvert par une personne connectée : nouveau
// jeton, la durée de connexion repart de zéro. Le middleware auth a déjà
// refusé les comptes désactivés et les mots de passe changés depuis.
const refresh = async (req, res) => {
  if (req.user.role === 'owner') {
    return res.status(403).json({ message: 'Non disponible pour ce compte.' });
  }
  try {
    const user = (await db.query('SELECT id, email, role, company_id FROM users WHERE id = $1', [req.user.id])).rows[0];
    if (!user) return res.status(401).json({ message: 'Token expiré ou invalide.' });
    res.json({ token: generateToken(user) });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Erreur serveur.' });
  }
};

// ─────────────────────────────────────────────
// INVITATIONS EMPLOYÉS
// ─────────────────────────────────────────────

// POST /api/auth/invite — Créer un employé et envoyer l'invitation
const inviteEmployee = async (req, res) => {
  const {
    firstName, lastName, email, jobTitle, hireDate, grossSalary, contractType, workTime, weeklyHours,
    siteId, backupSiteIds,
  } = req.body;
  const companyId = req.user.companyId;

  try {
    // Vérifie que l'email n'existe pas déjà
    const existing = await db.query('SELECT id FROM users WHERE email = $1', [email]);
    if (existing.rows.length > 0) {
      return res.status(409).json({ message: 'Cet email est déjà utilisé.' });
    }

    // Pas de limite du nombre de salariés : depuis le 15 nov. 2026, Orgaly
    // affiche le prix calculé sans rien bloquer (pas encore de paiement en ligne)

    // Génère un token d'invitation unique (valable 48h)
    const inviteToken  = crypto.randomBytes(32).toString('hex');
    const inviteExpires = new Date(Date.now() + 48 * 60 * 60 * 1000);

    // Heures hebdo par défaut = politique de l'entreprise si non précisées
    let effectiveWeeklyHours = weeklyHours;
    if (!effectiveWeeklyHours && workTime !== 'Temps partiel') {
      const companyResult = await db.query('SELECT default_weekly_hours FROM company WHERE id = $1', [companyId]);
      effectiveWeeklyHours = companyResult.rows[0]?.default_weekly_hours ?? 35;
    }
    // Le contrat décide des données gardées (contractRules.js) : ni heures ni
    // salaire pour un freelance. Site d'avant le 31 déc. 2026 : pas de contrat.
    let contract = { contractType: null, hireDate, grossSalary, workTime: workTime || null, weeklyHours: effectiveWeeklyHours };
    if (contractType) {
      const { error, data } = applyContract({ ...contract, contractType });
      if (error) return res.status(400).json({ message: error });
      contract = data;
    }

    // Crée l'employé sans mot de passe, avec son magasin (multi-magasins) :
    // rien n'est créé si le magasin n'est pas à l'entreprise
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      const created = (await client.query(
        `INSERT INTO users
           (company_id, first_name, last_name, email, role, job_title, hire_date,
            gross_salary, work_time, weekly_hours, contract_type, invite_token, invite_expires, invite_accepted)
         VALUES ($1,$2,$3,$4,'employee',$5,$6,$7,$8,$9,$10,$11,$12,FALSE)
         RETURNING id`,
        [companyId, firstName, lastName, email, jobTitle, contract.hireDate, contract.grossSalary,
         contract.workTime, contract.weeklyHours, contract.contractType, inviteToken, inviteExpires]
      )).rows[0];
      const siteError = await setUserSites({ client, companyId, userId: created.id, siteId, backupSiteIds });
      if (siteError) {
        await client.query('ROLLBACK');
        return res.status(400).json({ message: siteError });
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
    await syncSubscriptionQuantity(companyId);

    // L'employé est créé même si l'email échoue à partir d'ici — on ne bloque
    // pas la création pour un problème SMTP, mais on remonte l'info au front.
    let emailSent = true;
    try {
      await sendInviteEmail(email, firstName, inviteToken, await companyNameOf(companyId));
    } catch (mailErr) {
      console.error('Erreur envoi email invitation :', mailErr.message);
      emailSent = false;
    }

    res.status(201).json({
      message: emailSent
        ? `Invitation envoyée à ${email}.`
        : `Employé créé, mais l'email d'invitation n'a pas pu être envoyé. Vous pourrez le renvoyer depuis la fiche employé.`,
      emailSent,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Erreur lors de la création de l\'employé.' });
  }
};

// POST /api/auth/invite/:id/resend — Renvoyer l'email d'invitation à un employé en attente
const resendInvite = async (req, res) => {
  const { id } = req.params;
  const companyId = req.user.companyId;

  try {
    const result = await db.query(
      `SELECT id, first_name, email, invite_accepted
       FROM users
       WHERE id = $1 AND company_id = $2 AND role = 'employee'`,
      [id, companyId]
    );

    const employee = result.rows[0];
    if (!employee) {
      return res.status(404).json({ message: 'Employé introuvable.' });
    }
    if (employee.invite_accepted) {
      return res.status(400).json({ message: 'Cet employé a déjà activé son compte.' });
    }

    const inviteToken   = crypto.randomBytes(32).toString('hex');
    const inviteExpires = new Date(Date.now() + 48 * 60 * 60 * 1000);

    await db.query(
      `UPDATE users SET invite_token = $1, invite_expires = $2, updated_at = NOW() WHERE id = $3`,
      [inviteToken, inviteExpires, id]
    );

    let emailSent = true;
    try {
      await sendInviteEmail(employee.email, employee.first_name, inviteToken, await companyNameOf(companyId));
    } catch (mailErr) {
      console.error('Erreur renvoi email invitation :', mailErr.message);
      emailSent = false;
    }

    res.json({
      message: emailSent ? 'Invitation renvoyée.' : "L'email n'a pas pu être envoyé.",
      emailSent,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Erreur serveur.' });
  }
};

// POST /api/auth/accept-invite — L'employé définit son mot de passe
const acceptInvite = async (req, res) => {
  const { token, password } = req.body;

  try {
    const result = await db.query(
      `SELECT * FROM users
       WHERE invite_token = $1
         AND invite_expires > NOW()
         AND invite_accepted = FALSE
         AND is_active = TRUE`,
      [token]
    );

    const user = result.rows[0];

    if (!user) {
      return res.status(400).json({ message: 'Lien d\'invitation invalide ou expiré.' });
    }

    const passwordHash = await bcrypt.hash(password, 12);

    // Active le compte
    await db.query(
      `UPDATE users
       SET password_hash = $1, invite_accepted = TRUE,
           password_changed_at = date_trunc('second', NOW()),
           invite_token = NULL, invite_expires = NULL,
           cgu_accepted_at = NOW(), cgu_version = $3,
           updated_at = NOW()
       WHERE id = $2`,
      [passwordHash, user.id, CGU_VERSION]
    );

    // Connecte directement l'employé
    const jwtToken = generateToken(user);

    res.json({
      message: 'Mot de passe créé avec succès.',
      token: jwtToken,
      user: {
        id: user.id,
        firstName: user.first_name,
        lastName: user.last_name,
        email: user.email,
        role: user.role,
      },
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Erreur serveur.' });
  }
};

// ─────────────────────────────────────────────
// CHANGEMENT DE MOT DE PASSE (utilisateur connecté)
// ─────────────────────────────────────────────

// PUT /api/auth/change-password
const changePassword = async (req, res) => {
  const { id: userId } = req.user;
  const { currentPassword, newPassword } = req.body;

  try {
    const result = await db.query('SELECT id, email, role, company_id, password_hash FROM users WHERE id = $1', [userId]);
    const user = result.rows[0];
    if (!user) {
      return res.status(404).json({ message: 'Utilisateur introuvable.' });
    }

    const match = await bcrypt.compare(currentPassword, user.password_hash);
    if (!match) {
      return res.status(401).json({ message: 'Mot de passe actuel incorrect.' });
    }

    const passwordHash = await bcrypt.hash(newPassword, 12);
    await db.query(
      // Date arrondie à la seconde : les connexions ouvertes avant (autres
      // appareils) sont refusées par middleware/auth.js
      "UPDATE users SET password_hash = $1, password_changed_at = date_trunc('second', NOW()), updated_at = NOW() WHERE id = $2",
      [passwordHash, userId]
    );

    // Nouveau jeton : l'appareil qui a fait le changement reste connecté
    res.json({ message: 'Mot de passe modifié avec succès.', token: generateToken(user) });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Erreur serveur.' });
  }
};

// ─────────────────────────────────────────────
// MOT DE PASSE OUBLIÉ (réinitialisation par email)
// ─────────────────────────────────────────────

// POST /api/auth/forgot-password — Demande de réinitialisation. Ne révèle
// jamais si l'email existe ou non (même réponse dans les deux cas).
const forgotPassword = async (req, res) => {
  const { email } = req.body;

  try {
    const result = await db.query(
      `SELECT id, first_name, email FROM users WHERE email = $1 AND is_active = TRUE AND invite_accepted = TRUE`,
      [email]
    );
    const user = result.rows[0];

    if (user) {
      const resetToken   = crypto.randomBytes(32).toString('hex');
      const resetExpires = new Date(Date.now() + 60 * 60 * 1000);

      await db.query(
        `UPDATE users SET reset_token = $1, reset_expires = $2, updated_at = NOW() WHERE id = $3`,
        [resetToken, resetExpires, user.id]
      );

      try {
        await sendResetPasswordEmail(user.email, user.first_name, resetToken);
      } catch (mailErr) {
        console.error('Erreur envoi email réinitialisation :', mailErr.message);
      }
    }

    res.json({ message: 'Si un compte existe avec cet email, un lien de réinitialisation a été envoyé.' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Erreur serveur.' });
  }
};

// POST /api/auth/reset-password — Définit le nouveau mot de passe à partir du lien reçu
const resetPassword = async (req, res) => {
  const { token, password } = req.body;

  try {
    const result = await db.query(
      `SELECT * FROM users WHERE reset_token = $1 AND reset_expires > NOW() AND is_active = TRUE`,
      [token]
    );
    const user = result.rows[0];

    if (!user) {
      return res.status(400).json({ message: 'Lien de réinitialisation invalide ou expiré.' });
    }

    const passwordHash = await bcrypt.hash(password, 12);

    await db.query(
      `UPDATE users
       SET password_hash = $1, reset_token = NULL, reset_expires = NULL,
           password_changed_at = date_trunc('second', NOW()), updated_at = NOW()
       WHERE id = $2`,
      [passwordHash, user.id]
    );

    const jwtToken = generateToken(user);

    res.json({
      message: 'Mot de passe réinitialisé avec succès.',
      token: jwtToken,
      user: {
        id: user.id,
        firstName: user.first_name,
        lastName: user.last_name,
        email: user.email,
        role: user.role,
        companyId: user.company_id,
      },
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Erreur serveur.' });
  }
};

module.exports = {
  setupAdmin,
  setupCompany,
  login,
  inviteEmployee,
  resendInvite,
  acceptInvite,
  changePassword,
  forgotPassword,
  resetPassword,
  loginCode,
  refresh,
};
