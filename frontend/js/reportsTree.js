// شجرة التقارير — نفس بنية شجرة الإعدادات (js/settingsTree.js) تماماً: فئات قابلة للطي + بحث
// + تصفّح بالأسهم، لكن كل الأوراق هنا للقراءة فقط وتُفتح في لوحة تقارير عامة واحدة
// (#rp-generic) عبر renderGenericReport (js/reportsCommon.js) بدلاً من لوحة HTML مستقلة لكل
// تقرير. كل تقرير غير متاح فعلياً (لعدم وجود وحدته بعد) يبقى ظاهراً في الشجرة لكنه يُعرض
// بحالة "غير متاح" بدلاً من اختراع بيانات — انظر `available:false` أدناه.

let reportsAccountsCache = null;
async function getReportAccountByCode(code) {
  if (!reportsAccountsCache) reportsAccountsCache = await Api.get('/accounts');
  return reportsAccountsCache.find((a) => a.code === code);
}

async function fetchCustomerOptions() { return Api.get('/customers?customerType=regular'); }
async function fetchSupplierOptions() { return Api.get('/suppliers'); }
async function fetchCashierOptions() {
  const cashboxAccount = await getReportAccountByCode('1000');
  if (!cashboxAccount) return [];
  const data = await Api.get(`/subledger/${cashboxAccount.id}`);
  return data.entities;
}
async function fetchWarehouseOptions() { return Api.get('/inventory/warehouses'); }
async function fetchItemOptions() { return (await Api.get('/inventory/items')).map((i) => ({ id: i.id, name: i.name, code: i.sku })); }

