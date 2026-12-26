// الدورة المستندية الكاملة للموردين — عروض أسعار ← طلب شراء داخلي ← أمر شراء ← فاتورة
// مشتريات ← مردود مشتريات ← سند صرف/سداد. كل شاشة هنا تملأ لوحة settingsTree الخاصة بها
// (sp-supp-...، انظر index.html) ديناميكياً، بنفس أسلوب #rp-generic في شجرة التقارير، بدل
// تكرار نفس بنية HTML ست مرات. يتحدث كل شيء هنا إلى backend/src/routes/purchase*.js.

const PC_STATUS_LABELS = {
  draft: 'مسودة', sent: 'مُرسل', closed: 'مغلق', cancelled: 'ملغى',
  approved: 'معتمد', rejected: 'مرفوض', converted: 'مُحوَّل',
  partially_invoiced: 'مفوتر جزئياً', invoiced: 'مفوتر بالكامل',
  posted: 'مُرحَّل', received: 'مستلم', selected: 'مُختار', accepted: 'مقبول',
  credit_to_balance: 'خصم من رصيد المورّد', cash_refund: 'استرداد نقدي/بنكي',
};
const PC_TAX_LABELS = { subject: 'خاضع 15%', zero_rated: 'صفري', exempt: 'معفى' };
function pcLabel(s) { return PC_STATUS_LABELS[s] || s || ''; }
function pcBadge(s) { return `<span class="badge">${escapeHtml(pcLabel(s))}</span>`; }
function pcMsg(el, ok, text) { el.className = 'msg ' + (ok ? 'ok' : 'err'); el.textContent = (ok ? '✓ ' : '') + text; el.style.display = 'block'; }
function pcDash(v) { return v == null || v === '' ? '—' : escapeHtml(String(v)); }

async function pcLoadItems() { return Api.get('/inventory/items'); }
async function pcLoadWarehouses() { return Api.get('/inventory/warehouses'); }
async function pcLoadSuppliers() { return Api.get('/suppliers'); }

function pcItemOptionsHtml(items, selectedId) {
  return '<option value="">اختر صنفاً...</option>' + items.map((it) => `<option value="${it.id}" ${it.id === selectedId ? 'selected' : ''}>${escapeHtml(it.name)}${it.sku ? ' — ' + escapeHtml(it.sku) : ''}</option>`).join('');
}
function pcWarehouseOptionsHtml(warehouses, selectedId) {
  return '<option value="">بلا تحديد</option>' + warehouses.map((w) => `<option value="${w.id}" ${w.id === selectedId ? 'selected' : ''}>${escapeHtml(w.name)}</option>`).join('');
}
function pcSupplierOptionsHtml(suppliers, selectedId) {
  return '<option value="">اختر مورّداً...</option>' + suppliers.map((s) => `<option value="${s.id}" ${s.id === selectedId ? 'selected' : ''}>${escapeHtml(s.name)}${s.code ? ' (' + escapeHtml(s.code) + ')' : ''}</option>`).join('');
}
function pcTaxOptionsHtml(selected) {
  return Object.keys(PC_TAX_LABELS).map((k) => `<option value="${k}" ${k === selected ? 'selected' : ''}>${PC_TAX_LABELS[k]}</option>`).join('');
}

/** Renders one line-items editor table into `tbody`. `lines` is the live array (mutated in
 * place by field edits via oninput/onchange — NOT re-rendered per keystroke, which would lose
 * focus; only add/remove a row re-renders the whole table). `opts.withPrice/withDiscount/
 * withTax` toggle which columns appear; `opts.readOnlyQty` locks qty (used for a return whose
 * lines are inherited from a source invoice line); `opts.maxQtyFn(line)` optionally caps qty. */
function pcRenderLineEditor(tbodyId, lines, items, opts, onChange) {
  const tbody = document.getElementById(tbodyId);
  tbody.innerHTML = lines.map((line, idx) => `
    <tr>
      <td><select data-f="itemId" data-i="${idx}" style="min-width:160px;">${pcItemOptionsHtml(items, line.itemId)}</select></td>
      <td><input type="number" step="0.001" min="0" style="width:85px;" data-f="qty" data-i="${idx}" value="${line.qty ?? ''}" ${opts.readOnlyQty ? 'disabled' : ''}></td>
      ${opts.withPrice ? `<td><input type="number" step="0.01" min="0" style="width:95px;" data-f="unitPrice" data-i="${idx}" value="${line.unitPrice ?? ''}"></td>` : ''}
      ${opts.withDiscount ? `<td><input type="number" step="0.01" min="0" max="100" style="width:65px;" data-f="discountPercent" data-i="${idx}" value="${line.discountPercent ?? 0}"></td>` : ''}
      ${opts.withTax ? `<td><select data-f="taxStatus" data-i="${idx}">${pcTaxOptionsHtml(line.taxStatus || 'subject')}</select></td>` : ''}
      ${opts.extraCol ? `<td>${opts.extraCol(line)}</td>` : ''}
      <td><button type="button" class="btn" data-remove="${idx}" style="color:#B3261E;">حذف</button></td>
    </tr>`).join('') || `<tr><td colspan="8" style="color:var(--muted); text-align:center;">لا توجد أصناف بعد</td></tr>`;

  tbody.querySelectorAll('[data-f]').forEach((el) => {
    el.oninput = el.tagName === 'SELECT' ? null : () => {
      const i = Number(el.dataset.i), f = el.dataset.f;
      lines[i][f] = ['qty', 'unitPrice', 'discountPercent'].includes(f) ? Number(el.value) : el.value;
    };
    el.onchange = () => {
      const i = Number(el.dataset.i), f = el.dataset.f;
      lines[i][f] = ['qty', 'unitPrice', 'discountPercent'].includes(f) ? Number(el.value) : el.value;
      if (onChange) onChange(lines, i, f);
    };
  });
  tbody.querySelectorAll('[data-remove]').forEach((el) => {
    el.onclick = () => { lines.splice(Number(el.dataset.remove), 1); pcRenderLineEditor(tbodyId, lines, items, opts, onChange); };
  });
}

/** Shared مرفقات widget for any of the 5 real documents — docType/apiBase must match the
 * mountAttachmentRoutes() call on that document's own backend route file. */
function pcAttachmentsHtml(idPrefix) {
  return `
    <div class="field-row" style="margin-top:14px; align-items:flex-end;">
      <div class="field"><label>إضافة مرفق</label><input type="file" id="${idPrefix}FileInput"></div>
      <button class="btn" id="${idPrefix}UploadBtn">رفع</button>
    </div>
    <div id="${idPrefix}List" style="margin-top:6px;"></div>
    <div id="${idPrefix}Msg" class="msg" style="display:none; margin-top:6px;"></div>`;
}
function pcRenderAttachmentsList(idPrefix, apiBase, docId, attachments, reload) {
  document.getElementById(idPrefix + 'List').innerHTML = (attachments || []).map((a) => `
    <div style="display:flex; align-items:center; gap:8px; padding:3px 0;">
      <span style="flex:1;">${escapeHtml(a.file_name)}</span>
      <span style="color:var(--muted); font-size:12px;">${a.uploaded_at ? String(a.uploaded_at).slice(0, 10) : ''}</span>
      <button class="btn" data-del-att="${a.id}" style="color:#B3261E;">حذف</button>
    </div>`).join('') || '<div style="color:var(--muted); font-size:12.5px;">لا توجد مرفقات</div>';
  document.getElementById(idPrefix + 'List').querySelectorAll('[data-del-att]').forEach((btn) => {
    btn.onclick = async () => { if (!confirm('حذف هذا المرفق؟')) return; await Api.del(`${apiBase}/${docId}/attachments/${btn.dataset.delAtt}`); await reload(); };
  });
  const uploadBtn = document.getElementById(idPrefix + 'UploadBtn');
  uploadBtn.onclick = async () => {
    const input = document.getElementById(idPrefix + 'FileInput');
    const file = input.files[0];
    const msg = document.getElementById(idPrefix + 'Msg');
    if (!file) return;
    try {
      const dataUrl = await fileToDataUrl(file);
      await Api.post(`${apiBase}/${docId}/attachments`, { fileName: file.name, fileDataBase64: dataUrl });
      input.value = '';
      pcMsg(msg, true, 'تم رفع المرفق');
      await reload();
    } catch (err) { pcMsg(msg, false, err.message); }
  };
}

function pcPrintSection(containerSelector) {
  const w = window.open('', '_blank');
  w.document.write(`<html dir="rtl"><head><meta charset="utf-8"><title>طباعة</title>
    <style>body{font-family:Tahoma,Arial,sans-serif; padding:20px;} table{width:100%; border-collapse:collapse;} td,th{border:1px solid #ccc; padding:6px; font-size:13px;}</style>
    </head><body>${document.querySelector(containerSelector).innerHTML}</body></html>`);
  w.document.close();
  w.focus();
  setTimeout(() => w.print(), 300);
}

// ============================================================================================
// 1) عروض أسعار الموردين — طلب عرض سعر (RFQ) + عروض الموردين + مقارنة + اختيار + تحويل لأمر شراء
// ============================================================================================
let pqrLines = [];
let pqrCurrent = null;

