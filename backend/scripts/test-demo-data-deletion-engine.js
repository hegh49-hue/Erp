// طلب F — يثبت فقط صحة محرك حذف البيانات التجريبية (services/demoData/deletionPlan.js +
// demoDataService.js) ضد الرسم البياني الحقيقي لقيود المفاتيح الأجنبية، بمعزل عن صحة أي مولّد
// بيانات تجريبية لاحق (الذي سيُختبَر بتغطيته الخاصة لكل قالب). يُنشئ وثائق حقيقية عبر نفس
// واجهات الـAPI المستخدَمة في بقية هذه الجلسة (لا إدخال SQL يدوي لصفوف وهمية قد تخالف قيوداً لم
// أتوقعها)، ثم يُعلِّمها is_demo=true مباشرة عبر pool (لا توجد بعد نقطة API لذلك — هذا عمل
// المولّد لاحقاً)، ثم يستدعي deleteDemoData ويتحقق أن: (1) لا خطأ قيد مفتاح أجنبي، (2) كل صف
// مُعلَّم يختفي، (3) بيانات حقيقية منفصلة أُنشئت بعد التعليم تبقى سليمة تماماً.
// يغطي عمداً أصعب حالات الترتيب التي استُنتجت من الرسم البياني: السلسلة الكاملة للمشتريات
// (طلب تسعير->عرض مورّد->أمر شراء->فاتورة->مردود، كلها RESTRICT متبادل)، الفاتورة التي تشير
// لنفسها (تبادل)، القسيمة (deposit_payments/deposit_settlements تشير لفاتورة RESTRICT)،
// والحجز (reservation_payments/reservation_deliveries تشير لفاتورة RESTRICT). الأبسط هيكلياً
// (أوامر الإنتاج/الفروع/التغليف/أوامر العمل/المواعيد...) ستُغطَّى عملياً عبر اختبار كل مولّد
// قالب على حدة لاحقاً.
const path = require('path');
const os = require('os');
const fs = require('fs');
const assert = require('assert');

