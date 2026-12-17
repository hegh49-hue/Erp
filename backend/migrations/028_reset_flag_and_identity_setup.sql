-- Two small additions, both part of the same "I'm locked out and don't know the admin
-- username/password anymore" recovery story:
--
-- 1) must_setup_identity: set together with must_change_password whenever the account's
--    USERNAME also needs to be re-chosen before anything else works — today that's only the
--    emergency flag-file reset (see services/resetFlag.js), which always resets the admin's
--    username to the single literal "1" too. The existing must_change_password flow (admin-
--    approved reset requests) never touches the username, so it stays false there.
ALTER TABLE users ADD COLUMN must_setup_identity boolean NOT NULL DEFAULT false;

-- 2) The fiscal-year dropdown on the login screen (see companies.login_show_fiscal_year,
--    025_username_login.sql) is useful enough as a default reporting context that it should
--    be visible without an admin first having to discover and flip a settings toggle — this
--    only changes what the login screen OFFERS; it never changes how any transaction is
--    dated or reported. The companies table always has exactly one row by this point (seeded
--    in 002_seed_accounts.sql), so this reaches every existing install the same way a fresh
--    one gets it from here on.
UPDATE companies SET login_show_fiscal_year = true;
