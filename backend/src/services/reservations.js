const { ApiError } = require('../middleware/asyncHandler');
const { postJournalEntry } = require('./accounting');
const { getAccountByCode, issueStock } = require('./inventory');
const { computeBusinessDate } = require('./businessDay');
const { getBomMap } = require('./production');
// The cancellation refund/forfeit ratio is one of the two pure formulas extracted into
// services/deposits.js (common-foundations Phase 4) so sales_orders/work_orders can reuse the
// exact same cancellation-policy accounting — imported here instead of repeated inline so
// there is exactly one copy of it. (The VAT-inclusive split is NOT imported here: deposits.js's
// copy rounds to 2dp — the correct practice the new generic engine uses — while this function
// keeps its original unrounded inline computation so stored values stay byte-identical to
// before this extraction.) Every other part of this file (table writes, delivery's BOM-aware
// stock issuance, invoicing) is untouched.
const { cancellationRefundRatio } = require('./deposits');

// ---------- ZATCA Phase-1 QR (TLV + Base64) — identical to routes/pos.js's own copy, kept
// separate since neither module exports it and duplicating four lines is simpler than
// threading a new export through pos.js for a single shared helper. ----------
function toTLV(tag, value) {
  const valBytes = Buffer.from(String(value), 'utf8');
  return Buffer.concat([Buffer.from([tag, valBytes.length]), valBytes]);
}
function buildZatcaQR(sellerName, vatNumber, isoTimestamp, total, vatAmount) {
  const buf = Buffer.concat([
    toTLV(1, sellerName || '-'),
    toTLV(2, vatNumber || '-'),
    toTLV(3, isoTimestamp),
    toTLV(4, total.toFixed(2)),
    toTLV(5, vatAmount.toFixed(2)),
  ]);
  return buf.toString('base64');
}

async function nextInvoiceNumber(client) {
  const { rows } = await client.query("UPDATE seq_counters SET value = value + 1 WHERE name = 'pos_invoice_seq' RETURNING value AS n");
  return String(rows[0].n).padStart(6, '0');
}

/**
 * Every advance payment (the deposit at booking, and any later instalment) is its own
 * simplified tax invoice — ZATCA treats VAT as due when payment is received, not when goods
 * are delivered — posted as: Dr cash/till (gross) / Cr 2200 unearned-deposit liability (net) /
 * Cr 2100 VAT payable (vat). Not revenue yet: the business owes either the goods or a refund.
 */
