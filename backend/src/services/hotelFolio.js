// الفندق — حساب النزيل (Folio): الترحيل عليه، السداد، الفاتورة، التسوية، والإشعار الدائن.
//
// الدورة المحاسبية:
//   ليلة/خدمة:   مدين 1130 (مستحق غير مفوتر) صافٍ        / دائن حساب إيراد البند صافٍ
//   عربون:       مدين 1000                               / دائن 2200 + 2100   (محرّك deposits كما هو)
//   الفاتورة:    مدين 1100 (النزيل/الشركة) شاملاً          / دائن 1130 صافٍ + 2100 الضريبة
//   تسوية عربون: مدين 2200 + 2100                         / دائن 1100         (settleAdvanceDeposit)
//   سداد:        مدين 1000/1010                           / دائن 1100         (سند القبض العام)
// فالإيراد يُثبَت في ليلته، والضريبة عند الفاتورة أو العربون أيهما أسبق، ومجموع البنود غير المفوترة
// يساوي رصيد 1130 دائماً، وأرصدة النزلاء والشركات هي حساب 1100 التحليلي نفسه.
const { ApiError } = require('../middleware/asyncHandler');
const { hasPermission } = require('../middleware/auth');
const { postJournalEntry, accountBalance } = require('./accounting');
const { getAccountByCode } = require('./inventory');
const { nextDocNumber, dueDateFromTerms, VAT_RATE } = require('./docNumbering');
const { splitByTreatment } = require('./leases');
const { performCheckout, assertFullTaxInvoiceCustomer } = require('./posCheckout');
const { recordCustomerReceipt } = require('./customerReceipts');
const dep = require('./deposits');
const { round2 } = require('./money');
const { getSettings, getCompany, calendarDate, addDays, saveServiceItem, nextSku } = require('./hotelRooms');

const CENT = 0.005;
const FOLIO_REF = 'hotel_folio';

async function requirePermissionFor(client, user, key, message) {
  if (!(await hasPermission(client, user, key))) throw new ApiError(403, message);
}

// ---------- الحسابات (folios) ----------
async function createFolio(client, { bookingId, stayId, payerType, payerEntityId, date }) {
  const folioNo = await nextDocNumber(client, { name: 'hotel_folio', date, prefix: 'FL' });
  const { rows } = await client.query(
    'INSERT INTO hotel_folios (folio_no, booking_id, stay_id, payer_type, payer_entity_id) VALUES ($1,$2,$3,$4,$5) RETURNING *',
    [folioNo, bookingId, stayId || null, payerType, payerEntityId]
  );
  return rows[0];
}
async function getFolio(client, id) {
  const { rows } = await client.query(
    `SELECT f.*, p.name AS payer_name, p.extra AS payer_extra, b.booking_no, b.company_covers, s.status AS stay_status, r.room_no
     FROM hotel_folios f JOIN subledger_entities p ON p.id = f.payer_entity_id JOIN hotel_bookings b ON b.id = f.booking_id
     LEFT JOIN hotel_stays s ON s.id = f.stay_id LEFT JOIN hotel_rooms r ON r.id = s.room_id WHERE f.id = $1`,
    [id]
  );
  if (!rows[0]) throw new ApiError(404, 'حساب النزيل غير موجود');
  return rows[0];
}
async function getOpenFolio(client, id) {
  const folio = await getFolio(client, id);
  if (folio.status !== 'open') throw new ApiError(409, `الحساب ${folio.folio_no} مُغلق`);
  return folio;
}
/** تقسيم الحساب: 'room' = الشركة تدفع الإقامة ورسومها والنزيل الإضافات؛ 'all' = الشركة كل شيء. */
async function routeFolio(client, stay, kind) {
  const { rows } = await client.query(
    "SELECT f.*, b.company_covers FROM hotel_folios f JOIN hotel_bookings b ON b.id = f.booking_id WHERE f.booking_id = $1 AND (f.stay_id = $2 OR f.payer_type = 'company')",
    [stay.booking_id, stay.id]
  );
  const covers = rows[0]?.company_covers;
  const toCompany = covers === 'all' || (covers === 'room' && ['room', 'monthly', 'fee'].includes(kind));
  // فاتورة جزئية للشركة أغلقت حسابها وما زالت إقامة قائمة: يُفتح لها حساب جديد لما يلي ذلك.
  let folio = rows.find((f) => f.status === 'open' && (f.payer_type === 'company') === toCompany);
  if (!folio && toCompany) {
    const closed = rows.find((f) => f.payer_type === 'company');
    folio = await createFolio(client, { bookingId: stay.booking_id, payerType: 'company', payerEntityId: closed.payer_entity_id, date: await calendarDate(client) });
  }
  if (!folio) throw new ApiError(409, 'حساب الإقامة مُغلق');
  return folio;
}

// ---------- الترحيل ----------
/** `amount` شامل الضريبة (اصطلاح النظام). `net` بديل عنه لرسم محسوب كنسبة من صافي الغرفة، فتُضاف
 * ضريبته عليه إن كان خاضعاً. سالب = خصم. */
