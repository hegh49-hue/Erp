// حجوزات العملاء (POS sub-feature). Reuses: js/inventory.js's cachedWarehouses/cachedItems/
// warehouseOptionsHtml/itemOptionsHtml, js/pos.js's buildReceiptHtml/openPrintWindow/
// qrCodeDataUrl (reservation deposit/final invoices are plain pos_invoices rows — see
// backend/src/services/reservations.js — so the exact same receipt renderer prints them),
// and js/export.js's renderExportButtons.

const RES_STATUS_LABELS = {
  new: 'حجز جديد', confirmed: 'مؤكد', preparing: 'قيد التجهيز', ready: 'جاهز', delivered: 'مسلّم', cancelled: 'ملغي',
};
let resCustomer = null; // selected/new customer for the create form
let resFormLines = [];
let resCurrent = null; // full reservation detail currently shown

function resStatusBadge(status) {
  return `<span class="badge ${status === 'cancelled' ? 'warn' : ''}">${RES_STATUS_LABELS[status] || status}</span>`;
}

// ---------- Tab wiring ----------
function initReservations() {
  if (!document.getElementById('resFilterDate').value) document.getElementById('resFilterDate').value = todayISO();
  if (!document.getElementById('resRepDate').value) document.getElementById('resRepDate').value = todayISO();
  openResSub('dashboard');
}
function openResSub(key) {
  // "إعدادات الإلغاء" now lives in the unified settings tree (point 6) instead of its own
  // in-place subtab screen here.
  if (key === 'settings') { openApp('settings'); openSettingsNode('reservations-policy'); return; }
  document.querySelectorAll('#pos-reservations .subtab-btn').forEach((b) => b.classList.toggle('active', b.dataset.ressub === key));
  document.querySelectorAll('#pos-reservations .res-subview').forEach((v) => { v.style.display = 'none'; });
  document.getElementById('res-' + key).style.display = 'block';
  if (key === 'dashboard') renderResDashboard();
  if (key === 'list') { document.getElementById('resFormWrap').style.display = 'none'; document.getElementById('resDetailWrap').style.display = 'none'; document.getElementById('resListWrap').style.display = 'block'; renderResList(); }
  if (key === 'loans') renderResLoans();
  if (key === 'reports') { /* loaded on demand via button */ }
}
document.querySelectorAll('#pos-reservations .subtab-btn').forEach((btn) => { btn.onclick = () => openResSub(btn.dataset.ressub); });

// ---------- Dashboard ----------
function resMiniTable(rows) {
  if (rows.length === 0) return '<div class="empty-note">لا توجد حجوزات</div>';
  return `<table><thead><tr><th>الحجز</th><th>العميل</th><th>التسليم</th><th>الإجمالي</th><th>المدفوع</th><th>الحالة</th><th></th></tr></thead><tbody>${
    rows.map((r) => `<tr>
      <td class="mono">${escapeHtml(r.reservation_no)}</td>
      <td>${escapeHtml(r.customer_name)}${r.customer_phone ? ` (${escapeHtml(r.customer_phone)})` : ''}</td>
      <td>${r.delivery_at ? new Date(r.delivery_at).toLocaleString('ar-SA') : '—'}</td>
      <td class="mono">${money(r.total)}</td>
      <td class="mono">${money(r.depositsPaid)}</td>
      <td>${resStatusBadge(r.status)}</td>
      <td><button class="btn btn-outline btn-sm" data-res-open="${r.id}">عرض</button></td>
    </tr>`).join('')
  }</tbody></table>`;
}
function wireResOpenButtons(container) {
  container.querySelectorAll('[data-res-open]').forEach((btn) => {
    btn.onclick = () => { openResSub('list'); openResDetail(btn.dataset.resOpen); };
  });
}
async function renderResDashboard() {
  const data = await Api.get('/reservations/dashboard');
  const alertsEl = document.getElementById('resAlertsWrap');
  alertsEl.innerHTML = data.unpaidApproaching.length > 0
    ? `<div class="msg err" style="display:block;">⚠ ${data.unpaidApproaching.length} حجز غير مدفوع بالكامل يقترب موعد تسليمه</div>` : '';
  document.getElementById('resUnpaidAlertsWrap').innerHTML = resMiniTable(data.unpaidApproaching);
  document.getElementById('resTodayWrap').innerHTML = resMiniTable(data.today);
  document.getElementById('resTomorrowWrap').innerHTML = resMiniTable(data.tomorrow);
  document.getElementById('resWeekWrap').innerHTML = resMiniTable(data.thisWeek);
  [document.getElementById('resUnpaidAlertsWrap'), document.getElementById('resTodayWrap'),
    document.getElementById('resTomorrowWrap'), document.getElementById('resWeekWrap')].forEach(wireResOpenButtons);
}

// ---------- List ----------
async function renderResList() {
  const date = document.getElementById('resFilterDate').value;
  const status = document.getElementById('resFilterStatus').value;
  const wrap = document.getElementById('resTableWrap');
  wrap.innerHTML = '<div class="empty-note">جارٍ التحميل...</div>';
  const params = new URLSearchParams();
  if (date) params.set('date', date);
  if (status) params.set('status', status);
  const rows = await Api.get(`/reservations?${params.toString()}`);
  wrap.innerHTML = resMiniTable(rows);
  wireResOpenButtons(wrap);
}
document.getElementById('resFilterBtn').onclick = renderResList;
document.getElementById('resNewBtn').onclick = () => showResForm();

