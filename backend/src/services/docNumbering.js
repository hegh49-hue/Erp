// Shared sequential numbering for the purchasing cycle (and, later, the mirrored sales
// cycle) — segmented by the CALENDAR YEAR of the document's own date rather than by the
// optional fiscal-year feature, since fiscal years aren't required to be configured at all in
// this app (see services/fiscalPeriods.js). Preliminary documents (quotes/requisitions/
// orders) number at creation — gaps there are normal; invoices/returns number only at
// posting, via the same table, so a cancelled-before-posting draft never consumes a number.
const { round2 } = require('./money');

function yearCodeForDate(date) {
  return String(date).slice(0, 4);
}

async function nextDocNumber(client, { name, date, prefix }) {
  const yearCode = yearCodeForDate(date);
  const { rows } = await client.query(
    'UPDATE doc_seq_counters SET value = value + 1 WHERE name = $1 AND year_code = $2 RETURNING value',
    [name, yearCode]
  );
  let value;
  if (rows[0]) {
    value = rows[0].value;
  } else {
    await client.query('INSERT INTO doc_seq_counters (name, year_code, value) VALUES ($1, $2, 1)', [name, yearCode]);
    value = 1;
  }
  return `${prefix}-${yearCode}-${String(value).padStart(6, '0')}`;
}

const VAT_RATE = 0.15; // same rate hardcoded throughout the existing POS checkout/return code

/** One line's money math: qty * unitPrice, less its own line discount, then tax on that net
 * amount for 'subject' lines only ('zero_rated'/'exempt' both compute zero tax — tracked
 * distinctly because they mean different things for the VAT return/input-VAT reporting, even
 * though the arithmetic is identical here). */
function computeLine({ qty, unitPrice, discountPercent, taxStatus }) {
  const gross = Number(qty) * Number(unitPrice);
  const discount = gross * (Number(discountPercent) || 0) / 100;
  const lineSubtotal = round2(gross - discount);
  const lineTax = taxStatus === 'subject' ? round2(lineSubtotal * VAT_RATE) : 0;
  const lineTotal = round2(lineSubtotal + lineTax);
  return { lineSubtotal, lineTax, lineTotal };
}

/** A document-level discount (e.g. "خصم تعاقدي 5% على كامل الفاتورة") scales the already
 * line-discounted subtotal AND its tax by the same factor — keeping the effective 15% rate
 * internally consistent rather than discounting post-tax. This is the standard treatment and
 * is applied uniformly across every document in this cycle; stated explicitly here since no
 * existing precedent in this app covered a document-level discount before. */
function applyDocumentDiscount({ subtotal, taxTotal, discountPercent }) {
  const factor = 1 - (Number(discountPercent) || 0) / 100;
  const finalSubtotal = round2(subtotal * factor);
  const finalTax = round2(taxTotal * factor);
  return { subtotal: finalSubtotal, taxTotal: finalTax, total: round2(finalSubtotal + finalTax) };
}

/** Same enum the supplier/customer card's extra.paymentTerms uses (suppliers.js,
 * frontend/js/suppliers.js SUPPLIER_PAYMENT_TERMS_LABELS): cash/net30/net60/net90. */
function dueDateFromTerms(invoiceDate, paymentTerms) {
  const days = { net30: 30, net60: 60, net90: 90 }[paymentTerms] || 0;
  const d = new Date(`${String(invoiceDate).slice(0, 10)}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

module.exports = { nextDocNumber, yearCodeForDate, computeLine, applyDocumentDiscount, VAT_RATE, dueDateFromTerms };
