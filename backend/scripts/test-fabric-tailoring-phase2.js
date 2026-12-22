// End-to-end proof for the fabric/tailoring store ("أقمشة وتفصيل"), Phase 2 (تفصيل + أوامر
// تجميع) — migration 040 + measurementProfiles.js + the new work-order direct-invoice/alerts
// endpoints + services/bulkOrders.js + its Excel import. Same throwaway-SQLite-file harness as
// every other test-*.js script. Re-runnable any time:
// `node scripts/test-fabric-tailoring-phase2.js`.
const path = require('path');
const os = require('os');
const fs = require('fs');
const assert = require('assert');
const ExcelJS = require('exceljs');

const tmpDbPath = path.join(os.tmpdir(), `erp-test-fab2-${Date.now()}-${process.pid}.db`);
process.env.SQLITE_PATH = tmpDbPath;
process.env.PORT = '0';
process.env.HOST = '127.0.0.1';
require('dotenv').config();

function cleanupDbFiles() {
  for (const suffix of ['', '-shm', '-wal']) {
    try { fs.unlinkSync(tmpDbPath + suffix); } catch { /* may not exist */ }
  }
}

async function buildImportWorkbookBase64() {
  const wb = new ExcelJS.Workbook();
  const sheet = wb.addWorksheet('بنود');
  sheet.addRow(['رمز الصنف', 'الكمية', 'سعر الوحدة', 'مقاس', 'اسم الطالب', 'ملاحظة']);
  sheet.addRow(['GARM-A', 2, 90, '40', 'أحمد', 'فصل أول']);
  sheet.addRow(['GARM-B', 1, 110, '42', 'سالم', '']);
  sheet.addRow(['GARM-NOPE', 1, 50, '38', 'مجهول', '']); // unmatched SKU -> expect a row error
  sheet.addRow(['GARM-A', 0, 90, '', '', '']); // invalid qty -> expect a parse error
  const buffer = await wb.xlsx.writeBuffer();
  return Buffer.from(buffer).toString('base64');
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

    await json('PUT', '/settings/company', { vatNumber: '300000000000003', name: 'منشأة أقمشة الاختبار', businessType: 'fabric_tailoring' }, token);
    const wh = await json('POST', '/inventory/warehouses', { name: 'المستودع الرئيسي' }, token);
    const warehouseId = wh.data.id;
    const cashier = await json('POST', '/pos/cashiers', { name: 'كاشير الاختبار' }, token);
    const cashierId = cashier.data.id;

    // =====================================================================================
    // PART A — ملفات مقاسات العملاء: تعدد الملفات لنفس العميل، القيم عبر الحقول المخصصة، تعديل
    // جزئي، حذف، ومرفق.
    // =====================================================================================
    const customer = await json('POST', '/customers', { name: 'عميل تفصيل اختبار' }, token);
    const customerId = customer.data.id;

    const mpDefs = await json('GET', '/custom-fields/measurement_profile', undefined, token);
    assert.strictEqual(mpDefs.data.length, 6, 'توقع: 6 حقول مقاس مزروعة في الترحيل 040 (الصدر/الخصر/الكتف/الكم/الطول/الرقبة)');

    const profile1 = await json('POST', '/measurement-profiles', {
      customerEntityId: customerId, label: 'ثوب يومي', garmentType: 'ثوب',
      measurements: { chest: 52, length: 140 },
    }, token);
    assert.strictEqual(profile1.status, 201);
    const profile1Id = profile1.data.id;

    const profile1Detail = await json('GET', `/measurement-profiles/${profile1Id}`, undefined, token);
    const chestVal = profile1Detail.data.measurements.find((m) => m.fieldKey === 'chest');
    const waistVal = profile1Detail.data.measurements.find((m) => m.fieldKey === 'waist');
    assert.strictEqual(chestVal.value, 52);
    assert.strictEqual(waistVal.value, null, 'توقع: الخصر لم يُحدَّد بعد = null');

    // ملف ثانٍ لنفس العميل — يثبت تعدد ملفات القياس لعميل واحد (الدافع الأصلي لاختيار جدول
    // مخصص لهوية الملف بدلاً من حقول مخصصة مباشرة على العميل).
    const profile2 = await json('POST', '/measurement-profiles', {
      customerEntityId: customerId, label: 'بدلة مناسبات', measurements: { chest: 54, waist: 86 },
    }, token);
    assert.strictEqual(profile2.status, 201);

    const profilesForCustomer = await json('GET', `/measurement-profiles?customerId=${customerId}`, undefined, token);
    assert.strictEqual(profilesForCustomer.data.length, 2, 'توقع: ملفا قياس لنفس العميل');

    // تعديل جزئي: تحديث الخصر فقط — يجب ألا يمسح الصدر المحفوظ سابقاً.
    await json('PUT', `/measurement-profiles/${profile1Id}`, { label: 'ثوب يومي', measurements: { waist: 80 } }, token);
    const profile1AfterUpdate = await json('GET', `/measurement-profiles/${profile1Id}`, undefined, token);
    assert.strictEqual(profile1AfterUpdate.data.measurements.find((m) => m.fieldKey === 'waist').value, 80);
    assert.strictEqual(profile1AfterUpdate.data.measurements.find((m) => m.fieldKey === 'chest').value, 52, 'توقع: تحديث جزئي لا يمسح قيمة الصدر المحفوظة');

    // مرفق على ملف القياس (نفس الجدول العام الجديد tailoring_attachments، بلا قيد CHECK).
    const attachUpload = await json('POST', `/measurement-profiles/${profile1Id}/attachments`, {
      fileName: 'صورة.txt', fileDataBase64: 'data:text/plain;base64,' + Buffer.from('test').toString('base64'),
    }, token);
    assert.strictEqual(attachUpload.status, 201);
    const profile1WithAttachment = await json('GET', `/measurement-profiles/${profile1Id}`, undefined, token);
    assert.strictEqual(profile1WithAttachment.data.attachments.length, 1);

    await json('DELETE', `/measurement-profiles/${profile2.data.id}`, undefined, token);
    const profilesAfterDelete = await json('GET', `/measurement-profiles?customerId=${customerId}`, undefined, token);
    assert.strictEqual(profilesAfterDelete.data.length, 1, 'توقع: ملف واحد متبقٍ بعد الحذف');

    console.log('PART A (ملفات مقاسات العملاء): نجح.');

    // =====================================================================================
    // PART B — أمر تفصيل كامل: مراحل قابلة للتخصيص → صرف قماش من رول محدَّد → أجر خياط →
    // دفعة مقدمة → إنهاء → فاتورة مباشرة مع تسوية تلقائية للدفعة المقدمة.
    // =====================================================================================
    const units = await json('GET', '/units', undefined, token);
    const mUnit = units.data.find((u) => u.code === 'm');
    const fabricItem = await json('POST', '/inventory/items', {
      name: 'قماش قطن أزرق', unit: 'متر', isStockTracked: true, price: 20, taxable: true,
      stockUnitId: mUnit.id, usesBatches: true, customFieldValues: { fabric_color: 'أزرق' },
    }, token);
    const fabricItemId = fabricItem.data.id;
    const supplier = await json('POST', '/suppliers', { name: 'مورد أقمشة اختبار 2' }, token);
    const po = await json('POST', '/purchase-invoices', {
      supplierEntityId: supplier.data.id, invoiceDate: '2026-01-15', warehouseId,
      lines: [{ itemId: fabricItemId, qty: 10, unitId: mUnit.id, unitCost: 25, taxStatus: 'subject', batchNo: 'ROLL-T01', lotNumber: 'DYE-T' }],
    }, token);
    await json('POST', `/purchase-invoices/${po.data.id}/post`, undefined, token);
    const batches = await json('GET', `/units/batches/${fabricItemId}/${warehouseId}`, undefined, token);
    const roll = batches.data.find((b) => b.batch_no === 'ROLL-T01');
    assert.ok(roll);

    // خدمة التفصيل نفسها: صنف خدمي لا يُخزَّن أبداً كمنتج جاهز — يطابق شرط "لا تفصيل جاهز في
    // المخزون"، ويتحقق من فرع completeWorkOrder غير-المخزَّن (الذي كان مبنياً مسبقاً في الطور 3).
    const tailoringService = await json('POST', '/inventory/items', { name: 'خياطة ثوب حسب الطلب', unit: 'قطعة', nature: 'service', price: 150, taxable: true }, token);
    const tailoringServiceId = tailoringService.data.id;

    const tailorWo = await json('POST', '/work-orders', {
      kind: 'تفصيل', customerEntityId: customerId, outputItemId: tailoringServiceId, plannedQty: 1,
      sourceWarehouseId: warehouseId, targetWarehouseId: warehouseId, dueDate: '2026-02-01', note: 'أمر تفصيل اختبار',
    }, token);
    assert.strictEqual(tailorWo.status, 201);
    const tailorWoId = tailorWo.data.id;
    await json('POST', `/work-orders/${tailorWoId}/approve`, undefined, token);

    // مراحل مخصَّصة فوق آلية المراحل العامة الموجودة مسبقاً — يثبت أن المراحل "قابلة للتخصيص"
    // كما طُلب (received/in_progress/ready/delivered موجودة أصلاً من الطور 3؛ نضيف قص/خياطة/تجربة).
    const cutStage = await json('POST', '/work-orders/stages', { code: 'cut', label: 'قص', sortOrder: 15 }, token);
    const sewingStage = await json('POST', '/work-orders/stages', { code: 'sewing', label: 'خياطة', sortOrder: 16 }, token);
    const fittingStage = await json('POST', '/work-orders/stages', { code: 'fitting', label: 'تجربة', sortOrder: 17 }, token);
    assert.strictEqual(cutStage.status, 201);
    await json('POST', `/work-orders/${tailorWoId}/advance-stage`, { stageId: cutStage.data.id }, token);
    await json('POST', `/work-orders/${tailorWoId}/advance-stage`, { stageId: sewingStage.data.id }, token);
    await json('POST', `/work-orders/${tailorWoId}/advance-stage`, { stageId: fittingStage.data.id }, token);
    const readyStage = (await json('GET', '/work-orders/stages', undefined, token)).data.find((s) => s.code === 'ready');
    await json('POST', `/work-orders/${tailorWoId}/advance-stage`, { stageId: readyStage.id }, token);

    // badge التنبيه: أمر جاهز الآن ضمن العدّاد.
    const alertsAfterReady = await json('GET', '/work-orders/alerts-count', undefined, token);
    assert.ok(alertsAfterReady.data.ready >= 1, 'توقع: عدّاد "جاهز" يتضمّن أمر التفصيل بعد وصوله مرحلة جاهز');

    // صرف 2 متر من الرول المحدَّد تحديداً (batchId) — نفس آلية الدفعات من الطور الأول.
    const consume = await json('POST', `/work-orders/${tailorWoId}/consume`, {
      items: [{ itemId: fabricItemId, qty: 2, batchId: roll.id }],
    }, token);
    assert.strictEqual(consume.status, 201);
    const batchesAfterConsume = await json('GET', `/units/batches/${fabricItemId}/${warehouseId}`, undefined, token);
    assert.strictEqual(Number(batchesAfterConsume.data.find((b) => b.batch_no === 'ROLL-T01').remaining_qty), 8, 'توقع: 10-2=8 أمتار متبقية في الرول بعد الصرف');

    const tailor = await json('POST', '/employees', { name: 'خياط اختبار' }, token);
    const labor = await json('POST', `/work-orders/${tailorWoId}/labor`, { employeeEntityId: tailor.data.id, label: 'خياطة', hours: 3, rate: 30 }, token);
    assert.strictEqual(labor.status, 201);
    assert.strictEqual(labor.data.amount, 90);

    // دفعة مقدمة (ref_type='work_order') — تُسوَّى تلقائياً عند الفوترة المباشرة لاحقاً.
    const deposit = await json('POST', '/deposits/advance', {
      refType: 'work_order', refId: tailorWoId, customerEntityId: customerId, amount: 57.5, cashierId,
    }, token);
    assert.strictEqual(deposit.status, 201);

    const complete = await json('POST', `/work-orders/${tailorWoId}/complete`, { producedQty: 1, wasteQty: 0 }, token);
    assert.strictEqual(complete.status, 200);
    assert.strictEqual(complete.data.workOrder.status, 'completed');

    // فاتورة مباشرة (بلا أمر بيع خلفي) — تسوية الدفعة المقدمة تلقائياً بالشرط نفسه المستخدم في
    // سندات القبض/فواتير أوامر البيع الموجودة.
    const directInvoice = await json('POST', `/work-orders/${tailorWoId}/invoice`, {
      cashierId, payMethod: 'credit_customer', unitPrice: 150, qty: 1,
    }, token);
    assert.strictEqual(directInvoice.status, 201, `توقع فوترة ناجحة (الفعلي: ${JSON.stringify(directInvoice.data)})`);
    assert.strictEqual(directInvoice.data.depositSettled, 57.5, 'توقع: تسوية كامل العربون (57.5) تلقائياً عند الفوترة الآجلة المباشرة');

    const depositsAfterInvoice = await json('GET', `/deposits/for/work_order/${tailorWoId}`, undefined, token);
    assert.strictEqual(depositsAfterInvoice.data[0].status, 'settled');

    // تقرير ربحية أوامر العمل يجب أن يلتقط هذه الفاتورة المباشرة عبر source_work_order_id.
    const profitability = await json('GET', '/reports/work-orders/profitability?kind=تفصيل', undefined, token);
    const profitRow = profitability.data.find((r) => r.doc_no === tailorWo.data.doc_no);
    assert.ok(profitRow && profitRow.revenue >= 150, `توقع: تقرير الربحية يلتقط إيراد الفاتورة المباشرة عبر source_work_order_id (الفعلي: ${JSON.stringify(profitRow)})`);

    let tbAfterTailor = await json('GET', '/reports/trial-balance', undefined, token);
    assert.strictEqual(tbAfterTailor.data.balanced, true, 'توقع: ميزان المراجعة متوازن بعد دورة أمر التفصيل الكاملة');

    console.log('PART B (دورة أمر التفصيل الكاملة): نجح.');

    // =====================================================================================
    // PART C — أمر تجميع (مدرسة) بسطرين، لكل منهما وصفة (BOM) خاصة به → اعتماد (أمرا عمل
    // تلقائياً) → إنهاء جزئي لسطر وكامل لآخر → دفعة إضافية للمتبقي → فوترة مجمَّعة.
    // =====================================================================================
    const rawMaterial = await json('POST', '/inventory/items', { name: 'قماش خام للزي المدرسي', unit: 'متر', isStockTracked: true, price: 10, taxable: true }, token);
    const rawMaterialId = rawMaterial.data.id;
    await json('POST', `/inventory/items/${rawMaterialId}/receive`, { warehouseId, qty: 200, unitCost: 10, moveDate: '2026-01-15' }, token);

    const garmentA = await json('POST', '/inventory/items', { name: 'زي مدرسي - صبياني', sku: 'GARM-A', unit: 'قطعة', isStockTracked: true, price: 90, taxable: true }, token);
    const garmentAId = garmentA.data.id;
    const garmentB = await json('POST', '/inventory/items', { name: 'زي مدرسي - بناتي', sku: 'GARM-B', unit: 'قطعة', isStockTracked: true, price: 110, taxable: true }, token);
    const garmentBId = garmentB.data.id;

    const bomA = await json('POST', '/inventory/boms', { outputItemId: garmentAId, name: 'وصفة الزي الصبياني', outputQty: 1, lines: [{ componentItemId: rawMaterialId, qty: 1.5 }] }, token);
    assert.strictEqual(bomA.status, 201);
    const bomB = await json('POST', '/inventory/boms', { outputItemId: garmentBId, name: 'وصفة الزي البناتي', outputQty: 1, lines: [{ componentItemId: rawMaterialId, qty: 1.2 }] }, token);
    assert.strictEqual(bomB.status, 201);

    const school = await json('POST', '/customers', { name: 'مدرسة الاختبار الابتدائية' }, token);
    const schoolId = school.data.id;

    const bulkOrder = await json('POST', '/bulk-orders', {
      customerEntityId: schoolId, orderDate: '2026-02-01', dueDate: '2026-02-20',
      sourceWarehouseId: warehouseId, targetWarehouseId: warehouseId,
      lines: [
        { itemId: garmentAId, qty: 5, unitPrice: 90, personName: 'أحمد', sizeLabel: '40' },
        { itemId: garmentBId, qty: 3, unitPrice: 110, personName: 'سارة', sizeLabel: '38' },
      ],
    }, token);
    assert.strictEqual(bulkOrder.status, 201);
    const bulkOrderId = bulkOrder.data.id;

    const approveBulk = await json('POST', `/bulk-orders/${bulkOrderId}/approve`, undefined, token);
    assert.strictEqual(approveBulk.status, 200);
    assert.strictEqual(approveBulk.data.workOrders.length, 2, 'توقع: أمرا عمل، واحد لكل سطر — كل سطر له وصفته ومنتجه الخاص');

    const bulkDetailAfterApprove = await json('GET', `/bulk-orders/${bulkOrderId}`, undefined, token);
    assert.strictEqual(bulkDetailAfterApprove.data.status, 'in_progress');
    const lineA = bulkDetailAfterApprove.data.lines.find((l) => l.item_id === garmentAId);
    const lineB = bulkDetailAfterApprove.data.lines.find((l) => l.item_id === garmentBId);
    assert.strictEqual(lineA.workOrders.length, 1);
    assert.strictEqual(lineB.workOrders.length, 1);

    // صرف المادة الخام حسب الوصفة لكل أمر عمل قبل إنهائه — الوصفة (BOM) تُستخدَم فقط لحساب
    // التكلفة المخططة عند الإنشاء (computePlannedCost)؛ الصرف الفعلي يبقى عبر /consume تماماً
    // كأي أمر عمل آخر بلا وصفة (نفس سلوك الطور الثالث المشحون أصلاً، لم يتغيّر هنا).
    await json('POST', `/work-orders/${lineA.workOrders[0].id}/consume`, { items: [{ itemId: rawMaterialId, qty: 7.5 }] }, token);
    await json('POST', `/work-orders/${lineB.workOrders[0].id}/consume`, { items: [{ itemId: rawMaterialId, qty: 3.6 }] }, token);

    // سطر A: إنتاج جزئي فقط (3 من أصل 5) — يجب أن يبقى أمر الجملة in_progress، وتُحدَّث
    // delivered_qty للسطر فقط، لا الكل.
    const completeLineAPartial = await json('POST', `/bulk-orders/work-orders/${lineA.workOrders[0].id}/complete`, { producedQty: 3, wasteQty: 0 }, token);
    assert.strictEqual(completeLineAPartial.status, 200);
    assert.strictEqual(completeLineAPartial.data.line.delivered_qty, 3);

    const bulkAfterPartial = await json('GET', `/bulk-orders/${bulkOrderId}`, undefined, token);
    assert.strictEqual(bulkAfterPartial.data.status, 'in_progress', 'توقع: أمر الجملة لا يزال قيد التنفيذ طالما سطر لم يكتمل تسليمه');

    // دفعة إضافية للمتبقي من سطر A (2 قطعة) — يثبت التسليم على دفعات.
    const batchWoA = await json('POST', `/bulk-orders/lines/${lineA.id}/batch`, { qty: 2 }, token);
    assert.strictEqual(batchWoA.status, 201);
    await json('POST', `/work-orders/${batchWoA.data.id}/consume`, { items: [{ itemId: rawMaterialId, qty: 3 }] }, token);
    await json('POST', `/bulk-orders/work-orders/${batchWoA.data.id}/complete`, { producedQty: 2, wasteQty: 0 }, token);

    // سطر B: إنتاج كامل دفعة واحدة.
    await json('POST', `/bulk-orders/work-orders/${lineB.workOrders[0].id}/complete`, { producedQty: 3, wasteQty: 0 }, token);

    const bulkAfterAllDelivered = await json('GET', `/bulk-orders/${bulkOrderId}`, undefined, token);
    assert.strictEqual(bulkAfterAllDelivered.data.status, 'completed', 'توقع: اكتمال أمر الجملة بعد تسليم كل الأسطر بالكامل (5+3)');
    const lineAFinal = bulkAfterAllDelivered.data.lines.find((l) => l.item_id === garmentAId);
    assert.strictEqual(lineAFinal.delivered_qty, 5);
    assert.strictEqual(lineAFinal.workOrders.length, 2, 'توقع: أمرا عمل لسطر A (الدفعة الأولى + الدفعة الإضافية)');

    // استهلاك المواد الإجمالي عبر كل أوامر العمل الفرعية — بدون أي منطق تكلفة جديد.
    assert.ok(bulkAfterAllDelivered.data.consumption.actualMaterial > 0, 'توقع: إجمالي استهلاك المواد الفعلي أكبر من صفر بعد الإنتاج');

    // فوترة جزئية: فوترة سطر A فقط أولاً (اختبار partial-invoice عبر lineQuantities).
    const partialInvoice = await json('POST', `/bulk-orders/${bulkOrderId}/invoice`, {
      // lineQuantities is an override map, not a selection filter (a line absent from it still
      // defaults to its full available-to-invoice qty — mirrors sales orders' own from-order
      // partial-invoicing semantics) — line B must be explicitly capped at 0 to exclude it here.
      cashierId, payMethod: 'credit_customer', lineQuantities: { [lineA.id]: 5, [lineB.id]: 0 },
    }, token);
    assert.strictEqual(partialInvoice.status, 201);
    // unit_price هنا سعر شامل الضريبة بالفعل (نفس اصطلاح unitPriceOverride الموجود أصلاً —
    // "سعر وحدة فعّال متفَق عليه مسبقاً وشامل الضريبة"، كما في فوترة أمر البيع)، فالإجمالي هو
    // الكمية × السعر مباشرة دون ضرب إضافي بـ1.15.
    assert.strictEqual(partialInvoice.data.total, 450, 'توقع: 5×90 = 450 (السعر شامل الضريبة بالفعل)');

    const bulkAfterPartialInvoice = await json('GET', `/bulk-orders/${bulkOrderId}`, undefined, token);
    const lineAAfterInvoice = bulkAfterPartialInvoice.data.lines.find((l) => l.item_id === garmentAId);
    assert.strictEqual(lineAAfterInvoice.invoiced_qty, 5);
    const lineBAfterInvoice = bulkAfterPartialInvoice.data.lines.find((l) => l.item_id === garmentBId);
    assert.strictEqual(lineBAfterInvoice.invoiced_qty, 0, 'توقع: سطر B لم يُفوتَر بعد');

    // رفض فوترة كمية أكبر من المسلَّم وغير المفوتَر لسطر B (3 مسلَّمة كحد أقصى).
    const overRequest = await json('POST', `/bulk-orders/${bulkOrderId}/invoice`, {
      cashierId, payMethod: 'credit_customer', lineQuantities: { [lineB.id]: 10 },
    }, token);
    assert.strictEqual(overRequest.status, 400, 'توقع: رفض طلب فوترة كمية تتجاوز المسلَّم وغير المفوتَر');

    // الفاتورة المجمَّعة الثانية: الباقي (سطر B بالكامل، الافتراضي = المتاح).
    const secondInvoice = await json('POST', `/bulk-orders/${bulkOrderId}/invoice`, { cashierId, payMethod: 'credit_customer' }, token);
    assert.strictEqual(secondInvoice.status, 201);
    assert.strictEqual(secondInvoice.data.total, 330, 'توقع: 3×110 = 330 (السعر شامل الضريبة بالفعل)');

    const bulkReport = await json('GET', '/reports/work-orders/bulk-orders', undefined, token);
    const bulkReportRow = bulkReport.data.find((r) => r.id === bulkOrderId);
    assert.strictEqual(bulkReportRow.completionPct, 100, 'توقع: نسبة إنجاز 100% بعد تسليم كل الكميات');

    let tbAfterBulk = await json('GET', '/reports/trial-balance', undefined, token);
    assert.strictEqual(tbAfterBulk.data.balanced, true, 'توقع: ميزان المراجعة متوازن بعد كامل دورة أمر الجملة');

    console.log('PART C (أمر تجميع مدرسة بتكلفة متعددة المخرجات وتسليم على دفعات): نجح.');

    // =====================================================================================
    // PART D — استيراد بنود أمر الجملة من إكسل: مطابقة SKU، وتقرير أخطاء الصفوف دون اختراع.
    // =====================================================================================
    const importBase64 = await buildImportWorkbookBase64();
    const importResult = await json('POST', '/bulk-orders/import-lines', { fileDataBase64: importBase64 }, token);
    assert.strictEqual(importResult.status, 200);
    assert.strictEqual(importResult.data.lines.length, 2, 'توقع: سطران صالحان فقط (GARM-A وGARM-B) من أصل 4 صفوف بيانات');
    assert.ok(importResult.data.lines.find((l) => l.itemId === garmentAId && l.qty === 2 && l.sizeLabel === '40'));
    assert.ok(importResult.data.lines.find((l) => l.itemId === garmentBId && l.qty === 1));
    assert.strictEqual(importResult.data.errors.length, 2, 'توقع: خطآن — رمز غير موجود (GARM-NOPE) وكمية غير صحيحة (صفر)');
    assert.ok(importResult.data.errors.some((e) => e.message.includes('GARM-NOPE')));

    // التحقق من أن الاستيراد لا يُنشئ أمر الجملة من تلقاء نفسه — فقط يُرجع بنوداً للمراجعة.
    const bulkOrdersListBeforeCreate = await json('GET', '/bulk-orders', undefined, token);
    const countBefore = bulkOrdersListBeforeCreate.data.length;
    const createdFromImport = await json('POST', '/bulk-orders', {
      customerEntityId: schoolId, lines: importResult.data.lines.map((l) => ({ itemId: l.itemId, qty: l.qty, unitPrice: l.unitPrice, sizeLabel: l.sizeLabel, personName: l.personName })),
    }, token);
    assert.strictEqual(createdFromImport.status, 201);
    const bulkOrdersListAfterCreate = await json('GET', '/bulk-orders', undefined, token);
    assert.strictEqual(bulkOrdersListAfterCreate.data.length, countBefore + 1, 'توقع: سطور الاستيراد تحتاج طلب إنشاء صريح منفصل');

    console.log('PART D (استيراد بنود أمر الجملة من إكسل): نجح.');

    // =====================================================================================
    // PART E — تقارير إضافية: مقاسات العملاء، الدفعات غير المسوّاة حسب نوع المستند.
    // =====================================================================================
    const measurementsReport = await json('GET', '/reports/customers/measurements', undefined, token);
    const mpReportRow = measurementsReport.data.find((r) => r.customer_name === customer.data.name);
    assert.ok(mpReportRow && mpReportRow.measurements.chest === 52, 'توقع: تقرير مقاسات العملاء يُظهر قيم الحقول المخصصة الفعلية');

    const unsettledByRefType = await json('GET', '/reports/deposits/unsettled-advances?refType=work_order', undefined, token);
    assert.strictEqual(unsettledByRefType.data.length, 0, 'توقع: لا توجد دفعات مقدمة غير مسوّاة لأوامر العمل (العربون الوحيد سُوِّي بالكامل أعلاه)');

    const byCustomerReport = await json('GET', '/reports/work-orders/by-customer?kind=تفصيل', undefined, token);
    assert.ok(byCustomerReport.data.find((r) => r.customer_name === customer.data.name));

    console.log('PART E (تقارير إضافية): نجح.');

    // Final tie-out: inventory value vs account 1200, after the full Phase 2 scenario.
    const invAccountRow = tbAfterBulk.data.rows.find((r) => r.code === '1200');
    const invAccountNet = Number(invAccountRow.debit) - Number(invAccountRow.credit);
    const valuation = await json('GET', '/reports/inventory/stock-valuation', undefined, token);
    assert.ok(Math.abs(valuation.data.totalValue - invAccountNet) < 0.5, `توقع: قيمة المخزون (${valuation.data.totalValue}) تطابق رصيد حساب 1200 (${invAccountNet})`);

    console.log('كل اختبارات المرحلة الثانية من متجر الأقمشة والتفصيل نجحت.');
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
