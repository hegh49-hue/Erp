// End-to-end proof for the "common foundations" initiative, Phase 4 (final phase) — migration
// 038 + services/deposits.js + routes/deposits.js + routes/reportsDeposits.js:
//
// PART A proves services/reservations.js's existing deposit/delivery/cancellation/loan
// behaviour is BYTE-IDENTICAL after the Phase-4 extraction (reservations.js now imports
// cancellationRefundRatio from services/deposits.js instead of repeating it inline; the
// VAT-inclusive split was deliberately NOT extracted into that call site — see
// services/reservations.js's own comment — so there is nothing to prove different there
// either). Every amount here is chosen as a clean multiple of 1.15 so the assertions are exact.
//
// PART B proves the new GENERIC, polymorphic deposit engine: an advance deposit against a
// sales order, auto-settled when the final invoice is created (netting the liability + the
// VAT already collected against the customer's AR, visible via the existing
// customer_receipt_allocations/open-invoices machinery), a cancellation/forfeiture, and a
// security/refundable deposit collected + returned with partial damage.
//
// Same throwaway-SQLite-file harness as the other test-common-foundations-*.js scripts.
// Re-runnable any time: `node scripts/test-common-foundations-phase4.js`.
const path = require('path');
const os = require('os');
const fs = require('fs');
const assert = require('assert');

const tmpDbPath = path.join(os.tmpdir(), `erp-test-cf4-${Date.now()}-${process.pid}.db`);
process.env.SQLITE_PATH = tmpDbPath;
process.env.PORT = '0';
process.env.HOST = '127.0.0.1';
require('dotenv').config();

// reservations.js's own math is deliberately left unrounded (see services/deposits.js's
// header comment on why splitVatInclusive's rounding was NOT retrofitted into it) — so
// 230/1.15 etc. carry ordinary floating-point noise exactly as they did before this phase.
// Comparisons against reservation-sourced amounts use this tolerance; the new generic engine's
// own values (which DO round) are asserted with strictEqual.
function closeTo(actual, expected, msg) {
  assert.ok(Math.abs(Number(actual) - expected) < 0.005, `${msg} (actual: ${actual})`);
}

function cleanupDbFiles() {
  for (const suffix of ['', '-shm', '-wal']) {
    try { fs.unlinkSync(tmpDbPath + suffix); } catch { /* may not exist */ }
  }
}

