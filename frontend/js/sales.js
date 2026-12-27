// الدورة المستندية الكاملة للعملاء — عرض سعر ← أمر بيع ← فاتورة مبيعات ← مردود مبيعات ← سند
// قبض. "فاتورة المبيعات" و"مردود المبيعات" ليستا جدولين جديدين: هما نفس pos_invoices الحالية
// (routes/pos.js) التي تطبّق بالفعل رمز ZATCA (QR) والترقيم وقيد تكلفة البضاعة المباعة — انظر
// routes/salesInvoices.js/salesReturns.js. يعيد هذا الملف استخدام مساعدات js/purchasing.js
// العامة (pcItemOptionsHtml، pcRenderLineEditor، pcAttachmentsHtml...) بدل تكرارها.

async function scLoadCustomers() { return Api.get('/customers'); }
function scCustomerOptionsHtml(customers, selectedId) {
  return '<option value="">اختر عميلاً...</option>' + customers.map((c) => `<option value="${c.id}" ${c.id === selectedId ? 'selected' : ''}>${escapeHtml(c.name)}${c.code ? ' (' + escapeHtml(c.code) + ')' : ''}</option>`).join('');
}

// ============================================================================================
// 1) عروض أسعار العملاء
// ============================================================================================
let sqLines = [];
async function renderSalesQuotesPanel() {
  const panel = document.getElementById('sp-cust-quotes');
  const customers = await scLoadCustomers();
  panel.innerHTML = `
    <div class="panel-header"><h2>عروض أسعار العملاء</h2></div>
    <div class="form-card">
      <div class="field-row">
        <div class="field"><label>الحالة</label><select id="sqStatusFilter"><option value="">الكل</option><option value="draft">مسودة</option><option value="sent">مُرسل</option><option value="accepted">مقبول</option><option value="rejected">مرفوض</option><option value="converted">مُحوَّل</option><option value="cancelled">ملغى</option></select></div>
        <div class="field"><label>العميل</label><select id="sqCustomerFilter">${scCustomerOptionsHtml(customers).replace('اختر عميلاً...', 'الكل')}</select></div>
        <button class="btn" id="sqApplyFilterBtn" style="align-self:flex-end;">تطبيق</button>
        <button class="btn btn-blue" id="sqNewBtn" style="align-self:flex-end; margin-right:auto;">+ عرض سعر جديد</button>
      </div>
      <div id="sqListMsg" class="msg" style="display:none;"></div>
      <table><thead><tr><th>الرقم</th><th>التاريخ</th><th>العميل</th><th>الإجمالي</th><th>الحالة</th><th></th></tr></thead><tbody id="sqTableBody"></tbody><tfoot id="sqTableFoot"></tfoot></table>
    </div>
    <div id="sqFormCard" class="form-card" style="display:none;"></div>`;
  document.getElementById('sqApplyFilterBtn').onclick = loadSqList;
  document.getElementById('sqCustomerFilter').onchange = loadSqList;
  document.getElementById('sqNewBtn').onclick = () => openSqForm(null);
  await loadSqList();
}
async function loadSqList() {
  const params = new URLSearchParams();
  const status = document.getElementById('sqStatusFilter').value; if (status) params.set('status', status);
  const customerId = document.getElementById('sqCustomerFilter').value; if (customerId) params.set('customerId', customerId);
  try {
    const rows = await Api.get('/sales-quotes' + (params.toString() ? '?' + params : ''));
    document.getElementById('sqTableBody').innerHTML = rows.map((r) => `
      <tr><td>${escapeHtml(r.number)}</td><td>${r.quote_date}</td><td>${escapeHtml(r.customer_name)}</td><td>${money(r.total)}</td><td>${pcBadge(r.status)}</td>
      <td><button class="btn" onclick="openSqForm('${r.id}')">فتح</button></td></tr>`).join('') || '<tr><td colspan="6" style="text-align:center; color:var(--muted);">لا توجد عروض</td></tr>';
    document.getElementById('sqTableFoot').innerHTML = rows.length ? `<tr><td colspan="3"><strong>الإجمالي</strong></td><td class="mono"><strong>${money(rows.reduce((s, r) => s + r.total, 0))}</strong></td><td colspan="2"></td></tr>` : '';
  } catch (err) { pcMsg(document.getElementById('sqListMsg'), false, err.message); }
}
async function openSqForm(id) {
  const card = document.getElementById('sqFormCard');
  card.style.display = 'block';
  const [items, warehouses, customers] = await Promise.all([pcLoadItems(), pcLoadWarehouses(), scLoadCustomers()]);
  if (!id) {
    sqLines = [{ itemId: '', qty: 1, unitPrice: 0, discountPercent: 0, taxStatus: 'subject' }];
    card.innerHTML = `
      <h3>عرض سعر جديد</h3>
      <div class="field-row">
        <div class="field"><label>العميل</label><select id="sqCustomer">${scCustomerOptionsHtml(customers)}</select></div>
        <div class="field"><label>تاريخ العرض</label><input type="date" id="sqDate" value="${todayISO()}"></div>
        <div class="field"><label>ساري حتى</label><input type="date" id="sqValidUntil"></div>
        <div class="field"><label>المستودع</label><select id="sqWarehouse">${pcWarehouseOptionsHtml(warehouses)}</select></div>
        <div class="field"><label>خصم على العرض %</label><input type="number" step="0.01" id="sqDiscount" value="0"></div>
      </div>
      <table><thead><tr><th>الصنف</th><th>الكمية</th><th>سعر الوحدة</th><th>خصم %</th><th>الضريبة</th><th></th></tr></thead><tbody id="sqLinesBody"></tbody></table>
      <button type="button" class="btn" id="sqAddLineBtn">+ إضافة صنف</button>
      <div style="margin-top:12px; display:flex; gap:8px;"><button class="btn btn-blue" id="sqSaveBtn">حفظ</button><button class="btn" id="sqCancelFormBtn">إغلاق</button></div>
      <div id="sqFormMsg" class="msg" style="display:none; margin-top:8px;"></div>`;
    const opts = { withPrice: true, withDiscount: true, withTax: true };
    pcRenderLineEditor('sqLinesBody', sqLines, items, opts);
    document.getElementById('sqAddLineBtn').onclick = () => { sqLines.push({ itemId: '', qty: 1, unitPrice: 0, discountPercent: 0, taxStatus: 'subject' }); pcRenderLineEditor('sqLinesBody', sqLines, items, opts); };
    document.getElementById('sqSaveBtn').onclick = async () => {
      const msg = document.getElementById('sqFormMsg');
      const validLines = sqLines.filter((l) => l.itemId && Number(l.qty) > 0);
      if (!document.getElementById('sqCustomer').value) { pcMsg(msg, false, 'اختر العميل'); return; }
      if (validLines.length === 0) { pcMsg(msg, false, 'أضف صنفاً واحداً على الأقل'); return; }
      try {
        const created = await Api.post('/sales-quotes', {
          customerEntityId: document.getElementById('sqCustomer').value, quoteDate: document.getElementById('sqDate').value,
          validUntil: document.getElementById('sqValidUntil').value || undefined, warehouseId: document.getElementById('sqWarehouse').value || undefined,
          discountPercent: Number(document.getElementById('sqDiscount').value) || 0, lines: validLines,
        });
        await loadSqList(); openSqForm(created.id);
      } catch (err) { pcMsg(msg, false, err.message); }
    };
    document.getElementById('sqCancelFormBtn').onclick = () => { card.style.display = 'none'; };
    return;
  }
  const detail = await Api.get(`/sales-quotes/${id}`);
  card.innerHTML = `
    <h3>عرض سعر ${escapeHtml(detail.number)} — ${pcBadge(detail.status)}</h3>
    <div class="printable-report">
      <p>العميل: ${escapeHtml(detail.customer_name)} — التاريخ: ${detail.quote_date}${detail.valid_until ? ' — ساري حتى: ' + detail.valid_until : ''}</p>
      <table><thead><tr><th>الصنف</th><th>الكمية</th><th>سعر الوحدة</th><th>الضريبة</th><th>الإجمالي</th></tr></thead><tbody>
        ${detail.lines.map((l) => `<tr><td>${escapeHtml(l.item_name)}</td><td>${l.qty}</td><td>${money(l.unit_price)}</td><td>${money(l.line_tax)}</td><td>${money(l.line_total)}</td></tr>`).join('')}
      </tbody></table>
      <p>قبل الضريبة: ${money(detail.subtotal)} — الضريبة: ${money(detail.tax_total)} — <strong>الإجمالي: ${money(detail.total)}</strong></p>
    </div>
    <div style="display:flex; gap:8px; margin:10px 0; flex-wrap:wrap;">
      ${detail.status === 'draft' ? `<button class="btn" id="sqSendBtn">إرسال</button>` : ''}
      ${detail.status === 'sent' ? `<button class="btn" id="sqAcceptBtn">قبول</button><button class="btn" id="sqRejectBtn" style="color:#B3261E;">رفض</button>` : ''}
      ${detail.status === 'accepted' ? `<button class="btn btn-blue" id="sqConvertBtn">تحويل إلى أمر بيع</button>` : ''}
      ${!['converted', 'cancelled'].includes(detail.status) ? `<button class="btn" id="sqCancelDocBtn" style="color:#B3261E;">إلغاء العرض</button>` : ''}
      <button class="btn" id="sqPrintBtn">🖨 طباعة</button>
      <button class="btn" id="sqCloseFormBtn" style="margin-right:auto;">إغلاق</button>
    </div>
    <h4>المرفقات</h4>
    ${pcAttachmentsHtml('sqAtt')}`;
  document.getElementById('sqCloseFormBtn').onclick = () => { card.style.display = 'none'; loadSqList(); };
  document.getElementById('sqPrintBtn').onclick = () => pcPrintSection('#sqFormCard .printable-report');
  if (document.getElementById('sqSendBtn')) document.getElementById('sqSendBtn').onclick = async () => { await Api.post(`/sales-quotes/${id}/send`); openSqForm(id); };
  if (document.getElementById('sqAcceptBtn')) document.getElementById('sqAcceptBtn').onclick = async () => { await Api.post(`/sales-quotes/${id}/accept`); openSqForm(id); };
  if (document.getElementById('sqRejectBtn')) document.getElementById('sqRejectBtn').onclick = async () => { if (confirm('رفض هذا العرض؟')) { await Api.post(`/sales-quotes/${id}/reject`); openSqForm(id); } };
  if (document.getElementById('sqConvertBtn')) document.getElementById('sqConvertBtn').onclick = async () => {
    try { const order = await Api.post(`/sales-quotes/${id}/convert-to-order`, {}); alert(`تم إنشاء أمر البيع ${order.number}`); openSqForm(id); }
    catch (err) { alert(err.message); }
  };
  if (document.getElementById('sqCancelDocBtn')) document.getElementById('sqCancelDocBtn').onclick = async () => { if (confirm('إلغاء هذا العرض؟')) { await Api.post(`/sales-quotes/${id}/cancel`); openSqForm(id); } };
  pcRenderAttachmentsList('sqAtt', '/sales-quotes', id, detail.attachments, () => openSqForm(id));
}

