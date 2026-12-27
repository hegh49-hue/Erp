// مواعيد عامة (قياس/تجربة/تسليم...) — طلب H (مشغل نسائي)، لكن مبنية بشكل عام (resourceType/
// resourceId بدل tailorId) لتُعاد الاستخدام لاحقاً من صالون/فندق/مركز طبي بنفس الشكل: مورد/شخص
// × نطاق زمني + فحص تعارض. تعيد استخدام scCustomerOptionsHtml/woLoadEmployees/pcMsg/pcDash
// الموجودة أصلاً بدل تكرارها.
const APPT_TYPE_LABELS = {
  measurement: 'أخذ مقاس', fitting: 'بروفة/تجربة', delivery: 'تسليم', other: 'أخرى',
  // طلب I، الصالون — أنواع إضافية، تظهر فقط حين نوع النشاط beauty_salon (انظر openApptNewForm).
  service_visit: 'زيارة خدمة', bridal_event: 'مناسبة/عروس', home_visit: 'سحب منزلي',
};
function apptTypeLabel(t) { return APPT_TYPE_LABELS[t] || t || '—'; }

// معرّف مؤقّت الإغلاق التلقائي لبطاقة النموذج بعد الحفظ — بطاقة واحدة يُعاد استخدامها (نفس
// #apptFormCard) لكل فتح جديد، فمؤقّت إغلاق سابق (800/900ms) قد ينطلق بعد فتح نموذج ثانٍ
// وتعبئته فيمحو محتواه (مثال واقعي: حجز موعد عادي ثم مناسبة/عروس خلال أقل من ثانية) — خلل
// موجود مسبقاً وليس خاصاً بإضافات هذه المرحلة، يُصحَّح بإلغاء أي مؤقّت معلَّق عند كل فتح/حفظ جديد.
let apptCardCloseTimer = null;
// موظفو/موارد الشاشة الحالية — تُملأ مرة واحدة في renderAppointmentsPanel، ويعيد استخدامها
// كل من loadApptList (زر الخدمات/الفوترة لكل صف) وopenApptServicesPanel بلا نداء مكرَّر.
let apptEmployeesCache = [];
function apptScheduleCardClose(delayMs) {
  if (apptCardCloseTimer) clearTimeout(apptCardCloseTimer);
  apptCardCloseTimer = setTimeout(() => {
    const c = document.getElementById('apptFormCard');
    c.style.display = 'none'; c.innerHTML = '';
    apptCardCloseTimer = null;
  }, delayMs);
}
// 7 حالات (طلب I — migration 051 وسّعت القيد من 4 إلى 7): booked/confirmed/arrived/in_service
// تُطابَق هنا بالاسم الفعلي بقاعدة البيانات (scheduled بدل booked — لا إعادة تسمية، migration
// 051's header note).
function apptStatusLabel(s) {
  return ({ scheduled: 'محجوز', confirmed: 'مؤكَّد', arrived: 'وصل', in_service: 'قيد التنفيذ', completed: 'مُنجَز', cancelled: 'ملغى', no_show: 'لم يحضر' })[s] || s;
}

function apptToLocalInputValue(d) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

