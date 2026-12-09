const express = require('express');
const { pool } = require('../db/pool');
const { asyncHandler, ApiError } = require('../middleware/asyncHandler');
const { requireRole } = require('../middleware/auth');
const { getInventoryControlAccount, getStockBalance } = require('../services/inventory');
const { accountBalance } = require('../services/accounting');

const router = express.Router();

// Every warehouse (the factory's own, and each rep's van — created automatically by
// POST /reps) is an analytical element under 1200; this lists all of them with their
// current stock value, same convention as the desktop app's own warehouses screen.
router.get('/', asyncHandler(async (req, res) => {
  const invAccount = await getInventoryControlAccount(pool);
  const { rows } = await pool.query(
    'SELECT * FROM subledger_entities WHERE control_account_id = $1 AND is_active ORDER BY code',
    [invAccount.id]
  );
  const withBalance = await Promise.all(rows.map(async (w) => {
    const bal = await accountBalance(pool, { accountId: invAccount.id, entityId: w.id });
    return { ...w, value: bal.debit - bal.credit };
  }));
  res.json(withBalance);
}));

router.post('/', requireRole('admin'), asyncHandler(async (req, res) => {
  const { name, code } = req.body;
  if (!name) throw new ApiError(400, 'اسم المستودع مطلوب');
  const invAccount = await getInventoryControlAccount(pool);
  const { rows: countRows } = await pool.query('SELECT COUNT(*)::int AS n FROM subledger_entities WHERE control_account_id = $1', [invAccount.id]);
  const { rows } = await pool.query(
    `INSERT INTO subledger_entities (control_account_id, code, name) VALUES ($1,$2,$3) RETURNING *`,
    [invAccount.id, code || `WH-${countRows[0].n + 1}`, name]
  );
  res.status(201).json(rows[0]);
}));

// Current stock of one warehouse — the rep app's "مخزون سيارتي" screen (point 2).
router.get('/:id/stock', asyncHandler(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT sb.*, i.name, i.unit, i.sku, i.price, i.distributor_price
     FROM stock_balances sb JOIN items i ON i.id = sb.item_id
     WHERE sb.warehouse_id = $1 AND sb.qty <> 0 ORDER BY i.name`,
    [req.params.id]
  );
  res.json(rows);
}));

module.exports = router;
