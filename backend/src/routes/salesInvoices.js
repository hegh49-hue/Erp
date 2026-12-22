// فاتورة المبيعات — NOT a new table: this is the existing pos_invoices/pos_invoice_lines
// (doc_type='sale'), which already fully implements ZATCA Phase-1 simplified QR, the
// full-tax-invoice distinction, sequential numbering, COGS posting and customer AR linkage (see
// routes/pos.js and the comment at the top of migration 034). routes/pos.js itself stays
// admin+cashier only (till-facing — "accountants have no business in POS"), so this separate,
// admin+accountant-facing router exists purely to let an accountant generate an invoice FROM a
// sales order without touching the till: it reuses the exact same services/posCheckout.js
// transaction performCheckout() that pos.js's own `/checkout` route calls, byte-for-byte.
const express = require('express');
const { pool, withTransaction } = require('../db/pool');
const { asyncHandler, ApiError } = require('../middleware/asyncHandler');
const { requireRole } = require('../middleware/auth');
const { getAccountByCode } = require('../services/inventory');
const { performCheckout } = require('../services/posCheckout');
const { settleAdvanceDeposit } = require('../services/deposits');

const router = express.Router();
const staff = requireRole('admin', 'accountant');

// Read-only mirror of pos.js's own GET /cashiers — an accountant generating an invoice from a
// sales order still needs to attribute it to some cashbox entity (pos_invoices.cashier_id is
// NOT NULL), but routes/pos.js's own /cashiers is admin+cashier only.
router.get('/cashiers', staff, asyncHandler(async (req, res) => {
  const cashAccount = await getAccountByCode(pool, '1000');
  const { rows } = await pool.query('SELECT * FROM subledger_entities WHERE control_account_id = $1 AND is_active ORDER BY code', [cashAccount.id]);
  res.json(rows);
}));

router.get('/', staff, asyncHandler(async (req, res) => {
  const { customerId, from, to, query } = req.query;
  const params = [];
  let where = "inv.doc_type = 'sale'";
  if (customerId) { params.push(customerId); where += ` AND inv.customer_id = $${params.length}`; }
  if (from) { params.push(from); where += ` AND inv.business_date >= $${params.length}`; }
  if (to) { params.push(to); where += ` AND inv.business_date <= $${params.length}`; }
  if (query) { params.push(`%${query}%`); where += ` AND inv.number ILIKE $${params.length}`; }
  const { rows } = await pool.query(
    `SELECT inv.*, cust.name AS customer_entity_name, so.number AS source_order_number
     FROM pos_invoices inv
     LEFT JOIN subledger_entities cust ON cust.id = inv.customer_id
     LEFT JOIN sales_orders so ON so.id = inv.source_order_id
     WHERE ${where} ORDER BY inv.issued_at DESC LIMIT 500`,
    params
  );
  res.json(rows);
}));

router.get('/:id', staff, asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { rows } = await pool.query(
    `SELECT inv.*, cust.name AS customer_entity_name, cust.extra->>'vatNumber' AS customer_vat_number, so.number AS source_order_number
     FROM pos_invoices inv
     LEFT JOIN subledger_entities cust ON cust.id = inv.customer_id
     LEFT JOIN sales_orders so ON so.id = inv.source_order_id
     WHERE inv.id = $1 AND inv.doc_type = 'sale'`,
    [id]
  );
  if (!rows[0]) throw new ApiError(404, 'فاتورة غير موجودة');
  const { rows: lines } = await pool.query(
    `SELECT l.*, i.name FROM pos_invoice_lines l JOIN items i ON i.id = l.item_id WHERE l.invoice_id = $1`,
    [id]
  );
  const returnedTotal = (await pool.query(`SELECT COALESCE(SUM(total),0) AS t FROM pos_invoices WHERE original_invoice_id = $1 AND doc_type = 'credit_note'`, [id])).rows[0].t;
  const allocatedTotal = (await pool.query('SELECT COALESCE(SUM(allocated_amount),0) AS t FROM customer_receipt_allocations WHERE invoice_id = $1', [id])).rows[0].t;
  res.json({ ...rows[0], lines, remaining: Math.round((Number(rows[0].total) - Number(returnedTotal) - Number(allocatedTotal)) * 100) / 100 });
}));

/** Generates a sales invoice from an approved/partially_invoiced sales order — same
 * performCheckout() transaction the till uses, just fed from the order's own lines instead of a
 * cart. `lineQuantities: {[orderLineId]: qty}` supports partial invoicing (defaults to each
 * line's full remaining qty). */
