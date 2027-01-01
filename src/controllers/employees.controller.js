const db = require('../config/db');
const { toLocalDateString } = require('../utils/date');
const { syncSubscriptionQuantity } = require('../services/billing.service');
const { setUserSites } = require('../services/sites.service');
const { homeSql, visibleSql, NOT_YOURS } = require('../services/siteScope.service');
const { listWeek } = require('../services/clock.service');
const { applyContract, rulesFor } = require('../services/contractRules');
const { recomputeAccruedLeave } = require('../services/leaveBalance.service');

// Multi-magasins (5 déc. 2026) : magasin principal du salarié (celui de
// l'entreprise si site_id est vide) et magasins où il peut venir en renfort
const SITE_COLUMNS = `
         COALESCE(u.site_id, (SELECT st.id FROM sites st WHERE st.company_id = u.company_id AND st.is_main)) AS site_id,
         COALESCE((SELECT array_agg(us.site_id) FROM user_sites us WHERE us.user_id = u.id), '{}') AS backup_site_ids`;

// Fiche sans aucune trace (créée par erreur, demande de Cédric du 7 déc. 2026) :
// jamais planifiée, aucun pointage, congé, prime, document ni réunion. Elle
// seule peut être supprimée pour de bon ; les autres sont « retirées de
// l'équipe » (désactivées), car leur historique doit être gardé (décompte
// des heures : 1 an, art. D3171-16 du Code du travail ; paie plus longtemps).
const noHistorySql = (u) => `(${u}.role = 'employee'
         AND NOT EXISTS (SELECT 1 FROM shifts x WHERE x.user_id = ${u}.id)
         AND NOT EXISTS (SELECT 1 FROM timesheets x WHERE x.user_id = ${u}.id)
         AND NOT EXISTS (SELECT 1 FROM clock_events x WHERE x.user_id = ${u}.id)
         AND NOT EXISTS (SELECT 1 FROM leave_requests x WHERE x.user_id = ${u}.id)
         AND NOT EXISTS (SELECT 1 FROM payroll_items x WHERE x.user_id = ${u}.id)
         AND NOT EXISTS (SELECT 1 FROM documents x WHERE x.user_id = ${u}.id)
         AND NOT EXISTS (SELECT 1 FROM meeting_participants x WHERE x.user_id = ${u}.id))`;