async function renderPurchaseQuoteRequestsPanel() {
  const panel = document.getElementById('sp-supp-quote-requests');
  panel.innerHTML = `
    <div class="panel-header"><h2>عروض أسعار الموردين</h2></div>
    <div class="form-card">
      <div class="field-row">
        <div class="field"><label>الحالة</label><select id="pqrStatusFilter"><option value="">الكل</option><option value="draft">مسودة</option><option value="sent">مُرسل</option><option value="closed">مغلق</option><option value="cancelled">ملغى</option></select></div>
        <div class="field"><label>من</label><input type="date" id="pqrFromFilter"></div>
        <div class="field"><label>إلى</label><input type="date" id="pqrToFilter"></div>
        <button class="btn" id="pqrApplyFilterBtn" style="align-self:flex-end;">تطبيق</button>
        <button class="btn btn-blue" id="pqrNewBtn" style="align-self:flex-end; margin-right:auto;">+ طلب عرض سعر جديد</button>
      </div>
      <div id="pqrListMsg" class="msg" style="display:none;"></div>
      <table><thead><tr><th>الرقم</th><th>التاريخ</th><th>الحالة</th><th></th></tr></thead><tbody id="pqrTableBody"></tbody></table>
    </div>
    <div id="pqrFormCard" class="form-card" style="display:none;"></div>`;
  document.getElementById('pqrStatusFilter').onchange = loadPqrList;
  document.getElementById('pqrApplyFilterBtn').onclick = loadPqrList;
  document.getElementById('pqrNewBtn').onclick = () => openPqrForm(null);
  await loadPqrList();
}
async function loadPqrList() {
  const params = new URLSearchParams();
  const status = document.getElementById('pqrStatusFilter').value; if (status) params.set('status', status);
  const from = document.getElementById('pqrFromFilter').value; if (from) params.set('from', from);
  const to = document.getElementById('pqrToFilter').value; if (to) params.set('to', to);
  try {
    const rows = await Api.get('/purchase-quote-requests' + (params.toString() ? '?' + params : ''));
    document.getElementById('pqrTableBody').innerHTML = rows.map((r) => `
      <tr><td>${escapeHtml(r.number)}</td><td>${r.request_date}</td><td>${pcBadge(r.status)}</td>
      <td><button class="btn" onclick="openPqrForm('${r.id}')">فتح</button></td></tr>`).join('') || '<tr><td colspan="4" style="text-align:center; color:var(--muted);">لا توجد طلبات</td></tr>';
  } catch (err) { pcMsg(document.getElementById('pqrListMsg'), false, err.message); }
}
async function openPqrForm(id) {
  const card = document.getElementById('pqrFormCard');
  card.style.display = 'block';
  if (!id) {
    pqrCurrent = null; pqrLines = [{ itemId: '', qty: 1 }];
    const [items, warehouses] = await Promise.all([pcLoadItems(), pcLoadWarehouses()]);
    card.innerHTML = `
      <h3>طلب عرض سعر جديد</h3>
      <div class="field-row">
        <div class="field"><label>تاريخ الطلب</label><input type="date" id="pqrDate" value="${todayISO()}"></div>
        <div class="field"><label>المستودع/الفرع</label><select id="pqrWarehouse">${pcWarehouseOptionsHtml(warehouses)}</select></div>
        <div class="field"><label>مطلوب بحلول</label><input type="date" id="pqrNeededBy"></div>
      </div>
      <div class="field"><label>ملاحظات</label><input id="pqrNote"></div>
      <table><thead><tr><th>الصنف</th><th>الكمية</th><th></th></tr></thead><tbody id="pqrLinesBody"></tbody></table>
      <button type="button" class="btn" id="pqrAddLineBtn">+ إضافة صنف</button>
      <div style="margin-top:12px; display:flex; gap:8px;"><button class="btn btn-blue" id="pqrSaveBtn">حفظ</button><button class="btn" id="pqrCancelFormBtn">إغلاق</button></div>
      <div id="pqrFormMsg" class="msg" style="display:none; margin-top:8px;"></div>`;
    pcRenderLineEditor('pqrLinesBody', pqrLines, items, {});
    document.getElementById('pqrAddLineBtn').onclick = () => { pqrLines.push({ itemId: '', qty: 1 }); pcRenderLineEditor('pqrLinesBody', pqrLines, items, {}); };
    document.getElementById('pqrSaveBtn').onclick = saveNewPqr;
    document.getElementById('pqrCancelFormBtn').onclick = () => { card.style.display = 'none'; };
    return;
  }
  const detail = await Api.get(`/purchase-quote-requests/${id}`);
  pqrCurrent = detail;
  const items = await pcLoadItems();
  const suppliers = await pcLoadSuppliers();
  card.innerHTML = `
    <h3>طلب عرض سعر ${escapeHtml(detail.number)} — ${pcBadge(detail.status)}</h3>
    <div class="printable-report">
      <p>التاريخ: ${detail.request_date}${detail.needed_by_date ? ' — مطلوب بحلول: ' + detail.needed_by_date : ''}</p>
      <table><thead><tr><th>الصنف</th><th>الكمية</th></tr></thead><tbody>
        ${detail.lines.map((l) => `<tr><td>${escapeHtml(l.item_name)}</td><td>${l.qty}</td></tr>`).join('')}
      </tbody></table>
    </div>
    <div style="display:flex; gap:8px; margin:10px 0;">
      ${detail.status === 'draft' ? `<button class="btn" id="pqrSendBtn">إرسال</button>` : ''}
      ${!['closed', 'cancelled'].includes(detail.status) ? `<button class="btn" id="pqrCancelBtn" style="color:#B3261E;">إلغاء الطلب</button>` : ''}
      <button class="btn" id="pqrPrintBtn">🖨 طباعة</button>
      <button class="btn" id="pqrCloseFormBtn" style="margin-right:auto;">إغلاق</button>
    </div>

    <h4>عروض أسعار الموردين المستلمة (مقارنة جنباً لجنب)</h4>
    <table><thead><tr><th>المورّد</th><th>الحالة</th>${detail.lines.map((l) => `<th>${escapeHtml(l.item_name)}</th>`).join('')}<th>الإجمالي</th><th></th></tr></thead>
      <tbody>${detail.quotes.map((q) => `
        <tr><td>${escapeHtml(q.supplier_name)}</td><td>${pcBadge(q.status)}</td>
          ${detail.lines.map((l) => { const ql = q.lines.find((x) => x.item_id === l.item_id); return `<td>${ql ? money(ql.line_total) : '—'}</td>`; }).join('')}
          <td>${money(q.lines.reduce((s, x) => s + x.line_total, 0))}</td>
          <td>${q.status === 'received' ? `<button class="btn" onclick="selectPqrQuote('${q.id}')">اختيار</button>` : ''}${q.status === 'selected' ? `<button class="btn btn-blue" onclick="convertPqrQuoteToPO('${q.id}')">تحويل لأمر شراء</button>` : ''}</td>
        </tr>`).join('') || `<tr><td colspan="${detail.lines.length + 4}" style="text-align:center; color:var(--muted);">لا توجد عروض مستلمة بعد</td></tr>`}
      </tbody></table>

    <h4 style="margin-top:14px;">تسجيل عرض سعر مورّد</h4>
    <div class="field-row">
      <div class="field"><label>المورّد</label><select id="pqrQuoteSupplier">${pcSupplierOptionsHtml(suppliers)}</select></div>
      <div class="field"><label>تاريخ العرض</label><input type="date" id="pqrQuoteDate" value="${todayISO()}"></div>
      <div class="field"><label>ساري حتى</label><input type="date" id="pqrQuoteValidUntil"></div>
    </div>
    <table><thead><tr><th>الصنف</th><th>الكمية</th><th>سعر الوحدة</th><th>خصم %</th><th>الضريبة</th></tr></thead>
      <tbody>${detail.lines.map((l, i) => `
        <tr><td>${escapeHtml(l.item_name)}</td><td><input type="hidden" id="pqrQL_item_${i}" value="${l.item_id}"><input type="number" id="pqrQL_qty_${i}" value="${l.qty}" style="width:70px;"></td>
          <td><input type="number" step="0.01" id="pqrQL_price_${i}" style="width:90px;"></td>
          <td><input type="number" step="0.01" id="pqrQL_disc_${i}" value="0" style="width:60px;"></td>
          <td><select id="pqrQL_tax_${i}">${pcTaxOptionsHtml('subject')}</select></td></tr>`).join('')}
      </tbody></table>
    <input type="hidden" id="pqrQuoteLineCount" value="${detail.lines.length}">
    <button class="btn btn-blue" id="pqrSubmitQuoteBtn" style="margin-top:8px;">تسجيل العرض</button>
    <div id="pqrFormMsg" class="msg" style="display:none; margin-top:8px;"></div>

    <h4 style="margin-top:14px;">المرفقات</h4>
    ${pcAttachmentsHtml('pqrAtt')}`;

  document.getElementById('pqrCloseFormBtn').onclick = () => { card.style.display = 'none'; loadPqrList(); };
  document.getElementById('pqrPrintBtn').onclick = () => pcPrintSection('#pqrFormCard .printable-report');
  if (document.getElementById('pqrSendBtn')) document.getElementById('pqrSendBtn').onclick = async () => { await Api.post(`/purchase-quote-requests/${id}/send`); openPqrForm(id); };
  if (document.getElementById('pqrCancelBtn')) document.getElementById('pqrCancelBtn').onclick = async () => { if (confirm('إلغاء هذا الطلب؟')) { await Api.post(`/purchase-quote-requests/${id}/cancel`); openPqrForm(id); } };
  document.getElementById('pqrSubmitQuoteBtn').onclick = async () => {
    const msg = document.getElementById('pqrFormMsg');
    const n = Number(document.getElementById('pqrQuoteLineCount').value);
    const lines = [];
    for (let i = 0; i < n; i++) {
      const itemId = document.getElementById(`pqrQL_item_${i}`).value;
      const qty = Number(document.getElementById(`pqrQL_qty_${i}`).value);
      const unitPrice = Number(document.getElementById(`pqrQL_price_${i}`).value) || 0;
      if (qty > 0) lines.push({ itemId, qty, unitPrice, discountPercent: Number(document.getElementById(`pqrQL_disc_${i}`).value) || 0, taxStatus: document.getElementById(`pqrQL_tax_${i}`).value });
    }
    try {
      await Api.post(`/purchase-quote-requests/${id}/quotes`, { supplierEntityId: document.getElementById('pqrQuoteSupplier').value, quoteDate: document.getElementById('pqrQuoteDate').value, validUntil: document.getElementById('pqrQuoteValidUntil').value || undefined, lines });
      pcMsg(msg, true, 'تم تسجيل عرض السعر');
      openPqrForm(id);
    } catch (err) { pcMsg(msg, false, err.message); }
  };
  pcRenderAttachmentsList('pqrAtt', '/purchase-quote-requests', id, detail.attachments, () => openPqrForm(id));
}
async function saveNewPqr() {
  const msg = document.getElementById('pqrFormMsg');
  const validLines = pqrLines.filter((l) => l.itemId && Number(l.qty) > 0);
  if (validLines.length === 0) { pcMsg(msg, false, 'أضف صنفاً واحداً على الأقل'); return; }
  try {
    const created = await Api.post('/purchase-quote-requests', { requestDate: document.getElementById('pqrDate').value, neededByDate: document.getElementById('pqrNeededBy').value || undefined, warehouseId: document.getElementById('pqrWarehouse').value || undefined, note: document.getElementById('pqrNote').value || undefined, lines: validLines });
    await loadPqrList();
    openPqrForm(created.id);
  } catch (err) { pcMsg(msg, false, err.message); }
}
async function selectPqrQuote(quoteId) { await Api.post(`/purchase-quote-requests/quotes/${quoteId}/select`); openPqrForm(pqrCurrent.id); }
async function convertPqrQuoteToPO(quoteId) {
  if (!confirm('تحويل هذا العرض إلى أمر شراء؟')) return;
  const order = await Api.post(`/purchase-orders/from-quote/${quoteId}`);
  alert(`تم إنشاء أمر الشراء ${order.number}`);
  openPqrForm(pqrCurrent.id);
}

