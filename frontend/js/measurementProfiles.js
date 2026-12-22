// ملفات مقاسات العملاء (متجر الأقمشة والتفصيل) — المرحلة الثانية. ملف القياس نفسه سطر في
// جدول مخصص صغير (customer_measurement_profiles)، لكن قيم المقاسات (الصدر/الخصر/الكتف/الكم/
// الطول/الرقبة) تُقرأ وتُكتب عبر آلية الحقول المخصصة العامة (custom-fields) تماماً كأي كيان
// آخر — انظر backend/src/routes/measurementProfiles.js لتفصيل السبب.
let mpCachedDefs = null;
async function mpLoadDefs() {
  if (!mpCachedDefs) mpCachedDefs = await Api.get(`/custom-fields/measurement_profile?bizType=${companyCache?.business_type || ''}`);
  return mpCachedDefs;
}

async function renderMeasurementProfilesPanel() {
  const panel = document.getElementById('sp-measurement-profiles');
  const customers = await scLoadCustomers();
  panel.innerHTML = `
    <div class="panel-header"><h2>ملفات مقاسات العملاء</h2></div>
    <div class="form-card">
      <div class="field-row">
        <div class="field" style="flex:2;"><label>العميل</label><select id="mpCustomerSelect">${scCustomerOptionsHtml(customers)}</select></div>
        <button class="btn" id="mpLoadBtn" style="align-self:flex-end;">عرض ملفات القياس</button>
        <button class="btn btn-blue" id="mpNewBtn" style="align-self:flex-end; margin-right:auto;">+ ملف قياس جديد</button>
      </div>
      <div id="mpListMsg" class="msg" style="display:none;"></div>
      <table><thead><tr><th>الوصف</th><th>نوع الملبس</th><th>آخر تحديث</th><th></th></tr></thead><tbody id="mpTableBody"></tbody></table>
    </div>
    <div id="mpFormCard" class="form-card" style="display:none;"></div>`;
  document.getElementById('mpLoadBtn').onclick = () => loadMpList();
  document.getElementById('mpNewBtn').onclick = () => openMpForm(null);
}

async function loadMpList() {
  const customerId = document.getElementById('mpCustomerSelect').value;
  if (!customerId) { pcMsg(document.getElementById('mpListMsg'), false, 'اختر عميلاً أولاً'); return; }
  try {
    const rows = await Api.get(`/measurement-profiles?customerId=${customerId}`);
    document.getElementById('mpTableBody').innerHTML = rows.map((r) => `
      <tr><td>${escapeHtml(r.label)}</td><td>${pcDash(r.garment_type)}</td><td>${r.updated_at ? String(r.updated_at).slice(0, 10) : ''}</td>
      <td><button class="btn" onclick="openMpForm('${r.id}')">فتح</button></td></tr>`
    ).join('') || '<tr><td colspan="4" style="text-align:center; color:var(--muted);">لا توجد ملفات قياس لهذا العميل</td></tr>';
  } catch (err) { pcMsg(document.getElementById('mpListMsg'), false, err.message); }
}

/** Renders a read-only list of a customer's measurement profiles into any container — reused
 * both by this screen's own list and, embedded, by the tailoring work-order form so a tailor
 * can see the customer's saved measurements while filling the order (per the requirement that
 * profiles be "visible ... on the tailoring order"), without a new work_orders column. */
async function renderMeasurementProfilesEmbedded(container, customerId) {
  if (!customerId) { container.innerHTML = ''; return; }
  try {
    const rows = await Api.get(`/measurement-profiles?customerId=${customerId}`);
    const defs = await mpLoadDefs();
    container.innerHTML = `<h4 style="margin:10px 0 4px;">ملفات مقاسات العميل</h4>` + (rows.length === 0
      ? '<div style="color:var(--muted); font-size:12.5px;">لا توجد ملفات قياس محفوظة لهذا العميل بعد</div>'
      : `<div style="display:flex; flex-wrap:wrap; gap:8px;">${rows.map((r) => `
          <div style="border:1px solid var(--line); border-radius:8px; padding:8px; font-size:12.5px; min-width:180px;">
            <strong>${escapeHtml(r.label)}</strong>${r.garment_type ? ' — ' + escapeHtml(r.garment_type) : ''}
            <div id="mpEmbed_${r.id}" style="color:var(--muted); margin-top:4px;">...</div>
          </div>`).join('')}</div>`);
    for (const r of rows) {
      Api.get(`/measurement-profiles/${r.id}`).then((detail) => {
        const el = document.getElementById(`mpEmbed_${r.id}`);
        if (!el) return;
        el.innerHTML = (detail.measurements || []).filter((m) => m.value != null).map((m) => `${escapeHtml(m.label)}: ${m.value}`).join(' · ') || 'لا توجد قيم مسجَّلة';
      }).catch(() => {});
    }
  } catch { container.innerHTML = ''; }
}

