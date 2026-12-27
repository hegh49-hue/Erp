// إثبات شامل لطلب R (شركة إدارة أملاك للغير)، المرحلة 1: بطاقة مالك + ملكية عقار، عقد إدارة،
// عمولة تأجير جديد، إعادة تصنيف تحصيل إيجار لأمانة المالك + احتساب الأتعاب تلقائياً، مصروف
// نيابة عن مالك (دون السقف وفوقه)، صرف دفعة لمالك (مع منع تجاوز الرصيد)، وأربعة ثوابت صريحة
// طلبها المنسّق: مجموع أرصدة أمانات الملّاك = رصيد حساب 2310 في ميزان المراجعة، أتعاب الإدارة
// محسوبة ومقيَّدة صحيحاً، لا صرف لمالك أكثر من رصيده، وأموال الملّاك لا تظهر ضمن إيراد الشركة.
const path = require('path');
const os = require('os');
const fs = require('fs');
const assert = require('assert');

const tmpDbPath = path.join(os.tmpdir(), `erp-test-pmcompany-${Date.now()}-${process.pid}.db`);
process.env.SQLITE_PATH = tmpDbPath;
process.env.PORT = '0';
process.env.HOST = '127.0.0.1';
require('dotenv').config();

function round2Local(n) { return Math.round(Number(n) * 100) / 100; }
function closeTo(actual, expected, msg) {
  assert.ok(Math.abs(Number(actual) - expected) < 0.02, `${msg} (actual: ${actual}, expected: ${expected})`);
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

    await json('PUT', '/settings/company', { vatNumber: '300000000000003', name: 'شركة إدارة أملاك للغير الاختبارية', businessType: 'property_management_agency' }, token);
    const cashierUser = await json('POST', '/users', { username: 'pmcashier1', password: 'Cashier@12345', fullName: 'كاشير الاختبار', role: 'cashier', cashierName: 'صندوق التحصيل' }, token);
    assert.strictEqual(cashierUser.status, 201, JSON.stringify(cashierUser.data));
    const cashierId = cashierUser.data.user.cashier_entity_id;
    const cashierLogin = await json('POST', '/auth/login', { username: 'pmcashier1', password: 'Cashier@12345' });
    const cashierToken = cashierLogin.data.token;

    // ================================================================================
    // الإعداد: عقار ووحدة، مالك (بحساب بنكي حسّاس)، عقد إدارة، مستأجر.
    // ================================================================================
    const property = await json('POST', '/properties', { code: 'PLZ2', name: 'برج إدارة الأملاك للغير' }, token);
    assert.strictEqual(property.status, 201, JSON.stringify(property.data));
    const propertyId = property.data.id;
    const unit1 = await json('POST', `/properties/${propertyId}/units`, { code: 'U1', description: 'محل أرضي', areaSqm: 60 }, token);
    assert.strictEqual(unit1.status, 201);
    const unit1Id = unit1.data.id;
    const unit2 = await json('POST', `/properties/${propertyId}/units`, { code: 'U2', description: 'محل أول', areaSqm: 45 }, token);
    assert.strictEqual(unit2.status, 201);
    const unit2Id = unit2.data.id;

    const owner = await json('POST', '/owners', { name: 'مالك الاختبار', nationalId: '1234567890', phone: '0500000000', bankName: 'البنك الأهلي', ibanAccount: 'SA0000000000000000000000' }, token);
    assert.strictEqual(owner.status, 201, JSON.stringify(owner.data));
    const ownerId = owner.data.id;

    const link = await json('POST', `/properties/${propertyId}/owners`, { ownerEntityId: ownerId, ownershipPercent: 100 }, token);
    assert.strictEqual(link.status, 201, JSON.stringify(link.data));

    const contract = await json('POST', '/management-contracts', {
      propertyId, ownerEntityId: ownerId, startDate: todayISO, feeBasis: 'collected', feePercent: 10,
      leasingCommissionPercent: 5, feeTaxTreatment: 'taxable', expenseApprovalThreshold: 1000,
    }, token);
    assert.strictEqual(contract.status, 201, JSON.stringify(contract.data));

    const tenant = await json('POST', '/customers', { name: 'مستأجر شركة الإدارة', customerType: 'tenant' }, token);
    assert.strictEqual(tenant.status, 201, JSON.stringify(tenant.data));
    const tenantId = tenant.data.id;

    // ================================================================================
    // PART A: إنشاء عقد إيجار على عقار تحت إدارة — يجب احتساب عمولة تأجير جديد تلقائياً.
    // ================================================================================
    const leaseEndDate = new Date(); leaseEndDate.setUTCMonth(leaseEndDate.getUTCMonth() + 6);
    const lease = await json('POST', '/leases', {
      propertyUnitIds: [unit1Id], tenantEntityId: tenantId, startDate: todayISO, endDate: leaseEndDate.toISOString().slice(0, 10),
      rentAmount: 2000, periodType: 'monthly', payTiming: 'advance', securityDepositAmount: 0,
      leaseNo: 'LN-PMC-001', taxTreatment: 'taxable', invoiceIssuer: 'owner',
    }, token);
    assert.strictEqual(lease.status, 201, JSON.stringify(lease.data));
    const leaseId = lease.data.lease.id;
    assert.strictEqual(lease.data.lease.invoice_issuer, 'owner', 'جهة الإصدار يجب أن تُحفَظ كما أُرسِلت (قابلة للضبط، بلا افتراض)');

    const balanceAfterSigning = (await json('GET', `/owner-payouts/owner/${ownerId}/balance`, undefined, token)).data.balance;
    closeTo(balanceAfterSigning, -100, 'عمولة تأجير جديد 5% من إيجار 2000 = 100، تُخصَم من أمانة المالك فور التوقيع (قبل أي تحصيل)');

    console.log('PART A (عمولة تأجير جديد تُحتسَب تلقائياً عند توقيع عقد على عقار مُدار): نجح.');

    // ================================================================================
    // PART B: اعتماد أول استحقاق كفاتورة، ثم تحصيله نقداً بالكامل — يجب إعادة تصنيف المحصَّل
    // لأمانة المالك واحتساب أتعاب الإدارة 10% تلقائياً.
    // ================================================================================
    const leaseDetail = await json('GET', `/leases/${leaseId}`, undefined, token);
    const firstRun = leaseDetail.data.schedule[0];
    const invoice1 = await json('POST', `/leases/schedule-runs/${firstRun.id}/approve`, { cashierId, payMethodLabel: 'آجل - عميل' }, token);
    assert.strictEqual(invoice1.status, 201, JSON.stringify(invoice1.data));
    closeTo(invoice1.data.total, 2000, 'فاتورة الإيجار: المبلغ شامل الضريبة (نفس اصطلاح K)');

    const receipt = await json('POST', `/customers/${tenantId}/receipts`, {
      amount: invoice1.data.total, receiptAccountCode: '1000', entryDate: todayISO, cashierId,
      allocations: [{ invoiceId: invoice1.data.id, amount: invoice1.data.total }],
    }, token);
    assert.strictEqual(receipt.status, 201, JSON.stringify(receipt.data));

    const netCollected = round2Local(invoice1.data.total - invoice1.data.vat);
    const expectedFeeTotal = round2Local(netCollected * 0.10);
    const balanceAfterCollection = (await json('GET', `/owner-payouts/owner/${ownerId}/balance`, undefined, token)).data.balance;
    closeTo(balanceAfterCollection, round2Local(-100 + netCollected - expectedFeeTotal), 'رصيد المالك = -100 (عمولة التأجير) + صافي المُحصَّل - أتعاب الإدارة 10%');
    console.log(`PART B (تحصيل إيجار يُعاد تصنيفه لأمانة المالك + أتعاب إدارة ${expectedFeeTotal} ر.س محسوبة تلقائياً): نجح.`);

    // ================================================================================
    // PART C: ثابت صريح — أموال الملّاك لا تظهر ضمن إيراد الشركة. حساب 4100 (إيراد إيجارات)
    // يجب ألا يحتفظ بأي أثر من هذا التحصيل (أُعيد تصنيفه بالكامل)، وحساب 4200 (أتعاب الإدارة)
    // يجب أن يساوي الأتعاب المحسوبة بالضبط فقط — لا أكثر ولا أقل.
    // ================================================================================
    const tb1 = await json('GET', '/reports/trial-balance', undefined, token);
    assert.strictEqual(tb1.data.balanced, true, 'ميزان المراجعة يجب أن يكون متوازناً');
    const rentRevenueRow = tb1.data.rows.find((r) => r.code === '4100');
    closeTo(Number(rentRevenueRow.credit) - Number(rentRevenueRow.debit), 0, 'حساب إيراد الإيجارات (4100) يجب ألا يحتفظ بأي رصيد من إيجار عقار مُدار — أُعيد تصنيفه بالكامل لأمانة المالك');
    const feeRevenueRow = tb1.data.rows.find((r) => r.code === '4200');
    const feeNetExpected = round2Local(expectedFeeTotal / 1.15);
    closeTo(Number(feeRevenueRow.credit) - Number(feeRevenueRow.debit), feeNetExpected, 'حساب أتعاب إدارة الأملاك (4200) يجب أن يساوي صافي الأتعاب المحسوبة بالضبط فقط');
    console.log('PART C (أموال الملّاك لا تظهر ضمن إيراد الشركة — 4100 صفر، 4200 = الأتعاب الحقيقية فقط): نجح.');

    // ================================================================================
    // PART D: ثابت صريح — مجموع أرصدة أمانات الملّاك = رصيد حساب 2310 في ميزان المراجعة.
    // ================================================================================
    const ownerBalances = await json('GET', '/reports/owners/owners/balances', undefined, token);
    assert.strictEqual(ownerBalances.status, 200, JSON.stringify(ownerBalances.data));
    const sumOwnerBalances = round2Local(ownerBalances.data.reduce((s, o) => s + Number(o.balance), 0));
    const trustAccountRow = tb1.data.rows.find((r) => r.code === '2310');
    const trustAccountBalance = round2Local(Number(trustAccountRow.credit) - Number(trustAccountRow.debit));
    closeTo(sumOwnerBalances, trustAccountBalance, 'مجموع أرصدة أمانات الملّاك يجب أن يساوي رصيد حساب 2310 في ميزان المراجعة بالضبط');
    console.log('PART D (مجموع أرصدة أمانات الملّاك = رصيد حساب الأمانات في ميزان المراجعة): نجح.');

    // ================================================================================
    // PART E: مصروف نيابة عن مالك — دون السقف (يُرحَّل فوراً)، وفوق السقف (ينتظر اعتماداً).
    // ================================================================================
    const cashAccountId = (await require('../src/db/pool').withTransaction(async (client) => {
      const { getAccountByCode } = require('../src/services/inventory');
      return getAccountByCode(client, '1000');
    })).id;
    const smallExpense2 = await json('POST', '/owner-expenses', {
      propertyId, ownerEntityId: ownerId, amount: 200, description: 'صيانة بسيطة', payAccountId: cashAccountId, payEntityId: cashierId,
    }, token);
    assert.strictEqual(smallExpense2.status, 201, JSON.stringify(smallExpense2.data));
    assert.strictEqual(smallExpense2.data.status, 'posted', 'مصروف دون السقف يُرحَّل فوراً بلا حاجة لاعتماد');

    const bigExpense = await json('POST', '/owner-expenses', {
      propertyId, ownerEntityId: ownerId, amount: 1100, description: 'صيانة كبرى', payAccountId: cashAccountId, payEntityId: cashierId,
    }, token);
    assert.strictEqual(bigExpense.status, 201, JSON.stringify(bigExpense.data));
    assert.strictEqual(bigExpense.data.status, 'pending_approval', 'مصروف فوق السقف يجب أن ينتظر اعتماداً ولا يُرحَّل فوراً');

    const approveNoPerm = await json('POST', `/owner-expenses/${bigExpense.data.id}/approve`, {}, cashierToken);
    assert.strictEqual(approveNoPerm.status, 403, 'اعتماد مصروف متجاوز للسقف بلا الصلاحية الدقيقة يجب أن يُمنَع');
    const approveExpense = await json('POST', `/owner-expenses/${bigExpense.data.id}/approve`, {}, token);
    assert.strictEqual(approveExpense.status, 200, JSON.stringify(approveExpense.data));
    console.log('PART E (مصروف نيابة عن مالك: دون السقف فوري، وفوق السقف يحتاج صلاحية اعتماد دقيقة): نجح.');

    // ================================================================================
    // PART F: ثابت صريح — لا يُصرف لمالك أكثر من رصيده.
    // ================================================================================
    const balanceBeforePayout = (await json('GET', `/owner-payouts/owner/${ownerId}/balance`, undefined, token)).data.balance;
    assert.ok(balanceBeforePayout > 0, 'رصيد المالك يجب أن يكون موجباً الآن بعد التحصيل');

    const tooMuchPayout = await json('POST', '/owner-payouts', { ownerEntityId: ownerId, amount: round2Local(balanceBeforePayout + 100), payoutDate: todayISO, payAccountId: cashAccountId, payEntityId: cashierId }, token);
    assert.strictEqual(tooMuchPayout.status, 201, JSON.stringify(tooMuchPayout.data));
    const rejectOverpay = await json('POST', `/owner-payouts/${tooMuchPayout.data.id}/approve`, {}, token);
    assert.strictEqual(rejectOverpay.status, 400, 'اعتماد صرف أكبر من رصيد المالك يجب أن يُرفَض');

    const validPayout = await json('POST', '/owner-payouts', { ownerEntityId: ownerId, amount: round2Local(balanceBeforePayout - 50), payoutDate: todayISO, payAccountId: cashAccountId, payEntityId: cashierId }, token);
    assert.strictEqual(validPayout.status, 201, JSON.stringify(validPayout.data));
    const approvePayout = await json('POST', `/owner-payouts/${validPayout.data.id}/approve`, {}, token);
    assert.strictEqual(approvePayout.status, 200, JSON.stringify(approvePayout.data));
    const balanceAfterPayout = (await json('GET', `/owner-payouts/owner/${ownerId}/balance`, undefined, token)).data.balance;
    closeTo(balanceAfterPayout, 50, 'رصيد المالك بعد الصرف يجب أن يساوي ما تبقّى بالضبط');
    console.log('PART F (لا يُصرف لمالك أكثر من رصيده، والصرف الصحيح يُخصَم بدقة): نجح.');

    // ================================================================================
    // PART G: الحساب البنكي للمالك محجوب بلا صلاحية view_owner_bank_info.
    // ================================================================================
    const ownerAsCashier = await json('GET', `/owners/${ownerId}`, undefined, cashierToken);
    assert.strictEqual(ownerAsCashier.data.extra.bankInfoHidden, true, 'الحساب البنكي يجب أن يكون محجوباً بلا صلاحية view_owner_bank_info');
    assert.strictEqual(ownerAsCashier.data.extra.ibanAccount, null, 'الآيبان يجب أن يكون null للكاشير العادي');
    const ownerAsAdmin = await json('GET', `/owners/${ownerId}`, undefined, token);
    assert.ok(ownerAsAdmin.data.extra.ibanAccount, 'الآيبان يجب أن يظهر للمدير (صلاحية كاملة ضمنياً)');
    console.log('PART G (الحساب البنكي/الآيبان للمالك محجوب بلا الصلاحية الدقيقة): نجح.');

    // ================================================================================
    // PART H: تحويل عميل محتمل إلى مستأجر وعقد بزر واحد — يجب أن تُحتسَب عمولة التأجير الجديد
    // تلقائياً أيضاً (نفس بند 4/2)، لا أن يُفلِت هذا المسار منها لمجرد أنه لا يمر بـ POST /leases.
    // ================================================================================
    const lead = await json('POST', '/leads', { name: 'عميل محتمل اختباري', phone: '0511111111' }, token);
    assert.strictEqual(lead.status, 201, JSON.stringify(lead.data));
    const balanceBeforeConvert = (await json('GET', `/owner-payouts/owner/${ownerId}/balance`, undefined, token)).data.balance;
    const convert = await json('POST', `/leads/${lead.data.id}/convert`, {
      propertyUnitIds: [unit2Id], startDate: todayISO, endDate: leaseEndDate.toISOString().slice(0, 10),
      rentAmount: 1500, periodType: 'monthly', payTiming: 'advance',
    }, token);
    assert.strictEqual(convert.status, 201, JSON.stringify(convert.data));
    const balanceAfterConvert = (await json('GET', `/owner-payouts/owner/${ownerId}/balance`, undefined, token)).data.balance;
    closeTo(balanceAfterConvert, round2Local(balanceBeforeConvert - 75), 'عمولة تأجير جديد 5% من إيجار 1500 = 75 يجب أن تُحتسَب أيضاً عند التحويل من عميل محتمل، تماماً كعقد يُنشَأ مباشرة');
    console.log('PART H (تحويل عميل محتمل إلى عقد: عمولة التأجير الجديد تُحتسَب تلقائياً أيضاً): نجح.');

    // ================================================================================
    // PART I: ميزان المراجعة النهائي متوازن.
    // ================================================================================
    const tbFinal = await json('GET', '/reports/trial-balance', undefined, token);
    assert.strictEqual(tbFinal.data.balanced, true, 'ميزان المراجعة النهائي يجب أن يكون متوازناً');
    console.log('PART I (ميزان المراجعة متوازن بعد كل العمليات): نجح.');

    console.log('\nكل اختبارات شركة إدارة الأملاك للغير (المرحلة 1) نجحت.');
  } finally {
    server.close();
    require('../src/services/scheduler').stop();
    require('../src/services/backupScheduler').stop();
    cleanupDbFiles();
  }
}

run().then(() => process.exit(0)).catch((err) => { console.error(err); process.exit(1); });
