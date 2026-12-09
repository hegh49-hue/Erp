const express = require('express');
const { pool, withTransaction } = require('../db/pool');
const { asyncHandler, ApiError } = require('../middleware/asyncHandler');
const { requireRole } = require('../middleware/auth');
const { getAccountByCode } = require('../services/inventory');
const { postJournalEntry } = require('../services/accounting');

const router = express.Router();

async function nextNumber(client) {
  const { rows } = await client.query(`UPDATE seq_counters SET value = value + 1 WHERE name = 'rep_receipt_seq' RETURNING value AS n`);
  return `RC-${String(rows[0].n).padStart(6, '0')}`;
}

router.get('/', requireRole('admin', 'rep'), asyncHandler(async (req, res) => {
  const repUserId = req.user.role === 'rep' ? req.user.id : (req.query.repUserId || null);
  const params = [];
  let where = '';
  if (repUserId) { params.push(repUserId); where = 'WHERE r.rep_user_id = $1'; }
  const { rows } = await pool.query(
    `SELECT r.*, c.name AS customer_name FROM rep_receipts r JOIN subledger_entities c ON c.id = r.customer_id
     ${where} ORDER BY r.received_at DESC LIMIT 200`,
    params
  );
  res.json(rows);
}));

// سند قبض (point 4): collects cash (into the rep's own cashbox) or records a bank transfer
// (straight to the company's bank, bypassing the rep entirely), against a بقالة's account —
// optionally applied to specific invoices, with any remainder left as a general credit.
router.post('/', requireRole('rep'), asyncHandler(async (req, res) => {
  const { customerId, amount, method, applications } = req.body;
  if (!customerId) throw new ApiError(400, 'يرجى اختيار العميل');
  const amt = Number(amount);
  if (!(amt > 0)) throw new ApiError(400, 'قيمة السند يجب أن تكون أكبر من صفر');
  if (!['cash', 'transfer'].includes(method)) throw new ApiError(400, 'طريقة تحصيل غير صالحة');
  const apps = Array.isArray(applications) ? applications : [];
  const appliedTotal = apps.reduce((s, a) => s + (Number(a.amount) || 0), 0);
  if (appliedTotal > amt + 0.01) throw new ApiError(400, 'مجموع المبالغ المخصصة للفواتير يتجاوز قيمة السند');

  const result = await withTransaction(async (client) => {
    const { rows: custRows } = await client.query('SELECT * FROM subledger_entities WHERE id = $1', [customerId]);
    const customer = custRows[0];
    if (!customer) throw new ApiError(400, 'عميل غير موجود');
    if (customer.rep_user_id !== req.user.id) throw new ApiError(403, 'هذا العميل ليس ضمن قائمة عملائك');

    const receivableAccount = await getAccountByCode(client, '1100');
    const debitAccount = method === 'cash' ? await getAccountByCode(client, '1000') : await getAccountByCode(client, '1010');
    const debitEntity = method === 'cash' ? req.user.cashboxEntityId : null;

    const number = await nextNumber(client);
    const entryDate = new Date().toISOString().slice(0, 10);
    const entry = await postJournalEntry(client, {
      entryDate, description: `سند قبض ${number} - ${customer.name}`, reference: number,
      sourceType: 'rep_receipt', createdBy: req.user.id,
      lines: [
        { accountId: debitAccount.id, debit: amt, credit: 0, entityId: debitEntity },
        { accountId: receivableAccount.id, debit: 0, credit: amt, entityId: customerId },
      ],
    });

    const { rows: recRows } = await client.query(
      `INSERT INTO rep_receipts (number, rep_user_id, customer_id, amount, method, journal_entry_id, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [number, req.user.id, customerId, amt, method, entry.id, req.user.id]
    );
    const receipt = recRows[0];
    for (const app of apps) {
      const appAmt = Number(app.amount) || 0;
      if (appAmt <= 0) continue;
      const { rows: invRows } = await client.query('SELECT * FROM rep_invoices WHERE id = $1 AND customer_id = $2', [app.invoiceId, customerId]);
      if (!invRows[0]) throw new ApiError(400, 'فاتورة غير صالحة ضمن تخصيص السند');
      await client.query(
        `INSERT INTO rep_receipt_applications (receipt_id, invoice_id, amount) VALUES ($1,$2,$3)`,
        [receipt.id, app.invoiceId, appAmt]
      );
    }
    return receipt;
  });
  res.status(201).json(result);
}));

module.exports = router;
