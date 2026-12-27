// Request J (محطة وقود ديزل) — tanks/pumps/nozzles/calibration, meter readings on the
// existing cashier_shifts, daily gauge reconciliation, and tanker receiving. See
// services/fuelStation.js's header for what each of these reuses instead of reinventing.
const express = require('express');
const { pool, withTransaction } = require('../db/pool');
const { asyncHandler, ApiError } = require('../middleware/asyncHandler');
const { requireRole, hasPermission } = require('../middleware/auth');
const recovery = require('../services/recovery');
const fuel = require('../services/fuelStation');

const router = express.Router();
const staff = requireRole('admin', 'accountant', 'cashier');
const adminOnly = requireRole('admin');

// ---------- الخزانات ----------
router.get('/tanks', staff, asyncHandler(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT t.*, w.name AS warehouse_name, i.name AS fuel_item_name,
            COALESCE(sb.qty, 0) AS current_liters, COALESCE(sb.avg_cost, 0) AS avg_cost
     FROM fuel_tanks t
     JOIN subledger_entities w ON w.id = t.warehouse_id
     JOIN items i ON i.id = t.fuel_item_id
     LEFT JOIN stock_balances sb ON sb.item_id = t.fuel_item_id AND sb.warehouse_id = t.warehouse_id
     ORDER BY w.name`
  );
  res.json(rows);
}));

router.post('/tanks', adminOnly, asyncHandler(async (req, res) => {
  const { warehouseId, fuelItemId, capacityLiters, tolerancePercent } = req.body;
  if (!warehouseId || !fuelItemId) throw new ApiError(400, 'المستودع وصنف الوقود مطلوبان');
  const { rows } = await pool.query(
    `INSERT INTO fuel_tanks (warehouse_id, fuel_item_id, capacity_liters, tolerance_percent) VALUES ($1,$2,$3,$4) RETURNING *`,
    [warehouseId, fuelItemId, Number(capacityLiters) || 0, tolerancePercent != null && tolerancePercent !== '' ? Number(tolerancePercent) : null]
  );
  await recovery.logSecurityEvent(pool, { eventType: 'fuel_tank_created', userId: req.user.id, email: req.user.username, detail: `إنشاء خزان وقود` });
  res.status(201).json(rows[0]);
}));

router.put('/tanks/:id', adminOnly, asyncHandler(async (req, res) => {
  const { capacityLiters, tolerancePercent, isActive } = req.body;
  const { rows } = await pool.query(
    `UPDATE fuel_tanks SET capacity_liters = COALESCE($1, capacity_liters), tolerance_percent = $2, is_active = COALESCE($3, is_active) WHERE id = $4 RETURNING *`,
    [capacityLiters != null ? Number(capacityLiters) : null, tolerancePercent != null && tolerancePercent !== '' ? Number(tolerancePercent) : null, isActive, req.params.id]
  );
  if (!rows[0]) throw new ApiError(404, 'الخزان غير موجود');
  res.json(rows[0]);
}));

// ---------- جدول المعايرة ----------
router.get('/tanks/:id/calibration', staff, asyncHandler(async (req, res) => {
  res.json(await fuel.getTankCalibration(pool, req.params.id));
}));

router.post('/tanks/:id/calibration', adminOnly, asyncHandler(async (req, res) => {
  const { heightCm, liters } = req.body;
  if (!(Number(heightCm) >= 0) || !(Number(liters) >= 0)) throw new ApiError(400, 'الارتفاع واللترات يجب أن يكونا رقمين غير سالبين');
  const { rows } = await pool.query(
    `INSERT INTO fuel_tank_calibration_points (tank_id, height_cm, liters) VALUES ($1,$2,$3)
     ON CONFLICT (tank_id, height_cm) DO UPDATE SET liters = $3 RETURNING *`,
    [req.params.id, Number(heightCm), Number(liters)]
  );
  res.status(201).json(rows[0]);
}));

// استيراد مجمَّع من جدول (مثلاً بعد قراءته من Excel في الواجهة) — صفوف {heightCm, liters}
// فقط، بلا أي قيمة مُخترَعة؛ يستبدل كل نقطة بنفس الارتفاع إن كانت موجودة (upsert).
router.post('/tanks/:id/calibration/bulk', adminOnly, asyncHandler(async (req, res) => {
  const { rows: points } = req.body;
  if (!Array.isArray(points) || points.length < 2) throw new ApiError(400, 'جدول المعايرة يحتاج صفّين على الأقل');
  const result = await withTransaction(async (client) => {
    const saved = [];
    for (const p of points) {
      if (!(Number(p.heightCm) >= 0) || !(Number(p.liters) >= 0)) throw new ApiError(400, 'كل صف يحتاج ارتفاعاً ولترات صحيحة');
      const { rows } = await client.query(
        `INSERT INTO fuel_tank_calibration_points (tank_id, height_cm, liters) VALUES ($1,$2,$3)
         ON CONFLICT (tank_id, height_cm) DO UPDATE SET liters = $3 RETURNING *`,
        [req.params.id, Number(p.heightCm), Number(p.liters)]
      );
      saved.push(rows[0]);
    }
    return saved;
  });
  res.status(201).json(result);
}));

router.post('/tanks/:id/calibration/import', adminOnly, asyncHandler(async (req, res) => {
  const { fileDataBase64 } = req.body;
  if (!fileDataBase64) throw new ApiError(400, 'محتوى ملف الإكسل مطلوب');
  const base64 = fileDataBase64.includes(',') ? fileDataBase64.split(',')[1] : fileDataBase64;
  const buffer = Buffer.from(base64, 'base64');
  const { rows, errors } = await fuel.parseCalibrationWorkbook(buffer);
  const saved = await withTransaction(async (client) => {
    const out = [];
    for (const p of rows) {
      const { rows: r } = await client.query(
        `INSERT INTO fuel_tank_calibration_points (tank_id, height_cm, liters) VALUES ($1,$2,$3)
         ON CONFLICT (tank_id, height_cm) DO UPDATE SET liters = $3 RETURNING *`,
        [req.params.id, p.heightCm, p.liters]
      );
      out.push(r[0]);
    }
    return out;
  });
  res.status(201).json({ points: saved, errors });
}));

router.delete('/calibration/:id', adminOnly, asyncHandler(async (req, res) => {
  await pool.query('DELETE FROM fuel_tank_calibration_points WHERE id = $1', [req.params.id]);
  res.status(204).end();
}));

// ---------- المضخات والطرمبات ----------
router.get('/pumps', staff, asyncHandler(async (req, res) => {
  const { rows } = await pool.query('SELECT * FROM fuel_pumps ORDER BY code');
  res.json(rows);
}));
router.post('/pumps', adminOnly, asyncHandler(async (req, res) => {
  const { code, name } = req.body;
  if (!code || !name) throw new ApiError(400, 'رمز المضخة واسمها مطلوبان');
  const { rows } = await pool.query('INSERT INTO fuel_pumps (code, name) VALUES ($1,$2) RETURNING *', [code, name]);
  res.status(201).json(rows[0]);
}));

router.get('/nozzles', staff, asyncHandler(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT n.*, p.code AS pump_code, p.name AS pump_name, t.warehouse_id, w.name AS tank_name, i.name AS fuel_item_name, i.price AS catalog_price
     FROM fuel_nozzles n JOIN fuel_pumps p ON p.id = n.pump_id JOIN fuel_tanks t ON t.id = n.tank_id
     JOIN subledger_entities w ON w.id = t.warehouse_id JOIN items i ON i.id = t.fuel_item_id
     ORDER BY p.code, n.code`
  );
  res.json(rows);
}));
router.post('/nozzles', adminOnly, asyncHandler(async (req, res) => {
  const { pumpId, tankId, code, label } = req.body;
  if (!pumpId || !tankId || !code) throw new ApiError(400, 'المضخة والخزان ورمز الطرمبة مطلوبة');
  const { rows } = await pool.query(
    'INSERT INTO fuel_nozzles (pump_id, tank_id, code, label) VALUES ($1,$2,$3,$4) RETURNING *',
    [pumpId, tankId, code, label || null]
  );
  res.status(201).json(rows[0]);
}));

