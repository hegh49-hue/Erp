// End-to-end proof for the "مشغل نسائي" (women's tailoring workshop) sub-template (Request H)
// — a layer on top of fabric/tailoring Phase 2's تفصيل work order, not a new document type.
// Covers: occasion-date/urgency sorting+alerting, customer-fabric bailment staying completely
// outside inventory/costing, per-stage piece-rate wage accrual at the moment the stage is
// actually reached, appointment conflict detection, the new granular "عرض مقاسات العملاء"
// permission actually hiding data from an unpermissioned user, extra independently-priced
// invoice line items, alterations, and the usual inventory-vs-trial-balance tie-out. Same
// throwaway-SQLite-file harness as every other test-*.js script. Re-runnable any time:
// `node scripts/test-womens-workshop.js`.
const path = require('path');
const os = require('os');
const fs = require('fs');
const assert = require('assert');

const tmpDbPath = path.join(os.tmpdir(), `erp-test-womens-workshop-${Date.now()}-${process.pid}.db`);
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

    await json('PUT', '/settings/company', { vatNumber: '300000000000003', name: 'مشغل نسائي اختبار', businessType: 'fabric_tailoring' }, token);
    const wh = await json('POST', '/inventory/warehouses', { name: 'المشغل' }, token);
    const warehouseId = wh.data.id;
    const cashier = await json('POST', '/pos/cashiers', { name: 'كاشير الاختبار' }, token);
    const cashierId = cashier.data.id;
    const customer = await json('POST', '/customers', { name: 'عميلة المشغل' }, token);
    const customerId = customer.data.id;
    const tailor = await json('POST', '/employees', { name: 'خياطة اختبار' }, token);
    const tailorId = tailor.data.id;

    // =====================================================================================
    // PART A — إعدادات المشغل: نسبة العربون الافتراضية + مهلة تنبيه المناسبة.
    // =====================================================================================
    const companyBefore = await json('GET', '/settings/company', undefined, token);
    assert.strictEqual(Number(companyBefore.data.tailoring_default_deposit_percent), 50, 'توقع: نسبة عربون افتراضية 50% من الترحيل');
    const tailoringSettings = await json('PUT', '/settings/tailoring', { occasionAlertDays: 5, defaultDepositPercent: 40 }, token);
    assert.strictEqual(tailoringSettings.status, 200);
    assert.strictEqual(Number(tailoringSettings.data.tailoring_default_deposit_percent), 40);
    assert.strictEqual(Number(tailoringSettings.data.tailoring_occasion_alert_days), 5);
    console.log('PART A (إعدادات نسبة العربون ومهلة التنبيه): نجح.');

    // =====================================================================================
    // PART B — أمر تفصيل بتاريخ مناسبة واستعجال، مراحل مخصَّصة بعامل+أجر قطعة لكل مرحلة، قماش
    // عميل كأمانة بلا أي أثر على المخزون، فاتورة ببنود إضافية مستقلة.
    // =====================================================================================
    const cutStage = await json('POST', '/work-orders/stages', { code: 'cut_wh', label: 'قص', sortOrder: 15 }, token);
    const sewingStage = await json('POST', '/work-orders/stages', { code: 'sewing_wh', label: 'خياطة', sortOrder: 16 }, token);
    assert.strictEqual(sewingStage.status, 201);

    const dressService = await json('POST', '/inventory/items', { name: 'تفصيل فستان', unit: 'قطعة', nature: 'service', price: 400, taxable: true }, token);
    const dressServiceId = dressService.data.id;

    const occasionDate = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10); // بعد يومين -> ضمن مهلة 5 أيام
    const order = await json('POST', '/work-orders', {
      kind: 'تفصيل', customerEntityId: customerId, outputItemId: dressServiceId, plannedQty: 1,
      sourceWarehouseId: warehouseId, targetWarehouseId: warehouseId, dueDate: occasionDate,
      occasionDate, urgency: 'rush', isCustomerFabric: true, referenceModel: 'موديل رقم 12',
      customerFabric: [{ description: 'قماش حرير أحمر من العميلة', qty: 3, unit: 'متر' }],
    }, token);
    assert.strictEqual(order.status, 201);
    const orderId = order.data.id;
    assert.strictEqual(order.data.urgency, 'rush');
    assert.strictEqual(!!order.data.is_customer_fabric, true);
    await json('POST', `/work-orders/${orderId}/approve`, undefined, token);

    // قماش العميل أمانة فقط — سُجِّل، ولا أثر له على المخزون (لا صنف، لا دفعة/batch، لا حركة مخزون).
    const bailments = await json('GET', `/work-orders/${orderId}/fabric-bailments`, undefined, token);
    assert.strictEqual(bailments.data.length, 1);
    assert.strictEqual(Number(bailments.data[0].qty), 3);
    const tbBeforeFabricWork = await json('GET', '/reports/trial-balance', undefined, token);
    const invRowBefore = tbBeforeFabricWork.data.rows.find((r) => r.code === '1200');
    const invValueBefore = invRowBefore ? Number(invRowBefore.debit) - Number(invRowBefore.credit) : 0;

    // عامل + أجر بالقطعة لمرحلة الخياطة تحديداً على هذا الأمر.
    const assignPut = await json('PUT', `/work-orders/${orderId}/stage-assignments`, { stageId: sewingStage.data.id, employeeEntityId: tailorId, pieceRate: 75 }, token);
    assert.strictEqual(assignPut.status, 200);

    // التقدّم عبر قص (بلا أجر مُعيَّن) ثم خياطة (أجر مُعيَّن) — الأجر يُستحَق فور الوصول لمرحلة
    // الخياطة فعلياً، لا عند إنهاء الأمر بالكامل.
    await json('POST', `/work-orders/${orderId}/advance-stage`, { stageId: cutStage.data.id }, token);
    const laborBeforeSewing = await json('GET', `/work-orders/${orderId}`, undefined, token);
    assert.strictEqual(laborBeforeSewing.data.labor.length, 0, 'توقع: لا أجر مُستحَق بعد قبل الوصول لمرحلة الخياطة');

    const afterSewing = await json('POST', `/work-orders/${orderId}/advance-stage`, { stageId: sewingStage.data.id }, token);
    assert.strictEqual(afterSewing.status, 200);
    const orderAfterSewing = await json('GET', `/work-orders/${orderId}`, undefined, token);
    assert.strictEqual(orderAfterSewing.data.labor.length, 1, 'توقع: أجر واحد استُحِقَّ فور الوصول الفعلي لمرحلة الخياطة');
    assert.strictEqual(Number(orderAfterSewing.data.labor[0].amount), 75);
    assert.strictEqual(orderAfterSewing.data.stageAssignments[0].wage_accrued, 1);

    // لا تكرار: التقدّم مجدداً لا يُعيد استحقاق نفس الأجر (wage_accrued=true يمنع إعادة الاستدعاء).
    const readyStage = (await json('GET', '/work-orders/stages', undefined, token)).data.find((s) => s.code === 'ready');
    await json('POST', `/work-orders/${orderId}/advance-stage`, { stageId: readyStage.id }, token);
    const orderAtReady = await json('GET', `/work-orders/${orderId}`, undefined, token);
    assert.strictEqual(orderAtReady.data.labor.length, 1, 'توقع: لا استحقاق أجر إضافي بعد مرحلة الخياطة');

    // تاريخ المناسبة ضمن مهلة التنبيه (5 أيام)، لكن ليس بعد عند "جاهز" — ننتقل لـ"جاهز" أعلاه،
    // لذا يجب ألا يُحتسَب ضمن "المقترب" الآن (الشرط: ليس جاهزاً/مُسلَّماً).
    const alertsAtReady = await json('GET', '/work-orders/alerts-count', undefined, token);
    const occasionCountAtReady = alertsAtReady.data.occasionApproaching;

    // قماش العميل لم يُستهلَك بعد عبر /consume (لا تحتاجه خدمة بلا وصفة) — إنهاء الأمر مباشرة.
    const complete = await json('POST', `/work-orders/${orderId}/complete`, { producedQty: 1, wasteQty: 0 }, token);
    assert.strictEqual(complete.status, 200);

    // إرجاع جزء من قماش العميل عند التسليم.
    const bailmentId = bailments.data[0].id;
    const returnFabric = await json('POST', `/work-orders/fabric-bailments/${bailmentId}/return`, { returnedQty: 2.5 }, token);
    assert.strictEqual(returnFabric.status, 200);
    assert.strictEqual(Number(returnFabric.data.returned_qty), 2.5);

    // بند إضافي مستقل على الفاتورة (إكسسوار) — سعر وتكلفة مستقلان عن رسم التفصيل نفسه.
    const accessory = await json('POST', '/inventory/items', { name: 'حزام مطرَّز', unit: 'قطعة', isStockTracked: true, price: 60, taxable: true }, token);
    const accessoryId = accessory.data.id;
    await json('POST', `/inventory/items/${accessoryId}/receive`, { warehouseId, qty: 10, unitCost: 30, moveDate: '2026-01-10' }, token);

    const invoice = await json('POST', `/work-orders/${orderId}/invoice`, {
      cashierId, payMethod: 'credit_customer', unitPrice: 400, qty: 1,
      extraItems: [{ itemId: accessoryId, qty: 1, unitPrice: 60 }],
    }, token);
    assert.strictEqual(invoice.status, 201, `توقع فوترة ناجحة (الفعلي: ${JSON.stringify(invoice.data)})`);
    assert.strictEqual(invoice.data.total, 460, 'توقع: 400 (تفصيل) + 60 (حزام) — لا سطر قماش على الفاتورة إطلاقاً لأن القماش من العميلة');
    assert.strictEqual(invoice.data.lines.length, 2);

    // قماش العميل (أمانة) لم يترك أي أثر على المخزون أو ميزان المراجعة طوال الدورة — التغيّر في
    // حساب 1200 يعود بالكامل للإكسسوار المُستلَم والمُباع، لا شيء للقماش.
    const tbAfter = await json('GET', '/reports/trial-balance', undefined, token);
    assert.strictEqual(tbAfter.data.balanced, true, 'توقع: ميزان المراجعة متوازن بعد دورة أمر المشغل الكاملة');
    const invRowAfter = tbAfter.data.rows.find((r) => r.code === '1200');
    const invValueAfter = Number(invRowAfter.debit) - Number(invRowAfter.credit);
    assert.ok(Math.abs((invValueAfter - invValueBefore) - (10 * 30 - 1 * 30)) < 0.01, 'توقع: التغيّر في قيمة المخزون يعود فقط لاستلام وبيع الإكسسوار، لا للقماش');

    console.log('PART B (أمر تفصيل: مناسبة/استعجال، قماش أمانة، أجر مرحلة، بند إضافي): نجح.');

    // =====================================================================================
    // PART C — ترتيب لوحة المتابعة حسب أقرب تاريخ مناسبة.
    // =====================================================================================
    const farDueDate = new Date(Date.now() + 60 * 86400000).toISOString().slice(0, 10);
    const farOrder = await json('POST', '/work-orders', {
      kind: 'تفصيل', customerEntityId: customerId, outputItemId: dressServiceId, plannedQty: 1,
      sourceWarehouseId: warehouseId, targetWarehouseId: warehouseId, dueDate: farDueDate,
    }, token);
    await json('POST', `/work-orders/${farOrder.data.id}/approve`, undefined, token);
    const nearOccasion = new Date(Date.now() + 1 * 86400000).toISOString().slice(0, 10);
    const nearOrder = await json('POST', '/work-orders', {
      kind: 'تفصيل', customerEntityId: customerId, outputItemId: dressServiceId, plannedQty: 1,
      sourceWarehouseId: warehouseId, targetWarehouseId: warehouseId, occasionDate: nearOccasion, urgency: 'urgent',
    }, token);
    await json('POST', `/work-orders/${nearOrder.data.id}/approve`, undefined, token);

    const board = await json('GET', '/work-orders/board', undefined, token);
    const receivedCol = board.data.find((c) => c.stage.code === 'received');
    const idxNear = receivedCol.orders.findIndex((o) => o.id === nearOrder.data.id);
    const idxFar = receivedCol.orders.findIndex((o) => o.id === farOrder.data.id);
    assert.ok(idxNear >= 0 && idxFar >= 0 && idxNear < idxFar, 'توقع: الأمر الأقرب لتاريخ المناسبة يظهر أولاً في اللوحة');

    const alertsAfterNear = await json('GET', '/work-orders/alerts-count', undefined, token);
    assert.ok(alertsAfterNear.data.occasionApproaching >= occasionCountAtReady + 1, 'توقع: ارتفاع عدّاد "المناسبة المقتربة" بعد إنشاء أمر بتاريخ مناسبة قريب لم يصل "جاهز" بعد');

    console.log('PART C (ترتيب اللوحة وتنبيه المناسبة المقتربة): نجح.');

    // =====================================================================================
    // PART D — تعديل ثوب جاهز (alteration): رسم ثابت بلا قماش، دورة سريعة.
    // =====================================================================================
    const alterationFee = await json('POST', '/inventory/items', { name: 'تعديل مقاس (تضييق/توسيع)', unit: 'قطعة', nature: 'service', price: 30, taxable: true }, token);
    const alterationOrder = await json('POST', '/work-orders', {
      kind: 'تفصيل', customerEntityId: customerId, outputItemId: alterationFee.data.id, plannedQty: 1,
      sourceWarehouseId: warehouseId, targetWarehouseId: warehouseId, orderSubtype: 'alteration',
    }, token);
    assert.strictEqual(alterationOrder.data.order_subtype, 'alteration');
    await json('POST', `/work-orders/${alterationOrder.data.id}/approve`, undefined, token);
    await json('POST', `/work-orders/${alterationOrder.data.id}/complete`, { producedQty: 1, wasteQty: 0 }, token);
    await json('POST', `/work-orders/${alterationOrder.data.id}/invoice`, { cashierId, payMethod: 'نقدي', unitPrice: 30, qty: 1 }, token);

    const alterationsReport = await json('GET', '/reports/work-orders/alterations', undefined, token);
    assert.ok(alterationsReport.data.some((r) => r.doc_no === alterationOrder.data.doc_no), 'توقع: تقرير التعديلات يُظهر أمر "alteration" الذي أنشأناه');

    console.log('PART D (تعديل ثوب جاهز): نجح.');

    // =====================================================================================
    // PART E — مواعيد (قياس/تجربة/تسليم) مع تحقّق التعارض.
    // =====================================================================================
    const measureAppt = await json('POST', '/appointments', {
      resourceType: 'employee', resourceId: tailorId, appointmentType: 'measurement', refType: 'work_order', refId: orderId,
      customerEntityId: customerId, startsAt: '2026-03-01T10:00:00Z', endsAt: '2026-03-01T10:30:00Z',
    }, token);
    assert.strictEqual(measureAppt.status, 201);

    const conflicting = await json('POST', '/appointments', {
      resourceType: 'employee', resourceId: tailorId, appointmentType: 'fitting',
      startsAt: '2026-03-01T10:15:00Z', endsAt: '2026-03-01T10:45:00Z',
    }, token);
    assert.strictEqual(conflicting.status, 409, 'توقع: رفض موعد متعارض لنفس العاملة في نفس النطاق الزمني');

    const nonConflicting = await json('POST', '/appointments', {
      resourceType: 'employee', resourceId: tailorId, appointmentType: 'fitting',
      startsAt: '2026-03-01T10:30:00Z', endsAt: '2026-03-01T11:00:00Z',
    }, token);
    assert.strictEqual(nonConflicting.status, 201, 'توقع: قبول موعد يبدأ تماماً حيث ينتهي الآخر (نطاق نصف مفتوح)');

    const dayList = await json('GET', '/appointments?from=2026-03-01T00:00:00Z&to=2026-03-02T00:00:00Z', undefined, token);
    assert.strictEqual(dayList.data.length, 2);

    console.log('PART E (مواعيد وتحقّق التعارض): نجح.');

    // =====================================================================================
    // PART F — الصلاحية الدقيقة الجديدة "عرض مقاسات العملاء": تُخفي البيانات فعلياً عن مستخدم
    // لا يملكها (في الواجهة الخلفية للتقارير والقراءة مباشرةً)، وتظهر بعد منحها صراحةً.
    // =====================================================================================
    // دور accountant لا "cashier" هنا تحديداً: تقرير المقاسات نفسه مقصور أصلاً على admin/
    // accountant على مستوى تركيب الراوتر (نفس حماية كل تقارير العملاء الأخرى) — فاختبار
    // الصلاحية الدقيقة يحتاج مستخدماً يستطيع أصلاً الوصول لمسار التقرير بحكم دوره، ليثبت أن
    // الحجب هنا سببه الصلاحية الدقيقة تحديداً لا نقص صلاحية الدور العام.
    const unprivilegedUser = await json('POST', '/users', { username: 'accountant_wh', password: 'Passw0rd123', fullName: 'محاسبة بلا صلاحية مقاسات', role: 'accountant' }, token);
    assert.strictEqual(unprivilegedUser.status, 201, `توقع إنشاء مستخدم (الفعلي: ${JSON.stringify(unprivilegedUser.data)})`);
    const unprivLogin = await json('POST', '/auth/login', { username: 'accountant_wh', password: 'Passw0rd123' });
    const unprivToken = unprivLogin.data.token;

    const profile = await json('POST', '/measurement-profiles', { customerEntityId: customerId, label: 'مقاس فستان', measurements: { chest: 90 } }, token);
    assert.strictEqual(profile.status, 201);

    const blockedList = await json('GET', `/measurement-profiles?customerId=${customerId}`, undefined, unprivToken);
    assert.strictEqual(blockedList.status, 403, 'توقع: حجب مقاسات العملاء عن كاشير لا يملك الصلاحية الدقيقة رغم أن دوره يسمح له عادة بهذا المسار');
    const blockedReport = await json('GET', '/reports/customers/measurements', undefined, unprivToken);
    assert.strictEqual(blockedReport.status, 403, 'توقع: حجب تقرير المقاسات أيضاً');

    // منح الصلاحية صراحةً -> يصبح الوصول متاحاً فوراً دون حاجة لتسجيل دخول جديد (تُفحَص من
    // قاعدة البيانات في كل طلب، لا من الـ JWT).
    const registry = await json('GET', '/users/permissions/registry', undefined, token);
    assert.ok(registry.data.some((p) => p.key === 'view_customer_measurements'));
    const grantResult = await json('PUT', `/users/${unprivilegedUser.data.user.id}/permissions`, { permissionKeys: ['view_customer_measurements'] }, token);
    assert.deepStrictEqual(grantResult.data, ['view_customer_measurements']);

    const allowedList = await json('GET', `/measurement-profiles?customerId=${customerId}`, undefined, unprivToken);
    assert.strictEqual(allowedList.status, 200, 'توقع: وصول فوري بعد المنح دون تسجيل دخول جديد');
    const allowedReport = await json('GET', '/reports/customers/measurements', undefined, unprivToken);
    assert.strictEqual(allowedReport.status, 200);

    // سحب الصلاحية -> يُحجَب الوصول فوراً مجدداً.
    await json('PUT', `/users/${unprivilegedUser.data.user.id}/permissions`, { permissionKeys: [] }, token);
    const revokedList = await json('GET', `/measurement-profiles?customerId=${customerId}`, undefined, unprivToken);
    assert.strictEqual(revokedList.status, 403, 'توقع: حجب فوري بعد سحب الصلاحية');

    // مرفقات أمر التفصيل (صور مرجعية) محجوبة بنفس الصلاحية لأن kind='تفصيل'، لكن ليست محجوبة
    // عن بيانات الأمر الأساسية نفسها (الحالة/التواريخ/السعر تبقى مرئية لأي كاشير عادي).
    const blockedAttachments = await json('GET', `/work-orders/${orderId}/attachments`, undefined, unprivToken);
    assert.strictEqual(blockedAttachments.status, 403);
    const orderDetailAsUnpriv = await json('GET', `/work-orders/${orderId}`, undefined, unprivToken);
    assert.strictEqual(orderDetailAsUnpriv.status, 200, 'توقع: بيانات الأمر الأساسية (غير المقاسات/الصور) تبقى مرئية لكاشير عادي');

    console.log('PART F (الصلاحية الدقيقة الجديدة لعرض مقاسات العملاء): نجح.');

    // =====================================================================================
    // PART G — تقارير إضافية: حسب الاستعجال، أجور العاملين حسب المرحلة، إيراد حسب الخدمة.
    // =====================================================================================
    const byUrgency = await json('GET', '/reports/work-orders/by-urgency?kind=تفصيل', undefined, token);
    assert.ok(byUrgency.data.find((r) => r.urgency === 'rush' && r.order_count >= 1));

    const wagesByStage = await json('GET', '/reports/work-orders/wages-by-stage', undefined, token);
    assert.ok(wagesByStage.data.some((r) => r.employee_name === tailor.data.name && Number(r.total_amount) === 75));

    const revenueByService = await json('GET', '/reports/work-orders/revenue-by-service', undefined, token);
    assert.ok(revenueByService.data.some((r) => r.item_name === dressService.data.name));
    assert.ok(revenueByService.data.some((r) => r.item_name === accessory.data.name));

    console.log('PART G (تقارير إضافية): نجح.');

    console.log('كل اختبارات المشغل النسائي نجحت.');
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
