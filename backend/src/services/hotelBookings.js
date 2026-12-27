// الفندق — الحجز ودورة الإقامة: إنشاء، أسعار الليالي، تعديل التواريخ، نقل الغرفة، الوصول، المغادرة،
// الإلغاء وعدم الحضور. منع التعارض كله من services/appointments.js بلا أي منطق تعارض ثانٍ هنا.
const { ApiError } = require('../middleware/asyncHandler');
const { createAppointment, updateAppointment } = require('./appointments');
const { nextDocNumber } = require('./docNumbering');
const { resolveDatedPrice } = require('./priceLists');
const dep = require('./deposits');
const { round2 } = require('./money');
const rooms = require('./hotelRooms');
const folio = require('./hotelFolio');
const guests = require('./hotelGuests');
const longStay = require('./hotelLongStay');

const { ROOM_RESOURCE, addDays, nightsBetween, midnight, assertDate, getSettings } = rooms;
const BOOKING_SOURCES = ['direct', 'phone', 'website', 'agency', 'company'];

async function getStay(client, id) {
  const { rows } = await client.query(
    `SELECT s.*, r.room_no, r.hk_status, t.name AS room_type_name, t.capacity, g.name AS guest_name, g.extra->>'phone' AS guest_phone,
       b.booking_no, b.group_name, b.source, b.company_entity_id, b.company_covers, b.note AS booking_note, c.name AS company_name
     FROM hotel_stays s JOIN hotel_rooms r ON r.id = s.room_id JOIN hotel_room_types t ON t.id = s.room_type_id
     JOIN subledger_entities g ON g.id = s.guest_entity_id JOIN hotel_bookings b ON b.id = s.booking_id LEFT JOIN subledger_entities c ON c.id = b.company_entity_id
     WHERE s.id = $1`, [id]
  );
  if (!rows[0]) throw new ApiError(404, 'الإقامة غير موجودة');
  return rows[0];
}
async function getStayDetail(client, id) {
  const stay = await getStay(client, id);
  const q = async (sql) => (await client.query(sql, [id])).rows;
  const { rows: folioRows } = await client.query("SELECT id FROM hotel_folios WHERE stay_id = $1 OR (booking_id = $2 AND payer_type = 'company') ORDER BY payer_type DESC, created_at", [id, stay.booking_id]);
  const folios = [];
  for (const f of folioRows) folios.push(await folio.folioSummary(client, f.id));
  const security = await dep.getOpenDepositByRefAndKind(client, 'hotel_stay', id, 'lease_security');
  return {
    ...stay, folios,
    securityHeld: security ? (await dep.remainingAdvanceBalance(client, security.id)).total : 0,
    nights: await q('SELECT n.*, pl.name AS price_list_name, u.full_name AS override_by_name FROM hotel_stay_nights n LEFT JOIN price_lists pl ON pl.id = n.price_list_id LEFT JOIN users u ON u.id = n.override_by WHERE n.stay_id = $1 ORDER BY n.night_date'),
    addons: await q('SELECT a.*, i.name FROM hotel_stay_addons a JOIN hotel_charge_items c ON c.id = a.charge_item_id JOIN items i ON i.id = c.item_id WHERE a.stay_id = $1'),
    moves: await q('SELECT m.*, f.room_no AS from_room, t.room_no AS to_room, u.full_name AS moved_by_name FROM hotel_room_moves m JOIN hotel_rooms f ON f.id = m.from_room_id JOIN hotel_rooms t ON t.id = m.to_room_id LEFT JOIN users u ON u.id = m.moved_by WHERE m.stay_id = $1 ORDER BY m.moved_at'),
    monthlyRuns: stay.recurring_contract_id ? await longStay.listRuns(client, stay.recurring_contract_id) : [],
  };
}
async function listStays(client, { status, from, to, query, bookingId } = {}) {
  const { rows } = await client.query(
    `SELECT s.*, r.room_no, t.name AS room_type_name, g.name AS guest_name, g.extra->>'phone' AS guest_phone, b.booking_no, b.group_name, b.source, b.company_covers, c.name AS company_name
     FROM hotel_stays s JOIN hotel_rooms r ON r.id = s.room_id JOIN hotel_room_types t ON t.id = s.room_type_id JOIN subledger_entities g ON g.id = s.guest_entity_id
     JOIN hotel_bookings b ON b.id = s.booking_id LEFT JOIN subledger_entities c ON c.id = b.company_entity_id
     WHERE ($1 IS NULL OR s.status = $1) AND ($2 IS NULL OR s.departure_date >= $2) AND ($3 IS NULL OR s.arrival_date <= $3) AND ($5 IS NULL OR s.booking_id = $5)
       AND ($4 IS NULL OR g.name LIKE $4 OR b.booking_no LIKE $4 OR r.room_no LIKE $4 OR b.group_name LIKE $4)
     ORDER BY s.arrival_date DESC, r.room_no LIMIT 500`,
    [status || null, from || null, to || null, query ? `%${query}%` : null, bookingId || null]
  );
  return rows;
}

