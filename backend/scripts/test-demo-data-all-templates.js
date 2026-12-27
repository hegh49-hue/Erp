// طلب F — يثبت تحميل كل القوالب الخمسة معاً (كما سيفعل مستخدم حقيقي يجرّب النظام قبل التنصيب)،
// ثم حذف البيانات التجريبية بالكامل دفعة واحدة. يُكمِّل test-demo-data-retail-template.js (الذي
// يغطي قالباً واحداً بتفصيل أدق) وtest-demo-data-deletion-engine.js (محرك الحذف بمعزل عن أي
// قالب) — هذا السكربت يثبت أن الخمسة لا تتعارض مع بعضها عند تحميلها معاً (نفس المستودع/الكاشير
// بأسماء مختلفة لكل قالب، لا تعارض على جدول مشترك) وأن الحذف يزيلها كلها دفعة واحدة بلا خطأ.
const path = require('path');
const os = require('os');
const fs = require('fs');
const assert = require('assert');

const tmpDbPath = path.join(os.tmpdir(), `erp-test-demodata-all-${Date.now()}-${process.pid}.db`);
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
    const token = login.data.token;
    await json('PUT', '/settings/company', { name: 'منشأة اختبار كل القوالب', vatNumber: '300000000000004', businessType: 'custom' }, token);

    const templates = ['retail', 'restaurant', 'apparel', 'produce', 'fabric_tailoring', 'govt_office'];
    const load = await json('POST', '/demo-data/load', { templates, confirm: true }, token);
    assert.strictEqual(load.status, 200, JSON.stringify(load.data));
    for (const key of templates) {
      assert.ok(load.data.summaries[key], `يُتوقَّع ملخّص لقالب ${key}`);
    }
    assert.ok(load.data.tagged.pos_invoices >= 30, `يُتوقَّع فواتير بيع من كل القوالب، والفعلي ${load.data.tagged.pos_invoices}`);
    assert.ok(load.data.tagged.items >= 10, 'يُتوقَّع أصنافاً من كل القوالب');
    assert.ok(load.data.tagged.work_orders >= 1, 'قالب الأقمشة/المكتب يُنشئان أمر عمل واحداً على الأقل');
    assert.ok(load.data.tagged.customer_measurement_profiles >= 1, 'قالب الأقمشة يُنشئ ملف قياس واحداً على الأقل');
    assert.ok(load.data.tagged.govt_services >= 1, 'قالب المكتب يُنشئ خدمة كتالوج واحدة على الأقل');
    assert.ok(load.data.tagged.onbehalf_expenses >= 1, 'قالب المكتب يُنشئ مصروفاً بالنيابة واحداً على الأقل');
    assert.ok(load.data.tagged.recurring_contracts >= 1, 'قالب المكتب يُنشئ عقداً متكرراً واحداً على الأقل');

    const tb = await json('GET', '/reports/trial-balance', undefined, token);
    assert.strictEqual(tb.data.balanced, true, 'ميزان المراجعة يجب أن يبقى متوازناً بعد تحميل كل القوالب معاً');

    const status = await json('GET', '/demo-data/status', undefined, token);
    assert.strictEqual(status.data.hasRealData, false);

    const del = await json('POST', '/demo-data/delete', { confirm: true }, token);
    assert.strictEqual(del.status, 200, JSON.stringify(del.data));

    const statusAfter = await json('GET', '/demo-data/status', undefined, token);
    for (const [table, n] of Object.entries(statusAfter.data.demoCounts)) {
      assert.strictEqual(n, 0, `يُتوقَّع صفر صفوف تجريبية متبقية في ${table} بعد حذف كل القوالب معاً، والفعلي ${n}`);
    }
    const tbAfter = await json('GET', '/reports/trial-balance', undefined, token);
    assert.strictEqual(tbAfter.data.balanced, true, 'ميزان المراجعة يبقى متوازناً بعد حذف كل القوالب الخمسة معاً');

    console.log('كل اختبارات تحميل/حذف القوالب الخمسة معاً نجحت.');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    cleanupDbFiles();
  }
}

run()
  .then(() => process.exit(0))
  .catch((err) => { console.error('FAILED:', err.stack || err.message); cleanupDbFiles(); process.exit(1); });
