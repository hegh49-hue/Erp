const { ApiError } = require('../middleware/asyncHandler');

/** Lazily flips any 'active' reservation past its hold duration to 'expired' — called before
 * every availability check/creation so no separate scheduled job is needed; an expired
 * reservation simply stops counting against availability the next time anyone asks. */
async function expireStaleReservations(client, itemId, warehouseId) {
  await client.query(
    `UPDATE stock_reservations SET status = 'expired', released_at = now()
     WHERE status = 'active' AND expires_at IS NOT NULL AND expires_at < now()
       AND ($1::uuid IS NULL OR item_id = $1) AND ($2::uuid IS NULL OR warehouse_id = $2)`,
    [itemId || null, warehouseId || null]
  );
}

/** Sum of this item+warehouse's still-active reservations — optionally excluding whatever is
 * held for `excludeEntityId` (a customer buying against their OWN reservation should never
 * be blocked by it). */
async function reservedQty(client, itemId, warehouseId, excludeEntityId) {
  await expireStaleReservations(client, itemId, warehouseId);
  const { rows } = await client.query(
    `SELECT COALESCE(SUM(qty),0) AS q FROM stock_reservations
     WHERE item_id = $1 AND warehouse_id = $2 AND status = 'active'
       AND ($3::uuid IS NULL OR held_for_entity_id IS NULL OR held_for_entity_id <> $3)`,
    [itemId, warehouseId, excludeEntityId || null]
  );
  return Number(rows[0].q);
}

/** available = on-hand balance - reserved-by-others. Never stored, always computed, so it
 * can never drift from the reservations actually held (see migration 036's header note). */
async function availableQty(client, itemId, warehouseId, excludeEntityId) {
  const { rows } = await client.query('SELECT qty FROM stock_balances WHERE item_id = $1 AND warehouse_id = $2', [itemId, warehouseId]);
  const balance = rows[0] ? Number(rows[0].qty) : 0;
  const reserved = await reservedQty(client, itemId, warehouseId, excludeEntityId);
  return balance - reserved;
}

async function createReservation(client, { itemId, warehouseId, batchId, qty, heldForEntityId, sourceType, sourceId, holdHours, createdBy }) {
  if (!(Number(qty) > 0)) throw new ApiError(400, 'كمية الحجز يجب أن تكون أكبر من صفر');
  const available = await availableQty(client, itemId, warehouseId, null);
  if (Number(qty) > available) throw new ApiError(400, `الكمية المتاحة للحجز غير كافية (المتاح: ${available})`);
  const expiresAt = holdHours ? new Date(Date.now() + Number(holdHours) * 3600 * 1000).toISOString() : null;
  const { rows } = await client.query(
    `INSERT INTO stock_reservations (item_id, warehouse_id, batch_id, qty, held_for_entity_id, source_type, source_id, expires_at, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
    [itemId, warehouseId, batchId || null, qty, heldForEntityId || null, sourceType || 'manual', sourceId || null, expiresAt, createdBy || null]
  );
  return rows[0];
}

async function releaseReservationsBySource(client, sourceType, sourceId, status) {
  await client.query(
    `UPDATE stock_reservations SET status = $1, released_at = now() WHERE source_type = $2 AND source_id = $3 AND status = 'active'`,
    [status || 'released', sourceType, sourceId]
  );
}

async function releaseReservation(client, id, status) {
  const { rows } = await client.query(
    `UPDATE stock_reservations SET status = $1, released_at = now() WHERE id = $2 AND status = 'active' RETURNING *`,
    [status || 'released', id]
  );
  if (!rows[0]) throw new ApiError(404, 'الحجز غير موجود أو تم تحريره مسبقاً');
  return rows[0];
}

/** Called when a sale actually goes through for a customer who holds an active reservation
 * on this item+warehouse — consumes (fulfills) up to `qty` of their own reservations,
 * oldest first, so the reservation disappears from "active" once delivered rather than
 * lingering until its hold expires. Does nothing if they hold none (plain unreserved sale). */
async function consumeReservationForSale(client, { itemId, warehouseId, heldForEntityId, qty }) {
  if (!heldForEntityId) return;
  await expireStaleReservations(client, itemId, warehouseId);
  const { rows } = await client.query(
    `SELECT * FROM stock_reservations WHERE item_id = $1 AND warehouse_id = $2 AND held_for_entity_id = $3 AND status = 'active' ORDER BY created_at`,
    [itemId, warehouseId, heldForEntityId]
  );
  let remaining = Number(qty);
  for (const r of rows) {
    if (remaining <= 0) break;
    const rQty = Number(r.qty);
    if (remaining >= rQty) {
      await client.query(`UPDATE stock_reservations SET status = 'fulfilled', released_at = now() WHERE id = $1`, [r.id]);
      remaining -= rQty;
    } else {
      await client.query(`UPDATE stock_reservations SET qty = $1 WHERE id = $2`, [rQty - remaining, r.id]);
      remaining = 0;
    }
  }
}

/** The one check every selling path (POS checkout, admin sales-invoice screens) must run
 * before issuing stock: is there enough available after other customers' reservations?
 * `allowOverride` (admin only — see posCheckout.js) lets a sale proceed anyway, same
 * fixed-role-override pattern as assertBatchNotExpired(). */
async function assertAvailableForSale(client, { itemId, warehouseId, qty, customerEntityId, allowOverride }) {
  if (allowOverride) return;
  const available = await availableQty(client, itemId, warehouseId, customerEntityId);
  if (Number(qty) > available) {
    throw new ApiError(400, `جزء من هذه الكمية محجوز لعميل آخر — المتاح فعلياً للبيع: ${available}`);
  }
}

module.exports = {
  expireStaleReservations, reservedQty, availableQty, createReservation,
  releaseReservationsBySource, releaseReservation, consumeReservationForSale, assertAvailableForSale,
};
