// أوامر الجملة/المجموعات (مدارس، شركات، مصانع) — fabric/tailoring Phase 2, the genuinely new
// piece Phase 3's own PR explicitly deferred here ("true per-line BOM-driven costing across
// several distinct outputs in one order"). One bulk_orders row per entity (a school, a
// company), with a bulk_order_lines line-items table; each line's `item_id` is just an
// ordinary item (service nature, not stock-tracked) that MAY have its own BOM — a "garment
// type" IS whatever an item+BOM already model, no new concept needed.
//
// Design decision: rather than extending work_orders to carry several independently-costed
// outputs in one row, each line generates its OWN work order(s) (kind='bulk_tailoring',
// ref_type='bulk_order_line', ref_id=line.id) reusing 100% of the existing, already-tested
// work-order engine (services/workOrders.js) unchanged. A line can have SEVERAL work orders
// over time — that's what "partial delivery in batches" needs, with no new work-order
// mechanism: `delivered_qty`/`invoiced_qty` simply accumulate as each batch work order
// completes/gets invoiced. See migration 040's own header note for the full rationale.
const { ApiError } = require('../middleware/asyncHandler');
const { nextDocNumber } = require('./docNumbering');
const { round2 } = require('./money');
const wo = require('./workOrders');
const { performCheckout } = require('./posCheckout');
const ExcelJS = require('exceljs');

// Narrow Excel IMPORT for exactly one table shape (the bulk-order line-items table) — not a
// generic import framework. Confirmed first that no import exists ANYWHERE else in this app
// (only services/export.js's own xlsx WRITE path) — exceljs can read workbooks too
// (workbook.xlsx.load(buffer)), so this reuses the same already-installed library rather than
// adding a new dependency. Expected header row (Arabic, first sheet, row 1): رمز الصنف/
// الكمية/سعر الوحدة/مقاس/اسم/ملاحظة — matched by Arabic header TEXT (not column position), so
// a reordered/narrower sheet still imports correctly. Returns RAW parsed rows (item lookup by
// SKU is left to the route, which already has a DB client) plus per-row parse errors.
async function parseBulkOrderLinesWorkbook(buffer) {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer);
  const sheet = workbook.worksheets[0];
  if (!sheet) throw new ApiError(400, 'ملف إكسل فارغ أو غير صالح');
  const headerRow = sheet.getRow(1);
  const colIndex = {};
  headerRow.eachCell((cell, colNumber) => {
    const text = String(cell.value || '').trim();
    if (text.includes('رمز')) colIndex.sku = colNumber;
    else if (text.includes('الكمية')) colIndex.qty = colNumber;
    else if (text.includes('سعر')) colIndex.unitPrice = colNumber;
    else if (text.includes('مقاس')) colIndex.sizeLabel = colNumber;
    else if (text.includes('اسم')) colIndex.personName = colNumber;
    else if (text.includes('ملاحظ')) colIndex.personNote = colNumber;
  });
  if (!colIndex.sku || !colIndex.qty) throw new ApiError(400, 'العمودان "رمز الصنف" و"الكمية" مطلوبان في ملف الإكسل');

  const rows = [];
  const errors = [];
  for (let r = 2; r <= sheet.rowCount; r++) {
    const row = sheet.getRow(r);
    const sku = String(row.getCell(colIndex.sku).value || '').trim();
    if (!sku) continue;
    const qty = Number(row.getCell(colIndex.qty).value);
    if (!(qty > 0)) { errors.push({ row: r, message: `كمية غير صحيحة للصنف "${sku}"` }); continue; }
    rows.push({
      rowNumber: r, sku, qty,
      unitPrice: colIndex.unitPrice ? Number(row.getCell(colIndex.unitPrice).value) || 0 : 0,
      sizeLabel: colIndex.sizeLabel ? String(row.getCell(colIndex.sizeLabel).value || '').trim() || null : null,
      personName: colIndex.personName ? String(row.getCell(colIndex.personName).value || '').trim() || null : null,
      personNote: colIndex.personNote ? String(row.getCell(colIndex.personNote).value || '').trim() || null : null,
    });
  }
  return { rows, errors };
}

