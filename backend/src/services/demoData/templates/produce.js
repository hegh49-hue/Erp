// قالب البيانات التجريبية: خضار وفواكه وبهارات — طلب F. يُغطّي ما يخصّ هذا القطاع تحديداً:
// صنف يُباع بالوزن، دفعات (batches) بصلاحية (expiry) عبر حقول الدفعة على فاتورة الشراء —
// common-foundations Phase 2 — ومستند هالك (waste) يستهلك دفعة محدَّدة.
function monthsAgo(n, day = 10) {
  const d = new Date();
  d.setUTCMonth(d.getUTCMonth() - n, day);
  return d.toISOString().slice(0, 10);
}
function daysFromNow(n) {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

async function seed({ json }) {
  const summary = { items: 0, customers: 0, suppliers: 0, purchaseInvoices: 0, sales: 0, waste: 0 };

  const wh = await json('POST', '/inventory/warehouses', { name: 'مستودع خضار تجريبي' });
  const warehouseId = wh.data.id;
  const cashier = await json('POST', '/pos/cashiers', { name: 'كاشير خضار تجريبي' });
  const cashierId = cashier.data.id;
  const supplier = await json('POST', '/suppliers', { name: 'مورّد خضار تجريبي' });
  const supplierId = supplier.data.id;
  summary.suppliers += 1;

  // صنف يُباع بالوزن (كجم) — تتبّع دفعات مفعَّل (tracksBatches).
  const item = await json('POST', '/inventory/items', {
    name: 'طماطم تجريبية', unit: 'كجم', price: 6, taxable: false, isSellable: true, isStockTracked: true, tracksBatches: true,
  });
  summary.items += 1;
  const customer = await json('POST', '/customers', { name: 'عميل خضار تجريبي' });
  summary.customers += 1;

  for (let m = 5; m >= 0; m -= 1) {
    const date = monthsAgo(m, 10);
    const invoice = await json('POST', '/purchase-invoices', {
      supplierEntityId: supplierId, invoiceDate: date, warehouseId, isCashMarketPurchase: true,
      lines: [{ itemId: item.data.id, qty: 100, unitCost: 3.5, taxStatus: 'exempt', batchNo: `BATCH-${m}`, expiryDate: daysFromNow(m === 0 ? 10 : -1) }],
    });
    await json('POST', `/purchase-invoices/${invoice.data.id}/post`, undefined);
    summary.purchaseInvoices += 1;

    const sale = await json('POST', '/pos/checkout', {
      cashierId, warehouseId, payMethod: 'cash', payMethodLabel: 'نقدي',
      items: [{ itemId: item.data.id, qty: 5 }], businessDateOverride: date,
    });
    if (sale.status === 201) summary.sales += 1;
  }

  // مستند هالك (تلف/فساد) — نفس آلية common-foundations Phase 2.
  let reasons = await json('GET', '/waste/reasons', undefined);
  let reasonId = reasons.data?.[0]?.id;
  if (!reasonId) {
    const created = await json('POST', '/waste/reasons', { label: 'تلف تجريبي' });
    reasonId = created.data.id;
  }
  const waste = await json('POST', '/waste', { warehouseId, reasonId, lines: [{ itemId: item.data.id, qty: 2 }] });
  if (waste.status === 201) summary.waste = 1;

  return summary;
}

module.exports = { seed };