const REPORTS_TREE = [
  {
    id: 'customers', label: 'تقارير العملاء', children: [
      {
        id: 'cust-info', label: 'بيانات العملاء', render: () => renderGenericReport('rp-generic', {
          title: 'بيانات العملاء', description: 'قائمة بكل العملاء المسجّلين وبياناتهم الأساسية.',
          filters: [],
          load: async () => {
            const rows = await Api.get('/customers');
            return { columns: [{ key: 'code', label: 'الكود' }, { key: 'name', label: 'الاسم' }, { key: 'phone', label: 'الجوال' }, { key: 'vatNumber', label: 'الرقم الضريبي' }], rows: rows.map((r) => ({ code: r.code, name: r.name, phone: r.extra?.phone || '', vatNumber: r.extra?.vatNumber || '' })) };
          },
        }),
      },
      {
        id: 'cust-statement', label: 'كشف حساب عميل', render: () => renderGenericReport('rp-generic', {
          title: 'كشف حساب عميل', description: 'الحركات المحاسبية المسجّلة على عميل محدد خلال الفترة، مع الرصيد التراكمي.',
          filters: [{ type: 'entityPicker', key: 'entityId', label: 'العميل', fetchOptions: fetchCustomerOptions }, { type: 'period' }],
          load: async (v) => {
            if (!v.entityId) return { columns: [{ key: 'x', label: '' }], rows: [] };
            const account = await getReportAccountByCode('1100');
            const params = new URLSearchParams({ entityId: v.entityId });
            if (v.periodId) params.set('periodId', v.periodId); else { if (v.from) params.set('from', v.from); if (v.to) params.set('to', v.to); }
            const data = await Api.get(`/reports/ledger/${account.id}?${params}`);
            return {
              columns: [{ key: 'entry_date', label: 'التاريخ' }, { key: 'description', label: 'البيان' }, { key: 'debit', label: 'مدين', type: 'money' }, { key: 'credit', label: 'دائن', type: 'money' }, { key: 'running', label: 'الرصيد', type: 'money' }],
              rows: data.rows, totals: { label: 'الرصيد الختامي', values: { running: data.closingBalance } },
            };
          },
        }),
      },
      {
        id: 'cust-balances', label: 'أرصدة العملاء', render: () => renderGenericReport('rp-generic', {
          title: 'أرصدة العملاء', description: 'رصيد كل عميل حتى تاريخ معيّن.',
          filters: [{ type: 'date', key: 'asOf', label: 'حتى تاريخ' }],
          load: async (v) => {
            const data = await Api.get(`/reports/customers/balances${v.asOf ? '?asOf=' + v.asOf : ''}`);
            return { columns: [{ key: 'code', label: 'الكود' }, { key: 'name', label: 'الاسم' }, { key: 'balance', label: 'الرصيد', type: 'money' }], rows: data.rows, totals: { label: 'الإجمالي', values: { balance: data.total } } };
          },
        }),
      },
      {
        id: 'cust-aging', label: 'أعمار الديون', render: () => renderGenericReport('rp-generic', {
          title: 'أعمار ديون العملاء', description: 'تصنيف مبسّط: يُصنَّف كامل رصيد العميل حسب عمر آخر حركة محاسبية مسجّلة عليه (وليس حسب فواتير مفردة مستحقة، إذ لا يوجد في هذا الإصدار نظام مطابقة فواتير مفتوحة لكل عميل).',
          filters: [{ type: 'date', key: 'asOf', label: 'حتى تاريخ' }],
          load: async (v) => {
            const data = await Api.get(`/reports/customers/aging${v.asOf ? '?asOf=' + v.asOf : ''}`);
            return {
              columns: [{ key: 'code', label: 'الكود' }, { key: 'name', label: 'الاسم' }, { key: 'balance', label: 'الرصيد', type: 'money' }, { key: 'ageDays', label: 'عمر آخر حركة (يوم)' }, { key: 'bucket', label: 'الفئة العمرية' }],
              rows: data.rows,
            };
          },
        }),
      },
      {
        id: 'cust-overdue', label: 'العملاء المتأخرون', render: () => renderGenericReport('rp-generic', {
          title: 'العملاء المتأخرون', description: 'عملاء عليهم رصيد مستحق منذ أكثر من الحد المحدد (حسب تاريخ آخر حركة — انظر ملاحظة تقرير أعمار الديون).',
          filters: [{ type: 'number', key: 'thresholdDays', label: 'الحد الأدنى بالأيام', default: 30 }],
          load: async (v) => {
            const rows = await Api.get(`/reports/customers/overdue?thresholdDays=${v.thresholdDays || 30}`);
            return { columns: [{ key: 'code', label: 'الكود' }, { key: 'name', label: 'الاسم' }, { key: 'balance', label: 'الرصيد', type: 'money' }, { key: 'ageDays', label: 'عمر آخر حركة (يوم)' }], rows };
          },
        }),
      },
      {
        id: 'cust-sales', label: 'مبيعات كل عميل', render: () => renderGenericReport('rp-generic', {
          title: 'مبيعات كل عميل', description: 'إجمالي المبيعات المرتبطة باسم كل عميل خلال الفترة.',
          filters: [{ type: 'period' }],
          load: async (v) => {
            const params = new URLSearchParams(); if (v.periodId) params.set('periodId', v.periodId); else { if (v.from) params.set('from', v.from); if (v.to) params.set('to', v.to); }
            const rows = await Api.get(`/reports/customers/sales?${params}`);
            return { columns: [{ key: 'code', label: 'الكود' }, { key: 'name', label: 'الاسم' }, { key: 'invoice_count', label: 'عدد الفواتير' }, { key: 'total_sales', label: 'إجمالي المبيعات', type: 'money' }], rows };
          },
        }),
      },
      {
        id: 'cust-top', label: 'العملاء الأكثر شراءً', render: () => renderGenericReport('rp-generic', {
          title: 'العملاء الأكثر شراءً', description: 'أعلى 20 عميلاً من حيث إجمالي المبيعات خلال الفترة.',
          filters: [{ type: 'period' }],
          load: async (v) => {
            const params = new URLSearchParams(); if (v.periodId) params.set('periodId', v.periodId); else { if (v.from) params.set('from', v.from); if (v.to) params.set('to', v.to); }
            const rows = (await Api.get(`/reports/customers/sales?${params}`)).slice(0, 20);
            return { columns: [{ key: 'code', label: 'الكود' }, { key: 'name', label: 'الاسم' }, { key: 'total_sales', label: 'إجمالي المبيعات', type: 'money' }], rows };
          },
        }),
      },
    ],
  },
  {
    id: 'suppliers', label: 'تقارير الموردين', children: [
      {
        id: 'supp-info', label: 'بيانات الموردين', render: () => renderGenericReport('rp-generic', {
          title: 'بيانات الموردين', description: 'قائمة بكل الموردين المسجّلين وبياناتهم الأساسية.',
          filters: [],
          load: async () => {
            const rows = await Api.get('/suppliers');
            return { columns: [{ key: 'code', label: 'الكود' }, { key: 'name', label: 'الاسم' }, { key: 'vatNumber', label: 'الرقم الضريبي' }, { key: 'status', label: 'الحالة' }], rows: rows.map((r) => ({ code: r.code, name: r.name, vatNumber: r.extra?.vatNumber || '', status: r.is_active ? 'نشط' : 'موقوف' })) };
          },
        }),
      },
      {
        id: 'supp-statement', label: 'كشف حساب مورد', render: () => renderGenericReport('rp-generic', {
          title: 'كشف حساب مورد', description: 'الحركات المحاسبية المسجّلة على مورد محدد خلال الفترة، مع الرصيد التراكمي.',
          filters: [{ type: 'entityPicker', key: 'entityId', label: 'المورّد', fetchOptions: fetchSupplierOptions }, { type: 'period' }],
          load: async (v) => {
            if (!v.entityId) return { columns: [{ key: 'x', label: '' }], rows: [] };
            const account = await getReportAccountByCode('2000');
            const params = new URLSearchParams({ entityId: v.entityId });
            if (v.periodId) params.set('periodId', v.periodId); else { if (v.from) params.set('from', v.from); if (v.to) params.set('to', v.to); }
            const data = await Api.get(`/reports/ledger/${account.id}?${params}`);
            return {
              columns: [{ key: 'entry_date', label: 'التاريخ' }, { key: 'description', label: 'البيان' }, { key: 'debit', label: 'مدين', type: 'money' }, { key: 'credit', label: 'دائن', type: 'money' }, { key: 'running', label: 'الرصيد', type: 'money' }],
              rows: data.rows, totals: { label: 'الرصيد الختامي', values: { running: data.closingBalance } },
            };
          },
        }),
      },
      {
        id: 'supp-balances', label: 'أرصدة الموردين', render: () => renderGenericReport('rp-generic', {
          title: 'أرصدة الموردين', description: 'رصيد كل مورد حتى تاريخ معيّن.',
          filters: [{ type: 'date', key: 'asOf', label: 'حتى تاريخ' }],
          load: async (v) => {
            const data = await Api.get(`/reports/suppliers/balances${v.asOf ? '?asOf=' + v.asOf : ''}`);
            return { columns: [{ key: 'code', label: 'الكود' }, { key: 'name', label: 'الاسم' }, { key: 'balance', label: 'الرصيد', type: 'money' }], rows: data.rows, totals: { label: 'الإجمالي', values: { balance: data.total } } };
          },
        }),
      },
      {
        id: 'supp-aging', label: 'أعمار ديون الموردين', render: () => renderGenericReport('rp-generic', {
          title: 'أعمار ديون الموردين', description: 'تصنيف مبسّط حسب عمر آخر حركة محاسبية مسجّلة على كل مورد (نفس ملاحظة أعمار ديون العملاء).',
          filters: [{ type: 'date', key: 'asOf', label: 'حتى تاريخ' }],
          load: async (v) => {
            const data = await Api.get(`/reports/suppliers/aging${v.asOf ? '?asOf=' + v.asOf : ''}`);
            return {
              columns: [{ key: 'code', label: 'الكود' }, { key: 'name', label: 'الاسم' }, { key: 'balance', label: 'الرصيد', type: 'money' }, { key: 'ageDays', label: 'عمر آخر حركة (يوم)' }, { key: 'bucket', label: 'الفئة العمرية' }],
              rows: data.rows,
            };
          },
        }),
      },
      {
        id: 'supp-purchases', label: 'مشتريات كل مورد', render: () => renderGenericReport('rp-generic', {
          title: 'مشتريات كل مورد', available: false,
          description: 'لا توجد في هذا الإصدار وحدة فواتير شراء/مشتريات تسجّل تفاصيل الأصناف والكميات المشتراة من كل مورد — فقط سداد نقدي عام. لذلك لا يمكن عرض هذا التقرير دون اختلاق بيانات.',
          unavailableReason: 'لا توجد وحدة فواتير شراء في هذا الإصدار.',
        }),
      },
      {
        id: 'supp-payments', label: 'مدفوعات الموردين', render: () => renderGenericReport('rp-generic', {
          title: 'مدفوعات الموردين', description: 'كل سدادات الموردين المسجّلة عبر البنك.',
          filters: [{ type: 'period' }],
          load: async (v) => {
            const params = new URLSearchParams(); if (v.periodId) params.set('periodId', v.periodId); else { if (v.from) params.set('from', v.from); if (v.to) params.set('to', v.to); }
            const rows = await Api.get(`/reports/suppliers/payments?${params}`);
            return { columns: [{ key: 'entry_date', label: 'التاريخ' }, { key: 'supplier_name', label: 'المورّد' }, { key: 'amount', label: 'المبلغ', type: 'money' }, { key: 'description', label: 'البيان' }], rows };
          },
        }),
      },
      {
        id: 'supp-doc-alerts', label: 'تنبيهات انتهاء مستندات الموردين', render: () => renderGenericReport('rp-generic', {
          title: 'تنبيهات انتهاء مستندات الموردين', description: 'مرفقات الموردين (السجل التجاري، شهادة الضريبة، العقد) التي تنتهي خلال المدة المحددة.',
          filters: [{ type: 'number', key: 'withinDays', label: 'خلال كم يوماً', default: 60 }],
          load: async (v) => {
            const rows = await Api.get(`/suppliers/attachments/expiring?withinDays=${v.withinDays || 60}`);
            return { columns: [{ key: 'supplier_name', label: 'المورّد' }, { key: 'attachment_type', label: 'نوع المستند' }, { key: 'file_name', label: 'الملف' }, { key: 'expiry_date', label: 'تاريخ الانتهاء' }], rows };
          },
        }),
      },
    ],
  },
  {
    id: 'pos', label: 'تقارير الكاشير ونقاط البيع', children: [
      {
        id: 'pos-daily-closing', label: 'إقفال اليوم', render: () => renderGenericReport('rp-generic', {
          title: 'إقفال اليوم', description: 'ملخص مبيعات ومرتجعات وطرق دفع يوم عمل واحد.',
          filters: [{ type: 'date', key: 'businessDate', label: 'يوم العمل' }],
          load: async (v) => {
            const data = await Api.get(`/reports/pos-daily-closing${v.businessDate ? '?businessDate=' + v.businessDate : ''}`);
            return {
              columns: [{ key: 'payMethodLabel', label: 'طريقة الدفع' }, { key: 'netAmount', label: 'الصافي', type: 'money' }, { key: 'salesCount', label: 'عدد المبيعات' }, { key: 'returnsCount', label: 'عدد المرتجعات' }],
              rows: data.byPaymentMethod, totals: { label: `إجمالي اليوم (${data.invoiceCount} فاتورة، ${data.returnsCount} مرتجع)`, values: { netAmount: data.netTotal } },
            };
          },
        }),
      },
      {
        id: 'pos-cashier-control', label: 'مبيعات كل كاشير ولوحة ضبط الكاشير', render: () => renderGenericReport('rp-generic', {
          title: 'مبيعات كل كاشير ولوحة ضبط الكاشير', description: 'مبيعات ومرتجعات وخصومات ولاء وفروقات صندوق كل كاشير خلال الفترة. لا يوجد في هذا الإصدار تمييز بين أجهزة/طرفيات نقاط بيع متعددة لنفس الكاشير.',
          filters: [{ type: 'period' }],
          load: async (v) => {
            const params = new URLSearchParams(); if (v.periodId) params.set('periodId', v.periodId); else { if (v.from) params.set('from', v.from); if (v.to) params.set('to', v.to); }
            const rows = (await Api.get(`/reports/cashier-control?${params}`)).rows;
            return {
              columns: [
                { key: 'cashierName', label: 'الكاشير' }, { key: 'salesCount', label: 'عدد المبيعات' }, { key: 'salesTotal', label: 'إجمالي المبيعات', type: 'money' },
                { key: 'returnsTotal', label: 'إجمالي المرتجعات', type: 'money' }, { key: 'loyaltyDiscountTotal', label: 'خصومات الولاء', type: 'money' }, { key: 'cashVarianceTotal', label: 'فروقات الصندوق', type: 'money' },
              ],
              rows,
            };
          },
        }),
      },
      {
        id: 'pos-void-returns-discounts', label: 'الفواتير الملغاة/المرتجعة/الخصومات', render: () => renderGenericReport('rp-generic', {
          title: 'الفواتير المرتجعة وخصومات الولاء', description: 'ملاحظة: لا يوجد في هذا الإصدار تتبّع لإلغاء فاتورة بعد ترحيلها (voided) — فقط مرتجعات (مردودات) مسجّلة فعلياً وخصومات برنامج الولاء، وهما معروضان هنا مع اسم المستخدم المنفّذ.',
          filters: [{ type: 'period' }],
          load: async (v) => {
            const params = new URLSearchParams(); if (v.periodId) params.set('periodId', v.periodId); else { if (v.from) params.set('from', v.from); if (v.to) params.set('to', v.to); }
            const rows = await Api.get(`/reports/sales/returns?${params}`);
            return { columns: [{ key: 'number', label: 'رقم مستند المرتجع' }, { key: 'original_invoice_number', label: 'الفاتورة الأصلية' }, { key: 'business_date', label: 'التاريخ' }, { key: 'total', label: 'المبلغ', type: 'money' }, { key: 'created_by_name', label: 'المستخدم المنفّذ' }], rows };
          },
        }),
      },
      {
        id: 'pos-by-payment', label: 'المبيعات بحسب طريقة الدفع', render: () => renderGenericReport('rp-generic', {
          title: 'المبيعات بحسب طريقة الدفع', description: 'إجمالي المبيعات الصافية (بعد خصم المرتجعات) مجمّعة حسب طريقة الدفع.',
          filters: [{ type: 'period' }],
          load: async (v) => {
            const params = new URLSearchParams(); if (v.periodId) params.set('periodId', v.periodId); else { if (v.from) params.set('from', v.from); if (v.to) params.set('to', v.to); }
            const data = await Api.get(`/reports/pos-by-payment?${params}`);
            return {
              columns: [{ key: 'payMethodLabel', label: 'طريقة الدفع' }, { key: 'salesCount', label: 'عدد المبيعات' }, { key: 'returnsCount', label: 'عدد المرتجعات' }, { key: 'netAmount', label: 'الصافي', type: 'money' }],
              rows: data.methods, totals: { label: 'الإجمالي', values: { netAmount: data.grandTotal, salesCount: data.grandSalesCount, returnsCount: data.grandReturnsCount } },
            };
          },
        }),
      },
      {
        id: 'pos-by-hour', label: 'المبيعات بحسب الساعة', render: () => renderGenericReport('rp-generic', {
          title: 'المبيعات بحسب ساعة اليوم', description: 'إجمالي المبيعات مجمّعة حسب ساعة إصدار الفاتورة — "بحسب اليوم" متوفر ضمن تقارير المبيعات (يومية/شهرية/سنوية).',
          filters: [{ type: 'date', key: 'businessDate', label: 'يوم العمل' }],
          load: async (v) => {
            if (!v.businessDate) return { columns: [{ key: 'x', label: '' }], rows: [] };
            const all = await Api.get(`/reports/sales/detailed?from=${v.businessDate}&to=${v.businessDate}`);
            const byHour = new Map();
            all.forEach((r) => {
              const hour = new Date(r.issued_at).getHours();
              byHour.set(hour, (byHour.get(hour) || 0) + r.line_total);
            });
            const rows = Array.from(byHour.entries()).sort((a, b) => a[0] - b[0]).map(([hour, total]) => ({ hour: `${hour}:00`, total }));
            return { columns: [{ key: 'hour', label: 'الساعة' }, { key: 'total', label: 'الإجمالي', type: 'money' }], rows };
          },
        }),
      },
      {
        id: 'pos-cash-variance', label: 'فروقات الصندوق', render: () => renderGenericReport('rp-generic', {
          title: 'فروقات الصندوق', description: 'فروقات النقدية والشبكة المسجّلة عند إقفال كل وردية، لكل كاشير.',
          filters: [{ type: 'period' }],
          load: async (v) => {
            const params = new URLSearchParams(); if (v.periodId) params.set('periodId', v.periodId); else { if (v.from) params.set('from', v.from); if (v.to) params.set('to', v.to); }
            const rows = (await Api.get(`/reports/cashier-control?${params}`)).rows;
            return {
              columns: [{ key: 'cashierName', label: 'الكاشير' }, { key: 'shiftsCount', label: 'عدد الورديات' }, { key: 'cashVarianceTotal', label: 'فرق النقدية', type: 'money' }, { key: 'networkVarianceTotal', label: 'فرق الشبكة', type: 'money' }],
              rows: rows.filter((r) => r.shiftsCount > 0),
            };
          },
        }),
      },
    ],
  },
  {
    id: 'inventory', label: 'تقارير الأصناف والمخزون', children: [
      {
        id: 'inv-item-card', label: 'بطاقة صنف', render: () => renderGenericReport('rp-generic', {
          title: 'بطاقة صنف', description: 'أرصدة الصنف في كل مستودع وآخر حركاته.',
          filters: [{ type: 'entityPicker', key: 'itemId', label: 'الصنف', fetchOptions: fetchItemOptions }],
          load: async (v) => {
            if (!v.itemId) return { columns: [{ key: 'x', label: '' }], rows: [] };
            const data = await Api.get(`/reports/inventory/item-card/${v.itemId}`);
            return {
              columns: [{ key: 'move_date', label: 'التاريخ' }, { key: 'move_type', label: 'نوع الحركة' }, { key: 'warehouse_name', label: 'المستودع' }, { key: 'qty', label: 'الكمية' }, { key: 'unit_cost', label: 'التكلفة', type: 'money' }],
              rows: data.moves, totals: { label: `الرصيد الحالي: ${data.totalQty}`, values: {} },
            };
          },
        }),
      },
      {
        id: 'inv-valuation', label: 'أرصدة المخزون وقيمته', render: () => renderGenericReport('rp-generic', {
          title: 'أرصدة المخزون وقيمته', description: 'الكمية والقيمة الحالية (بمتوسط التكلفة) لكل صنف مخزّن.',
          filters: [],
          load: async () => {
            const data = await Api.get('/reports/inventory/stock-valuation');
            return { columns: [{ key: 'sku', label: 'الرمز' }, { key: 'name', label: 'الصنف' }, { key: 'qty', label: 'الكمية' }, { key: 'value', label: 'القيمة', type: 'money' }], rows: data.rows, totals: { label: 'الإجمالي', values: { value: data.totalValue } } };
          },
        }),
      },
      {
        id: 'inv-top-sellers', label: 'الأكثر مبيعاً', render: () => renderGenericReport('rp-generic', {
          title: 'الأصناف الأكثر مبيعاً', description: 'الأصناف الأعلى إيراداً خلال الفترة.',
          filters: [{ type: 'period' }],
          load: async (v) => {
            const params = new URLSearchParams(); if (v.periodId) params.set('periodId', v.periodId); else { if (v.from) params.set('from', v.from); if (v.to) params.set('to', v.to); }
            const data = await Api.get(`/reports/pos-sales-by-item?${params}`);
            return { columns: [{ key: 'label', label: 'الصنف' }, { key: 'qty', label: 'الكمية' }, { key: 'revenue', label: 'الإيراد', type: 'money' }], rows: data.rows.slice(0, 30) };
          },
        }),
      },
      {
        id: 'inv-bottom-sellers', label: 'الأقل مبيعاً', render: () => renderGenericReport('rp-generic', {
          title: 'الأصناف الأقل مبيعاً', description: 'الأصناف الأدنى إيراداً خلال الفترة (من نفس بيانات الأكثر مبيعاً، بترتيب عكسي).',
          filters: [{ type: 'period' }],
          load: async (v) => {
            const params = new URLSearchParams(); if (v.periodId) params.set('periodId', v.periodId); else { if (v.from) params.set('from', v.from); if (v.to) params.set('to', v.to); }
            const data = await Api.get(`/reports/pos-sales-by-item?${params}`);
            return { columns: [{ key: 'label', label: 'الصنف' }, { key: 'qty', label: 'الكمية' }, { key: 'revenue', label: 'الإيراد', type: 'money' }], rows: [...data.rows].reverse().slice(0, 30) };
          },
        }),
      },
      {
        id: 'inv-stale', label: 'الأصناف الراكدة', render: () => renderGenericReport('rp-generic', {
          title: 'الأصناف الراكدة', description: 'أصناف لم تتحرك خلال المدة المحددة.',
          filters: [{ type: 'number', key: 'withinDays', label: 'بدون حركة منذ (يوم)', default: 90 }],
          load: async (v) => {
            const rows = await Api.get(`/reports/inventory/stale-items?withinDays=${v.withinDays || 90}`);
            return { columns: [{ key: 'sku', label: 'الرمز' }, { key: 'name', label: 'الصنف' }, { key: 'qty', label: 'الكمية الحالية' }, { key: 'last_move_date', label: 'آخر حركة' }], rows };
          },
        }),
      },
      {
        id: 'inv-under-reorder', label: 'تحت حد الطلب', render: () => renderGenericReport('rp-generic', {
          title: 'الأصناف تحت حد الطلب', description: 'أصناف وصل رصيدها إلى حد الطلب أو أقل.',
          filters: [],
          load: async () => {
            const rows = await Api.get('/reports/inventory/under-reorder-point');
            return { columns: [{ key: 'sku', label: 'الرمز' }, { key: 'name', label: 'الصنف' }, { key: 'qty', label: 'الرصيد الحالي' }, { key: 'reorder_point', label: 'حد الطلب' }], rows };
          },
        }),
      },
      {
        id: 'inv-profitability', label: 'ربحية الأصناف', render: () => renderGenericReport('rp-generic', {
          title: 'ربحية الأصناف', description: 'الإيراد والتكلفة والربح لكل صنف خلال الفترة.',
          filters: [{ type: 'date', key: 'from', label: 'من' }, { type: 'date', key: 'to', label: 'إلى' }],
          load: async (v) => {
            const params = new URLSearchParams(); if (v.from) params.set('from', v.from); if (v.to) params.set('to', v.to);
            const rows = await Api.get(`/reports/inventory/profitability?${params}`);
            return { columns: [{ key: 'name', label: 'الصنف' }, { key: 'revenue', label: 'الإيراد', type: 'money' }, { key: 'cost', label: 'التكلفة', type: 'money' }, { key: 'profit', label: 'الربح', type: 'money' }, { key: 'marginPct', label: 'هامش الربح', type: 'pct' }], rows };
          },
        }),
      },
      {
        id: 'inv-counts', label: 'جرد وتسوية المخزون', render: () => renderGenericReport('rp-generic', {
          title: 'جرد وتسوية المخزون', description: 'عمليات الجرد المسجّلة وقيمة التسوية الناتجة عن كل منها.',
          filters: [],
          load: async () => {
            const rows = await Api.get('/reports/inventory/stock-counts');
            return { columns: [{ key: 'count_date', label: 'التاريخ' }, { key: 'warehouse_name', label: 'المستودع' }, { key: 'status', label: 'الحالة' }, { key: 'line_count', label: 'عدد الأصناف' }, { key: 'adjustment_value', label: 'قيمة التسوية', type: 'money' }], rows };
          },
        }),
      },
      {
        id: 'inv-by-category', label: 'تقرير مجموعات الأصناف', render: () => renderGenericReport('rp-generic', {
          title: 'تقرير مجموعات الأصناف', description: 'تجميع حسب حقل "الفئة" النصي الحالي للأصناف — ملاحظة: لا توجد في هذا الإصدار مجموعات/مجموعات فرعية رسمية بهيكل شجري، فقط هذا الحقل النصي.',
          filters: [],
          load: async () => {
            const rows = await Api.get('/reports/inventory/by-category');
            return { columns: [{ key: 'category', label: 'الفئة' }, { key: 'item_count', label: 'عدد الأصناف' }, { key: 'total_qty', label: 'إجمالي الكمية' }, { key: 'total_value', label: 'إجمالي القيمة', type: 'money' }], rows };
          },
        }),
      },
    ],
  },
  {
    id: 'sales', label: 'تقارير المبيعات', children: [
      {
        id: 'sales-period', label: 'يومية/شهرية/سنوية مع مقارنة', render: () => renderGenericReport('rp-generic', {
          title: 'المبيعات حسب الفترة', description: 'إجمالي المبيعات الصافية مجمّعة حسب اليوم أو الشهر أو السنة، مع مقارنة اختيارية بنفس الفترة من السنة السابقة.',
          filters: [{ type: 'select', key: 'groupBy', label: 'التجميع', options: [{ value: 'day', label: 'يومي' }, { value: 'month', label: 'شهري' }, { value: 'year', label: 'سنوي' }] }, { type: 'period' }, { type: 'checkbox', key: 'compare', label: 'مقارنة بالسنة السابقة' }],
          load: async (v) => {
            const params = new URLSearchParams({ groupBy: v.groupBy || 'day' }); if (v.periodId) params.set('periodId', v.periodId); else { if (v.from) params.set('from', v.from); if (v.to) params.set('to', v.to); } if (v.compare) params.set('compare', 'true');
            const data = await Api.get(`/reports/sales/period-summary?${params}`);
            const totals = { label: 'إجمالي الفترة', values: { net_total: data.currentTotals.netTotal } };
            if (data.comparison) totals.values.invoice_count = `(نفس الفترة السنة الماضية: ${money(data.comparison.netTotal)})`;
            return { columns: [{ key: 'period', label: 'الفترة' }, { key: 'net_total', label: 'صافي المبيعات', type: 'money' }, { key: 'invoice_count', label: 'عدد الفواتير' }], rows: data.rows, totals };
          },
        }),
      },
      {
        id: 'sales-by-branch', label: 'المبيعات بحسب الفرع', render: () => renderGenericReport('rp-generic', {
          title: 'المبيعات بحسب الفرع', description: 'صافي المبيعات مجمّعة حسب الفرع/المستودع.',
          filters: [{ type: 'period' }],
          load: async (v) => {
            const params = new URLSearchParams(); if (v.periodId) params.set('periodId', v.periodId); else { if (v.from) params.set('from', v.from); if (v.to) params.set('to', v.to); }
            const rows = await Api.get(`/reports/sales/by-branch?${params}`);
            return { columns: [{ key: 'warehouse_name', label: 'الفرع' }, { key: 'net_total', label: 'صافي المبيعات', type: 'money' }, { key: 'invoice_count', label: 'عدد الفواتير' }], rows };
          },
        }),
      },
      {
        id: 'sales-by-item', label: 'المبيعات بحسب الصنف', render: () => renderGenericReport('rp-generic', {
          title: 'المبيعات بحسب الصنف', description: 'إيراد وكمية كل صنف خلال الفترة.',
          filters: [{ type: 'period' }],
          load: async (v) => {
            const params = new URLSearchParams(); if (v.periodId) params.set('periodId', v.periodId); else { if (v.from) params.set('from', v.from); if (v.to) params.set('to', v.to); }
            const data = await Api.get(`/reports/pos-sales-by-item?${params}`);
            return { columns: [{ key: 'label', label: 'الصنف' }, { key: 'qty', label: 'الكمية' }, { key: 'revenue', label: 'الإيراد', type: 'money' }, { key: 'pct', label: 'النسبة', type: 'pct' }], rows: data.rows };
          },
        }),
      },
      {
        id: 'sales-by-category', label: 'المبيعات بحسب المجموعة', render: () => renderGenericReport('rp-generic', {
          title: 'المبيعات بحسب المجموعة', description: 'إيراد المبيعات مجمّعاً حسب حقل "الفئة" النصي للصنف (لا توجد مجموعات رسمية — انظر ملاحظة تقرير مجموعات الأصناف).',
          filters: [{ type: 'period' }],
          load: async (v) => {
            const params = new URLSearchParams({ groupBy: 'category' }); if (v.periodId) params.set('periodId', v.periodId); else { if (v.from) params.set('from', v.from); if (v.to) params.set('to', v.to); }
            const data = await Api.get(`/reports/pos-sales-by-item?${params}`);
            return { columns: [{ key: 'label', label: 'المجموعة' }, { key: 'qty', label: 'الكمية' }, { key: 'revenue', label: 'الإيراد', type: 'money' }, { key: 'pct', label: 'النسبة', type: 'pct' }], rows: data.rows };
          },
        }),
      },
      {
        id: 'sales-by-customer', label: 'المبيعات بحسب العميل', render: () => renderGenericReport('rp-generic', {
          title: 'المبيعات بحسب العميل', description: 'نفس بيانات "مبيعات كل عميل" ضمن تقارير العملاء.',
          filters: [{ type: 'period' }],
          load: async (v) => {
            const params = new URLSearchParams(); if (v.periodId) params.set('periodId', v.periodId); else { if (v.from) params.set('from', v.from); if (v.to) params.set('to', v.to); }
            const rows = await Api.get(`/reports/customers/sales?${params}`);
            return { columns: [{ key: 'name', label: 'العميل' }, { key: 'total_sales', label: 'إجمالي المبيعات', type: 'money' }], rows };
          },
        }),
      },
      {
        id: 'sales-by-rep', label: 'المبيعات بحسب المندوب', render: () => renderGenericReport('rp-generic', {
          title: 'المبيعات بحسب المندوب', available: false,
          description: 'لا يوجد في هذا الإصدار حقل "مندوب مبيعات" مرتبط بفاتورة البيع (يوجد فقط "مندوب توصيل" كنوع عميل، وهو مفهوم مختلف).',
          unavailableReason: 'لا يوجد حقل مندوب مبيعات في بيانات الفواتير.',
        }),
      },
      {
        id: 'sales-by-cashier', label: 'المبيعات بحسب الكاشير', render: () => renderGenericReport('rp-generic', {
          title: 'المبيعات بحسب الكاشير', description: 'نفس بيانات تقرير "مبيعات كل كاشير" ضمن تقارير الكاشير ونقاط البيع.',
          filters: [{ type: 'period' }],
          load: async (v) => {
            const params = new URLSearchParams(); if (v.periodId) params.set('periodId', v.periodId); else { if (v.from) params.set('from', v.from); if (v.to) params.set('to', v.to); }
            const rows = (await Api.get(`/reports/cashier-control?${params}`)).rows;
            return { columns: [{ key: 'cashierName', label: 'الكاشير' }, { key: 'salesTotal', label: 'إجمالي المبيعات', type: 'money' }, { key: 'salesCount', label: 'عدد الفواتير' }], rows };
          },
        }),
      },
      {
        id: 'sales-detailed', label: 'المبيعات المفصّلة', render: () => renderGenericReport('rp-generic', {
          title: 'المبيعات المفصّلة', description: 'كل سطر فاتورة بيع على حدة (حتى 5000 سطر لكل استعلام).',
          filters: [{ type: 'period' }],
          load: async (v) => {
            const params = new URLSearchParams(); if (v.periodId) params.set('periodId', v.periodId); else { if (v.from) params.set('from', v.from); if (v.to) params.set('to', v.to); }
            const rows = await Api.get(`/reports/sales/detailed?${params}`);
            return { columns: [{ key: 'number', label: 'رقم الفاتورة' }, { key: 'business_date', label: 'التاريخ' }, { key: 'item_name', label: 'الصنف' }, { key: 'qty', label: 'الكمية' }, { key: 'unit_price', label: 'سعر الوحدة', type: 'money' }, { key: 'line_total', label: 'إجمالي السطر', type: 'money' }], rows };
          },
        }),
      },
      {
        id: 'sales-returns', label: 'مرتجعات المبيعات', render: () => renderGenericReport('rp-generic', {
          title: 'مرتجعات المبيعات', description: 'نفس بيانات تقرير "الفواتير المرتجعة" ضمن تقارير الكاشير ونقاط البيع.',
          filters: [{ type: 'period' }],
          load: async (v) => {
            const params = new URLSearchParams(); if (v.periodId) params.set('periodId', v.periodId); else { if (v.from) params.set('from', v.from); if (v.to) params.set('to', v.to); }
            const rows = await Api.get(`/reports/sales/returns?${params}`);
            return { columns: [{ key: 'number', label: 'رقم المستند' }, { key: 'business_date', label: 'التاريخ' }, { key: 'total', label: 'المبلغ', type: 'money' }, { key: 'created_by_name', label: 'المستخدم المنفّذ' }], rows };
          },
        }),
      },
      {
        id: 'sales-output-vat', label: 'ملخص الضريبة (مخرجات)', render: () => renderGenericReport('rp-generic', {
          title: 'ملخص ضريبة المخرجات', description: 'ضريبة القيمة المضافة على المبيعات (المخرجات) مجمّعة شهرياً. لا يشمل ضريبة المدخلات — انظر تقارير المشتريات.',
          filters: [{ type: 'period' }],
          load: async (v) => {
            const params = new URLSearchParams(); if (v.periodId) params.set('periodId', v.periodId); else { if (v.from) params.set('from', v.from); if (v.to) params.set('to', v.to); }
            const data = await Api.get(`/reports/sales/output-vat-summary?${params}`);
            return { columns: [{ key: 'month', label: 'الشهر' }, { key: 'taxable_sales', label: 'المبيعات الخاضعة', type: 'money' }, { key: 'output_vat', label: 'ضريبة المخرجات', type: 'money' }], rows: data.rows, totals: { label: 'الإجمالي', values: { output_vat: data.totalOutputVat } } };
          },
        }),
      },
    ],
  },
  {
    id: 'purchases', label: 'تقارير المشتريات', children: [
      {
        id: 'purch-by-supplier', label: 'المشتريات بحسب المورد', render: () => renderGenericReport('rp-generic', {
          title: 'المشتريات بحسب المورد', available: false, description: 'لا توجد وحدة فواتير شراء في هذا الإصدار.', unavailableReason: 'لا توجد وحدة فواتير شراء في هذا الإصدار — راجع "مدفوعات الموردين" ضمن تقارير الموردين كبديل جزئي (نقدي فقط، دون تفاصيل الأصناف).',
        }),
      },
      {
        id: 'purch-by-item', label: 'المشتريات بحسب الصنف', render: () => renderGenericReport('rp-generic', {
          title: 'المشتريات بحسب الصنف', available: false, description: 'لا توجد وحدة فواتير شراء في هذا الإصدار.', unavailableReason: 'لا توجد وحدة فواتير شراء في هذا الإصدار.',
        }),
      },
      {
        id: 'purch-by-period', label: 'المشتريات بحسب الفترة', render: () => renderGenericReport('rp-generic', {
          title: 'المشتريات بحسب الفترة', available: false, description: 'لا توجد وحدة فواتير شراء في هذا الإصدار.', unavailableReason: 'لا توجد وحدة فواتير شراء في هذا الإصدار.',
        }),
      },
      {
        id: 'purch-returns', label: 'مرتجعات المشتريات', render: () => renderGenericReport('rp-generic', {
          title: 'مرتجعات المشتريات', available: false, description: 'لا توجد وحدة فواتير شراء أو مرتجعات شراء في هذا الإصدار.', unavailableReason: 'لا توجد وحدة فواتير شراء في هذا الإصدار.',
        }),
      },
      {
        id: 'purch-input-vat', label: 'ضريبة المدخلات', render: () => renderGenericReport('rp-generic', {
          title: 'ضريبة المدخلات', available: false, description: 'تُحسب ضريبة المدخلات من فواتير الشراء، ولا توجد وحدة فواتير شراء مسجّلة في هذا الإصدار.', unavailableReason: 'لا توجد وحدة فواتير شراء في هذا الإصدار.',
        }),
      },
    ],
  },
  {
    id: 'financial', label: 'التقارير المالية والمحاسبية', children: [
      {
        id: 'fin-trial-balance', label: 'ميزان المراجعة', render: () => renderGenericReport('rp-generic', {
          title: 'ميزان المراجعة', description: 'رصيد كل حساب في الدليل المحاسبي حتى تاريخ معيّن.',
          filters: [{ type: 'date', key: 'asOf', label: 'حتى تاريخ' }],
          load: async (v) => {
            const data = await Api.get(`/reports/trial-balance${v.asOf ? '?asOf=' + v.asOf : ''}`);
            return { columns: [{ key: 'code', label: 'الحساب' }, { key: 'name', label: 'الاسم' }, { key: 'debit', label: 'مدين', type: 'money' }, { key: 'credit', label: 'دائن', type: 'money' }], rows: data.rows, totals: { label: data.balanced ? 'متوازن ✓' : 'غير متوازن ⚠', values: { debit: data.totalDebit, credit: data.totalCredit } } };
          },
        }),
      },
      {
        id: 'fin-ledger', label: 'كشف حساب أستاذ', render: () => renderGenericReport('rp-generic', {
          title: 'كشف حساب أستاذ', description: 'حركات حساب واحد من الدليل المحاسبي خلال الفترة.',
          filters: [{ type: 'entityPicker', key: 'accountId', label: 'الحساب', fetchOptions: async () => { const accs = await Api.get('/accounts'); return accs.map((a) => ({ id: a.id, name: a.name, code: a.code })); } }, { type: 'period' }],
          load: async (v) => {
            if (!v.accountId) return { columns: [{ key: 'x', label: '' }], rows: [] };
            const params = new URLSearchParams(); if (v.periodId) params.set('periodId', v.periodId); else { if (v.from) params.set('from', v.from); if (v.to) params.set('to', v.to); }
            const data = await Api.get(`/reports/ledger/${v.accountId}?${params}`);
            return { columns: [{ key: 'entry_date', label: 'التاريخ' }, { key: 'description', label: 'البيان' }, { key: 'debit', label: 'مدين', type: 'money' }, { key: 'credit', label: 'دائن', type: 'money' }, { key: 'running', label: 'الرصيد', type: 'money' }], rows: data.rows, totals: { label: 'الرصيد الختامي', values: { running: data.closingBalance } } };
          },
        }),
      },
      {
        id: 'fin-journal', label: 'دفتر اليومية', render: () => renderGenericReport('rp-generic', {
          title: 'دفتر اليومية', description: 'كل القيود المحاسبية المسجّلة، الأحدث أولاً.',
          filters: [],
          load: async () => {
            const rows = await Api.get('/journal');
            return { columns: [{ key: 'entry_date', label: 'التاريخ' }, { key: 'description', label: 'البيان' }, { key: 'source_type', label: 'المصدر' }, { key: 'reference', label: 'المرجع' }], rows };
          },
        }),
      },
      {
        id: 'fin-income-statement', label: 'قائمة الدخل', render: () => renderGenericReport('rp-generic', {
          title: 'قائمة الدخل', description: 'الإيرادات والمصروفات وصافي الدخل خلال الفترة.',
          filters: [{ type: 'period' }],
          load: async (v) => {
            const params = new URLSearchParams(); if (v.periodId) params.set('periodId', v.periodId); else { if (v.from) params.set('from', v.from); if (v.to) params.set('to', v.to); }
            const data = await Api.get(`/reports/income-statement?${params}`);
            const rows = [...data.revRows.map((r) => ({ section: 'إيراد', name: r.name, amount: r.amount })), ...data.expRows.map((r) => ({ section: 'مصروف', name: r.name, amount: r.amount }))];
            return { columns: [{ key: 'section', label: 'النوع' }, { key: 'name', label: 'الحساب' }, { key: 'amount', label: 'المبلغ', type: 'money' }], rows, totals: { label: 'صافي الدخل', values: { amount: data.netIncome } } };
          },
        }),
      },
      {
        id: 'fin-balance-sheet', label: 'المركز المالي', render: () => renderGenericReport('rp-generic', {
          title: 'قائمة المركز المالي', description: 'الأصول والخصوم وحقوق الملكية حتى تاريخ معيّن.',
          filters: [{ type: 'date', key: 'asOf', label: 'حتى تاريخ' }],
          load: async (v) => {
            const data = await Api.get(`/reports/balance-sheet${v.asOf ? '?asOf=' + v.asOf : ''}`);
            const rows = [];
            (data.assetRows || []).forEach((r) => rows.push({ section: 'أصول', name: r.name, amount: r.amount }));
            (data.liabRows || []).forEach((r) => rows.push({ section: 'خصوم', name: r.name, amount: r.amount }));
            (data.eqRows || []).forEach((r) => rows.push({ section: 'حقوق ملكية', name: r.name, amount: r.amount }));
            rows.push({ section: 'حقوق ملكية', name: 'صافي الدخل حتى تاريخه', amount: data.netIncomeToDate });
            return { columns: [{ key: 'section', label: 'القسم' }, { key: 'name', label: 'الحساب' }, { key: 'amount', label: 'المبلغ', type: 'money' }], rows, totals: { label: data.balanced ? 'متوازن ✓' : 'غير متوازن ⚠', values: { amount: data.totalAssets } } };
          },
        }),
      },
      {
        id: 'fin-cash-flow', label: 'التدفقات النقدية', render: () => renderGenericReport('rp-generic', {
          title: 'قائمة التدفقات النقدية', description: 'صافي التدفق النقدي من الأنشطة التشغيلية والاستثمارية والتمويلية خلال الفترة.',
          filters: [{ type: 'period', requireDefault: true }],
          load: async (v) => {
            const params = new URLSearchParams(); if (v.periodId) params.set('periodId', v.periodId); else { if (v.from) params.set('from', v.from); if (v.to) params.set('to', v.to); }
            const data = await Api.get(`/reports/cash-flow?${params}`);
            const rows = [
              { category: 'تشغيلي', name: 'صافي الدخل', amount: data.netIncome },
              ...(data.cfoRows || []).map((r) => ({ category: 'تشغيلي', name: r.name, amount: r.amount })),
              ...(data.cfiRows || []).map((r) => ({ category: 'استثماري', name: r.name, amount: r.amount })),
              ...(data.cffRows || []).map((r) => ({ category: 'تمويلي', name: r.name, amount: r.amount })),
            ];
            return { columns: [{ key: 'category', label: 'النشاط' }, { key: 'name', label: 'البند' }, { key: 'amount', label: 'المبلغ', type: 'money' }], rows, totals: { label: `صافي التغيّر (رصيد أول المدة: ${money(data.opening)} ← آخر المدة: ${money(data.closing)})`, values: { amount: data.netChange } } };
          },
        }),
      },
      {
        id: 'fin-cash-bank-movement', label: 'حركة الصندوق والبنك', render: () => renderGenericReport('rp-generic', {
          title: 'حركة الصندوق والبنك', description: 'كل الحركات على حسابَي النقدية (1000) والبنك (1010) خلال الفترة.',
          filters: [{ type: 'select', key: 'accountCode', label: 'الحساب', options: [{ value: '1010', label: 'البنك' }, { value: '1000', label: 'النقدية (كل الصناديق)' }] }, { type: 'period' }],
          load: async (v) => {
            const account = await getReportAccountByCode(v.accountCode || '1010');
            const params = new URLSearchParams(); if (v.periodId) params.set('periodId', v.periodId); else { if (v.from) params.set('from', v.from); if (v.to) params.set('to', v.to); }
            const data = await Api.get(`/reports/ledger/${account.id}?${params}`);
            return { columns: [{ key: 'entry_date', label: 'التاريخ' }, { key: 'description', label: 'البيان' }, { key: 'debit', label: 'مدين', type: 'money' }, { key: 'credit', label: 'دائن', type: 'money' }, { key: 'running', label: 'الرصيد', type: 'money' }], rows: data.rows, totals: { label: 'الرصيد الختامي', values: { running: data.closingBalance } } };
          },
        }),
      },
      {
        id: 'fin-vat-return', label: 'إقرار ضريبة القيمة المضافة', render: () => renderGenericReport('rp-generic', {
          title: 'إقرار ضريبة القيمة المضافة', description: 'ضريبة المخرجات مجمّعة شهرياً. ضريبة المدخلات غير متاحة لعدم وجود وحدة فواتير شراء — الإقرار الكامل يتطلب احتسابها يدوياً حالياً.',
          filters: [{ type: 'period' }],
          load: async (v) => {
            const params = new URLSearchParams(); if (v.periodId) params.set('periodId', v.periodId); else { if (v.from) params.set('from', v.from); if (v.to) params.set('to', v.to); }
            const data = await Api.get(`/reports/sales/output-vat-summary?${params}`);
            return { columns: [{ key: 'month', label: 'الشهر' }, { key: 'taxable_sales', label: 'المبيعات الخاضعة', type: 'money' }, { key: 'output_vat', label: 'ضريبة المخرجات', type: 'money' }], rows: data.rows, totals: { label: 'صافي الضريبة المستحقة (مخرجات فقط)', values: { output_vat: data.totalOutputVat } } };
          },
        }),
      },
      {
        id: 'fin-periods-summary', label: 'ملخص الفترات والسنة المالية', render: () => renderGenericReport('rp-generic', {
          title: 'ملخص الفترات والسنة المالية', description: 'السنوات المالية المسجّلة وحالتها (مفتوحة/مقفلة) وفتراتها.',
          filters: [],
          load: async () => {
            const years = await Api.get('/fiscal-years');
            return { columns: [{ key: 'name', label: 'السنة المالية' }, { key: 'start_date', label: 'البداية' }, { key: 'end_date', label: 'النهاية' }, { key: 'status', label: 'الحالة' }], rows: years };
          },
        }),
      },
    ],
  },
  {
    id: 'management', label: 'تقارير الإدارة', children: [
      {
        id: 'mgmt-expenses', label: 'المصروفات', render: () => renderGenericReport('rp-generic', {
          title: 'المصروفات (السحوبات النقدية)', description: 'كل طلبات الصرف النقدي وحالتها.',
          filters: [],
          load: async () => {
            const rows = await Api.get('/disbursements');
            return { columns: [{ key: 'requested_at', label: 'التاريخ' }, { key: 'cashier_name', label: 'الكاشير' }, { key: 'description', label: 'البيان' }, { key: 'amount', label: 'المبلغ', type: 'money' }, { key: 'status', label: 'الحالة' }], rows };
          },
        }),
      },
      {
        id: 'mgmt-profit-by-branch', label: 'الأرباح بحسب الفرع', render: () => renderGenericReport('rp-generic', {
          title: 'الربح الإجمالي بحسب الفرع', description: 'المبيعات ناقص تكلفة البضاعة المباعة لكل فرع — لا يشمل توزيع المصروفات التشغيلية العامة على الفروع، إذ لا يوجد في هذا الإصدار تخصيص لتلك المصروفات لفرع بعينه.',
          filters: [{ type: 'period' }],
          load: async (v) => {
            const params = new URLSearchParams(); if (v.periodId) params.set('periodId', v.periodId); else { if (v.from) params.set('from', v.from); if (v.to) params.set('to', v.to); }
            const rows = await Api.get(`/reports/management/profit-by-branch?${params}`);
            return { columns: [{ key: 'warehouse_name', label: 'الفرع' }, { key: 'revenue', label: 'المبيعات', type: 'money' }, { key: 'cogs', label: 'تكلفة البضاعة', type: 'money' }, { key: 'grossProfit', label: 'الربح الإجمالي', type: 'money' }, { key: 'marginPct', label: 'هامش الربح', type: 'pct' }], rows };
          },
        }),
      },
      {
        id: 'mgmt-branch-orders', label: 'طلبات الفروع', render: () => renderGenericReport('rp-generic', {
          title: 'طلبات الفروع', description: 'طلبات الفروع اليومية وحالتها ليوم عمل واحد (يتطلبه هذا التقرير — لا يوجد استعلام متعدد الأيام لطلبات الفروع في هذا الإصدار).',
          filters: [{ type: 'date', key: 'date', label: 'يوم العمل', default: todayISO() }],
          load: async (v) => {
            const rows = await Api.get(`/branch-orders?date=${v.date || todayISO()}`);
            return { columns: [{ key: 'warehouse_name', label: 'الفرع' }, { key: 'order_date', label: 'التاريخ' }, { key: 'status', label: 'الحالة' }], rows };
          },
        }),
      },
      {
        id: 'mgmt-production-orders', label: 'أوامر الإنتاج', render: () => renderGenericReport('rp-generic', {
          title: 'أوامر الإنتاج', description: 'كل أوامر الإنتاج المسجّلة.',
          filters: [],
          load: async () => {
            const rows = await Api.get('/production-orders');
            return { columns: [{ key: 'order_no', label: 'رقم الأمر' }, { key: 'order_date', label: 'التاريخ' }, { key: 'source_warehouse_name', label: 'من' }, { key: 'target_warehouse_name', label: 'إلى' }, { key: 'status', label: 'الحالة' }], rows };
          },
        }),
      },
      {
        id: 'mgmt-reservations', label: 'الحجوزات', render: () => renderGenericReport('rp-generic', {
          title: 'الحجوزات', description: 'كل حجوزات العملاء المسجّلة.',
          filters: [],
          load: async () => {
            const rows = await Api.get('/reservations');
            return { columns: [{ key: 'reservation_no', label: 'رقم الحجز' }, { key: 'customer_name', label: 'العميل' }, { key: 'delivery_at', label: 'موعد التسليم' }, { key: 'status', label: 'الحالة' }, { key: 'total', label: 'الإجمالي', type: 'money' }], rows };
          },
        }),
      },
    ],
  },
];

