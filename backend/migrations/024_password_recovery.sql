-- Admin password recovery: a one-time-display recovery code per admin account (only a
-- bcrypt hash of it is ever stored), a device-bound vendor challenge/response fallback for
-- when that code itself is lost, and an append-only audit trail of every attempt. See
-- backend/src/services/recovery.js for the logic and tools/vendor-recovery-tool/ for the
-- vendor-side signing tool.
ALTER TABLE users ADD COLUMN recovery_code_hash text;
ALTER TABLE users ADD COLUMN recovery_code_set_at timestamptz;
ALTER TABLE users ADD COLUMN recovery_failed_attempts integer NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN recovery_locked_until timestamptz;

-- Identifies this one installation so a vendor-signed unlock code for one customer's
-- machine can never be replayed against another's. Generated lazily on first use (see
-- getOrCreateDeviceId()) rather than backfilled here, since a fresh install may not have
-- a companies row yet at migration time.
ALTER TABLE companies ADD COLUMN device_id text;

-- One row per "لا أملك الرمز" challenge issued; consumed (used_at set) the moment a valid
-- vendor-signed unlock code is redeemed, so each challenge/response pair only ever works once.
CREATE TABLE recovery_challenges (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  nonce text UNIQUE NOT NULL,
  device_id text NOT NULL,
  user_id uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  expires_at timestamptz NOT NULL,
  used_at timestamptz
);
CREATE INDEX idx_recovery_challenges_nonce ON recovery_challenges(nonce);

CREATE TABLE security_audit_log (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  happened_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  event_type text NOT NULL,
  user_id uuid REFERENCES users(id),
  email text,
  detail text
);
CREATE INDEX idx_security_audit_log_happened_at ON security_audit_log(happened_at);
