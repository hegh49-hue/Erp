-- Database backup/restore settings + an append-only log of every backup, restore and
-- pre-restore-safety-snapshot event (used both as the in-app "سجل النسخ الاحتياطي" and as
-- the audit trail the settings screen shows: who exported/restored, and when).
ALTER TABLE companies ADD COLUMN backup_dir text;
ALTER TABLE companies ADD COLUMN backup_daily_time text;
ALTER TABLE companies ADD COLUMN backup_retention_count integer NOT NULL DEFAULT 14;
ALTER TABLE companies ADD COLUMN backup_last_auto_date date;

CREATE TABLE backup_log (
  id uuid PRIMARY KEY DEFAULT (gen_random_uuid()),
  happened_at timestamptz NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  action text NOT NULL CHECK (action IN ('export','auto','pre_restore','restore')),
  status text NOT NULL CHECK (status IN ('success','failed')),
  file_path text,
  size_bytes integer,
  error_message text,
  created_by uuid REFERENCES users(id)
);
CREATE INDEX idx_backup_log_happened_at ON backup_log(happened_at);