async function postCharge(client, { folioId, stayId, kind, chargeDate, itemId, description, qty = 1, amount, net, taxTreatment, accountId, discountOf, reason, meta, createdBy }) {
  let netAmount, vatAmount;
  if (net != null) {
    netAmount = round2(net);
    vatAmount = taxTreatment === 'taxable' ? round2(netAmount * VAT_RATE) : 0;
  } else {
    const split = splitByTreatment(round2(Math.abs(amount)), taxTreatment);
    const sign = amount < 0 ? -1 : 1;
    netAmount = sign * split.netAmount; vatAmount = sign * split.vatAmount;
  }
  const { rows } = await client.query(
    `INSERT INTO hotel_folio_charges (folio_id, stay_id, kind, charge_date, item_id, description, qty, net_amount, vat_amount, total_amount, tax_treatment, account_id, discount_of_charge_id, reason, meta, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) RETURNING *`,
    [folioId, stayId || null, kind, chargeDate, itemId || null, description, qty, netAmount, vatAmount, round2(netAmount + vatAmount), taxTreatment, accountId,
      discountOf || null, reason || null, meta ? JSON.stringify(meta) : null, createdBy]
  );
  const charge = rows[0];
  const entry = await postAccrual(client, { charge, sign: 1, entryDate: chargeDate, description: `حساب نزيل — ${description}`, sourceType: 'hotel_charge', createdBy });
  if (entry) await client.query('UPDATE hotel_folio_charges SET journal_entry_id = $1 WHERE id = $2', [entry.id, charge.id]);
  return { ...charge, journal_entry_id: entry?.id || null };
}
async function postAccrual(client, { charge, sign, entryDate, description, sourceType, createdBy }) {
  const net = round2(sign * Number(charge.net_amount));
  if (Math.abs(net) < CENT) return null;
  const accrual = await getAccountByCode(client, '1130');
  const value = Math.abs(net);
  return postJournalEntry(client, {
    entryDate, description, sourceType, sourceId: charge.id, createdBy,
    lines: net > 0
      ? [{ accountId: accrual.id, debit: value, credit: 0 }, { accountId: charge.account_id, debit: 0, credit: value }]
      : [{ accountId: charge.account_id, debit: value, credit: 0 }, { accountId: accrual.id, debit: 0, credit: value }],
  });
}

async function getStayForPosting(client, stayId) {
  const { rows } = await client.query(
    `SELECT s.*, t.name AS room_type_name, t.item_id AS room_item_id, t.tax_treatment AS room_tax_treatment, t.revenue_account_id, r.room_no
     FROM hotel_stays s JOIN hotel_room_types t ON t.id = s.room_type_id JOIN hotel_rooms r ON r.id = s.room_id WHERE s.id = $1`,
    [stayId]
  );
  if (!rows[0]) throw new ApiError(404, 'الإقامة غير موجودة');
  return rows[0];
}
const roomRevenueAccount = async (client, stay) => stay.revenue_account_id || (await getAccountByCode(client, '4300')).id;

/** يرحّل ليلة واحدة لإقامة: إيجارها، وإضافاتها الليلية، والرسوم المفعَّلة. مرة واحدة لكل ليلة. */
async function postNight(client, { stay, night, chargeDate, createdBy }) {
  const base = { stayId: stay.id, chargeDate, createdBy, meta: { nightDate: night.night_date, roomNo: stay.room_no } };
  const roomCharge = await postCharge(client, {
    ...base, folioId: (await routeFolio(client, stay, 'room')).id, kind: 'room', itemId: stay.room_item_id, amount: Number(night.rate),
    description: `إقامة ليلة ${night.night_date} — غرفة ${stay.room_no} (${stay.room_type_name})`,
    taxTreatment: stay.room_tax_treatment, accountId: await roomRevenueAccount(client, stay),
  });
  const { rows: addons } = await client.query(
    `SELECT a.qty, a.unit_price, c.item_id, c.tax_treatment, c.account_id, i.name FROM hotel_stay_addons a
     JOIN hotel_charge_items c ON c.id = a.charge_item_id JOIN items i ON i.id = c.item_id WHERE a.stay_id = $1`, [stay.id]
  );
  const serviceAccount = (await getAccountByCode(client, '4310')).id;
  for (const a of addons) {
    await postCharge(client, {
      ...base, folioId: (await routeFolio(client, stay, 'addon')).id, kind: 'addon', itemId: a.item_id, qty: Number(a.qty),
      amount: Number(a.qty) * Number(a.unit_price), description: `${a.name} — ليلة ${night.night_date}`,
      taxTreatment: a.tax_treatment, accountId: a.account_id || serviceAccount,
    });
  }
  const { rows: fees } = await client.query(
    "SELECT c.*, i.name, i.price FROM hotel_charge_items c JOIN items i ON i.id = c.item_id WHERE c.kind = 'fee' AND c.is_active"
  );
  for (const f of fees) {
    const value = f.calc_mode === 'percent_of_room'
      ? { net: round2(Number(roomCharge.net_amount) * Number(f.rate) / 100) } : { amount: Number(f.price) };
    await postCharge(client, {
      ...base, ...value, folioId: (await routeFolio(client, stay, 'fee')).id, kind: 'fee', itemId: f.item_id,
      description: `${f.name} — ليلة ${night.night_date}`, taxTreatment: f.tax_treatment, accountId: f.account_id,
    });
  }
  await client.query('UPDATE hotel_stay_nights SET posted_at = now() WHERE id = $1', [night.id]);
  return roomCharge;
}

/** يوم سابق لليوم الفندقي المفتوح يعني أن تدقيقه أُقفل: يحتاج صلاحية وسبباً. */
async function assertDayEditable(client, user, date, reason) {
  const { businessDate } = await getSettings(client);
  if (date > businessDate) throw new ApiError(400, 'لا يمكن الترحيل بتاريخ لاحق لليوم الفندقي المفتوح');
  if (date === businessDate) return;
  await requirePermissionFor(client, user, 'hotel_closed_day_edit', `يوم ${date} مُقفل بالتدقيق الليلي — تعديله يحتاج صلاحية`);
  if (!reason) throw new ApiError(400, 'سبب تعديل اليوم المُقفل مطلوب');
}