// ---------- Customer picker (search existing / create new) ----------
function resCustomerPickerHtml() {
  return `
    <div class="field-row" style="align-items:flex-end;">
      <div class="field" style="flex:2;"><label>بحث عن عميل (الاسم أو الجوال)</label><input id="resCustSearch" placeholder="ابحث..."></div>
      <button class="btn btn-outline btn-sm" id="resCustSearchBtn">بحث</button>
      <button class="btn btn-outline btn-sm" id="resCustNewBtn">+ عميل جديد</button>
    </div>
    <div id="resCustResults"></div>
    <div id="resCustNewForm" style="display:none;" class="form-card">
      <div class="field-row">
        <div class="field" style="flex:2;"><label>الاسم</label><input id="resCustName"></div>
        <div class="field"><label>الجوال</label><input id="resCustPhone"></div>
      </div>
      <div class="field-row">
        <div class="field" style="flex:2;"><label>العنوان</label><input id="resCustAddress" placeholder="الشارع/الحي"></div>
        <div class="field"><label>المنطقة</label><input id="resCustRegion"></div>
        <div class="field"><label>الرقم الضريبي (اختياري)</label><input id="resCustVat"></div>
      </div>
      <button class="btn btn-blue btn-sm" id="resCustSaveBtn">حفظ العميل واختياره</button>
    </div>
    <div id="resCustSelected" style="margin-top:6px; font-weight:700;"></div>`;
}
function wireResCustomerPicker() {
  document.getElementById('resCustSearchBtn').onclick = async () => {
    const q = document.getElementById('resCustSearch').value.trim();
    if (!q) return;
    const results = await Api.get(`/customers?query=${encodeURIComponent(q)}`);
    document.getElementById('resCustResults').innerHTML = results.length === 0
      ? '<div class="empty-note">لا نتائج</div>'
      : results.map((c) => `<div class="badge" style="cursor:pointer; margin:2px;" data-pick-cust="${c.id}">${escapeHtml(c.name)} ${c.extra?.phone ? `(${escapeHtml(c.extra.phone)})` : ''}</div>`).join('');
    document.getElementById('resCustResults').querySelectorAll('[data-pick-cust]').forEach((el) => {
      el.onclick = () => {
        const c = results.find((x) => x.id === el.dataset.pickCust);
        resCustomer = c;
        document.getElementById('resCustSelected').textContent = `العميل المختار: ${c.name}`;
      };
    });
  };
  document.getElementById('resCustNewBtn').onclick = () => {
    document.getElementById('resCustNewForm').style.display = document.getElementById('resCustNewForm').style.display === 'none' ? 'block' : 'none';
  };
  document.getElementById('resCustSaveBtn').onclick = async () => {
    const name = document.getElementById('resCustName').value.trim();
    if (!name) { alert('اسم العميل مطلوب'); return; }
    const body = {
      name,
      phone: document.getElementById('resCustPhone').value.trim() || undefined,
      vatNumber: document.getElementById('resCustVat').value.trim() || undefined,
      address: { street: document.getElementById('resCustAddress').value.trim() || null, district: document.getElementById('resCustRegion').value.trim() || null },
    };
    try {
      const c = await Api.post('/customers', body);
      resCustomer = c;
      document.getElementById('resCustSelected').textContent = `العميل المختار: ${c.name}`;
      document.getElementById('resCustNewForm').style.display = 'none';
    } catch (err) { alert(err.message); }
  };
}

