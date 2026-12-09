const express = require('express');
const { pool, withTransaction } = require('../db/pool');
const { asyncHandler, ApiError } = require('../middleware/asyncHandler');
const { requireRole } = require('../middleware/auth');
const { getAccountByCode, issueStock } = require('../services/inventory');
const { postJournalEntry, accountBalance } = require('../services/accounting');

const router = express.Router();

// ---------- ZATCA Phase-1 QR (TLV + Base64) — same scheme as the desktop POS; kept as its
// own copy since these are two independent deployable servers, not a shared package. ----------
function toTLV(tag, value) {
  const valBytes = Buffer.from(String(value), 'utf8');
  return Buffer.concat([Buffer.from([tag, valBytes.length]), valBytes]);
}
function buildZatcaQR(sellerName, vatNumber, isoTimestamp, total, vatAmount) {
  const buf = Buffer.concat([
    toTLV(1, sellerName || '-'),
    toTLV(2, vatNumber || '-'),
    toTLV(3, isoTimestamp),
    toTLV(4, total.toFixed(2)),
    toTLV(5, vatAmount.toFixed(2)),
  ]);
  return buf.toString('base64');
}

async function nextNumber(client, seqName, prefix) {
  const { rows } = await client.query(
    `UPDATE seq_counters SET value = value + 1 WHERE name = $1 RETURNING value AS n`, [seqName]
  );
  return `${prefix}${String(rows[0].n).padStart(6, '0')}`;
}

router.get('/', requireRole('admin', 'rep'), asyncHandler(async (req, res) => {
  const repUserId = req.user.role === 'rep' ? req.user.id : (req.query.repUserId || null);
  const params = [];
  let where = '';
  if (repUserId) { params.push(repUserId); where = 'WHERE i.rep_user_id = $1'; }
  const { rows } = await pool.query(
    `SELECT i.*, c.name AS customer_name, u.full_name AS rep_name
     FROM rep_invoices i JOIN subledger_entities c ON c.id = i.customer_id JOIN users u ON u.id = i.rep_user_id
     ${where} ORDER BY i.issued_at DESC LIMIT 200`,
    params
  );
  res.json(rows);
}));

