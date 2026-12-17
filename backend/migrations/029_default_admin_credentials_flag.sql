-- credentials_customized: an explicit, persistent "the owner has deliberately chosen their
-- own username/password" marker — distinct from must_change_password/must_setup_identity
-- (024/028), which are about a ONE-TIME forced screen. This one is a permanent latch: once
-- true it is never flipped back to false by the app itself (see services/defaultAdminReset.js
-- and PUT /auth/me in routes/auth.js). Defaults false for every existing row too, which is
-- exactly right for an upgrading install that never went through the normal first-run setup
-- screen under the old DEFAULT_ADMIN_ONE... no such build existed before this migration, so
-- this never retroactively mislabels a real customer's already-chosen credentials as "still
-- default" — see routes/setup.js's POST /admin, which sets this true the moment the normal
-- first-run wizard completes, same as it always did going forward.
ALTER TABLE users ADD COLUMN credentials_customized boolean NOT NULL DEFAULT false;

-- Backfill for every install that already existed before this column did: any account not
-- still sitting on one of the two known generic placeholder usernames ('admin' — the
-- scripts/seed.js factory default, or '1' — the emergency flag-file reset's bootstrap
-- identity, services/resetFlag.js) was, by definition, already chosen deliberately through
-- the normal first-run setup screen or a later rename — mark it customized now so an
-- upgrading install is never mistaken for one still sitting on default credentials.
UPDATE users SET credentials_customized = true WHERE username NOT IN ('admin', '1');
