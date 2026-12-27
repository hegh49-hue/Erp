// Employees module. An employee IS a subledger_entities row under the already-seeded
// '1500' (سلف وأمانات موظفين) control account — same reuse-first architecture as suppliers
// (routes/suppliers.js) — ready for a future payroll/advances module to post against it
// without any schema change, though nothing in this phase does so yet.
const express = require('express');
const { pool, withTransaction } = require('../db/pool');
const { asyncHandler, ApiError } = require('../middleware/asyncHandler');
const { requireRole } = require('../middleware/auth');
const { accountBalance, postJournalEntry } = require('../services/accounting');
const { getAccountByCode } = require('../services/inventory');
const recovery = require('../services/recovery');
const backup = require('../services/backup');

const router = express.Router();

const EMPLOYMENT_STATUSES = ['active', 'on_leave', 'suspended', 'terminated'];
const MARITAL_STATUSES = ['single', 'married', 'divorced', 'widowed'];
const DOCUMENT_TYPES = ['national_id', 'iqama', 'passport', 'work_permit', 'certificate', 'other'];

async function getEmployeeControlAccount(client) {
  const { rows } = await client.query("SELECT * FROM accounts WHERE code = '1500'");
  if (!rows[0]) throw new ApiError(500, 'حساب أساسي مفقود: 1500');
  return rows[0];
}

function validateEmployeePayload(body, { partial } = {}) {
  const { name, birthDate, hireDate } = body;
  if (!partial && !name) throw new ApiError(400, 'اسم الموظف مطلوب');
  if (birthDate && Number.isNaN(Date.parse(birthDate))) throw new ApiError(400, 'تاريخ الميلاد غير صالح');
  if (hireDate && Number.isNaN(Date.parse(hireDate))) throw new ApiError(400, 'تاريخ التعيين غير صالح');
  if (body.maritalStatus && !MARITAL_STATUSES.includes(body.maritalStatus)) throw new ApiError(400, 'الحالة الاجتماعية غير صالحة');
  if (body.employmentStatus && !EMPLOYMENT_STATUSES.includes(body.employmentStatus)) throw new ApiError(400, 'حالة الموظف غير صالحة');
}

async function assertEmployeeCodeNotDuplicate(client, { code, controlAccountId, excludeEntityId }) {
  if (!code) return;
  const { rows } = await client.query(
    'SELECT id, name FROM subledger_entities WHERE control_account_id = $1 AND code = $2',
    [controlAccountId, code]
  );
  const conflict = rows.find((r) => r.id !== excludeEntityId);
  if (conflict) throw new ApiError(409, `الرقم الوظيفي "${code}" مستخدم مسبقاً للموظف "${conflict.name}"`);
}

function buildExtra(body, existingExtra = {}) {
  return {
    nameEn: body.nameEn !== undefined ? (body.nameEn || null) : (existingExtra.nameEn ?? null),
    nationality: body.nationality !== undefined ? (body.nationality || null) : (existingExtra.nationality ?? null),
    gender: body.gender !== undefined ? (body.gender || null) : (existingExtra.gender ?? null),
    birthDate: body.birthDate !== undefined ? (body.birthDate || null) : (existingExtra.birthDate ?? null),
    maritalStatus: body.maritalStatus !== undefined ? (body.maritalStatus || null) : (existingExtra.maritalStatus ?? null),
    photo: body.photo !== undefined ? (body.photo || null) : (existingExtra.photo ?? null),
    branchEntityId: body.branchEntityId !== undefined ? (body.branchEntityId || null) : (existingExtra.branchEntityId ?? null),
    department: body.department !== undefined ? (body.department || null) : (existingExtra.department ?? null),
    jobTitle: body.jobTitle !== undefined ? (body.jobTitle || null) : (existingExtra.jobTitle ?? null),
    managerEntityId: body.managerEntityId !== undefined ? (body.managerEntityId || null) : (existingExtra.managerEntityId ?? null),
    hireDate: body.hireDate !== undefined ? (body.hireDate || null) : (existingExtra.hireDate ?? null),
    probationEndDate: body.probationEndDate !== undefined ? (body.probationEndDate || null) : (existingExtra.probationEndDate ?? null),
    employmentStatus: body.employmentStatus !== undefined ? body.employmentStatus : (existingExtra.employmentStatus ?? 'active'),
    terminationDate: body.terminationDate !== undefined ? (body.terminationDate || null) : (existingExtra.terminationDate ?? null),
    terminationReason: body.terminationReason !== undefined ? (body.terminationReason || null) : (existingExtra.terminationReason ?? null),
    mobile: body.mobile !== undefined ? (body.mobile || null) : (existingExtra.mobile ?? null),
    altMobile: body.altMobile !== undefined ? (body.altMobile || null) : (existingExtra.altMobile ?? null),
    email: body.email !== undefined ? (body.email || null) : (existingExtra.email ?? null),
    address: body.address !== undefined ? (body.address || null) : (existingExtra.address ?? null),
    emergencyContactName: body.emergencyContactName !== undefined ? (body.emergencyContactName || null) : (existingExtra.emergencyContactName ?? null),
    emergencyContactPhone: body.emergencyContactPhone !== undefined ? (body.emergencyContactPhone || null) : (existingExtra.emergencyContactPhone ?? null),
    emergencyContactRelation: body.emergencyContactRelation !== undefined ? (body.emergencyContactRelation || null) : (existingExtra.emergencyContactRelation ?? null),
    statedProfession: body.statedProfession !== undefined ? (body.statedProfession || null) : (existingExtra.statedProfession ?? null),
  };
}

