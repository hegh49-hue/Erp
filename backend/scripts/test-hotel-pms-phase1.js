// إثبات شامل لوحدة الفنادق والشقق المفروشة، المرحلة 1: التسعير، منع تعارض الحجز، الدخول، التدقيق
// الليلي، حساب النزيل وتقسيمه مع شركة، تحميل الكاشير على الغرفة، العربون، الفاتورة، الإلغاء وعدم
// الحضور، الإشعار الدائن، العقد الشهري، الصيانة، الصلاحيات والخصوصية، التقارير، وتطابق كل رصيد مع
// ميزان المراجعة. يستدعي نقاط HTTP الفعلية على قاعدة SQLite مؤقتة.
const path = require('path');
const os = require('os');
const fs = require('fs');
const assert = require('assert');

const tmpDbPath = path.join(os.tmpdir(), `erp-test-hotel1-${Date.now()}-${process.pid}.db`);
process.env.SQLITE_PATH = tmpDbPath;
process.env.PORT = '0';
process.env.HOST = '127.0.0.1';
require('dotenv').config();

function closeTo(actual, expected, msg) {
  assert.ok(actual != null && Math.abs(Number(actual) - expected) < 0.011, `${msg} (actual: ${actual}, expected: ${expected})`);
}
function cleanupDbFiles() {
  for (const suffix of ['', '-shm', '-wal']) { try { fs.unlinkSync(tmpDbPath + suffix); } catch { /* ignore */ } }
}
const day = (base, n) => { const d = new Date(`${base}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

async function run() {
  require('./migrate').runMigrations();
  await require('./seed').runSeed();
  const { server, ready } = require('../src/server');
  const { port } = await ready;
  const base = `http://127.0.0.1:${port}/api`;
  const { db } = require('../src/db/pool');
  const { computeBusinessDate } = require('../src/services/businessDay');

  const json = (method, pathname, body, token) => fetch(`${base}${pathname}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  }).then(async (r) => {
    const text = await r.text();
    let data; try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    return { status: r.status, data };
  });

  try {
    const { DEFAULT_USERNAME, DEFAULT_PASSWORD } = require('../src/config/defaultAdmin');
    const login = await json('POST', '/auth/login', { username: DEFAULT_USERNAME, password: DEFAULT_PASSWORD });
    const token = login.data.token;
    const ok = async (method, p, body, tk = token) => {
      const r = await json(method, p, body, tk);
      assert.ok(r.status >= 200 && r.status < 300, `${method} ${p} -> ${r.status} ${JSON.stringify(r.data)}`);
      return r.data;
    };
    const fails = async (status, method, p, body, tk = token) => {
      const r = await json(method, p, body, tk);
      assert.strictEqual(r.status, status, `${method} ${p}: متوقع ${status} وجاء ${r.status} ${JSON.stringify(r.data)}`);
      return r.data.error;
    };
    const glBalance = (code) => db.prepare('SELECT COALESCE(SUM(jl.debit),0) - COALESCE(SUM(jl.credit),0) AS b FROM journal_lines jl JOIN accounts a ON a.id = jl.account_id WHERE a.code = ?').get(code).b;
    const lastEntry = (sourceType) => {
      const e = db.prepare('SELECT * FROM journal_entries WHERE source_type = ? ORDER BY rowid DESC LIMIT 1').get(sourceType);
      assert.ok(e, `لا يوجد قيد من نوع ${sourceType}`);
      const lines = db.prepare('SELECT a.code, jl.debit, jl.credit FROM journal_lines jl JOIN accounts a ON a.id = jl.account_id WHERE jl.entry_id = ?').all(e.id);
      return Object.fromEntries(lines.map((l) => [l.code, Math.round((l.debit - l.credit) * 100) / 100]));
    };
    /** كل قيد متوازن بذاته، وكل مطابقة صفرية الفرق. يُستدعى بعد كل مرحلة. */
    const assertBooksTie = async (stage) => {
      const bad = db.prepare('SELECT entry_id FROM journal_lines GROUP BY entry_id HAVING ABS(SUM(debit) - SUM(credit)) > 0.005').all();
      assert.strictEqual(bad.length, 0, `${stage}: قيود غير متوازنة`);
      const rec = await ok('GET', '/reports/hotel/reconciliation');
      for (const r of rec.rows) closeTo(r.difference, 0, `${stage}: ${r.label}`);
    };

    const settingsCompany = await ok('PUT', '/settings/company', { vatNumber: '300000000000003', name: 'فندق الاختبار', businessType: 'hotel' });
    assert.strictEqual(settingsCompany.business_type, 'hotel', 'قالب النشاط يجب أن يُقبل ويُحفَظ');
    const mkUser = async (username, role, cashierName) => {
      const u = await ok('POST', '/users', { username, password: 'Test@12345', fullName: username, role, ...(cashierName ? { cashierName } : {}) });
      const l = await ok('POST', '/auth/login', { username, password: 'Test@12345' });
      return { id: u.user.id, cashierId: u.user.cashier_entity_id, token: l.token, login: async () => (await ok('POST', '/auth/login', { username, password: 'Test@12345' })).token };
    };
    const desk = await mkUser('hoteldesk', 'cashier', 'صندوق الاستقبال');
    const cashierId = desk.cashierId;

    const today = computeBusinessDate(new Date(), 6);
    const D = day(today, -5);

    // ================================================================================
    // PART A: الإعداد — لا معاملة ضريبية ولا رسم ولا سياسة إلغاء مفترضة.
    // ================================================================================
    let settings = await ok('GET', '/hotel/settings');
    assert.strictEqual(settings.free_cancel_hours, null); assert.strictEqual(settings.no_show_forfeit_percent, null);
    await ok('PUT', '/hotel/settings', { businessDate: D, checkInTime: '15:00', checkOutTime: '12:00' });
    await fails(400, 'POST', '/hotel/room-types', { name: 'بلا ضريبة', capacity: 2, baseRate: 100 });
    const dbl = await ok('POST', '/hotel/room-types', { name: 'مزدوجة', capacity: 2, baseRate: 230, taxTreatment: 'taxable', amenities: 'واي فاي' });
    const apt = await ok('POST', '/hotel/room-types', { name: 'شقة', capacity: 4, baseRate: 345, monthlyRate: 4600, taxTreatment: 'taxable' });
    const room = {};
    for (const [no, floor, type] of [['101', '1', dbl], ['102', '1', dbl], ['103', '1', dbl], ['201', '2', apt], ['202', '2', apt]]) room[no] = await ok('POST', '/hotel/rooms', { roomNo: no, floor, roomTypeId: type.id });
    await fails(409, 'POST', '/hotel/rooms', { roomNo: '101', roomTypeId: dbl.id });
    const laundry = await ok('POST', '/hotel/charge-items', { name: 'مغسلة', kind: 'service', price: 46, taxTreatment: 'taxable' });
    const damage = await ok('POST', '/hotel/charge-items', { name: 'تلفيات', kind: 'service', price: 0, taxTreatment: 'out_of_scope' });
    const breakfast = await ok('POST', '/hotel/charge-items', { name: 'فطور', kind: 'addon', price: 23, taxTreatment: 'taxable' });
    await fails(400, 'POST', '/hotel/charge-items', { name: 'رسم بلدية', kind: 'fee', calcMode: 'percent_of_room', taxTreatment: 'out_of_scope' });

    // ================================================================================
    // PART B: التسعير — عادي، عطلة أسبوع، موسم أعلى أولوية، وسعر شركة متفق عليه.
    // ================================================================================
    const weekendDow = new Date(`${day(D, 1)}T00:00:00Z`).getUTCDay();
    await fails(400, 'POST', '/hotel/rate-lists', { name: 'عطلة', type: 'weekend' });
    await ok('POST', '/hotel/rate-lists', { name: 'عطلة الأسبوع', type: 'weekend', weekdays: [weekendDow], priority: 1, prices: [{ roomTypeId: dbl.id, price: 300 }] });
    await ok('POST', '/hotel/rate-lists', { name: 'موسم', type: 'season', validFrom: day(today, 20), validTo: day(today, 22), priority: 5, prices: [{ roomTypeId: dbl.id, price: 500 }] });
    const corpList = await ok('POST', '/hotel/rate-lists', { name: 'اتفاقية شركة', type: 'corporate', prices: [{ roomTypeId: dbl.id, price: 184 }] });
    const co = await ok('POST', '/customers', { name: 'شركة السفر', vatNumber: '310000000000003', address: { city: 'الرياض', district: 'العليا', street: 'التحلية' } });
    await ok('POST', '/hotel/companies', { customerId: co.id, ratePriceListId: corpList.id, creditLimit: 100, paymentTerms: 'net30' });
    const quote = await ok('GET', `/hotel/quote?roomTypeId=${dbl.id}&arrivalDate=${D}&departureDate=${day(D, 3)}`);
    assert.deepStrictEqual(quote.map((n) => n.price), [230, 300, 230], 'سعر عادي ثم عطلة ثم عادي');
    const seasonQuote = await ok('GET', `/hotel/quote?roomTypeId=${dbl.id}&arrivalDate=${day(today, 22)}&departureDate=${day(today, 24)}`);
    assert.strictEqual(seasonQuote[0].price, 500, 'آخر ليلة في الموسم بسعر الموسم'); assert.notStrictEqual(seasonQuote[1].price, 500, 'ما بعد الموسم ليس بسعره');
    assert.strictEqual((await ok('GET', `/hotel/quote?roomTypeId=${dbl.id}&companyEntityId=${co.id}&arrivalDate=${day(D, 1)}&departureDate=${day(D, 2)}`))[0].price, 184, 'سعر الشركة يتقدّم على العطلة');
    console.log('PART A/B (الإعداد بلا افتراضات ضريبية، والتسعير بالأولوية): نجح.');

    // ================================================================================
    // PART C: النزلاء — خصوصية الهوية، وعدم مسحها بحفظ من لا يراها، والحظر.
    // ================================================================================
    const g1 = await ok('POST', '/hotel/guests', { name: 'سالم', phone: '0500000001', idType: 'national_id', idNumber: '1000000001', nationality: 'سعودي', birthDate: '1990-01-01' }, desk.token);
    assert.strictEqual(g1.id_number, null, 'رقم الهوية لا يعود لمن لا يملك الصلاحية حتى عند الإنشاء');
    const seen = await ok('GET', `/hotel/guests/${g1.id}`, undefined, desk.token);
    assert.ok(seen.identityHidden && seen.hasIdentity && seen.id_number === null && seen.birth_date === null);
    await ok('PUT', `/hotel/guests/${g1.id}`, { name: 'سالم أحمد', idNumber: seen.id_number, birthDate: seen.birth_date }, desk.token);
    assert.strictEqual((await ok('GET', `/hotel/guests/${g1.id}`)).id_number, '1000000001', 'حفظ مستخدم بلا صلاحية يجب ألا يمسح رقم الهوية');
    assert.strictEqual((await ok('GET', '/hotel/guests?query=1000000001', undefined, desk.token)).length, 0, 'البحث برقم الهوية مقصور على الصلاحية');
    assert.ok(!JSON.stringify(await ok('GET', '/customers', undefined, desk.token)).includes('1000000001'), 'مسار العملاء العام لا يسرّب رقم الهوية');
    await ok('POST', `/hotel/guests/${g1.id}/attachments`, { fileName: 'id.png', fileDataBase64: 'data:image/png;base64,AAAA' });
    const att = (await ok('GET', `/hotel/guests/${g1.id}`)).attachments[0];
    await fails(403, 'GET', `/hotel/guests/${g1.id}/attachments/${att.id}`, undefined, desk.token);
    assert.ok((await ok('GET', `/hotel/guests/${g1.id}/attachments/${att.id}`)).file_data.startsWith('data:'));
    const mkGuest = (n) => ok('POST', '/hotel/guests', { name: `نزيل ${n}`, idType: 'passport', idNumber: `P${n}` });
    const [g2, g3, g4, g5, g6] = [await mkGuest(2), await mkGuest(3), await mkGuest(4), await mkGuest(5), await mkGuest(6)];
    await ok('POST', `/hotel/guests/${g6.id}/blacklist`, { blacklisted: true, reason: 'إتلاف متعمَّد' });
    const oneRoom = (roomId, from, to, extra = {}) => ({ roomId, arrivalDate: from, departureDate: to, ...extra });
    assert.match(await fails(409, 'POST', '/hotel/bookings', { guestEntityId: g6.id, source: 'phone', rooms: [oneRoom(room[103].id, D, day(D, 1))] }), /إتلاف/);
    console.log('PART C (خصوصية الهوية والحظر): نجح.');

    // ================================================================================
    // PART D: منع تعارض الحجز — تداخل، تلاصق مسموح، مجموعة ذرّية، تعديل ونقل، وإيقاف غرفة.
    // ================================================================================
    const b1 = await ok('POST', '/hotel/bookings', {
      guestEntityId: g1.id, source: 'direct', rooms: [oneRoom(room[101].id, D, day(D, 3), { guestsCount: 2, addons: [{ chargeItemId: breakfast.id, qty: 2 }] })],
      deposit: { amount: 115, cashierId, payMethodLabel: 'نقدي' },
    }, desk.token);
    const s1 = b1.stays[0].id;
    assert.deepStrictEqual(lastEntry('deposit_advance'), { 1000: 115, 2100: -15, 2200: -100 }, 'العربون التزام + ضريبة بفاتورة دفعة مقدمة');
    for (const [a, z] of [[D, day(D, 3)], [day(D, 2), day(D, 5)], [day(D, 1), day(D, 2)], [D, day(D, 1)]]) {
      await fails(409, 'POST', '/hotel/bookings', { guestEntityId: g2.id, source: 'phone', rooms: [oneRoom(room[101].id, a, z)] });
    }
    const adjacent = await ok('POST', '/hotel/bookings', { guestEntityId: g2.id, source: 'phone', rooms: [oneRoom(room[101].id, day(D, 3), day(D, 5))] });
    const before = db.prepare('SELECT COUNT(*) AS n FROM hotel_stays').get().n;
    await fails(409, 'POST', '/hotel/bookings', { guestEntityId: g3.id, source: 'agency', groupName: 'وفد', rooms: [oneRoom(room[102].id, day(D, 1), day(D, 2)), oneRoom(room[101].id, day(D, 1), day(D, 2))] });
    assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM hotel_stays').get().n, before, 'تعارض غرفة واحدة يُلغي حجز المجموعة كله');
    const race = await Promise.all([1, 2, 3].map(() => json('POST', '/hotel/bookings', { guestEntityId: g3.id, source: 'website', rooms: [oneRoom(room[103].id, day(today, 40), day(today, 42))] }, token)));
    assert.deepStrictEqual(race.map((r) => r.status).sort(), [201, 409, 409], 'ثلاثة طلبات متزامنة: واحد فقط ينجح');
    await fails(409, 'POST', `/hotel/stays/${s1}/dates`, { departureDate: day(D, 4) });
    await fails(409, 'POST', `/hotel/stays/${adjacent.stays[0].id}/dates`, { arrivalDate: day(D, 2) });
    await fails(400, 'POST', '/hotel/bookings', { guestEntityId: g3.id, source: 'phone', rooms: [oneRoom(room[102].id, D, day(D, 1), { guestsCount: 5 })] });
    await ok('POST', `/hotel/rooms/${room[102].id}/block`, { from: day(today, 10), to: day(today, 12), reason: 'تجديد' });
    await fails(409, 'POST', '/hotel/bookings', { guestEntityId: g3.id, source: 'phone', rooms: [oneRoom(room[102].id, day(today, 11), day(today, 13))] });
    await fails(409, 'POST', `/hotel/rooms/${room[101].id}/block`, { from: D, to: day(D, 1), reason: 'تجديد' });
    await fails(409, 'DELETE', `/appointments/${db.prepare('SELECT appointment_id AS a FROM hotel_stays WHERE id = ?').get(s1).a}`);
    const grid = await ok('GET', `/hotel/availability?from=${D}&days=7`);
    assert.strictEqual(grid.dates.length, 7); assert.strictEqual(grid.slots.filter((s) => s.room_id === room[101].id).length, 2);
    // قناة خارجية مستقبلية: الحجز نفسه لا يُستورَد مرتين.
    const channel = { guestEntityId: g3.id, externalChannel: 'ota', externalRef: 'X1', rooms: [oneRoom(room[103].id, day(today, 50), day(today, 51))] };
    await ok('POST', '/hotel/bookings', channel);
    await fails(409, 'POST', '/hotel/bookings', { ...channel, rooms: [oneRoom(room[103].id, day(today, 60), day(today, 61))] });
    console.log('PART D (منع تعارض الحجز بكل صوره): نجح.');

    // ================================================================================
    // PART E: الدخول، ثم الصيانة تُخرج الغرفة من الإتاحة حتى إنجازها.
    // ================================================================================
    await fails(400, 'POST', `/hotel/stays/${s1}/check-in`, {}, desk.token);
    await fails(409, 'POST', `/hotel/stays/${adjacent.stays[0].id}/check-in`, { confirmGuestData: true });
    await fails(403, 'POST', `/hotel/stays/${s1}/check-in`, { confirmGuestData: true, deposit: 10, cashierId: 'someone-else' }, desk.token);
    await ok('POST', `/hotel/stays/${s1}/check-in`, { confirmGuestData: true, security: 200, cashierId }, desk.token);
    assert.deepStrictEqual(lastEntry('deposit_lease_security'), { 1000: 200, 2300: -200 }, 'الضمان تأمين مسترد بلا ضريبة');
    await fails(409, 'PUT', '/hotel/settings', { businessDate: day(D, 1) });
    const wo = await ok('POST', `/hotel/rooms/${room[102].id}/maintenance`, { note: 'تسريب ماء' }, desk.token);
    assert.strictEqual((await ok('GET', `/hotel/rooms/${room[102].id}`)).op_status, 'out_of_service');
    await fails(409, 'POST', '/hotel/bookings', { guestEntityId: g3.id, source: 'phone', rooms: [oneRoom(room[102].id, day(today, 30), day(today, 31))] });
    assert.ok(!(await ok('GET', `/hotel/rooms/available?from=${day(today, 30)}&to=${day(today, 31)}`)).some((r) => r.room_no === '102'));
    await ok('POST', `/work-orders/${wo.id}/complete`, { producedQty: 1 });
    assert.strictEqual((await ok('GET', `/hotel/rooms/${room[102].id}`)).op_status, 'available', 'إنجاز أمر العمل من شاشته العامة يعيد الغرفة للإتاحة');
    console.log('PART E (الدخول والضمان والصيانة): نجح.');

    // ================================================================================
    // PART F: حجز شركة تدفع الإقامة والنزيل يدفع الإضافات + رسم إيواء قابل للإعداد.
    // ================================================================================
    const liability = await ok('POST', '/accounts', { code: '2190', name: 'رسوم إيواء مستحقة لجهات', type: 'liability' });
    const fee = await ok('POST', '/hotel/charge-items', { name: 'رسم إيواء (اختبار)', kind: 'fee', calcMode: 'percent_of_room', rate: 2.5, taxTreatment: 'out_of_scope', accountId: liability.id });
    const b2 = await ok('POST', '/hotel/bookings', { guestEntityId: g2.id, companyEntityId: co.id, companyCovers: 'room', source: 'company', rooms: [oneRoom(room[102].id, D, day(D, 3))] });
    const s2 = b2.stays[0].id;
    await ok('POST', `/hotel/stays/${s2}/check-in`, { confirmGuestData: true });
    await ok('POST', `/hotel/stays/${s2}/charges`, { chargeItemId: laundry.id, qty: 1 }, desk.token);
    await fails(403, 'POST', `/hotel/stays/${s2}/charges`, { chargeItemId: laundry.id, unitPrice: 1, reason: 'x' }, desk.token);

    // ================================================================================
    // PART G: التدقيق الليلي يرحّل ليلة كل غرفة مشغولة مرة واحدة ويقفل اليوم.
    // ================================================================================
    await fails(403, 'POST', '/hotel/night-audit', {}, desk.token);
    assert.strictEqual((await ok('GET', '/hotel/night-audit')).preview.toPost.length, 2);
    const a1 = await ok('POST', '/hotel/night-audit', {});
    assert.strictEqual(a1.closedDate, D); assert.strictEqual(a1.nextBusinessDate, day(D, 1)); assert.strictEqual(a1.report.roomsSold, 2);
    closeTo(a1.report.roomRevenueNet, 200 + 160, 'إيراد الليلة الأولى صافٍ: 230/1.15 + 184/1.15');
    const detail1 = await ok('GET', `/hotel/stays/${s1}`);
    const night1 = detail1.folios[0].charges;
    assert.deepStrictEqual(night1.map((c) => [c.kind, Number(c.total_amount)]).sort(), [['addon', 46], ['fee', 5], ['room', 230]], 'إيجار + فطورين + رسم 2.5% من الصافي');
    const roomEntry = db.prepare('SELECT a.code, jl.debit, jl.credit, je.entry_date FROM journal_lines jl JOIN accounts a ON a.id = jl.account_id JOIN journal_entries je ON je.id = jl.entry_id WHERE je.id = ?').all(night1.find((c) => c.kind === 'room').journal_entry_id);
    assert.deepStrictEqual(roomEntry.map((l) => [l.code, l.debit, l.credit, l.entry_date]), [['1130', 200, 0, D], ['4300', 0, 200, D]], 'قيد الليلة بتاريخ اليوم الفندقي');
    const detail2 = await ok('GET', `/hotel/stays/${s2}`);
    const [guestFolio, companyFolio] = [detail2.folios.find((f) => f.payer_type === 'guest'), detail2.folios.find((f) => f.payer_type === 'company')];
    assert.deepStrictEqual(guestFolio.charges.map((c) => c.kind), ['service'], 'النزيل: الإضافات فقط');
    assert.deepStrictEqual(companyFolio.charges.map((c) => c.kind).sort(), ['fee', 'room'], 'الشركة: الإقامة ورسومها');
    await assertBooksTie('بعد أول تدقيق');
    // اليوم المُقفل: لا يُعدَّل إلا بصلاحية وسبب.
    await fails(403, 'POST', `/hotel/stays/${s1}/charges`, { chargeItemId: laundry.id, date: D, reason: 'نُسي' }, desk.token);
    await fails(400, 'POST', `/hotel/stays/${s1}/charges`, { chargeItemId: laundry.id, date: D });
    const late = await ok('POST', `/hotel/stays/${s1}/charges`, { chargeItemId: laundry.id, date: D, reason: 'نُسي' });
    await ok('POST', `/hotel/charges/${late.id}/void`, { reason: 'أُدخل خطأً' });
    await assertBooksTie('بعد إلغاء بند');
    // خصم بصلاحية وسبب، لا يتجاوز بنده، ويُطرح من إيراد الغرف.
    const roomCharge = night1.find((c) => c.kind === 'room');
    await fails(403, 'POST', `/hotel/charges/${roomCharge.id}/discount`, { amount: 23, reason: 'مجاملة' }, desk.token);
    await fails(400, 'POST', `/hotel/charges/${roomCharge.id}/discount`, { amount: 231, reason: 'مجاملة' });
    await ok('POST', `/hotel/charges/${roomCharge.id}/discount`, { amount: 23, reason: 'مجاملة' });
    // وصول لم يتم يوقف الإقفال حتى يُعالَج أو يُقَر به.
    const b3 = await ok('POST', '/hotel/bookings', { guestEntityId: g3.id, source: 'phone', rooms: [oneRoom(room[103].id, day(D, 1), day(D, 3))], deposit: { amount: 230, cashierId } });
    const s3 = b3.stays[0].id;
    await fails(409, 'POST', '/hotel/night-audit', {});
    console.log('PART F/G (تقسيم الحساب والتدقيق الليلي وإقفال اليوم): نجح.');

    // ================================================================================
    // PART H: عدم الحضور والإلغاء — لا سياسة مفترضة، وقيود متوازنة برد واحتجاز صحيحين.
    // ================================================================================
    assert.match(await fails(409, 'POST', `/hotel/stays/${s3}/no-show`, { reason: 'لم يصل', cashierId }), /غير مضبوطة/);
    assert.strictEqual((await ok('GET', `/hotel/stays/${s3}`)).status, 'confirmed', 'الرفض لا يغيّر شيئاً');
    await ok('PUT', '/hotel/settings', { freeCancelHours: 48, lateCancelForfeitPercent: 50, noShowForfeitPercent: 100 });
    const noShow = await ok('POST', `/hotel/stays/${s3}/no-show`, { reason: 'لم يصل', cashierId });
    closeTo(noShow.refunded, 0, 'عدم الحضور 100%'); closeTo(noShow.forfeitedNet, 200, 'المحتجز صافٍ');
    assert.deepStrictEqual(lastEntry('deposit_cancel'), { 2200: 200, 4900: -200 }, 'احتجاز كامل: إيراد آخر، والضريبة تبقى مستحقة');
    const lateCancel = await ok('POST', '/hotel/bookings', { guestEntityId: g3.id, source: 'phone', rooms: [oneRoom(room[103].id, day(D, 1), day(D, 3))], deposit: { amount: 230, cashierId } });
    await fails(403, 'POST', `/hotel/stays/${lateCancel.stays[0].id}/cancel`, { reason: 'ظرف', cashierId, overrideForfeitPercent: 0 }, desk.token);
    const c1 = await ok('POST', `/hotel/stays/${lateCancel.stays[0].id}/cancel`, { reason: 'ظرف', cashierId }, desk.token);
    closeTo(c1.refunded, 115, 'إلغاء متأخر: رد 50%');
    assert.deepStrictEqual(lastEntry('deposit_cancel'), { 1000: -115, 2100: 15, 2200: 200, 4900: -100 }, 'رد نصف واحتجاز نصف');
    const free = await ok('POST', '/hotel/bookings', { guestEntityId: g3.id, source: 'phone', rooms: [oneRoom(room[103].id, day(today, 5), day(today, 6))], deposit: { amount: 230, cashierId } });
    closeTo((await ok('POST', `/hotel/stays/${free.stays[0].id}/cancel`, { reason: 'ظرف', cashierId })).refunded, 230, 'ضمن المدة المجانية: رد كامل');
    await ok('POST', '/hotel/bookings', { guestEntityId: g4.id, source: 'phone', rooms: [oneRoom(room[103].id, day(today, 5), day(today, 6))] });
    await assertBooksTie('بعد الإلغاءات');
    console.log('PART H (الإلغاء وعدم الحضور بقيود متوازنة، والغرفة تعود متاحة): نجح.');

    // ================================================================================
    // PART I: تحميل الكاشير على الغرفة، ونقل الغرفة، ثم إقفال ليلتين.
    // ================================================================================
    const coffee = await ok('POST', '/inventory/items', { name: 'قهوة', sku: 'COF1', price: 11.5, taxable: true, isSellable: true, isStockTracked: false, nature: 'service' });
    const roomSale = await ok('POST', '/pos/checkout', { cashierId, payMethod: 'room_charge', hotelStayId: s1, items: [{ itemId: coffee.id, qty: 2 }] }, desk.token);
    closeTo(roomSale.total, 23, 'فاتورة كاشير عادية'); assert.strictEqual(roomSale.hotelRoomNo, '101');
    assert.deepStrictEqual(lastEntry('pos_sale'), { 1100: 23, 2100: -3, 4000: -20 }, 'التحميل على الغرفة بيع آجل على النزيل');
    await fails(409, 'POST', '/pos/checkout', { cashierId, payMethod: 'room_charge', hotelStayId: s3, items: [{ itemId: coffee.id, qty: 1 }] });
    const cashSale = await ok('POST', '/pos/checkout', { cashierId, payMethod: 'نقدي', items: [{ itemId: coffee.id, qty: 1 }] }, desk.token);
    assert.strictEqual(cashSale.hotelRoomNo, undefined, 'البيع النقدي بلا أي أثر فندقي');

    await fails(400, 'POST', `/hotel/stays/${s1}/move`, { toRoomId: room[103].id });
    const moved = await ok('POST', `/hotel/stays/${s1}/move`, { toRoomId: room[103].id, reason: 'تبديل' });
    assert.strictEqual(moved.room_no, '103'); assert.strictEqual(moved.moves.length, 1);
    assert.strictEqual((await ok('GET', `/hotel/rooms/${room[101].id}`)).hk_status, 'dirty');
    await ok('POST', '/hotel/bookings', { guestEntityId: g4.id, source: 'phone', rooms: [oneRoom(room[101].id, day(D, 1), day(D, 2))] }).then((b) => ok('POST', `/hotel/stays/${b.stays[0].id}/cancel`, { reason: 'اختبار' }));
    await fails(409, 'POST', '/hotel/bookings', { guestEntityId: g4.id, source: 'phone', rooms: [oneRoom(room[103].id, day(D, 1), day(D, 2))] });

    const a2 = await ok('POST', '/hotel/night-audit', {});
    assert.strictEqual(a2.closedDate, day(D, 1));
    await ok('POST', '/hotel/night-audit', {});
    const stay1 = await ok('GET', `/hotel/stays/${s1}`);
    assert.strictEqual(stay1.nights.filter((n) => n.posted_at).length, 3); assert.strictEqual(stay1.folios[0].charges.filter((c) => c.kind === 'room').length, 3, 'كل ليلة مرة واحدة');
    // 230+300+230 غرفة − 23 خصم + 3×46 فطور + رسم (5 + 6.52 + 5) + 23 قهوة − 115 عربون
    const expected1 = 760 - 23 + 138 + 16.52 + 23 - 115;
    closeTo(stay1.folios[0].balance, expected1, 'رصيد حساب النزيل');
    console.log('PART I (تحميل الكاشير، نقل الغرفة، ترحيل الليالي): نجح.');

    // ================================================================================
    // PART J: المغادرة — لا إغلاق برصيد، فاتورة، تسوية عربون، اقتطاع ضمان، تحويل لآجل بصلاحية.
    // ================================================================================
    await ok('POST', `/hotel/stays/${s1}/charges`, { chargeItemId: damage.id, unitPrice: 50, kind: 'damage', description: 'كسر مصباح' }, desk.token);
    assert.match(await fails(409, 'POST', `/hotel/stays/${s1}/check-out`, { cashierId }, desk.token), /رصيد الحساب/);
    assert.strictEqual((await ok('GET', `/hotel/stays/${s1}`)).status, 'checked_in', 'فشل المغادرة يتراجع بالكامل (لا فاتورة معلّقة)');
    await fails(403, 'POST', `/hotel/stays/${s1}/check-out`, { cashierId, transferToCredit: true }, desk.token);
    const due = Math.round((expected1 + 50 - 50) * 100) / 100;
    const out1 = await ok('POST', `/hotel/stays/${s1}/check-out`, { cashierId, securityDeduction: 50, payments: [{ amount: due, receiptAccountCode: '1000', payMethodLabel: 'شبكة' }] }, desk.token);
    assert.strictEqual(out1.folio.status, 'closed'); closeTo(out1.stay.folios[0].balance, 0, 'أُغلق برصيد صفر'); closeTo(out1.stay.securityHeld, 0, 'رُد باقي الضمان');
    closeTo(out1.invoice.depositSettled, 115, 'سُوّي العربون على الفاتورة'); assert.strictEqual(out1.invoice.is_full_tax_invoice, 0, 'النزيل: فاتورة مبسطة');
    closeTo(out1.invoice.total, 760 - 23 + 138 + 16.52 + 50, 'الفاتورة لا تُعيد فوترة بند الكاشير');
    closeTo(out1.invoice.subtotal + out1.invoice.vat, out1.invoice.total, 'الصافي + الضريبة = الإجمالي');
    const lines = db.prepare('SELECT SUM(qty * unit_price) AS t FROM pos_invoice_lines WHERE invoice_id = ?').get(out1.invoice.id).t;
    closeTo(lines, out1.invoice.total, 'سطور الفاتورة العامة تساوي إجماليها');
    assert.strictEqual((await ok('GET', `/hotel/rooms/${room[103].id}`)).hk_status, 'dirty'); assert.strictEqual((await ok('GET', `/hotel/rooms/${room[103].id}`)).op_status, 'available');
    closeTo((await ok('GET', `/customers/${g1.id}`)).balance, 0, 'رصيد النزيل في الأستاذ صفر');
    assert.ok(!JSON.stringify(await ok('GET', `/hotel/invoices/${out1.invoice.id}/print`)).includes('1000000001'), 'لا رقم هوية في بيانات الطباعة');
    await assertBooksTie('بعد مغادرة النزيل');

    const out2 = await ok('POST', `/hotel/stays/${s2}/check-out`, { cashierId, payments: [{ amount: 46, receiptAccountCode: '1010' }] });
    assert.strictEqual(out2.folio.status, 'closed', 'النزيل يغادر بعد سداد إضافاته، وحساب الشركة منفصل');
    assert.strictEqual(out2.stay.folios.find((f) => f.payer_type === 'company').status, 'open');
    await assertBooksTie('وحساب الشركة غير مفوتر');
    console.log('PART J (المغادرة والتسوية): نجح.');

    // ================================================================================
    // PART K: الشركة — فاتورة مجمّعة كاملة، حد ائتماني، كشف وأعمار ديون، إشعار دائن.
    // ================================================================================
    const accountant = await mkUser('hotelacc', 'accountant');
    await ok('PUT', `/users/${accountant.id}/permissions`, { permissionKeys: ['hotel_folio_credit_transfer'] });
    assert.match(await fails(403, 'POST', '/hotel/folios/consolidated-invoice', { folioIds: [companyFolio.id], cashierId }, accountant.token), /الائتماني/);
    const corpInvoice = await ok('POST', '/hotel/folios/consolidated-invoice', { folioIds: [companyFolio.id], cashierId });
    closeTo(corpInvoice.total, 184 * 3 + 4 * 3, 'ثلاث ليالٍ بسعر الاتفاقية + رسومها'); assert.strictEqual(corpInvoice.is_full_tax_invoice, 1, 'شركة برقم ضريبي: فاتورة كاملة');
    assert.strictEqual(corpInvoice.due_date, day(corpInvoice.business_date, 30), 'استحقاق net30');
    closeTo((await ok('GET', `/customers/${co.id}`)).balance, 564, 'دين الشركة على حسابها الآجل');
    assert.ok((await ok('GET', `/customers/${co.id}/open-invoices`)).some((i) => i.id === corpInvoice.id), 'تظهر في دورة العملاء العامة');
    assert.ok((await ok('GET', '/reports/customers/invoice-aging')).customers.some((c) => c.customerId === co.id));
    assert.match(await fails(400, 'POST', `/pos/invoices/${corpInvoice.id}/return`, { lines: [{ itemId: dbl.item_id, qty: 1 }] }), /حساب النزيل/);
    await ok('POST', `/pos/invoices/${cashSale.id}/return`, { lines: [{ itemId: coffee.id, qty: 1 }] }); // مردود كاشير عادي كما كان
    const roomRow = (await ok('GET', `/hotel/folios/${companyFolio.id}`)).charges.find((c) => c.kind === 'room');
    const cn = await ok('POST', `/hotel/invoices/${corpInvoice.id}/credit-note`, { chargeIds: [roomRow.id], reason: 'ليلة خاطئة' });
    assert.deepStrictEqual(lastEntry('hotel_credit_note'), { 1100: -184, 2100: 24, 4300: 160 }, 'الإشعار الدائن يعكس حساب إيراد الغرف نفسه');
    await fails(400, 'POST', `/hotel/invoices/${corpInvoice.id}/credit-note`, { chargeIds: [roomRow.id], reason: 'تكرار' });
    await ok('POST', `/customers/${co.id}/receipts`, { amount: 380, receiptAccountCode: '1010', entryDate: today, allocations: [{ invoiceId: corpInvoice.id, amount: 380 }] });
    closeTo((await ok('GET', `/customers/${co.id}`)).balance, 0, 'سند القبض العام يُقفل فاتورة الفندق'); assert.ok(cn.number.startsWith('CN-'));
    await assertBooksTie('بعد دورة الشركة');
    console.log('PART K (الشركة: فاتورة مجمّعة وحد ائتماني وإشعار دائن): نجح.');

    // ================================================================================
    // PART L: شقة شهرية — جدول دفعات، فاتورة دورية مع قراءة كهرباء، ولا ترحيل ليلي لها.
    // ================================================================================
    await ok('PUT', `/hotel/charge-items/${fee.id}`, { name: 'رسم إيواء (اختبار)', kind: 'fee', calcMode: 'percent_of_room', rate: 2.5, taxTreatment: 'out_of_scope', accountId: liability.id, isActive: false });
    const bd = (await ok('GET', '/hotel/settings')).businessDate;
    const elec = await ok('POST', '/leases/utility-charge-types', { code: 'ELEC', name: 'كهرباء', billingMode: 'metered', unitPrice: 0.5, taxTreatment: 'taxable' });
    const long = await ok('POST', '/hotel/bookings', { guestEntityId: g5.id, source: 'direct', rooms: [oneRoom(room[201].id, bd, day(bd, 62), { monthly: {} })] });
    const s5 = long.stays[0].id;
    await ok('POST', `/hotel/stays/${s5}/check-in`, { confirmGuestData: true });
    await ok('POST', `/hotel/stays/${s5}/utilities`, { chargeTypeId: elec.id, previousReading: 100, currentReading: 330 });
    let lsd = await ok('GET', `/hotel/stays/${s5}`);
    assert.ok(lsd.monthlyRuns.length >= 2 && lsd.nights.length === 0);
    await fails(403, 'PUT', `/hotel/monthly-runs/${lsd.monthlyRuns[0].id}`, { amount: 1, reason: 'x' }, desk.token);
    const monthInv = await ok('POST', `/hotel/monthly-runs/${lsd.monthlyRuns[0].id}/approve`, { cashierId });
    closeTo(monthInv.total, 4600 + 115, 'إيجار الشهر + (330−100)×0.5 في فاتورة واحدة');
    await fails(409, 'POST', `/hotel/monthly-runs/${lsd.monthlyRuns[0].id}/approve`, { cashierId });
    await fails(400, 'POST', `/hotel/stays/${s5}/utilities`, { chargeTypeId: elec.id, currentReading: 300 });
    const a3 = await ok('POST', '/hotel/night-audit', { acknowledge: true });
    assert.strictEqual(a3.report.roomsSold, 0, 'الشهري لا يُرحَّل ليلياً'); 
    await fails(409, 'POST', '/hotel/folios/' + lsd.folios[0].id + '/close', {});
    const out5 = await ok('POST', `/hotel/stays/${s5}/check-out`, { cashierId, transferToCredit: true });
    assert.strictEqual(out5.folio.status, 'transferred'); closeTo((await ok('GET', `/customers/${g5.id}`)).balance, 4715, 'المحوَّل لآجل دين على صاحبه');
    lsd = await ok('GET', `/hotel/stays/${s5}`);
    assert.ok(lsd.monthlyRuns.slice(1).every((r) => r.status === 'cancelled'));
    await assertBooksTie('بعد العقد الشهري');
    console.log('PART L (الإقامة الشهرية): نجح.');

    // ================================================================================
    // PART M: مغادرة متأخرة أُقرّ بها، التدبير الفندقي، التقارير بفترة مالية، سجل التدقيق.
    // ================================================================================
    const bd2 = (await ok('GET', '/hotel/settings')).businessDate;
    const hk = await ok('POST', '/hotel/housekeeping/tasks', { floor: '1' });
    assert.ok(hk.length > 0 && hk.every((t) => t.floor === '1'));
    await fails(409, 'POST', `/hotel/rooms/${room[101].id}/housekeeping`, { status: 'inspected' });
    await ok('POST', `/hotel/rooms/${room[101].id}/housekeeping`, { status: 'clean' }, desk.token);
    await ok('POST', `/hotel/rooms/${room[101].id}/housekeeping`, { status: 'inspected' });
    const b6 = await ok('POST', '/hotel/bookings', { guestEntityId: g4.id, source: 'website', rooms: [oneRoom(room[202].id, bd2, day(bd2, 1), { rateOverride: { rate: 345, reason: 'مطابقة' } })] });
    const s6 = b6.stays[0].id;
    await ok('POST', `/hotel/stays/${s6}/check-in`, { confirmGuestData: true });
    assert.strictEqual(bd2, day(today, -1));
    await ok('POST', '/hotel/night-audit', { acknowledge: true });
    assert.strictEqual((await ok('GET', '/hotel/night-audit')).preview.lateDepartures.length, 1, 'موعد مغادرته حان ولم يغادر');
    await fails(409, 'POST', '/hotel/night-audit', {});
    await ok('POST', '/hotel/night-audit', { acknowledge: true });
    assert.strictEqual((await ok('GET', `/hotel/stays/${s6}`)).folios[0].charges.length, 2, 'الليلة الإضافية حُمِّلت');
    assert.match(await fails(409, 'POST', '/hotel/night-audit', { acknowledge: true }), /لم يبدأ/, 'لا إقفال ليوم لم يأتِ');
    await assertBooksTie('قبل التقارير');

    const years = await ok('GET', '/fiscal-years');
    const yearList = years.length ? years : [await ok('POST', '/fiscal-years', { name: today.slice(0, 4), startDate: `${today.slice(0, 4)}-01-01` })];
    const periods = (await Promise.all(yearList.map((y) => ok('GET', `/fiscal-years/${y.id}/periods`)))).flat();
    const period = periods.find((p) => p.start_date <= D && p.end_date >= D); // قد لا توجد في أول أيام السنة
    const R = `from=${D}&to=${today}`;
    for (const name of ['occupancy', 'revenue', 'revenue?groupBy=source', 'revenue?groupBy=company', 'cancellations', 'housekeeping-log', 'services', 'output-vat']) {
      const sep = name.includes('?') ? '&' : '?';
      await ok('GET', `/reports/hotel/${name}${sep}${R}`); await fails(400, 'GET', `/reports/hotel/${name}`);
      if (period) await ok('GET', `/reports/hotel/${name}${sep}periodId=${period.id}`);
    }
    for (const p of ['arrivals-departures', 'in-house', 'open-folios', 'room-status', 'overdue', `guest-history?guestId=${g1.id}`]) await ok('GET', `/reports/hotel/${p}`);
    await fails(403, 'GET', '/reports/hotel/in-house', undefined, desk.token);
    assert.ok((await ok('GET', '/reports/hotel/in-house', undefined, accountant.token)).every((r) => r.id_number === null), 'المحاسب بلا صلاحية لا يرى الهوية في التقرير');
    const occ = await ok('GET', `/reports/hotel/occupancy?${R}`);
    const d0 = occ.rows.find((r) => r.date === D);
    assert.strictEqual(d0.rooms_sold, 2); closeTo(d0.adr, 180, 'ADR = 360/2'); closeTo(d0.revpar, 72, 'RevPAR = 360/5'); closeTo(d0.occupancy_percent, 40, 'الإشغال 2/5');
    const rev = await ok('GET', `/reports/hotel/revenue?${R}`);
    closeTo(rev.reduce((s, r) => s + r.room_revenue, 0), -glBalance('4300'), 'إيراد الغرف في التقرير = رصيد 4300');
    const vat = await ok('GET', `/reports/hotel/output-vat?${R}`);
    const posVat = db.prepare("SELECT SUM(CASE WHEN doc_type='sale' THEN vat ELSE -vat END) AS v FROM pos_invoices WHERE order_type = 'محلي' AND invoice_kind = 'sale'").get().v;
    closeTo(vat.totalVat + posVat, -glBalance('2100'), 'ضريبة الفندق + الكاشير = رصيد 2100');
    const trial = await ok('GET', '/reports/trial-balance');
    const tbRow = (trial.rows || trial).find((r) => r.code === '1100');
    closeTo(Number(tbRow.debit ?? tbRow.sum_debit) - Number(tbRow.credit ?? tbRow.sum_credit), glBalance('1100'), 'ميزان المراجعة = دفتر الأستاذ لحساب العملاء');
    const custBalances = await ok('GET', '/reports/customers/balances');
    closeTo(custBalances.total, glBalance('1100'), 'مجموع أرصدة النزلاء والشركات = 1100 في ميزان المراجعة');

    for (const f of process.env.CHROMIUM_PATH ? ['xlsx', 'pdf'] : ['xlsx']) {
      const r = await fetch(`${base}/export/${f}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ title: 'الإشغال', columns: [{ key: 'date', label: 'التاريخ' }, { key: 'adr', label: 'ADR' }], rows: occ.rows }) });
      assert.strictEqual(r.status, 200); assert.ok((await r.arrayBuffer()).byteLength > 1000);
    }
    const events = new Set(db.prepare('SELECT DISTINCT event_type AS e FROM security_audit_log').all().map((r) => r.e));
    for (const e of ['hotel_booking_created', 'hotel_check_in', 'hotel_check_out', 'hotel_night_audit', 'hotel_booking_cancelled', 'hotel_no_show', 'hotel_invoice_issued', 'hotel_credit_note_issued', 'hotel_discount_added', 'hotel_charge_voided', 'hotel_room_moved', 'hotel_guest_blacklist', 'hotel_guest_identity_viewed', 'hotel_report_viewed', 'hotel_room_status']) {
      assert.ok(events.has(e), `سجل التدقيق ينقصه ${e}`);
    }
    // السنة المالية: ليلة في فترة مقفلة لا تُرحَّل (assertPeriodOpen نفسه لكل قيد في النظام).
    if (period) {
      await ok('POST', `/fiscal-years/periods/${period.id}/lock`, {});
      await fails(409, 'POST', `/hotel/stays/${s6}/charges`, { chargeItemId: laundry.id, date: D, reason: 'اختبار الفترة' });
    }
    console.log('PART M (المغادرة المتأخرة، التدبير، التقارير، سجل التدقيق، السنة المالية): نجح.');
    console.log('\n✅ كل اختبارات الفندق والشقق المفروشة (المرحلة 1) نجحت.');
  } finally {
    server.close();
    cleanupDbFiles();
  }
}

run().then(() => process.exit(0)).catch((err) => { console.error('❌ فشل الاختبار:', err); cleanupDbFiles(); process.exit(1); });
