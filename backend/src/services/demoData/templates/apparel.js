// قالب البيانات التجريبية: ملابس وأحذية وشماغات — طلب F. يُغطّي ما يخصّ هذا القطاع تحديداً:
// متغيّرات لون×مقاس (جدول مقاسات + توليد)، عرض تلقائي، قسيمة من مردود، عمولة بائع — كلها
// خاصيات طلب E (Phase 1/2) وليست في قالب "retail" العام.
function monthsAgo(n, day = 10) {
  const d = new Date();
  d.setUTCMonth(d.getUTCMonth() - n, day);
  return d.toISOString().slice(0, 10);
}

async function seed({ json }) {
  const summary = { parentItems: 0, variants: 0, customers: 0, suppliers: 0, purchaseInvoices: 0, sales: 0, voucher: 0, promotion: 0, commission: 0 };

  const wh = await json('POST', '/inventory/warehouses', { name: 'فرع ملابس تجريبي' });
  const warehouseId = wh.data.id;
  const cashier = await json('POST', '/pos/cashiers', { name: 'كاشير ملابس تجريبي' });
  const cashierId = cashier.data.id;
  const supplier = await json('POST', '/suppliers', { name: 'مورّد ملابس تجريبي' });
  const supplierId = supplier.data.id;
  summary.suppliers += 1;

  const sizeChart = await json('POST', '/inventory/size-charts', { name: 'مقاسات تجريبية', values: ['S', 'M', 'L'] });
  const parent = await json('POST', '/inventory/items', {
    name: 'قميص تجريبي', unit: 'قطعة', price: 100, taxable: true, isSellable: true, isStockTracked: true,
    customFieldValues: { department: 'رجالي', brand: 'ماركة تجريبية' },
  });
  summary.parentItems += 1;
  const variants = await json('POST', `/inventory/items/${parent.data.id}/generate-variants`, { colors: ['أبيض', 'أسود'], sizeChartId: sizeChart.data.id });
  const variantItems = Array.isArray(variants.data) ? variants.data : [];
  summary.variants = variantItems.length;
  for (const v of variantItems) {
    await json('POST', `/inventory/items/${v.id}/receive`, { warehouseId, qty: 10, unitCost: 55, date: monthsAgo(6, 1) });
  }

  const employee = await json('POST', '/employees', { name: 'بائعة تجريبية' });
  const salespersonId = employee.data.id;
  await json('POST', '/commission-rules', { scopeType: 'global', ratePercent: 5 });
  summary.commission = 1;
  const promo = await json('POST', '/promotions', { name: 'خصم تجريبي 10%', kind: 'percent_off', scopeType: 'all', discountPercent: 10 });
  summary.promotion = 1;

  const customer = await json('POST', '/customers', { name: 'عميلة ملابس تجريبية' });
  summary.customers += 1;

  const saleIds = [];
  for (let m = 5; m >= 0; m -= 1) {
    const date = monthsAgo(m, 10);
    const invoice = await json('POST', '/purchase-invoices', {
      supplierEntityId: supplierId, invoiceDate: date, warehouseId,
      lines: [{ itemId: variantItems[0].id, qty: 5, unitCost: 55, taxStatus: 'subject' }],
    });
    await json('POST', `/purchase-invoices/${invoice.data.id}/post`, undefined);
    summary.purchaseInvoices += 1;

    const v = variantItems[m % variantItems.length];
    const sale = await json('POST', '/pos/checkout', {
      cashierId, warehouseId, payMethod: 'cash', payMethodLabel: 'نقدي', salespersonId,
      items: [{ itemId: v.id, qty: 1 }], businessDateOverride: date,
    });
    saleIds.push(sale.data.id);
    summary.sales += 1;
  }

  // مردود بقسيمة من آخر عملية بيع — تمييز خاصية طلب E تحديداً (voucher/store-credit).
  const lastSale = await json('GET', `/pos/invoices/${saleIds[saleIds.length - 1]}`, undefined);
  const custForVoucher = await json('POST', '/pos/checkout', {
    cashierId, warehouseId, payMethod: 'cash', payMethodLabel: 'نقدي', customerId: customer.data.id,
    items: [{ itemId: variantItems[0].id, qty: 1 }], businessDateOverride: monthsAgo(1, 5),
  });
  const ret = await json('POST', `/pos/invoices/${custForVoucher.data.id}/return`, {
    lines: [{ itemId: variantItems[0].id, qty: 1 }], refundMode: 'voucher', voucherExpiresDays: 180, businessDateOverride: monthsAgo(0, 10),
  });
  if (ret.status === 201) summary.voucher = 1;

  return summary;
}

module.exports = { seed };