// ============================================================================================
// 2) أوامر البيع
// ============================================================================================
let soLines = [];
async function renderSalesOrdersPanel() {
  const panel = document.getElementById('sp-cust-orders');
  const customers = await scLoadCustomers();
  panel.innerHTML = `
    <div class="panel-header"><h2>أوامر البيع</h2></div>
    <div class="form-card">
      <div class="field-row">
        <div class="field"><label>الحالة</label><select id="soStatusFilter"><option value="">الكل</option><option value="draft">مسودة</option><option value="approved">معتمد</option><option value="partially_invoiced">مفوتر جزئياً</option><option value="invoiced">مفوتر بالكامل</option><option value="cancelled">ملغى</option></select></div>
        <div class="field"><label>العميل</label><select id="soCustomerFilter">${scCustomerOptionsHtml(customers).replace('اختر عميلاً...', 'الكل')}</select></div>
        <button class="btn" id="soApplyFilterBtn" style="align-self:flex-end;">تطبيق</button>
        <button class="btn btn-blue" id="soNewBtn" style="align-self:flex-end; margin-right:auto;">+ أمر بيع جديد</button>
      </div>
      <div id="soListMsg" class="msg" style="display:none;"></div>
      <table><thead><tr><th>الرقم</th><th>التاريخ</th><th>العميل</th><th>الإجمالي</th><th>الحالة</th><th></th></tr></thead><tbody id="soTableBody"></tbody><tfoot id="soTableFoot"></tfoot></table>
    </div>
    <div id="soFormCard" class="form-card" style="display:none;"></div>`;
  document.getElementById('soApplyFilterBtn').onclick = loadSoList;
  document.getElementById('soCustomerFilter').onchange = loadSoList;
  document.getElementById('soNewBtn').onclick = () => openSoForm(null);
  await loadSoList();
}
async function loadSoList() {
  const params = new URLSearchParams();
  const status = document.getElementById('soStatusFilter').value; if (status) params.set('status', status);
  const customerId = document.getElementById('soCustomerFilter').value; if (customerId) params.set('customerId', customerId);
  try {
    const rows = await Api.get('/sales-orders' + (params.toString() ? '?' + params : ''));
    document.getElementById('soTableBody').innerHTML = rows.map((r) => `
      <tr><td>${escapeHtml(r.number)}</td><td>${r.order_date}</td><td>${escapeHtml(r.customer_name)}</td><td>${money(r.total)}</td><td>${pcBadge(r.status)}</td>
      <td><button class="btn" onclick="openSoForm('${r.id}')">فتح</button></td></tr>`).join('') || '<tr><td colspan="6" style="text-align:center; color:var(--muted);">لا توجد أوامر</td></tr>';
    document.getElementById('soTableFoot').innerHTML = rows.length ? `<tr><td colspan="3"><strong>الإجمالي</strong></td><td class="mono"><strong>${money(rows.reduce((s, r) => s + r.total, 0))}</strong></td><td colspan="2"></td></tr>` : '';
  } catch (err) { pcMsg(document.getElementById('soListMsg'), false, err.message); }
}
async function openSoForm(id) {
  const card = document.getElementById('soFormCard');
  card.style.display = 'block';
  const [items, warehouses, customers] = await Promise.all([pcLoadItems(), pcLoadWarehouses(), scLoadCustomers()]);
  if (!id) {
    soLines = [{ itemId: '', qty: 1, unitPrice: 0, discountPercent: 0, taxStatus: 'subject' }];
    card.innerHTML = `
      <h3>أمر بيع جديد</h3>
      <div class="field-row">
        <div class="field"><label>العميل</label><select id="soCustomer">${scCustomerOptionsHtml(customers)}</select></div>
        <div class="field"><label>تاريخ الأمر</label><input type="date" id="soDate" value="${todayISO()}"></div>
        <div class="field"><label>موعد التسليم المتوقع</label><input type="date" id="soExpected"></div>
        <div class="field"><label>المستودع</label><select id="soWarehouse">${pcWarehouseOptionsHtml(warehouses)}</select></div>
        <div class="field" style="flex:0 0 auto; align-self:flex-end;"><label><input type="checkbox" id="soReserveStock"> حجز مخزون (معلوماتي فقط — لا يحجز الكمية فعلياً)</label></div>
      </div>
      <table><thead><tr><th>الصنف</th><th>الكمية</th><th>سعر الوحدة</th><th>خصم %</th><th>الضريبة</th><th></th></tr></thead><tbody id="soLinesBody"></tbody></table>
      <button type="button" class="btn" id="soAddLineBtn">+ إضافة صنف</button>
      <div style="margin-top:12px; display:flex; gap:8px;"><button class="btn btn-blue" id="soSaveBtn">حفظ</button><button class="btn" id="soCancelFormBtn">إغلاق</button></div>
      <div id="soFormMsg" class="msg" style="display:none; margin-top:8px;"></div>`;
    const opts = { withPrice: true, withDiscount: true, withTax: true };
    pcRenderLineEditor('soLinesBody', soLines, items, opts);
    document.getElementById('soAddLineBtn').onclick = () => { soLines.push({ itemId: '', qty: 1, unitPrice: 0, discountPercent: 0, taxStatus: 'subject' }); pcRenderLineEditor('soLinesBody', soLines, items, opts); };
    document.getElementById('soSaveBtn').onclick = async () => {
      const msg = document.getElementById('soFormMsg');
      const validLines = soLines.filter((l) => l.itemId && Number(l.qty) > 0);
      if (!document.getElementById('soCustomer').value) { pcMsg(msg, false, 'اختر العميل'); return; }
      if (validLines.length === 0) { pcMsg(msg, false, 'أضف صنفاً واحداً على الأقل'); return; }
      try {
        const created = await Api.post('/sales-orders', {
          customerEntityId: document.getElementById('soCustomer').value, orderDate: document.getElementById('soDate').value,
          expectedDeliveryDate: document.getElementById('soExpected').value || undefined, warehouseId: document.getElementById('soWarehouse').value || undefined,
          reserveStock: document.getElementById('soReserveStock').checked, lines: validLines,
        });
        await loadSoList(); openSoForm(created.id);
      } catch (err) { pcMsg(msg, false, err.message); }
    };
    document.getElementById('soCancelFormBtn').onclick = () => { card.style.display = 'none'; };
    return;
  }
  const detail = await Api.get(`/sales-orders/${id}`);
  card.innerHTML = `
    <h3>أمر بيع ${escapeHtml(detail.number)} — ${pcBadge(detail.status)}</h3>
    <div class="printable-report">
      <p>العميل: ${escapeHtml(detail.customer_name)} — التاريخ: ${detail.order_date}${detail.expected_delivery_date ? ' — موعد التسليم: ' + detail.expected_delivery_date : ''}${detail.reserve_stock ? ' — مطلوب حجز مخزون' : ''}</p>
      <table><thead><tr><th>الصنف</th><th>الكمية</th><th>المفوتر</th><th>المتبقي</th><th>سعر الوحدة</th><th>الإجمالي</th></tr></thead><tbody>
        ${detail.lines.map((l) => `<tr><td>${escapeHtml(l.item_name)}</td><td>${l.qty}</td><td>${l.invoiced_qty}</td><td>${l.remaining_qty}</td><td>${money(l.unit_price)}</td><td>${money(l.line_total)}</td></tr>`).join('')}
      </tbody></table>
      <p><strong>الإجمالي: ${money(detail.lines.reduce((s, l) => s + l.line_total, 0))}</strong></p>
    </div>
    <div style="display:flex; gap:8px; margin:10px 0; flex-wrap:wrap;">
      ${detail.status === 'draft' && currentUser?.role === 'admin' ? `<button class="btn" id="soApproveBtn">اعتماد</button>` : ''}
      ${['draft', 'approved'].includes(detail.status) ? `<button class="btn" id="soCancelDocBtn" style="color:#B3261E;">إلغاء الأمر</button>` : ''}
      ${['approved', 'partially_invoiced'].includes(detail.status) ? `<button class="btn btn-blue" id="soInvoiceBtn">إنشاء فاتورة مبيعات</button>` : ''}
      ${['approved', 'partially_invoiced'].includes(detail.status) ? `<button class="btn" id="soCreateWoBtn">إنشاء أوامر عمل للبنود التي تحتاج إنتاجاً</button>` : ''}
      <button class="btn" id="soPrintBtn">🖨 طباعة</button>
      <button class="btn" id="soCloseFormBtn" style="margin-right:auto;">إغلاق</button>
    </div>
    <div id="soInvoiceWrap"></div>
    <div id="soDepositsWrap"></div>
    <h4>المرفقات</h4>
    ${pcAttachmentsHtml('soAtt')}`;
  document.getElementById('soCloseFormBtn').onclick = () => { card.style.display = 'none'; loadSoList(); };
  document.getElementById('soPrintBtn').onclick = () => pcPrintSection('#soFormCard .printable-report');
  if (document.getElementById('soApproveBtn')) document.getElementById('soApproveBtn').onclick = async () => { await Api.post(`/sales-orders/${id}/approve`); openSoForm(id); };
  if (document.getElementById('soCancelDocBtn')) document.getElementById('soCancelDocBtn').onclick = async () => { if (confirm('إلغاء هذا الأمر؟')) { try { await Api.post(`/sales-orders/${id}/cancel`); openSoForm(id); } catch (err) { alert(err.message); } } };
  if (document.getElementById('soInvoiceBtn')) document.getElementById('soInvoiceBtn').onclick = () => openInvoiceFromOrderForm(id);
  if (document.getElementById('soCreateWoBtn')) document.getElementById('soCreateWoBtn').onclick = async () => {
    try {
      const created = await Api.post(`/sales-orders/${id}/create-work-orders`, {});
      alert(`تم إنشاء ${created.length} أمر عمل — تجدها في: أوامر العمل > أوامر العمل`);
    } catch (err) { alert(err.message); }
  };
  renderDepositsForRef(document.getElementById('soDepositsWrap'), 'sales_order', id, detail.customer_entity_id);
  pcRenderAttachmentsList('soAtt', '/sales-orders', id, detail.attachments, () => openSoForm(id));
}
async function openInvoiceFromOrderForm(orderId) {
  const wrap = document.getElementById('soInvoiceWrap');
  const cashiers = await Api.get('/sales-invoices/cashiers');
  wrap.innerHTML = `
    <div class="form-card" style="margin-top:10px;">
      <h4>إنشاء فاتورة مبيعات من هذا الأمر</h4>
      <div class="field-row">
        <div class="field"><label>الصندوق/الكاشير المسؤول محاسبياً</label><select id="soInvCashier">${cashiers.map((c) => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join('')}</select></div>
        <div class="field"><label>طريقة الدفع</label><select id="soInvPayMethod"><option value="credit_customer">آجل على العميل</option><option value="cash">نقدي</option></select></div>
        <div class="field" style="flex:0 0 auto; align-self:flex-end;"><label><input type="checkbox" id="soInvFullTax"> فاتورة ضريبية متكاملة (تتطلب رقم ضريبي وعنوان وطني للعميل)</label></div>
      </div>
      <button class="btn btn-blue" id="soInvSubmitBtn">إنشاء الفاتورة</button>
      <div id="soInvMsg" class="msg" style="display:none; margin-top:8px;"></div>
    </div>`;
  document.getElementById('soInvSubmitBtn').onclick = async () => {
    const msg = document.getElementById('soInvMsg');
    try {
      const inv = await Api.post(`/sales-invoices/from-order/${orderId}`, {
        cashierId: document.getElementById('soInvCashier').value, payMethod: document.getElementById('soInvPayMethod').value,
        payMethodLabel: document.getElementById('soInvPayMethod').value === 'cash' ? 'نقدي' : 'آجل', isFullTaxInvoice: document.getElementById('soInvFullTax').checked,
      });
      pcMsg(msg, true, `تم إنشاء الفاتورة ${inv.number}`);
      setTimeout(() => openSoForm(orderId), 600);
    } catch (err) { pcMsg(msg, false, err.message); }
  };
}