// ---------- Create / Edit form ----------
function showResForm(existing) {
  resCustomer = existing ? { id: existing.customer_id, name: existing.customer_name } : null;
  resFormLines = existing ? existing.lines.map((l) => ({ itemId: l.item_id, name: l.item_name, unit: l.item_unit, qty: Number(l.qty), unitPrice: Number(l.unit_price), taxable: !!l.taxable, customizationNote: l.customization_note || '' })) : [];
  document.getElementById('resListWrap').style.display = 'none';
  document.getElementById('resDetailWrap').style.display = 'none';
  const wrap = document.getElementById('resFormWrap');
  wrap.style.display = 'block';
  wrap.innerHTML = `
    <div class="panel-header"><h2>${existing ? `تعديل الحجز ${escapeHtml(existing.reservation_no)}` : 'حجز جديد'}</h2>
      <button class="btn btn-outline btn-sm" id="resFormCancelBtn">رجوع للقائمة</button></div>
    <div class="form-card">
      ${resCustomerPickerHtml()}
    </div>
    <div class="form-card">
      <div class="field-row">
        <div class="field"><label>تاريخ ووقت المناسبة</label><input type="datetime-local" id="resEventAt" value="${existing?.event_at ? existing.event_at.slice(0, 16) : ''}"></div>
        <div class="field"><label>نوع المناسبة</label><input id="resEventType" value="${escapeHtml(existing?.event_type || '')}" placeholder="عيد ميلاد، زفاف..."></div>
      </div>
      <div class="field-row">
        <div class="field"><label>تاريخ ووقت التسليم/الاستلام</label><input type="datetime-local" id="resDeliveryAt" value="${existing?.delivery_at ? existing.delivery_at.slice(0, 16) : ''}"></div>
        <div class="field"><label>طريقة التسليم</label>
          <select id="resDeliveryType"><option value="pickup" ${existing?.delivery_type !== 'delivery' ? 'selected' : ''}>استلام من الفرع</option><option value="delivery" ${existing?.delivery_type === 'delivery' ? 'selected' : ''}>توصيل للعميل</option></select>
        </div>
        <div class="field"><label>مكان التسليم/الاستلام</label><input id="resDeliveryLocation" value="${escapeHtml(existing?.delivery_location || '')}"></div>
      </div>
      <div class="field"><label>المستودع (يُخصم منه عند التسليم)</label><select id="resWarehouse"></select></div>
      <div class="field"><label>ملاحظة على الحجز</label><input id="resNote" value="${escapeHtml(existing?.note || '')}"></div>
    </div>
    <div class="form-card">
      <div class="field-row">
        <div class="field" style="flex:2;"><label>الصنف</label><select id="resLineItem"></select></div>
        <div class="field"><label>الكمية</label><input type="number" step="0.01" id="resLineQty" value="1"></div>
        <div class="field"><label>السعر (شامل الضريبة)</label><input type="number" step="0.01" id="resLinePrice"></div>
        <div class="field" style="flex:2;"><label>ملاحظة تخصيص (كتابة/ألوان...)</label><input id="resLineNote"></div>
        <button class="btn btn-outline btn-sm" id="resLineAddBtn">+ إضافة</button>
      </div>
      <table><thead><tr><th>الصنف</th><th>الكمية</th><th>السعر</th><th>الإجمالي</th><th>ملاحظة</th><th></th></tr></thead><tbody id="resLinesBody"></tbody></table>
      <div style="text-align:left; font-weight:700; margin-top:8px;" id="resLinesTotal"></div>
    </div>
    <button class="btn btn-blue" id="resFormSaveBtn">${existing ? 'حفظ التعديلات' : 'حفظ الحجز'}</button>
    <div id="resFormMsg" class="msg" style="display:none;"></div>`;

  wireResCustomerPicker();
  if (existing) document.getElementById('resCustSelected').textContent = `العميل المختار: ${existing.customer_name}`;
  loadWarehouses().then(() => { document.getElementById('resWarehouse').innerHTML = warehouseOptionsHtml(existing?.warehouse_id || ''); });
  loadItems().then(() => { document.getElementById('resLineItem').innerHTML = itemOptionsHtml('', false); });

  renderResFormLines();
  document.getElementById('resFormCancelBtn').onclick = () => { wrap.style.display = 'none'; document.getElementById('resListWrap').style.display = 'block'; };
  document.getElementById('resLineAddBtn').onclick = () => {
    const sel = document.getElementById('resLineItem');
    const itemId = sel.value;
    if (!itemId) return;
    const item = cachedItems.find((i) => i.id === itemId);
    const qty = parseFloat(document.getElementById('resLineQty').value) || 1;
    const unitPrice = parseFloat(document.getElementById('resLinePrice').value) || Number(item?.price) || 0;
    const customizationNote = document.getElementById('resLineNote').value.trim();
    resFormLines.push({ itemId, name: item?.name, unit: item?.unit, qty, unitPrice, taxable: item?.taxable !== false, customizationNote });
    document.getElementById('resLinePrice').value = ''; document.getElementById('resLineNote').value = '';
    renderResFormLines();
  };
  document.getElementById('resFormSaveBtn').onclick = async () => {
    const msg = document.getElementById('resFormMsg');
    if (!resCustomer) { msg.className = 'msg err'; msg.textContent = 'اختر عميلاً أولاً'; msg.style.display = 'block'; return; }
    if (resFormLines.length === 0) { msg.className = 'msg err'; msg.textContent = 'أضف صنفاً واحداً على الأقل'; msg.style.display = 'block'; return; }
    const body = {
      customerId: resCustomer.id,
      eventAt: document.getElementById('resEventAt').value || null,
      eventType: document.getElementById('resEventType').value.trim() || null,
      deliveryAt: document.getElementById('resDeliveryAt').value || null,
      deliveryType: document.getElementById('resDeliveryType').value,
      deliveryLocation: document.getElementById('resDeliveryLocation').value.trim() || null,
      warehouseId: document.getElementById('resWarehouse').value || null,
      note: document.getElementById('resNote').value.trim() || null,
      lines: resFormLines.map((l) => ({ itemId: l.itemId, qty: l.qty, unitPrice: l.unitPrice, taxable: l.taxable, customizationNote: l.customizationNote })),
    };
    try {
      const saved = existing ? await Api.put(`/reservations/${existing.id}`, body) : await Api.post('/reservations', body);
      wrap.style.display = 'none';
      openResDetail(saved.id);
    } catch (err) { msg.className = 'msg err'; msg.textContent = err.message; msg.style.display = 'block'; }
  };
}
function renderResFormLines() {
  const body = document.getElementById('resLinesBody');
  let total = 0;
  body.innerHTML = resFormLines.map((l, idx) => {
    const lineTotal = l.qty * l.unitPrice;
    total += lineTotal;
    return `<tr><td>${escapeHtml(l.name || '')}</td><td>${l.qty}</td><td class="mono">${money(l.unitPrice)}</td><td class="mono">${money(lineTotal)}</td><td>${escapeHtml(l.customizationNote || '')}</td>
      <td><button class="btn btn-outline btn-sm" data-rm-line="${idx}">حذف</button></td></tr>`;
  }).join('');
  document.getElementById('resLinesTotal').textContent = `الإجمالي (شامل الضريبة): ${money(total)}`;
  body.querySelectorAll('[data-rm-line]').forEach((btn) => { btn.onclick = () => { resFormLines.splice(Number(btn.dataset.rmLine), 1); renderResFormLines(); }; });
}

