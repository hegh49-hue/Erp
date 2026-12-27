// الفندق — الإعدادات، أنواع الغرف والغرف، كتالوج البنود، حالة الغرف والتوفّر، التدبير الفندقي.
// انظر رأس الترحيل 056 لما أُعيد استخدامه من المحرّكات العامة ولماذا.
const { ApiError } = require('../middleware/asyncHandler');
const { computeBusinessDate } = require('./businessDay');
const { getAccountByCode } = require('./inventory');
const { logPriceChange } = require('./priceLists');
const { createWorkOrder, approveWorkOrder } = require('./workOrders');

const ROOM_RESOURCE = 'hotel_room';
const TAX_TREATMENTS = ['taxable', 'zero_rated', 'exempt', 'out_of_scope'];

function addDays(dateStr, n) {
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
/** كل ليالي الإقامة: من ليلة الوصول حتى الليلة السابقة للمغادرة. */
function nightsBetween(arrival, departure) {
  const out = [];
  for (let d = arrival; d < departure; d = addDays(d, 1)) out.push(d);
  return out;
}
const midnight = (dateStr) => `${dateStr}T00:00:00.000Z`;
function assertDate(value, label) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value || '')) || Number.isNaN(Date.parse(`${value}T00:00:00Z`))) throw new ApiError(400, `${label} غير صحيح`);
  return value;
}
function assertTreatment(value) {
  if (!TAX_TREATMENTS.includes(value)) throw new ApiError(400, 'يرجى تحديد المعاملة الضريبية صراحة — لا توجد معاملة افتراضية');
  return value;
}
function nonNegative(value, label) {
  const n = Number(value);
  if (value == null || value === '' || !(n >= 0)) throw new ApiError(400, `${label} غير صحيح`);
  return n;
}

async function getCompany(client) {
  const { rows } = await client.query('SELECT * FROM companies ORDER BY created_at LIMIT 1');
  return rows[0];
}
async function calendarDate(client) {
  return computeBusinessDate(new Date(), (await getCompany(client))?.business_day_start_hour ?? 6);
}

/** `businessDate` هو اليوم الفندقي المفتوح: يتقدّم بالتدقيق الليلي فقط. يتبع تاريخ اليوم ما لم
 * يُثبَّت بعد (قبل أول تسجيل دخول). */
async function getSettings(client) {
  const { rows } = await client.query('SELECT * FROM hotel_settings WHERE id = 1');
  return { ...rows[0], businessDate: rows[0].business_date || await calendarDate(client), isPinned: !!rows[0].business_date };
}
async function pinBusinessDate(client) {
  const s = await getSettings(client);
  if (!s.isPinned) await client.query('UPDATE hotel_settings SET business_date = $1 WHERE id = 1', [s.businessDate]);
  return s.businessDate;
}
async function updateSettings(client, body) {
  const current = await getSettings(client);
  const pick = (key, column) => (body[key] === undefined ? current[column] : (body[key] === '' ? null : body[key]));
  for (const key of ['checkInTime', 'checkOutTime']) {
    if (body[key] && !/^([01]\d|2[0-3]):[0-5]\d$/.test(body[key])) throw new ApiError(400, 'الوقت يجب أن يكون بصيغة HH:MM');
  }
  for (const key of ['lateCancelForfeitPercent', 'noShowForfeitPercent']) {
    if (body[key] != null && body[key] !== '' && !(Number(body[key]) >= 0 && Number(body[key]) <= 100)) throw new ApiError(400, 'النسبة يجب أن تكون بين 0 و100');
  }
  if (body.freeCancelHours != null && body.freeCancelHours !== '' && !(Number(body.freeCancelHours) >= 0)) throw new ApiError(400, 'مدة الإلغاء المجاني غير صحيحة');
  let businessDate = current.business_date;
  if (body.businessDate && body.businessDate !== current.business_date) {
    assertDate(body.businessDate, 'اليوم الفندقي');
    const { rows } = await client.query("SELECT (SELECT COUNT(*) FROM hotel_night_audits) + (SELECT COUNT(*) FROM hotel_stays WHERE status = 'checked_in') AS n");
    if (Number(rows[0].n) > 0) throw new ApiError(409, 'بدأ التشغيل فعلاً — اليوم الفندقي يتقدّم بالتدقيق الليلي فقط');
    if (body.businessDate > await calendarDate(client)) throw new ApiError(400, 'لا يمكن بدء اليوم الفندقي بتاريخ مستقبلي');
    businessDate = body.businessDate;
  }
  await client.query(
    `UPDATE hotel_settings SET business_date=$1, check_in_time=$2, check_out_time=$3, free_cancel_hours=$4,
       late_cancel_forfeit_percent=$5, no_show_forfeit_percent=$6, updated_at=now() WHERE id = 1`,
    [businessDate, pick('checkInTime', 'check_in_time'), pick('checkOutTime', 'check_out_time'), pick('freeCancelHours', 'free_cancel_hours'),
      pick('lateCancelForfeitPercent', 'late_cancel_forfeit_percent'), pick('noShowForfeitPercent', 'no_show_forfeit_percent')]
  );
  return getSettings(client);
}