async function fetchLines(client, bulkOrderId) {
  const { rows } = await client.query(
    `SELECT l.*, i.name AS item_name, i.sku FROM bulk_order_lines l JOIN items i ON i.id = l.item_id WHERE l.bulk_order_id = $1 ORDER BY l.created_at`,
    [bulkOrderId]
  );
  return rows.map((r) => ({
    ...r, qty: Number(r.qty), unit_price: Number(r.unit_price), delivered_qty: Number(r.delivered_qty), invoiced_qty: Number(r.invoiced_qty),
  }));
}

async function createBulkOrder(client, { customerEntityId, orderDate, dueDate, sourceWarehouseId, targetWarehouseId, note, lines, createdBy }) {
  if (!customerEntityId) throw new ApiError(400, 'العميل (الجهة) مطلوب');
  if (!Array.isArray(lines) || lines.length === 0) throw new ApiError(400, 'أضف سطراً واحداً على الأقل');
  const { rows: seqRows } = await client.query("UPDATE seq_counters SET value = value + 1 WHERE name = 'bulk_order_seq' RETURNING value AS n");
  const docNo = `BULK-${String(seqRows[0].n).padStart(5, '0')}`;
  const { rows } = await client.query(
    `INSERT INTO bulk_orders (doc_no, customer_entity_id, order_date, due_date, source_warehouse_id, target_warehouse_id, note, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
    [docNo, customerEntityId, orderDate || new Date().toISOString().slice(0, 10), dueDate || null, sourceWarehouseId || null, targetWarehouseId || null, note || null, createdBy || null]
  );
  const bulkOrder = rows[0];
  for (const l of lines) {
    if (!l.itemId || !(Number(l.qty) > 0)) continue;
    await client.query(
      `INSERT INTO bulk_order_lines (bulk_order_id, item_id, measurement_profile_id, size_label, person_name, person_note, qty, unit_price)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [bulkOrder.id, l.itemId, l.measurementProfileId || null, l.sizeLabel || null, l.personName || null, l.personNote || null, l.qty, l.unitPrice || 0]
    );
  }
  return bulkOrder;
}

/** Approving auto-generates ONE full-qty work order per line immediately ("an automatic
 * production order") — the mandate's own wording. Lines whose item has no active BOM still get
 * a work order (fabric/accessories can be consumed manually via /consume, exactly like any
 * other tailoring work order with no BOM), so approval always produces something trackable. */
async function approveBulkOrder(client, { bulkOrderId, userId }) {
  const { rows: boRows } = await client.query(
    `UPDATE bulk_orders SET status = 'approved', approved_by = $1, approved_at = now(), updated_at = now() WHERE id = $2 AND status = 'draft' RETURNING *`,
    [userId, bulkOrderId]
  );
  const bulkOrder = boRows[0];
  if (!bulkOrder) throw new ApiError(409, 'لا يمكن الاعتماد إلا من حالة مسودة');
  const lines = await fetchLines(client, bulkOrderId);
  const createdWorkOrders = [];
  for (const line of lines) {
    const { rows: bomRows } = await client.query('SELECT id FROM boms WHERE output_item_id = $1 AND is_active ORDER BY created_at DESC LIMIT 1', [line.item_id]);
    const workOrder = await wo.createWorkOrder(client, {
      kind: 'bulk_tailoring', refType: 'bulk_order_line', refId: line.id, customerEntityId: bulkOrder.customer_entity_id,
      bomId: bomRows[0]?.id || null, outputItemId: line.item_id, plannedQty: line.qty,
      sourceWarehouseId: bulkOrder.source_warehouse_id, targetWarehouseId: bulkOrder.target_warehouse_id,
      dueDate: bulkOrder.due_date, note: [line.person_name, line.size_label].filter(Boolean).join(' - ') || null, createdBy: userId,
    });
    // Approving the bulk order IS the production go-ahead for every line's work order — left
    // in 'draft' they couldn't be consumed against or completed until someone separately
    // approved each one by hand, defeating "an automatic production order".
    const approvedWorkOrder = await wo.approveWorkOrder(client, workOrder.id, userId);
    createdWorkOrders.push(approvedWorkOrder);
  }
  await client.query(`UPDATE bulk_orders SET status = 'in_progress', updated_at = now() WHERE id = $1`, [bulkOrderId]);
  return { bulkOrder, workOrders: createdWorkOrders };
}

