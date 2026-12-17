#!/usr/bin/env node
// Vendor-side tool for licensing + owner/support access codes (the four-tier access model
// in backend/src/services/licensing.js + vendorAccess.js). Zero npm dependencies on purpose
// — only Node's built-in crypto/fs/readline/path — so it runs on any plain Node install on
// the vendor's own machine, completely offline, with nothing to `npm install` and nothing
// that could itself be tampered with via a dependency. Mirrors tools/vendor-recovery-tool's
// established pattern.
//
// Full instructions: README.md in this folder. Short version:
//   node vendor-license-tool.js generate-root-keypair
//   node vendor-license-tool.js init-registry --registry customers.enc
//   node vendor-license-tool.js issue-license --root-key private-key.pem --registry customers.enc ...
//   node vendor-license-tool.js generate-access-code --registry customers.enc --license-id LIC-... --level owner --scope full
//   node vendor-license-tool.js list-customers --registry customers.enc
//   node vendor-license-tool.js expiring-soon --registry customers.enc

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const readline = require('readline');

function fail(msg) { console.error(`\n❌ ${msg}\n`); process.exit(1); }

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) { args[key] = next; i += 1; } else { args[key] = true; }
    } else { args._.push(a); }
  }
  return args;
}

// One shared interface for the whole process, lazily created, for the genuinely-interactive
// (TTY) case only.
let sharedRl = null;
function getSharedRl() {
  if (!sharedRl) sharedRl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return sharedRl;
}

// Non-TTY (piped/scripted) input is read whole, up front, and consumed one line per call —
// calling rl.question() repeatedly against already-buffered piped input is unreliable: if
// the stream delivers every line before a question is pending for all of them, readline
// fires 'line' for each as it arrives, and any line that arrives before the NEXT question()
// call is listening is silently dropped (confirmed directly: a second sequential question()
// over two already-piped lines never resolves). Reading everything first and shifting a
// plain array sidesteps that race entirely.
let nonTtyLines = null;
function getNonTtyLines() {
  if (nonTtyLines === null) {
    let raw = '';
    try { raw = fs.readFileSync(0, 'utf8'); } catch { raw = ''; }
    nonTtyLines = raw.split('\n');
  }
  return nonTtyLines;
}

function askLine(question, { hidden } = {}) {
  return new Promise((resolve) => {
    // Hidden input needs an actual TTY to go into raw mode — piped/non-interactive stdin
    // (e.g. a script feeding the passphrase, or a test) falls back to a plain visible
    // prompt instead of crashing.
    if (!hidden || !process.stdin.isTTY) {
      process.stdout.write(question);
      const lines = getNonTtyLines();
      const answer = lines.length ? lines.shift() : '';
      console.log(answer);
      resolve(answer);
      return;
    }
    // Minimal hidden-input prompt (passphrase) — no external dependency.
    process.stdout.write(question);
    const stdin = process.stdin;
    stdin.resume();
    stdin.setRawMode(true);
    let input = '';
    const onData = (char) => {
      char = char.toString('utf8');
      if (char === '\n' || char === '\r' || char === '\u0004') {
        stdin.setRawMode(false); stdin.pause(); stdin.removeListener('data', onData);
        process.stdout.write('\n');
        resolve(input);
      } else if (char === '\u0003') { process.exit(1); }
      else if (char === '\u007f') { input = input.slice(0, -1); }
      else { input += char; }
    };
    stdin.on('data', onData);
  });
}

// ---------- Encrypted registry (customers.enc): AES-256-GCM over the whole JSON blob ----------
function deriveKey(passphrase, salt) { return crypto.scryptSync(passphrase, salt, 32); }

function loadRegistry(filePath, passphrase) {
  const raw = fs.readFileSync(filePath);
  const salt = raw.subarray(0, 16);
  const iv = raw.subarray(16, 28);
  const authTag = raw.subarray(28, 44);
  const ciphertext = raw.subarray(44);
  const key = deriveKey(passphrase, salt);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(authTag);
  let plaintext;
  try {
    plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  } catch { fail('كلمة المرور غير صحيحة، أو أن ملف السجل تالف.'); }
  return JSON.parse(plaintext);
}
function saveRegistry(filePath, passphrase, data) {
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const key = deriveKey(passphrase, salt);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(data), 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  fs.writeFileSync(filePath, Buffer.concat([salt, iv, authTag, ciphertext]), { mode: 0o600 });
}