// ---------- الأسعار ----------
async function rateContext(client, { roomTypeId, companyEntityId }) {
  const { rows } = await client.query('SELECT i.*, t.id AS room_type_id FROM hotel_room_types t JOIN items i ON i.id = t.item_id WHERE t.id = $1', [roomTypeId]);
  if (!rows[0]) throw new ApiError(400, 'نوع الغرفة غير موجود');
  let assignedPriceListId = null;
  if (companyEntityId) {
    const { rows: corp } = await client.query('SELECT rate_price_list_id FROM hotel_corporate_accounts WHERE customer_entity_id = $1 AND is_active', [companyEntityId]);
    assignedPriceListId = corp[0]?.rate_price_list_id || null;
  }
  return { item: rows[0], assignedPriceListId };
}
/** عرض سعر: سعر كل ليلة وقائمته — تستخدمه شاشة الحجز قبل الحفظ، والحجز نفسه عند الحفظ. */
async function quoteNights(client, { roomTypeId, companyEntityId, arrivalDate, departureDate }) {
  const ctx = await rateContext(client, { roomTypeId, companyEntityId });
  const out = [];
  for (const date of nightsBetween(arrivalDate, departureDate)) out.push({ date, ...(await resolveDatedPrice(client, { ...ctx, date })) });
  return out;
}
async function insertNights(client, stay, nights, override) {
  for (const n of nights) {
    await client.query(
      'INSERT INTO hotel_stay_nights (stay_id, night_date, rate, list_rate, price_list_id, override_reason, override_by) VALUES ($1,$2,$3,$4,$5,$6,$7)',
      [stay.id, n.date, override ? override.rate : n.price, n.price, n.priceListId, override?.reason || null, override?.userId || null]
    );
  }
}
async function checkRateOverride(client, user, { rate, reason }) {
  await folio.requirePermissionFor(client, user, 'hotel_rate_override', 'تعديل سعر الليلة يدوياً يحتاج صلاحية');
  if (!reason) throw new ApiError(400, 'سبب تعديل السعر مطلوب');
  return { rate: rooms.nonNegative(rate, 'سعر الليلة'), reason, userId: user.id };
}
/** تعديل يدوي لليالٍ لم تُرحَّل بعد. */
async function overrideRates(client, { stayId, from, to, rate, reason, user }) {
  const o = await checkRateOverride(client, user, { rate, reason });
  const { rowCount } = await client.query(
    'UPDATE hotel_stay_nights SET rate=$1, override_reason=$2, override_by=$3 WHERE stay_id=$4 AND posted_at IS NULL AND ($5 IS NULL OR night_date >= $5) AND ($6 IS NULL OR night_date <= $6)',
    [o.rate, o.reason, user.id, stayId, from || null, to || null]
  );
  if (!rowCount) throw new ApiError(400, 'لا توجد ليالٍ غير مرحَّلة ضمن هذا المدى');
  return getStayDetail(client, stayId);
}

