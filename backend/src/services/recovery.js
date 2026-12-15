const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { ApiError } = require('../middleware/asyncHandler');
const { VENDOR_RECOVERY_PUBLIC_KEY_PEM } = require('../config/vendorRecoveryPublicKey');

// Excludes visually-ambiguous characters (0/O, 1/I/L) — this code gets hand-copied onto
// paper and read back under a cashier-station's lighting, so every character has to be
// unambiguous at a glance.
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const CODE_GROUPS = 5;
const CODE_GROUP_LEN = 4;

function randomRecoveryCode() {
  const groups = [];
  for (let g = 0; g < CODE_GROUPS; g += 1) {
    let group = '';
    for (let i = 0; i < CODE_GROUP_LEN; i += 1) group += ALPHABET[crypto.randomInt(ALPHABET.length)];
    groups.push(group);
  }
  return groups.join('-');
}

/** Generates a fresh recovery code for `userId`, stores only its bcrypt hash, and clears
 * any prior lockout — called at first setup, whenever a new admin is created, and again
 * every time a recovery flow successfully resets a password (the old code, having just
 * been used or bypassed, should never remain valid). Returns the plaintext code —
 * the ONLY time it ever exists outside the admin's own memory/paper copy. */
async function generateAndStoreRecoveryCode(client, userId) {
  const code = randomRecoveryCode();
  const hash = await bcrypt.hash(code, 10);
  await client.query(
    `UPDATE users SET recovery_code_hash = $1, recovery_code_set_at = $2, recovery_failed_attempts = 0, recovery_locked_until = NULL WHERE id = $3`,
    [hash, new Date().toISOString(), userId]
  );
  return code;
}

async function logSecurityEvent(client, { eventType, userId, email, detail }) {
  await client.query(
    `INSERT INTO security_audit_log (event_type, user_id, email, detail) VALUES ($1,$2,$3,$4)`,
    [eventType, userId || null, email || null, detail || null]
  );
}

const LOCKOUT_THRESHOLD = 5;
const LOCKOUT_MINUTES = 15;

function isLocked(user) {
  return !!(user.recovery_locked_until && new Date(user.recovery_locked_until).getTime() > Date.now());
}

/** Records one more wrong recovery-code attempt against `user`, locking further attempts
 * out for LOCKOUT_MINUTES once LOCKOUT_THRESHOLD is reached — a brute force over the
 * ~32^20-combination code space is already infeasible, but a locked-out cashier-station
 * shouldn't be hammerable either. */
async function registerFailedAttempt(client, user) {
  const attempts = (user.recovery_failed_attempts || 0) + 1;
  const lockedUntil = attempts >= LOCKOUT_THRESHOLD ? new Date(Date.now() + LOCKOUT_MINUTES * 60000).toISOString() : null;
  await client.query('UPDATE users SET recovery_failed_attempts = $1, recovery_locked_until = $2 WHERE id = $3', [attempts, lockedUntil, user.id]);
  return { attempts, locked: !!lockedUntil };
}

// ---------- Device identity (what a vendor-unlock challenge is bound to) ----------
async function getOrCreateDeviceId(client) {
  const { rows } = await client.query('SELECT * FROM companies ORDER BY created_at LIMIT 1');
  const company = rows[0];
  if (!company) {
    const deviceId = crypto.randomUUID();
    await client.query('INSERT INTO companies (device_id) VALUES ($1)', [deviceId]);
    return deviceId;
  }
  if (company.device_id) return company.device_id;
  const deviceId = crypto.randomUUID();
  await client.query('UPDATE companies SET device_id = $1 WHERE id = $2', [deviceId, company.id]);
  return deviceId;
}

// ---------- Vendor challenge/response (Ed25519) ----------
// The app only ever holds the PUBLIC key (vendorRecoveryPublicKey.js) — it can verify a
// signature but could never produce one, so there is no secret inside this codebase that
// would let anyone but the vendor (holding the private key offline) generate a valid
// unlock code. See tools/vendor-recovery-tool/.
function vendorRecoveryAvailable() {
  return !!VENDOR_RECOVERY_PUBLIC_KEY_PEM;
}

const CHALLENGE_TTL_MINUTES = 30;

