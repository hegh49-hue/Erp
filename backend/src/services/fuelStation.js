// Request J (محطة وقود ديزل) — core calculations and postings. Reuses, rather than
// reinvents: tanks are plain warehouses (stock_balances/receiveStock/issueStock), shifts are
// the existing cashier_shifts row (opened/closed exactly as every other sector already does),
// daily-gauge adjustments reuse services/inventory.js's adjustStock() (account 5900, same as
// every other inventory-count variance in this app), and tanker receiving reuses the existing
// purchasing cycle's own posting via two override columns on purchase_invoice_lines.
const ExcelJS = require('exceljs');
const { ApiError } = require('../middleware/asyncHandler');
const { adjustStock } = require('./inventory');

// استيراد جدول المعايرة من إكسل (البند 2) — نفس أسلوب services/bulkOrders.js's
// parseBulkOrderLinesWorkbook تماماً (exceljs، مطابقة بعناوين عربية لا بموضع العمود)، لعمودين
// فقط هذه المرة: "الارتفاع" (سم) و"اللترات". صفوف خام فقط — لا قيمة تُخترَع، أي صف ناقص يُرفَض.
async function parseCalibrationWorkbook(buffer) {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer);
  const sheet = workbook.worksheets[0];
  if (!sheet) throw new ApiError(400, 'ملف إكسل فارغ أو غير صالح');
  const headerRow = sheet.getRow(1);
  const colIndex = {};
  headerRow.eachCell((cell, colNumber) => {
    const text = String(cell.value || '').trim();
    if (text.includes('ارتفاع')) colIndex.heightCm = colNumber;
    else if (text.includes('لتر')) colIndex.liters = colNumber;
  });
  if (!colIndex.heightCm || !colIndex.liters) throw new ApiError(400, 'العمودان "الارتفاع" و"اللترات" مطلوبان في ملف الإكسل');
  const rows = []; const errors = [];
  for (let r = 2; r <= sheet.rowCount; r += 1) {
    const row = sheet.getRow(r);
    const heightCm = row.getCell(colIndex.heightCm).value;
    const liters = row.getCell(colIndex.liters).value;
    if (heightCm == null && liters == null) continue;
    if (!(Number(heightCm) >= 0) || !(Number(liters) >= 0)) { errors.push({ row: r, message: 'قيمة ارتفاع أو لترات غير صحيحة' }); continue; }
    rows.push({ heightCm: Number(heightCm), liters: Number(liters) });
  }
  return { rows, errors };
}

/** Linear interpolation of a dipstick height (cm) to liters from the tank's own calibration
 * table — NEVER extrapolated beyond the lowest/highest point the facility itself entered (no
 * invented reading outside measured data, per the governing "don't invent values" rule). */
function interpolateLiters(points, heightCm) {
  if (!Array.isArray(points) || points.length < 2) {
    throw new ApiError(400, 'جدول معايرة الخزان يحتاج نقطتين على الأقل');
  }
  const sorted = [...points].map((p) => ({ heightCm: Number(p.height_cm ?? p.heightCm), liters: Number(p.liters) })).sort((a, b) => a.heightCm - b.heightCm);
  const h = Number(heightCm);
  if (h < sorted[0].heightCm || h > sorted[sorted.length - 1].heightCm) {
    throw new ApiError(400, `القراءة (${h} سم) خارج نطاق جدول المعايرة المُدخَل (${sorted[0].heightCm} - ${sorted[sorted.length - 1].heightCm} سم)`);
  }
  for (let i = 0; i < sorted.length - 1; i += 1) {
    const a = sorted[i]; const b = sorted[i + 1];
    if (h >= a.heightCm && h <= b.heightCm) {
      if (b.heightCm === a.heightCm) return a.liters;
      const ratio = (h - a.heightCm) / (b.heightCm - a.heightCm);
      return a.liters + ratio * (b.liters - a.liters);
    }
  }
  return sorted[sorted.length - 1].liters;
}

async function getTankCalibration(client, tankId) {
  const { rows } = await client.query('SELECT * FROM fuel_tank_calibration_points WHERE tank_id = $1 ORDER BY height_cm', [tankId]);
  return rows;
}