// قائمة اسم+معرّف فقط لأي موظف نشط — يستخدمها الكاشير لاختيار البائع على الفاتورة (طلب E،
// مرحلة 2، services/commissions.js) دون منحه وصول requireRole('admin','accountant') الكامل
// أدناه الذي يُرجع كل أعمدة subledger_entities (قد تتضمن بيانات حساسة في extra).
router.get('/salespersons', asyncHandler(async (req, res) => {
  const account = await getEmployeeControlAccount(pool);
  const { rows } = await pool.query('SELECT id, name FROM subledger_entities WHERE control_account_id = $1 AND is_active ORDER BY name LIMIT 200', [account.id]);
  res.json(rows);
}));

router.get('/', requireRole('admin', 'accountant'), asyncHandler(async (req, res) => {
  const { query, status } = req.query;
  const account = await getEmployeeControlAccount(pool);
  const params = [account.id];
  let where = 'control_account_id = $1';
  if (status === 'active') where += ' AND is_active';
  else if (status === 'archived') where += ' AND NOT is_active';
  if (query) {
    params.push(`%${query}%`);
    where += ` AND (name ILIKE $${params.length} OR code ILIKE $${params.length})`;
  }
  const { rows } = await pool.query(`SELECT * FROM subledger_entities WHERE ${where} ORDER BY name LIMIT 200`, params);
  res.json(rows);
}));

router.get('/:id', requireRole('admin', 'accountant'), asyncHandler(async (req, res) => {
  const { id } = req.params;
  const account = await getEmployeeControlAccount(pool);
  const { rows } = await pool.query('SELECT * FROM subledger_entities WHERE id = $1 AND control_account_id = $2', [id, account.id]);
  const employee = rows[0];
  if (!employee) throw new ApiError(404, 'الموظف غير موجود');
  const { debit, credit } = await accountBalance(pool, { accountId: account.id, entityId: id });
  const { rows: documents } = await pool.query(
    'SELECT id, document_type, document_number, issue_date, expiry_date, file_name, uploaded_at FROM employee_documents WHERE employee_entity_id = $1 ORDER BY uploaded_at DESC', [id]
  );
  res.json({ ...employee, balance: debit - credit, documents });
}));

router.post('/', requireRole('admin', 'accountant'), asyncHandler(async (req, res) => {
  validateEmployeePayload(req.body);
  const { name } = req.body;
  const result = await withTransaction(async (client) => {
    const account = await getEmployeeControlAccount(client);
    let code = req.body.code;
    if (code) {
      await assertEmployeeCodeNotDuplicate(client, { code, controlAccountId: account.id });
    } else {
      const { rows: countRows } = await client.query('SELECT COUNT(*)::int AS n FROM subledger_entities WHERE control_account_id = $1', [account.id]);
      code = `EMP-${countRows[0].n + 1}`;
    }
    const extra = buildExtra(req.body);
    const { rows } = await client.query(
      `INSERT INTO subledger_entities (control_account_id, code, name, extra) VALUES ($1,$2,$3,$4) RETURNING *`,
      [account.id, code, name, extra]
    );
    await recovery.logSecurityEvent(client, { eventType: 'employee_created', userId: req.user.id, email: req.user.username, detail: `إنشاء الموظف "${name}" (${code})` });
    return rows[0];
  });
  res.status(201).json(result);
}));

