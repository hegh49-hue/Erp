const express = require('express');
const { pool } = require('../db/pool');
const { asyncHandler } = require('../middleware/asyncHandler');
const { requireRole } = require('../middleware/auth');
const { encryptSecret } = require('../services/cryptoSecrets');
const { sendMail } = require('../services/mailer');

const router = express.Router();

/** Never leak the SMTP password's ciphertext to the client — a boolean "is one set?" is all
 * the settings screen needs. */
function sanitizeCompany(row) {
  if (!row) return row;
  const { smtp_password_enc, ...rest } = row;
  return { ...rest, smtp_password_set: !!smtp_password_enc };
}

// Reading company info (name/logo/business-day/loyalty rates) is needed by every role
// just to render the UI; only changing it is admin-only.
router.get('/company', asyncHandler(async (req, res) => {
  const { rows } = await pool.query('SELECT * FROM companies ORDER BY created_at LIMIT 1');
  res.json(sanitizeCompany(rows[0]) || null);
}));

const { BUSINESS_TYPES } = require('../config/businessTypes');

router.put('/company', requireRole('admin'), asyncHandler(async (req, res) => {
  const { name, vatNumber, phone, address, logo, commercialRegistration, businessType, businessDayStartHour, loyaltyRiyalPerPoint, loyaltyPointValue, currencyDenominations, loginShowFiscalYear, fiscalYearStartMonth } = req.body;
  const { rows: existing } = await pool.query('SELECT * FROM companies ORDER BY created_at LIMIT 1');
  const current = existing[0] || {};
  const startHour = businessDayStartHour !== undefined
    ? Math.min(23, Math.max(0, Number(businessDayStartHour) || 0))
    : (current.business_day_start_hour ?? 6);
  const riyalPerPoint = loyaltyRiyalPerPoint !== undefined ? Number(loyaltyRiyalPerPoint) || 10 : (current.loyalty_riyal_per_point ?? 10);
  const pointValue = loyaltyPointValue !== undefined ? Number(loyaltyPointValue) || 0.5 : (current.loyalty_point_value ?? 0.5);
  const denominations = currencyDenominations !== undefined ? currencyDenominations : (current.currency_denominations ?? [500, 200, 100, 50, 20, 10, 5, 1, 0.5, 0.25]);
  const showFiscalYear = loginShowFiscalYear !== undefined ? !!loginShowFiscalYear : !!current.login_show_fiscal_year;
  const fyStartMonth = fiscalYearStartMonth !== undefined ? Math.min(12, Math.max(1, Number(fiscalYearStartMonth) || 1)) : (current.fiscal_year_start_month ?? 1);
  const commReg = commercialRegistration !== undefined ? commercialRegistration : (current.commercial_registration ?? null);
  const bizType = businessType !== undefined && BUSINESS_TYPES.includes(businessType) ? businessType : (current.business_type ?? 'other');

  let row;
  if (existing[0]) {
    const { rows } = await pool.query(
      `UPDATE companies SET name=$1, vat_number=$2, phone=$3, address=$4, logo=$5, business_day_start_hour=$6,
         loyalty_riyal_per_point=$7, loyalty_point_value=$8, currency_denominations=$9, login_show_fiscal_year=$10, fiscal_year_start_month=$11,
         commercial_registration=$12, business_type=$13, updated_at=now() WHERE id=$14 RETURNING *`,
      [name, vatNumber, phone, address, logo, startHour, riyalPerPoint, pointValue, JSON.stringify(denominations), showFiscalYear, fyStartMonth, commReg, bizType, existing[0].id]
    );
    row = rows[0];
  } else {
    const { rows } = await pool.query(
      `INSERT INTO companies (name, vat_number, phone, address, logo, business_day_start_hour, loyalty_riyal_per_point, loyalty_point_value, currency_denominations, login_show_fiscal_year, fiscal_year_start_month, commercial_registration, business_type)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *`,
      [name, vatNumber, phone, address, logo, startHour, riyalPerPoint, pointValue, JSON.stringify(denominations), showFiscalYear, fyStartMonth, commReg, bizType]
    );
    row = rows[0];
  }
  res.json(sanitizeCompany(row));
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
  res.json(sanitizeCompany(rows[0]));
}));

