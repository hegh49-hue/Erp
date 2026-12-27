// End-to-end proof for صالون تجميل (طلب I)، المرحلة 1 — migration 051 + salon additions to
// services/commissions.js, services/posCheckout.js, services/appointments.js,
// services/deposits.js, routes/employees.js, routes/customers.js. Same throwaway-SQLite-file
// harness as the other test-*.js scripts. Re-runnable any time:
// `node scripts/test-beauty-salon-phase1.js`.
const path = require('path');
const os = require('os');
const fs = require('fs');
const assert = require('assert');

const tmpDbPath = path.join(os.tmpdir(), `erp-test-salon1-${Date.now()}-${process.pid}.db`);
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

  const json = (method, pathname, body, token) => fetch(`${base}${pathname}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  }).then(async (r) => {
    const text = await r.text();
    let data; try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    return { status: r.status, data };
  });

  async function accountBalanceOf(token, code) {
    const tb = await json('GET', '/reports/trial-balance', undefined, token);
    assert.strictEqual(tb.data.balanced, true, 'توقع: ميزان المراجعة متوازن');
    const row = tb.data.rows.find((r) => r.code === code);
    return row ? Number(row.credit) - Number(row.debit) : 0;
  }

  try {
    const { DEFAULT_USERNAME, DEFAULT_PASSWORD } = require('../src/config/defaultAdmin');
    const login = await json('POST', '/auth/login', { username: DEFAULT_USERNAME, password: DEFAULT_PASSWORD });
    assert.strictEqual(login.status, 200);
    const token = login.data.token;

    await json('PUT', '/settings/company', { vatNumber: '300000000000003', name: 'صالون الاختبار', businessType: 'beauty_salon' }, token);
    const wh = await json('POST', '/inventory/warehouses', { name: 'مستودع الصالون' }, token);
    const { id: warehouseId } = wh.data;
    const cashier = await json('POST', '/pos/cashiers', { name: 'كاشير الصالون' }, token);
    const { id: cashierId } = cashier.data;
    const customer = await json('POST', '/customers', { name: 'عميلة اختبار الصالون' }, token);
    const { id: customerId } = customer.data;
    const stylist = await json('POST', '/employees', { name: 'مصففة اختبار' }, token);
    assert.strictEqual(stylist.status, 201, JSON.stringify(stylist.data));
    const staffEntityId = stylist.data.id;

    // ================================================================================
    // PART A: BOM-based service consumables, with an actual-qty override on one component
    // (point 1 — "actual-qty override at execution time").
    // ================================================================================
    const dye = await json('POST', '/inventory/items', { name: 'صبغة اختبار', unit: 'مل', isStockTracked: true, price: 1, taxable: false }, token);
    await json('POST', `/inventory/items/${dye.data.id}/receive`, { warehouseId, qty: 1000, unitCost: 2, moveDate: '2026-01-10' }, token);
    const haircutService = await json('POST', '/inventory/items', {
      name: 'صبغة شعر (خدمة)', unit: 'خدمة', nature: 'service', price: 115, taxable: true, category: 'hair',
    }, token);
    const bom = await json('POST', '/inventory/boms', {
      outputItemId: haircutService.data.id, name: 'وصفة صبغة شعر', outputQty: 1,
      lines: [{ componentItemId: dye.data.id, qty: 30 }],
    }, token);
    assert.strictEqual(bom.status, 201, JSON.stringify(bom.data));

    // Per-staff service commission rule (scope_type='staff' — migration 051's new scope).
    const staffRule = await json('POST', '/commission-rules', { scopeType: 'staff', scopeValue: staffEntityId, ratePercent: 10 }, token);
    assert.strictEqual(staffRule.status, 201, JSON.stringify(staffRule.data));

    const saleWithOverride = await json('POST', '/pos/checkout', {
      cashierId, warehouseId, payMethod: 'cash', payMethodLabel: 'نقدي',
      items: [{ itemId: haircutService.data.id, qty: 1, staffEntityId, componentOverrides: { [dye.data.id]: 50 } }],
      tipAmount: 20, tipStaffEntityId: staffEntityId,
      customerId,
    }, token);
    assert.strictEqual(saleWithOverride.status, 201, JSON.stringify(saleWithOverride.data));

    const dyeAfter = (await json('GET', '/inventory/items', undefined, token)).data.find((i) => i.id === dye.data.id);
    closeTo(1000 - dyeAfter.totalQty, 50, 'توقع: استهلاك الصبغة الفعلي = 50 (التجاوز اليدوي) لا 30 (معادلة الوصفة)');

    const tb1 = await json('GET', '/reports/trial-balance', undefined, token);
    assert.strictEqual(tb1.data.balanced, true, 'توقع: القيد متوازن مع الإكرامية والعمولة معاً');

    // Commission: 115 شامل الضريبة -> صافٍ 100 × 10% = 10. Tip: 20 (منفصل تماماً عن الإيراد).
    const balanceAfterSale = await json('GET', `/employees/${staffEntityId}/wages-payable`, undefined, token);
    closeTo(balanceAfterSale.data.balance, 30, 'توقع: مستحقات الموظفة = عمولة 10 + إكرامية 20 = 30');

    // ================================================================================
    // PART B: the 2250 payout gap this phase closes — a payout screen that actually clears
    // the balance, requiring cash/bank + blocking an over-payout.
    // ================================================================================
    const overPayout = await json('POST', `/employees/${staffEntityId}/payouts`, { amount: 100, paymentAccountCode: '1000', cashierId, entryDate: '2026-01-15' }, token);
    assert.strictEqual(overPayout.status, 400, 'توقع: رفض صرف يتجاوز الرصيد المستحق');

    const payout = await json('POST', `/employees/${staffEntityId}/payouts`, { amount: 30, paymentAccountCode: '1000', cashierId, entryDate: '2026-01-15' }, token);
    assert.strictEqual(payout.status, 201, JSON.stringify(payout.data));
    const balanceAfterPayout = await json('GET', `/employees/${staffEntityId}/wages-payable`, undefined, token);
    closeTo(balanceAfterPayout.data.balance, 0, 'توقع: صفر بعد صرف كامل المستحقات');
    const tb2 = await json('GET', '/reports/trial-balance', undefined, token);
    assert.strictEqual(tb2.data.balanced, true, 'توقع: القيد متوازن بعد صرف المستحقات');

    console.log('PART A+B (BOM override + عمولة الموظف + إكرامية + تسوية مستحقات الموظف): نجح.');

    // ================================================================================
    // PART C: package/subscription deposit — VAT split at collection (unlike G's trust
    // funds), session counting, and the package's own liability balance ties to account 2200.
    // ================================================================================
    const balance2200Before = await accountBalanceOf(token, '2200');
    const pkg = await json('POST', '/deposits/package', {
      customerEntityId: customerId, amount: 460, totalSessions: 4, cashierId, payMethodLabel: 'نقدي',
    }, token);
    assert.strictEqual(pkg.status, 201, JSON.stringify(pkg.data));
    closeTo(pkg.data.payment.net_amount, 400, 'توقع: صافي الباقة 460/1.15 = 400 (عكس أموال الأمانة المعفاة من الضريبة في طلب G)');
    closeTo(pkg.data.payment.vat_amount, 60, 'توقع: ضريبة الباقة 60');

    const balance2200AfterCollect = await accountBalanceOf(token, '2200');
    closeTo(balance2200AfterCollect - balance2200Before, 400, 'توقع: رصيد 2200 يزيد بصافي الباقة 400 فقط (لا يوجد قيد ضريبة مزدوج)');

    const statusAfterCollect = await json('GET', `/deposits/package/${pkg.data.deposit.id}`, undefined, token);
    assert.strictEqual(statusAfterCollect.data.remainingSessions, 4);
    closeTo(statusAfterCollect.data.remaining.total, 460, 'توقع: الرصيد المتبقي كامل المبلغ قبل أي استهلاك');

    // Draw down one session against a plain cash sale invoice for the same customer.
    const drawdownSale = await json('POST', '/pos/checkout', {
      cashierId, warehouseId, payMethod: 'cash', payMethodLabel: 'نقدي', customerId,
      items: [{ itemId: haircutService.data.id, qty: 1, componentOverrides: { [dye.data.id]: 30 } }],
    }, token);
    assert.strictEqual(drawdownSale.status, 201, JSON.stringify(drawdownSale.data));

    const drawdown = await json('POST', `/deposits/package/${pkg.data.deposit.id}/drawdown`, {
      customerEntityId: customerId, invoiceId: drawdownSale.data.id, invoiceTotal: drawdownSale.data.total, sessionsConsumed: 1,
    }, token);
    assert.strictEqual(drawdown.status, 200, JSON.stringify(drawdown.data));
    closeTo(drawdown.data.sessionsConsumed, 1, 'توقع: استهلاك جلسة واحدة');

    const statusAfterDrawdown = await json('GET', `/deposits/package/${pkg.data.deposit.id}`, undefined, token);
    assert.strictEqual(statusAfterDrawdown.data.remainingSessions, 3, 'توقع: 3 جلسات متبقّية بعد استهلاك واحدة');
    closeTo(statusAfterDrawdown.data.remaining.total, 345, 'توقع: الرصيد المتبقي 460 - 115 = 345');

    // 2200 holds only the net (VAT-exclusive) liability — VAT itself sits in 2100 — so the
    // tie-out is against remaining.net, not remaining.total (which includes VAT).
    const balance2200AfterDrawdown = await accountBalanceOf(token, '2200');
    closeTo(balance2200AfterDrawdown - balance2200Before, statusAfterDrawdown.data.remaining.net, 'توقع: الزيادة في رصيد حساب 2200 (الصافي فقط) تطابق تماماً صافي رصيد الباقة المتبقّي (لا شيء آخر لمس 2200 في هذا الاختبار)');

    // Session cap enforcement: try to consume more sessions than remain.
    const overConsume = await json('POST', `/deposits/package/${pkg.data.deposit.id}/drawdown`, {
      customerEntityId: customerId, invoiceId: drawdownSale.data.id, invoiceTotal: 1, sessionsConsumed: 10,
    }, token);
    assert.strictEqual(overConsume.status, 400, 'توقع: رفض استهلاك جلسات أكثر من المتبقّي');

    console.log('PART C (باقات مسبقة الدفع — ضريبة عند التحصيل + عدّاد جلسات + تطابق مع 2200): نجح.');

    // ================================================================================
    // PART D: appointments — working-hours/leave extension (generic, zero behaviour change
    // when unconfigured — already proven by the full regression suite) plus a quick
    // positive-path sanity check here that a schedule actually blocks an out-of-hours booking.
    // ================================================================================
    const schedule = await json('POST', '/appointments/resource-schedules', {
      resourceType: 'employee', resourceId: staffEntityId, weekday: new Date('2026-03-02T10:00:00.000Z').getUTCDay(), startTime: '09:00', endTime: '17:00',
    }, token);
    assert.strictEqual(schedule.status, 201, JSON.stringify(schedule.data));

    const withinHours = await json('POST', '/appointments', {
      resourceType: 'employee', resourceId: staffEntityId, appointmentType: 'صبغة', customerEntityId: customerId,
      startsAt: '2026-03-02T10:00:00.000Z', endsAt: '2026-03-02T11:00:00.000Z',
    }, token);
    assert.strictEqual(withinHours.status, 201, JSON.stringify(withinHours.data));

    const outsideHours = await json('POST', '/appointments', {
      resourceType: 'employee', resourceId: staffEntityId, appointmentType: 'صبغة', customerEntityId: customerId,
      startsAt: '2026-03-02T20:00:00.000Z', endsAt: '2026-03-02T21:00:00.000Z',
    }, token);
    assert.strictEqual(outsideHours.status, 409, 'توقع: رفض موعد خارج ساعات العمل المُدخَلة');

    const leave = await json('POST', '/appointments/resource-leaves', {
      resourceType: 'employee', resourceId: staffEntityId, startsAt: '2026-03-03T00:00:00.000Z', endsAt: '2026-03-04T00:00:00.000Z', reason: 'إجازة',
    }, token);
    assert.strictEqual(leave.status, 201, JSON.stringify(leave.data));
    const duringLeave = await json('POST', '/appointments', {
      resourceType: 'employee', resourceId: staffEntityId, appointmentType: 'صبغة', customerEntityId: customerId,
      startsAt: '2026-03-03T10:00:00.000Z', endsAt: '2026-03-03T11:00:00.000Z',
    }, token);
    assert.strictEqual(duringLeave.status, 409, 'توقع: رفض موعد أثناء إجازة المورد');

    console.log('PART D (ساعات عمل/إجازات الموارد): نجح.');

    // ================================================================================
    // PART E: privacy — salon sensitive customer notes hidden without the permission,
    // writable only by someone who can also see them.
    // ================================================================================
    const sensitiveCustomer = await json('POST', '/customers', { name: 'عميلة ملاحظات حساسة', salonSensitiveNotes: 'حساسية من الأمونيا' }, token);
    assert.strictEqual(sensitiveCustomer.status, 201, JSON.stringify(sensitiveCustomer.data));
    assert.strictEqual(sensitiveCustomer.data.extra.salonSensitiveNotes, 'حساسية من الأمونيا', 'توقع: المدير (صاحب كل الصلاحيات) يرى الملاحظة فوراً عند الإنشاء');

    const plainCashierUser = await json('POST', '/users', { username: `salon_cashier_${Date.now()}`, password: 'Cashier123!', fullName: 'كاشير اختبار الخصوصية', role: 'cashier', cashierName: 'صندوق خصوصية' }, token);
    assert.strictEqual(plainCashierUser.status, 201, JSON.stringify(plainCashierUser.data));
    const cashierLogin = await json('POST', '/auth/login', { username: plainCashierUser.data.user.username, password: 'Cashier123!' });
    assert.strictEqual(cashierLogin.status, 200);
    const cashierToken = cashierLogin.data.token;

    const hiddenView = await json('GET', `/customers/${sensitiveCustomer.data.id}`, undefined, cashierToken);
    assert.strictEqual(hiddenView.status, 200);
    assert.strictEqual(hiddenView.data.extra.salonSensitiveNotes, null, 'توقع: الملاحظة الحساسة مخفية بلا صلاحية');
    assert.strictEqual(hiddenView.data.extra.salonSensitiveNotesHidden, true);

    await json('PUT', `/users/${plainCashierUser.data.user.id}/permissions`, { permissionKeys: ['view_salon_sensitive_notes'] }, token);
    const grantedCashierLogin = await json('POST', '/auth/login', { username: plainCashierUser.data.user.username, password: 'Cashier123!' });
    const grantedToken = grantedCashierLogin.data.token;
    const visibleView = await json('GET', `/customers/${sensitiveCustomer.data.id}`, undefined, grantedToken);
    assert.strictEqual(visibleView.data.extra.salonSensitiveNotes, 'حساسية من الأمونيا', 'توقع: الملاحظة ظاهرة بعد منح الصلاحية');

    console.log('PART E (خصوصية ملاحظات العميل الحساسة): نجح.');

    // ================================================================================
    // PART F: the 9-report set (phase 2) — smoke test that each endpoint returns 200 with
    // the shape the frontend reportsTree.js entries expect, using the data already created
    // above (commission, tip, package/voucher-style liability, service sale, product-less).
    // ================================================================================
    const reportChecks = [
      ['services-by-staff-category', {}],
      ['commissions-by-staff', {}],
      ['appointments-cancelled-no-show', {}],
      ['consumable-actual-vs-planned', {}],
      ['service-profitability', {}],
      ['package-voucher-balances', {}],
      ['product-sales', {}],
      ['top-customers', {}],
      ['lapsed-customers', { withinDays: 0 }],
    ];
    for (const [path, extraParams] of reportChecks) {
      const params = new URLSearchParams(extraParams);
      const r = await json('GET', `/reports/salon/${path}${params.toString() ? '?' + params : ''}`, undefined, token);
      assert.strictEqual(r.status, 200, `توقع: تقرير ${path} يعمل دون خطأ (الفعلي: ${JSON.stringify(r.data)})`);
      assert.ok(Array.isArray(r.data), `توقع: تقرير ${path} يُرجع مصفوفة`);
    }
    const commissionReport = await json('GET', '/reports/salon/commissions-by-staff', undefined, token);
    const stylistRow = commissionReport.data.find((r) => r.staff_name && r.staff_name.includes('اختبار'));
    assert.ok(stylistRow, 'توقع: تقرير العمولات يتضمّن المصففة التي أنشأناها');
    closeTo(stylistRow.total_commission, 10, 'توقع: عمولة المصففة المُقرَّرة في PART A = 10');

    const profitabilityReport = await json('GET', '/reports/salon/service-profitability', undefined, token);
    const haircutRow = profitabilityReport.data.find((r) => r.service_name === haircutService.data.name);
    assert.ok(haircutRow, 'توقع: تقرير الربحية يتضمّن خدمة الصبغة');
    assert.ok(haircutRow.times_sold >= 2, 'توقع: خدمة الصبغة بيعت مرتين على الأقل في هذا الاختبار');

    console.log('PART F (مجموعة التقارير التسعة): نجح.');

    console.log('كل اختبارات صالون التجميل (المرحلة 1) نجحت.');
  } finally {
    server.close();
    require('../src/services/scheduler').stop();
    require('../src/services/backupScheduler').stop();
    cleanupDbFiles();
  }
}

run().then(() => process.exit(0)).catch((err) => {
  console.error('FAILED:', err);
  process.exit(1);
});