// ---------- الحجز ----------
async function bookSlot(client, { roomId, stayId, guestEntityId, from, to, createdBy }) {
  try {
    return await createAppointment(client, {
      resourceType: ROOM_RESOURCE, resourceId: roomId, appointmentType: 'hotel_stay', refType: 'hotel_stay', refId: stayId,
      customerEntityId: guestEntityId, startsAt: midnight(from), endsAt: midnight(to), createdBy,
    });
  } catch (err) { throw await roomConflict(client, err, roomId); }
}
/** رسالة المحرّك العام عامة ("المورد")؛ تُستبدَل برسالة تسمّي الغرفة. الحالة 409 نفسها. */
async function roomConflict(client, err, roomId) {
  if (err.status !== 409) return err;
  const { rows } = await client.query('SELECT room_no FROM hotel_rooms WHERE id = $1', [roomId]);
  return new ApiError(409, /إجازة/.test(err.message) ? `الغرفة ${rows[0]?.room_no} موقوفة في هذه الفترة` : `الغرفة ${rows[0]?.room_no} محجوزة في هذه الفترة`);
}
function assertStayDates(arrivalDate, departureDate, businessDate) {
  assertDate(arrivalDate, 'تاريخ الوصول'); assertDate(departureDate, 'تاريخ المغادرة');
  if (departureDate <= arrivalDate) throw new ApiError(400, 'تاريخ المغادرة يجب أن يلي تاريخ الوصول');
  if (arrivalDate < businessDate) throw new ApiError(400, 'تاريخ الوصول سابق لليوم الفندقي المفتوح');
}

/** حجز فرد أو مجموعة: كل عنصر في `rooms` إقامة بغرفتها وتواريخها ونزيلها، كلها في معاملة واحدة
 * (تعارض غرفة واحدة يُلغي الحجز كله). */
