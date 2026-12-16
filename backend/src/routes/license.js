const express = require('express');
const { pool, withTransaction } = require('../db/pool');
const { asyncHandler } = require('../middleware/asyncHandler');
const { requireRole } = require('../middleware/auth');
const licensing = require('../services/licensing');
const { appendAuditLog } = require('../services/vendorAccess');

const router = express.Router();

router.get('/status', requireRole('admin'), asyncHandler(async (req, res) => {
  const license = await licensing.getActiveLicense(pool);
  res.json(licensing.computeLicenseStatus(license));
}));

router.post('/activate', requireRole('admin'), asyncHandler(async (req, res) => {
  const { licenseFile } = req.body;
  const license = await withTransaction(async (client) => {
    const activated = await licensing.activateLicense(client, { rawLicenseFile: licenseFile });
    await appendAuditLog(client, {
      licenseId: activated.license_id, eventType: 'license_activated',
      detail: `بواسطة ${req.user.username} — صالح حتى ${activated.subscription_end}`,
    });
    return activated;
  });
  res.status(201).json(licensing.computeLicenseStatus(license));
}));

module.exports = router;