// الطرمبات التي لا تحمل قراءة مفتوحة حالياً — تُستخدَم في شاشة نقطة البيع لمنع البيع منها
// (نقطة 3: "لا يمكن للطرمبة البيع على شفت مُغلَق").
router.get('/nozzles/open-readings', staff, asyncHandler(async (req, res) => {
  const { cashierShiftId } = req.query;
  if (!cashierShiftId) throw new ApiError(400, 'معرّف الشفت مطلوب');
  const { rows } = await pool.query(
    `SELECT r.*, n.code AS nozzle_code, n.label AS nozzle_label, p.code AS pump_code
     FROM fuel_nozzle_readings r JOIN fuel_nozzles n ON n.id = r.nozzle_id JOIN fuel_pumps p ON p.id = n.pump_id
     WHERE r.cashier_shift_id = $1 AND r.closing_reading IS NULL ORDER BY p.code, n.code`,
    [cashierShiftId]
  );
  res.json(rows);
}));

// ---------- قراءات العدّاد ----------
router.post('/nozzle-readings/open', staff, asyncHandler(async (req, res) => {
  const { cashierShiftId, nozzleId, openingReading, pricePerLiter } = req.body;
  const result = await withTransaction((client) => fuel.openNozzleReading(client, {
    cashierShiftId, nozzleId, openingReading, pricePerLiter, createdBy: req.user.id,
  }));
  await recovery.logSecurityEvent(pool, { eventType: 'fuel_reading_opened', userId: req.user.id, email: req.user.username, detail: `فتح قراءة عدّاد طرمبة` });
  res.status(201).json(result);
}));