async function openMpForm(id) {
  const card = document.getElementById('mpFormCard');
  card.style.display = 'block';
  const defs = await mpLoadDefs();
  const detail = id ? await Api.get(`/measurement-profiles/${id}`) : null;
  const valueByKey = {};
  if (detail) (detail.measurements || []).forEach((m) => { valueByKey[m.fieldKey] = m.value; });
  card.innerHTML = `
    <h3>${id ? 'تعديل ملف قياس' : 'ملف قياس جديد'}</h3>
    <div class="field-row">
      <div class="field"><label>الوصف/العنوان</label><input id="mpLabel" value="${detail ? escapeHtml(detail.label) : ''}" placeholder="مثال: ثوب يومي"></div>
      <div class="field"><label>نوع الملبس</label><input id="mpGarmentType" value="${detail ? escapeHtml(detail.garment_type || '') : ''}" placeholder="ثوب / بدلة / فستان..."></div>
    </div>
    <div class="field-row" style="flex-wrap:wrap;">
      ${defs.map((d) => `<div class="field"><label>${escapeHtml(d.label)}</label><input type="${d.field_type === 'number' ? 'number' : 'text'}" step="0.1" data-mpf="${d.field_key}" value="${valueByKey[d.field_key] ?? ''}"></div>`).join('')}
    </div>
    <div class="field"><label>ملاحظات</label><input id="mpNotes" value="${detail ? escapeHtml(detail.notes || '') : ''}"></div>
    ${id ? pcAttachmentsHtml('mpAtt') : '<div style="color:var(--muted); font-size:12px;">يمكن إضافة صور/مرفقات بعد الحفظ.</div>'}
    <div style="margin-top:12px; display:flex; gap:8px;">
      <button class="btn btn-blue" id="mpSaveBtn">حفظ</button>
      ${id ? '<button class="btn" id="mpDeleteBtn" style="color:#B3261E;">حذف</button>' : ''}
      <button class="btn" id="mpCancelBtn">إغلاق</button>
    </div>
    <div id="mpFormMsg" class="msg" style="display:none; margin-top:8px;"></div>`;
  if (id) pcRenderAttachmentsList('mpAtt', '/measurement-profiles', id, detail.attachments, () => openMpForm(id));
  document.getElementById('mpCancelBtn').onclick = () => { card.style.display = 'none'; card.innerHTML = ''; };
  document.getElementById('mpSaveBtn').onclick = async () => {
    const msg = document.getElementById('mpFormMsg');
    const label = document.getElementById('mpLabel').value.trim();
    if (!label) { pcMsg(msg, false, 'اسم/عنوان ملف القياس مطلوب'); return; }
    const measurements = {};
    card.querySelectorAll('[data-mpf]').forEach((el) => { measurements[el.dataset.mpf] = el.value === '' ? null : el.value; });
    const body = {
      customerEntityId: document.getElementById('mpCustomerSelect').value,
      label, garmentType: document.getElementById('mpGarmentType').value.trim() || undefined,
      notes: document.getElementById('mpNotes').value.trim() || undefined, measurements,
    };
    try {
      if (id) { await Api.put(`/measurement-profiles/${id}`, body); pcMsg(msg, true, 'تم الحفظ'); }
      else { const created = await Api.post('/measurement-profiles', body); pcMsg(msg, true, 'تم إنشاء ملف القياس'); setTimeout(() => openMpForm(created.id), 500); }
      await loadMpList();
    } catch (err) { pcMsg(msg, false, err.message); }
  };
  if (document.getElementById('mpDeleteBtn')) document.getElementById('mpDeleteBtn').onclick = async () => {
    if (!confirm('حذف ملف القياس هذا؟')) return;
    try { await Api.del(`/measurement-profiles/${id}`); card.style.display = 'none'; card.innerHTML = ''; await loadMpList(); } catch (err) { pcMsg(document.getElementById('mpFormMsg'), false, err.message); }
  };
}
