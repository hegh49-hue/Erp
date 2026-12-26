// مولّد المتغيّرات بالجملة من جدول مقاسات — طلب E (ملابس وأحذية وشماغات)، المرحلة 1. يُنشئ
// صنفاً فرعياً حقيقياً (parent_item_id) لكل توليفة لون×مقاس، بدل إدخال كل متغيّر يدوياً. يُعيد
// استخدام آلية المتغيّرات العامة (migration 035) والحقول المخصصة (services/customFields.js)
// بلا أي عمود جديد: اللون والمقاس يُسجَّلان كحقلين مخصصين عاديين (variant_color/variant_size)
// بالضبط كما يُسجَّل اللون/العرض لصنف قماش — لا فرق بنيوي. أصناف بلا مقاس (شماغات) تُولَّد
// بمتغيّر لون واحد فقط لكل لون (sizes = [null]) بلا أي شرط خاص.
const { ApiError } = require('../middleware/asyncHandler');
const customFields = require('./customFields');
const { generateUniqueBarcode } = require('./barcodes');

/** يُولِّد متغيّرات جديدة فقط لكل توليفة لون×مقاس غير موجودة أصلاً تحت هذا الصنف الأب — عملية
 * إضافية يمكن إعادة تشغيلها لاحقاً بعد إضافة ألوان جديدة دون تكرار المتغيّرات الموجودة. */
async function generateVariants(client, { parentItemId, colors, sizeChartId, createdBy }) {
  const { rows: parentRows } = await client.query('SELECT * FROM items WHERE id = $1', [parentItemId]);
  const parent = parentRows[0];
  if (!parent) throw new ApiError(404, 'الصنف الأب غير موجود');
  if (!Array.isArray(colors) || colors.length === 0) throw new ApiError(400, 'أضف لوناً واحداً على الأقل');

  let sizes = [null];
  if (sizeChartId) {
    const { rows: sizeRows } = await client.query(
      'SELECT value FROM size_chart_values WHERE size_chart_id = $1 ORDER BY sort_order, value', [sizeChartId]
    );
    if (sizeRows.length === 0) throw new ApiError(400, 'جدول المقاسات هذا لا يحتوي أي مقاسات');
    sizes = sizeRows.map((r) => r.value);
    await client.query('UPDATE items SET size_chart_id = $1 WHERE id = $2', [sizeChartId, parentItemId]);
  }

  const { rows: existingChildren } = await client.query('SELECT id FROM items WHERE parent_item_id = $1', [parentItemId]);
  let existingPairs = new Set();
  if (existingChildren.length > 0) {
    const { rows: existingValues } = await client.query(
      `SELECT cfv.entity_id, cfd.field_key, cfv.value_text FROM custom_field_values cfv
       JOIN custom_field_defs cfd ON cfd.id = cfv.field_def_id
       WHERE cfv.entity_id = ANY($1::uuid[]) AND cfd.field_key IN ('variant_color','variant_size')`,
      [existingChildren.map((c) => c.id)]
    );
    const byChild = new Map();
    for (const v of existingValues) {
      if (!byChild.has(v.entity_id)) byChild.set(v.entity_id, {});
      byChild.get(v.entity_id)[v.field_key] = v.value_text;
    }
    for (const vals of byChild.values()) existingPairs.add(`${vals.variant_color || ''}::${vals.variant_size || ''}`);
  }

  const created = [];
  for (const color of colors) {
    if (!color) continue;
    for (const size of sizes) {
      const pairKey = `${color}::${size || ''}`;
      if (existingPairs.has(pairKey)) continue;
      const barcode = await generateUniqueBarcode(client);
      const variantName = `${parent.name} - ${color}${size ? ' - ' + size : ''}`;
      const { rows } = await client.query(
        `INSERT INTO items (name, category, nature, item_type, unit, price, taxable, is_sellable, is_stock_tracked, reorder_point,
            barcode, parent_item_id, stock_unit_id, purchase_unit_id, sell_unit_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING *`,
        [variantName, parent.category, parent.nature, parent.item_type, parent.unit, parent.price, parent.taxable,
          parent.is_sellable, parent.is_stock_tracked, parent.reorder_point, barcode, parentItemId,
          parent.stock_unit_id, parent.purchase_unit_id, parent.sell_unit_id]
      );
      const variant = rows[0];
      await customFields.setValues(client, 'item', variant.id, { variant_color: color, variant_size: size || undefined });
      created.push(variant);
      existingPairs.add(pairKey);
    }
  }
  if (created.length === 0) throw new ApiError(400, 'كل توليفات اللون/المقاس المطلوبة موجودة أصلاً');
  return created;
}

/** مصفوفة لون×مقاس لصنف أب — لعرض بطاقة الصنف (كل الفروع أو فرع محدَّد) وبحث الكاشير "بحسب
 * الموديل". `warehouseId` اختياري: إن حُدِّد تُضاف كمية هذا المستودع فقط لكل خلية. */
async function getVariantMatrix(client, parentItemId, warehouseId) {
  const { rows: children } = await client.query(
    'SELECT * FROM items WHERE parent_item_id = $1 AND is_active ORDER BY name', [parentItemId]
  );
  if (children.length === 0) return { colors: [], sizes: [], cells: [] };
  const { rows: values } = await client.query(
    `SELECT cfv.entity_id, cfd.field_key, cfv.value_text FROM custom_field_values cfv
     JOIN custom_field_defs cfd ON cfd.id = cfv.field_def_id
     WHERE cfv.entity_id = ANY($1::uuid[]) AND cfd.field_key IN ('variant_color','variant_size')`,
    [children.map((c) => c.id)]
  );
  const byChild = new Map();
  for (const v of values) {
    if (!byChild.has(v.entity_id)) byChild.set(v.entity_id, {});
    byChild.get(v.entity_id)[v.field_key] = v.value_text;
  }
  let balanceByItem = new Map();
  if (warehouseId) {
    const { rows: balRows } = await client.query(
      'SELECT item_id, qty FROM stock_balances WHERE warehouse_id = $1 AND item_id = ANY($2::uuid[])',
      [warehouseId, children.map((c) => c.id)]
    );
    balanceByItem = new Map(balRows.map((r) => [r.item_id, Number(r.qty)]));
  }
  const colorsSet = new Set(), sizesSet = new Set();
  const cells = children.map((child) => {
    const v = byChild.get(child.id) || {};
    if (v.variant_color) colorsSet.add(v.variant_color);
    if (v.variant_size) sizesSet.add(v.variant_size);
    return {
      itemId: child.id, name: child.name, barcode: child.barcode, price: Number(child.price),
      color: v.variant_color || null, size: v.variant_size || null,
      qty: warehouseId ? (balanceByItem.get(child.id) || 0) : null,
    };
  });
  return { colors: [...colorsSet], sizes: [...sizesSet], cells };
}

module.exports = { generateVariants, getVariantMatrix };