// ---------- Detail view ----------
async function resCashierOptionsHtml(selected) {
  const cashiers = await Api.get('/pos/cashiers');
  return cashiers.map((c) => `<option value="${c.id}" ${c.id === selected ? 'selected' : ''}>${escapeHtml(c.name)}</option>`).join('');
}

async function openResDetail(id) {
  resCurrent = await Api.get(`/reservations/${id}`);
  document.getElementById('resListWrap').style.display = 'none';
  document.getElementById('resFormWrap').style.display = 'none';
  document.getElementById('resDetailWrap').style.display = 'block';
  await renderResDetail();
}

async function renderResDetail() {
  const r = resCurrent;
  const wrap = document.getElementById('resDetailWrap');
  const remaining = Math.max(0, Number(r.total) - Number(r.depositsPaid));
  const open = !['delivered', 'cancelled'].includes(r.status);

  const linesHtml = r.lines.map((l) => `<tr><td>${escapeHtml(l.item_name)} (${escapeHtml(l.item_unit)})</td><td>${l.qty}</td><td class="mono">${money(l.unit_price)}</td>
    <td class="mono">${money(l.qty * l.unit_price)}</td><td>${escapeHtml(l.customization_note || '')}</td></tr>`).join('');

  const paymentsHtml = r.payments.length === 0 ? '<div class="empty-note">لا توجد دفعات بعد</div>' : `<table><thead>
    <tr><th>المبلغ</th><th>الطريقة</th><th>التاريخ</th><th>رقم الفاتورة</th><th></th></tr></thead><tbody>${
      r.payments.map((p) => `<tr><td class="mono">${money(p.amount)}</td><td>${escapeHtml(p.pay_method_label)}</td>
        <td>${new Date(p.created_at).toLocaleString('ar-SA')}</td><td class="mono">#${escapeHtml(p.invoice_number || '')}</td>
        <td><button class="btn btn-outline btn-sm" data-print-inv="${p.invoice_id}">طباعة 80مم</button>
            <button class="btn btn-outline btn-sm" data-print-inv-a4="${p.invoice_id}">A4</button></td></tr>`).join('')
    }</tbody></table>`;

  const loansHtml = r.loanedItems.length === 0 ? '' : `<h3 style="font-size:13px; margin:14px 0 8px 0;">معدّات مستعارة بتأمين</h3><table><thead>
    <tr><th>الصنف</th><th>الكمية</th><th>التأمين</th><th>مُرجَع</th><th>تالف</th><th>مفقود</th><th>الحالة</th></tr></thead><tbody>${
      r.loanedItems.map((l) => `<tr><td>${escapeHtml(l.item_name)}</td><td>${l.qty_loaned}</td><td class="mono">${money(l.deposit_amount)}</td>
        <td>${l.qty_returned}</td><td>${l.qty_damaged}</td><td>${l.qty_lost}</td><td>${l.status === 'out' ? '<span class="badge">خارج</span>' : '<span class="badge">مُرجَع</span>'}</td></tr>`).join('')
    }</tbody></table>`;

  const deliveryHtml = r.delivery ? `<div class="form-card">
    <div class="field-row"><span>فاتورة التسليم النهائية: #${escapeHtml(r.delivery.invoice_number || '')}</span>
      <button class="btn btn-outline btn-sm" data-print-inv="${r.delivery.invoice_id}">طباعة 80مم</button>
      <button class="btn btn-outline btn-sm" data-print-inv-a4="${r.delivery.invoice_id}">A4</button></div>
  </div>` : '';

  const cancellationHtml = r.cancellation ? `<div class="form-card">
    <div>سياسة الإلغاء المطبّقة: ${escapeHtml(r.cancellation.policy_applied)} — مُسترَد: ${money(r.cancellation.refund_amount)} — مُصادَر: ${money(r.cancellation.forfeited_amount)}</div>
    ${r.cancellation.reason ? `<div>السبب: ${escapeHtml(r.cancellation.reason)}</div>` : ''}
  </div>` : '';

  wrap.innerHTML = `
    <div class="panel-header"><h2>الحجز ${escapeHtml(r.reservation_no)} ${resStatusBadge(r.status)}</h2>
      <button class="btn btn-outline btn-sm" id="resDetailBackBtn">رجوع للقائمة</button></div>
    <div class="form-card">
      <div class="field-row">
        <div><strong>العميل:</strong> ${escapeHtml(r.customer_name || '')}</div>
        <div><strong>المناسبة:</strong> ${escapeHtml(r.event_type || '—')}</div>
        <div><strong>التسليم/الاستلام:</strong> ${r.delivery_at ? new Date(r.delivery_at).toLocaleString('ar-SA') : '—'} (${r.delivery_type === 'delivery' ? 'توصيل' : 'استلام'})</div>
      </div>
      <div class="field-row">
        <div><strong>الإجمالي:</strong> ${money(r.total)}</div>
        <div><strong>المدفوع:</strong> ${money(r.depositsPaid)}</div>
        <div><strong>المتبقي:</strong> ${money(remaining)}</div>
      </div>
      ${r.note ? `<div><strong>ملاحظة:</strong> ${escapeHtml(r.note)}</div>` : ''}
      <div style="margin-top:10px; display:flex; gap:8px; flex-wrap:wrap;">
        <button class="btn btn-outline btn-sm" id="resPrintVoucher80Btn">سند حجز (80مم)</button>
        <button class="btn btn-outline btn-sm" id="resPrintVoucherA4Btn">سند حجز (A4)</button>
        ${open ? '<button class="btn btn-outline btn-sm" id="resEditBtn">تعديل</button>' : ''}
      </div>
    </div>
    <table><thead><tr><th>الصنف</th><th>الكمية</th><th>السعر</th><th>الإجمالي</th><th>ملاحظة تخصيص</th></tr></thead><tbody>${linesHtml}</tbody></table>

    <h3 style="font-size:13px; margin:14px 0 8px 0;">الدفعات</h3>
    ${paymentsHtml}
    ${open ? `<div class="form-card">
      <div class="field-row" style="align-items:flex-end;">
        <div class="field"><label>قيمة الدفعة</label><input type="number" step="0.01" id="resPayAmount"></div>
        <div class="field"><label>طريقة الدفع</label><select id="resPayMethod"><option value="نقدي">نقدي</option><option value="شبكة">شبكة</option><option value="تحويل">تحويل</option></select></div>
        <div class="field"><label>الصندوق/الكاشير</label><select id="resPayCashier"></select></div>
        <button class="btn btn-blue btn-sm" id="resPaySubmitBtn">تسجيل الدفعة</button>
      </div>
      <div id="resPayMsg" class="msg" style="display:none;"></div>
    </div>` : ''}

    ${loansHtml}
    ${deliveryHtml}
    ${cancellationHtml}

    ${open ? `<div class="form-card">
      <h3 style="font-size:13px; margin:0 0 8px 0;">تسليم الحجز</h3>
      <div class="field-row" style="align-items:flex-end;">
        <div class="field"><label>الصندوق/الكاشير لتحصيل المتبقي</label><select id="resDeliverCashier"></select></div>
      </div>
      <div id="resLoanLinesContainer"></div>
      <button class="btn btn-outline btn-sm" id="resAddLoanLineBtn">+ إضافة معدّة مستعارة بتأمين</button>
      <button class="btn btn-blue" id="resDeliverSubmitBtn" style="display:block; margin-top:10px;">تأكيد التسليم</button>
      <div id="resDeliverMsg" class="msg" style="display:none;"></div>
    </div>
    <div class="form-card">
      <h3 style="font-size:13px; margin:0 0 8px 0;">إلغاء الحجز</h3>
      <div class="field-row" style="align-items:flex-end;">
        <div class="field"><label>سياسة الإلغاء</label>
          <select id="resCancelPolicy"><option value="">(الافتراضية من الإعدادات)</option>
            <option value="full_refund">استرداد كامل</option><option value="partial_refund">استرداد جزئي</option><option value="forfeit">مصادرة العربون</option></select>
        </div>
        <div class="field"><label>الصندوق/الكاشير لصرف الاسترداد</label><select id="resCancelCashier"></select></div>
        <div class="field" style="flex:2;"><label>السبب</label><input id="resCancelReason"></div>
        <button class="btn btn-outline btn-sm" id="resCancelSubmitBtn" style="color:var(--stamp);">إلغاء الحجز</button>
      </div>
      <div id="resCancelMsg" class="msg" style="display:none;"></div>
    </div>` : ''}`;

  document.getElementById('resDetailBackBtn').onclick = () => { wrap.style.display = 'none'; document.getElementById('resListWrap').style.display = 'block'; renderResList(); };
  const editBtn = document.getElementById('resEditBtn');
  if (editBtn) editBtn.onclick = () => showResForm(r);

  document.getElementById('resPrintVoucher80Btn').onclick = () => printResVoucher('80mm');
  document.getElementById('resPrintVoucherA4Btn').onclick = () => printResVoucher('a4');
  wrap.querySelectorAll('[data-print-inv]').forEach((btn) => { btn.onclick = () => printResInvoice(btn.dataset.printInv, '80mm'); });
  wrap.querySelectorAll('[data-print-inv-a4]').forEach((btn) => { btn.onclick = () => printResInvoice(btn.dataset.printInvA4, 'a4'); });

  if (open) {
    resCashierOptionsHtml('').then((html) => {
      ['resPayCashier', 'resDeliverCashier', 'resCancelCashier'].forEach((id) => { const el = document.getElementById(id); if (el) el.innerHTML = html; });
    });
    loadItems().then(renderResLoanLines);

    document.getElementById('resPaySubmitBtn').onclick = async () => {
      const msg = document.getElementById('resPayMsg');
      const amount = parseFloat(document.getElementById('resPayAmount').value);
      if (!(amount > 0)) { msg.className = 'msg err'; msg.textContent = 'أدخل قيمة صحيحة'; msg.style.display = 'block'; return; }
      try {
        const result = await Api.post(`/reservations/${r.id}/payments`, {
          amount, payMethodLabel: document.getElementById('resPayMethod').value, cashierId: document.getElementById('resPayCashier').value,
        });
        await openResDetail(r.id);
        printResInvoice(result.invoice.id, '80mm');
      } catch (err) { msg.className = 'msg err'; msg.textContent = err.message; msg.style.display = 'block'; }
    };

    document.getElementById('resAddLoanLineBtn').onclick = () => { resLoanLines.push({ itemId: '', qty: 1, depositAmount: 0 }); renderResLoanLines(); };

    document.getElementById('resDeliverSubmitBtn').onclick = async () => {
      const msg = document.getElementById('resDeliverMsg');
      const loans = resLoanLines.filter((l) => l.itemId && l.qty > 0).map((l) => ({ itemId: l.itemId, qty: l.qty, depositAmount: l.depositAmount }));
      try {
        const result = await Api.post(`/reservations/${r.id}/deliver`, { cashierId: document.getElementById('resDeliverCashier').value, loans });
        resLoanLines = [];
        await openResDetail(r.id);
        printResInvoice(result.delivery.invoice.id, '80mm');
      } catch (err) { msg.className = 'msg err'; msg.textContent = err.message; msg.style.display = 'block'; }
    };

    document.getElementById('resCancelSubmitBtn').onclick = async () => {
      const msg = document.getElementById('resCancelMsg');
      if (!confirm('تأكيد إلغاء الحجز؟')) return;
      try {
        await Api.post(`/reservations/${r.id}/cancel`, {
          policy: document.getElementById('resCancelPolicy').value || undefined,
          cashierId: document.getElementById('resCancelCashier').value,
          reason: document.getElementById('resCancelReason').value.trim() || undefined,
        });
        await openResDetail(r.id);
      } catch (err) { msg.className = 'msg err'; msg.textContent = err.message; msg.style.display = 'block'; }
    };
  }

  // Returning loaned items (shown whenever any line is still "out", regardless of reservation status)
  const outstandingLoans = r.loanedItems.filter((l) => l.status === 'out');
  if (outstandingLoans.length > 0) {
    const returnWrap = document.createElement('div');
    returnWrap.className = 'form-card';
    returnWrap.innerHTML = `<h3 style="font-size:13px; margin:0 0 8px 0;">إرجاع المعدّات المستعارة</h3>
      <div class="field"><label>الصندوق/الكاشير لصرف تأمين الإرجاع</label><select id="resReturnCashier"></select></div>
      <table><thead><tr><th>الصنف</th><th>الكمية المستعارة</th><th>مُرجَع</th><th>تالف</th><th>مفقود</th></tr></thead><tbody>${
        outstandingLoans.map((l) => `<tr><td>${escapeHtml(l.item_name)}</td><td>${l.qty_loaned}</td>
          <td><input type="number" step="0.01" style="width:70px;" data-ret-returned="${l.id}" value="${l.qty_loaned}"></td>
          <td><input type="number" step="0.01" style="width:70px;" data-ret-damaged="${l.id}" value="0"></td>
          <td><input type="number" step="0.01" style="width:70px;" data-ret-lost="${l.id}" value="0"></td></tr>`).join('')
      }</tbody></table>
      <button class="btn btn-blue btn-sm" id="resReturnSubmitBtn" style="margin-top:8px;">تسجيل الإرجاع</button>
      <div id="resReturnMsg" class="msg" style="display:none;"></div>`;
    wrap.appendChild(returnWrap);
    resCashierOptionsHtml('').then((html) => { document.getElementById('resReturnCashier').innerHTML = html; });
    document.getElementById('resReturnSubmitBtn').onclick = async () => {
      const msg = document.getElementById('resReturnMsg');
      const returns = outstandingLoans.map((l) => ({
        loanedItemId: l.id,
        qtyReturned: parseFloat(returnWrap.querySelector(`[data-ret-returned="${l.id}"]`).value) || 0,
        qtyDamaged: parseFloat(returnWrap.querySelector(`[data-ret-damaged="${l.id}"]`).value) || 0,
        qtyLost: parseFloat(returnWrap.querySelector(`[data-ret-lost="${l.id}"]`).value) || 0,
      }));
      try {
        const result = await Api.post(`/reservations/${r.id}/loaned-items/return`, { cashierId: document.getElementById('resReturnCashier').value, returns });
        await openResDetail(r.id);
        printResInsuranceReceipt(result.refund, '80mm');
      } catch (err) { msg.className = 'msg err'; msg.textContent = err.message; msg.style.display = 'block'; }
    };
  }
}