async function addServiceCharge(client, { stayId, chargeItemId, qty, unitPrice, date, reason, kind, description, user }) {
  const stay = await getStayForPosting(client, stayId);
  if (stay.status !== 'checked_in') throw new ApiError(409, 'التحميل متاح لإقامة مسجَّلة الدخول فقط');
  const { rows } = await client.query(
    "SELECT c.*, i.name, i.price FROM hotel_charge_items c JOIN items i ON i.id = c.item_id WHERE c.id = $1 AND c.is_active AND c.kind != 'fee'", [chargeItemId]
  );
  const item = rows[0];
  if (!item) throw new ApiError(400, 'الخدمة غير موجودة أو موقوفة');
  const quantity = Number(qty ?? 1);
  if (!(quantity > 0)) throw new ApiError(400, 'كمية غير صحيحة');
  const listPrice = Number(item.price);
  const price = unitPrice == null || unitPrice === '' ? listPrice : Number(unitPrice);
  if (!(price > 0)) throw new ApiError(400, 'أدخل سعر الخدمة');
  // سعر صفر في الكتالوج = بند مفتوح السعر (تلفيات مثلاً)؛ غير ذلك تعديل سعر يحتاج صلاحية وسبباً.
  if (listPrice > 0 && Math.abs(price - listPrice) > CENT) {
    await requirePermissionFor(client, user, 'hotel_rate_override', 'تعديل سعر خدمة يحتاج صلاحية تعديل الأسعار');
    if (!reason) throw new ApiError(400, 'سبب تعديل السعر مطلوب');
  }
  const { businessDate } = await getSettings(client);
  const chargeDate = date || businessDate;
  await assertDayEditable(client, user, chargeDate, reason);
  const chargeKind = kind === 'damage' ? 'damage' : 'service';
  return postCharge(client, {
    folioId: (await routeFolio(client, stay, chargeKind)).id, stayId, kind: chargeKind, chargeDate, itemId: item.item_id, qty: quantity,
    amount: round2(quantity * price), description: description || item.name, taxTreatment: item.tax_treatment,
    accountId: item.account_id || (await getAccountByCode(client, '4310')).id, reason, createdBy: user.id,
  });
}

/** قراءة كهرباء/ماء لإقامة طويلة — كتالوج رسوم المرافق العام نفسه (utility_charge_types). */
async function addUtilityCharge(client, { stayId, chargeTypeId, previousReading, currentReading, fixedAmount, user }) {
  const stay = await getStayForPosting(client, stayId);
  if (stay.status !== 'checked_in') throw new ApiError(409, 'التحميل متاح لإقامة مسجَّلة الدخول فقط');
  const { rows } = await client.query('SELECT * FROM utility_charge_types WHERE id = $1 AND is_active', [chargeTypeId]);
  const type = rows[0];
  if (!type) throw new ApiError(404, 'نوع الرسم غير موجود');
  const meta = { utilityChargeTypeId: type.id, roomId: stay.room_id };
  let amount = Number(fixedAmount);
  if (type.billing_mode === 'metered') {
    const { rows: last } = await client.query(
      `SELECT json_extract(meta, '$.currentReading') AS reading FROM hotel_folio_charges WHERE kind = 'utility' AND voided_at IS NULL
         AND json_extract(meta, '$.utilityChargeTypeId') = $1 AND json_extract(meta, '$.roomId') = $2 ORDER BY created_at DESC LIMIT 1`, [type.id, stay.room_id]
    );
    meta.previousReading = previousReading != null && previousReading !== '' ? Number(previousReading) : last[0]?.reading;
    meta.currentReading = currentReading === '' ? null : currentReading;
    if (meta.previousReading == null || meta.currentReading == null) throw new ApiError(400, 'القراءتان السابقة والحالية مطلوبتان');
    meta.currentReading = Number(meta.currentReading);
    if (!(meta.currentReading >= meta.previousReading)) throw new ApiError(400, 'القراءة الحالية أقل من السابقة');
    amount = (meta.currentReading - meta.previousReading) * Number(type.unit_price || 0);
  }
  if (!(round2(amount) > 0)) throw new ApiError(400, 'قيمة الرسم يجب أن تكون أكبر من صفر');
  const sku = `HTL-UTIL-${type.code}`;
  const { rows: itemRows } = await client.query('SELECT id FROM items WHERE sku = $1', [sku]);
  const itemId = itemRows[0]?.id || await saveServiceItem(client, { sku, name: type.name, price: 0, taxable: type.tax_treatment === 'taxable' });
  const { businessDate } = await getSettings(client);
  return postCharge(client, {
    folioId: (await routeFolio(client, stay, 'utility')).id, stayId, kind: 'utility', chargeDate: businessDate, itemId, amount: round2(amount),
    description: meta.currentReading != null ? `${type.name} (${meta.previousReading} ← ${meta.currentReading})` : type.name,
    taxTreatment: type.tax_treatment, accountId: type.revenue_account_id || (await getAccountByCode(client, '4310')).id, meta, createdBy: user.id,
  });
}

async function getUnbilledCharge(client, chargeId) {
  const { rows } = await client.query('SELECT * FROM hotel_folio_charges WHERE id = $1', [chargeId]);
  const c = rows[0];
  if (!c || c.voided_at) throw new ApiError(404, 'البند غير موجود أو ملغى');
  if (c.kind === 'pos') throw new ApiError(409, 'هذا بند من الكاشير — أرجِعه من شاشة مردودات نقاط البيع');
  if (c.invoice_id) throw new ApiError(409, 'البند مفوتَر — التصحيح بإشعار دائن');
  await getOpenFolio(client, c.folio_id);
  return c;
}

