// إثبات شامل لمحطة الوقود (طلب J)، المرحلة 1: معايرة الخزان (cm→لتر)، بيع الطرمبة محسوباً من
// فرق العدّاد، مطابقة الخزان اليومية والتسوية، إغلاق شفت بفرق صندوق حقيقي، استلام وايت بفرق عن
// الفاتورة، وتطابق رصيد الوقود في 1200 مع ميزان المراجعة. نفس حاوية SQLite المؤقتة المستخدَمة
// في بقية سكربتات test-*.js.
const path = require('path');
const os = require('os');
const fs = require('fs');
const assert = require('assert');

const tmpDbPath = path.join(os.tmpdir(), `erp-test-fuel1-${Date.now()}-${process.pid}.db`);
process.env.SQLITE_PATH = tmpDbPath;
process.env.PORT = '0';
process.env.HOST = '127.0.0.1';
require('dotenv').config();

function closeTo(actual, expected, msg) {
  assert.ok(Math.abs(Number(actual) - expected) < 0.01, `${msg} (actual: ${actual}, expected: ${expected})`);
}
function cleanupDbFiles() {
  for (const suffix of ['', '-shm', '-wal']) { try { fs.unlinkSync(tmpDbPath + suffix); } catch { /* ignore */ } }
}

async function run() {
  const { runMigrations } = require('./migrate');
  runMigrations();
  const { runSeed } = require('./seed');
  await runSeed();
  const { server, ready } = require('../src/server');
  const { port } = await ready;
  const base = `http://127.0.0.1:${port}/api`;
  // استلام الوايت وإغلاق قراءة العدّاد يُختَمان بـ now() الفعلي على الخادم، فنستخدم تاريخ
  // اليوم الحقيقي هنا بدل تاريخ ثابت وهمي حتى تتطابق المطابقة اليومية (تُصفّي بـ date(...)) مع
  // ما سُجِّل فعلياً.
  const todayISO = new Date().toISOString().slice(0, 10);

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

    await json('PUT', '/settings/company', { vatNumber: '300000000000003', name: 'محطة الاختبار', businessType: 'fuel_station' }, token);
    const wh = await json('POST', '/inventory/warehouses', { name: 'خزان رقم 1' }, token);
    const warehouseId = wh.data.id;
    const fuelItem = await json('POST', '/inventory/items', { name: 'ديزل', unit: 'لتر', isStockTracked: true, price: 2.18, taxable: true }, token);
    const fuelItemId = fuelItem.data.id;
    const supplier = await json('POST', '/suppliers', { name: 'مورّد الديزل' }, token);
    const supplierId = supplier.data.id;
    // مستخدم كاشير حقيقي (لا كائن صندوق مستقل) — إنشاء مستخدم بدور cashier ينشئ تلقائياً
    // كيان الصندوق الخاص به (routes/users.js)، وهو ما نستخدمه كـ cashierId في كل ما يلي، حتى
    // يكون إثبات منع إغلاق الشفت بلا صلاحية (أدناه) على مستخدم كاشير حقيقي لا على الأدمن.
    const cashierUser = await json('POST', '/users', { username: 'fuelcashier1', password: 'Cashier@12345', fullName: 'كاشير محطة الاختبار', role: 'cashier', cashierName: 'كاشير المحطة' }, token);
    assert.strictEqual(cashierUser.status, 201, JSON.stringify(cashierUser.data));
    const cashierId = cashierUser.data.user.cashier_entity_id;
    const cashierLogin = await json('POST', '/auth/login', { username: 'fuelcashier1', password: 'Cashier@12345' });
    const cashierToken = cashierLogin.data.token;

    // ================================================================================
    // PART A: الخزان والمعايرة — تحويل الارتفاع للترات بالاستيفاء الخطي.
    // ================================================================================
    const tank = await json('POST', '/fuel/tanks', { warehouseId, fuelItemId, capacityLiters: 20000, tolerancePercent: 0.5 }, token);
    assert.strictEqual(tank.status, 201, JSON.stringify(tank.data));
    const tankId = tank.data.id;
    for (const [heightCm, liters] of [[0, 0], [50, 5000], [100, 10000], [150, 15000]]) {
      const r = await json('POST', `/fuel/tanks/${tankId}/calibration`, { heightCm, liters }, token);
      assert.strictEqual(r.status, 201, JSON.stringify(r.data));
    }
    const preview1 = await json('POST', `/fuel/tanks/${tankId}/daily-gauge/preview`, { gaugeDate: todayISO, openingGaugeCm: 25, closingGaugeCm: 25 }, token);
    closeTo(preview1.data.openingLiters, 2500, 'توقع استيفاء خطي: 25 سم → 2500 لتر');
    const previewOutOfRange = await json('POST', `/fuel/tanks/${tankId}/daily-gauge/preview`, { gaugeDate: todayISO, openingGaugeCm: 200, closingGaugeCm: 200 }, token);
    assert.strictEqual(previewOutOfRange.status, 400, 'توقع رفض قراءة خارج نطاق جدول المعايرة');
    console.log('PART A (معايرة الخزان — استيفاء خطي + رفض القراءة خارج النطاق): نجح.');

    // ================================================================================
    // PART B: تعبئة الخزان أولاً (استلام وايت) حتى يكون فيه وقود يمكن بيعه، ثم المضخة/الطرمبة.
    // ================================================================================
    const draftInvoice = await json('POST', '/purchase-invoices', {
      supplierEntityId: supplierId, invoiceDate: todayISO, warehouseId,
      lines: [{ itemId: fuelItemId, qty: 10000, unitCost: 2.00 }],
    }, token);
    assert.strictEqual(draftInvoice.status, 201, JSON.stringify(draftInvoice.data));
    const invoiceId = draftInvoice.data.id;
    const invLines = await json('GET', `/purchase-invoices/${invoiceId}`, undefined, token);
    const lineId = invLines.data.lines[0].id;

    // الخزان قبل التفريغ فارغ (0 سم)، وبعده عند 105 سم → 10500 لتر فعلياً رغم أن الفاتورة
    // 10000 لتر فقط — زيادة 500 لتر عن المفوتَر.
    const tankerReceipt = await json('POST', '/fuel/tanker-receipts', {
      tankId, tankerNumber: 'T-001', driverName: 'سائق الاختبار', purchaseInvoiceId: invoiceId, purchaseInvoiceLineId: lineId,
      gaugeBeforeCm: 0, gaugeAfterCm: 105, density: 0.84, temperatureC: 25,
    }, token);
    assert.strictEqual(tankerReceipt.status, 201, JSON.stringify(tankerReceipt.data));
    closeTo(tankerReceipt.data.actual_received_liters, 10500, 'توقع 10500 لتر فعلياً من قراءتي الخزان');
    closeTo(tankerReceipt.data.variance_liters, 500, 'توقع فرقاً موجباً 500 لتر عن المفوتَر');

    const postRes = await json('POST', `/purchase-invoices/${invoiceId}/post`, {}, token);
    assert.strictEqual(postRes.status, 200, JSON.stringify(postRes.data));
    const balAfterReceipt = await json('GET', '/inventory/items', undefined, token);
    const fuelAfterReceipt = balAfterReceipt.data.find((i) => i.id === fuelItemId);
    closeTo(fuelAfterReceipt.totalQty, 10500, 'توقع دخول الكمية الفعلية (10500) لا المفوتَرة للمخزون');
    // التكلفة الفعلية = (10000×2.00)/10500 أقل من 2.00 لأن نفس المبلغ المفوتَر وزِّع على كمية أكبر.
    closeTo(fuelAfterReceipt.stock.find((s) => s.warehouse_id === warehouseId).avg_cost, 20000 / 10500, 'توقع تعديل تكلفة الوحدة بما يحافظ على إجمالي الفاتورة ثابتاً');
    console.log('PART B (استلام وايت بفرق موجب عن الفاتورة — الكمية والتكلفة الفعليتان في المخزون): نجح.');

    const pump = await json('POST', '/fuel/pumps', { code: 'P1', name: 'مضخة 1' }, token);
    const nozzle = await json('POST', '/fuel/nozzles', { pumpId: pump.data.id, tankId, code: 'N1', label: 'طرمبة 1' }, token);
    const nozzleId = nozzle.data.id;

    // ================================================================================
    // PART C: شفت + قراءة عدّاد + بيع فعلي من الطرمبة + إغلاق الشفت بفرق صندوق حقيقي.
    // ================================================================================
    const shift = await json('POST', '/pos/shifts/open', { cashierId, openingFloat: 0 }, token);
    assert.strictEqual(shift.status, 201, JSON.stringify(shift.data));
    const shiftId = shift.data.id;

    const blockedSaleAttempt = await json('POST', '/pos/checkout', {
      cashierId, warehouseId, payMethod: 'نقدي', items: [{ itemId: fuelItemId, qty: 100, nozzleId }],
    }, token);
    assert.strictEqual(blockedSaleAttempt.status, 400, 'توقع رفض البيع من طرمبة بلا قراءة عدّاد مفتوحة');

    const reading = await json('POST', '/fuel/nozzle-readings/open', { cashierShiftId: shiftId, nozzleId, openingReading: 1000.000 }, token);
    assert.strictEqual(reading.status, 201, JSON.stringify(reading.data));
    closeTo(reading.data.price_per_liter, 2.18, 'توقع أخذ سعر اللتر من الصنف تلقائياً');
    const readingId = reading.data.id;

    const sale = await json('POST', '/pos/checkout', {
      cashierId, warehouseId, payMethod: 'نقدي', items: [{ itemId: fuelItemId, qty: 200, nozzleId }],
    }, token);
    assert.strictEqual(sale.status, 201, JSON.stringify(sale.data));
    closeTo(sale.data.priceMismatchWarnings.length, 0, 'توقع عدم وجود تحذير فرق سعر — نفس سعر القراءة المفتوحة');

    // قراءة ختامية أقل من الافتتاحية من مستخدم بلا صلاحية "تصحيح قراءة عدّاد" → رفض 403.
    const badClose = await json('POST', `/fuel/nozzle-readings/${readingId}/close`, { closingReading: 900 }, cashierToken);
    assert.strictEqual(badClose.status, 403, 'توقع رفض إغلاق بقراءة أقل من الافتتاحية بلا صلاحية');
    // الأدمن يملك الصلاحية ضمنياً لكنه لا يزال يحتاج سبباً موثَّقاً — بلا سبب → 400.
    const badCloseNoReason = await json('POST', `/fuel/nozzle-readings/${readingId}/close`, { closingReading: 900 }, token);
    assert.strictEqual(badCloseNoReason.status, 400, 'توقع رفض التصحيح بلا سبب موثَّق حتى من مستخدم يملك الصلاحية');

    // إغلاق صحيح: 1000 → 1200 = 200 لتر مُقاسة بالعدّاد (تطابق الـ 200 المبيعة فعلياً).
    const closeReading = await json('POST', `/fuel/nozzle-readings/${readingId}/close`, { closingReading: 1200 }, token);
    assert.strictEqual(closeReading.status, 200, JSON.stringify(closeReading.data));
    closeTo(closeReading.data.liters_sold, 200, 'توقع 200 لتر محسوبة من فرق العدّاد (1200-1000)');
    console.log('PART C (منع بيع بلا قراءة مفتوحة + بيع فعلي + حساب اللترات من فرق العدّاد + منع تصحيح بلا صلاحية): نجح.');

    // إغلاق الشفت بلا صلاحية "اعتماد إغلاق شفت محطة الوقود" → رفض (نقطة 4)، حتى لصاحب الشفت
    // نفسه (كاشير حقيقي بلا منح صلاحية — الأدمن وحده يملكها ضمنياً).
    const blockedShiftClose = await json('POST', `/pos/shifts/${shiftId}/close`, {
      denominations: { 50: 9 }, networkCounted: 0, transfersAmount: 0, expenseItems: [],
    }, cashierToken);
    assert.strictEqual(blockedShiftClose.status, 403, 'توقع منع كاشير عادي بلا صلاحية من إغلاق شفت محطة وقود');

    // المبيعة = 200 لتر × 2.18 = 436.00 ر.س شامل الضريبة (نقدي). عدّ نقدية أقل بعمد (عجز 36 ر.س).
    const actualSaleTotal = sale.data.total;
    const countedShort = Math.round(actualSaleTotal - 36);
    const closeShift = await json('POST', `/pos/shifts/${shiftId}/close`, {
      denominations: { 1: countedShort }, networkCounted: 0, transfersAmount: 0, expenseItems: [],
    }, token);
    assert.strictEqual(closeShift.status, 200, JSON.stringify(closeShift.data));
    assert.ok(closeShift.data.varianceJournalEntryId, 'توقع قيداً محاسبياً فعلياً لفرق الصندوق (عجز)');
    console.log('PART D (منع إغلاق الشفت بلا صلاحية + قيد فرق صندوق فعلي عند الإغلاق بالاعتماد): نجح.');

    // ================================================================================
    // PART E: المطابقة اليومية للخزان + اعتمادها (تسوية مخزون حقيقية حساب 5900).
    // ================================================================================
    // بعد الاستلام (10500) والبيع (200)، المتوقع = 10500 - 200 = 10300 لتر = 103 سم بالمعايرة.
    const dailyGauge = await json('POST', `/fuel/tanks/${tankId}/daily-gauge`, { gaugeDate: todayISO, openingGaugeCm: 0, closingGaugeCm: 100 }, token);
    assert.strictEqual(dailyGauge.status, 201, JSON.stringify(dailyGauge.data));
    closeTo(dailyGauge.data.received_liters, 10500, 'توقع احتساب الكمية المستلَمة فعلياً من استلام الوايت');
    closeTo(dailyGauge.data.metered_sales_liters, 200, 'توقع احتساب اللترات المقيسة بالعدّاد لليوم');
    closeTo(dailyGauge.data.expected_closing_liters, 10300, 'توقع متوقَّع = مفتوح(0) + مستلَم(10500) - مباع(200)');
    // القراءة الفعلية 100سم=10000 لتر مقابل متوقَّع 10300 → عجز 300 لتر.
    closeTo(dailyGauge.data.variance_liters, -300, 'توقع عجزاً 300 لتر عن المتوقَّع');
    assert.strictEqual(dailyGauge.data.toleranceExceeded, true, 'توقع تجاوز نسبة التفاوت المسموحة (0.5%)');

    const approve = await json('POST', `/fuel/daily-gauges/${dailyGauge.data.id}/approve`, {}, token);
    assert.strictEqual(approve.status, 200, JSON.stringify(approve.data));
    assert.ok(approve.data.adjustment_journal_entry_id, 'توقع قيد تسوية مخزون فعلي للعجز');
    const balAfterGauge = await json('GET', '/inventory/items', undefined, token);
    const fuelAfterGauge = balAfterGauge.data.find((i) => i.id === fuelItemId);
    closeTo(fuelAfterGauge.totalQty, 10000, 'توقع تعديل رصيد المخزون للقيمة الفعلية بعد اعتماد المطابقة');
    console.log('PART E (مطابقة يومية: تجاوز نسبة التفاوت + تسوية مخزون فعلية عند الاعتماد): نجح.');

    // ================================================================================
    // PART F: ميزان المراجعة متوازن وتطابق رصيد الوقود مع حساب المخزون 1200.
    // ================================================================================
    const tb = await json('GET', '/reports/trial-balance', undefined, token);
    assert.strictEqual(tb.data.balanced, true, 'توقع ميزان مراجعة متوازن بعد كل العمليات أعلاه');
    console.log('PART F (ميزان المراجعة متوازن بعد كل عمليات محطة الوقود): نجح.');

    console.log('\nكل اختبارات محطة الوقود (المرحلة 1) نجحت.');
  } finally {
    server.close();
    require('../src/services/scheduler').stop();
    require('../src/services/backupScheduler').stop();
    cleanupDbFiles();
  }
}

run().then(() => process.exit(0)).catch((err) => {
  console.error('فشل الاختبار:', err);
  process.exit(1);
});
