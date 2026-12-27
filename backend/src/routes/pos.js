const express = require('express');
const { pool, withTransaction } = require('../db/pool');
const { asyncHandler, ApiError } = require('../middleware/asyncHandler');
const { getAccountByCode } = require('../services/inventory');
const { postJournalEntry } = require('../services/accounting');
const { computeBusinessDate } = require('../services/businessDay');
const { requireRole, hasPermission } = require('../middleware/auth');
const { performCheckout, performReturn, performExchange, remainingReturnableByItem } = require('../services/posCheckout');
const { checkoutToRoom } = require('../services/hotelFolio');

const router = express.Router();
// Accountants have no business in POS at all (spec: cashier=POS only, accountant=accounting+reports only).
router.use(requireRole('admin', 'cashier'));
const adminOnly = requireRole('admin');

/** A cashier-role user may only ever act on the cashbox entity they're linked to. */
function assertOwnCashier(req, cashierId) {
  if (req.user.role === 'cashier' && cashierId !== req.user.cashierEntityId) {
    throw new ApiError(403, 'لا يمكنك العمل إلا على صندوقك الخاص');
  }
}

// ---------- Cashiers are analytical elements under 1000 (cash box control account) ----------
router.get('/cashiers', asyncHandler(async (req, res) => {
  const cashAccount = await getAccountByCode(pool, '1000');
  const { rows } = await pool.query(
    'SELECT * FROM subledger_entities WHERE control_account_id = $1 AND is_active ORDER BY code',
    [cashAccount.id]
  );
  res.json(rows);
}));

router.post('/cashiers', adminOnly, asyncHandler(async (req, res) => {
  const { name } = req.body;
  if (!name) throw new ApiError(400, 'اسم الكاشير مطلوب');
  const cashAccount = await getAccountByCode(pool, '1000');
  const { rows: countRows } = await pool.query('SELECT COUNT(*)::int AS n FROM subledger_entities WHERE control_account_id = $1', [cashAccount.id]);
  const code = `CSH-${countRows[0].n + 1}`;
  const { rows } = await pool.query(
    `INSERT INTO subledger_entities (control_account_id, code, name) VALUES ($1,$2,$3) RETURNING *`,
    [cashAccount.id, code, name]
  );
  res.status(201).json(rows[0]);
}));

router.post('/checkout', asyncHandler(async (req, res) => {
  if (req.body.cashierId) assertOwnCashier(req, req.body.cashierId);
  // "تحميل على الغرفة" (الفندق): بيع آجل عادي على صاحب حساب الغرفة + بند على حسابه. كل طريقة دفع
  // أخرى تمر كما كانت بالحرف.
  const checkout = req.body.payMethod === 'room_charge' ? checkoutToRoom : performCheckout;
  const result = await withTransaction((client) => checkout(client, req.user, req.body));
  res.status(201).json(result);
}));

router.get('/invoices', asyncHandler(async (req, res) => {
  const { rows: invoices } = await pool.query(
    `SELECT inv.*, w.name AS warehouse_name, c.name AS cashier_name, orig.number AS original_invoice_number,
       cust.extra->>'vatNumber' AS customer_vat_number, cust.extra->>'tradeName' AS customer_trade_name, cust.name AS customer_entity_name, cust.extra->'address' AS customer_address, res.reservation_no
     FROM pos_invoices inv
     LEFT JOIN subledger_entities w ON w.id = inv.warehouse_id
     JOIN subledger_entities c ON c.id = inv.cashier_id
     LEFT JOIN subledger_entities cust ON cust.id = inv.customer_id
     LEFT JOIN pos_invoices orig ON orig.id = inv.original_invoice_id
     LEFT JOIN reservations res ON res.id = inv.reservation_id
     ORDER BY inv.issued_at DESC`
  );
  res.json(invoices);
}));

router.get('/invoices/:id', asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { rows: invRows } = await pool.query(
    `SELECT inv.*, w.name AS warehouse_name, c.name AS cashier_name, orig.number AS original_invoice_number,
       cust.extra->>'vatNumber' AS customer_vat_number, cust.extra->>'tradeName' AS customer_trade_name, cust.name AS customer_entity_name, cust.extra->'address' AS customer_address, res.reservation_no
     FROM pos_invoices inv
     LEFT JOIN subledger_entities w ON w.id = inv.warehouse_id
     JOIN subledger_entities c ON c.id = inv.cashier_id
     LEFT JOIN subledger_entities cust ON cust.id = inv.customer_id
     LEFT JOIN pos_invoices orig ON orig.id = inv.original_invoice_id
     LEFT JOIN reservations res ON res.id = inv.reservation_id
     WHERE inv.id = $1`,
    [id]
  );
  if (!invRows[0]) throw new ApiError(404, 'فاتورة غير موجودة');
  const { rows: lines } = await pool.query(
    `SELECT l.*, i.name FROM pos_invoice_lines l JOIN items i ON i.id = l.item_id WHERE l.invoice_id = $1`,
    [id]
  );
  res.json({ ...invRows[0], lines });
}));

