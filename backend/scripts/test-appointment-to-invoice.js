// إثبات شامل لتحويل الموعد لفاتورة بنقرة واحدة (appointment_services + POST
// /appointments/:id/invoice) — سدّ الفجوة التي طلبها المنسّق بعد مراجعة المرحلة 2 من طلب I:
// بنود خدمة حقيقية مرتبطة بالموعد، تُستهلَك مباشرة عبر performCheckout بدل إعادة إدخالها
// يدوياً في نقطة البيع. نفس حاوية SQLite المؤقتة المستخدَمة في بقية سكربتات test-*.js.
const path = require('path');
const os = require('os');
const fs = require('fs');
const assert = require('assert');

const tmpDbPath = path.join(os.tmpdir(), `erp-test-appt-invoice-${Date.now()}-${process.pid}.db`);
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

    await json('PUT', '/settings/company', { vatNumber: '300000000000003', name: 'صالون الاختبار', businessType: 'beauty_salon' }, token);
    const cashier = await json('POST', '/pos/cashiers', { name: 'كاشير الاختبار' }, token);
    const cashierId = cashier.data.id;
    const customer = await json('POST', '/customers', { name: 'عميلة اختبار التحويل' }, token);
    const customerId = customer.data.id;
    const stylist = await json('POST', '/employees', { name: 'مصففة اختبار التحويل' }, token);
    const stylistId = stylist.data.id;
    const otherStylist = await json('POST', '/employees', { name: 'مصففة ثانية' }, token);
    const otherStylistId = otherStylist.data.id;
    const hairCut = await json('POST', '/inventory/items', { name: 'قص شعر', nature: 'service', price: 80, taxable: true, isSellable: true }, token);
    const hairCutId = hairCut.data.id;
    const blowDry = await json('POST', '/inventory/items', { name: 'سشوار', nature: 'service', price: 40, taxable: true, isSellable: true }, token);
    const blowDryId = blowDry.data.id;

    // ================================================================================
    // PART A: الدورة الكاملة — حجز، إضافة بندين (موظفة مختلفة لكل بند)، تحويل لفاتورة.
    // ================================================================================
    const now = new Date();
    const appt = await json('POST', '/appointments', {
      resourceType: 'employee', resourceId: stylistId, appointmentType: 'service_visit',
      customerEntityId: customerId, startsAt: now.toISOString(), endsAt: new Date(now.getTime() + 3600000).toISOString(),
    }, token);
    assert.strictEqual(appt.status, 201, JSON.stringify(appt.data));
    const apptId = appt.data.id;

    // لا يمكن الفوترة بلا بنود.
    const emptyInvoiceAttempt = await json('POST', `/appointments/${apptId}/invoice`, { cashierId, payMethod: 'نقدي' }, token);
    assert.strictEqual(emptyInvoiceAttempt.status, 400, 'توقع رفض فوترة موعد بلا بنود خدمة');

    const line1 = await json('POST', `/appointments/${apptId}/services`, { itemId: hairCutId, qty: 1, staffEntityId: stylistId }, token);
    assert.strictEqual(line1.status, 201, JSON.stringify(line1.data));
    closeTo(line1.data.unit_price, 80, 'توقع أخذ السعر من الصنف تلقائياً');
    // بند ثانٍ بلا موظفة محدَّدة — يجب أن يرث موظفة الموعد نفسه (stylistId) عند الفوترة.
    const line2 = await json('POST', `/appointments/${apptId}/services`, { itemId: blowDryId, qty: 1, unitPrice: 35 }, token);
    assert.strictEqual(line2.status, 201, JSON.stringify(line2.data));

    const listLines = await json('GET', `/appointments/${apptId}/services`, undefined, token);
    assert.strictEqual(listLines.data.length, 2, 'توقع بندين مسجَّلين على الموعد');

    const invoiceRes = await json('POST', `/appointments/${apptId}/invoice`, { cashierId, payMethod: 'نقدي' }, token);
    assert.strictEqual(invoiceRes.status, 201, JSON.stringify(invoiceRes.data));
    // 80 + 35 = 115 شامل الضريبة (الأسعار شاملة الضريبة كبقية نقطة البيع في هذا النظام).
    closeTo(invoiceRes.data.total, 115, 'توقع إجمالي الفاتورة = مجموع بندي الموعد');

    // الموعد صار مفوترَاً ومكتملاً، ولا يمكن تعديل بنوده أو إعادة فوترته.
    const apptListRes = await fetch(`${base}/appointments?from=2000-01-01&to=2100-01-01`, { headers: { Authorization: `Bearer ${token}` } }).then((r) => r.json());
    const apptRow = apptListRes.find((a) => a.id === apptId);
    assert.ok(apptRow, 'توقع ظهور الموعد في القائمة');
    assert.strictEqual(apptRow.invoice_id, invoiceRes.data.id, 'توقع تسجيل رقم الفاتورة على الموعد');
    assert.strictEqual(apptRow.status, 'completed', 'توقع تحويل حالة الموعد لمكتمل تلقائياً عند الفوترة');

    const blockedServiceAdd = await json('POST', `/appointments/${apptId}/services`, { itemId: hairCutId, qty: 1 }, token);
    assert.strictEqual(blockedServiceAdd.status, 409, 'توقع منع إضافة بند لموعد مفوتَر');
    const blockedServiceDelete = await fetch(`${base}/appointments/${apptId}/services/${line1.data.id}`, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } });
    assert.strictEqual(blockedServiceDelete.status, 409, 'توقع منع حذف بند من موعد مفوتَر');
    const blockedReinvoice = await json('POST', `/appointments/${apptId}/invoice`, { cashierId, payMethod: 'نقدي' }, token);
    assert.strictEqual(blockedReinvoice.status, 409, 'توقع منع تحويل نفس الموعد لفاتورة مرتين');

    // عزو كل بند لموظفته الصحيحة في سطور الفاتورة الفعلية (قاعدة بيانات مباشرة، كإثبات دقيق).
    const { pool } = require('../src/db/pool');
    const { rows: invLines } = await pool.query('SELECT * FROM pos_invoice_lines WHERE invoice_id = $1 ORDER BY unit_price DESC', [invoiceRes.data.id]);
    assert.strictEqual(invLines.length, 2, 'توقع سطرين في الفاتورة الفعلية');
    assert.strictEqual(invLines[0].staff_entity_id, stylistId, 'توقع عزو بند قص الشعر لموظفته المحدَّدة صراحة');
    assert.strictEqual(invLines[1].staff_entity_id, stylistId, 'توقع وراثة بند السشوار لموظفة الموعد نفسه إذ لم يُحدَّد له موظفة صريحة');
    console.log('PART A (دورة كاملة: حجز→بندان بموظفتين→تحويل لفاتورة→منع التعديل/إعادة الفوترة): نجح.');

    // ================================================================================
    // PART B: موظفة مختلفة صراحة لبند واحد تَطغى على موظفة الموعد.
    // ================================================================================
    const appt2 = await json('POST', '/appointments', {
      resourceType: 'employee', resourceId: stylistId, appointmentType: 'service_visit',
      customerEntityId: customerId, startsAt: new Date(now.getTime() + 2 * 3600000).toISOString(), endsAt: new Date(now.getTime() + 3 * 3600000).toISOString(),
    }, token);
    const appt2Id = appt2.data.id;
    await json('POST', `/appointments/${appt2Id}/services`, { itemId: hairCutId, qty: 1, staffEntityId: otherStylistId }, token);
    const invoice2 = await json('POST', `/appointments/${appt2Id}/invoice`, { cashierId, payMethod: 'نقدي' }, token);
    assert.strictEqual(invoice2.status, 201, JSON.stringify(invoice2.data));
    const { rows: invLines2 } = await pool.query('SELECT * FROM pos_invoice_lines WHERE invoice_id = $1', [invoice2.data.id]);
    assert.strictEqual(invLines2[0].staff_entity_id, otherStylistId, 'توقع عزو البند لموظفته الصريحة لا لموظفة الموعد');
    console.log('PART B (عزو بند لموظفة مختلفة صراحة عن موظفة الموعد): نجح.');

    // ================================================================================
    // PART C: تسوية عربون مسجَّل على الموعد (نفس آلية فوترة أمر العمل المباشرة).
    // ================================================================================
    const appt3 = await json('POST', '/appointments', {
      resourceType: 'employee', resourceId: stylistId, appointmentType: 'bridal_event',
      customerEntityId: customerId, startsAt: new Date(now.getTime() + 4 * 3600000).toISOString(), endsAt: new Date(now.getTime() + 6 * 3600000).toISOString(),
    }, token);
    const appt3Id = appt3.data.id;
    const deposit = await json('POST', '/deposits/advance', { refType: 'appointment', refId: appt3Id, customerEntityId: customerId, amount: 50, cashierId }, token);
    assert.strictEqual(deposit.status, 201, JSON.stringify(deposit.data));
    await json('POST', `/appointments/${appt3Id}/services`, { itemId: hairCutId, qty: 1 }, token);
    const invoice3 = await json('POST', `/appointments/${appt3Id}/invoice`, { cashierId, payMethod: 'credit_customer' }, token);
    assert.strictEqual(invoice3.status, 201, JSON.stringify(invoice3.data));
    closeTo(invoice3.data.depositSettled, 50, 'توقع تسوية كامل العربون (50 ر.س) ضد فاتورة الموعد الآجلة');
    console.log('PART C (تسوية عربون المناسبة تلقائياً عند تحويل الموعد لفاتورة آجلة): نجح.');

    // ميزان المراجعة يبقى متوازناً بعد كل هذه العمليات.
    const tb = await json('GET', '/reports/trial-balance', undefined, token);
    assert.strictEqual(tb.data.balanced, true, 'توقع ميزان مراجعة متوازن بعد كل عمليات التحويل');
    console.log('PART D (ميزان المراجعة متوازن بعد كل التحويلات): نجح.');

    console.log('\nكل اختبارات تحويل الموعد لفاتورة نجحت.');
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
