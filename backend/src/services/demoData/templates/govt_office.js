// قالب البيانات التجريبية: مكتب خدمات وتعقيب معاملات (طلب G) — نفس أسلوب كل قوالب طلب F (نداءات
// HTTP حقيقية لا تكرار لمنطق الأعمال)، موزَّع على آخر 6 أشهر عبر businessDateOverride (مدير
// فقط، مدعوم أصلاً في posCheckout.js ومُضاف هنا بنفس النمط حصراً لفوترة المعاملة والمصروف
// بالنيابة — انظر header خدمة govtTransactions.js). أموال الأمانة والعقود المتكررة لا تحتاجان
// توزيعاً زمنياً اصطناعياً مماثلاً (انظر الأسباب في الكود أدناه).
function monthsAgo(n, day = 10) {
  const d = new Date();
  d.setUTCMonth(d.getUTCMonth() - n, day);
  return d.toISOString().slice(0, 10);
}

async function seed({ json }) {
  const summary = {
    services: 0, customers: 0, agents: 0, transactions: 0, onbehalfExpenses: 0, invoices: 0,
    trustFunds: 0, documentCustody: 0, customerDocuments: 0, recurringContracts: 0,
  };

  const cashier = await json('POST', '/pos/cashiers', { name: 'كاشير المكتب (تجريبي)' });
  const cashierId = cashier.data.id;

  // رمز فريد لكل تنفيذ (govt_services.code UNIQUE) — يسمح بتحميل القالب مرتين دون تعارض، بنفس
  // متطلَّب "التحميل مرتين ينجح" الذي تثبته كل قوالب طلب F.
  const runSuffix = Date.now();
  const catalog1 = await json('POST', '/govt-services/catalog', {
    code: `residency-renewal-demo-${runSuffix}`, name: 'تجديد إقامة', officeFeeTaxTreatment: 'taxable', officeFeeDefaultAmount: 115,
    hasGovtFee: true, govtFeeTaxTreatment: 'out_of_scope',
  });
  const catalog2 = await json('POST', '/govt-services/catalog', {
    code: `cr-renewal-demo-${runSuffix}`, name: 'تجديد سجل تجاري', officeFeeTaxTreatment: 'taxable', officeFeeDefaultAmount: 230,
    hasGovtFee: true, govtFeeTaxTreatment: 'out_of_scope',
  });
  summary.services += 2;

  const customers = [];
  for (const name of ['عميل تعقيب تجريبي أ', 'عميل تعقيب تجريبي ب']) {
    const c = await json('POST', '/customers', { name });
    customers.push(c.data.id);
    summary.customers += 1;
  }
  const agent = await json('POST', '/employees', { name: 'معقّب تجريبي' });
  const agentId = agent.data.id;
  summary.agents += 1;

  // عمولة 5% على رسم المكتب لهذا النوع من المعاملات تحديداً — يُظهر تقرير "إنتاجية وعمولات
  // المعقّبين" رقماً غير صفري.
  await json('POST', '/commission-rules', { scopeType: 'transaction_type', scopeValue: catalog1.data.code, ratePercent: 5 });

  // معاملة كل شهر لآخر 6 أشهر، بالتناوب بين الخدمتين والعميلين — تُفتَح، تُعتمَد، يُسجَّل عليها
  // مصروف نيابة عن العميل، ثم تُفوتَر، كل ذلك بتاريخ الشهر نفسه.
  for (let m = 5; m >= 0; m -= 1) {
    const date = monthsAgo(m, 12);
    const service = m % 2 === 0 ? catalog1.data : catalog2.data;
    const customerId = customers[m % customers.length];

    const txn = await json('POST', '/govt-services/transactions', {
      customerEntityId: customerId, govtServiceId: service.id, agentEntityId: agentId, officeFeeAmount: service.office_fee_default_amount,
    });
    summary.transactions += 1;

    await json('POST', `/work-orders/${txn.data.id}/approve`, {});

    await json('POST', `/govt-services/transactions/${txn.data.id}/onbehalf-expenses`, {
      customerEntityId: customerId, authority: 'الجهة الحكومية المختصة', amount: 300 + m * 10, referenceNo: `REF-${m}`, cashierId, businessDateOverride: date,
    });
    summary.onbehalfExpenses += 1;

    await json('POST', `/govt-services/transactions/${txn.data.id}/invoice`, { cashierId, businessDateOverride: date });
    summary.invoices += 1;
  }

  // عهدة مستند أصلي على آخر معاملة مفتوحة فعلياً — لم تُسلَّم بعد، لتظهر في تقرير العهدة القائمة.
  const openTxn = await json('POST', '/govt-services/transactions', {
    customerEntityId: customers[0], govtServiceId: catalog1.data.id, agentEntityId: agentId, officeFeeAmount: catalog1.data.office_fee_default_amount,
  });
  summary.transactions += 1;
  await json('POST', '/govt-services/document-custody', { customerEntityId: customers[0], workOrderId: openTxn.data.id, docType: 'جواز سفر', docNumber: 'P1234567' });
  summary.documentCustody += 1;

  // أموال أمانة تموّل معاملتين مستقبليتين للعميل الثاني — لا داعٍ لتوزيعها زمنياً (ليست مستنداً
  // "تاريخياً" بل رصيداً حالياً قائماً، تماماً كما لا تُوزَّع الأرصدة الافتتاحية لأي قالب آخر).
  const trust = await json('POST', '/deposits/trust', { customerEntityId: customers[1], amount: 1000, cashierId });
  summary.trustFunds += 1;
  const trustTxnA = await json('POST', '/govt-services/transactions', { customerEntityId: customers[1], govtServiceId: catalog1.data.id, officeFeeAmount: 115 });
  await json('POST', `/govt-services/transactions/${trustTxnA.data.id}/invoice`, { cashierId, drawFromTrustDepositId: trust.data.deposit.id });
  summary.transactions += 1; summary.invoices += 1;

  // مستند عميل قريب الانتهاء (لتجربة قائمة التنبيه) وآخر بعيد الانتهاء.
  await json('POST', '/govt-services/customer-documents', {
    customerEntityId: customers[0], docType: 'إقامة', docNumber: 'IQ-DEMO-1',
    expiryDate: new Date(Date.now() + 15 * 86400000).toISOString().slice(0, 10),
  });
  await json('POST', '/govt-services/customer-documents', {
    customerEntityId: customers[1], docType: 'سجل تجاري', docNumber: 'CR-DEMO-1',
    expiryDate: new Date(Date.now() + 200 * 86400000).toISOString().slice(0, 10),
  });
  summary.customerDocuments += 2;

  // عقد متابعة متكرر شهري، بدأ قبل أسبوع حتى تولِّد شاشة العقود دورة مستحقة واحدة جاهزة للاعتماد.
  await json('POST', '/govt-services/recurring-contracts', {
    customerEntityId: customers[0], description: 'عقد متابعة شهري (تجريبي)', periodType: 'monthly', amount: 230,
    taxTreatment: 'taxable', startDate: new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10),
  });
  summary.recurringContracts += 1;
  await json('POST', '/govt-services/recurring-contracts/generate-runs', {});

  return summary;
}

module.exports = { seed };
