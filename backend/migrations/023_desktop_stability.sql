-- Desktop stability hardening: lets the automatic backup scheduler avoid running during
-- a restaurant's busy hours (comma-separated "HH:MM-HH:MM" ranges; empty/NULL disables the
-- restriction). Defaults to a typical lunch+dinner rush — admins can change or clear it in
-- Settings → النسخ الاحتياطي. The scheduler also always skips the first two minutes after
-- launch regardless of this setting (see backupScheduler.js) — that part needs no column.
ALTER TABLE companies ADD COLUMN backup_peak_hours text NOT NULL DEFAULT '12:00-15:00,19:00-23:00';