// ============================================================================================
// 2) طلب الشراء الداخلي (requisitions)
// ============================================================================================
let reqLines = [];
async function renderPurchaseRequisitionsPanel() {
  const panel = document.getElementById('sp-supp-requisitions');
  panel.innerHTML = `
    <div class="panel-header"><h2>طلبات الشراء الداخلية</h2></div>
    <div class="form-card">
      <div class="field-row">
        <div class="field"><label>الحالة</label><select id="reqStatusFilter"><option value="">الكل</option><option value="draft">مسودة</option><option value="approved">معتمد</option><option value="rejected">مرفوض</option><option value="converted">مُحوَّل</option><option value="cancelled">ملغى</option></select></div>
        <div class="field"><label>من</label><input type="date" id="reqFromFilter"></div>
        <div class="field"><label>إلى</label><input type="date" id="reqToFilter"></div>
        <button class="btn" id="reqApplyFilterBtn" style="align-self:flex-end;">تطبيق</button>
        <button class="btn btn-blue" id="reqNewBtn" style="align-self:flex-end; margin-right:auto;">+ طلب شراء داخلي جديد</button>
      </div>
      <div id="reqListMsg" class="msg" style="display:none;"></div>
      <table><thead><tr><th>الرقم</th><th>التاريخ</th><th>المستودع</th><th>الحالة</th><th></th></tr></thead><tbody id="reqTableBody"></tbody></table>
    </div>
    <div id="reqFormCard" class="form-card" style="display:none;"></div>`;
  document.getElementById('reqStatusFilter').onchange = loadReqList;
  document.getElementById('reqApplyFilterBtn').onclick = loadReqList;
  document.getElementById('reqNewBtn').onclick = () => openReqForm(null);
  await loadReqList();
}
async function loadReqList() {
  const params = new URLSearchParams();
  const status = document.getElementById('reqStatusFilter').value; if (status) params.set('status', status);
  const from = document.getElementById('reqFromFilter').value; if (from) params.set('from', from);
  const to = document.getElementById('reqToFilter').value; if (to) params.set('to', to);
  try {
    const rows = await Api.get('/purchase-requisitions' + (params.toString() ? '?' + params : ''));
    document.getElementById('reqTableBody').innerHTML = rows.map((r) => `
      <tr><td>${escapeHtml(r.number)}</td><td>${r.request_date}</td><td>${pcDash(r.warehouse_id)}</td><td>${pcBadge(r.status)}</td>
      <td><button class="btn" onclick="openReqForm('${r.id}')">فتح</button></td></tr>`).join('') || '<tr><td colspan="5" style="text-align:center; color:var(--muted);">لا توجد طلبات</td></tr>';
  } catch (err) { pcMsg(document.getElementById('reqListMsg'), false, err.message); }
}
async function openReqForm(id) {
  const card = document.getElementById('reqFormCard');
  card.style.display = 'block';
  const [items, warehouses] = await Promise.all([pcLoadItems(), pcLoadWarehouses()]);
  if (!id) {
    reqLines = [{ itemId: '', qty: 1 }];
    card.innerHTML = `
      <h3>طلب شراء داخلي جديد</h3>
      <div class="field-row">
        <div class="field"><label>التاريخ</label><input type="date" id="reqDate" value="${todayISO()}"></div>
        <div class="field"><label>المستودع/الفرع الطالب</label><select id="reqWarehouse">${pcWarehouseOptionsHtml(warehouses)}</select></div>
        <div class="field"><label>مطلوب بحلول</label><input type="date" id="reqNeededBy"></div>
      </div>
      <div class="field"><label>ملاحظات</label><input id="reqNote"></div>
      <table><thead><tr><th>الصنف</th><th>الكمية</th><th></th></tr></thead><tbody id="reqLinesBody"></tbody></table>
      <button type="button" class="btn" id="reqAddLineBtn">+ إضافة صنف</button>
      <div style="margin-top:12px; display:flex; gap:8px;"><button class="btn btn-blue" id="reqSaveBtn">حفظ</button><button class="btn" id="reqCancelFormBtn">إغلاق</button></div>
      <div id="reqFormMsg" class="msg" style="display:none; margin-top:8px;"></div>`;
    pcRenderLineEditor('reqLinesBody', reqLines, items, {});
    document.getElementById('reqAddLineBtn').onclick = () => { reqLines.push({ itemId: '', qty: 1 }); pcRenderLineEditor('reqLinesBody', reqLines, items, {}); };
    document.getElementById('reqSaveBtn').onclick = async () => {
      const msg = document.getElementById('reqFormMsg');
      const validLines = reqLines.filter((l) => l.itemId && Number(l.qty) > 0);
      if (validLines.length === 0) { pcMsg(msg, false, 'أضف صنفاً واحداً على الأقل'); return; }
      try {
        const created = await Api.post('/purchase-requisitions', { requestDate: document.getElementById('reqDate').value, neededByDate: document.getElementById('reqNeededBy').value || undefined, warehouseId: document.getElementById('reqWarehouse').value || undefined, note: document.getElementById('reqNote').value || undefined, lines: validLines });
        await loadReqList(); openReqForm(created.id);
      } catch (err) { pcMsg(msg, false, err.message); }
    };
    document.getElementById('reqCancelFormBtn').onclick = () => { card.style.display = 'none'; };
    return;
  }
  const detail = await Api.get(`/purchase-requisitions/${id}`);
  card.innerHTML = `
    <h3>طلب شراء داخلي ${escapeHtml(detail.number)} — ${pcBadge(detail.status)}</h3>
    <div class="printable-report">
      <p>التاريخ: ${detail.request_date}${detail.needed_by_date ? ' — مطلوب بحلول: ' + detail.needed_by_date : ''}</p>
      <table><thead><tr><th>الصنف</th><th>الكمية</th></tr></thead><tbody>
        ${detail.lines.map((l) => `<tr><td>${escapeHtml(l.item_name)}</td><td>${l.qty}</td></tr>`).join('')}
      </tbody></table>
    </div>
    <div style="display:flex; gap:8px; margin:10px 0; flex-wrap:wrap;">
      ${detail.status === 'draft' && currentUser?.role === 'admin' ? `<button class="btn" id="reqApproveBtn">اعتماد</button><button class="btn" id="reqRejectBtn" style="color:#B3261E;">رفض</button>` : ''}
      ${detail.status === 'approved' ? `<button class="btn btn-blue" id="reqConvertBtn">تحويل إلى طلب عرض سعر</button>` : ''}
      ${!['converted', 'cancelled'].includes(detail.status) ? `<button class="btn" id="reqCancelDocBtn" style="color:#B3261E;">إلغاء الطلب</button>` : ''}
      <button class="btn" id="reqPrintBtn">🖨 طباعة</button>
      <button class="btn" id="reqCloseFormBtn" style="margin-right:auto;">إغلاق</button>
    </div>
    <h4>المرفقات</h4>
    ${pcAttachmentsHtml('reqAtt')}`;
  document.getElementById('reqCloseFormBtn').onclick = () => { card.style.display = 'none'; loadReqList(); };
  document.getElementById('reqPrintBtn').onclick = () => pcPrintSection('#reqFormCard .printable-report');
  if (document.getElementById('reqApproveBtn')) document.getElementById('reqApproveBtn').onclick = async () => { await Api.post(`/purchase-requisitions/${id}/approve`); openReqForm(id); };
  if (document.getElementById('reqRejectBtn')) document.getElementById('reqRejectBtn').onclick = async () => { if (confirm('رفض هذا الطلب؟')) { await Api.post(`/purchase-requisitions/${id}/reject`); openReqForm(id); } };
  if (document.getElementById('reqConvertBtn')) document.getElementById('reqConvertBtn').onclick = async () => {
    try { const rfq = await Api.post(`/purchase-requisitions/${id}/convert-to-quote-request`); alert(`تم إنشاء طلب عرض السعر ${rfq.number}`); openReqForm(id); }
    catch (err) { alert(err.message); }
  };
  if (document.getElementById('reqCancelDocBtn')) document.getElementById('reqCancelDocBtn').onclick = async () => { if (confirm('إلغاء هذا الطلب؟')) { await Api.post(`/purchase-requisitions/${id}/cancel`); openReqForm(id); } };
  pcRenderAttachmentsList('reqAtt', '/purchase-requisitions', id, detail.attachments, () => openReqForm(id));
}

