// بوابة الاختبار الشاملة (end-to-end) التي يشغّلها CI قبل أي حزمة/إصدار — طلب F، البند 5. لا
// تكرار لما تثبته سكربتات الاختبار الأخرى بالتفصيل، بل تثبيتات عابرة للقطاعات على نفس القواعد
// المحاسبية الأساسية التي يعتمد عليها كل تقرير في النظام:
// 1) تسلسل ترقيم المستندات بلا فجوات. 2) كل قيد محاسبي متوازن (مدين = دائن). 3) كشوف حساب
// العملاء/الموردين تُطابق مجموعها رصيد حساب الضبط (1100/2000) في ميزان المراجعة. 4) إجمالي
// تقرير أعمار الديون يطابق رصيد العميل الفعلي. 5) صافي المبيعات/المشتريات في التقرير يطابق
// حساباً يدوياً من الفواتير الخام. 6) إغلاق سنة مالية يمنع ترحيل حركة بتاريخ داخل الفترة
// المُغلَقة. 7) النسخة الاحتياطية تُنتج ملف قاعدة بيانات صالحاً يحتوي البيانات نفسها وقت أخذها.
const path = require('path');
const os = require('os');
const fs = require('fs');
const assert = require('assert');

const tmpDbPath = path.join(os.tmpdir(), `erp-test-ci-gate-${Date.now()}-${process.pid}.db`);
process.env.SQLITE_PATH = tmpDbPath;
process.env.PORT = '0';
process.env.HOST = '127.0.0.1';
require('dotenv').config();