router.post('/nozzle-readings/:id/close', staff, asyncHandler(async (req, res) => {
  const { closingReading, overrideReason } = req.body;
  const { rows } = await pool.query('SELECT opening_reading FROM fuel_nozzle_readings WHERE id = $1', [req.params.id]);
  if (!rows[0]) throw new ApiError(404, 'قراءة العدّاد غير موجودة');
  const needsOverride = Number(closingReading) < Number(rows[0].opening_reading);
  if (needsOverride && !(await hasPermission(pool, req.user, 'fuel_meter_reading_override'))) {
    throw new ApiError(403, 'القراءة الختامية أقل من الافتتاحية — تحتاج صلاحية "تصحيح قراءة عدّاد طرمبة"');
  }
  const result = await withTransaction((client) => fuel.closeNozzleReading(client, {
    readingId: req.params.id, closingReading, overrideReason, overrideBy: req.user.id, allowOverride: needsOverride,
  }));
  await recovery.logSecurityEvent(pool, { eventType: 'fuel_reading_closed', userId: req.user.id, email: req.user.username, detail: `إغلاق قراءة عدّاد طرمبة${needsOverride ? ' (بتصحيح)' : ''}` });
  res.json(result);
}));

router.get('/nozzle-readings', staff, asyncHandler(async (req, res) => {
  const { cashierShiftId, nozzleId } = req.query;
  const params = []; let where = '1=1';
  if (cashierShiftId) { params.push(cashierShiftId); where += ` AND r.cashier_shift_id = $${params.length}`; }
  if (nozzleId) { params.push(nozzleId); where += ` AND r.nozzle_id = $${params.length}`; }
  const { rows } = await pool.query(
    `SELECT r.*, n.code AS nozzle_code, p.code AS pump_code FROM fuel_nozzle_readings r
     JOIN fuel_nozzles n ON n.id = r.nozzle_id JOIN fuel_pumps p ON p.id = n.pump_id
     WHERE ${where} ORDER BY r.created_at DESC`,
    params
  );
  res.json(rows);
}));

// ---------- المطابقة اليومية للخزان ----------
router.post('/tanks/:id/daily-gauge/preview', staff, asyncHandler(async (req, res) => {
  const { gaugeDate, openingGaugeCm, closingGaugeCm } = req.body;
  const result = await fuel.computeDailyGaugeReconciliation(pool, { tankId: req.params.id, gaugeDate, openingGaugeCm, closingGaugeCm });
  res.json(result);
}));