// ============================================================================================
// 3) أمر الشراء
// ============================================================================================
let poLines = [];
async function renderPurchaseOrdersPanel() {
  const panel = document.getElementById('sp-supp-orders');
  const suppliers = await pcLoadSuppliers();
  panel.innerHTML = `
    <div class="panel-header"><h2>أوامر الشراء</h2></div>
    <div class="form-card">
      <div class="field-row">
        <div class="field"><label>الحالة</label><select id="poStatusFilter"><option value="">الكل</option><option value="draft">مسودة</option><option value="approved">معتمد</option><option value="partially_invoiced">مفوتر جزئياً</option><option value="invoiced">مفوتر بالكامل</option><option value="cancelled">ملغى</option></select></div>
        <div class="field"><label>المورّد</label><select id="poSupplierFilter">${pcSupplierOptionsHtml(suppliers).replace('اختر مورّداً...', 'الكل')}</select></div>
        <div class="field"><label>من</label><input type="date" id="poFromFilter"></div>
        <div class="field"><label>إلى</label><input type="date" id="poToFilter"></div>
        <button class="btn" id="poApplyFilterBtn" style="align-self:flex-end;">تطبيق</button>
        <button class="btn btn-blue" id="poNewBtn" style="align-self:flex-end; margin-right:auto;">+ أمر شراء جديد</button>
      </div>
      <div id="poListMsg" class="msg" style="display:none;"></div>
      <table><thead><tr><th>الرقم</th><th>التاريخ</th><th>المورّد</th><th>الإجمالي</th><th>الحالة</th><th></th></tr></thead><tbody id="poTableBody"></tbody><tfoot id="poTableFoot"></tfoot></table>
    </div>
    <div id="poFormCard" class="form-card" style="display:none;"></div>`;
  document.getElementById('poStatusFilter').onchange = loadPoList;
  document.getElementById('poSupplierFilter').onchange = loadPoList;
  document.getElementById('poApplyFilterBtn').onclick = loadPoList;
  document.getElementById('poNewBtn').onclick = () => openPoForm(null);
  await loadPoList();
}
async function loadPoList() {
  const params = new URLSearchParams();
  const status = document.getElementById('poStatusFilter').value; if (status) params.set('status', status);
  const supplierId = document.getElementById('poSupplierFilter').value; if (supplierId) params.set('supplierId', supplierId);
  const from = document.getElementById('poFromFilter').value; if (from) params.set('from', from);
  const to = document.getElementById('poToFilter').value; if (to) params.set('to', to);
  try {
    const rows = await Api.get('/purchase-orders' + (params.toString() ? '?' + params : ''));
    document.getElementById('poTableBody').innerHTML = rows.map((r) => `
      <tr><td>${escapeHtml(r.number)}</td><td>${r.order_date}</td><td>${escapeHtml(r.supplier_name)}</td><td>${money(r.total)}</td><td>${pcBadge(r.status)}</td>
      <td><button class="btn" onclick="openPoForm('${r.id}')">فتح</button></td></tr>`).join('') || '<tr><td colspan="6" style="text-align:center; color:var(--muted);">لا توجد أوامر</td></tr>';
    document.getElementById('poTableFoot').innerHTML = rows.length ? `<tr><td colspan="3"><strong>الإجمالي</strong></td><td class="mono"><strong>${money(rows.reduce((s, r) => s + r.total, 0))}</strong></td><td colspan="2"></td></tr>` : '';
  } catch (err) { pcMsg(document.getElementById('poListMsg'), false, err.message); }
}
async function openPoForm(id) {
  const card = document.getElementById('poFormCard');
  card.style.display = 'block';
  const [items, warehouses, suppliers] = await Promise.all([pcLoadItems(), pcLoadWarehouses(), pcLoadSuppliers()]);
  if (!id) {
    poLines = [{ itemId: '', qty: 1, unitPrice: 0, discountPercent: 0, taxStatus: 'subject' }];
    card.innerHTML = `
      <h3>أمر شراء جديد</h3>
      <div class="field-row">
        <div class="field"><label>المورّد</label><select id="poSupplier">${pcSupplierOptionsHtml(suppliers)}</select></div>
        <div class="field"><label>تاريخ الأمر</label><input type="date" id="poDate" value="${todayISO()}"></div>
        <div class="field"><label>موعد التوريد المتوقع</label><input type="date" id="poExpected"></div>
        <div class="field"><label>المستودع</label><select id="poWarehouse">${pcWarehouseOptionsHtml(warehouses)}</select></div>
      </div>
      <div class="field"><label>ملاحظات</label><input id="poNote"></div>
      <table><thead><tr><th>الصنف</th><th>الكمية</th><th>سعر الوحدة</th><th>خصم %</th><th>الضريبة</th><th></th></tr></thead><tbody id="poLinesBody"></tbody></table>
      <button type="button" class="btn" id="poAddLineBtn">+ إضافة صنف</button>
      <div style="margin-top:12px; display:flex; gap:8px;"><button class="btn btn-blue" id="poSaveBtn">حفظ</button><button class="btn" id="poCancelFormBtn">إغلاق</button></div>
      <div id="poFormMsg" class="msg" style="display:none; margin-top:8px;"></div>`;
    const opts = { withPrice: true, withDiscount: true, withTax: true };
    pcRenderLineEditor('poLinesBody', poLines, items, opts);
    document.getElementById('poAddLineBtn').onclick = () => { poLines.push({ itemId: '', qty: 1, unitPrice: 0, discountPercent: 0, taxStatus: 'subject' }); pcRenderLineEditor('poLinesBody', poLines, items, opts); };
    document.getElementById('poSaveBtn').onclick = async () => {
      const msg = document.getElementById('poFormMsg');
      const validLines = poLines.filter((l) => l.itemId && Number(l.qty) > 0);
      if (!document.getElementById('poSupplier').value) { pcMsg(msg, false, 'اختر المورّد'); return; }
      if (validLines.length === 0) { pcMsg(msg, false, 'أضف صنفاً واحداً على الأقل'); return; }
      try {
        const created = await Api.post('/purchase-orders', { supplierEntityId: document.getElementById('poSupplier').value, orderDate: document.getElementById('poDate').value, expectedDate: document.getElementById('poExpected').value || undefined, warehouseId: document.getElementById('poWarehouse').value || undefined, note: document.getElementById('poNote').value || undefined, lines: validLines });
        await loadPoList(); openPoForm(created.id);
      } catch (err) { pcMsg(msg, false, err.message); }
    };
    document.getElementById('poCancelFormBtn').onclick = () => { card.style.display = 'none'; };
    return;
  }
  const detail = await Api.get(`/purchase-orders/${id}`);
  card.innerHTML = `
    <h3>أمر شراء ${escapeHtml(detail.number)} — ${pcBadge(detail.status)}</h3>
    <div class="printable-report">
      <p>المورّد: ${escapeHtml(detail.supplier_name)} — التاريخ: ${detail.order_date}${detail.expected_date ? ' — موعد التوريد: ' + detail.expected_date : ''}</p>
      <table><thead><tr><th>الصنف</th><th>الكمية</th><th>المفوتر</th><th>المتبقي</th><th>سعر الوحدة</th><th>الإجمالي</th></tr></thead><tbody>
        ${detail.lines.map((l) => `<tr><td>${escapeHtml(l.item_name)}</td><td>${l.qty}</td><td>${l.invoiced_qty}</td><td>${l.remaining_qty}</td><td>${money(l.unit_price)}</td><td>${money(l.line_total)}</td></tr>`).join('')}
      </tbody></table>
      <p><strong>الإجمالي: ${money(detail.lines.reduce((s, l) => s + l.line_total, 0))}</strong></p>
    </div>
    <div style="display:flex; gap:8px; margin:10px 0; flex-wrap:wrap;">
      ${detail.status === 'draft' && currentUser?.role === 'admin' ? `<button class="btn" id="poApproveBtn">اعتماد</button>` : ''}
      ${['draft', 'approved'].includes(detail.status) ? `<button class="btn" id="poCancelDocBtn" style="color:#B3261E;">إلغاء الأمر</button>` : ''}
      ${['approved', 'partially_invoiced'].includes(detail.status) ? `<button class="btn btn-blue" id="poInvoiceBtn">إنشاء فاتورة مشتريات</button>` : ''}
      <button class="btn" id="poPrintBtn">🖨 طباعة</button>
      <button class="btn" id="poCloseFormBtn" style="margin-right:auto;">إغلاق</button>
    </div>
    <h4>المرفقات</h4>
    ${pcAttachmentsHtml('poAtt')}`;
  document.getElementById('poCloseFormBtn').onclick = () => { card.style.display = 'none'; loadPoList(); };
  document.getElementById('poPrintBtn').onclick = () => pcPrintSection('#poFormCard .printable-report');
  if (document.getElementById('poApproveBtn')) document.getElementById('poApproveBtn').onclick = async () => { await Api.post(`/purchase-orders/${id}/approve`); openPoForm(id); };
  if (document.getElementById('poCancelDocBtn')) document.getElementById('poCancelDocBtn').onclick = async () => { if (confirm('إلغاء هذا الأمر؟')) { try { await Api.post(`/purchase-orders/${id}/cancel`); openPoForm(id); } catch (err) { alert(err.message); } } };
  if (document.getElementById('poInvoiceBtn')) document.getElementById('poInvoiceBtn').onclick = async () => {
    try { const inv = await Api.post(`/purchase-invoices/from-order/${id}`, {}); alert('تم إنشاء فاتورة مشتريات (مسودة) — افتحها من شاشة فواتير المشتريات لترحيلها'); openPoForm(id); }
    catch (err) { alert(err.message); }
  };
  pcRenderAttachmentsList('poAtt', '/purchase-orders', id, detail.attachments, () => openPoForm(id));
}

