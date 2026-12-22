// End-to-end proof for the fabric/tailoring store ("أقمشة وتفصيل"), Phase 1 (fabric inventory
// + POS) — migration 039 + the purchase-invoice batch-receiving path (services/units.js's
// receiveBatch reused, not duplicated) + posCheckout.js's dye-lot-mismatch warning and
// price_list_id capture. Almost everything this phase needed already existed from the
// common-foundations initiative (units/conversion, item_batches/roll tracking, custom fields,
// price lists) — this test proves the few genuinely new integration pieces, plus the usual
// inventory-vs-trial-balance tie-out. Same throwaway-SQLite-file harness as the other
// test-*.js scripts. Re-runnable any time: `node scripts/test-fabric-tailoring-phase1.js`.
const path = require('path');
const os = require('os');
const fs = require('fs');
const assert = require('assert');

const tmpDbPath = path.join(os.tmpdir(), `erp-test-fab1-${Date.now()}-${process.pid}.db`);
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

    await json('PUT', '/settings/company', { vatNumber: '300000000000003', name: 'منشأة أقمشة الاختبار', businessType: 'fabric_tailoring' }, token);
    const wh = await json('POST', '/inventory/warehouses', { name: 'مستودع القماش' }, token);
    const { id: warehouseId } = wh.data;
    const cashier = await json('POST', '/pos/cashiers', { name: 'كاشير الاختبار' }, token);
    const { id: cashierId } = cashier.data;

    const units = await json('GET', '/units', undefined, token);
    const mUnit = units.data.find((u) => u.code === 'm');
    const cmUnit = units.data.find((u) => u.code === 'cm');
    assert.ok(mUnit && cmUnit, 'توقع: وحدتا المتر والسم موجودتان مسبقاً (migration 035)');

    // 1) Fabric item: stock unit متر, opted into the generic batch/roll mechanism, with the
    // existing fabric_color custom field (seeded in migration 035) set.
    const item = await json('POST', '/inventory/items', {
      name: 'قماش قطن أحمر', unit: 'متر', isStockTracked: true, price: 20, taxable: true,
      stockUnitId: mUnit.id, usesBatches: true, customFieldValues: { fabric_color: 'أحمر' },
    }, token);
    assert.strictEqual(item.status, 201);
    const itemId = item.data.id;

    // 2) Purchase invoice receiving a line in CM (entered unit) into a NEW roll — proves the
    // cm->m conversion (itemFactorToStock, existing) AND the new batch-receiving integration:
    // 500 cm entered -> 5 m stock qty, unit cost scaled accordingly.
    const supplier = await json('POST', '/suppliers', { name: 'مورد أقمشة اختبار' }, token);
    const po = await json('POST', '/purchase-invoices', {
      supplierEntityId: supplier.data.id, invoiceDate: '2026-01-10', warehouseId,
      lines: [{ itemId, qty: 500, unitId: cmUnit.id, unitCost: 1, taxStatus: 'subject', batchNo: 'ROLL-001', lotNumber: 'DYE-A' }],
    }, token);
    assert.strictEqual(po.status, 201);
    const invoiceId = po.data.id;
    const postResult = await json('POST', `/purchase-invoices/${invoiceId}/post`, undefined, token);
    assert.strictEqual(postResult.status, 200);

    const batchesAfterPost = await json('GET', `/units/batches/${itemId}/${warehouseId}`, undefined, token);
    const roll1 = batchesAfterPost.data.find((b) => b.batch_no === 'ROLL-001');
    assert.ok(roll1, 'توقع: إنشاء رول ROLL-001 عند ترحيل فاتورة المشتريات');
    assert.strictEqual(Number(roll1.original_qty), 5, 'توقع: 500 سم المُدخلة = 5 أمتار في وحدة التخزين');
    assert.strictEqual(Number(roll1.remaining_qty), 5);
    assert.strictEqual(roll1.lot_number, 'DYE-A');

    let tbAfterPost = await json('GET', '/reports/trial-balance', undefined, token);
    assert.strictEqual(tbAfterPost.data.balanced, true, 'توقع: ميزان المراجعة متوازن بعد استلام الرول عبر فاتورة المشتريات (قيد موحّد واحد، لا قيد موازنة افتتاحي منفصل)');

    // 3) A second roll, different dye lot, same item/color.
    const po2 = await json('POST', '/purchase-invoices', {
      supplierEntityId: supplier.data.id, invoiceDate: '2026-01-10', warehouseId,
      lines: [{ itemId, qty: 3, unitId: mUnit.id, unitCost: 20, taxStatus: 'subject', batchNo: 'ROLL-002', lotNumber: 'DYE-B' }],
    }, token);
    await json('POST', `/purchase-invoices/${po2.data.id}/post`, undefined, token);
    const batchesAfter2 = await json('GET', `/units/batches/${itemId}/${warehouseId}`, undefined, token);
    const roll2 = batchesAfter2.data.find((b) => b.batch_no === 'ROLL-002');
    assert.ok(roll2);

    // 4) POS sale explicitly drawing from BOTH rolls (different lot_number) in one checkout ->
    // dye-lot mismatch warning (non-blocking), and each roll's remaining_qty is deducted
    // correctly (roll-length deduction).
    const sale = await json('POST', '/pos/checkout', {
      cashierId, warehouseId, payMethod: 'نقدي', payMethodLabel: 'نقدي',
      items: [
        { itemId, qty: 2, unitId: mUnit.id, batchId: roll1.id },
        { itemId, qty: 1, unitId: mUnit.id, batchId: roll2.id },
      ],
    }, token);
    assert.strictEqual(sale.status, 201);
    assert.strictEqual(sale.data.dyeLotWarnings?.length, 1, 'توقع: تنبيه دفعة صبغ واحد لاختلاف DYE-A عن DYE-B لنفس الصنف');
    assert.ok(sale.data.dyeLotWarnings[0].lots.includes('DYE-A') && sale.data.dyeLotWarnings[0].lots.includes('DYE-B'));

    const batchesAfterSale = await json('GET', `/units/batches/${itemId}/${warehouseId}`, undefined, token);
    assert.strictEqual(Number(batchesAfterSale.data.find((b) => b.batch_no === 'ROLL-001').remaining_qty), 3, 'توقع: 5-2=3 أمتار متبقية في ROLL-001');
    assert.strictEqual(Number(batchesAfterSale.data.find((b) => b.batch_no === 'ROLL-002').remaining_qty), 2, 'توقع: 3-1=2 أمتار متبقية في ROLL-002');

    let tbAfterSale = await json('GET', '/reports/trial-balance', undefined, token);
    assert.strictEqual(tbAfterSale.data.balanced, true);

    // 5) price_list_id capture: set up a wholesale price list + a qty-break price for this
    // item, assign it as the customer's default list, and confirm the resolved invoice line
    // records which list won — feeding the new wholesale-vs-retail report.
    const priceLists = await json('GET', '/price-lists', undefined, token);
    const wholesaleList = priceLists.data.find((p) => p.kind === 'wholesale');
    assert.ok(wholesaleList, 'توقع: قائمة سعر الجملة موجودة مسبقاً (migration 035)');
    await json('POST', '/price-lists/bulk-update', { priceListId: wholesaleList.id, itemIds: [itemId], mode: 'set', value: 15 }, token);
    const customer = await json('POST', '/customers', { name: 'عميل جملة اختبار' }, token);
    await json('PUT', `/customers/${customer.data.id}`, { defaultPriceListId: wholesaleList.id }, token);

    // No unitId on this line: the price-list row set above has no unit_id of its own (NULL =
    // unit-agnostic retail/wholesale pricing), so resolvePrice's own unit-match requires the
    // line's unitId to also be null to qualify — passing mUnit.id here (even though it's the
    // item's own stock unit) would NOT match and fall back to the catalog price instead.
    const wholesaleSale = await json('POST', '/pos/checkout', {
      cashierId, warehouseId, payMethod: 'نقدي', payMethodLabel: 'نقدي', customerId: customer.data.id,
      items: [{ itemId, qty: 1 }],
    }, token);
    assert.strictEqual(wholesaleSale.status, 201);
    assert.strictEqual(wholesaleSale.data.lines[0].price, 15, 'توقع: سعر الجملة 15 طُبِّق تلقائياً للعميل صاحب قائمة الأسعار الافتراضية');

    const wsReport = await json('GET', '/reports/sales/wholesale-vs-retail', undefined, token);
    assert.strictEqual(wsReport.status, 200);
    const wholesaleRow = wsReport.data.find((r) => r.kind === 'wholesale');
    assert.ok(wholesaleRow && wholesaleRow.revenue >= 15, 'توقع: تقرير الجملة/التجزئة يُظهر سطر الجملة بعد البيع بسعر قائمة الجملة');

    let tbAfterWholesale = await json('GET', '/reports/trial-balance', undefined, token);
    assert.strictEqual(tbAfterWholesale.data.balanced, true);

    // 6) fabric-balance-by-color report sanity check.
    const fabricBalance = await json('GET', '/reports/inventory/fabric-balance', undefined, token);
    assert.strictEqual(fabricBalance.status, 200);
    const redAgg = fabricBalance.data.byColor.find((c) => c.color === 'أحمر');
    assert.ok(redAgg && redAgg.roll_count === 2, 'توقع: رولان تحت اللون "أحمر" (ROLL-001 و ROLL-002)');

    // 7) A THIRD, never-sold roll, then cancel ITS purchase invoice — must deplete that exact
    // roll via deductFromBatch (not a generic aggregate issue that would leave a stale batch
    // row behind). ROLL-001/ROLL-002 are deliberately not used here: both already have part
    // of their length sold off above, and deductFromBatch correctly REFUSES to deduct more
    // than a batch's current remaining_qty — cancelling a receipt for stock already resold
    // elsewhere is rightly blocked, not this feature's concern to test around.
    // unitCost deliberately matches the item's prevailing moving-average cost at this point
    // (70/م — see the receipts above) rather than testing a cancellation that ALSO shifts the
    // average: cancelling a purchase invoice always reverses via the ORIGINAL journal entry
    // while re-issuing the stock at whatever the CURRENT moving average is when the reversal
    // runs (true for the plain, pre-existing non-batch cancellation path too, not something
    // this phase changed) — the two only stay exactly reconciled when the cancelled receipt's
    // own cost didn't move the average, which is what this keeps true for a clean assertion.
    const po3 = await json('POST', '/purchase-invoices', {
      supplierEntityId: supplier.data.id, invoiceDate: '2026-01-10', warehouseId,
      lines: [{ itemId, qty: 2, unitId: mUnit.id, unitCost: 70, taxStatus: 'subject', batchNo: 'ROLL-003', lotNumber: 'DYE-C' }],
    }, token);
    const invoice3Id = po3.data.id;
    await json('POST', `/purchase-invoices/${invoice3Id}/post`, undefined, token);
    const batchesBeforeCancel = await json('GET', `/units/batches/${itemId}/${warehouseId}`, undefined, token);
    const roll3 = batchesBeforeCancel.data.find((b) => b.batch_no === 'ROLL-003');
    assert.ok(roll3, 'توقع: إنشاء ROLL-003');

    const cancelResult = await json('POST', `/purchase-invoices/${invoice3Id}/cancel`, undefined, token);
    assert.strictEqual(cancelResult.status, 200);
    const batchesAfterCancel = await json('GET', `/units/batches/${itemId}/${warehouseId}`, undefined, token);
    const roll3AfterCancel = batchesAfterCancel.data.find((b) => b.id === roll3.id);
    assert.ok(!roll3AfterCancel, 'توقع: ROLL-003 لم يعد "في المخزون" (استُنفِد بالكامل عبر إلغاء الفاتورة)');

    let tbAfterCancel = await json('GET', '/reports/trial-balance', undefined, token);
    assert.strictEqual(tbAfterCancel.data.balanced, true, 'توقع: ميزان المراجعة متوازن بعد إلغاء فاتورة المشتريات');

    // Final tie-out: inventory value vs account 1200.
    const invAccountRow = tbAfterCancel.data.rows.find((r) => r.code === '1200');
    const invAccountNet = Number(invAccountRow.debit) - Number(invAccountRow.credit);
    const valuation = await json('GET', '/reports/inventory/stock-valuation', undefined, token);
    assert.ok(Math.abs(valuation.data.totalValue - invAccountNet) < 0.5, `توقع: قيمة المخزون (${valuation.data.totalValue}) تطابق رصيد حساب 1200 (${invAccountNet})`);

    console.log("كل اختبارات المرحلة الأولى من متجر الأقمشة والتفصيل نجحت.");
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