let resLoanLines = [];
function renderResLoanLines() {
  const container = document.getElementById('resLoanLinesContainer');
  if (!container) return;
  const borrowable = cachedItems.filter((i) => i.is_borrowable);
  container.innerHTML = resLoanLines.map((l, idx) => `
    <div class="field-row" style="align-items:flex-end;">
      <div class="field" style="flex:2;"><label>الصنف</label><select data-loan-item="${idx}">
        <option value="">اختر</option>${borrowable.map((i) => `<option value="${i.id}" ${i.id === l.itemId ? 'selected' : ''}>${escapeHtml(i.name)}</option>`).join('')}
      </select></div>
      <div class="field"><label>الكمية</label><input type="number" step="1" value="${l.qty}" data-loan-qty="${idx}"></div>
      <div class="field"><label>التأمين</label><input type="number" step="0.01" value="${l.depositAmount}" data-loan-deposit="${idx}"></div>
      <button class="btn btn-outline btn-sm" data-loan-rm="${idx}">حذف</button>
    </div>`).join('');
  container.querySelectorAll('[data-loan-item]').forEach((el) => { el.onchange = () => {
    const idx = Number(el.dataset.loanItem);
    resLoanLines[idx].itemId = el.value;
    const item = borrowable.find((i) => i.id === el.value);
    if (item) resLoanLines[idx].depositAmount = Number(item.borrow_deposit_amount) * resLoanLines[idx].qty;
    renderResLoanLines();
  }; });
  container.querySelectorAll('[data-loan-qty]').forEach((el) => { el.onchange = () => { resLoanLines[Number(el.dataset.loanQty)].qty = parseFloat(el.value) || 0; }; });
  container.querySelectorAll('[data-loan-deposit]').forEach((el) => { el.onchange = () => { resLoanLines[Number(el.dataset.loanDeposit)].depositAmount = parseFloat(el.value) || 0; }; });
  container.querySelectorAll('[data-loan-rm]').forEach((el) => { el.onclick = () => { resLoanLines.splice(Number(el.dataset.loanRm), 1); renderResLoanLines(); }; });
}

