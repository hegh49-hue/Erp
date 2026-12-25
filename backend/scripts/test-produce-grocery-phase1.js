// متجر الخضار والفواكه والبهارات (طلب D) — المرحلة 1. يثبت فقط الأجزاء الجديدة فعلياً
// (migration 042 + هذه المرحلة): خصم نسبة الفاقد التقديري عند الشراء من الكمية الفعلية
// الداخلة للمخزون مع رفع تكلفة الوحدة بنفس القيمة الإجمالية (بلا أي أثر على إجمالي الفاتورة/
// الذمم الدائنة)، مسار المشتريات النقدية السريعة من السوق (فاتورة عادية ببنود غير خاضعة
// للضريبة + سداد فوري نقدي من صندوق كاشير محدَّد عبر توسيع /suppliers/:id/payments)، واستبعاد
// هذه الفواتير تلقائياً من تقرير ضريبة المدخلات لأن tax_total=0 أصلاً (بلا أي كود استبعاد
// إضافي)، وحقول الصنف الجديدة (صورة/شبكة بيع سريعة/وزن تعبئة). كل ما عدا ذلك (الوحدات،
// قوائم الأسعار، كشف حساب العملاء) موجود أصلاً وعام تماماً — لا يُعاد اختباره هنا.
const path = require('path');
const os = require('os');
const fs = require('fs');
const assert = require('assert');

