// طلب F (أداة البيانات التجريبية) يمتد لقالب مكتب الخدمات الجديد (طلب G) — لا آلية تحميل/حذف
// منفصلة، نفس /demo-data/load و/demo-data/delete بالضبط. يثبت: التحميل يُنشئ معاملات/مصروفات
// بالنيابة/فواتير/أموال أمانة/عهدة مستندات/عقداً متكرراً، تظهر في ميزان مراجعة متوازن، ثم الحذف
// يزيل كل شيء دون أثر وميزان المراجعة يبقى متوازناً بعد الحذف أيضاً.
const path = require('path');
const os = require('os');
const fs = require('fs');
const assert = require('assert');

const tmpDbPath = path.join(os.tmpdir(), `erp-test-demodata-govt-${Date.now()}-${process.pid}.db`);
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
  const { pool } = require('../src/db/pool');

  const json = (method, pathname, body, token) => fetch(`${base}${pathname}`, {
    method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  }).then(async (r) => { const t = await r.text(); let d; try { d = t ? JSON.parse(t) : null; } catch { d = t; } return { status: r.status, data: d }; });

  try {
    const { DEFAULT_USERNAME, DEFAULT_PASSWORD } = require('../src/config/defaultAdmin');
    const login = await json('POST', '/auth/login', { username: DEFAULT_USERNAME, password: DEFAULT_PASSWORD });
    assert.strictEqual(login.status, 200);
    const token = login.data.token;
    await json('PUT', '/settings/company', { name: 'منشأة اختبار قالب المكتب', vatNumber: '300000000000004', businessType: 'govt_office' }, token);

    const load = await json('POST', '/demo-data/load', { templates: ['govt_office'], confirm: true }, token);
    assert.strictEqual(load.status, 200, JSON.stringify(load.data));
    assert.ok(load.data.backup.ok, 'يُتوقَّع نسخة احتياطية ناجحة قبل التحميل');
    const s = load.data.summaries.govt_office;
    assert.strictEqual(s.services, 2);
    assert.ok(s.transactions >= 8, `يُتوقَّع ≥8 معاملات، والفعلي ${s.transactions}`);
    assert.ok(s.invoices >= 7, `يُتوقَّع ≥7 فواتير، والفعلي ${s.invoices}`);
    assert.strictEqual(s.trustFunds, 1);
    assert.strictEqual(s.documentCustody, 1);
    assert.strictEqual(s.customerDocuments, 2);
    assert.strictEqual(s.recurringContracts, 1);

    assert.ok(load.data.tagged.work_orders >= 8, 'يجب أن تُعلَّم المعاملات (أوامر عمل) is_demo تلقائياً');
    assert.ok(load.data.tagged.govt_services === 2, 'يجب أن يُعلَّم الكتالوج الموسَّم is_demo تلقائياً');
    assert.ok(load.data.tagged.onbehalf_expenses >= 6, 'يجب أن تُعلَّم المصروفات بالنيابة is_demo تلقائياً');
    assert.ok(load.data.tagged.document_custody === 1);
    assert.ok(load.data.tagged.customer_documents === 2);
    assert.ok(load.data.tagged.recurring_contracts === 1);
    assert.ok(load.data.tagged.pos_invoices >= 7);
    assert.ok(load.data.tagged.journal_entries > 0);

    let tb = await json('GET', '/reports/trial-balance', undefined, token);
    assert.strictEqual(tb.data.balanced, true, 'يُتوقَّع ميزان مراجعة متوازن بعد تحميل قالب المكتب');

    // الحقل الأهم فعلياً: التقارير تعمل وتعيد بيانات غير فارغة بعد التحميل.
    const txns = await json('GET', '/reports/govt-services/transactions', undefined, token);
    assert.ok(txns.data.length >= 8, 'يُتوقَّع ظهور المعاملات في تقرير المعاملات');
    const revenue = await json('GET', '/reports/govt-services/revenue-by-service', undefined, token);
    assert.ok(revenue.data.length >= 1, 'يُتوقَّع ظهور إيراد في تقرير الإيراد بحسب الخدمة');
    const uninvoiced = await json('GET', '/reports/govt-services/uninvoiced-expenses', undefined, token);
    assert.strictEqual(uninvoiced.data.rows.length, 0, 'يُتوقَّع عدم وجود مصروفات غير مفوتَرة (كل معاملة فُوتِرت في القالب)');
    const trustBalances = await json('GET', '/reports/govt-services/trust-balances', undefined, token);
    assert.ok(trustBalances.data.length >= 1, 'يُتوقَّع ظهور أمانة واحدة على الأقل');
    const expiring = await json('GET', '/govt-services/customer-documents/expiring?days=30', undefined, token);
    assert.ok(expiring.data.length >= 1, 'يُتوقَّع ظهور مستند قريب الانتهاء ضمن 30 يوماً');
    const agentComm = await json('GET', '/reports/govt-services/agent-commissions', undefined, token);
    assert.ok(agentComm.data.length >= 1 && agentComm.data[0].total_commission > 0, 'يُتوقَّع عمولة محسوبة للمعقّب');

    // تحميل ثانٍ لنفس القالب يجب أن ينجح أيضاً (hasRealData يفحص فقط is_demo=false).
    const load2 = await json('POST', '/demo-data/load', { templates: ['govt_office'], confirm: true }, token);
    assert.strictEqual(load2.status, 200, JSON.stringify(load2.data));

    const del = await json('POST', '/demo-data/delete', { confirm: true }, token);
    assert.strictEqual(del.status, 200, JSON.stringify(del.data));
    assert.ok(del.data.backup.ok, 'يُتوقَّع نسخة احتياطية ناجحة قبل الحذف');

    for (const table of ['govt_services', 'onbehalf_expenses', 'document_custody', 'customer_documents', 'recurring_contracts', 'recurring_contract_runs', 'govt_transaction_fees', 'govt_invoice_components']) {
      const { rows } = await pool.query(`SELECT COUNT(*) AS n FROM ${table}`);
      assert.strictEqual(Number(rows[0].n), 0, `يُتوقَّع صفر صفوف متبقية في ${table} بعد الحذف`);
    }

    tb = await json('GET', '/reports/trial-balance', undefined, token);
    assert.strictEqual(tb.data.balanced, true, 'يُتوقَّع ميزان مراجعة متوازن بعد حذف بيانات قالب المكتب');

    console.log('ALL_DEMO_DATA_GOVT_OFFICE_TESTS_PASSED');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    cleanupDbFiles();
  }
}

run()
  .then(() => process.exit(0))
  .catch((err) => { console.error('FAILED:', err.stack || err.message); cleanupDbFiles(); process.exit(1); });