// ============================================================================================
// 4) فاتورة المشتريات
// ============================================================================================
let invLines = [];
async function renderPurchaseInvoicesPanel() {
  const panel = document.getElementById('sp-supp-invoices');
  const suppliers = await pcLoadSuppliers();
  panel.innerHTML = `
    <div class="panel-header"><h2>فواتير المشتريات</h2></div>
    <div class="form-card">
      <div class="field-row">
        <div class="field"><label>الحالة</label><select id="invStatusFilter"><option value="">الكل</option><option value="draft">مسودة</option><option value="posted">مُرحَّل</option><option value="cancelled">ملغى</option></select></div>
        <div class="field"><label>المورّد</label><select id="invSupplierFilter">${pcSupplierOptionsHtml(suppliers).replace('اختر مورّداً...', 'الكل')}</select></div>
        <div class="field"><label>من</label><input type="date" id="invFromFilter"></div>
        <div class="field"><label>إلى</label><input type="date" id="invToFilter"></div>
        <button class="btn" id="invApplyFilterBtn" style="align-self:flex-end;">تطبيق</button>
        <button class="btn btn-blue" id="invNewBtn" style="align-self:flex-end; margin-right:auto;">+ فاتورة مشتريات مباشرة</button>
      </div>
      <div id="invListMsg" class="msg" style="display:none;"></div>
      <table><thead><tr><th>الرقم</th><th>التاريخ</th><th>الاستحقاق</th><th>المورّد</th><th>الإجمالي</th><th>الحالة</th><th></th></tr></thead><tbody id="invTableBody"></tbody><tfoot id="invTableFoot"></tfoot></table>
    </div>
    <div id="invFormCard" class="form-card" style="display:none;"></div>`;
  document.getElementById('invApplyFilterBtn').onclick = loadInvList;
  document.getElementById('invSupplierFilter').onchange = loadInvList;
  document.getElementById('invNewBtn').onclick = () => openInvForm(null);
  await loadInvList();
}
async function loadInvList() {
  const params = new URLSearchParams();
  const status = document.getElementById('invStatusFilter').value; if (status) params.set('status', status);
  const supplierId = document.getElementById('invSupplierFilter').value; if (supplierId) params.set('supplierId', supplierId);
  const from = document.getElementById('invFromFilter').value; if (from) params.set('from', from);
  const to = document.getElementById('invToFilter').value; if (to) params.set('to', to);
  try {
    const rows = await Api.get('/purchase-invoices' + (params.toString() ? '?' + params : ''));
    document.getElementById('invTableBody').innerHTML = rows.map((r) => `
      <tr><td>${pcDash(r.number)}</td><td>${r.invoice_date}</td><td>${pcDash(r.due_date)}</td><td>${escapeHtml(r.supplier_name)}</td><td>${money(r.total)}</td><td>${pcBadge(r.status)}</td>
      <td><button class="btn" onclick="openInvForm('${r.id}')">فتح</button></td></tr>`).join('') || '<tr><td colspan="7" style="text-align:center; color:var(--muted);">لا توجد فواتير</td></tr>';
    document.getElementById('invTableFoot').innerHTML = rows.length ? `<tr><td colspan="4"><strong>الإجمالي</strong></td><td class="mono"><strong>${money(rows.reduce((s, r) => s + r.total, 0))}</strong></td><td colspan="2"></td></tr>` : '';
  } catch (err) { pcMsg(document.getElementById('invListMsg'), false, err.message); }
}
async function openInvForm(id) {
  const card = document.getElementById('invFormCard');
  card.style.display = 'block';
  const [items, warehouses, suppliers] = await Promise.all([pcLoadItems(), pcLoadWarehouses(), pcLoadSuppliers()]);
  if (!id) {
    invLines = [{ itemId: '', qty: 1, unitCost: 0, discountPercent: 0, taxStatus: 'subject' }];
    card.innerHTML = `
      <h3>فاتورة مشتريات مباشرة (مسودة)</h3>
      <div class="field-row">
        <div class="field"><label>المورّد</label><select id="invSupplier">${pcSupplierOptionsHtml(suppliers)}</select></div>
        <div class="field"><label>تاريخ الفاتورة</label><input type="date" id="invDate" value="${todayISO()}"></div>
        <div class="field"><label>رقم فاتورة المورّد</label><input id="invSupNumber"></div>
        <div class="field"><label>تاريخ فاتورة المورّد</label><input type="date" id="invSupDate"></div>
        <div class="field"><label>المستودع</label><select id="invWarehouse">${pcWarehouseOptionsHtml(warehouses)}</select></div>
        <div class="field"><label>خصم على الفاتورة %</label><input type="number" step="0.01" id="invDiscount" value="0"></div>
      </div>
      <table><thead><tr><th>الصنف</th><th>الكمية</th><th>تكلفة الوحدة</th><th>خصم %</th><th>الضريبة</th><th></th></tr></thead><tbody id="invLinesBody"></tbody></table>
      <button type="button" class="btn" id="invAddLineBtn">+ إضافة صنف</button>
      <button type="button" class="btn btn-outline btn-sm" id="invMatrixBtn">إدخال بمصفوفة لون×مقاس</button>
      <div style="margin-top:12px; display:flex; gap:8px;"><button class="btn btn-blue" id="invSaveBtn">حفظ كمسودة</button><button class="btn" id="invCancelFormBtn">إغلاق</button></div>
      <div id="invFormMsg" class="msg" style="display:none; margin-top:8px;"></div>`;
    // Roll/batch-number receipt — only shown for a line whose item opted into the generic
    // batch/roll/lot mechanism (item.uses_batches); any other line is completely unaffected.
    // Reuses pcRenderLineEditor's own generic extraCol slot + its existing data-f/data-i
    // binding loop (which already copies ANY data-f field into the line object, not just the
    // ones opts.withPrice/withDiscount/withTax name) — no change needed to that shared
    // component itself.
    const invExtraCol = (line) => {
      const item = items.find((i) => i.id === line.itemId);
      if (!item || !item.uses_batches) return '';
      const idx = invLines.indexOf(line);
      return `<div style="display:flex; gap:4px;">
        <input placeholder="رقم الرول/الدفعة" data-f="batchNo" data-i="${idx}" value="${line.batchNo ?? ''}" style="width:90px;">
        <input placeholder="دفعة الصبغ" data-f="lotNumber" data-i="${idx}" value="${line.lotNumber ?? ''}" style="width:80px;">
        <input type="date" data-f="expiryDate" data-i="${idx}" value="${line.expiryDate ?? ''}" style="width:120px;">
      </div>`;
    };
    const opts = { withPrice: true, withDiscount: true, withTax: true, extraCol: invExtraCol };
    // line editor for invoices uses 'unitPrice' field name internally but backend expects 'unitCost' — map on save
    // Re-render on itemId change so the batch-number fields above appear/disappear immediately
    // once a batch-tracked item is picked, instead of only on the next add/remove.
    const invOnChange = (lines, i, f) => { if (f === 'itemId') pcRenderLineEditor('invLinesBody', invLines, items, opts, invOnChange); };
    pcRenderLineEditor('invLinesBody', invLines, items, opts, invOnChange);
    document.getElementById('invAddLineBtn').onclick = () => { invLines.push({ itemId: '', qty: 1, unitPrice: 0, discountPercent: 0, taxStatus: 'subject' }); pcRenderLineEditor('invLinesBody', invLines, items, opts, invOnChange); };
    // مصفوفة لون×مقاس لإضافة أسطر جملة دفعة واحدة — يملأ أي متغيّرات مطلوبة بسعر تكلفة الوحدة
    // من سعر الصنف الافتراضي (قابل للتعديل يدوياً بعد الإضافة في جدول الأسطر نفسه)، ويدمج مع
    // سطر موجود لنفس الصنف بدل تكراره. لا تغيير على pcRenderLineEditor نفسه.
    document.getElementById('invMatrixBtn').onclick = async () => {
      if (typeof openMatrixEntryModal !== 'function') return;
      await openMatrixEntryModal({
        title: 'إضافة أسطر فاتورة بمصفوفة لون×مقاس',
        onApply: async (lines) => {
          lines.forEach(({ itemId, qty }) => {
            const item = items.find((i) => i.id === itemId);
            const existing = invLines.find((l) => l.itemId === itemId);
            if (existing) existing.qty = Number(existing.qty || 0) + qty;
            else invLines.push({ itemId, qty, unitPrice: item ? item.price || 0 : 0, discountPercent: 0, taxStatus: 'subject' });
          });
          invLines = invLines.filter((l) => l.itemId);
          pcRenderLineEditor('invLinesBody', invLines, items, opts, invOnChange);
        },
      });
    };
    document.getElementById('invSaveBtn').onclick = async () => {
      const msg = document.getElementById('invFormMsg');
      const validLines = invLines.filter((l) => l.itemId && Number(l.qty) > 0).map((l) => ({
        itemId: l.itemId, qty: l.qty, unitCost: l.unitPrice || 0, discountPercent: l.discountPercent || 0, taxStatus: l.taxStatus,
        batchNo: l.batchNo || undefined, lotNumber: l.lotNumber || undefined, expiryDate: l.expiryDate || undefined,
      }));
      if (!document.getElementById('invSupplier').value) { pcMsg(msg, false, 'اختر المورّد'); return; }
      if (validLines.length === 0) { pcMsg(msg, false, 'أضف صنفاً واحداً على الأقل'); return; }
      try {
        const created = await Api.post('/purchase-invoices', {
          supplierEntityId: document.getElementById('invSupplier').value, invoiceDate: document.getElementById('invDate').value,
          supplierInvoiceNumber: document.getElementById('invSupNumber').value || undefined, supplierInvoiceDate: document.getElementById('invSupDate').value || undefined,
          warehouseId: document.getElementById('invWarehouse').value || undefined, discountPercent: Number(document.getElementById('invDiscount').value) || 0, lines: validLines,
        });
        await loadInvList(); openInvForm(created.id);
      } catch (err) { pcMsg(msg, false, err.message); }
    };
    document.getElementById('invCancelFormBtn').onclick = () => { card.style.display = 'none'; };
    return;
  }
  const detail = await Api.get(`/purchase-invoices/${id}`);
  card.innerHTML = `
    <h3>فاتورة مشتريات ${pcDash(detail.number)} — ${pcBadge(detail.status)}</h3>
    <div class="printable-report">
      <p>المورّد: ${escapeHtml(detail.supplier_name)} — التاريخ: ${detail.invoice_date}${detail.due_date ? ' — الاستحقاق: ' + detail.due_date : ''}</p>
      <table><thead><tr><th>الصنف</th><th>الكمية</th><th>تكلفة الوحدة</th><th>الضريبة</th><th>الإجمالي</th><th>المرتجع</th></tr></thead><tbody>
        ${detail.lines.map((l) => `<tr><td>${escapeHtml(l.item_name)}</td><td>${l.qty}</td><td>${money(l.unit_cost)}</td><td>${money(l.line_tax)}</td><td>${money(l.line_total)}</td><td>${l.returned_qty}</td></tr>`).join('')}
      </tbody></table>
      <p>قبل الضريبة: ${money(detail.subtotal)} — الضريبة: ${money(detail.tax_total)} — <strong>الإجمالي: ${money(detail.total)}</strong>${detail.status === 'posted' ? ' — المتبقي: ' + money(detail.remaining) : ''}</p>
      ${detail.allocations && detail.allocations.length ? `<p>سدادات مخصَّصة على هذه الفاتورة: ${detail.allocations.map((a) => money(a.allocated_amount)).join('، ')}</p>` : ''}
    </div>
    <div style="display:flex; gap:8px; margin:10px 0; flex-wrap:wrap;">
      ${detail.status === 'draft' ? `<button class="btn" id="invDeleteBtn" style="color:#B3261E;">حذف المسودة</button><button class="btn btn-blue" id="invPostBtn">ترحيل</button>` : ''}
      ${detail.status === 'posted' ? `<button class="btn" id="invCancelDocBtn" style="color:#B3261E;">إلغاء (قيد عكسي)</button><button class="btn btn-blue" id="invReturnBtn">إنشاء مردود مشتريات</button>` : ''}
      <button class="btn" id="invPrintBtn">🖨 طباعة</button>
      <button class="btn" id="invCloseFormBtn" style="margin-right:auto;">إغلاق</button>
    </div>
    <h4>المرفقات</h4>
    ${pcAttachmentsHtml('invAtt')}`;
  document.getElementById('invCloseFormBtn').onclick = () => { card.style.display = 'none'; loadInvList(); };
  document.getElementById('invPrintBtn').onclick = () => pcPrintSection('#invFormCard .printable-report');
  if (document.getElementById('invDeleteBtn')) document.getElementById('invDeleteBtn').onclick = async () => { if (confirm('حذف هذه المسودة؟')) { await Api.del(`/purchase-invoices/${id}`); card.style.display = 'none'; loadInvList(); } };
  if (document.getElementById('invPostBtn')) document.getElementById('invPostBtn').onclick = async () => {
    try { const r = await Api.post(`/purchase-invoices/${id}/post`); alert(`تم الترحيل برقم ${r.number}`); openInvForm(id); }
    catch (err) { alert(err.message); }
  };
  if (document.getElementById('invCancelDocBtn')) document.getElementById('invCancelDocBtn').onclick = async () => {
    if (!confirm('إلغاء هذه الفاتورة بقيد عكسي؟')) return;
    try { await Api.post(`/purchase-invoices/${id}/cancel`); openInvForm(id); }
    catch (err) { alert(err.message); }
  };
  if (document.getElementById('invReturnBtn')) document.getElementById('invReturnBtn').onclick = () => { openPurchaseReturnFormFromInvoice(id); };
  pcRenderAttachmentsList('invAtt', '/purchase-invoices', id, detail.attachments, () => openInvForm(id));
}