async function createBooking(client, body, user) {
  const { guestEntityId, companyEntityId, companyCovers = 'none', source, groupName, note, externalChannel, externalRef, deposit } = body;
  if (!guestEntityId) throw new ApiError(400, 'النزيل مطلوب');
  if (!BOOKING_SOURCES.includes(source) && !externalChannel) throw new ApiError(400, 'مصدر الحجز مطلوب');
  if (!Array.isArray(body.rooms) || body.rooms.length === 0) throw new ApiError(400, 'اختر غرفة واحدة على الأقل');
  if (!['none', 'room', 'all'].includes(companyCovers)) throw new ApiError(400, 'تقسيم الحساب غير صحيح');
  if (companyCovers !== 'none' && !companyEntityId) throw new ApiError(400, 'حدّد الشركة التي ستدفع');
  if (companyEntityId) {
    const { rows } = await client.query('SELECT 1 FROM hotel_corporate_accounts WHERE customer_entity_id = $1 AND is_active', [companyEntityId]);
    if (!rows[0]) throw new ApiError(400, 'الشركة غير مسجَّلة ضمن عملاء الشركات بالفندق');
  }
  if (externalRef) {
    const { rows } = await client.query('SELECT booking_no FROM hotel_bookings WHERE external_channel = $1 AND external_ref = $2', [externalChannel, externalRef]);
    if (rows[0]) throw new ApiError(409, `هذا الحجز مستورد مسبقاً (${rows[0].booking_no})`);
  }
  await guests.assertNotBlacklisted(client, guestEntityId);
  const { businessDate } = await getSettings(client);

  const bookingNo = await nextDocNumber(client, { name: 'hotel_booking', date: businessDate, prefix: 'HB' });
  const { rows: bookingRows } = await client.query(
    `INSERT INTO hotel_bookings (booking_no, group_name, guest_entity_id, company_entity_id, company_covers, source, external_channel, external_ref, note, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
    [bookingNo, groupName || null, guestEntityId, companyEntityId || null, companyCovers, source || externalChannel, externalChannel || null, externalRef || null, note || null, user.id]
  );
  const booking = bookingRows[0];

  const stayIds = [];
  for (const line of body.rooms) stayIds.push(await createStay(client, { booking, line, businessDate, user }));
  if (companyCovers !== 'none') await folio.createFolio(client, { bookingId: booking.id, payerType: 'company', payerEntityId: companyEntityId, date: businessDate });

  if (deposit && Number(deposit.amount) > 0) {
    const { rows } = await client.query('SELECT id FROM hotel_folios WHERE booking_id = $1 AND payer_type = $2 ORDER BY created_at, folio_no LIMIT 1', [booking.id, deposit.payer === 'company' ? 'company' : 'guest']);
    if (!rows[0]) throw new ApiError(400, 'لا يوجد حساب شركة على هذا الحجز لاستلام العربون');
    await folio.payFolio(client, { folioId: rows[0].id, amount: deposit.amount, payMethodLabel: deposit.payMethodLabel, cashierId: deposit.cashierId, user });
  }
  return { ...booking, stays: await listStays(client, { bookingId: booking.id }) };
}

async function createStay(client, { booking, line, businessDate, user }) {
  const { arrivalDate, departureDate } = line;
  assertStayDates(arrivalDate, departureDate, businessDate);
  const guestId = line.guestEntityId || booking.guest_entity_id;
  if (guestId !== booking.guest_entity_id) await guests.assertNotBlacklisted(client, guestId);
  let roomId = line.roomId;
  if (!roomId) {
    if (!line.roomTypeId) throw new ApiError(400, 'حدّد الغرفة أو نوعها');
    roomId = (await rooms.findAvailableRooms(client, { from: arrivalDate, to: departureDate, roomTypeId: line.roomTypeId }))[0]?.id;
    if (!roomId) throw new ApiError(409, 'لا توجد غرفة متاحة من هذا النوع في الفترة المطلوبة');
  }
  await rooms.assertBookable(client, roomId);
  const room = await rooms.getRoom(client, roomId);
  const guestsCount = Number(line.guestsCount) || 1;
  if (guestsCount > room.capacity) throw new ApiError(400, `عدد النزلاء (${guestsCount}) يتجاوز سعة الغرفة ${room.room_no} (${room.capacity})`);

  const { rows } = await client.query(
    `INSERT INTO hotel_stays (booking_id, room_id, room_type_id, guest_entity_id, arrival_date, departure_date, guests_count, companions, rate_mode)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
    [booking.id, roomId, room.room_type_id, guestId, arrivalDate, departureDate, guestsCount, line.companions || null, line.monthly ? 'monthly' : 'nightly']
  );
  const stay = rows[0];
  const appointment = await bookSlot(client, { roomId, stayId: stay.id, guestEntityId: guestId, from: arrivalDate, to: departureDate, createdBy: user.id });
  await client.query('UPDATE hotel_stays SET appointment_id = $1 WHERE id = $2', [appointment.id, stay.id]);
  await folio.createFolio(client, { bookingId: booking.id, stayId: stay.id, payerType: 'guest', payerEntityId: guestId, date: businessDate });

  if (line.monthly) {
    await longStay.createContract(client, { stay, monthly: line.monthly, payerEntityId: booking.company_covers !== 'none' ? booking.company_entity_id : guestId, user });
  } else {
    const override = line.rateOverride?.rate != null && line.rateOverride.rate !== '' ? await checkRateOverride(client, user, line.rateOverride) : null;
    await insertNights(client, stay, await quoteNights(client, { roomTypeId: room.room_type_id, companyEntityId: booking.company_entity_id, arrivalDate, departureDate }), override);
  }
  for (const a of line.addons || []) {
    if (line.monthly) throw new ApiError(400, 'الإضافات الليلية لا تنطبق على العقد الشهري — حمّلها كخدمة على الحساب');
    const { rows: ci } = await client.query("SELECT c.id, i.price FROM hotel_charge_items c JOIN items i ON i.id = c.item_id WHERE c.id = $1 AND c.kind = 'addon' AND c.is_active", [a.chargeItemId]);
    if (!ci[0]) throw new ApiError(400, 'الإضافة غير موجودة');
    if (!(Number(a.qty ?? 1) > 0)) throw new ApiError(400, 'كمية الإضافة غير صحيحة');
    await client.query('INSERT INTO hotel_stay_addons (stay_id, charge_item_id, qty, unit_price) VALUES ($1,$2,$3,$4)', [stay.id, ci[0].id, Number(a.qty ?? 1), ci[0].price]);
  }
  return stay.id;
}

