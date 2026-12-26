// فاتورة مردود المبيعات — NOT a new table either: the existing pos_invoices doc_type='credit_note'
// (routes/pos.js's `/invoices/:id/return`), reused the same way salesInvoices.js reuses the sale
// side. This admin+accountant router exists so processing a return doesn't require till/cashier
// access, and exposes the remaining-returnable-by-item helper for the frontend's return form.
const express = require('express');
const { pool, withTransaction } = require('../db/pool');
const { asyncHandler, ApiError } = require('../middleware/asyncHandler');
const { requireRole } = require('../middleware/auth');
const { performReturn, performCheckout, remainingReturnableByItem } = require('../services/posCheckout');

const router = express.Router();
const staff = requireRole('admin', 'accountant');

router.get('/', staff, asyncHandler(async (req, res) => {
  const { customerId, from, to } = req.query;
  const params = [];
  let where = "inv.doc_type = 'credit_note'";
  if (customerId) { params.push(customerId); where += ` AND orig.customer_id = $${params.length}`; }
  if (from) { params.push(from); where += ` AND inv.business_date >= $${params.length}`; }
  if (to) { params.push(to); where += ` AND inv.business_date <= $${params.length}`; }
  const { rows } = await pool.query(
    `SELECT inv.*, orig.number AS original_invoice_number, cust.name AS customer_entity_name
     FROM pos_invoices inv
     JOIN pos_invoices orig ON orig.id = inv.original_invoice_id
     LEFT JOIN subledger_entities cust ON cust.id = orig.customer_id
     WHERE ${where} ORDER BY inv.issued_at DESC LIMIT 500`,
    params
  );
  res.json(rows);
}));

router.get('/:id', staff, asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { rows } = await pool.query(
    `SELECT inv.*, orig.number AS original_invoice_number, cust.name AS customer_entity_name
     FROM pos_invoices inv
     JOIN pos_invoices orig ON orig.id = inv.original_invoice_id
     LEFT JOIN subledger_entities cust ON cust.id = orig.customer_id
     WHERE inv.id = $1 AND inv.doc_type = 'credit_note'`,
    [id]
  );
  if (!rows[0]) throw new ApiError(404, 'مردود غير موجود');
  const { rows: lines } = await pool.query(
    `SELECT l.*, i.name FROM pos_invoice_lines l JOIN items i ON i.id = l.item_id WHERE l.invoice_id = $1`,
    [id]
  );
  res.json({ ...rows[0], lines });
}));

// What can still be returned from a given sale invoice — same helper the till return screen uses.
router.get('/returnable/:invoiceId', staff, asyncHandler(async (req, res) => {
  const { invoiceId } = req.params;
  const { rows: invRows } = await pool.query(`SELECT * FROM pos_invoices WHERE id = $1 AND doc_type = 'sale'`, [invoiceId]);
  if (!invRows[0]) throw new ApiError(404, 'فاتورة غير موجودة');
  const { rows: itemNames } = await pool.query(
    `SELECT l.item_id, i.name, i.unit FROM pos_invoice_lines l JOIN items i ON i.id = l.item_id WHERE l.invoice_id = $1`,
    [invoiceId]
  );
  const namesById = new Map(itemNames.map((i) => [i.item_id, i]));
  const returnable = await remainingReturnableByItem(pool, invoiceId);
  res.json({ invoice: invRows[0], lines: returnable.map((r) => ({ ...r, name: namesById.get(r.itemId)?.name, unit: namesById.get(r.itemId)?.unit })) });
}));

router.post('/from-invoice/:invoiceId', staff, asyncHandler(async (req, res) => {
  const { invoiceId } = req.params;
  const { lines, reason, refundMode, voucherExpiresDays } = req.body;
  if (!Array.isArray(lines) || lines.length === 0) throw new ApiError(400, 'اختر صنفاً واحداً على الأقل للإرجاع');
  const result = await withTransaction((client) => performReturn(client, req.user, invoiceId, lines, reason, { refundMode, voucherExpiresDays }));
  res.status(201).json(result);
}));

// تبادل سريع لمقاس/لون آخر بفارق سعر (طلب E، مرحلة 2) — إرجاع الصنف القديم + بيع الصنف الجديد
// في معاملة واحدة، بلا أي محاسبة جديدة: كلاهما مستند مستقل متوازن تماماً كالمعتاد (performReturn
// يُرجع المبلغ لنفس حساب الدفع الأصلي، performCheckout يُحصِّل سعر الصنف الجديد بالكامل)، والفرق
// الفعلي الذي يدفعه/يسترده العميل هو ببساطة صافي أثرهما على نفس حساب النقد/الآجل — لا حاجة لأي
// قيد "فارق" منفصل. يُعاد الفرق (موجب = على العميل دفعه، سالب = له) للواجهة لعرضه فقط.
router.post('/exchange', staff, asyncHandler(async (req, res) => {
  const { originalInvoiceId, returnLines, newLines, reason, cashierId, warehouseId, payMethod, payMethodLabel, payEntityId, isFullTaxInvoice, loyaltyPointsToRedeem } = req.body;
  if (!originalInvoiceId) throw new ApiError(400, 'يرجى تحديد الفاتورة الأصلية');
  if (!Array.isArray(returnLines) || returnLines.length === 0) throw new ApiError(400, 'اختر صنفاً واحداً على الأقل لإرجاعه');
  const result = await withTransaction(async (client) => {
    const creditNote = await performReturn(client, req.user, originalInvoiceId, returnLines, reason || 'تبادل');
    let newInvoice = null;
    if (Array.isArray(newLines) && newLines.length > 0) {
      const { rows: origRows } = await client.query('SELECT * FROM pos_invoices WHERE id = $1', [originalInvoiceId]);
      const original = origRows[0];
      newInvoice = await performCheckout(client, req.user, {
        cashierId: cashierId || original.cashier_id, warehouseId: warehouseId || original.warehouse_id,
        payMethod: payMethod || original.pay_method_label, payEntityId, payMethodLabel,
        customerId: original.customer_id, isFullTaxInvoice, loyaltyPointsToRedeem, items: newLines,
      });
    }
    const priceDifference = (newInvoice?.total || 0) - creditNote.total;
    return { creditNote, newInvoice, priceDifference };
  });
  res.status(201).json(result);
}));

module.exports = router;
