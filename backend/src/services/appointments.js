// مواعيد عامة (قياس/تجربة/تسليم للمشغل النسائي، وقابلة لإعادة الاستخدام لاحقاً — صالون،
// فندق، مركز طبي، كلها مواعيد "مورد/شخص × نطاق زمني مع تحقّق تعارض"، فبُني الجدول والمنطق
// عامّين (resource_type/resource_id) بدل "tailor_id" خاص بهذا الطلب وحده — انظر الترحيل 041.
// أول محرّك جدولة في التطبيق؛ أُبقي بأصغر شكل يفي بهذا الطلب (لا تكرار، لا موارد متعددة لكل
// موعد) بدل بناء محرك حجوزات متكامل سابق لأوانه.
//
// ساعات العمل/الإجازات (طلب I، الصالون) — فجوة حقيقية مؤكَّدة بالقراءة: لا شيء هنا كان يتحقّق
// من توفّر المورد نفسه، فقط من تعارضه مع مواعيد أخرى. أُضيفت بشكل عام (resource_type/
// resource_id، نفس اصطلاح هذا الملف) وليس خاصة بالصالون — جدولا resource_schedules/
// resource_leaves (migration 051). إن لم يُدخِل أحد أي جدول دوام لمورد ما، يبقى غير مقيَّد
// تماماً كما كان قبل هذه المرحلة (لا تغيير سلوكي لمستخدمي هذا المحرك الحاليين).
const { ApiError } = require('../middleware/asyncHandler');

/** { available, reason } — reason is 'leave' or 'outside_working_hours' when false. Time-of-day
 * comparison uses the same UTC-as-wall-clock convention as the rest of this backend (see
 * services/businessDay.js's own header) — not a new convention. */
async function isResourceAvailable(client, { resourceType, resourceId, startsAt, endsAt }) {
  if (!resourceId) return { available: true };
  const { rows: leaveRows } = await client.query(
    `SELECT id FROM resource_leaves WHERE resource_type = $1 AND resource_id = $2 AND starts_at < $3 AND ends_at > $4 LIMIT 1`,
    [resourceType, resourceId, endsAt, startsAt]
  );
  if (leaveRows[0]) return { available: false, reason: 'leave' };

  const { rows: scheduleRows } = await client.query(
    `SELECT * FROM resource_schedules WHERE resource_type = $1 AND resource_id = $2 AND is_active`,
    [resourceType, resourceId]
  );
  if (scheduleRows.length === 0) return { available: true };

  const weekday = new Date(startsAt).getUTCDay();
  const startTime = new Date(startsAt).toISOString().slice(11, 16);
  const endTime = new Date(endsAt).toISOString().slice(11, 16);
  const fits = scheduleRows.some((s) => s.weekday === weekday && startTime >= s.start_time && endTime <= s.end_time);
  return fits ? { available: true } : { available: false, reason: 'outside_working_hours' };
}

/** True if [startsAt, endsAt) overlaps any existing non-cancelled appointment for the exact
 * same resource. Half-open interval (a 10:00-10:30 slot does not conflict with one starting at
 * 10:30) — standard scheduling convention, avoids off-by-one false conflicts at shared edges. */
async function hasConflict(client, { resourceType, resourceId, startsAt, endsAt, excludeId }) {
  if (!resourceId) return false; // no resource assigned yet — nothing to conflict against
  const params = [resourceType, resourceId, endsAt, startsAt];
  let where = `resource_type = $1 AND resource_id = $2 AND status != 'cancelled' AND starts_at < $3 AND ends_at > $4`;
  if (excludeId) { params.push(excludeId); where += ` AND id != $${params.length}`; }
  const { rows } = await client.query(`SELECT id FROM appointments WHERE ${where} LIMIT 1`, params);
  return !!rows[0];
}

async function createAppointment(client, {
  resourceType, resourceId, appointmentType, refType, refId, customerEntityId, startsAt, endsAt, note, createdBy, allowConflict,
}) {
  if (!resourceType || !appointmentType) throw new ApiError(400, 'نوع المورد ونوع الموعد مطلوبان');
  if (!startsAt || !endsAt || new Date(endsAt) <= new Date(startsAt)) throw new ApiError(400, 'وقت بداية/نهاية غير صحيح');
  if (!allowConflict) {
    if (await hasConflict(client, { resourceType, resourceId, startsAt, endsAt })) {
      throw new ApiError(409, 'يوجد موعد آخر متعارض لنفس المورد في هذا الوقت');
    }
    const availability = await isResourceAvailable(client, { resourceType, resourceId, startsAt, endsAt });
    if (!availability.available) {
      throw new ApiError(409, availability.reason === 'leave' ? 'المورد في إجازة في هذا الوقت' : 'الوقت خارج ساعات عمل المورد');
    }
  }
  const { rows } = await client.query(
    `INSERT INTO appointments (resource_type, resource_id, appointment_type, ref_type, ref_id, customer_entity_id, starts_at, ends_at, note, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
    [resourceType, resourceId || null, appointmentType, refType || null, refId || null, customerEntityId || null, startsAt, endsAt, note || null, createdBy || null]
  );
  return rows[0];
}

async function updateAppointment(client, id, { resourceId, startsAt, endsAt, status, note, allowConflict }) {
  const { rows: existingRows } = await client.query('SELECT * FROM appointments WHERE id = $1', [id]);
  const existing = existingRows[0];
  if (!existing) throw new ApiError(404, 'الموعد غير موجود');
  const nextResourceId = resourceId !== undefined ? resourceId : existing.resource_id;
  const nextStartsAt = startsAt || existing.starts_at;
  const nextEndsAt = endsAt || existing.ends_at;
  if (new Date(nextEndsAt) <= new Date(nextStartsAt)) throw new ApiError(400, 'وقت بداية/نهاية غير صحيح');
  if (!allowConflict && (startsAt || endsAt || resourceId !== undefined)) {
    if (await hasConflict(client, { resourceType: existing.resource_type, resourceId: nextResourceId, startsAt: nextStartsAt, endsAt: nextEndsAt, excludeId: id })) {
      throw new ApiError(409, 'يوجد موعد آخر متعارض لنفس المورد في هذا الوقت');
    }
    const availability = await isResourceAvailable(client, { resourceType: existing.resource_type, resourceId: nextResourceId, startsAt: nextStartsAt, endsAt: nextEndsAt });
    if (!availability.available) {
      throw new ApiError(409, availability.reason === 'leave' ? 'المورد في إجازة في هذا الوقت' : 'الوقت خارج ساعات عمل المورد');
    }
  }
  const { rows } = await client.query(
    `UPDATE appointments SET resource_id=$1, starts_at=$2, ends_at=$3, status=COALESCE($4,status), note=COALESCE($5,note) WHERE id=$6 RETURNING *`,
    [nextResourceId || null, nextStartsAt, nextEndsAt, status || null, note, id]
  );
  return rows[0];
}

module.exports = { hasConflict, isResourceAvailable, createAppointment, updateAppointment };