// ---------- Sales returns (credit notes) ----------
router.get('/invoices/by-number/:number', asyncHandler(async (req, res) => {
  const { number } = req.params;
  const { rows } = await pool.query(
    `SELECT inv.*, w.name AS warehouse_name, c.name AS cashier_name
     FROM pos_invoices inv
     LEFT JOIN subledger_entities w ON w.id = inv.warehouse_id
     JOIN subledger_entities c ON c.id = inv.cashier_id
     WHERE inv.number = $1 AND inv.doc_type = 'sale'`,
    [number]
  );
  const invoice = rows[0];
  if (!invoice) throw new ApiError(404, 'لا توجد فاتورة بيع بهذا الرقم');
  const { rows: itemNames } = await pool.query(
    `SELECT l.item_id, i.name, i.unit, i.is_stock_tracked FROM pos_invoice_lines l JOIN items i ON i.id = l.item_id WHERE l.invoice_id = $1`,
    [invoice.id]
  );
  const namesById = new Map(itemNames.map((i) => [i.item_id, i]));
  const returnable = await remainingReturnableByItem(pool, invoice.id);
  const lines = returnable.map((r) => ({ ...r, name: namesById.get(r.itemId)?.name, unit: namesById.get(r.itemId)?.unit, isStockTracked: namesById.get(r.itemId)?.is_stock_tracked }));
  res.json({ ...invoice, lines });
}));

router.post('/invoices/:id/return', asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { lines } = req.body;
  if (!Array.isArray(lines) || lines.length === 0) throw new ApiError(400, 'اختر صنفاً واحداً على الأقل للإرجاع');
  const result = await withTransaction((client) => performReturn(client, req.user, id, lines, req.body.reason, {
    refundMode: req.body.refundMode, voucherExpiresDays: req.body.voucherExpiresDays, businessDateOverride: req.body.businessDateOverride,
  }));
  res.status(201).json(result);
}));

// تبادل سريع لمقاس/لون آخر من شاشة الكاشير مباشرة (طلب E، مرحلة 2) — نفس
// services/posCheckout.js's performExchange المشتركة مع routes/salesReturns.js.
router.post('/invoices/:id/exchange', asyncHandler(async (req, res) => {
  const result = await withTransaction((client) => performExchange(client, req.user, { ...req.body, originalInvoiceId: req.params.id }));
  res.status(201).json(result);
}));

// ---------- Cashier shifts (till reconciliation) ----------
// "المبيعات النقدية" here means all immediately-collected payment methods (cash, card
// network, bank transfer) as opposed to آجل (deferred/credit sales to a customer or an
// external channel), which settle separately and never sit in the physical till.
async function netImmediateSales(client, { cashierId, fromTs, toTs }) {
  const { rows } = await client.query(
    `SELECT COALESCE(SUM(CASE WHEN doc_type = 'sale' THEN total ELSE -total END), 0)::numeric AS net
     FROM pos_invoices
     WHERE cashier_id = $1 AND pay_method_label IN ('نقدي', 'شبكة', 'تحويل') AND issued_at >= $2 AND issued_at <= $3`,
    [cashierId, fromTs, toTs]
  );
  return Number(rows[0].net);
}

router.get('/shifts', asyncHandler(async (req, res) => {
  let { cashierId, status } = req.query;
  if (req.user.role === 'cashier') cashierId = req.user.cashierEntityId;
  const params = [];
  let where = 'TRUE';
  if (cashierId) { params.push(cashierId); where += ` AND s.cashier_id = $${params.length}`; }
  if (status) { params.push(status); where += ` AND s.status = $${params.length}`; }
  const { rows } = await pool.query(
    `SELECT s.*, c.name AS cashier_name FROM cashier_shifts s
     JOIN subledger_entities c ON c.id = s.cashier_id
     WHERE ${where} ORDER BY s.opened_at DESC`,
    params
  );
  res.json(rows);
}));

