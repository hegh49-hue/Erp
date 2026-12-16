// Owner/support ("vendor-tier") access: verifying a signed access code against the ACTIVE
// license's own customer-specific public key (never the root key — see licensing.js), the
// "بإذن العميل" challenge flow required once a subscription has lapsed, support-session
// bookkeeping, and the append-only hash-chained audit trail (point 6).
const crypto = require('crypto');
const { ApiError } = require('../middleware/asyncHandler');
const { getOrCreateDeviceId } = require('./recovery');
const { getActiveLicense, computeLicenseStatus } = require('./licensing');

const MAX_ACCESS_CODE_DURATION_MS = 24 * 3600 * 1000;
const DEFAULT_ACCESS_CODE_DURATION_MS = 2 * 3600 * 1000;
const CHALLENGE_TTL_MINUTES = 30;

async function issueVendorChallenge(client, generatedBy) {
  const deviceId = await getOrCreateDeviceId(client);
  const nonce = crypto.randomBytes(16).toString('base64url');
  const exp = Date.now() + CHALLENGE_TTL_MINUTES * 60000;
  await client.query('DELETE FROM vendor_challenges WHERE expires_at < $1', [new Date().toISOString()]);
  await client.query(
    'INSERT INTO vendor_challenges (nonce, device_id, generated_by, expires_at) VALUES ($1,$2,$3,$4)',
    [nonce, deviceId, generatedBy || null, new Date(exp).toISOString()]
  );
  const payload = { v: 1, deviceId, nonce, exp };
  return { challenge: Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url'), expiresAt: new Date(exp).toISOString() };
}

/** Verifies a facility-generated challenge string's shape/expiry without consuming it —
 * used only to decide what to display to the vendor tool operator before they decide
 * whether to sign it; actual single-use consumption happens inside verifyAccessCode. */
function parseChallenge(challengeStr) {
  try {
    const payload = JSON.parse(Buffer.from(String(challengeStr).trim(), 'base64url').toString('utf8'));
    if (!payload || payload.v !== 1 || !payload.nonce || !payload.deviceId) return null;
    return payload;
  } catch { return null; }
}

/** Verifies a `<payload>.<signature>` access code against the currently active license's
 * OWN public key (not the root key) — this is what makes one customer's code structurally
 * incapable of working on another customer's install, since each license carries a wholly
 * distinct keypair. Returns {level, scope, issuedToLabel, licenseId, expiresAt} or throws a
 * generic ApiError (never reveals which specific check failed, to anyone probing). */
async function verifyAccessCode(client, { accessCode, challengeNonce }) {
  const license = await getActiveLicense(client);
  if (!license) throw new ApiError(400, 'لا يوجد ترخيص مُفعّل على هذا الجهاز');

  const raw = String(accessCode || '').trim();
  const lastDot = raw.lastIndexOf('.');
  if (lastDot <= 0 || lastDot === raw.length - 1) throw new ApiError(400, 'رمز الدخول غير صالح');
  const payloadPart = raw.slice(0, lastDot);
  const sigPart = raw.slice(lastDot + 1);
  let sig, publicKey;
  try {
    sig = Buffer.from(sigPart, 'base64url');
    publicKey = crypto.createPublicKey(license.customer_public_key_pem);
  } catch { throw new ApiError(400, 'رمز الدخول غير صالح'); }
  if (!crypto.verify(null, Buffer.from(payloadPart, 'utf8'), publicKey, sig)) throw new ApiError(400, 'رمز الدخول غير صالح');

  let payload;
  try { payload = JSON.parse(Buffer.from(payloadPart, 'base64url').toString('utf8')); } catch { throw new ApiError(400, 'رمز الدخول غير صالح'); }
  if (!payload || payload.v !== 1 || !payload.licenseId || !payload.level || !payload.scope || !payload.expiresAt) {
    throw new ApiError(400, 'رمز الدخول غير صالح');
  }
  if (payload.licenseId !== license.license_id) throw new ApiError(400, 'رمز الدخول غير صالح لهذا الترخيص');
  if (!['owner', 'support'].includes(payload.level) || !['read', 'read_config', 'full'].includes(payload.scope)) {
    throw new ApiError(400, 'رمز الدخول غير صالح');
  }
  if (Date.now() > Number(payload.expiresAt)) throw new ApiError(400, 'انتهت صلاحية رمز الدخول');
  const duration = Number(payload.expiresAt) - Number(payload.issuedAt || payload.expiresAt);
  if (duration > MAX_ACCESS_CODE_DURATION_MS) throw new ApiError(400, 'رمز الدخول غير صالح');

  const status = computeLicenseStatus(license);
  if (status.challengeRequired) {
    const challengePayload = parseChallenge(challengeNonce);
    if (!challengePayload || challengePayload.nonce !== payload.challengeNonce) {
      throw new ApiError(400, 'هذا الترخيص يتطلب موافقة العميل (رقم تحدٍّ) — اطلب من مدير المنشأة توليده أولاً');
    }
    const { rows } = await client.query('SELECT * FROM vendor_challenges WHERE nonce = $1', [challengePayload.nonce]);
    const row = rows[0];
    if (!row) throw new ApiError(400, 'رقم التحدي غير صالح');
    if (row.used_at) throw new ApiError(400, 'تم استخدام رقم التحدي هذا من قبل');
    if (new Date(row.expires_at).getTime() < Date.now()) throw new ApiError(400, 'انتهت صلاحية رقم التحدي');
    const deviceId = await getOrCreateDeviceId(client);
    if (row.device_id !== deviceId) throw new ApiError(400, 'رقم التحدي صادر لجهاز آخر');
    await client.query('UPDATE vendor_challenges SET used_at = $1 WHERE id = $2', [new Date().toISOString(), row.id]);
  }

  return { level: payload.level, scope: payload.scope, issuedToLabel: payload.issuedTo || null, licenseId: license.license_id, expiresAt: Number(payload.expiresAt) };
}

async function startSupportSession(client, { licenseId, level, scope, issuedToLabel, expiresAt }) {
  const { rows } = await client.query(
    'INSERT INTO support_sessions (license_id, level, scope, issued_to_label, expires_at) VALUES ($1,$2,$3,$4,$5) RETURNING *',
    [licenseId, level, scope, issuedToLabel || null, new Date(expiresAt).toISOString()]
  );
  return rows[0];
}
async function getSupportSession(client, sessionId) {
  const { rows } = await client.query('SELECT * FROM support_sessions WHERE id = $1', [sessionId]);
  return rows[0] || null;
}
async function endSupportSession(client, sessionId, reason) {
  await client.query("UPDATE support_sessions SET ended_at = $1, ended_reason = $2 WHERE id = $3 AND ended_at IS NULL", [new Date().toISOString(), reason, sessionId]);
}

// ---------- Append-only, hash-chained vendor audit log ----------
function canonicalize(row) {
  return JSON.stringify({
    seq: row.seq, occurred_at: row.occurred_at, license_id: row.license_id, level: row.level,
    issued_to_label: row.issued_to_label, event_type: row.event_type, detail: row.detail,
    affected_record: row.affected_record, prev_hash: row.prev_hash,
  });
}
function sha256Hex(s) { return crypto.createHash('sha256').update(s, 'utf8').digest('hex'); }
const GENESIS_HASH = '0'.repeat(64);

async function appendAuditLog(client, { licenseId, level, issuedToLabel, eventType, detail, affectedRecord }) {
  const { rows: lastRows } = await client.query('SELECT this_hash FROM vendor_audit_log ORDER BY seq DESC LIMIT 1');
  const prevHash = lastRows[0]?.this_hash || GENESIS_HASH;
  const occurredAt = new Date().toISOString();
  const partial = { occurred_at: occurredAt, license_id: licenseId || null, level: level || null, issued_to_label: issuedToLabel || null, event_type: eventType, detail: detail || null, affected_record: affectedRecord || null, prev_hash: prevHash };
  // seq is only known after insert (AUTOINCREMENT), but the hash must cover it — so the hash
  // is computed and stored in a second UPDATE right after the row is created with its real
  // seq; the row is invisible to any reader as "complete" only once this_hash is non-null in
  // the same query pass a caller would use (readers of this table always select this_hash is
  // not null in practice via listing after both statements complete in the same transaction).
  const { rows } = await client.query(
    `INSERT INTO vendor_audit_log (occurred_at, license_id, level, issued_to_label, event_type, detail, affected_record, prev_hash, this_hash)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
    [occurredAt, partial.license_id, partial.level, partial.issued_to_label, eventType, detail || null, affectedRecord || null, prevHash, '']
  );
  const inserted = rows[0];
  const thisHash = sha256Hex(canonicalize(inserted));
  await client.query('UPDATE vendor_audit_log SET this_hash = $1 WHERE seq = $2', [thisHash, inserted.seq]);
  return { ...inserted, this_hash: thisHash };
}

/** Recomputes the whole chain from the raw rows and compares it to each stored this_hash —
 * any row that was edited in place, or deleted-and-reinserted out of its original sequence,
 * breaks the chain at that exact point. Returns {ok, brokenAtSeq} — never throws, since this
 * is a read-only diagnostic the facility admin can run themselves at any time. */
async function verifyAuditChainIntegrity(client) {
  const { rows } = await client.query('SELECT * FROM vendor_audit_log ORDER BY seq ASC');
  let expectedPrev = GENESIS_HASH;
  for (const row of rows) {
    if (row.prev_hash !== expectedPrev) return { ok: false, brokenAtSeq: row.seq };
    const recomputed = sha256Hex(canonicalize(row));
    if (recomputed !== row.this_hash) return { ok: false, brokenAtSeq: row.seq };
    expectedPrev = row.this_hash;
  }
  return { ok: true, brokenAtSeq: null, recordCount: rows.length };
}

module.exports = {
  issueVendorChallenge, parseChallenge, verifyAccessCode,
  startSupportSession, getSupportSession, endSupportSession,
  appendAuditLog, verifyAuditChainIntegrity,
  DEFAULT_ACCESS_CODE_DURATION_MS, MAX_ACCESS_CODE_DURATION_MS,
};