/** An additional batch work order for a line beyond what approval already created — e.g. the
 * first batch under-delivered (damaged pieces, a reorder) or the admin deliberately wants to
 * split production into smaller batches. Capped at the line's own remaining (qty - delivered). */
async function createBatchWorkOrder(client, { lineId, qty, createdBy }) {
  const { rows: lineRows } = await client.query(
    `SELECT l.*, b.customer_entity_id, b.source_warehouse_id, b.target_warehouse_id, b.due_date
     FROM bulk_order_lines l JOIN bulk_orders b ON b.id = l.bulk_order_id WHERE l.id = $1`,
    [lineId]
  );
  const line = lineRows[0];
  if (!line) throw new ApiError(404, 'سطر أمر الجملة غير موجود');
  const remaining = round2(Number(line.qty) - Number(line.delivered_qty));
  const batchQty = Math.min(Number(qty) || remaining, remaining);
  if (!(batchQty > 0)) throw new ApiError(400, 'لا توجد كمية متبقية لهذا السطر لإنتاجها');
  const { rows: bomRows } = await client.query('SELECT id FROM boms WHERE output_item_id = $1 AND is_active ORDER BY created_at DESC LIMIT 1', [line.item_id]);
  const workOrder = await wo.createWorkOrder(client, {
    kind: 'bulk_tailoring', refType: 'bulk_order_line', refId: line.id, customerEntityId: line.customer_entity_id,
    bomId: bomRows[0]?.id || null, outputItemId: line.item_id, plannedQty: batchQty,
    sourceWarehouseId: line.source_warehouse_id, targetWarehouseId: line.target_warehouse_id, dueDate: line.due_date, createdBy,
  });
  // Same reasoning as approveBulkOrder: the admin requesting this batch IS the go-ahead.
  return wo.approveWorkOrder(client, workOrder.id, createdBy);
}

/** Completes a bulk-tailoring batch work order exactly like any other work order
 * (wo.completeWorkOrder — same IAS-2 good/waste cost split), then rolls the produced qty up
 * into its parent line's delivered_qty, and the bulk order's own status once every line is
 * fully delivered. */
async function completeBatchWorkOrder(client, { workOrderId, producedQty, wasteQty, createdBy }) {
  const { rows: woRows } = await client.query('SELECT * FROM work_orders WHERE id = $1', [workOrderId]);
  const workOrder = woRows[0];
  if (!workOrder || workOrder.ref_type !== 'bulk_order_line') throw new ApiError(404, 'أمر العمل ليس جزءاً من أمر جملة');
  const result = await wo.completeWorkOrder(client, { workOrderId, producedQty, wasteQty, createdBy });
  const produced = Number(result.workOrder.produced_qty);
  const { rows: lineRows } = await client.query(
    `UPDATE bulk_order_lines SET delivered_qty = delivered_qty + $1 WHERE id = $2 RETURNING *`,
    [produced, workOrder.ref_id]
  );
  const line = lineRows[0];
  const { rows: siblingLines } = await client.query('SELECT qty, delivered_qty FROM bulk_order_lines WHERE bulk_order_id = (SELECT bulk_order_id FROM bulk_order_lines WHERE id = $1)', [workOrder.ref_id]);
  const allDelivered = siblingLines.every((l) => Number(l.delivered_qty) >= Number(l.qty) - 0.0001);
  if (allDelivered) {
    await client.query(`UPDATE bulk_orders SET status = 'completed', updated_at = now() WHERE id = (SELECT bulk_order_id FROM bulk_order_lines WHERE id = $1)`, [workOrder.ref_id]);
  }
  return { ...result, line };
}

