// قالب البيانات التجريبية: أقمشة وتفصيل — طلب F. يُغطّي ما يخصّ هذا القطاع تحديداً: رولّات
// قماش (دفعة = رقم الرول، عبر نفس آلية الدفعات العامة)، ملف قياس عميلة، وأمر عمل تفصيل
// (work_orders بـkind='تفصيل') — خاصيات طلب C/مشغل نسائي، لا موجودة في أي قالب آخر.
function monthsAgo(n, day = 10) {
  const d = new Date();
  d.setUTCMonth(d.getUTCMonth() - n, day);
  return d.toISOString().slice(0, 10);
}

async function seed({ json }) {
  const summary = { fabricItems: 0, garmentItems: 0, customers: 0, suppliers: 0, purchaseInvoices: 0, sales: 0, measurementProfile: 0, workOrder: 0 };

  const wh = await json('POST', '/inventory/warehouses', { name: 'مستودع أقمشة تجريبي' });
  const warehouseId = wh.data.id;
  const cashier = await json('POST', '/pos/cashiers', { name: 'كاشير أقمشة تجريبي' });
  const cashierId = cashier.data.id;
  const supplier = await json('POST', '/suppliers', { name: 'مورّد أقمشة تجريبي' });
  const supplierId = supplier.data.id;
  summary.suppliers += 1;

  const fabric = await json('POST', '/inventory/items', { name: 'قماش تجريبي (قطن)', unit: 'متر', price: 18, taxable: true, isSellable: true, isStockTracked: true, tracksBatches: true });
  summary.fabricItems += 1;
  const garment = await json('POST', '/inventory/items', { name: 'فستان تفصيل تجريبي', unit: 'قطعة', price: 250, taxable: true, isSellable: true, isStockTracked: false });
  summary.garmentItems += 1;

  const customer = await json('POST', '/customers', { name: 'عميلة أقمشة تجريبية' });
  summary.customers += 1;

  for (let m = 5; m >= 0; m -= 1) {
    const date = monthsAgo(m, 10);
    const invoice = await json('POST', '/purchase-invoices', {
      supplierEntityId: supplierId, invoiceDate: date, warehouseId,
      lines: [{ itemId: fabric.data.id, qty: 60, unitCost: 10, taxStatus: 'subject', batchNo: `ROLL-${m}` }],
    });
    await json('POST', `/purchase-invoices/${invoice.data.id}/post`, undefined);
    summary.purchaseInvoices += 1;

    const sale = await json('POST', '/pos/checkout', {
      cashierId, warehouseId, payMethod: 'cash', payMethodLabel: 'نقدي',
      items: [{ itemId: fabric.data.id, qty: 4 }], businessDateOverride: date,
    });
    if (sale.status === 201) summary.sales += 1;
  }

  // ملف قياس + أمر عمل تفصيل — بلا وصفة (BOM) مطلوبة؛ outputItemId كافٍ لأمر تفصيل بسيط.
  const profile = await json('POST', '/measurement-profiles', { customerEntityId: customer.data.id, garmentType: 'فستان', label: 'قياس تجريبي' });
  if (profile.status === 201) summary.measurementProfile = 1;
  const workOrder = await json('POST', '/work-orders', {
    kind: 'تفصيل', customerEntityId: customer.data.id, outputItemId: garment.data.id, plannedQty: 1, sourceWarehouseId: warehouseId,
  });
  if (workOrder.status === 201) summary.workOrder = 1;

  return summary;
}

module.exports = { seed };
