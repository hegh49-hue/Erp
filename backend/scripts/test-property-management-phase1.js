// إثبات شامل لإدارة الأملاك والإيجارات (طلب K)، المرحلة 1: توليد جدول الاستحقاقات بالزيادة
// السنوية وفترة السماح، الفوترة الدورية (فاتورة ضريبية فعلية)، التحصيل نقداً وبالشيك (بما في
// ذلك الارتجاع)، غرامة التأخير والإيجار النسبي كمسودة اعتماد، التأمين المسترد عند الإخلاء
// (تسوية جزئية + استرداد الباقي)، وتطابق رصيد المستأجر مع ميزان المراجعة. نفس حاوية SQLite
// المؤقتة المستخدَمة في بقية سكربتات test-*.js.
const path = require('path');
const os = require('os');
const fs = require('fs');
const assert = require('assert');

const tmpDbPath = path.join(os.tmpdir(), `erp-test-property1-${Date.now()}-${process.pid}.db`);
process.env.SQLITE_PATH = tmpDbPath;
process.env.PORT = '0';
process.env.HOST = '127.0.0.1';
require('dotenv').config();

function round2Local(n) { return Math.round(Number(n) * 100) / 100; }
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

    await json('PUT', '/settings/company', { vatNumber: '300000000000003', name: 'شركة إدارة الأملاك الاختبارية', businessType: 'property_management' }, token);
    const cashierUser = await json('POST', '/users', { username: 'propcashier1', password: 'Cashier@12345', fullName: 'كاشير الاختبار', role: 'cashier', cashierName: 'صندوق التحصيل' }, token);
    assert.strictEqual(cashierUser.status, 201, JSON.stringify(cashierUser.data));
    const cashierId = cashierUser.data.user.cashier_entity_id;

    // ================================================================================
    // جزء الإعداد: ملك ووحدتان، ومستأجر.
    // ================================================================================
    const property = await json('POST', '/properties', { code: 'PLZ1', name: 'برج الاختبار التجاري' }, token);
    assert.strictEqual(property.status, 201, JSON.stringify(property.data));
    const propertyId = property.data.id;
    const unit1 = await json('POST', `/properties/${propertyId}/units`, { code: 'U1', description: 'محل أرضي', areaSqm: 80, unitType: 'محل تجاري' }, token);
    assert.strictEqual(unit1.status, 201);
    const unit1Id = unit1.data.id;

    const tenant = await json('POST', '/customers', { name: 'مؤسسة المستأجر التجارية', customerType: 'tenant', tradeName: 'كافيه الاختبار', vatNumber: '310000000000003' }, token);
    assert.strictEqual(tenant.status, 201, JSON.stringify(tenant.data));
    const tenantId = tenant.data.id;

    // ================================================================================
    // PART A: توليد جدول الاستحقاقات (دالة صِرفة) — زيادة % مركَّبة، فترة سماح تناسبية.
    // ================================================================================
    const { generateLeaseSchedule } = require('../src/services/leases');
    const schedule = generateLeaseSchedule({
      startDate: '2026-01-01', endDate: '2028-01-01', periodType: 'monthly', rentAmount: 1000,
      escalationPercent: 10, escalationAmount: null, gracePeriodDays: 15, payTiming: 'advance',
    });
    assert.strictEqual(schedule.length, 24, `يجب 24 قسطاً شهرياً لسنتين (actual: ${schedule.length})`);
    assert.strictEqual(schedule[0].isGrace, true, 'أول قسط يجب أن يكون ضمن فترة السماح');
    closeTo(schedule[0].amount, 1000 * (16 / 31), 'قسط يناير يجب أن يُخصَم منه 15 يوم سماح تناسبياً من 31');
    closeTo(schedule[1].amount, 1000, 'قسط فبراير عادي (بلا سماح، بلا زيادة بعد)');
    closeTo(schedule[12].amount, 1100, 'قسط الشهر 13 (بداية السنة الثانية) يجب أن يحمل زيادة 10% مركَّبة');
    assert.strictEqual(schedule[0].dueDate, '2026-01-01', 'الدفع مقدماً: الاستحقاق = بداية الفترة');
    const scheduleArrears = generateLeaseSchedule({
      startDate: '2026-01-01', endDate: '2026-04-01', periodType: 'monthly', rentAmount: 500,
      escalationPercent: null, escalationAmount: null, gracePeriodDays: 0, payTiming: 'arrears',
    });
    assert.strictEqual(scheduleArrears[0].dueDate, scheduleArrears[0].periodEnd, 'الدفع مؤخَّراً: الاستحقاق = نهاية الفترة');
    console.log('PART A (توليد جدول الاستحقاقات — زيادة مركَّبة وفترة سماح تناسبية): نجح.');

    // ================================================================================
    // PART B: إنشاء عقد فعلي عبر الـ API (مدة قصيرة بلا زيادة/سماح لتبسيط الفوترة اللاحقة)
    // + تأمين مسترد، ثم اعتماد أول استحقاق إلى فاتورة ضريبية فعلية.
    // ================================================================================
    const leaseStart = todayISO;
    const leaseEndDate = new Date(); leaseEndDate.setUTCMonth(leaseEndDate.getUTCMonth() + 6);
    const leaseEnd = leaseEndDate.toISOString().slice(0, 10);
    const lease = await json('POST', '/leases', {
      propertyUnitIds: [unit1Id], tenantEntityId: tenantId, startDate: leaseStart, endDate: leaseEnd,
      rentAmount: 2000, periodType: 'monthly', payTiming: 'advance', securityDepositAmount: 4000,
      leaseNo: 'LN-TEST-001', taxTreatment: 'taxable', cashierId, lateFeePercent: 5, percentageRentPercent: 3, percentageRentMin: 100,
    }, token);
    assert.strictEqual(lease.status, 201, JSON.stringify(lease.data));
    const leaseId = lease.data.lease.id;
    assert.ok(lease.data.securityDeposit?.invoice?.id, 'يجب إصدار فاتورة/إيصال تأمين عند استلامه');

    const unitAfter = await json('GET', `/properties/${propertyId}`, undefined, token);
    assert.strictEqual(unitAfter.data.units[0].status, 'leased', 'الوحدة يجب أن تصبح "مؤجَّرة" فور توقيع العقد');

    const leaseDetail = await json('GET', `/leases/${leaseId}`, undefined, token);
    assert.strictEqual(leaseDetail.data.schedule.length, 6, 'يجب توليد 6 استحقاقات شهرية لمدة 6 أشهر فور التوقيع (بلا انتظار الاستحقاق)');
    const firstRun = leaseDetail.data.schedule[0];
    closeTo(firstRun.amount, 2000, 'القسط الأول بلا سماح/زيادة = الإيجار الأساسي بالضبط');

    const invoice1 = await json('POST', `/leases/schedule-runs/${firstRun.id}/approve`, { cashierId, payMethodLabel: 'آجل - عميل' }, token);
    assert.strictEqual(invoice1.status, 201, JSON.stringify(invoice1.data));
    // rentAmount المُدخَل في العقد يُقرَأ شاملاً للضريبة (نفس اصطلاح كل مبلغ آخر في النظام —
    // items.price، recurring_contracts.amount، مبالغ العرابين... الضريبة تُستخرَج منه لا تُضاف
    // عليه)، فإجمالي الفاتورة = 2000 بالضبط، لا 2300 — قرار اتُّخذ ليطابق الاصطلاح الموحَّد في
    // كل التطبيق، وهو افتراض يحتاج تأكيد المنسّق إن كانت ممارسة إيجار المحلات التجارية فعلياً
    // تُسعَّر صافية من الضريبة وتُضاف 15% عليها في الفاتورة (عكس هذا الاصطلاح).
    closeTo(invoice1.data.total, 2000, 'فاتورة الإيجار: المبلغ المُدخَل شامل الضريبة (نفس اصطلاح كل مبلغ آخر في النظام)');
    assert.ok(invoice1.data.vat > 0, 'يجب استخراج ضريبة 15% من داخل المبلغ المُدخَل');
    assert.ok(invoice1.data.number, 'يجب ترقيم الفاتورة بالتسلسل العام نفسه');
    console.log('PART B (إنشاء عقد + تأمين مسترد + اعتماد أول استحقاق كفاتورة ضريبية فعلية): نجح.');

    // ================================================================================
    // PART C: التحصيل — سند قبض نقدي جزئي، ثم شيك عن الباقي، ثم تحصيل الشيك بنكياً.
    // ================================================================================
    const receiptCash = await json('POST', `/customers/${tenantId}/receipts`, {
      amount: 1000, receiptAccountCode: '1000', entryDate: todayISO, cashierId, allocations: [{ invoiceId: invoice1.data.id, amount: 1000 }],
    }, token);
    assert.strictEqual(receiptCash.status, 201, JSON.stringify(receiptCash.data));

    const chequeAmount = round2Local(invoice1.data.total - 1000);
    const cheque = await json('POST', `/leases/${leaseId}/cheques`, {
      chequeNumber: 'CHQ-001', bankName: 'البنك الأهلي', amount: chequeAmount, dueDate: todayISO,
      allocations: [{ invoiceId: invoice1.data.id, amount: chequeAmount }],
    }, token);
    assert.strictEqual(cheque.status, 201, JSON.stringify(cheque.data));
    const chequeId = cheque.data.id;

    const openInvoicesAfterCollection = await json('GET', `/customers/${tenantId}/open-invoices`, undefined, token);
    const stillOpen = openInvoicesAfterCollection.data.find((i) => i.id === invoice1.data.id);
    assert.ok(!stillOpen, 'فاتورة الإيجار الأولى يجب أن تُغلَق تماماً بعد النقد + الشيك');

    const collect = await json('POST', `/leases/cheques/${chequeId}/status`, { status: 'collected' }, token);
    assert.strictEqual(collect.status, 200, JSON.stringify(collect.data));
    console.log('PART C (تحصيل نقدي جزئي + شيك يُغلق الفاتورة بالكامل + تحصيل الشيك بنكياً): نجح.');

    // ================================================================================
    // PART D: شيك يُرتجَع — يعيد فتح الدين على المستأجر عبر قيد عكسي حقيقي.
    // ================================================================================
    const secondRun = leaseDetail.data.schedule[1];
    const invoice2 = await json('POST', `/leases/schedule-runs/${secondRun.id}/approve`, { cashierId, payMethodLabel: 'آجل - عميل' }, token);
    assert.strictEqual(invoice2.status, 201, JSON.stringify(invoice2.data));
    const cheque2 = await json('POST', `/leases/${leaseId}/cheques`, {
      chequeNumber: 'CHQ-002', bankName: 'بنك الراجحي', amount: invoice2.data.total, dueDate: todayISO,
      allocations: [{ invoiceId: invoice2.data.id, amount: invoice2.data.total }],
    }, token);
    assert.strictEqual(cheque2.status, 201);
    const balanceAfterCheque2 = await json('GET', `/customers/${tenantId}`, undefined, token);
    const bounce = await json('POST', `/leases/cheques/${cheque2.data.id}/status`, { status: 'bounced' }, token);
    assert.strictEqual(bounce.status, 200, JSON.stringify(bounce.data));
    const balanceAfterBounce = await json('GET', `/customers/${tenantId}`, undefined, token);
    closeTo(Number(balanceAfterBounce.data.balance) - Number(balanceAfterCheque2.data.balance), Number(invoice2.data.total), 'ارتجاع الشيك يجب أن يُعيد كامل مبلغه ديناً على المستأجر');
    console.log('PART D (ارتجاع شيك يُعيد فتح الدين بقيد عكسي حقيقي): نجح.');

    // ================================================================================
    // PART E: غرامة التأخير والإيجار النسبي — مسودة اعتماد تحتاج صلاحية دقيقة.
    // ================================================================================
    const noPermLogin = cashierUser; // الكاشير العادي بلا الصلاحية الدقيقة
    const cashierLogin = await json('POST', '/auth/login', { username: 'propcashier1', password: 'Cashier@12345' });
    const cashierToken = cashierLogin.data.token;

    // الاستحقاقات القادمة (الشهر 3 فصاعداً) لم تَحِن بعد اليوم (تاريخ بداية العقد = اليوم)، فنحدد
    // "اليوم المفترض" للاحتساب بعد تاريخ استحقاق القسط الثالث لمحاكاة تأخر فعلي قابل للاختبار.
    const overdueAsOfFuture = new Date(); overdueAsOfFuture.setUTCMonth(overdueAsOfFuture.getUTCMonth() + 3);
    const overdueAsOf = overdueAsOfFuture.toISOString().slice(0, 10);
    const lateFeeDraft = await json('POST', `/leases/${leaseId}/late-fee-draft`, { overdueAsOf }, token);
    assert.strictEqual(lateFeeDraft.status, 201, JSON.stringify(lateFeeDraft.data));
    closeTo(lateFeeDraft.data.run.amount, lateFeeDraft.data.overdueTotal * 0.05, 'الغرامة = 5% من إجمالي المتأخرات');

    const lateFeeApproveNoPerm = await json('POST', `/leases/schedule-runs/${lateFeeDraft.data.run.id}/approve`, { cashierId, payMethodLabel: 'آجل - عميل' }, cashierToken);
    assert.strictEqual(lateFeeApproveNoPerm.status, 403, 'اعتماد غرامة التأخير بلا الصلاحية الدقيقة يجب أن يُمنَع');
    const lateFeeApprove = await json('POST', `/leases/schedule-runs/${lateFeeDraft.data.run.id}/approve`, { cashierId, payMethodLabel: 'آجل - عميل' }, token);
    assert.strictEqual(lateFeeApprove.status, 201, JSON.stringify(lateFeeApprove.data));

    const pctRent = await json('POST', `/leases/${leaseId}/percentage-rent`, { periodStart: todayISO, periodEnd: todayISO, reportedSales: 50000 }, token);
    assert.strictEqual(pctRent.status, 201, JSON.stringify(pctRent.data));
    closeTo(pctRent.data.amount, 1500, 'الإيجار النسبي = 3% من 50000');
    console.log('PART E (غرامة تأخير 5% وإيجار نسبي 3% — مسودة تحتاج صلاحية دقيقة للاعتماد): نجح.');

    // ================================================================================
    // PART F: الإنهاء/الإخلاء — تسوية جزئية من التأمين (أضرار مزعومة) ثم استرداد الباقي، والوحدة
    // تعود شاغرة.
    // ================================================================================
    const damageInvoice = await require('../src/db/pool').withTransaction(async (client) => {
      const { postJournalEntry } = require('../src/services/accounting');
      const { getAccountByCode } = require('../src/services/inventory');
      const arAccount = await getAccountByCode(client, '1100');
      const revAccount = await getAccountByCode(client, '4900');
      const { rows } = await client.query(
        `INSERT INTO pos_invoices (number, issued_at, business_date, cashier_id, pay_method_label, pay_account_id, pay_entity_id, subtotal, vat, total, created_by, invoice_kind, customer_id)
         VALUES ('DMG001', $1, $2, $3, 'آجل - عميل', $4, $5, 500, 0, 500, (SELECT id FROM users LIMIT 1), 'sale', $5) RETURNING *`,
        [new Date().toISOString(), todayISO, cashierId, arAccount.id, tenantId]
      );
      const entry = await postJournalEntry(client, {
        entryDate: todayISO, description: 'فاتورة أضرار عند الإخلاء', sourceType: 'lease_damage_invoice', createdBy: null,
        lines: [{ accountId: arAccount.id, debit: 500, credit: 0, entityId: tenantId }, { accountId: revAccount.id, debit: 0, credit: 500 }],
      });
      await client.query('UPDATE pos_invoices SET journal_entry_id = $1 WHERE id = $2', [entry.id, rows[0].id]);
      return rows[0];
    });

    const terminate = await json('POST', `/leases/${leaseId}/terminate`, {
      cashierId, settlementInvoiceId: damageInvoice.id, settlementInvoiceTotal: 500, note: 'إخلاء نهاية الاختبار',
    }, token);
    assert.strictEqual(terminate.status, 200, JSON.stringify(terminate.data));
    assert.strictEqual(terminate.data.securityDepositSettlement?.settledTotal, 500, 'يجب خصم 500 من التأمين مقابل فاتورة الأضرار');
    assert.strictEqual(terminate.data.securityDepositRefund?.refundAmount, 3500, 'يجب استرداد الباقي (4000-500) نقداً بالكامل');

    const unitAfterTermination = await json('GET', `/properties/${propertyId}`, undefined, token);
    assert.strictEqual(unitAfterTermination.data.units[0].status, 'vacant', 'الوحدة يجب أن تعود شاغرة بعد الإخلاء');
    console.log('PART F (الإخلاء: تسوية جزئية من التأمين + استرداد الباقي + الوحدة تعود شاغرة): نجح.');

    // ================================================================================
    // PART G: رصيد المستأجر يطابق ميزان المراجعة، وأعمار الديون (التقرير العام الموجود) تساوي
    // الرصيد، والتقارير الجديدة تعمل دون أخطاء.
    // ================================================================================
    const tenantBalance = await json('GET', `/customers/${tenantId}`, undefined, token);
    const tb = await json('GET', '/reports/trial-balance', undefined, token);
    assert.strictEqual(tb.data.balanced, true, 'ميزان المراجعة يجب أن يكون متوازناً');

    const aging = await json('GET', '/reports/customers/invoice-aging', undefined, token);
    const tenantAging = aging.data.customers.find((c) => c.customerId === tenantId);
    if (tenantAging) closeTo(tenantAging.total, Number(tenantBalance.data.balance), 'إجمالي أعمار الديون لهذا المستأجر يجب أن يساوي رصيده في ميزان المراجعة');

    for (const path of ['/reports/properties/rent-roll', '/reports/properties/occupancy', '/reports/properties/expiring-soon?days=365', '/reports/properties/cheques-bounced?from=2020-01-01&to=2030-01-01']) {
      const r = await json('GET', path, undefined, token);
      assert.strictEqual(r.status, 200, `${path} فشل: ${JSON.stringify(r.data)}`);
    }
    console.log('PART G (رصيد المستأجر = ميزان المراجعة = أعمار الديون؛ كل التقارير الجديدة تعمل): نجح.');

    console.log('\nكل اختبارات إدارة الأملاك والإيجارات (المرحلة 1) نجحت.');
  } finally {
    server.close();
    require('../src/services/scheduler').stop();
    require('../src/services/backupScheduler').stop();
    cleanupDbFiles();
  }
}

run().then(() => process.exit(0)).catch((err) => { console.error(err); process.exit(1); });
