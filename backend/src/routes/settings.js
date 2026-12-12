const express = require('express');
const { pool } = require('../db/pool');
const { asyncHandler } = require('../middleware/asyncHandler');
const { requireRole } = require('../middleware/auth');

const router = express.Router();

// Reading company info (name/logo/business-day/loyalty rates) is needed by every role
// just to render the UI; only changing it is admin-only.
router.get('/company', asyncHandler(async (req, res) => {
  const { rows } = await pool.query('SELECT * FROM companies ORDER BY created_at LIMIT 1');
  res.json(rows[0] || null);
}));

router.put('/company', requireRole('admin'), asyncHandler(async (req, res) => {
  const { name, vatNumber, phone, address, logo, businessDayStartHour, loyaltyRiyalPerPoint, loyaltyPointValue, currencyDenominations } = req.body;
  const { rows: existing } = await pool.query('SELECT * FROM companies ORDER BY created_at LIMIT 1');
  const current = existing[0] || {};
  const startHour = businessDayStartHour !== undefined
    ? Math.min(23, Math.max(0, Number(businessDayStartHour) || 0))
    : (current.business_day_start_hour ?? 6);
  const riyalPerPoint = loyaltyRiyalPerPoint !== undefined ? Number(loyaltyRiyalPerPoint) || 10 : (current.loyalty_riyal_per_point ?? 10);
  const pointValue = loyaltyPointValue !== undefined ? Number(loyaltyPointValue) || 0.5 : (current.loyalty_point_value ?? 0.5);
  const denominations = currencyDenominations !== undefined ? currencyDenominations : (current.currency_denominations ?? [500, 200, 100, 50, 20, 10, 5, 1, 0.5, 0.25]);

  let row;
  if (existing[0]) {
    const { rows } = await pool.query(
      `UPDATE companies SET name=$1, vat_number=$2, phone=$3, address=$4, logo=$5, business_day_start_hour=$6,
         loyalty_riyal_per_point=$7, loyalty_point_value=$8, currency_denominations=$9, updated_at=now() WHERE id=$10 RETURNING *`,
      [name, vatNumber, phone, address, logo, startHour, riyalPerPoint, pointValue, JSON.stringify(denominations), existing[0].id]
    );
    row = rows[0];
  } else {
    const { rows } = await pool.query(
      `INSERT INTO companies (name, vat_number, phone, address, logo, business_day_start_hour, loyalty_riyal_per_point, loyalty_point_value, currency_denominations)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
      [name, vatNumber, phone, address, logo, startHour, riyalPerPoint, pointValue, JSON.stringify(denominations)]
    );
    row = rows[0];
  }
  res.json(row);
}));

// Separate from /company to avoid touching that endpoint's existing, already-tested payload
// shape — settings for the daily branch-order -> production-order automatic conversion
// (src/services/scheduler.js).
router.put('/production', requireRole('admin'), asyncHandler(async (req, res) => {
  const { autoConvert, autoConvertTime, sourceWarehouseId, targetWarehouseId } = req.body;
  const { rows: existing } = await pool.query('SELECT * FROM companies ORDER BY created_at LIMIT 1');
  if (!existing[0]) return res.status(400).json({ error: 'بيانات المنشأة غير مهيأة بعد' });
  const { rows } = await pool.query(
    `UPDATE companies SET branch_order_auto_convert=$1, branch_order_auto_convert_time=$2,
       production_source_warehouse_id=$3, production_target_warehouse_id=$4, updated_at=now()
     WHERE id=$5 RETURNING *`,
    [!!autoConvert, autoConvertTime || existing[0].branch_order_auto_convert_time,
      sourceWarehouseId || null, targetWarehouseId || null, existing[0].id]
  );
  res.json(rows[0]);
}));

// Reservation cancellation policy + the "unpaid reservation approaching" alert threshold
// (src/services/reservations.js cancelReservation, routes/reservations.js /dashboard).
router.put('/reservations', requireRole('admin'), asyncHandler(async (req, res) => {
  const { cancellationPolicy, cancellationForfeitPercent, unpaidAlertHours } = req.body;
  if (cancellationPolicy && !['full_refund', 'partial_refund', 'forfeit'].includes(cancellationPolicy)) {
    return res.status(400).json({ error: 'سياسة إلغاء غير صالحة' });
  }
  const { rows: existing } = await pool.query('SELECT * FROM companies ORDER BY created_at LIMIT 1');
  if (!existing[0]) return res.status(400).json({ error: 'بيانات المنشأة غير مهيأة بعد' });
  const { rows } = await pool.query(
    `UPDATE companies SET reservation_cancellation_policy=$1, reservation_cancellation_forfeit_percent=$2,
       reservation_unpaid_alert_hours=$3, updated_at=now() WHERE id=$4 RETURNING *`,
    [cancellationPolicy || existing[0].reservation_cancellation_policy,
      cancellationForfeitPercent !== undefined ? Number(cancellationForfeitPercent) : existing[0].reservation_cancellation_forfeit_percent,
      unpaidAlertHours !== undefined ? Number(unpaidAlertHours) : existing[0].reservation_unpaid_alert_hours,
      existing[0].id]
  );
  res.json(rows[0]);
}));

// Backup/restore config: the auto-backup folder (chosen via POST /api/backup/choose-folder,
// then saved here), the daily time (empty = the "on close / first open of the day" default),
// and how many auto-backups to keep (src/services/backup.js, backupScheduler.js).
router.put('/backup', requireRole('admin'), asyncHandler(async (req, res) => {
  const { backupDir, backupDailyTime, backupRetentionCount, backupPeakHours } = req.body;
  const { rows: existing } = await pool.query('SELECT * FROM companies ORDER BY created_at LIMIT 1');
  if (!existing[0]) return res.status(400).json({ error: 'بيانات المنشأة غير مهيأة بعد' });
  const { rows } = await pool.query(
    `UPDATE companies SET backup_dir=$1, backup_daily_time=$2, backup_retention_count=$3, backup_peak_hours=$4, updated_at=now() WHERE id=$5 RETURNING *`,
    [backupDir !== undefined ? (backupDir || null) : existing[0].backup_dir,
      backupDailyTime !== undefined ? (backupDailyTime || null) : existing[0].backup_daily_time,
      backupRetentionCount !== undefined ? Number(backupRetentionCount) : existing[0].backup_retention_count,
      backupPeakHours !== undefined ? (backupPeakHours || '') : existing[0].backup_peak_hours,
      existing[0].id]
  );
  res.json(rows[0]);
}));

// Thermal printer config (frontend/electron/main.js's silent-print pipeline + pos.js's
// receipt/kitchen-ticket rendering): which installed printer each document type goes to,
// how many customer-copy prints, paper width, and digit style.
router.put('/printers', requireRole('admin'), asyncHandler(async (req, res) => {
  const { printerCustomerName, printerKitchenName, printerCustomerCopies, printerPaperWidthMm, printerUseArabicIndicDigits } = req.body;
  if (printerPaperWidthMm !== undefined && !['58', '80'].includes(String(printerPaperWidthMm))) {
    return res.status(400).json({ error: 'عرض ورق غير صالح' });
  }
  const { rows: existing } = await pool.query('SELECT * FROM companies ORDER BY created_at LIMIT 1');
  if (!existing[0]) return res.status(400).json({ error: 'بيانات المنشأة غير مهيأة بعد' });
  const { rows } = await pool.query(
    `UPDATE companies SET printer_customer_name=$1, printer_kitchen_name=$2, printer_customer_copies=$3,
       printer_paper_width_mm=$4, printer_use_arabic_indic_digits=$5, updated_at=now() WHERE id=$6 RETURNING *`,
    [printerCustomerName !== undefined ? (printerCustomerName || null) : existing[0].printer_customer_name,
      printerKitchenName !== undefined ? (printerKitchenName || null) : existing[0].printer_kitchen_name,
      printerCustomerCopies !== undefined ? Math.max(1, Number(printerCustomerCopies) || 1) : existing[0].printer_customer_copies,
      printerPaperWidthMm !== undefined ? String(printerPaperWidthMm) : existing[0].printer_paper_width_mm,
      printerUseArabicIndicDigits !== undefined ? !!printerUseArabicIndicDigits : existing[0].printer_use_arabic_indic_digits,
      existing[0].id]
  );
  res.json(rows[0]);
}));

module.exports = router;