router.get('/shifts/open/:cashierId', asyncHandler(async (req, res) => {
  const { cashierId } = req.params;
  assertOwnCashier(req, cashierId);
  const { rows } = await pool.query(
    `SELECT s.*, c.name AS cashier_name FROM cashier_shifts s
     JOIN subledger_entities c ON c.id = s.cashier_id
     WHERE s.cashier_id = $1 AND s.status = 'open'`,
    [cashierId]
  );
  if (!rows[0]) return res.json(null);
  const systemNetSales = await netImmediateSales(pool, { cashierId, fromTs: rows[0].opened_at, toTs: new Date() });
  res.json({ ...rows[0], live: { systemNetSales } });
}));

router.get('/shifts/:id', asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { rows } = await pool.query(
    `SELECT s.*, c.name AS cashier_name, o.full_name AS opened_by_name, cl.full_name AS closed_by_name
     FROM cashier_shifts s
     JOIN subledger_entities c ON c.id = s.cashier_id
     LEFT JOIN users o ON o.id = s.opened_by
     LEFT JOIN users cl ON cl.id = s.closed_by
     WHERE s.id = $1`,
    [id]
  );
  const shift = rows[0];
  if (!shift) throw new ApiError(404, 'شفت غير موجود');
  assertOwnCashier(req, shift.cashier_id);
  if (shift.status === 'open') {
    const systemNetSales = await netImmediateSales(pool, { cashierId: shift.cashier_id, fromTs: shift.opened_at, toTs: new Date() });
    shift.live = { systemNetSales };
  } else {
    const { rows: classRows } = await pool.query(
      `SELECT d.*, ea.code AS expense_account_code, ea.name AS expense_account_name, sup.name AS supervisor_name
       FROM cash_disbursements d
       LEFT JOIN accounts ea ON ea.id = d.expense_account_id
       LEFT JOIN subledger_entities sup ON sup.id = d.supervisor_entity_id
       WHERE d.shift_id = $1 ORDER BY d.requested_at`,
      [id]
    );
    shift.expenseItemsClassification = classRows;
  }
  res.json(shift);
}));

router.post('/shifts/open', asyncHandler(async (req, res) => {
  const { cashierId, openingFloat, note } = req.body;
  if (!cashierId) throw new ApiError(400, 'يرجى اختيار الكاشير');
  assertOwnCashier(req, cashierId);
  const float = Number(openingFloat) || 0;
  if (float < 0) throw new ApiError(400, 'الرصيد الافتتاحي لا يمكن أن يكون سالباً');

  const result = await withTransaction(async (client) => {
    const { rows: existing } = await client.query(
      "SELECT id FROM cashier_shifts WHERE cashier_id = $1 AND status = 'open'", [cashierId]
    );
    if (existing[0]) throw new ApiError(409, 'يوجد شفت مفتوح بالفعل لهذا الكاشير');
    const { rows: companyRows } = await client.query('SELECT business_day_start_hour FROM companies ORDER BY created_at LIMIT 1');
    const now = new Date();
    const businessDate = computeBusinessDate(now, companyRows[0]?.business_day_start_hour ?? 6);
    const { rows } = await client.query(
      `INSERT INTO cashier_shifts (cashier_id, business_date, opening_float, opened_by) VALUES ($1,$2,$3,$4) RETURNING *`,
      [cashierId, businessDate, float, req.user.id]
    );
    return rows[0];
  });
  res.status(201).json(result);
}));

