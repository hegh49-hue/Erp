// قالب البيانات التجريبية: مطعم — طلب F. أصنافه قائمة طعام (خدمية غالباً — لا تتبّع مخزون لكل
// طبق)، مع مشتريات مكوّنات حقيقية (خضار/لحوم مثلاً) تتبّع مخزوناً. يُغطّي الخاص بالمطعم: أنواع
// طلب الصالة/التيك أواي/التوصيل (orderType في /pos/checkout)، وحجز طاولة (نفس آلية reservations
// العامة) بعربون وتسليم. لا أوامر إنتاج/طلبات فروع هنا عمداً — تلك سلسلة تشغيل متعدد الفروع
// بخطوات تعتمد "يوم عمل اليوم" فعلياً (approve-day)، لا تصلح لتأريخ تجريبي مُسبَق بأمان، وهي
// ميزة سلاسل فروع لا شرط أساسي لأي مطعم.
function monthsAgo(n, day = 10) {
  const d = new Date();
  d.setUTCMonth(d.getUTCMonth() - n, day);
  return d.toISOString().slice(0, 10);
}

async function seed({ json }) {
  const summary = { items: 0, ingredients: 0, customers: 0, suppliers: 0, purchaseInvoices: 0, sales: 0, reservation: 0 };

  const wh = await json('POST', '/inventory/warehouses', { name: 'مطبخ تجريبي' });
  const warehouseId = wh.data.id;
  const cashier = await json('POST', '/pos/cashiers', { name: 'كاشير المطعم التجريبي' });
  const cashierId = cashier.data.id;
  const supplier = await json('POST', '/suppliers', { name: 'مورّد مواد غذائية تجريبي' });
  const supplierId = supplier.data.id;
  summary.suppliers += 1;

  // أصناف قائمة طعام (خدمية — لا تتبّع مخزون لكل طبق، بيع مباشر).
  const dishDefs = [
    { name: 'طبق تجريبي 1', price: 35 }, { name: 'طبق تجريبي 2', price: 55 }, { name: 'طبق تجريبي 3', price: 20 },
  ];
  const dishes = [];
  for (const def of dishDefs) {
    const it = await json('POST', '/inventory/items', { name: def.name, unit: 'طبق', price: def.price, taxable: true, isSellable: true, isStockTracked: false });
    dishes.push({ id: it.data.id, price: def.price });
    summary.items += 1;
  }

  // مكوّنات حقيقية تُشترى وتُخزَّن (توضح حركة مخزون/مشتريات واقعية لمطعم).
  const ingredientDefs = [{ name: 'مكوّن تجريبي (خضار)', cost: 6 }, { name: 'مكوّن تجريبي (لحوم)', cost: 22 }];
  const ingredients = [];
  for (const def of ingredientDefs) {
    const it = await json('POST', '/inventory/items', { name: def.name, unit: 'كجم', price: def.cost * 1.5, taxable: false, isSellable: false, isStockTracked: true });
    ingredients.push({ id: it.data.id, cost: def.cost });
    summary.ingredients += 1;
  }
  await json('POST', `/inventory/items/${ingredients[0].id}/receive`, { warehouseId, qty: 40, unitCost: ingredients[0].cost, date: monthsAgo(6, 1) });

  const customer = await json('POST', '/customers', { name: 'عميل مطعم تجريبي' });
  summary.customers += 1;

  const orderTypes = ['صالة', 'تيك أواي', 'توصيل'];
  for (let m = 5; m >= 0; m -= 1) {
    const date = monthsAgo(m, 8);
    const invoice = await json('POST', '/purchase-invoices', {
      supplierEntityId: supplierId, invoiceDate: date, warehouseId,
      lines: ingredients.map((ing) => ({ itemId: ing.id, qty: 15, unitCost: ing.cost, taxStatus: 'exempt' })),
    });
    await json('POST', `/purchase-invoices/${invoice.data.id}/post`, undefined);
    summary.purchaseInvoices += 1;

    for (let s = 0; s < orderTypes.length; s += 1) {
      const dish = dishes[(m + s) % dishes.length];
      await json('POST', '/pos/checkout', {
        cashierId, orderType: orderTypes[s], payMethod: 'cash', payMethodLabel: 'نقدي',
        items: [{ itemId: dish.id, qty: 1 }], businessDateOverride: date,
      });
      summary.sales += 1;
    }
  }

  // حجز طاولة بعربون وتسليم (آلية الحجوزات العامة — common-foundations Phase 4)، اليوم فعلياً
  // (لا تأريخ مُسبَق — /reservations لا يدعم تأريخاً يدوياً ولم يُضَف هنا عمداً).
  const reservation = await json('POST', '/reservations', { customerId: customer.data.id, warehouseId, lines: [{ itemId: dishes[0].id, qty: 2, unitPrice: dishes[0].price, taxable: true }] });
  if (reservation.status === 201) {
    await json('POST', `/reservations/${reservation.data.id}/payments`, { amount: 20, payMethodLabel: 'نقدي', cashierId });
    await json('POST', `/reservations/${reservation.data.id}/deliver`, { cashierId });
    summary.reservation = 1;
  }

  return summary;
}

module.exports = { seed };
