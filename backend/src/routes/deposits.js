// الدفعات المقدمة والتأمينات المستردة — common-foundations Phase 4. Generic, polymorphic
// (ref_type/ref_id) advance-deposit and security-deposit engine that sales_orders/work_orders
// call into — see services/deposits.js's header comment for the full design rationale and
// exactly what was extracted from services/reservations.js versus newly built here.
const express = require('express');
const { pool, withTransaction } = require('../db/pool');
const { asyncHandler, ApiError } = require('../middleware/asyncHandler');
const { requireRole } = require('../middleware/auth');
const { getAccountByCode } = require('../services/inventory');
const dep = require('../services/deposits');
const recovery = require('../services/recovery');

const router = express.Router();
const staff = requireRole('admin', 'accountant', 'cashier');

async function getCompany(client) {
  const { rows } = await client.query('SELECT * FROM companies ORDER BY created_at LIMIT 1');
  if (!rows[0]?.vat_number) throw new ApiError(400, 'يرجى إدخال الرقم الضريبي في الإعدادات أولاً');
  return rows[0];
}

// Read-only mirror of reservations.js's own /cashiers (a cashbox entity to attribute the
// collection/refund to — pos_invoices.cashier_id is NOT NULL).
router.get('/cashiers', staff, asyncHandler(async (req, res) => {
  const cashAccount = await getAccountByCode(pool, '1000');
  const { rows } = await pool.query('SELECT * FROM subledger_entities WHERE control_account_id = $1 AND is_active ORDER BY code', [cashAccount.id]);
  res.json(rows);
}));

// All deposits (advance + security) attached to a given document, with their running balance —
// the single lookup sales_orders/work_orders detail screens need.
router.get('/for/:refType/:refId', staff, asyncHandler(async (req, res) => {
  const { refType, refId } = req.params;
  const { rows: deposits } = await pool.query(
    `SELECT d.*, c.name AS customer_name FROM deposits d JOIN subledger_entities c ON c.id = d.customer_entity_id
     WHERE d.ref_type = $1 AND d.ref_id = $2 ORDER BY d.created_at`,
    [refType, refId]
  );
  const detailed = await Promise.all(deposits.map(async (d) => {
    if (d.kind === 'advance') {
      const totals = await dep.sumDepositPayments(pool, d.id);
      const settled = await dep.sumDepositSettlements(pool, d.id);
      return { ...d, collected: totals.total, settled: settled.total, remaining: Math.round((totals.total - settled.total) * 100) / 100 };
    }
    const { rows: assets } = await pool.query('SELECT * FROM deposit_assets WHERE deposit_id = $1 ORDER BY created_at', [d.id]);
    return { ...d, assets };
  }));
  res.json(detailed);
}));