/** One combined credit invoice to the entity (school/company), covering whatever portion of
 * each line's delivered-but-not-yet-invoiced qty the caller asks for (defaults to all of it) —
 * same performCheckout() transaction every other invoicing path in this app reuses, so ZATCA
 * QR/numbering/COGS/journal-posting is byte-identical to a normal sale. */
async function invoiceBulkOrder(client, { bulkOrderId, lineQuantities, cashierId, payMethod, payEntityId, payMethodLabel, isFullTaxInvoice, user, createdBy }) {
  const { rows: boRows } = await client.query('SELECT * FROM bulk_orders WHERE id = $1', [bulkOrderId]);
  const bulkOrder = boRows[0];
  if (!bulkOrder) throw new ApiError(404, 'أمر الجملة غير موجود');
  const lines = await fetchLines(client, bulkOrderId);
  const items = [];
  const touched = [];
  for (const line of lines) {
    const availableToInvoice = round2(line.delivered_qty - line.invoiced_qty);
    if (availableToInvoice <= 0) continue;
    const requested = lineQuantities && lineQuantities[line.id] != null ? Number(lineQuantities[line.id]) : availableToInvoice;
    if (requested <= 0) continue;
    if (requested > availableToInvoice + 0.0001) throw new ApiError(400, 'الكمية المطلوب فوترتها تتجاوز الكمية المسلَّمة وغير المفوترة بعد لأحد السطور');
    items.push({ itemId: line.item_id, qty: requested, unitPriceOverride: line.unit_price, taxableOverride: true });
    touched.push({ lineId: line.id, qty: requested });
  }
  if (items.length === 0) throw new ApiError(400, 'لا توجد كميات مُسلَّمة وغير مفوترة بعد');

  const invoice = await performCheckout(client, user, {
    cashierId, warehouseId: bulkOrder.target_warehouse_id || bulkOrder.source_warehouse_id,
    payMethod: payMethod || 'credit_customer', payEntityId, payMethodLabel,
    customerId: bulkOrder.customer_entity_id, isFullTaxInvoice, items,
  });
  for (const t of touched) {
    await client.query('UPDATE bulk_order_lines SET invoiced_qty = invoiced_qty + $1 WHERE id = $2', [t.qty, t.lineId]);
  }
  return invoice;
}

/** Total fabric/accessory consumption across the WHOLE list — every child work order's actual
 * (or, before any consumption yet, planned) material cost summed — the auto-computation the
 * mandate asked for, with zero new costing logic (it's just SUM() over the existing per-line
 * work orders' own already-correct figures). */
async function totalConsumption(client, bulkOrderId) {
  const { rows } = await client.query(
    `SELECT COALESCE(SUM(w.planned_material_cost),0) AS planned_material, COALESCE(SUM(w.actual_material_cost),0) AS actual_material,
       COALESCE(SUM(w.planned_labor_cost),0) AS planned_labor, COALESCE(SUM(w.actual_labor_cost),0) AS actual_labor
     FROM work_orders w WHERE w.ref_type = 'bulk_order_line' AND w.ref_id IN (SELECT id FROM bulk_order_lines WHERE bulk_order_id = $1)`,
    [bulkOrderId]
  );
  const r = rows[0];
  return {
    plannedMaterial: Number(r.planned_material), actualMaterial: Number(r.actual_material),
    plannedLabor: Number(r.planned_labor), actualLabor: Number(r.actual_labor),
  };
}

module.exports = {
  fetchLines, createBulkOrder, approveBulkOrder, createBatchWorkOrder, completeBatchWorkOrder,
  invoiceBulkOrder, totalConsumption, parseBulkOrderLinesWorkbook,
};