router.post('/shifts/:id/close', asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { denominations, networkCounted, transfersAmount, expenseItems, note } = req.body;
  if (!denominations || typeof denominations !== 'object' || Object.keys(denominations).length === 0) {
    throw new ApiError(400, 'يرجى إدخال عدّ النقدية حسب الفئات');
  }
  const cashCounted = Object.entries(denominations).reduce((sum, [value, qty]) => sum + Number(value) * (Number(qty) || 0), 0);
  const netCounted = Number(networkCounted);
  if (!(netCounted >= 0)) throw new ApiError(400, 'يرجى إدخال مبلغ الشبكة الفعلي');
  const transfers = Number(transfersAmount) || 0;
  if (transfers < 0) throw new ApiError(400, 'مبلغ التحويلات لا يمكن أن يكون سالباً');
  const items = Array.isArray(expenseItems) ? expenseItems : [];
  for (const it of items) {
    if (!it.description || !String(it.description).trim()) throw new ApiError(400, 'وصف بند المصروفات/المشتريات مطلوب');
    if (!(Number(it.amount) > 0)) throw new ApiError(400, 'مبلغ كل بند مصروفات/مشتريات يجب أن يكون أكبر من صفر');
    if (!['expense', 'purchase'].includes(it.itemType)) throw new ApiError(400, 'نوع البند يجب أن يكون مصروف أو مشتريات');
  }
  const expensesTotal = items.reduce((s, it) => s + Number(it.amount), 0);
  const totalCounted = cashCounted + netCounted + transfers - expensesTotal;

  // محطة الوقود (طلب J، البند 4) فقط: إغلاق الشفت يتطلّب صلاحية "اعتماد إغلاق شفت محطة
  // الوقود" صراحة، وينشر فرق النقدية (عجز/زيادة) بقيد محاسبي فعلي على حساب 5910 — وهو ما لم
  // يكن يحدث إطلاقاً لأي قطاع من قبل (cashier_shifts.variance كانت تُحفَظ معلوماتياً فقط منذ
  // البداية). بوابة بـ business_type فتضمن صفر تغيير في سلوك أي قطاع آخر.
  const { rows: companyRows } = await pool.query('SELECT business_type FROM companies ORDER BY created_at LIMIT 1');
  const isFuelStation = companyRows[0]?.business_type === 'fuel_station';
  if (isFuelStation && !(await hasPermission(pool, req.user, 'fuel_shift_close_approve'))) {
    throw new ApiError(403, 'إغلاق شفت محطة الوقود يتطلّب صلاحية "اعتماد إغلاق شفت محطة الوقود"');
  }

  const result = await withTransaction(async (client) => {
    const { rows } = await client.query('SELECT * FROM cashier_shifts WHERE id = $1 FOR UPDATE', [id]);
    const shift = rows[0];
    if (!shift) throw new ApiError(404, 'شفت غير موجود');
    assertOwnCashier(req, shift.cashier_id);
    if (shift.status !== 'open') throw new ApiError(409, 'هذا الشفت مُغلق بالفعل');
    const now = new Date();
    const systemNetSales = await netImmediateSales(client, { cashierId: shift.cashier_id, fromTs: shift.opened_at, toTs: now });
    const variance = totalCounted - systemNetSales;

    const normalizedItems = items.map((it) => ({ description: String(it.description).trim(), amount: Number(it.amount), itemType: it.itemType }));
    const { rows: updated } = await client.query(
      `UPDATE cashier_shifts SET status='closed', closed_at=$1, closed_by=$2, counted_amount=$3, expected_amount=$4, variance=$5, note=$6,
         denominations=$7, network_counted=$8, transfers_amount=$9, disbursements_total=$10, expense_items=$11
       WHERE id=$12 RETURNING *`,
      [now, req.user.id, totalCounted, systemNetSales, variance, note || null,
        denominations, netCounted, transfers, expensesTotal, JSON.stringify(normalizedItems), id]
    );

    for (const it of normalizedItems) {
      await client.query(
        `INSERT INTO cash_disbursements (cashier_id, amount, description, status, shift_id, item_type, requested_by)
         VALUES ($1,$2,$3,'awaiting_classification',$4,$5,$6)`,
        [shift.cashier_id, it.amount, it.description, id, it.itemType, req.user.id]
      );
    }

    let varianceJournalEntryId = null;
    if (isFuelStation && Math.abs(variance) > 0.004) {
      const cashAccount = await getAccountByCode(client, '1000');
      const varianceAccount = await getAccountByCode(client, '5910');
      const absVariance = Math.round(Math.abs(variance) * 100) / 100;
      // عجز (المحسوب أقل من الفعلي): مصروف فروقات مدين، النقدية دائنة (تخفيض ما يُقفَل في 1000).
      // زيادة: العكس. موقَّع على نفس سطر cashier_shifts المغلَق هذا، لا سطر منفصل.
      const lines = variance < 0
        ? [{ accountId: varianceAccount.id, debit: absVariance, credit: 0 }, { accountId: cashAccount.id, debit: 0, credit: absVariance, entityId: shift.cashier_id }]
        : [{ accountId: cashAccount.id, debit: absVariance, credit: 0, entityId: shift.cashier_id }, { accountId: varianceAccount.id, debit: 0, credit: absVariance }];
      const entry = await postJournalEntry(client, {
        entryDate: shift.business_date, description: `فرق صندوق إغلاق شفت محطة الوقود (${variance < 0 ? 'عجز' : 'زيادة'})`,
        sourceType: 'fuel_shift_close', sourceId: id, createdBy: req.user.id, lines,
      });
      varianceJournalEntryId = entry.id;
    }
    return { ...updated[0], varianceJournalEntryId };
  });
  res.json(result);
}));

module.exports = router;
