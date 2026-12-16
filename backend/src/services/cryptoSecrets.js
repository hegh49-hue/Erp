// Reversible at-rest encryption for the one secret this app stores that must later be
// decrypted for actual use: the SMTP password (src/services/mailer.js). Everything else
// sensitive (user passwords, recovery codes) is one-way hashed via bcrypt instead — this file
// is deliberately only for things that genuinely need to come back out.
//
// The key is derived (via scrypt) from JWT_SECRET, which every deployment of this app already
// generates and persists once (electron/main.js writes it to jwt-secret.txt in userData; a
// plain `node src/server.js` deployment sets it in .env) — reusing it means no new secret file
// or install step, and it's exactly as install-specific/secret as everything else this app
// already protects with it.
const crypto = require('crypto');

const ALGO = 'aes-256-gcm';
const SALT = 'erp-smtp-secret-v1';

function getKey() {
  const secret = process.env.JWT_SECRET;
  if (!secret) throw new Error('JWT_SECRET غير مهيّأ — لا يمكن تشفير/فك تشفير الإعدادات الحساسة');
  return crypto.scryptSync(secret, SALT, 32);
}

/** Returns base64("iv:authTag:ciphertext") — a single opaque string safe to store in a text
 * column. `null`/empty input encrypts to `null` so "no password set" stays representable. */
function encryptSecret(plainText) {
  if (!plainText) return null;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(ALGO, getKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(String(plainText), 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return Buffer.concat([iv, authTag, ciphertext]).toString('base64');
}

function decryptSecret(encoded) {
  if (!encoded) return null;
  const buf = Buffer.from(encoded, 'base64');
  const iv = buf.subarray(0, 12);
  const authTag = buf.subarray(12, 28);
  const ciphertext = buf.subarray(28);
  const decipher = crypto.createDecipheriv(ALGO, getKey(), iv);
  decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}

module.exports = { encryptSecret, decryptSecret };