// ============================================================================================
// 5) مردود المشتريات
// ============================================================================================
let retLines = [];
// دفعة محدَّدة للإرجاع — طلب D (خضار وفواكه)، المرحلة 2. كاش بسيط بمفتاح "itemId:warehouseId"
// لقوائم الدفعات المفتوحة (نفس استعلام getAvailableBatches الذي يعتمد عليه منتقي FEFO في
// deductFromBatch، عبر GET /units/batches/:itemId/:warehouseId الموجود أصلاً). لا تعديل على
// pcRenderLineEditor نفسه — العمود الإضافي يُبنى عبر extraCol الموجود أصلاً (نفس أسلوب رقم
// الرول/الدفعة في فاتورة المشتريات أعلاه)، فيظهر فقط لصنف uses_batches ولا يغيّر أي شيء لبقية
// الأصناف أو الشاشات الأخرى التي تستخدم نفس المكوّن.
let retBatchCache = {};
async function retLoadBatchesFor(itemId, warehouseId) {
  if (!itemId || !warehouseId) return [];
  const key = `${itemId}:${warehouseId}`;
  if (!(key in retBatchCache)) {
    try { retBatchCache[key] = await Api.get(`/units/batches/${itemId}/${warehouseId}`); } catch { retBatchCache[key] = []; }
  }
  return retBatchCache[key];
}
async function renderPurchaseReturnsPanel() {
  const panel = document.getElementById('sp-supp-returns');
  const suppliers = await pcLoadSuppliers();
  panel.innerHTML = `
    <div class="panel-header"><h2>مردودات المشتريات</h2></div>
    <div class="form-card">
      <div class="field-row">
        <div class="field"><label>الحالة</label><select id="retStatusFilter"><option value="">الكل</option><option value="draft">مسودة</option><option value="posted">مُرحَّل</option><option value="cancelled">ملغى</option></select></div>
        <div class="field"><label>المورّد</label><select id="retSupplierFilter">${pcSupplierOptionsHtml(suppliers).replace('اختر مورّداً...', 'الكل')}</select></div>
        <div class="field"><label>من</label><input type="date" id="retFromFilter"></div>
        <div class="field"><label>إلى</label><input type="date" id="retToFilter"></div>
        <button class="btn" id="retApplyFilterBtn" style="align-self:flex-end;">تطبيق</button>
        ${currentUser?.role === 'admin' ? `<button class="btn btn-blue" id="retNewBtn" style="align-self:flex-end; margin-right:auto;">+ مردود بدون فاتورة مرجعية</button>` : ''}
      </div>
      <div id="retListMsg" class="msg" style="display:none;"></div>
      <table><thead><tr><th>الرقم</th><th>التاريخ</th><th>المورّد</th><th>الفاتورة المرجعية</th><th>الإجمالي</th><th>الحالة</th><th></th></tr></thead><tbody id="retTableBody"></tbody><tfoot id="retTableFoot"></tfoot></table>
    </div>
    <div id="retFormCard" class="form-card" style="display:none;"></div>`;
  document.getElementById('retApplyFilterBtn').onclick = loadRetList;
  document.getElementById('retSupplierFilter').onchange = loadRetList;
  if (document.getElementById('retNewBtn')) document.getElementById('retNewBtn').onclick = () => openRetForm(null, null);
  await loadRetList();
}
async function loadRetList() {
  const params = new URLSearchParams();
  const status = document.getElementById('retStatusFilter').value; if (status) params.set('status', status);
  const supplierId = document.getElementById('retSupplierFilter').value; if (supplierId) params.set('supplierId', supplierId);
  const from = document.getElementById('retFromFilter').value; if (from) params.set('from', from);
  const to = document.getElementById('retToFilter').value; if (to) params.set('to', to);
  try {
    const rows = await Api.get('/purchase-returns' + (params.toString() ? '?' + params : ''));
    document.getElementById('retTableBody').innerHTML = rows.map((r) => `
      <tr><td>${pcDash(r.number)}</td><td>${r.return_date}</td><td>${escapeHtml(r.supplier_name)}</td><td>${pcDash(r.source_invoice_number)}</td><td>${money(r.total)}</td><td>${pcBadge(r.status)}</td>
      <td><button class="btn" onclick="openRetForm('${r.id}', null)">فتح</button></td></tr>`).join('') || '<tr><td colspan="7" style="text-align:center; color:var(--muted);">لا توجد مردودات</td></tr>';
    document.getElementById('retTableFoot').innerHTML = rows.length ? `<tr><td colspan="4"><strong>الإجمالي</strong></td><td class="mono"><strong>${money(rows.reduce((s, r) => s + r.total, 0))}</strong></td><td colspan="2"></td></tr>` : '';
  } catch (err) { pcMsg(document.getElementById('retListMsg'), false, err.message); }
}
/** Opened from فاتورة المشتريات's "إنشاء مردود مشتريات" button — pre-fills from the source
 * invoice's own lines (unit cost/tax inherited server-side; qty capped at what's left to
 * return per line). */
