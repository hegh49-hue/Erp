const { ApiError } = require('../middleware/asyncHandler');
const { CUSTOM_FIELD_ENTITY_TYPES } = require('../config/customFieldEntities');
const { filterByBizType } = require('./units');

function assertEntityType(entityType) {
  if (!CUSTOM_FIELD_ENTITY_TYPES.includes(entityType)) throw new ApiError(400, 'نوع كيان غير معروف للحقول المخصصة');
}

async function getDefs(client, entityType, bizType) {
  assertEntityType(entityType);
  const { rows } = await client.query(
    'SELECT * FROM custom_field_defs WHERE entity_type = $1 AND is_active ORDER BY display_order, label',
    [entityType]
  );
  return bizType ? filterByBizType(rows, bizType) : rows;
}

async function createDef(client, { entityType, fieldKey, label, fieldType, selectOptions, isRequired, isSearchable, displayOrder, applicableBizTypes }) {
  assertEntityType(entityType);
  if (!['text', 'number', 'date', 'select', 'attachment'].includes(fieldType)) throw new ApiError(400, 'نوع حقل غير صحيح');
  if (fieldType === 'select' && (!Array.isArray(selectOptions) || selectOptions.length === 0)) {
    throw new ApiError(400, 'حقل الاختيار يتطلب قائمة خيارات');
  }
  const { rows } = await client.query(
    `INSERT INTO custom_field_defs (entity_type, field_key, label, field_type, select_options, is_required, is_searchable, display_order, applicable_biz_types)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
    [entityType, fieldKey, label, fieldType, selectOptions ? JSON.stringify(selectOptions) : null,
      !!isRequired, !!isSearchable, Number(displayOrder) || 0, applicableBizTypes ? JSON.stringify(applicableBizTypes) : null]
  );
  return rows[0];
}

async function updateDef(client, id, { label, selectOptions, isRequired, isSearchable, displayOrder, applicableBizTypes, isActive }) {
  const { rows } = await client.query(
    `UPDATE custom_field_defs SET label=$1, select_options=$2, is_required=$3, is_searchable=$4, display_order=$5, applicable_biz_types=$6, is_active=$7
     WHERE id=$8 RETURNING *`,
    [label, selectOptions ? JSON.stringify(selectOptions) : null, !!isRequired, !!isSearchable, Number(displayOrder) || 0,
      applicableBizTypes ? JSON.stringify(applicableBizTypes) : null, isActive !== false, id]
  );
  if (!rows[0]) throw new ApiError(404, 'حقل غير موجود');
  return rows[0];
}

/** Returns [{ fieldDefId, fieldKey, label, fieldType, value }] — one row per active def for
 * this entity type, value null when nothing was ever saved for this entity. */
async function getValues(client, entityType, entityId) {
  const defs = await getDefs(client, entityType);
  if (defs.length === 0) return [];
  const { rows: values } = await client.query(
    `SELECT field_def_id, value_text, value_number, value_date FROM custom_field_values
     WHERE entity_id = $1 AND field_def_id = ANY($2::uuid[])`,
    [entityId, defs.map((d) => d.id)]
  );
  const byDef = new Map(values.map((v) => [v.field_def_id, v]));
  return defs.map((d) => {
    const v = byDef.get(d.id);
    const value = !v ? null : d.field_type === 'number' ? (v.value_number != null ? Number(v.value_number) : null)
      : d.field_type === 'date' ? v.value_date
      : v.value_text;
    return { fieldDefId: d.id, fieldKey: d.field_key, label: d.label, fieldType: d.field_type, isRequired: d.is_required, value };
  });
}

/** `values` is { fieldKey: value }. Validates required/type, then upserts one row per
 * provided key against this entity_id — called from an item/customer/etc.'s own create or
 * update handler right after the main row is written, inside the same transaction. */
async function setValues(client, entityType, entityId, values) {
  const defs = await getDefs(client, entityType);
  const defByKey = new Map(defs.map((d) => [d.field_key, d]));
  for (const def of defs) {
    if (def.is_required && (values[def.field_key] === undefined || values[def.field_key] === null || values[def.field_key] === '')) {
      throw new ApiError(400, `الحقل "${def.label}" مطلوب`);
    }
  }
  for (const [key, raw] of Object.entries(values || {})) {
    const def = defByKey.get(key);
    if (!def) continue; // unknown/inactive key — ignored rather than erroring, so a stale client payload is harmless
    if (raw === null || raw === '' || raw === undefined) {
      await client.query('DELETE FROM custom_field_values WHERE field_def_id = $1 AND entity_id = $2', [def.id, entityId]);
      continue;
    }
    if (def.field_type === 'number' && Number.isNaN(Number(raw))) throw new ApiError(400, `قيمة غير رقمية للحقل "${def.label}"`);
    if (def.field_type === 'select') {
      // db/pool.js's tryParseJson already auto-parses select_options into a real array (same
      // shape the pg driver gives a jsonb column) — this is the write-side twin of the
      // double-JSON-parse bug fixed in inventory.js/unitsPricing.js during apparel Phase 1;
      // found here by this phase's own test (saving an item with a 'select' custom field
      // value, e.g. department, always 500'd before this fix).
      const options = Array.isArray(def.select_options) ? def.select_options : (def.select_options ? JSON.parse(def.select_options) : []);
      if (!options.includes(raw)) throw new ApiError(400, `قيمة غير ضمن خيارات الحقل "${def.label}"`);
    }
    const valueText = ['text', 'select', 'attachment'].includes(def.field_type) ? String(raw) : null;
    const valueNumber = def.field_type === 'number' ? Number(raw) : null;
    const valueDate = def.field_type === 'date' ? raw : null;
    await client.query(
      `INSERT INTO custom_field_values (field_def_id, entity_id, value_text, value_number, value_date, updated_at)
       VALUES ($1,$2,$3,$4,$5,now())
       ON CONFLICT (field_def_id, entity_id) DO UPDATE SET value_text=$3, value_number=$4, value_date=$5, updated_at=now()`,
      [def.id, entityId, valueText, valueNumber, valueDate]
    );
  }
}

/** Entity ids whose searchable field `fieldKey` (for entityType) matches `term` — used by a
 * screen's search box and by report filters, without ever parsing JSON per row. */
async function searchByField(client, entityType, fieldKey, term) {
  const { rows: defRows } = await client.query(
    'SELECT * FROM custom_field_defs WHERE entity_type = $1 AND field_key = $2 AND is_searchable', [entityType, fieldKey]
  );
  const def = defRows[0];
  if (!def) return [];
  const col = def.field_type === 'number' ? 'value_number' : def.field_type === 'date' ? 'value_date' : 'value_text';
  const { rows } = await client.query(
    `SELECT entity_id FROM custom_field_values WHERE field_def_id = $1 AND ${col} LIKE $2`,
    [def.id, `%${term}%`]
  );
  return rows.map((r) => r.entity_id);
}

module.exports = { getDefs, createDef, updateDef, getValues, setValues, searchByField };