router.put('/:id', requireRole('admin', 'accountant'), asyncHandler(async (req, res) => {
  const { id } = req.params;
  validateEmployeePayload(req.body, { partial: true });
  const { name } = req.body;
  const result = await withTransaction(async (client) => {
    const account = await getEmployeeControlAccount(client);
    const { rows: existing } = await client.query('SELECT * FROM subledger_entities WHERE id = $1 AND control_account_id = $2', [id, account.id]);
    if (!existing[0]) throw new ApiError(404, 'الموظف غير موجود');
    if (req.body.code !== undefined && req.body.code !== existing[0].code) {
      await assertEmployeeCodeNotDuplicate(client, { code: req.body.code, controlAccountId: account.id, excludeEntityId: id });
    }
    const code = req.body.code !== undefined ? (req.body.code || existing[0].code) : existing[0].code;
    const extra = buildExtra(req.body, existing[0].extra);
    const { rows } = await client.query('UPDATE subledger_entities SET name = $1, code = $2, extra = $3 WHERE id = $4 RETURNING *', [name || existing[0].name, code, extra, id]);
    await recovery.logSecurityEvent(client, { eventType: 'employee_updated', userId: req.user.id, email: req.user.username, detail: `تعديل بيانات الموظف "${rows[0].name}" (${rows[0].code})` });
    return rows[0];
  });
  res.json(result);
}));

router.post('/:id/archive', requireRole('admin', 'accountant'), asyncHandler(async (req, res) => {
  const { id } = req.params;
  const result = await withTransaction(async (client) => {
    const { rows } = await client.query('UPDATE subledger_entities SET is_active = 0 WHERE id = $1 RETURNING *', [id]);
    if (!rows[0]) throw new ApiError(404, 'الموظف غير موجود');
    await recovery.logSecurityEvent(client, { eventType: 'employee_archived', userId: req.user.id, email: req.user.username, detail: `إيقاف الموظف "${rows[0].name}" (${rows[0].code})` });
    return rows[0];
  });
  res.json(result);
}));

router.post('/:id/unarchive', requireRole('admin', 'accountant'), asyncHandler(async (req, res) => {
  const { id } = req.params;
  const result = await withTransaction(async (client) => {
    const { rows } = await client.query('UPDATE subledger_entities SET is_active = 1 WHERE id = $1 RETURNING *', [id]);
    if (!rows[0]) throw new ApiError(404, 'الموظف غير موجود');
    await recovery.logSecurityEvent(client, { eventType: 'employee_unarchived', userId: req.user.id, email: req.user.username, detail: `إعادة تفعيل الموظف "${rows[0].name}" (${rows[0].code})` });
    return rows[0];
  });
  res.json(result);
}));

/** Same single real deletion rule as suppliers (routes/suppliers.js): no journal line may
 * reference this entity. Nothing in this phase ever posts one against account 1500, so this
 * is a no-op safety net today — ready for if/when a payroll or advances module does. */
async function checkEmployeeDeletable(client, id) {
  const { rows: movementRows } = await client.query('SELECT entry_id FROM journal_lines WHERE entity_id = $1 LIMIT 5', [id]);
  if (movementRows.length) {
    const { rows: countRows } = await client.query('SELECT COUNT(*)::int AS n FROM journal_lines WHERE entity_id = $1', [id]);
    return { deletable: false, movementCount: countRows[0].n, exampleEntryIds: movementRows.map((r) => r.entry_id) };
  }
  return { deletable: true };
}

router.delete('/:id', requireRole('admin'), asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { rows: existing } = await pool.query('SELECT * FROM subledger_entities WHERE id = $1', [id]);
  if (!existing[0]) throw new ApiError(404, 'الموظف غير موجود');
  const check = await checkEmployeeDeletable(pool, id);
  if (!check.deletable) {
    throw new ApiError(409, `لا يمكن حذف الموظف "${existing[0].name}" نهائياً — توجد عليه ${check.movementCount} حركة محاسبية مسجّلة ` +
      `(مثال على أرقام القيود: ${check.exampleEntryIds.join('، ')}). استخدم "إيقاف" بدلاً من الحذف.`);
  }
  await withTransaction(async (client) => {
    await client.query('DELETE FROM subledger_entities WHERE id = $1', [id]);
    await recovery.logSecurityEvent(client, { eventType: 'employee_deleted', userId: req.user.id, email: req.user.username, detail: `حذف الموظف "${existing[0].name}" (${existing[0].code}) نهائياً` });
  });
  res.status(204).end();
}));

