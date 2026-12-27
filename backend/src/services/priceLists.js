const { round2 } = require('./money');

/** Resolves the unit price for a line: a customer's own assigned price list (contract price
 * or wholesale tier) if any, else the default retail list, else the plain `items.price`
 * (so an item that's never been added to any price list behaves exactly as it always did).
 * `qty` is in the SAME unit as `unitId` (the caller's chosen transaction unit) — quantity
 * breaks (several price_list_items rows for the same item+unit with different min_qty) are
 * resolved by picking the highest min_qty the requested qty still clears. */
async function resolvePrice(client, { item, unitId, qty, customerEntity }) {
  const priceListId = await resolvePriceListId(client, customerEntity);
  if (priceListId) {
    const { rows } = await client.query(
      `SELECT price, min_qty FROM price_list_items
       WHERE price_list_id = $1 AND item_id = $2 AND (unit_id = $3 OR ($3 IS NULL AND unit_id IS NULL)) AND min_qty <= $4
       ORDER BY min_qty DESC LIMIT 1`,
      [priceListId, item.id, unitId || null, Number(qty) || 0]
    );
    if (rows[0]) return { price: Number(rows[0].price), priceListId };
  }
  return { price: Number(item.price), priceListId: null };
}

async function resolvePriceListId(client, customerEntity) {
  const assigned = customerEntity?.extra?.defaultPriceListId;
  if (assigned) return assigned;
  const { rows } = await client.query(`SELECT id FROM price_lists WHERE is_default AND is_active LIMIT 1`);
  return rows[0]?.id || null;
}

/** Price of an item ON A GIVEN DATE — for sectors whose price depends on when the service is
 * delivered rather than when it is sold (hotel nights). Order: the customer's agreed list, then
 * the best-matching list restricted by date range and/or weekday (highest `priority`; on a tie a
 * dated season beats a weekday-only list), then the item's own base price. Lists without any
 * date/weekday restriction never take part, so ordinary retail/wholesale lists are ignored here,
 * exactly as restricted lists are ignored by resolvePrice above. */
async function resolveDatedPrice(client, { item, date, assignedPriceListId }) {
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
  const { rows } = await client.query(
    `SELECT pl.id, pl.name, pl.weekdays, pli.price FROM price_lists pl
     JOIN price_list_items pli ON pli.price_list_id = pl.id AND pli.item_id = $1 AND pli.unit_id IS NULL AND pli.min_qty <= 1
     WHERE pl.is_active AND (pl.valid_from IS NULL OR pl.valid_from <= $2) AND (pl.valid_to IS NULL OR pl.valid_to >= $2)
       AND (pl.id = $3 OR (pl.kind != 'customer_specific' AND (pl.valid_from IS NOT NULL OR pl.valid_to IS NOT NULL OR pl.weekdays IS NOT NULL)))
     ORDER BY COALESCE(pl.id = $3, 0) DESC, pl.priority DESC, (pl.valid_from IS NOT NULL OR pl.valid_to IS NOT NULL) DESC, pli.min_qty DESC, pl.created_at DESC`,
    [item.id, date, assignedPriceListId || null]
  );
  const match = rows.find((r) => !Array.isArray(r.weekdays) || r.weekdays.includes(weekday));
  if (match) return { price: Number(match.price), priceListId: match.id, priceListName: match.name };
  return { price: Number(item.price), priceListId: null, priceListName: null };
}

/** Non-blocking: flags a sale priced below the item's current moving-average cost (both
 * already expressed in the same unit by the caller) so the UI can warn, never to stop it —
 * cost control stays a human decision, not an automatic block. */
function checkBelowCost(unitPrice, unitCostInSameUnit) {
  if (!(unitCostInSameUnit > 0)) return { belowCost: false };
  return { belowCost: Number(unitPrice) < Number(unitCostInSameUnit), unitCost: Number(unitCostInSameUnit) };
}

async function logPriceChange(client, { itemId, priceListId, unitId, oldPrice, newPrice, changedBy, note }) {
  if (Number(oldPrice) === Number(newPrice)) return;
  await client.query(
    `INSERT INTO price_change_log (item_id, price_list_id, unit_id, old_price, new_price, changed_by, note)
     VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [itemId, priceListId || null, unitId || null, oldPrice ?? null, newPrice, changedBy || null, note || null]
  );
}

/** Bulk price update across many items in one price list (or on items.price directly when
 * priceListId is null) — `mode` is 'set' (absolute value), 'increase_pct' (e.g. 10 = +10%),
 * or 'increase_amount' (flat addition). Every changed row is logged individually. */
async function bulkUpdatePrices(client, { priceListId, itemIds, mode, value, unitId, changedBy, note }) {
  const results = [];
  for (const itemId of itemIds) {
    let oldPrice, newPriceListItemExists = false, existingMinQty = 0;
    if (priceListId) {
      const { rows } = await client.query(
        'SELECT price, min_qty FROM price_list_items WHERE price_list_id = $1 AND item_id = $2 AND (unit_id = $3 OR ($3 IS NULL AND unit_id IS NULL)) ORDER BY min_qty LIMIT 1',
        [priceListId, itemId, unitId || null]
      );
      if (rows[0]) { oldPrice = Number(rows[0].price); newPriceListItemExists = true; existingMinQty = Number(rows[0].min_qty); }
      else {
        const { rows: itemRows } = await client.query('SELECT price FROM items WHERE id = $1', [itemId]);
        oldPrice = Number(itemRows[0]?.price) || 0;
      }
    } else {
      const { rows: itemRows } = await client.query('SELECT price FROM items WHERE id = $1', [itemId]);
      oldPrice = Number(itemRows[0]?.price) || 0;
    }
    let newPrice = oldPrice;
    if (mode === 'set') newPrice = Number(value);
    else if (mode === 'increase_pct') newPrice = round2(oldPrice * (1 + Number(value) / 100));
    else if (mode === 'increase_amount') newPrice = round2(oldPrice + Number(value));
    if (priceListId) {
      if (newPriceListItemExists) {
        await client.query(
          'UPDATE price_list_items SET price = $1 WHERE price_list_id = $2 AND item_id = $3 AND (unit_id = $4 OR ($4 IS NULL AND unit_id IS NULL)) AND min_qty = $5',
          [newPrice, priceListId, itemId, unitId || null, existingMinQty]
        );
      } else {
        await client.query(
          'INSERT INTO price_list_items (price_list_id, item_id, unit_id, min_qty, price) VALUES ($1,$2,$3,0,$4)',
          [priceListId, itemId, unitId || null, newPrice]
        );
      }
    } else {
      await client.query('UPDATE items SET price = $1, updated_at = now() WHERE id = $2', [newPrice, itemId]);
    }
    await logPriceChange(client, { itemId, priceListId, unitId, oldPrice, newPrice, changedBy, note });
    results.push({ itemId, oldPrice, newPrice });
  }
  return results;
}

module.exports = { resolvePrice, resolveDatedPrice, resolvePriceListId, checkBelowCost, logPriceChange, bulkUpdatePrices };
