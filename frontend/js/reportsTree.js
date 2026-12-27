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
async function fetchOwnerOptions() { return Api.get('/owners'); }
async function fetchAgentOptions() { return Api.get('/employees'); }
async function fetchCashierOptions() {
  const cashboxAccount = await getReportAccountByCode('1000');
  if (!cashboxAccount) return [];
  const data = await Api.get(`/subledger/${cashboxAccount.id}`);
  return data.entities;
}
async function fetchWarehouseOptions() { return Api.get('/inventory/warehouses'); }
/** Shared "نوع الأمر" select filter for the work-order reports category — lets a tailoring/bulk
 * operation scope any of the generic work-order reports without a separate copy per kind. */
function woKindFilter() {
  return { type: 'select', key: 'kind', label: 'نوع الأمر', options: [
    { value: '', label: 'الكل' }, { value: 'تفصيل', label: 'تفصيل' }, { value: 'bulk_tailoring', label: 'تفصيل تجميع (مدارس/مصانع)' },
  ] };
}
async function fetchItemOptions() { return (await Api.get('/inventory/items')).map((i) => ({ id: i.id, name: i.name, code: i.sku })); }

/** Shared loader for the four "صافي المشتريات بحسب ..." leaves — same backend endpoint
 * (/reports/suppliers/net-purchases), just a different groupBy and a different first column
 * label, so one function serves all four instead of repeating the same shape four times. */
async function purchNetLoad(groupBy, v, extraFirstCol) {
  const params = new URLSearchParams({ groupBy });
  if (v.periodId) params.set('periodId', v.periodId); else { if (v.from) params.set('from', v.from); if (v.to) params.set('to', v.to); }
  const rows = await Api.get(`/reports/suppliers/net-purchases?${params}`);
  const sum = (k) => rows.reduce((s, r) => s + (r[k] || 0), 0);
  return {
    columns: [
      ...extraFirstCol,
      { key: 'invSubtotal', label: 'فواتير (قبل الضريبة)', type: 'money' }, { key: 'invTax', label: 'ضريبة الفواتير', type: 'money' },
      { key: 'retSubtotal', label: 'مردودات (قبل الضريبة)', type: 'money' }, { key: 'retTax', label: 'ضريبة المردودات', type: 'money' },
      { key: 'netBeforeTax', label: 'الصافي قبل الضريبة', type: 'money' }, { key: 'netAfterTax', label: 'الصافي بعد الضريبة', type: 'money' },
    ],
    rows,
    totals: { label: 'الإجمالي', values: { invSubtotal: sum('invSubtotal'), invTax: sum('invTax'), retSubtotal: sum('retSubtotal'), retTax: sum('retTax'), netBeforeTax: sum('netBeforeTax'), netAfterTax: sum('netAfterTax') } },
  };
}

/** مقارنة عروض أسعار الموردين — doesn't fit renderGenericReport's flat-table shape (each
 * supplier's quote is its own set of columns for the same item rows), so this is a small
 * dedicated renderer instead: pick a quote request, see every invited supplier's price per
 * item side by side. */