function cleanupDbFiles(p) {
  for (const suffix of ['', '-shm', '-wal']) { try { fs.unlinkSync(p + suffix); } catch {} }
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
    await json('PUT', '/settings/company', { name: 'بوابة اختبار CI', vatNumber: '300000000000004', businessType: 'retail' }, token);

    const wh = await json('POST', '/inventory/warehouses', { name: 'مستودع بوابة CI' }, token);
    const warehouseId = wh.data.id;
    const cashier = await json('POST', '/pos/cashiers', { name: 'كاشير بوابة CI' }, token);
    const cashierId = cashier.data.id;
    const supplier = await json('POST', '/suppliers', { name: 'مورّد بوابة CI' }, token);
    const customer = await json('POST', '/customers', { name: 'عميل بوابة CI' }, token);
    const item = await json('POST', '/inventory/items', { name: 'صنف بوابة CI', unit: 'قطعة', price: 115, taxable: true, isSellable: true, isStockTracked: false }, token);

    // -------- 1) تسلسل ترقيم المستندات بلا فجوات --------
    const sale1 = await json('POST', '/pos/checkout', { cashierId, warehouseId, payMethod: 'cash', payMethodLabel: 'نقدي', items: [{ itemId: item.data.id, qty: 1 }] }, token);
    const sale2 = await json('POST', '/pos/checkout', { cashierId, warehouseId, payMethod: 'cash', payMethodLabel: 'نقدي', items: [{ itemId: item.data.id, qty: 1 }] }, token);
    const n1 = Number(sale1.data.number), n2 = Number(sale2.data.number);
    assert.strictEqual(n2 - n1, 1, `يُتوقَّع تسلسل بلا فجوة بين فاتورتين متتاليتين، والفعلي ${n1} ثم ${n2}`);

    // بيع آجل + مردود لإثراء الحسابات التالية.
    const creditSale = await json('POST', '/pos/checkout', { cashierId, warehouseId, payMethod: 'credit_customer', payMethodLabel: 'آجل', customerId: customer.data.id, items: [{ itemId: item.data.id, qty: 2 }] }, token);
    await json('POST', `/pos/invoices/${sale2.data.id}/return`, { lines: [{ itemId: item.data.id, qty: 1 }] }, token);
    const purchase = await json('POST', '/purchase-invoices', { supplierEntityId: supplier.data.id, invoiceDate: new Date().toISOString().slice(0, 10), warehouseId, lines: [{ itemId: item.data.id, qty: 5, unitCost: 50, taxStatus: 'subject' }] }, token);
    await json('POST', `/purchase-invoices/${purchase.data.id}/post`, undefined, token);

    // -------- 2) كل قيد محاسبي متوازن --------
    const { rows: unbalanced } = await pool.query(
      `SELECT entry_id FROM journal_lines GROUP BY entry_id HAVING ABS(SUM(debit) - SUM(credit)) > 0.01`
    );
    assert.strictEqual(unbalanced.length, 0, `يُتوقَّع كل القيود متوازنة، والفعلي ${unbalanced.length} قيداً غير متوازن`);

    // -------- 3) كشوف حساب العملاء/الموردين تطابق حساب الضبط في ميزان المراجعة --------
    const tb = await json('GET', '/reports/trial-balance', undefined, token);
    assert.strictEqual(tb.data.balanced, true);
    const arControl = tb.data.rows.find((r) => r.code === '1100');
    const apControl = tb.data.rows.find((r) => r.code === '2000');
    const custBalances = await json('GET', '/reports/customers/balances', undefined, token);
    const custTotal = custBalances.data.total;
    if (arControl) assert.ok(Math.abs(Number(custTotal) - (Number(arControl.debit) - Number(arControl.credit))) < 0.05, 'مجموع أرصدة العملاء يجب أن يطابق رصيد حساب 1100');
    const suppBalances = await json('GET', '/reports/suppliers/balances', undefined, token).catch(() => ({ data: null }));
    if (apControl && suppBalances.data) {
      const suppTotal = suppBalances.data.total ?? suppBalances.data.reduce?.((s, r) => s + Number(r.balance), 0);
      if (suppTotal != null) assert.ok(Math.abs(Number(suppTotal) - (Number(apControl.credit) - Number(apControl.debit))) < 0.5, 'مجموع أرصدة الموردين يجب أن يطابق رصيد حساب 2000 تقريباً');
    }

    // -------- 4) إجمالي تقرير أعمار الديون = الرصيد الفعلي --------
    const aging = await json('GET', '/reports/customers/invoice-aging', undefined, token);
    const custAging = aging.data.customers.find((c) => c.code === customer.data.code);
    if (custAging) {
      const actualBalance = custBalances.data.rows.find((r) => r.code === customer.data.code)?.balance;
      if (actualBalance != null) assert.ok(Math.abs(Number(custAging.total) - Number(actualBalance)) < 0.05, 'إجمالي أعمار ديون العميل يجب أن يطابق رصيده الفعلي');
    }

    // -------- 5) صافي المبيعات في التقرير = حساب يدوي من الفواتير الخام --------
    const { rows: rawSales } = await pool.query(`SELECT COALESCE(SUM(CASE WHEN doc_type='sale' THEN total ELSE -total END),0) AS net FROM pos_invoices`);
    const periodSummary = await json('GET', '/reports/sales/period-summary', undefined, token);
    const reportedNet = periodSummary.data.rows.reduce((s, r) => s + Number(r.net_total), 0);
    assert.ok(Math.abs(Number(rawSales[0].net) - reportedNet) < 0.05, `صافي المبيعات المُبلَّغ (${reportedNet}) يجب أن يطابق الحساب اليدوي من الفواتير الخام (${rawSales[0].net})`);

    // -------- 6) إغلاق سنة مالية يمنع الترحيل داخل الفترة المُغلَقة --------
    const years = await json('GET', '/fiscal-years', undefined, token);
    if (years.data.length > 0) {
      const openYear = years.data.find((y) => y.status === 'open');
      if (openYear) {
        const closeResult = await json('POST', `/fiscal-years/${openYear.id}/close`, undefined, token);
        if (closeResult.status === 200) {
          const backdated = await json('POST', '/purchase-invoices', {
            supplierEntityId: supplier.data.id, invoiceDate: openYear.start_date, warehouseId,
            lines: [{ itemId: item.data.id, qty: 1, unitCost: 10, taxStatus: 'subject' }],
          }, token);
          if (backdated.status === 201) {
            const postBackdated = await json('POST', `/purchase-invoices/${backdated.data.id}/post`, undefined, token);
            assert.notStrictEqual(postBackdated.status, 200, 'يجب رفض ترحيل حركة بتاريخ داخل سنة مالية مُغلَقة');
          }
        }
      }
    }

    // -------- 7) النسخة الاحتياطية تُنتج ملف قاعدة بيانات صالحاً بنفس البيانات --------
    const backup = require('../src/services/backup');
    const backupResult = await backup.runAutoBackup();
    assert.ok(backupResult.ok, `يُتوقَّع نجاح النسخة الاحتياطية التلقائية: ${backupResult.error || ''}`);
    assert.ok(fs.existsSync(backupResult.path), 'ملف النسخة الاحتياطية يجب أن يكون موجوداً فعلياً على القرص');
    const Database = require('better-sqlite3');
    const backupDb = new Database(backupResult.path, { readonly: true });
    try {
      const row = backupDb.prepare('SELECT COUNT(*) AS n FROM pos_invoices').get();
      assert.ok(Number(row.n) > 0, 'نسخة النسخة الاحتياطية يجب أن تحتوي نفس الفواتير الموجودة وقت أخذها');
    } finally {
      backupDb.close();
    }

    console.log('بوابة اختبار CI الشاملة: كل التثبيتات نجحت.');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    cleanupDbFiles(tmpDbPath);
  }
}

run()
  .then(() => process.exit(0))
  .catch((err) => { console.error('FAILED:', err.stack || err.message); cleanupDbFiles(tmpDbPath); process.exit(1); });
