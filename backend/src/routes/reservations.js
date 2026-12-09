const express = require('express');
const { pool, withTransaction } = require('../db/pool');
const { asyncHandler, ApiError } = require('../middleware/asyncHandler');
const { requireRole } = require('../middleware/auth');
const {
  recordDeposit, sumDeposits, deliverReservation, cancelReservation, loanItemsAtDelivery, returnLoanedItems,
} = require('../services/reservations');

const router = express.Router();
// Same gate as routes/pos.js: this is a POS sub-feature, accountants have no business here.
router.use(requireRole('admin', 'cashier'));
const adminOnly = requireRole('admin');

async function getCompany(client) {
  const { rows } = await client.query('SELECT * FROM companies ORDER BY created_at LIMIT 1');
  if (!rows[0]?.vat_number) throw new ApiError(400, 'يرجى إدخال الرقم الضريبي في الإعدادات أولاً');
  return rows[0];
}

async function loadReservationOr404(client, id) {
  const { rows } = await client.query('SELECT * FROM reservations WHERE id = $1', [id]);
  if (!rows[0]) throw new ApiError(404, 'حجز غير موجود');
  return rows[0];
}

async function fullReservation(client, reservation) {
  const [{ rows: lines }, { rows: payments }, { rows: loaned }, { rows: deliveries }, { rows: cancellations }, deposits] = await Promise.all([
    client.query(
      `SELECT rl.*, i.name AS item_name, i.unit AS item_unit FROM reservation_lines rl JOIN items i ON i.id = rl.item_id WHERE rl.reservation_id = $1`,
      [reservation.id]
    ),
    client.query(
      `SELECT rp.*, pi.number AS invoice_number, pi.qr_base64 FROM reservation_payments rp LEFT JOIN pos_invoices pi ON pi.id = rp.invoice_id
       WHERE rp.reservation_id = $1 ORDER BY rp.created_at`,
      [reservation.id]
    ),
    client.query(
      `SELECT rli.*, i.name AS item_name, i.unit AS item_unit FROM reservation_loaned_items rli JOIN items i ON i.id = rli.item_id
       WHERE rli.reservation_id = $1 ORDER BY rli.loaned_at`,
      [reservation.id]
    ),
    client.query(
      `SELECT rd.*, pi.number AS invoice_number, pi.qr_base64 FROM reservation_deliveries rd LEFT JOIN pos_invoices pi ON pi.id = rd.invoice_id WHERE rd.reservation_id = $1`,
      [reservation.id]
    ),
    client.query(`SELECT * FROM reservation_cancellations WHERE reservation_id = $1`, [reservation.id]),
    sumDeposits(client, reservation.id),
  ]);
  return { ...reservation, lines, payments, loanedItems: loaned, delivery: deliveries[0] || null, cancellation: cancellations[0] || null, depositsPaid: deposits.total };
}

router.get('/', asyncHandler(async (req, res) => {
  const { date, status, dateField } = req.query;
  const field = dateField === 'event' ? 'event_at' : 'delivery_at';
  const { rows } = await pool.query(
    `SELECT r.*, c.name AS customer_name, c.extra->>'phone' AS customer_phone, w.name AS warehouse_name
     FROM reservations r JOIN subledger_entities c ON c.id = r.customer_id
     LEFT JOIN subledger_entities w ON w.id = r.warehouse_id
     WHERE ($1::date IS NULL OR date(r.${field}) = $1) AND ($2::text IS NULL OR r.status = $2)
     ORDER BY r.${field} ASC NULLS LAST, r.created_at DESC`,
    [date || null, status || null]
  );
  res.json(rows);
}));

router.get('/dashboard', asyncHandler(async (req, res) => {
  const { rows: companyRows } = await pool.query('SELECT * FROM companies ORDER BY created_at LIMIT 1');
  const alertHours = Number(companyRows[0]?.reservation_unpaid_alert_hours ?? 48);
  const { rows } = await pool.query(
    `SELECT r.*, c.name AS customer_name, c.extra->>'phone' AS customer_phone
     FROM reservations r JOIN subledger_entities c ON c.id = r.customer_id
     WHERE r.status NOT IN ('delivered', 'cancelled') AND r.delivery_at IS NOT NULL
       AND date(r.delivery_at) <= date('now', '+7 day')
     ORDER BY r.delivery_at ASC`
  );
  const withPaid = await Promise.all(rows.map(async (r) => {
    const deposits = await sumDeposits(pool, r.id);
    return { ...r, depositsPaid: deposits.total };
  }));
  const todayStr = new Date().toISOString().slice(0, 10);
  const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  const hoursUntil = (iso) => (new Date(iso).getTime() - Date.now()) / 3600000;
  res.json({
    today: withPaid.filter((r) => r.delivery_at?.slice(0, 10) === todayStr),
    tomorrow: withPaid.filter((r) => r.delivery_at?.slice(0, 10) === tomorrow),
    thisWeek: withPaid,
    unpaidApproaching: withPaid.filter((r) => r.depositsPaid < Number(r.total) - 0.01 && hoursUntil(r.delivery_at) <= alertHours && hoursUntil(r.delivery_at) >= 0),
  });
}));

