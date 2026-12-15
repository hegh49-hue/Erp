// Emergency admin-password reset for an EXISTING installation of the desktop app that
// predates the password-recovery feature (no recovery code, no vendor-unlock option).
// Run this through the app's OWN installed executable acting as plain Node
// (ELECTRON_RUN_AS_NODE=1), so it reuses the exact better-sqlite3/bcryptjs copies already
// sitting next to the app — nothing new to install, no internet needed. See README.md in
// this folder for the full, non-technical, step-by-step instructions.
const fs = require('fs');
const path = require('path');

function fail(msg) {
  console.error(`\n❌ ${msg}\n`);
  process.exit(1);
}

const [, , dbPathArg, newPassword, emailArg] = process.argv;
if (!dbPathArg || !newPassword) {
  console.log(`
الاستخدام:
  reset-admin-password.js <مسار ملف erp.db> <كلمة المرور الجديدة> [البريد الإلكتروني]

مثال (استبدل المسار باسم المستخدم الصحيح على جهازك):
  reset-admin-password.js "C:\\Users\\Name\\AppData\\Roaming\\erp-desktop\\erp.db" "Temp1234!"

إن لم تُحدَّد البريد الإلكتروني، تُعاد تعيين كلمة المرور لكل حسابات المدير (admin) الموجودة.
راجع README.md في هذا المجلد للخطوات الكاملة قبل التشغيل.
`);
  process.exit(1);
}
if (newPassword.length < 8) fail('كلمة المرور الجديدة يجب ألا تقل عن 8 أحرف.');

const dbPath = path.resolve(dbPathArg);
if (!fs.existsSync(dbPath)) fail(`لم أجد ملف قاعدة البيانات في المسار:\n${dbPath}\n\nتأكد من نسخ المسار كاملاً كما يظهر في مستكشف الملفات (Explorer)، بين علامتي اقتباس.`);

if (!process.resourcesPath) {
  fail(
    'يجب تشغيل هذا السكربت عبر الملف التنفيذي لبرنامج المحاسبة نفسه (وليس عبر Node.js عادي مثبّت على الجهاز).\n' +
    'راجع README.md في هذا المجلد للأمر الصحيح بالضبط.'
  );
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

// Safety copy before touching anything — exactly the "خذ نسخة قبل التعديل" step, just
// enforced automatically so it can never be skipped by mistake.
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const backupPath = `${dbPath}.before-reset-${stamp}.bak`;
fs.copyFileSync(dbPath, backupPath);
console.log(`✓ تم أخذ نسخة أمان من الملف قبل أي تعديل في:\n  ${backupPath}`);

const db = new Database(dbPath);
try {
  const admins = emailArg
    ? db.prepare("SELECT id, email FROM users WHERE role = 'admin' AND email = ?").all(emailArg)
    : db.prepare("SELECT id, email FROM users WHERE role = 'admin'").all();
  if (admins.length === 0) fail(emailArg ? `لا يوجد حساب مدير بالبريد: ${emailArg}` : 'لا يوجد أي حساب مدير (admin) في هذه القاعدة.');

  const hash = bcrypt.hashSync(newPassword, 10);
  const update = db.prepare('UPDATE users SET password_hash = ? WHERE id = ?');
  const applyToAll = db.transaction((rows) => { for (const r of rows) update.run(hash, r.id); });
  applyToAll(admins);

  console.log(`\n✅ تم تغيير كلمة المرور بنجاح لـ ${admins.length} حساب مدير:`);
  admins.forEach((a) => console.log(`   - ${a.email}`));
  console.log(`\nكلمة المرور الجديدة: ${newPassword}`);
  console.log('افتح البرنامج الآن وسجّل الدخول بها، ثم غيّرها فوراً من داخل البرنامج إلى كلمة مرور تعرفها أنت فقط (الإعدادات → الأمان).');
  console.log('يُنصح أيضاً بتحديث البرنامج لأحدث إصدار — الإصدارات الحديثة تولّد رمز استرداد خاص بك لا تحتاج معه لهذه الأداة مستقبلاً.\n');
} finally {
  db.close();
}