// ---------- Printing (reuses pos.js's buildReceiptHtml/openPrintWindow/qrCodeDataUrl) ----------
async function printResInvoice(invoiceId, pageSize) {
  if (!invoiceId) return;
  const inv = await Api.get(`/pos/invoices/${invoiceId}`);
  const qrImgSrc = qrCodeDataUrl(inv.qr_base64);
  openPrintWindow(buildReceiptHtml(inv, qrImgSrc, true), pageSize);
}

function printResVoucher(pageSize) {
  const r = resCurrent;
  const itemsHtml = r.lines.map((l) => `<div class="r-row"><span>${escapeHtml(l.item_name)} × ${l.qty}</span><span>${money(l.qty * l.unit_price)}</span></div>
    ${l.customization_note ? `<div style="font-size:11px; color:#555; padding-right:8px;">↳ ${escapeHtml(l.customization_note)}</div>` : ''}`).join('');
  const body = `
    <h3>${escapeHtml(companyCache?.name || 'منشأتي')}</h3>
    <div class="r-sub">سند حجز</div>
    <div class="r-line"></div>
    <div class="r-row"><span>رقم الحجز</span><span>${escapeHtml(r.reservation_no)}</span></div>
    <div class="r-row"><span>العميل</span><span>${escapeHtml(r.customer_name || '')}</span></div>
    <div class="r-row"><span>المناسبة</span><span>${escapeHtml(r.event_type || '—')}</span></div>
    <div class="r-row"><span>تاريخ المناسبة</span><span>${r.event_at ? new Date(r.event_at).toLocaleString('ar-SA') : '—'}</span></div>
    <div class="r-row"><span>التسليم/الاستلام</span><span>${r.delivery_at ? new Date(r.delivery_at).toLocaleString('ar-SA') : '—'}</span></div>
    <div class="r-row"><span>المكان</span><span>${escapeHtml(r.delivery_location || '—')}</span></div>
    <div class="r-line"></div>
    ${itemsHtml}
    <div class="r-line"></div>
    <div class="r-row"><span>الإجمالي</span><span>${money(r.total)}</span></div>
    <div class="r-row"><span>المدفوع</span><span>${money(r.depositsPaid)}</span></div>
    <div class="r-row" style="font-weight:700;"><span>المتبقي</span><span>${money(Math.max(0, Number(r.total) - Number(r.depositsPaid)))}</span></div>
    ${r.note ? `<div class="r-line"></div><div class="r-row"><span>ملاحظة</span></div><div>${escapeHtml(r.note)}</div>` : ''}
    <div class="r-footer">شكراً لثقتكم</div>`;
  openPrintWindow(body, pageSize);
}