/** تعديل التواريخ قبل الوصول، أو تمديد/تقصير المغادرة أثناء الإقامة. الليالي المرحَّلة لا تُمس. */
async function changeDates(client, { stayId, arrivalDate, departureDate, user }) {
  const stay = await getStay(client, stayId);
  if (!['confirmed', 'checked_in'].includes(stay.status)) throw new ApiError(409, 'لا يمكن تعديل تواريخ إقامة منتهية أو ملغاة');
  const { businessDate } = await getSettings(client);
  const arrival = stay.status === 'checked_in' ? stay.arrival_date : (arrivalDate || stay.arrival_date);
  const departure = departureDate || stay.departure_date;
  if (stay.status === 'checked_in' && arrivalDate && arrivalDate !== stay.arrival_date) throw new ApiError(409, 'لا يمكن تعديل تاريخ الوصول بعد تسجيل الدخول');
  if (stay.status === 'confirmed') assertStayDates(arrival, departure, businessDate);
  else {
    assertDate(departure, 'تاريخ المغادرة');
    if (departure <= stay.arrival_date || departure < businessDate) throw new ApiError(400, 'تاريخ المغادرة لا يسبق اليوم الفندقي المفتوح');
  }
  await resizeSlot(client, stay, { from: stay.status === 'confirmed' ? arrival : undefined, to: departure });
  await client.query('UPDATE hotel_stays SET arrival_date=$1, departure_date=$2 WHERE id=$3', [arrival, departure, stayId]);
  if (stay.rate_mode === 'monthly') {
    await longStay.resizeContract(client, { stay: { ...stay, arrival_date: arrival, departure_date: departure } });
  } else {
    await client.query('DELETE FROM hotel_stay_nights WHERE stay_id = $1 AND posted_at IS NULL AND (night_date < $2 OR night_date >= $3)', [stayId, arrival, departure]);
    const { rows: existing } = await client.query('SELECT night_date FROM hotel_stay_nights WHERE stay_id = $1', [stayId]);
    const have = new Set(existing.map((n) => n.night_date));
    const quoted = await quoteNights(client, { roomTypeId: stay.room_type_id, companyEntityId: stay.company_entity_id, arrivalDate: arrival > businessDate ? arrival : businessDate, departureDate: departure });
    await insertNights(client, stay, quoted.filter((n) => !have.has(n.date)));
  }
  return getStayDetail(client, stayId);
}
async function resizeSlot(client, stay, { from, to }) {
  try { await updateAppointment(client, stay.appointment_id, { startsAt: from && midnight(from), endsAt: to && midnight(to) }); } catch (err) { throw await roomConflict(client, err, stay.room_id); }
}

/** نقل لغرفة أخرى (ترقية/تبديل). `reprice` يعيد تسعير الليالي غير المرحَّلة بسعر النوع الجديد؛
 * بدونه يبقى السعر المتفق عليه (ترقية مجانية). بعد الدخول يُقسَم الإشغال عند اليوم المفتوح: ما
 * مضى يبقى على الغرفة القديمة، فلا يتعارض النقل مع نزيل سابق للغرفة الجديدة. */
async function moveRoom(client, { stayId, toRoomId, reason, reprice, user }) {
  const stay = await getStay(client, stayId);
  if (!['confirmed', 'checked_in'].includes(stay.status)) throw new ApiError(409, 'لا يمكن نقل إقامة منتهية أو ملغاة');
  if (!reason) throw new ApiError(400, 'سبب النقل مطلوب');
  if (toRoomId === stay.room_id) throw new ApiError(400, 'اختر غرفة مختلفة');
  const { businessDate } = await getSettings(client);
  await rooms.assertBookable(client, toRoomId);
  const target = await rooms.getRoom(client, toRoomId);
  if (stay.guests_count > target.capacity) throw new ApiError(400, `سعة الغرفة ${target.room_no} لا تكفي عدد النزلاء`);
  const inHouse = stay.status === 'checked_in';
  let appointmentId = stay.appointment_id;
  if (inHouse) {
    if (stay.departure_date <= businessDate) throw new ApiError(409, 'تجاوزت الإقامة تاريخ مغادرتها — مدّدها أولاً');
    assertRoomReady(target);
    await releaseSlot(client, stay, businessDate);
    appointmentId = (await bookSlot(client, { roomId: toRoomId, stayId, guestEntityId: stay.guest_entity_id, from: businessDate, to: stay.departure_date, createdBy: user.id })).id;
    await rooms.setDirty(client, stay.room_id, businessDate);
  } else {
    try { await updateAppointment(client, stay.appointment_id, { resourceId: toRoomId }); } catch (err) { throw await roomConflict(client, err, toRoomId); }
  }
  await client.query('UPDATE hotel_stays SET room_id=$1, room_type_id=$2, appointment_id=$3 WHERE id=$4', [toRoomId, target.room_type_id, appointmentId, stayId]);
  await client.query('INSERT INTO hotel_room_moves (stay_id, from_room_id, to_room_id, move_date, reason, moved_by) VALUES ($1,$2,$3,$4,$5,$6)', [stayId, stay.room_id, toRoomId, businessDate, reason, user.id]);
  if (reprice && stay.rate_mode === 'nightly') {
    const { rows: pending } = await client.query('SELECT * FROM hotel_stay_nights WHERE stay_id = $1 AND posted_at IS NULL', [stayId]);
    const ctx = await rateContext(client, { roomTypeId: target.room_type_id, companyEntityId: stay.company_entity_id });
    for (const n of pending) {
      const p = await resolveDatedPrice(client, { ...ctx, date: n.night_date });
      await client.query('UPDATE hotel_stay_nights SET rate=$1, list_rate=$1, price_list_id=$2, override_reason=NULL, override_by=NULL WHERE id=$3', [p.price, p.priceListId, n.id]);
    }
  }
  return getStayDetail(client, stayId);
}
/** ينهي إشغال الغرفة عند `until`؛ إشغال لم تنقضِ منه ليلة يُلغى (لا مدى صفرياً في المحرّك). */
async function releaseSlot(client, stay, until) {
  const { rows } = await client.query('SELECT starts_at, ends_at FROM appointments WHERE id = $1', [stay.appointment_id]);
  if (midnight(until) <= rows[0].starts_at) await updateAppointment(client, stay.appointment_id, { status: 'cancelled' });
  else await updateAppointment(client, stay.appointment_id, { status: 'completed', endsAt: midnight(until) < rows[0].ends_at ? midnight(until) : rows[0].ends_at, allowConflict: true });
}
function assertRoomReady(room) {
  if (room.op_status === 'occupied') throw new ApiError(409, `الغرفة ${room.room_no} مشغولة حالياً`);
  if (room.op_status === 'out_of_service') throw new ApiError(409, `الغرفة ${room.room_no} خارج الخدمة`);
  if (room.hk_status === 'dirty') throw new ApiError(409, `الغرفة ${room.room_no} لم تُنظَّف بعد`);
}