// ---------- generate-root-keypair ----------
function cmdGenerateRootKeypair(args) {
  const outDir = path.resolve(args.out || '.');
  const privPath = path.join(outDir, 'license-root-private-key.pem');
  const pubPath = path.join(outDir, 'license-root-public-key.pem');
  if (fs.existsSync(privPath)) {
    fail(`يوجد ملف مفتاح جذري خاص في هذا المسار مسبقاً:\n  ${privPath}\nتوليد مفتاح جديد يُبطل كل التراخيص الموقَّعة بالمفتاح القديم فور تحديث البرنامج بالمفتاح العام الجديد — راجع "كيف أدوّر المفتاح؟" في README.md قبل المتابعة. احذف الملف يدوياً إن كنت متأكداً.`);
  }
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(privPath, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  fs.writeFileSync(pubPath, publicKey.export({ type: 'spki', format: 'pem' }));
  console.log(`
✅ تم توليد المفتاح الجذري (يُستخدم لتوقيع كل ملفات التراخيص — وليس رموز الدخول نفسها، فكل عميل له مفتاحه الخاص).

المفتاح الخاص — لا تشاركه مع أحد، ولا ترفعه لأي مستودع:
  ${privPath}

المفتاح العام — هذا فقط ما يُضمَّن في البرنامج:
  ${pubPath}

الخطوة التالية (مرة واحدة):
  1) افتح backend/src/config/licenseRootPublicKey.js في كود البرنامج.
  2) الصق محتوى الملف أعلاه كقيمة LICENSE_ROOT_PUBLIC_KEY_PEM.
  3) أعد بناء/إصدار البرنامج ودمجه.

⚠ احفظ المفتاح الخاص في مكان آمن خارج أي مستودع كود — راجع README.md لهذا المجلد
   لتفاصيل التخزين الآمن وخطة الطوارئ إن ضاع أو سُرق.
`);
}

// ---------- init-registry ----------
async function cmdInitRegistry(args) {
  const registryPath = path.resolve(args.registry || 'customers.enc');
  if (fs.existsSync(registryPath)) fail(`يوجد ملف سجل في هذا المسار مسبقاً:\n  ${registryPath}`);
  const pass1 = await askLine('كلمة مرور جديدة لتشفير سجل العملاء: ', { hidden: true });
  const pass2 = await askLine('أعد كتابتها للتأكيد: ', { hidden: true });
  if (!pass1 || pass1 !== pass2) fail('كلمتا المرور غير متطابقتين أو فارغتان.');
  saveRegistry(registryPath, pass1, { customers: [] });
  console.log(`\n✅ تم إنشاء سجل عملاء مشفّر جديد:\n  ${registryPath}\n\n⚠ لا توجد طريقة لاستعادة هذا السجل إن نسيت كلمة المرور — احتفظ بها في مكان آمن (مدير كلمات مرور).\n`);
}

// ---------- issue-license ----------
async function cmdIssueLicense(args) {
  if (!args['root-key']) fail('حدد مسار المفتاح الجذري الخاص: --root-key license-root-private-key.pem');
  if (!args.registry) fail('حدد مسار سجل العملاء: --registry customers.enc');
  const required = ['customer-name', 'license-id', 'subscription-start', 'subscription-end'];
  for (const r of required) if (!args[r]) fail(`الوسيط --${r} مطلوب`);

  const rootPrivPath = path.resolve(args['root-key']);
  if (!fs.existsSync(rootPrivPath)) fail(`لم أجد المفتاح الجذري الخاص:\n  ${rootPrivPath}`);
  const rootPrivateKey = crypto.createPrivateKey(fs.readFileSync(rootPrivPath, 'utf8'));

  const registryPath = path.resolve(args.registry);
  if (!fs.existsSync(registryPath)) fail(`لم أجد سجل العملاء:\n  ${registryPath}\nأنشئه أولاً بـ init-registry.`);
  const passphrase = await askLine('كلمة مرور سجل العملاء: ', { hidden: true });
  const registry = loadRegistry(registryPath, passphrase);
  if (registry.customers.some((c) => c.licenseId === args['license-id'])) {
    fail(`يوجد عميل بنفس رقم الترخيص "${args['license-id']}" في السجل مسبقاً — استخدم رقماً مختلفاً، أو عدّل العميل الحالي يدوياً إن كان هذا تجديداً (ستحتاج توليد ترخيص جديد بنفس رقم الترخيص، وهو مسموح — النظام يستبدل الترخيص النشط تلقائياً عند التفعيل).`);
  }

  const customerKeypair = crypto.generateKeyPairSync('ed25519');
  const customerPublicKeyPem = customerKeypair.publicKey.export({ type: 'spki', format: 'pem' });
  const customerPrivateKeyPem = customerKeypair.privateKey.export({ type: 'pkcs8', format: 'pem' });

  const deviceIds = args['device-ids'] ? String(args['device-ids']).split(',').map((s) => s.trim()).filter(Boolean) : [];
  const enabledModules = args.modules ? String(args.modules).split(',').map((s) => s.trim()).filter(Boolean) : ['*'];
  const supportAccessMode = args['support-mode'] === 'challenge' ? 'challenge_always' : 'anytime_during_subscription';
  const expiryBehavior = args['expiry-behavior'] === 'continue' ? 'continue_limited' : 'read_only_after_grace';

  const payload = {
    v: 1,
    licenseId: args['license-id'],
    customerName: args['customer-name'],
    deviceIds,
    enabledModules,
    maxUsers: args['max-users'] ? Number(args['max-users']) : null,
    maxBranches: args['max-branches'] ? Number(args['max-branches']) : null,
    subscriptionStart: args['subscription-start'],
    subscriptionEnd: args['subscription-end'],
    supportAccessMode,
    expiryBehavior,
    gracePeriodDays: args['grace-days'] ? Number(args['grace-days']) : 30,
    customerPublicKeyPem,
    issuedAt: new Date().toISOString(),
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = crypto.sign(null, Buffer.from(payloadB64, 'utf8'), rootPrivateKey);
  const licenseFile = `${payloadB64}.${signature.toString('base64url')}`;

  const outPath = path.resolve(`${args['license-id']}.lic`);
  fs.writeFileSync(outPath, licenseFile);

  registry.customers.push({
    licenseId: args['license-id'], customerName: args['customer-name'], deviceIds, enabledModules,
    maxUsers: payload.maxUsers, maxBranches: payload.maxBranches,
    subscriptionStart: payload.subscriptionStart, subscriptionEnd: payload.subscriptionEnd,
    supportAccessMode, expiryBehavior, gracePeriodDays: payload.gracePeriodDays,
    customerPublicKeyPem, customerPrivateKeyPem,
    installedVersion: null, lastContactAt: null, createdAt: new Date().toISOString(),
  });
  saveRegistry(registryPath, passphrase, registry);

  console.log(`
✅ تم إصدار الترخيص "${args['license-id']}" للعميل "${args['customer-name']}".

ملف الترخيص (أرسله للعميل ليلصقه أو يرفعه في الإعدادات ← النظام ← الاشتراك والترخيص):
  ${outPath}

تم حفظ مفتاح هذا العميل الخاص (مشفَّراً) في سجل العملاء — ستحتاجه لاحقاً لتوليد رموز دخول
لهذا العميل تحديداً عبر generate-access-code. لا يصلح أي رمز دخول تولّده لعميل آخر.
`);
}

// ---------- generate-access-code ----------
async function cmdGenerateAccessCode(args) {
  if (!args.registry) fail('حدد مسار سجل العملاء: --registry customers.enc');
  if (!args['license-id']) fail('حدد رقم الترخيص: --license-id LIC-...');
  if (!['owner', 'support'].includes(args.level)) fail('حدد المستوى: --level owner أو --level support');
  if (!['read', 'read_config', 'full'].includes(args.scope)) fail('حدد النطاق: --scope read أو read_config أو full');

  const registryPath = path.resolve(args.registry);
  const passphrase = await askLine('كلمة مرور سجل العملاء: ', { hidden: true });
  const registry = loadRegistry(registryPath, passphrase);
  const customer = registry.customers.find((c) => c.licenseId === args['license-id']);
  if (!customer) fail(`لا يوجد عميل بهذا الرقم في السجل: ${args['license-id']}`);

  const durationHours = Math.min(24, Number(args['duration-hours']) || 2);
  const issuedAt = Date.now();
  const expiresAt = issuedAt + durationHours * 3600 * 1000;

  let challengeNonce;
  if (args.challenge) {
    let challengePayload;
    try { challengePayload = JSON.parse(Buffer.from(String(args.challenge).trim(), 'base64url').toString('utf8')); }
    catch { fail('نص رقم التحدي غير صالح — تأكد من نسخه كاملاً.'); }
    if (!challengePayload?.nonce) fail('نص رقم التحدي غير صالح.');
    challengeNonce = challengePayload.nonce;
    console.log(`\nرقم التحدي صالح حتى: ${new Date(challengePayload.exp).toLocaleString()}\n`);
  }

  const payload = {
    v: 1, licenseId: args['license-id'], level: args.level, scope: args.scope,
    issuedTo: args['issued-to'] || null, issuedAt, expiresAt,
    ...(challengeNonce ? { challengeNonce } : {}),
  };
  const customerPrivateKey = crypto.createPrivateKey(customer.customerPrivateKeyPem);
  const payloadB64 = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = crypto.sign(null, Buffer.from(payloadB64, 'utf8'), customerPrivateKey);
  const accessCode = `${payloadB64}.${signature.toString('base64url')}`;

  console.log(`
✅ رمز دخول جاهز للعميل "${customer.customerName}" (${args['license-id']}) — المستوى: ${args.level === 'owner' ? 'مالك البرنامج' : 'الدعم الفني'}، النطاق: ${args.scope}.
صالح حتى: ${new Date(expiresAt).toLocaleString()} (${durationHours} ساعة)
${challengeNonce ? 'مرتبط برقم التحدي الذي أرسله العميل — أعطه هذا الرمز مع رقم التحدي نفسه ليلصقهما معاً في شاشة "دخول المورّد".' : ''}

${accessCode}
`);
}

// ---------- list-customers / expiring-soon ----------
async function cmdListCustomers(args, { onlyExpiringWithinDays } = {}) {
  if (!args.registry) fail('حدد مسار سجل العملاء: --registry customers.enc');
  const registryPath = path.resolve(args.registry);
  const passphrase = await askLine('كلمة مرور سجل العملاء: ', { hidden: true });
  const registry = loadRegistry(registryPath, passphrase);
  const now = Date.now();
  let rows = registry.customers.map((c) => ({
    ...c, daysUntilExpiry: Math.ceil((new Date(`${c.subscriptionEnd}T23:59:59Z`).getTime() - now) / 86400000),
  }));
  if (onlyExpiringWithinDays !== undefined) rows = rows.filter((c) => c.daysUntilExpiry >= 0 && c.daysUntilExpiry <= onlyExpiringWithinDays);
  if (rows.length === 0) { console.log('\nلا يوجد عملاء لعرضهم.\n'); return; }
  console.log('');
  rows.forEach((c) => {
    console.log(`  ${c.licenseId}  |  ${c.customerName}  |  ينتهي: ${c.subscriptionEnd} (${c.daysUntilExpiry} يوماً)  |  النسخة المثبَّتة: ${c.installedVersion || 'غير معروفة'}  |  آخر تواصل: ${c.lastContactAt || 'لا يوجد'}`);
  });
  console.log('');
}

function printUsage() {
  console.log(`
أداة المورّد — التراخيص ومستويات دخول المالك/الدعم الفني (نظام المحاسبة ونقاط البيع)
تعمل بالكامل محلياً دون إنترنت، بدون أي اعتماديات خارجية. راجع README.md للتفاصيل الكاملة.

الأوامر:
  generate-root-keypair [--out <مجلد>]
  init-registry --registry <ملف>
  issue-license --root-key <ملف> --registry <ملف> --customer-name "..." --license-id LIC-...
                --subscription-start YYYY-MM-DD --subscription-end YYYY-MM-DD
                [--max-users N] [--max-branches N] [--device-ids id1,id2]
                [--support-mode anytime|challenge] [--expiry-behavior continue|readonly] [--grace-days N]
  generate-access-code --registry <ملف> --license-id LIC-... --level owner|support --scope read|read_config|full
                [--duration-hours N] [--issued-to "اسم"] [--challenge "<نص رقم التحدي>"]
  list-customers --registry <ملف>
  expiring-soon --registry <ملف> [--within-days 60]
`);
}

async function main() {
  const [, , cmd, ...rest] = process.argv;
  const args = parseArgs(rest);
  if (cmd === 'generate-root-keypair') return cmdGenerateRootKeypair(args);
  if (cmd === 'init-registry') return cmdInitRegistry(args);
  if (cmd === 'issue-license') return cmdIssueLicense(args);
  if (cmd === 'generate-access-code') return cmdGenerateAccessCode(args);
  if (cmd === 'list-customers') return cmdListCustomers(args);
  if (cmd === 'expiring-soon') return cmdListCustomers(args, { onlyExpiringWithinDays: Number(args['within-days']) || 60 });
  printUsage();
  process.exit(cmd ? 1 : 0);
}

main().finally(() => { if (sharedRl) sharedRl.close(); });
