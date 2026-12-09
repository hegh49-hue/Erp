const express = require('express');
const { pool } = require('../db/pool');
const { asyncHandler, ApiError } = require('../middleware/asyncHandler');
const { getAccountByCode } = require('../services/inventory');
const { accountBalance } = require('../services/accounting');

const router = express.Router();

// Reps only ever see/manage their own بقالات (point 1's "قائمة عملائه"); admins see everyone's,
// optionally filtered to one rep (the tracking screen in a later phase will use this).
router.get('/', asyncHandler(async (req, res) => {
  const receivableAccount = await getAccountByCode(pool, '1100');
  const repUserId = req.user.role === 'admin' ? (req.query.repUserId || null) : req.user.id;
  const params = [receivableAccount.id];
  let whereRep = '';
  if (repUserId) { params.push(repUserId); whereRep = ` AND rep_user_id = $${params.length}`; }
  const { rows } = await pool.query(
    `SELECT * FROM subledger_entities WHERE control_account_id = $1 AND is_active${whereRep} ORDER BY name`,
    params
  );
  const withBalance = await Promise.all(rows.map(async (c) => {
    const bal = await accountBalance(pool, { accountId: receivableAccount.id, entityId: c.id });
    return { ...c, balanceDue: bal.debit - bal.credit };
  }));
  res.json(withBalance);
}));

router.post('/', asyncHandler(async (req, res) => {
  const { name, phone, address, creditLimit, vatNumber, repUserId } = req.body;
  if (!name) throw new ApiError(400, 'اسم العميل مطلوب');
  const ownerRepId = req.user.role === 'admin' ? (repUserId || null) : req.user.id;
  if (!ownerRepId) throw new ApiError(400, 'يرجى تحديد المندوب المسؤول عن هذا العميل');
  const receivableAccount = await getAccountByCode(pool, '1100');
  const { rows: countRows } = await pool.query('SELECT COUNT(*)::int AS n FROM subledger_entities WHERE control_account_id = $1', [receivableAccount.id]);
  const code = `CUST-${countRows[0].n + 1}`;
  const extra = { phone: phone || null, address: address || null, vatNumber: vatNumber || null };
  const { rows } = await pool.query(
    `INSERT INTO subledger_entities (control_account_id, code, name, rep_user_id, credit_limit, extra)
     VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
    [receivableAccount.id, code, name, ownerRepId, Number(creditLimit) || 0, JSON.stringify(extra)]
  );
  res.status(201).json(rows[0]);
}));

router.put('/:id', asyncHandler(async (req, res) => {
  const { rows: existingRows } = await pool.query('SELECT * FROM subledger_entities WHERE id = $1', [req.params.id]);
  const existing = existingRows[0];
  if (!existing) throw new ApiError(404, 'العميل غير موجود');
  if (req.user.role !== 'admin' && existing.rep_user_id !== req.user.id) throw new ApiError(403, 'لا يمكنك تعديل عميل لا يخصك');
  const { name, phone, address, creditLimit, vatNumber } = req.body;
  const extra = { ...existing.extra, phone: phone !== undefined ? phone : existing.extra?.phone, address: address !== undefined ? address : existing.extra?.address, vatNumber: vatNumber !== undefined ? vatNumber : existing.extra?.vatNumber };
  const { rows } = await pool.query(
    `UPDATE subledger_entities SET name=$1, credit_limit=$2, extra=$3 WHERE id=$4 RETURNING *`,
    [name || existing.name, creditLimit !== undefined ? Number(creditLimit) : existing.credit_limit, JSON.stringify(extra), req.params.id]
  );
  res.json(rows[0]);
}));

module.exports = router;
