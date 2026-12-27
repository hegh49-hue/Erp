// Common foundations, Phase 4 (final phase): a generic deposit engine any document (sales
// order, work order, ...) can call, generalizing services/reservations.js's existing deposit
// mechanism rather than inventing a new one — confirmed by re-reading that file fresh: it
// already implements advance deposits as a liability (2200) with VAT recognized at collection
// (2100), settled/prorated at delivery, a 3-way cancellation policy, and refundable
// security/borrow deposits (2300) with damage/loss proration crediting other income (4900).
//
// What is a true "extraction" here versus genuinely new: the two formulas below
// (splitVatInclusive, cancellationRefundRatio) are lifted verbatim from reservations.js's own
// recordDeposit/cancelReservation — reservations.js now imports and calls them instead of
// repeating the arithmetic inline, so reservation behaviour is byte-identical (proven by
// scripts/test-reservations.js re-running every existing reservation flow unchanged).
// reservations.js's own deliverReservation/loanItemsAtDelivery/returnLoanedItems are NOT
// touched or routed through this file: their table writes (reservation_payments,
// reservation_deliveries, reservation_loaned_items, ...) and, for delivery, BOM-aware stock
// issuance are reservation-specific and already working, so generalizing them would be a
// rewrite of working code for no behavioural gain. Everything below this point (the deposits/
// deposit_payments/deposit_settlements/deposit_cancellations/deposit_assets/deposit_refunds
// tables from migration 038) is new, polymorphic (ref_type/ref_id, the same convention
// work_orders introduced in migration 037) infrastructure that sales_orders/work_orders use
// directly, applying the SAME two formulas and the SAME accounting pattern.
const { ApiError } = require('../middleware/asyncHandler');
const { postJournalEntry } = require('./accounting');
const { getAccountByCode } = require('./inventory');
const { computeBusinessDate } = require('./businessDay');
const { round2 } = require('./money');

// ---------- pure formulas, extracted from reservations.js ----------

/** ZATCA: a collected amount is tax-inclusive; VAT is always 15% of the tax-exclusive (net)
 * amount, so net = amount / 1.15 and vat = amount - net. Identical to reservations.js's
 * recordDeposit inline math. */
function splitVatInclusive(amount) {
  const vatAmount = round2(amount - (amount / 1.15));
  const netAmount = round2(amount - vatAmount);
  return { netAmount, vatAmount };
}

/** The three admin-configurable cancellation policies, identical to reservations.js's
 * cancelReservation: full_refund (ratio 1), forfeit (ratio 0), partial_refund
 * (1 - forfeit%/100). */
function cancellationRefundRatio(policy, forfeitPercent) {
  if (policy === 'full_refund') return 1;
  if (policy === 'forfeit') return 0;
  if (policy === 'partial_refund') return 1 - (Number(forfeitPercent) / 100);
  throw new ApiError(400, 'سياسة إلغاء غير صالحة');
}

// ---------- ZATCA Phase-1 QR + invoice numbering — same small, deliberately-duplicated helpers
// reservations.js keeps its own copy of (from routes/pos.js); duplicating four lines here is
// simpler than threading new exports through either module just for this. ----------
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

async function getOpenAdvanceDeposit(client, refType, refId) {
  const { rows } = await client.query(
    `SELECT * FROM deposits WHERE ref_type = $1 AND ref_id = $2 AND kind = 'advance' AND status = 'open'`,
    [refType, refId]
  );
  return rows[0] || null;
}

/** Same lookup as getOpenAdvanceDeposit but for any kind — used by the lease-security functions
 * below (kind='lease_security'), which otherwise need the exact same ref_type/ref_id lookup. */
async function getOpenDepositByRefAndKind(client, refType, refId, kind) {
  const { rows } = await client.query(
    `SELECT * FROM deposits WHERE ref_type = $1 AND ref_id = $2 AND kind = $3 AND status = 'open'`,
    [refType, refId, kind]
  );
  return rows[0] || null;
}

async function sumDepositPayments(client, depositId) {
  const { rows } = await client.query(
    `SELECT COALESCE(SUM(net_amount),0) AS net, COALESCE(SUM(vat_amount),0) AS vat, COALESCE(SUM(amount),0) AS total FROM deposit_payments WHERE deposit_id = $1`,
    [depositId]
  );
  return { net: Number(rows[0].net), vat: Number(rows[0].vat), total: Number(rows[0].total) };
}

async function sumDepositSettlements(client, depositId) {
  const { rows } = await client.query(
    `SELECT COALESCE(SUM(settled_net),0) AS net, COALESCE(SUM(settled_vat),0) AS vat, COALESCE(SUM(settled_total),0) AS total FROM deposit_settlements WHERE deposit_id = $1`,
    [depositId]
  );
  return { net: Number(rows[0].net), vat: Number(rows[0].vat), total: Number(rows[0].total) };
}

/** Outstanding (collected-but-not-yet-settled-or-cancelled) balance of an advance deposit. */
async function remainingAdvanceBalance(client, depositId) {
  const totals = await sumDepositPayments(client, depositId);
  const settled = await sumDepositSettlements(client, depositId);
  return {
    net: round2(totals.net - settled.net),
    vat: round2(totals.vat - settled.vat),
    total: round2(totals.total - settled.total),
  };
}

/**
 * Collect an advance/pre-payment deposit against any document. Same formula and same invoice
 * mechanics as reservations.js's recordDeposit: Dr cash (gross) / Cr 2200 unearned-deposit
 * liability (net) / Cr 2100 VAT payable (vat), and its own simplified tax invoice issued
 * immediately (ZATCA treats VAT as due on receipt, not delivery). The invoice reuses
 * invoice_kind='reservation_deposit' — see migration 038's header comment for why that's safe
 * to reuse generically (routes/pos.js's own receipt-printing code already treats the label as
 * "a deposit invoice", not reservation-specific).
 */
