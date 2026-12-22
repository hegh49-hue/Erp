// End-to-end proof for the supplier purchasing cycle (migration 033 + routes/purchase*.js):
// quote request -> supplier quote -> requisition -> purchase order -> purchase invoice ->
// purchase return -> supplier payment allocation -> cancellations. Unlike
// test-item-deletion.js (which rolls back one DB transaction), this scenario spans many
// independently-committed HTTP requests — exactly like the app actually runs — so instead it
// boots the real server against a throwaway SQLite file in the OS temp directory and deletes
// that file when done, leaving the real dev database untouched. Re-runnable any time:
// `node scripts/test-purchasing-cycle.js`.
const path = require('path');
const os = require('os');
const fs = require('fs');
const assert = require('assert');

const tmpDbPath = path.join(os.tmpdir(), `erp-test-purchasing-${Date.now()}-${process.pid}.db`);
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

    const wh = await json('POST', '/inventory/warehouses', { name: 'مستودع الاختبار' }, token);
    const item = await json('POST', '/inventory/items', { name: 'صنف الاختبار', sku: 'T-1', unit: 'قطعة', isStockTracked: true, salePrice: 50, purchasePrice: 20 }, token);
    const supplier = await json('POST', '/suppliers', { name: 'مورد الاختبار', paymentTerms: 'net30' }, token);
    const { id: warehouseId } = wh.data;
    const { id: itemId } = item.data;
    const { id: supplierId } = supplier.data;

    // 1) requisition -> approve -> convert to quote request -> supplier quote -> select
    const req1 = await json('POST', '/purchase-requisitions', { requestDate: '2026-01-10', warehouseId, lines: [{ itemId, qty: 10 }] }, token);
    assert.strictEqual(req1.data.number.split('-')[0], 'PR', 'توقع: رقم طلب شراء داخلي بادئته PR');
    const approveReq = await json('POST', `/purchase-requisitions/${req1.data.id}/approve`, undefined, token);
    assert.strictEqual(approveReq.data.status, 'approved');
    const rfq = await json('POST', `/purchase-requisitions/${req1.data.id}/convert-to-quote-request`, undefined, token);
    assert.strictEqual(rfq.data.warehouse_id, warehouseId, 'توقع: طلب عرض السعر يرث المستودع من طلب الشراء الداخلي');
    const quote = await json('POST', `/purchase-quote-requests/${rfq.data.id}/quotes`, { supplierEntityId: supplierId, quoteDate: '2026-01-10', lines: [{ itemId, qty: 10, unitPrice: 20, taxStatus: 'subject' }] }, token);
    await json('POST', `/purchase-quote-requests/quotes/${quote.data.id}/select`, undefined, token);

    // 2) PO from quote (must inherit warehouse from the quote request) -> approve
    const po = await json('POST', `/purchase-orders/from-quote/${quote.data.id}`, undefined, token);
    assert.strictEqual(po.data.warehouse_id, warehouseId, 'توقع: أمر الشراء يرث المستودع من طلب عرض السعر عند عدم تحديده صراحة');
    await json('POST', `/purchase-orders/${po.data.id}/approve`, undefined, token);

    // 3) invoice from order -> due_date from supplier's net30 terms -> post (first number)
    const inv1 = await json('POST', `/purchase-invoices/from-order/${po.data.id}`, {}, token);
    assert.strictEqual(inv1.data.subtotal, 200, 'توقع: 10×20 = 200');
    assert.strictEqual(inv1.data.tax_total, 30, 'توقع: 15% من 200 = 30 (لا تبقى صفر خطأً)');
    assert.strictEqual(inv1.data.total, 230);
    const expectedDue = new Date('2026-01-10T00:00:00Z'); expectedDue.setUTCDate(expectedDue.getUTCDate() + 30);
    assert.strictEqual(inv1.data.due_date, expectedDue.toISOString().slice(0, 10), 'توقع: تاريخ الاستحقاق = تاريخ الفاتورة + 30 يوماً (net30)');

    const qtyBefore = (await json('GET', '/inventory/items', undefined, token)).data.find((i) => i.id === itemId).totalQty;
    const posted1 = await json('POST', `/purchase-invoices/${inv1.data.id}/post`, undefined, token);
    assert.strictEqual(posted1.status, 200);
    assert.strictEqual(posted1.data.number, 'PINV-2026-000001', 'توقع: أول رقم فاتورة مرحَّلة');
    const qtyAfter = (await json('GET', '/inventory/items', undefined, token)).data.find((i) => i.id === itemId).totalQty;
    assert.strictEqual(qtyAfter, qtyBefore + 10, 'توقع: استلام 10 وحدات زاد المخزون');

    let tb = await json('GET', '/reports/trial-balance', undefined, token);
    assert.strictEqual(tb.data.balanced, true, 'توقع: ميزان المراجعة متوازن بعد ترحيل الفاتورة');

    // 4) gapless-at-posting: a draft created then deleted WITHOUT posting must not consume a number
    const draft = await json('POST', '/purchase-invoices', { supplierEntityId: supplierId, invoiceDate: '2026-01-10', warehouseId, lines: [{ itemId, qty: 1, unitCost: 5, taxStatus: 'subject' }] }, token);
    const delDraft = await json('DELETE', `/purchase-invoices/${draft.data.id}`, undefined, token);
    assert.strictEqual(delDraft.status, 204);
    const draft2 = await json('POST', '/purchase-invoices', { supplierEntityId: supplierId, invoiceDate: '2026-01-10', warehouseId, lines: [{ itemId, qty: 1, unitCost: 5, taxStatus: 'subject' }] }, token);
    const posted2 = await json('POST', `/purchase-invoices/${draft2.data.id}/post`, undefined, token);
    assert.strictEqual(posted2.data.number, 'PINV-2026-000002', 'توقع: لا فجوة في الترقيم رغم حذف مسودة لم تُرحَّل');

    // 5) partial payment WITH invoice allocation
    const payment = await json('POST', `/suppliers/${supplierId}/payments`, { amount: 100, paymentAccountCode: '1010', entryDate: '2026-01-10', allocations: [{ invoiceId: inv1.data.id, amount: 100 }] }, token);
    assert.ok(payment.status === 200 || payment.status === 201, JSON.stringify(payment.data));
    const afterPay = await json('GET', `/purchase-invoices/${inv1.data.id}`, undefined, token);
    assert.strictEqual(afterPay.data.remaining, 130, 'توقع: 230 - 100 = 130 بعد السداد الجزئي');

    // 6) partial return against the first invoice, referencing its own line
    const srcLineId = afterPay.data.lines[0].id;
    const ret = await json('POST', '/purchase-returns', { sourceInvoiceId: inv1.data.id, returnDate: '2026-01-11', reason: 'تالف', lines: [{ itemId, qty: 2, sourceInvoiceLineId: srcLineId }] }, token);
    assert.strictEqual(ret.data.subtotal, 40, 'توقع: 2×20 = 40');
    assert.strictEqual(ret.data.tax_total, 6);
    const retPosted = await json('POST', `/purchase-returns/${ret.data.id}/post`, undefined, token);
    assert.strictEqual(retPosted.data.number, 'PRET-2026-000001');

    const afterReturn = await json('GET', `/purchase-invoices/${inv1.data.id}`, undefined, token);
    assert.strictEqual(afterReturn.data.remaining, 84, 'توقع: 230 - 46 (مردود) - 100 (سداد) = 84');

    tb = await json('GET', '/reports/trial-balance', undefined, token);
    assert.strictEqual(tb.data.balanced, true, 'توقع: ميزان المراجعة متوازن بعد ترحيل المردود');

    // 7) net purchases = invoices - returns (posted only), account for the whole supplier
    const netPurchases = await json('GET', '/reports/suppliers/net-purchases', undefined, token);
    const row = netPurchases.data.find((r) => r.key === supplierId);
    assert.ok(row, 'توقع: صف صافي المشتريات لهذا المورّد موجود');
    assert.strictEqual(row.invSubtotal, 205, 'توقع: فاتورتان 200 + 5');
    assert.strictEqual(row.retSubtotal, 40);
    assert.strictEqual(row.netBeforeTax, 165, 'توقع: صافي المشتريات قبل الضريبة = 205 - 40');
    assert.strictEqual(row.netAfterTax, Math.round((235.75 - 46) * 100) / 100, 'توقع: صافي المشتريات بعد الضريبة = 235.75 - 46');

    // 8) cancel blocked while a payment allocation still references the invoice
    const cancelBlocked = await json('POST', `/purchase-invoices/${inv1.data.id}/cancel`, undefined, token);
    assert.strictEqual(cancelBlocked.status, 409, 'توقع: منع إلغاء فاتورة سُدِّد عليها مبلغ');

    // 9) cancel the return (no allocation guard) -> reversing entry, stock/remaining revert
    const retCancel = await json('POST', `/purchase-returns/${ret.data.id}/cancel`, undefined, token);
    assert.strictEqual(retCancel.status, 200);
    const afterRetCancel = await json('GET', `/purchase-invoices/${inv1.data.id}`, undefined, token);
    assert.strictEqual(afterRetCancel.data.remaining, 130, 'توقع: رجوع المتبقي إلى 130 بعد إلغاء المردود');

    tb = await json('GET', '/reports/trial-balance', undefined, token);
    assert.strictEqual(tb.data.balanced, true, 'توقع: ميزان المراجعة متوازن بعد إلغاء المردود (قيد عكسي لا حذف)');

    // 10) statement/aging reconciliation: supplier balance (trial balance) must equal the sum
    //     of open invoices' remaining, and the aging buckets must sum to the same figure.
    const supplierDoc = await json('GET', `/suppliers/${supplierId}`, undefined, token);
    const openInvoices = await json('GET', `/suppliers/${supplierId}/open-invoices`, undefined, token);
    const openSum = Math.round(openInvoices.data.reduce((s, r) => s + r.remaining, 0) * 100) / 100;
    assert.strictEqual(openSum, Math.round(-supplierDoc.data.balance * 100) / 100, 'توقع: مجموع المتبقي على الفواتير المفتوحة = رصيد المورّد في ميزان المراجعة');

    const aging = await json('GET', '/reports/suppliers/invoice-aging', undefined, token);
    const supplierAging = aging.data.suppliers.find((s) => s.supplierId === supplierId);
    const bucketSum = Math.round(Object.values(supplierAging.buckets).reduce((s, v) => s + v, 0) * 100) / 100;
    assert.strictEqual(bucketSum, supplierAging.total, 'توقع: مجموع خانات أعمار الديون = إجمالي رصيد المورّد في التقرير');
    assert.strictEqual(supplierAging.total, openSum, 'توقع: إجمالي أعمار الديون = رصيد الحساب في ميزان المراجعة');

    console.log('✓ 1/10 — رقم طلب الشراء الداخلي + موافقة + تحويل لطلب عرض سعر يرث المستودع');
    console.log('✓ 2/10 — أمر الشراء من عرض سعر محدَّد يرث المستودع من طلب العرض');
    console.log('✓ 3/10 — فاتورة من أمر شراء: حساب صحيح (subtotal/tax/total) وتاريخ استحقاق صحيح (net30) واستلام المخزون');
    console.log('✓ 4/10 — ميزان المراجعة متوازن بعد ترحيل الفاتورة');
    console.log('✓ 5/10 — ترقيم بلا ثغرات رغم حذف مسودة لم تُرحَّل');
    console.log('✓ 6/10 — سداد جزئي مع تخصيص على فاتورة محددة يُنقص المتبقي بشكل صحيح');
    console.log('✓ 7/10 — مردود جزئي من فاتورة مرجعية: حساب صحيح ومتبقي صحيح بعده');
    console.log('✓ 8/10 — صافي المشتريات = فواتير - مردودات (مرحَّلة فقط) قبل وبعد الضريبة');
    console.log('✓ 9/10 — منع إلغاء فاتورة سُدِّد عليها مبلغ؛ إلغاء المردود بقيد عكسي يُعيد الحالة بدقة');
    console.log('✓ 10/10 — كشف حساب المورّد/أعمار الديون يطابقان رصيد الحساب في ميزان المراجعة');
    console.log('\nكل الاختبارات العشرة نجحت.');
  } finally {
    server.close();
    require('../src/services/scheduler').stop();
    require('../src/services/backupScheduler').stop();
    cleanupDbFiles();
  }
}

run()
  .then(() => process.exit(0))
  .catch((err) => { console.error('FAILED:', err); cleanupDbFiles(); process.exit(1); });
