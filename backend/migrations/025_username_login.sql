-- Phase 2 of the login/recovery overhaul: regular users log in with a username (never an
-- email/phone), only the system admin profile keeps email+phone (already on this same table —
-- see src/routes/users.js and the "ملف مدير النظام" settings screen), and a locked-out regular
-- user gets an admin-approved reset request instead of a self-service recovery code (that stays
-- admin-only, see 024_password_recovery.sql).
-- Regular users no longer have an email at all (username-only), so the original
-- "email text UNIQUE NOT NULL" from 001_core.sql has to go. SQLite has no ALTER COLUMN to
-- relax a NOT NULL/UNIQUE constraint in place, so the table is rebuilt: create the new shape,
-- copy every row across unchanged, drop the old table, then rename the new one back to "users".
-- Renaming at the very end (rather than renaming the old table out of the way first) means every
-- other table's "REFERENCES users(id)" keeps resolving correctly throughout — nothing else is
-- touched. Copying preserves every id, so no foreign key anywhere else is affected.
CREATE TABLE users_new (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  username text,
  email text,
  password_hash text NOT NULL,
  full_name text NOT NULL,
  role text NOT NULL DEFAULT 'admin' CHECK (role IN ('admin','accountant','cashier')),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  cashier_entity_id uuid REFERENCES subledger_entities(id),
  branch_warehouse_id uuid REFERENCES subledger_entities(id),
  recovery_code_hash text,
  recovery_code_set_at timestamptz,
  recovery_failed_attempts integer NOT NULL DEFAULT 0,
  recovery_locked_until timestamptz,
  phone text,
  -- Set by an admin-approved reset-request temporary password; cleared the moment the user
  -- successfully changes it (see PUT /auth/me) — the app forces that change before anything else.
  must_change_password boolean NOT NULL DEFAULT false
);
INSERT INTO users_new (
  id, email, password_hash, full_name, role, is_active, created_at,
  cashier_entity_id, branch_warehouse_id,
  recovery_code_hash, recovery_code_set_at, recovery_failed_attempts, recovery_locked_until
)
SELECT
  id, email, password_hash, full_name, role, is_active, created_at,
  cashier_entity_id, branch_warehouse_id,
  recovery_code_hash, recovery_code_set_at, recovery_failed_attempts, recovery_locked_until
FROM users;
DROP TABLE users;
ALTER TABLE users_new RENAME TO users;

-- Backfill every existing account with a username derived from its email's local part, so no
-- one already using this app loses the ability to log in. De-duplicated with a numeric suffix
-- via a window function in case two existing emails happen to share a local part.
UPDATE users
SET username = (
  SELECT base || CASE WHEN rn = 1 THEN '' ELSE '-' || rn END
  FROM (
    SELECT u2.id AS uid,
           lower(substr(u2.email, 1, instr(u2.email, '@') - 1)) AS base,
           ROW_NUMBER() OVER (
             PARTITION BY lower(substr(u2.email, 1, instr(u2.email, '@') - 1))
             ORDER BY u2.created_at
           ) AS rn
    FROM users u2
  ) sub
  WHERE sub.uid = users.id
)
WHERE username IS NULL;

-- SQLite's ALTER TABLE ADD COLUMN cannot carry a UNIQUE constraint directly; a unique index
-- after backfilling achieves the same thing. New inserts must always supply a username — enforced
-- at the API layer (routes/setup.js, routes/users.js), the same way other required fields are.
CREATE UNIQUE INDEX idx_users_username ON users(username);

-- Regular (non-admin) user "نسيت كلمة المرور؟" — an admin-reviewed request, never a self-service
-- code (which stays reserved for admin accounts, see recovery_code_hash on this same table).
CREATE TABLE password_reset_requests (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  user_id uuid NOT NULL REFERENCES users(id),
  username_entered text NOT NULL,
  requested_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  device_info text,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  resolved_at timestamptz,
  resolved_by uuid REFERENCES users(id)
);
CREATE INDEX idx_password_reset_requests_status ON password_reset_requests(status);
CREATE INDEX idx_password_reset_requests_user ON password_reset_requests(user_id);

-- Optional SMTP relay, used only to notify the admin (by email) that a reset request came in —
-- the in-app notification (badge + list) is the baseline and works with no SMTP configured at
-- all. smtp_password_enc is this installation's own AES-256-GCM ciphertext (see
-- src/services/cryptoSecrets.js), never the plaintext password — see src/services/mailer.js.
ALTER TABLE companies ADD COLUMN smtp_host text;
ALTER TABLE companies ADD COLUMN smtp_port integer;
ALTER TABLE companies ADD COLUMN smtp_user text;
ALTER TABLE companies ADD COLUMN smtp_password_enc text;
ALTER TABLE companies ADD COLUMN smtp_sender text;
ALTER TABLE companies ADD COLUMN smtp_secure boolean NOT NULL DEFAULT true;

-- Whether the login screen shows an (optional, currently cosmetic — this app has no fiscal-
-- year/accounting-period model yet) fiscal year selector, defaulting to the current year.
ALTER TABLE companies ADD COLUMN login_show_fiscal_year boolean NOT NULL DEFAULT false;

-- Third, optional admin-recovery method (alongside the recovery code and vendor unlock from
-- 024_password_recovery.sql): a one-time, 10-minute code emailed to the admin, only offered
-- when the admin has an email on file and SMTP is configured — see POST
-- /auth/forgot-password/email-otp/request and .../email-otp/reset.
ALTER TABLE users ADD COLUMN email_otp_hash text;
ALTER TABLE users ADD COLUMN email_otp_expires_at timestamptz;