// ============================================================================================
// 3) فواتير المبيعات (قراءة/إنشاء مردود — الإنشاء المباشر يتم من أمر البيع أعلاه أو من نقاط البيع)
// ============================================================================================
async function renderSalesInvoicesPanel() {
  const panel = document.getElementById('sp-cust-invoices');
  const customers = await scLoadCustomers();
  panel.innerHTML = `
    <div class="panel-header"><h2>فواتير المبيعات</h2></div>
    <p style="color:var(--muted); font-size:12.5px; margin-top:-6px;">فواتير البيع الصادرة من أوامر البيع، إضافة إلى فواتير الكاشير العادية (تدخل جميعها هنا وفي نفس التقارير).</p>
    <div class="form-card">
      <div class="field-row">
        <div class="field"><label>العميل</label><select id="siCustomerFilter">${scCustomerOptionsHtml(customers).replace('اختر عميلاً...', 'الكل')}</select></div>
        <div class="field"><label>من</label><input type="date" id="siFromFilter"></div>
        <div class="field"><label>إلى</label><input type="date" id="siToFilter"></div>
        <button class="btn" id="siApplyFilterBtn" style="align-self:flex-end;">تطبيق</button>
      </div>
      <div id="siListMsg" class="msg" style="display:none;"></div>
      <table><thead><tr><th>الرقم</th><th>التاريخ</th><th>الاستحقاق</th><th>العميل</th><th>الإجمالي</th><th>أمر البيع المصدر</th><th></th></tr></thead><tbody id="siTableBody"></tbody><tfoot id="siTableFoot"></tfoot></table>
    </div>
    <div id="siFormCard" class="form-card" style="display:none;"></div>`;
  document.getElementById('siApplyFilterBtn').onclick = loadSiList;
  document.getElementById('siCustomerFilter').onchange = loadSiList;
  await loadSiList();
}
async function loadSiList() {
  const params = new URLSearchParams();
  const customerId = document.getElementById('siCustomerFilter').value; if (customerId) params.set('customerId', customerId);
  const from = document.getElementById('siFromFilter').value; if (from) params.set('from', from);
  const to = document.getElementById('siToFilter').value; if (to) params.set('to', to);
  try {
    const rows = await Api.get('/sales-invoices' + (params.toString() ? '?' + params : ''));
    document.getElementById('siTableBody').innerHTML = rows.map((r) => `
      <tr><td>${escapeHtml(r.number)}</td><td>${r.business_date}</td><td>${pcDash(r.due_date)}</td><td>${pcDash(r.customer_entity_name)}</td><td>${money(r.total)}</td><td>${pcDash(r.source_order_number)}</td>
      <td><button class="btn" onclick="openSiDetail('${r.id}')">فتح</button></td></tr>`).join('') || '<tr><td colspan="7" style="text-align:center; color:var(--muted);">لا توجد فواتير</td></tr>';
    document.getElementById('siTableFoot').innerHTML = rows.length ? `<tr><td colspan="4"><strong>الإجمالي</strong></td><td class="mono"><strong>${money(rows.reduce((s, r) => s + Number(r.total), 0))}</strong></td><td colspan="2"></td></tr>` : '';
  } catch (err) { pcMsg(document.getElementById('siListMsg'), false, err.message); }
}
async function openSiDetail(id) {
  const card = document.getElementById('siFormCard');
  card.style.display = 'block';
  const detail = await Api.get(`/sales-invoices/${id}`);
  card.innerHTML = `
    <h3>فاتورة مبيعات ${escapeHtml(detail.number)}</h3>
    <div class="printable-report">
      <p>العميل: ${pcDash(detail.customer_entity_name)} — التاريخ: ${detail.business_date}${detail.due_date ? ' — الاستحقاق: ' + detail.due_date : ''}</p>
      <table><thead><tr><th>الصنف</th><th>الكمية</th><th>سعر الوحدة</th><th>الإجمالي</th></tr></thead><tbody>
        ${detail.lines.map((l) => `<tr><td>${escapeHtml(l.name)}</td><td>${l.qty}</td><td>${money(l.unit_price)}</td><td>${money(l.qty * l.unit_price)}</td></tr>`).join('')}
      </tbody></table>
      <p>قبل الضريبة: ${money(detail.subtotal)} — الضريبة: ${money(detail.vat)} — <strong>الإجمالي: ${money(detail.total)}</strong> — المتبقي: ${money(detail.remaining)}</p>
      ${detail.qr_base64 ? `<p style="font-size:11px; color:var(--muted);">رمز ZATCA (QR) مُصدَر مع الفاتورة.</p>` : ''}
    </div>
    <div style="display:flex; gap:8px; margin:10px 0;">
      <button class="btn btn-blue" id="siReturnBtn">إنشاء مردود مبيعات</button>
      <button class="btn" id="siPrintBtn">🖨 طباعة</button>
      <button class="btn" id="siCloseFormBtn" style="margin-right:auto;">إغلاق</button>
    </div>`;
  document.getElementById('siCloseFormBtn').onclick = () => { card.style.display = 'none'; loadSiList(); };
  document.getElementById('siPrintBtn').onclick = () => pcPrintSection('#siFormCard .printable-report');
  document.getElementById('siReturnBtn').onclick = async () => { await openSalesReturnFormFromInvoice(id); };
}