/** يفرض أن حساباً اختاره المستخدم موجود وغير تحليلي (بنود الفندق لا تحمل عنصراً تحليلياً). */
async function assertPlainAccount(client, accountId) {
  const { rows } = await client.query('SELECT * FROM accounts WHERE id = $1 AND is_active', [accountId]);
  if (!rows[0]) throw new ApiError(400, 'الحساب المحدَّد غير موجود');
  if (rows[0].has_subledger) throw new ApiError(400, `الحساب "${rows[0].name}" إجمالي ويتطلب عنصراً تحليلياً — اختر حساباً فرعياً`);
}

/** كل ما يُفوتَر في الفندق صنف خدمي: غير مخزني وغير معروض للبيع في الكاشير. */
async function saveServiceItem(client, { itemId, sku, name, price, taxable, changedBy }) {
  if (itemId) {
    const { rows } = await client.query('SELECT price FROM items WHERE id = $1', [itemId]);
    await client.query('UPDATE items SET name=$1, price=$2, taxable=$3, updated_at=now() WHERE id=$4', [name, price, taxable, itemId]);
    await logPriceChange(client, { itemId, oldPrice: rows[0]?.price, newPrice: price, changedBy, note: 'فندق' });
    return itemId;
  }
  const { rows: dup } = await client.query('SELECT 1 FROM items WHERE sku = $1', [sku]);
  if (dup[0]) throw new ApiError(409, `الرمز "${sku}" مستخدم لصنف آخر`);
  const { rows } = await client.query(
    `INSERT INTO items (sku, name, category, unit, price, taxable, is_sellable, is_stock_tracked, nature)
     VALUES ($1,$2,'فندق','خدمة',$3,$4,false,false,'service') RETURNING id`,
    [sku, name, price, taxable]
  );
  return rows[0].id;
}
async function nextSku(client, prefix) {
  const { rows } = await client.query('SELECT COUNT(*) AS n FROM items WHERE sku LIKE $1', [`${prefix}-%`]);
  return `${prefix}-${Number(rows[0].n) + 1}`;
}

// ---------- أنواع الغرف ----------
async function listRoomTypes(client) {
  const { rows } = await client.query(
    `SELECT t.*, i.price AS base_rate, a.code AS revenue_account_code,
       (SELECT COUNT(*) FROM hotel_rooms r WHERE r.room_type_id = t.id AND r.is_active) AS rooms_count
     FROM hotel_room_types t JOIN items i ON i.id = t.item_id LEFT JOIN accounts a ON a.id = t.revenue_account_id ORDER BY t.name`
  );
  return rows;
}
async function saveRoomType(client, { id, name, capacity, description, amenities, baseRate, monthlyRate, taxTreatment, revenueAccountId, isActive, changedBy }) {
  if (!name) throw new ApiError(400, 'اسم نوع الغرفة مطلوب');
  if (!(Number(capacity) > 0)) throw new ApiError(400, 'السعة يجب أن تكون أكبر من صفر');
  const price = nonNegative(baseRate, 'سعر الليلة العادي');
  const monthly = monthlyRate == null || monthlyRate === '' ? null : nonNegative(monthlyRate, 'السعر الشهري');
  assertTreatment(taxTreatment);
  if (revenueAccountId) await assertPlainAccount(client, revenueAccountId);
  const { rows: dup } = await client.query('SELECT id FROM hotel_room_types WHERE name = $1 AND id != $2', [name, id || '']);
  if (dup[0]) throw new ApiError(409, 'يوجد نوع غرفة بهذا الاسم');
  const existing = id ? (await client.query('SELECT * FROM hotel_room_types WHERE id = $1', [id])).rows[0] : null;
  if (id && !existing) throw new ApiError(404, 'نوع الغرفة غير موجود');
  const itemId = await saveServiceItem(client, {
    itemId: existing?.item_id, sku: existing ? null : await nextSku(client, 'ROOM'), name: `إقامة — ${name}`, price, taxable: taxTreatment === 'taxable', changedBy,
  });
  const values = [name, Number(capacity), description || null, amenities || null, monthly, taxTreatment, revenueAccountId || null, isActive !== false];
  const { rows } = existing
    ? await client.query(
      `UPDATE hotel_room_types SET name=$1, capacity=$2, description=$3, amenities=$4, monthly_rate=$5, tax_treatment=$6, revenue_account_id=$7, is_active=$8 WHERE id=$9 RETURNING *`, [...values, id])
    : await client.query(
      `INSERT INTO hotel_room_types (name, capacity, description, amenities, monthly_rate, tax_treatment, revenue_account_id, is_active, item_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`, [...values, itemId]);
  return { ...rows[0], base_rate: price };
}