async function openPurchaseReturnFormFromInvoice(sourceInvoiceId) {
  await openSettingsNode('supp-returns');
  await openRetForm(null, sourceInvoiceId);
}
async function openRetForm(id, sourceInvoiceId) {
  const card = document.getElementById('retFormCard');
  card.style.display = 'block';
  const items = await pcLoadItems();
  if (!id) {
    let sourceInvoice = null;
    if (sourceInvoiceId) sourceInvoice = await Api.get(`/purchase-invoices/${sourceInvoiceId}`);
    retLines = sourceInvoice
      ? sourceInvoice.lines.filter((l) => Number(l.qty) - Number(l.returned_qty) > 0).map((l) => ({ itemId: l.item_id, qty: Number(l.qty) - Number(l.returned_qty), sourceInvoiceLineId: l.id, maxQty: Number(l.qty) - Number(l.returned_qty) }))
      : [{ itemId: '', qty: 1 }];
    const suppliers = sourceInvoice ? [] : await pcLoadSuppliers();
    const warehouses = sourceInvoice ? [] : await pcLoadWarehouses();
    card.innerHTML = `
      <h3>مردود مشتريات جديد ${sourceInvoice ? 'من فاتورة ' + escapeHtml(sourceInvoice.number) : '(بدون فاتورة مرجعية — صلاحية المدير)'}</h3>
      <div class="field-row">
        ${sourceInvoice ? '' : `<div class="field"><label>المورّد</label><select id="retSupplier">${pcSupplierOptionsHtml(suppliers)}</select></div><div class="field"><label>المستودع</label><select id="retWarehouse">${pcWarehouseOptionsHtml(warehouses)}</select></div>`}
        <div class="field"><label>تاريخ المردود</label><input type="date" id="retDate" value="${todayISO()}"></div>
        <div class="field"><label>السبب</label><input id="retReason"></div>
        <div class="field"><label>التسوية</label><select id="retSettlement"><option value="credit_to_balance">خصم من رصيد المورّد</option><option value="cash_refund">استرداد نقدي/بنكي (1010)</option></select></div>
      </div>
      <table><thead><tr><th>الصنف</th><th>الكمية${sourceInvoice ? ' (الحد الأقصى القابل للإرجاع)' : ''}</th>${sourceInvoice ? '' : '<th>تكلفة الوحدة</th><th>الضريبة</th>'}<th></th></tr></thead><tbody id="retLinesBody"></tbody></table>
      ${sourceInvoice ? '' : `<button type="button" class="btn" id="retAddLineBtn">+ إضافة صنف</button>`}
      <div style="margin-top:12px; display:flex; gap:8px;"><button class="btn btn-blue" id="retSaveBtn">حفظ كمسودة</button><button class="btn" id="retCancelFormBtn">إغلاق</button></div>
      <div id="retFormMsg" class="msg" style="display:none; margin-top:8px;"></div>`;
    const opts = sourceInvoice ? { readOnlyQty: false } : { withPrice: true, withTax: true };
    // دفعة محدَّدة للإرجاع (اختياري) — تظهر فقط لسطر صنفه uses_batches، بقائمة الدفعات المفتوحة
    // الفعلية لهذا الصنف في مستودع المردود (من الفاتورة المرجعية إن وُجدت، أو من اختيار
    // المستودع يدوياً). الخيار الافتراضي "اختيار تلقائي" يعني عدم تحديد batchId إطلاقاً —
    // بالضبط السلوك الحالي القائم أصلاً (صرف من الرصيد العام للصنف) — بلا أي تغيير لأي صنف آخر.
    opts.extraCol = (line) => {
      const item = items.find((i) => i.id === line.itemId);
      if (!item || !item.uses_batches) return '';
      const idx = retLines.indexOf(line);
      const whId = sourceInvoice ? sourceInvoice.warehouse_id : (document.getElementById('retWarehouse')?.value || '');
      const batches = retBatchCache[`${line.itemId}:${whId}`] || [];
      const optionsHtml = '<option value="">اختيار تلقائي</option>' + batches.map((b) => `<option value="${b.id}" ${b.id === line.batchId ? 'selected' : ''}>${escapeHtml(b.batch_no)}${b.expiry_date ? ' — ينتهي ' + b.expiry_date : ''} (المتبقي ${b.remaining_qty})</option>`).join('');
      return `<select data-f="batchId" data-i="${idx}" title="الدفعة المرتجعة" style="width:170px;">${optionsHtml}</select>`;
    };
    async function retRenderWithBatches() {
      const whId = sourceInvoice ? sourceInvoice.warehouse_id : (document.getElementById('retWarehouse')?.value || '');
      const batchItemIds = [...new Set(retLines.filter((l) => { const it = items.find((i) => i.id === l.itemId); return it && it.uses_batches; }).map((l) => l.itemId))];
      if (whId) await Promise.all(batchItemIds.map((iid) => retLoadBatchesFor(iid, whId)));
      pcRenderLineEditor('retLinesBody', retLines, items, opts, (lines, i, f) => { if (f === 'itemId') retRenderWithBatches(); });
    }
    await retRenderWithBatches();
    if (document.getElementById('retAddLineBtn')) document.getElementById('retAddLineBtn').onclick = () => { retLines.push({ itemId: '', qty: 1 }); retRenderWithBatches(); };
    if (document.getElementById('retWarehouse')) document.getElementById('retWarehouse').onchange = () => retRenderWithBatches();
    document.getElementById('retSaveBtn').onclick = async () => {
      const msg = document.getElementById('retFormMsg');
      const validLines = retLines.filter((l) => l.itemId && Number(l.qty) > 0).map((l) => sourceInvoice ? { itemId: l.itemId, qty: l.qty, sourceInvoiceLineId: l.sourceInvoiceLineId, batchId: l.batchId || undefined } : { itemId: l.itemId, qty: l.qty, unitCost: l.unitPrice || 0, taxStatus: l.taxStatus, batchId: l.batchId || undefined });
      if (validLines.length === 0) { pcMsg(msg, false, 'أضف صنفاً واحداً على الأقل'); return; }
      try {
        const created = await Api.post('/purchase-returns', {
          sourceInvoiceId: sourceInvoiceId || undefined,
          supplierEntityId: sourceInvoice ? undefined : document.getElementById('retSupplier').value,
          warehouseId: sourceInvoice ? undefined : (document.getElementById('retWarehouse').value || undefined),
          returnDate: document.getElementById('retDate').value, reason: document.getElementById('retReason').value || undefined,
          settlement: document.getElementById('retSettlement').value, lines: validLines,
        });
        await loadRetList(); openRetForm(created.id, null);
      } catch (err) { pcMsg(msg, false, err.message); }
    };
    document.getElementById('retCancelFormBtn').onclick = () => { card.style.display = 'none'; };
    return;
  }
  const detail = await Api.get(`/purchase-returns/${id}`);
  card.innerHTML = `
    <h3>مردود مشتريات ${pcDash(detail.number)} — ${pcBadge(detail.status)}</h3>
    <div class="printable-report">
      <p>المورّد: ${escapeHtml(detail.supplier_name)} — التاريخ: ${detail.return_date}${detail.source_invoice_number ? ' — الفاتورة المرجعية: ' + escapeHtml(detail.source_invoice_number) : ''} — التسوية: ${pcLabel(detail.settlement)}</p>
      <table><thead><tr><th>الصنف</th><th>الكمية</th><th>تكلفة الوحدة</th><th>الإجمالي</th></tr></thead><tbody>
        ${detail.lines.map((l) => `<tr><td>${escapeHtml(l.item_name)}</td><td>${l.qty}</td><td>${money(l.unit_cost)}</td><td>${money(l.line_total)}</td></tr>`).join('')}
      </tbody></table>
      <p>قبل الضريبة: ${money(detail.subtotal)} — الضريبة: ${money(detail.tax_total)} — <strong>الإجمالي: ${money(detail.total)}</strong></p>
    </div>
    <div style="display:flex; gap:8px; margin:10px 0; flex-wrap:wrap;">
      ${detail.status === 'draft' ? `<button class="btn" id="retDeleteBtn" style="color:#B3261E;">حذف المسودة</button><button class="btn btn-blue" id="retPostBtn">ترحيل</button>` : ''}
      ${detail.status === 'posted' ? `<button class="btn" id="retCancelDocBtn" style="color:#B3261E;">إلغاء (قيد عكسي)</button>` : ''}
      <button class="btn" id="retPrintBtn">🖨 طباعة</button>
      <button class="btn" id="retCloseFormBtn" style="margin-right:auto;">إغلاق</button>
    </div>
    <h4>المرفقات</h4>
    ${pcAttachmentsHtml('retAtt')}`;
  document.getElementById('retCloseFormBtn').onclick = () => { card.style.display = 'none'; loadRetList(); };
  document.getElementById('retPrintBtn').onclick = () => pcPrintSection('#retFormCard .printable-report');
  if (document.getElementById('retDeleteBtn')) document.getElementById('retDeleteBtn').onclick = async () => { if (confirm('حذف هذه المسودة؟')) { await Api.del(`/purchase-returns/${id}`); card.style.display = 'none'; loadRetList(); } };
  if (document.getElementById('retPostBtn')) document.getElementById('retPostBtn').onclick = async () => { try { const r = await Api.post(`/purchase-returns/${id}/post`); alert(`تم الترحيل برقم ${r.number}`); openRetForm(id, null); } catch (err) { alert(err.message); } };
  if (document.getElementById('retCancelDocBtn')) document.getElementById('retCancelDocBtn').onclick = async () => { if (confirm('إلغاء هذا المردود بقيد عكسي؟')) { await Api.post(`/purchase-returns/${id}/cancel`); openRetForm(id, null); } };
  pcRenderAttachmentsList('retAtt', '/purchase-returns', id, detail.attachments, () => openRetForm(id, null));
}