/** الخصم على بند محدَّد دائماً، فيرث معاملته الضريبية وحسابه ولا يحتاج أي افتراض. */
async function addDiscount(client, { chargeId, amount, reason, user }) {
  await requirePermissionFor(client, user, 'hotel_rate_override', 'منح خصم يحتاج صلاحية تعديل الأسعار');
  if (!reason) throw new ApiError(400, 'سبب الخصم مطلوب');
  const c = await getUnbilledCharge(client, chargeId);
  if (c.kind === 'discount') throw new ApiError(400, 'اختر البند الأصلي لا الخصم');
  const { rows } = await client.query('SELECT COALESCE(SUM(total_amount),0) AS t FROM hotel_folio_charges WHERE discount_of_charge_id = $1 AND voided_at IS NULL', [chargeId]);
  const available = round2(Number(c.total_amount) + Number(rows[0].t));
  if (!(Number(amount) > 0) || Number(amount) > available + CENT) throw new ApiError(400, `الخصم يجب ألا يتجاوز المتبقي من البند (${available})`);
  const { businessDate } = await getSettings(client);
  return postCharge(client, {
    folioId: c.folio_id, stayId: c.stay_id, kind: 'discount', chargeDate: businessDate, itemId: c.item_id, amount: -Number(amount),
    description: `خصم على: ${c.description}`, taxTreatment: c.tax_treatment, accountId: c.account_id, discountOf: chargeId, reason, createdBy: user.id,
  });
}

async function voidCharge(client, { chargeId, reason, user }) {
  if (!reason) throw new ApiError(400, 'سبب الإلغاء مطلوب');
  const c = await getUnbilledCharge(client, chargeId);
  // إلغاء بند = تخفيض ما على النزيل، كالخصم تماماً — فيحتاج صلاحيته نفسها.
  await requirePermissionFor(client, user, 'hotel_rate_override', 'إلغاء بند من حساب النزيل يحتاج صلاحية تعديل الأسعار');
  await assertDayEditable(client, user, c.charge_date, reason);
  const { businessDate } = await getSettings(client);
  const { rows: linked } = await client.query('SELECT * FROM hotel_folio_charges WHERE (id = $1 OR discount_of_charge_id = $1) AND voided_at IS NULL', [chargeId]);
  for (const row of linked) {
    const entry = await postAccrual(client, { charge: row, sign: -1, entryDate: businessDate, description: `إلغاء بند — ${row.description} (${reason})`, sourceType: 'hotel_charge_void', createdBy: user.id });
    await client.query('UPDATE hotel_folio_charges SET voided_at=now(), voided_by=$1, void_reason=$2, void_entry_id=$3 WHERE id=$4', [user.id, reason, entry?.id || null, row.id]);
  }
  return { voided: linked.length };
}

/** نقل بند غير مفوتر بين حسابي النزيل والشركة في الحجز نفسه. بلا قيد: 1130 غير مقسَّم بالدافع. */
async function moveCharge(client, { chargeId, toFolioId }) {
  const c = await getUnbilledCharge(client, chargeId);
  const [from, to] = [await getFolio(client, c.folio_id), await getOpenFolio(client, toFolioId)];
  if (from.booking_id !== to.booking_id) throw new ApiError(400, 'النقل متاح بين حسابات الحجز نفسه فقط');
  await client.query('UPDATE hotel_folio_charges SET folio_id = $1 WHERE (id = $2 OR discount_of_charge_id = $2) AND voided_at IS NULL', [toFolioId, c.discount_of_charge_id || c.id]);
  return folioSummary(client, toFolioId);
}

/** بيع كاشير "تحميل على الغرفة" = بيع آجل عادي (performCheckout بلا أي تعديل) على صاحب الحساب،
 * ثم بند إشارة على حسابه. الفاتورة الضريبية وقيودها ومخزونها كأي بيع آجل. */
async function checkoutToRoom(client, user, body) {
  if (!body.hotelStayId) throw new ApiError(400, 'اختر الغرفة المطلوب التحميل عليها');
  const stay = await getStayForPosting(client, body.hotelStayId);
  if (stay.status !== 'checked_in') throw new ApiError(409, 'لا يمكن التحميل إلا على غرفة مسجَّلة الدخول');
  const folio = await routeFolio(client, stay, 'pos');
  const invoice = await performCheckout(client, user, {
    ...body, payMethod: 'credit_customer', customerId: folio.payer_entity_id, payEntityId: null, payMethodLabel: `تحميل على الغرفة ${stay.room_no}`,
  });
  const { businessDate } = await getSettings(client);
  await client.query(
    `INSERT INTO hotel_folio_charges (folio_id, stay_id, kind, charge_date, description, net_amount, vat_amount, total_amount, tax_treatment, journal_entry_id, invoice_id, created_by)
     VALUES ($1,$2,'pos',$3,$4,$5,$6,$7,'per_line',$8,$9,$10)`,
    [folio.id, stay.id, businessDate, `فاتورة كاشير #${invoice.number}`, round2(invoice.subtotal), round2(invoice.vat), round2(invoice.total), invoice.journal_entry_id, invoice.id, user.id]
  );
  return { ...invoice, hotelFolioNo: folio.folio_no, hotelRoomNo: stay.room_no };
}

// ---------- الرصيد ----------
async function folioInvoices(client, folioId) {
  const { rows } = await client.query(
    `SELECT inv.id, inv.number, inv.business_date, inv.issued_at, inv.total, inv.vat, inv.is_full_tax_invoice,
       EXISTS (SELECT 1 FROM hotel_folio_charges c WHERE c.invoice_id = inv.id AND c.kind = 'pos') AS is_pos,
       COALESCE((SELECT SUM(cn.total) FROM pos_invoices cn WHERE cn.original_invoice_id = inv.id AND cn.doc_type = 'credit_note'), 0) AS returned,
       COALESCE((SELECT SUM(a.allocated_amount) FROM customer_receipt_allocations a WHERE a.invoice_id = inv.id), 0) AS allocated
     FROM pos_invoices inv WHERE inv.id IN (SELECT invoice_id FROM hotel_folio_charges WHERE folio_id = $1) ORDER BY inv.issued_at`,
    [folioId]
  );
  return rows.map((r) => ({ ...r, total: Number(r.total), returned: Number(r.returned), allocated: Number(r.allocated), remaining: round2(Number(r.total) - Number(r.returned) - Number(r.allocated)) }));
}