const tmpDbPath = path.join(os.tmpdir(), `erp-test-demodata-engine-${Date.now()}-${process.pid}.db`);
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

  try {
    const { pool } = require('../src/db/pool');
    const { DEFAULT_USERNAME, DEFAULT_PASSWORD } = require('../src/config/defaultAdmin');
    const login = await json('POST', '/auth/login', { username: DEFAULT_USERNAME, password: DEFAULT_PASSWORD });
    assert.strictEqual(login.status, 200);
    const token = login.data.token;
    const adminUserId = login.data.user.id;

    await json('PUT', '/settings/company', { name: 'منشأة اختبار محرك الحذف', vatNumber: '300000000000004', businessType: 'retail' }, token);

    // لقطة "قبل" لأي جدول تملؤه الخدمات الحالية تلقائياً كأثر جانبي (قيود محاسبية، حركات
    // مخزون، دفعات) بلا أي نقطة API مباشرة لوسمه — الفرق بعد إنشاء كل الوثائق التجريبية هو ما
    // يُعلَّم is_demo=true أدناه؛ ما يُنشَأ لاحقاً للبيانات "الحقيقية" يبقى خارج هذا الفرق فلا
    // يُعلَّم بالخطأ.
    const snapshotIds = async (table) => new Set((await pool.query(`SELECT id FROM ${table}`)).rows.map((r) => r.id));
    const beforeSnapshots = {
      journal_entries: await snapshotIds('journal_entries'),
      stock_moves: await snapshotIds('stock_moves'),
      item_batches: await snapshotIds('item_batches'),
      item_serials: await snapshotIds('item_serials'),
    };

    // -------- إنشاء وثائق تجريبية حقيقية عبر نفس الـAPI --------
    const wh = await json('POST', '/inventory/warehouses', { name: 'مستودع تجريبي للحذف' }, token);
    const warehouseId = wh.data.id;
    const cashier = await json('POST', '/pos/cashiers', { name: 'كاشير تجريبي للحذف' }, token);
    const cashierId = cashier.data.id;
    const supplier = await json('POST', '/suppliers', { name: 'مورّد تجريبي للحذف' }, token);
    const supplierId = supplier.data.id;
    const customer = await json('POST', '/customers', { name: 'عميل تجريبي للحذف (قسيمة)' }, token);
    const customerId = customer.data.id;
    const resCustomer = await json('POST', '/customers', { name: 'عميل تجريبي للحذف (حجز)' }, token);
    const resCustomerId = resCustomer.data.id;

    const demoItemIds = [];
    const purchItem = await json('POST', '/inventory/items', { name: 'صنف تجريبي (مشتريات)', unit: 'قطعة', price: 20, taxable: true, isSellable: true, isStockTracked: true }, token);
    demoItemIds.push(purchItem.data.id);
    const voucherItem = await json('POST', '/inventory/items', { name: 'صنف تجريبي (قسيمة)', unit: 'قطعة', price: 57.5, taxable: true, isSellable: true, isStockTracked: false }, token);
    demoItemIds.push(voucherItem.data.id);
    const resItem = await json('POST', '/inventory/items', { name: 'صنف تجريبي (حجز)', unit: 'قطعة', price: 230, taxable: true, isSellable: true, isStockTracked: true }, token);
    demoItemIds.push(resItem.data.id);
    await json('POST', `/inventory/items/${resItem.data.id}/receive`, { warehouseId, qty: 10, unitCost: 50 }, token);
    const itemOld = await json('POST', '/inventory/items', { name: 'صنف تجريبي (قديم قبل التبادل)', unit: 'قطعة', price: 92, taxable: true, isSellable: true, isStockTracked: true }, token);
    demoItemIds.push(itemOld.data.id);
    const itemNew = await json('POST', '/inventory/items', { name: 'صنف تجريبي (جديد بعد التبادل)', unit: 'قطعة', price: 138, taxable: true, isSellable: true, isStockTracked: true }, token);
    demoItemIds.push(itemNew.data.id);
    await json('POST', `/inventory/items/${itemOld.data.id}/receive`, { warehouseId, qty: 5, unitCost: 40 }, token);
    await json('POST', `/inventory/items/${itemNew.data.id}/receive`, { warehouseId, qty: 5, unitCost: 55 }, token);

    // سلسلة المشتريات الكاملة: طلب تسعير -> عرض مورّد -> أمر شراء -> فاتورة -> مردود.
    const rfq = await json('POST', '/purchase-quote-requests', { requestDate: '2026-01-10', warehouseId, supplierEntityIds: [supplierId], lines: [{ itemId: purchItem.data.id, qty: 10 }] }, token);
    assert.strictEqual(rfq.status, 201, JSON.stringify(rfq.data));
    const quote = await json('POST', `/purchase-quote-requests/${rfq.data.id}/quotes`, { supplierEntityId: supplierId, quoteDate: '2026-01-10', lines: [{ itemId: purchItem.data.id, qty: 10, unitPrice: 20, taxStatus: 'subject' }] }, token);
    assert.strictEqual(quote.status, 201, JSON.stringify(quote.data));
    await json('POST', `/purchase-quote-requests/quotes/${quote.data.id}/select`, undefined, token);
    const po = await json('POST', `/purchase-orders/from-quote/${quote.data.id}`, undefined, token);
    assert.strictEqual(po.status, 201, JSON.stringify(po.data));
    await json('POST', `/purchase-orders/${po.data.id}/approve`, undefined, token);
    const pinv = await json('POST', `/purchase-invoices/from-order/${po.data.id}`, {}, token);
    assert.strictEqual(pinv.status, 201, JSON.stringify(pinv.data));
    const pinvPosted = await json('POST', `/purchase-invoices/${pinv.data.id}/post`, undefined, token);
    assert.strictEqual(pinvPosted.status, 200, JSON.stringify(pinvPosted.data));
    const pinvDetail = await json('GET', `/purchase-invoices/${pinv.data.id}`, undefined, token);
    const pret = await json('POST', '/purchase-returns', { sourceInvoiceId: pinv.data.id, returnDate: '2026-01-11', reason: 'اختبار', lines: [{ itemId: purchItem.data.id, qty: 1, sourceInvoiceLineId: pinvDetail.data.lines[0].id }] }, token);
    assert.strictEqual(pret.status, 201, JSON.stringify(pret.data));
    const pretPosted = await json('POST', `/purchase-returns/${pret.data.id}/post`, undefined, token);
    assert.strictEqual(pretPosted.status, 200, JSON.stringify(pretPosted.data));

    // بيع نقدي + مردود بقسيمة + استخدام القسيمة (يُنشئ deposits/deposit_payments/
    // deposit_settlements التي تشير إلى pos_invoices).
    const saleE = await json('POST', '/pos/checkout', { cashierId, warehouseId, payMethod: 'cash', payMethodLabel: 'نقدي', items: [{ itemId: voucherItem.data.id, qty: 2 }], customerId }, token);
    assert.strictEqual(saleE.status, 201, JSON.stringify(saleE.data));
    const returnAsVoucher = await json('POST', `/pos/invoices/${saleE.data.id}/return`, { lines: [{ itemId: voucherItem.data.id, qty: 2 }], refundMode: 'voucher', voucherExpiresDays: 30 }, token);
    assert.strictEqual(returnAsVoucher.status, 201, JSON.stringify(returnAsVoucher.data));
    const voucherCode = returnAsVoucher.data.voucher.code;
    const saleF = await json('POST', '/pos/checkout', { cashierId, warehouseId, payMethod: 'credit_customer', payMethodLabel: 'آجل', customerId, items: [{ itemId: voucherItem.data.id, qty: 1 }] }, token);
    assert.strictEqual(saleF.status, 201, JSON.stringify(saleF.data));
    const redeem = await json('POST', '/deposits/vouchers/redeem', { code: voucherCode, customerEntityId: customerId, invoiceId: saleF.data.id, invoiceTotal: saleF.data.total }, token);
    assert.strictEqual(redeem.status, 200, JSON.stringify(redeem.data));
    const voucherStatus = await json('GET', `/deposits/vouchers/${voucherCode}`, undefined, token);
    const depositId = voucherStatus.data.id;

    // تبادل سريع (فاتورة الإرجاع تشير لنفسها عبر exchange_new_invoice_id).
    const saleOld = await json('POST', '/pos/checkout', { cashierId, warehouseId, payMethod: 'cash', payMethodLabel: 'نقدي', items: [{ itemId: itemOld.data.id, qty: 1 }] }, token);
    assert.strictEqual(saleOld.status, 201);
    const exchange = await json('POST', `/pos/invoices/${saleOld.data.id}/exchange`, {
      returnLines: [{ itemId: itemOld.data.id, qty: 1 }], newLines: [{ itemId: itemNew.data.id, qty: 1 }],
      cashierId, warehouseId, payMethod: 'cash', payMethodLabel: 'نقدي',
    }, token);
    assert.strictEqual(exchange.status, 201, JSON.stringify(exchange.data));

    // حجز + عربون + تسليم (reservation_payments/reservation_deliveries تشير لفاتورة RESTRICT).
    const reservation = await json('POST', '/reservations', { customerId: resCustomerId, warehouseId, lines: [{ itemId: resItem.data.id, qty: 1, unitPrice: 230, taxable: true }] }, token);
    assert.strictEqual(reservation.status, 201, JSON.stringify(reservation.data));
    const reservationId = reservation.data.id;
    const resDeposit = await json('POST', `/reservations/${reservationId}/payments`, { amount: 115, payMethodLabel: 'نقدي', cashierId }, token);
    assert.strictEqual(resDeposit.status, 201, JSON.stringify(resDeposit.data));
    const deliver = await json('POST', `/reservations/${reservationId}/deliver`, { cashierId }, token);
    assert.strictEqual(deliver.status, 200, JSON.stringify(deliver.data));

    // لقطة "بعد" — الفرق عن لقطة "قبل" في كل من الجداول الأربعة أعلاه هو بالضبط ما أنشأته
    // الوثائق التجريبية أعلاه (قيود محاسبية/حركات مخزون/دفعات/أرقام تسلسلية)، ويُعلَّم أدناه
    // قبل إنشاء أي بيانات "حقيقية" لاحقة.
    const markNewRowsAsDemo = async (table) => {
      const afterIds = await snapshotIds(table);
      const newIds = [...afterIds].filter((id) => !beforeSnapshots[table].has(id));
      if (newIds.length > 0) await pool.query(`UPDATE ${table} SET is_demo = true WHERE id = ANY($1::uuid[])`, [newIds]);
      return newIds;
    };

    // -------- تعليم كل ما سبق is_demo=true مباشرة عبر pool — قبل إنشاء أي بيانات حقيقية --------
    await pool.query('UPDATE items SET is_demo = true WHERE id = ANY($1::uuid[])', [demoItemIds]);
    await pool.query('UPDATE subledger_entities SET is_demo = true WHERE id = ANY($1::uuid[])', [[warehouseId, cashierId, supplierId, customerId, resCustomerId]]);
    await pool.query('UPDATE purchase_quote_requests SET is_demo = true WHERE id = $1', [rfq.data.id]);
    await pool.query('UPDATE supplier_quotes SET is_demo = true WHERE id = $1', [quote.data.id]);
    await pool.query('UPDATE purchase_orders SET is_demo = true WHERE id = $1', [po.data.id]);
    await pool.query('UPDATE purchase_invoices SET is_demo = true WHERE id = $1', [pinv.data.id]);
    await pool.query('UPDATE purchase_returns SET is_demo = true WHERE id = $1', [pret.data.id]);
    await pool.query('UPDATE pos_invoices SET is_demo = true WHERE id = ANY($1::uuid[])', [[
      saleE.data.id, returnAsVoucher.data.id, saleF.data.id, exchange.data.creditNote.id, exchange.data.newInvoice.id, saleOld.data.id,
      resDeposit.data.invoice.id, deliver.data.delivery.invoice.id,
    ]]);
    await pool.query('UPDATE deposits SET is_demo = true WHERE id = $1', [depositId]);
    await pool.query('UPDATE reservations SET is_demo = true WHERE id = $1', [reservationId]);
    await markNewRowsAsDemo('journal_entries');
    await markNewRowsAsDemo('stock_moves');
    await markNewRowsAsDemo('item_batches');
    await markNewRowsAsDemo('item_serials');

    // -------- بيانات حقيقية منفصلة، تُنشأ الآن (بعد التعليم) — يجب أن تبقى سليمة --------
    // عمداً مستودع/كاشير جديدان غير مُعلَّمين تجريبيين، لا نفس مستودع/كاشير القسم التجريبي
    // أعلاه — إعادة استخدام كيان تجريبي في مستند حقيقي لاحق تمنع حذف ذلك الكيان بحق (RESTRICT
    // يحمي مستنداً حقيقياً يعتمد عليه فعلاً)، وهذا سيناريو تصميم مختلف تماماً (بيانات أساسية
    // مشتركة بين تجريبي وحقيقي) لا يختبره هذا السكربت.
    const realWarehouse = await json('POST', '/inventory/warehouses', { name: 'مستودع حقيقي (لا يُحذف)' }, token);
    const realCashier = await json('POST', '/pos/cashiers', { name: 'كاشير حقيقي (لا يُحذف)' }, token);
    const realItem = await json('POST', '/inventory/items', { name: 'صنف حقيقي (لا يُحذف)', unit: 'قطعة', price: 50, taxable: true, isSellable: true, isStockTracked: false }, token);
    const realCustomer = await json('POST', '/customers', { name: 'عميل حقيقي (لا يُحذف)' }, token);
    const realSale = await json('POST', '/pos/checkout', { cashierId: realCashier.data.id, warehouseId: realWarehouse.data.id, payMethod: 'cash', payMethodLabel: 'نقدي', items: [{ itemId: realItem.data.id, qty: 1 }] }, token);
    assert.strictEqual(realSale.status, 201, JSON.stringify(realSale.data));

    const { countDemoRows, deleteDemoData } = require('../src/services/demoData/demoDataService');
    const before = await countDemoRows({ query: pool.query.bind(pool) });
    assert.ok(before.pos_invoices >= 8, `يُتوقَّع ≥8 فواتير مُعلَّمة تجريبية، والفعلي ${before.pos_invoices}`);
    assert.ok(before.journal_entries > 0, 'يُتوقَّع قيوداً محاسبية مُعلَّمة تجريبية');

    // -------- تنفيذ الحذف: يجب ألا يرمي أي خطأ قيد مفتاح أجنبي --------
    const result = await deleteDemoData({ id: adminUserId, username: DEFAULT_USERNAME });
    assert.ok(result.backup.ok, 'يُتوقَّع نجاح النسخة الاحتياطية الإلزامية قبل الحذف');

    // -------- التحقق: كل شيء مُعلَّم اختفى --------
    const after = await countDemoRows({ query: pool.query.bind(pool) });
    for (const table of Object.keys(after)) {
      assert.strictEqual(after[table], 0, `يُتوقَّع صفر صفوف تجريبية متبقية في ${table}، والفعلي ${after[table]}`);
    }
    const { rows: leftoverJE } = await pool.query('SELECT COUNT(*) AS n FROM journal_entries WHERE is_demo = true');
    assert.strictEqual(Number(leftoverJE[0].n), 0);
    const { rows: leftoverEntities } = await pool.query('SELECT COUNT(*) AS n FROM subledger_entities WHERE is_demo = true');
    assert.strictEqual(Number(leftoverEntities[0].n), 0);

    // -------- التحقق: البيانات الحقيقية المنفصلة سليمة تماماً --------
    const realItemCheck = await json('GET', '/inventory/items', undefined, token);
    assert.ok(realItemCheck.data.some((i) => i.id === realItem.data.id), 'يجب أن يبقى الصنف الحقيقي بعد حذف التجريبي');
    const realCustomerCheck = await json('GET', '/customers', undefined, token);
    assert.ok(realCustomerCheck.data.some((c) => c.id === realCustomer.data.id), 'يجب أن يبقى العميل الحقيقي بعد حذف التجريبي');
    const realSaleCheck = await json('GET', `/pos/invoices/${realSale.data.id}`, undefined, token);
    assert.strictEqual(realSaleCheck.status, 200, 'يجب أن تبقى الفاتورة الحقيقية بعد حذف التجريبي');

    // -------- وميزان المراجعة ما زال متوازناً (لم تُكسَر أي قيود بالحذف). --------
    const tb = await json('GET', '/reports/trial-balance', undefined, token);
    assert.strictEqual(tb.data.balanced, true, 'يجب أن يبقى ميزان المراجعة متوازناً بعد حذف البيانات التجريبية');

    console.log('كل اختبارات محرك حذف البيانات التجريبية نجحت.');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    cleanupDbFiles();
  }
}

run()
  .then(() => process.exit(0))
  .catch((err) => { console.error('FAILED:', err.stack || err.message); cleanupDbFiles(); process.exit(1); });