router.get('/loans/outstanding', adminOnly, asyncHandler(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT rli.*, i.name AS item_name, i.unit AS item_unit, r.reservation_no, c.name AS customer_name, c.extra->>'phone' AS customer_phone
     FROM reservation_loaned_items rli
     JOIN items i ON i.id = rli.item_id
     JOIN reservations r ON r.id = rli.reservation_id
     JOIN subledger_entities c ON c.id = r.customer_id
     WHERE rli.status = 'out'
     ORDER BY rli.loaned_at`
  );
  res.json(rows);
}));

router.get('/:id', asyncHandler(async (req, res) => {
  const reservation = await loadReservationOr404(pool, req.params.id);
  res.json(await fullReservation(pool, reservation));
}));

router.post('/', asyncHandler(async (req, res) => {
  const { customerId, eventAt, eventType, deliveryAt, deliveryType, deliveryLocation, warehouseId, note, lines } = req.body;
  if (!customerId) throw new ApiError(400, 'العميل مطلوب');
  if (!Array.isArray(lines) || lines.length === 0) throw new ApiError(400, 'أضف صنفاً واحداً على الأقل');

  const result = await withTransaction(async (client) => {
    const { rows: seqRows } = await client.query("UPDATE seq_counters SET value = value + 1 WHERE name = 'reservation_seq' RETURNING value AS n");
    const reservationNo = `RSV-${String(seqRows[0].n).padStart(5, '0')}`;

    let subtotal = 0, vat = 0;
    const lineRows = lines.map((l) => {
      const qty = Number(l.qty);
      const unitPrice = Number(l.unitPrice);
      const taxable = l.taxable !== false;
      const lineTotal = qty * unitPrice;
      const lineVat = taxable ? lineTotal - (lineTotal / 1.15) : 0;
      subtotal += lineTotal - lineVat;
      vat += lineVat;
      return { itemId: l.itemId, qty, unitPrice, taxable, customizationNote: l.customizationNote || null };
    });

    const { rows: resRows } = await client.query(
      `INSERT INTO reservations (reservation_no, customer_id, event_at, event_type, delivery_at, delivery_type, delivery_location,
         warehouse_id, note, subtotal, vat, total, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *`,
      [reservationNo, customerId, eventAt || null, eventType || null, deliveryAt || null, deliveryType === 'delivery' ? 'delivery' : 'pickup',
        deliveryLocation || null, warehouseId || null, note || null, subtotal, vat, subtotal + vat, req.user.id]
    );
    const reservation = resRows[0];
    for (const l of lineRows) {
      await client.query(
        `INSERT INTO reservation_lines (reservation_id, item_id, qty, unit_price, taxable, customization_note) VALUES ($1,$2,$3,$4,$5,$6)`,
        [reservation.id, l.itemId, l.qty, l.unitPrice, l.taxable, l.customizationNote]
      );
    }
    return reservation;
  });
  res.status(201).json(await fullReservation(pool, result));
}));

function assertEditable(reservation, req) {
  if (req.user.role === 'admin') return;
  if (['delivered', 'cancelled'].includes(reservation.status)) {
    throw new ApiError(403, 'لا يمكن تعديل الحجز بعد تسليمه أو إلغائه');
  }
}

router.put('/:id', asyncHandler(async (req, res) => {
  const { eventAt, eventType, deliveryAt, deliveryType, deliveryLocation, warehouseId, note, status, lines } = req.body;
  const result = await withTransaction(async (client) => {
    const reservation = await loadReservationOr404(client, req.params.id);
    assertEditable(reservation, req);
    let subtotal = Number(reservation.subtotal), vat = Number(reservation.vat);
    if (Array.isArray(lines)) {
      await client.query('DELETE FROM reservation_lines WHERE reservation_id = $1', [reservation.id]);
      subtotal = 0; vat = 0;
      for (const l of lines) {
        const qty = Number(l.qty);
        const unitPrice = Number(l.unitPrice);
        const taxable = l.taxable !== false;
        const lineTotal = qty * unitPrice;
        const lineVat = taxable ? lineTotal - (lineTotal / 1.15) : 0;
        subtotal += lineTotal - lineVat;
        vat += lineVat;
        await client.query(
          `INSERT INTO reservation_lines (reservation_id, item_id, qty, unit_price, taxable, customization_note) VALUES ($1,$2,$3,$4,$5,$6)`,
          [reservation.id, l.itemId, qty, unitPrice, taxable, l.customizationNote || null]
        );
      }
    }
    const validStatuses = ['new', 'confirmed', 'preparing', 'ready'];
    const nextStatus = status && validStatuses.includes(status) ? status : reservation.status;
    const { rows } = await client.query(
      `UPDATE reservations SET event_at=$1, event_type=$2, delivery_at=$3, delivery_type=$4, delivery_location=$5,
         warehouse_id=$6, note=$7, subtotal=$8, vat=$9, total=$10, status=$11, updated_at=now() WHERE id=$12 RETURNING *`,
      [eventAt ?? reservation.event_at, eventType ?? reservation.event_type, deliveryAt ?? reservation.delivery_at,
        deliveryType === 'delivery' ? 'delivery' : (deliveryType === 'pickup' ? 'pickup' : reservation.delivery_type),
        deliveryLocation ?? reservation.delivery_location, warehouseId ?? reservation.warehouse_id, note ?? reservation.note,
        subtotal, vat, subtotal + vat, nextStatus, reservation.id]
    );
    return rows[0];
  });
  res.json(await fullReservation(pool, result));
}));

router.post('/:id/payments', asyncHandler(async (req, res) => {
  const { amount, payMethodLabel, cashierId } = req.body;
  const result = await withTransaction(async (client) => {
    const reservation = await loadReservationOr404(client, req.params.id);
    if (['delivered', 'cancelled'].includes(reservation.status)) throw new ApiError(400, 'لا يمكن إضافة دفعة لحجز مُسلَّم أو ملغى');
    const company = await getCompany(client);
    const r = await recordDeposit(client, { reservation, amount: Number(amount), payMethodLabel, cashierId, createdBy: req.user.id, company });
    if (reservation.status === 'new') {
      await client.query(`UPDATE reservations SET status = 'confirmed', updated_at = now() WHERE id = $1`, [reservation.id]);
    }
    return r;
  });
  res.status(201).json(result);
}));

router.post('/:id/deliver', asyncHandler(async (req, res) => {
  const { cashierId, loans } = req.body;
  const result = await withTransaction(async (client) => {
    const reservation = await loadReservationOr404(client, req.params.id);
    if (['delivered', 'cancelled'].includes(reservation.status)) throw new ApiError(400, 'الحجز مُسلَّم أو ملغى بالفعل');
    const company = await getCompany(client);
    const { rows: lines } = await client.query('SELECT * FROM reservation_lines WHERE reservation_id = $1', [reservation.id]);
    const delivery = await deliverReservation(client, { reservation, lines, cashierId, createdBy: req.user.id, company });
    let loan = { totalDeposit: 0, entry: null };
    if (Array.isArray(loans) && loans.length > 0) {
      loan = await loanItemsAtDelivery(client, { reservation, loans, cashierId, createdBy: req.user.id });
    }
    return { delivery, loan };
  });
  res.json(result);
}));

router.post('/:id/cancel', adminOnly, asyncHandler(async (req, res) => {
  const { policy, cashierId, reason } = req.body;
  const result = await withTransaction(async (client) => {
    const reservation = await loadReservationOr404(client, req.params.id);
    if (['delivered', 'cancelled'].includes(reservation.status)) throw new ApiError(400, 'الحجز مُسلَّم أو ملغى بالفعل');
    const { rows: companyRows } = await client.query('SELECT * FROM companies ORDER BY created_at LIMIT 1');
    const company = companyRows[0];
    const finalPolicy = policy || company.reservation_cancellation_policy;
    return cancelReservation(client, { reservation, policy: finalPolicy, cashierId, reason, createdBy: req.user.id, company });
  });
  res.json(result);
}));

router.post('/:id/loaned-items/return', asyncHandler(async (req, res) => {
  const { returns, cashierId } = req.body;
  if (!Array.isArray(returns) || returns.length === 0) throw new ApiError(400, 'أدخل الأصناف المُرجَعة');
  const result = await withTransaction(async (client) => {
    const reservation = await loadReservationOr404(client, req.params.id);
    return returnLoanedItems(client, { reservation, returns, cashierId, createdBy: req.user.id });
  });
  res.json(result);
}));

module.exports = router;
