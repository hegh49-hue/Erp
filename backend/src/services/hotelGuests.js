// الفندق — بطاقة النزيل وعملاء الشركات. كلاهما عميل عادي (subledger_entities تحت 1100)؛ ما يخص
// الهوية في hotel_guests المنفصل (انظر الترحيل 056) ويُحجب بنمط redactOwnerBankInfo نفسه.
const { ApiError } = require('../middleware/asyncHandler');
const { hasPermission } = require('../middleware/auth');
const { getAccountByCode } = require('./inventory');

const ID_TYPES = ['national_id', 'iqama', 'passport', 'gcc_id', 'other'];

/** يحجب رقم الوثيقة وتاريخ الميلاد عمّن لا يملك view_guest_identity_info؛ يبقى نوع الوثيقة ووجودها
 * (hasIdentity) ظاهرين ليعرف موظف الاستقبال أن البيانات مكتملة دون رؤيتها. */
async function redactGuestIdentity(client, user, rows) {
  const allowed = await hasPermission(client, user, 'view_guest_identity_info');
  for (const r of Array.isArray(rows) ? rows : [rows]) {
    r.hasIdentity = !!r.id_number;
    if (!allowed) { r.id_number = null; r.birth_date = null; r.identityHidden = true; }
  }
  return rows;
}

const GUEST_SELECT = `SELECT e.id, e.code, e.name, e.extra->>'phone' AS phone, e.is_active, g.*
  FROM hotel_guests g JOIN subledger_entities e ON e.id = g.customer_entity_id`;

async function listGuests(client, user, { query } = {}) {
  const like = query ? `%${query}%` : null;
  // البحث برقم الهوية لمن يملك الصلاحية فقط، وإلا صار وسيلة لتأكيد رقم محجوب.
  const byId = await hasPermission(client, user, 'view_guest_identity_info');
  const { rows } = await client.query(
    `${GUEST_SELECT} WHERE $1 IS NULL OR e.name LIKE $1 OR e.extra->>'phone' LIKE $1 OR ($2 = 1 AND g.id_number LIKE $1) ORDER BY e.name LIMIT 100`, [like, byId ? 1 : 0]
  );
  return redactGuestIdentity(client, user, rows);
}
async function getGuestRow(client, id) {
  const { rows } = await client.query(`${GUEST_SELECT} WHERE g.customer_entity_id = $1`, [id]);
  if (!rows[0]) throw new ApiError(404, 'النزيل غير موجود');
  return rows[0];
}
async function getStayHistory(client, guestId) {
  const { rows } = await client.query(
    `SELECT s.id, s.arrival_date, s.departure_date, s.status, r.room_no, t.name AS room_type_name, b.booking_no, b.source
     FROM hotel_stays s JOIN hotel_rooms r ON r.id = s.room_id JOIN hotel_room_types t ON t.id = s.room_type_id JOIN hotel_bookings b ON b.id = s.booking_id
     WHERE s.guest_entity_id = $1 ORDER BY s.arrival_date DESC`, [guestId]
  );
  return rows;
}