async function recordDeposit(client, { reservation, amount, payMethodLabel, cashierId, createdBy, company }) {
  if (!(amount > 0)) throw new ApiError(400, 'قيمة الدفعة يجب أن تكون أكبر من صفر');
  if (!cashierId) throw new ApiError(400, 'يرجى اختيار الصندوق/الكاشير المستلم للدفعة');
  // Deposits must never sum past the reservation's total: delivery's revenue entry credits
  // revenue at exactly the reservation subtotal, so a deposits.net beyond it would leave the
  // 2200 debit line larger than everything it's matched against — an unbalanced journal entry.
  const existingDeposits = await sumDeposits(client, reservation.id);
  if (existingDeposits.total + amount > Number(reservation.total) + 0.01) {
    throw new ApiError(400, 'قيمة الدفعة تتجاوز المتبقي من إجمالي الحجز');
  }
  const cashAccount = await getAccountByCode(client, '1000');
  const liabilityAccount = await getAccountByCode(client, '2200');
  const vatAccount = await getAccountByCode(client, '2100');

  // NOTE: kept exactly as the original inline (unrounded) computation — NOT routed through
  // services/deposits.js's splitVatInclusive (which rounds to 2dp, the correct practice the
  // new generic engine uses) — specifically so this function's stored values are byte-identical
  // to before the Phase-4 extraction. See services/deposits.js's header comment.
  const vatAmount = amount - (amount / 1.15);
  const netAmount = amount - vatAmount;

  const now = new Date();
  const isoTs = now.toISOString();
  const businessDate = computeBusinessDate(now, company.business_day_start_hour);
  const qrBase64 = buildZatcaQR(company.name, company.vat_number, isoTs, amount, vatAmount);

  const entry = await postJournalEntry(client, {
    entryDate: businessDate,
    description: `دفعة مقدمة - حجز ${reservation.reservation_no}`,
    sourceType: 'reservation_deposit',
    sourceId: reservation.id,
    createdBy,
    lines: [
      { accountId: cashAccount.id, debit: amount, credit: 0, entityId: cashierId },
      { accountId: liabilityAccount.id, debit: 0, credit: netAmount },
      { accountId: vatAccount.id, debit: 0, credit: vatAmount },
    ],
  });

  const number = await nextInvoiceNumber(client);
  const { rows: invRows } = await client.query(
    `INSERT INTO pos_invoices (number, issued_at, business_date, cashier_id, pay_method_label, pay_account_id, pay_entity_id,
       subtotal, vat, total, qr_base64, journal_entry_id, created_by, invoice_kind, reservation_id, customer_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'reservation_deposit',$14,$15) RETURNING *`,
    [number, isoTs, businessDate, cashierId, payMethodLabel || 'نقدي', cashAccount.id, cashierId,
      netAmount, vatAmount, amount, qrBase64, entry.id, createdBy, reservation.id, reservation.customer_id]
  );
  const invoice = invRows[0];

  const { rows: payRows } = await client.query(
    `INSERT INTO reservation_payments (reservation_id, amount, pay_method_label, pay_account_id, pay_entity_id, invoice_id, journal_entry_id, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
    [reservation.id, amount, payMethodLabel || 'نقدي', cashAccount.id, cashierId, invoice.id, entry.id, createdBy]
  );

  return { payment: payRows[0], invoice };
}

/** Sum of every deposit invoice's own stored subtotal/vat/total — exact, since it reuses the
 * figures already fixed at each deposit's own issue time rather than recomputing from amount. */
async function sumDeposits(client, reservationId) {
  const { rows } = await client.query(
    `SELECT COALESCE(SUM(pi.subtotal),0) AS net, COALESCE(SUM(pi.vat),0) AS vat, COALESCE(SUM(pi.total),0) AS total
     FROM reservation_payments rp JOIN pos_invoices pi ON pi.id = rp.invoice_id WHERE rp.reservation_id = $1`,
    [reservationId]
  );
  return { net: Number(rows[0].net), vat: Number(rows[0].vat), total: Number(rows[0].total) };
}

/**
 * Delivery: issues the stock (BOM-aware, exactly like a POS sale), posts one journal entry
 * that closes the deposit liability and recognises the *entire* sale's revenue in one go, and
 * collects/invoices whatever remains. VAT already recognised at deposit time is never
 * re-credited — only the remaining VAT (if any) is credited now — so the total VAT across the
 * deposit invoice(s) + this final invoice always equals exactly 15% of the full reservation,
 * counted once.
 */
async function deliverReservation(client, { reservation, lines, cashierId, createdBy, company }) {
  if (!reservation.warehouse_id) throw new ApiError(400, 'يرجى تحديد المستودع الذي سيُخصم منه التسليم أولاً');
  // Every pos_invoices row is attributed to a cashier (schema-enforced), even a fully-prepaid
  // delivery where no cash changes hands — the cashier here is whoever is handing the order over.
  if (!cashierId) throw new ApiError(400, 'يرجى اختيار الصندوق/الكاشير المسلِّم للطلب');
  const itemIds = [...new Set(lines.map((l) => l.item_id))];
  const { rows: itemRows } = await client.query('SELECT * FROM items WHERE id = ANY($1::uuid[])', [itemIds]);
  const itemsById = new Map(itemRows.map((i) => [i.id, i]));
  const bomByItem = await getBomMap(client, itemIds);
  const moveDate = new Date().toISOString().slice(0, 10);

  let cogsTotal = 0;
  for (const line of lines) {
    const item = itemsById.get(line.item_id);
    if (!item || !item.is_stock_tracked) continue;
    const qty = Number(line.qty);
    const bom = bomByItem.get(line.item_id);
    if (bom) {
      for (const comp of bom.components) {
        const compQty = (comp.qty * qty) / bom.outputQty;
        const stock = await issueStock(client, {
          itemId: comp.componentItemId, warehouseId: reservation.warehouse_id, qty: compQty, moveDate,
          note: `تسليم حجز ${reservation.reservation_no}`, refType: 'reservation_delivery', refId: reservation.id, createdBy,
        });
        cogsTotal += stock.unitCost * compQty;
      }
    } else {
      const stock = await issueStock(client, {
        itemId: item.id, warehouseId: reservation.warehouse_id, qty, moveDate,
        note: `تسليم حجز ${reservation.reservation_no}`, refType: 'reservation_delivery', refId: reservation.id, createdBy,
      });
      cogsTotal += stock.unitCost * qty;
    }
  }

  const deposits = await sumDeposits(client, reservation.id);
  const remainingSubtotal = Math.max(0, Number(reservation.subtotal) - deposits.net);
  const remainingVat = Math.max(0, Number(reservation.vat) - deposits.vat);
  const remainingTotal = remainingSubtotal + remainingVat;

  const liabilityAccount = await getAccountByCode(client, '2200');
  const revenueAccount = await getAccountByCode(client, '4000');
  const vatAccount = await getAccountByCode(client, '2100');
  const cashAccount = await getAccountByCode(client, '1000');

  const revenueLines = [];
  if (deposits.net > 0) revenueLines.push({ accountId: liabilityAccount.id, debit: deposits.net, credit: 0 });
  if (remainingTotal > 0) {
    revenueLines.push({ accountId: cashAccount.id, debit: remainingTotal, credit: 0, entityId: cashierId });
  }
  revenueLines.push({ accountId: revenueAccount.id, debit: 0, credit: Number(reservation.subtotal) });
  if (remainingVat > 0) revenueLines.push({ accountId: vatAccount.id, debit: 0, credit: remainingVat });

  const revenueEntry = await postJournalEntry(client, {
    entryDate: moveDate,
    description: `تسليم حجز ${reservation.reservation_no} — إثبات الإيراد`,
    sourceType: 'reservation_delivery_revenue',
    sourceId: reservation.id,
    createdBy,
    lines: revenueLines,
  });

  let cogsEntry = null;
  if (cogsTotal > 0) {
    const cogsAccount = await getAccountByCode(client, '5000');
    const invAccount = await getAccountByCode(client, '1200');
    cogsEntry = await postJournalEntry(client, {
      entryDate: moveDate,
      description: `تكلفة البضاعة المسلَّمة - حجز ${reservation.reservation_no}`,
      sourceType: 'reservation_delivery_cogs',
      sourceId: reservation.id,
      createdBy,
      lines: [
        { accountId: cogsAccount.id, debit: cogsTotal, credit: 0 },
        { accountId: invAccount.id, debit: 0, credit: cogsTotal, entityId: reservation.warehouse_id },
      ],
    });
  }

  const now = new Date();
  const isoTs = now.toISOString();
  const businessDate = computeBusinessDate(now, company.business_day_start_hour);
  const qrBase64 = buildZatcaQR(company.name, company.vat_number, isoTs, remainingTotal, remainingVat);
  const number = await nextInvoiceNumber(client);
  const { rows: invRows } = await client.query(
    `INSERT INTO pos_invoices (number, issued_at, business_date, warehouse_id, cashier_id, pay_method_label, pay_account_id, pay_entity_id,
       subtotal, vat, total, cogs_total, qr_base64, journal_entry_id, cogs_entry_id, created_by,
       invoice_kind, reservation_id, customer_id, reservation_full_total, reservation_deposits_total)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,'reservation_final',$17,$18,$19,$20) RETURNING *`,
    [number, isoTs, businessDate, reservation.warehouse_id, cashierId || null, remainingTotal > 0 ? 'نقدي' : 'مدفوع مسبقاً',
      cashAccount.id, cashierId || null, remainingSubtotal, remainingVat, remainingTotal, cogsTotal, qrBase64,
      revenueEntry.id, cogsEntry?.id || null, createdBy, reservation.id, reservation.customer_id,
      reservation.total, deposits.total]
  );
  const invoice = invRows[0];
  for (const l of lines) {
    await client.query(
      `INSERT INTO pos_invoice_lines (invoice_id, item_id, qty, unit_price, taxable, unit_cost) VALUES ($1,$2,$3,$4,$5,0)`,
      [invoice.id, l.item_id, l.qty, l.unit_price, l.taxable]
    );
  }

  const { rows: delRows } = await client.query(
    `INSERT INTO reservation_deliveries (reservation_id, remaining_amount, pay_method_label, pay_account_id, pay_entity_id,
       invoice_id, revenue_entry_id, cogs_entry_id, cogs_total, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
    [reservation.id, remainingTotal, remainingTotal > 0 ? 'نقدي' : null, cashAccount.id, cashierId || null,
      invoice.id, revenueEntry.id, cogsEntry?.id || null, cogsTotal, createdBy]
  );

  await client.query(`UPDATE reservations SET status = 'delivered', delivered_at = now(), updated_at = now() WHERE id = $1`, [reservation.id]);

  return { delivery: delRows[0], invoice, cogsTotal, remainingTotal };
}

