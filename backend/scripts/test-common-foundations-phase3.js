// End-to-end proof for the "common foundations" initiative, Phase 3 (migration 037 +
// services/workOrders.js + routes/workOrders.js + BOM labor/waste% + sales-order chaining):
// BOM costing (incl. waste %), a work order's full lifecycle (approve -> advance stage ->
// partial/progressive consumption -> labor accrual -> completion, for both a stock-tracked
// good and a pure service), the sales-order -> work-order -> invoice chaining with the
// negotiated price surviving, cancellation write-off, and the usual journal-balance +
// inventory-vs-trial-balance tie-out. Same throwaway-SQLite-file harness as the other
// test-common-foundations-*.js scripts. Re-runnable any time:
// `node scripts/test-common-foundations-phase3.js`.
const path = require('path');
const os = require('os');
const fs = require('fs');
const assert = require('assert');

const tmpDbPath = path.join(os.tmpdir(), `erp-test-cf3-${Date.now()}-${process.pid}.db`);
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

    await json('PUT', '/settings/company', { vatNumber: '300000000000003', name: 'منشأة الاختبار' }, token);
    const wh = await json('POST', '/inventory/warehouses', { name: 'مستودع الاختبار' }, token);
    const { id: warehouseId } = wh.data;
    await json('POST', '/pos/cashiers', { name: 'كاشير الاختبار' }, token);

    // 1) BOM: one material component (qty 2) + one labor line (2h @ 20) + 10% estimated waste,
    //    for an output batch of 1 unit.
    const rawItem = await json('POST', '/inventory/items', { name: 'مادة خام اختبار', unit: 'قطعة', isStockTracked: true, price: 5, taxable: true }, token);
    await json('POST', `/inventory/items/${rawItem.data.id}/receive`, { warehouseId, qty: 1000, unitCost: 10, moveDate: '2026-01-10' }, token);
    const outputItem = await json('POST', '/inventory/items', { name: 'منتج تام اختبار', unit: 'قطعة', isStockTracked: true, price: 100, taxable: true }, token);
    const bom = await json('POST', '/inventory/boms', {
      outputItemId: outputItem.data.id, name: 'وصفة اختبار', outputQty: 1,
      lines: [{ componentItemId: rawItem.data.id, qty: 2 }],
      laborLines: [{ label: 'تجميع', hours: 2, rate: 20 }],
      estimatedWastePercent: 10,
    }, token);
    assert.strictEqual(bom.status, 201);
    assert.strictEqual(Number(bom.data.estimated_waste_percent), 10);

    // 2) Work order for 5 units of the output item: planned material cost = 5*2*10 = 100,
    //    planned labor cost = 5*2*20 = 200 (both scale with plannedQty/outputQty).
    const woCreate = await json('POST', '/work-orders', {
      kind: 'production', bomId: bom.data.id, outputItemId: outputItem.data.id, plannedQty: 5,
      sourceWarehouseId: warehouseId, targetWarehouseId: warehouseId, dueDate: '2026-02-01',
    }, token);
    assert.strictEqual(woCreate.status, 201);
    assert.strictEqual(Number(woCreate.data.planned_material_cost), 100, `توقع: تكلفة المواد المخططة = 5×2×10 = 100 (الفعلي: ${woCreate.data.planned_material_cost})`);
    assert.strictEqual(Number(woCreate.data.planned_labor_cost), 200, `توقع: تكلفة العمالة المخططة = 5×2×20 = 200 (الفعلي: ${woCreate.data.planned_labor_cost})`);
    const woId = woCreate.data.id;

    const approve = await json('POST', `/work-orders/${woId}/approve`, undefined, token);
    assert.strictEqual(approve.status, 200);

    const stages = await json('GET', '/work-orders/stages', undefined, token);
    const inProgressStage = stages.data.find((s) => s.code === 'in_progress');
    const advance = await json('POST', `/work-orders/${woId}/advance-stage`, { stageId: inProgressStage.id }, token);
    assert.strictEqual(advance.status, 200);
    assert.strictEqual(advance.data.status, 'in_progress');

    // 3) Partial/progressive consumption — two separate calls, each must immediately post its
    //    own balanced Dr-1250/Cr-1200 entry (not deferred to completion).
    const consume1 = await json('POST', `/work-orders/${woId}/consume`, { items: [{ itemId: rawItem.data.id, qty: 6 }], stageId: inProgressStage.id }, token);
    assert.strictEqual(consume1.status, 201);
    assert.strictEqual(consume1.data.totalCost, 60, `توقع: 6 قطع × 10 = 60 (الفعلي: ${consume1.data.totalCost})`);
    const consume2 = await json('POST', `/work-orders/${woId}/consume`, { items: [{ itemId: rawItem.data.id, qty: 4 }] }, token);
    assert.strictEqual(consume2.status, 201);
    assert.strictEqual(consume2.data.totalCost, 40, `توقع: 4 قطع × 10 = 40 (الفعلي: ${consume2.data.totalCost})`);
    let tbMid = await json('GET', '/reports/trial-balance', undefined, token);
    assert.strictEqual(tbMid.data.balanced, true, 'توقع: الميزان متوازن بعد كل استهلاك جزئي (لا ينتظر الإنهاء)');

    // 4) Labor accrual against a real employee (employees are subledger_entities, migration 032).
    const employee = await json('POST', '/employees', { name: 'عامل اختبار' }, token);
    assert.strictEqual(employee.status, 201, `توقع: إنشاء موظف اختبار ينجح (الفعلي: ${JSON.stringify(employee.data)})`);
    const employeeEntityId = employee.data.id;
    const labor = await json('POST', `/work-orders/${woId}/labor`, { employeeEntityId, stageId: inProgressStage.id, label: 'تجميع', hours: 10, rate: 20 }, token);
    assert.strictEqual(labor.status, 201, `توقع: تسجيل الأجر ينجح (الفعلي: ${JSON.stringify(labor.data)})`);
    assert.strictEqual(labor.data.amount, 200, `توقع: 10 ساعات × 20 = 200 (الفعلي: ${labor.data.amount})`);

    // 5) Completion: 4 good + 1 wasted out of 5 attempted. Total WIP = 60+40+200 = 300.
    //    wasteCost = 300 × (1/5) = 60, goodCost = 240, unit cost of the 4 good units = 60.
    const complete = await json('POST', `/work-orders/${woId}/complete`, { producedQty: 4, wasteQty: 1 }, token);
    assert.strictEqual(complete.status, 200);
    assert.strictEqual(complete.data.goodCost, 240, `توقع: التكلفة الجيدة = 300 - 60 = 240 (الفعلي: ${complete.data.goodCost})`);
    assert.strictEqual(complete.data.wasteCost, 60, `توقع: تكلفة الهالك = 300 × 1/5 = 60 (الفعلي: ${complete.data.wasteCost})`);
    assert.strictEqual(complete.data.workOrder.status, 'completed');
    const itemsAfter = await json('GET', '/inventory/items', undefined, token);
    const outputAfter = itemsAfter.data.find((i) => i.id === outputItem.data.id);
    assert.strictEqual(outputAfter.totalQty, 4, `توقع: دخل 4 وحدات جيدة للمخزون (الفعلي: ${outputAfter.totalQty})`);

    // 6) Service work order (no stock-tracked output) — whole WIP balance expenses to COGS (5000).
    const serviceItem = await json('POST', '/inventory/items', { name: 'خدمة اختبار', unit: 'خدمة', nature: 'service', price: 50, taxable: true }, token);
    const serviceWo = await json('POST', '/work-orders', { kind: 'service_ticket', outputItemId: serviceItem.data.id, plannedQty: 1, sourceWarehouseId: warehouseId }, token);
    await json('POST', `/work-orders/${serviceWo.data.id}/approve`, undefined, token);
    const serviceLabor = await json('POST', `/work-orders/${serviceWo.data.id}/labor`, { employeeEntityId, label: 'عمل يدوي', hours: 1, rate: 50 }, token);
    assert.strictEqual(serviceLabor.status, 201);
    const serviceComplete = await json('POST', `/work-orders/${serviceWo.data.id}/complete`, { producedQty: 1, wasteQty: 0 }, token);
    assert.strictEqual(serviceComplete.status, 200);
    assert.strictEqual(serviceComplete.data.goodCost, 50, 'توقع: كامل رصيد الأعمال تحت التشغيل يصبح تكلفة خدمة لعدم وجود صنف مخزَّن');

    // 7) Sales-order -> work-order -> invoice chaining, with the order's own negotiated price
    //    surviving into the invoice exactly like the existing (non-production) chaining test.
    const customer = await json('POST', '/customers', { name: 'عميل سلسلة أوامر العمل' }, token);
    const salesOrder = await json('POST', '/sales-orders', {
      customerEntityId: customer.data.id, orderDate: '2026-01-15', warehouseId,
      lines: [{ itemId: outputItem.data.id, qty: 3, unitPrice: 90, taxStatus: 'subject' }],
    }, token);
    assert.strictEqual(salesOrder.status, 201);
    const approveSo = await json('POST', `/sales-orders/${salesOrder.data.id}/approve`, undefined, token);
    assert.strictEqual(approveSo.status, 200);
    const woFromOrder = await json('POST', `/sales-orders/${salesOrder.data.id}/create-work-orders`, {}, token);
    assert.strictEqual(woFromOrder.status, 201);
    assert.strictEqual(woFromOrder.data.length, 1, 'توقع: أمر عمل واحد لأن للصنف وصفة BOM نشطة');
    const chainedWoId = woFromOrder.data[0].id;
    await json('POST', `/work-orders/${chainedWoId}/approve`, undefined, token);
    await json('POST', `/work-orders/${chainedWoId}/consume`, { items: [{ itemId: rawItem.data.id, qty: 6 }] }, token);
    const chainedComplete = await json('POST', `/work-orders/${chainedWoId}/complete`, { producedQty: 3, wasteQty: 0 }, token);
    assert.strictEqual(chainedComplete.status, 200);
    const cashiersForInvoice = await json('GET', '/sales-invoices/cashiers', undefined, token);
    const invoiceFromOrder = await json('POST', `/sales-invoices/from-order/${salesOrder.data.id}`, { cashierId: cashiersForInvoice.data[0].id, payMethod: 'credit_customer' }, token);
    assert.strictEqual(invoiceFromOrder.status, 201, `توقع: الفوترة تنجح بعد إنجاز أمر العمل (الفعلي: ${JSON.stringify(invoiceFromOrder.data)})`);
    // computeLine treats unitPrice as tax-exclusive (adds 15% on top), while the invoice's
    // effective price is the tax-inclusive line_total/qty — same convention test-sales-cycle.js
    // already established for the (non-production) order->invoice chain: 90 × 1.15 = 103.5.
    assert.strictEqual(invoiceFromOrder.data.lines[0].price, 103.5, `توقع: السعر المتفق عليه في أمر البيع (90 + ضريبة) ينتقل للفاتورة دون إعادة حسابه (الفعلي: ${invoiceFromOrder.data.lines[0].price})`);

    // 8) Cancellation write-off: a work order with WIP already incurred, cancelled before
    //    completion, must expense the stranded WIP balance rather than leave it floating.
    const cancelWo = await json('POST', '/work-orders', { kind: 'production', outputItemId: outputItem.data.id, plannedQty: 1, sourceWarehouseId: warehouseId, targetWarehouseId: warehouseId }, token);
    await json('POST', `/work-orders/${cancelWo.data.id}/approve`, undefined, token);
    await json('POST', `/work-orders/${cancelWo.data.id}/consume`, { items: [{ itemId: rawItem.data.id, qty: 2 }] }, token);
    const cancelResult = await json('POST', `/work-orders/${cancelWo.data.id}/cancel`, undefined, token);
    assert.strictEqual(cancelResult.status, 200);
    assert.strictEqual(cancelResult.data.status, 'cancelled');

    // 9) Tracking board: the in-progress/approved work orders must group by stage correctly.
    const board = await json('GET', '/work-orders/board', undefined, token);
    assert.strictEqual(board.status, 200);
    assert.ok(Array.isArray(board.data) && board.data.length > 0, 'توقع: لوحة المتابعة تُرجع مراحل');

    // 10) Final journal balance + inventory-vs-trial-balance tie-out after everything above.
    const tb = await json('GET', '/reports/trial-balance', undefined, token);
    assert.strictEqual(tb.data.balanced, true, 'توقع: ميزان المراجعة متوازن بعد كل عمليات هذه المرحلة');
    const invAccountRow = tb.data.rows.find((r) => r.code === '1200');
    const invAccountNet = invAccountRow.debit - invAccountRow.credit;
    const valuation = await json('GET', '/reports/inventory/stock-valuation', undefined, token);
    assert.ok(Math.abs(valuation.data.totalValue - invAccountNet) < 0.5, `توقع: قيمة المخزون في التقرير (${valuation.data.totalValue}) تطابق رصيد حساب المخزون 1200 (${invAccountNet})`);
    const wipAccountRow = tb.data.rows.find((r) => r.code === '1250');
    const wipNet = wipAccountRow ? wipAccountRow.debit - wipAccountRow.credit : 0;
    assert.ok(Math.abs(wipNet) < 0.5, `توقع: رصيد حساب الأعمال تحت التشغيل يعود للصفر بعد إنهاء/إلغاء كل الأوامر المفتوحة (الفعلي: ${wipNet})`);

    console.log('✓ 1/10 — تكلفة الوصفة (BOM) المخططة بما فيها العمالة ونسبة الهالك المقدَّرة');
    console.log('✓ 2/10 — دورة أمر العمل: اعتماد ← تقدّم مرحلة');
    console.log('✓ 3/10 — استهلاك مكوّنات جزئي/تدريجي، كل استدعاء بقيد متوازن فورياً (لا ينتظر الإنهاء)');
    console.log('✓ 4/10 — استحقاق أجر عامل حقيقي بقيد متوازن');
    console.log('✓ 5/10 — إنهاء أمر العمل: تقسيم التكلفة بين الجيد والهالك ودخول المنتج التام للمخزون');
    console.log('✓ 6/10 — أمر عمل خدمي (بلا صنف مخزَّن): كامل التكلفة تصبح تكلفة خدمة');
    console.log('✓ 7/10 — السلسلة: عرض/أمر بيع ← أمر عمل ← فاتورة، مع بقاء السعر المتفق عليه');
    console.log('✓ 8/10 — إلغاء أمر عمل فيه تكلفة مستهلكة: إعدام صحيح لرصيد الأعمال تحت التشغيل');
    console.log('✓ 9/10 — لوحة متابعة أوامر العمل بحسب المرحلة');
    console.log('✓ 10/10 — ميزان المراجعة متوازن، وتطابق المخزون وصفر رصيد الأعمال تحت التشغيل');
    console.log('\nكل اختبارات المرحلة الثالثة من "البنية التحتية المشتركة" نجحت.');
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