// GET /api/employees/timesheets/pending — tous les pointages en attente de
// validation de l'entreprise (pour le tableau de bord admin)
const getPendingTimesheets = async (req, res) => {
  const { companyId } = req.user;

  try {
    const result = await db.query(
      `SELECT t.id, t.date, t.clock_in, t.clock_out, t.break_minutes, t.total_hours, t.note,
              u.id AS employee_id, u.first_name || ' ' || u.last_name AS employee_name,
              u.job_title, u.photo_url,
              COALESCE(u.site_id, (SELECT st.id FROM sites st WHERE st.company_id = u.company_id AND st.is_main)) AS employee_site_id
       FROM timesheets t
       JOIN users u ON u.id = t.user_id
       WHERE t.company_id = $1 AND t.status = 'en_attente'
         AND ($2::uuid IS NULL OR (${homeSql('u')} = $2::uuid AND u.id <> $3))
       ORDER BY t.date DESC`,
      [companyId, req.scopeSiteId ?? null, req.user.id] // responsable : ses salariés, pas lui
    );
    res.json(result.rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Erreur serveur.' });
  }
};

// GET /api/employees/timesheets/week?from=AAAA-MM-JJ — page « Pointages »
// (refonte du 7 déc. 2026) : pointages de l'équipe sur 7 jours à partir de
// from (le lundi), avec les écarts au planning des journées scannées.
// Gérant : toute l'entreprise ; responsable : son magasin.
const getWeekTimesheets = async (req, res) => {
  const from = String(req.query.from ?? '');
  const day = new Date(`${from}T12:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== from) {
    return res.status(400).json({ message: 'Semaine invalide.' });
  }
  try {
    res.json(await listWeek({
      companyId: req.user.companyId,
      from,
      scopeSiteId: req.scopeSiteId ?? null,
      managerId: req.user.id,
    }));
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Erreur serveur.' });
  }
};

// ─────────────────────────────────────────────
// LISTE DES EMPLOYÉS
// ─────────────────────────────────────────────

// GET /api/employees
// Retourne tous les employés actifs de l'entreprise
// ?planning=1 : liste des personnes du planning, qui inclut le gérant si
// l'entreprise l'a choisi (Paramètres). Sinon, uniquement les employés
// (équipe, paie, abonnement ne comptent jamais le gérant).
const getEmployees = async (req, res) => {
  const { companyId } = req.user;
  const forPlanning = req.query.planning === '1';

  // Responsable d'un magasin (5 déc. 2026) : les personnes de son planning,
  // sans salaire, ni coordonnées, ni date d'embauche
  if (req.scopeSiteId) {
    try {
      const result = await db.query(
        `SELECT
           u.id, u.first_name, u.last_name, u.role,
           CASE WHEN u.role = 'admin' THEN COALESCE(NULLIF(u.job_title, ''), 'Gérant') ELSE u.job_title END AS job_title,
           u.contract_type, u.work_time, u.weekly_hours, u.photo_url, u.is_active, u.invite_accepted,${SITE_COLUMNS}
         FROM users u
         JOIN company c ON c.id = u.company_id
         WHERE u.company_id = $1
           AND (u.role = 'employee' OR ($2 AND u.role = 'admin' AND c.manager_in_schedule))
           AND ${visibleSql('u', '$3')}
         ORDER BY CASE WHEN $2 THEN u.schedule_order END NULLS LAST,
                  (u.role = 'admin') DESC, u.last_name, u.first_name`,
        [companyId, forPlanning, req.scopeSiteId]
      );
      return res.json(result.rows);
    } catch (err) {
      console.error(err);
      return res.status(500).json({ message: 'Erreur serveur.' });
    }
  }

  try {
    const result = await db.query(
      `SELECT
         u.id, u.first_name, u.last_name, u.email, u.phone, u.role,
         CASE WHEN u.role = 'admin' THEN COALESCE(NULLIF(u.job_title, ''), 'Gérant') ELSE u.job_title END AS job_title,
         u.department, u.contract_type, u.work_time, u.weekly_hours,
         u.hire_date, u.departure_date, u.gross_salary, u.photo_url, u.is_active, u.invite_accepted,${SITE_COLUMNS},
         ${noHistorySql('u')} AS can_delete
       FROM users u
       JOIN company c ON c.id = u.company_id
       WHERE u.company_id = $1
         AND (u.role = 'employee' OR ($2 AND u.role = 'admin' AND c.manager_in_schedule))
       ORDER BY CASE WHEN $2 THEN u.schedule_order END NULLS LAST,
                (u.role = 'admin') DESC, u.last_name, u.first_name`,
      [companyId, forPlanning]
    );
    res.json(result.rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Erreur serveur.' });
  }
};

// ─────────────────────────────────────────────
// ORDRE DES EMPLOYÉS DANS LE PLANNING (glisser-déposer)
// ─────────────────────────────────────────────

// PUT /api/employees/order — body: { order: [userId, userId, ...] } du haut
// vers le bas. On ignore silencieusement les id qui n'appartiennent pas à
// l'entreprise plutôt que de faire échouer tout le classement.
const reorderEmployees = async (req, res) => {
  const { companyId } = req.user;
  const { order } = req.body;

  const client = await db.connect();
  try {
    await client.query('BEGIN');
    for (let i = 0; i < order.length; i++) {
      await client.query(
        'UPDATE users SET schedule_order = $1 WHERE id = $2 AND company_id = $3',
        [i, order[i], companyId]
      );
    }
    await client.query('COMMIT');
    res.json({ message: 'Ordre enregistré.' });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error(err);
    res.status(500).json({ message: 'Erreur serveur.' });
  } finally {
    client.release();
  }
};

// ─────────────────────────────────────────────
// FICHE DÉTAILLÉE D'UN EMPLOYÉ
// ─────────────────────────────────────────────

// GET /api/employees/me — l'employé (ou le gérant) lit les informations
// générales de sa propre fiche, pour la page « Mon compte ». Lecture seule ;
// le salaire n'est pas renvoyé (choix du 8 nov. 2026).
const getMe = async (req, res) => {
  const { id, companyId } = req.user;

  try {
    const result = await db.query(
      `SELECT
         id, first_name, last_name, email, phone,
         job_title, department, contract_type, work_time, weekly_hours,
         hire_date, contract_end_date, birth_date
       FROM users
       WHERE id = $1 AND company_id = $2`,
      [id, companyId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ message: 'Compte introuvable.' });
    }
    res.json(result.rows[0]);
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Erreur serveur.' });
  }
};

// GET /api/employees/:id
const getEmployee = async (req, res) => {
  const { companyId } = req.user;
  const { id } = req.params;

  try {
    const result = await db.query(
      `SELECT
         u.id, u.role, u.first_name, u.last_name, u.email, u.phone,
         u.job_title, u.department, u.contract_type, u.work_time, u.weekly_hours,
         u.hire_date, u.contract_end_date, u.departure_date, u.gross_salary, u.birth_date, u.payroll_number,
         (SELECT c.silae_enabled FROM company c WHERE c.id = u.company_id) AS silae_enabled,
         u.photo_url, u.is_active, u.invite_accepted, u.created_at,${SITE_COLUMNS},
         ${noHistorySql('u')} AS can_delete
       FROM users u
       WHERE u.id = $1 AND u.company_id = $2`,
      [id, companyId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ message: 'Employé introuvable.' });
    }

    res.json(result.rows[0]);
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Erreur serveur.' });
  }
};

// ─────────────────────────────────────────────
// MISE À JOUR DE LA FICHE
// ─────────────────────────────────────────────

// PUT /api/employees/:id — le type de contrat décide des données gardées
// (contractRules.js) : passer en freelance efface les heures et le salaire
const updateEmployee = async (req, res) => {
  const { companyId } = req.user;
  const { id } = req.params;
  const {
    firstName, lastName, email, phone,
    jobTitle, department, siteId, backupSiteIds, payrollNumber,
  } = req.body;

  const client = await db.connect();
  try {
    // Vérifie que l'employé appartient bien à cette entreprise
    const check = await client.query(
      `SELECT role, contract_type, work_time, weekly_hours, hire_date, contract_end_date, gross_salary, birth_date,
              phone, job_title, department
       FROM users WHERE id = $1 AND company_id = $2`,
      [id, companyId]
    );
    const before = check.rows[0];
    if (!before) {
      return res.status(404).json({ message: 'Employé introuvable.' });
    }

    // Champ absent de la demande : on garde la valeur actuelle
    const sent = (key, column) => (req.body[key] === undefined ? before[column] : req.body[key]);
    const { error, data: next } = applyContract({
      role:            before.role,
      contractType:    sent('contractType', 'contract_type'),
      workTime:        sent('workTime', 'work_time'),
      weeklyHours:     sent('weeklyHours', 'weekly_hours'),
      hireDate:        sent('hireDate', 'hire_date'),
      contractEndDate: sent('contractEndDate', 'contract_end_date'),
      grossSalary:     sent('grossSalary', 'gross_salary'),
      birthDate:       sent('birthDate', 'birth_date'),
    });
    if (error) return res.status(400).json({ message: error });

    await client.query('BEGIN');
    // Magasin principal et renforts (multi-magasins) : refusés en bloc si un
    // magasin n'est pas à l'entreprise
    const siteError = await setUserSites({ client, companyId, userId: id, siteId, backupSiteIds });
    if (siteError) {
      await client.query('ROLLBACK');
      return res.status(400).json({ message: siteError });
    }

    const result = await client.query(
      `UPDATE users SET
         first_name        = COALESCE(NULLIF($1, ''), first_name),
         last_name         = COALESCE(NULLIF($2, ''), last_name),
         email             = COALESCE($3, email),
         phone             = $4,
         job_title         = $5,
         department        = $6,
         contract_type     = $7,
         work_time         = $8,
         weekly_hours      = $9,
         hire_date         = $10,
         contract_end_date = $11,
         gross_salary      = $12,
         birth_date        = $13,
         payroll_number    = CASE WHEN $15::boolean THEN $16 ELSE payroll_number END,
         updated_at        = NOW()
       WHERE id = $14
       RETURNING id, first_name, last_name, email, job_title`,
      // Gérant : son e-mail est son identifiant, il ne change pas par la fiche
      [firstName, lastName, before.role === 'admin' ? undefined : email,
       phone === undefined ? before.phone : phone,
       jobTitle === undefined ? before.job_title : jobTitle,
       department === undefined ? before.department : department,
       next.contractType, next.workTime, next.weeklyHours, next.hireDate, next.contractEndDate,
       next.grossSalary, next.birthDate, id,
       payrollNumber !== undefined, payrollNumber || null]
    );
    await client.query('COMMIT');

    // Congés payés acquis : à recalculer quand la date de début change, ou
    // quand on passe à un contrat qui n'en donne pas (stage, freelance)
    const hireBefore = before.hire_date ? toLocalDateString(before.hire_date) : null;
    if (hireBefore !== next.hireDate
      || rulesFor(before.contract_type).paidLeave !== rulesFor(next.contractType).paidLeave) {
      await recomputeAccruedLeave(companyId, null, id);
    }

    res.json({ message: 'Fiche mise à jour.', employee: result.rows[0] });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    if (err.code === '23505' && err.constraint === 'idx_users_payroll_number') {
      return res.status(409).json({ message: 'Ce matricule est déjà celui d\'un autre salarié.' });
    }
    console.error(err);
    res.status(500).json({ message: 'Erreur serveur.' });
  } finally {
    client.release();
  }
};

// ─────────────────────────────────────────────
// DÉSACTIVATION D'UN EMPLOYÉ (soft delete)
// ─────────────────────────────────────────────

// Date de départ (récap de paie, 6 déc. 2026, demande de Cédric) : quand le
// gérant désactive un salarié qui a déjà eu au moins un créneau de travail,
// Orgaly lui demande la date de départ (dernier jour du contrat), qui
// apparaît comme « Sortie » dans le récap envoyé au comptable. Pas de
// question pour un salarié qui n'a jamais travaillé (invitation par erreur…).
const departureInfo = async (companyId, id) => (await db.query(
  `SELECT u.hire_date,
          (SELECT max(s.date) FROM shifts s
            WHERE s.user_id = u.id AND s.type = 'travail' AND s.date <= CURRENT_DATE) AS last_work_day,
          EXISTS (SELECT 1 FROM shifts s WHERE s.user_id = u.id AND s.type = 'travail') AS has_worked,
          ${noHistorySql('u')} AS can_delete
   FROM users u WHERE u.id = $1 AND u.company_id = $2 AND u.role = 'employee'`,
  [id, companyId]
)).rows[0] ?? null;

// GET /api/employees/:id/departure
const getDepartureInfo = async (req, res) => {
  const info = await departureInfo(req.user.companyId, req.params.id);
  if (!info) return res.status(404).json({ message: 'Employé introuvable.' });
  res.json({
    hasWorked: info.has_worked,
    lastWorkDay: info.last_work_day ? toLocalDateString(info.last_work_day) : null,
    hireDate: info.hire_date ? toLocalDateString(info.hire_date) : null,
    canDelete: info.can_delete,
  });
};

// DELETE /api/employees/:id   { departureDate: 'AAAA-MM-JJ' } (s'il a travaillé)
const deactivateEmployee = async (req, res) => {
  const { companyId } = req.user;
  const { id } = req.params;
  const departureDate = req.body?.departureDate || null;

  try {
    const info = await departureInfo(companyId, id);
    if (info?.has_worked) {
      if (!departureDate || !/^\d{4}-\d{2}-\d{2}$/.test(departureDate) || Number.isNaN(new Date(`${departureDate}T12:00:00`).getTime())) {
        return res.status(400).json({ message: 'Indiquez la date de départ (dernier jour du contrat).' });
      }
      const hire = info.hire_date ? toLocalDateString(info.hire_date) : null;
      if (hire && departureDate < hire) {
        return res.status(400).json({ message: 'La date de départ est avant la date d\'embauche.' });
      }
      const today = new Date();
      const min = toLocalDateString(new Date(today.getFullYear() - 2, today.getMonth(), today.getDate()));
      const max = toLocalDateString(new Date(today.getFullYear() + 1, today.getMonth(), today.getDate()));
      if (departureDate < min || departureDate > max) {
        return res.status(400).json({ message: 'Date de départ invalide.' });
      }
    }
    await db.query(
      `UPDATE users SET is_active = FALSE, departure_date = $3, updated_at = NOW()
       WHERE id = $1 AND company_id = $2 AND role = 'employee'`, // jamais le gérant
      [id, companyId, info?.has_worked ? departureDate : null]
    );
    await syncSubscriptionQuantity(companyId);
    res.json({ message: 'Employé désactivé.' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Erreur serveur.' });
  }
};

// ─────────────────────────────────────────────
// SUPPRESSION DÉFINITIVE D'UNE FICHE VIDE (7 déc. 2026)
// ─────────────────────────────────────────────

// DELETE /api/employees/:id/permanent — seulement une fiche sans aucune trace
// (voir noHistorySql) : créée par erreur, invitation comprise. Sinon 409 :
// il faut la retirer de l'équipe (désactiver) pour garder son historique.
const deleteEmployeePermanently = async (req, res) => {
  const { companyId } = req.user;
  const { id } = req.params;

  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const found = (await client.query(
      `SELECT u.id, ${noHistorySql('u')} AS can_delete
       FROM users u WHERE u.id = $1 AND u.company_id = $2 AND u.role = 'employee'
       FOR UPDATE`,
      [id, companyId]
    )).rows[0];
    if (!found) {
      await client.query('ROLLBACK');
      return res.status(404).json({ message: 'Employé introuvable.' });
    }
    if (!found.can_delete) {
      await client.query('ROLLBACK');
      return res.status(409).json({
        message: "Cette fiche a déjà un historique (planning, pointage, congé…) : retirez-la de l'équipe au lieu de la supprimer.",
      });
    }
    await client.query('DELETE FROM users WHERE id = $1 AND company_id = $2', [id, companyId]);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error(err);
    return res.status(500).json({ message: 'Erreur serveur.' });
  } finally {
    client.release();
  }

  try {
    await syncSubscriptionQuantity(companyId);
  } catch (err) {
    console.error(err);
  }
  res.json({ message: 'Fiche supprimée.' });
};

// ─────────────────────────────────────────────
// RÉACTIVATION D'UN EMPLOYÉ
// ─────────────────────────────────────────────

// PUT /api/employees/:id/reactivate
const reactivateEmployee = async (req, res) => {
  const { companyId } = req.user;
  const { id } = req.params;

  try {
    // Pas de limite du nombre de salariés : depuis le 15 nov. 2026, Orgaly
    // affiche le prix calculé sans rien bloquer (pas encore de paiement en ligne)

    const result = await db.query(
      `UPDATE users SET is_active = TRUE, departure_date = NULL, updated_at = NOW()
       WHERE id = $1 AND company_id = $2
       RETURNING id`,
      [id, companyId]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ message: 'Employé introuvable.' });
    }
    await syncSubscriptionQuantity(companyId);
    res.json({ message: 'Employé réactivé.' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Erreur serveur.' });
  }
};

// ─────────────────────────────────────────────
// ONGLET DOCUMENTS
// ─────────────────────────────────────────────

// GET /api/employees/:id/documents
const getDocuments = async (req, res) => {
  const { companyId } = req.user;
  const { id } = req.params;

  try {
    const result = await db.query(
      `SELECT d.id, d.name, d.type, d.file_url, d.file_size, d.created_at,
              u.first_name || ' ' || u.last_name AS uploaded_by_name
       FROM documents d
       LEFT JOIN users u ON u.id = d.uploaded_by
       WHERE d.user_id = $1 AND d.company_id = $2
       ORDER BY d.created_at DESC`,
      [id, companyId]
    );
    res.json(result.rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Erreur serveur.' });
  }
};

// POST /api/employees/:id/documents
const addDocument = async (req, res) => {
  const { companyId, id: adminId } = req.user;
  const { id } = req.params;
  const { name, type, fileUrl, fileSize } = req.body;

  try {
    const check = await db.query('SELECT id FROM users WHERE id = $1 AND company_id = $2', [id, companyId]);
    if (check.rows.length === 0) {
      return res.status(404).json({ message: 'Employé introuvable.' });
    }
    const result = await db.query(
      `INSERT INTO documents (user_id, company_id, name, type, file_url, file_size, uploaded_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id, name, type, created_at`,
      [id, companyId, name, type, fileUrl, fileSize, adminId]
    );
    res.status(201).json(result.rows[0]);
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Erreur serveur.' });
  }
};

// ─────────────────────────────────────────────
// ONGLET POINTAGE
// ─────────────────────────────────────────────

// GET /api/employees/:id/timesheets?month=6&year=2025
const getTimesheets = async (req, res) => {
  const { companyId } = req.user;
  const { id } = req.params;
  const { month, year } = req.query;

  try {
    const rows = await fetchTimesheets({ userId: id, companyId, month, year });
    res.json(rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Erreur serveur.' });
  }
};

// Calcule le nombre d'heures nettes à partir d'une arrivée/départ/pause
const computeTotalHours = (clockIn, clockOut, breakMinutes) => {
  if (!clockIn || !clockOut) return null;
  const toMin = (t) => {
    const [h, m] = t.split(':').map(Number);
    return h * 60 + m;
  };
  const minutes = toMin(clockOut) - toMin(clockIn) - (parseInt(breakMinutes, 10) || 0);
  return minutes > 0 ? parseFloat((minutes / 60).toFixed(2)) : 0;
};

// source (pointage par QR code, 6 déc. 2026) : saisie, qr ou corrigé ;
// magasin du scan (nom, couleur) pour une ligne faite au QR
const fetchTimesheets = async ({ userId, companyId, month, year }) => {
  let query = `
    SELECT t.id, t.date, t.clock_in, t.clock_out, t.break_minutes, t.total_hours, t.note, t.status,
           t.source, st.name AS site_name, st.color AS site_color
    FROM timesheets t
    LEFT JOIN sites st ON st.id = t.site_id
    WHERE t.user_id = $1 AND t.company_id = $2`;
  const params = [userId, companyId];

  if (month && year) {
    query += ` AND EXTRACT(MONTH FROM t.date) = $3 AND EXTRACT(YEAR FROM t.date) = $4`;
    params.push(month, year);
  }
  query += ' ORDER BY t.date DESC';

  const result = await db.query(query, params);
  return result.rows;
};

// Crée ou met à jour (upsert) l'entrée de pointage d'un jour donné.
// status = 'validé' quand c'est l'admin qui saisit/corrige, 'en_attente'
// quand c'est l'employé lui-même (doit être validé avant de compter).
// Une ligne faite par les scans du QR code (6 déc. 2026) que le gérant
// modifie devient « corrigé » ; l'employé ne peut pas la remplacer (voir
// addMyTimesheet).
const upsertTimesheet = async ({ userId, companyId, date, clockIn, clockOut, breakMinutes, note, status }) => {
  const totalHours = computeTotalHours(clockIn, clockOut, breakMinutes);
  const result = await db.query(
    `INSERT INTO timesheets (user_id, company_id, date, clock_in, clock_out, break_minutes, total_hours, note, status)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
     ON CONFLICT (user_id, date) DO UPDATE SET
       clock_in = EXCLUDED.clock_in, clock_out = EXCLUDED.clock_out,
       break_minutes = EXCLUDED.break_minutes, total_hours = EXCLUDED.total_hours,
       note = EXCLUDED.note, status = EXCLUDED.status,
       source = CASE WHEN timesheets.source = 'saisie' THEN 'saisie' ELSE 'corrigé' END
     RETURNING id, date, clock_in, clock_out, break_minutes, total_hours, note, status, source`,
    [userId, companyId, date, clockIn || null, clockOut || null, breakMinutes || 0, totalHours, note || null, status]
  );
  return result.rows[0];
};

// Pointage par QR code (6 déc. 2026) : une ligne faite par les scans (ou
// corrigée ensuite par le gérant) ne se modifie pas par le salarié
const QR_LOCKED = 'Ce jour a été pointé avec le QR code : demandez à votre responsable de le corriger.';
const isQrLine = async ({ userId, companyId, date, timesheetId }) => (await db.query(
  `SELECT 1 FROM timesheets
   WHERE user_id = $1 AND company_id = $2 AND source <> 'saisie'
     AND (($3::date IS NOT NULL AND date = $3::date) OR ($4::uuid IS NOT NULL AND id = $4::uuid))`,
  [userId, companyId, date ?? null, timesheetId ?? null]
)).rows.length > 0;

// POST /api/employees/:id/timesheets (admin) — toujours validé d'emblée
const addTimesheet = async (req, res) => {
  const { companyId } = req.user;
  const { id } = req.params;
  const { date, clockIn, clockOut, breakMinutes, note } = req.body;

  try {
    // Le salarié doit appartenir à l'entreprise du gérant : sans ce contrôle,
    // l'enregistrement « si déjà présent, remplacer » pouvait modifier le
    // pointage d'un salarié d'une autre entreprise (audit du 28 nov. 2026)
    const check = await db.query('SELECT id FROM users WHERE id = $1 AND company_id = $2', [id, companyId]);
    if (check.rows.length === 0) {
      return res.status(404).json({ message: 'Employé introuvable.' });
    }
    const row = await upsertTimesheet({ userId: id, companyId, date, clockIn, clockOut, breakMinutes, note, status: 'validé' });
    res.status(201).json(row);
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Erreur serveur.' });
  }
};

// PUT /api/employees/:id/timesheets/:timesheetId (admin) — valide au passage
const updateTimesheet = async (req, res) => {
  const { companyId } = req.user;
  const { id, timesheetId } = req.params;
  const { clockIn, clockOut, breakMinutes, note } = req.body;
  const totalHours = computeTotalHours(clockIn, clockOut, breakMinutes);

  try {
    const result = await db.query(
      `UPDATE timesheets SET clock_in = $1, clock_out = $2, break_minutes = $3, total_hours = $4, note = $5, status = 'validé',
              source = CASE WHEN source = 'saisie' THEN 'saisie' ELSE 'corrigé' END
       WHERE id = $6 AND user_id = $7 AND company_id = $8
       RETURNING id, date, clock_in, clock_out, break_minutes, total_hours, note, status, source`,
      [clockIn || null, clockOut || null, breakMinutes || 0, totalHours, note || null, timesheetId, id, companyId]
    );
    if (!result.rows[0]) return res.status(404).json({ message: 'Pointage introuvable.' });
    res.json(result.rows[0]);
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Erreur serveur.' });
  }
};

// PATCH /api/employees/:id/timesheets/:timesheetId/status (admin) — valider/refuser une saisie employé
const reviewTimesheet = async (req, res) => {
  const { companyId } = req.user;
  const { id, timesheetId } = req.params;
  const { status } = req.body;

  // Responsable : seulement les pointages de ses salariés
  if (req.scopeSiteId) {
    const home = (await db.query(
      `SELECT 1 FROM users u WHERE u.id = $1 AND u.company_id = $2 AND ${homeSql('u')} = $3 AND u.id <> $4`,
      [id, companyId, req.scopeSiteId, req.user.id]
    )).rows.length > 0;
    if (!home) return res.status(403).json({ message: NOT_YOURS });
  }

  try {
    const result = await db.query(
      `UPDATE timesheets SET status = $1
       WHERE id = $2 AND user_id = $3 AND company_id = $4
       RETURNING id, date, clock_in, clock_out, break_minutes, total_hours, note, status`,
      [status, timesheetId, id, companyId]
    );
    if (!result.rows[0]) return res.status(404).json({ message: 'Pointage introuvable.' });
    res.json(result.rows[0]);
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Erreur serveur.' });
  }
};

// DELETE /api/employees/:id/timesheets/:timesheetId (admin)
const deleteTimesheet = async (req, res) => {
  const { companyId } = req.user;
  const { id, timesheetId } = req.params;

  try {
    const result = await db.query(
      'DELETE FROM timesheets WHERE id = $1 AND user_id = $2 AND company_id = $3 RETURNING id',
      [timesheetId, id, companyId]
    );
    if (result.rows.length === 0) return res.status(404).json({ message: 'Pointage introuvable.' });
    res.json({ message: 'Pointage supprimé.' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Erreur serveur.' });
  }
};

// ── Auto-service (l'employé gère son propre pointage) ──

// GET /api/employees/me/timesheets?month=6&year=2025
const getMyTimesheets = async (req, res) => {
  const { id: userId, companyId } = req.user;
  const { month, year } = req.query;

  try {
    const rows = await fetchTimesheets({ userId, companyId, month, year });
    res.json(rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Erreur serveur.' });
  }
};

// POST /api/employees/me/timesheets — saisie employé : toujours en attente de validation
const addMyTimesheet = async (req, res) => {
  const { id: userId, companyId } = req.user;
  const { date, clockIn, clockOut, breakMinutes, note } = req.body;

  try {
    if (await isQrLine({ userId, companyId, date })) return res.status(409).json({ message: QR_LOCKED });
    const row = await upsertTimesheet({ userId, companyId, date, clockIn, clockOut, breakMinutes, note, status: 'en_attente' });
    res.status(201).json(row);
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Erreur serveur.' });
  }
};

// Un pointage tapé à la main et déjà validé ou refusé ne se modifie plus ni ne
// se supprime par le salarié : seul le gérant ou le responsable le corrige
// (décision du 7 déc. 2026, refonte lot 5).
const DECIDED_LOCKED = 'Ce pointage a déjà été validé ou refusé : seul votre responsable peut encore le corriger.';
const notFoundOrLocked = async (res, { userId, companyId, timesheetId }) => {
  const r = await db.query(
    "SELECT status FROM timesheets WHERE id = $1 AND user_id = $2 AND company_id = $3 AND source = 'saisie'",
    [timesheetId, userId, companyId]
  );
  if (r.rows[0]) return res.status(409).json({ message: DECIDED_LOCKED });
  return res.status(404).json({ message: 'Pointage introuvable.' });
};

// PUT /api/employees/me/timesheets/:timesheetId — seulement tant qu'il est en attente
const updateMyTimesheet = async (req, res) => {
  const { id: userId, companyId } = req.user;
  const { timesheetId } = req.params;
  const { clockIn, clockOut, breakMinutes, note } = req.body;
  const totalHours = computeTotalHours(clockIn, clockOut, breakMinutes);

  try {
    if (await isQrLine({ userId, companyId, timesheetId })) return res.status(409).json({ message: QR_LOCKED });
    const result = await db.query(
      `UPDATE timesheets SET clock_in = $1, clock_out = $2, break_minutes = $3, total_hours = $4, note = $5, status = 'en_attente'
       WHERE id = $6 AND user_id = $7 AND company_id = $8 AND source = 'saisie' AND status = 'en_attente'
       RETURNING id, date, clock_in, clock_out, break_minutes, total_hours, note, status`,
      [clockIn || null, clockOut || null, breakMinutes || 0, totalHours, note || null, timesheetId, userId, companyId]
    );
    if (!result.rows[0]) return notFoundOrLocked(res, { userId, companyId, timesheetId });
    res.json(result.rows[0]);
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Erreur serveur.' });
  }
};

// DELETE /api/employees/me/timesheets/:timesheetId
const deleteMyTimesheet = async (req, res) => {
  const { id: userId, companyId } = req.user;
  const { timesheetId } = req.params;

  try {
    if (await isQrLine({ userId, companyId, timesheetId })) return res.status(409).json({ message: QR_LOCKED });
    const result = await db.query(
      "DELETE FROM timesheets WHERE id = $1 AND user_id = $2 AND company_id = $3 AND source = 'saisie' AND status = 'en_attente' RETURNING id",
      [timesheetId, userId, companyId]
    );
    if (result.rows.length === 0) return notFoundOrLocked(res, { userId, companyId, timesheetId });
    res.json({ message: 'Pointage supprimé.' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Erreur serveur.' });
  }
};

// ─────────────────────────────────────────────
// RÉCAP MENSUEL (heures, congés, paie)
// ─────────────────────────────────────────────

// GET /api/employees/:id/monthly-summary?month=6&year=2025
const getMonthlySummary = async (req, res) => {
  const { companyId } = req.user;
  const { id } = req.params;
  const { month, year } = req.query;

  if (!month || !year) {
    return res.status(400).json({ message: 'month et year sont requis.' });
  }

  try {
    // Les heures travaillées reflètent le planning (shifts), la même source
    // que la paie — pas les pointages auto-déclarés par l'employé, qui sont
    // une fonctionnalité distincte (validation d'heures réelles) et peuvent
    // rester vides même quand le mois est entièrement planifié.
    const grossResult = await db.query(
      `SELECT COALESCE(SUM(EXTRACT(EPOCH FROM (s.end_time - s.start_time)) / 3600), 0) AS gross_hours,
              COUNT(*) AS days_worked
       FROM shifts s
       WHERE s.user_id = $1 AND s.company_id = $2 AND s.type = 'travail'
         AND EXTRACT(MONTH FROM s.date) = $3 AND EXTRACT(YEAR FROM s.date) = $4`,
      [id, companyId, month, year]
    );
    const breakResult = await db.query(
      `SELECT COALESCE(SUM(EXTRACT(EPOCH FROM (sb.end_time - sb.start_time)) / 3600), 0) AS break_hours
       FROM shift_breaks sb
       JOIN shifts s ON s.id = sb.shift_id
       WHERE s.user_id = $1 AND s.company_id = $2 AND s.type = 'travail'
         AND EXTRACT(MONTH FROM s.date) = $3 AND EXTRACT(YEAR FROM s.date) = $4`,
      [id, companyId, month, year]
    );
    const totalHours = Math.max(
      0,
      parseFloat(grossResult.rows[0].gross_hours) - parseFloat(breakResult.rows[0].break_hours)
    );
    const daysWorked = parseInt(grossResult.rows[0].days_worked, 10) || 0;

    const periodStart = `${year}-${String(month).padStart(2, '0')}-01`;
    const periodEnd = toLocalDateString(new Date(year, month, 0));

    const leavesResult = await db.query(
      `SELECT leave_type, SUM(working_days) AS days
       FROM leave_requests
       WHERE user_id = $1 AND company_id = $2 AND status = 'approuvé'
         AND start_date <= $4 AND end_date >= $3
       GROUP BY leave_type`,
      [id, companyId, periodStart, periodEnd]
    );

    res.json({
      totalHours: parseFloat(totalHours.toFixed(2)),
      daysWorked,
      leaveDays: leavesResult.rows.map((r) => ({ leaveType: r.leave_type, days: parseFloat(r.days) })),
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Erreur serveur.' });
  }
};

module.exports = {
  getEmployees,
  getMe,
  reorderEmployees,
  getEmployee,
  updateEmployee,
  deactivateEmployee,
  deleteEmployeePermanently,
  getDepartureInfo,
  reactivateEmployee,
  getDocuments,
  addDocument,
  getTimesheets,
  addTimesheet,
  updateTimesheet,
  deleteTimesheet,
  reviewTimesheet,
  getMyTimesheets,
  addMyTimesheet,
  updateMyTimesheet,
  deleteMyTimesheet,
  getMonthlySummary,
  getPendingTimesheets,
  getWeekTimesheets,
};