/** الرصيد = غير المفوتر + المتبقي على فواتيره − العربون المفتوح. الحساب المحوَّل لآجل رصيده صفر
 * هنا لأن دينه صار على كشف حساب صاحبه (1100) ويُتابَع من دورة العملاء. */
async function folioSummary(client, folioId) {
  const folio = await getFolio(client, folioId);
  const { rows: charges } = await client.query('SELECT c.*, i.number AS invoice_number FROM hotel_folio_charges c LEFT JOIN pos_invoices i ON i.id = c.invoice_id WHERE c.folio_id = $1 ORDER BY c.charge_date, c.created_at', [folioId]);
  const live = charges.filter((c) => !c.voided_at);
  const unbilled = round2(live.filter((c) => !c.invoice_id).reduce((s, c) => s + Number(c.total_amount), 0));
  const invoices = await folioInvoices(client, folioId);
  const invoiceDue = round2(invoices.reduce((s, i) => s + i.remaining, 0));
  const deposit = await dep.getOpenAdvanceDeposit(client, FOLIO_REF, folioId);
  const depositHeld = deposit ? (await dep.remainingAdvanceBalance(client, deposit.id)).total : 0;
  const { rows: payments } = await client.query(
    `SELECT 'deposit' AS kind, p.created_at AS at, p.amount, p.pay_method_label AS label, i.number AS doc_no FROM deposit_payments p JOIN deposits d ON d.id = p.deposit_id LEFT JOIN pos_invoices i ON i.id = p.invoice_id
       WHERE d.ref_type = 'hotel_folio' AND d.ref_id = $1
     UNION ALL SELECT 'refund', x.cancelled_at, -x.refund_amount, 'رد عربون', NULL FROM deposit_cancellations x JOIN deposits d ON d.id = x.deposit_id
       WHERE d.ref_type = 'hotel_folio' AND d.ref_id = $1 AND x.refund_amount > 0
     UNION ALL SELECT 'receipt', a.created_at, a.allocated_amount, je.description, i.number FROM customer_receipt_allocations a JOIN journal_entries je ON je.id = a.journal_entry_id JOIN pos_invoices i ON i.id = a.invoice_id
       WHERE je.source_type != 'deposit_settlement' AND a.invoice_id IN (SELECT invoice_id FROM hotel_folio_charges WHERE folio_id = $1)
     ORDER BY 2`,
    [folioId]
  );
  return {
    ...folio, payer_extra: undefined, charges, invoices, payments, unbilled, invoiceDue, depositHeld,
    chargesTotal: round2(live.reduce((s, c) => s + Number(c.total_amount), 0)),
    balance: folio.status === 'transferred' ? 0 : round2(unbilled + invoiceDue - depositHeld),
  };
}

async function listFolios(client, { status, payerType, bookingId } = {}) {
  const { rows } = await client.query(
    `SELECT f.id FROM hotel_folios f WHERE ($1 IS NULL OR f.status = $1) AND ($2 IS NULL OR f.payer_type = $2) AND ($3 IS NULL OR f.booking_id = $3) ORDER BY f.created_at DESC LIMIT 500`,
    [status || null, payerType || null, bookingId || null]
  );
  const out = [];
  for (const r of rows) {
    const { charges, invoices, payments, ...rest } = await folioSummary(client, r.id);
    out.push(rest);
  }
  return out;
}

// ---------- السداد ----------
/** يسدّد الفواتير المفتوحة أولاً (سند قبض مخصَّص)، وما زاد يُسجَّل عربوناً: قبض مال قبل الفاتورة
 * دفعة مقدمة تستحق فاتورتها الضريبية الآن، لا سند قبض بلا ضريبة. */
async function payFolio(client, { folioId, amount, receiptAccountCode, payMethodLabel, cashierId, user, noAdvance }) {
  const folio = await getFolio(client, folioId);
  let left = round2(Number(amount));
  if (!(left > 0)) throw new ApiError(400, 'المبلغ يجب أن يكون أكبر من صفر');
  const accountCode = receiptAccountCode || '1000';
  const allocations = [];
  for (const inv of await folioInvoices(client, folioId)) {
    const pay = Math.min(left, inv.remaining);
    if (pay > CENT) { allocations.push({ invoiceId: inv.id, amount: round2(pay) }); left = round2(left - pay); }
  }
  let receipt = null, advance = null;
  if (allocations.length) {
    receipt = await recordCustomerReceipt(client, {
      customerId: folio.payer_entity_id, amount: round2(allocations.reduce((s, a) => s + a.amount, 0)), receiptAccountCode: accountCode,
      entryDate: await calendarDate(client), description: `سداد حساب ${folio.folio_no} — ${folio.payer_name} (${payMethodLabel || 'نقدي'})`, allocations, cashierId, createdBy: user.id,
    });
  }
  if (left > CENT) {
    if (noAdvance) throw new ApiError(400, `المبلغ يزيد عن المستحق بمقدار ${left}`);
    if (folio.status !== 'open') throw new ApiError(409, 'الحساب مُغلق — لا يمكن قبول عربون عليه');
    if (accountCode !== '1000') throw new ApiError(400, 'الدفعة المقدمة تُسجَّل على صندوق (نقدي/شبكة/تحويل) كبقية العرابين في النظام');
    advance = await dep.recordAdvanceDeposit(client, {
      refType: FOLIO_REF, refId: folioId, customerEntityId: folio.payer_entity_id, amount: left, payMethodLabel, cashierId, createdBy: user.id,
      company: await companyWithVat(client), note: `عربون حساب ${folio.folio_no}`, taxable: await isFolioTaxable(client, folio),
    });
  }
  return { receipt, advance };
}
async function companyWithVat(client) {
  const company = await getCompany(client);
  if (!company?.vat_number) throw new ApiError(400, 'يرجى إدخال الرقم الضريبي في الإعدادات أولاً');
  return company;
}
/** ضريبة العربون تتبع معاملة نوع الغرفة المحجوزة (البند الرئيسي الذي يُدفع العربون عنه). */
async function isFolioTaxable(client, folio) {
  const { rows } = await client.query(
    'SELECT t.tax_treatment FROM hotel_stays s JOIN hotel_room_types t ON t.id = s.room_type_id WHERE s.booking_id = $1 AND ($2 IS NULL OR s.id = $2) ORDER BY s.created_at LIMIT 1',
    [folio.booking_id, folio.stay_id]
  );
  return rows[0]?.tax_treatment === 'taxable';
}

