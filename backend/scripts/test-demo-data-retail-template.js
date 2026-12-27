// طلب F — يثبت الدورة الكاملة للقالب الأول (تجزئة عامة): /demo-data/load يُنشئ بيانات واقعية
// موزَّعة على 6 أشهر (مبيعات/مشتريات/مردود/سندات)، تظهر في التقارير وميزان المراجعة متوازن،
// ثم /demo-data/delete يزيلها بالكامل دون أثر، وميزان المراجعة يبقى متوازناً بعد الحذف أيضاً.
const path = require('path');
const os = require('os');
const fs = require('fs');
const assert = require('assert');

const tmpDbPath = path.join(os.tmpdir(), `erp-test-demodata-retail-${Date.now()}-${process.pid}.db`);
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
    const { DEFAULT_USERNAME, DEFAULT_PASSWORD } = require('../src/config/defaultAdmin');
    const login = await json('POST', '/auth/login', { username: DEFAULT_USERNAME, password: DEFAULT_PASSWORD });
    assert.strictEqual(login.status, 200);
    const token = login.data.token;
    await json('PUT', '/settings/company', { name: 'منشأة اختبار القالب التجريبي', vatNumber: '300000000000004', businessType: 'retail' }, token);

    const statusBefore = await json('GET', '/demo-data/status', undefined, token);
    assert.strictEqual(statusBefore.status, 200);
    assert.strictEqual(statusBefore.data.hasRealData, false);
    assert.strictEqual(statusBefore.data.demoCounts.pos_invoices, 0);

    const noConfirm = await json('POST', '/demo-data/load', { templates: ['retail'] }, token);
    assert.strictEqual(noConfirm.status, 400, 'يجب رفض التحميل بلا تأكيد صريح');

    const load = await json('POST', '/demo-data/load', { templates: ['retail'], confirm: true }, token);
    assert.strictEqual(load.status, 200, JSON.stringify(load.data));
    assert.ok(load.data.backup.ok, 'يُتوقَّع نسخة احتياطية ناجحة قبل التحميل');
    const s = load.data.summaries.retail;
    assert.ok(s.sales >= 10, `يُتوقَّع ≥10 عمليات بيع، والفعلي ${s.sales}`);
    assert.ok(s.purchaseInvoices >= 6, `يُتوقَّع ≥6 فواتير شراء، والفعلي ${s.purchaseInvoices}`);
    assert.strictEqual(s.returns, 1);
    assert.strictEqual(s.receipts, 1);
    assert.strictEqual(s.payments, 1);
    assert.ok(load.data.tagged.pos_invoices >= 10, 'يجب أن تُعلَّم فواتير البيع المُنشَأة is_demo تلقائياً');
    assert.ok(load.data.tagged.journal_entries > 0, 'يجب أن تُعلَّم القيود المحاسبية المُنشَأة تلقائياً');

    // التقارير تُظهر بيانات غير فارغة الآن — نفس ما طلبه المنسّق ("كل تقرير يُظهر أرقاماً غير
    // فارغة ومنطقية").
    const tb = await json('GET', '/reports/trial-balance', undefined, token);
    assert.strictEqual(tb.data.balanced, true, 'ميزان المراجعة يجب أن يبقى متوازناً بعد تحميل البيانات التجريبية');
    const salesByBranch = await json('GET', '/reports/sales/by-branch', undefined, token);
    assert.ok(salesByBranch.data.length > 0, 'تقرير المبيعات بحسب الفرع يجب ألا يكون فارغاً بعد التحميل');

    const statusAfterLoad = await json('GET', '/demo-data/status', undefined, token);
    assert.ok(statusAfterLoad.data.demoCounts.pos_invoices >= 10);
    assert.strictEqual(statusAfterLoad.data.hasRealData, false, 'كل المُنشأ تجريبي فقط — لا بيانات حقيقية بعد');

    // تحميل ثانٍ بلا force يجب أن يُرفَض الآن (المنشأة "تعمل" ببيانات تجريبية كأنها حقيقية
    // بالمعنى العملي؟) — لا، hasRealData يفحص is_demo=false تحديداً، فالتحميل التجريبي السابق
    // لا يمنع تحميلاً تجريبياً آخر. هذا متوقَّع ومقصود (يمكن تحميل أكثر من قالب تباعاً).
    const loadAgain = await json('POST', '/demo-data/load', { templates: ['retail'], confirm: true }, token);
    assert.strictEqual(loadAgain.status, 200, 'تحميل قالب تجريبي ثانٍ يجب ألا يُرفَض — hasRealData تفحص is_demo=false فقط');

    const noConfirmDelete = await json('POST', '/demo-data/delete', {}, token);
    assert.strictEqual(noConfirmDelete.status, 400, 'يجب رفض الحذف بلا تأكيد صريح');

    const del = await json('POST', '/demo-data/delete', { confirm: true }, token);
    assert.strictEqual(del.status, 200, JSON.stringify(del.data));
    assert.ok(del.data.backup.ok, 'يُتوقَّع نسخة احتياطية ناجحة قبل الحذف');

    const statusAfterDelete = await json('GET', '/demo-data/status', undefined, token);
    for (const [table, n] of Object.entries(statusAfterDelete.data.demoCounts)) {
      assert.strictEqual(n, 0, `يُتوقَّع صفر صفوف تجريبية متبقية في ${table}، والفعلي ${n}`);
    }

    const tbAfterDelete = await json('GET', '/reports/trial-balance', undefined, token);
    assert.strictEqual(tbAfterDelete.data.balanced, true, 'ميزان المراجعة يجب أن يبقى متوازناً بعد حذف كل البيانات التجريبية (رصيد صفري متوازن)');

    console.log('كل اختبارات قالب البيانات التجريبية (تجزئة عامة) نجحت.');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    cleanupDbFiles();
  }
}

run()
  .then(() => process.exit(0))
  .catch((err) => { console.error('FAILED:', err.stack || err.message); cleanupDbFiles(); process.exit(1); });