// ============================================================================================
// 4) مردودات المبيعات
// ============================================================================================
let srLines = [];
async function renderSalesReturnsPanel() {
  const panel = document.getElementById('sp-cust-returns');
  panel.innerHTML = `
    <div class="panel-header"><h2>مردودات المبيعات</h2></div>
    <div class="form-card">
      <div class="field-row">
        <div class="field"><label>من</label><input type="date" id="srFromFilter"></div>
        <div class="field"><label>إلى</label><input type="date" id="srToFilter"></div>
        <button class="btn" id="srApplyFilterBtn" style="align-self:flex-end;">تطبيق</button>
      </div>
      <div id="srListMsg" class="msg" style="display:none;"></div>
      <table><thead><tr><th>الرقم</th><th>التاريخ</th><th>العميل</th><th>الفاتورة المرجعية</th><th>الإجمالي</th><th></th></tr></thead><tbody id="srTableBody"></tbody><tfoot id="srTableFoot"></tfoot></table>
    </div>
    <div id="srFormCard" class="form-card" style="display:none;"></div>`;
  document.getElementById('srApplyFilterBtn').onclick = loadSrList;
  await loadSrList();
}
async function loadSrList() {
  const params = new URLSearchParams();
  const from = document.getElementById('srFromFilter').value; if (from) params.set('from', from);
  const to = document.getElementById('srToFilter').value; if (to) params.set('to', to);
  try {
    const rows = await Api.get('/sales-returns' + (params.toString() ? '?' + params : ''));
    document.getElementById('srTableBody').innerHTML = rows.map((r) => `
      <tr><td>${escapeHtml(r.number)}</td><td>${r.business_date}</td><td>${pcDash(r.customer_entity_name)}</td><td>${escapeHtml(r.original_invoice_number)}</td><td>${money(r.total)}</td>
      <td><button class="btn" onclick="openSrDetail('${r.id}')">فتح</button></td></tr>`).join('') || '<tr><td colspan="6" style="text-align:center; color:var(--muted);">لا توجد مردودات</td></tr>';
    document.getElementById('srTableFoot').innerHTML = rows.length ? `<tr><td colspan="4"><strong>الإجمالي</strong></td><td class="mono"><strong>${money(rows.reduce((s, r) => s + Number(r.total), 0))}</strong></td><td></td></tr>` : '';
  } catch (err) { pcMsg(document.getElementById('srListMsg'), false, err.message); }
}
async function openSalesReturnFormFromInvoice(invoiceId) {
  await openSettingsNode('cust-returns');
  const card = document.getElementById('srFormCard');
  card.style.display = 'block';
  const data = await Api.get(`/sales-returns/returnable/${invoiceId}`);
  srLines = data.lines.filter((l) => l.remainingQty > 0).map((l) => ({ itemId: l.itemId, qty: l.remainingQty, name: l.name, maxQty: l.remainingQty }));
  card.innerHTML = `
    <h3>مردود مبيعات جديد من فاتورة ${escapeHtml(data.invoice.number)}</h3>
    <div class="field"><label>السبب</label><input id="srReason"></div>
    <table><thead><tr><th>الصنف</th><th>الكمية (الحد الأقصى القابل للإرجاع)</th></tr></thead>
      <tbody>${srLines.map((l, i) => `<tr><td>${escapeHtml(l.name)}</td><td><input type="number" step="0.001" min="0" max="${l.maxQty}" value="${l.qty}" data-sr-qty="${i}" style="width:90px;"></td></tr>`).join('')}</tbody></table>
    <div style="margin-top:12px; display:flex; gap:8px;"><button class="btn btn-blue" id="srSaveBtn">تسجيل المردود</button><button class="btn" id="srCancelFormBtn">إغلاق</button></div>
    <div id="srFormMsg" class="msg" style="display:none; margin-top:8px;"></div>`;
  card.querySelectorAll('[data-sr-qty]').forEach((inp) => { inp.oninput = () => { srLines[Number(inp.dataset.srQty)].qty = Number(inp.value); }; });
  document.getElementById('srCancelFormBtn').onclick = () => { card.style.display = 'none'; };
  document.getElementById('srSaveBtn').onclick = async () => {
    const msg = document.getElementById('srFormMsg');
    const validLines = srLines.filter((l) => Number(l.qty) > 0).map((l) => ({ itemId: l.itemId, qty: l.qty }));
    if (validLines.length === 0) { pcMsg(msg, false, 'أدخل كمية صالحة لصنف واحد على الأقل'); return; }
    try {
      const ret = await Api.post(`/sales-returns/from-invoice/${invoiceId}`, { lines: validLines, reason: document.getElementById('srReason').value || undefined });
      pcMsg(msg, true, `تم إنشاء المردود ${ret.number}`);
      setTimeout(() => { card.style.display = 'none'; loadSrList(); }, 600);
    } catch (err) { pcMsg(msg, false, err.message); }
  };
}
async function openSrDetail(id) {
  const card = document.getElementById('srFormCard');
  card.style.display = 'block';
  const detail = await Api.get(`/sales-returns/${id}`);
  card.innerHTML = `
    <h3>مردود مبيعات ${escapeHtml(detail.number)}</h3>
    <div class="printable-report">
      <p>العميل: ${pcDash(detail.customer_entity_name)} — التاريخ: ${detail.business_date} — الفاتورة المرجعية: ${escapeHtml(detail.original_invoice_number)}${detail.return_reason ? ' — السبب: ' + escapeHtml(detail.return_reason) : ''}</p>
      <table><thead><tr><th>الصنف</th><th>الكمية</th><th>الإجمالي</th></tr></thead><tbody>
        ${detail.lines.map((l) => `<tr><td>${escapeHtml(l.name)}</td><td>${l.qty}</td><td>${money(l.qty * l.unit_price)}</td></tr>`).join('')}
      </tbody></table>
      <p><strong>الإجمالي: ${money(detail.total)}</strong></p>
    </div>
    <div style="display:flex; gap:8px; margin:10px 0;"><button class="btn" id="srPrintBtn">🖨 طباعة</button><button class="btn" id="srCloseFormBtn" style="margin-right:auto;">إغلاق</button></div>`;
  document.getElementById('srCloseFormBtn').onclick = () => { card.style.display = 'none'; loadSrList(); };
  document.getElementById('srPrintBtn').onclick = () => pcPrintSection('#srFormCard .printable-report');
}