// ---------- الفاتورة ----------
/** فاتورة ضريبية واحدة لكل بنود حساب أو عدة حسابات للدافع نفسه (الفاتورة المجمّعة للشركة)، ثم
 * تسوية عرابينها عليها. تُعيد null إن لم يوجد ما يُفوتَر. */
async function issueInvoice(client, { folioIds, cashierId, isFullTaxInvoice, user }) {
  if (!cashierId) throw new ApiError(400, 'يرجى اختيار الصندوق/الكاشير');
  const folios = [];
  for (const id of [...new Set(folioIds)]) folios.push(await getOpenFolio(client, id));
  if (folios.length === 0) throw new ApiError(400, 'لم يُحدَّد أي حساب');
  const payerId = folios[0].payer_entity_id;
  if (folios.some((f) => f.payer_entity_id !== payerId)) throw new ApiError(400, 'الفاتورة المجمّعة لحسابات دافع واحد فقط');
  const { rows: charges } = await client.query(
    `SELECT * FROM hotel_folio_charges WHERE folio_id = ANY($1::uuid[]) AND invoice_id IS NULL AND voided_at IS NULL ORDER BY charge_date, created_at`, [folios.map((f) => f.id)]
  );
  if (charges.length === 0) return null;

  const company = await companyWithVat(client);
  const { rows: payerRows } = await client.query('SELECT * FROM subledger_entities WHERE id = $1', [payerId]);
  const payer = payerRows[0];
  const full = isFullTaxInvoice != null ? !!isFullTaxInvoice : !!payer.extra?.vatNumber;
  if (full) assertFullTaxInvoiceCustomer(payer);

  const sum = (key) => round2(charges.reduce((s, c) => s + Number(c[key]), 0));
  const [subtotal, vat, total] = [sum('net_amount'), sum('vat_amount'), sum('total_amount')];
  if (total < -CENT) throw new ApiError(400, 'صافي البنود سالب');
  // لا تاريخ قيد يسبق البنود التي يُفوترها: قد يكون اليوم الفندقي أُقفل وتقدّم على تاريخ اليوم.
  const today = await calendarDate(client);
  const businessDate = charges.reduce((max, c) => (c.charge_date > max ? c.charge_date : max), today);
  const isoTs = new Date().toISOString();
  const number = await dep.nextInvoiceNumber(client);
  const arAccount = await getAccountByCode(client, '1100');

  let entry = null;
  if (total > CENT) {
    const lines = [{ accountId: arAccount.id, debit: total, credit: 0, entityId: payerId }];
    if (subtotal > 0) lines.push({ accountId: (await getAccountByCode(client, '1130')).id, debit: 0, credit: subtotal });
    if (vat > 0) lines.push({ accountId: (await getAccountByCode(client, '2100')).id, debit: 0, credit: vat });
    entry = await postJournalEntry(client, {
      entryDate: businessDate, description: `فاتورة إقامة #${number} — ${payer.name} (${folios.map((f) => f.folio_no).join('، ')})`,
      reference: number, sourceType: 'hotel_invoice', sourceId: folios[0].id, createdBy: user.id, lines,
    });
  }
  const { rows: invRows } = await client.query(
    `INSERT INTO pos_invoices (number, issued_at, business_date, cashier_id, pay_method_label, pay_account_id, pay_entity_id,
       subtotal, vat, total, qr_base64, journal_entry_id, created_by, invoice_kind, customer_id, is_full_tax_invoice, due_date, order_type, order_source, order_note)
     VALUES ($1,$2,$3,$4,'آجل - حساب نزيل',$5,$6,$7,$8,$9,$10,$11,$12,'sale',$6,$13,$14,'إقامة فندقية','فندق',$15) RETURNING *`,
    [number, isoTs, businessDate, cashierId, arAccount.id, payerId, subtotal, vat, total, dep.buildZatcaQR(company.name, company.vat_number, isoTs, total, vat),
      entry?.id || null, user.id, full, dueDateFromTerms(businessDate, payer.extra?.paymentTerms || 'cash'), folios.map((f) => f.folio_no).join('، ')]
  );
  const invoice = invRows[0];
  await insertInvoiceLines(client, invoice.id, charges);
  await client.query('UPDATE hotel_folio_charges SET invoice_id = $1 WHERE id = ANY($2::uuid[])', [invoice.id, charges.map((c) => c.id)]);

  let depositSettled = 0;
  for (const f of folios) {
    const s = await dep.settleAdvanceDeposit(client, { refType: FOLIO_REF, refId: f.id, invoiceId: invoice.id, invoiceTotal: round2(total - depositSettled), createdBy: user.id });
    depositSettled = round2(depositSettled + (s?.settledTotal || 0));
  }
  return { ...invoice, subtotal, vat, total, depositSettled };
}

/** سطور pos_invoice_lines لتعمل كل شاشات وتقارير الفواتير العامة. الخصم يُدمَج في بنده (الكمية فيها
 * موجبة إلزاماً)، وبنود السعر نفسه تُجمَع. التفصيل الكامل ليلة بليلة يبقى في hotel_folio_charges. */