let reportsOpenNodeId = null;
const REPORTS_STATE_KEY = 'erp_reports_tree_state';
function loadReportsTreeState() {
  try { return JSON.parse(localStorage.getItem(REPORTS_STATE_KEY)) || {}; } catch { return {}; }
}
function saveReportsTreeState(patch) {
  const state = { ...loadReportsTreeState(), ...patch };
  try { localStorage.setItem(REPORTS_STATE_KEY, JSON.stringify(state)); } catch { /* best effort */ }
  return state;
}

function reportLeafAllowed(leaf) {
  return !leaf.roles || leaf.roles.includes(currentUser?.role);
}
function reportCategoryVisibleChildren(cat) {
  return cat.children.filter(reportLeafAllowed);
}
function findReportLeaf(leafId) {
  for (const cat of REPORTS_TREE) {
    const leaf = cat.children.find((l) => l.id === leafId);
    if (leaf) return { cat, leaf };
  }
  return null;
}
function flattenAllowedReportLeaves() {
  const out = [];
  REPORTS_TREE.forEach((cat) => reportCategoryVisibleChildren(cat).forEach((leaf) => out.push({ cat, leaf })));
  return out;
}

function renderReportsTreeSidebar(filterText) {
  const state = loadReportsTreeState();
  const nav = document.getElementById('reportsTree');
  const q = (filterText || '').trim().toLowerCase();

  const html = REPORTS_TREE.map((cat) => {
    const visibleChildren = reportCategoryVisibleChildren(cat);
    if (visibleChildren.length === 0) return '';
    const matched = q ? visibleChildren.filter((l) => l.label.toLowerCase().includes(q)) : visibleChildren;
    if (q && matched.length === 0) return '';
    const collapsed = q ? false : !!state.collapsed?.[cat.id];
    return `
      <div class="settings-cat" data-cat="${cat.id}">
        <button class="settings-cat-btn" data-cat-toggle="${cat.id}" aria-expanded="${!collapsed}">
          <span class="settings-cat-arrow">${collapsed ? '◀' : '▼'}</span>
          <span>${escapeHtml(cat.label)}</span>
        </button>
        <div class="settings-cat-children" style="display:${collapsed ? 'none' : 'block'};">
          ${matched.map((leaf) => `<button class="settings-leaf-btn${leaf.id === reportsOpenNodeId ? ' active' : ''}" data-leaf="${leaf.id}">${escapeHtml(leaf.label)}${leaf.available === false ? ' <span style="color:var(--muted); font-size:10px;">(غير متاح)</span>' : ''}</button>`).join('')}
        </div>
      </div>`;
  }).join('');
  nav.innerHTML = html || '<div class="empty-note" style="padding:14px;">لا توجد نتائج</div>';

  nav.querySelectorAll('[data-cat-toggle]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const catId = btn.dataset.catToggle;
      const st = loadReportsTreeState();
      const collapsed = { ...(st.collapsed || {}) };
      collapsed[catId] = !collapsed[catId];
      saveReportsTreeState({ collapsed });
      renderReportsTreeSidebar(document.getElementById('reportsTreeSearch').value);
    });
  });
  nav.querySelectorAll('[data-leaf]').forEach((btn) => {
    btn.addEventListener('click', () => openReportsNode(btn.dataset.leaf));
  });
}