router.get('/:id', staff, asyncHandler(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT d.*, c.name AS customer_name FROM deposits d JOIN subledger_entities c ON c.id = d.customer_entity_id WHERE d.id = $1`,
    [req.params.id]
  );
  if (!rows[0]) throw new ApiError(404, 'دفعة/تأمين غير موجود');
  const deposit = rows[0];
  if (deposit.kind === 'advance') {
    const { rows: payments } = await pool.query(
      `SELECT dp.*, pi.number AS invoice_number, pi.qr_base64 FROM deposit_payments dp LEFT JOIN pos_invoices pi ON pi.id = dp.invoice_id WHERE dp.deposit_id = $1 ORDER BY dp.created_at`,
      [deposit.id]
    );
    const { rows: settlements } = await pool.query(
      `SELECT ds.*, pi.number AS invoice_number FROM deposit_settlements ds LEFT JOIN pos_invoices pi ON pi.id = ds.invoice_id WHERE ds.deposit_id = $1 ORDER BY ds.created_at`,
      [deposit.id]
    );
    const { rows: cancellations } = await pool.query('SELECT * FROM deposit_cancellations WHERE deposit_id = $1', [deposit.id]);
    const totals = await dep.sumDepositPayments(pool, deposit.id);
    const settledTotals = await dep.sumDepositSettlements(pool, deposit.id);
    res.json({ ...deposit, payments, settlements, cancellation: cancellations[0] || null, collected: totals.total, settled: settledTotals.total, remaining: Math.round((totals.total - settledTotals.total) * 100) / 100 });
  } else {
    const { rows: assets } = await pool.query('SELECT a.*, i.name AS item_name FROM deposit_assets a LEFT JOIN items i ON i.id = a.item_id WHERE a.deposit_id = $1 ORDER BY a.created_at', [deposit.id]);
    const { rows: refunds } = await pool.query('SELECT * FROM deposit_refunds WHERE deposit_id = $1 ORDER BY refunded_at', [deposit.id]);
    res.json({ ...deposit, assets, refunds });
  }
}));

router.post('/advance', staff, asyncHandler(async (req, res) => {
  const { refType, refId, customerEntityId, amount, payMethodLabel, cashierId, note } = req.body;
  const result = await withTransaction(async (client) => {
    const company = await getCompany(client);
    return dep.recordAdvanceDeposit(client, {
      refType, refId, customerEntityId, amount: Number(amount), payMethodLabel, cashierId, note, company, createdBy: req.user.id,
    });
  });
  await recovery.logSecurityEvent(pool, { eventType: 'deposit_advance_recorded', userId: req.user.id, email: req.user.username, detail: `تسجيل دفعة مقدمة ${amount} على ${refType}` });
  res.status(201).json(result);
}));

router.post('/advance/:id/cancel', staff, asyncHandler(async (req, res) => {
  const { rows } = await pool.query('SELECT * FROM deposits WHERE id = $1', [req.params.id]);
  if (!rows[0]) throw new ApiError(404, 'دفعة مقدمة غير موجودة');
  const deposit = rows[0];
  const { policy, forfeitPercent, cashierId, reason } = req.body;
  const result = await withTransaction(async (client) => {
    const company = await getCompany(client);
    return dep.cancelAdvanceDeposit(client, {
      refType: deposit.ref_type, refId: deposit.ref_id, policy,
      forfeitPercent: forfeitPercent != null ? Number(forfeitPercent) : company.reservation_cancellation_forfeit_percent,
      cashierId, reason, createdBy: req.user.id,
    });
  });
  await recovery.logSecurityEvent(pool, { eventType: 'deposit_advance_cancelled', userId: req.user.id, email: req.user.username, detail: `إلغاء دفعة مقدمة (${policy}) على ${deposit.ref_type}` });
  res.json(result);
}));

// Manual settlement for a document type that doesn't invoice through salesInvoices.js's own
// from-order endpoint (which settles automatically — see its own comment) — e.g. a work order
// invoiced directly at the till with no backing sales order. The accountant/cashier supplies
// the already-issued invoice; this only posts the netting entry and the receipt allocation.
router.post('/advance/:id/settle', staff, asyncHandler(async (req, res) => {
  const { rows } = await pool.query('SELECT * FROM deposits WHERE id = $1', [req.params.id]);
  if (!rows[0]) throw new ApiError(404, 'دفعة مقدمة غير موجودة');
  const deposit = rows[0];
  const { invoiceId } = req.body;
  if (!invoiceId) throw new ApiError(400, 'يرجى تحديد الفاتورة');
  const { rows: invRows } = await pool.query('SELECT total FROM pos_invoices WHERE id = $1', [invoiceId]);
  if (!invRows[0]) throw new ApiError(404, 'الفاتورة غير موجودة');
  const result = await withTransaction((client) => settleFn(client, deposit, invoiceId, Number(invRows[0].total), req.user.id));
  if (!result) throw new ApiError(400, 'لا يوجد رصيد دفعة مقدمة مفتوح لتسويته');
  await recovery.logSecurityEvent(pool, { eventType: 'deposit_advance_settled', userId: req.user.id, email: req.user.username, detail: `تسوية دفعة مقدمة يدوياً مقابل فاتورة` });
  res.json(result);
}));
async function settleFn(client, deposit, invoiceId, invoiceTotal, userId) {
  return dep.settleAdvanceDeposit(client, { refType: deposit.ref_type, refId: deposit.ref_id, invoiceId, invoiceTotal, createdBy: userId });
}

router.post('/security', staff, asyncHandler(async (req, res) => {
  const { refType, refId, customerEntityId, assets, cashierId, note } = req.body;
  const result = await withTransaction((client) => dep.recordSecurityDeposit(client, {
    refType, refId, customerEntityId, assets, cashierId, note, createdBy: req.user.id,
  }));
  await recovery.logSecurityEvent(pool, { eventType: 'deposit_security_recorded', userId: req.user.id, email: req.user.username, detail: `تسجيل تأمين مسترد على ${refType}` });
  res.status(201).json(result);
}));

router.post('/security/:id/return', staff, asyncHandler(async (req, res) => {
  const { returns, cashierId } = req.body;
  const result = await withTransaction((client) => dep.returnSecurityDepositAssets(client, {
    depositId: req.params.id, returns, cashierId, createdBy: req.user.id,
  }));
  await recovery.logSecurityEvent(pool, { eventType: 'deposit_security_returned', userId: req.user.id, email: req.user.username, detail: `إرجاع تأمين مسترد ${req.params.id}` });
  res.json(result);
}));

// ---------- القسائم/رصيد العميل (طلب E، مرحلة 2) ----------
// فحص رصيد قسيمة بكودها — يستخدمه الكاشير/خدمة العملاء قبل تطبيقها على فاتورة، وتستخدمه
// شاشة متابعة القسائم. لا يتطلب صلاحية خاصة أبعد من دخول نقاط البيع العادي (staff).
router.get('/vouchers/:code', staff, asyncHandler(async (req, res) => {
  const status = await dep.getVoucherStatus(pool, req.params.code);
  if (!status) throw new ApiError(404, 'كود قسيمة غير صحيح');
  const { rows: custRows } = await pool.query('SELECT name FROM subledger_entities WHERE id = $1', [status.customer_entity_id]);
  res.json({ ...status, customerName: custRows[0]?.name });
}));

// استخدام قسيمة على فاتورة آجلة (عميل) تم إصدارها للتو — انظر services/deposits.js's
// redeemVoucher لشرح القيد "آجل - عميل" فقط (نفس قيد تسوية الدفعة المقدمة لأمر بيع).
router.post('/vouchers/redeem', staff, asyncHandler(async (req, res) => {
  const { code, customerEntityId, invoiceId, invoiceTotal, redeemAmount } = req.body;
  const result = await withTransaction((client) => dep.redeemVoucher(client, {
    code, customerEntityId, invoiceId, invoiceTotal, redeemAmount, createdBy: req.user.id,
  }));
  if (!result) throw new ApiError(400, 'تعذّر استخدام القسيمة على هذه الفاتورة');
  await recovery.logSecurityEvent(pool, { eventType: 'voucher_redeemed', userId: req.user.id, email: req.user.username, detail: `استخدام قسيمة ${String(code).toUpperCase()} على الفاتورة ${invoiceId}` });
  res.json(result);
}));

// ---------- أموال الأمانة/العهدة (طلب G، مكتب الخدمات) — kind='trust' على نفس جدول
// الدفعات، مرتبطة بالعميل لا بمستند واحد. انظر services/deposits.js للتفاصيل. ----------
router.post('/trust', staff, asyncHandler(async (req, res) => {
  const { customerEntityId, amount, payMethodLabel, cashierId, note } = req.body;
  const result = await withTransaction(async (client) => {
    const company = await getCompany(client);
    return dep.recordTrustDeposit(client, { customerEntityId, amount: Number(amount), payMethodLabel, cashierId, note, company, createdBy: req.user.id });
  });
  await recovery.logSecurityEvent(pool, { eventType: 'deposit_trust_recorded', userId: req.user.id, email: req.user.username, detail: `تسجيل أمانة/عهدة عميل ${amount}` });
  res.status(201).json(result);
}));

router.get('/trust/for-customer/:customerEntityId', staff, asyncHandler(async (req, res) => {
  const { rows } = await pool.query(`SELECT * FROM deposits WHERE customer_entity_id = $1 AND kind = 'trust' ORDER BY created_at DESC`, [req.params.customerEntityId]);
  res.json(rows);
}));

router.get('/trust/:id/statement', staff, asyncHandler(async (req, res) => {
  const statement = await dep.trustFundStatement(pool, req.params.id);
  res.json(statement);
}));

router.post('/trust/:id/refund', staff, asyncHandler(async (req, res) => {
  const { amount, cashierId, reason } = req.body;
  const result = await withTransaction((client) => dep.refundTrustDeposit(client, {
    depositId: req.params.id, amount: amount != null ? Number(amount) : null, cashierId, reason, createdBy: req.user.id,
  }));
  await recovery.logSecurityEvent(pool, { eventType: 'deposit_trust_refunded', userId: req.user.id, email: req.user.username, detail: `استرداد رصيد أمانة ${req.params.id}` });
  res.json(result);
}));

// ---------- Packages/subscriptions (beauty salon request) — see services/deposits.js's
// header comment above recordPackageDeposit for the design rationale (customer-keyed like
// trust, VAT split at collection like advance, coordinator-approved). ----------

router.post('/package', staff, asyncHandler(async (req, res) => {
  const { customerEntityId, amount, totalSessions, payMethodLabel, cashierId, note, expiresDays } = req.body;
  const result = await withTransaction(async (client) => {
    const company = await getCompany(client);
    return dep.recordPackageDeposit(client, {
      customerEntityId, amount: Number(amount), totalSessions: totalSessions != null ? Number(totalSessions) : null,
      payMethodLabel, cashierId, note, expiresDays, company, createdBy: req.user.id,
    });
  });
  await recovery.logSecurityEvent(pool, { eventType: 'deposit_package_recorded', userId: req.user.id, email: req.user.username, detail: `بيع باقة خدمات ${amount}` });
  res.status(201).json(result);
}));

router.get('/package/for-customer/:customerEntityId', staff, asyncHandler(async (req, res) => {
  res.json(await dep.getOpenPackagesForCustomer(pool, req.params.customerEntityId));
}));

router.get('/package/:id', staff, asyncHandler(async (req, res) => {
  const status = await dep.packageStatus(pool, req.params.id);
  if (!status) throw new ApiError(404, 'باقة غير موجودة');
  res.json(status);
}));

router.post('/package/:id/drawdown', staff, asyncHandler(async (req, res) => {
  const { customerEntityId, invoiceId, invoiceTotal, sessionsConsumed } = req.body;
  const result = await withTransaction((client) => dep.drawdownPackageSession(client, {
    depositId: req.params.id, customerEntityId, invoiceId, invoiceTotal: invoiceTotal != null ? Number(invoiceTotal) : null,
    sessionsConsumed: sessionsConsumed != null ? Number(sessionsConsumed) : null, createdBy: req.user.id,
  }));
  if (!result) throw new ApiError(400, 'لا يوجد رصيد متاح في هذه الباقة لتسويته');
  await recovery.logSecurityEvent(pool, { eventType: 'deposit_package_drawdown', userId: req.user.id, email: req.user.username, detail: `استهلاك باقة ${req.params.id}` });
  res.json(result);
}));

module.exports = router;
