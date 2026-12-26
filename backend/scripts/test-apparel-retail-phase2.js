// متجر الملابس والأحذية والشماغات (طلب E)، المرحلة 2. يثبت فقط الأجزاء الجديدة في هذه المرحلة:
// تطبيق العروض تلقائياً عند الدفع (بأعلى خصم مطابق)، خصم الكاشير اليدوي المحدود بصلاحية ذات
// سقف رقمي، عمولة البائع (عامة وحسب القسم)، إصدار/استخدام قسيمة من مردود (قيود متوازنة على
// حسابي 2200/1100)، التبادل السريع بفارق سعر، ونافذة الإرجاع ومفتاح الولاء. لا تُعاد تجربة أي
// شيء من المرحلة 1 (جداول المقاسات، توليد المتغيّرات، التحويل بين الفروع) — مُختبَرة هناك.
const path = require('path');
const os = require('os');
const fs = require('fs');
const assert = require('assert');

const tmpDbPath = path.join(os.tmpdir(), `erp-test-apparel2-${Date.now()}-${process.pid}.db`);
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

    await json('PUT', '/settings/company', { name: 'منشأة ملابس للاختبار (مرحلة 2)', vatNumber: '300000000000004', businessType: 'retail' }, token);
    const wh = await json('POST', '/inventory/warehouses', { name: 'فرع الاختبار' }, token);
    const warehouseId = wh.data.id;
    const cashier = await json('POST', '/pos/cashiers', { name: 'كاشير الاختبار' }, token);
    const cashierId = cashier.data.id;

    // -------- PART A: العروض — تطبيق تلقائي بأعلى خصم مطابق --------
    const itemA = await json('POST', '/inventory/items', {
      name: 'تيشيرت رجالي (اختبار عروض)', unit: 'قطعة', price: 100, taxable: true, isSellable: true, isStockTracked: false,
      customFieldValues: { department: 'رجالي' },
    }, token);
    assert.strictEqual(itemA.status, 201, JSON.stringify(itemA.data));
    const itemAId = itemA.data.id;

    const promoSmall = await json('POST', '/promotions', { name: 'خصم عام صغير', kind: 'amount_off', scopeType: 'all', discountAmount: 5 }, token);
    assert.strictEqual(promoSmall.status, 201, JSON.stringify(promoSmall.data));
    const promoBig = await json('POST', '/promotions', { name: 'خصم القسم الرجالي', kind: 'percent_off', scopeType: 'department', scopeValue: 'رجالي', discountPercent: 20 }, token);
    assert.strictEqual(promoBig.status, 201, JSON.stringify(promoBig.data));

    const saleA = await json('POST', '/pos/checkout', { cashierId, warehouseId, payMethod: 'cash', payMethodLabel: 'نقدي', items: [{ itemId: itemAId, qty: 1 }] }, token);
    assert.strictEqual(saleA.status, 201, JSON.stringify(saleA.data));
    const invALines = (await json('GET', `/pos/invoices/by-number/${saleA.data.number}`, undefined, token)).data.lines;
    // لا يحمل الرد السريع listPrice/promotionId (شكل مختصر) — نجلب التفاصيل الكاملة عبر الفاتورة.
    const detailA = await json('GET', `/pos/invoices/${saleA.data.id}`, undefined, token);
    const lineA = detailA.data.lines[0];
    assert.ok(Math.abs(Number(lineA.unit_price) - 80) < 0.01, `السعر المتوقع بعد خصم 20% هو 80، والفعلي ${lineA.unit_price}`);
    assert.strictEqual(lineA.discount_source, 'promotion');
    assert.ok(Math.abs(Number(lineA.list_price) - 100) < 0.01);
    assert.ok(lineA.promotion_id, 'يُتوقَّع تسجيل مرجع العرض الأكبر خصماً (20%) لا العرض الصغير (5)');

    // -------- PART B: خصم الكاشير اليدوي المحدود بصلاحية ذات سقف --------
    const itemB = await json('POST', '/inventory/items', { name: 'حذاء (اختبار خصم يدوي)', unit: 'قطعة', price: 200, taxable: true, isSellable: true, isStockTracked: false }, token);
    const itemBId = itemB.data.id;
    const cashierUser = await json('POST', '/users', { username: `cashier_e2_${Date.now()}`, password: 'Cashier123!', fullName: 'كاشير اختبار الخصم اليدوي', role: 'cashier', cashierName: 'صندوق خصم يدوي' }, token);
    assert.strictEqual(cashierUser.status, 201, JSON.stringify(cashierUser.data));
    const cashierLogin = await json('POST', '/auth/login', { username: cashierUser.data.user.username, password: 'Cashier123!' });
    const cashierToken = cashierLogin.data.token;
    const cashierEntityId = cashierUser.data.user.cashier_entity_id;

    const noPermSale = await json('POST', '/pos/checkout', { cashierId: cashierEntityId, warehouseId, payMethod: 'cash', payMethodLabel: 'نقدي', items: [{ itemId: itemBId, qty: 1, manualDiscountPercent: 10 }] }, cashierToken);
    assert.strictEqual(noPermSale.status, 403, 'يجب رفض الخصم اليدوي بلا صلاحية ممنوحة');

    const grant = await json('PUT', `/users/${cashierUser.data.user.id}/permissions`, { permissionKeys: ['pos_manual_discount_override'], capValues: { pos_manual_discount_override: 15 } }, token);
    assert.strictEqual(grant.status, 200, JSON.stringify(grant.data));
    const caps = await json('GET', `/users/${cashierUser.data.user.id}/permissions/caps`, undefined, token);
    assert.strictEqual(Number(caps.data.pos_manual_discount_override), 15);

    const overCapSale = await json('POST', '/pos/checkout', { cashierId: cashierEntityId, warehouseId, payMethod: 'cash', payMethodLabel: 'نقدي', items: [{ itemId: itemBId, qty: 1, manualDiscountPercent: 20 }] }, cashierToken);
    assert.strictEqual(overCapSale.status, 400, 'يجب رفض خصم يتجاوز السقف الممنوح (15%)');

    const withinCapSale = await json('POST', '/pos/checkout', { cashierId: cashierEntityId, warehouseId, payMethod: 'cash', payMethodLabel: 'نقدي', items: [{ itemId: itemBId, qty: 1, manualDiscountPercent: 10 }] }, cashierToken);
    assert.strictEqual(withinCapSale.status, 201, JSON.stringify(withinCapSale.data));
    const detailB = await json('GET', `/pos/invoices/${withinCapSale.data.id}`, undefined, token);
    const lineB = detailB.data.lines[0];
    assert.ok(Math.abs(Number(lineB.unit_price) - 180) < 0.01, `السعر المتوقع بعد خصم 10% هو 180، والفعلي ${lineB.unit_price}`);
    assert.strictEqual(lineB.discount_source, 'manual');

    // أدمن بلا حاجة لصلاحية/سقف — نفس نمط تجاوزات الدفعة المنتهية/الحجز الموجودة أصلاً.
    const adminDiscountSale = await json('POST', '/pos/checkout', { cashierId, warehouseId, payMethod: 'cash', payMethodLabel: 'نقدي', items: [{ itemId: itemBId, qty: 1, manualDiscountPercent: 50 }] }, token);
    assert.strictEqual(adminDiscountSale.status, 201, 'المدير يُطبّق خصماً يدوياً بلا قيد سقف');

    // إيقاف عرضَي الجزء A قبل بقية الأجزاء — كلاهما (خصوصاً scope_type='all') سيُطبَّق تلقائياً
    // على أي صنف لاحق ويُفسد حسابات العمولة/التبادل المبنية على سعر الكتالوج الكامل.
    await json('PUT', `/promotions/${promoSmall.data.id}/toggle`, { isActive: false }, token);
    await json('PUT', `/promotions/${promoBig.data.id}/toggle`, { isActive: false }, token);

    // -------- PART C: عمولة البائع — عامة وحسب القسم --------
    const employee = await json('POST', '/employees', { name: 'بائع الاختبار' }, token);
    assert.strictEqual(employee.status, 201, JSON.stringify(employee.data));
    const salespersonId = employee.data.id;
    const salespersons = await json('GET', '/employees/salespersons', undefined, cashierToken);
    assert.strictEqual(salespersons.status, 200, 'يجب أن يصل الكاشير لقائمة البائعين المختصرة بلا صلاحية admin/accountant');
    assert.ok(salespersons.data.some((s) => s.id === salespersonId));

    const globalRule = await json('POST', '/commission-rules', { scopeType: 'global', ratePercent: 5 }, token);
    assert.strictEqual(globalRule.status, 201, JSON.stringify(globalRule.data));

    const itemC = await json('POST', '/inventory/items', { name: 'قميص (اختبار عمولة عامة)', unit: 'قطعة', price: 115, taxable: true, isSellable: true, isStockTracked: false }, token);
    const saleC = await json('POST', '/pos/checkout', { cashierId, warehouseId, payMethod: 'cash', payMethodLabel: 'نقدي', items: [{ itemId: itemC.data.id, qty: 1 }], salespersonId }, token);
    assert.strictEqual(saleC.status, 201, JSON.stringify(saleC.data));
    // 115 شامل الضريبة -> صافٍ 100 (115/1.15) × 5% = 5
    assert.ok(Math.abs(Number(saleC.data.commission_amount) - 5) < 0.01, `العمولة العامة المتوقعة 5، والفعلية ${saleC.data.commission_amount}`);

    const deptRule = await json('POST', '/commission-rules', { scopeType: 'department', scopeValue: 'رجالي', ratePercent: 10 }, token);
    assert.strictEqual(deptRule.status, 201, JSON.stringify(deptRule.data));
    const itemD = await json('POST', '/inventory/items', {
      name: 'بنطال رجالي (اختبار عمولة قسم)', unit: 'قطعة', price: 115, taxable: true, isSellable: true, isStockTracked: false,
      customFieldValues: { department: 'رجالي' },
    }, token);
    const saleD = await json('POST', '/pos/checkout', { cashierId, warehouseId, payMethod: 'cash', payMethodLabel: 'نقدي', items: [{ itemId: itemD.data.id, qty: 1 }], salespersonId }, token);
    assert.strictEqual(saleD.status, 201, JSON.stringify(saleD.data));
    // قاعدة القسم (10%) يجب أن تَغلب العامة (5%) لهذا الصنف: 100 × 10% = 10
    assert.ok(Math.abs(Number(saleD.data.commission_amount) - 10) < 0.01, `عمولة القسم المتوقعة 10 (تَغلب العامة)، والفعلية ${saleD.data.commission_amount}`);

    const noSalespersonSale = await json('POST', '/pos/checkout', { cashierId, warehouseId, payMethod: 'cash', payMethodLabel: 'نقدي', items: [{ itemId: itemC.data.id, qty: 1 }] }, token);
    assert.strictEqual(Number(noSalespersonSale.data.commission_amount), 0, 'بلا بائع = بلا عمولة، كما كانت كل الفواتير قبل هذه المرحلة');

    // -------- PART D: قسيمة/رصيد عميل من مردود — قيود متوازنة على 2200/1100 --------
    const customer = await json('POST', '/customers', { name: 'عميلة الاختبار (قسيمة)' }, token);
    const customerId = customer.data.id;
    const itemE = await json('POST', '/inventory/items', { name: 'شماغ (اختبار قسيمة)', unit: 'قطعة', price: 57.5, taxable: true, isSellable: true, isStockTracked: false }, token);
    const saleE = await json('POST', '/pos/checkout', { cashierId, warehouseId, payMethod: 'cash', payMethodLabel: 'نقدي', items: [{ itemId: itemE.data.id, qty: 2 }], customerId }, token);
    assert.strictEqual(saleE.status, 201, JSON.stringify(saleE.data));
    assert.ok(Math.abs(Number(saleE.data.total) - 115) < 0.01);

    const liabilityBefore = await accountBalanceByCode('2200', token);
    const returnAsVoucher = await json('POST', `/pos/invoices/${saleE.data.id}/return`, { lines: [{ itemId: itemE.data.id, qty: 2 }], refundMode: 'voucher', voucherExpiresDays: 30 }, token);
    assert.strictEqual(returnAsVoucher.status, 201, JSON.stringify(returnAsVoucher.data));
    assert.ok(returnAsVoucher.data.voucher?.code, 'يُتوقَّع إرجاع كود قسيمة');
    assert.ok(Math.abs(Number(returnAsVoucher.data.voucher.amount) - 115) < 0.01);
    const voucherCode = returnAsVoucher.data.voucher.code;

    // حساب 2200 التزام (دائن طبيعي) — إصدار القسيمة يُدان به (credit)، فـ"الرصيد" هنا
    // (مدين-دائن، نفس دالة accountBalanceByCode المُستخدَمة في كل اختبارات هذه الجلسة) يتجه
    // بمقدار 115 نحو السالب، لا الموجب.
    const liabilityAfterIssue = await accountBalanceByCode('2200', token);
    assert.ok(Math.abs((liabilityBefore - liabilityAfterIssue) - 115) < 0.01, `يُتوقَّع ازدياد رصيد التزام القسيمة بمقدار 115 بعد الإصدار، والفعلي ${liabilityBefore - liabilityAfterIssue}`);

    const voucherStatus = await json('GET', `/deposits/vouchers/${voucherCode}`, undefined, token);
    assert.strictEqual(voucherStatus.status, 200);
    assert.ok(Math.abs(Number(voucherStatus.data.remaining.total) - 115) < 0.01);

    // استخدام القسيمة يتطلب فاتورة آجلة (عميل) — نفس قيد تسوية الدفعة المقدمة لأمر بيع.
    const saleF = await json('POST', '/pos/checkout', { cashierId, warehouseId, payMethod: 'credit_customer', payMethodLabel: 'آجل', customerId, items: [{ itemId: itemE.data.id, qty: 1 }] }, token);
    assert.strictEqual(saleF.status, 201, JSON.stringify(saleF.data));
    const arBeforeRedeem = await accountBalanceByCode('1100', token);

    const wrongCustomer = await json('POST', '/customers', { name: 'عميل آخر (لا يملك القسيمة)' }, token);
    const wrongRedeem = await json('POST', '/deposits/vouchers/redeem', { code: voucherCode, customerEntityId: wrongCustomer.data.id, invoiceId: saleF.data.id, invoiceTotal: saleF.data.total }, token);
    assert.strictEqual(wrongRedeem.status, 400, 'يجب رفض استخدام قسيمة عميل آخر');

    const redeem = await json('POST', '/deposits/vouchers/redeem', { code: voucherCode, customerEntityId: customerId, invoiceId: saleF.data.id, invoiceTotal: saleF.data.total }, token);
    assert.strictEqual(redeem.status, 200, JSON.stringify(redeem.data));
    const expectedSettled = Math.min(115, Number(saleF.data.total));
    assert.ok(Math.abs(Number(redeem.data.settledTotal) - expectedSettled) < 0.01, `المتوقع استخدام ${expectedSettled}، والفعلي ${redeem.data.settledTotal}`);

    // حساب 2200 لا يحمل إلا الجزء الصافي (الضريبة مُعترَف بها مسبقاً في 2100 عند الإصدار، كما
    // في settleAdvanceDeposit تماماً) — فانخفاضه هنا هو الجزء الصافي النسبي من المُستخدَم، لا
    // المبلغ الكامل شامل الضريبة؛ النسبة نفسها (صافي/إجمالي القسيمة الأصلية) من إشعار الدائن.
    const expectedNetPortion = expectedSettled * (Number(returnAsVoucher.data.subtotal) / Number(returnAsVoucher.data.total));
    const liabilityAfterRedeem = await accountBalanceByCode('2200', token);
    assert.ok(Math.abs(liabilityAfterRedeem - (liabilityAfterIssue + expectedNetPortion)) < 0.01, `يجب أن ينخفض التزام القسيمة (الجزء الصافي فقط، ${expectedNetPortion.toFixed(2)}) بالضبط، والفعلي ${(liabilityAfterRedeem - liabilityAfterIssue).toFixed(2)}`);
    const arAfterRedeem = await accountBalanceByCode('1100', token);
    assert.ok(Math.abs((arBeforeRedeem - arAfterRedeem) - expectedSettled) < 0.01, 'حساب العميل المدين 1100 يجب أن ينخفض بنفس المبلغ المُستخدَم من القسيمة (نفس آلية تسوية الدفعة المقدمة)');

    // -------- PART E: تبادل سريع بفارق سعر --------
    const itemOld = await json('POST', '/inventory/items', { name: 'قميص أبيض S (قبل التبادل)', unit: 'قطعة', price: 92, taxable: true, isSellable: true }, token);
    const itemNew = await json('POST', '/inventory/items', { name: 'قميص أبيض L (بعد التبادل)', unit: 'قطعة', price: 138, taxable: true, isSellable: true }, token);
    await json('POST', `/inventory/items/${itemOld.data.id}/receive`, { warehouseId, qty: 5, unitCost: 40 }, token);
    await json('POST', `/inventory/items/${itemNew.data.id}/receive`, { warehouseId, qty: 5, unitCost: 55 }, token);
    const saleOld = await json('POST', '/pos/checkout', { cashierId, warehouseId, payMethod: 'cash', payMethodLabel: 'نقدي', items: [{ itemId: itemOld.data.id, qty: 1 }] }, token);
    assert.strictEqual(saleOld.status, 201);

    const stockOldBefore = (await json('GET', '/inventory/items', undefined, token)).data.find((i) => i.id === itemOld.data.id).stock.find((s) => s.warehouse_id === warehouseId)?.qty || 0;
    const exchange = await json('POST', `/pos/invoices/${saleOld.data.id}/exchange`, {
      returnLines: [{ itemId: itemOld.data.id, qty: 1 }],
      newLines: [{ itemId: itemNew.data.id, qty: 1 }],
      cashierId, warehouseId, payMethod: 'cash', payMethodLabel: 'نقدي',
    }, token);
    assert.strictEqual(exchange.status, 201, JSON.stringify(exchange.data));
    assert.ok(Math.abs(Number(exchange.data.priceDifference) - (138 - 92)) < 0.01, `فارق السعر المتوقع ${138 - 92}، والفعلي ${exchange.data.priceDifference}`);
    const stockOldAfter = (await json('GET', '/inventory/items', undefined, token)).data.find((i) => i.id === itemOld.data.id).stock.find((s) => s.warehouse_id === warehouseId)?.qty || 0;
    assert.ok(Math.abs((stockOldAfter - stockOldBefore) - 1) < 0.001, 'يجب أن يعود الصنف القديم للمخزون بعد التبادل');
    const stockNewAfter = (await json('GET', '/inventory/items', undefined, token)).data.find((i) => i.id === itemNew.data.id).stock.find((s) => s.warehouse_id === warehouseId)?.qty;
    assert.ok(Math.abs(stockNewAfter - 4) < 0.001, 'يجب أن يُخصَم الصنف الجديد من المخزون (5 - 1 = 4)');

    // -------- PART F: نافذة الإرجاع (لا تمنع إرجاعاً فورياً ضمن المهلة) --------
    await json('PUT', '/settings/sales-policies', { returnWindowDays: 7, loyaltyEnabled: true }, token);
    const itemG = await json('POST', '/inventory/items', { name: 'صنف ضمن نافذة الإرجاع', unit: 'قطعة', price: 50, taxable: true, isSellable: true, isStockTracked: false }, token);
    const saleG = await json('POST', '/pos/checkout', { cashierId, warehouseId, payMethod: 'cash', payMethodLabel: 'نقدي', items: [{ itemId: itemG.data.id, qty: 1 }] }, token);
    const returnG = await json('POST', `/pos/invoices/${saleG.data.id}/return`, { lines: [{ itemId: itemG.data.id, qty: 1 }] }, token);
    assert.strictEqual(returnG.status, 201, 'إرجاع فوري ضمن نافذة إرجاع مضبوطة (7 أيام) يجب أن ينجح دون أي أثر');

    // -------- PART G: مفتاح تفعيل/تعطيل الولاء --------
    const customerLoyal = await json('POST', '/customers', { name: 'عميل اختبار الولاء' }, token);
    const itemH = await json('POST', '/inventory/items', { name: 'صنف اختبار الولاء', unit: 'قطعة', price: 100, taxable: true, isSellable: true, isStockTracked: false }, token);
    await json('PUT', '/settings/sales-policies', { returnWindowDays: 7, loyaltyEnabled: false }, token);
    const saleDisabled = await json('POST', '/pos/checkout', { cashierId, warehouseId, payMethod: 'cash', payMethodLabel: 'نقدي', items: [{ itemId: itemH.data.id, qty: 1 }], customerId: customerLoyal.data.id }, token);
    assert.strictEqual(Number(saleDisabled.data.loyalty_points_earned), 0, 'الولاء معطَّل صراحةً — يجب ألا تُكتسب أي نقاط');
    await json('PUT', '/settings/sales-policies', { returnWindowDays: 7, loyaltyEnabled: true }, token);
    const saleEnabled = await json('POST', '/pos/checkout', { cashierId, warehouseId, payMethod: 'cash', payMethodLabel: 'نقدي', items: [{ itemId: itemH.data.id, qty: 1 }], customerId: customerLoyal.data.id }, token);
    assert.ok(Number(saleEnabled.data.loyalty_points_earned) > 0, 'الولاء مُفعَّل من جديد — يجب اكتساب نقاط كالمعتاد');

    // -------- PART H: تساوي المخزون مع ميزان المراجعة (1200) --------
    const items = await json('GET', '/inventory/items', undefined, token);
    let totalStockValue = 0;
    for (const it of items.data) { for (const s of it.stock || []) totalStockValue += Number(s.qty) * Number(s.avg_cost); }
    const inv1200 = await accountBalanceByCode('1200', token);
    assert.ok(Math.abs(totalStockValue - inv1200) < 0.05, `قيمة المخزون الفعلية ${totalStockValue} يجب أن تساوي رصيد حساب 1200 (${inv1200})`);

    // -------- PART I: التقارير الخمسة المطلوبة (نفس محرك renderGenericReport العام) --------
    // فحص سريع لعدم انكسار بقية تقارير "المبيعات بحسب..." (بلا تأكيدات قيم مخصَّصة — نفس
    // الاستعلام وراء "أفضل وأسوأ المقاسات" في الواجهة، فيكفي فحص groupBy واحد إضافي هنا).
    const salesByDept = await json('GET', '/reports/apparel/sales-by?groupBy=department', undefined, token);
    assert.strictEqual(salesByDept.status, 200);
    assert.ok(salesByDept.data.some((r) => r.group_value === 'رجالي'), 'يُتوقَّع ظهور القسم "رجالي" ضمن المبيعات بحسب القسم');
    const salesBySalesperson = await json('GET', '/reports/apparel/sales-by?groupBy=salesperson', undefined, token);
    assert.strictEqual(salesBySalesperson.status, 200);
    assert.ok(salesBySalesperson.data.some((r) => r.group_value === 'بائع الاختبار'), 'يُتوقَّع ظهور بائع الاختبار ضمن المبيعات بحسب البائع');
    const sizesSmoke = await json('GET', '/reports/apparel/sales-by?groupBy=size', undefined, token);
    assert.strictEqual(sizesSmoke.status, 200, 'يجب ألا ينكسر تقرير "أفضل وأسوأ المقاسات" حتى بلا أصناف مقاسة في هذا الاختبار');

    // تقرير الإرجاع/التبادل — تمييز إرجاع عادي / إرجاع بقسيمة / تبادل، بدون أي ربط مُخمَّن.
    const exchangesReport = await json('GET', '/reports/apparel/exchanges-returns', undefined, token);
    assert.strictEqual(exchangesReport.status, 200);
    const exchangeRow = exchangesReport.data.find((r) => r.original_invoice_number === saleOld.data.number);
    assert.ok(exchangeRow, 'يُتوقَّع ظهور التبادل في التقرير');
    assert.strictEqual(exchangeRow.kind, 'تبادل');
    assert.ok(Math.abs(exchangeRow.price_difference - (138 - 92)) < 0.01, `فارق السعر في التقرير يجب أن يساوي ${138 - 92}، والفعلي ${exchangeRow.price_difference}`);
    const voucherReturnRow = exchangesReport.data.find((r) => r.original_invoice_number === saleE.data.number);
    assert.ok(voucherReturnRow, 'يُتوقَّع ظهور مردود القسيمة في التقرير');
    assert.strictEqual(voucherReturnRow.kind, 'إرجاع');
    assert.strictEqual(voucherReturnRow.refund_mode, 'قسيمة/رصيد عميل');
    const plainReturnRow = exchangesReport.data.find((r) => r.original_invoice_number === saleG.data.number);
    assert.ok(plainReturnRow, 'يُتوقَّع ظهور الإرجاع العادي (نافذة الإرجاع) في التقرير');
    assert.strictEqual(plainReturnRow.refund_mode, 'نقدي/أصلي');

    // أثر الخصم على الهامش — صف للعرض التلقائي الأكبر خصماً (جزء A) وصف للخصم اليدوي (جزء B).
    const discountImpact = await json('GET', '/reports/apparel/discount-impact', undefined, token);
    assert.strictEqual(discountImpact.status, 200);
    const promoDiscountRow = discountImpact.data.find((r) => r.discount_source === 'promotion');
    assert.ok(promoDiscountRow, 'يُتوقَّع صف لخصم العروض التلقائية');
    assert.ok(Math.abs(promoDiscountRow.discount_gross - 20) < 0.01, `خصم العرض الإجمالي المتوقع 20، والفعلي ${promoDiscountRow.discount_gross}`);
    assert.ok(Math.abs(promoDiscountRow.discount_net - (20 / 1.15)) < 0.01, `خصم العرض الصافي المتوقع ${(20 / 1.15).toFixed(2)}، والفعلي ${promoDiscountRow.discount_net}`);
    const manualDiscountRow = discountImpact.data.find((r) => r.discount_source === 'manual');
    assert.ok(manualDiscountRow, 'يُتوقَّع صف للخصم اليدوي (10% + 50% من الجزء B)');
    assert.ok(Math.abs(manualDiscountRow.discount_gross - 120) < 0.01, `خصم يدوي إجمالي متوقع 120 (20+100)، والفعلي ${manualDiscountRow.discount_gross}`);
    assert.ok(Math.abs(manualDiscountRow.discount_net - (120 / 1.15)) < 0.01, `خصم يدوي صافي متوقع ${(120 / 1.15).toFixed(2)}، والفعلي ${manualDiscountRow.discount_net}`);

    // أرصدة القسائم القائمة — القسيمة (115) بعد استخدام جزئي (expectedSettled) يجب أن تظهر
    // بالرصيد المتبقي الصحيح، لا بصفر ولا بالقيمة الكاملة.
    const vouchersOutstanding = await json('GET', '/reports/deposits/vouchers-outstanding', undefined, token);
    assert.strictEqual(vouchersOutstanding.status, 200);
    const voucherOutstandingRow = vouchersOutstanding.data.find((r) => r.voucher_code === voucherCode);
    assert.ok(voucherOutstandingRow, 'يُتوقَّع ظهور القسيمة ضمن الأرصدة القائمة بعد الاستخدام الجزئي منها');
    assert.ok(Math.abs(voucherOutstandingRow.remaining - (115 - expectedSettled)) < 0.01, `الرصيد المتبقي المتوقع ${(115 - expectedSettled).toFixed(2)}، والفعلي ${voucherOutstandingRow.remaining}`);
    assert.strictEqual(voucherOutstandingRow.expired, false);

    console.log('كل اختبارات متجر الملابس والأحذية والشماغات (المرحلة 2) نجحت.');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    cleanupDbFiles();
  }
}

run()
  .then(() => process.exit(0))
  .catch((err) => { console.error('FAILED:', err.stack || err.message); cleanupDbFiles(); process.exit(1); });