async function openReportsNode(leafId) {
  const found = findReportLeaf(leafId);
  if (!found || !reportLeafAllowed(found.leaf)) return;
  const { cat, leaf } = found;

  reportsOpenNodeId = leafId;
  saveReportsTreeState({ lastNode: leafId });
  document.getElementById('reportsBreadcrumb').textContent = `التقارير › ${cat.label} › ${leaf.label}`;
  renderReportsTreeSidebar(document.getElementById('reportsTreeSearch').value);

  if (typeof leaf.render === 'function') {
    try { await leaf.render(); } catch (err) {
      console.error(`report leaf "${leafId}" render error:`, err);
      document.getElementById('rp-generic').innerHTML = `<div class="msg err" style="display:block;">${escapeHtml(err.message)}</div>`;
    }
  }
}

async function initReportsTree() {
  renderReportsTreeSidebar('');
  const state = loadReportsTreeState();
  const wanted = state.lastNode && findReportLeaf(state.lastNode) && reportLeafAllowed(findReportLeaf(state.lastNode).leaf) ? state.lastNode : null;
  const fallback = flattenAllowedReportLeaves()[0]?.leaf.id;
  const target = wanted || fallback;
  if (target) await openReportsNode(target);
}

document.getElementById('reportsTreeSearch').addEventListener('input', (e) => renderReportsTreeSidebar(e.target.value));
document.getElementById('reportsTree').addEventListener('keydown', (e) => {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  const buttons = Array.from(document.querySelectorAll('#reportsTree .settings-cat-btn, #reportsTree .settings-leaf-btn'));
  const idx = buttons.indexOf(document.activeElement);
  if (idx === -1) return;
  e.preventDefault();
  const next = e.key === 'ArrowDown' ? buttons[Math.min(idx + 1, buttons.length - 1)] : buttons[Math.max(idx - 1, 0)];
  next.focus();
});