const tmpDbPath = path.join(os.tmpdir(), `erp-test-produce1-${Date.now()}-${process.pid}.db`);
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
    assert.strictEqual(login.status, 200);
    const token = login.data.token;

    const compUpdate = await json('PUT', '/settings/company', { name: 'منشأة الخضار والفواكه للاختبار', vatNumber: '300000000000004', businessType: 'produce' }, token);
    assert.strictEqual(compUpdate.status, 200, JSON.stringify(compUpdate.data));
    const wh = await json('POST', '/inventory/warehouses', { name: 'مستودع الخضار' }, token);
    const { id: warehouseId } = wh.data;
    const cashier = await json('POST', '/pos/cashiers', { name: 'كاشير السوق' }, token);
    const { id: cashierId } = cashier.data;
    const units = await json('GET', '/units', undefined, token);
    const kg = units.data.find((u) => u.code === 'kg');

    // -------- PART A: صنف بصورة + شبكة بيع سريعة + وزن تعبئة + نسبة فاقد 5% --------
    const tomato = await json('POST', '/inventory/items', {
      name: 'طماطم', unit: 'كجم', price: 5, taxable: true, isSellable: true,
      stockUnitId: kg.id, sellUnitId: kg.id,
      image: 'data:image/png;base64,iVBORw0KGgo=', showInQuickSell: true, defaultTareWeight: 0.3, purchaseLossPercent: 5,
    }, token);
    assert.strictEqual(tomato.status, 201, JSON.stringify(tomato.data));
    assert.strictEqual(tomato.data.show_in_quick_sell, 1);
    assert.strictEqual(Number(tomato.data.default_tare_weight), 0.3);
    assert.strictEqual(Number(tomato.data.purchase_loss_percent), 5);
    assert.ok(tomato.data.image);
    const tomatoId = tomato.data.id;

    // قارورة بلا فاقد (التحقق من عدم تأثر الأصناف الاعتيادية إطلاقاً)
    const bottle = await json('POST', '/inventory/items', { name: 'عبوة مياه', unit: 'قطعة', price: 2, taxable: true, isSellable: true }, token);
    const bottleId = bottle.data.id;

    // -------- PART B: نسبة الفاقد عند الشراء — القيمة الإجمالية ثابتة، الكمية/التكلفة تتغيران --------
    const supplier = await json('POST', '/suppliers', { name: 'سوق الجملة' }, token);
    const supplierId = supplier.data.id;

    const inv1 = await json('POST', '/purchase-invoices', {
      supplierEntityId: supplierId, invoiceDate: '2026-01-05', warehouseId,
      lines: [
        { itemId: tomatoId, qty: 100, unitCost: 10, taxStatus: 'subject' }, // متوقع: دخول فعلي 95، تكلفة وحدة ~10.526
        { itemId: bottleId, qty: 50, unitCost: 2, taxStatus: 'subject' },   // بلا فاقد — سلوك معتاد تماماً
      ],
    }, token);
    assert.strictEqual(inv1.status, 201, JSON.stringify(inv1.data));
    const postRes1 = await json('POST', `/purchase-invoices/${inv1.data.id}/post`, {}, token);
    assert.strictEqual(postRes1.status, 200, JSON.stringify(postRes1.data));
    const posted1 = await json('GET', `/purchase-invoices/${inv1.data.id}`, undefined, token);
    // الفاتورة نفسها تبقى محسوبة على الكمية/السعر المفوترين تماماً (بلا أي أثر لنسبة الفاقد)
    assert.strictEqual(Number(posted1.data.subtotal), 100 * 10 + 50 * 2);

    const itemsAfter = await json('GET', '/inventory/items', undefined, token);
    const tomatoAfter = itemsAfter.data.find((i) => i.id === tomatoId);
    const tomatoStock = tomatoAfter.stock.find((s) => s.warehouse_id === warehouseId);
    assert.ok(Math.abs(Number(tomatoStock.qty) - 95) < 0.001, `الكمية الفعلية المتوقعة 95، والفعلية ${tomatoStock.qty}`);
    const expectedUnitCost = 1000 / 95;
    assert.ok(Math.abs(Number(tomatoStock.avg_cost) - expectedUnitCost) < 0.001, `تكلفة الوحدة المتوقعة ${expectedUnitCost}، والفعلية ${tomatoStock.avg_cost}`);
    // القيمة الإجمالية للمخزون المستلم فعلياً تساوي بالضبط المبلغ المفوتَر (95 × 10.526... = 1000) — لا قيمة أُضيفت أو فُقدت محاسبياً
    assert.ok(Math.abs(Number(tomatoStock.qty) * Number(tomatoStock.avg_cost) - 1000) < 0.01);
    const bottleAfter = itemsAfter.data.find((i) => i.id === bottleId);
    const bottleStock = bottleAfter.stock.find((s) => s.warehouse_id === warehouseId);
    assert.strictEqual(Number(bottleStock.qty), 50);
    assert.strictEqual(Number(bottleStock.avg_cost), 2);

    // -------- PART C: مشتريات نقدية سريعة من السوق — بلا ضريبة، سداد فوري نقدي --------
    const cashSupplier = await json('POST', '/suppliers', { name: 'بائع متجول' }, token);
    const cashSupplierId = cashSupplier.data.id;
    const inv2 = await json('POST', '/purchase-invoices', {
      supplierEntityId: cashSupplierId, invoiceDate: '2026-01-06', warehouseId, isCashMarketPurchase: true,
      lines: [{ itemId: tomatoId, qty: 10, unitCost: 8, taxStatus: 'exempt' }],
    }, token);
    assert.strictEqual(inv2.status, 201, JSON.stringify(inv2.data));
    const postRes2 = await json('POST', `/purchase-invoices/${inv2.data.id}/post`, {}, token);
    assert.strictEqual(postRes2.status, 200, JSON.stringify(postRes2.data));
    const posted2 = await json('GET', `/purchase-invoices/${inv2.data.id}`, undefined, token);
    assert.strictEqual(Number(posted2.data.tax_total), 0, 'فاتورة السوق يجب أن تكون بلا ضريبة إطلاقاً');
    const total2 = Number(posted2.data.total);
    assert.strictEqual(total2, 80);

    // سداد نقدي فوري من صندوق الكاشير (بدلاً من البنك فقط كما كان سابقاً)
    const badPay = await json('POST', `/suppliers/${cashSupplierId}/payments`, {
      amount: total2, paymentAccountCode: '1000', entryDate: '2026-01-06', allocations: [{ invoiceId: inv2.data.id, amount: total2 }],
    }, token);
    assert.strictEqual(badPay.status, 400, 'يجب رفض السداد النقدي بلا تحديد الصندوق/الكاشير');
    const pay = await json('POST', `/suppliers/${cashSupplierId}/payments`, {
      amount: total2, paymentAccountCode: '1000', cashierId, entryDate: '2026-01-06',
      allocations: [{ invoiceId: inv2.data.id, amount: total2 }],
    }, token);
    assert.strictEqual(pay.status, 201, JSON.stringify(pay.data));

    const cashSupplierDetail = await json('GET', `/suppliers/${cashSupplierId}`, undefined, token);
    assert.ok(Math.abs(Number(cashSupplierDetail.data.balance ?? 0)) < 0.01, 'يجب أن يكون رصيد المورّد صفراً بعد السداد الفوري الكامل');

    // استبعاد تلقائي من ضريبة المدخلات (بلا أي كود استبعاد خاص — الفاتورة أصلاً بلا ضريبة)
    const inputVat = await json('GET', '/reports/suppliers/input-vat', undefined, token);
    assert.ok(!inputVat.data.invoices.some((r) => r.number === posted2.data.number), 'فاتورة السوق يجب ألا تظهر في تقرير ضريبة المدخلات');

    // -------- PART D: سجل تغيّر الأسعار + التحديث الجماعي السريع (إعادة استخدام — فحص سلامة فقط) --------
    const before = Number(tomato.data.price);
    const bulk = await json('POST', '/price-lists/bulk-update', { priceListId: 'base', itemIds: [tomatoId], mode: 'increase_pct', value: 10 }, token);
    assert.strictEqual(bulk.status, 200, JSON.stringify(bulk.data));
    const history = await json('GET', '/price-lists/base/history', undefined, token);
    assert.ok(history.data.some((h) => h.item_id === tomatoId && Math.abs(Number(h.old_price) - before) < 0.001));

    // -------- PART E: صفر رجوع — الحزمة الكاملة لعشر سكربتات الاختبار السابقة --------
    console.log('كل اختبارات متجر الخضار والفواكه (المرحلة 1) نجحت.');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    cleanupDbFiles();
  }
}

run()
  .then(() => process.exit(0))
  .catch((err) => { console.error('FAILED:', err.stack || err.message); cleanupDbFiles(); process.exit(1); });
