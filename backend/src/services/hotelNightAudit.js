// الفندق — التدقيق الليلي: يرحّل إيجار ليلة اليوم المفتوح لكل غرفة مشغولة، يحفظ لقطة اليوم، ويقفله.
const { ApiError } = require('../middleware/asyncHandler');
const { round2 } = require('./money');
const { addDays, getSettings, calendarDate, listRooms, setDirty } = require('./hotelRooms');
const folio = require('./hotelFolio');

const STAY_SELECT = `SELECT s.id, s.arrival_date, s.departure_date, s.status, s.rate_mode, r.room_no, g.name AS guest_name, b.booking_no
  FROM hotel_stays s JOIN hotel_rooms r ON r.id = s.room_id JOIN subledger_entities g ON g.id = s.guest_entity_id JOIN hotel_bookings b ON b.id = s.booking_id`;

/** ما يجب مراجعته قبل الإقفال. البندان الأولان يوقفان الإقفال حتى يُعالَجا أو يُقَر بهما صراحة. */
async function preview(client) {
  const settings = await getSettings(client);
  const date = settings.businessDate;
  const q = async (where) => (await client.query(`${STAY_SELECT} WHERE ${where} ORDER BY r.room_no`, [date])).rows;
  const openFolios = (await folio.listFolios(client, { status: 'open' })).filter((f) => Math.abs(f.balance) > folio.CENT || f.stay_status === 'checked_out')
    .map((f) => ({ id: f.id, folio_no: f.folio_no, payer_name: f.payer_name, payer_type: f.payer_type, room_no: f.room_no, balance: f.balance }));
  return {
    businessDate: date,
    pendingArrivals: await q("s.status = 'confirmed' AND s.arrival_date <= $1"),
    lateDepartures: await q("s.status = 'checked_in' AND s.departure_date <= $1"),
    toPost: await q("s.status = 'checked_in' AND s.rate_mode = 'nightly' AND s.arrival_date <= $1"),
    openFolios,
  };
}

async function run(client, { acknowledge, user }) {
  await folio.requirePermissionFor(client, user, 'hotel_night_audit', 'التدقيق الليلي يحتاج صلاحية');
  const review = await preview(client);
  const date = review.businessDate;
  if (date > await calendarDate(client)) throw new ApiError(409, `يوم ${date} لم يبدأ بعد`);
  if ((review.pendingArrivals.length || review.lateDepartures.length) && !acknowledge) {
    throw new ApiError(409, `قبل الإقفال: ${review.pendingArrivals.length} وصول لم يتم، و${review.lateDepartures.length} مغادرة متأخرة — عالجها أو أقرّ بها صراحة`);
  }

  for (const s of review.toPost) {
    const stay = await folio.getStayForPosting(client, s.id);
    let night = (await client.query('SELECT * FROM hotel_stay_nights WHERE stay_id = $1 AND night_date = $2', [s.id, date])).rows[0];
    if (!night) {
      // مغادرة متأخرة أُقرّ بها: الغرفة مشغولة الليلة فعلاً، فتُحمَّل بسعر آخر ليلة متفق عليه.
      const { rows: last } = await client.query('SELECT rate, list_rate, price_list_id FROM hotel_stay_nights WHERE stay_id = $1 ORDER BY night_date DESC LIMIT 1', [s.id]);
      if (!last[0]) throw new ApiError(409, `لا يوجد سعر ليلة لإقامة الغرفة ${s.room_no} — مدّدها أولاً`);
      night = (await client.query('INSERT INTO hotel_stay_nights (stay_id, night_date, rate, list_rate, price_list_id) VALUES ($1,$2,$3,$4,$5) RETURNING *', [s.id, date, last[0].rate, last[0].list_rate, last[0].price_list_id])).rows[0];
    }
    if (!night.posted_at) await folio.postNight(client, { stay, night, chargeDate: date, createdBy: user.id });
  }

  const rooms = await listRooms(client);
  const occupied = rooms.filter((r) => r.op_status === 'occupied');
  for (const r of occupied) await setDirty(client, r.id, addDays(date, 1));
  const report = await dayReport(client, date, review);
  await client.query(
    `INSERT INTO hotel_night_audits (business_date, rooms_total, rooms_out_of_service, rooms_occupied, rooms_sold, room_revenue_net, report, closed_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [date, rooms.length, rooms.filter((r) => r.op_status === 'out_of_service').length, occupied.length, report.roomsSold, report.roomRevenueNet, JSON.stringify(report), user.id]
  );
  await client.query('UPDATE hotel_settings SET business_date = $1 WHERE id = 1', [addDays(date, 1)]);
  return { closedDate: date, nextBusinessDate: addDays(date, 1), report };
}

async function dayReport(client, date, review) {
  const { rows: revenue } = await client.query(
    `SELECT kind, COUNT(*) AS count, SUM(net_amount) AS net, SUM(vat_amount) AS vat, SUM(total_amount) AS total FROM hotel_folio_charges WHERE charge_date = $1 AND voided_at IS NULL GROUP BY kind ORDER BY kind`, [date]
  );
  // الخصم يُطرح من إيراد نوع البند المخصوم منه، فيبقى إيراد الغرف (وADR) صافياً من خصومه.
  const { rows: room } = await client.query(
    `SELECT COUNT(DISTINCT CASE WHEN c.kind = 'room' THEN c.stay_id END) AS sold, COALESCE(SUM(c.net_amount),0) AS net FROM hotel_folio_charges c LEFT JOIN hotel_folio_charges p ON p.id = c.discount_of_charge_id
     WHERE c.charge_date = $1 AND c.voided_at IS NULL AND (c.kind = 'room' OR p.kind = 'room')`, [date]
  );
  const { rows: moves } = await client.query(`${STAY_SELECT} WHERE s.status_date = $1 ORDER BY r.room_no`, [date]);
  return {
    date, roomsSold: Number(room[0].sold), roomRevenueNet: round2(room[0].net),
    revenue: revenue.map((r) => ({ ...r, net: round2(r.net), vat: round2(r.vat), total: round2(r.total) })),
    movements: moves, pendingArrivals: review.pendingArrivals, lateDepartures: review.lateDepartures, openFolios: review.openFolios,
  };
}

async function listAudits(client) {
  const { rows } = await client.query('SELECT a.*, u.full_name AS closed_by_name FROM hotel_night_audits a LEFT JOIN users u ON u.id = a.closed_by ORDER BY a.business_date DESC LIMIT 400');
  return rows;
}

module.exports = { preview, run, listAudits };