// ---------- كتالوج البنود (خدمات/إضافات/رسوم) ----------
async function listChargeItems(client, { kind, activeOnly } = {}) {
  const { rows } = await client.query(
    `SELECT c.*, i.name, i.sku, i.price, a.code AS account_code, a.name AS account_name
     FROM hotel_charge_items c JOIN items i ON i.id = c.item_id LEFT JOIN accounts a ON a.id = c.account_id
     WHERE ($1 IS NULL OR c.kind = $1) AND ($2 = 0 OR c.is_active) ORDER BY c.kind, i.name`,
    [kind || null, activeOnly ? 1 : 0]
  );
  return rows;
}
async function saveChargeItem(client, { id, name, kind, calcMode, price, rate, taxTreatment, accountId, isActive, changedBy }) {
  if (!name) throw new ApiError(400, 'اسم البند مطلوب');
  if (!['service', 'addon', 'fee'].includes(kind)) throw new ApiError(400, 'نوع البند غير صحيح');
  assertTreatment(taxTreatment);
  const mode = kind === 'fee' && calcMode === 'percent_of_room' ? 'percent_of_room' : 'amount';
  if (mode === 'percent_of_room' && !(Number(rate) > 0)) throw new ApiError(400, 'أدخل نسبة الرسم — لا توجد نسبة مفترضة');
  // رسم الإيواء/البلدية قد يكون التزاماً لجهة أخرى لا إيراداً: الحساب قرار المستخدم، لا افتراض.
  if (kind === 'fee' && !accountId) throw new ApiError(400, 'حدّد حساب الرسم (التزام أو إيراد) — لا يوجد حساب مفترض للرسوم');
  if (accountId) await assertPlainAccount(client, accountId);
  const amount = mode === 'amount' ? nonNegative(price, 'السعر') : 0;
  const existing = id ? (await client.query('SELECT * FROM hotel_charge_items WHERE id = $1', [id])).rows[0] : null;
  if (id && !existing) throw new ApiError(404, 'البند غير موجود');
  const itemId = await saveServiceItem(client, {
    itemId: existing?.item_id, sku: existing ? null : await nextSku(client, 'HTL'), name, price: amount, taxable: taxTreatment === 'taxable', changedBy,
  });
  const values = [kind, mode, mode === 'percent_of_room' ? Number(rate) : null, taxTreatment, accountId || null, isActive !== false];
  const { rows } = existing
    ? await client.query('UPDATE hotel_charge_items SET kind=$1, calc_mode=$2, rate=$3, tax_treatment=$4, account_id=$5, is_active=$6 WHERE id=$7 RETURNING *', [...values, id])
    : await client.query('INSERT INTO hotel_charge_items (kind, calc_mode, rate, tax_treatment, account_id, is_active, item_id) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *', [...values, itemId]);
  return { ...rows[0], name, price: amount };
}

// ---------- الغرف وحالتها ----------
// تُشتق حالة التشغيل من مصادرها: إقامة مسجَّلة الدخول، أمر صيانة لم يُنجَز، أو فترة إيقاف.
// فإنجاز أمر العمل أو إلغاؤه من شاشة أوامر العمل العامة يعيد الغرفة للإتاحة بلا أي ربط إضافي.
const OPEN_MAINTENANCE_SQL = `EXISTS (SELECT 1 FROM work_orders w WHERE w.ref_type = 'hotel_room' AND w.ref_id = r.id AND w.status NOT IN ('completed','cancelled'))`;