async function renderAppointmentsPanel() {
  const panel = document.getElementById('sp-appointments');
  const today = new Date();
  const weekFrom = new Date(today); weekFrom.setHours(0, 0, 0, 0);
  const weekTo = new Date(weekFrom); weekTo.setDate(weekTo.getDate() + 7);
  panel.innerHTML = `
    <div class="panel-header"><h2>المواعيد (قياس/تجربة/تسليم)</h2></div>
    <div class="form-card">
      <div class="field-row">
        <div class="field"><label>من</label><input type="date" id="apptFrom" value="${weekFrom.toISOString().slice(0, 10)}"></div>
        <div class="field"><label>إلى</label><input type="date" id="apptTo" value="${weekTo.toISOString().slice(0, 10)}"></div>
        <div class="field"><label>المورد (اختياري)</label><select id="apptResourceFilter"><option value="">الكل</option></select></div>
        <button class="btn" id="apptApplyBtn" style="align-self:flex-end;">عرض</button>
        <button class="btn btn-blue" id="apptNewBtn" style="align-self:flex-end; margin-right:auto;">+ موعد جديد</button>
      </div>
      <div id="apptListMsg" class="msg" style="display:none;"></div>
      <table><thead><tr><th>النوع</th><th>المورد</th><th>العميلة</th><th>من</th><th>إلى</th><th>الحالة</th><th></th></tr></thead><tbody id="apptTableBody"></tbody></table>
    </div>
    <div id="apptFormCard" class="form-card" style="display:none;"></div>
    <div id="apptServicesCard" class="form-card" style="display:none;"></div>`;
  const employees = await woLoadEmployees();
  apptEmployeesCache = employees;
  document.getElementById('apptResourceFilter').innerHTML += employees.map((e) => `<option value="${e.id}">${escapeHtml(e.name)}</option>`).join('');
  document.getElementById('apptApplyBtn').onclick = loadApptList;
  document.getElementById('apptNewBtn').onclick = () => openApptNewForm(employees);
  await loadApptList();
}

async function loadApptList() {
  const from = document.getElementById('apptFrom').value;
  const to = document.getElementById('apptTo').value;
  const resourceId = document.getElementById('apptResourceFilter').value;
  if (!from || !to) return;
  const params = new URLSearchParams({ from: `${from}T00:00:00`, to: `${to}T23:59:59` });
  if (resourceId) { params.set('resourceType', 'employee'); params.set('resourceId', resourceId); }
  try {
    let rows = await Api.get(`/appointments?${params}`);
    // أولوية تقويم لمواعيد المناسبات/الأعراس (طلب I، البند 7) — ترتيب عرض فقط، لا عمود
    // جديد؛ نوع الموعد 'bridal_event' يظهر أولاً ضمن نفس النطاق الزمني.
    rows = [...rows].sort((a, b) => (b.appointment_type === 'bridal_event') - (a.appointment_type === 'bridal_event'));
    document.getElementById('apptTableBody').innerHTML = rows.map((r) => `
      <tr><td>${r.appointment_type === 'bridal_event' ? '⭐ ' : ''}${escapeHtml(apptTypeLabel(r.appointment_type))}</td><td>${pcDash(r.resource_name)}</td><td>${pcDash(r.customer_name)}</td>
      <td>${new Date(r.starts_at).toLocaleString('ar-SA')}</td><td>${new Date(r.ends_at).toLocaleString('ar-SA')}</td><td><span class="badge">${escapeHtml(apptStatusLabel(r.status))}</span></td>
      <td>
        ${r.invoice_id ? '<span class="badge" style="background:#1E8E3E;color:#fff;">مفوتَرة</span>' : `<button class="btn" data-appt-services="${r.id}">الخدمات/الفوترة</button>`}
        ${r.status === 'scheduled' ? `<button class="btn" data-appt-cancel="${r.id}" style="color:#B3261E;">إلغاء</button>` : ''}
      </td></tr>`
    ).join('') || '<tr><td colspan="7" style="text-align:center; color:var(--muted);">لا توجد مواعيد في هذا النطاق</td></tr>';
    document.querySelectorAll('[data-appt-cancel]').forEach((btn) => {
      btn.onclick = async () => {
        if (!confirm('إلغاء هذا الموعد؟')) return;
        try { await Api.del(`/appointments/${btn.dataset.apptCancel}`); await loadApptList(); } catch (err) { pcMsg(document.getElementById('apptListMsg'), false, err.message); }
      };
    });
    document.querySelectorAll('[data-appt-services]').forEach((btn) => {
      const row = rows.find((r) => r.id === btn.dataset.apptServices);
      btn.onclick = () => openApptServicesPanel(row);
    });
  } catch (err) { pcMsg(document.getElementById('apptListMsg'), false, err.message); }
}