function printResInsuranceReceipt(refund, pageSize) {
  const r = resCurrent;
  const loanedHtml = r.loanedItems.map((l) => `<div class="r-row"><span>${escapeHtml(l.item_name)}</span><span>مُرجَع ${l.qty_returned} / تالف ${l.qty_damaged} / مفقود ${l.qty_lost}</span></div>`).join('');
  const body = `
    <h3>${escapeHtml(companyCache?.name || 'منشأتي')}</h3>
    <div class="r-sub">إيصال تأمين معدّات مستعارة</div>
    <div class="r-line"></div>
    <div class="r-row"><span>رقم الحجز</span><span>${escapeHtml(r.reservation_no)}</span></div>
    <div class="r-row"><span>العميل</span><span>${escapeHtml(r.customer_name || '')}</span></div>
    <div class="r-line"></div>
    ${loanedHtml}
    <div class="r-line"></div>
    <div class="r-row"><span>المُسترَد للعميل</span><span>${money(refund.refund_amount)}</span></div>
    <div class="r-row"><span>المُحتجَز (تالف/مفقود)</span><span>${money(refund.retained_amount)}</span></div>
    <div class="r-footer">شكراً لثقتكم</div>`;
  openPrintWindow(body, pageSize);
}

// ---------- Outstanding loans ----------
async function renderResLoans() {
  const rows = await Api.get('/reservations/loans/outstanding');
  const columns = [{ key: 'reservation_no', label: 'الحجز' }, { key: 'customer_name', label: 'العميل' }, { key: 'item_name', label: 'الصنف' },
    { key: 'qty_loaned', label: 'الكمية' }, { key: 'deposit_amount', label: 'التأمين' }, { key: 'loaned_at', label: 'تاريخ الاستعارة' }];
  renderExportButtons('resLoansExport', () => ({
    title: 'التأمينات القائمة (معدّات خارج المنشأة)', columns,
    rows: rows.map((r) => ({ ...r, deposit_amount: Number(r.deposit_amount).toFixed(2), loaned_at: new Date(r.loaned_at).toLocaleString('ar-SA') })),
  }));
  const wrap = document.getElementById('resLoansWrap');
  if (rows.length === 0) { wrap.innerHTML = '<div class="empty-note">لا توجد معدّات خارج المنشأة حالياً</div>'; return; }
  wrap.innerHTML = `<table><thead><tr><th>الحجز</th><th>العميل</th><th>الصنف</th><th>الكمية</th><th>التأمين</th><th>تاريخ الاستعارة</th><th></th></tr></thead><tbody>${
    rows.map((r) => `<tr><td class="mono">${escapeHtml(r.reservation_no)}</td><td>${escapeHtml(r.customer_name)}</td><td>${escapeHtml(r.item_name)}</td>
      <td>${r.qty_loaned}</td><td class="mono">${money(r.deposit_amount)}</td><td>${new Date(r.loaned_at).toLocaleDateString('ar-SA')}</td>
      <td><button class="btn btn-outline btn-sm" data-res-open="${r.reservation_id}">فتح الحجز</button></td></tr>`).join('')
  }</tbody></table>`;
  wrap.querySelectorAll('[data-res-open]').forEach((btn) => { btn.onclick = () => { openResSub('list'); openResDetail(btn.dataset.resOpen); }; });
}

