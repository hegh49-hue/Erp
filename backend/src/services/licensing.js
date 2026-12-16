// Signed license files: verification, activation, and the derived subscription status the
// "الاشتراك والترخيص" settings screen and the forced-read-only gate both read from. See
// config/licenseRootPublicKey.js for why one embedded root key here is safe even though
// every customer gets their own distinct key for the separate access-code mechanism
// (services/vendorAccess.js) — this key only ever verifies "the vendor issued this file",
// never a specific customer's support session.
const crypto = require('crypto');
const { ApiError } = require('../middleware/asyncHandler');
const { LICENSE_ROOT_PUBLIC_KEY_PEM } = require('../config/licenseRootPublicKey');
const { getOrCreateDeviceId } = require('./recovery');

function licensingAvailable() {
  return !!LICENSE_ROOT_PUBLIC_KEY_PEM;
}

/** Verifies a `<payload>.<signature>` license file against the embedded root public key and
 * returns the parsed payload. Throws a generic, non-specific ApiError on any failure — never
 * reveals which part of the file was wrong, same principle as every other recovery/vendor
 * code path in this app. */
function verifyLicenseFile(rawLicenseFile) {
  if (!licensingAvailable()) throw new ApiError(400, 'ميزة التراخيص غير مفعّلة على هذا الإصدار من البرنامج');
  const raw = String(rawLicenseFile || '').trim();
  const lastDot = raw.lastIndexOf('.');
  if (lastDot <= 0 || lastDot === raw.length - 1) throw new ApiError(400, 'ملف الترخيص غير صالح');
  const payloadPart = raw.slice(0, lastDot);
  const sigPart = raw.slice(lastDot + 1);
  let sig, publicKey;
  try {
    sig = Buffer.from(sigPart, 'base64url');
    publicKey = crypto.createPublicKey(LICENSE_ROOT_PUBLIC_KEY_PEM);
  } catch { throw new ApiError(400, 'ملف الترخيص غير صالح'); }
  if (!crypto.verify(null, Buffer.from(payloadPart, 'utf8'), publicKey, sig)) {
    throw new ApiError(400, 'توقيع ملف الترخيص غير صحيح');
  }
  let payload;
  try { payload = JSON.parse(Buffer.from(payloadPart, 'base64url').toString('utf8')); } catch { throw new ApiError(400, 'ملف الترخيص غير صالح'); }
  if (!payload || payload.v !== 1 || !payload.licenseId || !payload.customerPublicKeyPem) throw new ApiError(400, 'ملف الترخيص غير صالح');
  return { payload, rawPayload: payloadPart, signature: sigPart };
}

/** Activates a verified license on this machine: supersedes whatever was active before (a
 * facility can always re-activate a renewed or corrected license), binds device ids if the
 * license restricts them, and records it. */
async function activateLicense(client, { rawLicenseFile }) {
  const { payload, rawPayload, signature } = verifyLicenseFile(rawLicenseFile);
  const deviceIds = Array.isArray(payload.deviceIds) ? payload.deviceIds : [];
  if (deviceIds.length > 0) {
    const deviceId = await getOrCreateDeviceId(client);
    if (!deviceIds.includes(deviceId)) {
      throw new ApiError(400, `هذا الترخيص مُصدَر لجهاز آخر غير هذا الجهاز (معرّف هذا الجهاز: ${deviceId}) — تواصل مع المورّد.`);
    }
  }
  await client.query("UPDATE licenses SET status = 'superseded' WHERE status = 'active'");
  const { rows } = await client.query(
    `INSERT INTO licenses (
       license_id, customer_name, device_ids, enabled_modules, max_users, max_branches,
       subscription_start, subscription_end, support_access_mode, expiry_behavior,
       grace_period_days, customer_public_key_pem, raw_payload, signature
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING *`,
    [
      payload.licenseId, payload.customerName || '', JSON.stringify(deviceIds), JSON.stringify(payload.enabledModules || ['*']),
      payload.maxUsers ?? null, payload.maxBranches ?? null, payload.subscriptionStart, payload.subscriptionEnd,
      payload.supportAccessMode || 'anytime_during_subscription', payload.expiryBehavior || 'read_only_after_grace',
      Number(payload.gracePeriodDays) || 30, payload.customerPublicKeyPem, rawPayload, signature,
    ]
  );
  return rows[0];
}

async function getActiveLicense(client) {
  const { rows } = await client.query("SELECT * FROM licenses WHERE status = 'active' ORDER BY activated_at DESC LIMIT 1");
  return rows[0] || null;
}

const ALERT_THRESHOLDS_DAYS = [60, 30, 7];

/** Everything the "الاشتراك والترخيص" screen (and the app-wide read-only gate) needs,
 * derived from the active license alone — nothing here is stored separately, so it's always
 * in sync with whatever license is currently active. */
function computeLicenseStatus(license, now = new Date()) {
  if (!license) return { hasLicense: false };
  const end = new Date(`${license.subscription_end}T23:59:59Z`);
  const msPerDay = 86400000;
  const daysUntilExpiry = Math.ceil((end.getTime() - now.getTime()) / msPerDay);
  const isExpired = daysUntilExpiry < 0;
  const graceEnd = new Date(end.getTime() + license.grace_period_days * msPerDay);
  const inGracePeriod = isExpired && now.getTime() <= graceEnd.getTime();
  // "read_only_after_grace" only actually goes read-only once the grace period itself has
  // also passed — during the grace period the app keeps working normally either way, exactly
  // as point 5 requires ("لا تُحجَز بيانات العميل أبداً... التصدير والنسخ الاحتياطي متاحان دائماً").
  const isReadOnly = isExpired && !inGracePeriod && license.expiry_behavior === 'read_only_after_grace';
  const nextAlertDay = ALERT_THRESHOLDS_DAYS.find((d) => daysUntilExpiry === d);
  return {
    hasLicense: true, license, daysUntilExpiry, isExpired, inGracePeriod, isReadOnly,
    graceEndDate: graceEnd.toISOString().slice(0, 10),
    shouldAlert: !isExpired && ALERT_THRESHOLDS_DAYS.includes(daysUntilExpiry),
    nextAlertDay,
    // Challenge-mode is required once the subscription itself has lapsed (point 4), or
    // whenever the license was explicitly issued with challenge_always (point 4's "قابل للضبط").
    challengeRequired: isExpired || license.support_access_mode === 'challenge_always',
  };
}

module.exports = { licensingAvailable, verifyLicenseFile, activateLicense, getActiveLicense, computeLicenseStatus, ALERT_THRESHOLDS_DAYS };