async function gaugeToLiters(client, tankId, heightCm) {
  const points = await getTankCalibration(client, tankId);
  return interpolateLiters(points, heightCm);
}

/** Opens a meter reading for a nozzle against an already-open cashier_shifts row — the exact
 * same shift a cashier opens via the pre-existing POST /pos/shifts/open, no fuel-specific
 * shift concept needed. `pricePerLiter` defaults to the tank's fuel item's current catalog
 * price (never invented) and is snapshotted so a later price change mid-shift doesn't
 * retroactively alter this reading's own figures. */
async function openNozzleReading(client, { cashierShiftId, nozzleId, openingReading, pricePerLiter, createdBy }) {
  const { rows: shiftRows } = await client.query('SELECT * FROM cashier_shifts WHERE id = $1', [cashierShiftId]);
  if (!shiftRows[0]) throw new ApiError(404, 'الشفت غير موجود');
  if (shiftRows[0].status !== 'open') throw new ApiError(409, 'لا يمكن فتح قراءة عدّاد على شفت مغلق');
  const { rows: nozzleRows } = await client.query(
    `SELECT n.*, t.fuel_item_id FROM fuel_nozzles n JOIN fuel_tanks t ON t.id = n.tank_id WHERE n.id = $1`, [nozzleId]
  );
  if (!nozzleRows[0]) throw new ApiError(404, 'الطرمبة غير موجودة');
  const { rows: openRows } = await client.query(
    'SELECT id FROM fuel_nozzle_readings WHERE nozzle_id = $1 AND closing_reading IS NULL', [nozzleId]
  );
  if (openRows[0]) throw new ApiError(409, 'توجد قراءة مفتوحة بالفعل على هذه الطرمبة — أغلقها أولاً');
  if (!(Number(openingReading) >= 0)) throw new ApiError(400, 'قراءة العدّاد الافتتاحية غير صحيحة');
  let price = pricePerLiter;
  if (price == null || price === '') {
    const { rows: itemRows } = await client.query('SELECT price FROM items WHERE id = $1', [nozzleRows[0].fuel_item_id]);
    price = itemRows[0]?.price;
  }
  if (!(Number(price) >= 0)) throw new ApiError(400, 'سعر اللتر غير صحيح');
  const { rows } = await client.query(
    `INSERT INTO fuel_nozzle_readings (cashier_shift_id, nozzle_id, price_per_liter, opening_reading, created_by)
     VALUES ($1,$2,$3,$4,$5) RETURNING *`,
    [cashierShiftId, nozzleId, Number(price), Number(openingReading), createdBy || null]
  );
  return rows[0];
}

/** Closes a meter reading. A closing reading lower than opening (meter reset/replaced) is
 * blocked unless an override reason + an admin or fuel_shift_close_approve-permitted user
 * provides it — enforced by the caller (routes/fuelStation.js) checking the permission before
 * calling this with `allowOverride: true`; this function only enforces the reason is present. */
async function closeNozzleReading(client, { readingId, closingReading, overrideReason, overrideBy, allowOverride }) {
  const { rows } = await client.query('SELECT * FROM fuel_nozzle_readings WHERE id = $1', [readingId]);
  const reading = rows[0];
  if (!reading) throw new ApiError(404, 'قراءة العدّاد غير موجودة');
  if (reading.closing_reading != null) throw new ApiError(409, 'هذه القراءة مُغلَقة بالفعل');
  const closing = Number(closingReading);
  if (!(closing >= 0)) throw new ApiError(400, 'قراءة العدّاد الختامية غير صحيحة');
  if (closing < Number(reading.opening_reading)) {
    if (!allowOverride) throw new ApiError(403, 'القراءة الختامية أقل من الافتتاحية — يلزم سبب موثَّق وصلاحية لتصحيحها');
    if (!overrideReason || !String(overrideReason).trim()) throw new ApiError(400, 'سبب تصحيح القراءة مطلوب');
  }
  const litersSold = closing - Number(reading.opening_reading);
  const { rows: updated } = await client.query(
    `UPDATE fuel_nozzle_readings SET closing_reading = $1, liters_sold = $2, override_reason = $3, override_by = $4, closed_at = $5
     WHERE id = $6 RETURNING *`,
    [closing, litersSold, overrideReason || null, overrideReason ? (overrideBy || null) : null, new Date(), readingId]
  );
  return updated[0];
}

