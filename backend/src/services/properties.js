// طلب K (إدارة الأملاك والإيجارات) — الأملاك والوحدات القابلة للتأجير، ومستنداتها المنتهية
// (صك/رخصة/دفاع مدني/تأمين) عبر نفس جدول customer_documents الموسَّع (migration 054) بدل جدول
// مطابق جديد. لا منطق محاسبي هنا إطلاقاً — ذلك كله في services/leases.js.
const { ApiError } = require('../middleware/asyncHandler');

async function listProperties(client) {
  const { rows } = await client.query(
    `SELECT p.*, (SELECT COUNT(*) FROM property_units u WHERE u.property_id = p.id AND u.is_active) AS unit_count,
       (SELECT COUNT(*) FROM property_units u WHERE u.property_id = p.id AND u.is_active AND u.status = 'leased') AS leased_count
     FROM properties p WHERE p.is_active ORDER BY p.name`
  );
  return rows;
}

async function getProperty(client, id) {
  const { rows } = await client.query('SELECT * FROM properties WHERE id = $1', [id]);
  if (!rows[0]) throw new ApiError(404, 'الملك غير موجود');
  const { rows: units } = await client.query('SELECT * FROM property_units WHERE property_id = $1 AND is_active ORDER BY code', [id]);
  return { ...rows[0], units };
}

async function createProperty(client, { code, name, address, notes, createdBy }) {
  if (!code || !name) throw new ApiError(400, 'الرمز والاسم مطلوبان');
  const { rows } = await client.query(
    `INSERT INTO properties (code, name, address, notes, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING *`,
    [code, name, address || null, notes || null, createdBy]
  );
  return rows[0];
}

async function updateProperty(client, { id, name, address, notes, isActive }) {
  const { rows } = await client.query(
    `UPDATE properties SET name = COALESCE($1, name), address = $2, notes = $3, is_active = COALESCE($4, is_active) WHERE id = $5 RETURNING *`,
    [name || null, address ?? null, notes ?? null, isActive, id]
  );
  if (!rows[0]) throw new ApiError(404, 'الملك غير موجود');
  return rows[0];
}

async function createUnit(client, { propertyId, code, description, areaSqm, unitType, createdBy }) {
  if (!propertyId || !code) throw new ApiError(400, 'الملك ورمز الوحدة مطلوبان');
  const { rows } = await client.query(
    `INSERT INTO property_units (property_id, code, description, area_sqm, unit_type) VALUES ($1,$2,$3,$4,$5) RETURNING *`,
    [propertyId, code, description || null, areaSqm || null, unitType || null]
  );
  return rows[0];
}

async function updateUnit(client, { id, description, areaSqm, unitType, status, isActive }) {
  if (status && !['vacant', 'leased', 'maintenance'].includes(status)) throw new ApiError(400, 'حالة وحدة غير صحيحة');
  const { rows } = await client.query(
    `UPDATE property_units SET description = $1, area_sqm = $2, unit_type = $3, status = COALESCE($4, status), is_active = COALESCE($5, is_active) WHERE id = $6 RETURNING *`,
    [description ?? null, areaSqm ?? null, unitType ?? null, status || null, isActive, id]
  );
  if (!rows[0]) throw new ApiError(404, 'الوحدة غير موجودة');
  return rows[0];
}

/** Marks a unit's status without going through a lease (e.g. manual maintenance flag) — leases.js
 * itself flips vacant<->leased directly as part of creating/activating/terminating a lease. */
async function setUnitStatus(client, unitId, status) {
  if (!['vacant', 'leased', 'maintenance'].includes(status)) throw new ApiError(400, 'حالة وحدة غير صحيحة');
  await client.query('UPDATE property_units SET status = $1 WHERE id = $2', [status, unitId]);
}

module.exports = {
  listProperties, getProperty, createProperty, updateProperty,
  createUnit, updateUnit, setUnitStatus,
};