/** تحويل الموعد لفاتورة بنقرة واحدة (سدّ الفجوة التي كانت appointment_type نصاً حراً بلا أي
 * صنف فعلي قابل للفوترة) — إضافة/حذف بنود خدمة حقيقية (صنف+كمية+سعر+موظفة منفّذة اختيارية)
 * على الموعد، ثم POST /appointments/:id/invoice الذي يبني مصفوفة items لـ performCheckout من
 * هذه البنود مباشرة، فلا يُعاد إدخال شيء يدوياً في نقطة البيع. */
async function openApptServicesPanel(appointment) {
  if (apptCardCloseTimer) { clearTimeout(apptCardCloseTimer); apptCardCloseTimer = null; }
  document.getElementById('apptFormCard').style.display = 'none';
  document.getElementById('apptFormCard').innerHTML = '';
  const card = document.getElementById('apptServicesCard');
  card.style.display = 'block';
  const [items, cashiers] = await Promise.all([Api.get('/inventory/items'), Api.get('/deposits/cashiers')]);
  const sellableItems = items.filter((i) => i.is_sellable);
  const itemOptions = '<option value="">اختر صنفاً/خدمة...</option>' + sellableItems.map((i) => `<option value="${i.id}" data-price="${i.price}">${escapeHtml(i.name)} — ${money(i.price)}</option>`).join('');
  const staffOptions = '<option value="">— موظفة الموعد (' + escapeHtml(appointment.resource_name || '—') + ')</option>' + apptEmployeesCache.map((e) => `<option value="${e.id}">${escapeHtml(e.name)}</option>`).join('');
  card.innerHTML = `
    <h3>خدمات الموعد والفوترة — ${escapeHtml(apptTypeLabel(appointment.appointment_type))} (${pcDash(appointment.customer_name)})</h3>
    <div class="field-row">
      <div class="field" style="flex:2;"><label>الصنف/الخدمة</label><select id="asItem">${itemOptions}</select></div>
      <div class="field"><label>الكمية</label><input id="asQty" type="number" min="0.01" step="0.01" value="1"></div>
      <div class="field"><label>السعر (اختياري — افتراضياً سعر الصنف)</label><input id="asPrice" type="number" min="0" step="0.01"></div>
      <div class="field" style="flex:1.4;"><label>الموظفة المنفّذة</label><select id="asStaff">${staffOptions}</select></div>
      <button class="btn btn-blue" id="asAddBtn" style="align-self:flex-end;">إضافة</button>
    </div>
    <div id="asMsg" class="msg" style="display:none; margin-top:6px;"></div>
    <table style="margin-top:8px;"><thead><tr><th>الصنف</th><th>الكمية</th><th>السعر</th><th>الموظفة</th><th></th></tr></thead><tbody id="asLinesBody"></tbody></table>
    <div style="margin-top:14px; border-top:1px dashed var(--line); padding-top:10px; display:flex; gap:8px; align-items:flex-end; flex-wrap:wrap;">
      <div class="field"><label>الكاشير</label><select id="asCashier">${cashiers.map((c) => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join('')}</select></div>
      <div class="field"><label>طريقة الدفع</label><select id="asPayMethod">
        <option value="نقدي">نقدي</option>
        <option value="credit_customer" ${appointment.customer_entity_id ? '' : 'disabled'}>آجل — عميلة${appointment.customer_entity_id ? '' : ' (الموعد بلا عميلة)'}</option>
      </select></div>
      <button class="btn btn-blue" id="asInvoiceBtn">تحويل لفاتورة</button>
      <button class="btn" id="asCloseBtn">إغلاق</button>
    </div>
    <div id="asInvoiceMsg" class="msg" style="display:none; margin-top:8px;"></div>`;
  document.getElementById('asItem').addEventListener('change', (e) => {
    const price = e.target.selectedOptions[0]?.dataset.price;
    document.getElementById('asPrice').placeholder = price ? Number(price).toFixed(2) : '';
  });
  document.getElementById('asCloseBtn').onclick = () => { card.style.display = 'none'; card.innerHTML = ''; };
  document.getElementById('asAddBtn').onclick = async () => {
    const msg = document.getElementById('asMsg');
    const itemId = document.getElementById('asItem').value;
    const qty = document.getElementById('asQty').value;
    const unitPrice = document.getElementById('asPrice').value;
    const staffEntityId = document.getElementById('asStaff').value || undefined;
    if (!itemId) { pcMsg(msg, false, 'اختر صنفاً/خدمة'); return; }
    try {
      await Api.post(`/appointments/${appointment.id}/services`, { itemId, qty, unitPrice: unitPrice || undefined, staffEntityId });
      document.getElementById('asQty').value = '1'; document.getElementById('asPrice').value = '';
      await refreshApptServicesLines(appointment);
    } catch (err) { pcMsg(msg, false, err.message); }
  };
  document.getElementById('asInvoiceBtn').onclick = async () => {
    const msg = document.getElementById('asInvoiceMsg');
    try {
      const invoice = await Api.post(`/appointments/${appointment.id}/invoice`, {
        cashierId: document.getElementById('asCashier').value,
        payMethod: document.getElementById('asPayMethod').value,
      });
      pcMsg(msg, true, `تم تحويل الموعد لفاتورة رقم ${invoice.number || invoice.id} بإجمالي ${money(invoice.total)}${invoice.depositSettled > 0 ? ` (سُوِّي منها ${money(invoice.depositSettled)} من العربون)` : ''}`);
      setTimeout(async () => { card.style.display = 'none'; card.innerHTML = ''; await loadApptList(); }, 1200);
    } catch (err) { pcMsg(msg, false, err.message); }
  };
  await refreshApptServicesLines(appointment);
}
async function refreshApptServicesLines(appointment) {
  const lines = await Api.get(`/appointments/${appointment.id}/services`);
  document.getElementById('asLinesBody').innerHTML = lines.length === 0 ? '<tr><td colspan="5" style="text-align:center; color:var(--muted);">لا توجد بنود بعد</td></tr>' : lines.map((l) => `
    <tr><td>${escapeHtml(l.item_name)}</td><td class="mono">${l.qty}</td><td class="mono">${money(l.unit_price)}</td><td>${l.staff_name ? escapeHtml(l.staff_name) : 'موظفة الموعد'}</td>
    <td><button class="btn del-entry" data-as-del="${l.id}">حذف</button></td></tr>`
  ).join('');
  document.getElementById('asLinesBody').querySelectorAll('[data-as-del]').forEach((b) => {
    b.onclick = async () => {
      try { await Api.del(`/appointments/${appointment.id}/services/${b.dataset.asDel}`); await refreshApptServicesLines(appointment); }
      catch (err) { pcMsg(document.getElementById('asMsg'), false, err.message); }
    };
  });
}

