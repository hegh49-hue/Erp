// طلب R (شركة إدارة أملاك للغير) — بطاقة المالك. نفس اصطلاح customers.js بالحرف: لا جدول
// owners منفصل، المالك صف subledger_entities عادي (control_account_id = حساب 2310 "أمانات
// الملّاك")، والحقول الخاصة (الهوية/السجل/الضريبي/الجوال/العنوان/الحساب البنكي والآيبان) تعيش في
// عمود extra. الآيبان/الحساب البنكي حقل حسّاس يُخفى بلا صلاحية view_owner_bank_info — نفس نمط
// redactSensitiveCustomerFields في routes/customers.js (الثالث من نوعه بعد مقاسات العملاء
// وملاحظات الصالون، فعلاً يُعاد استخدامه كما صُمِّم).
const { ApiError } = require('../middleware/asyncHandler');
const { hasPermission } = require('../middleware/auth');

async function getOwnerControlAccount(client) {
  const { rows } = await client.query("SELECT * FROM accounts WHERE code = '2310'");
  if (!rows[0]) throw new ApiError(500, 'حساب أساسي مفقود: 2310');
  return rows[0];
}

/** يُخفي extra.bankName/extra.ibanAccount إلا لمن يملك view_owner_bank_info. */
async function redactOwnerBankInfo(pool, user, rows) {
  if (await hasPermission(pool, user, 'view_owner_bank_info')) return rows;
  const list = Array.isArray(rows) ? rows : [rows];
  for (const r of list) {
    if (r?.extra && (r.extra.bankName || r.extra.ibanAccount)) {
      r.extra = { ...r.extra, bankName: null, ibanAccount: null, bankInfoHidden: true };
    }
  }
  return rows;
}

async function listOwners(client, { query } = {}) {
  const account = await getOwnerControlAccount(client);
  const params = [account.id];
  let where = 'control_account_id = $1 AND is_active';
  if (query) { params.push(`%${query}%`); where += ` AND name ILIKE $${params.length}`; }
  const { rows } = await client.query(`SELECT * FROM subledger_entities WHERE ${where} ORDER BY name LIMIT 100`, params);
  return rows;
}

async function getOwner(client, id) {
  const account = await getOwnerControlAccount(client);
  const { rows } = await client.query('SELECT * FROM subledger_entities WHERE id = $1 AND control_account_id = $2', [id, account.id]);
  if (!rows[0]) throw new ApiError(404, 'المالك غير موجود');
  return rows[0];
}

function buildExtra({ nationalId, crNumber, vatNumber, phone, address, bankName, ibanAccount, notes }) {
  return {
    nationalId: nationalId || null, crNumber: crNumber || null, vatNumber: vatNumber || null,
    phone: phone || null, address: address || null,
    bankName: bankName || null, ibanAccount: ibanAccount || null, notes: notes || null,
  };
}

async function createOwner(client, { name, nationalId, crNumber, vatNumber, phone, address, bankName, ibanAccount, notes }) {
  if (!name) throw new ApiError(400, 'اسم المالك مطلوب');
  const account = await getOwnerControlAccount(client);
  const { rows: countRows } = await client.query('SELECT COUNT(*)::int AS n FROM subledger_entities WHERE control_account_id = $1', [account.id]);
  const code = `OWN-${countRows[0].n + 1}`;
  const extra = buildExtra({ nationalId, crNumber, vatNumber, phone, address, bankName, ibanAccount, notes });
  const { rows } = await client.query(
    `INSERT INTO subledger_entities (control_account_id, code, name, extra) VALUES ($1,$2,$3,$4) RETURNING *`,
    [account.id, code, name, extra]
  );
  return rows[0];
}

async function updateOwner(client, { id, name, nationalId, crNumber, vatNumber, phone, address, bankName, ibanAccount, notes, isActive }) {
  const owner = await getOwner(client, id);
  const extra = buildExtra({
    nationalId: nationalId ?? owner.extra?.nationalId, crNumber: crNumber ?? owner.extra?.crNumber,
    vatNumber: vatNumber ?? owner.extra?.vatNumber, phone: phone ?? owner.extra?.phone,
    address: address ?? owner.extra?.address, bankName: bankName ?? owner.extra?.bankName,
    ibanAccount: ibanAccount ?? owner.extra?.ibanAccount, notes: notes ?? owner.extra?.notes,
  });
  const { rows } = await client.query(
    `UPDATE subledger_entities SET name = COALESCE($1, name), extra = $2, is_active = COALESCE($3, is_active) WHERE id = $4 RETURNING *`,
    [name || null, extra, isActive, id]
  );
  return rows[0];
}

// ---------- الملكية (ملك واحد أو عدة ملّاك بنِسَب) ----------
async function listPropertyOwners(client, propertyId) {
  const { rows } = await client.query(
    `SELECT po.*, se.name AS owner_name, se.code AS owner_code FROM property_owners po
     JOIN subledger_entities se ON se.id = po.owner_entity_id WHERE po.property_id = $1 ORDER BY po.ownership_percent DESC`,
    [propertyId]
  );
  return rows;
}

async function linkPropertyOwner(client, { propertyId, ownerEntityId, ownershipPercent }) {
  if (!(Number(ownershipPercent) > 0 && Number(ownershipPercent) <= 100)) throw new ApiError(400, 'نسبة الملكية يجب أن تكون بين 0 و100');
  const { rows: existing } = await client.query('SELECT COALESCE(SUM(ownership_percent),0) AS total FROM property_owners WHERE property_id = $1', [propertyId]);
  const newTotal = Number(existing[0].total) + Number(ownershipPercent);
  if (newTotal > 100.01) throw new ApiError(400, `مجموع نِسَب الملكية لهذا العقار سيتجاوز 100% (الحالي: ${existing[0].total}%)`);
  const { rows } = await client.query(
    `INSERT INTO property_owners (property_id, owner_entity_id, ownership_percent) VALUES ($1,$2,$3) RETURNING *`,
    [propertyId, ownerEntityId, ownershipPercent]
  );
  return rows[0];
}

async function unlinkPropertyOwner(client, id) {
  await client.query('DELETE FROM property_owners WHERE id = $1', [id]);
}

/** الملّاك الفعليون الذين يملكون عقاراً معيناً حالياً، بنِسَبهم — تُستخدَم في ownerTrust.js لتوزيع
 * كل تحصيل/عمولة على أكثر من مالك حسب الحصة. */
async function getOwnersForProperty(client, propertyId) {
  return listPropertyOwners(client, propertyId);
}

/** العقارات التي يملكها مالك معيّن (الاتجاه المعاكس لـ listPropertyOwners) — لعرضها في بطاقة
 * المالك بالواجهة (زر "فصل" يستخدم id سجل الربط نفسه po.id، لا معرّف العقار). */
async function listPropertiesForOwner(client, ownerEntityId) {
  const { rows } = await client.query(
    `SELECT po.*, p.name AS property_name, p.code AS property_code FROM property_owners po
     JOIN properties p ON p.id = po.property_id WHERE po.owner_entity_id = $1 ORDER BY p.name`,
    [ownerEntityId]
  );
  return rows;
}

module.exports = {
  getOwnerControlAccount, redactOwnerBankInfo, listOwners, getOwner, createOwner, updateOwner,
  listPropertyOwners, linkPropertyOwner, unlinkPropertyOwner, getOwnersForProperty, listPropertiesForOwner,
};