async function listRooms(client, { roomId, activeOnly = true } = {}) {
  const { businessDate } = await getSettings(client);
  const { rows } = await client.query(
    `SELECT r.*, t.name AS room_type_name, t.capacity, s.id AS stay_id, s.departure_date, s.rate_mode, g.name AS guest_name,
       ${OPEN_MAINTENANCE_SQL} AS has_open_maintenance,
       EXISTS (SELECT 1 FROM resource_leaves l WHERE l.resource_type = 'hotel_room' AND l.resource_id = r.id AND l.starts_at <= $1 AND l.ends_at > $1) AS is_blocked,
       (SELECT s2.id FROM hotel_stays s2 WHERE s2.room_id = r.id AND s2.status = 'confirmed' AND s2.arrival_date = $2 LIMIT 1) AS arriving_stay_id
     FROM hotel_rooms r JOIN hotel_room_types t ON t.id = r.room_type_id
     LEFT JOIN hotel_stays s ON s.room_id = r.id AND s.status = 'checked_in'
     LEFT JOIN subledger_entities g ON g.id = s.guest_entity_id
     WHERE ($3 IS NULL OR r.id = $3) AND ($4 = 0 OR r.is_active) ORDER BY r.floor, r.room_no`,
    [midnight(businessDate), businessDate, roomId || null, activeOnly ? 1 : 0]
  );
  return rows.map((r) => ({ ...r, op_status: r.stay_id ? 'occupied' : (r.has_open_maintenance || r.is_blocked) ? 'out_of_service' : 'available' }));
}
async function getRoom(client, id) {
  const [room] = await listRooms(client, { roomId: id, activeOnly: false });
  if (!room) throw new ApiError(404, 'الغرفة غير موجودة');
  return room;
}
async function saveRoom(client, { id, roomNo, floor, roomTypeId, note, isActive }) {
  if (!roomNo || !roomTypeId) throw new ApiError(400, 'رقم الغرفة ونوعها مطلوبان');
  const { rows: typeRows } = await client.query('SELECT id FROM hotel_room_types WHERE id = $1', [roomTypeId]);
  if (!typeRows[0]) throw new ApiError(400, 'نوع الغرفة غير موجود');
  const { rows: dup } = await client.query('SELECT 1 FROM hotel_rooms WHERE room_no = $1 AND id != $2', [String(roomNo), id || '']);
  if (dup[0]) throw new ApiError(409, 'رقم الغرفة مستخدم');
  if (id && isActive === false) {
    const { rows } = await client.query("SELECT 1 FROM hotel_stays WHERE room_id = $1 AND status IN ('confirmed','checked_in') LIMIT 1", [id]);
    if (rows[0]) throw new ApiError(409, 'على الغرفة حجوزات قائمة — انقلها أولاً');
  }
  const { rows } = id
    ? await client.query('UPDATE hotel_rooms SET room_no=$1, floor=$2, room_type_id=$3, note=$4, is_active=$5 WHERE id=$6 RETURNING *', [String(roomNo), floor || null, roomTypeId, note || null, isActive !== false, id])
    : await client.query('INSERT INTO hotel_rooms (room_no, floor, room_type_id, note) VALUES ($1,$2,$3,$4) RETURNING *', [String(roomNo), floor || null, roomTypeId, note || null]);
  if (!rows[0]) throw new ApiError(404, 'الغرفة غير موجودة');
  return rows[0];
}

/** الصيانة المفتوحة تمنع أي حجز جديد على الغرفة بلا سقف زمني ("حتى إنجازه")، بخلاف فترة الإيقاف
 * (resource_leaves) التي يفحصها محرّك المواعيد نفسه ضمن مداها. */
async function assertBookable(client, roomId) {
  const { rows } = await client.query(`SELECT r.room_no, r.is_active, ${OPEN_MAINTENANCE_SQL} AS has_open_maintenance FROM hotel_rooms r WHERE r.id = $1`, [roomId]);
  if (!rows[0] || !rows[0].is_active) throw new ApiError(404, 'الغرفة غير موجودة أو موقوفة');
  if (rows[0].has_open_maintenance) throw new ApiError(409, `الغرفة ${rows[0].room_no} خارج الإتاحة — عليها طلب صيانة لم يُنجَز`);
}