// نافذة الإرجاع ومفتاح تفعيل الولاء (طلب E، مرحلة 2) — منفصل عن /company لنفس السبب الموثَّق
// أعلاه لـ /production: لا نلمس شكل حمولة /company المختبرة أصلاً. returnWindowDays=null أو 0
// = بلا حد (السلوك الافتراضي قبل هذا الإعداد).
router.put('/sales-policies', requireRole('admin'), asyncHandler(async (req, res) => {
  const { returnWindowDays, loyaltyEnabled } = req.body;
  const { rows: existing } = await pool.query('SELECT * FROM companies ORDER BY created_at LIMIT 1');
  if (!existing[0]) return res.status(400).json({ error: 'بيانات المنشأة غير مهيأة بعد' });
  const { rows } = await pool.query(
    `UPDATE companies SET return_window_days=$1, loyalty_enabled=$2, updated_at=now() WHERE id=$3 RETURNING *`,
    [returnWindowDays != null && Number(returnWindowDays) > 0 ? Number(returnWindowDays) : null,
      loyaltyEnabled !== undefined ? !!loyaltyEnabled : existing[0].loyalty_enabled, existing[0].id]
  );
  res.json(sanitizeCompany(rows[0]));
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
  res.json(sanitizeCompany(rows[0]));
}));

// مشغل نسائي (طلب H) — كم يوماً قبل تاريخ المناسبة يظهر الأمر "مقترب" في عدّاد التنبيهات،
// ونسبة العربون الافتراضية المقترحة عند إنشاء أمر تفصيل جديد (اقتراح واجهة فقط، لا يُفرَض).
// منفصل عن /company لنفس سبب /production و/reservations أعلاه.
router.put('/tailoring', requireRole('admin'), asyncHandler(async (req, res) => {
  const { occasionAlertDays, defaultDepositPercent } = req.body;
  const { rows: existing } = await pool.query('SELECT * FROM companies ORDER BY created_at LIMIT 1');
  if (!existing[0]) return res.status(400).json({ error: 'بيانات المنشأة غير مهيأة بعد' });
  const { rows } = await pool.query(
    `UPDATE companies SET tailoring_occasion_alert_days=$1, tailoring_default_deposit_percent=$2, updated_at=now() WHERE id=$3 RETURNING *`,
    [occasionAlertDays !== undefined ? Math.max(0, Number(occasionAlertDays) || 0) : existing[0].tailoring_occasion_alert_days,
      defaultDepositPercent !== undefined ? Math.min(100, Math.max(0, Number(defaultDepositPercent) || 0)) : existing[0].tailoring_default_deposit_percent,
      existing[0].id]
  );
  res.json(sanitizeCompany(rows[0]));
}));

// إعدادات الميزان الإلكتروني (اختياري بالكامل) + تنسيق باركود الوزن/السعر — طلب D (خضار
// وفواكه وبهارات). منفصل عن /company لنفس سبب /production و/reservations و/tailoring أعلاه.
router.put('/produce', requireRole('admin'), asyncHandler(async (req, res) => {
  const {
    scalePort, scaleBaudRate, scaleReadingFormat,
    weightBarcodeEnabled, weightBarcodePrefix, weightBarcodeCodeDigits, weightBarcodeValueDigits, weightBarcodeValueType,
  } = req.body;
  const { rows: existing } = await pool.query('SELECT * FROM companies ORDER BY created_at LIMIT 1');
  if (!existing[0]) return res.status(400).json({ error: 'بيانات المنشأة غير مهيأة بعد' });
  if (weightBarcodeValueType && !['weight_grams', 'price_cents'].includes(weightBarcodeValueType)) {
    return res.status(400).json({ error: 'نوع قيمة الباركود غير صالح' });
  }
  const { rows } = await pool.query(
    `UPDATE companies SET scale_port=$1, scale_baud_rate=$2, scale_reading_format=$3,
       weight_barcode_enabled=$4, weight_barcode_prefix=$5, weight_barcode_code_digits=$6, weight_barcode_value_digits=$7, weight_barcode_value_type=$8,
       updated_at=now() WHERE id=$9 RETURNING *`,
    [scalePort !== undefined ? (scalePort || null) : existing[0].scale_port,
      scaleBaudRate !== undefined ? Number(scaleBaudRate) || 9600 : existing[0].scale_baud_rate,
      scaleReadingFormat || existing[0].scale_reading_format,
      weightBarcodeEnabled !== undefined ? !!weightBarcodeEnabled : existing[0].weight_barcode_enabled,
      weightBarcodePrefix || existing[0].weight_barcode_prefix,
      weightBarcodeCodeDigits !== undefined ? Number(weightBarcodeCodeDigits) || 5 : existing[0].weight_barcode_code_digits,
      weightBarcodeValueDigits !== undefined ? Number(weightBarcodeValueDigits) || 5 : existing[0].weight_barcode_value_digits,
      weightBarcodeValueType || existing[0].weight_barcode_value_type,
      existing[0].id]
  );
  res.json(sanitizeCompany(rows[0]));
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
  res.json(sanitizeCompany(rows[0]));
}));