async function insertInvoiceLines(client, invoiceId, charges) {
  const groups = new Map();
  for (const c of charges.filter((x) => !x.discount_of_charge_id)) {
    const total = round2(charges.filter((d) => d.discount_of_charge_id === c.id).reduce((s, d) => s + Number(d.total_amount), Number(c.total_amount)));
    const perUnit = round2(total / Number(c.qty));
    const exact = Math.abs(round2(perUnit * Number(c.qty)) - total) < CENT;
    const [qty, price] = exact ? [Number(c.qty), perUnit] : [1, total];
    const key = [c.item_id, price, c.tax_treatment].join('|');
    const g = groups.get(key) || { itemId: c.item_id, price, taxable: c.tax_treatment === 'taxable', qty: 0 };
    g.qty += qty;
    groups.set(key, g);
  }
  for (const g of groups.values()) {
    await client.query('INSERT INTO pos_invoice_lines (invoice_id, item_id, qty, entered_qty, unit_price, taxable) VALUES ($1,$2,$3,$3,$4,$5)', [invoiceId, g.itemId, g.qty, g.price, g.taxable]);
  }
}

// ---------- الإغلاق ----------
async function closeFolio(client, { folioId, transferToCredit, cashierId, user }) {
  await getOpenFolio(client, folioId);
  let summary = await folioSummary(client, folioId);
  if (Math.abs(summary.unbilled) > CENT || summary.charges.some((c) => !c.invoice_id && !c.voided_at)) throw new ApiError(409, 'على الحساب بنود غير مفوترة — أصدر الفاتورة أولاً');
  if (summary.depositHeld > CENT) {
    // عربون زاد عن الفاتورة: مال النزيل، يُرَد كاملاً (لا سياسة إلغاء هنا — الإقامة تمّت).
    await dep.cancelAdvanceDeposit(client, { refType: FOLIO_REF, refId: folioId, policy: 'full_refund', cashierId, reason: 'رد الزائد من العربون عند المغادرة', createdBy: user.id });
    summary = await folioSummary(client, folioId);
  }
  let status = 'closed';
  if (Math.abs(summary.balance) > CENT) {
    if (!transferToCredit) throw new ApiError(409, `رصيد الحساب ${summary.balance} — لا يُغلق إلا بالسداد أو بالتحويل لحساب آجل`);
    await requirePermissionFor(client, user, 'hotel_folio_credit_transfer', 'تحويل الرصيد لحساب آجل يحتاج صلاحية');
    await assertCreditLimit(client, summary.payer_entity_id, user);
    status = 'transferred';
  }
  await client.query('UPDATE hotel_folios SET status=$1, closed_at=now(), closed_by=$2 WHERE id=$3', [status, user.id, folioId]);
  return { folioId, status, transferredAmount: status === 'transferred' ? summary.balance : 0 };
}
/** الحد الائتماني (extra.creditLimit الموجود على بطاقة العميل). صفر/فارغ = بلا حد مضبوط. الرصيد
 * المفحوص يشمل الفاتورة الحالية لأنها رُحِّلت على 1100 قبل الإغلاق. */
async function assertCreditLimit(client, entityId, user) {
  const { rows } = await client.query('SELECT name, extra FROM subledger_entities WHERE id = $1', [entityId]);
  const limit = Number(rows[0].extra?.creditLimit) || 0;
  if (!(limit > 0)) return;
  const { debit, credit } = await accountBalance(client, { accountId: (await getAccountByCode(client, '1100')).id, entityId });
  const balance = round2(debit - credit);
  if (balance > limit + CENT) {
    await requirePermissionFor(client, user, 'hotel_credit_limit_override', `رصيد "${rows[0].name}" (${balance}) يتجاوز حده الائتماني (${limit}) — يحتاج صلاحية تجاوز الحد`);
  }
}

/** فاتورة مجمّعة للشركة: فاتورة واحدة لعدة حجوزات ثم تحويلها كلها لحسابها الآجل. */
async function consolidatedInvoice(client, { folioIds, cashierId, isFullTaxInvoice, user }) {
  if (!Array.isArray(folioIds) || folioIds.length === 0) throw new ApiError(400, 'اختر حساباً واحداً على الأقل');
  const ids = [...new Set(folioIds)];
  for (const id of ids) {
    const f = await getOpenFolio(client, id);
    if (f.payer_type !== 'company') throw new ApiError(400, 'الفاتورة المجمّعة لحسابات الشركات فقط');
  }
  const invoice = await issueInvoice(client, { folioIds: ids, cashierId, isFullTaxInvoice, user });
  if (!invoice) throw new ApiError(400, 'لا توجد بنود غير مفوترة على الحسابات المحدَّدة');
  await requirePermissionFor(client, user, 'hotel_folio_credit_transfer', 'تحويل الرصيد لحساب آجل يحتاج صلاحية');
  await assertCreditLimit(client, invoice.customer_id, user);
  for (const id of ids) {
    const deposit = await dep.getOpenAdvanceDeposit(client, FOLIO_REF, id);
    if (deposit) await dep.cancelAdvanceDeposit(client, { refType: FOLIO_REF, refId: id, policy: 'full_refund', cashierId, reason: 'رد الزائد من العربون', createdBy: user.id });
  }
  await client.query("UPDATE hotel_folios SET status='transferred', closed_at=now(), closed_by=$1 WHERE id = ANY($2::uuid[])", [user.id, ids]);
  return invoice;
}

