const CUSTOMER_TYPE_LABELS = { regular: 'عميل عادي', delivery_rider: 'مندوب توصيل', tenant: 'مستأجر' };

// ---------- Reusable customer/rider management panel ----------
// Renders into any container; defaultType pre-fills the "نوع العميل" field
// and filters the list, so the same component serves both "العملاء وبرنامج
// الولاء" and "مندوبو التوصيل" without duplicating the CRUD logic.
async function renderCustomerPanel(containerId, defaultType) {
  const container = document.getElementById(containerId);
  container.innerHTML = `
    <div class="form-card">
      <div class="field-row">
        <div class="field" style="flex:2;"><label>الاسم</label><input id="${containerId}_name"></div>
        <div class="field"><label>الجوال</label><input id="${containerId}_phone"></div>
      </div>
      <div class="field-row">
        <div class="field"><label>نوع العميل</label>
          <select id="${containerId}_type">
            <option value="regular" ${defaultType === 'regular' ? 'selected' : ''}>عميل عادي</option>
            <option value="delivery_rider" ${defaultType === 'delivery_rider' ? 'selected' : ''}>مندوب توصيل</option>
            <option value="tenant" ${defaultType === 'tenant' ? 'selected' : ''}>مستأجر</option>
          </select>
        </div>
        <div class="field" id="${containerId}_vehicleWrap" style="display:${defaultType === 'delivery_rider' ? 'block' : 'none'};"><label>نوع المركبة</label><input id="${containerId}_vehicle" placeholder="دراجة نارية / سيارة"></div>
      </div>
      <div class="field"><label>ملاحظات</label><input id="${containerId}_notes"></div>
      <div class="field"><label>ملاحظات حساسة (صيغة صبغة/حساسية معروفة — طلب I، تظهر كتحذير عند الحجز/الفوترة لمن يملك صلاحية "view_salon_sensitive_notes" فقط)</label><input id="${containerId}_salonSensitiveNotes"></div>

      <label style="display:block; font-size:12.5px; font-weight:800; margin:14px 0 4px 0; color:var(--muted);">بيانات الفاتورة الضريبية المتكاملة (اختياري — لعملاء الشركات)</label>
      <div class="field-row">
        <div class="field"><label>الاسم التجاري الكامل</label><input id="${containerId}_tradeName"></div>
        <div class="field"><label>الرقم الضريبي</label><input id="${containerId}_vatNumber" class="mono"></div>
      </div>
      <div class="field"><label>رقم السجل التجاري (اختياري)</label><input id="${containerId}_crNumber" class="mono"></div>
      <div class="field-row">
        <div class="field"><label>المدينة</label><input id="${containerId}_city"></div>
        <div class="field"><label>الحي</label><input id="${containerId}_district"></div>
      </div>
      <div class="field-row">
        <div class="field" style="flex:2;"><label>الشارع</label><input id="${containerId}_street"></div>
        <div class="field"><label>الرمز البريدي</label><input id="${containerId}_postalCode" class="mono"></div>
      </div>

      <button class="btn btn-blue" id="${containerId}_addBtn">إضافة</button>
      <div id="${containerId}_msg" class="msg" style="display:none;"></div>
    </div>
    <table>
      <thead><tr><th>الاسم</th><th>النوع</th><th>الجوال</th><th>الرقم الضريبي</th><th>النقاط</th><th>الرصيد</th></tr></thead>
      <tbody id="${containerId}_body"></tbody>
    </table>`;

  document.getElementById(`${containerId}_type`).addEventListener('change', (e) => {
    document.getElementById(`${containerId}_vehicleWrap`).style.display = e.target.value === 'delivery_rider' ? 'block' : 'none';
  });
  document.getElementById(`${containerId}_addBtn`).onclick = async () => {
    const name = document.getElementById(`${containerId}_name`).value.trim();
    const phone = document.getElementById(`${containerId}_phone`).value.trim();
    const customerType = document.getElementById(`${containerId}_type`).value;
    const vehicleType = document.getElementById(`${containerId}_vehicle`)?.value.trim();
    const notes = document.getElementById(`${containerId}_notes`).value.trim();
    const salonSensitiveNotes = document.getElementById(`${containerId}_salonSensitiveNotes`).value.trim();
    const tradeName = document.getElementById(`${containerId}_tradeName`).value.trim();
    const vatNumber = document.getElementById(`${containerId}_vatNumber`).value.trim();
    const crNumber = document.getElementById(`${containerId}_crNumber`).value.trim();
    const city = document.getElementById(`${containerId}_city`).value.trim();
    const district = document.getElementById(`${containerId}_district`).value.trim();
    const street = document.getElementById(`${containerId}_street`).value.trim();
    const postalCode = document.getElementById(`${containerId}_postalCode`).value.trim();
    const hasAddress = city || district || street || postalCode;
    const msg = document.getElementById(`${containerId}_msg`);
    if (!name) { alert('يرجى إدخال الاسم'); return; }
    try {
      await Api.post('/customers', {
        name, phone, customerType, vehicleType, notes, salonSensitiveNotes, tradeName, vatNumber, crNumber,
        address: hasAddress ? { city, district, street, postalCode } : null,
      });
      [`${containerId}_name`, `${containerId}_phone`, `${containerId}_notes`, `${containerId}_salonSensitiveNotes`, `${containerId}_tradeName`, `${containerId}_vatNumber`,
        `${containerId}_crNumber`, `${containerId}_city`, `${containerId}_district`, `${containerId}_street`, `${containerId}_postalCode`]
        .forEach((id) => { document.getElementById(id).value = ''; });
      msg.className = 'msg ok'; msg.textContent = '✓ تمت الإضافة'; msg.style.display = 'block';
      renderCustomerList(containerId, defaultType);
    } catch (err) { msg.className = 'msg err'; msg.textContent = err.message; msg.style.display = 'block'; }
  };
  await renderCustomerList(containerId, defaultType);
}
async function renderCustomerList(containerId, filterType) {
  const body = document.getElementById(`${containerId}_body`);
  body.innerHTML = '<tr><td colspan="6" class="empty-note">جارٍ التحميل...</td></tr>';
  const list = await Api.get(`/customers?customerType=${filterType}`);
  body.innerHTML = '';
  if (list.length === 0) { body.innerHTML = '<tr><td colspan="6" class="empty-note">لا توجد سجلات بعد</td></tr>'; return; }
  list.forEach((c) => {
    const tr = document.createElement('tr');
    tr.innerHTML = `<td>${escapeHtml(c.name)}</td><td><span class="badge">${CUSTOMER_TYPE_LABELS[c.extra?.customerType] || '-'}</span>${c.extra?.vehicleType ? ` <span class="mono" style="font-size:11px; color:var(--muted);">${escapeHtml(c.extra.vehicleType)}</span>` : ''}</td>
      <td class="mono">${escapeHtml(c.extra?.phone || '-')}</td><td class="mono">${escapeHtml(c.extra?.vatNumber || '-')}</td><td class="mono">${c.extra?.loyaltyPoints || 0}</td><td class="mono">${money(0)}</td>`;
    body.appendChild(tr);
  });
}