function validateGuest({ idType, birthDate }) {
  if (idType && !ID_TYPES.includes(idType)) throw new ApiError(400, 'نوع الوثيقة غير صحيح');
  if (birthDate && !/^\d{4}-\d{2}-\d{2}$/.test(birthDate)) throw new ApiError(400, 'تاريخ الميلاد غير صحيح');
}
async function createGuest(client, body) {
  const { name, phone, idType, idNumber, nationality, email, birthDate, preferences } = body;
  if (!name) throw new ApiError(400, 'اسم النزيل مطلوب');
  validateGuest(body);
  const account = await getAccountByCode(client, '1100');
  if (idNumber) {
    const { rows: dup } = await client.query('SELECT e.name FROM hotel_guests g JOIN subledger_entities e ON e.id = g.customer_entity_id WHERE g.id_number = $1 AND g.id_type IS $2', [idNumber, idType || null]);
    if (dup[0]) throw new ApiError(409, 'يوجد نزيل مسجَّل بهذه الوثيقة — ابحث عنه بالاسم أو الجوال');
  }
  const { rows: countRows } = await client.query("SELECT COUNT(*) AS n FROM subledger_entities WHERE control_account_id = $1 AND code LIKE 'GST-%'", [account.id]);
  const { rows } = await client.query(
    'INSERT INTO subledger_entities (control_account_id, code, name, extra) VALUES ($1,$2,$3,$4) RETURNING id',
    [account.id, `GST-${Number(countRows[0].n) + 1}`, name, { phone: phone || null, customerType: 'guest', loyaltyPoints: 0 }]
  );
  await client.query(
    'INSERT INTO hotel_guests (customer_entity_id, id_type, id_number, nationality, email, birth_date, preferences) VALUES ($1,$2,$3,$4,$5,$6,$7)',
    [rows[0].id, idType || null, idNumber || null, nationality || null, email || null, birthDate || null, preferences || null]
  );
  return getGuestRow(client, rows[0].id);
}
async function updateGuest(client, user, id, body) {
  const g = await getGuestRow(client, id);
  validateGuest(body);
  // من لا يرى الهوية يستلمها فارغة، فحفظ النموذج كما وصله يجب ألا يمسحها: قيمه الفارغة تُتجاهَل.
  const seesIdentity = await hasPermission(client, user, 'view_guest_identity_info');
  const keep = (next, current) => (next === undefined ? current : (next || null));
  const identity = (next, current) => (seesIdentity ? keep(next, current) : (next || current));
  await client.query(
    'UPDATE hotel_guests SET id_type=$1, id_number=$2, nationality=$3, email=$4, birth_date=$5, preferences=$6 WHERE customer_entity_id=$7',
    [keep(body.idType, g.id_type), identity(body.idNumber, g.id_number), keep(body.nationality, g.nationality), keep(body.email, g.email), identity(body.birthDate, g.birth_date), keep(body.preferences, g.preferences), id]
  );
  await client.query("UPDATE subledger_entities SET name = $1, extra = json_set(extra, '$.phone', $2) WHERE id = $3", [body.name || g.name, keep(body.phone, g.phone), id]);
  return getGuestRow(client, id);
}
async function setBlacklist(client, { id, blacklisted, reason, userId }) {
  await getGuestRow(client, id);
  if (!reason) throw new ApiError(400, 'سبب الحظر أو رفعه مطلوب');
  await client.query(
    `UPDATE hotel_guests SET is_blacklisted=$1, blacklist_reason=$2, blacklisted_at=now(), blacklisted_by=$3 WHERE customer_entity_id=$4`, [!!blacklisted, reason, userId, id]
  );
  return getGuestRow(client, id);
}
async function assertNotBlacklisted(client, id) {
  const g = await getGuestRow(client, id);
  if (g.is_blacklisted) throw new ApiError(409, `النزيل "${g.name}" محظور — السبب: ${g.blacklist_reason}`);
  return g;
}

// ---------- الشركات ----------
async function listCompanies(client) {
  const { rows } = await client.query(
    `SELECT e.id, e.code, e.name, e.extra, c.rate_price_list_id, c.note, c.is_active, pl.name AS rate_price_list_name
     FROM hotel_corporate_accounts c JOIN subledger_entities e ON e.id = c.customer_entity_id LEFT JOIN price_lists pl ON pl.id = c.rate_price_list_id ORDER BY e.name`
  );
  return rows.map((r) => ({ ...r, creditLimit: Number(r.extra?.creditLimit) || 0, vatNumber: r.extra?.vatNumber || null, paymentTerms: r.extra?.paymentTerms || null, extra: undefined }));
}
/** يربط عميلاً قائماً (بطاقته كما هي: الرقم الضريبي والعنوان) باتفاقية الفندق. الحد الائتماني وشرط
 * الدفع يُكتبان في الحقلين العامين أنفسهما اللذين تقرؤهما تقارير العملاء وحساب تاريخ الاستحقاق. */
async function saveCompany(client, { customerId, ratePriceListId, creditLimit, paymentTerms, note, isActive }) {
  const account = await getAccountByCode(client, '1100');
  const { rows } = await client.query('SELECT id FROM subledger_entities WHERE id = $1 AND control_account_id = $2', [customerId, account.id]);
  if (!rows[0]) throw new ApiError(404, 'العميل غير موجود');
  if (paymentTerms && !['cash', 'net30', 'net60', 'net90'].includes(paymentTerms)) throw new ApiError(400, 'شرط الدفع غير صحيح');
  if (creditLimit != null && creditLimit !== '' && !(Number(creditLimit) >= 0)) throw new ApiError(400, 'الحد الائتماني غير صحيح');
  await client.query(
    `INSERT INTO hotel_corporate_accounts (customer_entity_id, rate_price_list_id, note, is_active) VALUES ($1,$2,$3,$4)
     ON CONFLICT (customer_entity_id) DO UPDATE SET rate_price_list_id=$2, note=$3, is_active=$4`, [customerId, ratePriceListId || null, note || null, isActive !== false]
  );
  if (creditLimit != null && creditLimit !== '') await client.query("UPDATE subledger_entities SET extra = json_set(extra, '$.creditLimit', $1) WHERE id = $2", [Number(creditLimit), customerId]);
  if (paymentTerms) await client.query("UPDATE subledger_entities SET extra = json_set(extra, '$.paymentTerms', $1) WHERE id = $2", [paymentTerms, customerId]);
  return (await listCompanies(client)).find((c) => c.id === customerId);
}

module.exports = { ID_TYPES, redactGuestIdentity, listGuests, getGuestRow, getStayHistory, createGuest, updateGuest, setBlacklist, assertNotBlacklisted, listCompanies, saveCompany };