// ---------- الوصول ----------
async function checkIn(client, { stayId, confirmGuestData, deposit, security, cashierId, payMethodLabel, user }) {
  const stay = await getStay(client, stayId);
  if (stay.status !== 'confirmed') throw new ApiError(409, 'تسجيل الدخول متاح لحجز مؤكد فقط');
  const guest = await guests.assertNotBlacklisted(client, stay.guest_entity_id);
  if (!guest.id_type || !guest.id_number) throw new ApiError(400, 'أكمل نوع ورقم وثيقة النزيل قبل تسجيل الدخول');
  if (!confirmGuestData) throw new ApiError(400, 'يجب تأكيد مطابقة بيانات النزيل للوثيقة');
  const { businessDate } = await getSettings(client);
  if (stay.arrival_date > businessDate) throw new ApiError(409, `تاريخ الوصول ${stay.arrival_date} لم يحن — عدّل التاريخ لتسجيل دخول مبكر`);
  if (stay.departure_date <= businessDate) throw new ApiError(409, 'تاريخ المغادرة مضى — عدّل التواريخ أولاً');
  assertRoomReady(await rooms.getRoom(client, stay.room_id));
  if (stay.arrival_date < businessDate) {
    // وصول متأخر: الليالي التي لم يُقِمها لا تُحمَّل عليه، والإقامة تبدأ من اليوم المفتوح.
    await resizeSlot(client, stay, { from: businessDate });
    await client.query('DELETE FROM hotel_stay_nights WHERE stay_id = $1 AND night_date < $2', [stayId, businessDate]);
    await client.query('UPDATE hotel_stays SET arrival_date = $1 WHERE id = $2', [businessDate, stayId]);
  }
  await rooms.pinBusinessDate(client);
  await updateAppointment(client, stay.appointment_id, { status: 'arrived' });
  await client.query("UPDATE hotel_stays SET status='checked_in', checked_in_at=now(), status_date=$1 WHERE id=$2", [businessDate, stayId]);
  if (Number(deposit) > 0) {
    const { rows } = await client.query('SELECT id FROM hotel_folios WHERE stay_id = $1', [stayId]);
    await folio.payFolio(client, { folioId: rows[0].id, amount: deposit, payMethodLabel, cashierId, user });
  }
  if (Number(security) > 0) {
    await dep.recordLeaseSecurityDeposit(client, {
      refType: 'hotel_stay', refId: stayId, customerEntityId: stay.guest_entity_id, amount: round2(Number(security)), payMethodLabel, cashierId, createdBy: user.id,
      company: await folio.companyWithVat(client), note: `ضمان إقامة ${stay.booking_no} — غرفة ${stay.room_no}`, label: 'ضمان إقامة فندقية',
    });
  }
  return getStayDetail(client, stayId);
}

