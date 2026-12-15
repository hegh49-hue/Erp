#!/usr/bin/env node
// Vendor-side tool for the desktop app's admin-password recovery feature.
// Zero npm dependencies on purpose — only Node's built-in `crypto`/`fs`/`readline` — so it
// runs on any plain Node install on the vendor's own machine, completely offline, with
// nothing to `npm install` and nothing that could itself be tampered with via a dependency.
//
// Full instructions: README.md in this folder. Short version:
//   node vendor-tool.js generate-keypair        (once, ever — see README before running this)
//   node vendor-tool.js unlock --key private-key.pem

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const readline = require('readline');

function printUsage() {
  console.log(`
أداة المورّد — استرداد كلمة مرور المدير (نظام المحاسبة ونقاط البيع)
تعمل بالكامل محلياً دون إنترنت، بدون أي اعتماديات خارجية.

الأوامر:

  node vendor-tool.js generate-keypair [--out <مجلد>]
      يولّد زوج مفاتيح Ed25519 جديد (مرة واحدة فقط لكل نسخة من البرنامج — اقرأ README.md
      أولاً). يحفظ المفتاح الخاص محلياً في private-key.pem ويطبع المفتاح العام لتضمينه
      في كود البرنامج قبل البناء.

  node vendor-tool.js unlock --key <مسار المفتاح الخاص> [--challenge "<نص>"]
      يطلب منك لصق "رمز التحدي" الذي أرسله العميل (أو يأخذه من --challenge)، ويعرض معلومات
      مختصرة عنه (الجهاز، الصلاحية) لتتأكد قبل التوقيع، ثم ينتج "رمز الفتح" تعطيه للعميل.
      رمز الفتح صالح مرة واحدة فقط ولهذا الجهاز بالذات، ولا يعمل بعد انتهاء صلاحية التحدي.
`);
}

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) { args[key] = next; i += 1; } else { args[key] = true; }
    } else {
      args._.push(a);
    }
  }
  return args;
}

function fail(msg) {
  console.error(`\n❌ ${msg}\n`);
  process.exit(1);
}

function cmdGenerateKeypair(args) {
  const outDir = path.resolve(args.out || '.');
  const privPath = path.join(outDir, 'private-key.pem');
  const pubPath = path.join(outDir, 'public-key.pem');
  if (fs.existsSync(privPath)) {
    fail(`يوجد ملف مفتاح خاص في هذا المسار مسبقاً:\n  ${privPath}\nإن ولّدت مفتاحاً جديداً فستُبطل كل نُسخ البرنامج المبنية بالمفتاح العام القديم من استخدام ميزة فتح المورّد، حتى تُحدَّث لإصدار جديد بالمفتاح العام الجديد. احذف الملف يدوياً إن كنت متأكداً من رغبتك بالاستمرار.`);
  }

  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const privatePem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  const publicPem = publicKey.export({ type: 'spki', format: 'pem' });

  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(privPath, privatePem, { mode: 0o600 });
  fs.writeFileSync(pubPath, publicPem);

  console.log(`
✅ تم توليد زوج مفاتيح جديد.

المفتاح الخاص (private-key.pem) — لا تشاركه مع أحد، ولا ترفعه لأي مستودع كود أو سحابة عامة:
  ${privPath}

المفتاح العام (public-key.pem) — هذا فقط ما يُضمَّن في البرنامج:
  ${pubPath}

الخطوة التالية (مرة واحدة):
  1) افتح backend/src/config/vendorRecoveryPublicKey.js في كود البرنامج.
  2) الصق محتوى public-key.pem كقيمة VENDOR_RECOVERY_PUBLIC_KEY_PEM.
  3) أعد بناء/إصدار البرنامج ودمجه — من تلك اللحظة تعمل ميزة "فتح المورّد" على كل الأجهزة
     التي تُحدَّث لهذا الإصدار أو ما بعده.

⚠ احتفظ بنسخة من private-key.pem في مكان آمن (قرص خارجي مشفّر، مدير كلمات مرور، خزنة...).
   إن ضاع هذا الملف فلا توجد طريقة لاستعادته أو إعادة توليده بنفس القيمة — راجع قسم
   "ماذا يحدث إن ضاع المفتاح الخاص؟" في README.md لهذا المجلد.
`);
}

function askLine(question) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => rl.question(question, (answer) => { rl.close(); resolve(answer); }));
}

async function cmdUnlock(args) {
  if (!args.key) fail('حدد مسار المفتاح الخاص: --key private-key.pem');
  const keyPath = path.resolve(String(args.key));
  if (!fs.existsSync(keyPath)) fail(`لم أجد ملف المفتاح الخاص:\n  ${keyPath}`);
  let privateKey;
  try {
    privateKey = crypto.createPrivateKey(fs.readFileSync(keyPath, 'utf8'));
  } catch (err) {
    fail(`تعذّرت قراءة المفتاح الخاص: ${err.message}`);
  }

  let challenge = typeof args.challenge === 'string' ? args.challenge.trim() : '';
  if (!challenge) {
    challenge = (await askLine('\nالصق نص "رمز التحدي" الذي أرسله العميل ثم اضغط Enter:\n> ')).trim();
  }
  if (!challenge) fail('لم يتم إدخال رمز تحدٍّ.');

  let payload;
  try {
    payload = JSON.parse(Buffer.from(challenge, 'base64url').toString('utf8'));
  } catch {
    fail('هذا النص لا يبدو رمز تحدٍّ صالحاً — تأكد أنك نسخته كاملاً دون نقص أو أسطر إضافية.');
  }
  if (!payload || payload.v !== 1 || !payload.deviceId || !payload.nonce || !payload.exp) {
    fail('هذا النص لا يبدو رمز تحدٍّ صالحاً لهذا الإصدار من الأداة.');
  }

  const expDate = new Date(payload.exp);
  const expired = Date.now() > payload.exp;
  console.log(`
معلومات رمز التحدي (تحقّق منها مع العميل قبل المتابعة):
  معرّف الجهاز : ${payload.deviceId}
  صالح حتى      : ${expDate.toLocaleString()} ${expired ? '  ⚠ منتهي الصلاحية بالفعل — لن يعمل رمز الفتح' : ''}
`);
  if (expired) {
    const proceed = (await askLine('الرمز منتهي الصلاحية وسيُرفض من البرنامج على أي حال. متابعة التوقيع رغم ذلك؟ (y/N): ')).trim().toLowerCase();
    if (proceed !== 'y') process.exit(1);
  }

  // Sign the EXACT string the customer pasted — not a re-serialized copy — so the app's
  // verification (which checks the signature against the raw challenge text) always matches.
  const signature = crypto.sign(null, Buffer.from(challenge, 'utf8'), privateKey);
  const unlockCode = `${challenge}.${signature.toString('base64url')}`;

  console.log(`✅ رمز الفتح جاهز — أعطه للعميل ليلصقه في شاشة "نسيت كلمة المرور؟ ← لا أملك الرمز":\n`);
  console.log(unlockCode);
  console.log('\n(صالح لمرة واحدة فقط ولهذا الجهاز بالذات، ولا يعمل بعد انتهاء صلاحية رمز التحدي أعلاه)\n');
}

async function main() {
  const [, , cmd, ...rest] = process.argv;
  const args = parseArgs(rest);
  if (cmd === 'generate-keypair') return cmdGenerateKeypair(args);
  if (cmd === 'unlock') return cmdUnlock(args);
  printUsage();
  process.exit(cmd ? 1 : 0);
}

main();
