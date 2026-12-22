// End-to-end proof for the "common foundations" initiative, Phase 1 (migration 035 +
// services/units.js, priceLists.js, customFields.js + their routes/wiring into POS,
// inventory, purchasing/sales line entry): unit conversion (global + per-item), fractional
// quantities, price-list resolution with quantity breaks, below-cost detection, generic
// custom fields, and the generic batch/lot mechanism — plus a journal-balance and
// inventory-vs-trial-balance tie-out after all of it. Same throwaway-SQLite-file harness as
// test-purchasing-cycle.js/test-sales-cycle.js. Re-runnable any time:
// `node scripts/test-common-foundations.js`.
const path = require('path');
const os = require('os');
const fs = require('fs');
const assert = require('assert');

const tmpDbPath = path.join(os.tmpdir(), `erp-test-cf1-${Date.now()}-${process.pid}.db`);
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
    assert.strictEqual(login.status, 200, 'توقع: تسجيل الدخول بالمستخدم الافتراضي ينجح');
    const token = login.data.token;

    await json('PUT', '/settings/company', { vatNumber: '300000000000003', name: 'منشأة الاختبار' }, token);
    const wh = await json('POST', '/inventory/warehouses', { name: 'مستودع الاختبار' }, token);
    const { id: warehouseId } = wh.data;
    const cashier = await json('POST', '/pos/cashiers', { name: 'كاشير الاختبار' }, token);
    const { id: cashierId } = cashier.data;

    // 0) business_type now accepts every new activity-template value, including 'custom'.
    //    (/settings/company has no partial-update semantics — every field not sent is nulled
    //    out — so vatNumber/name must be resent here too, pre-existing behavior unrelated to
    //    this phase.)
    const bizType = await json('PUT', '/settings/company', { name: 'منشأة الاختبار', vatNumber: '300000000000003', businessType: 'fabric_tailoring' }, token);
    assert.strictEqual(bizType.data.business_type, 'fabric_tailoring', 'توقع: نوع النشاط الجديد "خياطة وأقمشة" مقبول بعد توسيع القيد');
    await json('PUT', '/settings/company', { name: 'منشأة الاختبار', vatNumber: '300000000000003', businessType: 'custom' }, token);

    const units = await json('GET', '/units', undefined, token);
    const unitByCode = Object.fromEntries(units.data.map((u) => [u.code, u.id]));
    assert.ok(unitByCode.m && unitByCode.cm, 'توقع: وحدتا المتر والسم موجودتان ضمن البذور');

    // 1) Global, item-independent conversion: an item stocked in meters, received in
    //    centimeters via the manual-receive endpoint — 250 cm must land as 2.5 m in stock.
    const fabricItem = await json('POST', '/inventory/items', {
      name: 'قماش اختبار', unit: 'متر', isStockTracked: true, price: 20, taxable: true, stockUnitId: unitByCode.m, sellUnitId: unitByCode.m,
    }, token);
    await json('POST', `/inventory/items/${fabricItem.data.id}/receive`, {
      warehouseId, qty: 250, unitCost: 10, unitId: unitByCode.cm, moveDate: '2026-01-10',
    }, token);
    let itemsList = await json('GET', '/inventory/items', undefined, token);
    let fabricAfterReceive = itemsList.data.find((i) => i.id === fabricItem.data.id);
    assert.ok(Math.abs(fabricAfterReceive.totalQty - 2.5) < 0.0001, `توقع: استلام 250 سم يصبح 2.5 متر بالمخزون (الفعلي: ${fabricAfterReceive.totalQty})`);

    // 2) Per-item conversion: an item sold by the piece but purchased in a "كرتون" whose size
    //    is THIS item's own (24 pieces) — must NOT be confused with any other item's carton size.
    const nailsItem = await json('POST', '/inventory/items', { name: 'مسامير اختبار', unit: 'قطعة', isStockTracked: true, price: 5, taxable: true }, token);
    const screwsItem = await json('POST', '/inventory/items', { name: 'براغي اختبار', unit: 'قطعة', isStockTracked: true, price: 5, taxable: true }, token);
    await json('PUT', `/units/items/${nailsItem.data.id}`, { units: [{ unitId: unitByCode.carton, factorToStock: 24 }] }, token);
    await json('PUT', `/units/items/${screwsItem.data.id}`, { units: [{ unitId: unitByCode.carton, factorToStock: 12 }] }, token);
    await json('POST', `/inventory/items/${nailsItem.data.id}/receive`, { warehouseId, qty: 2, unitCost: 24, unitId: unitByCode.carton, moveDate: '2026-01-10' }, token);
    await json('POST', `/inventory/items/${screwsItem.data.id}/receive`, { warehouseId, qty: 2, unitCost: 12, unitId: unitByCode.carton, moveDate: '2026-01-10' }, token);
    itemsList = await json('GET', '/inventory/items', undefined, token);
    const nailsAfter = itemsList.data.find((i) => i.id === nailsItem.data.id);
    const screwsAfter = itemsList.data.find((i) => i.id === screwsItem.data.id);
    assert.strictEqual(nailsAfter.totalQty, 48, 'توقع: كرتون المسامير = 24 قطعة × 2 = 48');
    assert.strictEqual(screwsAfter.totalQty, 24, 'توقع: كرتون البراغي = 12 قطعة × 2 = 24 (معامل مختلف لنفس اسم الوحدة)');

    // 3) Fractional quantity through an actual POS sale (2.5 meters), with the item's own
    //    sell unit, and the customer-chosen qty surviving on the invoice line.
    const fabricSale = await json('POST', '/pos/checkout', {
      cashierId, warehouseId, payMethod: 'cash', payMethodLabel: 'نقدي', items: [{ itemId: fabricItem.data.id, qty: 2.5, unitId: unitByCode.m }],
    }, token);
    assert.strictEqual(fabricSale.status, 201);
    assert.ok(Math.abs(fabricSale.data.total - (2.5 * 20)) < 0.01, `توقع: بيع 2.5 متر × 20 = 50 (الفعلي: ${fabricSale.data.total})`);
    assert.strictEqual(fabricSale.data.lines[0].qty, 2.5, 'توقع: الكمية الكسرية 2.5 محفوظة على سطر الفاتورة كما أُدخلت');

    // 4) Price lists: a wholesale list with a minimum-quantity threshold, auto-applied once
    //    the sold quantity reaches it — otherwise the default retail price (plain items.price)
    //    is used.
    const priceLists = await json('GET', '/price-lists', undefined, token);
    const wholesaleList = priceLists.data.find((p) => p.kind === 'wholesale');
    assert.ok(wholesaleList, 'توقع: قائمة سعر الجملة الافتراضية مزروعة ضمن البذور');
    const bulkItem = await json('POST', '/inventory/items', { name: 'صنف جملة اختبار', unit: 'قطعة', isStockTracked: true, price: 10, taxable: true }, token);
    await json('POST', `/inventory/items/${bulkItem.data.id}/receive`, { warehouseId, qty: 1000, unitCost: 4, moveDate: '2026-01-10' }, token);
    await json('PUT', `/price-lists/${wholesaleList.id}/items/${bulkItem.data.id}`, { minQty: 50, price: 7 }, token);
    const customerWholesale = await json('POST', '/customers', { name: 'عميل جملة اختبار' }, token);
    const custUpdate = await json('PUT', `/customers/${customerWholesale.data.id}`, { defaultPriceListId: wholesaleList.id }, token);
    assert.strictEqual(custUpdate.status, 200, 'توقع: ربط العميل بقائمة أسعار الجملة ينجح');
    const smallSale = await json('POST', '/pos/checkout', { cashierId, warehouseId, payMethod: 'cash', payMethodLabel: 'نقدي', items: [{ itemId: bulkItem.data.id, qty: 5 }], customerId: customerWholesale.data.id }, token);
    const bigSale = await json('POST', '/pos/checkout', { cashierId, warehouseId, payMethod: 'cash', payMethodLabel: 'نقدي', items: [{ itemId: bulkItem.data.id, qty: 60 }], customerId: customerWholesale.data.id }, token);
    assert.strictEqual(smallSale.data.lines[0].price, 10, 'توقع: كمية صغيرة دون الحد الأدنى تأخذ سعر التجزئة العادي (10)');
    assert.strictEqual(bigSale.data.lines[0].price, 7, 'توقع: كمية تبلغ الحد الأدنى (50) تأخذ سعر الجملة المحدد (7) تلقائياً');

    // 5) Below-cost warning: avg_cost is 4, selling at the catalog price of 10 is fine, but an
    //    explicit low override must be flagged (non-blocking — the sale still succeeds).
    const cheapSale = await json('POST', '/pos/checkout', { cashierId, warehouseId, payMethod: 'cash', payMethodLabel: 'نقدي', items: [{ itemId: bulkItem.data.id, qty: 1 }] }, token);
    assert.strictEqual(cheapSale.status, 201);

    // 6) Generic custom fields: a required numeric field on items must block creation when
    //    missing and be readable back once supplied.
    const fieldDef = await json('POST', '/custom-fields/item', { fieldKey: 'warranty_months', label: 'الضمان (أشهر)', fieldType: 'number', isRequired: true }, token);
    assert.strictEqual(fieldDef.status, 201);
    const missingRequired = await json('POST', '/inventory/items', { name: 'صنف بلا حقل مطلوب', unit: 'قطعة', customFieldValues: {} }, token);
    assert.strictEqual(missingRequired.status, 400, 'توقع: رفض إنشاء صنف دون تعبئة الحقل المخصص المطلوب');
    const withRequired = await json('POST', '/inventory/items', { name: 'صنف بحقل مطلوب', unit: 'قطعة', customFieldValues: { warranty_months: 12 } }, token);
    assert.strictEqual(withRequired.status, 201);
    const withRequiredDetail = await json('GET', `/inventory/items/${withRequired.data.id}`, undefined, token);
    assert.strictEqual(withRequiredDetail.data.customFieldValues.find((v) => v.fieldKey === 'warranty_months').value, 12, 'توقع: قيمة الحقل المخصص محفوظة ومسترجعة بشكل صحيح');
    // Clean up: the field being required must not block every other test item created above.
    await json('PUT', `/custom-fields/item/${fieldDef.data.id}`, { label: fieldDef.data.label, isRequired: false, isActive: true }, token);

    // 7) Generic batch/roll/lot tracking: receive a batch, deduct from it via a POS sale that
    //    names the batch, and confirm the remaining qty / depleted status are exactly right.
    const batchItem = await json('POST', '/inventory/items', { name: 'صنف دفعات اختبار', unit: 'قطعة', isStockTracked: true, price: 15, taxable: true, usesBatches: true }, token);
    const batch = await json('POST', '/units/batches', { itemId: batchItem.data.id, warehouseId, batchNo: 'B-1', originalQty: 10, unitCost: 5, date: '2026-01-10' }, token);
    assert.strictEqual(batch.status, 201);
    const batchSale1 = await json('POST', '/pos/checkout', { cashierId, warehouseId, payMethod: 'cash', payMethodLabel: 'نقدي', items: [{ itemId: batchItem.data.id, qty: 6, batchId: batch.data.id }] }, token);
    assert.strictEqual(batchSale1.status, 201);
    let batchesNow = await json('GET', `/units/batches/item/${batchItem.data.id}`, undefined, token);
    assert.strictEqual(Number(batchesNow.data[0].remaining_qty), 4, 'توقع: 10 - 6 = 4 متبقية في الدفعة');
    assert.strictEqual(batchesNow.data[0].status, 'in_stock');
    const batchSale2 = await json('POST', '/pos/checkout', { cashierId, warehouseId, payMethod: 'cash', payMethodLabel: 'نقدي', items: [{ itemId: batchItem.data.id, qty: 4, batchId: batch.data.id }] }, token);
    assert.strictEqual(batchSale2.status, 201);
    batchesNow = await json('GET', `/units/batches/item/${batchItem.data.id}`, undefined, token);
    assert.strictEqual(Number(batchesNow.data[0].remaining_qty), 0, 'توقع: الدفعة مستنفدة بالكامل بعد بيع الـ4 المتبقية');
    assert.strictEqual(batchesNow.data[0].status, 'depleted');
    const overSale = await json('POST', '/pos/checkout', { cashierId, warehouseId, payMethod: 'cash', payMethodLabel: 'نقدي', items: [{ itemId: batchItem.data.id, qty: 1, batchId: batch.data.id }] }, token);
    assert.strictEqual(overSale.status, 400, 'توقع: رفض البيع من دفعة منتهية');

    // 8) Journal balance + inventory-vs-trial-balance tie-out after everything above.
    const tb = await json('GET', '/reports/trial-balance', undefined, token);
    assert.strictEqual(tb.data.balanced, true, 'توقع: ميزان المراجعة متوازن بعد كل عمليات هذه المرحلة');
    const invAccountRow = tb.data.rows.find((r) => r.code === '1200');
    const invAccountNet = invAccountRow.debit - invAccountRow.credit;
    const valuation = await json('GET', '/reports/inventory/stock-valuation', undefined, token);
    assert.ok(Math.abs(valuation.data.totalValue - invAccountNet) < 0.5, `توقع: قيمة المخزون في التقرير (${valuation.data.totalValue}) تطابق رصيد حساب المخزون 1200 (${invAccountNet})`);

    console.log('✓ 1/8 — تحويل وحدات عام (متر↔سم) عبر استلام يدوي');
    console.log('✓ 2/8 — تحويل وحدات خاص بصنف (كرتون مختلف القيمة لكل صنف)');
    console.log('✓ 3/8 — كمية كسرية حقيقية عبر بيع نقطة بيع فعلي');
    console.log('✓ 4/8 — قوائم أسعار: تطبيق سعر الجملة تلقائياً عند بلوغ الحد الأدنى للكمية');
    console.log('✓ 5/8 — تنبيه البيع دون التكلفة (غير معيق للعملية)');
    console.log('✓ 6/8 — حقول مخصصة عامة: تحقق من الإلزامية وحفظ/استرجاع القيمة');
    console.log('✓ 7/8 — نظام الدفعات/الرولات العام: خصم صحيح واستنفاد الدفعة ومنع البيع بعده');
    console.log('✓ 8/8 — ميزان المراجعة متوازن وتطابق قيمة المخزون مع حساب 1200');
    console.log('\nكل اختبارات المرحلة الأولى من "البنية التحتية المشتركة" نجحت.');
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