router.get('/:id', requireRole('admin', 'rep'), asyncHandler(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT i.*, c.name AS customer_name, c.extra AS customer_extra, u.full_name AS rep_name
     FROM rep_invoices i JOIN subledger_entities c ON c.id = i.customer_id JOIN users u ON u.id = i.rep_user_id
     WHERE i.id = $1`,
    [req.params.id]
  );
  const invoice = rows[0];
  if (!invoice) throw new ApiError(404, 'الفاتورة غير موجودة');
  if (req.user.role === 'rep' && invoice.rep_user_id !== req.user.id) throw new ApiError(403, 'لا يمكنك الوصول لهذه الفاتورة');
  const { rows: lines } = await pool.query(
    `SELECT l.*, it.name, it.unit FROM rep_invoice_lines l JOIN items it ON it.id = l.item_id WHERE l.invoice_id = $1`,
    [req.params.id]
  );
  res.json({ ...invoice, lines });
}));

router.post('/', requireRole('rep'), asyncHandler(async (req, res) => {
  const { customerId, payMethod, isFullTaxInvoice, items } = req.body;
  if (!customerId) throw new ApiError(400, 'يرجى اختيار العميل');
  if (!['cash', 'credit'].includes(payMethod)) throw new ApiError(400, 'طريقة بيع غير صالحة');
  if (!Array.isArray(items) || items.length === 0) throw new ApiError(400, 'أضف صنفاً واحداً على الأقل');
  const warehouseId = req.user.warehouseEntityId;
  const cashboxId = req.user.cashboxEntityId;
  if (!warehouseId || !cashboxId) throw new ApiError(400, 'حساب المندوب غير مكتمل الإعداد (لا يملك مستودعاً أو عهدة نقدية)');

  const result = await withTransaction(async (client) => {
    const { rows: companyRows } = await client.query('SELECT * FROM companies ORDER BY created_at LIMIT 1');
    const company = companyRows[0];
    if (!company?.vat_number) throw new ApiError(400, 'يرجى إدخال الرقم الضريبي للمنشأة أولاً (الإعدادات)');

    const { rows: custRows } = await client.query('SELECT * FROM subledger_entities WHERE id = $1 FOR UPDATE', [customerId]);
    const customer = custRows[0];
    if (!customer) throw new ApiError(400, 'عميل غير موجود');
    if (customer.rep_user_id !== req.user.id) throw new ApiError(403, 'هذا العميل ليس ضمن قائمة عملائك');

    const itemIds = items.map((i) => i.itemId);
    const { rows: itemRows } = await client.query('SELECT * FROM items WHERE id = ANY($1::uuid[])', [itemIds]);
    const itemsById = new Map(itemRows.map((i) => [i.id, i]));

    let subtotal = 0, vat = 0, cogsTotal = 0;
    for (const line of items) {
      const item = itemsById.get(line.itemId);
      if (!item) throw new ApiError(400, 'صنف غير موجود');
      const qty = Number(line.qty);
      if (!(qty > 0)) throw new ApiError(400, 'كمية غير صحيحة');
      const unitPrice = line.unitPrice !== undefined ? Number(line.unitPrice) : Number(item.price);
      const lineTotal = unitPrice * qty;
      if (item.taxable) { const lineVat = lineTotal - (lineTotal / 1.15); subtotal += lineTotal - lineVat; vat += lineVat; }
      else subtotal += lineTotal;
      const stock = await issueStock(client, {
        itemId: item.id, warehouseId, qty, moveDate: new Date().toISOString().slice(0, 10),
        note: 'بيع مندوب', refType: 'rep_sale', createdBy: req.user.id,
      });
      cogsTotal += stock.unitCost * qty;
      line._resolved = { item, qty, unitPrice, unitCost: stock.unitCost };
    }
    const total = subtotal + vat;

    if (payMethod === 'credit') {
      const receivableAccount = await getAccountByCode(client, '1100');
      const bal = await accountBalance(client, { accountId: receivableAccount.id, entityId: customerId });
      const currentDue = bal.debit - bal.credit;
      const limit = Number(customer.credit_limit) || 0;
      if (currentDue + total > limit) {
        throw new ApiError(400,
          `تجاوز الحد الائتماني: الذمة الحالية ${currentDue.toFixed(2)} + هذه الفاتورة ${total.toFixed(2)} = ${(currentDue + total).toFixed(2)}، ` +
          `يتجاوز الحد المسموح ${limit.toFixed(2)} ر.س لهذا العميل`
        );
      }
    }

    const fullTaxInvoice = Boolean(isFullTaxInvoice);
    if (fullTaxInvoice) {
      const vatNum = customer.extra?.vatNumber;
      const addr = customer.extra?.address;
      if (!vatNum) throw new ApiError(400, 'العميل ليس له رقم ضريبي مسجّل — لا يمكن إصدار فاتورة ضريبية متكاملة');
      if (!addr || !addr.city || !addr.district || !addr.street) throw new ApiError(400, 'العنوان الوطني للعميل غير مكتمل');
    }

    const payAccount = payMethod === 'credit' ? await getAccountByCode(client, '1100') : await getAccountByCode(client, '1000');
    const payEntity = payMethod === 'credit' ? customerId : cashboxId;
    const revenueAccount = await getAccountByCode(client, '4000');
    const vatAccount = await getAccountByCode(client, '2100');
    const invAccount = await getAccountByCode(client, '1200');
    const cogsAccount = await getAccountByCode(client, '5000');

    const number = await nextNumber(client, 'rep_invoice_seq', 'RS-');
    const isoTs = new Date().toISOString();
    const businessDate = isoTs.slice(0, 10);
    const qrBase64 = buildZatcaQR(company.name, company.vat_number, isoTs, total, vat);

    const revenueLines = [{ accountId: payAccount.id, debit: total, credit: 0, entityId: payEntity }];
    revenueLines.push({ accountId: revenueAccount.id, debit: 0, credit: subtotal });
    if (vat > 0) revenueLines.push({ accountId: vatAccount.id, debit: 0, credit: vat });
    const revenueEntry = await postJournalEntry(client, {
      entryDate: businessDate, description: `بيع مندوب - فاتورة #${number}`, reference: number,
      sourceType: 'rep_sale', createdBy: req.user.id, lines: revenueLines,
    });

    let cogsEntry = null;
    if (cogsTotal > 0) {
      cogsEntry = await postJournalEntry(client, {
        entryDate: businessDate, description: `تكلفة البضاعة المباعة - فاتورة #${number}`, reference: number,
        sourceType: 'rep_sale_cogs', createdBy: req.user.id,
        lines: [
          { accountId: cogsAccount.id, debit: cogsTotal, credit: 0 },
          { accountId: invAccount.id, debit: 0, credit: cogsTotal, entityId: warehouseId },
        ],
      });
    }

    const { rows: invRows } = await client.query(
      `INSERT INTO rep_invoices (number, issued_at, rep_user_id, warehouse_id, customer_id, pay_method, is_full_tax_invoice,
         subtotal, vat, total, cogs_total, qr_base64, journal_entry_id, cogs_entry_id, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING *`,
      [number, isoTs, req.user.id, warehouseId, customerId, payMethod, fullTaxInvoice,
        subtotal, vat, total, cogsTotal, qrBase64, revenueEntry.id, cogsEntry?.id || null, req.user.id]
    );
    const invoice = invRows[0];
    for (const line of items) {
      await client.query(
        `INSERT INTO rep_invoice_lines (invoice_id, item_id, qty, unit_price, taxable, unit_cost) VALUES ($1,$2,$3,$4,$5,$6)`,
        [invoice.id, line._resolved.item.id, line._resolved.qty, line._resolved.unitPrice, line._resolved.item.taxable, line._resolved.unitCost]
      );
    }
    return invoice;
  });
  res.status(201).json(result);
}));

module.exports = router;
