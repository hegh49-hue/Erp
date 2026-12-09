const express = require('express');
const bcrypt = require('bcryptjs');
const { pool, withTransaction } = require('../db/pool');
const { asyncHandler, ApiError } = require('../middleware/asyncHandler');
const { requireRole } = require('../middleware/auth');
const { getAccountByCode, getInventoryControlAccount } = require('../services/inventory');
const { accountBalance } = require('../services/accounting');

const router = express.Router();
router.use(requireRole('admin'));

// A rep IS a user, plus their own two analytical elements (point 1): a warehouse under 1200
// for their van stock, and a cashbox under 1000 for the cash they're carrying — created
// together so a rep can never exist without both.
router.post('/', asyncHandler(async (req, res) => {
  const { email, password, fullName } = req.body;
  if (!email || !password || !fullName) throw new ApiError(400, 'البريد وكلمة المرور والاسم مطلوبة');
  if (password.length < 8) throw new ApiError(400, 'كلمة المرور يجب ألا تقل عن 8 أحرف');

  const result = await withTransaction(async (client) => {
    const invAccount = await getInventoryControlAccount(client);
    const cashAccount = await getAccountByCode(client, '1000');

    const { rows: whCountRows } = await client.query('SELECT COUNT(*)::int AS n FROM subledger_entities WHERE control_account_id = $1', [invAccount.id]);
    const { rows: whRows } = await client.query(
      `INSERT INTO subledger_entities (control_account_id, code, name) VALUES ($1,$2,$3) RETURNING *`,
      [invAccount.id, `VAN-${whCountRows[0].n + 1}`, `مخزون سيارة - ${fullName}`]
    );
    const warehouse = whRows[0];

    const { rows: cshCountRows } = await client.query('SELECT COUNT(*)::int AS n FROM subledger_entities WHERE control_account_id = $1', [cashAccount.id]);
    const { rows: cshRows } = await client.query(
      `INSERT INTO subledger_entities (control_account_id, code, name) VALUES ($1,$2,$3) RETURNING *`,
      [cashAccount.id, `REP-CASH-${cshCountRows[0].n + 1}`, `عهدة نقدية - ${fullName}`]
    );
    const cashbox = cshRows[0];

    const hash = await bcrypt.hash(password, 10);
    const { rows: userRows } = await client.query(
      `INSERT INTO users (email, password_hash, full_name, role, warehouse_entity_id, cashbox_entity_id)
       VALUES ($1,$2,$3,'rep',$4,$5) RETURNING *`,
      [email, hash, fullName, warehouse.id, cashbox.id]
    );
    return { user: userRows[0], warehouse, cashbox };
  });
  const { password_hash, ...safeUser } = result.user;
  res.status(201).json({ ...result, user: safeUser });
}));

router.get('/', asyncHandler(async (req, res) => {
  const { rows: reps } = await pool.query(`SELECT * FROM users WHERE role = 'rep' ORDER BY created_at`);
  const invAccount = await getInventoryControlAccount(pool);
  const cashAccount = await getAccountByCode(pool, '1000');
  const receivableAccount = await getAccountByCode(pool, '1100');

  const withBalances = await Promise.all(reps.map(async (r) => {
    const [stock, cash, { rows: whRows }, { rows: custRows }] = await Promise.all([
      accountBalance(pool, { accountId: invAccount.id, entityId: r.warehouse_entity_id }),
      accountBalance(pool, { accountId: cashAccount.id, entityId: r.cashbox_entity_id }),
      pool.query('SELECT name FROM subledger_entities WHERE id = $1', [r.warehouse_entity_id]),
      pool.query('SELECT COUNT(*)::int AS n FROM subledger_entities WHERE rep_user_id = $1', [r.id]),
    ]);
    // Total of what this rep's بقالات owe, across all their customer entities (1100).
    const { rows: debtRows } = await pool.query(
      `SELECT COALESCE(SUM(jl.debit - jl.credit), 0) AS total
       FROM journal_lines jl JOIN subledger_entities se ON se.id = jl.entity_id
       WHERE jl.account_id = $1 AND se.rep_user_id = $2`,
      [receivableAccount.id, r.id]
    );
    return {
      id: r.id, email: r.email, fullName: r.full_name, isActive: r.is_active, createdAt: r.created_at,
      warehouseId: r.warehouse_entity_id, warehouseName: whRows[0]?.name || null,
      stockValue: stock.debit - stock.credit,
      cashOnHand: cash.debit - cash.credit,
      customersCount: custRows[0].n,
      totalReceivables: Number(debtRows[0].total),
    };
  }));
  res.json(withBalances);
}));

module.exports = router;
