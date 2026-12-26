// العروض والخصومات التلقائية عند الدفع (طلب E، مرحلة 2). النطاق: صنف محدَّد، أو مطابقة بقيمة
// حقل مخصص نصي (العلامة التجارية/الموسم/القسم — نفس الحقول المُنشأة في مرحلة 1 لهذا الطلب)،
// أو كل الأصناف. الأشكال: نسبة أو مبلغ ثابت عن سعر الوحدة، سعر ثابت يحل محل سعر الوحدة، أو
// "اشترِ X واحصل على خصم" — قيد سبب تبسيطه عمداً (موثَّق أدناه) بدل اختراع قاعدة توزيع جزئي
// غير مطلوبة بدقة في الطلب الأصلي.
const { round2 } = require('./money');

async function getActivePromotions(client, date) {
  const d = date || new Date().toISOString().slice(0, 10);
  const { rows } = await client.query(
    `SELECT * FROM promotions WHERE is_active
     AND (starts_at IS NULL OR starts_at <= $1) AND (ends_at IS NULL OR ends_at >= $1)`,
    [d]
  );
  return rows;
}

/** Bulk brand/season/department lookup for a set of item ids in one query — same join pattern
 * as services/itemVariants.js's getVariantMatrix (entity_id = ANY(...) AND field_key IN (...)). */
async function getItemScopeFields(client, itemIds) {
  const byItem = new Map();
  if (itemIds.length === 0) return byItem;
  const { rows } = await client.query(
    `SELECT cfv.entity_id, cfd.field_key, cfv.value_text FROM custom_field_values cfv
     JOIN custom_field_defs cfd ON cfd.id = cfv.field_def_id
     WHERE cfv.entity_id = ANY($1::uuid[]) AND cfd.field_key IN ('brand','season','department')`,
    [itemIds]
  );
  for (const r of rows) {
    if (!byItem.has(r.entity_id)) byItem.set(r.entity_id, {});
    byItem.get(r.entity_id)[r.field_key] = r.value_text;
  }
  return byItem;
}

function promotionMatchesItem(promo, itemId, scopeFields) {
  if (promo.scope_type === 'all') return true;
  if (promo.scope_type === 'item') return promo.item_id === itemId;
  const value = scopeFields[promo.scope_type];
  return value != null && value === promo.scope_value;
}

/** Discount per unit for ONE line against ONE promotion, given the line's already-resolved
 * unit price (catalog/price-list — promotions apply ON TOP of that price, never instead of
 * it) and qty. Returns 0 if the promotion doesn't produce a positive discount for this line
 * (e.g. buy_x_get_discount with qty below its threshold). Simplification, flagged for review:
 * "buy qty get discount X" is interpreted as "if the line's qty meets or exceeds buy_qty, the
 * discount applies to the WHOLE line" rather than splitting the line into a discounted and a
 * full-price portion — the original request gives no rule for that split, and inventing one
 * would be exactly the kind of unstated business rule this phase must not guess at; a uniform
 * per-unit discount is also the only shape performCheckout's existing per-line (not per-unit)
 * pricing can express without a deeper rewrite. */
function discountPerUnitFor(promo, unitPrice, qty) {
  if (promo.kind === 'percent_off') return round2(unitPrice * Number(promo.discount_percent || 0) / 100);
  if (promo.kind === 'amount_off') return Math.min(unitPrice, Number(promo.discount_amount || 0));
  if (promo.kind === 'fixed_price') return Math.max(0, round2(unitPrice - Number(promo.fixed_price)));
  if (promo.kind === 'buy_x_get_discount') {
    if (qty < Number(promo.buy_qty || 0)) return 0;
    return promo.discount_percent != null
      ? round2(unitPrice * Number(promo.discount_percent) / 100)
      : Math.min(unitPrice, Number(promo.discount_amount || 0));
  }
  return 0;
}

/** One bulk DB round-trip (active promotions + brand/season/department for every item in the
 * cart) that performCheckout calls ONCE before its per-line loop — `scopeByItem` is then also
 * reused by services/commissions.js for the SAME cart instead of a second identical query.
 * `bestPromotionForLine` below is then called synchronously inside the loop, where each
 * line's unit price is only known after price-list resolution. */
async function prepareForCart(client, itemIds, date) {
  const [promotions, scopeByItem] = await Promise.all([
    getActivePromotions(client, date),
    getItemScopeFields(client, itemIds),
  ]);
  return { promotions, scopeByItem };
}

/** Pure (no DB access) — picks the single best-discount active promotion for one line, given
 * `prepareForCart`'s result. Returns null if nothing matches/applies. */
function bestPromotionForLine({ promotions, scopeByItem }, itemId, qty, unitPrice) {
  const scopeFields = scopeByItem.get(itemId) || {};
  let best = null;
  for (const promo of promotions) {
    if (!promotionMatchesItem(promo, itemId, scopeFields)) continue;
    const discountPerUnit = discountPerUnitFor(promo, Number(unitPrice), Number(qty));
    if (discountPerUnit <= 0) continue;
    if (!best || discountPerUnit > best.discountPerUnit) best = { promotion: promo, discountPerUnit };
  }
  return best;
}

/**
 * Resolves the single best (largest discount) auto-applied promotion per cart line, entirely
 * server-side — promotions are never trusted from the client. `lines` is
 * [{itemId, qty, unitPrice}]; returns a Map itemId -> {promotion, discountPerUnit}. Lines with
 * no matching/beneficial promotion simply have no entry. Only one promotion applies per line —
 * stacking multiple promotions on the same line is explicitly out of scope (same reasoning as
 * the buy_x_get_discount simplification above). Thin wrapper over prepareForCart +
 * bestPromotionForLine, kept for callers (e.g. a standalone cart-preview endpoint) that just
 * want the whole map in one call.
 */
async function resolveCartPromotions(client, lines, date) {
  const result = new Map();
  if (!Array.isArray(lines) || lines.length === 0) return result;
  const prepared = await prepareForCart(client, lines.map((l) => l.itemId), date);
  if (prepared.promotions.length === 0) return result;
  for (const line of lines) {
    const best = bestPromotionForLine(prepared, line.itemId, line.qty, line.unitPrice);
    if (best) result.set(line.itemId, best);
  }
  return result;
}

module.exports = { getActivePromotions, prepareForCart, bestPromotionForLine, resolveCartPromotions, discountPerUnitFor };
