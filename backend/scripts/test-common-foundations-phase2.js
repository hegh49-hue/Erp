// End-to-end proof for the "common foundations" initiative, Phase 2 (migration 036 +
// services/units.js's FEFO/expiry additions, services/serials.js, services/stockReservations.js,
// routes/waste.js, and their wiring into services/posCheckout.js + routes/salesOrders.js):
// FEFO batch selection, the expiry block (and its admin-only override), real stock reservation
// (available = balance - reserved, held-for-customer fulfillment, sales-order approve/cancel
// wiring), serial-number sale/return, waste-document posting, and a final journal-balance +
// inventory-vs-trial-balance tie-out. Same throwaway-SQLite-file harness as
// test-purchasing-cycle.js/test-sales-cycle.js/test-common-foundations.js. Re-runnable any time:
// `node scripts/test-common-foundations-phase2.js`.
const path = require('path');
const os = require('os');
const fs = require('fs');
const assert = require('assert');

const tmpDbPath = path.join(os.tmpdir(), `erp-test-cf2-${Date.now()}-${process.pid}.db`);
process.env.SQLITE_PATH = tmpDbPath;
process.env.PORT = '0';
process.env.HOST = '127.0.0.1';
require('dotenv').config();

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
    assert.strictEqual(login.status, 200, 'توقع: تسجيل الدخول بالمستخدم الافتراضي ينجح');
    const token = login.data.token;

    await json('PUT', '/settings/company', { vatNumber: '300000000000003', name: 'منشأة الاختبار' }, token);
    const wh = await json('POST', '/inventory/warehouses', { name: 'مستودع الاختبار' }, token);
    const { id: warehouseId } = wh.data;
    const cashier = await json('POST', '/pos/cashiers', { name: 'كاشير الاختبار' }, token);
    const { id: cashierId } = cashier.data;

    // A non-admin cashier-role user, needed to actually prove the expiry block (the override
    // is restricted to role === 'admin' in services/units.js's assertBatchNotExpired caller).
    const cashierUser = await json('POST', '/users', { username: `cashier_cf2_${Date.now()}`, password: 'Cashier123!', fullName: 'كاشير اختبار الصلاحية الدنيا', role: 'cashier', cashierName: 'صندوق اختبار الصلاحية' }, token);
    assert.strictEqual(cashierUser.status, 201, 'توقع: إنشاء مستخدم كاشير ينجح');
    const cashierLogin = await json('POST', '/auth/login', { username: cashierUser.data.user.username, password: 'Cashier123!' });
    assert.strictEqual(cashierLogin.status, 200);
    const cashierToken = cashierLogin.data.token;
    const cashierOwnCashierId = cashierUser.data.user.cashier_entity_id;

    // 1) FEFO: two batches of the same item, the earlier-expiry one must be the one an
    //    unspecified-batch sale draws from first.
    const fefoItem = await json('POST', '/inventory/items', { name: 'صنف FEFO اختبار', unit: 'قطعة', isStockTracked: true, price: 20, taxable: true, usesBatches: true }, token);
    const batchLate = await json('POST', '/units/batches', { itemId: fefoItem.data.id, warehouseId, batchNo: 'LATE-EXP', originalQty: 10, unitCost: 5, expiryDate: '2030-12-31', date: '2026-01-10' }, token);
    const batchEarly = await json('POST', '/units/batches', { itemId: fefoItem.data.id, warehouseId, batchNo: 'EARLY-EXP', originalQty: 10, unitCost: 5, expiryDate: '2027-06-30', date: '2026-01-11' }, token);
    assert.strictEqual(batchLate.status, 201);
    assert.strictEqual(batchEarly.status, 201);
    const fefoSale = await json('POST', '/pos/checkout', { cashierId, warehouseId, payMethod: 'cash', payMethodLabel: 'نقدي', items: [{ itemId: fefoItem.data.id, qty: 6 }] }, token);
    assert.strictEqual(fefoSale.status, 201, 'توقع: بيع FEFO دون تحديد دفعة ينجح بالاختيار التلقائي');
    const fefoBatches = await json('GET', `/units/batches/item/${fefoItem.data.id}`, undefined, token);
    const earlyAfter = fefoBatches.data.find((b) => b.batch_no === 'EARLY-EXP');
    const lateAfter = fefoBatches.data.find((b) => b.batch_no === 'LATE-EXP');
    assert.strictEqual(Number(earlyAfter.remaining_qty), 4, `توقع: الدفعة الأقرب انتهاءً (EARLY-EXP) هي التي نُقص منها (المتبقي الفعلي: ${earlyAfter.remaining_qty})`);
    assert.strictEqual(Number(lateAfter.remaining_qty), 10, 'توقع: الدفعة الأبعد انتهاءً (LATE-EXP) لم تُمَس إطلاقاً');

    // 2) Expiry block: a batch already expired, sold explicitly by a CASHIER-role user (not
    //    admin) must be rejected; the same sale by an admin (override) must succeed.
    const expiredItem = await json('POST', '/inventory/items', { name: 'صنف منتهي اختبار', unit: 'قطعة', isStockTracked: true, price: 20, taxable: true, usesBatches: true }, token);
    const expiredBatch = await json('POST', '/units/batches', { itemId: expiredItem.data.id, warehouseId, batchNo: 'EXPIRED-1', originalQty: 5, unitCost: 5, expiryDate: '2020-01-01', date: '2026-01-10' }, token);
    assert.strictEqual(expiredBatch.status, 201);
    const blockedSale = await json('POST', '/pos/checkout', { cashierId: cashierOwnCashierId, warehouseId, payMethod: 'cash', payMethodLabel: 'نقدي', items: [{ itemId: expiredItem.data.id, qty: 1, batchId: expiredBatch.data.id }] }, cashierToken);
    assert.strictEqual(blockedSale.status, 400, `توقع: منع كاشير عادي من البيع من دفعة منتهية (الفعلي: ${blockedSale.status})`);
    const overriddenSale = await json('POST', '/pos/checkout', { cashierId, warehouseId, payMethod: 'cash', payMethodLabel: 'نقدي', items: [{ itemId: expiredItem.data.id, qty: 1, batchId: expiredBatch.data.id }] }, token);
    assert.strictEqual(overriddenSale.status, 201, 'توقع: المدير يمكنه تجاوز منع الدفعة المنتهية');

    // 3) Real stock reservation: reserve 7 of 10 for customer A; a sale to a DIFFERENT customer
    //    for more than the 3 actually available must be blocked; a sale back to customer A
    //    (fulfilling their own reservation) must succeed even though it exceeds "available".
    const reservedItem = await json('POST', '/inventory/items', { name: 'صنف محجوز اختبار', unit: 'قطعة', isStockTracked: true, price: 30, taxable: true }, token);
    await json('POST', `/inventory/items/${reservedItem.data.id}/receive`, { warehouseId, qty: 10, unitCost: 10, moveDate: '2026-01-10' }, token);
    const customerA = await json('POST', '/customers', { name: 'عميل الحجز أ' }, token);
    const customerB = await json('POST', '/customers', { name: 'عميل الحجز ب' }, token);
    const reservation = await json('POST', '/stock-reservations', { itemId: reservedItem.data.id, warehouseId, qty: 7, heldForEntityId: customerA.data.id }, token);
    assert.strictEqual(reservation.status, 201, 'توقع: إنشاء حجز مخزون فعلي ينجح');
    const availableNow = await json('GET', `/stock-reservations/available/${reservedItem.data.id}/${warehouseId}`, undefined, token);
    assert.strictEqual(availableNow.data.available, 3, `توقع: المتاح = 10 - 7 = 3 (الفعلي: ${availableNow.data.available})`);
    const blockedByReservation = await json('POST', '/pos/checkout', { cashierId, warehouseId, payMethod: 'cash', payMethodLabel: 'نقدي', items: [{ itemId: reservedItem.data.id, qty: 5 }], customerId: customerB.data.id }, token);
    assert.strictEqual(blockedByReservation.status, 400, `توقع: منع بيع 5 لعميل آخر بينما المتاح فعلياً 3 فقط (الفعلي: ${blockedByReservation.status})`);
    const fulfillOwnReservation = await json('POST', '/pos/checkout', { cashierId, warehouseId, payMethod: 'cash', payMethodLabel: 'نقدي', items: [{ itemId: reservedItem.data.id, qty: 7 }], customerId: customerA.data.id }, token);
    assert.strictEqual(fulfillOwnReservation.status, 201, 'توقع: بيع 7 لصاحب الحجز نفسه ينجح رغم أن "المتاح" للآخرين كان 3 فقط');
    const reservationsAfterFulfill = await json('GET', `/stock-reservations?itemId=${reservedItem.data.id}&warehouseId=${warehouseId}&status=active`, undefined, token);
    assert.strictEqual(reservationsAfterFulfill.data.length, 0, 'توقع: الحجز أصبح "مُنجَز" (غير نشط) بعد تسليمه بالكامل لصاحبه');

    // 4) Sales-order reserve_stock wiring: approving a reserve_stock order must create a real
    //    reservation; invoicing it must fulfill (release) that reservation automatically.
    const soItem = await json('POST', '/inventory/items', { name: 'صنف أمر بيع محجوز اختبار', unit: 'قطعة', isStockTracked: true, price: 40, taxable: true }, token);
    await json('POST', `/inventory/items/${soItem.data.id}/receive`, { warehouseId, qty: 20, unitCost: 15, moveDate: '2026-01-10' }, token);
    const customerSo = await json('POST', '/customers', { name: 'عميل أمر البيع المحجوز' }, token);
    const salesOrder = await json('POST', '/sales-orders', {
      customerEntityId: customerSo.data.id, orderDate: '2026-01-12', warehouseId, reserveStock: true,
      lines: [{ itemId: soItem.data.id, qty: 8, unitPrice: 40, taxStatus: 'subject' }],
    }, token);
    assert.strictEqual(salesOrder.status, 201, 'توقع: إنشاء أمر بيع بحجز مخزون مع تحديد مستودع ينجح');
    const approveSo = await json('POST', `/sales-orders/${salesOrder.data.id}/approve`, undefined, token);
    assert.strictEqual(approveSo.status, 200);
    const reservationsAfterApprove = await json('GET', `/stock-reservations?itemId=${soItem.data.id}&warehouseId=${warehouseId}&status=active`, undefined, token);
    assert.strictEqual(reservationsAfterApprove.data.length, 1, 'توقع: اعتماد أمر البيع أنشأ حجزاً فعلياً واحداً');
    assert.strictEqual(Number(reservationsAfterApprove.data[0].qty), 8, 'توقع: كمية الحجز = كمية سطر الأمر (8)');
    const cashiersForInvoice = await json('GET', '/sales-invoices/cashiers', undefined, token);
    const invoiceFromOrder = await json('POST', `/sales-invoices/from-order/${salesOrder.data.id}`, { cashierId: cashiersForInvoice.data[0].id, payMethod: 'credit_customer' }, token);
    assert.strictEqual(invoiceFromOrder.status, 201, 'توقع: فوترة أمر البيع المحجوز تنجح');
    const reservationsAfterInvoice = await json('GET', `/stock-reservations?itemId=${soItem.data.id}&warehouseId=${warehouseId}&status=active`, undefined, token);
    assert.strictEqual(reservationsAfterInvoice.data.length, 0, 'توقع: الفوترة حرّرت (أنجزت) الحجز تلقائياً دون أي خطوة إضافية');

    // 5) Serial numbers: register one, sell it, confirm it flips to 'sold' and links to the
    //    invoice line; return it and confirm it flips back to 'in_stock'.
    const serialItem = await json('POST', '/inventory/items', { name: 'صنف تسلسلي اختبار', unit: 'قطعة', isStockTracked: true, price: 500, taxable: true, tracksSerials: true }, token);
    await json('POST', `/inventory/items/${serialItem.data.id}/receive`, { warehouseId, qty: 1, unitCost: 300, moveDate: '2026-01-10' }, token);
    const serial = await json('POST', '/serials', { itemId: serialItem.data.id, serialNo: 'SN-0001', warehouseId }, token);
    assert.strictEqual(serial.status, 201);
    const serialSale = await json('POST', '/pos/checkout', { cashierId, warehouseId, payMethod: 'cash', payMethodLabel: 'نقدي', items: [{ itemId: serialItem.data.id, qty: 1, serialNo: 'SN-0001' }] }, token);
    assert.strictEqual(serialSale.status, 201);
    let serialSearch = await json('GET', '/serials/search?q=SN-0001', undefined, token);
    assert.strictEqual(serialSearch.data[0].status, 'sold', 'توقع: الرقم التسلسلي أصبح "مباع" بعد البيع');
    const serialReturn = await json('POST', `/pos/invoices/${serialSale.data.id}/return`, { lines: [{ itemId: serialItem.data.id, qty: 1 }] }, token);
    assert.strictEqual(serialReturn.status, 201, 'توقع: إرجاع الصنف التسلسلي ينجح');
    serialSearch = await json('GET', '/serials/search?q=SN-0001', undefined, token);
    assert.strictEqual(serialSearch.data[0].status, 'in_stock', 'توقع: الرقم التسلسلي يعود "في المخزون" بعد الإرجاع');

    // 6) Waste document: draft -> post, with a correctly balanced Dr 5950 / Cr 1200 entry, and
    //    the item's stock actually reduced.
    const wasteItem = await json('POST', '/inventory/items', { name: 'صنف هالك اختبار', unit: 'قطعة', isStockTracked: true, price: 50, taxable: true }, token);
    await json('POST', `/inventory/items/${wasteItem.data.id}/receive`, { warehouseId, qty: 20, unitCost: 8, moveDate: '2026-01-10' }, token);
    const reasons = await json('GET', '/waste/reasons', undefined, token);
    const damagedReason = reasons.data.find((r) => r.label === 'تالف');
    assert.ok(damagedReason, 'توقع: أسباب الهالك الافتراضية مزروعة ضمن البذور');
    const wasteDoc = await json('POST', '/waste', { docDate: '2026-01-15', warehouseId, reasonId: damagedReason.id, lines: [{ itemId: wasteItem.data.id, qty: 5 }] }, token);
    assert.strictEqual(wasteDoc.status, 201);
    const wastePosted = await json('POST', `/waste/${wasteDoc.data.id}/post`, undefined, token);
    assert.strictEqual(wastePosted.status, 200, 'توقع: ترحيل مستند الهالك ينجح');
    assert.strictEqual(wastePosted.data.totalValue, 40, `توقع: قيمة الهالك = 5 × 8 = 40 (الفعلي: ${wastePosted.data.totalValue})`);
    const wasteItemsList = await json('GET', '/inventory/items', undefined, token);
    const wasteItemAfter = wasteItemsList.data.find((i) => i.id === wasteItem.data.id);
    assert.strictEqual(wasteItemAfter.totalQty, 15, `توقع: رصيد صنف الهالك = 20 - 5 = 15 (الفعلي: ${wasteItemAfter.totalQty})`);

    // 7) Journal balance + inventory-vs-trial-balance tie-out after everything above.
    const tb = await json('GET', '/reports/trial-balance', undefined, token);
    assert.strictEqual(tb.data.balanced, true, 'توقع: ميزان المراجعة متوازن بعد كل عمليات هذه المرحلة');
    const invAccountRow = tb.data.rows.find((r) => r.code === '1200');
    const invAccountNet = invAccountRow.debit - invAccountRow.credit;
    const valuation = await json('GET', '/reports/inventory/stock-valuation', undefined, token);
    assert.ok(Math.abs(valuation.data.totalValue - invAccountNet) < 0.5, `توقع: قيمة المخزون في التقرير (${valuation.data.totalValue}) تطابق رصيد حساب المخزون 1200 (${invAccountNet})`);

    // 8) Regression: the brand-new Phase-2 report endpoints must return sane, non-crashing data.
    const batchBalanceReport = await json('GET', '/reports/inventory/batch-balance', undefined, token);
    assert.strictEqual(batchBalanceReport.status, 200);
    assert.ok(batchBalanceReport.data.some((r) => r.batch_no === 'LATE-EXP'), 'توقع: تقرير أرصدة الدفعات يُظهر الدفعة غير المستنفدة');
    const wasteReport = await json('GET', '/reports/inventory/waste-by-reason', undefined, token);
    assert.strictEqual(wasteReport.status, 200);
    assert.ok(wasteReport.data.some((r) => r.value === 40), 'توقع: تقرير الهالك حسب السبب يُظهر قيمة المستند المُرحَّل (40)');

    console.log('✓ 1/8 — اختيار FEFO التلقائي (الأقرب انتهاءً أولاً) عند عدم تحديد دفعة');
    console.log('✓ 2/8 — منع كاشير عادي من البيع من دفعة منتهية، مع إمكانية تجاوز المدير لذلك');
    console.log('✓ 3/8 — حجز مخزون حقيقي: المتاح = الرصيد − المحجوز، ومنع البيع للغير، وتسليم صاحب الحجز');
    console.log('✓ 4/8 — حجز أمر البيع الفعلي عند الاعتماد، وتحريره تلقائياً عند الفوترة');
    console.log('✓ 5/8 — الأرقام التسلسلية: البيع يُسجَّل "مباع"، والإرجاع يعيدها "في المخزون"');
    console.log('✓ 6/8 — مستند هالك: ترحيل بقيد متوازن وخفض صحيح للمخزون');
    console.log('✓ 7/8 — ميزان المراجعة متوازن وتطابق قيمة المخزون مع حساب 1200');
    console.log('✓ 8/8 — تقارير المرحلة الجديدة (أرصدة الدفعات، الهالك حسب السبب) تعمل دون أخطاء');
    console.log('\nكل اختبارات المرحلة الثانية من "البنية التحتية المشتركة" نجحت.');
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