async function findAvailableRooms(client, { from, to, roomTypeId }) {
  assertDate(from, 'تاريخ الوصول'); assertDate(to, 'تاريخ المغادرة');
  if (to <= from) throw new ApiError(400, 'تاريخ المغادرة يجب أن يلي تاريخ الوصول');
  const { rows } = await client.query(
    `SELECT r.*, t.name AS room_type_name, t.capacity FROM hotel_rooms r JOIN hotel_room_types t ON t.id = r.room_type_id
     WHERE r.is_active AND ($3 IS NULL OR r.room_type_id = $3) AND NOT ${OPEN_MAINTENANCE_SQL}
       AND NOT EXISTS (SELECT 1 FROM appointments a WHERE a.resource_type = 'hotel_room' AND a.resource_id = r.id AND a.status != 'cancelled' AND a.starts_at < $2 AND a.ends_at > $1)
       AND NOT EXISTS (SELECT 1 FROM resource_leaves l WHERE l.resource_type = 'hotel_room' AND l.resource_id = r.id AND l.starts_at < $2 AND l.ends_at > $1)
     ORDER BY r.floor, r.room_no`,
    [midnight(from), midnight(to), roomTypeId || null]
  );
  return rows;
}

/** شبكة غرف × أيام: الغرف مع كل ما يشغل كلاً منها في المدى. */
async function availabilityGrid(client, { from, days }) {
  assertDate(from, 'تاريخ البداية');
  const count = Math.min(62, Math.max(1, Number(days) || 14));
  const to = addDays(from, count);
  const rooms = await listRooms(client);
  const { rows: slots } = await client.query(
    `SELECT a.resource_id AS room_id, substr(a.starts_at,1,10) AS starts_on, substr(a.ends_at,1,10) AS ends_on,
       s.id AS stay_id, s.status, g.name AS guest_name, b.booking_no, b.group_name
     FROM appointments a JOIN hotel_stays s ON s.id = a.ref_id JOIN hotel_bookings b ON b.id = s.booking_id
     JOIN subledger_entities g ON g.id = s.guest_entity_id
     WHERE a.resource_type = 'hotel_room' AND a.status != 'cancelled' AND a.starts_at < $2 AND a.ends_at > $1`,
    [midnight(from), midnight(to)]
  );
  const { rows: blocks } = await client.query(
    `SELECT id, resource_id AS room_id, substr(starts_at,1,10) AS starts_on, substr(ends_at,1,10) AS ends_on, reason
     FROM resource_leaves WHERE resource_type = 'hotel_room' AND starts_at < $2 AND ends_at > $1`,
    [midnight(from), midnight(to)]
  );
  return { from, dates: nightsBetween(from, to), rooms, slots, blocks };
}

async function blockRoom(client, { roomId, from, to, reason, createdBy }) {
  assertDate(from, 'من تاريخ'); assertDate(to, 'إلى تاريخ');
  if (to <= from) throw new ApiError(400, 'نهاية الإيقاف يجب أن تلي بدايته');
  if (!reason) throw new ApiError(400, 'سبب الإيقاف مطلوب');
  await getRoom(client, roomId);
  const { hasConflict } = require('./appointments');
  if (await hasConflict(client, { resourceType: ROOM_RESOURCE, resourceId: roomId, startsAt: midnight(from), endsAt: midnight(to) })) {
    throw new ApiError(409, 'على الغرفة حجوزات في هذه الفترة — انقلها أولاً');
  }
  const { rows } = await client.query(
    'INSERT INTO resource_leaves (resource_type, resource_id, starts_at, ends_at, reason, created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *',
    [ROOM_RESOURCE, roomId, midnight(from), midnight(to), reason, createdBy]
  );
  return rows[0];
}

