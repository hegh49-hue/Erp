// Read-only diagnostic: lists every username on this installation, for when the admin no
// longer remembers which username their account was migrated to (see reset-admin-password.js
// in this same folder for actually resetting a password). Opens the database in readonly
// mode — this script can never modify anything, no backup needed before running it.
const fs = require('fs');
const path = require('path');

function fail(msg) {
  console.error(`\n❌ ${msg}\n`);
  process.exit(1);
}

const [, , dbPathArg] = process.argv;
if (!dbPathArg) {
  console.log(`
الاستخدام:
  list-users.js <مسار ملف erp.db>

مثال:
  list-users.js "C:\\Users\\Name\\AppData\\Roaming\\erp-desktop\\erp.db"

هذا السكربت للقراءة فقط — لا يغيّر أي شيء في قاعدة البيانات.
`);
  process.exit(1);
}

const dbPath = path.resolve(dbPathArg);
if (!fs.existsSync(dbPath)) fail(`لم أجد ملف قاعدة البيانات في المسار:\n${dbPath}\n\nتأكد من نسخ المسار كاملاً كما يظهر في مستكشف الملفات (Explorer)، بين علامتي اقتباس.`);

if (!process.resourcesPath) {
  fail(
    'يجب تشغيل هذا السكربت عبر الملف التنفيذي لبرنامج المحاسبة نفسه (وليس عبر Node.js عادي مثبّت على الجهاز).\n' +
    'راجع README.md في مجلد reset-admin-password للأمر الصحيح بالضبط (نفس طريقة التشغيل تماماً).'
  );
}
const backendDir = path.join(process.resourcesPath, 'backend');
if (!fs.existsSync(backendDir)) fail(`لم أجد مجلد الخادم الخلفي داخل تثبيت البرنامج:\n${backendDir}`);

const backendRequire = require('module').createRequire(path.join(backendDir, 'package.json'));
let Database;
try {
  Database = backendRequire('better-sqlite3');
} catch (err) {
  fail(`تعذّر تحميل الوحدات اللازمة من داخل تثبيت البرنامج: ${err.message}`);
}

const db = new Database(dbPath, { readonly: true });
try {
  const rows = db.prepare('SELECT username, email, full_name, role, is_active FROM users ORDER BY role, username').all();
  if (rows.length === 0) { console.log('\nلا يوجد أي مستخدمين في هذه القاعدة.\n'); process.exit(0); }
  console.log('\nالمستخدمون الموجودون في هذه القاعدة:\n');
  rows.forEach((r) => {
    const uname = r.username || '(بدون اسم مستخدم — نسخة قديمة جداً، راجع البريد بدلاً منه)';
    console.log(`  اسم المستخدم: ${uname}  |  الاسم: ${r.full_name}  |  الدور: ${r.role}  |  مفعّل: ${r.is_active ? 'نعم' : 'لا'}${r.email ? `  |  البريد: ${r.email}` : ''}`);
  });
  console.log('\nاستخدم اسم المستخدم أعلاه (لحساب role=admin) مع reset-admin-password.js لتعيين كلمة مرور جديدة إن احتجت.\n');
} finally {
  db.close();
}