// ============================================================================================
// 5) سندات قبض العملاء
// ============================================================================================
let crSelectedInvoices = {};
async function renderCustomerReceiptsPanel() {
  const panel = document.getElementById('sp-cust-receipts-vouchers');
  const customers = await scLoadCustomers();
  panel.innerHTML = `
    <div class="panel-header"><h2>سندات قبض العملاء</h2></div>
    <div class="form-card">
      <div class="field-row">
        <div class="field"><label>العميل</label><select id="crCustomerFilter">${scCustomerOptionsHtml(customers).replace('اختر عميلاً...', 'الكل')}</select></div>
        <div class="field"><label>من</label><input type="date" id="crFromFilter"></div>
        <div class="field"><label>إلى</label><input type="date" id="crToFilter"></div>
        <button class="btn" id="crApplyFilterBtn" style="align-self:flex-end;">تطبيق</button>
        <button class="btn btn-blue" id="crNewBtn" style="align-self:flex-end; margin-right:auto;">+ سند قبض جديد</button>
      </div>
      <div id="crListMsg" class="msg" style="display:none;"></div>
      <table><thead><tr><th>التاريخ</th><th>العميل</th><th>المبلغ</th><th>البيان</th></tr></thead><tbody id="crTableBody"></tbody><tfoot id="crTableFoot"></tfoot></table>
    </div>
    <div id="crFormCard" class="form-card" style="display:none;"></div>`;
  document.getElementById('crApplyFilterBtn').onclick = loadCrList;
  document.getElementById('crCustomerFilter').onchange = loadCrList;
  document.getElementById('crNewBtn').onclick = openCrForm;
  await loadCrList();
}
async function loadCrList() {
  const params = new URLSearchParams();
  const customerId = document.getElementById('crCustomerFilter').value; if (customerId) params.set('customerId', customerId);
  const from = document.getElementById('crFromFilter').value; if (from) params.set('from', from);
  const to = document.getElementById('crToFilter').value; if (to) params.set('to', to);
  try {
    const rows = await Api.get('/reports/customers/payments' + (params.toString() ? '?' + params : ''));
    document.getElementById('crTableBody').innerHTML = rows.map((r) => `
      <tr><td>${r.entry_date}</td><td>${escapeHtml(r.customer_name)}</td><td>${money(r.amount)}</td><td>${pcDash(r.description)}</td></tr>`).join('') || '<tr><td colspan="4" style="text-align:center; color:var(--muted);">لا توجد سندات</td></tr>';
    document.getElementById('crTableFoot').innerHTML = rows.length ? `<tr><td colspan="2"><strong>الإجمالي</strong></td><td class="mono"><strong>${money(rows.reduce((s, r) => s + r.amount, 0))}</strong></td><td></td></tr>` : '';
  } catch (err) { pcMsg(document.getElementById('crListMsg'), false, err.message); }
}
async function openCrForm() {
  const card = document.getElementById('crFormCard');
  card.style.display = 'block';
  crSelectedInvoices = {};
  const [customers, cashierOptions] = await Promise.all([scLoadCustomers(), depCashierOptionsHtml('')]);
  card.innerHTML = `
    <h3>سند قبض جديد</h3>
    <div class="field-row">
      <div class="field"><label>العميل</label><select id="crCustomer">${scCustomerOptionsHtml(customers)}</select></div>
      <div class="field"><label>التاريخ</label><input type="date" id="crDate" value="${todayISO()}"></div>
      <div class="field"><label>المبلغ</label><input type="number" step="0.01" id="crAmount"></div>
      <div class="field"><label>الحساب</label><select id="crAccount"><option value="1010">البنك (1010)</option><option value="1000">نقداً (1000)</option></select></div>
      <div class="field" id="crCashierWrap" style="display:none;"><label>الصندوق المستلم</label><select id="crCashier"><option value="">—</option>${cashierOptions}</select></div>
    </div>
    <div class="field"><label>بيان</label><input id="crDescription"></div>
    <div id="crOpenInvoicesWrap"><p style="color:var(--muted); font-size:12.5px;">اختر العميل لعرض فواتيره المفتوحة وتخصيص السند عليها (اختياري).</p></div>
    <div style="margin-top:12px; display:flex; gap:8px;"><button class="btn btn-blue" id="crSaveBtn">تسجيل السند</button><button class="btn" id="crCancelFormBtn">إغلاق</button></div>
    <div id="crFormMsg" class="msg" style="display:none; margin-top:8px;"></div>`;
  document.getElementById('crCustomer').onchange = loadCrOpenInvoices;
  document.getElementById('crAccount').onchange = (e) => { document.getElementById('crCashierWrap').style.display = e.target.value === '1000' ? 'block' : 'none'; };
  document.getElementById('crCancelFormBtn').onclick = () => { card.style.display = 'none'; };
  document.getElementById('crSaveBtn').onclick = saveCustomerReceipt;
}
async function loadCrOpenInvoices() {
  const customerId = document.getElementById('crCustomer').value;
  const wrap = document.getElementById('crOpenInvoicesWrap');
  if (!customerId) { wrap.innerHTML = ''; return; }
  const invoices = await Api.get(`/customers/${customerId}/open-invoices`);
  crSelectedInvoices = {};
  wrap.innerHTML = invoices.length === 0 ? '<p style="color:var(--muted); font-size:12.5px;">لا توجد فواتير مفتوحة لهذا العميل.</p>' : `
    <table><thead><tr><th>تخصيص</th><th>رقم الفاتورة</th><th>التاريخ</th><th>الإجمالي</th><th>المتبقي</th><th>المبلغ المخصَّص</th></tr></thead>
    <tbody>${invoices.map((inv) => `
      <tr><td><input type="checkbox" data-cr-check="${inv.id}" data-remaining="${inv.remaining}"></td>
        <td>${escapeHtml(inv.number)}</td><td>${inv.invoiceDate}</td><td>${money(inv.total)}</td><td>${money(inv.remaining)}</td>
        <td><input type="number" step="0.01" style="width:90px;" data-cr-amount="${inv.id}" disabled></td></tr>`).join('')}
    </tbody></table>`;
  wrap.querySelectorAll('[data-cr-check]').forEach((cb) => {
    cb.onchange = () => {
      const invId = cb.dataset.crCheck;
      const amountInput = wrap.querySelector(`[data-cr-amount="${invId}"]`);
      amountInput.disabled = !cb.checked;
      if (cb.checked) { amountInput.value = cb.dataset.remaining; crSelectedInvoices[invId] = Number(cb.dataset.remaining); }
      else { delete crSelectedInvoices[invId]; amountInput.value = ''; }
    };
  });
  wrap.querySelectorAll('[data-cr-amount]').forEach((inp) => {
    inp.oninput = () => { crSelectedInvoices[inp.dataset.crAmount] = Number(inp.value) || 0; };
  });
}
async function saveCustomerReceipt() {
  const msg = document.getElementById('crFormMsg');
  const customerId = document.getElementById('crCustomer').value;
  const amount = Number(document.getElementById('crAmount').value);
  if (!customerId) { pcMsg(msg, false, 'اختر العميل'); return; }
  if (!(amount > 0)) { pcMsg(msg, false, 'المبلغ مطلوب'); return; }
  const allocations = Object.entries(crSelectedInvoices).filter(([, amt]) => amt > 0).map(([invoiceId, amt]) => ({ invoiceId, amount: amt }));
  const allocatedSum = allocations.reduce((s, a) => s + a.amount, 0);
  if (allocations.length > 0 && Math.abs(allocatedSum - amount) > 0.01) { pcMsg(msg, false, `مجموع التخصيص (${money(allocatedSum)}) يجب أن يساوي مبلغ السند (${money(amount)}) بالضبط`); return; }
  const receiptAccountCode = document.getElementById('crAccount').value;
  const cashierId = document.getElementById('crCashier').value || undefined;
  if (receiptAccountCode === '1000' && !cashierId) { pcMsg(msg, false, 'اختر الصندوق المستلم للنقد'); return; }
  try {
    await Api.post(`/customers/${customerId}/receipts`, {
      amount, receiptAccountCode, cashierId, entryDate: document.getElementById('crDate').value,
      description: document.getElementById('crDescription').value || undefined, allocations: allocations.length > 0 ? allocations : undefined,
    });
    pcMsg(msg, true, 'تم تسجيل السند');
    document.getElementById('crFormCard').style.display = 'none';
    await loadCrList();
  } catch (err) { pcMsg(msg, false, err.message); }
}
