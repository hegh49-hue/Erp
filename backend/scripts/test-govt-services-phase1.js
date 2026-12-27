// End-to-end proof for مكتب خدمات وتعقيب معاملات (طلب G)، المرحلة 1 — migration 049 +
// services/govtTransactions.js + trust-fund additions to services/deposits.js +
// routes/govtServices.js. Same throwaway-SQLite-file harness as the other test-*.js scripts.
const path = require('path');
const os = require('os');
const fs = require('fs');
const assert = require('assert');

const tmpDbPath = path.join(os.tmpdir(), `erp-test-govt1-${Date.now()}-${process.pid}.db`);
process.env.SQLITE_PATH = tmpDbPath;
process.env.PORT = '0';
process.env.HOST = '127.0.0.1';
require('dotenv').config();

function closeTo(actual, expected, msg) {
  assert.ok(Math.abs(Number(actual) - expected) < 0.01, `${msg} (actual: ${actual}, expected: ${expected})`);
}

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
  const { pool } = require('../src/db/pool');
  const { getAccountByCode } = require('../src/services/inventory');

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

    await json('PUT', '/settings/company', { vatNumber: '300000000000003', name: 'مكتب اختبار الخدمات', businessType: 'govt_office' }, token);
    const cashier = await json('POST', '/pos/cashiers', { name: 'كاشير المكتب' }, token);
    const { id: cashierId } = cashier.data;
    const customer = await json('POST', '/customers', { name: 'عميل تعقيب اختبار' }, token);
    const { id: customerId } = customer.data;
    const customer2 = await json('POST', '/customers', { name: 'عميل تعقيب آخر' }, token);
    const { id: customerId2 } = customer2.data;
    const agentEmp = await json('POST', '/employees', { name: 'معقّب اختبار' }, token);
    assert.strictEqual(agentEmp.status, 201, JSON.stringify(agentEmp.data));
    const agentEntityId = agentEmp.data.id;

    const revenueAccount = await getAccountByCode(pool, '4000');
    const onbehalfAccount = await getAccountByCode(pool, '1160');

    // ===================================================================================
    // 1) كتالوج الخدمات: رسم مكتب خاضع 100، رسم جهة حكومية خارج النطاق (بالتكلفة).
    // ===================================================================================
    const catalog = await json('POST', '/govt-services/catalog', {
      code: 'residency-renewal', name: 'تجديد إقامة', officeFeeAccountId: revenueAccount.id, officeFeeTaxTreatment: 'taxable',
      officeFeeDefaultAmount: 115, govtFeeAccountId: onbehalfAccount.id, govtFeeTaxTreatment: 'out_of_scope', hasGovtFee: true,
    }, token);
    assert.strictEqual(catalog.status, 201, JSON.stringify(catalog.data));
    const serviceId = catalog.data.id;

    // لجنة/عمولة 10% على رسم المكتب فقط، لهذا النوع من المعاملات تحديداً.
    const commission = await json('POST', '/commission-rules', { scopeType: 'transaction_type', scopeValue: 'residency-renewal', ratePercent: 10 }, token);
    assert.strictEqual(commission.status, 201, JSON.stringify(commission.data));

    // ===================================================================================
    // 2) معاملة: رسم مكتب 115 (صافي 100 + ضريبة 15)، معقّب محدَّد.
    // ===================================================================================
    const txn = await json('POST', '/govt-services/transactions', {
      customerEntityId: customerId, govtServiceId: serviceId, agentEntityId, officeFeeAmount: 115, note: 'تجديد إقامة - اختبار',
    }, token);
    assert.strictEqual(txn.status, 201, JSON.stringify(txn.data));
    const workOrderId = txn.data.id;

    // مرحلة إضافية مخصَّصة لنشاط "مكتب خدمات" — موجودة أصلاً (migration 049)، لا بناء جديد.
    const stages = await json('GET', '/work-orders/stages', undefined, token);
    const awaiting = stages.data.find((s) => s.code === 'awaiting_authority');
    assert.ok(awaiting, 'توقع: مرحلة "بانتظار الجهة الحكومية" موجودة');
    await json('POST', `/work-orders/${workOrderId}/approve`, {}, token);
    const advance = await json('POST', `/work-orders/${workOrderId}/advance-stage`, { stageId: awaiting.id }, token);
    assert.strictEqual(advance.status, 200, JSON.stringify(advance.data));

    // ===================================================================================
    // 3) مصروف نيابة عن العميل (رسم حكومي فعلي مدفوع) — ذمم مدينة على 1160.
    // ===================================================================================
    const expense = await json('POST', `/govt-services/transactions/${workOrderId}/onbehalf-expenses`, {
      customerEntityId: customerId, authority: 'الجوازات', amount: 300, referenceNo: 'REF-001', cashierId,
    }, token);
    assert.strictEqual(expense.status, 201, JSON.stringify(expense.data));

    let tb = await json('GET', '/reports/trial-balance', undefined, token);
    assert.strictEqual(tb.data.balanced, true, 'توقع: ميزان المراجعة متوازن بعد المصروف بالنيابة');

    // ===================================================================================
    // 4) فوترة المعاملة: رسم مكتب (115، صافي100+ضريبة15) + رسم حكومي (300 بالتكلفة بلا ضريبة)
    //    = إجمالي 415. يتحقق من توزيع الحسابات: جزء للإيراد 4000، جزء لتصفير 1160، والقيد متوازن.
    // ===================================================================================
    const invoice = await json('POST', `/govt-services/transactions/${workOrderId}/invoice`, { cashierId }, token);
    assert.strictEqual(invoice.status, 201, JSON.stringify(invoice.data));
    closeTo(invoice.data.invoice.total, 415, 'توقع: إجمالي فاتورة المعاملة 415');
    closeTo(invoice.data.invoice.subtotal, 400, 'توقع: صافي الفاتورة 400 (100 رسم مكتب + 300 رسم حكومي)');
    closeTo(invoice.data.invoice.vat, 15, 'توقع: ضريبة الفاتورة 15 (رسم المكتب فقط)');
    closeTo(invoice.data.invoice.commission_amount, 10, 'توقع: عمولة 10% على صافي رسم المكتب (100) = 10');
    assert.strictEqual(invoice.data.components.length, 2, 'توقع: مكوّنان على الفاتورة');

    tb = await json('GET', '/reports/trial-balance', undefined, token);
    assert.strictEqual(tb.data.balanced, true, 'توقع: ميزان المراجعة متوازن بعد فاتورة المعاملة');

    // المصروف بالنيابة أصبح مفوتَراً، فلا يظهر ضمن غير المفوتَر بعد الآن.
    const { rows: stillUnbilled } = await pool.query('SELECT * FROM onbehalf_expenses WHERE work_order_id = $1 AND is_invoiced = false', [workOrderId]);
    assert.strictEqual(stillUnbilled.length, 0, 'توقع: لا مصروفات غير مفوتَرة متبقية');

    // محاولة فوترة ثانية بلا رسوم/مصروفات جديدة يجب أن تُرفَض.
    const reInvoice = await json('POST', `/govt-services/transactions/${workOrderId}/invoice`, { cashierId }, token);
    assert.strictEqual(reInvoice.status, 400, 'توقع: رفض فوترة ثانية بلا رسوم جديدة');

    // ===================================================================================
    // 5) أموال أمانة/عهدة تموّل عدة معاملات — عميل آخر، معاملتان، أمانة واحدة تُسحَب منها مرتين.
    // ===================================================================================
    const txnA = await json('POST', '/govt-services/transactions', { customerEntityId: customerId2, govtServiceId: serviceId, officeFeeAmount: 115 }, token);
    const txnB = await json('POST', '/govt-services/transactions', { customerEntityId: customerId2, govtServiceId: serviceId, officeFeeAmount: 230 }, token);

    const trust = await json('POST', '/deposits/trust', { customerEntityId: customerId2, amount: 1000, cashierId }, token);
    assert.strictEqual(trust.status, 201, JSON.stringify(trust.data));
    const trustId = trust.data.deposit.id;

    tb = await json('GET', '/reports/trial-balance', undefined, token);
    assert.strictEqual(tb.data.balanced, true, 'توقع: ميزان المراجعة متوازن بعد تحصيل الأمانة');

    const invA = await json('POST', `/govt-services/transactions/${txnA.data.id}/invoice`, { cashierId, drawFromTrustDepositId: trustId }, token);
    assert.strictEqual(invA.status, 201, JSON.stringify(invA.data));
    closeTo(invA.data.depositSettled, 115, 'توقع: سُحب 115 بالكامل من الأمانة لصالح المعاملة الأولى');

    const invB = await json('POST', `/govt-services/transactions/${txnB.data.id}/invoice`, { cashierId, drawFromTrustDepositId: trustId }, token);
    assert.strictEqual(invB.status, 201, JSON.stringify(invB.data));
    closeTo(invB.data.depositSettled, 230, 'توقع: سُحب 230 من الأمانة لصالح المعاملة الثانية');

    tb = await json('GET', '/reports/trial-balance', undefined, token);
    assert.strictEqual(tb.data.balanced, true, 'توقع: ميزان المراجعة متوازن بعد سحب الأمانة لمعاملتين');

    // كشف تسوية الأمانة: مُستلَم 1000، مسحوب 345 (115+230) موزَّع على معاملتين، متبقٍ 655.
    const statement = await json('GET', `/deposits/trust/${trustId}/statement`, undefined, token);
    assert.strictEqual(statement.status, 200);
    closeTo(statement.data.received, 1000, 'توقع: مُستلَم 1000');
    closeTo(statement.data.remaining, 655, 'توقع: متبقٍ 655');
    assert.strictEqual(statement.data.byTransaction.length, 2, 'توقع: سُحبت الأمانة لمعاملتين مختلفتين');

    // استرداد المتبقي.
    const refund = await json('POST', `/deposits/trust/${trustId}/refund`, { cashierId }, token);
    assert.strictEqual(refund.status, 200, JSON.stringify(refund.data));
    closeTo(refund.data.refundAmount, 655, 'توقع: استرداد كامل المتبقي 655');

    tb = await json('GET', '/reports/trial-balance', undefined, token);
    assert.strictEqual(tb.data.balanced, true, 'توقع: ميزان المراجعة متوازن بعد استرداد الأمانة');

    // ===================================================================================
    // 6) عهدة المستندات الأصلية: استلام وإعادة.
    // ===================================================================================
    const custody = await json('POST', '/govt-services/document-custody', { customerEntityId: customerId, workOrderId, docType: 'جواز سفر', docNumber: 'P12345' }, token);
    assert.strictEqual(custody.status, 201, JSON.stringify(custody.data));
    const custodyReturn = await json('POST', `/govt-services/document-custody/${custody.data.id}/return`, { returnedTo: 'العميل نفسه' }, token);
    assert.strictEqual(custodyReturn.status, 200);
    assert.strictEqual(custodyReturn.data.status, 'returned');
    const doubleReturn = await json('POST', `/govt-services/document-custody/${custody.data.id}/return`, {}, token);
    assert.strictEqual(doubleReturn.status, 409, 'توقع: رفض إعادة مستند أُعيد مسبقاً');

    // ===================================================================================
    // 7) مستندات العميل المنتهية — قائمة تنبيه قابلة للتصفية.
    // ===================================================================================
    const soon = new Date(Date.now() + 10 * 86400000).toISOString().slice(0, 10);
    const far = new Date(Date.now() + 200 * 86400000).toISOString().slice(0, 10);
    await json('POST', '/govt-services/customer-documents', { customerEntityId: customerId, docType: 'إقامة', docNumber: 'IQ1', expiryDate: soon }, token);
    await json('POST', '/govt-services/customer-documents', { customerEntityId: customerId, docType: 'رخصة', docNumber: 'LIC1', expiryDate: far }, token);
    const expiring = await json('GET', '/govt-services/customer-documents/expiring?days=30', undefined, token);
    assert.strictEqual(expiring.status, 200);
    assert.ok(expiring.data.some((d) => d.doc_number === 'IQ1'), 'توقع: مستند قريب الانتهاء يظهر ضمن 30 يوماً');
    assert.ok(!expiring.data.some((d) => d.doc_number === 'LIC1'), 'توقع: مستند بعيد الانتهاء لا يظهر ضمن 30 يوماً');

    // ===================================================================================
    // 8) عقود متكررة — توليد دورة فوترة واعتمادها.
    // ===================================================================================
    const pastStart = new Date(Date.now() - 5 * 86400000).toISOString().slice(0, 10);
    const contract = await json('POST', '/govt-services/recurring-contracts', {
      customerEntityId: customerId, description: 'عقد متابعة شهري', periodType: 'monthly', amount: 230, revenueAccountId: revenueAccount.id, taxTreatment: 'taxable', startDate: pastStart,
    }, token);
    assert.strictEqual(contract.status, 201, JSON.stringify(contract.data));

    const runs = await json('POST', '/govt-services/recurring-contracts/generate-runs', {}, token);
    assert.strictEqual(runs.status, 201, JSON.stringify(runs.data));
    assert.ok(runs.data.length >= 1, 'توقع: دورة فوترة واحدة على الأقل تُولَّد لعقد مستحق');
    const runId = runs.data[0].id;

    const approveRun = await json('POST', `/govt-services/recurring-contract-runs/${runId}/approve`, { cashierId }, token);
    assert.strictEqual(approveRun.status, 201, JSON.stringify(approveRun.data));
    closeTo(approveRun.data.total, 230, 'توقع: فاتورة العقد المتكرر 230');

    tb = await json('GET', '/reports/trial-balance', undefined, token);
    assert.strictEqual(tb.data.balanced, true, 'توقع: ميزان المراجعة متوازن بعد اعتماد دورة العقد المتكرر');

    console.log('ALL_GOVT_SERVICES_PHASE1_TESTS_PASSED');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    cleanupDbFiles();
  }
}

run()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('TEST_FAILED:', err.stack || err.message);
    cleanupDbFiles();
    process.exit(1);
  });
