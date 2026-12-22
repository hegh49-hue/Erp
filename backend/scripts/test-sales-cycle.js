// End-to-end proof for the customer sales cycle (migration 034 + routes/salesQuotes.js,
// salesOrders.js, salesInvoices.js, salesReturns.js, customers.js's receipts/open-invoices) —
// same harness as test-purchasing-cycle.js: boots the real server against a throwaway SQLite
// file in the OS temp directory and deletes it when done, leaving the real dev database
// untouched. Also proves the services/posCheckout.js extraction left the existing till
// checkout/return behavior unchanged (a plain cash sale, independent of this new cycle).
// Re-runnable any time: `node scripts/test-sales-cycle.js`.
const path = require('path');
const os = require('os');
const fs = require('fs');
const assert = require('assert');

const tmpDbPath = path.join(os.tmpdir(), `erp-test-sales-${Date.now()}-${process.pid}.db`);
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
    const item = await json('POST', '/inventory/items', { name: 'صنف اختبار البيع', sku: 'TS-1', category: 'عام', unit: 'قطعة', isStockTracked: true, price: 100, taxable: true }, token);
    const { id: warehouseId } = wh.data;
    const { id: itemId } = item.data;
    await json('POST', `/inventory/items/${itemId}/receive`, { warehouseId, qty: 50, unitCost: 40, moveDate: '2026-01-10' }, token);
    const cashier = await json('POST', '/pos/cashiers', { name: 'كاشير الاختبار' }, token);
    const customer = await json('POST', '/customers', { name: 'عميل الاختبار' }, token);
    const { id: cashierId } = cashier.data;
    const { id: customerId } = customer.data;

    // 1) regression: a plain cash till sale must behave exactly as before the performCheckout
    //    extraction — independent of this new cycle, no source_order_id, no due_date, has a QR.
    const cashSale = await json('POST', '/pos/checkout', { cashierId, warehouseId, payMethod: 'cash', payMethodLabel: 'نقدي', items: [{ itemId, qty: 2 }] }, token);
    assert.strictEqual(cashSale.data.total, 200, 'توقع: بيع نقدي عادي 2×100=200 دون أي تغيير بعد استخراج performCheckout');
    assert.ok(cashSale.data.qr_base64, 'توقع: رمز ZATCA موجود على البيع النقدي العادي');
    assert.strictEqual(cashSale.data.due_date, null, 'توقع: لا تاريخ استحقاق لبيع نقدي');
    assert.strictEqual(cashSale.data.source_order_id, null, 'توقع: لا أمر بيع مصدر لفاتورة كاشير عادية');

    // 2) customer quote WITH a 10% header discount -> accept -> convert to order: the discount
    //    must survive into the order's own line amounts (sales_orders has no header discount
    //    field of its own, mirroring purchase_orders).
    const quote = await json('POST', '/sales-quotes', { customerEntityId: customerId, quoteDate: '2026-01-10', warehouseId, discountPercent: 10, lines: [{ itemId, qty: 5, unitPrice: 100, taxStatus: 'subject' }] }, token);
    assert.strictEqual(quote.data.subtotal, 450, 'توقع: 5×100 خصم 10% = 450');
    assert.strictEqual(quote.data.tax_total, 67.5);
    assert.strictEqual(quote.data.total, 517.5);
    await json('POST', `/sales-quotes/${quote.data.id}/send`, undefined, token);
    await json('POST', `/sales-quotes/${quote.data.id}/accept`, undefined, token);
    const order = await json('POST', `/sales-quotes/${quote.data.id}/convert-to-order`, { orderDate: '2026-01-10' }, token);
    const orderDetail = await json('GET', `/sales-orders/${order.data.id}`, undefined, token);
    assert.strictEqual(orderDetail.data.lines[0].line_total, 517.5, 'توقع: خصم العرض 10% محفوظ داخل سطر أمر البيع (450+67.5=517.5) لا يضيع عند التحويل');

    await json('POST', `/sales-orders/${order.data.id}/approve`, undefined, token);

    // 3) invoice from order: must carry the order's own discounted/taxed price, not the
    //    catalog's current item.price re-applied — and must decrement stock + set due_date.
    const qtyBefore = (await json('GET', '/inventory/items', undefined, token)).data.find((i) => i.id === itemId).totalQty;
    const invoice = await json('POST', `/sales-invoices/from-order/${order.data.id}`, { cashierId, payMethod: 'credit_customer' }, token);
    assert.strictEqual(invoice.status, 201);
    assert.strictEqual(invoice.data.total, 517.5, 'توقع: فاتورة المبيعات تساوي إجمالي أمر البيع بالضبط رغم الخصم');
    assert.strictEqual(invoice.data.source_order_id, order.data.id);
    assert.ok(invoice.data.due_date, 'توقع: تاريخ استحقاق لفاتورة آجلة على عميل');
    assert.ok(invoice.data.qr_base64, 'توقع: رمز ZATCA على فاتورة المبيعات الجديدة');
    const qtyAfter = (await json('GET', '/inventory/items', undefined, token)).data.find((i) => i.id === itemId).totalQty;
    assert.strictEqual(qtyAfter, qtyBefore - 5, 'توقع: نقص المخزون بالكمية المفوترة فعلاً');

    const orderAfter = await json('GET', `/sales-orders/${order.data.id}`, undefined, token);
    assert.strictEqual(orderAfter.data.status, 'invoiced', 'توقع: الأمر أصبح مفوتراً بالكامل');

    let tb = await json('GET', '/reports/trial-balance', undefined, token);
    assert.strictEqual(tb.data.balanced, true, 'توقع: ميزان المراجعة متوازن بعد فاتورة المبيعات');

    // 4) partial return (2 of 5 units) referencing the invoice.
    const returnable = await json('GET', `/sales-returns/returnable/${invoice.data.id}`, undefined, token);
    assert.strictEqual(returnable.data.lines[0].remainingQty, 5);
    const ret = await json('POST', `/sales-returns/from-invoice/${invoice.data.id}`, { lines: [{ itemId, qty: 2 }], reason: 'تالف' }, token);
    assert.strictEqual(ret.status, 201);
    assert.ok(Math.abs(ret.data.total - 207) < 0.01, 'توقع: مردود وحدتين بالسعر الفعلي بعد الخصم (2×103.5=207)');
    assert.strictEqual(ret.data.return_reason, 'تالف');
    assert.ok(ret.data.qr_base64, 'توقع: رمز ZATCA على مردود المبيعات أيضاً (كان مفقوداً قبل هذا الإصلاح)');

    const invAfterReturn = await json('GET', `/sales-invoices/${invoice.data.id}`, undefined, token);
    assert.ok(Math.abs(invAfterReturn.data.remaining - (517.5 - 207)) < 0.01, 'توقع: المتبقي = 517.5 - 207 = 310.5 بعد المردود الجزئي');

    // 5) partial receipt allocated against this specific invoice.
    const receipt = await json('POST', `/customers/${customerId}/receipts`, { amount: 100, receiptAccountCode: '1010', entryDate: '2026-01-10', allocations: [{ invoiceId: invoice.data.id, amount: 100 }] }, token);
    assert.ok(receipt.status === 200 || receipt.status === 201);
    const invAfterReceipt = await json('GET', `/sales-invoices/${invoice.data.id}`, undefined, token);
    assert.ok(Math.abs(invAfterReceipt.data.remaining - (517.5 - 207 - 100)) < 0.01, 'توقع: المتبقي = 310.5 - 100 = 210.5 بعد السداد الجزئي');

    tb = await json('GET', '/reports/trial-balance', undefined, token);
    assert.strictEqual(tb.data.balanced, true, 'توقع: ميزان المراجعة متوازن بعد المردود والسداد الجزئيين');

    // 6) statement/aging reconciliation: customer balance (trial balance) must equal the sum of
    //    open invoices' remaining, and the real due-date aging buckets must sum to the same figure.
    const customerDoc = await json('GET', `/customers/${customerId}`, undefined, token);
    const openInvoices = await json('GET', `/customers/${customerId}/open-invoices`, undefined, token);
    const openSum = Math.round(openInvoices.data.reduce((s, r) => s + r.remaining, 0) * 100) / 100;
    assert.strictEqual(openSum, Math.round(customerDoc.data.balance * 100) / 100, 'توقع: مجموع المتبقي على فواتير العميل المفتوحة = رصيد العميل في ميزان المراجعة');

    const aging = await json('GET', '/reports/customers/invoice-aging', undefined, token);
    const customerAging = aging.data.customers.find((c) => c.customerId === customerId);
    const bucketSum = Math.round(Object.values(customerAging.buckets).reduce((s, v) => s + v, 0) * 100) / 100;
    assert.strictEqual(bucketSum, customerAging.total, 'توقع: مجموع خانات أعمار ديون العميل = إجماليه في التقرير');
    assert.strictEqual(customerAging.total, openSum, 'توقع: إجمالي أعمار الديون = رصيد الحساب في ميزان المراجعة');

    console.log('✓ 1/8 — بيع نقدي عادي عبر الكاشير دون أي تغيير سلوكي بعد استخراج performCheckout (انحدار)');
    console.log('✓ 2/8 — عرض سعر بخصم رأسي 10% يُحفظ بشكل صحيح داخل سطور أمر البيع عند التحويل');
    console.log('✓ 3/8 — فاتورة مبيعات من أمر: تحافظ على السعر/الخصم/الضريبة المتفق عليها، تُنقص المخزون، تُصدر QR وتاريخ استحقاق');
    console.log('✓ 4/8 — ميزان المراجعة متوازن بعد فاتورة المبيعات');
    console.log('✓ 5/8 — مردود جزئي من فاتورة مرجعية: حساب صحيح، سبب محفوظ، QR مُصدر (إصلاح ثغرة سابقة)');
    console.log('✓ 6/8 — سداد جزئي مع تخصيص على فاتورة محددة يُنقص المتبقي بشكل صحيح');
    console.log('✓ 7/8 — ميزان المراجعة متوازن بعد المردود والسداد');
    console.log('✓ 8/8 — كشف حساب العميل/أعمار الديون الحقيقية يطابقان رصيد الحساب في ميزان المراجعة');
    console.log('\nكل الاختبارات الثمانية نجحت.');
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
