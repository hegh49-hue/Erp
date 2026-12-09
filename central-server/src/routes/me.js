const express = require('express');
const { pool } = require('../db/pool');
const { asyncHandler, ApiError } = require('../middleware/asyncHandler');
const { requireRole } = require('../middleware/auth');
const { getAccountByCode, getInventoryControlAccount } = require('../services/inventory');
const { accountBalance } = require('../services/accounting');

const router = express.Router();
router.use(requireRole('rep'));

// The rep app's home screen (point 1/2): my van's stock value, my cash on hand, today's
// sales — everything a rep is allowed to see about themselves without the admin-only
// GET /reps (which lists every rep).
router.get('/summary', asyncHandler(async (req, res) => {
  if (!req.user.warehouseEntityId || !req.user.cashboxEntityId) throw new ApiError(400, 'حساب المندوب غير مكتمل الإعداد');
  const invAccount = await getInventoryControlAccount(pool);
  const cashAccount = await getAccountByCode(pool, '1000');
  const [stock, cash, todayRows] = await Promise.all([
    accountBalance(pool, { accountId: invAccount.id, entityId: req.user.warehouseEntityId }),
    accountBalance(pool, { accountId: cashAccount.id, entityId: req.user.cashboxEntityId }),
    pool.query(
      `SELECT COUNT(*)::int AS n, COALESCE(SUM(total),0) AS total FROM rep_invoices
       WHERE rep_user_id = $1 AND issued_at::date = now()::date`,
      [req.user.id]
    ),
  ]);
  res.json({
    stockValue: stock.debit - stock.credit,
    cashOnHand: cash.debit - cash.credit,
    todayInvoiceCount: todayRows.rows[0].n,
    todayTotal: Number(todayRows.rows[0].total),
  });
}));

module.exports = router;
