// Shared between scripts/seed.js (which creates this account when the users table
// is empty) and routes/setup.js (which detects whether it's still using these exact
// factory values, so the first-run setup screen knows when to ask the buyer to
// replace them with their own).
module.exports = {
  DEFAULT_USERNAME: process.env.SEED_ADMIN_USERNAME || 'admin',
  DEFAULT_EMAIL: process.env.SEED_ADMIN_EMAIL || 'admin@example.com',
  DEFAULT_PASSWORD: process.env.SEED_ADMIN_PASSWORD || 'ChangeMe123!',
};