async function openApptNewForm(employees) {
  if (apptCardCloseTimer) { clearTimeout(apptCardCloseTimer); apptCardCloseTimer = null; }
  const card = document.getElementById('apptFormCard');
  card.style.display = 'block';
  const customers = await scLoadCustomers();
  const now = new Date(); now.setMinutes(Math.ceil(now.getMinutes() / 15) * 15, 0, 0);
  const inOneHour = new Date(now.getTime() + 60 * 60000);
  const isSalon = companyCache?.business_type === 'beauty_salon';
  // أنواع الصالون (طلب I) منفصلة تماماً عن أنواع المشغل النسائي الأصلية — لا تغيير لغير الصالون.
  const typeOptionsHtml = isSalon
    ? `<option value="service_visit">زيارة خدمة</option><option value="bridal_event">مناسبة/عروس</option><option value="home_visit">سحب منزلي</option><option value="other">أخرى</option>`
    : `<option value="measurement">أخذ مقاس</option><option value="fitting">بروفة/تجربة</option><option value="delivery">تسليم</option><option value="other">أخرى</option>`;
  card.innerHTML = `
    <h3>موعد جديد</h3>
    <div class="field-row">
      <div class="field"><label>نوع الموعد</label><select id="apptType">${typeOptionsHtml}</select></div>
      <div class="field"><label>المورد (العاملة المسؤولة)</label><select id="apptResource">${woEmployeeOptionsHtml(employees)}</select></div>
      <div class="field"><label>العميلة (اختياري)</label><select id="apptCustomer">${scCustomerOptionsHtml(customers)}</select></div>
    </div>
    <div id="apptSensitiveWarning"></div>
    <div class="field-row">
      <div class="field"><label>من</label><input type="datetime-local" id="apptStartsAt" value="${apptToLocalInputValue(now)}"></div>
      <div class="field"><label>إلى</label><input type="datetime-local" id="apptEndsAt" value="${apptToLocalInputValue(inOneHour)}"></div>
    </div>
    <div class="field" id="apptHomeAddressWrap" style="display:none;"><label>عنوان الزيارة (للسحب المنزلي)</label><input id="apptHomeAddress"></div>
    <div class="field" id="apptTravelFeeWrap" style="display:none;"><label>رسوم الانتقال (اختياري، ر.س)</label><input type="number" id="apptTravelFee" min="0" step="0.01"></div>
    <div class="field"><label>ملاحظة</label><input id="apptNote"></div>
    <div style="margin-top:12px; display:flex; gap:8px;"><button class="btn btn-blue" id="apptSaveBtn">حفظ</button><button class="btn" id="apptCancelFormBtn">إغلاق</button></div>
    <div id="apptFormMsg" class="msg" style="display:none; margin-top:8px;"></div>
    <div id="apptBridalDepositWrap" style="display:none; margin-top:10px; border-top:1px dashed var(--line); padding-top:10px;"></div>`;
  document.getElementById('apptCancelFormBtn').onclick = () => {
    if (apptCardCloseTimer) { clearTimeout(apptCardCloseTimer); apptCardCloseTimer = null; }
    card.style.display = 'none'; card.innerHTML = '';
  };
  if (isSalon) {
    document.getElementById('apptType').addEventListener('change', (e) => {
      document.getElementById('apptHomeAddressWrap').style.display = e.target.value === 'home_visit' ? 'block' : 'none';
      document.getElementById('apptTravelFeeWrap').style.display = (e.target.value === 'home_visit' || e.target.value === 'bridal_event') ? 'block' : 'none';
    });
  }
  // تحذير الملاحظة الحساسة عند الحجز (طلب I، الصالون) — نفس مبدأ pos العميلة: لا يظهر شيء
  // إطلاقاً لمن لا يملك صلاحية view_salon_sensitive_notes (الخادم نفسه يُخفيه).
  document.getElementById('apptCustomer').addEventListener('change', async (e) => {
    const warn = document.getElementById('apptSensitiveWarning');
    warn.innerHTML = '';
    if (!e.target.value) return;
    try {
      const c = await Api.get(`/customers/${e.target.value}`);
      if (c.extra?.salonSensitiveNotes) warn.innerHTML = `<div class="msg err" style="display:block; margin-top:6px;">⚠ ملاحظة حساسة: ${escapeHtml(c.extra.salonSensitiveNotes)}</div>`;
    } catch { /* ignore — not critical to booking */ }
  });
  const submit = async (allowConflict) => {
    const msg = document.getElementById('apptFormMsg');
    const resourceId = document.getElementById('apptResource').value;
    const apptType = document.getElementById('apptType').value;
    if (!resourceId) { pcMsg(msg, false, 'اختر العاملة المسؤولة عن الموعد'); return; }
    // عنوان السحب المنزلي (طلب I، البند 12) — بلا عمود جديد، يُحفظ في نفس حقل الملاحظة
    // الموجود أصلاً (نفس نمط ملاحظات المناسبة في المشغل النسائي).
    const homeAddress = document.getElementById('apptHomeAddress')?.value.trim();
    // رسوم الانتقال (طلب I، البند 12 — مناسبة/عروس وسحب منزلي) — رقم إرشادي يُحفظ في الملاحظة
    // ليتذكره الكاشير ويضيفه كسطر صنف خدمي عادي عند الفوترة الفعلية في نقطة البيع؛ لا ربط آلي
    // بالفاتورة لأن الموعد لا يحمل بنود مرتبطة بفاتورة (فجوة معروفة، ليست ضمن هذه المرحلة).
    const travelFeeRaw = document.getElementById('apptTravelFee')?.value;
    const travelFee = travelFeeRaw ? parseFloat(travelFeeRaw) : 0;
    const baseNote = document.getElementById('apptNote').value.trim();
    const parts = [];
    if (apptType === 'home_visit' && homeAddress) parts.push(`العنوان: ${homeAddress}`);
    if (travelFee > 0) parts.push(`رسوم الانتقال: ${travelFee.toFixed(2)} ر.س (تُضاف كسطر عند الفوترة)`);
    if (baseNote) parts.push(baseNote);
    const note = parts.length ? parts.join(' — ') : undefined;
    try {
      const customerEntityId = document.getElementById('apptCustomer').value || undefined;
      const created = await Api.post('/appointments', {
        resourceType: 'employee', resourceId,
        appointmentType: apptType,
        customerEntityId,
        startsAt: new Date(document.getElementById('apptStartsAt').value).toISOString(),
        endsAt: new Date(document.getElementById('apptEndsAt').value).toISOString(),
        note,
        allowConflict,
      });
      pcMsg(msg, true, 'تم حفظ الموعد');
      await loadApptList();
      // عربون المناسبة/العروس (طلب I، البند 7) — نفس نمط الدفعة المقدمة العام تماماً
      // (services/deposits.js's recordAdvanceDeposit)، مربوط بالموعد نفسه (ref_type='appointment').
      if (apptType === 'bridal_event' && customerEntityId) {
        await offerBridalDeposit(created.id, customerEntityId);
      } else {
        apptScheduleCardClose(800);
      }
    } catch (err) {
      if (!allowConflict && err.message.includes('تعارض')) {
        msg.className = 'msg err'; msg.style.display = 'block';
        msg.innerHTML = `${escapeHtml(err.message)} — <button class="btn" id="apptForceSaveBtn" style="margin-right:6px;">حفظ رغم التعارض</button>`;
        document.getElementById('apptForceSaveBtn').onclick = () => submit(true);
      } else { pcMsg(msg, false, err.message); }
    }
  };
  document.getElementById('apptSaveBtn').onclick = () => submit(false);
}