// ---------- التدبير الفندقي ----------
async function setDirty(client, roomId, taskDate) {
  await client.query("UPDATE hotel_rooms SET hk_status = 'dirty' WHERE id = $1", [roomId]);
  await client.query(
    `INSERT INTO hotel_housekeeping_tasks (room_id, task_date) VALUES ($1,$2)
     ON CONFLICT (room_id, task_date) DO UPDATE SET status = 'pending', done_at = NULL, done_by = NULL, inspected_at = NULL, inspected_by = NULL`,
    [roomId, taskDate]
  );
}
async function listTasks(client, { date, floor }) {
  const { rows } = await client.query(
    `SELECT k.*, r.room_no, r.floor, r.hk_status, t.name AS room_type_name, e.name AS employee_name, ud.full_name AS done_by_name, ui.full_name AS inspected_by_name
     FROM hotel_housekeeping_tasks k JOIN hotel_rooms r ON r.id = k.room_id JOIN hotel_room_types t ON t.id = r.room_type_id
     LEFT JOIN subledger_entities e ON e.id = k.employee_entity_id LEFT JOIN users ud ON ud.id = k.done_by LEFT JOIN users ui ON ui.id = k.inspected_by
     WHERE k.task_date = $1 AND ($2 IS NULL OR r.floor = $2) ORDER BY r.floor, r.room_no`,
    [date, floor || null]
  );
  return rows;
}
/** قائمة عمل اليوم: مهمة لكل غرفة متسخة (اختيارياً لطابق واحد) تُسنَد لعاملة. */
async function generateTasks(client, { date, floor, employeeEntityId }) {
  await client.query(
    `INSERT INTO hotel_housekeeping_tasks (room_id, task_date, employee_entity_id)
     SELECT r.id, $1, $2 FROM hotel_rooms r WHERE r.is_active AND r.hk_status = 'dirty' AND ($3 IS NULL OR r.floor = $3)
     ON CONFLICT (room_id, task_date) DO UPDATE SET employee_entity_id = COALESCE($2, employee_entity_id)`,
    [date, employeeEntityId || null, floor || null]
  );
  return listTasks(client, { date, floor });
}
async function setHousekeepingStatus(client, { roomId, status, employeeEntityId, note, userId }) {
  if (!['dirty', 'clean', 'inspected'].includes(status)) throw new ApiError(400, 'حالة تنظيف غير صحيحة');
  const room = await getRoom(client, roomId);
  const { businessDate } = await getSettings(client);
  if (status === 'dirty') { await setDirty(client, roomId, businessDate); return getRoom(client, roomId); }
  if (status === 'inspected' && room.hk_status === 'dirty') throw new ApiError(409, 'لا يمكن اعتماد فحص غرفة لم تُنظَّف بعد');
  await client.query('UPDATE hotel_rooms SET hk_status = $1 WHERE id = $2', [status, roomId]);
  const { rows } = await client.query('SELECT id FROM hotel_housekeeping_tasks WHERE room_id = $1 ORDER BY task_date DESC LIMIT 1', [roomId]);
  const taskId = rows[0]?.id || (await client.query('INSERT INTO hotel_housekeeping_tasks (room_id, task_date) VALUES ($1,$2) RETURNING id', [roomId, businessDate])).rows[0].id;
  if (status === 'clean') {
    await client.query(
      "UPDATE hotel_housekeeping_tasks SET status='done', done_at=now(), done_by=$1, employee_entity_id=COALESCE($2, employee_entity_id), note=COALESCE($3, note) WHERE id=$4",
      [userId, employeeEntityId || null, note || null, taskId]);
  } else {
    await client.query("UPDATE hotel_housekeeping_tasks SET status='inspected', inspected_at=now(), inspected_by=$1 WHERE id=$2", [userId, taskId]);
  }
  return getRoom(client, roomId);
}

/** طلب صيانة = أمر عمل عام مرتبط بالغرفة، معتمَد مباشرة ليُنجَز دون انتظار (لا أثر مالي للاعتماد؛
 * المواد والأجور تُصرَف عليه لاحقاً من شاشة أوامر العمل كأي أمر). */
async function createMaintenance(client, { roomId, note, dueDate, urgency, userId }) {
  if (!note) throw new ApiError(400, 'وصف العطل مطلوب');
  await getRoom(client, roomId);
  const wo = await createWorkOrder(client, { kind: 'maintenance', refType: ROOM_RESOURCE, refId: roomId, plannedQty: 1, note, dueDate, urgency, createdBy: userId });
  return approveWorkOrder(client, wo.id, userId);
}
async function listMaintenance(client, { openOnly }) {
  const { rows } = await client.query(
    `SELECT w.*, r.room_no, r.floor FROM work_orders w JOIN hotel_rooms r ON r.id = w.ref_id
     WHERE w.ref_type = 'hotel_room' AND ($1 = 0 OR w.status NOT IN ('completed','cancelled')) ORDER BY w.created_at DESC`,
    [openOnly ? 1 : 0]
  );
  return rows;
}

module.exports = {
  ROOM_RESOURCE, addDays, nightsBetween, midnight, assertDate, nonNegative, getCompany, calendarDate, getSettings, pinBusinessDate, updateSettings,
  saveServiceItem, nextSku, listRoomTypes, saveRoomType, listChargeItems, saveChargeItem, listRooms, getRoom, saveRoom, assertBookable,
  findAvailableRooms, availabilityGrid, blockRoom, setDirty, listTasks, generateTasks, setHousekeepingStatus, createMaintenance, listMaintenance, getAccountByCode,
};