// ---------- المغادرة ----------
/** فاتورة ← تسوية العربون ← اقتطاع من الضمان (إن طُلب) ← السداد ← رد الزائد والضمان ← إغلاق حساب
 * النزيل ← إخلاء الغرفة "متسخة". حساب الشركة يبقى مفتوحاً لفاتورته (المجمّعة أو المنفردة). */
async function checkOut(client, { stayId, cashierId, payments, securityDeduction, transferToCredit, isFullTaxInvoice, confirmNoRoomCharge, user }) {
  const stay = await folio.getStayForPosting(client, stayId);
  if (stay.status !== 'checked_in') throw new ApiError(409, 'الإقامة ليست مسجَّلة الدخول');
  const { businessDate } = await getSettings(client);
  // ليالٍ أُقيمت فعلاً ولم يصلها التدقيق بعد (نزيل يغادر صباحاً قبل إقفال أمس): تُرحَّل الآن.
  const today = await rooms.calendarDate(client);
  const { rows: pending } = await client.query('SELECT * FROM hotel_stay_nights WHERE stay_id = $1 AND posted_at IS NULL AND night_date < $2 AND night_date < $3 ORDER BY night_date', [stayId, today, stay.departure_date]);
  for (const night of pending) await folio.postNight(client, { stay, night, chargeDate: night.night_date, createdBy: user.id });
  if (stay.rate_mode === 'nightly' && !confirmNoRoomCharge) {
    const { rows } = await client.query('SELECT 1 FROM hotel_stay_nights WHERE stay_id = $1 AND posted_at IS NOT NULL LIMIT 1', [stayId]);
    if (!rows[0]) throw new ApiError(409, 'لم تُحمَّل أي ليلة على هذه الإقامة — أكّد المغادرة دون إيجار أو حمّل رسم استخدام نهاري');
  }
  if (stay.recurring_contract_id) await longStay.endContract(client, { contractId: stay.recurring_contract_id, asOf: today });

  const { rows: folioRows } = await client.query('SELECT id FROM hotel_folios WHERE stay_id = $1', [stayId]);
  const folioId = folioRows[0].id;
  const invoice = await folio.issueInvoice(client, { folioIds: [folioId], cashierId, isFullTaxInvoice, user });
  if (Number(securityDeduction) > 0) {
    let left = round2(Number(securityDeduction));
    for (const inv of await folio.folioInvoices(client, folioId)) {
      const part = round2(Math.min(left, inv.remaining));
      if (!(part > folio.CENT)) continue;
      const s = await dep.settleLeaseSecurityDeposit(client, { refType: 'hotel_stay', refId: stayId, invoiceId: inv.id, invoiceTotal: part, createdBy: user.id, label: 'ضمان إقامة فندقية' });
      left = round2(left - (s?.settledTotal || 0));
    }
    if (left > folio.CENT) throw new ApiError(400, `المبلغ المقتطع من الضمان يتجاوز الضمان أو المستحق بمقدار ${left}`);
  }
  for (const p of payments || []) {
    if (Number(p.amount) > 0) await folio.payFolio(client, { folioId, amount: p.amount, receiptAccountCode: p.receiptAccountCode, payMethodLabel: p.payMethodLabel, cashierId, user, noAdvance: true });
  }
  if (await dep.getOpenDepositByRefAndKind(client, 'hotel_stay', stayId, 'lease_security')) {
    await dep.refundLeaseSecurityDeposit(client, { refType: 'hotel_stay', refId: stayId, cashierId, createdBy: user.id, reason: `مغادرة غرفة ${stay.room_no}`, label: 'ضمان إقامة فندقية' });
  }
  const closed = await folio.closeFolio(client, { folioId, transferToCredit, cashierId, user });

  await releaseSlot(client, stay, businessDate > today ? businessDate : today);
  // مغادرة مبكرة: الليالي المتبقية لم تُستهلَك فتُحذف، وتاريخ المغادرة الفعلي هو المرجع في التقارير.
  await client.query('DELETE FROM hotel_stay_nights WHERE stay_id = $1 AND posted_at IS NULL', [stayId]);
  await client.query("UPDATE hotel_stays SET status='checked_out', checked_out_at=now(), status_date=$1, departure_date=MAX(arrival_date, $1) WHERE id=$2", [businessDate > today ? businessDate : today, stayId]);
  await rooms.setDirty(client, stay.room_id, businessDate);
  return { invoice, folio: closed, stay: await getStayDetail(client, stayId) };
}

