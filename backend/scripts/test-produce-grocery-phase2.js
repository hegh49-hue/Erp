// متجر الخضار والفواكه والبهارات (طلب D) — المرحلة 2. يثبت فقط الأجزاء الجديدة فعلياً في هذه
// المرحلة: تحويل التكلفة في إعادة التعبئة (أمر تعبئة -> أمر عمل معتمد تلقائياً -> صرف/إنهاء)
// بقيمة محفوظة تماماً، إرجاع مردود مشتريات من دفعة محدَّدة بعينها (ترحيل + إلغاء متماثلان)،
// الخلطات/التركيبات عبر محرك BOM/أمر العمل العام (إعادة استخدام صرفة — فحص سلامة فقط)، وثلاثة
// تقارير جديدة (الهالك كنسبة من المشتريات، هامش الربح اليومي، المبيعات بالوزن). كل ما عدا ذلك
// (الهالك بالوزن الكسري، الدفعات/الصلاحية/FEFO، الجرد اليومي السريع) موجود أصلاً وعام تماماً
// بلا أي تعديل هذه المرحلة — لا يُعاد اختباره هنا (أثبتته قراءة الكود مباشرة، موثَّق في التقرير).
const path = require('path');
const os = require('os');
const fs = require('fs');
const assert = require('assert');