/** عربون حجز مناسبة/عروس — دفعة مقدمة عادية (kind='advance'، ضريبة عند التحصيل، تُسوّى لاحقاً
 * ضد فاتورة الحفل الفعلية)، وليست أموال أمانة (kind='trust') — نفس تمييز طلب I عن طلب G. */
async function offerBridalDeposit(appointmentId, customerEntityId) {
  const wrap = document.getElementById('apptBridalDepositWrap');
  const cashiers = await Api.get('/deposits/cashiers');
  wrap.style.display = 'block';
  wrap.innerHTML = `
    <h4 style="margin:0 0 8px 0;">تسجيل عربون الحجز (اختياري)</h4>
    <div class="field-row">
      <div class="field"><label>المبلغ</label><input id="apptDepositAmount" type="number" min="0" step="0.01"></div>
      <div class="field"><label>الصندوق/الكاشير</label><select id="apptDepositCashier">${cashiers.map((c) => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join('')}</select></div>
      <button class="btn btn-blue" id="apptDepositSaveBtn" style="align-self:flex-end;">تسجيل العربون</button>
    </div>
    <div id="apptDepositMsg" class="msg" style="display:none; margin-top:6px;"></div>`;
  document.getElementById('apptDepositSaveBtn').onclick = async () => {
    const msg = document.getElementById('apptDepositMsg');
    const amount = parseFloat(document.getElementById('apptDepositAmount').value);
    const cashierId = document.getElementById('apptDepositCashier').value;
    if (!(amount > 0)) { pcMsg(msg, false, 'المبلغ يجب أن يكون أكبر من صفر'); return; }
    try {
      await Api.post('/deposits/advance', { refType: 'appointment', refId: appointmentId, customerEntityId, amount, cashierId });
      pcMsg(msg, true, 'تم تسجيل العربون');
      apptScheduleCardClose(900);
    } catch (err) { pcMsg(msg, false, err.message); }
  };
}