// ---------- الإلغاء وعدم الحضور ----------
/** نسبة ما يُحتجز من العربون. null = السياسة لم تُضبط بعد (لا افتراض). */
function forfeitPercentFor({ kind, settings, stay, now = new Date() }) {
  if (kind === 'no_show') return settings.no_show_forfeit_percent;
  if (settings.free_cancel_hours == null || settings.late_cancel_forfeit_percent == null) return null;
  const arrival = new Date(`${stay.arrival_date}T${settings.check_in_time || '00:00'}:00Z`);
  const hoursLeft = (arrival - now) / 3600000;
  return hoursLeft >= Number(settings.free_cancel_hours) ? 0 : settings.late_cancel_forfeit_percent;
}
async function endBeforeArrival(client, { stayId, kind, reason, cashierId, overrideForfeitPercent, user }) {
  const stay = await getStay(client, stayId);
  if (stay.status !== 'confirmed') throw new ApiError(409, 'الإجراء متاح لحجز مؤكد لم يصل نزيله فقط');
  if (!reason) throw new ApiError(400, 'السبب مطلوب');
  const settings = await getSettings(client);
  if (kind === 'no_show' && stay.arrival_date > settings.businessDate) throw new ApiError(409, 'لم يحن تاريخ الوصول بعد');
  let percent = forfeitPercentFor({ kind, settings, stay });
  if (overrideForfeitPercent != null && overrideForfeitPercent !== '') {
    await folio.requirePermissionFor(client, user, 'hotel_cancellation_override', 'تجاوز سياسة الإلغاء يحتاج صلاحية');
    percent = Number(overrideForfeitPercent);
    if (!(percent >= 0 && percent <= 100)) throw new ApiError(400, 'النسبة يجب أن تكون بين 0 و100');
  }
  await updateAppointment(client, stay.appointment_id, { status: 'cancelled' });
  await client.query('UPDATE hotel_stays SET status=$1, status_reason=$2, status_date=$3 WHERE id=$4', [kind === 'no_show' ? 'no_show' : 'cancelled', reason, settings.businessDate, stayId]);
  if (stay.recurring_contract_id) await longStay.endContract(client, { contractId: stay.recurring_contract_id, cancelAll: true });

  // حساب الإقامة، ومعه حساب الشركة إن كانت هذه آخر إقامة حيّة في الحجز.
  const { rows: folios } = await client.query(
    `SELECT id FROM hotel_folios WHERE status = 'open' AND (stay_id = $1 OR (booking_id = $2 AND payer_type = 'company'
       AND NOT EXISTS (SELECT 1 FROM hotel_stays WHERE booking_id = $2 AND status IN ('confirmed','checked_in','checked_out'))))`, [stayId, stay.booking_id]
  );
  let refunded = 0, forfeited = 0;
  for (const f of folios) {
    const deposit = await dep.getOpenAdvanceDeposit(client, folio.FOLIO_REF, f.id);
    if (deposit) {
      if (percent == null) throw new ApiError(409, 'سياسة الإلغاء/عدم الحضور غير مضبوطة في إعدادات الفندق وعلى الحجز عربون — اضبطها، أو حدّد النسبة بصلاحية التجاوز');
      const policy = Number(percent) === 0 ? 'full_refund' : Number(percent) === 100 ? 'forfeit' : 'partial_refund';
      const r = await dep.cancelAdvanceDeposit(client, { refType: folio.FOLIO_REF, refId: f.id, policy, forfeitPercent: Number(percent), cashierId, reason, createdBy: user.id });
      refunded = round2(refunded + r.refundTotal); forfeited = round2(forfeited + r.forfeitedNet);
    }
    await folio.closeFolio(client, { folioId: f.id, user });
  }
  return { stay: await getStay(client, stayId), forfeitPercent: percent, refunded, forfeitedNet: forfeited };
}

module.exports = { BOOKING_SOURCES, getStay, getStayDetail, listStays, quoteNights, overrideRates, createBooking, changeDates, moveRoom, checkIn, checkOut, forfeitPercentFor, endBeforeArrival, addDays };