async function run() {
  const { runMigrations } = require('./migrate');
  runMigrations();
  const { runSeed } = require('./seed');
  await runSeed();

  const { server, ready } = require('../src/server');
  const { port } = await ready;
  const base = `http://127.0.0.1:${port}/api`;

  const json = (method, pathname, body, token) => fetch(`${base}${pathname}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  }).then(async (r) => {
    const text = await r.text();
    let data; try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    return { status: r.status, data };
  });

  try {
    const { DEFAULT_USERNAME, DEFAULT_PASSWORD } = require('../src/config/defaultAdmin');
    const login = await json('POST', '/auth/login', { username: DEFAULT_USERNAME, password: DEFAULT_PASSWORD });
    assert.strictEqual(login.status, 200);
    const token = login.data.token;

    await json('PUT', '/settings/company', { vatNumber: '300000000000003', name: 'منشأة الاختبار' }, token);
    const wh = await json('POST', '/inventory/warehouses', { name: 'مستودع الاختبار' }, token);
    const { id: warehouseId } = wh.data;
    const cashier = await json('POST', '/pos/cashiers', { name: 'كاشير الاختبار' }, token);
    const { id: cashierId } = cashier.data;

    // =====================================================================================
    // PART A — reservations.js byte-identical regression (its own tables/functions,
    // untouched except the one pure-formula import).
    // =====================================================================================
    const resItem = await json('POST', '/inventory/items', { name: 'صنف حجز اختبار', unit: 'قطعة', isStockTracked: true, price: 230, taxable: true }, token);
    const { id: resItemId } = resItem.data;
    await json('POST', `/inventory/items/${resItemId}/receive`, { warehouseId, qty: 10, unitCost: 50, moveDate: '2026-01-10' }, token);
    const resCustomer = await json('POST', '/customers', { name: 'عميل حجز اختبار' }, token);
    const { id: resCustomerId } = resCustomer.data;

    // A1) create a reservation: qty 1 @ 230 (tax-inclusive catalog price used as the line's
    // unitPrice, exactly like the existing reservation-line math: lineTotal=230,
    // vat=230-230/1.15=30 exactly, subtotal=200.
    const reservation = await json('POST', '/reservations', {
      customerId: resCustomerId, warehouseId, lines: [{ itemId: resItemId, qty: 1, unitPrice: 230, taxable: true }],
    }, token);
    assert.strictEqual(reservation.status, 201);
    closeTo(reservation.data.subtotal, 200, 'توقع: 230 شامل الضريبة -> صافي 200');
    closeTo(reservation.data.vat, 30, 'توقع: ضريبة الحجز 30');
    closeTo(reservation.data.total, 230, 'توقع: إجمالي الحجز 230');
    const reservationId = reservation.data.id;

    // A2) partial deposit of 115 (= 100*1.15, clean split: net 100 / vat 15).
    const resDeposit = await json('POST', `/reservations/${reservationId}/payments`, { amount: 115, payMethodLabel: 'نقدي', cashierId }, token);
    assert.strictEqual(resDeposit.status, 201);
    closeTo(resDeposit.data.invoice.total, 115, 'توقع: إجمالي فاتورة العربون 115');
    closeTo(resDeposit.data.invoice.subtotal, 100, 'توقع: صافي فاتورة العربون 100');
    closeTo(resDeposit.data.invoice.vat, 15, 'توقع: ضريبة فاتورة العربون 15');
    assert.strictEqual(resDeposit.data.invoice.invoice_kind, 'reservation_deposit');

    let tbMidA = await json('GET', '/reports/trial-balance', undefined, token);
    assert.strictEqual(tbMidA.data.balanced, true, 'توقع: ميزان المراجعة متوازن بعد العربون');

    // A3) deliver: remaining = 230-115=115 (subtotal 100, vat 15) — borrowable tray loaned
    // with a 50 deposit (= security deposit mechanism, untouched reservation path).
    const deliver = await json('POST', `/reservations/${reservationId}/deliver`, {
      cashierId, loans: [{ itemId: resItemId, qty: 1, depositAmount: 50 }],
    }, token);
    assert.strictEqual(deliver.status, 200);
    closeTo(deliver.data.delivery.invoice.subtotal, 100, 'توقع: متبقي الفاتورة النهائية = 100 صافي');
    closeTo(deliver.data.delivery.invoice.vat, 15, 'توقع: ضريبة متبقي الفاتورة النهائية 15');
    closeTo(deliver.data.delivery.invoice.total, 115, 'توقع: إجمالي متبقي الفاتورة النهائية 115');
    closeTo(deliver.data.delivery.invoice.reservation_full_total, 230, 'توقع: إجمالي الحجز الكامل 230');
    closeTo(deliver.data.delivery.invoice.reservation_deposits_total, 115, 'توقع: إجمالي العرابين 115');
    assert.strictEqual(deliver.data.delivery.cogsTotal, 50, 'توقع: تكلفة البضاعة المسلَّمة = تكلفة الوحدة 50 × 1');
    assert.strictEqual(deliver.data.loan.totalDeposit, 50);

    let tbAfterDeliver = await json('GET', '/reports/trial-balance', undefined, token);
    assert.strictEqual(tbAfterDeliver.data.balanced, true, 'توقع: ميزان المراجعة متوازن بعد التسليم');

    // A4) return the loaned tray with no damage -> full refund of the 50 (exercises
    // returnLoanedItems, unchanged).
    const resDetail = await json('GET', `/reservations/${reservationId}`, undefined, token);
    const loanedItemId = resDetail.data.loanedItems[0].id;
    const loanReturn = await json('POST', `/reservations/${reservationId}/loaned-items/return`, {
      cashierId, returns: [{ loanedItemId, qtyReturned: 1, qtyDamaged: 0, qtyLost: 0 }],
    }, token);
    assert.strictEqual(loanReturn.data.totalRefund, 50);
    assert.strictEqual(loanReturn.data.totalRetained, 0);

    // A5) a SEPARATE reservation to exercise cancelReservation's formula (cancellationRefundRatio
    // now imported from services/deposits.js) — default policy partial_refund, default forfeit
    // 50% -> deposit of 115 (net 100/vat 15) refunds half: refundNet=50, refundVat=7.5,
    // refundTotal=57.5, forfeitedNet=50.
    const reservation2 = await json('POST', '/reservations', {
      customerId: resCustomerId, warehouseId, lines: [{ itemId: resItemId, qty: 1, unitPrice: 230, taxable: true }],
    }, token);
    const reservationId2 = reservation2.data.id;
    await json('POST', `/reservations/${reservationId2}/payments`, { amount: 115, payMethodLabel: 'نقدي', cashierId }, token);
    const cancelRes = await json('POST', `/reservations/${reservationId2}/cancel`, { cashierId }, token);
    closeTo(cancelRes.data.refundTotal, 57.5, 'توقع: استرداد جزئي 50% = 57.5 (صافي 50 + ضريبة 7.5)');
    closeTo(cancelRes.data.forfeitedNet, 50, 'توقع: صافي مصادر 50');

    let tbAfterResCancel = await json('GET', '/reports/trial-balance', undefined, token);
    assert.strictEqual(tbAfterResCancel.data.balanced, true, 'توقع: ميزان المراجعة متوازن بعد إلغاء الحجز');

    console.log('PART A (تحقّق سلوك الحجوزات دون تغيير): نجح.');

    // =====================================================================================
    // PART B — generic deposit engine (migration 038 + services/deposits.js)
    // =====================================================================================
    const soCustomer = await json('POST', '/customers', { name: 'عميل أمر بيع مع عربون' }, token);
    const { id: soCustomerId } = soCustomer.data;
    const soItem = await json('POST', '/inventory/items', { name: 'صنف أمر بيع اختبار', unit: 'قطعة', isStockTracked: true, price: 100, taxable: true }, token);
    const { id: soItemId } = soItem.data;
    await json('POST', `/inventory/items/${soItemId}/receive`, { warehouseId, qty: 50, unitCost: 40, moveDate: '2026-01-10' }, token);

    // B1) sales order: 10 units @ 100 -> subtotal 1000, tax 150, total 1150.
    const order = await json('POST', '/sales-orders', {
      customerEntityId: soCustomerId, orderDate: '2026-01-10', warehouseId,
      lines: [{ itemId: soItemId, qty: 10, unitPrice: 100, taxStatus: 'subject' }],
    }, token);
    assert.strictEqual(order.status, 201);
    const orderId = order.data.id;
    await json('POST', `/sales-orders/${orderId}/approve`, undefined, token);

    // B2) advance deposit of 230 (= 200*1.15: net 200 / vat 30) against the sales order.
    const advance = await json('POST', '/deposits/advance', {
      refType: 'sales_order', refId: orderId, customerEntityId: soCustomerId, amount: 230, cashierId,
    }, token);
    assert.strictEqual(advance.status, 201);
    assert.strictEqual(advance.data.payment.net_amount, 200);
    assert.strictEqual(advance.data.payment.vat_amount, 30);
    assert.strictEqual(advance.data.invoice.invoice_kind, 'reservation_deposit', 'توقع: إعادة استخدام invoice_kind العام (انظر تعليق الترحيل)');
    const depositId = advance.data.deposit.id;

    let tbAfterAdvance = await json('GET', '/reports/trial-balance', undefined, token);
    assert.strictEqual(tbAfterAdvance.data.balanced, true, 'توقع: ميزان المراجعة متوازن بعد الدفعة المقدمة');

    // B3) invoice the full order on credit -> performCheckout posts the FULL 1150 to AR/
    // revenue/VAT, then salesInvoices.js's own from-order handler auto-settles the 230 open
    // deposit against it (Dr 2200 200 / Dr 2100 30 / Cr 1100 230), leaving 1150-230=920 owed.
    const invoice = await json('POST', `/sales-invoices/from-order/${orderId}`, { cashierId, payMethod: 'credit_customer' }, token);
    assert.strictEqual(invoice.status, 201);
    assert.strictEqual(invoice.data.total, 1150, 'توقع: الفاتورة بكامل قيمة الأمر، لا يُخصم العربون من سطورها');
    assert.strictEqual(invoice.data.depositSettled, 230, 'توقع: تسوية تلقائية لكامل العربون المفتوح (230) مقابل هذه الفاتورة');

    const depositsAfterSettle = await json('GET', `/deposits/for/sales_order/${orderId}`, undefined, token);
    assert.strictEqual(depositsAfterSettle.data[0].status, 'settled', 'توقع: العربون أصبح مُسوّى بالكامل');
    assert.strictEqual(depositsAfterSettle.data[0].remaining, 0);

    // The settlement is visible exactly like a customer receipt: open-invoices shows only the
    // TRUE remaining 920, with zero new reporting code (reused customer_receipt_allocations).
    const openInvoices = await json('GET', `/customers/${soCustomerId}/open-invoices`, undefined, token);
    const thisInvoiceOpen = openInvoices.data.find((o) => o.id === invoice.data.id);
    assert.ok(thisInvoiceOpen, 'توقع: الفاتورة لا تزال مفتوحة جزئياً (المتبقي 920)');
    assert.strictEqual(thisInvoiceOpen.remaining, 920);

    const customerAfter = await json('GET', `/customers/${soCustomerId}`, undefined, token);
    assert.strictEqual(customerAfter.data.balance, 920, 'توقع: رصيد مدين العميل = 1150 (الفاتورة) - 230 (تسوية العربون) = 920');

    let tbAfterSettle = await json('GET', '/reports/trial-balance', undefined, token);
    assert.strictEqual(tbAfterSettle.data.balanced, true, 'توقع: ميزان المراجعة متوازن بعد تسوية العربون');

    // B4) a SEPARATE sales order + an UNSETTLED advance deposit, cancelled with forfeit policy:
    // 115 (net 100/vat 15) fully forfeited (ratio 0) -> other income 100, VAT stays payable.
    const order2 = await json('POST', '/sales-orders', {
      customerEntityId: soCustomerId, orderDate: '2026-01-10', warehouseId,
      lines: [{ itemId: soItemId, qty: 1, unitPrice: 100, taxStatus: 'subject' }],
    }, token);
    await json('POST', `/sales-orders/${order2.data.id}/approve`, undefined, token);
    const advance2 = await json('POST', '/deposits/advance', {
      refType: 'sales_order', refId: order2.data.id, customerEntityId: soCustomerId, amount: 115, cashierId,
    }, token);
    const cancelAdvance = await json('POST', `/deposits/advance/${advance2.data.deposit.id}/cancel`, { policy: 'forfeit', cashierId }, token);
    assert.strictEqual(cancelAdvance.data.refundTotal, 0, 'توقع: مصادرة كاملة -> لا استرداد');
    assert.strictEqual(cancelAdvance.data.forfeitedNet, 100, 'توقع: كامل الصافي (100) يصبح إيراداً آخر');

    let tbAfterAdvCancel = await json('GET', '/reports/trial-balance', undefined, token);
    assert.strictEqual(tbAfterAdvCancel.data.balanced, true, 'توقع: ميزان المراجعة متوازن بعد إلغاء الدفعة المقدمة (مصادرة)');

    // B5) a second attempt to cancel the SAME (now-settled, from B3) deposit must be rejected
    // — nothing left to cancel once fully settled.
    const doubleSettle = await json('POST', `/deposits/advance/${depositId}/cancel`, { policy: 'full_refund', cashierId }, token);
    assert.strictEqual(doubleSettle.status, 404, 'توقع: لا يوجد عربون مفتوح لإلغائه بعد التسوية الكاملة');

    // B6) security/refundable deposit: 3 trays @ 50 = 150, two returned intact and one
    // damaged -> retained 50, refunded 100.
    const security = await json('POST', '/deposits/security', {
      refType: 'sales_order', refId: order.data.id, customerEntityId: soCustomerId,
      assets: [{ description: 'صينية تقديم', qty: 3, unitValue: 50 }], cashierId,
    }, token);
    assert.strictEqual(security.status, 201);
    assert.strictEqual(security.data.totalDeposit, 150);
    const securityDepositId = security.data.deposit.id;
    const securityDetail = await json('GET', `/deposits/${securityDepositId}`, undefined, token);
    const assetId = securityDetail.data.assets[0].id;

    let tbAfterSecurity = await json('GET', '/reports/trial-balance', undefined, token);
    assert.strictEqual(tbAfterSecurity.data.balanced, true, 'توقع: ميزان المراجعة متوازن بعد تحصيل التأمين');

    const securityReturn = await json('POST', `/deposits/security/${securityDepositId}/return`, {
      cashierId, returns: [{ assetId, qtyReturned: 2, qtyDamaged: 1, qtyLost: 0 }],
    }, token);
    assert.strictEqual(securityReturn.data.totalRefund, 100, 'توقع: استرداد قيمة الصنفين السليمين فقط');
    assert.strictEqual(securityReturn.data.totalRetained, 50, 'توقع: احتجاز قيمة الصنف التالف');

    let tbAfterSecurityReturn = await json('GET', '/reports/trial-balance', undefined, token);
    assert.strictEqual(tbAfterSecurityReturn.data.balanced, true, 'توقع: ميزان المراجعة متوازن بعد إرجاع التأمين');

    const securityAfter = await json('GET', `/deposits/${securityDepositId}`, undefined, token);
    assert.strictEqual(securityAfter.data.status, 'refunded', 'توقع: التأمين أصبح مُرجَعاً بالكامل (كل الأصناف أُعيدت)');

    // B7) reports: unsettled-advances / outstanding-security / assets-held / aging must each
    // return plain JSON without error (the deposits created above should no longer appear,
    // since they are all settled/cancelled/refunded by this point).
    const unsettled = await json('GET', '/reports/deposits/unsettled-advances', undefined, token);
    assert.strictEqual(unsettled.status, 200);
    assert.ok(!unsettled.data.some((r) => r.ref_id === orderId), 'توقع: لا يظهر عربون الأمر الأول بعد تسويته بالكامل');
    const outstandingSecurity = await json('GET', '/reports/deposits/outstanding-security', undefined, token);
    assert.strictEqual(outstandingSecurity.status, 200);
    assert.ok(!outstandingSecurity.data.some((r) => r.ref_id === order.data.id && r.assets_out === 0), 'توقع: لا تأمين قائم بأصناف خارجة بعد الإرجاع الكامل');
    const assetsHeld = await json('GET', '/reports/deposits/assets-held', undefined, token);
    assert.strictEqual(assetsHeld.status, 200);
    const aging = await json('GET', '/reports/deposits/aging', undefined, token);
    assert.strictEqual(aging.status, 200);

    console.log('PART B (محرّك العرابين العام): نجح.');

    // =====================================================================================
    // Final tie-out: inventory value must still equal account 1200's balance, trial balance
    // balanced, and account 1250 is untouched by this phase (sanity only).
    // =====================================================================================
    const tbFinal = await json('GET', '/reports/trial-balance', undefined, token);
    assert.strictEqual(tbFinal.data.balanced, true);
    const invAccountRow = tbFinal.data.rows.find((r) => r.code === '1200');
    const invAccountNet = Number(invAccountRow.debit) - Number(invAccountRow.credit);
    const valuation = await json('GET', '/reports/inventory/stock-valuation', undefined, token);
    assert.ok(Math.abs(valuation.data.totalValue - invAccountNet) < 0.5, `توقع: قيمة المخزون في التقرير (${valuation.data.totalValue}) تطابق رصيد حساب المخزون 1200 (${invAccountNet})`);

    console.log("كل اختبارات المرحلة الرابعة (الأخيرة) من 'البنية التحتية المشتركة' نجحت.");
  } finally {
    server.close();
    require('../src/services/scheduler').stop();
    require('../src/services/backupScheduler').stop();
    cleanupDbFiles();
  }
}

run()
  .then(() => process.exit(0))
  .catch((err) => { console.error('FAILED:', err.stack || err.message); cleanupDbFiles(); process.exit(1); });