async function recordAdvanceDeposit(client, { refType, refId, customerEntityId, amount, payMethodLabel, cashierId, createdBy, company, note, taxable = true }) {
  if (!(amount > 0)) throw new ApiError(400, 'قيمة الدفعة يجب أن تكون أكبر من صفر');
  if (!cashierId) throw new ApiError(400, 'يرجى اختيار الصندوق/الكاشير المستلم للدفعة');
  if (!customerEntityId) throw new ApiError(400, 'يرجى تحديد العميل');
  if (!refType || !refId) throw new ApiError(400, 'المرجع (نوع المستند ومعرّفه) مطلوب');

  let deposit = await getOpenAdvanceDeposit(client, refType, refId);
  if (!deposit) {
    const { rows } = await client.query(
      `INSERT INTO deposits (kind, ref_type, ref_id, customer_entity_id, note, created_by) VALUES ('advance',$1,$2,$3,$4,$5) RETURNING *`,
      [refType, refId, customerEntityId, note || null, createdBy]
    );
    deposit = rows[0];
  }

  // taxable=false: عربون لخدمة غير خاضعة (معفاة/صفرية/خارج النطاق) — لا تُستخرَج ضريبة من مبلغ
  // لن تحمل فاتورته النهائية ضريبة. الافتراضي true فيبقى كل مستدعٍ سابق كما هو تماماً.
  const { netAmount, vatAmount } = taxable ? splitVatInclusive(amount) : { netAmount: round2(amount), vatAmount: 0 };
  const cashAccount = await getAccountByCode(client, '1000');
  const liabilityAccount = await getAccountByCode(client, '2200');
  const vatAccount = await getAccountByCode(client, '2100');

  const now = new Date();
  const isoTs = now.toISOString();
  const businessDate = computeBusinessDate(now, company.business_day_start_hour);
  const qrBase64 = buildZatcaQR(company.name, company.vat_number, isoTs, amount, vatAmount);

  const entry = await postJournalEntry(client, {
    entryDate: businessDate,
    description: `دفعة مقدمة - ${refType} ${refId}`,
    sourceType: 'deposit_advance',
    sourceId: deposit.id,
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
       subtotal, vat, total, qr_base64, journal_entry_id, created_by, invoice_kind, customer_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'reservation_deposit',$14) RETURNING *`,
    [number, isoTs, businessDate, cashierId, payMethodLabel || 'نقدي', cashAccount.id, cashierId,
      netAmount, vatAmount, amount, qrBase64, entry.id, createdBy, customerEntityId]
  );
  const invoice = invRows[0];

  const { rows: payRows } = await client.query(
    `INSERT INTO deposit_payments (deposit_id, amount, net_amount, vat_amount, pay_method_label, pay_account_id, pay_entity_id, invoice_id, journal_entry_id, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
    [deposit.id, amount, netAmount, vatAmount, payMethodLabel || 'نقدي', cashAccount.id, cashierId, invoice.id, entry.id, createdBy]
  );

  return { deposit, payment: payRows[0], invoice };
}

/**
 * Settle an open advance deposit against a just-issued (final, or instalment) invoice. Releases
 * the liability AND the VAT already recognised at collection time (which performCheckout's
 * invoice would otherwise double-credit, since it posts a full, independent VAT line on the
 * invoice's own amount) by crediting the customer's AR account for the same total — exactly as
 * if the deposit were a customer receipt applied to this invoice — and records that allocation
 * via the EXISTING customer_receipt_allocations table so the deposit is netted out of the
 * customer statement / open-invoices view with no new reporting code (see routes/customers.js).
 * Supports partial settlement (an order invoiced in several instalments): never settles more
 * than the invoice's own total, and leaves the deposit 'open' with a remaining balance if not
 * fully consumed yet.
 */
async function settleAdvanceDeposit(client, { refType, refId, invoiceId, invoiceTotal, createdBy }) {
  const deposit = await getOpenAdvanceDeposit(client, refType, refId);
  if (!deposit) return null;
  return settleDepositCore(client, { deposit, invoiceId, invoiceTotal, createdBy, description: `تسوية دفعة مقدمة مقابل الفاتورة - ${refType} ${refId}`, sourceType: 'deposit_settlement' });
}

/**
 * Shared settlement core for BOTH advance-deposit settlement and voucher redemption (apparel
 * Phase 2) — same accounting either way: Dr liability (2200) + Dr VAT (2100) / Cr the
 * customer's AR (1100) for the settled amount, via the EXISTING customer_receipt_allocations
 * mechanism so it nets out of the customer statement with no new reporting code. Extracted
 * verbatim out of settleAdvanceDeposit (no behaviour change for existing callers — they still
 * get the exact same journal/table writes) so redeemVoucher doesn't duplicate this arithmetic.
 */
async function settleDepositCore(client, { deposit, invoiceId, invoiceTotal, createdBy, description, sourceType, liabilityAccountCode }) {
  const remaining = await remainingAdvanceBalance(client, deposit.id);
  if (remaining.total <= 0.004) return null;

  const cap = invoiceTotal != null ? Math.min(remaining.total, Number(invoiceTotal)) : remaining.total;
  if (cap <= 0.004) return null;
  const ratio = cap / remaining.total;
  const settledNet = round2(remaining.net * ratio);
  const settledVat = round2(cap - settledNet);
  const settledTotal = round2(settledNet + settledVat);

  // لكل الأنواع الثلاثة الحالية (advance/trust/package) الحساب هو 2200؛ طلب K (إدارة الأملاك)
  // أضاف kind='lease_security' الذي يُحصَّل على حساب 2300 (نفس حساب kind='security' المبني
  // على أصول مادية) بدل 2200 — معامل اختياري بدل تكرار هذه الدالة بالكامل لأجل حساب مختلف.
  const liabilityAccount = await getAccountByCode(client, liabilityAccountCode || '2200');
  const vatAccount = await getAccountByCode(client, '2100');
  const arAccount = await getAccountByCode(client, '1100');

  const entry = await postJournalEntry(client, {
    entryDate: new Date().toISOString().slice(0, 10),
    description,
    sourceType,
    sourceId: deposit.id,
    createdBy,
    lines: [
      { accountId: liabilityAccount.id, debit: settledNet, credit: 0 },
      { accountId: vatAccount.id, debit: settledVat, credit: 0 },
      { accountId: arAccount.id, debit: 0, credit: settledTotal, entityId: deposit.customer_entity_id },
    ],
  });

  await client.query(
    `INSERT INTO deposit_settlements (deposit_id, invoice_id, settled_net, settled_vat, settled_total, journal_entry_id, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [deposit.id, invoiceId, settledNet, settledVat, settledTotal, entry.id, createdBy]
  );
  await client.query(`INSERT INTO customer_receipt_allocations (journal_entry_id, invoice_id, allocated_amount) VALUES ($1,$2,$3)`, [entry.id, invoiceId, settledTotal]);

  const stillRemaining = round2(remaining.total - settledTotal);
  if (stillRemaining <= 0.01) {
    await client.query(`UPDATE deposits SET status = 'settled', updated_at = now() WHERE id = $1`, [deposit.id]);
  } else {
    await client.query(`UPDATE deposits SET updated_at = now() WHERE id = $1`, [deposit.id]);
  }

  return { deposit, entry, settledTotal, remainingAfter: stillRemaining };
}

// ---------- Vouchers / store credit (apparel Phase 2) — kind='voucher' on the SAME deposits
// table, see migration 046's header for why this isn't a parallel liability mechanism. ----------

function generateVoucherCode() {
  return Array.from({ length: 8 }, () => '0123456789ABCDEFGHJKLMNPQRSTUVWXYZ'[Math.floor(Math.random() * 35)]).join('');
}

/**
 * Issue a voucher instead of a cash/account refund when processing a sales return (the ONLY
 * issuance path this phase builds — see migration 046's header; a free-standing "goodwill
 * voucher" admin action is NOT built here). Takes the NET/VAT/TOTAL the caller (performReturn)
 * already computed for the return itself, and records them as the voucher's opening balance —
 * no second VAT-split computation, since the return's own split IS the voucher's value. Retries
 * on a voucher_code collision (vanishingly unlikely at 8 chars from a 35-symbol alphabet, but
 * cheap to guard).
 */
async function issueVoucherFromReturn(client, { customerEntityId, netAmount, vatAmount, refType, refId, journalEntryId, invoiceId, expiresDays, createdBy, note }) {
  const total = round2(netAmount + vatAmount);
  if (!(total > 0)) throw new ApiError(400, 'قيمة القسيمة يجب أن تكون أكبر من صفر');
  if (!customerEntityId) throw new ApiError(400, 'القسيمة تتطلب عميلاً محدَّداً على فاتورة المردود');

  let code, deposit;
  for (let attempt = 0; attempt < 20 && !deposit; attempt++) {
    code = generateVoucherCode();
    try {
      const { rows } = await client.query(
        `INSERT INTO deposits (kind, ref_type, ref_id, customer_entity_id, voucher_code, expires_at, note, created_by)
         VALUES ('voucher',$1,$2,$3,$4,$5,$6,$7) RETURNING *`,
        [refType, refId, customerEntityId, code, expiresDays ? new Date(Date.now() + expiresDays * 86400000).toISOString() : null, note || null, createdBy]
      );
      deposit = rows[0];
    } catch (err) {
      if (!/unique/i.test(err.message)) throw err;
    }
  }
  if (!deposit) throw new ApiError(500, 'تعذّر توليد كود قسيمة فريد — حاول مرة أخرى');

  await client.query(
    `INSERT INTO deposit_payments (deposit_id, amount, net_amount, vat_amount, pay_method_label, pay_account_id, invoice_id, journal_entry_id, created_by)
     VALUES ($1,$2,$3,$4,'قسيمة صادرة من مردود',$5,$6,$7,$8)`,
    [deposit.id, total, netAmount, vatAmount, (await getAccountByCode(client, '2200')).id, invoiceId, journalEntryId, createdBy]
  );

  return deposit;
}

async function getVoucherByCode(client, code) {
  const { rows } = await client.query(`SELECT * FROM deposits WHERE kind = 'voucher' AND voucher_code = $1`, [String(code || '').trim().toUpperCase()]);
  return rows[0] || null;
}

/** Outstanding balance + basic status for a voucher code — used by the lookup UI before
 * redemption and by the "خدمة عملاء" quick-check action. */
async function getVoucherStatus(client, code) {
  const deposit = await getVoucherByCode(client, code);
  if (!deposit) return null;
  const remaining = await remainingAdvanceBalance(client, deposit.id);
  const expired = deposit.expires_at && new Date(deposit.expires_at) < new Date();
  return { ...deposit, remaining, expired };
}

/**
 * Redeem a voucher against a JUST-ISSUED credit-customer invoice for its own customer — same
 * net-against-AR mechanics as settleAdvanceDeposit/the sales-order deposit settlement
 * (routes/salesInvoices.js), applied by voucher CODE instead of by ref_type/ref_id, since a
 * voucher (unlike an order's advance deposit) isn't tied to one document — it can be redeemed
 * against ANY future invoice up to its remaining balance or until it expires. Design choice,
 * flagged for review: only works for payMethod='credit_customer' invoices, for the exact same
 * reason the sales-order settlement is restricted to them — performCheckout only debits AR
 * (1100) for the full invoice total on a credit-customer sale, which is the account this
 * settlement nets against; a cash/bank sale never touches 1100, so there is nothing to net
 * against without inventing split-tender support in performCheckout, which this phase does not
 * attempt. The cashier picks "آجل - عميل" as the pay method when a voucher will be applied,
 * exactly as already required for sales-order-sourced invoices.
 */
async function redeemVoucher(client, { code, customerEntityId, invoiceId, invoiceTotal, redeemAmount, createdBy }) {
  const deposit = await getVoucherByCode(client, code);
  if (!deposit) throw new ApiError(404, 'كود قسيمة غير صحيح');
  if (deposit.status !== 'open') throw new ApiError(400, 'هذه القسيمة غير قابلة للاستخدام (مستهلكة أو ملغاة)');
  if (deposit.expires_at && new Date(deposit.expires_at) < new Date()) throw new ApiError(400, 'انتهت صلاحية هذه القسيمة');
  if (deposit.customer_entity_id !== customerEntityId) throw new ApiError(400, 'هذه القسيمة مسجّلة لعميل آخر');

  const remaining = await remainingAdvanceBalance(client, deposit.id);
  const requestedCap = redeemAmount != null ? Math.min(remaining.total, Number(redeemAmount)) : remaining.total;
  const cap = invoiceTotal != null ? Math.min(requestedCap, Number(invoiceTotal)) : requestedCap;
  if (!(cap > 0.004)) throw new ApiError(400, 'لا يوجد رصيد متاح بهذه القسيمة لاستخدامه على هذه الفاتورة');

  return settleDepositCore(client, {
    deposit, invoiceId, invoiceTotal: cap, createdBy,
    description: `استخدام قسيمة ${deposit.voucher_code} على الفاتورة`, sourceType: 'voucher_redemption',
  });
}

/**
 * Cancel the still-open (unsettled) part of an advance deposit — same three policies and same
 * other-income (4900) treatment of a forfeit as reservations.js's cancelReservation. If the
 * deposit has already been fully settled into an invoice, there is nothing left here to
 * cancel: reversing that sale is the existing credit-note/return flow's job
 * (routes/salesReturns.js), not this function's.
 */
async function cancelAdvanceDeposit(client, { refType, refId, policy, forfeitPercent, cashierId, reason, createdBy }) {
  const deposit = await getOpenAdvanceDeposit(client, refType, refId);
  if (!deposit) throw new ApiError(404, 'لا توجد دفعة مقدمة مفتوحة لهذا المرجع');
  const remaining = await remainingAdvanceBalance(client, deposit.id);
  if (remaining.total <= 0.004) throw new ApiError(400, 'تمت تسوية كامل الدفعة المقدمة بالفعل؛ أي إلغاء لاحق يتم عبر إشعار دائن على الفاتورة');

  const liabilityAccount = await getAccountByCode(client, '2200');
  const vatAccount = await getAccountByCode(client, '2100');
  const otherRevenueAccount = await getAccountByCode(client, '4900');
  const cashAccount = await getAccountByCode(client, '1000');

  const refundRatio = cancellationRefundRatio(policy, forfeitPercent);
  const refundNet = round2(remaining.net * refundRatio);
  const refundVat = round2(remaining.vat * refundRatio);
  const refundTotal = round2(refundNet + refundVat);
  const forfeitedNet = round2(remaining.net - refundNet);

  const lines = [];
  if (remaining.net > 0) lines.push({ accountId: liabilityAccount.id, debit: remaining.net, credit: 0 });
  if (refundVat > 0) lines.push({ accountId: vatAccount.id, debit: refundVat, credit: 0 });
  if (refundTotal > 0) {
    if (!cashierId) throw new ApiError(400, 'يرجى اختيار الصندوق/الكاشير لصرف الاسترداد');
    lines.push({ accountId: cashAccount.id, debit: 0, credit: refundTotal, entityId: cashierId });
  }
  if (forfeitedNet > 0) lines.push({ accountId: otherRevenueAccount.id, debit: 0, credit: forfeitedNet });

  let entry = null;
  if (lines.length > 0 && remaining.net > 0) {
    entry = await postJournalEntry(client, {
      entryDate: new Date().toISOString().slice(0, 10),
      description: `إلغاء دفعة مقدمة - ${refType} ${refId} (${policy})`,
      sourceType: 'deposit_cancel',
      sourceId: deposit.id,
      createdBy,
      lines,
    });
  }

  await client.query(
    `INSERT INTO deposit_cancellations (deposit_id, policy_applied, deposits_total, refund_amount, forfeited_amount, reason, refund_pay_account_id, refund_pay_entity_id, journal_entry_id, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [deposit.id, policy, remaining.total, refundTotal, forfeitedNet, reason || null, cashAccount.id, cashierId || null, entry?.id || null, createdBy]
  );
  await client.query(`UPDATE deposits SET status = 'cancelled', updated_at = now() WHERE id = $1`, [deposit.id]);

  return { refundTotal, forfeitedNet, entry };
}

/**
 * Collect a refundable security/asset deposit (equipment, tools, containers, ...) against any
 * document — never revenue, never VAT, exactly like reservations.js's loanItemsAtDelivery but
 * generalized to a plain description+qty+value instead of a catalog item (a catalog item is
 * still optional, for a borrowable stock item).
 */
async function recordSecurityDeposit(client, { refType, refId, customerEntityId, assets, cashierId, createdBy, note }) {
  if (!refType || !refId) throw new ApiError(400, 'المرجع (نوع المستند ومعرّفه) مطلوب');
  if (!customerEntityId) throw new ApiError(400, 'يرجى تحديد العميل');
  if (!assets || assets.length === 0) throw new ApiError(400, 'يرجى إدخال الأصناف/الأصول المؤمَّن عليها');

  const totalDeposit = round2(assets.reduce((s, a) => s + (Number(a.unitValue) || 0) * (Number(a.qty) || 1), 0));

  const { rows: depRows } = await client.query(
    `INSERT INTO deposits (kind, ref_type, ref_id, customer_entity_id, note, created_by) VALUES ('security',$1,$2,$3,$4,$5) RETURNING *`,
    [refType, refId, customerEntityId, note || null, createdBy]
  );
  const deposit = depRows[0];

  for (const a of assets) {
    if (!a.description) throw new ApiError(400, 'وصف الصنف/الأصل المؤمَّن عليه مطلوب');
    await client.query(
      `INSERT INTO deposit_assets (deposit_id, item_id, description, qty, unit_value) VALUES ($1,$2,$3,$4,$5)`,
      [deposit.id, a.itemId || null, a.description, Number(a.qty) || 1, Number(a.unitValue) || 0]
    );
  }

  let entry = null;
  if (totalDeposit > 0) {
    if (!cashierId) throw new ApiError(400, 'يرجى اختيار الصندوق/الكاشير لاستلام التأمين');
    const cashAccount = await getAccountByCode(client, '1000');
    const liabilityAccount = await getAccountByCode(client, '2300');
    entry = await postJournalEntry(client, {
      entryDate: new Date().toISOString().slice(0, 10),
      description: `تأمين مسترد - ${refType} ${refId}`,
      sourceType: 'deposit_security',
      sourceId: deposit.id,
      createdBy,
      lines: [
        { accountId: cashAccount.id, debit: totalDeposit, credit: 0, entityId: cashierId },
        { accountId: liabilityAccount.id, debit: 0, credit: totalDeposit },
      ],
    });
  }

  return { deposit, totalDeposit, entry };
}

/** Refund = original deposit minus the damaged/lost prorated share; the retained share becomes
 * other income (outside VAT scope) — identical formula to reservations.js's
 * returnLoanedItems. */
async function returnSecurityDepositAssets(client, { depositId, returns, cashierId, createdBy }) {
  const { rows: depRows } = await client.query(`SELECT * FROM deposits WHERE id = $1 AND kind = 'security'`, [depositId]);
  if (!depRows[0]) throw new ApiError(404, 'تأمين غير موجود');
  const deposit = depRows[0];

  const cashAccount = await getAccountByCode(client, '1000');
  const liabilityAccount = await getAccountByCode(client, '2300');
  const otherRevenueAccount = await getAccountByCode(client, '4900');

  let totalOriginal = 0, totalRefund = 0, totalRetained = 0;
  for (const r of returns) {
    const { rows } = await client.query('SELECT * FROM deposit_assets WHERE id = $1 AND deposit_id = $2', [r.assetId, depositId]);
    const line = rows[0];
    if (!line) throw new ApiError(404, 'سطر أصل غير موجود');
    const qtyReturned = Math.max(0, Number(r.qtyReturned) || 0);
    const qtyDamaged = Math.max(0, Number(r.qtyDamaged) || 0);
    const qtyLost = Math.max(0, Number(r.qtyLost) || 0);
    if (qtyReturned + qtyDamaged + qtyLost > Number(line.qty) + 1e-9) {
      throw new ApiError(400, 'الكمية المُعادة/التالفة/المفقودة أكبر من الكمية المؤمَّن عليها');
    }
    const lineDeposit = round2(Number(line.unit_value) * Number(line.qty));
    const perUnit = Number(line.unit_value);
    const retained = round2((qtyDamaged + qtyLost) * perUnit);
    const refund = round2(lineDeposit - retained);
    totalOriginal = round2(totalOriginal + lineDeposit);
    totalRetained = round2(totalRetained + retained);
    totalRefund = round2(totalRefund + refund);
    await client.query(
      `UPDATE deposit_assets SET qty_returned = $1, qty_damaged = $2, qty_lost = $3, status = 'returned', returned_at = now() WHERE id = $4`,
      [qtyReturned, qtyDamaged, qtyLost, line.id]
    );
  }

  let entry = null;
  if (totalOriginal > 0) {
    const lines = [{ accountId: liabilityAccount.id, debit: totalOriginal, credit: 0 }];
    if (totalRefund > 0) {
      if (!cashierId) throw new ApiError(400, 'يرجى اختيار الصندوق/الكاشير لصرف تأمين الإرجاع');
      lines.push({ accountId: cashAccount.id, debit: 0, credit: totalRefund, entityId: cashierId });
    }
    if (totalRetained > 0) lines.push({ accountId: otherRevenueAccount.id, debit: 0, credit: totalRetained });
    entry = await postJournalEntry(client, {
      entryDate: new Date().toISOString().slice(0, 10),
      description: `إرجاع تأمين مسترد - ${deposit.ref_type} ${deposit.ref_id}`,
      sourceType: 'deposit_security_return',
      sourceId: depositId,
      createdBy,
      lines,
    });
  }

  const { rows: refundRows } = await client.query(
    `INSERT INTO deposit_refunds (deposit_id, refund_amount, retained_amount, pay_account_id, pay_entity_id, journal_entry_id, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
    [depositId, totalRefund, totalRetained, cashAccount.id, cashierId || null, entry?.id || null, createdBy]
  );

  const { rows: remainingAssets } = await client.query(`SELECT COUNT(*)::int AS n FROM deposit_assets WHERE deposit_id = $1 AND status != 'returned'`, [depositId]);
  if (remainingAssets[0].n === 0) {
    await client.query(`UPDATE deposits SET status = 'refunded', updated_at = now() WHERE id = $1`, [depositId]);
  }

  return { refund: refundRows[0], totalRefund, totalRetained, entry };
}

// ---------- Trust/retainer funds (government-services office request) — kind='trust' on the
// SAME deposits table (migration 049's header explains why: settleDepositCore needs zero
// changes since it already takes a `deposit` object + invoiceId/invoiceTotal and never looked
// at ref_type/ref_id). Looked up by customer, not by (ref_type, ref_id), since a retainer funds
// several transactions rather than belonging to one document. Collected WITHOUT VAT (net =
// amount, vat = 0) — a conservative, explicitly-flagged default: money held in trust isn't yet
// consideration for an identified taxable supply, so VAT is recognized normally on the actual
// transaction invoice later, not at collection. Reuses liability account 2200 (the same
// "unearned deposits received" account 'advance' deposits already use) rather than adding a new
// one — economically it's the same thing (money collected, not yet earned), just not yet tied
// to one document. ----------

async function getOpenTrustDeposit(client, customerEntityId) {
  const { rows } = await client.query(
    `SELECT * FROM deposits WHERE customer_entity_id = $1 AND kind = 'trust' AND status = 'open'`,
    [customerEntityId]
  );
  return rows[0] || null;
}

/** Collects a trust/retainer payment, opening a new trust deposit for this customer if none is
 * currently open, or topping up the existing one otherwise (several instalments over time are
 * normal for a retainer). */
async function recordTrustDeposit(client, { customerEntityId, amount, payMethodLabel, cashierId, createdBy, company, note }) {
  if (!(amount > 0)) throw new ApiError(400, 'قيمة الأمانة يجب أن تكون أكبر من صفر');
  if (!cashierId) throw new ApiError(400, 'يرجى اختيار الصندوق/الكاشير المستلم للمبلغ');
  if (!customerEntityId) throw new ApiError(400, 'يرجى تحديد العميل');

  let deposit = await getOpenTrustDeposit(client, customerEntityId);
  if (!deposit) {
    const { rows } = await client.query(
      `INSERT INTO deposits (kind, ref_type, ref_id, customer_entity_id, note, created_by) VALUES ('trust',NULL,NULL,$1,$2,$3) RETURNING *`,
      [customerEntityId, note || null, createdBy]
    );
    deposit = rows[0];
  }

  const netAmount = round2(amount);
  const vatAmount = 0;
  const cashAccount = await getAccountByCode(client, '1000');
  const liabilityAccount = await getAccountByCode(client, '2200');

  const now = new Date();
  const isoTs = now.toISOString();
  const businessDate = computeBusinessDate(now, company?.business_day_start_hour);
  const qrBase64 = buildZatcaQR(company?.name, company?.vat_number, isoTs, amount, vatAmount);

  const entry = await postJournalEntry(client, {
    entryDate: businessDate,
    description: `أمانة/عهدة عميل - ${customerEntityId}`,
    sourceType: 'deposit_trust',
    sourceId: deposit.id,
    createdBy,
    lines: [
      { accountId: cashAccount.id, debit: amount, credit: 0, entityId: cashierId },
      { accountId: liabilityAccount.id, debit: 0, credit: netAmount },
    ],
  });

  const number = await nextInvoiceNumber(client);
  const { rows: invRows } = await client.query(
    `INSERT INTO pos_invoices (number, issued_at, business_date, cashier_id, pay_method_label, pay_account_id, pay_entity_id,
       subtotal, vat, total, qr_base64, journal_entry_id, created_by, invoice_kind, customer_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'reservation_deposit',$14) RETURNING *`,
    [number, isoTs, businessDate, cashierId, payMethodLabel || 'نقدي', cashAccount.id, cashierId,
      netAmount, vatAmount, amount, qrBase64, entry.id, createdBy, customerEntityId]
  );
  const invoice = invRows[0];

  const { rows: payRows } = await client.query(
    `INSERT INTO deposit_payments (deposit_id, amount, net_amount, vat_amount, pay_method_label, pay_account_id, pay_entity_id, invoice_id, journal_entry_id, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
    [deposit.id, amount, netAmount, vatAmount, payMethodLabel || 'نقدي', cashAccount.id, cashierId, invoice.id, entry.id, createdBy]
  );

  return { deposit, payment: payRows[0], invoice };
}

/** Draws an open trust deposit down against a just-issued transaction invoice, by deposit id
 * (not by ref_type/ref_id — a trust deposit isn't tied to one document). Thin wrapper: all the
 * actual accounting is the existing, unmodified settleDepositCore. */
async function drawdownTrustDeposit(client, { depositId, customerEntityId, invoiceId, invoiceTotal, createdBy }) {
  const { rows } = await client.query(`SELECT * FROM deposits WHERE id = $1 AND kind = 'trust' AND status = 'open'`, [depositId]);
  const deposit = rows[0];
  if (!deposit) throw new ApiError(404, 'لا توجد أمانة مفتوحة بهذا المعرّف');
  if (customerEntityId && deposit.customer_entity_id !== customerEntityId) throw new ApiError(400, 'هذه الأمانة مسجّلة لعميل آخر');
  return settleDepositCore(client, { deposit, invoiceId, invoiceTotal, createdBy, description: 'سحب من أمانة/عهدة عميل مقابل فاتورة معاملة', sourceType: 'deposit_trust_drawdown' });
}

/** Refunds some or all of the still-open (undrawn) balance of a trust deposit — e.g. the
 * customer closes out their file, or asks for the remainder back. No cancellation
 * policy/forfeit here (unlike an advance deposit against one specific sale that got cancelled):
 * trust funds are the customer's own money held in custody, so a full refund of whatever is
 * left is the default, correct treatment — the "transfer to another transaction" case the
 * request describes needs no money movement at all (the deposit was never tied to one document
 * in the first place, so there is nothing to transfer). */
async function refundTrustDeposit(client, { depositId, customerEntityId, amount, cashierId, createdBy, reason }) {
  const { rows } = await client.query(`SELECT * FROM deposits WHERE id = $1 AND kind = 'trust' AND status = 'open'`, [depositId]);
  const deposit = rows[0];
  if (!deposit) throw new ApiError(404, 'لا توجد أمانة مفتوحة بهذا المعرّف');
  if (customerEntityId && deposit.customer_entity_id !== customerEntityId) throw new ApiError(400, 'هذه الأمانة مسجّلة لعميل آخر');
  if (!cashierId) throw new ApiError(400, 'يرجى اختيار الصندوق/الكاشير لصرف الاسترداد');

  const remaining = await remainingAdvanceBalance(client, deposit.id);
  const refundAmount = amount != null ? Math.min(Number(amount), remaining.total) : remaining.total;
  if (!(refundAmount > 0.004)) throw new ApiError(400, 'لا يوجد رصيد متاح لاسترداده من هذه الأمانة');

  const liabilityAccount = await getAccountByCode(client, '2200');
  const cashAccount = await getAccountByCode(client, '1000');

  const entry = await postJournalEntry(client, {
    entryDate: new Date().toISOString().slice(0, 10),
    description: `استرداد رصيد أمانة/عهدة عميل${reason ? ' - ' + reason : ''}`,
    sourceType: 'deposit_trust_refund',
    sourceId: deposit.id,
    createdBy,
    lines: [
      { accountId: liabilityAccount.id, debit: refundAmount, credit: 0 },
      { accountId: cashAccount.id, debit: 0, credit: refundAmount, entityId: cashierId },
    ],
  });

  await client.query(
    `INSERT INTO deposit_cancellations (deposit_id, policy_applied, deposits_total, refund_amount, forfeited_amount, reason, refund_pay_account_id, refund_pay_entity_id, journal_entry_id, created_by)
     VALUES ($1,'full_refund',$2,$3,0,$4,$5,$6,$7,$8)`,
    [deposit.id, remaining.total, refundAmount, reason || null, cashAccount.id, cashierId, entry.id, createdBy]
  );

  const stillRemaining = round2(remaining.total - refundAmount);
  if (stillRemaining <= 0.01) {
    await client.query(`UPDATE deposits SET status = 'refunded', updated_at = now() WHERE id = $1`, [deposit.id]);
  } else {
    await client.query(`UPDATE deposits SET updated_at = now() WHERE id = $1`, [deposit.id]);
  }

  return { refundAmount, remainingAfter: stillRemaining, entry };
}

// ---------- Lease security deposits (طلب K، إدارة الأملاك) — kind='lease_security' على نفس
// جدول deposits، مربوط بـref_type='lease'/ref_id=lease.id (بخلاف 'trust' أعلاه). محاسبياً نفس
// فكرة kind='security' (حساب 2300، تأمين مسترد) لكن مبلغ نقدي واحد بلا deposit_assets — يُخصَم
// منه مبلغ تحكيمي (متأخرات/أضرار) عند الإخلاء عبر settleDepositCore نفسها (بمعامل
// liabilityAccountCode='2300')، ويُرَد الباقي بدالة تماثل refundTrustDeposit تماماً. ----------

async function recordLeaseSecurityDeposit(client, { refType, refId, customerEntityId, amount, payMethodLabel, cashierId, createdBy, company, note, label = 'تأمين عقد إيجار' }) {
  if (!(amount > 0)) throw new ApiError(400, 'قيمة التأمين يجب أن تكون أكبر من صفر');
  if (!cashierId) throw new ApiError(400, 'يرجى اختيار الصندوق/الكاشير المستلم للتأمين');
  if (!refType || !refId) throw new ApiError(400, 'المرجع (العقد) مطلوب');
  if (!customerEntityId) throw new ApiError(400, 'يرجى تحديد المستأجر');

  const { rows } = await client.query(
    `INSERT INTO deposits (kind, ref_type, ref_id, customer_entity_id, note, created_by) VALUES ('lease_security',$1,$2,$3,$4,$5) RETURNING *`,
    [refType, refId, customerEntityId, note || null, createdBy]
  );
  const deposit = rows[0];

  const netAmount = round2(amount);
  const vatAmount = 0;
  const cashAccount = await getAccountByCode(client, '1000');
  const liabilityAccount = await getAccountByCode(client, '2300');

  const now = new Date();
  const isoTs = now.toISOString();
  const businessDate = computeBusinessDate(now, company?.business_day_start_hour);
  const qrBase64 = buildZatcaQR(company?.name, company?.vat_number, isoTs, amount, vatAmount);

  const entry = await postJournalEntry(client, {
    entryDate: businessDate,
    description: `${label} مسترد - ${refType} ${refId}`,
    sourceType: 'deposit_lease_security',
    sourceId: deposit.id,
    createdBy,
    lines: [
      { accountId: cashAccount.id, debit: amount, credit: 0, entityId: cashierId },
      { accountId: liabilityAccount.id, debit: 0, credit: netAmount },
    ],
  });

  const number = await nextInvoiceNumber(client);
  const { rows: invRows } = await client.query(
    `INSERT INTO pos_invoices (number, issued_at, business_date, cashier_id, pay_method_label, pay_account_id, pay_entity_id,
       subtotal, vat, total, qr_base64, journal_entry_id, created_by, invoice_kind, customer_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'reservation_deposit',$14) RETURNING *`,
    [number, isoTs, businessDate, cashierId, payMethodLabel || 'نقدي', cashAccount.id, cashierId,
      netAmount, vatAmount, amount, qrBase64, entry.id, createdBy, customerEntityId]
  );
  const invoice = invRows[0];

  const { rows: payRows } = await client.query(
    `INSERT INTO deposit_payments (deposit_id, amount, net_amount, vat_amount, pay_method_label, pay_account_id, pay_entity_id, invoice_id, journal_entry_id, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
    [deposit.id, amount, netAmount, vatAmount, payMethodLabel || 'نقدي', cashAccount.id, cashierId, invoice.id, entry.id, createdBy]
  );

  return { deposit, payment: payRows[0], invoice };
}

/** Deducts whatever is owed (unpaid rent, damages, cleaning...) at move-out against a real
 * settlement invoice — thin wrapper over settleDepositCore, same as drawdownTrustDeposit, just
 * on the 2300 liability instead of 2200. */
async function settleLeaseSecurityDeposit(client, { refType, refId, invoiceId, invoiceTotal, createdBy, label = 'تأمين عقد إيجار عند الإخلاء' }) {
  const deposit = await getOpenDepositByRefAndKind(client, refType, refId, 'lease_security');
  if (!deposit) return null;
  return settleDepositCore(client, {
    deposit, invoiceId, invoiceTotal, createdBy, liabilityAccountCode: '2300',
    description: `تسوية ${label} - ${refType} ${refId}`, sourceType: 'deposit_lease_security_settlement',
  });
}

/** Refunds whatever remains of the security deposit after settleLeaseSecurityDeposit (or in
 * full, if nothing was owed) — identical to refundTrustDeposit, just the 2300 liability. */
async function refundLeaseSecurityDeposit(client, { refType, refId, amount, cashierId, createdBy, reason, label = 'تأمين عقد إيجار' }) {
  const deposit = await getOpenDepositByRefAndKind(client, refType, refId, 'lease_security');
  if (!deposit) throw new ApiError(404, 'لا يوجد تأمين مفتوح لهذا العقد');
  if (!cashierId) throw new ApiError(400, 'يرجى اختيار الصندوق/الكاشير لصرف الاسترداد');

  const remaining = await remainingAdvanceBalance(client, deposit.id);
  const refundAmount = amount != null ? Math.min(Number(amount), remaining.total) : remaining.total;
  if (!(refundAmount > 0.004)) throw new ApiError(400, 'لا يوجد رصيد متاح لاسترداده من هذا التأمين');

  const liabilityAccount = await getAccountByCode(client, '2300');
  const cashAccount = await getAccountByCode(client, '1000');

  const entry = await postJournalEntry(client, {
    entryDate: new Date().toISOString().slice(0, 10),
    description: `استرداد ${label}${reason ? ' - ' + reason : ''}`,
    sourceType: 'deposit_lease_security_refund',
    sourceId: deposit.id,
    createdBy,
    lines: [
      { accountId: liabilityAccount.id, debit: refundAmount, credit: 0 },
      { accountId: cashAccount.id, debit: 0, credit: refundAmount, entityId: cashierId },
    ],
  });

  await client.query(
    `INSERT INTO deposit_cancellations (deposit_id, policy_applied, deposits_total, refund_amount, forfeited_amount, reason, refund_pay_account_id, refund_pay_entity_id, journal_entry_id, created_by)
     VALUES ($1,'full_refund',$2,$3,0,$4,$5,$6,$7,$8)`,
    [deposit.id, remaining.total, refundAmount, reason || null, cashAccount.id, cashierId, entry.id, createdBy]
  );

  const stillRemaining = round2(remaining.total - refundAmount);
  await client.query(`UPDATE deposits SET status = $1, updated_at = now() WHERE id = $2`, [stillRemaining <= 0.01 ? 'refunded' : 'open', deposit.id]);

  return { refundAmount, remainingAfter: stillRemaining, entry };
}

/** "Transaction settlement statement": received / drawn-per-transaction / remaining for one
 * trust deposit. Per-transaction breakdown needs no new allocation table — every settlement's
 * invoice already carries source_work_order_id (migration 040), so grouping by it is enough. */
async function trustFundStatement(client, depositId) {
  const { rows: depRows } = await client.query(`SELECT * FROM deposits WHERE id = $1 AND kind = 'trust'`, [depositId]);
  const deposit = depRows[0];
  if (!deposit) throw new ApiError(404, 'أمانة غير موجودة');
  const totals = await sumDepositPayments(client, depositId);
  const remaining = await remainingAdvanceBalance(client, depositId);
  const { rows: byTransaction } = await client.query(
    `SELECT w.id AS work_order_id, w.doc_no, COALESCE(SUM(s.settled_total),0) AS drawn
     FROM deposit_settlements s
     JOIN pos_invoices i ON i.id = s.invoice_id
     LEFT JOIN work_orders w ON w.id = i.source_work_order_id
     WHERE s.deposit_id = $1
     GROUP BY w.id, w.doc_no
     ORDER BY MIN(s.created_at)`,
    [depositId]
  );
  return { deposit, received: totals.total, remaining: remaining.total, byTransaction };
}

// ---------- Packages/subscriptions (beauty salon request) — a prepaid bundle of N sessions
// paid upfront. Coordinator-approved design: the SHAPE of 'trust' (customer-keyed, not tied to
// one document — a package is drawn down session-by-session over many future visits, each its
// own invoice), but the TAX TREATMENT of 'advance' (VAT split at collection via
// splitVatInclusive, NOT VAT-free like trust funds — unlike G's trust funds, this money IS
// consideration for an already-identified bundle of services, just not yet consumed). A
// customer can hold several distinct open packages at once (e.g. a hair package AND a nails
// package), so — unlike recordTrustDeposit — this always opens a NEW deposit row rather than
// topping up an existing open one; the caller picks which package to draw from by its id,
// exactly like a voucher. expires_at (already used by 'voucher') is reused directly for
// package validity — no new column needed there. ----------

/** `totalSessions` is nullable — a package can be money-only (no session cap, drawn down
 * purely by remaining balance) or session-counted; either way `consumed_sessions` starts at 0. */
async function recordPackageDeposit(client, { customerEntityId, amount, totalSessions, payMethodLabel, cashierId, createdBy, company, note, expiresDays }) {
  if (!(amount > 0)) throw new ApiError(400, 'قيمة الباقة يجب أن تكون أكبر من صفر');
  if (!cashierId) throw new ApiError(400, 'يرجى اختيار الصندوق/الكاشير المستلم للمبلغ');
  if (!customerEntityId) throw new ApiError(400, 'يرجى تحديد العميل');
  if (totalSessions != null && !(Number(totalSessions) > 0)) throw new ApiError(400, 'عدد الجلسات يجب أن يكون أكبر من صفر إن أُدخل');

  const { netAmount, vatAmount } = splitVatInclusive(amount);
  const cashAccount = await getAccountByCode(client, '1000');
  const liabilityAccount = await getAccountByCode(client, '2200');
  const vatAccount = await getAccountByCode(client, '2100');

  const { rows } = await client.query(
    `INSERT INTO deposits (kind, ref_type, ref_id, customer_entity_id, note, expires_at, total_sessions, consumed_sessions, created_by)
     VALUES ('package',NULL,NULL,$1,$2,$3,$4,0,$5) RETURNING *`,
    [customerEntityId, note || null, expiresDays ? new Date(Date.now() + expiresDays * 86400000).toISOString() : null, totalSessions || null, createdBy]
  );
  const deposit = rows[0];

  const now = new Date();
  const isoTs = now.toISOString();
  const businessDate = computeBusinessDate(now, company?.business_day_start_hour);
  const qrBase64 = buildZatcaQR(company?.name, company?.vat_number, isoTs, amount, vatAmount);

  const entry = await postJournalEntry(client, {
    entryDate: businessDate,
    description: `بيع باقة خدمات مسبقة الدفع - ${customerEntityId}`,
    sourceType: 'deposit_package',
    sourceId: deposit.id,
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
       subtotal, vat, total, qr_base64, journal_entry_id, created_by, invoice_kind, customer_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'reservation_deposit',$14) RETURNING *`,
    [number, isoTs, businessDate, cashierId, payMethodLabel || 'نقدي', cashAccount.id, cashierId,
      netAmount, vatAmount, amount, qrBase64, entry.id, createdBy, customerEntityId]
  );
  const invoice = invRows[0];

  const { rows: payRows } = await client.query(
    `INSERT INTO deposit_payments (deposit_id, amount, net_amount, vat_amount, pay_method_label, pay_account_id, pay_entity_id, invoice_id, journal_entry_id, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
    [deposit.id, amount, netAmount, vatAmount, payMethodLabel || 'نقدي', cashAccount.id, cashierId, invoice.id, entry.id, createdBy]
  );

  return { deposit, payment: payRows[0], invoice };
}

async function getOpenPackagesForCustomer(client, customerEntityId) {
  const { rows } = await client.query(`SELECT * FROM deposits WHERE customer_entity_id = $1 AND kind = 'package' AND status = 'open' ORDER BY created_at`, [customerEntityId]);
  return rows;
}

/** Draws a package down against a just-issued invoice, by deposit id — same money mechanics
 * as drawdownTrustDeposit (thin wrapper over the unmodified settleDepositCore), PLUS session
 * counting: increments consumed_sessions by `sessionsConsumed` (default 1), capped at
 * total_sessions when one is set. Blocks a package past its expires_at, same convention
 * getVoucherStatus already uses for vouchers. */
async function drawdownPackageSession(client, { depositId, customerEntityId, invoiceId, invoiceTotal, sessionsConsumed, createdBy }) {
  const { rows } = await client.query(`SELECT * FROM deposits WHERE id = $1 AND kind = 'package' AND status = 'open'`, [depositId]);
  const deposit = rows[0];
  if (!deposit) throw new ApiError(404, 'لا توجد باقة مفتوحة بهذا المعرّف');
  if (customerEntityId && deposit.customer_entity_id !== customerEntityId) throw new ApiError(400, 'هذه الباقة مسجّلة لعميل آخر');
  if (deposit.expires_at && new Date(deposit.expires_at) < new Date()) throw new ApiError(400, 'انتهت صلاحية هذه الباقة');

  const sessions = sessionsConsumed != null ? Number(sessionsConsumed) : 1;
  if (!(sessions > 0)) throw new ApiError(400, 'عدد الجلسات المستهلَكة يجب أن يكون أكبر من صفر');
  if (deposit.total_sessions != null && deposit.consumed_sessions + sessions > deposit.total_sessions) {
    throw new ApiError(400, `هذه الباقة بها ${deposit.total_sessions - deposit.consumed_sessions} جلسة متبقّية فقط`);
  }

  const result = await settleDepositCore(client, { deposit, invoiceId, invoiceTotal, createdBy, description: 'استهلاك باقة خدمات مسبقة الدفع مقابل فاتورة', sourceType: 'deposit_package_drawdown' });
  await client.query(`UPDATE deposits SET consumed_sessions = consumed_sessions + $1 WHERE id = $2`, [sessions, depositId]);
  return { ...result, sessionsConsumed: sessions };
}

/** Remaining money balance + remaining sessions + expiry status for one package — same shape
 * as getVoucherStatus, for the booking/invoicing picker and customer-facing balance check. */
async function packageStatus(client, depositId) {
  const { rows } = await client.query(`SELECT * FROM deposits WHERE id = $1 AND kind = 'package'`, [depositId]);
  const deposit = rows[0];
  if (!deposit) return null;
  const remaining = await remainingAdvanceBalance(client, depositId);
  const expired = deposit.expires_at && new Date(deposit.expires_at) < new Date();
  const remainingSessions = deposit.total_sessions != null ? deposit.total_sessions - deposit.consumed_sessions : null;
  return { ...deposit, remaining, remainingSessions, expired };
}

module.exports = {
  splitVatInclusive,
  cancellationRefundRatio,
  getOpenAdvanceDeposit,
  sumDepositPayments,
  sumDepositSettlements,
  remainingAdvanceBalance,
  nextInvoiceNumber,
  buildZatcaQR,
  getOpenDepositByRefAndKind,
  recordAdvanceDeposit,
  settleAdvanceDeposit,
  cancelAdvanceDeposit,
  recordSecurityDeposit,
  returnSecurityDepositAssets,
  issueVoucherFromReturn,
  getVoucherByCode,
  getVoucherStatus,
  redeemVoucher,
  getOpenTrustDeposit,
  recordTrustDeposit,
  drawdownTrustDeposit,
  refundTrustDeposit,
  trustFundStatement,
  recordPackageDeposit,
  getOpenPackagesForCustomer,
  drawdownPackageSession,
  packageStatus,
  recordLeaseSecurityDeposit,
  settleLeaseSecurityDeposit,
  refundLeaseSecurityDeposit,
};
