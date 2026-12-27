// قالب البيانات التجريبية: تجزئة عامة (retail/general) — طلب F. يُنشئ بيانات واقعية عبر نفس
// نداءات الـAPI التي يستخدمها أي مستخدم فعلي (لا تكرار لمنطق الأعمال)، موزَّعة على آخر 6 أشهر
// (لا نحتاج "السنة المالية" كاملة لإظهار أرقام غير فارغة في كل تقرير — 6 أشهر كافية وواقعية
// أكثر من توزيع بيانات على أشهر مستقبلية لم تأتِ بعد). كل مستند يُنشَأ هنا يُعلَّم is_demo=true
// تلقائياً لاحقاً (مقارنة قبل/بعد في demoDataService.js) — هذا الملف لا يلمس is_demo إطلاقاً.
function monthsAgo(n, day = 10) {
  const d = new Date();
  d.setUTCMonth(d.getUTCMonth() - n, day);
  return d.toISOString().slice(0, 10);
}

async function seed({ json }) {
  const summary = { items: 0, customers: 0, suppliers: 0, purchaseInvoices: 0, sales: 0, returns: 0, receipts: 0, payments: 0 };

  const wh = await json('POST', '/inventory/warehouses', { name: 'الفرع الرئيسي (تجريبي)' });
  const warehouseId = wh.data.id;
  const cashier = await json('POST', '/pos/cashiers', { name: 'كاشير العرض التجريبي' });
  const cashierId = cashier.data.id;
  const supplier = await json('POST', '/suppliers', { name: 'مورّد تجريبي عام' });
  const supplierId = supplier.data.id;
  summary.suppliers += 1;

  const itemDefs = [
    { name: 'منتج تجريبي 1', price: 25, cost: 15 },
    { name: 'منتج تجريبي 2', price: 60, cost: 35 },
    { name: 'منتج تجريبي 3', price: 120, cost: 70 },
    { name: 'منتج تجريبي 4', price: 15, cost: 8 },
  ];
  const items = [];
  for (const def of itemDefs) {
    const it = await json('POST', '/inventory/items', { name: def.name, unit: 'قطعة', price: def.price, taxable: true, isSellable: true, isStockTracked: true });
    items.push({ id: it.data.id, ...def });
    summary.items += 1;
  }

  // رصيد افتتاحي لصنفين قبل 6 أشهر (حساب 3900 "الأرصدة الافتتاحية" — نفس مسار /receive العادي).
  await json('POST', `/inventory/items/${items[0].id}/receive`, { warehouseId, qty: 50, unitCost: items[0].cost, date: monthsAgo(6, 1) });
  await json('POST', `/inventory/items/${items[1].id}/receive`, { warehouseId, qty: 30, unitCost: items[1].cost, date: monthsAgo(6, 1) });

  const customers = [];
  for (const name of ['عميل تجريبي أ', 'عميل تجريبي ب']) {
    const c = await json('POST', '/customers', { name });
    customers.push(c.data.id);
    summary.customers += 1;
  }

  const saleInvoiceIds = [];
  for (let m = 5; m >= 0; m -= 1) {
    const date = monthsAgo(m, 10);
    // فاتورة شراء شهرية (تجديد مخزون) — invoiceDate مدعوم أصلاً في /purchase-invoices.
    const draft = await json('POST', '/purchase-invoices', {
      supplierEntityId: supplierId, invoiceDate: date, warehouseId,
      lines: items.map((it) => ({ itemId: it.id, qty: 10, unitCost: it.cost, taxStatus: 'subject' })),
    });
    await json('POST', `/purchase-invoices/${draft.data.id}/post`, undefined);
    summary.purchaseInvoices += 1;

    // بيعان نقديان + بيع آجل واحد كل شهر — businessDateOverride (مدير فقط) هو ما يسمح بتوزيع
    // المبيعات على الأشهر بدل كلها "اليوم" (انظر posCheckout.js للتفصيل).
    for (let s = 0; s < 2; s += 1) {
      const it = items[(m + s) % items.length];
      const sale = await json('POST', '/pos/checkout', {
        cashierId, warehouseId, payMethod: 'cash', payMethodLabel: 'نقدي',
        items: [{ itemId: it.id, qty: 1 + s }], businessDateOverride: date,
      });
      saleInvoiceIds.push(sale.data.id);
      summary.sales += 1;
    }
    const creditSale = await json('POST', '/pos/checkout', {
      cashierId, warehouseId, payMethod: 'credit_customer', payMethodLabel: 'آجل', customerId: customers[m % customers.length],
      items: [{ itemId: items[2].id, qty: 1 }], businessDateOverride: date,
    });
    saleInvoiceIds.push(creditSale.data.id);
    summary.sales += 1;
  }

  // مردود بيع واحد (آخر فاتورة نقدية) بتاريخ اليوم نفسه للفاتورة الأصلية — منطقي، لا نافذة
  // إرجاع تُنتهَك.
  const lastCashSaleId = saleInvoiceIds[saleInvoiceIds.length - 2];
  const lastCashSale = await json('GET', `/pos/invoices/${lastCashSaleId}`, undefined);
  if (lastCashSale.data?.lines?.[0]) {
    await json('POST', `/pos/invoices/${lastCashSaleId}/return`, {
      lines: [{ itemId: lastCashSale.data.lines[0].item_id, qty: 1 }],
      businessDateOverride: monthsAgo(0, 10),
    });
    summary.returns += 1;
  }

  // سند قبض من أحد عملاء الآجل + سند سداد للمورّد — يُظهران حركة في كشف حساب كل منهما.
  await json('POST', `/customers/${customers[0]}/receipts`, { amount: 50, receiptAccountCode: '1010', entryDate: monthsAgo(1, 15), description: 'سند قبض تجريبي' });
  summary.receipts += 1;
  await json('POST', `/suppliers/${supplierId}/payments`, { amount: 200, paymentAccountCode: '1010', entryDate: monthsAgo(1, 20), description: 'سند سداد تجريبي' });
  summary.payments += 1;

  return summary;
}

module.exports = { seed };