const tmpDbPath = path.join(os.tmpdir(), `erp-test-produce2-${Date.now()}-${process.pid}.db`);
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

    await json('PUT', '/settings/company', { name: 'منشأة الخضار والفواكه للاختبار', vatNumber: '300000000000004', businessType: 'produce' }, token);
    const wh = await json('POST', '/inventory/warehouses', { name: 'مستودع الخضار 2' }, token);
    const { id: warehouseId } = wh.data;
    const units = await json('GET', '/units', undefined, token);
    const kg = units.data.find((u) => u.code === 'kg');
    const piece = units.data.find((u) => u.code === 'piece' || u.code === 'pcs' || u.code === 'ea') || units.data[0];

    // ======== PART A: إعادة التعبئة — تحويل تكلفة محفوظ تماماً ========
    // كيس بهارات جملة 25كجم يُعاد تعبئته إلى عبوات 100غ عبر وصفة (BOM) وأمر تعبئة.
    const bulkItem = await json('POST', '/inventory/items', {
      name: 'بهارات جملة (اختبار)', unit: 'كجم', price: 0, taxable: true, isSellable: false,
      stockUnitId: kg.id,
    }, token);
    assert.strictEqual(bulkItem.status, 201, JSON.stringify(bulkItem.data));
    const bulkId = bulkItem.data.id;

    const packagedItem = await json('POST', '/inventory/items', {
      name: 'بهارات معبأة 100غ (اختبار)', unit: 'قطعة', price: 3, taxable: true, isSellable: true,
      stockUnitId: piece.id,
    }, token);
    assert.strictEqual(packagedItem.status, 201, JSON.stringify(packagedItem.data));
    const packagedId = packagedItem.data.id;

    const supplier = await json('POST', '/suppliers', { name: 'مورّد البهارات (اختبار)' }, token);
    const supplierId = supplier.data.id;
    const inv = await json('POST', '/purchase-invoices', {
      supplierEntityId: supplierId, invoiceDate: '2026-02-01', warehouseId,
      lines: [{ itemId: bulkId, qty: 25, unitCost: 20, taxStatus: 'subject' }], // قيمة إجمالية 500
    }, token);
    assert.strictEqual(inv.status, 201, JSON.stringify(inv.data));
    const invPost = await json('POST', `/purchase-invoices/${inv.data.id}/post`, {}, token);
    assert.strictEqual(invPost.status, 200, JSON.stringify(invPost.data));

    const bom = await json('POST', '/inventory/boms', {
      outputItemId: packagedId, name: 'تعبئة 100غ من الجملة', outputQty: 1,
      lines: [{ componentItemId: bulkId, qty: 0.1, unitId: kg.id }], // 100غ = 0.1كجم لكل عبوة
    }, token);
    assert.strictEqual(bom.status, 201, JSON.stringify(bom.data));
    const bomId = bom.data.id;

    const packOrder = await json('POST', '/packing-orders', {
      sourceItemId: bulkId, sourceWarehouseId: warehouseId, orderDate: '2026-02-02',
      lines: [{ outputItemId: packagedId, bomId, plannedQty: 50 }], // 50 عبوة × 0.1كجم = 5كجم
    }, token);
    assert.strictEqual(packOrder.status, 201, JSON.stringify(packOrder.data));
    assert.strictEqual(packOrder.data.lines.length, 1);
    const line = packOrder.data.lines[0];
    assert.ok(line.work_order_id, 'يجب أن يُنشأ أمر عمل تلقائياً لكل بند تعبئة');

    const woDetail = await json('GET', `/work-orders/${line.work_order_id}`, undefined, token);
    assert.strictEqual(woDetail.data.status, 'approved', 'أمر العمل يجب أن يكون معتمداً تلقائياً فور إنشاء أمر التعبئة');

    const consume = await json('POST', `/work-orders/${line.work_order_id}/consume`, { items: [{ itemId: bulkId, qty: 5 }] }, token);
    assert.strictEqual(consume.status, 201, JSON.stringify(consume.data));
    assert.ok(Math.abs(Number(consume.data.totalCost) - 100) < 0.01, `تكلفة الصرف المتوقعة 100 (5كجم × 20)، والفعلية ${consume.data.totalCost}`);

    const complete = await json('POST', `/work-orders/${line.work_order_id}/complete`, { producedQty: 50, wasteQty: 0 }, token);
    assert.strictEqual(complete.status, 200, JSON.stringify(complete.data));

    const itemsAfterPack = await json('GET', '/inventory/items', undefined, token);
    const bulkAfter = itemsAfterPack.data.find((i) => i.id === bulkId).stock.find((s) => s.warehouse_id === warehouseId);
    const packagedAfter = itemsAfterPack.data.find((i) => i.id === packagedId).stock.find((s) => s.warehouse_id === warehouseId);
    assert.ok(Math.abs(Number(bulkAfter.qty) - 20) < 0.001, `رصيد الجملة المتوقع 20كجم، والفعلي ${bulkAfter.qty}`);
    assert.ok(Math.abs(Number(bulkAfter.avg_cost) - 20) < 0.001, 'متوسط تكلفة الجملة يجب ألا يتأثر بالصرف الجزئي');
    assert.ok(Math.abs(Number(packagedAfter.qty) - 50) < 0.001, `رصيد المعبّأ المتوقع 50 عبوة، والفعلي ${packagedAfter.qty}`);
    assert.ok(Math.abs(Number(packagedAfter.avg_cost) - 2) < 0.001, `تكلفة العبوة المتوقعة 2.00 (100/50)، والفعلية ${packagedAfter.avg_cost}`);
    // تحويل قيمة محفوظ تماماً: القيمة المصروفة من الجملة (100) == القيمة الداخلة للمعبّأ (50×2=100)
    assert.ok(Math.abs(Number(packagedAfter.qty) * Number(packagedAfter.avg_cost) - 100) < 0.01);

    // ======== PART B: مردود مشتريات من دفعة محدَّدة — ترحيل وإلغاء متماثلان ========
    const batchedItem = await json('POST', '/inventory/items', {
      name: 'جبن معبأ (اختبار دفعات)', unit: 'قطعة', price: 10, taxable: true, isSellable: true,
      stockUnitId: piece.id, usesBatches: true,
    }, token);
    assert.strictEqual(batchedItem.status, 201, JSON.stringify(batchedItem.data));
    const batchedId = batchedItem.data.id;

    const invB = await json('POST', '/purchase-invoices', {
      supplierEntityId: supplierId, invoiceDate: '2026-02-03', warehouseId,
      lines: [{ itemId: batchedId, qty: 20, unitCost: 6, taxStatus: 'subject', batchNo: 'LOT-TEST-1', expiryDate: '2026-06-01' }],
    }, token);
    assert.strictEqual(invB.status, 201, JSON.stringify(invB.data));
    const invBPost = await json('POST', `/purchase-invoices/${invB.data.id}/post`, {}, token);
    assert.strictEqual(invBPost.status, 200, JSON.stringify(invBPost.data));

    const batches = await json('GET', '/reports/inventory/batch-balance', undefined, token);
    const theBatch = batches.data.find((b) => b.item_id === batchedId && b.batch_no === 'LOT-TEST-1');
    assert.ok(theBatch, 'يجب أن تظهر الدفعة في تقرير أرصدة الدفعات');
    assert.strictEqual(Number(theBatch.remaining_qty), 20);

    const ret = await json('POST', '/purchase-returns', {
      supplierEntityId: supplierId, returnDate: '2026-02-04', warehouseId, reason: 'تالف',
      lines: [{ itemId: batchedId, qty: 5, unitCost: 6, taxStatus: 'subject', batchId: theBatch.id }],
    }, token);
    assert.strictEqual(ret.status, 201, JSON.stringify(ret.data));
    const retPost = await json('POST', `/purchase-returns/${ret.data.id}/post`, {}, token);
    assert.strictEqual(retPost.status, 200, JSON.stringify(retPost.data));

    const batchesAfterReturn = await json('GET', '/reports/inventory/batch-balance', undefined, token);
    const batchAfterReturn = batchesAfterReturn.data.find((b) => b.id === theBatch.id);
    assert.ok(batchAfterReturn, 'الدفعة يجب أن تبقى ضمن الأرصدة (لم تُستنفد بالكامل)');
    assert.strictEqual(Number(batchAfterReturn.remaining_qty), 15, `المتبقي المتوقع 15 بعد إرجاع 5 من 20، والفعلي ${batchAfterReturn.remaining_qty}`);

    const cancelRet = await json('POST', `/purchase-returns/${ret.data.id}/cancel`, {}, token);
    assert.strictEqual(cancelRet.status, 200, JSON.stringify(cancelRet.data));
    const batchesAfterCancel = await json('GET', '/reports/inventory/batch-balance', undefined, token);
    const batchAfterCancel = batchesAfterCancel.data.find((b) => b.id === theBatch.id);
    assert.strictEqual(Number(batchAfterCancel.remaining_qty), 20, `بعد الإلغاء يجب أن يعود المتبقي إلى 20، والفعلي ${batchAfterCancel.remaining_qty}`);
    assert.strictEqual(batchAfterCancel.status, 'in_stock');

    // ======== PART C: الخلطات/التركيبات — إعادة استخدام محرك BOM/أمر العمل العام (فحص سلامة) ========
    const compA = await json('POST', '/inventory/items', { name: 'مكوّن خلطة أ (اختبار)', unit: 'كجم', price: 0, taxable: true, isSellable: false, stockUnitId: kg.id }, token);
    const compB = await json('POST', '/inventory/items', { name: 'مكوّن خلطة ب (اختبار)', unit: 'كجم', price: 0, taxable: true, isSellable: false, stockUnitId: kg.id }, token);
    const blendOutput = await json('POST', '/inventory/items', { name: 'خلطة بهارات جاهزة (اختبار)', unit: 'كجم', price: 15, taxable: true, isSellable: true, stockUnitId: kg.id }, token);
    const compAId = compA.data.id, compBId = compB.data.id, blendOutputId = blendOutput.data.id;

    const invBlend = await json('POST', '/purchase-invoices', {
      supplierEntityId: supplierId, invoiceDate: '2026-02-05', warehouseId,
      lines: [{ itemId: compAId, qty: 10, unitCost: 10, taxStatus: 'subject' }, { itemId: compBId, qty: 10, unitCost: 5, taxStatus: 'subject' }],
    }, token);
    await json('POST', `/purchase-invoices/${invBlend.data.id}/post`, {}, token);

    const blendBom = await json('POST', '/inventory/boms', {
      outputItemId: blendOutputId, name: 'خلطة أ+ب', outputQty: 2, // 1كجم أ + 1كجم ب -> 2كجم خلطة
      lines: [{ componentItemId: compAId, qty: 1, unitId: kg.id }, { componentItemId: compBId, qty: 1, unitId: kg.id }],
    }, token);
    assert.strictEqual(blendBom.status, 201, JSON.stringify(blendBom.data));

    const blendWo = await json('POST', '/work-orders', {
      kind: 'production', bomId: blendBom.data.id, outputItemId: blendOutputId, plannedQty: 4, // ضعف الوصفة
      sourceWarehouseId: warehouseId, targetWarehouseId: warehouseId,
    }, token);
    assert.strictEqual(blendWo.status, 201, JSON.stringify(blendWo.data));
    await json('POST', `/work-orders/${blendWo.data.id}/approve`, {}, token);
    const blendConsume = await json('POST', `/work-orders/${blendWo.data.id}/consume`, { items: [{ itemId: compAId, qty: 2 }, { itemId: compBId, qty: 2 }] }, token);
    assert.strictEqual(blendConsume.status, 201, JSON.stringify(blendConsume.data));
    const blendComplete = await json('POST', `/work-orders/${blendWo.data.id}/complete`, { producedQty: 4, wasteQty: 0 }, token);
    assert.strictEqual(blendComplete.status, 200, JSON.stringify(blendComplete.data));
    const itemsAfterBlend = await json('GET', '/inventory/items', undefined, token);
    const blendOutputAfter = itemsAfterBlend.data.find((i) => i.id === blendOutputId).stock.find((s) => s.warehouse_id === warehouseId);
    assert.ok(Math.abs(Number(blendOutputAfter.qty) - 4) < 0.001, `رصيد الخلطة المتوقع 4كجم، والفعلي ${blendOutputAfter.qty}`);

    // ======== PART D: مستند هالك مُرحَّل (لاختبار تقرير الهالك كنسبة من المشتريات) ========
    const reasons = await json('GET', '/waste/reasons', undefined, token);
    const expiredReason = reasons.data[0];
    assert.ok(expiredReason, 'يجب أن يكون هناك سبب هالك واحد على الأقل (من بيانات البذر)');
    const wasteDoc = await json('POST', '/waste', {
      docDate: '2026-02-06', warehouseId, reasonId: expiredReason.id,
      lines: [{ itemId: bulkId, qty: 2 }], // 2كجم من الجملة المتبقي (20 -> يُهلك 2 منها)
    }, token);
    assert.strictEqual(wasteDoc.status, 201, JSON.stringify(wasteDoc.data));
    const wasteDocPost = await json('POST', `/waste/${wasteDoc.data.id}/post`, {}, token);
    assert.strictEqual(wasteDocPost.status, 200, JSON.stringify(wasteDocPost.data));

    // ======== PART E: التقارير الثلاثة الجديدة لهذه المرحلة ========
    const wastePct = await json('GET', '/reports/inventory/waste-vs-purchases', undefined, token);
    assert.strictEqual(wastePct.status, 200, JSON.stringify(wastePct.data));
    const bulkWasteRow = wastePct.data.find((r) => r.item_id === bulkId);
    assert.ok(bulkWasteRow, 'يجب أن يظهر صنف الجملة في تقرير الهالك كنسبة من المشتريات');
    assert.ok(Math.abs(Number(bulkWasteRow.waste_value) - 40) < 0.01, `قيمة الهالك المتوقعة 40 (2كجم × 20)، والفعلية ${bulkWasteRow.waste_value}`);
    assert.ok(Math.abs(Number(bulkWasteRow.purchase_value) - 500) < 0.01, `قيمة مشتريات الجملة المتوقعة 500 (25كجم × 20)، والفعلية ${bulkWasteRow.purchase_value}`);
    assert.ok(Math.abs(Number(bulkWasteRow.waste_percent_of_purchases) - 8) < 0.01, `النسبة المتوقعة 8% (40/500)، والفعلية ${bulkWasteRow.waste_percent_of_purchases}`);

    // بيع العبوات المعبّأة عبر الكاشير لاختبار تقريري هامش الربح اليومي والمبيعات بالوزن
    const cashier = await json('POST', '/pos/cashiers', { name: 'كاشير اختبار المرحلة 2' }, token);
    const sale = await json('POST', '/pos/checkout', {
      cashierId: cashier.data.id, warehouseId, payMethod: 'cash',
      items: [{ itemId: packagedId, qty: 10, unitPriceOverride: 3 }],
    }, token);
    assert.strictEqual(sale.status, 201, JSON.stringify(sale.data));

    const margin = await json('GET', '/reports/sales/daily-margin', undefined, token);
    assert.strictEqual(margin.status, 200, JSON.stringify(margin.data));
    const packagedMarginRow = margin.data.find((r) => r.sku === packagedItem.data.sku || r.item_name === packagedItem.data.name);
    assert.ok(packagedMarginRow, 'يجب أن يظهر صنف العبوة المعبّأة في تقرير هامش الربح اليومي');
    assert.ok(Math.abs(Number(packagedMarginRow.revenue) - 30) < 0.01, `الإيراد المتوقع 30 (10×3)، والفعلي ${packagedMarginRow.revenue}`);
    assert.ok(Math.abs(Number(packagedMarginRow.cost) - 20) < 0.01, `التكلفة المتوقعة 20 (10×2)، والفعلية ${packagedMarginRow.cost}`);
    assert.ok(Math.abs(Number(packagedMarginRow.margin) - 10) < 0.01, `الهامش المتوقع 10، والفعلي ${packagedMarginRow.margin}`);

    const weightBased = await json('GET', '/reports/sales/weight-based', undefined, token);
    assert.strictEqual(weightBased.status, 200, JSON.stringify(weightBased.data));
    assert.ok(!weightBased.data.some((r) => r.item_name === packagedItem.data.name), 'الصنف المعبّأ بوحدة "قطعة" يجب ألا يظهر في تقرير المبيعات بالوزن');

    console.log('كل اختبارات متجر الخضار والفواكه (المرحلة 2) نجحت.');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    cleanupDbFiles();
  }
}

run()
  .then(() => process.exit(0))
  .catch((err) => { console.error('FAILED:', err.stack || err.message); cleanupDbFiles(); process.exit(1); });