router.post('/tanks/:id/daily-gauge', staff, asyncHandler(async (req, res) => {
  const { gaugeDate, openingGaugeCm, closingGaugeCm, note } = req.body;
  if (!gaugeDate) throw new ApiError(400, 'تاريخ المطابقة مطلوب');
  const preview = await fuel.computeDailyGaugeReconciliation(pool, { tankId: req.params.id, gaugeDate, openingGaugeCm, closingGaugeCm });
  const { rows } = await pool.query(
    `INSERT INTO fuel_daily_gauges
       (tank_id, gauge_date, opening_gauge_cm, closing_gauge_cm, opening_liters, closing_liters, received_liters,
        metered_sales_liters, expected_closing_liters, variance_liters, variance_percent, note, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
     ON CONFLICT (tank_id, gauge_date) DO UPDATE SET
       opening_gauge_cm=$3, closing_gauge_cm=$4, opening_liters=$5, closing_liters=$6, received_liters=$7,
       metered_sales_liters=$8, expected_closing_liters=$9, variance_liters=$10, variance_percent=$11, note=$12
     RETURNING *`,
    [req.params.id, gaugeDate, openingGaugeCm, closingGaugeCm, preview.openingLiters, preview.closingLiters, preview.receivedLiters,
      preview.meteredSalesLiters, preview.expectedClosingLiters, preview.varianceLiters, preview.variancePercent, note || null, req.user.id]
  );
  res.status(201).json({ ...rows[0], toleranceExceeded: preview.toleranceExceeded });
}));

router.get('/daily-gauges', staff, asyncHandler(async (req, res) => {
  const { tankId } = req.query;
  const params = []; let where = '1=1';
  if (tankId) { params.push(tankId); where += ` AND g.tank_id = $${params.length}`; }
  const { rows } = await pool.query(
    `SELECT g.*, w.name AS tank_name FROM fuel_daily_gauges g
     JOIN fuel_tanks t ON t.id = g.tank_id JOIN subledger_entities w ON w.id = t.warehouse_id
     WHERE ${where} ORDER BY g.gauge_date DESC`,
    params
  );
  res.json(rows);
}));

router.post('/daily-gauges/:id/approve', requireRole('admin', 'accountant'), asyncHandler(async (req, res) => {
  const result = await withTransaction((client) => fuel.approveDailyGauge(client, { gaugeId: req.params.id, approvedBy: req.user.id }));
  await recovery.logSecurityEvent(pool, { eventType: 'fuel_daily_gauge_approved', userId: req.user.id, email: req.user.username, detail: `اعتماد مطابقة خزان يومية (فرق ${result.variance_liters} لتر)` });
  res.json(result);
}));

// ---------- استلام الوايت (Tanker receiving) ----------
router.post('/tanker-receipts', requireRole('admin', 'accountant'), asyncHandler(async (req, res) => {
  const { tankId, tankerNumber, driverName, purchaseInvoiceId, purchaseInvoiceLineId, gaugeBeforeCm, gaugeAfterCm, density, temperatureC } = req.body;
  const result = await withTransaction((client) => fuel.recordTankerReceipt(client, {
    tankId, tankerNumber, driverName, purchaseInvoiceId, purchaseInvoiceLineId, gaugeBeforeCm, gaugeAfterCm, density, temperatureC, createdBy: req.user.id,
  }));
  await recovery.logSecurityEvent(pool, { eventType: 'fuel_tanker_receipt_recorded', userId: req.user.id, email: req.user.username, detail: `تسجيل استلام وايت (${result.actual_received_liters} لتر)` });
  res.status(201).json(result);
}));

router.get('/tanker-receipts', staff, asyncHandler(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT r.*, w.name AS tank_name, s.name AS supplier_name, pi.number AS invoice_number
     FROM fuel_tanker_receipts r
     JOIN fuel_tanks t ON t.id = r.tank_id JOIN subledger_entities w ON w.id = t.warehouse_id
     JOIN purchase_invoices pi ON pi.id = r.purchase_invoice_id
     LEFT JOIN subledger_entities s ON s.id = pi.supplier_entity_id
     ORDER BY r.created_at DESC`
  );
  res.json(rows);
}));

// يُستدعى بعد POST /purchase-invoices/:id/post (التي تستهلك received_qty_override/
// received_unit_cost_override المضبوطَين أعلاه تلقائياً بلا أي تعديل عليها) — فقط لتعليم
// سجل الاستلام نفسه "مُرحَّل" لعرضه في التقارير.
router.post('/tanker-receipts/:id/mark-posted', requireRole('admin', 'accountant'), asyncHandler(async (req, res) => {
  await fuel.markTankerReceiptPosted(pool, req.params.id);
  res.status(204).end();
}));

module.exports = router;