/**
 * Three admin-configurable policies, all expressed in terms of the deposits already received
 * (never the reservation's un-paid total, since nothing beyond the deposit was ever owed yet):
 * - full_refund: everything (net + VAT) goes back; nothing retained.
 * - forfeit: nothing goes back; the whole net amount becomes other income. The VAT portion
 *   stays payable in 2100 rather than being reversed — money was collected and not returned,
 *   so ZATCA still treats it as consideration for a (now cancelled-in-lieu-of-penalty) supply.
 * - partial_refund: split by reservation_cancellation_forfeit_percent, same VAT treatment as
 *   above applied only to the forfeited share.
 */
async function cancelReservation(client, { reservation, policy, cashierId, reason, createdBy, company }) {
  const deposits = await sumDeposits(client, reservation.id);
  const liabilityAccount = await getAccountByCode(client, '2200');
  const vatAccount = await getAccountByCode(client, '2100');
  const otherRevenueAccount = await getAccountByCode(client, '4900');
  const cashAccount = await getAccountByCode(client, '1000');

  const refundRatio = cancellationRefundRatio(policy, company.reservation_cancellation_forfeit_percent);

  const refundNet = deposits.net * refundRatio;
  const refundVat = deposits.vat * refundRatio;
  const refundTotal = refundNet + refundVat;
  const forfeitedNet = deposits.net - refundNet;

  const lines = [];
  if (deposits.net > 0) lines.push({ accountId: liabilityAccount.id, debit: deposits.net, credit: 0 });
  if (refundVat > 0) lines.push({ accountId: vatAccount.id, debit: refundVat, credit: 0 });
  if (refundTotal > 0) {
    if (!cashierId) throw new ApiError(400, 'يرجى اختيار الصندوق/الكاشير لصرف الاسترداد');
    lines.push({ accountId: cashAccount.id, debit: 0, credit: refundTotal, entityId: cashierId });
  }
  if (forfeitedNet > 0) lines.push({ accountId: otherRevenueAccount.id, debit: 0, credit: forfeitedNet });

  let entry = null;
  if (lines.length > 0 && deposits.net > 0) {
    entry = await postJournalEntry(client, {
      entryDate: new Date().toISOString().slice(0, 10),
      description: `إلغاء حجز ${reservation.reservation_no} (${policy})`,
      sourceType: 'reservation_cancel',
      sourceId: reservation.id,
      createdBy,
      lines,
    });
  }

  await client.query(
    `INSERT INTO reservation_cancellations (reservation_id, policy_applied, deposits_total, refund_amount, forfeited_amount, reason,
       refund_pay_account_id, refund_pay_entity_id, journal_entry_id, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [reservation.id, policy, deposits.total, refundTotal, forfeitedNet, reason || null,
      cashAccount.id, cashierId || null, entry?.id || null, createdBy]
  );
  await client.query(`UPDATE reservations SET status = 'cancelled', cancelled_at = now(), updated_at = now() WHERE id = $1`, [reservation.id]);

  return { refundTotal, forfeitedNet, entry };
}

/** Deposits for loaned trays/tables/equipment are never revenue and never carry VAT — they
 * are refundable security, not consideration for a supply. */
async function loanItemsAtDelivery(client, { reservation, loans, cashierId, createdBy }) {
  if (!loans || loans.length === 0) return { totalDeposit: 0, entry: null };
  const totalDeposit = loans.reduce((s, l) => s + (Number(l.depositAmount) || 0), 0);
  for (const l of loans) {
    await client.query(
      `INSERT INTO reservation_loaned_items (reservation_id, item_id, qty_loaned, deposit_amount) VALUES ($1,$2,$3,$4)`,
      [reservation.id, l.itemId, Number(l.qty), Number(l.depositAmount) || 0]
    );
  }
  let entry = null;
  if (totalDeposit > 0) {
    if (!cashierId) throw new ApiError(400, 'يرجى اختيار الصندوق/الكاشير لاستلام التأمين');
    const cashAccount = await getAccountByCode(client, '1000');
    const depositLiabilityAccount = await getAccountByCode(client, '2300');
    entry = await postJournalEntry(client, {
      entryDate: new Date().toISOString().slice(0, 10),
      description: `تأمين معدات مستعارة - حجز ${reservation.reservation_no}`,
      sourceType: 'reservation_loan_deposit',
      sourceId: reservation.id,
      createdBy,
      lines: [
        { accountId: cashAccount.id, debit: totalDeposit, credit: 0, entityId: cashierId },
        { accountId: depositLiabilityAccount.id, debit: 0, credit: totalDeposit },
      ],
    });
  }
  return { totalDeposit, entry };
}

/** Refund = original deposit minus the damaged/lost share (prorated per unit); the retained
 * share becomes other income — compensation for damage/loss is outside VAT scope. */
async function returnLoanedItems(client, { reservation, returns, cashierId, createdBy }) {
  const cashAccount = await getAccountByCode(client, '1000');
  const depositLiabilityAccount = await getAccountByCode(client, '2300');
  const otherRevenueAccount = await getAccountByCode(client, '4900');

  let totalOriginalDeposit = 0, totalRefund = 0, totalRetained = 0;
  for (const r of returns) {
    const { rows } = await client.query(
      'SELECT * FROM reservation_loaned_items WHERE id = $1 AND reservation_id = $2', [r.loanedItemId, reservation.id]
    );
    const line = rows[0];
    if (!line) throw new ApiError(404, 'سطر استعارة غير موجود');
    const qtyReturned = Math.max(0, Number(r.qtyReturned) || 0);
    const qtyDamaged = Math.max(0, Number(r.qtyDamaged) || 0);
    const qtyLost = Math.max(0, Number(r.qtyLost) || 0);
    if (qtyReturned + qtyDamaged + qtyLost > Number(line.qty_loaned) + 1e-9) {
      throw new ApiError(400, 'الكمية المُعادة/التالفة/المفقودة أكبر من الكمية المستعارة');
    }
    const perUnitDeposit = Number(line.qty_loaned) > 0 ? Number(line.deposit_amount) / Number(line.qty_loaned) : 0;
    const retained = (qtyDamaged + qtyLost) * perUnitDeposit;
    const refund = Number(line.deposit_amount) - retained;
    totalOriginalDeposit += Number(line.deposit_amount);
    totalRetained += retained;
    totalRefund += refund;
    await client.query(
      `UPDATE reservation_loaned_items SET qty_returned = $1, qty_damaged = $2, qty_lost = $3, status = 'returned', returned_at = now() WHERE id = $4`,
      [qtyReturned, qtyDamaged, qtyLost, line.id]
    );
  }

  let entry = null;
  if (totalOriginalDeposit > 0) {
    const lines = [{ accountId: depositLiabilityAccount.id, debit: totalOriginalDeposit, credit: 0 }];
    if (totalRefund > 0) {
      if (!cashierId) throw new ApiError(400, 'يرجى اختيار الصندوق/الكاشير لصرف تأمين الإرجاع');
      lines.push({ accountId: cashAccount.id, debit: 0, credit: totalRefund, entityId: cashierId });
    }
    if (totalRetained > 0) lines.push({ accountId: otherRevenueAccount.id, debit: 0, credit: totalRetained });
    entry = await postJournalEntry(client, {
      entryDate: new Date().toISOString().slice(0, 10),
      description: `إرجاع معدات مستعارة - حجز ${reservation.reservation_no}`,
      sourceType: 'reservation_loan_return',
      sourceId: reservation.id,
      createdBy,
      lines,
    });
  }

  const { rows: refundRows } = await client.query(
    `INSERT INTO reservation_deposit_refunds (reservation_id, refund_amount, retained_amount, pay_account_id, pay_entity_id, journal_entry_id, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
    [reservation.id, totalRefund, totalRetained, cashAccount.id, cashierId || null, entry?.id || null, createdBy]
  );

  return { refund: refundRows[0], totalRefund, totalRetained, entry };
}

module.exports = {
  recordDeposit,
  sumDeposits,
  deliverReservation,
  cancelReservation,
  loanItemsAtDelivery,
  returnLoanedItems,
};