// ============================================================================================
// 6) سند صرف/سداد المورّد — تسوية على فواتير محددة (جزئي/كامل/دفعة مقدمة)
// ============================================================================================
let pvSelectedInvoices = {}; // invoiceId -> amount
async function renderSupplierPaymentVouchersPanel() {
  const panel = document.getElementById('sp-supp-payment-vouchers');
  const suppliers = await pcLoadSuppliers();
  panel.innerHTML = `
    <div class="panel-header"><h2>سندات صرف/سداد الموردين</h2></div>
    <div class="form-card">
      <div class="field-row">
        <div class="field"><label>المورّد</label><select id="pvSupplierFilter">${pcSupplierOptionsHtml(suppliers).replace('اختر مورّداً...', 'الكل')}</select></div>
        <div class="field"><label>من</label><input type="date" id="pvFromFilter"></div>
        <div class="field"><label>إلى</label><input type="date" id="pvToFilter"></div>
        <button class="btn" id="pvApplyFilterBtn" style="align-self:flex-end;">تطبيق</button>
        <button class="btn btn-blue" id="pvNewBtn" style="align-self:flex-end; margin-right:auto;">+ سند سداد جديد</button>
      </div>
      <div id="pvListMsg" class="msg" style="display:none;"></div>
      <table><thead><tr><th>التاريخ</th><th>المورّد</th><th>المبلغ</th><th>البيان</th></tr></thead><tbody id="pvTableBody"></tbody><tfoot id="pvTableFoot"></tfoot></table>
    </div>
    <div id="pvFormCard" class="form-card" style="display:none;"></div>`;
  document.getElementById('pvApplyFilterBtn').onclick = loadPvList;
  document.getElementById('pvSupplierFilter').onchange = loadPvList;
  document.getElementById('pvNewBtn').onclick = openPvForm;
  await loadPvList();
}
async function loadPvList() {
  const params = new URLSearchParams();
  const supplierId = document.getElementById('pvSupplierFilter').value; if (supplierId) params.set('supplierId', supplierId);
  const from = document.getElementById('pvFromFilter').value; if (from) params.set('from', from);
  const to = document.getElementById('pvToFilter').value; if (to) params.set('to', to);
  try {
    const rows = await Api.get('/reports/suppliers/payments' + (params.toString() ? '?' + params : ''));
    document.getElementById('pvTableBody').innerHTML = rows.map((r) => `
      <tr><td>${r.entry_date}</td><td>${escapeHtml(r.supplier_name)}</td><td>${money(r.amount)}</td><td>${pcDash(r.description)}</td></tr>`).join('') || '<tr><td colspan="4" style="text-align:center; color:var(--muted);">لا توجد سندات</td></tr>';
    document.getElementById('pvTableFoot').innerHTML = rows.length ? `<tr><td colspan="2"><strong>الإجمالي</strong></td><td class="mono"><strong>${money(rows.reduce((s, r) => s + r.amount, 0))}</strong></td><td></td></tr>` : '';
  } catch (err) { pcMsg(document.getElementById('pvListMsg'), false, err.message); }
}
async function openPvForm() {
  const card = document.getElementById('pvFormCard');
  card.style.display = 'block';
  pvSelectedInvoices = {};
  const suppliers = await pcLoadSuppliers();
  card.innerHTML = `
    <h3>سند سداد جديد</h3>
    <div class="field-row">
      <div class="field"><label>المورّد</label><select id="pvSupplier">${pcSupplierOptionsHtml(suppliers)}</select></div>
      <div class="field"><label>التاريخ</label><input type="date" id="pvDate" value="${todayISO()}"></div>
      <div class="field"><label>المبلغ</label><input type="number" step="0.01" id="pvAmount"></div>
      <div class="field"><label>الحساب</label><select id="pvAccount"><option value="1010">البنك (1010)</option></select></div>
    </div>
    <div class="field"><label>بيان</label><input id="pvDescription"></div>
    <div id="pvOpenInvoicesWrap"><p style="color:var(--muted); font-size:12.5px;">اختر المورّد لعرض فواتيره المفتوحة وتخصيص السداد عليها (اختياري — إن تُرك بلا تخصيص يُسجَّل السداد على رصيد المورّد العام).</p></div>
    <div style="margin-top:12px; display:flex; gap:8px;"><button class="btn btn-blue" id="pvSaveBtn">تسجيل السند</button><button class="btn" id="pvCancelFormBtn">إغلاق</button></div>
    <div id="pvFormMsg" class="msg" style="display:none; margin-top:8px;"></div>`;
  document.getElementById('pvSupplier').onchange = loadPvOpenInvoices;
  document.getElementById('pvCancelFormBtn').onclick = () => { card.style.display = 'none'; };
  document.getElementById('pvSaveBtn').onclick = savePaymentVoucher;
}
async function loadPvOpenInvoices() {
  const supplierId = document.getElementById('pvSupplier').value;
  const wrap = document.getElementById('pvOpenInvoicesWrap');
  if (!supplierId) { wrap.innerHTML = ''; return; }
  const invoices = await Api.get(`/suppliers/${supplierId}/open-invoices`);
  pvSelectedInvoices = {};
  wrap.innerHTML = invoices.length === 0 ? '<p style="color:var(--muted); font-size:12.5px;">لا توجد فواتير مفتوحة لهذا المورّد.</p>' : `
    <table><thead><tr><th>تخصيص</th><th>رقم الفاتورة</th><th>التاريخ</th><th>الإجمالي</th><th>المتبقي</th><th>المبلغ المخصَّص</th></tr></thead>
    <tbody>${invoices.map((inv) => `
      <tr><td><input type="checkbox" data-pv-check="${inv.id}" data-remaining="${inv.remaining}"></td>
        <td>${escapeHtml(inv.number)}</td><td>${inv.invoiceDate}</td><td>${money(inv.total)}</td><td>${money(inv.remaining)}</td>
        <td><input type="number" step="0.01" style="width:90px;" data-pv-amount="${inv.id}" disabled></td></tr>`).join('')}
    </tbody></table>`;
  wrap.querySelectorAll('[data-pv-check]').forEach((cb) => {
    cb.onchange = () => {
      const invId = cb.dataset.pvCheck;
      const amountInput = wrap.querySelector(`[data-pv-amount="${invId}"]`);
      amountInput.disabled = !cb.checked;
      if (cb.checked) { amountInput.value = cb.dataset.remaining; pvSelectedInvoices[invId] = Number(cb.dataset.remaining); }
      else { delete pvSelectedInvoices[invId]; amountInput.value = ''; }
    };
  });
  wrap.querySelectorAll('[data-pv-amount]').forEach((inp) => {
    inp.oninput = () => { pvSelectedInvoices[inp.dataset.pvAmount] = Number(inp.value) || 0; };
  });
}
async function savePaymentVoucher() {
  const msg = document.getElementById('pvFormMsg');
  const supplierId = document.getElementById('pvSupplier').value;
  const amount = Number(document.getElementById('pvAmount').value);
  if (!supplierId) { pcMsg(msg, false, 'اختر المورّد'); return; }
  if (!(amount > 0)) { pcMsg(msg, false, 'المبلغ مطلوب'); return; }
  const allocations = Object.entries(pvSelectedInvoices).filter(([, amt]) => amt > 0).map(([invoiceId, amt]) => ({ invoiceId, amount: amt }));
  const allocatedSum = allocations.reduce((s, a) => s + a.amount, 0);
  if (allocations.length > 0 && Math.abs(allocatedSum - amount) > 0.01) { pcMsg(msg, false, `مجموع التخصيص (${money(allocatedSum)}) يجب أن يساوي مبلغ السداد (${money(amount)}) بالضبط`); return; }
  try {
    await Api.post(`/suppliers/${supplierId}/payments`, {
      amount, paymentAccountCode: document.getElementById('pvAccount').value, entryDate: document.getElementById('pvDate').value,
      description: document.getElementById('pvDescription').value || undefined, allocations: allocations.length > 0 ? allocations : undefined,
    });
    pcMsg(msg, true, 'تم تسجيل السند');
    document.getElementById('pvFormCard').style.display = 'none';
    await loadPvList();
  } catch (err) { pcMsg(msg, false, err.message); }
}