/** Daily tank gauge reconciliation (point 5) — pure preview math; the caller decides whether
 * to persist a draft row and, separately, whether/when to approve (which posts the
 * adjustment). opening_liters/closing_liters come from THIS tank's own calibration table;
 * received_liters and metered_sales_liters are summed from this app's own already-recorded
 * tanker receipts / nozzle readings for the gauge date, never invented. */
async function computeDailyGaugeReconciliation(client, { tankId, gaugeDate, openingGaugeCm, closingGaugeCm }) {
  const { rows: tankRows } = await client.query('SELECT * FROM fuel_tanks WHERE id = $1', [tankId]);
  const tank = tankRows[0];
  if (!tank) throw new ApiError(404, 'الخزان غير موجود');
  const openingLiters = await gaugeToLiters(client, tankId, openingGaugeCm);
  const closingLiters = await gaugeToLiters(client, tankId, closingGaugeCm);

  const { rows: receiptRows } = await client.query(
    `SELECT COALESCE(SUM(actual_received_liters), 0) AS total FROM fuel_tanker_receipts
     WHERE tank_id = $1 AND status = 'posted' AND date(posted_at) = $2`,
    [tankId, gaugeDate]
  );
  const receivedLiters = Number(receiptRows[0].total);

  const { rows: salesRows } = await client.query(
    `SELECT COALESCE(SUM(r.liters_sold), 0) AS total FROM fuel_nozzle_readings r
     JOIN fuel_nozzles n ON n.id = r.nozzle_id
     WHERE n.tank_id = $1 AND r.closing_reading IS NOT NULL AND date(r.closed_at) = $2`,
    [tankId, gaugeDate]
  );
  const meteredSalesLiters = Number(salesRows[0].total);

  const expectedClosingLiters = openingLiters + receivedLiters - meteredSalesLiters;
  const varianceLiters = closingLiters - expectedClosingLiters;
  const variancePercent = expectedClosingLiters !== 0 ? (varianceLiters / expectedClosingLiters) * 100 : null;

  return {
    tank, openingLiters, closingLiters, receivedLiters, meteredSalesLiters,
    expectedClosingLiters, varianceLiters, variancePercent,
    toleranceExceeded: tank.tolerance_percent != null && variancePercent != null && Math.abs(variancePercent) > Number(tank.tolerance_percent),
  };
}

/** Approving a saved fuel_daily_gauges row posts the variance as a plain stock adjustment
 * against the tank's own warehouse/fuel item — i.e. the SAME account (5900) and the SAME
 * function (services/inventory.js's adjustStock) every other sector's inventory-count
 * variance already posts through. */
async function approveDailyGauge(client, { gaugeId, approvedBy }) {
  const { rows } = await client.query('SELECT * FROM fuel_daily_gauges WHERE id = $1', [gaugeId]);
  const gauge = rows[0];
  if (!gauge) throw new ApiError(404, 'سجل المطابقة اليومية غير موجود');
  if (gauge.status !== 'draft') throw new ApiError(409, 'هذا السجل معتمَد بالفعل');
  const { rows: tankRows } = await client.query('SELECT * FROM fuel_tanks WHERE id = $1', [gauge.tank_id]);
  const tank = tankRows[0];
  let entryId = null;
  if (Number(gauge.variance_liters) !== 0) {
    const { entry } = await adjustStock(client, {
      itemId: tank.fuel_item_id, warehouseId: tank.warehouse_id, qty: Number(gauge.variance_liters),
      moveDate: gauge.gauge_date, note: `تسوية مطابقة خزان يومية (${gauge.gauge_date})`,
      createdBy: approvedBy, sourceType: 'fuel_daily_gauge', sourceId: gauge.id,
    });
    entryId = entry?.id || null;
  }
  const { rows: updated } = await client.query(
    `UPDATE fuel_daily_gauges SET status = 'approved', adjustment_journal_entry_id = $1, approved_by = $2, approved_at = $3 WHERE id = $4 RETURNING *`,
    [entryId, approvedBy, new Date(), gaugeId]
  );
  return updated[0];
}

