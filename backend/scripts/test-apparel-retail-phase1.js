// متجر الملابس والأحذية والشماغات (طلب E)، المرحلة 1. يثبت فقط الأجزاء الجديدة فعلياً في هذه
// المرحلة: توليد المتغيّرات بالجملة من جدول مقاسات (لون×مقاس) بباركود EAN-13 صحيح لكل متغيّر،
// مصفوفة لون×مقاس وبطاقة الرصيد عبر الفروع، والمسار الاختياري الجديد لتحويل "بالطريق" بين
// الفروع (شحن -> تأكيد استلام بفارق كمية يُحمَّل على حساب الهالك الموجود أصلاً، مع عدم فقدان
// التكلفة) وإلغاء تحويل لم يُستلَم بعد. لا تُعاد تجربة أي شيء موجود أصلاً (الحقول المخصصة،
// قوائم الأسعار، التحويل الفوري القديم) — موثَّق كإعادة استخدام في تقرير النهاية فقط.
const path = require('path');
const os = require('os');
const fs = require('fs');
const assert = require('assert');

const tmpDbPath = path.join(os.tmpdir(), `erp-test-apparel1-${Date.now()}-${process.pid}.db`);
process.env.SQLITE_PATH = tmpDbPath;
process.env.PORT = '0';
process.env.HOST = '127.0.0.1';
require('dotenv').config();

