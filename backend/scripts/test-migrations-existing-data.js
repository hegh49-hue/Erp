// إثبات أن الترقية آمنة على قاعدة بيانات فيها بيانات فعلاً (كل بقية السكربتات تبدأ بقاعدة فارغة،
// فلا تكشف هذا إطلاقاً): تُبنى قاعدة حتى ما قبل 054، تُملأ بصفوف تابعة لكل جدول تُعيد الترحيلات
// اللاحقة بناءه (accounts/deposits/recurring_contracts)، ثم تُشغَّل بقية الترحيلات ويُتحقَّق من
// بقاء كل صف. قبل إصلاح migrate.js كان 055 يفشل بخطأ مفتاح أجنبي (فلا يُقلع التطبيق بعد الترقية)،
// وكان 054 يحذف recurring_contract_runs وdeposit_payments بصمت عبر ON DELETE CASCADE.
const path = require('path');
const os = require('os');
const fs = require('fs');
const assert = require('assert');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'erp-test-upgrade-'));
process.env.SQLITE_PATH = path.join(tmpDir, 'erp.db');

const { db } = require('../src/db/pool');
const { runMigrations } = require('./migrate');
const migrationsDir = path.join(__dirname, '..', 'migrations');

try {
  db.exec("CREATE TABLE schema_migrations (filename TEXT PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')))");
  db.pragma('foreign_keys = OFF');
  for (const f of fs.readdirSync(migrationsDir).filter((x) => x.endsWith('.sql') && x < '054').sort()) {
    db.exec(fs.readFileSync(path.join(migrationsDir, f), 'utf8'));
    db.prepare('INSERT INTO schema_migrations (filename) VALUES (?)').run(f);
  }
  db.pragma('foreign_keys = ON');

  const acc = (code) => db.prepare('SELECT id FROM accounts WHERE code = ?').get(code).id;
  const ins = (sql, ...p) => db.prepare(sql).run(...p);
  ins("INSERT INTO subledger_entities (id, control_account_id, code, name) VALUES ('c1', ?, 'CUST-1', 'عميل قائم')", acc('1100'));
  ins("INSERT INTO subledger_entities (id, control_account_id, code, name) VALUES ('k1', ?, 'CSH-1', 'صندوق')", acc('1000'));
  ins("INSERT INTO journal_entries (id, entry_date, description) VALUES ('e1', '2026-01-05', 'قيد قائم')");
  ins("INSERT INTO journal_lines (entry_id, line_no, account_id, entity_id, debit, credit) VALUES ('e1', 1, ?, 'c1', 100, 0)", acc('1100'));
  ins("INSERT INTO journal_lines (entry_id, line_no, account_id, debit, credit) VALUES ('e1', 2, ?, 0, 100)", acc('4000'));
  ins("INSERT INTO recurring_contracts (id, customer_entity_id, description, period_type, amount, start_date, next_invoice_date) VALUES ('r1', 'c1', 'عقد', 'monthly', 50, '2026-01-01', '2026-02-01')");
  ins("INSERT INTO recurring_contract_runs (id, contract_id, period_start, period_end, amount) VALUES ('rr1', 'r1', '2026-01-01', '2026-02-01', 50)");
  ins("INSERT INTO deposits (id, kind, ref_type, ref_id, customer_entity_id) VALUES ('d1', 'advance', 'sales_order', 'so1', 'c1')");
  ins("INSERT INTO deposit_payments (id, deposit_id, amount, net_amount, vat_amount, pay_method_label, pay_account_id, pay_entity_id) VALUES ('dp1', 'd1', 115, 100, 15, 'نقدي', ?, 'k1')", acc('1000'));
  ins("UPDATE companies SET name = 'منشأة قائمة', business_type = 'govt_office'");

  const tables = ['accounts', 'subledger_entities', 'journal_entries', 'journal_lines', 'recurring_contracts', 'recurring_contract_runs', 'deposits', 'deposit_payments', 'companies'];
  const snapshot = () => Object.fromEntries(tables.map((t) => [t, db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n]));
  const before = snapshot();
  runMigrations();
  const after = snapshot();
  for (const t of tables) {
    if (t === 'accounts') assert.ok(after[t] >= before[t], 'لا يجوز أن ينقص عدد الحسابات');
    else assert.strictEqual(after[t], before[t], `فُقدت صفوف من ${t} أثناء الترقية (${before[t]} -> ${after[t]})`);
  }
  const company = db.prepare('SELECT name, business_type FROM companies').get();
  assert.deepStrictEqual({ ...company }, { name: 'منشأة قائمة', business_type: 'govt_office' });
  assert.strictEqual(db.pragma('foreign_key_check').length, 0, 'لا مخالفات مفاتيح أجنبية بعد الترقية');
  assert.strictEqual(db.pragma('foreign_keys', { simple: true }), 1, 'يجب إعادة تفعيل المفاتيح الأجنبية بعد الترحيل');
  assert.ok(fs.readdirSync(path.join(tmpDir, 'backups', 'pre-migration')).length > 0, 'يجب أخذ نسخة احتياطية قبل الترقية');
  console.log('الترقية على قاعدة بيانات قائمة: كل البيانات محفوظة، نسخة احتياطية مأخوذة، والمفاتيح الأجنبية سليمة.');
} finally {
  db.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