/** Issues a fresh, single-use, device-bound challenge for `userId` and returns the exact
 * string the admin copies and sends to the vendor. Encoding is base64url(JSON), so it's
 * one plain-text blob to copy/paste — nothing to type character-by-character. */
async function issueVendorChallenge(client, userId) {
  const deviceId = await getOrCreateDeviceId(client);
  const nonce = crypto.randomBytes(16).toString('base64url');
  const exp = Date.now() + CHALLENGE_TTL_MINUTES * 60000;
  // Routine cleanup, not a security control — the DB row's own expires_at is what's
  // actually checked on redemption.
  await client.query('DELETE FROM recovery_challenges WHERE expires_at < $1', [new Date().toISOString()]);
  await client.query(
    `INSERT INTO recovery_challenges (nonce, device_id, user_id, expires_at) VALUES ($1,$2,$3,$4)`,
    [nonce, deviceId, userId, new Date(exp).toISOString()]
  );
  const payload = { v: 1, deviceId, nonce, exp };
  return { challenge: Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url'), expiresAt: new Date(exp).toISOString() };
}

/** Verifies a vendor-signed unlock code (`<challenge>.<signature>`, both base64url) and, if
 * everything checks out — signature, device match, not expired, not already used — marks
 * the challenge consumed and returns the user id it was issued for. Throws a generic
 * ApiError for every failure mode so the client never learns *why* a bad code failed. */
async function verifyVendorUnlockCode(client, unlockCode) {
  if (!vendorRecoveryAvailable()) throw new ApiError(400, 'ميزة فتح المورّد غير مفعّلة على هذا الإصدار من البرنامج');
  const raw = String(unlockCode || '').trim();
  const lastDot = raw.lastIndexOf('.');
  if (lastDot <= 0 || lastDot === raw.length - 1) throw new ApiError(400, 'رمز الفتح غير صالح');
  const challengePart = raw.slice(0, lastDot);
  const sigPart = raw.slice(lastDot + 1);

  let sig;
  let publicKey;
  try {
    sig = Buffer.from(sigPart, 'base64url');
    publicKey = crypto.createPublicKey(VENDOR_RECOVERY_PUBLIC_KEY_PEM);
  } catch {
    throw new ApiError(400, 'رمز الفتح غير صالح');
  }
  const signatureOk = crypto.verify(null, Buffer.from(challengePart, 'utf8'), publicKey, sig);
  if (!signatureOk) throw new ApiError(400, 'رمز الفتح غير صالح');

  let payload;
  try { payload = JSON.parse(Buffer.from(challengePart, 'base64url').toString('utf8')); } catch { throw new ApiError(400, 'رمز الفتح غير صالح'); }
  if (!payload || payload.v !== 1 || !payload.nonce || !payload.deviceId) throw new ApiError(400, 'رمز الفتح غير صالح');
  if (Date.now() > Number(payload.exp)) throw new ApiError(400, 'انتهت صلاحية رمز الفتح');

  const { rows } = await client.query('SELECT * FROM recovery_challenges WHERE nonce = $1', [payload.nonce]);
  const challengeRow = rows[0];
  if (!challengeRow) throw new ApiError(400, 'رمز الفتح غير صالح');
  if (challengeRow.used_at) throw new ApiError(400, 'تم استخدام رمز الفتح هذا من قبل');
  if (new Date(challengeRow.expires_at).getTime() < Date.now()) throw new ApiError(400, 'انتهت صلاحية رمز الفتح');

  const deviceId = await getOrCreateDeviceId(client);
  if (challengeRow.device_id !== deviceId || challengeRow.device_id !== payload.deviceId) {
    throw new ApiError(400, 'رمز الفتح صادر لجهاز آخر');
  }

  await client.query('UPDATE recovery_challenges SET used_at = $1 WHERE id = $2', [new Date().toISOString(), challengeRow.id]);
  return challengeRow.user_id;
}

module.exports = {
  generateAndStoreRecoveryCode,
  logSecurityEvent,
  registerFailedAttempt,
  isLocked,
  LOCKOUT_MINUTES,
  getOrCreateDeviceId,
  vendorRecoveryAvailable,
  issueVendorChallenge,
  verifyVendorUnlockCode,
};
