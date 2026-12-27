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

    // ================================================================================
    // PART J: كل تقارير الملّاك الثمانية — تعمل بالفترة المالية (periodId) لا بـ from/to فقط، وكشف
    // حساب المالك "يُقفِل" فعلاً (افتتاحي + الحركات = ختامي = رصيد الأمانة).
    // ================================================================================
    const rep = (p, t = token) => json('GET', `/reports/owners${p}`, undefined, t);
    await json('POST', '/fiscal-years', { name: `سنة ${todayISO.slice(0, 4)}`, startDate: `${todayISO.slice(0, 4)}-01-01` }, token);
    const years = await json('GET', '/fiscal-years', undefined, token);
    let periodId = null;
    for (const y of years.data) {
      const periods = await json('GET', `/fiscal-years/${y.id}/periods`, undefined, token);
      const hit = periods.data.find((p) => p.start_date <= todayISO && p.end_date >= todayISO);
      if (hit) periodId = hit.id;
    }
    assert.ok(periodId, 'يجب وجود فترة مالية تغطي اليوم');
    for (const p of [`/owners/${ownerId}/statement`, '/fee-revenue', '/collections-by-owner', '/cash-flow-summary', '/leasing-commissions', '/leads-conversion']) {
      const r = await rep(`${p}?periodId=${periodId}`);
      assert.strictEqual(r.status, 200, `${p} يجب أن يقبل periodId: ${JSON.stringify(r.data)}`);
    }
    const st = (await rep(`/owners/${ownerId}/statement?from=${todayISO}&to=${todayISO}`)).data;
    const moved = round2Local(st.movements.reduce((s, m) => s + m.credit - m.debit, 0));
    closeTo(st.openingBalance + moved, st.closingBalance, 'كشف المالك: افتتاحي + الحركات = ختامي');
    closeTo(st.closingBalance, balanceAfterConvert, 'الرصيد الختامي في الكشف = رصيد أمانة المالك الفعلي');
    closeTo(st.totalCollected - st.totalFees - st.totalCommissions - st.totalExpenses - st.totalPaidOut, moved, 'ملخص الكشف (محصَّل − أتعاب − عمولات − مصروفات − صرف) = صافي الحركات');
    closeTo(st.totalCommissions, 175, 'عمولتا التأجير (100 + 75) تظهران في كشف المالك');
    console.log('PART J (التقارير تقبل الفترة المالية، وكشف حساب المالك يُقفِل على رصيد الأمانة): نجح.');

    // ================================================================================
    // PART K: الآيبان لا يتسرّب من كشف المالك ولا من مسار الذمم العام لمحاسب بلا الصلاحية.
    // ================================================================================
    const acc = await json('POST', '/users', { username: 'pmacct1', password: 'Account@12345', fullName: 'محاسب الاختبار', role: 'accountant' }, token);
    assert.strictEqual(acc.status, 201, JSON.stringify(acc.data));
    const accToken = (await json('POST', '/auth/login', { username: 'pmacct1', password: 'Account@12345' })).data.token;
    const stAcc = await rep(`/owners/${ownerId}/statement?from=${todayISO}&to=${todayISO}`, accToken);
    assert.strictEqual(stAcc.status, 200);
    assert.ok(!JSON.stringify(stAcc.data).includes('SA0000000000000000000000'), 'الآيبان يجب ألا يظهر في كشف حساب المالك بلا الصلاحية');
    const trustAccountId = (await json('GET', '/accounts', undefined, token)).data.find((a) => a.code === '2310').id;
    const sub = await json('GET', `/subledger/${trustAccountId}`, undefined, accToken);
    assert.strictEqual(sub.status, 200);
    assert.ok(!JSON.stringify(sub.data).includes('SA0000000000000000000000'), 'الآيبان يجب ألا يظهر في مسار الذمم العام بلا الصلاحية');
    const subAdmin = await json('GET', `/subledger/${trustAccountId}`, undefined, token);
    assert.ok(JSON.stringify(subAdmin.data).includes('SA0000000000000000000000'), 'المدير يرى الآيبان كالمعتاد');
    console.log('PART K (الآيبان محجوب في التقارير ومسار الذمم العام أيضاً): نجح.');

    // ================================================================================
    // PART L: عقار بمالكين (60/40) وأتعاب بأساس "المستحق" وتحصيل على دفعتين بشيكين، ثم ارتجاع
    // أحدهما — الأتعاب مرة واحدة فقط للفاتورة، والعكس مرة واحدة فقط (لا مرة لكل مالك)، والمُحصَّل
    // في التقارير لا يُضاعَف بعدد الملّاك.
    // ================================================================================
    const p2 = (await json('POST', '/properties', { code: 'PLZ3', name: 'عقار مشترك' }, token)).data.id;
    const u3 = (await json('POST', `/properties/${p2}/units`, { code: 'S1', areaSqm: 10 }, token)).data.id;
    const oA = (await json('POST', '/owners', { name: 'شريك أ' }, token)).data.id;
    const oB = (await json('POST', '/owners', { name: 'شريك ب' }, token)).data.id;
    assert.strictEqual((await json('POST', `/properties/${p2}/owners`, { ownerEntityId: oA, ownershipPercent: 60 }, token)).status, 201);
    assert.strictEqual((await json('POST', `/properties/${p2}/owners`, { ownerEntityId: oB, ownershipPercent: 40 }, token)).status, 201);
    assert.strictEqual((await json('POST', '/management-contracts', { propertyId: p2, ownerEntityId: oA, startDate: todayISO, feeBasis: 'due', feePercent: 10, feeTaxTreatment: 'taxable' }, token)).status, 201);
    const tenant2 = (await json('POST', '/customers', { name: 'مستأجر العقار المشترك', customerType: 'tenant' }, token)).data.id;
    const lease2 = await json('POST', '/leases', { propertyUnitIds: [u3], tenantEntityId: tenant2, startDate: todayISO, endDate: leaseEndDate.toISOString().slice(0, 10), rentAmount: 1150, periodType: 'monthly', payTiming: 'advance', leaseNo: 'LN-PMC-002', taxTreatment: 'taxable' }, token);
    assert.strictEqual(lease2.status, 201, JSON.stringify(lease2.data));
    const lease2Id = lease2.data.lease.id;
    const run2 = (await json('GET', `/leases/${lease2Id}`, undefined, token)).data.schedule[0];
    const inv2 = (await json('POST', `/leases/schedule-runs/${run2.id}/approve`, { cashierId, payMethodLabel: 'آجل - عميل' }, token)).data;
    const summaryBefore = (await rep(`/cash-flow-summary?from=${todayISO}&to=${todayISO}`)).data.totalCollected;
    const bal = async (id) => (await json('GET', `/owner-payouts/owner/${id}/balance`, undefined, token)).data.balance;
    const cheque = async (n, amount) => {
      const c = await json('POST', `/leases/${lease2Id}/cheques`, { chequeNumber: n, amount, dueDate: todayISO, allocations: [{ invoiceId: inv2.id, amount }] }, token);
      assert.strictEqual(c.status, 201, JSON.stringify(c.data));
      return c.data;
    };
    await cheque('C-1', 575);
    closeTo(await bal(oA), 240, 'شريك أ (60%): 300 صافي − 60 حصته من الأتعاب 100 (10% من صافي الفاتورة 1000، لا من إجماليها 1150)');
    closeTo(await bal(oB), 160, 'شريك ب (40%): 200 صافي − 40');
    const c2 = await cheque('C-2', 575);
    closeTo(await bal(oA), 540, 'الدفعة الثانية لنفس الفاتورة: لا أتعاب ثانية على أساس "المستحق"');
    closeTo(await bal(oB), 360, 'كذلك شريك ب');

    const byOwner = (await rep(`/collections-by-owner?from=${todayISO}&to=${todayISO}`)).data;
    closeTo(byOwner.find((r) => r.owner_name === 'شريك أ').collected, 690, 'المُحصَّل المنسوب لشريك أ = 60% من 1150');
    closeTo(byOwner.find((r) => r.owner_name === 'شريك ب').collected, 460, 'المُحصَّل المنسوب لشريك ب = 40% من 1150');
    const summaryAfter = (await rep(`/cash-flow-summary?from=${todayISO}&to=${todayISO}`)).data.totalCollected;
    closeTo(summaryAfter - summaryBefore, 1150, 'إجمالي المُحصَّل لا يُضاعَف بعدد الملّاك');

    const bounce = await json('POST', `/leases/cheques/${c2.id}/status`, { status: 'bounced' }, token);
    assert.strictEqual(bounce.status, 200, JSON.stringify(bounce.data));
    closeTo(await bal(oA), 240, 'ارتجاع الشيك الثاني يُعكَس مرة واحدة فقط لشريك أ');
    closeTo(await bal(oB), 160, 'ارتجاع الشيك الثاني يُعكَس مرة واحدة فقط لشريك ب');
    const afterBounce = (await rep(`/collections-by-owner?from=${todayISO}&to=${todayISO}`)).data;
    closeTo(afterBounce.find((r) => r.owner_name === 'شريك أ').outstanding, 345, 'المتأخرات بعد الارتجاع: 60% من 575');
    const balancesNow = (await rep('/owners/balances')).data;
    const tbL = await json('GET', '/reports/trial-balance', undefined, token);
    const trustL = tbL.data.rows.find((r) => r.code === '2310');
    closeTo(balancesNow.reduce((s, o) => s + o.balance, 0), trustL.credit - trustL.debit, 'أرصدة الملّاك = 2310 بعد الشراكة والارتجاع');
    assert.strictEqual(tbL.data.balanced, true);
    console.log('PART L (ملكية مشتركة + أتعاب "المستحق" مرة واحدة + ارتجاع شيك يُعكَس مرة واحدة + تقارير بلا تضاعف): نجح.');

    // ================================================================================
    // PART M: طلب صيانة مرتبط بوحدة يظهر بعقاره وتكلفته في تقرير الصيانة المفتوحة، صفاً واحداً.
    // ================================================================================
    const woRes = await json('POST', '/work-orders', { kind: 'maintenance', refType: 'property_unit', refId: unit1Id, plannedQty: 1, note: 'تسريب مياه' }, token);
    assert.strictEqual(woRes.status, 201, JSON.stringify(woRes.data));
    const openBefore = (await rep('/maintenance-open')).data.find((r) => r.id === woRes.data.id);
    assert.strictEqual(openBefore?.property_name, 'برج إدارة الأملاك للغير', 'العقار يُحَلّ من الوحدة حتى قبل تسجيل أي مصروف');
    for (const amount of [10, 15]) {
      const e = await json('POST', '/owner-expenses', { propertyId, ownerEntityId: ownerId, workOrderId: woRes.data.id, amount, description: 'قطع غيار', payAccountId: cashAccountId, payEntityId: cashierId }, token);
      assert.strictEqual(e.status, 201, JSON.stringify(e.data));
    }
    const openAfter = (await rep('/maintenance-open')).data.filter((r) => r.id === woRes.data.id);
    assert.strictEqual(openAfter.length, 1, 'مصروفان على نفس الطلب لا يكرّران صفّه');
    closeTo(openAfter[0].total_cost, 25, 'تكلفة الطلب = مجموع مصروفاته');
    console.log('PART M (الصيانة المفتوحة: عقار ووحدة وتكلفة، بلا تكرار صفوف): نجح.');

    // ================================================================================
    // PART N: أتعاب بمبلغ ثابت على أساس "المُحصَّل" — مرة واحدة لكل فاتورة مهما تعدّدت الدفعات؛
    // ونسبة على نفس الأساس تبقى متناسبة مع كل دفعة.
    // PART O: ملكية غير مكتملة (60% فقط) — يُرفَض التحصيل والعمولة برسالة واضحة، بلا أي أثر جزئي.
    // ================================================================================
    const setup = async (code, percent, contractFields) => {
      const pid = (await json('POST', '/properties', { code, name: `عقار ${code}` }, token)).data.id;
      const uid = (await json('POST', `/properties/${pid}/units`, { code: 'A', areaSqm: 10 }, token)).data.id;
      const oid = (await json('POST', '/owners', { name: `مالك ${code}` }, token)).data.id;
      assert.strictEqual((await json('POST', `/properties/${pid}/owners`, { ownerEntityId: oid, ownershipPercent: percent }, token)).status, 201);
      const mc = await json('POST', '/management-contracts', { propertyId: pid, ownerEntityId: oid, startDate: todayISO, feeBasis: 'collected', feeTaxTreatment: 'taxable', ...contractFields }, token);
      assert.strictEqual(mc.status, 201, JSON.stringify(mc.data));
      const createLease = () => json('POST', '/leases', { propertyUnitIds: [uid], tenantEntityId: tenant2, startDate: todayISO, endDate: leaseEndDate.toISOString().slice(0, 10), rentAmount: 1150, periodType: 'monthly', payTiming: 'advance', leaseNo: `LN-${code}`, taxTreatment: 'taxable' }, token);
      return { pid, oid, createLease };
    };
    const invoiceFor = async (leaseRes) => {
      assert.strictEqual(leaseRes.status, 201, JSON.stringify(leaseRes.data));
      const run = (await json('GET', `/leases/${leaseRes.data.lease.id}`, undefined, token)).data.schedule[0];
      return (await json('POST', `/leases/schedule-runs/${run.id}/approve`, { cashierId, payMethodLabel: 'آجل - عميل' }, token)).data;
    };
    const receive = (inv, amount) => json('POST', `/customers/${tenant2}/receipts`, { amount, receiptAccountCode: '1010', entryDate: todayISO, allocations: [{ invoiceId: inv.id, amount }] }, token);

    const flat = await setup('FLT', 100, { feeAmount: 50 });
    const flatInv = await invoiceFor(await flat.createLease());
    assert.strictEqual((await receive(flatInv, 575)).status, 201);
    closeTo(await bal(flat.oid), 450, 'مبلغ ثابت: 500 صافي − 50');
    assert.strictEqual((await receive(flatInv, 575)).status, 201);
    closeTo(await bal(flat.oid), 950, 'الدفعة الثانية لنفس الفاتورة: لا مبلغ ثابت ثانٍ');
    const pct = await setup('PCT', 100, { feePercent: 10 });
    const pctInv = await invoiceFor(await pct.createLease());
    await receive(pctInv, 575); await receive(pctInv, 575);
    closeTo(await bal(pct.oid), 900, 'نسبة من المُحصَّل: 50 مع كل دفعة = 100 — نفس أتعاب "المستحق" 10% على نفس الفاتورة (PART L)');
    console.log('PART N (المبلغ الثابت مرة واحدة لكل فاتورة، وأساسا "المستحق" و"المُحصَّل" متكافئان): نجح.');

    const part = await setup('PRT', 60, { feePercent: 10 });
    const partInv = await invoiceFor(await part.createLease());
    const refused = await receive(partInv, 1150);
    assert.strictEqual(refused.status, 400, 'تحصيل على عقار بملكية 60% فقط يجب أن يُرفَض');
    assert.ok(refused.data.error.includes('100%'), JSON.stringify(refused.data));
    closeTo(await bal(part.oid), 0, 'لا يُقيَّد شيء للمالك');
    const stillOpen = (await json('GET', `/customers/${tenant2}/open-invoices`, undefined, token)).data.find((i) => i.id === partInv.id);
    closeTo(stillOpen.remaining, 1150, 'السند المرفوض لم يُسجَّل جزئياً (الفاتورة ما زالت مفتوحة كاملة)');
    const oRest = (await json('POST', '/owners', { name: 'شريك مكمِّل' }, token)).data.id;
    await json('POST', `/properties/${part.pid}/owners`, { ownerEntityId: oRest, ownershipPercent: 40 }, token);
    assert.strictEqual((await receive(partInv, 1150)).status, 201, 'بعد إكمال النِسَب إلى 100% ينجح التحصيل');
    closeTo(await bal(part.oid), 540, '60% من (1000 − 100)');
    closeTo(await bal(oRest), 360, '40% من (1000 − 100)');
    const comm = await setup('CMM', 60, { feePercent: 10, leasingCommissionPercent: 5 });
    const refusedLease = await comm.createLease();
    assert.strictEqual(refusedLease.status, 400, 'عمولة تأجير على ملكية غير مكتملة يجب أن تُرفَض');
    assert.ok(refusedLease.data.error.includes('100%'));
    console.log('PART O (ملكية أقل من 100% تُرفَض برسالة واضحة بلا أثر جزئي، وتنجح بعد الإكمال): نجح.');

    // ================================================================================
    // PART P: تحميل فاتورة مورّد حقيقية مُرحَّلة على مالك — الصافي فقط، وضريبة المدخلات (1300)
    // تبقى كاملةً للشركة.
    // ================================================================================
    const accountNet = async (code) => { const r = (await json('GET', '/reports/trial-balance', undefined, token)).data.rows.find((x) => x.code === code); return Number(r.debit) - Number(r.credit); };
    const supplier = await json('POST', '/suppliers', { name: 'مقاول صيانة' }, token);
    assert.strictEqual(supplier.status, 201, JSON.stringify(supplier.data));
    const service = await json('POST', '/inventory/items', { sku: 'SRV-FIX', name: 'خدمة صيانة', price: 0, unit: 'خدمة', isStockTracked: false, isPurchasable: true, isSellable: false }, token);
    assert.strictEqual(service.status, 201, JSON.stringify(service.data));
    const vatBefore = await accountNet('1300'); const costBefore = await accountNet('5100');
    const pinv = await json('POST', '/purchase-invoices', { supplierEntityId: supplier.data.id, invoiceDate: todayISO, lines: [{ itemId: service.data.id, qty: 1, unitCost: 200, taxStatus: 'subject' }] }, token);
    assert.strictEqual(pinv.status, 201, JSON.stringify(pinv.data));
    const pposted = await json('POST', `/purchase-invoices/${pinv.data.id}/post`, undefined, token);
    assert.strictEqual(pposted.status, 200, JSON.stringify(pposted.data));
    closeTo(await accountNet('1300') - vatBefore, 30, 'ضريبة المدخلات عند الترحيل');
    const chargeInvoice = (amount) => json('POST', '/owner-expenses', { propertyId: flat.pid, ownerEntityId: flat.oid, purchaseInvoiceId: pinv.data.id, amount, description: 'صيانة بفاتورة مورّد' }, token);
    const gross = await chargeInvoice(230);
    assert.strictEqual(gross.status, 400, 'الإجمالي شامل الضريبة لا يُحمَّل على المالك');
    const charged = await chargeInvoice(200);
    assert.strictEqual(charged.status, 201, JSON.stringify(charged.data));
    closeTo(await bal(flat.oid), 750, 'المالك يتحمّل الصافي 200 فقط (950 − 200)');
    closeTo(await accountNet('1300') - vatBefore, 30, 'ضريبة المدخلات لم تُمَس');
    closeTo(await accountNet('5100') - costBefore, 0, 'التكلفة خرجت بالكامل من مصروف الشركة');
    assert.strictEqual((await json('GET', '/reports/trial-balance', undefined, token)).data.balanced, true);
    console.log('PART P (فاتورة مورّد على مالك: الصافي فقط، وضريبة المدخلات تبقى للشركة): نجح.');

    console.log('\nكل اختبارات شركة إدارة الأملاك للغير (المرحلة 1) نجحت.');
  } finally {
    server.close();
    require('../src/services/scheduler').stop();
    require('../src/services/backupScheduler').stop();
    cleanupDbFiles();
  }
}

run().then(() => process.exit(0)).catch((err) => { console.error(err); process.exit(1); });
