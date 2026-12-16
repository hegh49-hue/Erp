// Optional SMTP notification for admin password-reset requests — strictly best-effort. The
// in-app notification (badge + "طلبات استعادة كلمات المرور" list) is the real, always-available
// mechanism; this is just a convenience nudge when SMTP is configured and the internet happens
// to be reachable. It must never slow down or fail the request that triggers it, so every call
// here is time-boxed and swallows its own errors (logging them for main.log to pick up).
const nodemailer = require('nodemailer');
const { pool } = require('../db/pool');
const { decryptSecret } = require('./cryptoSecrets');

const SEND_TIMEOUT_MS = 8000;

async function getCompanySmtp() {
  const { rows } = await pool.query('SELECT * FROM companies ORDER BY created_at LIMIT 1');
  const company = rows[0];
  if (!company || !company.smtp_host || !company.smtp_port) return null;
  return company;
}

function buildTransport(company) {
  return nodemailer.createTransport({
    host: company.smtp_host,
    port: Number(company.smtp_port),
    secure: !!company.smtp_secure,
    auth: company.smtp_user ? { user: company.smtp_user, pass: decryptSecret(company.smtp_password_enc) || '' } : undefined,
    connectionTimeout: SEND_TIMEOUT_MS,
    greetingTimeout: SEND_TIMEOUT_MS,
    socketTimeout: SEND_TIMEOUT_MS,
  });
}

function withTimeout(promise, ms, label) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error(`انتهت المهلة أثناء ${label} (${ms}ms)`)), ms)),
  ]);
}

/** Never throws — logs and resolves to {ok:false, error} instead, so a caller can fire-and-forget
 * this without a try/catch, and a missing/unreachable SMTP server can never hang or fail the
 * request that triggered the email (e.g. a password-reset request being recorded). */
async function sendMail({ to, subject, text }) {
  try {
    const company = await getCompanySmtp();
    if (!company) return { ok: false, error: 'SMTP غير مهيّأ' };
    const transport = buildTransport(company);
    await withTimeout(
      transport.sendMail({ from: company.smtp_sender || company.smtp_user, to, subject, text }),
      SEND_TIMEOUT_MS,
      'إرسال البريد'
    );
    return { ok: true };
  } catch (err) {
    console.error(`mailer: فشل إرسال بريد إلى ${to}: ${err.message}`);
    return { ok: false, error: err.message };
  }
}

/** Fire-and-forget notification to every admin with an email on file — used right after a
 * regular user's password-reset request is recorded. Deliberately swallows all errors itself
 * (on top of sendMail's own safety) so a caller never needs to .catch() this. */
async function notifyAdminsOfResetRequest({ username, requestedAt }) {
  try {
    const company = await getCompanySmtp();
    if (!company) return;
    const { rows: admins } = await pool.query("SELECT email FROM users WHERE role = 'admin' AND is_active AND email IS NOT NULL AND email != ''");
    const subject = 'طلب استعادة كلمة مرور جديد';
    const text = `تم استلام طلب استعادة كلمة مرور من المستخدم: ${username}\nالوقت: ${requestedAt}\n\nراجع الطلب من داخل البرنامج: الإعدادات ← المستخدمون والصلاحيات ← طلبات استعادة كلمات المرور.\n\n(هذه رسالة تلقائية — لا تحتوي أي كلمة مرور)`;
    await Promise.all(admins.map((a) => sendMail({ to: a.email, subject, text })));
  } catch (err) {
    console.error(`mailer: notifyAdminsOfResetRequest: ${err.message}`);
  }
}

/** Whether an SMTP relay is configured at all — used to decide if the email-OTP admin-recovery
 * option should even be offered (it also still requires the admin account to have an email). */
async function isSmtpConfigured() {
  return !!(await getCompanySmtp());
}

module.exports = { sendMail, notifyAdminsOfResetRequest, isSmtpConfigured };