/** Tanker receiving (point 6) — computes the actual received liters from gauge readings
 * before/after unloading, then sets the two override columns on the matching
 * purchase_invoice_line so the EXISTING purchase-invoice posting endpoint (POST
 * /purchase-invoices/:id/post, unchanged) receives the real quantity/cost instead of face
 * value, exactly like produce's purchase_loss_percent already does for a different kind of
 * receiving variance. The invoice/AP itself is untouched — only the stock receipt adjusts. */
async function recordTankerReceipt(client, {
  tankId, tankerNumber, driverName, purchaseInvoiceId, purchaseInvoiceLineId,
  gaugeBeforeCm, gaugeAfterCm, density, temperatureC, createdBy,
}) {
  const { rows: lineRows } = await client.query(
    `SELECT l.*, i.id AS item_id FROM purchase_invoice_lines l JOIN items i ON i.id = l.item_id WHERE l.id = $1 AND l.invoice_id = $2`,
    [purchaseInvoiceLineId, purchaseInvoiceId]
  );
  const line = lineRows[0];
  if (!line) throw new ApiError(404, 'بند فاتورة المشتريات غير موجود');
  const { rows: invRows } = await client.query('SELECT status FROM purchase_invoices WHERE id = $1', [purchaseInvoiceId]);
  if (!invRows[0]) throw new ApiError(404, 'فاتورة المشتريات غير موجودة');
  if (invRows[0].status !== 'draft') throw new ApiError(409, 'فاتورة المشتريات ليست في حالة مسودة');

  const computedBefore = await gaugeToLiters(client, tankId, gaugeBeforeCm);
  const computedAfter = await gaugeToLiters(client, tankId, gaugeAfterCm);
  const actualReceivedLiters = computedAfter - computedBefore;
  if (!(actualReceivedLiters > 0)) throw new ApiError(400, 'قراءة الخزان بعد التفريغ يجب أن تكون أكبر من القراءة قبله');
  const invoicedQty = Number(line.qty);
  const variance = actualReceivedLiters - invoicedQty;
  const invoicedTotal = invoicedQty * Number(line.unit_cost);
  const adjustedUnitCost = invoicedTotal / actualReceivedLiters;

  await client.query(
    'UPDATE purchase_invoice_lines SET received_qty_override = $1, received_unit_cost_override = $2 WHERE id = $3',
    [actualReceivedLiters, adjustedUnitCost, purchaseInvoiceLineId]
  );

  const { rows } = await client.query(
    `INSERT INTO fuel_tanker_receipts
       (tank_id, tanker_number, driver_name, purchase_invoice_id, purchase_invoice_line_id, invoiced_qty_liters,
        gauge_before_cm, gauge_after_cm, computed_liters_before, computed_liters_after, actual_received_liters,
        variance_liters, density, temperature_c, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING *`,
    [tankId, tankerNumber || null, driverName || null, purchaseInvoiceId, purchaseInvoiceLineId, invoicedQty,
      gaugeBeforeCm, gaugeAfterCm, computedBefore, computedAfter, actualReceivedLiters,
      variance, density ?? null, temperatureC ?? null, createdBy || null]
  );
  return rows[0];
}

async function markTankerReceiptPosted(client, receiptId) {
  await client.query(`UPDATE fuel_tanker_receipts SET status = 'posted', posted_at = $1 WHERE id = $2`, [new Date(), receiptId]);
}

module.exports = {
  interpolateLiters, getTankCalibration, gaugeToLiters, parseCalibrationWorkbook,
  openNozzleReading, closeNozzleReading,
  computeDailyGaugeReconciliation, approveDailyGauge,
  recordTankerReceipt, markTankerReceiptPosted,
};