// ---------- الإشعار الدائن ----------
/** يعكس بنوداً مفوترة على حسابات إيرادها هي نفسها وضريبتها المحفوظة، كاملاً لكل بند مع خصومه. */
async function creditInvoice(client, { invoiceId, chargeIds, reason, user }) {
  if (!reason) throw new ApiError(400, 'سبب الإشعار الدائن مطلوب');
  const { rows: invRows } = await client.query("SELECT * FROM pos_invoices WHERE id = $1 AND doc_type = 'sale'", [invoiceId]);
  const original = invRows[0];
  if (!original) throw new ApiError(404, 'فاتورة غير موجودة');
  const { rows: all } = await client.query("SELECT * FROM hotel_folio_charges WHERE invoice_id = $1 AND kind != 'pos' AND credit_note_id IS NULL", [invoiceId]);
  const wanted = Array.isArray(chargeIds) && chargeIds.length ? new Set(chargeIds) : null;
  const charges = wanted ? all.filter((c) => wanted.has(c.id) || wanted.has(c.discount_of_charge_id)) : all;
  if (charges.length === 0) throw new ApiError(400, 'لا توجد بنود فندقية قابلة للعكس على هذه الفاتورة');

  const sum = (key) => round2(charges.reduce((s, c) => s + Number(c[key]), 0));
  const [subtotal, vat, total] = [sum('net_amount'), sum('vat_amount'), sum('total_amount')];
  if (!(total > CENT)) throw new ApiError(400, 'صافي البنود المحدَّدة صفر');
  const company = await companyWithVat(client);
  const entryDate = await calendarDate(client);
  const { rows: seq } = await client.query("UPDATE seq_counters SET value = value + 1 WHERE name = 'pos_credit_note_seq' RETURNING value AS n");
  const number = `CN-${String(seq[0].n).padStart(6, '0')}`;
  const byAccount = new Map();
  for (const c of charges) byAccount.set(c.account_id, round2((byAccount.get(c.account_id) || 0) + Number(c.net_amount)));
  const lines = [...byAccount].filter(([, net]) => net > 0).map(([accountId, net]) => ({ accountId, debit: net, credit: 0 }));
  if (vat > 0) lines.push({ accountId: (await getAccountByCode(client, '2100')).id, debit: vat, credit: 0 });
  lines.push({ accountId: original.pay_account_id, debit: 0, credit: total, entityId: original.pay_entity_id });
  const entry = await postJournalEntry(client, {
    entryDate, description: `إشعار دائن #${number} — فاتورة إقامة #${original.number} — ${reason}`, reference: number, sourceType: 'hotel_credit_note', sourceId: original.id, createdBy: user.id, lines,
  });
  const isoTs = new Date().toISOString();
  const { rows } = await client.query(
    `INSERT INTO pos_invoices (number, issued_at, business_date, doc_type, original_invoice_id, cashier_id, order_type, order_source, pay_method_label, pay_account_id, pay_entity_id,
       subtotal, vat, total, journal_entry_id, created_by, qr_base64, return_reason, customer_id)
     VALUES ($1,$2,$3,'credit_note',$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18) RETURNING *`,
    [number, isoTs, entryDate, original.id, original.cashier_id, original.order_type, original.order_source, original.pay_method_label, original.pay_account_id, original.pay_entity_id,
      subtotal, vat, total, entry.id, user.id, dep.buildZatcaQR(company.name, company.vat_number, isoTs, total, vat), reason, original.customer_id]
  );
  await insertInvoiceLines(client, rows[0].id, charges);
  await client.query('UPDATE hotel_folio_charges SET credit_note_id = $1 WHERE id = ANY($2::uuid[])', [rows[0].id, charges.map((c) => c.id)]);
  return { ...rows[0], original_invoice_number: original.number };
}

/** بيانات طباعة الفاتورة: بنودها ليلة بليلة. بلا أي رقم هوية — غير لازم على الفاتورة. */
async function invoicePrintData(client, invoiceId) {
  const { rows } = await client.query(
    `SELECT inv.*, o.number AS original_invoice_number, p.name AS payer_name, p.extra->>'vatNumber' AS payer_vat, p.extra->>'phone' AS payer_phone, p.extra->'address' AS payer_address
     FROM pos_invoices inv JOIN subledger_entities p ON p.id = inv.customer_id LEFT JOIN pos_invoices o ON o.id = inv.original_invoice_id WHERE inv.id = $1`, [invoiceId]
  );
  if (!rows[0]) throw new ApiError(404, 'فاتورة غير موجودة');
  const { rows: charges } = await client.query(
    `SELECT c.charge_date, c.kind, c.description, c.qty, c.net_amount, c.vat_amount, c.total_amount, c.tax_treatment, r.room_no, g.name AS guest_name
     FROM hotel_folio_charges c LEFT JOIN hotel_stays s ON s.id = c.stay_id LEFT JOIN hotel_rooms r ON r.id = s.room_id LEFT JOIN subledger_entities g ON g.id = s.guest_entity_id
     WHERE c.kind != 'pos' AND (c.invoice_id = $1 OR c.credit_note_id = $1) ORDER BY c.charge_date, c.created_at`, [invoiceId]
  );
  const { rows: settled } = await client.query('SELECT COALESCE(SUM(settled_total),0) AS t FROM deposit_settlements WHERE invoice_id = $1', [invoiceId]);
  const company = await getCompany(client);
  return {
    invoice: rows[0], charges, depositSettled: Number(settled[0].t),
    company: { name: company.name, vat_number: company.vat_number, address: company.address, phone: company.phone, logo: company.logo, commercial_registration: company.commercial_registration },
  };
}

module.exports = {
  CENT, FOLIO_REF, requirePermissionFor, createFolio, getFolio, getOpenFolio, routeFolio, postCharge, getStayForPosting, roomRevenueAccount, postNight, addServiceCharge, addUtilityCharge,
  addDiscount, voidCharge, moveCharge, checkoutToRoom, folioInvoices, folioSummary, listFolios, payFolio, companyWithVat, issueInvoice, closeFolio, consolidatedInvoice, creditInvoice,
  invoicePrintData, addDays, nextSku,
};