// ---------- POS sell screen: optional customer link + loyalty redemption ----------
let posSelectedCustomer = null;
document.getElementById('posCustomerSearchBtn').addEventListener('click', async () => {
  const q = document.getElementById('posCustomerSearch').value.trim();
  const results = document.getElementById('posCustomerResults');
  if (!q) { results.innerHTML = ''; return; }
  const list = await Api.get(`/customers?query=${encodeURIComponent(q)}`);
  if (list.length === 0) {
    results.innerHTML = `<div class="empty-note" style="padding:10px;">لا نتائج — <button class="btn btn-outline btn-sm" id="posCustomerQuickAdd">إضافة سريعة باسم "${escapeHtml(q)}"</button></div>`;
    document.getElementById('posCustomerQuickAdd').onclick = async () => {
      const created = await Api.post('/customers', { name: q, phone: /^\d+$/.test(q) ? q : '' });
      selectPosCustomer(created);
    };
    return;
  }
  results.innerHTML = list.map((c) => `<div class="pos-item-card" style="padding:8px 10px; margin-bottom:4px;" data-id="${c.id}">
    <div class="pn">${escapeHtml(c.name)} <span class="badge">${CUSTOMER_TYPE_LABELS[c.extra?.customerType] || ''}</span></div>
    <div class="pc">${escapeHtml(c.extra?.phone || '')} — نقاط: ${c.extra?.loyaltyPoints || 0}</div>
  </div>`).join('');
  results.querySelectorAll('[data-id]').forEach((el) => {
    el.onclick = () => selectPosCustomer(list.find((c) => c.id === el.dataset.id));
  });
});
function selectPosCustomer(customer) {
  posSelectedCustomer = customer;
  document.getElementById('posCustomerResults').innerHTML = '';
  document.getElementById('posCustomerSearch').value = '';
  const slot = document.getElementById('posCustomerSelected');
  slot.style.display = 'block';
  const points = customer.extra?.loyaltyPoints || 0;
  const vatNumber = customer.extra?.vatNumber;
  const addr = customer.extra?.address;
  const addressComplete = addr && addr.city && addr.district && addr.street;
  let fullTaxHtml = '';
  if (vatNumber) {
    fullTaxHtml = addressComplete
      ? `<div class="field" style="margin-top:6px; margin-bottom:0;"><label><input type="checkbox" id="posFullTaxInvoice" checked style="width:auto; display:inline-block;"> إصدار كفاتورة ضريبية متكاملة (العميل له رقم ضريبي مسجّل)</label></div>`
      : `<div class="msg err" style="display:block; margin-top:6px;">العميل له رقم ضريبي لكن عنوانه الوطني غير مكتمل — أكمل المدينة/الحي/الشارع في بياناته لتفعيل الفاتورة المتكاملة</div>`;
  }
  // تحذير الملاحظة الحساسة (طلب I، الصالون) — تظهر هنا فقط إن أرجعها الخادم فعلياً (أي لمن
  // يملك صلاحية view_salon_sensitive_notes)؛ وإن كانت مخفية (salonSensitiveNotesHidden)
  // فلا شيء يُعرض إطلاقاً، لا حتى تنبيه "توجد ملاحظة" — نفس مبدأ الإخفاء الكامل المطلوب.
  const sensitiveNote = customer.extra?.salonSensitiveNotes;
  const sensitiveWarningHtml = sensitiveNote
    ? `<div class="msg err" style="display:block; margin-top:6px;">⚠ ملاحظة حساسة: ${escapeHtml(sensitiveNote)}</div>` : '';
  slot.innerHTML = `
    <div class="stock-pill" style="display:flex; justify-content:space-between; align-items:center; padding:8px 10px;">
      <span>${escapeHtml(customer.name)} <span class="badge">${CUSTOMER_TYPE_LABELS[customer.extra?.customerType] || ''}</span> — نقاط: ${points}</span>
      <button class="del-entry" id="posCustomerClearBtn">إزالة</button>
    </div>
    <div class="field" style="margin-top:6px; margin-bottom:0;"><label>نقاط لاستبدالها كخصم (المتاح: ${points})</label><input id="posLoyaltyRedeem" type="number" min="0" max="${points}" value="0"></div>
    ${fullTaxHtml}${sensitiveWarningHtml}`;
  document.getElementById('posCustomerClearBtn').onclick = () => {
    posSelectedCustomer = null;
    slot.style.display = 'none'; slot.innerHTML = '';
  };
}
