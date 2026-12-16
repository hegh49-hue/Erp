const express = require('express');
const { pool, withTransaction } = require('../db/pool');
const { asyncHandler, ApiError } = require('../middleware/asyncHandler');
const { requireRole } = require('../middleware/auth');
const fiscalPeriods = require('../services/fiscalPeriods');
const recovery = require('../services/recovery');

const router = express.Router();

router.get('/', asyncHandler(async (req, res) => {
  const { rows } = await pool.query('SELECT * FROM fiscal_years ORDER BY start_date DESC');
  res.json(rows);
}));

router.get('/:id/periods', asyncHandler(async (req, res) => {
  const { rows } = await pool.query(
    "SELECT * FROM fiscal_periods WHERE fiscal_year_id = $1 ORDER BY period_type DESC, seq",
    [req.params.id]
  );
  res.json(rows);
}));

router.post('/', requireRole('admin'), asyncHandler(async (req, res) => {
  const { name, startDate, endDate } = req.body;
  if (!name || !startDate) throw new ApiError(400, 'اسم السنة المالية وتاريخ بدايتها مطلوبان');
  try {
    const year = await withTransaction((client) => fiscalPeriods.createFiscalYear(client, { name, startDate, endDate }));
    res.status(201).json(year);
  } catch (err) {
    if (err.code === 'SQLITE_CONSTRAINT_UNIQUE') throw new ApiError(409, 'توجد سنة مالية بنفس تاريخَي البداية والنهاية مسبقاً');
    throw err;
  }
}));

router.post('/periods/:periodId/lock', requireRole('admin'), asyncHandler(async (req, res) => {
  const period = await withTransaction((client) => fiscalPeriods.lockPeriod(client, { periodId: req.params.periodId, lockedBy: req.user.id }));
  await recovery.logSecurityEvent(pool, { eventType: 'fiscal_period_locked', userId: req.user.id, email: req.user.username, detail: `${period.name} (${period.period_type})` });
  res.json(period);
}));

router.post('/periods/:periodId/unlock', requireRole('admin'), asyncHandler(async (req, res) => {
  const period = await withTransaction((client) => fiscalPeriods.unlockPeriod(client, { periodId: req.params.periodId }));
  await recovery.logSecurityEvent(pool, { eventType: 'fiscal_period_unlocked', userId: req.user.id, email: req.user.username, detail: `${period.name} (${period.period_type})` });
  res.json(period);
}));

router.post('/:id/close', requireRole('admin'), asyncHandler(async (req, res) => {
  const result = await withTransaction((client) => fiscalPeriods.closeFiscalYear(client, { fiscalYearId: req.params.id, closedBy: req.user.id }));
  await recovery.logSecurityEvent(pool, {
    eventType: 'fiscal_year_closed', userId: req.user.id, email: req.user.username,
    detail: `${result.year.name} — صافي الدخل: ${result.netIncome.toFixed(2)}`,
  });
  res.json({ year: result.year, netIncome: result.netIncome, closingEntryId: result.closingEntry?.id || null });
}));

router.post('/:id/reopen', requireRole('admin'), asyncHandler(async (req, res) => {
  const year = await withTransaction((client) => fiscalPeriods.reopenFiscalYear(client, { fiscalYearId: req.params.id }));
  await recovery.logSecurityEvent(pool, { eventType: 'fiscal_year_reopened', userId: req.user.id, email: req.user.username, detail: year.name });
  res.json(year);
}));

module.exports = router;