function cleanupDbFiles() {
  for (const suffix of ['', '-shm', '-wal']) { try { fs.unlinkSync(tmpDbPath + suffix); } catch {} }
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
    method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  }).then(async (r) => { const t = await r.text(); let d; try { d = t ? JSON.parse(t) : null; } catch { d = t; } return { status: r.status, data: d }; });

  const accountBalanceByCode = async (code, token) => {
    const tb = await json('GET', '/reports/trial-balance', undefined, token);
    const row = tb.data.rows.find((r) => r.code === code);
    return row ? Number(row.debit) - Number(row.credit) : 0;
  };

  try {
    const { DEFAULT_USERNAME, DEFAULT_PASSWORD } = require('../src/config/defaultAdmin');
    const login = await json('POST', '/auth/login', { username: DEFAULT_USERNAME, password: DEFAULT_PASSWORD });
    assert.strictEqual(login.status, 200);
    const token = login.data.token;

    const compUpdate = await json('PUT', '/settings/company', { name: 'منشأة ملابس للاختبار', vatNumber: '300000000000004', businessType: 'retail' }, token);
    assert.strictEqual(compUpdate.status, 200, JSON.stringify(compUpdate.data));
    const whA = await json('POST', '/inventory/warehouses', { name: 'فرع أ (اختبار)' }, token);
    const whB = await json('POST', '/inventory/warehouses', { name: 'فرع ب (اختبار)' }, token);
    const warehouseAId = whA.data.id, warehouseBId = whB.data.id;

    // -------- PART A: جدول مقاسات + توليد متغيّرات بالجملة --------
    const chart = await json('POST', '/inventory/size-charts', { name: 'مقاسات رجالي S-L', values: ['S', 'M', 'L'] }, token);
    assert.strictEqual(chart.status, 201, JSON.stringify(chart.data));
    assert.strictEqual(chart.data.values.length, 3);
    const chartId = chart.data.id;

    const parent = await json('POST', '/inventory/items', { name: 'قميص قطن (اختبار)', unit: 'قطعة', price: 120, taxable: true, isSellable: true }, token);
    assert.strictEqual(parent.status, 201, JSON.stringify(parent.data));
    const parentId = parent.data.id;

    const gen = await json('POST', `/inventory/items/${parentId}/generate-variants`, { colors: ['أبيض', 'أسود'], sizeChartId: chartId }, token);
    assert.strictEqual(gen.status, 201, JSON.stringify(gen.data));
    assert.strictEqual(gen.data.length, 6, 'يُتوقَّع 2 لون × 3 مقاسات = 6 متغيّرات');
    for (const v of gen.data) {
      assert.ok(v.barcode && v.barcode.length === 13, `باركود غير صحيح: ${v.barcode}`);
      assert.strictEqual(v.parent_item_id, parentId);
    }
    // لا تكرار: إعادة تشغيل التوليد بنفس الألوان/الجدول لا يُنشئ شيئاً جديداً
    const regen = await json('POST', `/inventory/items/${parentId}/generate-variants`, { colors: ['أبيض'], sizeChartId: chartId }, token);
    assert.strictEqual(regen.status, 400, 'يجب رفض التوليد إذا كانت كل التوليفات موجودة أصلاً');
    // لكن إضافة لون جديد يُنشئ متغيّراته الثلاثة فقط دون تكرار القديم
    const genMore = await json('POST', `/inventory/items/${parentId}/generate-variants`, { colors: ['أزرق'], sizeChartId: chartId }, token);
    assert.strictEqual(genMore.status, 201, JSON.stringify(genMore.data));
    assert.strictEqual(genMore.data.length, 3);

    // صنف بلا مقاس (شماغ) — متغيّر لون واحد فقط، بلا جدول مقاسات
    const shemagh = await json('POST', '/inventory/items', { name: 'شماغ (اختبار)', unit: 'قطعة', price: 60, taxable: true, isSellable: true }, token);
    const genShemagh = await json('POST', `/inventory/items/${shemagh.data.id}/generate-variants`, { colors: ['أبيض', 'أحمر'] }, token);
    assert.strictEqual(genShemagh.status, 201, JSON.stringify(genShemagh.data));
    assert.strictEqual(genShemagh.data.length, 2, 'صنف بلا مقاس: متغيّر واحد لكل لون');

    const whiteM = gen.data.find((v) => v.name.includes('أبيض') && v.name.endsWith('M'));
    assert.ok(whiteM, 'يُتوقَّع إيجاد متغيّر أبيض/M');

    // -------- PART B: استلام بضاعة ثم مصفوفة لون×مقاس ورصيد عبر الفروع --------
    const supplier = await json('POST', '/suppliers', { name: 'مورّد الملابس (اختبار)' }, token);
    const inv = await json('POST', '/purchase-invoices', {
      supplierEntityId: supplier.data.id, invoiceDate: '2026-04-01', warehouseId: warehouseAId,
      lines: gen.data.map((v) => ({ itemId: v.id, qty: 10, unitCost: 50, taxStatus: 'subject' })),
    }, token);
    assert.strictEqual(inv.status, 201, JSON.stringify(inv.data));
    const invPost = await json('POST', `/purchase-invoices/${inv.data.id}/post`, {}, token);
    assert.strictEqual(invPost.status, 200, JSON.stringify(invPost.data));

    const matrix = await json('GET', `/inventory/items/${parentId}/variant-matrix?warehouseId=${warehouseAId}`, undefined, token);
    assert.strictEqual(matrix.status, 200, JSON.stringify(matrix.data));
    assert.strictEqual(matrix.data.colors.length, 3, 'يُتوقَّع 3 ألوان (أبيض/أسود/أزرق) في المصفوفة');
    assert.strictEqual(matrix.data.sizes.length, 3);
    const whiteMCell = matrix.data.cells.find((c) => c.itemId === whiteM.id);
    assert.strictEqual(whiteMCell.qty, 10, `رصيد الخلية المتوقع 10، والفعلي ${whiteMCell.qty}`);

    const branchBal = await json('GET', `/inventory/items/${whiteM.id}/branch-balances`, undefined, token);
    assert.strictEqual(branchBal.status, 200, JSON.stringify(branchBal.data));
    assert.strictEqual(branchBal.data.length, 1, 'لا رصيد بعد في الفرع ب');
    assert.strictEqual(branchBal.data[0].warehouse_id, warehouseAId);
    assert.strictEqual(Number(branchBal.data[0].qty), 10);

    // -------- PART C: تحويل بين فرعين — فوري (السلوك القديم، بلا أي تغيير) --------
    const instantTransfer = await json('POST', '/inventory/transfers', {
      fromWarehouseId: warehouseAId, toWarehouseId: warehouseBId, date: '2026-04-02',
      lines: [{ itemId: whiteM.id, qty: 2 }],
    }, token);
    assert.strictEqual(instantTransfer.status, 201, JSON.stringify(instantTransfer.data));
    assert.strictEqual(instantTransfer.data.status, 'completed', 'التحويل الفوري يجب أن يكتمل مباشرة كما كان دائماً');
    const branchBalAfterInstant = await json('GET', `/inventory/items/${whiteM.id}/branch-balances`, undefined, token);
    const bWh = branchBalAfterInstant.data.find((r) => r.warehouse_id === warehouseBId);
    assert.ok(bWh && Number(bWh.qty) === 2, 'التحويل الفوري يجب أن يستلم في الوجهة في نفس الخطوة');

    // -------- PART D: تحويل "بالطريق" بتأكيد استلام وفارق كمية (نقص) --------
    const transitBefore = await accountBalanceByCode('1205', token);
    assert.ok(Math.abs(transitBefore) < 0.01, 'حساب بضاعة بالطريق يجب أن يكون صفراً قبل أي شحنة بالطريق');

    const deferredTransfer = await json('POST', '/inventory/transfers', {
      fromWarehouseId: warehouseAId, toWarehouseId: warehouseBId, date: '2026-04-03', requireConfirmation: true,
      lines: [{ itemId: whiteM.id, qty: 5 }], // تكلفة الوحدة 50 -> قيمة شحنة 250
    }, token);
    assert.strictEqual(deferredTransfer.status, 201, JSON.stringify(deferredTransfer.data));
    assert.strictEqual(deferredTransfer.data.status, 'in_transit');

    const transitAfterShip = await accountBalanceByCode('1205', token);
    assert.ok(Math.abs(transitAfterShip - 250) < 0.01, `حساب بضاعة بالطريق المتوقع 250، والفعلي ${transitAfterShip}`);
    const branchBalInTransit = await json('GET', `/inventory/items/${whiteM.id}/branch-balances`, undefined, token);
    const bWhInTransit = branchBalInTransit.data.find((r) => r.warehouse_id === warehouseBId);
    assert.strictEqual(Number(bWhInTransit?.qty || 0), 2, 'الكمية بالطريق يجب ألا تظهر في مستودع الوجهة قبل تأكيد الاستلام');

    const confirm = await json('POST', `/inventory/transfers/${deferredTransfer.data.id}/confirm`, {
      receivedLines: [{ itemId: whiteM.id, receivedQty: 4 }], // استُلم 4 من أصل 5 (نقص 1)
    }, token);
    assert.strictEqual(confirm.status, 200, JSON.stringify(confirm.data));
    assert.ok(Math.abs(confirm.data.shortageValue - 50) < 0.01, `قيمة النقص المتوقعة 50 (1×50)، والفعلية ${confirm.data.shortageValue}`);

    const transitAfterConfirm = await accountBalanceByCode('1205', token);
    assert.ok(Math.abs(transitAfterConfirm) < 0.01, 'حساب بضاعة بالطريق يجب أن يعود صفراً بعد التأكيد الكامل');
    const branchBalAfterConfirm = await json('GET', `/inventory/items/${whiteM.id}/branch-balances`, undefined, token);
    const bWhAfterConfirm = branchBalAfterConfirm.data.find((r) => r.warehouse_id === warehouseBId);
    assert.strictEqual(Number(bWhAfterConfirm.qty), 6, `رصيد الفرع ب المتوقع 6 (2 فوري + 4 مؤكَّد)، والفعلي ${bWhAfterConfirm.qty}`);

    const wasteBalanceAfterShortage = await accountBalanceByCode('5950', token);
    assert.ok(Math.abs(wasteBalanceAfterShortage - 50) < 0.01, `حساب الهالك المتوقع 50 (قيمة النقص)، والفعلي ${wasteBalanceAfterShortage}`);

    // -------- PART E: إلغاء تحويل لم يُستلَم بعد --------
    const toCancel = await json('POST', '/inventory/transfers', {
      fromWarehouseId: warehouseAId, toWarehouseId: warehouseBId, date: '2026-04-04', requireConfirmation: true,
      lines: [{ itemId: whiteM.id, qty: 1 }],
    }, token);
    assert.strictEqual(toCancel.status, 201, JSON.stringify(toCancel.data));
    const branchBalABeforeCancel = await json('GET', `/inventory/items/${whiteM.id}/branch-balances`, undefined, token);
    const aWhBeforeCancel = branchBalABeforeCancel.data.find((r) => r.warehouse_id === warehouseAId);

    const cancelRes = await json('POST', `/inventory/transfers/${toCancel.data.id}/cancel-in-transit`, {}, token);
    assert.strictEqual(cancelRes.status, 200, JSON.stringify(cancelRes.data));
    const transitAfterCancel = await accountBalanceByCode('1205', token);
    assert.ok(Math.abs(transitAfterCancel) < 0.01, 'حساب بضاعة بالطريق يجب أن يعود صفراً بعد الإلغاء');
    const branchBalAAfterCancel = await json('GET', `/inventory/items/${whiteM.id}/branch-balances`, undefined, token);
    const aWhAfterCancel = branchBalAAfterCancel.data.find((r) => r.warehouse_id === warehouseAId);
    assert.ok(Math.abs(Number(aWhAfterCancel.qty) - Number(aWhBeforeCancel.qty) - 1) < 0.01, 'الإلغاء يجب أن يعيد الكمية كاملة لمستودع المصدر');

    // -------- PART F: إدخال بالجملة بمصفوفة لون×مقاس — نفس ما تفعله الواجهة الجديدة تماماً
    // (استلام/تسوية "مصفوفة لون×مقاس" في inventory.js، أو زرّ "إدخال بمصفوفة لون×مقاس" في
    // فاتورة المشتريات): جلب المصفوفة، ثم نداء /receive مرة واحدة لكل خلية بنفس تكلفة الوحدة
    // المُدخلة مرة واحدة لكل العملية، والتأكد من أن كل متغيّر يستلم كميته الصحيحة بلا خلط. --------
    const whC = await json('POST', '/inventory/warehouses', { name: 'فرع ج (اختبار مصفوفة)' }, token);
    const warehouseCId = whC.data.id;
    const matrixForEntry = await json('GET', `/inventory/items/${parentId}/variant-matrix?warehouseId=${warehouseCId}`, undefined, token);
    assert.strictEqual(matrixForEntry.status, 200, JSON.stringify(matrixForEntry.data));
    assert.strictEqual(matrixForEntry.data.cells.length, 9, 'يُتوقَّع 3 ألوان × 3 مقاسات = 9 خلايا');
    for (const c of matrixForEntry.data.cells) assert.strictEqual(Number(c.qty || 0), 0, 'فرع جديد يجب أن يبدأ برصيد صفري لكل خلية');
    // كميات مختلفة لكل خلية (1، 2، 3، ...) للتأكد من عدم اختلاط كمية خلية بأخرى
    const matrixLines = matrixForEntry.data.cells.map((c, idx) => ({ itemId: c.itemId, qty: idx + 1 }));
    const matrixUnitCost = 40;
    for (const line of matrixLines) {
      const r = await json('POST', `/inventory/items/${line.itemId}/receive`, { warehouseId: warehouseCId, qty: line.qty, unitCost: matrixUnitCost, note: 'إدخال بمصفوفة لون×مقاس (اختبار)' }, token);
      assert.strictEqual(r.status, 201, JSON.stringify(r.data));
    }
    const matrixAfterEntry = await json('GET', `/inventory/items/${parentId}/variant-matrix?warehouseId=${warehouseCId}`, undefined, token);
    assert.strictEqual(matrixAfterEntry.status, 200);
    for (const line of matrixLines) {
      const cell = matrixAfterEntry.data.cells.find((c) => c.itemId === line.itemId);
      assert.ok(cell, `خلية مفقودة بعد إدخال المصفوفة: ${line.itemId}`);
      assert.strictEqual(Number(cell.qty), line.qty, `خلية ${line.itemId}: الكمية المتوقعة ${line.qty}، والفعلية ${cell.qty}`);
    }

    // -------- PART G: تساوي المخزون مع ميزان المراجعة (1200) --------
    const items = await json('GET', '/inventory/items', undefined, token);
    let totalStockValue = 0;
    for (const it of items.data) {
      for (const s of it.stock || []) totalStockValue += Number(s.qty) * Number(s.avg_cost);
    }
    const inv1200 = await accountBalanceByCode('1200', token);
    assert.ok(Math.abs(totalStockValue - inv1200) < 0.05, `قيمة المخزون الفعلية ${totalStockValue} يجب أن تساوي رصيد حساب 1200 (${inv1200})`);

    console.log('كل اختبارات متجر الملابس والأحذية والشماغات (المرحلة 1) نجحت.');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    cleanupDbFiles();
  }
}

run()
  .then(() => process.exit(0))
  .catch((err) => { console.error('FAILED:', err.stack || err.message); cleanupDbFiles(); process.exit(1); });