router.post('/bulk-delete', requireRole('admin'), asyncHandler(async (req, res) => {
  const { ids } = req.body;
  if (!Array.isArray(ids) || ids.length === 0) throw new ApiError(400, 'قائمة المعرّفات مطلوبة');

  let backupResult;
  try { backupResult = await backup.runAutoBackup(); } catch (err) { backupResult = { ok: false, error: err.message }; }

  const results = [];
  for (const id of ids) {
    const { rows: existing } = await pool.query('SELECT * FROM subledger_entities WHERE id = $1', [id]);
    if (!existing[0]) { results.push({ id, deleted: false, reason: 'غير موجود' }); continue; }
    const check = await checkEmployeeDeletable(pool, id);
    if (!check.deletable) {
      results.push({ id, name: existing[0].name, deleted: false, reason: `${check.movementCount} حركة محاسبية مسجّلة عليه` });
      continue;
    }
    await withTransaction(async (client) => {
      await client.query('DELETE FROM subledger_entities WHERE id = $1', [id]);
      await recovery.logSecurityEvent(client, { eventType: 'employee_deleted', userId: req.user.id, email: req.user.username, detail: `حذف الموظف "${existing[0].name}" (${existing[0].code}) نهائياً (حذف جماعي)` });
    });
    results.push({ id, name: existing[0].name, deleted: true });
  }
  res.json({ backup: backupResult, results });
}));

router.post('/:id/documents', requireRole('admin', 'accountant'), asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { documentType, documentNumber, issueDate, expiryDate, fileName, fileDataBase64 } = req.body;
  const { rows } = await pool.query(
    `INSERT INTO employee_documents (employee_entity_id, document_type, document_number, issue_date, expiry_date, file_name, file_data, uploaded_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id, document_type, document_number, issue_date, expiry_date, file_name, uploaded_at`,
    [id, DOCUMENT_TYPES.includes(documentType) ? documentType : 'other', documentNumber || null, issueDate || null, expiryDate || null, fileName || null, fileDataBase64 || null, req.user.id]
  );
  await recovery.logSecurityEvent(pool, { eventType: 'employee_document_added', userId: req.user.id, email: req.user.username, detail: `إضافة وثيقة لموظف` });
  res.status(201).json(rows[0]);
}));

router.delete('/:id/documents/:documentId', requireRole('admin', 'accountant'), asyncHandler(async (req, res) => {
  const { id, documentId } = req.params;
  await pool.query('DELETE FROM employee_documents WHERE id = $1 AND employee_entity_id = $2', [documentId, id]);
  await recovery.logSecurityEvent(pool, { eventType: 'employee_document_removed', userId: req.user.id, email: req.user.username, detail: 'حذف وثيقة موظف' });
  res.status(204).end();
}));

router.get('/documents/expiring', requireRole('admin', 'accountant'), asyncHandler(async (req, res) => {
  const withinDays = Math.max(0, Number(req.query.withinDays) || 60);
  const { rows } = await pool.query(
    `SELECT ed.id, ed.document_type, ed.document_number, ed.expiry_date, se.name AS employee_name, se.code AS employee_code
     FROM employee_documents ed JOIN subledger_entities se ON se.id = ed.employee_entity_id
     WHERE ed.expiry_date IS NOT NULL AND date(ed.expiry_date) <= date('now', '+' || $1 || ' days')
     ORDER BY ed.expiry_date`,
    [withinDays]
  );
  res.json(rows);
}));

/** "تسوية مستحقات موظف" — closes a gap that predates this phase: account 2250 (مستحقات
 * للعاملين - أجور وعمولات) has been credited by work-order direct-labor accrual since
 * common-foundations Phase 3, and will now also be credited by salon staff commissions/tips
 * (services/commissions.js, services/posCheckout.js), but nothing anywhere has ever posted a
 * debit against it — real money owed to real staff with no way to clear it in the UI. Not
 * salon-specific; lives here because 2250 is already this module's own concern (see
 * getEmployeeControlAccount's header).
 *
 * The 2250 journal lines themselves NEVER carry entityId: postJournalEntry rejects an entityId
 * whose own control_account_id doesn't match the line's account (confirmed by reading
 * services/accounting.js), and employee entities already belong to 1500 — exactly why 2250 was
 * given has_subledger=false in the first place (migration 037's header). So the per-employee
 * balance is computed the same way migration 037's own work_order_labor side table already
 * does it — summing plain side tables keyed by employee_entity_id, entirely outside the GL's
 * own entity-scoping: work_order_labor (wage accrual) + staff_payable_accruals (commission/tip
 * accrual) minus employee_payouts (this screen's own payment log). */
