const { ApiError } = require('../middleware/asyncHandler');

/** Registers one physical serial-numbered unit (tire, device, warranted part) — normally
 * called once per unit right after/alongside a stock receipt, since a serial always starts
 *'in_stock' in a specific warehouse. */
async function registerSerial(client, { itemId, serialNo, warehouseId, batchId, purchaseDate, warrantyUntil, note, createdBy }) {
  if (!serialNo || !String(serialNo).trim()) throw new ApiError(400, 'الرقم التسلسلي مطلوب');
  try {
    const { rows } = await client.query(
      `INSERT INTO item_serials (item_id, serial_no, warehouse_id, batch_id, purchase_date, warranty_until, note, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [itemId, String(serialNo).trim(), warehouseId || null, batchId || null, purchaseDate || null, warrantyUntil || null, note || null, createdBy || null]
    );
    return rows[0];
  } catch (err) {
    if (err.code === 'SQLITE_CONSTRAINT_UNIQUE') throw new ApiError(409, `الرقم التسلسلي "${serialNo}" مسجّل مسبقاً لهذا الصنف`);
    throw err;
  }
}

/** Looks up a serial for sale, enforcing it's actually this item's, in this warehouse, and
 * still in stock — then marks it sold and links it to the invoice line once that line
 * exists (performCheckout calls this right after it knows the new line's id). */
async function getSellableSerial(client, { itemId, warehouseId, serialNo }) {
  const { rows } = await client.query(
    `SELECT * FROM item_serials WHERE item_id = $1 AND serial_no = $2`,
    [itemId, serialNo]
  );
  const serial = rows[0];
  if (!serial) throw new ApiError(404, `الرقم التسلسلي "${serialNo}" غير مسجّل لهذا الصنف`);
  if (serial.status !== 'in_stock') throw new ApiError(400, `الرقم التسلسلي "${serialNo}" غير متاح (الحالة: ${serial.status})`);
  if (warehouseId && serial.warehouse_id && serial.warehouse_id !== warehouseId) {
    throw new ApiError(400, `الرقم التسلسلي "${serialNo}" مسجّل في مستودع آخر`);
  }
  return serial;
}

async function markSerialSold(client, serialId, invoiceLineId) {
  await client.query(`UPDATE item_serials SET status = 'sold', sold_invoice_line_id = $1 WHERE id = $2`, [invoiceLineId, serialId]);
}

async function markSerialReturned(client, invoiceLineId) {
  await client.query(`UPDATE item_serials SET status = 'in_stock', sold_invoice_line_id = NULL WHERE sold_invoice_line_id = $1`, [invoiceLineId]);
}

async function searchBySerial(client, term) {
  const { rows } = await client.query(
    `SELECT s.*, i.name AS item_name, e.name AS warehouse_name
     FROM item_serials s JOIN items i ON i.id = s.item_id LEFT JOIN subledger_entities e ON e.id = s.warehouse_id
     WHERE s.serial_no LIKE $1 ORDER BY s.created_at DESC LIMIT 200`,
    [`%${term}%`]
  );
  return rows;
}

module.exports = { registerSerial, getSellableSerial, markSerialSold, markSerialReturned, searchBySerial };
