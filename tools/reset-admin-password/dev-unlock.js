// Developer-only emergency unlock — NOT a customer-support tool (that's
// reset-admin-password.js / list-users.js in this same folder; use those instead for any
// real customer's machine). This sets an admin account's username AND password to the
// literal "1"/"1", bypassing the normal >=8-character minimum that every other path in this
// app enforces (setup, PUT /auth/me, the reset-requests flow) — that bypass exists ONLY
// inside this one script, on purpose, and nowhere else.
//
// It is never bundled into the sold installer (electron-builder's extraResources only ever
// packages ../backend and ../frontend — see electron/package.json — so nothing under tools/
// reaches a customer's machine in the first place). On top of that structural separation,
// this script additionally refuses to do anything until it is personalized with your own
// private passphrase, so even someone who obtained a copy of this file from the repo can't
// run it without also knowing that phrase.
//
// ---------- One-time setup (do this once, on your own machine, before you ever need it) ----------
//   node dev-unlock.js --init "a passphrase only you know"
// This prints a SHA-256 hash. Paste it into REQUIRED_PASSPHRASE_SHA256 below, in YOUR OWN
// local copy of this file only (never commit your real hash to a shared/public repo).
//
// ---------- Emergency use ----------
//   set ELECTRON_RUN_AS_NODE=1
//   "<exe path>" "<this script path>" "<erp.db path>" "<your passphrase>"
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// Empty by default — the tool refuses to run at all until you replace this with your own
// hash (see "--init" above). Never fill this in on a copy of the file you might share.
const REQUIRED_PASSPHRASE_SHA256 = '';

function fail(msg) {
  console.error(`\n❌ ${msg}\n`);
  process.exit(1);
}
function sha256(s) { return crypto.createHash('sha256').update(s, 'utf8').digest('hex'); }

const args = process.argv.slice(2);
if (args[0] === '--init') {
  const passphrase = args[1];
  if (!passphrase) fail('الاستخدام: dev-unlock.js --init "عبارة سرّية تختارها"');
  console.log(`\nضع هذا السطر في أعلى نسختك المحلية من dev-unlock.js (لا تضعه في مستودع مشترك):\n`);
  console.log(`const REQUIRED_PASSPHRASE_SHA256 = '${sha256(passphrase)}';\n`);
  process.exit(0);
}

const [dbPathArg, passphraseArg] = args;
if (!dbPathArg || !passphraseArg) {
  console.log(`
الاستخدام:
  dev-unlock.js <مسار ملف erp.db> <عبارتك السرية>

لأول مرة، شغّل: dev-unlock.js --init "عبارتك" للحصول على السطر المطلوب تعديله في هذا الملف.
`);
  process.exit(1);
}

if (!REQUIRED_PASSPHRASE_SHA256) {
  fail('هذه الأداة غير مُفعّلة بعد على هذه النسخة من الملف — شغّل أولاً "dev-unlock.js --init <عبارتك>" واتبع التعليمات أعلى الملف.');
}
if (sha256(passphraseArg) !== REQUIRED_PASSPHRASE_SHA256) {
  fail('العبارة السرية غير صحيحة.');
}

const dbPath = path.resolve(dbPathArg);
if (!fs.existsSync(dbPath)) fail(`لم أجد ملف قاعدة البيانات في المسار:\n${dbPath}`);
if (!process.resourcesPath) {
  fail('يجب تشغيل هذا السكربت عبر الملف التنفيذي لبرنامج المحاسبة نفسه (ELECTRON_RUN_AS_NODE=1) — نفس طريقة reset-admin-password.js.');
}
const backendDir = path.join(process.resourcesPath, 'backend');
if (!fs.existsSync(backendDir)) fail(`لم أجد مجلد الخادم الخلفي داخل تثبيت البرنامج:\n${backendDir}`);

const backendRequire = require('module').createRequire(path.join(backendDir, 'package.json'));
let Database;
let bcrypt;
try {
  Database = backendRequire('better-sqlite3');
  bcrypt = backendRequire('bcryptjs');
} catch (err) {
  fail(`تعذّر تحميل الوحدات اللازمة من داخل تثبيت البرنامج: ${err.message}`);
}

const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const backupPath = `${dbPath}.before-dev-unlock-${stamp}.bak`;
fs.copyFileSync(dbPath, backupPath);
console.log(`✓ نسخة أمان قبل التعديل: ${backupPath}`);

const db = new Database(dbPath);
try {
  const admins = db.prepare("SELECT id, username FROM users WHERE role = 'admin' ORDER BY created_at").all();
  if (admins.length === 0) fail('لا يوجد أي حساب مدير (admin) في هذه القاعدة.');
  if (admins.length > 1) {
    console.log('\nيوجد أكثر من حساب مدير — سيُعاد تعيين الأول فقط (الأقدم) لتفادي تعارض اسم المستخدم "1" مع الباقين:');
    admins.forEach((a) => console.log(`   - ${a.username}`));
  }
  const target = admins[0];
  const hash = bcrypt.hashSync('1', 10);
  try {
    db.prepare('UPDATE users SET username = ?, password_hash = ?, must_change_password = 1 WHERE id = ?').run('1', hash, target.id);
  } catch (err) {
    if (String(err.message).includes('UNIQUE')) fail('يوجد مستخدم آخر اسمه "1" مسبقاً — غيّر اسمه أولاً، أو استخدم reset-admin-password.js بدل هذه الأداة.');
    throw err;
  }
  console.log(`\n✅ تم تعيين اسم المستخدم وكلمة المرور إلى "1" / "1" للحساب الذي كان اسمه: ${target.username || '(بدون اسم سابق)'}`);
  console.log('سيُطلب منك تغييرها فور الدخول (مفعّل تلقائياً). هذا إجراء طارئ فقط — لا تترك الحساب على هذه القيمة.');
} finally {
  db.close();
}