router.post('/from-order/:orderId', staff, asyncHandler(async (req, res) => {
  const { orderId } = req.params;
  const { cashierId, payMethod, payEntityId, payMethodLabel, isFullTaxInvoice, loyaltyPointsToRedeem, lineQuantities } = req.body;
  const result = await withTransaction(async (client) => {
    const { rows: orderRows } = await client.query('SELECT * FROM sales_orders WHERE id = $1', [orderId]);
    if (!orderRows[0]) throw new ApiError(404, 'أمر البيع غير موجود');
    const order = orderRows[0];
    if (!['approved', 'partially_invoiced'].includes(order.status)) throw new ApiError(409, 'يجب اعتماد أمر البيع أولاً، أو أنه مُكتمل الفوترة');
    const { rows: orderLines } = await client.query('SELECT * FROM sales_order_lines WHERE order_id = $1', [orderId]);
    const linesToInvoice = [];
    const touchedLineIds = [];
    for (const ol of orderLines) {
      const remaining = Number(ol.qty) - Number(ol.invoiced_qty);
      if (remaining <= 0) continue;
      const requestedQty = lineQuantities && lineQuantities[ol.id] != null ? Number(lineQuantities[ol.id]) : remaining;
      if (requestedQty <= 0) continue;
      if (requestedQty > remaining + 0.0001) throw new ApiError(400, 'الكمية المطلوب فوترتها لصنف تتجاوز المتبقي في أمر البيع');
      // The order line's own already-discounted, tax-inclusive per-unit rate (line_total is
      // linear in qty since computeLine has no quantity breakpoints) — carried into the invoice
      // instead of the catalog's current price, so the agreed order price/discount survives.
      const effectiveUnitPrice = Math.round((Number(ol.line_total) / Number(ol.qty)) * 100) / 100;
      linesToInvoice.push({ itemId: ol.item_id, qty: requestedQty, unitPriceOverride: effectiveUnitPrice, taxableOverride: ol.tax_status === 'subject' });
      touchedLineIds.push({ id: ol.id, qty: requestedQty });
    }
    if (linesToInvoice.length === 0) throw new ApiError(400, 'لا توجد كميات متبقية للفوترة في هذا الأمر');

    const invoice = await performCheckout(client, req.user, {
      cashierId, warehouseId: order.warehouse_id, payMethod: payMethod || 'credit_customer', payEntityId, payMethodLabel,
      customerId: order.customer_entity_id, isFullTaxInvoice, loyaltyPointsToRedeem, items: linesToInvoice, sourceOrderId: orderId,
    });

    // If an advance deposit was taken against this sales order (common-foundations Phase 4 —
    // services/deposits.js), net it against the invoice just created: performCheckout always
    // debits the customer's AR (1100) for the FULL invoice amount when payMethod is
    // 'credit_customer', so settling here (crediting that same AR) both releases the deposit
    // liability and reverses the VAT already recognised at collection time, leaving only the
    // true remaining amount owed — see settleAdvanceDeposit's own comment for the full formula.
    // Only applies to credit-customer invoices: a cash/bank invoice never touched 1100, so there
    // is nothing here to net it against (the till/accountant is expected to collect only the
    // remaining amount directly in that case).
    let depositSettlement = null;
    if ((payMethod || 'credit_customer') === 'credit_customer') {
      depositSettlement = await settleAdvanceDeposit(client, {
        refType: 'sales_order', refId: orderId, invoiceId: invoice.id, invoiceTotal: invoice.total, createdBy: req.user.id,
      });
    }

    for (const t of touchedLineIds) {
      await client.query('UPDATE sales_order_lines SET invoiced_qty = invoiced_qty + $1 WHERE id = $2', [t.qty, t.id]);
    }
    const { rows: olRows } = await client.query('SELECT qty, invoiced_qty FROM sales_order_lines WHERE order_id = $1', [orderId]);
    const fullyInvoiced = olRows.every((r) => Number(r.invoiced_qty) >= Number(r.qty) - 0.0001);
    await client.query(`UPDATE sales_orders SET status = $1, updated_at = now() WHERE id = $2`, [fullyInvoiced ? 'invoiced' : 'partially_invoiced', orderId]);

    return { ...invoice, depositSettled: depositSettlement?.settledTotal || 0 };
  });
  res.status(201).json(result);
}));

module.exports = router;