// Thermal printer config (frontend/electron/main.js's silent-print pipeline + pos.js's
// receipt/kitchen-ticket rendering): which installed printer each document type goes to,
// how many customer-copy prints, paper width, and digit style.
router.put('/printers', requireRole('admin'), asyncHandler(async (req, res) => {
  const { printerCustomerName, printerKitchenName, printerLabelName, printerCustomerCopies, printerPaperWidthMm, printerUseArabicIndicDigits } = req.body;
  if (printerPaperWidthMm !== undefined && !['58', '80'].includes(String(printerPaperWidthMm))) {
    return res.status(400).json({ error: 'عرض ورق غير صالح' });
  }
  const { rows: existing } = await pool.query('SELECT * FROM companies ORDER BY created_at LIMIT 1');
  if (!existing[0]) return res.status(400).json({ error: 'بيانات المنشأة غير مهيأة بعد' });
  const { rows } = await pool.query(
    `UPDATE companies SET printer_customer_name=$1, printer_kitchen_name=$2, printer_customer_copies=$3,
       printer_paper_width_mm=$4, printer_use_arabic_indic_digits=$5, printer_label_name=$6, updated_at=now() WHERE id=$7 RETURNING *`,
    [printerCustomerName !== undefined ? (printerCustomerName || null) : existing[0].printer_customer_name,
      printerKitchenName !== undefined ? (printerKitchenName || null) : existing[0].printer_kitchen_name,
      printerCustomerCopies !== undefined ? Math.max(1, Number(printerCustomerCopies) || 1) : existing[0].printer_customer_copies,
      printerPaperWidthMm !== undefined ? String(printerPaperWidthMm) : existing[0].printer_paper_width_mm,
      printerUseArabicIndicDigits !== undefined ? !!printerUseArabicIndicDigits : existing[0].printer_use_arabic_indic_digits,
      printerLabelName !== undefined ? (printerLabelName || null) : existing[0].printer_label_name,
      existing[0].id]
  );
  res.json(sanitizeCompany(rows[0]));
}));

// Optional SMTP relay (src/services/mailer.js) — only ever used to notify the admin that a
// regular user's password-reset request came in. The password is encrypted at rest and never
// sent back to the client; omit it on save to keep the existing one.
router.put('/smtp', requireRole('admin'), asyncHandler(async (req, res) => {
  const { smtpHost, smtpPort, smtpUser, smtpPassword, smtpSender, smtpSecure } = req.body;
  const { rows: existing } = await pool.query('SELECT * FROM companies ORDER BY created_at LIMIT 1');
  if (!existing[0]) return res.status(400).json({ error: 'بيانات المنشأة غير مهيأة بعد' });
  const passwordEnc = smtpPassword !== undefined
    ? (smtpPassword ? encryptSecret(smtpPassword) : null)
    : existing[0].smtp_password_enc;
  const { rows } = await pool.query(
    `UPDATE companies SET smtp_host=$1, smtp_port=$2, smtp_user=$3, smtp_password_enc=$4, smtp_sender=$5, smtp_secure=$6, updated_at=now() WHERE id=$7 RETURNING *`,
    [smtpHost !== undefined ? (smtpHost || null) : existing[0].smtp_host,
      smtpPort !== undefined ? (smtpPort ? Number(smtpPort) : null) : existing[0].smtp_port,
      smtpUser !== undefined ? (smtpUser || null) : existing[0].smtp_user,
      passwordEnc,
      smtpSender !== undefined ? (smtpSender || null) : existing[0].smtp_sender,
      smtpSecure !== undefined ? !!smtpSecure : existing[0].smtp_secure,
      existing[0].id]
  );
  res.json(sanitizeCompany(rows[0]));
}));

router.post('/smtp/test', requireRole('admin'), asyncHandler(async (req, res) => {
  const { to } = req.body;
  const target = (to && to.trim()) || req.user.email;
  if (!target) return res.status(400).json({ error: 'لا يوجد بريد لإرسال رسالة تجريبية إليه — أدخل بريداً أو اضبط بريد مدير النظام أولاً' });
  const result = await sendMail({ to: target, subject: 'بريد تجريبي', text: 'هذه رسالة تجريبية من نظام المحاسبة ونقاط البيع للتأكد من صحة إعدادات SMTP.' });
  if (!result.ok) return res.status(400).json({ error: `تعذّر الإرسال: ${result.error}` });
  res.json({ ok: true, sentTo: target });
}));

module.exports = router;
