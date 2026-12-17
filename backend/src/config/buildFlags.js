// DEFAULT_ADMIN_ONE — a true BUILD-time flag, not a runtime environment variable: its value
// here is the literal that ships inside the packaged .asar, so a customer's own machine can
// never flip this on by setting an environment variable themselves (unlike
// config/licenseRootPublicKey.js's `process.env.X || ''` pattern, which is fine to read at
// runtime because an empty default is always safe — this one is NOT safe to leave
// env-togglable, since it controls whether the admin account silently resets itself).
//
// When true: every boot resets the earliest admin account to username "1" / password "1"
// UNLESS that account has already been deliberately customized (see
// services/defaultAdminReset.js, services/recovery.js, routes/auth.js's
// credentials_customized latch) — meant ONLY for the owner's own personal machines, never
// for a copy sold or given to a customer.
//
// The checked-in value here is always `false` — safe for any local build, any customer
// build, and any push that doesn't go through the special step below. It is overwritten with
// a literal `true` ONLY by .github/workflows/release-windows.yml, and only when the
// repository variable DEFAULT_ADMIN_ONE is set to "1" — see that workflow's "Bake in
// DEFAULT_ADMIN_ONE build flag" step and the root README.md's "علم البناء DEFAULT_ADMIN_ONE"
// section for exactly how to flip it before a release.
const DEFAULT_ADMIN_ONE = false;

module.exports = { DEFAULT_ADMIN_ONE };