async function renderPurchaseQuoteComparisonReport() {
  const container = document.getElementById('rp-generic');
  container.innerHTML = `
    <div class="panel-header"><h2>مقارنة عروض أسعار الموردين</h2></div>
    <div class="form-card">
      <div class="field-row">
        <div class="field"><label>طلب عرض السعر</label><select id="pqcRequestSelect"><option value="">اختر...</option></select></div>
      </div>
      <div style="display:flex; gap:8px;"><button class="btn" id="pqcPrintBtn">🖨 طباعة</button></div>
    </div>
    <div class="printable-report"><div id="pqcWrap"></div></div>`;
  const requests = await Api.get('/purchase-quote-requests');
  const sel = document.getElementById('pqcRequestSelect');
  sel.innerHTML = '<option value="">اختر...</option>' + requests.map((r) => `<option value="${r.id}">${escapeHtml(r.number)} — ${r.request_date}</option>`).join('');
  document.getElementById('pqcPrintBtn').onclick = () => window.print();
  sel.onchange = async () => {
    const wrap = document.getElementById('pqcWrap');
    if (!sel.value) { wrap.innerHTML = ''; return; }
    wrap.innerHTML = '<p style="color:var(--muted);">جارٍ التحميل...</p>';
    const data = await Api.get(`/reports/suppliers/quote-comparison/${sel.value}`);
    if (data.quotes.length === 0) { wrap.innerHTML = '<p style="color:var(--muted); text-align:center; padding:20px;">لا توجد عروض أسعار مستلمة بعد لهذا الطلب</p>'; return; }
    const priceFor = (q, itemId) => { const l = q.lines.find((x) => x.item_id === itemId); return l ? money(l.line_total) : '—'; };
    wrap.innerHTML = `
      <table>
        <thead><tr><th>الصنف</th><th>الكمية</th>${data.quotes.map((q) => `<th>${escapeHtml(q.supplier_name)}${q.status === 'selected' ? ' ✓' : ''}</th>`).join('')}</tr></thead>
        <tbody>
          ${data.requestLines.map((rl) => `<tr><td>${escapeHtml(rl.item_name)}</td><td class="mono">${rl.qty}</td>${data.quotes.map((q) => `<td class="mono">${priceFor(q, rl.item_id)}</td>`).join('')}</tr>`).join('')}
          <tr><td colspan="2"><strong>الإجمالي</strong></td>${data.quotes.map((q) => `<td class="mono"><strong>${money(q.total)}</strong></td>`).join('')}</tr>
        </tbody>
      </table>`;
  };
}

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
      {
        id: 'cust-receipts', label: 'سندات قبض العملاء', render: () => renderGenericReport('rp-generic', {
          title: 'سندات قبض العملاء', description: 'كل سندات القبض من العملاء المسجّلة.',
          filters: [{ type: 'entityPicker', key: 'customerId', label: 'العميل', fetchOptions: fetchCustomerOptions }, { type: 'period' }],
          load: async (v) => {
            const params = new URLSearchParams(); if (v.customerId) params.set('customerId', v.customerId);
            if (v.periodId) params.set('periodId', v.periodId); else { if (v.from) params.set('from', v.from); if (v.to) params.set('to', v.to); }
            const rows = await Api.get(`/reports/customers/payments?${params}`);
            return { columns: [{ key: 'entry_date', label: 'التاريخ' }, { key: 'customer_name', label: 'العميل' }, { key: 'amount', label: 'المبلغ', type: 'money' }, { key: 'description', label: 'البيان' }], rows };
          },
        }),
      },
      {
        id: 'cust-invoice-aging', label: 'أعمار ديون العملاء (حسب تاريخ الاستحقاق)', render: () => renderGenericReport('rp-generic', {
          title: 'أعمار ديون العملاء حسب تاريخ الاستحقاق', description: 'أعمار حقيقية مبنية على تاريخ استحقاق كل فاتورة مبيعات آجلة فعلياً — بخلاف "أعمار الديون" المبسّطة أعلاه.',
          filters: [{ type: 'date', key: 'asOf', label: 'حتى تاريخ' }],
          load: async (v) => {
            const data = await Api.get(`/reports/customers/invoice-aging${v.asOf ? '?asOf=' + v.asOf : ''}`);
            const rows = data.customers.map((c) => ({ code: c.code, name: c.name, current: c.buckets.current, b1: c.buckets['0-30'], b2: c.buckets['31-60'], b3: c.buckets['61-90'], b4: c.buckets['91-120'], b5: c.buckets['120+'], total: c.total }));
            const sumCol = (k) => rows.reduce((s, r) => s + r[k], 0);
            return {
              columns: [
                { key: 'code', label: 'الكود' }, { key: 'name', label: 'العميل' }, { key: 'current', label: 'غير مستحق', type: 'money' },
                { key: 'b1', label: '0-30', type: 'money' }, { key: 'b2', label: '31-60', type: 'money' }, { key: 'b3', label: '61-90', type: 'money' },
                { key: 'b4', label: '91-120', type: 'money' }, { key: 'b5', label: '+120', type: 'money' }, { key: 'total', label: 'الإجمالي', type: 'money' },
              ],
              rows,
              totals: { label: 'الإجمالي', values: { current: sumCol('current'), b1: sumCol('b1'), b2: sumCol('b2'), b3: sumCol('b3'), b4: sumCol('b4'), b5: sumCol('b5'), total: sumCol('total') } },
            };
          },
        }),
      },
      {
        id: 'cust-credit-limit', label: 'تجاوز الحد الائتماني', render: () => renderGenericReport('rp-generic', {
          title: 'تجاوز الحد الائتماني', description: 'العملاء الذين لديهم حد ائتماني مُحدَّد ورصيدهم الحالي يتجاوزه (لا يوجد تطبيق آلي لمنع البيع عند التجاوز في هذا الإصدار — للمتابعة اليدوية فقط).',
          filters: [],
          load: async () => {
            const rows = await Api.get('/reports/customers/credit-limit-exposure');
            return {
              columns: [{ key: 'code', label: 'الكود' }, { key: 'name', label: 'العميل' }, { key: 'creditLimit', label: 'الحد الائتماني', type: 'money' }, { key: 'balance', label: 'الرصيد الحالي', type: 'money' }, { key: 'overBy', label: 'مقدار التجاوز', type: 'money' }],
              rows: rows.filter((r) => r.exceeded),
            };
          },
        }),
      },
      {
        id: 'cust-open-orders', label: 'أوامر البيع المفتوحة والمتأخرة', render: () => renderGenericReport('rp-generic', {
          title: 'أوامر البيع المفتوحة والمتأخرة', description: 'أوامر البيع المعتمدة التي لم تُفوتر بعد كلياً، مع تمييز المتأخر منها عن موعد التسليم المتوقع.',
          filters: [],
          load: async () => {
            const rows = await Api.get('/reports/customers/open-orders');
            return {
              columns: [{ key: 'number', label: 'رقم الأمر' }, { key: 'order_date', label: 'تاريخ الأمر' }, { key: 'expected_delivery_date', label: 'موعد التسليم' }, { key: 'customer_name', label: 'العميل' }, { key: 'status', label: 'الحالة' }, { key: 'total', label: 'الإجمالي', type: 'money' }, { key: 'overdueLabel', label: 'متأخر؟' }],
              rows: rows.map((r) => ({ ...r, overdueLabel: r.isOverdue ? 'نعم' : 'لا' })),
            };
          },
        }),
      },
      {
        id: 'cust-measurements', label: 'مقاسات العملاء', bizTypes: ['fabric_tailoring'], render: () => renderGenericReport('rp-generic', {
          title: 'مقاسات العملاء', description: 'كل ملف مقاسات مسجَّل لعميل (نوع الملبس وقيم المقاسات)، قابل للتصفية حسب العميل.',
          filters: [{ type: 'entityPicker', key: 'customerId', label: 'العميل', fetchOptions: fetchCustomerOptions }],
          load: async (v) => {
            const params = new URLSearchParams(); if (v.customerId) params.set('customerId', v.customerId);
            const rows = await Api.get(`/reports/customers/measurements?${params}`);
            return {
              columns: [
                { key: 'customer_name', label: 'العميل' }, { key: 'garment_type', label: 'نوع الملبس' }, { key: 'label', label: 'الوصف' },
                { key: 'chest', label: 'الصدر' }, { key: 'waist', label: 'الخصر' }, { key: 'shoulder', label: 'الكتف' },
                { key: 'sleeve', label: 'الكم' }, { key: 'length', label: 'الطول' }, { key: 'neck', label: 'الرقبة' }, { key: 'updated_at', label: 'آخر تحديث' },
              ],
              rows: rows.map((r) => ({ ...r, ...r.measurements })),
            };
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
          title: 'مشتريات كل مورد', description: 'إجمالي فواتير المشتريات المرحَّلة لكل مورّد خلال الفترة (راجع أيضاً "صافي المشتريات بحسب المورد" ضمن تقارير المشتريات للصافي بعد المردودات).',
          filters: [{ type: 'period' }],
          load: async (v) => {
            const params = new URLSearchParams(); if (v.periodId) params.set('periodId', v.periodId); else { if (v.from) params.set('from', v.from); if (v.to) params.set('to', v.to); }
            const rows = await Api.get(`/reports/suppliers/invoices?summary=true&${params}`);
            return {
              columns: [{ key: 'supplier_code', label: 'الكود' }, { key: 'supplier_name', label: 'المورّد' }, { key: 'invoice_count', label: 'عدد الفواتير' }, { key: 'subtotal', label: 'الصافي قبل الضريبة', type: 'money' }, { key: 'tax_total', label: 'الضريبة', type: 'money' }, { key: 'total', label: 'الإجمالي', type: 'money' }],
              rows, totals: { label: 'الإجمالي', values: { subtotal: rows.reduce((s, r) => s + r.subtotal, 0), tax_total: rows.reduce((s, r) => s + r.tax_total, 0), total: rows.reduce((s, r) => s + r.total, 0) } },
            };
          },
        }),
      },
      {
        id: 'supp-invoice-aging', label: 'أعمار ديون الموردين (حسب تاريخ الاستحقاق)', render: () => renderGenericReport('rp-generic', {
          title: 'أعمار ديون الموردين حسب تاريخ الاستحقاق', description: 'أعمار حقيقية مبنية على تاريخ استحقاق كل فاتورة مشتريات مرحَّلة فعلياً (شروط الدفع من بطاقة المورّد)، وليست تقديراً حسب آخر حركة — بخلاف "أعمار ديون الموردين" المبسّطة أعلاه.',
          filters: [{ type: 'date', key: 'asOf', label: 'حتى تاريخ' }],
          load: async (v) => {
            const data = await Api.get(`/reports/suppliers/invoice-aging${v.asOf ? '?asOf=' + v.asOf : ''}`);
            const rows = data.suppliers.map((s) => ({ code: s.code, name: s.name, current: s.buckets.current, b1: s.buckets['0-30'], b2: s.buckets['31-60'], b3: s.buckets['61-90'], b4: s.buckets['91-120'], b5: s.buckets['120+'], total: s.total }));
            const sumCol = (k) => rows.reduce((s, r) => s + r[k], 0);
            return {
              columns: [
                { key: 'code', label: 'الكود' }, { key: 'name', label: 'المورّد' }, { key: 'current', label: 'غير مستحق', type: 'money' },
                { key: 'b1', label: '0-30', type: 'money' }, { key: 'b2', label: '31-60', type: 'money' }, { key: 'b3', label: '61-90', type: 'money' },
                { key: 'b4', label: '91-120', type: 'money' }, { key: 'b5', label: '+120', type: 'money' }, { key: 'total', label: 'الإجمالي', type: 'money' },
              ],
              rows,
              totals: { label: 'الإجمالي', values: { current: sumCol('current'), b1: sumCol('b1'), b2: sumCol('b2'), b3: sumCol('b3'), b4: sumCol('b4'), b5: sumCol('b5'), total: sumCol('total') } },
            };
          },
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
        id: 'inv-price-history', label: 'سجل تغيّر الأسعار', render: () => renderGenericReport('rp-generic', {
          title: 'سجل تغيّر الأسعار', description: 'كل تعديل سعر صنف، إما على السعر الأساسي (items.price) أو داخل قائمة أسعار محددة — بترتيب زمني عكسي.',
          filters: [{ type: 'entityPicker', key: 'priceListId', label: 'قائمة الأسعار (اتركه فارغاً للسعر الأساسي)', fetchOptions: async () => (await Api.get('/price-lists')).map((p) => ({ id: p.id, name: p.name })) }],
          load: async (v) => {
            const rows = await Api.get(`/price-lists/${v.priceListId || 'base'}/history`);
            return {
              columns: [{ key: 'changed_at', label: 'التاريخ' }, { key: 'item_name', label: 'الصنف' }, { key: 'old_price', label: 'السعر السابق', type: 'money' }, { key: 'new_price', label: 'السعر الجديد', type: 'money' }, { key: 'changed_by_name', label: 'بواسطة' }],
              rows: rows.map((r) => ({ ...r, changed_at: new Date(r.changed_at).toLocaleString('ar-SA') })),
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
      {
        id: 'inv-batch-balance', label: 'أرصدة الدفعات والرولات', render: () => renderGenericReport('rp-generic', {
          title: 'أرصدة الدفعات/الرولات', description: 'الرصيد المتبقي من كل دفعة أو رول قيد الاستخدام حالياً (المخصص القياسي يخدم الدفعات ذات تاريخ الصلاحية والرولات/العبوات ذات الطول أو الوزن المتبقي، معاً).',
          filters: [],
          load: async () => {
            const rows = await Api.get('/reports/inventory/batch-balance');
            return { columns: [{ key: 'item_name', label: 'الصنف' }, { key: 'warehouse_name', label: 'المستودع' }, { key: 'batch_no', label: 'رقم الدفعة/الرول' }, { key: 'lot_number', label: 'رقم اللوط' }, { key: 'expiry_date', label: 'تاريخ الانتهاء' }, { key: 'original_qty', label: 'الكمية الأصلية' }, { key: 'remaining_qty', label: 'المتبقي' }], rows };
          },
        }),
      },
      {
        id: 'inv-fabric-balance', label: 'رصيد الأقمشة حسب اللون/دفعة الصبغ', bizTypes: ['fabric_tailoring'], render: () => renderGenericReport('rp-generic', {
          title: 'رصيد الأقمشة حسب اللون ودفعة الصبغ', description: 'الرول/الدفعة لكل لون، بالمتر وبعدد الرولات، مبني على نظام الدفعات العام وحقل اللون المخصص.',
          filters: [],
          load: async () => {
            const data = await Api.get('/reports/inventory/fabric-balance');
            return {
              columns: [{ key: 'color', label: 'اللون' }, { key: 'item_name', label: 'الصنف' }, { key: 'batch_no', label: 'رقم الرول' }, { key: 'lot_number', label: 'دفعة الصبغ' }, { key: 'warehouse_name', label: 'المستودع' }, { key: 'remaining_qty', label: 'المتبقي' }, { key: 'unit_name', label: 'الوحدة' }],
              rows: data.rolls,
            };
          },
        }),
      },
      {
        id: 'inv-roll-movement', label: 'حركة الرولات/الدفعات', bizTypes: ['fabric_tailoring'], render: () => renderGenericReport('rp-generic', {
          title: 'حركة الرولات/الدفعات', description: 'كل حركة استلام/صرف مرتبطة برول أو دفعة محددة.',
          filters: [{ type: 'date', key: 'from', label: 'من' }, { type: 'date', key: 'to', label: 'إلى' }],
          load: async (v) => {
            const params = new URLSearchParams(); if (v.from) params.set('from', v.from); if (v.to) params.set('to', v.to);
            const rows = await Api.get(`/reports/inventory/roll-movement?${params}`);
            return { columns: [{ key: 'move_date', label: 'التاريخ' }, { key: 'move_type', label: 'نوع الحركة' }, { key: 'item_name', label: 'الصنف' }, { key: 'batch_no', label: 'الرول/الدفعة' }, { key: 'lot_number', label: 'دفعة الصبغ' }, { key: 'warehouse_name', label: 'المستودع' }, { key: 'qty', label: 'الكمية' }], rows };
          },
        }),
      },
      {
        id: 'inv-near-expiry', label: 'القريب من الانتهاء', render: () => renderGenericReport('rp-generic', {
          title: 'الدفعات القريبة من الانتهاء', description: 'حسب حد التنبيه الخاص بالصنف إن وُجد، وإلا الحد الافتراضي للمنشأة (الإعدادات).',
          filters: [{ type: 'number', key: 'days', label: 'خلال كم يوم', default: 30 }],
          load: async (v) => {
            const rows = await Api.get(`/reports/inventory/near-expiry?days=${v.days || 30}`);
            return { columns: [{ key: 'item_name', label: 'الصنف' }, { key: 'warehouse_name', label: 'المستودع' }, { key: 'batch_no', label: 'رقم الدفعة' }, { key: 'expiry_date', label: 'تاريخ الانتهاء' }, { key: 'days_left', label: 'الأيام المتبقية' }, { key: 'remaining_qty', label: 'الكمية المتبقية' }], rows };
          },
        }),
      },
      {
        id: 'inv-serials', label: 'تتبع الأرقام التسلسلية', render: () => renderGenericReport('rp-generic', {
          title: 'تتبع الأرقام التسلسلية', description: 'سجل كل رقم تسلسلي مسجَّل وحالته (في المخزون/مباع/مرتجع).',
          filters: [{ type: 'select', key: 'status', label: 'الحالة', options: [{ value: '', label: 'الكل' }, { value: 'in_stock', label: 'في المخزون' }, { value: 'sold', label: 'مباع' }, { value: 'returned', label: 'مرتجع' }] }],
          load: async (v) => {
            const rows = await Api.get(`/reports/inventory/serials${v.status ? '?status=' + v.status : ''}`);
            return { columns: [{ key: 'item_name', label: 'الصنف' }, { key: 'serial_no', label: 'الرقم التسلسلي' }, { key: 'warehouse_name', label: 'المستودع' }, { key: 'status', label: 'الحالة' }, { key: 'purchase_date', label: 'تاريخ الشراء' }, { key: 'warranty_until', label: 'الضمان حتى' }], rows };
          },
        }),
      },
      {
        id: 'inv-reserved-vs-available', label: 'المحجوز مقابل المتاح', render: () => renderGenericReport('rp-generic', {
          title: 'المحجوز مقابل المتاح', description: 'المتاح = الرصيد − المحجوز لعملاء آخرين. لا يظهر هنا إلا الأصناف التي عليها حجز فعلي حالياً.',
          filters: [],
          load: async () => {
            const rows = await Api.get('/reports/inventory/reserved-vs-available');
            return { columns: [{ key: 'item_name', label: 'الصنف' }, { key: 'warehouse_name', label: 'المستودع' }, { key: 'balance', label: 'الرصيد' }, { key: 'reserved', label: 'المحجوز' }, { key: 'available', label: 'المتاح' }], rows };
          },
        }),
      },
      {
        id: 'inv-waste-by-reason', label: 'الهالك حسب السبب والصنف', render: () => renderGenericReport('rp-generic', {
          title: 'الهالك حسب السبب والصنف', description: 'مستندات الهالك المُرحَّلة فقط خلال الفترة المحددة.',
          filters: [{ type: 'date', key: 'from', label: 'من' }, { type: 'date', key: 'to', label: 'إلى' }],
          load: async (v) => {
            const params = new URLSearchParams(); if (v.from) params.set('from', v.from); if (v.to) params.set('to', v.to);
            const rows = await Api.get(`/reports/inventory/waste-by-reason?${params}`);
            return { columns: [{ key: 'reason', label: 'السبب' }, { key: 'item_name', label: 'الصنف' }, { key: 'qty', label: 'الكمية' }, { key: 'value', label: 'القيمة', type: 'money' }, { key: 'doc_count', label: 'عدد المستندات' }], rows, totals: { label: 'الإجمالي', values: { value: rows.reduce((s, r) => s + r.value, 0) } } };
          },
        }),
      },
      {
        id: 'inv-waste-vs-purchases', label: 'الهالك كنسبة من المشتريات', render: () => renderGenericReport('rp-generic', {
          title: 'الهالك كنسبة من المشتريات', description: 'قيمة الهالك المُرحَّل لكل صنف خلال الفترة مقابل قيمة ما اشتُري من نفس الصنف في نفس الفترة (فواتير مشتريات مُرحَّلة فقط). لا تظهر إلا الأصناف التي عليها هالك فعلي.',
          filters: [{ type: 'date', key: 'from', label: 'من' }, { type: 'date', key: 'to', label: 'إلى' }],
          load: async (v) => {
            const params = new URLSearchParams(); if (v.from) params.set('from', v.from); if (v.to) params.set('to', v.to);
            const rows = await Api.get(`/reports/inventory/waste-vs-purchases?${params}`);
            return { columns: [{ key: 'item_name', label: 'الصنف' }, { key: 'waste_qty', label: 'كمية الهالك' }, { key: 'waste_value', label: 'قيمة الهالك', type: 'money' }, { key: 'purchase_value', label: 'قيمة المشتريات', type: 'money' }, { key: 'waste_percent_of_purchases', label: 'النسبة %', type: 'pct' }], rows };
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
      {
        id: 'sales-wholesale-vs-retail', label: 'مبيعات الجملة مقابل التجزئة', render: () => renderGenericReport('rp-generic', {
          title: 'مبيعات الجملة مقابل التجزئة', description: 'تجميع المبيعات حسب قائمة الأسعار التي حُدِّد السعر منها (جملة/تجزئة/سعر عميل خاص)، وما بيع بسعر الكتالوج مباشرة دون قائمة أسعار محددة.',
          filters: [{ type: 'date', key: 'from', label: 'من' }, { type: 'date', key: 'to', label: 'إلى' }],
          load: async (v) => {
            const params = new URLSearchParams(); if (v.from) params.set('from', v.from); if (v.to) params.set('to', v.to);
            const rows = await Api.get(`/reports/sales/wholesale-vs-retail?${params}`);
            return { columns: [{ key: 'price_list_name', label: 'قائمة الأسعار' }, { key: 'kind', label: 'النوع' }, { key: 'invoice_count', label: 'عدد الفواتير' }, { key: 'qty', label: 'الكمية' }, { key: 'revenue', label: 'الإيراد', type: 'money' }], rows };
          },
        }),
      },
      {
        id: 'sales-daily-margin', label: 'هامش الربح اليومي لكل صنف', render: () => renderGenericReport('rp-generic', {
          title: 'هامش الربح اليومي لكل صنف', description: 'الإيراد والتكلفة الفعلية (المتوسط المرجّح وقت البيع) والهامش لكل صنف في كل يوم.',
          filters: [{ type: 'date', key: 'from', label: 'من' }, { type: 'date', key: 'to', label: 'إلى' }],
          load: async (v) => {
            const params = new URLSearchParams(); if (v.from) params.set('from', v.from); if (v.to) params.set('to', v.to);
            const rows = await Api.get(`/reports/sales/daily-margin?${params}`);
            return { columns: [{ key: 'date', label: 'التاريخ' }, { key: 'item_name', label: 'الصنف' }, { key: 'qty', label: 'الكمية' }, { key: 'revenue', label: 'الإيراد', type: 'money' }, { key: 'cost', label: 'التكلفة', type: 'money' }, { key: 'margin', label: 'الهامش', type: 'money' }, { key: 'marginPercent', label: 'الهامش %', type: 'pct' }], rows };
          },
        }),
      },
      {
        id: 'sales-weight-based', label: 'المبيعات بالوزن', render: () => renderGenericReport('rp-generic', {
          title: 'المبيعات بالوزن', description: 'الأصناف التي تُباع بوحدة كيلوجرام أو جرام فقط (حسب وحدة البيع، وإلا وحدة المخزون).',
          filters: [{ type: 'date', key: 'from', label: 'من' }, { type: 'date', key: 'to', label: 'إلى' }],
          load: async (v) => {
            const params = new URLSearchParams(); if (v.from) params.set('from', v.from); if (v.to) params.set('to', v.to);
            const rows = await Api.get(`/reports/sales/weight-based?${params}`);
            return { columns: [{ key: 'item_name', label: 'الصنف' }, { key: 'unit_code', label: 'الوحدة' }, { key: 'qty', label: 'الكمية' }, { key: 'revenue', label: 'الإيراد', type: 'money' }, { key: 'invoice_count', label: 'عدد الفواتير' }], rows, totals: { label: 'الإجمالي', values: { revenue: rows.reduce((s, r) => s + r.revenue, 0) } } };
          },
        }),
      },
    ],
  },
  {
    id: 'purchases', label: 'تقارير المشتريات', children: [
      {
        id: 'purch-by-supplier', label: 'صافي المشتريات بحسب المورد', render: () => renderGenericReport('rp-generic', {
          title: 'صافي المشتريات بحسب المورد', description: 'فواتير المشتريات ومردوداتها المرحَّلة لكل مورّد، وصافي المشتريات (فواتير − مردودات) قبل وبعد الضريبة.',
          filters: [{ type: 'period' }],
          load: async (v) => purchNetLoad('supplier', v, [{ key: 'label', label: 'المورّد' }]),
        }),
      },
      {
        id: 'purch-by-item', label: 'صافي المشتريات بحسب الصنف', render: () => renderGenericReport('rp-generic', {
          title: 'صافي المشتريات بحسب الصنف', description: 'فواتير المشتريات ومردوداتها المرحَّلة لكل صنف، وصافي المشتريات (فواتير − مردودات) قبل وبعد الضريبة.',
          filters: [{ type: 'period' }],
          load: async (v) => purchNetLoad('item', v, [{ key: 'label', label: 'الصنف' }]),
        }),
      },
      {
        id: 'purch-by-period', label: 'صافي المشتريات بحسب الشهر', render: () => renderGenericReport('rp-generic', {
          title: 'صافي المشتريات بحسب الشهر', description: 'فواتير المشتريات ومردوداتها المرحَّلة لكل شهر، وصافي المشتريات (فواتير − مردودات) قبل وبعد الضريبة.',
          filters: [{ type: 'period' }],
          load: async (v) => purchNetLoad('month', v, [{ key: 'label', label: 'الشهر' }]),
        }),
      },
      {
        id: 'purch-by-warehouse', label: 'صافي المشتريات بحسب الفرع/المستودع', render: () => renderGenericReport('rp-generic', {
          title: 'صافي المشتريات بحسب الفرع/المستودع', description: 'فواتير المشتريات ومردوداتها المرحَّلة لكل مستودع (فرع)، وصافي المشتريات (فواتير − مردودات) قبل وبعد الضريبة.',
          filters: [{ type: 'period' }],
          load: async (v) => purchNetLoad('warehouse', v, [{ key: 'label', label: 'المستودع/الفرع' }]),
        }),
      },
      {
        id: 'purch-invoices-detail', label: 'فواتير المشتريات (تفصيلي)', render: () => renderGenericReport('rp-generic', {
          title: 'فواتير المشتريات (تفصيلي)', description: 'كل فاتورة مشتريات على حدة خلال الفترة، بحسب المورّد/المستودع عند التحديد.',
          filters: [{ type: 'entityPicker', key: 'supplierId', label: 'المورّد', fetchOptions: fetchSupplierOptions }, { type: 'entityPicker', key: 'warehouseId', label: 'المستودع', fetchOptions: fetchWarehouseOptions }, { type: 'period' }],
          load: async (v) => {
            const params = new URLSearchParams(); if (v.supplierId) params.set('supplierId', v.supplierId); if (v.warehouseId) params.set('warehouseId', v.warehouseId);
            if (v.periodId) params.set('periodId', v.periodId); else { if (v.from) params.set('from', v.from); if (v.to) params.set('to', v.to); }
            const rows = await Api.get(`/reports/suppliers/invoices?${params}`);
            return {
              columns: [{ key: 'number', label: 'رقم الفاتورة' }, { key: 'invoice_date', label: 'التاريخ' }, { key: 'due_date', label: 'الاستحقاق' }, { key: 'supplier_name', label: 'المورّد' }, { key: 'status', label: 'الحالة' }, { key: 'subtotal', label: 'قبل الضريبة', type: 'money' }, { key: 'tax_total', label: 'الضريبة', type: 'money' }, { key: 'total', label: 'الإجمالي', type: 'money' }],
              rows, totals: { label: 'الإجمالي', values: { subtotal: rows.reduce((s, r) => s + r.subtotal, 0), tax_total: rows.reduce((s, r) => s + r.tax_total, 0), total: rows.reduce((s, r) => s + r.total, 0) } },
            };
          },
        }),
      },
      {
        id: 'purch-returns', label: 'مرتجعات المشتريات', render: () => renderGenericReport('rp-generic', {
          title: 'مرتجعات المشتريات', description: 'كل فواتير مردود المشتريات خلال الفترة.',
          filters: [{ type: 'entityPicker', key: 'supplierId', label: 'المورّد', fetchOptions: fetchSupplierOptions }, { type: 'period' }],
          load: async (v) => {
            const params = new URLSearchParams(); if (v.supplierId) params.set('supplierId', v.supplierId);
            if (v.periodId) params.set('periodId', v.periodId); else { if (v.from) params.set('from', v.from); if (v.to) params.set('to', v.to); }
            const rows = await Api.get(`/reports/suppliers/returns?${params}`);
            return {
              columns: [{ key: 'number', label: 'رقم المردود' }, { key: 'return_date', label: 'التاريخ' }, { key: 'supplier_name', label: 'المورّد' }, { key: 'source_invoice_number', label: 'الفاتورة المرجعية' }, { key: 'status', label: 'الحالة' }, { key: 'subtotal', label: 'قبل الضريبة', type: 'money' }, { key: 'tax_total', label: 'الضريبة', type: 'money' }, { key: 'total', label: 'الإجمالي', type: 'money' }],
              rows, totals: { label: 'الإجمالي', values: { subtotal: rows.reduce((s, r) => s + r.subtotal, 0), tax_total: rows.reduce((s, r) => s + r.tax_total, 0), total: rows.reduce((s, r) => s + r.total, 0) } },
            };
          },
        }),
      },
      {
        id: 'purch-open-orders', label: 'أوامر الشراء المفتوحة والمتأخرة', render: () => renderGenericReport('rp-generic', {
          title: 'أوامر الشراء المفتوحة والمتأخرة', description: 'أوامر الشراء المعتمدة التي لم تُفوتر بعد كلياً، مع تمييز المتأخر منها عن تاريخ التوريد المتوقع.',
          filters: [],
          load: async () => {
            const rows = await Api.get('/reports/suppliers/open-orders');
            return {
              columns: [{ key: 'number', label: 'رقم الأمر' }, { key: 'order_date', label: 'تاريخ الأمر' }, { key: 'expected_date', label: 'موعد التوريد' }, { key: 'supplier_name', label: 'المورّد' }, { key: 'status', label: 'الحالة' }, { key: 'total', label: 'الإجمالي', type: 'money' }, { key: 'overdueLabel', label: 'متأخر؟' }],
              rows: rows.map((r) => ({ ...r, overdueLabel: r.isOverdue ? 'نعم' : 'لا' })),
            };
          },
        }),
      },
      {
        id: 'purch-input-vat', label: 'ضريبة المدخلات', render: () => renderGenericReport('rp-generic', {
          title: 'ضريبة المدخلات', description: 'ضريبة المدخلات الفعلية (حساب 1300) من فواتير المشتريات المرحَّلة بعد خصم ضريبة مردودات المشتريات — متوافقة مع إقرار القيمة المضافة.',
          filters: [{ type: 'period' }],
          load: async (v) => {
            const params = new URLSearchParams(); if (v.periodId) params.set('periodId', v.periodId); else { if (v.from) params.set('from', v.from); if (v.to) params.set('to', v.to); }
            const data = await Api.get(`/reports/suppliers/input-vat?${params}`);
            const rows = [
              ...data.invoices.map((r) => ({ type: 'فاتورة مشتريات', number: r.number, date: r.invoice_date, supplier_name: r.supplier_name, tax: r.tax_total })),
              ...data.returns.map((r) => ({ type: 'مردود مشتريات', number: r.number, date: r.return_date, supplier_name: r.supplier_name, tax: -r.tax_total })),
            ];
            return {
              columns: [{ key: 'type', label: 'النوع' }, { key: 'number', label: 'رقم المستند' }, { key: 'date', label: 'التاريخ' }, { key: 'supplier_name', label: 'المورّد' }, { key: 'tax', label: 'الضريبة', type: 'money' }],
              rows, totals: { label: 'صافي ضريبة المدخلات', values: { tax: data.netInputVat } },
            };
          },
        }),
      },
      {
        id: 'purch-quote-comparison', label: 'مقارنة عروض أسعار الموردين', render: () => renderPurchaseQuoteComparisonReport(),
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
    id: 'work-orders', label: 'تقارير أوامر العمل', children: [
      {
        id: 'wo-by-stage', label: 'أوامر العمل بحسب المرحلة', render: () => renderGenericReport('rp-generic', {
          title: 'أوامر العمل بحسب المرحلة والحالة', description: 'عدد الأوامر في كل مرحلة، لأي قطاع (إنتاج، تفصيل، صيانة...).',
          filters: [woKindFilter()],
          load: async (v) => {
            const params = new URLSearchParams(); if (v.kind) params.set('kind', v.kind);
            const rows = await Api.get(`/reports/work-orders/by-stage?${params}`);
            return { columns: [{ key: 'stage_label', label: 'المرحلة' }, { key: 'status', label: 'الحالة' }, { key: 'order_count', label: 'عدد الأوامر' }], rows };
          },
        }),
      },
      {
        id: 'wo-by-customer', label: 'أوامر العمل بحسب العميل', render: () => renderGenericReport('rp-generic', {
          title: 'أوامر العمل بحسب العميل', description: 'عدد الأوامر وإجمالي التكلفة الفعلية لكل عميل.',
          filters: [woKindFilter()],
          load: async (v) => {
            const params = new URLSearchParams(); if (v.kind) params.set('kind', v.kind);
            const rows = await Api.get(`/reports/work-orders/by-customer?${params}`);
            return { columns: [{ key: 'customer_name', label: 'العميل' }, { key: 'order_count', label: 'عدد الأوامر' }, { key: 'total_cost', label: 'إجمالي التكلفة', type: 'money' }], rows };
          },
        }),
      },
      {
        id: 'wo-overdue', label: 'الأوامر المتأخرة', render: () => renderGenericReport('rp-generic', {
          title: 'أوامر العمل المتأخرة', description: 'أوامر تجاوزت موعد الاستحقاق ولم تُنجَز أو تُلغَ.',
          filters: [woKindFilter()],
          load: async (v) => {
            const params = new URLSearchParams(); if (v.kind) params.set('kind', v.kind);
            const rows = await Api.get(`/reports/work-orders/overdue?${params}`);
            return { columns: [{ key: 'doc_no', label: 'الرقم' }, { key: 'kind', label: 'النوع' }, { key: 'output_item_name', label: 'الصنف/الخدمة' }, { key: 'customer_name', label: 'العميل' }, { key: 'stage_label', label: 'المرحلة' }, { key: 'due_date', label: 'موعد الاستحقاق' }], rows };
          },
        }),
      },
      {
        id: 'wo-cost-variance', label: 'التكلفة الفعلية مقابل المخططة', render: () => renderGenericReport('rp-generic', {
          title: 'التكلفة الفعلية مقابل المخططة', description: 'مقارنة تكلفة المواد والعمالة المخططة بما استُهلك فعلياً لكل أمر عمل قيد التنفيذ أو مكتمل.',
          filters: [woKindFilter()],
          load: async (v) => {
            const params = new URLSearchParams(); if (v.kind) params.set('kind', v.kind);
            const rows = await Api.get(`/reports/work-orders/cost-variance?${params}`);
            return {
              columns: [
                { key: 'doc_no', label: 'الرقم' }, { key: 'output_item_name', label: 'الصنف/الخدمة' }, { key: 'status', label: 'الحالة' },
                { key: 'plannedTotal', label: 'المخطط', type: 'money' }, { key: 'actualTotal', label: 'الفعلي', type: 'money' }, { key: 'variance', label: 'الفرق', type: 'money' },
              ],
              rows,
            };
          },
        }),
      },
      {
        id: 'wo-material-consumption', label: 'استهلاك المواد', render: () => renderGenericReport('rp-generic', {
          title: 'استهلاك المواد في أوامر العمل', description: 'إجمالي الكمية والتكلفة المستهلكة لكل صنف خلال الفترة (مقارنة الفعلي بالمخطط عبر تقرير "التكلفة الفعلية مقابل المخططة").',
          filters: [{ type: 'date', key: 'from', label: 'من' }, { type: 'date', key: 'to', label: 'إلى' }, woKindFilter()],
          load: async (v) => {
            const params = new URLSearchParams(); if (v.from) params.set('from', v.from); if (v.to) params.set('to', v.to); if (v.kind) params.set('kind', v.kind);
            const rows = await Api.get(`/reports/work-orders/material-consumption?${params}`);
            return { columns: [{ key: 'item_name', label: 'الصنف' }, { key: 'sku', label: 'الرمز' }, { key: 'consume_events', label: 'عدد عمليات الصرف' }, { key: 'total_qty', label: 'إجمالي الكمية' }, { key: 'total_cost', label: 'إجمالي التكلفة', type: 'money' }], rows };
          },
        }),
      },
      {
        id: 'wo-by-employee', label: 'أجور العاملين بحسب الموظف', render: () => renderGenericReport('rp-generic', {
          title: 'أجور العاملين على أوامر العمل', description: 'إجمالي الساعات والأجور المسجَّلة لكل عامل/موظف خلال الفترة.',
          filters: [{ type: 'date', key: 'from', label: 'من' }, { type: 'date', key: 'to', label: 'إلى' }, woKindFilter()],
          load: async (v) => {
            const params = new URLSearchParams(); if (v.from) params.set('from', v.from); if (v.to) params.set('to', v.to); if (v.kind) params.set('kind', v.kind);
            const rows = await Api.get(`/reports/work-orders/by-employee?${params}`);
            return { columns: [{ key: 'employee_name', label: 'العامل/الموظف' }, { key: 'employee_code', label: 'الكود' }, { key: 'entries', label: 'عدد الإدخالات' }, { key: 'total_hours', label: 'إجمالي الساعات' }, { key: 'total_amount', label: 'إجمالي الأجر', type: 'money' }], rows };
          },
        }),
      },
      {
        id: 'wo-profitability', label: 'ربحية أوامر العمل', render: () => renderGenericReport('rp-generic', {
          title: 'ربحية أوامر العمل', description: 'الإيراد (من فواتير المبيعات المرتبطة، سواء عبر أمر بيع أو فاتورة مباشرة) مقابل التكلفة الفعلية لكل أمر عمل مكتمل.',
          filters: [woKindFilter()],
          load: async (v) => {
            const params = new URLSearchParams(); if (v.kind) params.set('kind', v.kind);
            const rows = await Api.get(`/reports/work-orders/profitability?${params}`);
            return { columns: [{ key: 'doc_no', label: 'الرقم' }, { key: 'output_item_name', label: 'الصنف/الخدمة' }, { key: 'customer_name', label: 'العميل' }, { key: 'revenue', label: 'الإيراد', type: 'money' }, { key: 'total_cost', label: 'التكلفة', type: 'money' }, { key: 'profit', label: 'الربح', type: 'money' }], rows };
          },
        }),
      },
      {
        id: 'wo-bulk-orders', label: 'أوامر التجميع (مدارس/مصانع) ونسبة الإنجاز', bizTypes: ['fabric_tailoring'], render: () => renderGenericReport('rp-generic', {
          title: 'أوامر التجميع ونسبة الإنجاز', description: 'كل أمر تجميع (لجهة واحدة متعددة البنود) مع إجمالي الكمية والمسلَّم والمفوتَر ونسبة الإنجاز.',
          filters: [],
          load: async () => {
            const rows = await Api.get('/reports/work-orders/bulk-orders');
            return { columns: [{ key: 'doc_no', label: 'الرقم' }, { key: 'customer_name', label: 'الجهة' }, { key: 'status', label: 'الحالة' }, { key: 'total_qty', label: 'إجمالي الكمية' }, { key: 'delivered_qty', label: 'المسلَّم' }, { key: 'invoiced_qty', label: 'المفوتَر' }, { key: 'completionPct', label: 'نسبة الإنجاز %' }], rows };
          },
        }),
      },
      {
        id: 'wo-by-urgency', label: 'أوامر التفصيل حسب درجة الاستعجال', bizTypes: ['fabric_tailoring'], render: () => renderGenericReport('rp-generic', {
          title: 'أوامر التفصيل حسب درجة الاستعجال', description: 'كل أمر تفصيل مجمَّع حسب درجة الاستعجال (فوري/مستعجل/عادي)، الأحدث استعجالاً أولاً.',
          filters: [woKindFilter()],
          load: async (v) => {
            const params = new URLSearchParams(); if (v.kind) params.set('kind', v.kind);
            const rows = await Api.get(`/reports/work-orders/by-urgency?${params}`);
            return { columns: [{ key: 'urgency', label: 'الاستعجال' }, { key: 'order_count', label: 'عدد الأوامر' }], rows: rows.map((r) => ({ ...r, urgency: { normal: 'عادي', urgent: 'مستعجل', rush: 'فوري' }[r.urgency] || r.urgency })) };
          },
        }),
      },
      {
        id: 'wo-wages-by-stage', label: 'أجور العاملات حسب المرحلة', bizTypes: ['fabric_tailoring'], render: () => renderGenericReport('rp-generic', {
          title: 'أجور العاملات حسب المرحلة والفترة', description: 'الأجور المسجَّلة تلقائياً عند اكتمال كل مرحلة (قص/خياطة/تطريز/تشطيب...)، لكل عاملة.',
          filters: [{ type: 'date', key: 'from', label: 'من' }, { type: 'date', key: 'to', label: 'إلى' }],
          load: async (v) => {
            const params = new URLSearchParams(); if (v.from) params.set('from', v.from); if (v.to) params.set('to', v.to);
            const rows = await Api.get(`/reports/work-orders/wages-by-stage?${params}`);
            return { columns: [{ key: 'employee_name', label: 'العاملة' }, { key: 'stage_label', label: 'المرحلة' }, { key: 'entries', label: 'عدد المرات' }, { key: 'total_amount', label: 'إجمالي الأجر', type: 'money' }], rows };
          },
        }),
      },
      {
        id: 'wo-alterations', label: 'طلبات تعديل الثوب الجاهز', bizTypes: ['fabric_tailoring'], render: () => renderGenericReport('rp-generic', {
          title: 'طلبات تعديل الثوب الجاهز', description: 'كل أمر من نوع "تعديل ثوب جاهز فقط" (بلا قماش، رسم ثابت).',
          filters: [],
          load: async () => {
            const rows = await Api.get('/reports/work-orders/alterations');
            return { columns: [{ key: 'doc_no', label: 'الرقم' }, { key: 'output_item_name', label: 'الصنف/الخدمة' }, { key: 'customer_name', label: 'العميلة' }, { key: 'status', label: 'الحالة' }, { key: 'due_date', label: 'الاستحقاق' }], rows };
          },
        }),
      },
      {
        id: 'wo-fabric-bailments', label: 'أمانات أقمشة العميلات (غير مُرجَعة)', bizTypes: ['fabric_tailoring'], render: () => renderGenericReport('rp-generic', {
          title: 'أمانات أقمشة العميلات غير المُرجَعة', description: 'القماش الذي أحضرته العميلة ولم يُرجَع كاملاً بعد — سجل أمانة بلا أي علاقة بالمخزون أو التكلفة.',
          filters: [],
          load: async () => {
            const rows = await Api.get('/reports/work-orders/fabric-bailments');
            return { columns: [{ key: 'doc_no', label: 'رقم الأمر' }, { key: 'customer_name', label: 'العميلة' }, { key: 'description', label: 'الوصف' }, { key: 'qty', label: 'المستلم' }, { key: 'returned_qty', label: 'المرتجَع' }, { key: 'remaining', label: 'المتبقي' }], rows };
          },
        }),
      },
      {
        id: 'wo-revenue-by-service', label: 'إيراد المشغل حسب نوع الخدمة', bizTypes: ['fabric_tailoring'], render: () => renderGenericReport('rp-generic', {
          title: 'إيراد المشغل حسب نوع الخدمة', description: 'إجمالي الإيراد من فواتير أوامر العمل المباشرة، مجمَّع حسب الصنف/الخدمة (تفصيل، تطريز، إكسسوارات...).',
          filters: [],
          load: async () => {
            const rows = await Api.get('/reports/work-orders/revenue-by-service');
            return { columns: [{ key: 'item_name', label: 'الصنف/الخدمة' }, { key: 'line_count', label: 'عدد البنود' }, { key: 'total_revenue', label: 'الإيراد', type: 'money' }], rows };
          },
        }),
      },
    ],
  },
  {
    id: 'deposits', label: 'تقارير الدفعات والتأمينات', children: [
      {
        id: 'dep-unsettled-advances', label: 'الدفعات المقدمة غير المسوّاة', render: () => renderGenericReport('rp-generic', {
          title: 'الدفعات المقدمة غير المسوّاة', description: 'كل دفعة مقدمة محصّلة ولم تُسوَّ بالكامل مقابل فاتورة نهائية بعد، لأي مستند (حجز، أمر بيع، أمر عمل).',
          filters: [{ type: 'select', key: 'refType', label: 'نوع المستند', options: [{ value: '', label: 'الكل' }, { value: 'work_order', label: 'أمر عمل (تفصيل)' }, { value: 'sales_order', label: 'أمر بيع' }, { value: 'reservation', label: 'حجز' }] }],
          load: async (v) => {
            const params = new URLSearchParams(); if (v.refType) params.set('refType', v.refType);
            const rows = await Api.get(`/reports/deposits/unsettled-advances?${params}`);
            return { columns: [{ key: 'customer_name', label: 'العميل' }, { key: 'ref_type', label: 'نوع المستند' }, { key: 'collected', label: 'المحصّل', type: 'money' }, { key: 'settled', label: 'المسوّى', type: 'money' }, { key: 'remaining', label: 'المتبقي', type: 'money' }], rows };
          },
        }),
      },
      {
        id: 'dep-outstanding-security', label: 'التأمينات المستردة القائمة', render: () => renderGenericReport('rp-generic', {
          title: 'التأمينات المستردة القائمة', description: 'كل تأمين مسترد لا يزال يحمل أصنافاً/أصولاً لم تُرجَع بعد.',
          filters: [],
          load: async () => {
            const rows = await Api.get('/reports/deposits/outstanding-security');
            return { columns: [{ key: 'customer_name', label: 'العميل' }, { key: 'ref_type', label: 'نوع المستند' }, { key: 'total_value', label: 'القيمة الإجمالية', type: 'money' }, { key: 'assets_out', label: 'عدد الأصناف الخارجة' }], rows };
          },
        }),
      },
      {
        id: 'dep-assets-held', label: 'الأصول الموجودة لدى العملاء', render: () => renderGenericReport('rp-generic', {
          title: 'الأصول الموجودة لدى العملاء', description: 'تفصيل كل صنف/أصل لا يزال خارج المنشأة لدى عميل مقابل تأمين مسترد.',
          filters: [],
          load: async () => {
            const rows = await Api.get('/reports/deposits/assets-held');
            return { columns: [{ key: 'customer_name', label: 'العميل' }, { key: 'description', label: 'الصنف/الأصل' }, { key: 'qty', label: 'الكمية' }, { key: 'total_value', label: 'القيمة', type: 'money' }, { key: 'ref_type', label: 'نوع المستند' }], rows };
          },
        }),
      },
      {
        id: 'dep-aging', label: 'أعمار الدفعات والتأمينات', render: () => renderGenericReport('rp-generic', {
          title: 'أعمار الدفعات والتأمينات', description: 'عدد الأيام منذ تحصيل كل دفعة مقدمة أو تأمين مسترد لا يزال مفتوحاً.',
          filters: [{ type: 'select', key: 'refType', label: 'نوع المستند', options: [{ value: '', label: 'الكل' }, { value: 'work_order', label: 'أمر عمل (تفصيل)' }, { value: 'sales_order', label: 'أمر بيع' }, { value: 'reservation', label: 'حجز' }] }],
          load: async (v) => {
            const params = new URLSearchParams(); if (v.refType) params.set('refType', v.refType);
            const rows = await Api.get(`/reports/deposits/aging?${params}`);
            return { columns: [{ key: 'customer_name', label: 'العميل' }, { key: 'kind', label: 'النوع' }, { key: 'ref_type', label: 'نوع المستند' }, { key: 'days_outstanding', label: 'عدد الأيام' }, { key: 'amount', label: 'المبلغ', type: 'money' }], rows };
          },
        }),
      },
    ],
  },
  {
    id: 'apparel', label: 'تقارير الملابس والأحذية والشماغات', bizTypes: ['retail'], children: [
      {
        id: 'app-sales-by', label: 'المبيعات بحسب المقاس/اللون/الماركة/الموسم/القسم/البائع/الفرع', render: () => renderGenericReport('rp-generic', {
          title: 'المبيعات بحسب...', description: 'إجمالي الكمية والإيراد مجمّعاً بحسب البُعد المختار خلال الفترة.',
          filters: [
            { type: 'select', key: 'groupBy', label: 'التجميع بحسب', options: [
              { value: 'size', label: 'المقاس' }, { value: 'color', label: 'اللون' }, { value: 'brand', label: 'الماركة' },
              { value: 'season', label: 'الموسم' }, { value: 'department', label: 'القسم' }, { value: 'salesperson', label: 'البائع' }, { value: 'branch', label: 'الفرع' },
            ] },
            { type: 'period' },
          ],
          load: async (v) => {
            const params = new URLSearchParams({ groupBy: v.groupBy || 'size' });
            if (v.periodId) params.set('periodId', v.periodId); else { if (v.from) params.set('from', v.from); if (v.to) params.set('to', v.to); }
            const rows = await Api.get(`/reports/apparel/sales-by?${params}`);
            return {
              columns: [{ key: 'group_value', label: 'البُعد' }, { key: 'qty', label: 'الكمية' }, { key: 'invoice_count', label: 'عدد الفواتير' }, { key: 'revenue', label: 'الإيراد', type: 'money' }],
              rows, totals: { label: 'الإجمالي', values: { revenue: rows.reduce((s, r) => s + r.revenue, 0) } },
            };
          },
        }),
      },
      {
        id: 'app-best-worst-sizes', label: 'أفضل وأسوأ المقاسات مبيعاً', render: () => renderGenericReport('rp-generic', {
          title: 'أفضل وأسوأ المقاسات مبيعاً', description: 'نفس بيانات "المبيعات بحسب المقاس" مرتّبة من الأعلى كمية للأدنى — لا استعلام منفصل.',
          filters: [{ type: 'period' }],
          load: async (v) => {
            const params = new URLSearchParams(); if (v.periodId) params.set('periodId', v.periodId); else { if (v.from) params.set('from', v.from); if (v.to) params.set('to', v.to); }
            const rows = (await Api.get(`/reports/apparel/sales-by?groupBy=size&${params}`)).sort((a, b) => b.qty - a.qty);
            return { columns: [{ key: 'group_value', label: 'المقاس' }, { key: 'qty', label: 'الكمية المباعة' }, { key: 'revenue', label: 'الإيراد', type: 'money' }], rows };
          },
        }),
      },
      {
        id: 'app-exchanges-returns', label: 'تقرير الإرجاع والتبادل', render: () => renderGenericReport('rp-generic', {
          title: 'تقرير الإرجاع والتبادل', description: 'كل إشعارات الدائن (المردودات) خلال الفترة — مع فارق السعر وبيانات الصنف الجديد عندما تكون جزءاً من تبادل سريع فقط.',
          filters: [{ type: 'period' }],
          load: async (v) => {
            const params = new URLSearchParams(); if (v.periodId) params.set('periodId', v.periodId); else { if (v.from) params.set('from', v.from); if (v.to) params.set('to', v.to); }
            const rows = await Api.get(`/reports/apparel/exchanges-returns?${params}`);
            return {
              columns: [
                { key: 'number', label: 'رقم إشعار الدائن' }, { key: 'business_date', label: 'التاريخ' }, { key: 'kind', label: 'النوع' },
                { key: 'original_invoice_number', label: 'الفاتورة الأصلية' }, { key: 'return_total', label: 'قيمة المردود', type: 'money' },
                { key: 'new_invoice_number', label: 'الفاتورة الجديدة (تبادل)' }, { key: 'price_difference', label: 'فارق السعر', type: 'money' },
                { key: 'refund_mode', label: 'طريقة الاسترداد' }, { key: 'return_reason', label: 'السبب' },
              ],
              rows,
            };
          },
        }),
      },
      {
        id: 'app-discount-impact', label: 'أثر الخصم على الهامش', render: () => renderGenericReport('rp-generic', {
          title: 'أثر الخصم (عروض/يدوي) على الهامش', description: 'الهامش = الإيراد الصافي بعد الضريبة ناقص تكلفة البضاعة المباعة؛ "قبل الخصم" = الهامش لو بيعت الأصناف بسعر الكتالوج دون أي خصم.',
          filters: [{ type: 'period' }],
          load: async (v) => {
            const params = new URLSearchParams(); if (v.periodId) params.set('periodId', v.periodId); else { if (v.from) params.set('from', v.from); if (v.to) params.set('to', v.to); }
            const rows = await Api.get(`/reports/apparel/discount-impact?${params}`);
            return {
              columns: [
                { key: 'label', label: 'العرض/نوع الخصم' }, { key: 'qty', label: 'الكمية' },
                { key: 'discount_gross', label: 'إجمالي الخصم (شامل الضريبة)', type: 'money' }, { key: 'discount_net', label: 'الخصم الصافي', type: 'money' },
                { key: 'margin_before', label: 'الهامش قبل الخصم', type: 'money' }, { key: 'margin_after', label: 'الهامش بعد الخصم', type: 'money' },
              ],
              rows,
              totals: { label: 'الإجمالي', values: {
                discount_gross: rows.reduce((s, r) => s + r.discount_gross, 0), discount_net: rows.reduce((s, r) => s + r.discount_net, 0),
                margin_before: rows.reduce((s, r) => s + r.margin_before, 0), margin_after: rows.reduce((s, r) => s + r.margin_after, 0),
              } },
            };
          },
        }),
      },
      {
        id: 'app-vouchers-outstanding', label: 'أرصدة القسائم القائمة', render: () => renderGenericReport('rp-generic', {
          title: 'أرصدة القسائم (رصيد العميل) القائمة', description: 'كل قسيمة صادرة من مردود ولم تُستخدَم بالكامل أو تنتهِ صلاحيتها بعد.',
          filters: [],
          load: async () => {
            const rows = await Api.get('/reports/deposits/vouchers-outstanding');
            return {
              columns: [
                { key: 'voucher_code', label: 'كود القسيمة' }, { key: 'customer_name', label: 'العميل' }, { key: 'created_at', label: 'تاريخ الإصدار' },
                { key: 'expires_at', label: 'تاريخ الانتهاء' }, { key: 'expired', label: 'منتهية؟' }, { key: 'remaining', label: 'الرصيد المتبقي', type: 'money' },
              ],
              rows: rows.map((r) => ({ ...r, expired: r.expired ? 'نعم' : 'لا' })),
              totals: { label: 'الإجمالي', values: { remaining: rows.reduce((s, r) => s + r.remaining, 0) } },
            };
          },
        }),
      },
    ],
  },
  {
    id: 'govt-services', label: 'تقارير مكتب الخدمات', bizTypes: ['govt_office'], children: [
      {
        id: 'govt-transactions-by', label: 'المعاملات بحسب الحالة/المعقّب/العميل/نوع الخدمة', render: () => renderGenericReport('rp-generic', {
          title: 'المعاملات', description: 'كل معاملات مكتب الخدمات، قابلة للتصفية بالحالة أو المعقّب أو العميل أو نوع الخدمة.',
          filters: [
            { type: 'select', key: 'status', label: 'الحالة', options: [{ value: '', label: 'الكل' }, { value: 'draft', label: 'مسودة' }, { value: 'approved', label: 'معتمد' }, { value: 'in_progress', label: 'قيد التنفيذ' }, { value: 'completed', label: 'مكتمل' }, { value: 'cancelled', label: 'ملغى' }] },
            { type: 'entityPicker', key: 'agentId', label: 'المعقّب', fetchOptions: fetchAgentOptions },
            { type: 'entityPicker', key: 'customerId', label: 'العميل', fetchOptions: fetchCustomerOptions },
            { type: 'period' },
          ],
          load: async (v) => {
            const params = new URLSearchParams();
            if (v.status) params.set('status', v.status); if (v.agentId) params.set('agentId', v.agentId); if (v.customerId) params.set('customerId', v.customerId);
            if (v.periodId) params.set('periodId', v.periodId); else { if (v.from) params.set('from', v.from); if (v.to) params.set('to', v.to); }
            const rows = await Api.get(`/reports/govt-services/transactions?${params}`);
            return {
              columns: [{ key: 'doc_no', label: 'الرقم' }, { key: 'service_name', label: 'الخدمة' }, { key: 'customer_name', label: 'العميل' }, { key: 'agent_name', label: 'المعقّب' }, { key: 'stage_label', label: 'المرحلة' }, { key: 'status', label: 'الحالة' }, { key: 'due_date', label: 'الاستحقاق' }],
              rows,
            };
          },
        }),
      },
      {
        id: 'govt-overdue', label: 'المعاملات المتأخرة', render: () => renderGenericReport('rp-generic', {
          title: 'المعاملات المتأخرة', description: 'معاملات تجاوزت موعد استحقاقها ولم تُنجَز أو تُلغَ بعد.',
          filters: [],
          load: async () => {
            const rows = await Api.get('/reports/govt-services/overdue');
            return { columns: [{ key: 'doc_no', label: 'الرقم' }, { key: 'customer_name', label: 'العميل' }, { key: 'agent_name', label: 'المعقّب' }, { key: 'service_name', label: 'الخدمة' }, { key: 'stage_label', label: 'المرحلة' }, { key: 'due_date', label: 'الاستحقاق' }, { key: 'days_overdue', label: 'أيام التأخير' }], rows };
          },
        }),
      },
      {
        id: 'govt-trust-balances', label: 'أرصدة أموال الأمانة/العهدة', render: () => renderGenericReport('rp-generic', {
          title: 'أرصدة أموال الأمانة/العهدة', description: 'لكل أمانة: المُستلَم، والمسحوب لصالح معاملات العميل، والمتبقي.',
          filters: [],
          load: async () => {
            const rows = await Api.get('/reports/govt-services/trust-balances');
            return {
              columns: [{ key: 'customer_name', label: 'العميل' }, { key: 'status', label: 'الحالة' }, { key: 'received', label: 'المُستلَم', type: 'money' }, { key: 'remaining', label: 'المتبقي', type: 'money' }, { key: 'transactions_count', label: 'عدد المعاملات المسحوب لها' }],
              rows, totals: { label: 'الإجمالي', values: { received: rows.reduce((s, r) => s + r.received, 0), remaining: rows.reduce((s, r) => s + r.remaining, 0) } },
            };
          },
        }),
      },
      {
        id: 'govt-uninvoiced-expenses', label: 'مصروفات نيابة عن العملاء غير مفوتَرة', render: () => renderGenericReport('rp-generic', {
          title: 'مصروفات نيابة عن العملاء غير مفوتَرة', description: 'مبالغ دُفعت فعلياً لجهات حكومية نيابة عن العملاء ولم تُفوتَر لهم بعد (ذمم على حساب 1160).',
          filters: [],
          load: async () => {
            const data = await Api.get('/reports/govt-services/uninvoiced-expenses');
            return {
              columns: [{ key: 'customer_name', label: 'العميل' }, { key: 'authority', label: 'الجهة' }, { key: 'amount', label: 'المبلغ', type: 'money' }, { key: 'reference_no', label: 'رقم مرجعي' }, { key: 'doc_no', label: 'المعاملة' }, { key: 'paid_date', label: 'تاريخ الدفع' }],
              rows: data.rows, totals: { label: 'الإجمالي', values: { amount: data.total } },
            };
          },
        }),
      },
      {
        id: 'govt-revenue-by-service', label: 'الإيراد بحسب نوع الخدمة', render: () => renderGenericReport('rp-generic', {
          title: 'الإيراد بحسب نوع الخدمة', description: 'إيراد رسوم المكتب (دون رسوم الجهات الحكومية، إذ ليست إيراداً) مجمّعاً بحسب الخدمة.',
          filters: [{ type: 'period' }],
          load: async (v) => {
            const params = new URLSearchParams(); if (v.periodId) params.set('periodId', v.periodId); else { if (v.from) params.set('from', v.from); if (v.to) params.set('to', v.to); }
            const rows = await Api.get(`/reports/govt-services/revenue-by-service?${params}`);
            return {
              columns: [{ key: 'service_name', label: 'الخدمة' }, { key: 'invoice_count', label: 'عدد الفواتير' }, { key: 'net_revenue', label: 'الإيراد الصافي', type: 'money' }, { key: 'vat', label: 'الضريبة', type: 'money' }],
              rows, totals: { label: 'الإجمالي', values: { net_revenue: rows.reduce((s, r) => s + r.net_revenue, 0), vat: rows.reduce((s, r) => s + r.vat, 0) } },
            };
          },
        }),
      },
      {
        id: 'govt-expiring-documents', label: 'مستندات العملاء المنتهية/القريبة من الانتهاء', render: () => renderGenericReport('rp-generic', {
          title: 'مستندات العملاء المنتهية/القريبة من الانتهاء', description: 'قائمة قابلة للتصفية بعدد الأيام — تشمل المنتهية فعلاً (أيام سالبة).',
          filters: [{ type: 'number', key: 'days', label: 'خلال كم يوماً', default: 30 }],
          load: async (v) => {
            const rows = await Api.get(`/govt-services/customer-documents/expiring?days=${v.days || 30}`);
            return { columns: [{ key: 'customer_name', label: 'العميل' }, { key: 'doc_type', label: 'نوع المستند' }, { key: 'doc_number', label: 'الرقم' }, { key: 'expiry_date', label: 'تاريخ الانتهاء' }, { key: 'days_left', label: 'الأيام المتبقية (سالب = منتهٍ)' }], rows };
          },
        }),
      },
      {
        id: 'govt-recurring-due', label: 'العقود المتكررة المستحقة', render: () => renderGenericReport('rp-generic', {
          title: 'العقود المتكررة المستحقة', description: 'عقود نشِطة سيحين موعد فوترتها التالي خلال عدد الأيام المحدد.',
          filters: [{ type: 'number', key: 'days', label: 'خلال كم يوماً', default: 30 }],
          load: async (v) => {
            const rows = await Api.get(`/reports/govt-services/recurring-contracts-due?days=${v.days || 30}`);
            return { columns: [{ key: 'customer_name', label: 'العميل' }, { key: 'description', label: 'الوصف' }, { key: 'period_type', label: 'الدورية' }, { key: 'amount', label: 'القيمة', type: 'money' }, { key: 'next_invoice_date', label: 'الاستحقاق التالي' }, { key: 'days_until_due', label: 'الأيام المتبقية' }], rows };
          },
        }),
      },
      {
        id: 'govt-agent-commissions', label: 'إنتاجية وعمولات المعقّبين', render: () => renderGenericReport('rp-generic', {
          title: 'إنتاجية وعمولات المعقّبين', description: 'عدد المعاملات المفوتَرة وإجمالي العمولة المستحقة لكل معقّب خلال الفترة.',
          filters: [{ type: 'period' }],
          load: async (v) => {
            const params = new URLSearchParams(); if (v.periodId) params.set('periodId', v.periodId); else { if (v.from) params.set('from', v.from); if (v.to) params.set('to', v.to); }
            const rows = await Api.get(`/reports/govt-services/agent-commissions?${params}`);
            return {
              columns: [{ key: 'agent_name', label: 'المعقّب' }, { key: 'transaction_count', label: 'عدد المعاملات' }, { key: 'total_billed', label: 'إجمالي المفوتَر', type: 'money' }, { key: 'total_commission', label: 'إجمالي العمولة', type: 'money' }],
              rows, totals: { label: 'الإجمالي', values: { total_commission: rows.reduce((s, r) => s + r.total_commission, 0) } },
            };
          },
        }),
      },
    ],
  },
  {
    id: 'salon', label: 'تقارير الصالون', bizTypes: ['beauty_salon'], children: [
      {
        id: 'salon-services-by-staff', label: 'الخدمات بحسب الموظف/الفئة/الفترة', render: () => renderGenericReport('rp-generic', {
          title: 'الخدمات بحسب الموظف/الفئة', description: 'عدد الخدمات وإيرادها مجمّعاً حسب الموظفة المنفِّذة وفئة الخدمة خلال الفترة.',
          filters: [{ type: 'period' }],
          load: async (v) => {
            const params = new URLSearchParams(); if (v.from) params.set('from', v.from); if (v.to) params.set('to', v.to);
            const rows = await Api.get(`/reports/salon/services-by-staff-category?${params}`);
            return {
              columns: [{ key: 'staff_name', label: 'الموظفة' }, { key: 'category', label: 'الفئة' }, { key: 'service_count', label: 'عدد الخدمات' }, { key: 'revenue', label: 'الإيراد', type: 'money' }],
              rows, totals: { label: 'الإجمالي', values: { revenue: rows.reduce((s, r) => s + r.revenue, 0) } },
            };
          },
        }),
      },
      {
        id: 'salon-commissions', label: 'عمولات الموظفين', render: () => renderGenericReport('rp-generic', {
          title: 'عمولات الموظفين', description: 'إجمالي العمولة المُستحقَّة لكل موظفة خلال الفترة (تُرحَّل فعلياً لحساب 2250 — انظر "تسوية مستحقات موظف").',
          filters: [{ type: 'period' }],
          load: async (v) => {
            const params = new URLSearchParams(); if (v.from) params.set('from', v.from); if (v.to) params.set('to', v.to);
            const rows = await Api.get(`/reports/salon/commissions-by-staff?${params}`);
            return {
              columns: [{ key: 'staff_name', label: 'الموظفة' }, { key: 'invoice_count', label: 'عدد الفواتير' }, { key: 'total_commission', label: 'إجمالي العمولة', type: 'money' }],
              rows, totals: { label: 'الإجمالي', values: { total_commission: rows.reduce((s, r) => s + r.total_commission, 0) } },
            };
          },
        }),
      },
      {
        id: 'salon-appointments-cancelled', label: 'المواعيد الملغاة/لم تحضر', render: () => renderGenericReport('rp-generic', {
          title: 'المواعيد الملغاة/لم تحضر', description: 'كل موعد بحالة ملغى أو لم يحضر خلال الفترة.',
          filters: [{ type: 'period' }],
          load: async (v) => {
            const params = new URLSearchParams(); if (v.from) params.set('from', v.from); if (v.to) params.set('to', v.to);
            const rows = await Api.get(`/reports/salon/appointments-cancelled-no-show?${params}`);
            return {
              columns: [{ key: 'appointment_type', label: 'نوع الموعد' }, { key: 'resource_name', label: 'الموظفة' }, { key: 'customer_name', label: 'العميلة' }, { key: 'starts_at', label: 'الوقت' }, { key: 'status', label: 'الحالة' }],
              rows,
            };
          },
        }),
      },
      {
        id: 'salon-consumable-variance', label: 'استهلاك المكوّنات: الفعلي مقابل المخطط', render: () => renderGenericReport('rp-generic', {
          title: 'استهلاك المكوّنات: الفعلي مقابل المخطط', description: 'المخطط محسوب من وصفة (BOM) الخدمة الحالية × الكمية المُباعة؛ الفعلي من حركات المخزون المسجَّلة (قد يشمل تجاوزات الكمية اليدوية). ملاحظة: المخطط يُعاد حسابه من الوصفة الحالية وقت التقرير لا من الوصفة وقت البيع.',
          filters: [{ type: 'period' }],
          load: async (v) => {
            const params = new URLSearchParams(); if (v.from) params.set('from', v.from); if (v.to) params.set('to', v.to);
            const rows = await Api.get(`/reports/salon/consumable-actual-vs-planned?${params}`);
            return {
              columns: [{ key: 'service_name', label: 'الخدمة' }, { key: 'component_name', label: 'المكوّن' }, { key: 'business_date', label: 'التاريخ' }, { key: 'planned_qty', label: 'المخطط (لكل سطر)' }],
              rows,
            };
          },
        }),
      },
      {
        id: 'salon-service-profitability', label: 'ربحية الخدمات', render: () => renderGenericReport('rp-generic', {
          title: 'ربحية الخدمات', description: 'الإيراد الصافي ناقص تكلفة المكوّنات المُستهلَكة فعلياً لكل خدمة.',
          filters: [{ type: 'period' }],
          load: async (v) => {
            const params = new URLSearchParams(); if (v.from) params.set('from', v.from); if (v.to) params.set('to', v.to);
            const rows = await Api.get(`/reports/salon/service-profitability?${params}`);
            return {
              columns: [{ key: 'service_name', label: 'الخدمة' }, { key: 'category', label: 'الفئة' }, { key: 'times_sold', label: 'عدد مرات البيع' }, { key: 'net_revenue', label: 'الإيراد الصافي', type: 'money' }, { key: 'cost', label: 'التكلفة', type: 'money' }, { key: 'profit', label: 'الربح', type: 'money' }],
              rows, totals: { label: 'الإجمالي', values: { net_revenue: rows.reduce((s, r) => s + r.net_revenue, 0), cost: rows.reduce((s, r) => s + r.cost, 0), profit: rows.reduce((s, r) => s + r.profit, 0) } },
            };
          },
        }),
      },
      {
        id: 'salon-package-voucher-balances', label: 'أرصدة الباقات والقسائم', render: () => renderGenericReport('rp-generic', {
          title: 'أرصدة التزامات الباقات والقسائم', description: 'كل باقة مسبقة الدفع أو قسيمة قائمة، بما تبقّى من مبلغها وجلساتها.',
          filters: [],
          load: async () => {
            const rows = await Api.get('/reports/salon/package-voucher-balances');
            return {
              columns: [{ key: 'kind', label: 'النوع' }, { key: 'customer_name', label: 'العميلة' }, { key: 'voucher_code', label: 'كود القسيمة' }, { key: 'remaining', label: 'الرصيد المتبقي', type: 'money' }, { key: 'remaining_sessions', label: 'الجلسات المتبقية' }, { key: 'expires_at', label: 'تاريخ الانتهاء' }],
              rows, totals: { label: 'الإجمالي', values: { remaining: rows.reduce((s, r) => s + r.remaining, 0) } },
            };
          },
        }),
      },
      {
        id: 'salon-product-sales', label: 'مبيعات المنتجات', render: () => renderGenericReport('rp-generic', {
          title: 'مبيعات المنتجات', description: 'الأصناف السلعية (غير الخدمية) المباعة بجانب الخدمات خلال الفترة.',
          filters: [{ type: 'period' }],
          load: async (v) => {
            const params = new URLSearchParams(); if (v.from) params.set('from', v.from); if (v.to) params.set('to', v.to);
            const rows = await Api.get(`/reports/salon/product-sales?${params}`);
            return {
              columns: [{ key: 'item_name', label: 'الصنف' }, { key: 'category', label: 'الفئة' }, { key: 'qty_sold', label: 'الكمية المباعة' }, { key: 'revenue', label: 'الإيراد', type: 'money' }],
              rows, totals: { label: 'الإجمالي', values: { revenue: rows.reduce((s, r) => s + r.revenue, 0) } },
            };
          },
        }),
      },
      {
        id: 'salon-top-customers', label: 'أفضل العملاء بالزيارات/الإنفاق', render: () => renderGenericReport('rp-generic', {
          title: 'أفضل العملاء بالزيارات/الإنفاق', description: 'العميلات الأعلى إنفاقاً خلال الفترة، مع عدد زياراتهنّ.',
          filters: [{ type: 'period' }],
          load: async (v) => {
            const params = new URLSearchParams(); if (v.from) params.set('from', v.from); if (v.to) params.set('to', v.to);
            const rows = await Api.get(`/reports/salon/top-customers?${params}`);
            return {
              columns: [{ key: 'customer_name', label: 'العميلة' }, { key: 'visit_count', label: 'عدد الزيارات' }, { key: 'total_spend', label: 'إجمالي الإنفاق', type: 'money' }],
              rows,
            };
          },
        }),
      },
      {
        id: 'salon-lapsed-customers', label: 'العملاء المتراجعون', render: () => renderGenericReport('rp-generic', {
          title: 'العملاء المتراجعون', description: 'عميلات لم تُسجَّل لهنّ زيارة خلال عدد الأيام المحدَّد، ولديهنّ زيارة واحدة على الأقل قبل ذلك.',
          filters: [{ type: 'number', key: 'withinDays', label: 'بلا زيارة منذ (يوماً)', default: 60 }],
          load: async (v) => {
            const rows = await Api.get(`/reports/salon/lapsed-customers?withinDays=${v.withinDays || 60}`);
            return { columns: [{ key: 'customer_name', label: 'العميلة' }, { key: 'phone', label: 'الجوال' }, { key: 'last_visit', label: 'آخر زيارة' }, { key: 'total_visits', label: 'إجمالي الزيارات' }], rows };
          },
        }),
      },
    ],
  },
  {
    id: 'property-management', label: 'تقارير إدارة الأملاك والإيجارات', bizTypes: ['property_management'], children: [
      {
        id: 'pm-rent-roll', label: 'قائمة العقود (Rent Roll)', render: () => renderGenericReport('rp-generic', {
          title: 'قائمة العقود (Rent Roll)', description: 'كل عقود الإيجار بحالتها، وحداتها، إيجارها الأساسي ودوريته.',
          filters: [],
          load: async () => {
            const rows = await Api.get('/reports/properties/rent-roll');
            return {
              columns: [{ key: 'lease_no', label: 'رقم العقد' }, { key: 'tenant_name', label: 'المستأجر' }, { key: 'units_label', label: 'الوحدات' }, { key: 'base_rent', label: 'الإيجار الأساسي', type: 'money' }, { key: 'period_type', label: 'الدورية' }, { key: 'start_date', label: 'البداية' }, { key: 'end_date', label: 'النهاية' }, { key: 'status', label: 'الحالة' }],
              rows,
            };
          },
        }),
      },
      {
        id: 'pm-occupancy', label: 'الإشغال والشواغر', render: () => renderGenericReport('rp-generic', {
          title: 'الإشغال والشواغر', description: 'عدد الوحدات المؤجَّرة والشاغرة وتحت الصيانة لكل ملك، ونسبة الإشغال الكلية.',
          filters: [],
          load: async () => {
            const data = await Api.get('/reports/properties/occupancy');
            return {
              columns: [{ key: 'property_name', label: 'الملك' }, { key: 'total_units', label: 'إجمالي الوحدات' }, { key: 'leased_units', label: 'المؤجَّرة' }, { key: 'vacant_units', label: 'الشاغرة' }, { key: 'maintenance_units', label: 'تحت الصيانة' }, { key: 'occupancy_percent', label: 'نسبة الإشغال %' }],
              rows: data.properties, totals: { label: `الإشغال الكلي: ${data.overallOccupancyPercent ?? '—'}%`, values: {} },
            };
          },
        }),
      },
      {
        id: 'pm-income-due-vs-collected', label: 'الإيراد المستحق مقابل المحصَّل', render: () => renderGenericReport('rp-generic', {
          title: 'الإيراد المستحق مقابل المحصَّل', description: 'استحقاقات الإيجار (إيجار/غرامة/إيجار نسبي) خلال الفترة مقابل ما حُصِّل منها فعلياً.',
          filters: [{ type: 'period', requireDefault: true }],
          load: async (v) => {
            const params = new URLSearchParams(); if (v.periodId) params.set('periodId', v.periodId); else { if (v.from) params.set('from', v.from); if (v.to) params.set('to', v.to); }
            const data = await Api.get(`/reports/properties/income-due-vs-collected?${params}`);
            return {
              columns: [{ key: 'lease_no', label: 'العقد' }, { key: 'tenant_name', label: 'المستأجر' }, { key: 'due_date', label: 'الاستحقاق' }, { key: 'amount', label: 'المبلغ', type: 'money' }, { key: 'status', label: 'الحالة' }, { key: 'collected', label: 'المحصَّل', type: 'money' }],
              rows: data.rows, totals: { label: `مستحق: ${money(data.totalDue)} — محصَّل: ${money(data.totalCollected)} — متبقٍّ: ${money(data.totalOutstanding)}`, values: {} },
            };
          },
        }),
      },
      {
        id: 'pm-cheques-due', label: 'الشيكات المستحقة قريباً', render: () => renderGenericReport('rp-generic', {
          title: 'الشيكات المستحقة قريباً', description: 'شيكات بحوزتنا أو مودَعة بالبنك لم تُحصَّل بعد، مستحقة خلال عدد الأيام المحدَّد.',
          filters: [{ type: 'number', key: 'days', label: 'خلال كم يوماً', default: 30 }],
          load: async (v) => {
            const rows = await Api.get(`/reports/properties/cheques-due?days=${v.days || 30}`);
            return { columns: [{ key: 'cheque_number', label: 'رقم الشيك' }, { key: 'tenant_name', label: 'المستأجر' }, { key: 'lease_no', label: 'العقد' }, { key: 'bank_name', label: 'البنك' }, { key: 'amount', label: 'المبلغ', type: 'money' }, { key: 'due_date', label: 'الاستحقاق' }, { key: 'days_left', label: 'الأيام المتبقية' }], rows };
          },
        }),
      },
      {
        id: 'pm-cheques-bounced', label: 'الشيكات المرتجعة', render: () => renderGenericReport('rp-generic', {
          title: 'الشيكات المرتجعة', description: 'شيكات ارتجعت خلال الفترة.',
          filters: [{ type: 'period', requireDefault: true }],
          load: async (v) => {
            const params = new URLSearchParams(); if (v.periodId) params.set('periodId', v.periodId); else { if (v.from) params.set('from', v.from); if (v.to) params.set('to', v.to); }
            const rows = await Api.get(`/reports/properties/cheques-bounced?${params}`);
            return { columns: [{ key: 'cheque_number', label: 'رقم الشيك' }, { key: 'tenant_name', label: 'المستأجر' }, { key: 'lease_no', label: 'العقد' }, { key: 'bank_name', label: 'البنك' }, { key: 'amount', label: 'المبلغ', type: 'money' }, { key: 'updated_at', label: 'تاريخ الارتجاع' }], rows };
          },
        }),
      },
      {
        id: 'pm-expiring-soon', label: 'العقود المنتهية قريباً', render: () => renderGenericReport('rp-generic', {
          title: 'العقود المنتهية قريباً', description: 'عقود نشِطة سينتهي أجلها خلال عدد الأيام المحدَّد.',
          filters: [{ type: 'number', key: 'days', label: 'خلال كم يوماً', default: 90 }],
          load: async (v) => {
            const rows = await Api.get(`/reports/properties/expiring-soon?days=${v.days || 90}`);
            return { columns: [{ key: 'lease_no', label: 'العقد' }, { key: 'tenant_name', label: 'المستأجر' }, { key: 'end_date', label: 'تاريخ الانتهاء' }, { key: 'days_left', label: 'الأيام المتبقية' }], rows };
          },
        }),
      },
      {
        id: 'pm-percentage-rent', label: 'الإيجار النسبي المستحق من المبيعات', render: () => renderGenericReport('rp-generic', {
          title: 'الإيجار النسبي المستحق من المبيعات', description: 'كل استحقاقات الإيجار النسبي المسجَّلة خلال الفترة (مسودة أو معتمدة).',
          filters: [{ type: 'period', requireDefault: true }],
          load: async (v) => {
            const params = new URLSearchParams(); if (v.periodId) params.set('periodId', v.periodId); else { if (v.from) params.set('from', v.from); if (v.to) params.set('to', v.to); }
            const rows = await Api.get(`/reports/properties/percentage-rent?${params}`);
            return { columns: [{ key: 'lease_no', label: 'العقد' }, { key: 'tenant_name', label: 'المستأجر' }, { key: 'period_start', label: 'الفترة' }, { key: 'amount', label: 'المبلغ', type: 'money' }, { key: 'status', label: 'الحالة' }], rows };
          },
        }),
      },
      {
        id: 'pm-note-reused', label: 'ملاحظة: كشف حساب المستأجر وأعمار الديون وملخص ضريبة المخرجات', render: () => renderGenericReport('rp-generic', {
          title: 'تقارير مُعاد استخدامها من شاشة العملاء', available: false,
          unavailableReason: 'كشف حساب المستأجر، وأعمار ديونه، وملخص ضريبة المخرجات، تقارير عامة موجودة أصلاً في "تقارير العملاء" (المستأجر عميل عادي بنوع "مستأجر") — لا تكرار لها هنا؛ افتحها من هناك.',
        }),
      },
    ],
  },
  {
    // طلب R — تقارير routes/reportsOwners.js الثمانية. requireDefault: كل تقرير بفترة هنا يشترط
    // نطاقاً محدَّداً (كشف المالك يحسب رصيداً افتتاحياً)، فيُملأ الشهر الحالي تلقائياً.
    id: 'property-management-agency-reports', label: 'تقارير إدارة أملاك للغير', bizTypes: ['property_management_agency'], children: [
      {
        id: 'pma-owner-statement', label: 'كشف حساب مالك', render: () => renderGenericReport('rp-generic', {
          title: 'كشف حساب مالك', description: 'كل حركات أمانة المالك خلال الفترة (تحصيل، أتعاب، عمولات، مصروفات، صرف) من الرصيد الافتتاحي إلى الختامي، والشيكات التي لم تُحصَّل بعد.',
          filters: [{ type: 'entityPicker', key: 'ownerId', label: 'المالك', fetchOptions: fetchOwnerOptions }, { type: 'period', requireDefault: true }],
          load: async (v) => {
            if (!v.ownerId) return { columns: [{ key: 'x', label: '' }], rows: [] };
            const params = new URLSearchParams(); if (v.periodId) params.set('periodId', v.periodId); else { if (v.from) params.set('from', v.from); if (v.to) params.set('to', v.to); }
            const d = await Api.get(`/reports/owners/owners/${v.ownerId}/statement?${params}`);
            // الافتتاحي والختامي والشيكات صفوف فعلية لا تذييل، لأن التصدير يشمل الصفوف فقط.
            const rows = [
              { entry_date: d.from, description: 'رصيد افتتاحي', running: d.openingBalance },
              ...d.movements,
              { entry_date: d.to, description: 'الرصيد الختامي', running: d.closingBalance },
              ...d.pendingCheques.map((c) => ({ entry_date: c.due_date, description: `للعلم (ليس حركة): شيك لم يُحصَّل بعد رقم ${c.cheque_number} — عقد ${c.lease_no || '—'} — ${money(c.amount)}` })),
            ];
            return {
              columns: [{ key: 'entry_date', label: 'التاريخ' }, { key: 'description', label: 'البيان' }, { key: 'debit', label: 'مدين (على المالك)', type: 'money' }, { key: 'credit', label: 'دائن (للمالك)', type: 'money' }, { key: 'running', label: 'الرصيد', type: 'money' }],
              rows, totals: { label: `محصَّل: ${money(d.totalCollected)} — أتعاب: ${money(d.totalFees)} — عمولات: ${money(d.totalCommissions)} — مصروفات: ${money(d.totalExpenses)} — مصروف له: ${money(d.totalPaidOut)}`, values: { running: d.closingBalance } },
            };
          },
        }),
      },
      {
        id: 'pma-owner-balances', label: 'أرصدة الملّاك (الأمانات)', render: () => renderGenericReport('rp-generic', {
          title: 'أرصدة الملّاك (الأمانات)', description: 'رصيد أمانة كل مالك حتى تاريخ معيّن — مجموعها يساوي رصيد حساب "أمانات الملّاك" (2310) في ميزان المراجعة. الرصيد السالب مبلغ على المالك.',
          filters: [{ type: 'date', key: 'asOf', label: 'حتى تاريخ' }],
          load: async (v) => {
            const rows = await Api.get(`/reports/owners/owners/balances${v.asOf ? '?asOf=' + v.asOf : ''}`);
            return { columns: [{ key: 'code', label: 'الرمز' }, { key: 'name', label: 'المالك' }, { key: 'balance', label: 'الرصيد', type: 'money' }], rows, totals: { label: 'الإجمالي', values: { balance: rows.reduce((s, r) => s + r.balance, 0) } } };
          },
        }),
      },
      {
        id: 'pma-fee-revenue', label: 'إيراد أتعاب الإدارة', render: () => renderGenericReport('rp-generic', {
          title: 'إيراد أتعاب الإدارة', description: 'أتعاب الشركة المحتسَبة خلال الفترة بحسب العقار والمالك (الصافي بلا ضريبة، والضريبة منفصلة).',
          filters: [{ type: 'period', requireDefault: true }],
          load: async (v) => {
            const params = new URLSearchParams(); if (v.periodId) params.set('periodId', v.periodId); else { if (v.from) params.set('from', v.from); if (v.to) params.set('to', v.to); }
            const rows = await Api.get(`/reports/owners/fee-revenue?${params}`);
            return {
              columns: [{ key: 'property_name', label: 'العقار' }, { key: 'owner_name', label: 'المالك' }, { key: 'collections_count', label: 'عدد التحصيلات' }, { key: 'fee_total', label: 'صافي الأتعاب', type: 'money' }, { key: 'vat_total', label: 'الضريبة', type: 'money' }],
              rows, totals: { label: 'الإجمالي', values: { fee_total: rows.reduce((s, r) => s + r.fee_total, 0), vat_total: rows.reduce((s, r) => s + r.vat_total, 0) } },
            };
          },
        }),
      },
      {
        id: 'pma-collections-by-owner', label: 'التحصيل والمتأخرات بحسب المالك', render: () => renderGenericReport('rp-generic', {
          title: 'التحصيل والمتأخرات بحسب المالك والعقار', description: 'المحصَّل خلال الفترة منسوباً لكل مالك بقدر حصته، والمتبقي حالياً على فواتير الإيجار المستحقة حتى نهاية الفترة (لا يشمل استحقاقات لم تُفوتَر بعد).',
          filters: [{ type: 'period', requireDefault: true }],
          load: async (v) => {
            const params = new URLSearchParams(); if (v.periodId) params.set('periodId', v.periodId); else { if (v.from) params.set('from', v.from); if (v.to) params.set('to', v.to); }
            const rows = await Api.get(`/reports/owners/collections-by-owner?${params}`);
            const sum = (k) => rows.reduce((s, r) => s + r[k], 0);
            return {
              columns: [{ key: 'owner_name', label: 'المالك' }, { key: 'property_name', label: 'العقار' }, { key: 'collected', label: 'المحصَّل (شامل الضريبة)', type: 'money' }, { key: 'owner_net', label: 'المقيَّد لأمانة المالك قبل الأتعاب', type: 'money' }, { key: 'outstanding', label: 'المتأخرات', type: 'money' }],
              rows, totals: { label: 'الإجمالي', values: { collected: sum('collected'), owner_net: sum('owner_net'), outstanding: sum('outstanding') } },
            };
          },
        }),
      },
      {
        id: 'pma-maintenance-open', label: 'الصيانة المفتوحة وتكلفتها', render: () => renderGenericReport('rp-generic', {
          title: 'الصيانة المفتوحة وتكلفتها', description: 'طلبات الصيانة غير المكتملة وما سُجِّل عليها من تكلفة حتى الآن (مصروفات نيابة عن المالك + تكلفة أمر العمل الفعلية).',
          filters: [],
          load: async () => {
            const rows = await Api.get('/reports/owners/maintenance-open');
            return {
              columns: [{ key: 'doc_no', label: 'الرقم' }, { key: 'property_name', label: 'العقار' }, { key: 'unit_code', label: 'الوحدة' }, { key: 'note', label: 'الوصف' }, { key: 'stage_label', label: 'المرحلة' }, { key: 'due_date', label: 'الاستحقاق' }, { key: 'total_cost', label: 'التكلفة', type: 'money' }],
              rows, totals: { label: 'الإجمالي', values: { total_cost: rows.reduce((s, r) => s + r.total_cost, 0) } },
            };
          },
        }),
      },
      {
        id: 'pma-cash-flow-summary', label: 'ملخص المحصَّل والمصروف والمحوَّل', render: () => renderGenericReport('rp-generic', {
          title: 'المحصَّل والمصروف والمحوَّل للملّاك', description: 'ملخص عام للفترة: ما حُصِّل من المستأجرين، وما صُرِف نيابة عن الملّاك، وما حُوِّل إليهم.',
          filters: [{ type: 'period', requireDefault: true }],
          load: async (v) => {
            const params = new URLSearchParams(); if (v.periodId) params.set('periodId', v.periodId); else { if (v.from) params.set('from', v.from); if (v.to) params.set('to', v.to); }
            const d = await Api.get(`/reports/owners/cash-flow-summary?${params}`);
            return {
              columns: [{ key: 'label', label: 'البند' }, { key: 'amount', label: 'المبلغ', type: 'money' }],
              rows: [{ label: 'المحصَّل من المستأجرين (شامل الضريبة)', amount: d.totalCollected }, { label: 'مصروفات نيابة عن الملّاك', amount: d.totalExpensed }, { label: 'المحوَّل للملّاك', amount: d.totalPaidOut }],
            };
          },
        }),
      },
      {
        id: 'pma-leads-conversion', label: 'العملاء المحتملون ومعدل التحويل', render: () => renderGenericReport('rp-generic', {
          title: 'العملاء المحتملون ومعدل التحويل', description: 'عدد العملاء المحتملين في كل مرحلة ونسبة من وصل منهم إلى عقد — الفترة اختيارية بحسب تاريخ التسجيل.',
          filters: [{ type: 'period' }],
          load: async (v) => {
            const params = new URLSearchParams(); if (v.periodId) params.set('periodId', v.periodId); else { if (v.from) params.set('from', v.from); if (v.to) params.set('to', v.to); }
            const d = await Api.get(`/reports/owners/leads-conversion?${params}`);
            const rows = d.byStatus.map((r) => ({ status: OC_LEAD_STATUS_LABELS[r.status] || r.status, n: r.n, pct: d.total > 0 ? (r.n / d.total) * 100 : 0 }));
            return {
              columns: [{ key: 'status', label: 'المرحلة' }, { key: 'n', label: 'العدد' }, { key: 'pct', label: 'النسبة', type: 'pct' }],
              rows, totals: { label: `الإجمالي — معدل التحويل إلى عقد: ${d.conversionRate}%`, values: { n: d.total } },
            };
          },
        }),
      },
      {
        id: 'pma-leasing-commissions', label: 'عمولات التأجير والتجديد', render: () => renderGenericReport('rp-generic', {
          title: 'عمولات التأجير والتجديد', description: 'عمولات الشركة عن توقيع عقود الإيجار وتجديدها خلال الفترة (صافية بلا ضريبة) — عمولات البيع غير مشمولة في هذه المرحلة.',
          filters: [{ type: 'period', requireDefault: true }],
          load: async (v) => {
            const params = new URLSearchParams(); if (v.periodId) params.set('periodId', v.periodId); else { if (v.from) params.set('from', v.from); if (v.to) params.set('to', v.to); }
            const rows = await Api.get(`/reports/owners/leasing-commissions?${params}`);
            return {
              columns: [{ key: 'entry_date', label: 'التاريخ' }, { key: 'description', label: 'البيان' }, { key: 'commission_amount', label: 'العمولة', type: 'money' }],
              rows, totals: { label: 'الإجمالي', values: { commission_amount: rows.reduce((s, r) => s + r.commission_amount, 0) } },
            };
          },
        }),
      },
    ],
  },
  { id: 'hotel-reports', label: 'تقارير الفندق والشقق', bizTypes: ['hotel'], children: HOTEL_REPORTS },
  {
    id: 'fuel-station', label: 'تقارير محطة الوقود', bizTypes: ['fuel_station'], children: [
      {
        id: 'fuel-sales-by-nozzle', label: 'المبيعات بحسب الطرمبة/المضخة/الخزان/الكاشير', render: () => renderGenericReport('rp-generic', {
          title: 'مبيعات الوقود بحسب الطرمبة', description: 'إجمالي اللترات والمبلغ المباع من كل طرمبة خلال الفترة، من فواتير نقطة البيع المرتبطة فعلياً بطرمبة.',
          filters: [{ type: 'period' }],
          load: async (v) => {
            const params = new URLSearchParams(); if (v.from) params.set('from', v.from); if (v.to) params.set('to', v.to);
            const rows = await Api.get(`/reports/fuel/sales-by-nozzle?${params}`);
            return {
              columns: [{ key: 'pump_code', label: 'المضخة' }, { key: 'nozzle_code', label: 'الطرمبة' }, { key: 'tank_name', label: 'الخزان' }, { key: 'cashier_name', label: 'الكاشير' }, { key: 'fuel_item_name', label: 'الوقود' }, { key: 'total_liters', label: 'اللترات' }, { key: 'total_amount', label: 'المبلغ', type: 'money' }, { key: 'invoice_count', label: 'عدد الفواتير' }],
              rows,
            };
          },
        }),
      },
      {
        id: 'fuel-metered-vs-invoiced', label: 'المقيس بالعدّاد مقابل المفوتَر', render: () => renderGenericReport('rp-generic', {
          title: 'مقارنة المبيعات المقيسة بالعدّاد مقابل المفوترة', description: 'لكل قراءة عدّاد مغلقة: اللترات المقيسة من فرق العدّاد مقابل ما فوتر فعلياً على نفس الطرمبة خلال فترة الشفت — يكشف فروقاً تشغيلية.',
          filters: [{ type: 'period' }],
          load: async (v) => {
            const params = new URLSearchParams(); if (v.from) params.set('from', v.from); if (v.to) params.set('to', v.to);
            const rows = await Api.get(`/reports/fuel/metered-vs-invoiced?${params}`);
            return {
              columns: [{ key: 'business_date', label: 'التاريخ' }, { key: 'pump_code', label: 'المضخة' }, { key: 'nozzle_code', label: 'الطرمبة' }, { key: 'metered_liters', label: 'مقيس بالعدّاد' }, { key: 'invoiced_liters', label: 'مفوتَر' }, { key: 'variance_liters', label: 'الفرق' }],
              rows,
            };
          },
        }),
      },
      {
        id: 'fuel-daily-gauge', label: 'تسويات المطابقة اليومية للخزانات', render: () => renderGenericReport('rp-generic', {
          title: 'تسويات المطابقة اليومية للخزانات', description: 'الفرق ونسبته وتجاوز نسبة التسامح المحدَّدة لكل خزان، لكل مطابقة يومية مسجَّلة خلال الفترة.',
          filters: [{ type: 'period' }],
          load: async (v) => {
            const params = new URLSearchParams(); if (v.from) params.set('from', v.from); if (v.to) params.set('to', v.to);
            const rows = await Api.get(`/reports/fuel/daily-gauge-reconciliation?${params}`);
            return {
              columns: [{ key: 'gauge_date', label: 'التاريخ' }, { key: 'tank_name', label: 'الخزان' }, { key: 'received_liters', label: 'المستلم' }, { key: 'metered_sales_liters', label: 'المباع بالعدّاد' }, { key: 'expected_closing_liters', label: 'المتوقع' }, { key: 'variance_liters', label: 'الفرق' }, { key: 'variance_percent', label: 'النسبة %' }, { key: 'exceeded_tolerance', label: 'تجاوز التسامح' }, { key: 'status', label: 'الحالة' }],
              rows,
            };
          },
        }),
      },
      {
        id: 'fuel-tanker-receipts', label: 'استلام الوايتات والفرق عن الفاتورة', render: () => renderGenericReport('rp-generic', {
          title: 'استلام الوايتات والفرق عن الفاتورة', description: 'الكمية المفوترة مقابل الكمية الفعلية المستلمة (محسوبة من جدول معايرة الخزان) لكل استلام وايت خلال الفترة.',
          filters: [{ type: 'period' }],
          load: async (v) => {
            const params = new URLSearchParams(); if (v.from) params.set('from', v.from); if (v.to) params.set('to', v.to);
            const rows = await Api.get(`/reports/fuel/tanker-receipts?${params}`);
            return {
              columns: [{ key: 'tank_name', label: 'الخزان' }, { key: 'supplier_name', label: 'المورّد' }, { key: 'invoice_number', label: 'رقم الفاتورة' }, { key: 'tanker_number', label: 'رقم الوايت' }, { key: 'driver_name', label: 'السائق' }, { key: 'invoiced_qty_liters', label: 'المفوترة' }, { key: 'actual_received_liters', label: 'الفعلية' }, { key: 'variance_liters', label: 'الفرق' }, { key: 'status', label: 'الحالة' }],
              rows,
            };
          },
        }),
      },
      {
        id: 'fuel-daily-summary', label: 'الملخص اليومي للمبيعات', render: () => renderGenericReport('rp-generic', {
          title: 'الملخص اليومي لمبيعات الوقود', description: 'إجمالي اللترات والمبلغ المباع يومياً لكل صنف وقود.',
          filters: [{ type: 'period' }],
          load: async (v) => {
            const params = new URLSearchParams(); if (v.from) params.set('from', v.from); if (v.to) params.set('to', v.to);
            const rows = await Api.get(`/reports/fuel/daily-summary?${params}`);
            return { columns: [{ key: 'sale_date', label: 'التاريخ' }, { key: 'fuel_item_name', label: 'الوقود' }, { key: 'total_liters', label: 'اللترات' }, { key: 'total_amount', label: 'المبلغ', type: 'money' }], rows };
          },
        }),
      },
      {
        id: 'fuel-margin-by-type', label: 'هامش الربح بحسب نوع الوقود', render: () => renderGenericReport('rp-generic', {
          title: 'هامش الربح بحسب نوع الوقود', description: 'السعر الحالي مقابل متوسط التكلفة المرجَّح الفعلي بكل خزان — لحظي، وليس عن فترة محدَّدة.',
          filters: [],
          load: async () => {
            const rows = await Api.get('/reports/fuel/margin-by-fuel-type');
            return { columns: [{ key: 'fuel_item_name', label: 'الوقود' }, { key: 'tank_name', label: 'الخزان' }, { key: 'price', label: 'السعر', type: 'money' }, { key: 'avg_cost', label: 'متوسط التكلفة', type: 'money' }, { key: 'margin_per_liter', label: 'الهامش/لتر' }, { key: 'margin_percent', label: 'الهامش %', type: 'pct' }, { key: 'current_liters', label: 'الرصيد الحالي (لتر)' }], rows };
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
  if (leaf.roles && !leaf.roles.includes(currentUser?.role)) return false;
  if (companyCache?.business_type === 'custom') return true;
  if (leaf.bizTypes && !leaf.bizTypes.includes(companyCache?.business_type)) return false;
  return true;
}
function reportCategoryVisibleChildren(cat) {
  if (companyCache?.business_type !== 'custom' && cat.bizTypes && !cat.bizTypes.includes(companyCache?.business_type)) return [];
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