async function employeeWagesPayableBalance(client, employeeEntityId) {
  const { rows: [{ accrued_labor }] } = await client.query(
    `SELECT COALESCE(SUM(amount),0) AS accrued_labor FROM work_order_labor WHERE employee_entity_id = $1`, [employeeEntityId]
  );
  const { rows: [{ accrued_other }] } = await client.query(
    `SELECT COALESCE(SUM(amount),0) AS accrued_other FROM staff_payable_accruals WHERE employee_entity_id = $1`, [employeeEntityId]
  );
  const { rows: [{ paid_out }] } = await client.query(
    `SELECT COALESCE(SUM(amount),0) AS paid_out FROM employee_payouts WHERE employee_entity_id = $1`, [employeeEntityId]
  );
  return Math.round((Number(accrued_labor) + Number(accrued_other) - Number(paid_out)) * 100) / 100;
}

router.get('/:id/wages-payable', requireRole('admin', 'accountant'), asyncHandler(async (req, res) => {
  const { id } = req.params;
  const account = await getEmployeeControlAccount(pool);
  const { rows } = await pool.query('SELECT * FROM subledger_entities WHERE id = $1 AND control_account_id = $2', [id, account.id]);
  if (!rows[0]) throw new ApiError(404, 'الموظف غير موجود');
  res.json({ employeeId: id, balance: await employeeWagesPayableBalance(pool, id) });
}));

router.post('/:id/payouts', requireRole('admin', 'accountant'), asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { amount, paymentAccountCode, entryDate, note, cashierId } = req.body;
  const amt = Number(amount);
  if (!amt || amt <= 0) throw new ApiError(400, 'مبلغ السداد مطلوب ويجب أن يكون أكبر من صفر');
  if (!['1010', '1000'].includes(paymentAccountCode)) throw new ApiError(400, 'صرف مستحقات الموظفين متاح عبر حساب البنك (1010) أو النقدية (1000) فقط');
  if (paymentAccountCode === '1000' && !cashierId) throw new ApiError(400, 'يرجى تحديد الصندوق/الكاشير الذي خرج منه الصرف');
  if (!entryDate) throw new ApiError(400, 'تاريخ الصرف مطلوب');

  const result = await withTransaction(async (client) => {
    const account = await getEmployeeControlAccount(client);
    const { rows: empRows } = await client.query('SELECT * FROM subledger_entities WHERE id = $1 AND control_account_id = $2', [id, account.id]);
    if (!empRows[0]) throw new ApiError(404, 'الموظف غير موجود');

    const balance = await employeeWagesPayableBalance(client, id);
    if (amt > balance + 0.01) throw new ApiError(400, `المبلغ المطلوب صرفه (${amt}) أكبر من رصيد مستحقات الموظف (${balance.toFixed(2)})`);

    const wagesAccount = await getAccountByCode(client, '2250');
    const { rows: payAccountRows } = await client.query('SELECT * FROM accounts WHERE code = $1', [paymentAccountCode]);
    const payAccount = payAccountRows[0];
    const entry = await postJournalEntry(client, {
      entryDate,
      description: note || `صرف مستحقات إلى الموظف ${empRows[0].name}`,
      sourceType: 'employee_payout',
      sourceId: id,
      createdBy: req.user.id,
      lines: [
        { accountId: wagesAccount.id, debit: amt, credit: 0 },
        { accountId: payAccount.id, debit: 0, credit: amt, entityId: paymentAccountCode === '1000' ? cashierId : null },
      ],
    });

    const { rows: payoutRows } = await client.query(
      `INSERT INTO employee_payouts (employee_entity_id, amount, pay_account_id, cashier_id, note, journal_entry_id, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [id, amt, payAccount.id, paymentAccountCode === '1000' ? cashierId : null, note || null, entry.id, req.user.id]
    );
    await recovery.logSecurityEvent(client, { eventType: 'employee_payout_recorded', userId: req.user.id, email: req.user.username, detail: `صرف ${amt} إلى الموظف "${empRows[0].name}" (قيد #${entry.id})` });
    return payoutRows[0];
  });
  res.status(201).json(result);
}));

router.get('/:id/payouts', requireRole('admin', 'accountant'), asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { rows } = await pool.query(
    `SELECT ep.*, a.code AS pay_account_code, a.name AS pay_account_name
     FROM employee_payouts ep LEFT JOIN accounts a ON a.id = ep.pay_account_id
     WHERE ep.employee_entity_id = $1 ORDER BY ep.created_at DESC`,
    [id]
  );
  res.json(rows);
}));

module.exports = router;