// ---------- Reports ----------
document.getElementById('resRepLoadBtn').onclick = async () => {
  const date = document.getElementById('resRepDate').value;
  const rows = await Api.get(`/reservations?date=${date}`);
  const listColumns = [{ key: 'reservation_no', label: 'الحجز' }, { key: 'customer_name', label: 'العميل' }, { key: 'status', label: 'الحالة' },
    { key: 'total', label: 'الإجمالي' }, { key: 'delivery_at', label: 'التسليم' }];
  const listRows = rows.map((r) => ({ ...r, status: RES_STATUS_LABELS[r.status] || r.status, total: Number(r.total).toFixed(2), delivery_at: r.delivery_at ? new Date(r.delivery_at).toLocaleString('ar-SA') : '' }));
  document.getElementById('resRepListWrap').innerHTML = listRows.length === 0 ? '<div class="empty-note">لا توجد بيانات</div>' :
    `<table><thead><tr>${listColumns.map((c) => `<th>${escapeHtml(c.label)}</th>`).join('')}</tr></thead><tbody>${
      listRows.map((r) => `<tr>${listColumns.map((c) => `<td>${escapeHtml(String(r[c.key]))}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
  renderExportButtons('resRepListExport', () => ({ title: `الحجوزات - ${date}`, subtitle: `التاريخ: ${date}`, columns: listColumns, rows: listRows }));

  const depositRows = await Promise.all(rows.filter((r) => !['delivered', 'cancelled'].includes(r.status)).map(async (r) => {
    const full = await Api.get(`/reservations/${r.id}`);
    return { reservation_no: r.reservation_no, customer_name: r.customer_name, total: Number(r.total).toFixed(2), paid: Number(full.depositsPaid).toFixed(2), remaining: Math.max(0, Number(r.total) - Number(full.depositsPaid)).toFixed(2), delivery_at: r.delivery_at ? new Date(r.delivery_at).toLocaleString('ar-SA') : '' };
  }));
  const depColumns = [{ key: 'reservation_no', label: 'الحجز' }, { key: 'customer_name', label: 'العميل' }, { key: 'total', label: 'الإجمالي' },
    { key: 'paid', label: 'المدفوع' }, { key: 'remaining', label: 'المتبقي' }, { key: 'delivery_at', label: 'التسليم' }];
  document.getElementById('resRepDepositsWrap').innerHTML = depositRows.length === 0 ? '<div class="empty-note">لا توجد بيانات</div>' :
    `<table><thead><tr>${depColumns.map((c) => `<th>${escapeHtml(c.label)}</th>`).join('')}</tr></thead><tbody>${
      depositRows.map((r) => `<tr>${depColumns.map((c) => `<td>${escapeHtml(String(r[c.key]))}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
  renderExportButtons('resRepDepositsExport', () => ({ title: `الدفعات المقدمة المستحقة التسليم - ${date}`, subtitle: `التاريخ: ${date}`, columns: depColumns, rows: depositRows }));
};

// ---------- Settings (cancellation policy) ----------
async function renderResSettings() {
  const company = await Api.get('/settings/company');
  document.getElementById('resPolicySelect').value = company.reservation_cancellation_policy || 'partial_refund';
  document.getElementById('resForfeitPercent').value = company.reservation_cancellation_forfeit_percent ?? 50;
  document.getElementById('resAlertHours').value = company.reservation_unpaid_alert_hours ?? 48;
}
document.getElementById('resSettingsSaveBtn').onclick = async () => {
  const msg = document.getElementById('resSettingsMsg');
  try {
    await Api.put('/settings/reservations', {
      cancellationPolicy: document.getElementById('resPolicySelect').value,
      cancellationForfeitPercent: parseFloat(document.getElementById('resForfeitPercent').value) || 0,
      unpaidAlertHours: parseFloat(document.getElementById('resAlertHours').value) || 48,
    });
    msg.className = 'msg ok'; msg.textContent = '✓ تم حفظ الإعدادات'; msg.style.display = 'block';
  } catch (err) { msg.className = 'msg err'; msg.textContent = err.message; msg.style.display = 'block'; }
};
