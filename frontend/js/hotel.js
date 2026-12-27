// الفنادق والشقق المفروشة — شاشات التشغيل (تطبيق "الفندق" في الشريط العلوي) وشاشات الإعداد (فئة
// "الفندق والشقق" في شجرة الإعدادات). كل جدول يمر عبر hTable فيحمل زري Excel/PDF تلقائياً
// (renderExportButtons العام)، وكل نموذج إجراء عبر hAsk.
const H_OP = { available: 'متاحة', occupied: 'مشغولة', out_of_service: 'خارج الخدمة' };
const H_HK = { dirty: 'متسخة', clean: 'نظيفة', inspected: 'مفتّشة' };
const H_STAY = { confirmed: 'مؤكد', checked_in: 'وصل', checked_out: 'غادر', cancelled: 'ملغى', no_show: 'لم يحضر' };
const H_SOURCE = { direct: 'مباشر', phone: 'هاتف', website: 'موقع', agency: 'مكتب', company: 'شركة' };
const H_TAX = { taxable: 'خاضع (15%)', zero_rated: 'نسبة صفرية', exempt: 'معفى', out_of_scope: 'خارج النطاق', per_line: 'حسب الصنف' };
const H_ID = { national_id: 'هوية وطنية', iqama: 'إقامة', passport: 'جواز سفر', gcc_id: 'هوية خليجية', other: 'أخرى' };
const H_KIND = { room: 'إيجار ليلة', monthly: 'إيجار شهري', addon: 'إضافة ليلية', service: 'خدمة', fee: 'رسم', utility: 'مرافق', damage: 'تلفيات', discount: 'خصم', pos: 'كاشير' };
const H_ITEM_KIND = { service: 'خدمة', addon: 'إضافة ليلية', fee: 'رسم إيواء/بلدية' };
const H_FOLIO = { open: 'مفتوح', closed: 'مغلق', transferred: 'محوَّل لآجل' };
const H_COVERS = { none: 'النزيل يدفع كل شيء', room: 'الشركة: الإقامة ورسومها — النزيل: الإضافات', all: 'الشركة تدفع كل شيء' };
const H_DAYS = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
const H_PAY = [['نقدي', 'نقدي'], ['شبكة', 'شبكة'], ['تحويل', 'تحويل']];

function hotelEnabled() { return ['hotel', 'custom'].includes(companyCache?.business_type); }
const hOffice = () => ['admin', 'accountant'].includes(currentUser?.role);
const hOpts = (map) => Object.entries(map);
const hAddDays = (d, n) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const hText = (v) => (v == null || v === '' ? '—' : escapeHtml(String(v)));

// ---------- أدوات العرض ----------
let hTableSeq = 0;
/** columns: [{key,label,type:'money'|undefined,map}]، actions: [{label,show(row),run(row)}]. */
function hTable(el, { title, columns, rows, actions = [], empty = 'لا توجد بيانات' }) {
  const id = `hTbl${++hTableSeq}`;
  const text = (c, r) => (c.map ? c.map(r[c.key], r) : r[c.key]);
  const cell = (c, r) => (c.type === 'money' ? (r[c.key] == null ? '—' : money(r[c.key])) : hText(text(c, r)));
  el.innerHTML = `
    <div class="panel-header" style="margin-bottom:8px;"><h3 style="margin:0; font-size:15px;">${escapeHtml(title)}</h3><div id="${id}Exp" style="display:flex; gap:6px;"></div></div>
    <div style="overflow-x:auto;"><table><thead><tr>${columns.map((c) => `<th>${escapeHtml(c.label)}</th>`).join('')}${actions.length ? '<th></th>' : ''}</tr></thead>
    <tbody id="${id}">${rows.map((r, i) => `<tr>${columns.map((c) => `<td>${cell(c, r)}</td>`).join('')}${actions.length ? `<td style="white-space:nowrap;">${actions.map((a, j) => (!a.show || a.show(r) ? `<button class="btn btn-outline btn-sm" data-r="${i}" data-a="${j}">${escapeHtml(a.label)}</button> ` : '')).join('')}</td>` : ''}</tr>`).join('')
      || `<tr><td colspan="${columns.length + 1}" class="empty-note">${escapeHtml(empty)}</td></tr>`}</tbody></table></div>`;
  el.querySelectorAll(`#${id} [data-a]`).forEach((b) => { b.onclick = () => hRun(() => actions[b.dataset.a].run(rows[b.dataset.r])); });
  renderExportButtons(`${id}Exp`, () => ({
    title, subtitle: '', columns: columns.map(({ key, label }) => ({ key, label })),
    rows: rows.map((r) => Object.fromEntries(columns.map((c) => [c.key, c.type === 'money' ? (r[c.key] == null ? '' : Number(r[c.key])) : (text(c, r) ?? '')]))),
  }));
}
async function hRun(fn) { try { await fn(); } catch (err) { alert(err.message); } }

function hFieldHtml(f, prefix) {
  const id = `${prefix}_${f.key}`;
  const v = f.value ?? '';
  const label = `<label>${escapeHtml(f.label)}${f.required ? ' *' : ''}</label>`;
  if (f.type === 'select') return `<div class="field">${label}<select id="${id}">${f.required && f.value == null ? '<option value="">اختر...</option>' : ''}${f.options.map(([k, l]) => `<option value="${escapeHtml(k)}" ${String(k) === String(v) ? 'selected' : ''}>${escapeHtml(l)}</option>`).join('')}</select></div>`;
  if (f.type === 'checkbox') return `<div class="field" style="align-self:flex-end;"><label><input type="checkbox" id="${id}" style="width:auto;" ${v ? 'checked' : ''}> ${escapeHtml(f.label)}</label></div>`;
  if (f.type === 'days') return `<div class="field" style="flex-basis:100%;">${label}<div id="${id}">${H_DAYS.map((d, i) => `<label style="display:inline-block; margin-left:10px;"><input type="checkbox" value="${i}" style="width:auto;" ${(v || []).includes(i) ? 'checked' : ''}> ${d}</label>`).join('')}</div></div>`;
  return `<div class="field"${f.wide ? ' style="flex:2;"' : ''}>${label}<input id="${id}" type="${f.type || 'text'}" ${f.type === 'number' ? 'step="any"' : ''} value="${escapeHtml(String(v))}" placeholder="${escapeHtml(f.placeholder || '')}"></div>`;
}
function hCollect(fields, prefix) {
  const out = {};
  for (const f of fields) {
    const el = document.getElementById(`${prefix}_${f.key}`);
    if (f.type === 'checkbox') out[f.key] = el.checked;
    else if (f.type === 'days') out[f.key] = [...el.querySelectorAll('input:checked')].map((x) => Number(x.value));
    else out[f.key] = f.type === 'number' ? (el.value === '' ? null : Number(el.value)) : el.value.trim();
    if (f.required && (out[f.key] === '' || out[f.key] == null)) throw new Error(`الحقل "${f.label}" مطلوب`);
  }
  return out;
}
/** نافذة إجراء: حقول ← تنفيذ. الخطأ يُعرَض داخلها وتبقى مفتوحة، والنجاح يُغلقها. */
function hAsk(title, fields, submit, { note, submitLabel = 'تأكيد' } = {}) {
  document.getElementById('hModal')?.remove();
  const wrap = document.createElement('div');
  wrap.id = 'hModal'; wrap.className = 'modal-overlay open';
  wrap.innerHTML = `<div class="modal-box wide"><div class="modal-close-bar"><button id="hModalClose">✕</button></div><div style="padding:0 18px 18px;">
    <h3>${escapeHtml(title)}</h3>${note ? `<p style="color:var(--muted); font-size:12.5px; line-height:1.8; white-space:pre-line;">${escapeHtml(note)}</p>` : ''}
    <div class="field-row">${fields.map((f) => hFieldHtml(f, 'hM')).join('')}</div>
    <button class="btn btn-blue" id="hModalOk">${escapeHtml(submitLabel)}</button><div class="msg err" id="hModalMsg" style="display:none;"></div></div></div>`;
  document.body.appendChild(wrap);
  document.getElementById('hModalClose').onclick = () => wrap.remove();
  const btn = document.getElementById('hModalOk');
  btn.onclick = async () => {
    btn.disabled = true;
    try { await submit(hCollect(fields, 'hM')); wrap.remove(); } catch (err) {
      const m = document.getElementById('hModalMsg'); m.textContent = err.message; m.style.display = 'block'; btn.disabled = false;
    }
  };
}
/** نموذج ثابت داخل الشاشة. */
function hForm(el, title, fields, submit, submitLabel = 'حفظ') {
  const p = `hF${++hTableSeq}`;
  el.innerHTML = `<div class="form-card"><h3>${escapeHtml(title)}</h3><div class="field-row">${fields.map((f) => hFieldHtml(f, p)).join('')}</div><button class="btn btn-blue" id="${p}Ok">${escapeHtml(submitLabel)}</button><div class="msg" id="${p}Msg" style="display:none;"></div></div>`;
  document.getElementById(`${p}Ok`).onclick = async () => {
    try { await submit(hCollect(fields, p)); } catch (err) { const m = document.getElementById(`${p}Msg`); if (m) pmMsg(m, false, err.message); }
  };
}
const hSlots = (el, ...ids) => { el.innerHTML = ids.map((i) => `<div id="${i}" style="margin-bottom:18px;"></div>`).join(''); return ids.map((i) => el.querySelector(`#${i}`)); };

async function hCashierOptions() {
  const list = await Api.get('/deposits/cashiers');
  return (currentUser.role === 'cashier' ? list.filter((c) => c.id === currentUser.cashierEntityId) : list).map((c) => [c.id, c.name]);
}
async function hCashierField() { const options = await hCashierOptions(); return { key: 'cashierId', label: 'الصندوق', type: 'select', options, value: options[0]?.[0] ?? null, required: true }; }
async function hCustomFields(entity, values = []) {
  const defs = await Api.get(`/custom-fields/${entity}?bizType=${companyCache?.business_type || ''}`);
  const by = new Map(values.map((v) => [v.field_key ?? v.fieldKey, v.value]));
  return defs.map((d) => ({
    key: `cf_${d.field_key}`, label: d.label, required: !!d.is_required, value: by.get(d.field_key),
    type: d.field_type === 'select' ? 'select' : ['number', 'date'].includes(d.field_type) ? d.field_type : 'text',
    options: d.field_type === 'select' ? [['', '—'], ...(d.select_options || []).map((o) => [o, o])] : undefined,
  }));
}
const hCfValues = (v) => Object.fromEntries(Object.entries(v).filter(([k]) => k.startsWith('cf_')).map(([k, x]) => [k.slice(3), x]));

// ---------- التنقّل ----------
const HOTEL_VIEWS = {
  board: renderHotelBoard, calendar: renderHotelCalendar, stays: renderHotelStays, guests: renderHotelGuests, folios: renderHotelFolios,
  housekeeping: renderHotelHousekeeping, monthly: renderHotelMonthly, audit: renderHotelAudit,
};
let hotelView = 'board';
function openHotelSub(key) {
  hotelView = key;
  document.querySelectorAll('#hotelSubnav button').forEach((b) => b.classList.toggle('active', b.dataset.hotelview === key));
  hShow((el) => HOTEL_VIEWS[key](el));
}
/** كل شاشة ترسم في حاوية جديدة: شاشة تُركت قبل اكتمال تحميلها تُكمل رسمها في حاويتها المنزوعة
 * فلا تطمس ما فُتح بعدها، ويُتجاهَل خطؤها. */
async function hShow(render) {
  const el = document.createElement('div');
  document.getElementById('hotelContent').replaceChildren(el);
  try { await render(el); } catch (err) { if (el.isConnected) el.innerHTML = `<div class="msg err">${escapeHtml(err.message)}</div>`; }
}
document.querySelectorAll('#hotelSubnav button').forEach((b) => b.addEventListener('click', () => openHotelSub(b.dataset.hotelview)));

// ---------- لوحة الغرف ----------
async function renderHotelBoard(el) {
  const [rooms, settings] = await Promise.all([Api.get('/hotel/rooms'), Api.get('/hotel/settings')]);
  const [head, board, table] = hSlots(el, 'hbHead', 'hbBoard', 'hbTable');
  const count = (f) => rooms.filter(f).length;
  head.innerHTML = `<div class="panel-header"><h2>لوحة الغرف — اليوم الفندقي ${hText(settings.businessDate)}</h2></div>
    <span class="badge">متاحة: ${count((r) => r.op_status === 'available')}</span> <span class="badge">مشغولة: ${count((r) => r.op_status === 'occupied')}</span>
    <span class="badge">خارج الخدمة: ${count((r) => r.op_status === 'out_of_service')}</span> <span class="badge warn">متسخة: ${count((r) => r.hk_status === 'dirty')}</span>`;
  const colors = { available: '#E4F0E7', occupied: 'var(--blue-soft)', out_of_service: 'var(--stamp-soft)' };
  const floors = [...new Set(rooms.map((r) => r.floor || '—'))];
  board.innerHTML = floors.map((f) => `<h3>الطابق ${hText(f)}</h3><div class="wh-grid">${rooms.filter((r) => (r.floor || '—') === f).map((r) => `
    <div class="wh-card" data-room="${r.id}" style="cursor:pointer; background:${colors[r.op_status]};">
      <strong style="font-size:18px;">${hText(r.room_no)}</strong> <span style="font-size:12px;">${hText(r.room_type_name)}</span><br>
      <span class="badge">${H_OP[r.op_status]}</span> <span class="badge ${r.hk_status === 'dirty' ? 'warn' : ''}">${H_HK[r.hk_status]}</span>
      ${r.has_open_maintenance ? '<span class="badge warn">صيانة</span>' : ''}${r.arriving_stay_id ? '<span class="badge">وصول اليوم</span>' : ''}
      ${r.guest_name ? `<div style="font-size:12.5px; margin-top:6px;">${escapeHtml(r.guest_name)} — حتى ${hText(r.departure_date)}</div>` : ''}
    </div>`).join('')}</div>`).join('') || '<p class="empty-note">لا توجد غرف — أضفها من الإعدادات ← الفندق والشقق ← الغرف وأنواعها</p>';
  board.querySelectorAll('[data-room]').forEach((c) => { c.onclick = () => hRoomActions(rooms.find((r) => r.id === c.dataset.room), () => renderHotelBoard(el)); });
  hTable(table, { title: 'حالة الغرف والتنظيف', rows: rooms, columns: [{ key: 'room_no', label: 'الغرفة' }, { key: 'floor', label: 'الطابق' }, { key: 'room_type_name', label: 'النوع' }, { key: 'op_status', label: 'التشغيل', map: (v) => H_OP[v] }, { key: 'hk_status', label: 'التنظيف', map: (v) => H_HK[v] }, { key: 'guest_name', label: 'النزيل' }, { key: 'departure_date', label: 'المغادرة' }] });
}
async function hRoomActions(r, reload) {
  if (r.stay_id) { await hRun(() => openHotelStay(r.stay_id)); return; }
  const staff = await Api.get('/hotel/housekeeping/staff');
  const actions = [['clean', 'تنظيف: أصبحت نظيفة'], ['inspected', 'اعتماد الفحص'], ['dirty', 'تعليم: متسخة'], ['maintenance', 'طلب صيانة (يخرجها من الإتاحة)'], ...(hOffice() ? [['block', 'إيقاف لفترة']] : [])];
  hAsk(`الغرفة ${r.room_no}`, [
    { key: 'action', label: 'الإجراء', type: 'select', options: actions, value: r.hk_status === 'dirty' ? 'clean' : 'maintenance' },
    { key: 'employeeEntityId', label: 'عاملة التنظيف', type: 'select', options: [['', '—'], ...staff.map((s) => [s.id, s.name])] },
    { key: 'note', label: 'وصف العطل / السبب / ملاحظة', wide: true }, { key: 'from', label: 'إيقاف من', type: 'date' }, { key: 'to', label: 'حتى (غير شامل)', type: 'date' },
  ], async (v) => {
    if (v.action === 'maintenance') await Api.post(`/hotel/rooms/${r.id}/maintenance`, { note: v.note });
    else if (v.action === 'block') await Api.post(`/hotel/rooms/${r.id}/block`, { from: v.from, to: v.to, reason: v.note });
    else await Api.post(`/hotel/rooms/${r.id}/housekeeping`, { status: v.action, employeeEntityId: v.employeeEntityId || null, note: v.note });
    await reload();
  });
}

// ---------- تقويم التوفر ----------
let hCalFrom = null;
async function renderHotelCalendar(el) {
  hCalFrom = hCalFrom || (await Api.get('/hotel/settings')).businessDate;
  const g = await Api.get(`/hotel/availability?from=${hCalFrom}&days=21`);
  const colors = { confirmed: 'var(--brass-soft)', checked_in: 'var(--blue-soft)', checked_out: 'var(--panel)' };
  const rowHtml = (r) => {
    let html = '';
    for (let i = 0; i < g.dates.length;) {
      const d = g.dates[i];
      const hit = g.slots.find((s) => s.room_id === r.id && s.starts_on <= d && s.ends_on > d) || g.blocks.find((b) => b.room_id === r.id && b.starts_on <= d && b.ends_on > d);
      if (!hit) { html += `<td data-free="${r.id}|${d}" style="cursor:pointer; padding:4px; border-left:1px solid var(--line); ${r.has_open_maintenance ? 'background:var(--stamp-soft);' : ''}"></td>`; i += 1; continue; }
      const span = g.dates.slice(i).filter((x) => x < hit.ends_on).length;
      const block = !hit.stay_id;
      html += `<td colspan="${span}" ${block ? `data-block="${hit.id}"` : `data-stay="${hit.stay_id}"`} style="cursor:pointer; padding:4px; font-size:11px; text-align:center; background:${block ? 'var(--stamp-soft)' : colors[hit.status]};">${block ? `⛔ ${hText(hit.reason)}` : `${escapeHtml(hit.guest_name)}${hit.group_name ? ` (${escapeHtml(hit.group_name)})` : ''}`}</td>`;
      i += span;
    }
    return `<tr><th style="white-space:nowrap;">${hText(r.room_no)} <span style="font-weight:400;">${hText(r.room_type_name)}</span></th>${html}</tr>`;
  };
  el.innerHTML = `<div class="panel-header"><h2>تقويم التوفر</h2><div style="display:flex; gap:8px; align-items:center;">
      <button class="btn btn-outline btn-sm" id="hCalPrev">◀ أسبوع</button><input type="date" id="hCalDate" value="${hCalFrom}"><button class="btn btn-outline btn-sm" id="hCalNext">أسبوع ▶</button>
      <button class="btn btn-blue btn-sm" id="hCalNew">+ حجز جديد</button><span id="hCalExp" style="display:flex; gap:6px;"></span></div></div>
    <p style="font-size:12px; color:var(--muted);">اضغط خانة فارغة لحجزها، أو حجزاً لفتحه. <span class="badge" style="background:var(--brass-soft)">مؤكد</span> <span class="badge" style="background:var(--blue-soft)">مقيم</span> <span class="badge">غادر</span> <span class="badge warn">موقوفة/صيانة</span></p>
    <div style="overflow-x:auto;"><table style="table-layout:fixed; min-width:1100px;"><thead><tr><th style="width:130px;">الغرفة</th>${g.dates.map((d) => `<th style="padding:4px; text-align:center;">${d.slice(5)}<br>${H_DAYS[new Date(`${d}T00:00:00Z`).getUTCDay()].slice(2)}</th>`).join('')}</tr></thead><tbody>${g.rooms.map(rowHtml).join('')}</tbody></table></div>`;
  const go = (d) => { hCalFrom = d; hRun(() => renderHotelCalendar(el)); };
  document.getElementById('hCalPrev').onclick = () => go(hAddDays(hCalFrom, -7));
  document.getElementById('hCalNext').onclick = () => go(hAddDays(hCalFrom, 7));
  document.getElementById('hCalDate').onchange = (e) => e.target.value && go(e.target.value);
  document.getElementById('hCalNew').onclick = () => hRun(() => openHotelBooking({ arrivalDate: hCalFrom }));
  el.querySelectorAll('[data-free]').forEach((c) => { c.onclick = () => { const [roomId, arrivalDate] = c.dataset.free.split('|'); hRun(() => openHotelBooking({ roomId, arrivalDate })); }; });
  el.querySelectorAll('[data-stay]').forEach((c) => { c.onclick = () => hRun(() => openHotelStay(c.dataset.stay)); });
  el.querySelectorAll('[data-block]').forEach((c) => { c.onclick = () => hRun(async () => { if (hOffice() && confirm('إلغاء إيقاف الغرفة؟')) { await Api.del(`/hotel/blocks/${c.dataset.block}`); await renderHotelCalendar(el); } }); });
  renderExportButtons('hCalExp', () => ({
    title: 'تقويم التوفر', subtitle: `${g.dates[0]} — ${g.dates[g.dates.length - 1]}`, columns: [{ key: 'room', label: 'الغرفة' }, ...g.dates.map((d) => ({ key: d, label: d.slice(5) }))],
    rows: g.rooms.map((r) => ({ room: r.room_no, ...Object.fromEntries(g.dates.map((d) => [d, g.slots.find((s) => s.room_id === r.id && s.starts_on <= d && s.ends_on > d)?.guest_name || (g.blocks.some((b) => b.room_id === r.id && b.starts_on <= d && b.ends_on > d) ? 'موقوفة' : '')])) })),
  }));
}

// ---------- حجز جديد ----------
const openHotelBooking = (prefill = {}) => hShow((el) => renderHotelBooking(el, prefill));
async function renderHotelBooking(el, prefill) {
  const [settings, rooms, companies, addons, guests, cashier, cf] = await Promise.all([
    Api.get('/hotel/settings'), Api.get('/hotel/rooms'), Api.get('/hotel/companies'), Api.get('/hotel/charge-items?kind=addon&activeOnly=true'), Api.get('/hotel/guests'), hCashierField(), hCustomFields('hotel_booking'),
  ]);
  const arrival = prefill.arrivalDate && prefill.arrivalDate > settings.businessDate ? prefill.arrivalDate : settings.businessDate;
  const guestOptions = guests.filter((g) => !g.is_blacklisted).map((g) => [g.id, `${g.name}${g.phone ? ` — ${g.phone}` : ''}`]);
  const main = [
    { key: 'guestEntityId', label: 'النزيل', type: 'select', options: guestOptions, value: prefill.guestEntityId ?? null, required: true },
    { key: 'source', label: 'مصدر الحجز', type: 'select', options: hOpts(H_SOURCE), value: 'direct' }, { key: 'groupName', label: 'اسم المجموعة (اختياري)' },
    { key: 'companyEntityId', label: 'الشركة', type: 'select', options: [['', '—'], ...companies.filter((c) => c.is_active).map((c) => [c.id, c.name])] },
    { key: 'companyCovers', label: 'تقسيم الحساب', type: 'select', options: hOpts(H_COVERS), value: 'none' }, { key: 'note', label: 'ملاحظات', wide: true }, ...cf,
  ];
  const depositFields = [{ key: 'amount', label: 'عربون (شامل الضريبة)', type: 'number' }, { key: 'payMethodLabel', label: 'طريقة الدفع', type: 'select', options: H_PAY }, { ...cashier, required: false },
    { key: 'payer', label: 'دافع العربون', type: 'select', options: [['guest', 'النزيل'], ['company', 'الشركة']], value: 'guest' }];
  const lineFields = (n, l) => [
    { key: `room${n}`, label: 'الغرفة', type: 'select', options: rooms.map((r) => [r.id, `${r.room_no} — ${r.room_type_name} (${r.capacity})`]), value: l.roomId ?? null, required: true },
    { key: `from${n}`, label: 'الوصول', type: 'date', value: l.arrivalDate, required: true }, { key: `to${n}`, label: 'المغادرة', type: 'date', value: l.departureDate, required: true },
    { key: `count${n}`, label: 'عدد النزلاء', type: 'number', value: l.guestsCount ?? 1, required: true }, { key: `guest${n}`, label: 'نزيل الغرفة (إن اختلف)', type: 'select', options: [['', 'نفس صاحب الحجز'], ...guestOptions], value: l.guestId },
    { key: `comp${n}`, label: 'المرافقون', value: l.companions }, { key: `mode${n}`, label: 'نوع الإقامة', type: 'select', options: [['nightly', 'ليلية'], ['monthly', 'شهرية بعقد']], value: l.mode || 'nightly' },
    { key: `rate${n}`, label: 'سعر يدوي (صلاحية)', type: 'number', value: l.rate }, { key: `reason${n}`, label: 'سبب السعر اليدوي', value: l.reason },
    ...addons.map((a) => ({ key: `addon${n}_${a.id}`, label: `${a.name} (${money(a.price)}/ليلة) — العدد`, type: 'number', value: l[`addon_${a.id}`] })),
  ];
  let lines = [{ roomId: prefill.roomId, arrivalDate: arrival, departureDate: hAddDays(arrival, 1) }];
  const readLines = () => lines.map((_, n) => {
    const get = (k) => document.getElementById(`hB_${k}${n}`)?.value;
    return { roomId: get('room') || null, arrivalDate: get('from'), departureDate: get('to'), guestsCount: get('count'), guestId: get('guest'), companions: get('comp'), mode: get('mode'), rate: get('rate'), reason: get('reason'),
      ...Object.fromEntries(addons.map((a) => [`addon_${a.id}`, document.getElementById(`hB_addon${n}_${a.id}`)?.value])) };
  });
  el.innerHTML = `<div class="panel-header"><h2>حجز جديد</h2><button class="btn btn-outline btn-sm" id="hbGuest">+ نزيل جديد</button></div>
    <div class="form-card"><div class="field-row">${main.map((f) => hFieldHtml(f, 'hB')).join('')}</div></div><div id="hbLines"></div>
    <button class="btn btn-outline btn-sm" id="hbAdd">+ غرفة أخرى (حجز مجموعة)</button> <button class="btn btn-outline btn-sm" id="hbQuote">احسب السعر</button><div id="hbQuoteOut" style="margin:10px 0;"></div>
    <div class="form-card"><h3>العربون</h3><div class="field-row">${depositFields.map((f) => hFieldHtml(f, 'hBD')).join('')}</div></div>
    <button class="btn btn-blue" id="hbSave">حفظ الحجز</button><div class="msg err" id="hbMsg" style="display:none;"></div>`;
  const drawLines = () => {
    document.getElementById('hbLines').innerHTML = lines.map((l, n) => `<div class="form-card"><h3>غرفة ${n + 1} ${lines.length > 1 ? `<button class="btn btn-outline btn-sm" data-del="${n}">حذف</button>` : ''}</h3><div class="field-row">${lineFields(n, l).map((f) => hFieldHtml(f, 'hB')).join('')}</div></div>`).join('');
    document.querySelectorAll('#hbLines [data-del]').forEach((b) => { b.onclick = () => { lines = readLines(); lines.splice(Number(b.dataset.del), 1); drawLines(); }; });
  };
  drawLines();
  document.getElementById('hbAdd').onclick = () => { lines = readLines(); lines.push({ arrivalDate: lines[0].arrivalDate, departureDate: lines[0].departureDate }); drawLines(); };
  document.getElementById('hbGuest').onclick = () => hRun(() => hGuestForm(null, (g) => openHotelBooking({ ...prefill, guestEntityId: g.id })));
  document.getElementById('hbQuote').onclick = () => hRun(async () => {
    const company = document.getElementById('hB_companyEntityId').value;
    const parts = [];
    for (const l of readLines()) {
      const room = rooms.find((r) => r.id === l.roomId);
      if (!room || l.mode === 'monthly') continue;
      const q = await Api.get(`/hotel/quote?roomTypeId=${room.room_type_id}&arrivalDate=${l.arrivalDate}&departureDate=${l.departureDate}${company ? `&companyEntityId=${company}` : ''}`);
      parts.push(`<div class="form-card"><strong>غرفة ${hText(room.room_no)}: ${money(q.reduce((s, n) => s + n.price, 0))}</strong><br><span style="font-size:12px;">${q.map((n) => `${n.date}: ${money(n.price)}${n.priceListName ? ` (${escapeHtml(n.priceListName)})` : ''}`).join(' • ')}</span></div>`);
    }
    document.getElementById('hbQuoteOut').innerHTML = parts.join('') || 'اختر غرفة بإقامة ليلية';
  });
  document.getElementById('hbSave').onclick = async () => {
    const btn = document.getElementById('hbSave'); btn.disabled = true;
    try {
      const v = hCollect(main, 'hB'); const d = hCollect(depositFields, 'hBD');
      lines.forEach((l, n) => hCollect(lineFields(n, l), 'hB'));
      const booking = await Api.post('/hotel/bookings', {
        ...v, companyEntityId: v.companyEntityId || null, customFieldValues: hCfValues(v), deposit: d.amount > 0 ? d : null,
        rooms: readLines().map((l) => ({
          roomId: l.roomId, arrivalDate: l.arrivalDate, departureDate: l.departureDate, guestsCount: Number(l.guestsCount), guestEntityId: l.guestId || null, companions: l.companions,
          monthly: l.mode === 'monthly' ? { amount: l.rate || null, reason: l.reason } : null, rateOverride: l.mode !== 'monthly' && l.rate !== '' ? { rate: l.rate, reason: l.reason } : null,
          addons: addons.filter((a) => Number(l[`addon_${a.id}`]) > 0).map((a) => ({ chargeItemId: a.id, qty: Number(l[`addon_${a.id}`]) })),
        })),
      });
      await openHotelStay(booking.stays[0].id);
    } catch (err) { const m = document.getElementById('hbMsg'); m.textContent = err.message; m.style.display = 'block'; btn.disabled = false; }
  };
}

// ---------- الحجوزات ----------
const H_STAY_COLS = [{ key: 'booking_no', label: 'الحجز' }, { key: 'group_name', label: 'المجموعة' }, { key: 'guest_name', label: 'النزيل' }, { key: 'room_no', label: 'الغرفة' }, { key: 'room_type_name', label: 'النوع' }, { key: 'arrival_date', label: 'الوصول' }, { key: 'departure_date', label: 'المغادرة' }, { key: 'source', label: 'المصدر', map: (v) => H_SOURCE[v] || v }, { key: 'company_name', label: 'الشركة' }, { key: 'status', label: 'الحالة', map: (v) => H_STAY[v] }];
async function renderHotelStays(el) {
  const { businessDate } = await Api.get('/hotel/settings');
  const [filter, today, list] = hSlots(el, 'hsFilter', 'hsToday', 'hsList');
  const open = [{ label: 'فتح', run: (r) => openHotelStay(r.id) }];
  const all = await Api.get('/hotel/stays');
  hTable(today, { title: `وصول ومغادرة اليوم ${businessDate}`, columns: H_STAY_COLS, actions: open, empty: 'لا وصول ولا مغادرة اليوم',
    rows: all.filter((s) => (s.status === 'confirmed' && s.arrival_date <= businessDate) || (s.status === 'checked_in' && s.departure_date <= businessDate)) });
  const load = async (v = {}) => hTable(list, { title: 'الحجوزات والإقامات', columns: H_STAY_COLS, actions: open, rows: await Api.get(`/hotel/stays?${new URLSearchParams(Object.entries(v).filter(([, x]) => x))}`) });
  hForm(filter, 'الحجوزات', [{ key: 'query', label: 'بحث (نزيل/حجز/غرفة/مجموعة)' }, { key: 'status', label: 'الحالة', type: 'select', options: [['', 'الكل'], ...hOpts(H_STAY)] }, { key: 'from', label: 'من', type: 'date' }, { key: 'to', label: 'إلى', type: 'date' }], load, 'بحث');
  const add = document.createElement('button'); add.className = 'btn btn-blue'; add.textContent = '+ حجز جديد'; add.style.marginRight = '8px'; add.onclick = () => hRun(() => openHotelBooking());
  filter.querySelector('button').after(add);
  await load();
}

// ---------- بطاقة الإقامة ----------
async function openHotelStay(id) {
  if (!document.getElementById('view-hotel').classList.contains('active')) openApp('hotel');
  await hShow((el) => renderHotelStay(el, id));
}
async function renderHotelStay(el, id) {
  const s = await Api.get(`/hotel/stays/${id}`);
  const reload = () => openHotelStay(id);
  const live = s.status === 'confirmed' || s.status === 'checked_in';
  const post = (path, body) => Api.post(`/hotel/stays/${id}/${path}`, body);
  const guestFolio = s.folios.find((f) => f.payer_type === 'guest');
  const actions = [
    [s.status === 'confirmed', 'تسجيل الدخول', async () => {
      const g = await Api.get(`/hotel/guests/${s.guest_entity_id}`);
      if (!g.hasIdentity) { hGuestForm(g, reload); return; }
      hAsk(`تسجيل دخول — ${s.guest_name} — غرفة ${s.room_no}`, [{ key: 'confirmGuestData', label: 'طابقتُ بيانات النزيل مع وثيقته', type: 'checkbox' }, { key: 'deposit', label: 'عربون إضافي', type: 'number' }, { key: 'security', label: 'ضمان مسترد (بلا ضريبة)', type: 'number' }, { key: 'payMethodLabel', label: 'طريقة الدفع', type: 'select', options: H_PAY }, await hCashierField()],
        async (v) => { await post('check-in', v); await reload(); }, { note: `نوع الوثيقة: ${H_ID[g.id_type] || '—'}${g.identityHidden ? ' — الرقم مسجَّل ومحجوب حسب صلاحيتك' : ` — ${g.id_number}`}\nالجنسية: ${g.nationality || '—'} — الجوال: ${g.phone || '—'}` });
    }],
    [s.status === 'checked_in', 'تسجيل المغادرة', async () => hAsk(`مغادرة — غرفة ${s.room_no}`, [
      { key: 'amount', label: 'المبلغ المقبوض الآن', type: 'number', value: Math.max(0, guestFolio.balance) || '' }, { key: 'payMethodLabel', label: 'طريقة الدفع', type: 'select', options: H_PAY },
      { key: 'receiptAccountCode', label: 'يُقيَّد على', type: 'select', options: [['1000', 'الصندوق'], ['1010', 'البنك']], value: '1000' }, await hCashierField(),
      { key: 'securityDeduction', label: `اقتطاع من الضمان (المحتفظ به ${money(s.securityHeld)})`, type: 'number' }, { key: 'transferToCredit', label: 'تحويل المتبقي لحساب آجل (صلاحية)', type: 'checkbox' }, { key: 'confirmNoRoomCharge', label: 'مغادرة دون إيجار (استخدام نهاري)', type: 'checkbox' },
    ], async (v) => {
      const r = await post('check-out', { ...v, payments: v.amount > 0 ? [{ amount: v.amount, receiptAccountCode: v.receiptAccountCode, payMethodLabel: v.payMethodLabel }] : [] });
      await reload();
      if (r.invoice && confirm('تمت المغادرة. طباعة الفاتورة؟')) await printHotelInvoice(r.invoice.id);
    }, { note: `رصيد حساب النزيل الآن: ${money(guestFolio.balance)}. تُصدَر الفاتورة ويُسوّى العربون ويُرَد الضمان المتبقي تلقائياً، وتتحول الغرفة إلى "متسخة". ليالٍ أُقيمت ولم يصلها التدقيق الليلي تُضاف عند التنفيذ فيُعرض المبلغ الجديد.` })],
    [s.status === 'checked_in', '+ خدمة', async () => {
      const items = (await Api.get('/hotel/charge-items?activeOnly=true')).filter((i) => i.kind !== 'fee');
      hAsk('تحميل خدمة على الحساب', [{ key: 'chargeItemId', label: 'الخدمة', type: 'select', options: items.map((i) => [i.id, `${i.name} — ${Number(i.price) ? money(i.price) : 'سعر مفتوح'}`]), value: items[0]?.id }, { key: 'qty', label: 'الكمية', type: 'number', value: 1 }, { key: 'unitPrice', label: 'سعر مختلف (صلاحية)', type: 'number' }, { key: 'kind', label: 'التصنيف', type: 'select', options: [['service', 'خدمة'], ['damage', 'تلفيات/مفقودات']] }, { key: 'description', label: 'الوصف' }, { key: 'date', label: 'تاريخ سابق (صلاحية)', type: 'date' }, { key: 'reason', label: 'السبب (للسعر المختلف أو اليوم المُقفل)' }], async (v) => { await post('charges', v); await reload(); });
    }],
    [s.status === 'checked_in' && s.rate_mode === 'monthly', '+ قراءة كهرباء/ماء', async () => {
      const types = await Api.get('/hotel/utility-types');
      if (!types.length) throw new Error('عرّف أنواع رسوم المرافق أولاً: الإعدادات ← الفندق والشقق ← رسوم المرافق');
      hAsk('قراءة عدّاد / رسم مرافق', [{ key: 'chargeTypeId', label: 'النوع', type: 'select', options: types.map((t) => [t.id, t.name]), value: types[0].id }, { key: 'previousReading', label: 'القراءة السابقة (فارغ = آخر قراءة للغرفة)', type: 'number' }, { key: 'currentReading', label: 'القراءة الحالية', type: 'number' }, { key: 'fixedAmount', label: 'أو مبلغ ثابت', type: 'number' }], async (v) => { await post('utilities', v); await reload(); });
    }],
    [live, 'تعديل التواريخ', () => hAsk('تعديل التواريخ', [...(s.status === 'confirmed' ? [{ key: 'arrivalDate', label: 'الوصول', type: 'date', value: s.arrival_date }] : []), { key: 'departureDate', label: 'المغادرة', type: 'date', value: s.departure_date }], async (v) => { await post('dates', v); await reload(); })],
    [live, 'نقل لغرفة أخرى', async () => {
      const { businessDate } = await Api.get('/hotel/settings');
      const free = await Api.get(`/hotel/rooms/available?from=${s.status === 'checked_in' ? businessDate : s.arrival_date}&to=${s.departure_date}`);
      hAsk('نقل / ترقية', [{ key: 'toRoomId', label: 'الغرفة المتاحة', type: 'select', options: free.map((r) => [r.id, `${r.room_no} — ${r.room_type_name}`]), value: null, required: true }, { key: 'reason', label: 'السبب', required: true }, { key: 'reprice', label: 'إعادة التسعير بسعر النوع الجديد (بدونه يبقى السعر المتفق عليه)', type: 'checkbox' }], async (v) => { await post('move', v); await reload(); });
    }],
    [live && s.rate_mode === 'nightly', 'تعديل السعر', () => hAsk('تعديل سعر الليالي غير المرحَّلة (صلاحية)', [{ key: 'from', label: 'من ليلة', type: 'date' }, { key: 'to', label: 'إلى ليلة', type: 'date' }, { key: 'rate', label: 'السعر الجديد (شامل الضريبة)', type: 'number', required: true }, { key: 'reason', label: 'السبب', required: true }], async (v) => { await post('rates', { ...v, from: v.from || null, to: v.to || null }); await reload(); })],
    ...[['cancel', 'إلغاء الحجز'], ['no-show', 'لم يحضر']].map(([path, label]) => [s.status === 'confirmed', label, async () => hAsk(label, [{ key: 'reason', label: 'السبب', required: true }, await hCashierField(), { key: 'overrideForfeitPercent', label: 'تجاوز نسبة الاحتجاز % (صلاحية)', type: 'number' }], async (v) => {
      const r = await post(path, v); alert(`تم. رُدَّ للنزيل ${money(r.refunded)} — احتُجز ${money(r.forfeitedNet)} (صافٍ من الضريبة)`); await reload();
    }, { note: 'يُرَد العربون أو يُحتجز حسب سياسة الإلغاء المضبوطة في إعدادات الفندق.' })]),
  ].filter(([show]) => show);

  el.innerHTML = `<div class="panel-header"><h2>${escapeHtml(s.guest_name)} — غرفة ${hText(s.room_no)} <span class="badge">${H_STAY[s.status]}</span></h2><button class="btn btn-outline btn-sm" id="hStayBack">رجوع</button></div>
    <div class="form-card" style="line-height:2; font-size:13px;">الحجز ${hText(s.booking_no)}${s.group_name ? ` — مجموعة ${escapeHtml(s.group_name)}` : ''} — ${hText(s.room_type_name)} — من ${s.arrival_date} إلى ${s.departure_date} — ${s.guests_count} نزيل${s.companions ? ` (المرافقون: ${escapeHtml(s.companions)})` : ''} — المصدر: ${hText(H_SOURCE[s.source] || s.source)}
      ${s.company_name ? `<br>الشركة: ${escapeHtml(s.company_name)} — ${H_COVERS[s.company_covers]}` : ''}${s.securityHeld ? `<br>ضمان محتفظ به: ${money(s.securityHeld)}` : ''}${s.status_reason ? `<br>السبب: ${escapeHtml(s.status_reason)}` : ''}
      <div style="display:flex; gap:8px; flex-wrap:wrap; margin-top:8px;">${actions.map(([, label], i) => `<button class="btn ${i === 0 ? 'btn-blue' : 'btn-outline'} btn-sm" data-act="${i}">${escapeHtml(label)}</button>`).join('')}</div></div>
    <div id="hStayFolios"></div><div id="hStayRuns"></div><div id="hStayNights"></div><div id="hStayMoves"></div>`;
  document.getElementById('hStayBack').onclick = () => openHotelSub(hotelView);
  el.querySelectorAll('[data-act]').forEach((b) => { b.onclick = () => hRun(actions[b.dataset.act][2]); });
  hSlots(document.getElementById('hStayFolios'), ...s.folios.map((_, i) => `hFol${i}`)).forEach((box, i) => drawHotelFolio(box, s.folios[i], s.folios, reload));
  if (s.monthlyRuns.length) hTable(document.getElementById('hStayRuns'), { title: 'جدول دفعات العقد الشهري', rows: s.monthlyRuns, columns: H_RUN_COLS, actions: hRunActions(reload) });
  if (s.nights.length) hTable(document.getElementById('hStayNights'), { title: 'أسعار الليالي', rows: s.nights, columns: [{ key: 'night_date', label: 'الليلة' }, { key: 'rate', label: 'السعر', type: 'money' }, { key: 'price_list_name', label: 'القائمة', map: (v) => v || 'السعر العادي' }, { key: 'override_reason', label: 'سبب التعديل اليدوي' }, { key: 'override_by_name', label: 'بواسطة' }, { key: 'posted_at', label: 'الترحيل', map: (v) => (v ? 'مرحَّلة' : 'لم تُرحَّل') }] });
  if (s.moves.length) hTable(document.getElementById('hStayMoves'), { title: 'نقل الغرف', rows: s.moves, columns: [{ key: 'move_date', label: 'التاريخ' }, { key: 'from_room', label: 'من' }, { key: 'to_room', label: 'إلى' }, { key: 'reason', label: 'السبب' }, { key: 'moved_by_name', label: 'بواسطة' }] });
}

// ---------- حساب النزيل ----------
function drawHotelFolio(box, f, siblings, reload) {
  const other = siblings.find((x) => x.id !== f.id && x.status === 'open');
  box.innerHTML = `<div class="form-card"><h3>حساب ${hText(f.folio_no)} — ${f.payer_type === 'company' ? 'الشركة' : 'النزيل'}: ${escapeHtml(f.payer_name)} <span class="badge">${H_FOLIO[f.status]}</span></h3>
    <p>البنود: ${money(f.chargesTotal)} — غير مفوتر: ${money(f.unbilled)} — فواتير مستحقة: ${money(f.invoiceDue)} — عربون: ${money(f.depositHeld)} — <strong>الرصيد: ${money(f.balance)}</strong></p>
    <div style="display:flex; gap:8px; flex-wrap:wrap; margin-bottom:12px;"><button class="btn btn-blue btn-sm" data-f="pay">استلام دفعة</button>${f.status === 'open' ? '<button class="btn btn-outline btn-sm" data-f="invoice">إصدار فاتورة</button><button class="btn btn-outline btn-sm" data-f="close">إغلاق الحساب</button>' : ''}</div>
    <div data-t="charges"></div><div data-t="invoices"></div><div data-t="payments"></div></div>`;
  const on = (k, fn) => { const b = box.querySelector(`[data-f="${k}"]`); if (b) b.onclick = () => hRun(fn); };
  on('pay', async () => hAsk('استلام دفعة', [{ key: 'amount', label: 'المبلغ', type: 'number', value: f.balance > 0 ? f.balance : '', required: true }, { key: 'payMethodLabel', label: 'طريقة الدفع', type: 'select', options: H_PAY }, { key: 'receiptAccountCode', label: 'يُقيَّد على', type: 'select', options: [['1000', 'الصندوق'], ['1010', 'البنك (لسداد فواتير فقط)']], value: '1000' }, await hCashierField()],
    async (v) => { await Api.post(`/hotel/folios/${f.id}/payments`, v); await reload(); }, { note: 'يُسدِّد الفواتير المفتوحة أولاً؛ وما زاد يُسجَّل عربوناً بفاتورة دفعة مقدمة.' }));
  on('invoice', async () => hAsk('إصدار فاتورة بالبنود غير المفوترة', [await hCashierField()], async (v) => { const inv = await Api.post(`/hotel/folios/${f.id}/invoice`, v); await reload(); await printHotelInvoice(inv.id); }));
  on('close', async () => hAsk('إغلاق الحساب', [{ key: 'transferToCredit', label: 'تحويل الرصيد لحساب آجل (صلاحية)', type: 'checkbox' }, await hCashierField()], async (v) => { await Api.post(`/hotel/folios/${f.id}/close`, v); await reload(); }));
  const free = (c) => f.status === 'open' && !c.invoice_id && !c.voided_at && c.kind !== 'pos';
  hTable(box.querySelector('[data-t="charges"]'), {
    title: `بنود الحساب ${f.folio_no}`, rows: f.charges,
    columns: [{ key: 'charge_date', label: 'التاريخ' }, { key: 'kind', label: 'النوع', map: (v) => H_KIND[v] }, { key: 'description', label: 'البيان' }, { key: 'net_amount', label: 'الصافي', type: 'money' }, { key: 'vat_amount', label: 'الضريبة', type: 'money' }, { key: 'total_amount', label: 'الإجمالي', type: 'money' }, { key: 'tax_treatment', label: 'المعاملة', map: (v) => H_TAX[v] }, { key: 'invoice_number', label: 'الفاتورة', map: (v, r) => (r.voided_at ? `ملغى: ${r.void_reason}` : r.credit_note_id ? `${v} (أُشعر دائناً)` : v) }],
    actions: [
      { label: 'خصم', show: (c) => free(c) && c.kind !== 'discount', run: (c) => hAsk(`خصم على: ${c.description}`, [{ key: 'amount', label: 'مبلغ الخصم (شامل الضريبة)', type: 'number', required: true }, { key: 'reason', label: 'السبب', required: true }], async (v) => { await Api.post(`/hotel/charges/${c.id}/discount`, v); await reload(); }) },
      { label: 'إلغاء', show: free, run: (c) => hAsk(`إلغاء: ${c.description}`, [{ key: 'reason', label: 'السبب', required: true }], async (v) => { await Api.post(`/hotel/charges/${c.id}/void`, v); await reload(); }) },
      { label: 'نقل', show: (c) => free(c) && !!other, run: async (c) => { if (confirm(`نقل البند إلى حساب ${other.payer_name}؟`)) { await Api.post(`/hotel/charges/${c.id}/move`, { toFolioId: other.id }); await reload(); } } },
    ],
  });
  if (f.invoices.length) hTable(box.querySelector('[data-t="invoices"]'), {
    title: 'الفواتير', rows: f.invoices, columns: [{ key: 'number', label: 'الرقم' }, { key: 'business_date', label: 'التاريخ' }, { key: 'total', label: 'الإجمالي', type: 'money' }, { key: 'returned', label: 'إشعارات دائنة', type: 'money' }, { key: 'allocated', label: 'المسدَّد', type: 'money' }, { key: 'remaining', label: 'المتبقي', type: 'money' }],
    actions: [{ label: 'طباعة', show: (i) => !i.is_pos, run: (i) => printHotelInvoice(i.id) }, { label: 'إشعار دائن', show: (i) => !i.is_pos && hOffice() && i.returned < i.total, run: (i) => {
      const lines = f.charges.filter((c) => c.invoice_id === i.id && !c.credit_note_id && c.kind !== 'discount');
      hAsk(`إشعار دائن على الفاتورة ${i.number}`, [...lines.map((c) => ({ key: c.id, label: `${c.description} — ${money(c.total_amount)}`, type: 'checkbox' })), { key: 'reason', label: 'السبب', required: true }], async (v) => {
        const chargeIds = lines.filter((c) => v[c.id]).map((c) => c.id);
        if (!chargeIds.length) throw new Error('اختر بنداً واحداً على الأقل');
        const cn = await Api.post(`/hotel/invoices/${i.id}/credit-note`, { chargeIds, reason: v.reason }); await reload(); await printHotelInvoice(cn.id);
      });
    } }],
  });
  if (f.payments.length) hTable(box.querySelector('[data-t="payments"]'), { title: 'المدفوعات والعرابين', rows: f.payments, columns: [{ key: 'at', label: 'التاريخ', map: (v) => String(v).slice(0, 16).replace('T', ' ') }, { key: 'kind', label: 'النوع', map: (v) => ({ deposit: 'عربون', refund: 'رد عربون', receipt: 'سداد' }[v]) }, { key: 'label', label: 'البيان' }, { key: 'doc_no', label: 'المستند' }, { key: 'amount', label: 'المبلغ', type: 'money' }] });
}
async function renderHotelFolios(el) {
  const rows = await Api.get('/hotel/folios?status=open');
  const [guestBox, coBox, detail] = hSlots(el, 'hfGuests', 'hfCompanies', 'hfDetail');
  const cols = [{ key: 'folio_no', label: 'الحساب' }, { key: 'booking_no', label: 'الحجز' }, { key: 'payer_name', label: 'الدافع' }, { key: 'room_no', label: 'الغرفة' }, { key: 'chargesTotal', label: 'البنود', type: 'money' }, { key: 'unbilled', label: 'غير مفوتر', type: 'money' }, { key: 'invoiceDue', label: 'فواتير مستحقة', type: 'money' }, { key: 'depositHeld', label: 'عربون', type: 'money' }, { key: 'balance', label: 'الرصيد', type: 'money' }];
  const open = { label: 'فتح', run: async (r) => { drawHotelFolio(detail, await Api.get(`/hotel/folios/${r.id}`), [], () => renderHotelFolios(el)); detail.scrollIntoView(); } };
  hTable(guestBox, { title: 'حسابات النزلاء المفتوحة', columns: cols, rows: rows.filter((r) => r.payer_type === 'guest'), actions: [open] });
  const co = rows.filter((r) => r.payer_type === 'company');
  hTable(coBox, { title: 'حسابات الشركات المفتوحة', columns: cols, rows: co, actions: [open] });
  const payers = [...new Map(co.filter((r) => Math.abs(r.unbilled) > 0.005).map((r) => [r.payer_entity_id, r.payer_name]))];
  if (hOffice() && payers.length) {
    const box = document.createElement('div'); coBox.appendChild(box);
    hForm(box, 'فاتورة مجمّعة لشركة وتحويلها لحسابها الآجل', [{ key: 'payer', label: 'الشركة', type: 'select', options: payers, value: payers[0][0] }, await hCashierField()], async (v) => {
      const inv = await Api.post('/hotel/folios/consolidated-invoice', { folioIds: co.filter((r) => r.payer_entity_id === v.payer && Math.abs(r.unbilled) > 0.005).map((r) => r.id), cashierId: v.cashierId });
      await renderHotelFolios(el); await printHotelInvoice(inv.id);
    }, 'إصدار الفاتورة المجمّعة');
  }
}

/** فاتورة الإقامة A4 بتفصيل الليالي والخدمات. لا يُطبع رقم هوية النزيل. */
async function printHotelInvoice(id) {
  const { invoice: i, charges, company, depositSettled } = await Api.get(`/hotel/invoices/${id}/print`);
  const credit = i.doc_type === 'credit_note';
  const title = credit ? 'إشعار دائن' : i.is_full_tax_invoice ? 'فاتورة ضريبية' : 'فاتورة ضريبية مبسطة';
  const qr = qrCodeDataUrl(i.qr_base64);
  const n = (v) => Number(v).toFixed(2);
  const w = openPrintWindow(`<div style="padding:12mm 0;">${company.logo ? `<img class="receipt-logo" src="${escapeHtml(company.logo)}">` : ''}<h3>${escapeHtml(company.name)}</h3>
    <div class="r-sub">${hText(company.address)}</div><div class="r-sub">الرقم الضريبي: ${hText(company.vat_number)}</div><div class="r-line"></div>
    <div class="r-row"><span>${title}</span><span>#${escapeHtml(i.number)}</span></div>${credit ? `<div class="r-row"><span>عن الفاتورة</span><span>#${hText(i.original_invoice_number)} — ${hText(i.return_reason)}</span></div>` : ''}
    <div class="r-row"><span>التاريخ</span><span>${printDateTime(i.issued_at)}</span></div><div class="r-row"><span>${i.is_full_tax_invoice ? 'المشتري' : 'العميل'}</span><span>${escapeHtml(i.payer_name)}</span></div>
    ${i.is_full_tax_invoice ? `<div class="r-row"><span>الرقم الضريبي للمشتري</span><span>${hText(i.payer_vat)}</span></div><div class="r-row"><span>العنوان</span><span>${escapeHtml(formatAddress(i.payer_address))}</span></div>` : ''}<div class="r-line"></div>
    <table style="width:100%; border-collapse:collapse; font-size:12px;" border="1" cellpadding="4"><thead><tr><th>التاريخ</th><th>البيان</th><th>الصافي</th><th>الضريبة</th><th>الإجمالي</th><th>المعاملة</th></tr></thead>
    <tbody>${charges.map((c) => `<tr><td>${c.charge_date}</td><td>${escapeHtml(c.description)}${i.is_full_tax_invoice && c.guest_name ? ` — ${escapeHtml(c.guest_name)}` : ''}</td><td>${n(c.net_amount)}</td><td>${n(c.vat_amount)}</td><td>${n(c.total_amount)}</td><td>${H_TAX[c.tax_treatment]}</td></tr>`).join('')}</tbody></table><div class="r-line"></div>
    <div class="r-row"><span>قبل الضريبة</span><span>${n(i.subtotal)}</span></div><div class="r-row"><span>ضريبة القيمة المضافة</span><span>${n(i.vat)}</span></div><div class="r-row"><span>الإجمالي</span><span>${n(i.total)} ر.س</span></div>
    ${depositSettled ? `<div class="r-row"><span>عربون مسدَّد مسبقاً (بفاتورة دفعة مقدمة)</span><span>-${n(depositSettled)}</span></div><div class="r-row"><span>المتبقي</span><span>${n(i.total - depositSettled)} ر.س</span></div>` : ''}
    ${qr ? `<div style="text-align:center; margin-top:10px;"><img src="${qr}" style="width:35mm;height:35mm;"></div>` : ''}</div>`, 'a4');
  if (!w) alert('المتصفح منع نافذة الطباعة — اطبع الفاتورة من بطاقة الإقامة');
}

// ---------- النزلاء ----------
async function hGuestForm(guest, done) {
  const g = guest || {};
  hAsk(guest ? `بيانات النزيل — ${g.name}` : 'نزيل جديد', [
    { key: 'name', label: 'الاسم', value: g.name, required: true, wide: true }, { key: 'phone', label: 'الجوال', value: g.phone }, { key: 'email', label: 'البريد', value: g.email },
    { key: 'idType', label: 'نوع الوثيقة', type: 'select', options: [['', '—'], ...hOpts(H_ID)], value: g.id_type }, { key: 'idNumber', label: 'رقم الهوية/الإقامة/الجواز', value: g.id_number, placeholder: g.identityHidden && g.hasIdentity ? 'مسجَّل ومحجوب' : '' },
    { key: 'nationality', label: 'الجنسية', value: g.nationality }, { key: 'birthDate', label: 'تاريخ الميلاد', type: 'date', value: g.birth_date }, { key: 'preferences', label: 'التفضيلات', value: g.preferences, wide: true }, ...(await hCustomFields('hotel_guest', g.customFieldValues)),
  ], async (v) => {
    const body = { ...v, customFieldValues: hCfValues(v) };
    await done(guest ? await Api.put(`/hotel/guests/${g.id}`, body) : await Api.post('/hotel/guests', body));
  }, { submitLabel: 'حفظ' });
}
async function renderHotelGuests(el) {
  const [filter, list, detail] = hSlots(el, 'hgFilter', 'hgList', 'hgDetail');
  const open = async (id) => {
    const g = await Api.get(`/hotel/guests/${id}`);
    detail.innerHTML = `<div class="form-card"><h3>${escapeHtml(g.name)} ${g.is_blacklisted ? `<span class="badge warn">محظور: ${escapeHtml(g.blacklist_reason)}</span>` : ''}</h3>
      <p style="line-height:2;">${H_ID[g.id_type] || 'بلا وثيقة'}: ${g.identityHidden ? (g.hasIdentity ? '●●●● (محجوب — يحتاج صلاحية)' : 'غير مسجَّل') : hText(g.id_number)} — الجنسية: ${hText(g.nationality)} — الميلاد: ${g.identityHidden ? '●●●●' : hText(g.birth_date)} — البريد: ${hText(g.email)}<br>التفضيلات: ${hText(g.preferences)}</p>
      <button class="btn btn-outline btn-sm" id="hgEdit">تعديل</button> ${hOffice() ? `<button class="btn btn-outline btn-sm" id="hgBan">${g.is_blacklisted ? 'رفع الحظر' : 'حظر النزيل'}</button>` : ''}
      ${g.identityHidden ? '' : `<h3>صورة الوثيقة</h3><div id="hgFiles"></div>${pcAttachmentsHtml('hgAtt')}`}</div><div id="hgStays"></div>`;
    const reload = async () => { await load(); await open(id); };
    document.getElementById('hgEdit').onclick = () => hRun(() => hGuestForm(g, reload));
    const ban = document.getElementById('hgBan');
    if (ban) ban.onclick = () => hAsk(g.is_blacklisted ? 'رفع الحظر' : 'حظر النزيل', [{ key: 'reason', label: 'السبب', required: true }], async (v) => { await Api.post(`/hotel/guests/${id}/blacklist`, { blacklisted: !g.is_blacklisted, reason: v.reason }); await reload(); });
    if (!g.identityHidden) { pcRenderAttachmentsList('hgAtt', '/hotel/guests', id, g.attachments, () => open(id)); hFileButtons(document.getElementById('hgFiles'), `/hotel/guests/${id}`, g.attachments); }
    hTable(document.getElementById('hgStays'), { title: `تاريخ إقامات ${g.name}`, rows: g.stays, columns: [{ key: 'booking_no', label: 'الحجز' }, { key: 'arrival_date', label: 'الوصول' }, { key: 'departure_date', label: 'المغادرة' }, { key: 'room_no', label: 'الغرفة' }, { key: 'room_type_name', label: 'النوع' }, { key: 'status', label: 'الحالة', map: (v) => H_STAY[v] }], actions: [{ label: 'فتح', run: (r) => openHotelStay(r.id) }] });
  };
  let q = '';
  const load = async () => hTable(list, { title: 'النزلاء', rows: await Api.get(`/hotel/guests?query=${encodeURIComponent(q)}`), columns: [{ key: 'code', label: 'الكود' }, { key: 'name', label: 'الاسم' }, { key: 'phone', label: 'الجوال' }, { key: 'nationality', label: 'الجنسية' }, { key: 'hasIdentity', label: 'الوثيقة', map: (v) => (v ? 'مسجَّلة' : 'ناقصة') }, { key: 'is_blacklisted', label: 'الحظر', map: (v) => (v ? 'محظور' : '') }], actions: [{ label: 'فتح', run: (r) => open(r.id) }] });
  hForm(filter, 'النزلاء', [{ key: 'query', label: 'بحث بالاسم أو الجوال' }], async (v) => { q = v.query; await load(); }, 'بحث');
  const add = document.createElement('button'); add.className = 'btn btn-blue'; add.style.marginRight = '8px'; add.textContent = '+ نزيل جديد'; add.onclick = () => hRun(() => hGuestForm(null, load));
  filter.querySelector('button').after(add);
  await load();
}
/** أزرار عرض المرفقات. الصور فقط تُعرَض داخل الصفحة؛ غيرها يُنزَّل ولا يُفتح كصفحة. */
function hFileButtons(el, base, files) {
  el.innerHTML = files.map((f, i) => `<button class="btn btn-outline btn-sm" data-i="${i}">عرض ${escapeHtml(f.file_name)}</button> `).join('') + '<div data-view></div>';
  el.querySelectorAll('[data-i]').forEach((b) => { b.onclick = () => hRun(async () => {
    const f = await Api.get(`${base}/attachments/${files[b.dataset.i].id}`);
    const src = f.file_data.startsWith('data:') ? f.file_data : `data:application/octet-stream;base64,${f.file_data}`;
    const isImage = /\.(png|jpe?g|webp|gif)$/i.test(f.file_name);
    const node = document.createElement(isImage ? 'img' : 'a');
    if (isImage) { node.src = src.replace(/^data:[^;]*/, `data:image/${f.file_name.split('.').pop().toLowerCase().replace('jpg', 'jpeg')}`); node.style.maxWidth = '420px'; } else { node.href = src.replace(/^data:[^;]*/, 'data:application/octet-stream'); node.download = f.file_name; node.textContent = 'تنزيل الملف'; }
    el.querySelector('[data-view]').replaceChildren(node);
  }); });
}

// ---------- التدبير الفندقي ----------
async function renderHotelHousekeeping(el) {
  const [form, tasks, maint, inc] = hSlots(el, 'hhForm', 'hhTasks', 'hhMaint', 'hhInc');
  const [rooms, staff, list, maintenance, incidents] = await Promise.all([Api.get('/hotel/rooms'), Api.get('/hotel/housekeeping/staff'), Api.get('/hotel/housekeeping/tasks'), Api.get('/hotel/maintenance'), Api.get('/hotel/incidents')]);
  const reload = () => renderHotelHousekeeping(el);
  const staffOptions = [['', '—'], ...staff.map((s) => [s.id, s.name])];
  hForm(form, 'توزيع قائمة العمل: كل الغرف المتسخة', [{ key: 'floor', label: 'الطابق', type: 'select', options: [['', 'كل الطوابق'], ...[...new Set(rooms.map((r) => r.floor).filter(Boolean))].map((f) => [f, f])] }, { key: 'employeeEntityId', label: 'عاملة التنظيف', type: 'select', options: staffOptions }], async (v) => { await Api.post('/hotel/housekeeping/tasks', { floor: v.floor || null, employeeEntityId: v.employeeEntityId || null }); await reload(); }, 'توزيع');
  const set = (status) => async (r) => { await Api.post(`/hotel/rooms/${r.room_id}/housekeeping`, { status }); await reload(); };
  hTable(tasks, { title: 'قائمة عمل اليوم', rows: list, columns: [{ key: 'floor', label: 'الطابق' }, { key: 'room_no', label: 'الغرفة' }, { key: 'employee_name', label: 'العاملة' }, { key: 'status', label: 'المهمة', map: (v) => ({ pending: 'بانتظار', done: 'نُظِّفت', inspected: 'فُحِصت' }[v]) }, { key: 'done_at', label: 'وقت التنظيف', map: (v) => v && v.slice(0, 16).replace('T', ' ') }, { key: 'done_by_name', label: 'سجّلها' }, { key: 'inspected_by_name', label: 'فحصها' }], actions: [{ label: 'نُظِّفت', show: (r) => r.status === 'pending', run: set('clean') }, { label: 'اعتماد الفحص', show: (r) => r.status === 'done', run: set('inspected') }] });
  hTable(maint, { title: 'طلبات صيانة الغرف', rows: maintenance, columns: [{ key: 'doc_no', label: 'الرقم' }, { key: 'room_no', label: 'الغرفة' }, { key: 'note', label: 'العطل' }, { key: 'status', label: 'الحالة', map: (v) => ({ approved: 'مفتوح', in_progress: 'قيد التنفيذ', completed: 'منجز', cancelled: 'ملغى', draft: 'مسودة' }[v]) }, { key: 'created_at', label: 'فُتح', map: (v) => v.slice(0, 10) }, { key: 'completed_at', label: 'أُنجز', map: (v) => v && v.slice(0, 10) }],
    actions: hOffice() ? [{ label: 'إنجاز', show: (r) => ['approved', 'in_progress'].includes(r.status), run: async (r) => { await Api.post(`/work-orders/${r.id}/complete`, { producedQty: 1 }); await reload(); } }] : [] });
  const box = document.createElement('div'); const formBox = document.createElement('div'); inc.append(formBox, box);
  hForm(formBox, 'بلاغ فقد / عثور / تلف', [{ key: 'kind', label: 'النوع', type: 'select', options: [['lost', 'مفقود'], ['found', 'معثور عليه'], ['damage', 'تلف']], value: 'found' }, { key: 'roomId', label: 'الغرفة', type: 'select', options: rooms.map((r) => [r.id, r.room_no]), value: null, required: true }, { key: 'description', label: 'الوصف', required: true, wide: true }, { key: 'estimatedValue', label: 'القيمة التقديرية', type: 'number' }],
    async (v) => { await Api.post('/hotel/incidents', { ...v, stayId: rooms.find((r) => r.id === v.roomId)?.stay_id }); await reload(); });
  hTable(box, { title: 'الفقد والتلف', rows: incidents, columns: [{ key: 'incident_date', label: 'التاريخ' }, { key: 'kind', label: 'النوع', map: (v) => ({ lost: 'مفقود', found: 'معثور عليه', damage: 'تلف' }[v]) }, { key: 'room_no', label: 'الغرفة' }, { key: 'guest_name', label: 'النزيل' }, { key: 'description', label: 'الوصف' }, { key: 'estimated_value', label: 'القيمة', type: 'money' }, { key: 'resolution', label: 'ما تم' }], actions: [{ label: 'إغلاق البلاغ', show: (r) => r.status === 'open', run: (r) => hAsk('إغلاق البلاغ', [{ key: 'resolution', label: 'ما تم', required: true, wide: true }], async (v) => { await Api.post(`/hotel/incidents/${r.id}/resolve`, v); await reload(); }) }] });
}

// ---------- الشقق الشهرية ----------
const H_RUN_COLS = [{ key: 'period_start', label: 'من' }, { key: 'period_end', label: 'إلى' }, { key: 'due_date', label: 'الاستحقاق' }, { key: 'amount', label: 'المبلغ', type: 'money' }, { key: 'status', label: 'الحالة', map: (v) => ({ draft: 'لم تُفوتَر', approved: 'مفوترة', cancelled: 'ملغاة' }[v]) }, { key: 'invoice_number', label: 'الفاتورة' }];
const hRunActions = (reload) => [
  { label: 'فوترة', show: (r) => r.status === 'draft', run: async (r) => hAsk('فوترة الدفعة', [await hCashierField()], async (v) => { const inv = await Api.post(`/hotel/monthly-runs/${r.id}/approve`, v); await reload(); await printHotelInvoice(inv.id); }, { note: 'تشمل الفاتورة أيضاً قراءات المرافق والخدمات غير المفوترة على الحساب.' }) },
  { label: 'تعديل المبلغ', show: (r) => r.status === 'draft', run: (r) => hAsk('تعديل الدفعة (صلاحية)', [{ key: 'amount', label: 'المبلغ', type: 'number', value: r.amount, required: true }, { key: 'reason', label: 'السبب', required: true }], async (v) => { await Api.put(`/hotel/monthly-runs/${r.id}`, v); await reload(); }) },
  { label: 'طباعة', show: (r) => !!r.invoice_id, run: (r) => printHotelInvoice(r.invoice_id) },
];
async function renderHotelMonthly(el) {
  const reload = () => renderHotelMonthly(el);
  hTable(el, { title: 'دفعات العقود الشهرية', rows: await Api.get('/hotel/monthly-runs'), empty: 'لا توجد عقود شهرية — اختر "شهرية بعقد" عند إنشاء الحجز', columns: [{ key: 'room_no', label: 'الشقة' }, { key: 'guest_name', label: 'النزيل' }, ...H_RUN_COLS], actions: [{ label: 'الإقامة', run: (r) => openHotelStay(r.stay_id) }, ...hRunActions(reload)] });
}

// ---------- التدقيق الليلي ----------
async function renderHotelAudit(el) {
  const { preview: p, audits } = await Api.get('/hotel/night-audit');
  const [head, late, arr, toPost, folios, history, report] = hSlots(el, 'haHead', 'haLate', 'haArr', 'haPost', 'haFolios', 'haHist', 'haReport');
  const blocked = p.lateDepartures.length + p.pendingArrivals.length;
  head.innerHTML = `<div class="panel-header"><h2>التدقيق الليلي — إقفال ${p.businessDate}</h2><button class="btn btn-primary" id="haRun">إقفال اليوم وترحيل الليلة</button></div>
    <p style="color:var(--muted); font-size:12.5px;">يُرحَّل إيجار ليلة ${p.businessDate} لكل غرفة مشغولة مع إضافاتها ورسومها، ثم يُقفل اليوم ولا تُعدَّل حركته إلا بصلاحية.</p>`;
  const cols = [{ key: 'room_no', label: 'الغرفة' }, { key: 'guest_name', label: 'النزيل' }, { key: 'booking_no', label: 'الحجز' }, { key: 'arrival_date', label: 'الوصول' }, { key: 'departure_date', label: 'المغادرة' }];
  const open = [{ label: 'فتح', run: (r) => openHotelStay(r.id) }];
  hTable(late, { title: 'مغادرات متأخرة (تُحمَّل ليلة إضافية إن أُقفل اليوم وهي مقيمة)', rows: p.lateDepartures, columns: cols, actions: open, empty: 'لا يوجد' });
  hTable(arr, { title: 'وصول لم يتم', rows: p.pendingArrivals, columns: cols, actions: open, empty: 'لا يوجد' });
  hTable(toPost, { title: 'غرف ستُرحَّل ليلتها', rows: p.toPost, columns: cols, actions: open, empty: 'لا توجد غرف مشغولة' });
  hTable(folios, { title: 'حسابات مفتوحة برصيد', rows: p.openFolios, columns: [{ key: 'folio_no', label: 'الحساب' }, { key: 'payer_name', label: 'الدافع' }, { key: 'room_no', label: 'الغرفة' }, { key: 'balance', label: 'الرصيد', type: 'money' }], empty: 'لا يوجد' });
  const show = (r) => {
    hTable(report, { title: `تقرير اليوم ${r.date} — مباع ${r.roomsSold} غرفة — إيراد الغرف الصافي ${money(r.roomRevenueNet)}`, rows: r.revenue, columns: [{ key: 'kind', label: 'البند', map: (v) => H_KIND[v] }, { key: 'count', label: 'العدد' }, { key: 'net', label: 'الصافي', type: 'money' }, { key: 'vat', label: 'الضريبة', type: 'money' }, { key: 'total', label: 'الإجمالي', type: 'money' }] });
    const mv = document.createElement('div'); report.appendChild(mv);
    hTable(mv, { title: `حركة اليوم ${r.date}`, rows: r.movements, columns: [...cols, { key: 'status', label: 'الحركة', map: (v) => H_STAY[v] }] });
    report.classList.add('printable-report'); report.scrollIntoView();
  };
  hTable(history, { title: 'الأيام المُقفلة', rows: audits, columns: [{ key: 'business_date', label: 'اليوم' }, { key: 'rooms_total', label: 'الغرف' }, { key: 'rooms_occupied', label: 'المشغولة' }, { key: 'rooms_sold', label: 'المباعة' }, { key: 'rooms_out_of_service', label: 'خارج الخدمة' }, { key: 'room_revenue_net', label: 'إيراد الغرف', type: 'money' }, { key: 'closed_by_name', label: 'أقفله' }], actions: [{ label: 'تقرير اليوم', run: (a) => show(a.report) }, { label: 'طباعة', run: (a) => { show(a.report); window.print(); } }] });
  document.getElementById('haRun').onclick = () => hAsk(`إقفال ${p.businessDate}`, blocked ? [{ key: 'acknowledge', label: `راجعتُ ${p.lateDepartures.length} مغادرة متأخرة و${p.pendingArrivals.length} وصولاً لم يتم وأريد الإقفال`, type: 'checkbox' }] : [], async (v) => { const r = await Api.post('/hotel/night-audit', v); await renderHotelAudit(el); show(r.report); }, { note: 'الإقفال لا يُتراجع عنه.' });
}

// ============================================================================================
// شاشات الإعدادات
// ============================================================================================
async function hAccountOptions() { return [['', 'الافتراضي'], ...(await Api.get('/accounts')).filter((a) => !a.has_subledger && ['revenue', 'liability'].includes(a.type)).map((a) => [a.id, `${a.code} - ${a.name}`])]; }

async function renderHotelRoomsSettings() {
  const [typeBox, roomBox, detail] = hSlots(document.getElementById('sp-hotel-rooms'), 'hrTypes', 'hrRooms', 'hrDetail');
  const [types, rooms, accounts] = await Promise.all([Api.get('/hotel/room-types'), Api.get('/hotel/rooms?all=true'), hAccountOptions()]);
  const typeForm = (t = {}) => hAsk(t.id ? `تعديل ${t.name}` : 'نوع غرفة جديد', [
    { key: 'name', label: 'الاسم', value: t.name, required: true }, { key: 'capacity', label: 'السعة', type: 'number', value: t.capacity ?? 2, required: true }, { key: 'baseRate', label: 'سعر الليلة العادي (شامل الضريبة)', type: 'number', value: t.base_rate, required: true }, { key: 'monthlyRate', label: 'السعر الشهري (للشقق)', type: 'number', value: t.monthly_rate },
    { key: 'taxTreatment', label: 'المعاملة الضريبية', type: 'select', options: hOpts(H_TAX).slice(0, 4), value: t.tax_treatment ?? null, required: true }, { key: 'revenueAccountId', label: 'حساب الإيراد (الافتراضي 4300)', type: 'select', options: accounts, value: t.revenue_account_id },
    { key: 'description', label: 'الوصف', value: t.description }, { key: 'amenities', label: 'المرافق', value: t.amenities, placeholder: 'واي فاي، تكييف، مطبخ' }, { key: 'isActive', label: 'نشط', type: 'checkbox', value: t.id ? t.is_active : true },
  ], async (v) => { await (t.id ? Api.put(`/hotel/room-types/${t.id}`, v) : Api.post('/hotel/room-types', v)); await renderHotelRoomsSettings(); });
  const roomForm = async (r = {}) => {
    const full = r.id ? await Api.get(`/hotel/rooms/${r.id}`) : {};
    hAsk(r.id ? `تعديل غرفة ${r.room_no}` : 'غرفة جديدة', [{ key: 'roomNo', label: 'الرقم', value: r.room_no, required: true }, { key: 'floor', label: 'الطابق', value: r.floor }, { key: 'roomTypeId', label: 'النوع', type: 'select', options: types.map((t) => [t.id, t.name]), value: r.room_type_id ?? null, required: true }, { key: 'note', label: 'ملاحظة', value: r.note }, { key: 'isActive', label: 'نشطة', type: 'checkbox', value: r.id ? r.is_active : true }, ...(await hCustomFields('hotel_room', full.customFieldValues))],
      async (v) => { const body = { ...v, customFieldValues: hCfValues(v) }; await (r.id ? Api.put(`/hotel/rooms/${r.id}`, body) : Api.post('/hotel/rooms', body)); await renderHotelRoomsSettings(); });
  };
  const addBtn = (box, label, fn) => { const b = document.createElement('button'); b.className = 'btn btn-blue btn-sm'; b.textContent = label; b.onclick = () => hRun(fn); box.prepend(b); };
  hTable(typeBox, { title: 'أنواع الغرف', rows: types, columns: [{ key: 'name', label: 'النوع' }, { key: 'capacity', label: 'السعة' }, { key: 'base_rate', label: 'سعر الليلة', type: 'money' }, { key: 'monthly_rate', label: 'الشهري', type: 'money' }, { key: 'tax_treatment', label: 'الضريبة', map: (v) => H_TAX[v] }, { key: 'amenities', label: 'المرافق' }, { key: 'rooms_count', label: 'الغرف' }], actions: [{ label: 'تعديل', run: typeForm }] });
  addBtn(typeBox, '+ نوع غرفة', () => typeForm());
  hTable(roomBox, { title: 'الغرف', rows: rooms, columns: [{ key: 'room_no', label: 'الرقم' }, { key: 'floor', label: 'الطابق' }, { key: 'room_type_name', label: 'النوع' }, { key: 'op_status', label: 'التشغيل', map: (v) => H_OP[v] }, { key: 'hk_status', label: 'التنظيف', map: (v) => H_HK[v] }, { key: 'is_active', label: 'نشطة', map: (v) => (v ? 'نعم' : 'موقوفة') }], actions: [{ label: 'تعديل', run: roomForm }, { label: 'الصور', run: async (r) => {
    const full = await Api.get(`/hotel/rooms/${r.id}`);
    detail.innerHTML = `<div class="form-card"><h3>صور الغرفة ${hText(r.room_no)}</h3><div id="hrFiles"></div>${pcAttachmentsHtml('hrAtt')}</div>`;
    const redraw = async () => { const f = await Api.get(`/hotel/rooms/${r.id}`); pcRenderAttachmentsList('hrAtt', '/hotel/rooms', r.id, f.attachments, redraw); hFileButtons(document.getElementById('hrFiles'), `/hotel/rooms/${r.id}`, f.attachments); };
    pcRenderAttachmentsList('hrAtt', '/hotel/rooms', r.id, full.attachments, redraw); hFileButtons(document.getElementById('hrFiles'), `/hotel/rooms/${r.id}`, full.attachments); detail.scrollIntoView();
  } }] });
  addBtn(roomBox, '+ غرفة', () => roomForm());
}

async function renderHotelRatesSettings() {
  const panel = document.getElementById('sp-hotel-rates');
  const [lists, types] = await Promise.all([Api.get('/hotel/rate-lists'), Api.get('/hotel/room-types')]);
  const typeOf = (l) => (l.kind === 'customer_specific' ? 'corporate' : l.valid_from ? 'season' : 'weekend');
  const labels = { season: 'موسم (من-إلى)', weekend: 'عطلة نهاية الأسبوع', corporate: 'شركات/اتفاقية' };
  const form = (l = {}) => hAsk(l.id ? `تعديل ${l.name}` : 'قائمة أسعار جديدة', [
    { key: 'name', label: 'الاسم', value: l.name, required: true }, { key: 'type', label: 'النوع', type: 'select', options: hOpts(labels), value: l.id ? typeOf(l) : 'season' }, { key: 'validFrom', label: 'من تاريخ (للموسم)', type: 'date', value: l.valid_from }, { key: 'validTo', label: 'إلى تاريخ (شامل)', type: 'date', value: l.valid_to }, { key: 'priority', label: 'الأولوية (الأعلى يغلب)', type: 'number', value: l.priority ?? 0 },
    { key: 'weekdays', label: 'أيام الأسبوع (ليالي العطلة)', type: 'days', value: l.weekdays }, ...types.map((t) => ({ key: `p_${t.id}`, label: `سعر ليلة ${t.name}`, type: 'number', value: l.prices?.find((p) => p.room_type_id === t.id)?.price, placeholder: `العادي ${t.base_rate}` })),
  ], async (v) => { await Api.post('/hotel/rate-lists', { id: l.id, name: v.name, type: v.type, validFrom: v.validFrom, validTo: v.validTo, weekdays: v.weekdays, priority: v.priority, prices: types.map((t) => ({ roomTypeId: t.id, price: v[`p_${t.id}`] })) }); await renderHotelRatesSettings(); }, { note: 'الترتيب: سعر اتفاقية الشركة، ثم الأعلى أولوية من المواسم والعطلات، ثم السعر العادي. نوع بلا سعر في القائمة يبقى على سعره التالي.' });
  hTable(panel, { title: 'قوائم أسعار الغرف', rows: lists, columns: [{ key: 'name', label: 'القائمة' }, { key: 'kind', label: 'النوع', map: (v, l) => labels[typeOf(l)] }, { key: 'valid_from', label: 'من' }, { key: 'valid_to', label: 'إلى' }, { key: 'weekdays', label: 'الأيام', map: (v) => (v || []).map((d) => H_DAYS[d]).join('، ') }, { key: 'priority', label: 'الأولوية' }, { key: 'prices', label: 'الأسعار', map: (v) => v.map((p) => `${p.room_type_name}: ${p.price}`).join(' • ') }], actions: [{ label: 'تعديل', run: form }] });
  const b = document.createElement('button'); b.className = 'btn btn-blue btn-sm'; b.textContent = '+ قائمة أسعار'; b.onclick = () => form(); panel.prepend(b);
}

async function renderHotelChargeItems() {
  const panel = document.getElementById('sp-hotel-charges');
  const [items, accounts] = await Promise.all([Api.get('/hotel/charge-items'), hAccountOptions()]);
  const form = (c = {}) => hAsk(c.id ? `تعديل ${c.name}` : 'بند جديد', [
    { key: 'name', label: 'الاسم', value: c.name, required: true }, { key: 'kind', label: 'النوع', type: 'select', options: hOpts(H_ITEM_KIND), value: c.kind || 'service' }, { key: 'price', label: 'السعر شامل الضريبة (0 = سعر مفتوح)', type: 'number', value: c.price ?? 0 },
    { key: 'calcMode', label: 'احتساب الرسم', type: 'select', options: [['amount', 'مبلغ ثابت لكل ليلة'], ['percent_of_room', 'نسبة من صافي سعر الليلة']], value: c.calc_mode || 'amount' }, { key: 'rate', label: 'النسبة % (للرسم النسبي)', type: 'number', value: c.rate },
    { key: 'taxTreatment', label: 'المعاملة الضريبية', type: 'select', options: hOpts(H_TAX).slice(0, 4), value: c.tax_treatment ?? null, required: true }, { key: 'accountId', label: 'الحساب (إلزامي للرسوم)', type: 'select', options: accounts, value: c.account_id }, { key: 'isActive', label: 'نشط', type: 'checkbox', value: c.id ? c.is_active : true },
  ], async (v) => { await (c.id ? Api.put(`/hotel/charge-items/${c.id}`, v) : Api.post('/hotel/charge-items', v)); await renderHotelChargeItems(); }, { note: 'رسوم الإيواء/البلدية تُضاف تلقائياً على كل ليلة ما دامت نشطة. لا نسبة ولا معاملة ضريبية مفترضة — راجعها مع محاسبك.' });
  hTable(panel, { title: 'الخدمات والإضافات والرسوم', rows: items, columns: [{ key: 'name', label: 'البند' }, { key: 'kind', label: 'النوع', map: (v) => H_ITEM_KIND[v] }, { key: 'price', label: 'السعر', type: 'money' }, { key: 'rate', label: 'النسبة %' }, { key: 'tax_treatment', label: 'الضريبة', map: (v) => H_TAX[v] }, { key: 'account_name', label: 'الحساب', map: (v) => v || 'الافتراضي (4310)' }, { key: 'is_active', label: 'نشط', map: (v) => (v ? 'نعم' : 'لا') }], actions: [{ label: 'تعديل', run: form }] });
  const b = document.createElement('button'); b.className = 'btn btn-blue btn-sm'; b.textContent = '+ بند'; b.onclick = () => form(); panel.prepend(b);
}

async function renderHotelCompanies() {
  const panel = document.getElementById('sp-hotel-companies');
  const [companies, customers, lists] = await Promise.all([Api.get('/hotel/companies'), Api.get('/customers?customerType=regular'), Api.get('/hotel/rate-lists')]);
  const terms = { cash: 'نقدي', net30: 'آجل 30 يوماً', net60: 'آجل 60 يوماً', net90: 'آجل 90 يوماً' };
  const form = (c = {}) => hAsk(c.id ? c.name : 'إضافة شركة', [
    { key: 'customerId', label: 'العميل (بطاقته من شاشة العملاء)', type: 'select', options: c.id ? [[c.id, c.name]] : customers.map((x) => [x.id, x.name]), value: c.id ?? null, required: true }, { key: 'ratePriceListId', label: 'أسعار الاتفاقية', type: 'select', options: [['', 'الأسعار العامة'], ...lists.filter((l) => l.kind === 'customer_specific').map((l) => [l.id, l.name])], value: c.rate_price_list_id },
    { key: 'creditLimit', label: 'الحد الائتماني (0 = بلا حد)', type: 'number', value: c.creditLimit }, { key: 'paymentTerms', label: 'شرط الدفع', type: 'select', options: hOpts(terms), value: c.paymentTerms || 'cash' }, { key: 'note', label: 'ملاحظات', value: c.note }, { key: 'isActive', label: 'نشطة', type: 'checkbox', value: c.id ? c.is_active : true },
  ], async (v) => { await Api.post('/hotel/companies', v); await renderHotelCompanies(); }, { note: 'الفاتورة الضريبية الكاملة تتطلب الرقم الضريبي والعنوان الوطني في بطاقة العميل. كشف الحساب وأعمار الديون في تقارير العملاء.' });
  hTable(panel, { title: 'عملاء الشركات', rows: companies, columns: [{ key: 'name', label: 'الشركة' }, { key: 'vatNumber', label: 'الرقم الضريبي' }, { key: 'rate_price_list_name', label: 'أسعار الاتفاقية' }, { key: 'creditLimit', label: 'الحد الائتماني', type: 'money' }, { key: 'paymentTerms', label: 'الدفع', map: (v) => terms[v] }], actions: [{ label: 'تعديل', run: form }] });
  const b = document.createElement('button'); b.className = 'btn btn-blue btn-sm'; b.textContent = '+ شركة'; b.onclick = () => form(); panel.prepend(b);
}

async function renderHotelPolicy() {
  const s = await Api.get('/hotel/settings');
  const panel = document.getElementById('sp-hotel-policy');
  hForm(panel, 'سياسة الإلغاء وأوقات الفندق', [
    { key: 'freeCancelHours', label: 'إلغاء مجاني حتى (ساعات قبل الوصول)', type: 'number', value: s.free_cancel_hours }, { key: 'lateCancelForfeitPercent', label: 'بعدها: يُحتجز من العربون %', type: 'number', value: s.late_cancel_forfeit_percent }, { key: 'noShowForfeitPercent', label: 'عدم الحضور: يُحتجز من العربون %', type: 'number', value: s.no_show_forfeit_percent },
    { key: 'checkInTime', label: 'وقت الدخول', type: 'time', value: s.check_in_time }, { key: 'checkOutTime', label: 'وقت المغادرة', type: 'time', value: s.check_out_time }, { key: 'businessDate', label: 'اليوم الفندقي (يُضبط قبل بدء التشغيل فقط)', type: 'date', value: s.businessDate },
  ], async (v) => {
    const body = { ...v, freeCancelHours: v.freeCancelHours ?? '', lateCancelForfeitPercent: v.lateCancelForfeitPercent ?? '', noShowForfeitPercent: v.noShowForfeitPercent ?? '' };
    if (v.businessDate === s.businessDate) delete body.businessDate;
    await Api.put('/hotel/settings', body); await renderHotelPolicy(); alert('تم الحفظ');
  });
  const p = document.createElement('p'); p.style.cssText = 'color:var(--muted); font-size:12.5px;'; p.textContent = 'اترك النسب فارغة إن لم تُقرَّر بعد: سيُطلب ضبطها عند أول إلغاء لحجز عليه عربون بدل افتراض نسبة.'; panel.appendChild(p);
}

// ============================================================================================
// التقارير — تُضاف كفئة في REPORTS_TREE (js/reportsTree.js)
// ============================================================================================
const hrQuery = (v, extra = {}) => { const p = new URLSearchParams(extra); if (v.periodId) p.set('periodId', v.periodId); else { if (v.from) p.set('from', v.from); if (v.to) p.set('to', v.to); } return p; };
const hrPeriod = { type: 'period', requireDefault: true };
const hrMap = (rows, maps) => rows.map((r) => ({ ...r, ...Object.fromEntries(Object.entries(maps).map(([k, f]) => [k, typeof f === 'function' ? f(r[k], r) : (f[r[k]] ?? r[k])])) }));
const hrLeaf = (id, label, description, filters, load) => ({ id, label, render: () => renderGenericReport('rp-generic', { title: label, description, filters, load }) });
const H_MOVE_COLS = [{ key: 'room_no', label: 'الغرفة' }, { key: 'name', label: 'النزيل' }, { key: 'phone', label: 'الجوال' }, { key: 'booking_no', label: 'الحجز' }, { key: 'company_name', label: 'الشركة' }, { key: 'arrival_date', label: 'الوصول' }, { key: 'departure_date', label: 'المغادرة' }];
const HOTEL_REPORTS = [
  hrLeaf('hotel-occupancy', 'الإشغال وADR وRevPAR', 'المبالغ صافية من الضريبة والخصومات. الإشغال = المشغولة ÷ كل الغرف؛ ADR = إيراد الغرف ÷ الغرف المباعة ليلياً (دون العقود الشهرية)؛ RevPAR = إيراد الغرف ÷ كل الغرف، بما فيها الخارجة عن الخدمة (تُعرَض في عمودها).', [hrPeriod], async (v) => {
    const d = await Api.get(`/reports/hotel/occupancy?${hrQuery(v)}`);
    return { rows: d.rows, totals: { label: 'الفترة', values: d.totals }, columns: [{ key: 'date', label: 'اليوم' }, { key: 'rooms_total', label: 'الغرف' }, { key: 'rooms_out_of_service', label: 'خارج الخدمة' }, { key: 'rooms_occupied', label: 'المشغولة' }, { key: 'rooms_sold', label: 'المباعة' }, { key: 'occupancy_percent', label: 'الإشغال', type: 'pct' }, { key: 'room_revenue', label: 'إيراد الغرف', type: 'money' }, { key: 'adr', label: 'ADR', type: 'money' }, { key: 'revpar', label: 'RevPAR', type: 'money' }] };
  }),
  hrLeaf('hotel-revenue', 'الإيراد بحسب النوع/المصدر/الشركة', 'صافٍ من الضريبة. الرسوم (إيواء/بلدية) تُعرَض منفصلة ولا تدخل الإجمالي.', [hrPeriod, { type: 'select', key: 'groupBy', label: 'التجميع', options: [{ value: 'roomType', label: 'نوع الغرفة' }, { value: 'source', label: 'مصدر الحجز' }, { value: 'company', label: 'الشركة' }] }], async (v) => {
    const rows = await Api.get(`/reports/hotel/revenue?${hrQuery(v, { groupBy: v.groupBy })}`);
    const sum = (k) => rows.reduce((s, r) => s + r[k], 0);
    return { rows: hrMap(rows, { label: H_SOURCE }), totals: { values: { nights: sum('nights'), room_revenue: sum('room_revenue'), other_revenue: sum('other_revenue'), total: sum('total'), fees: sum('fees') } }, columns: [{ key: 'label', label: 'البيان' }, { key: 'nights', label: 'الليالي' }, { key: 'room_revenue', label: 'إيراد الغرف', type: 'money' }, { key: 'other_revenue', label: 'خدمات', type: 'money' }, { key: 'total', label: 'الإجمالي', type: 'money' }, { key: 'fees', label: 'رسوم', type: 'money' }] };
  }),
  hrLeaf('hotel-moves', 'الوصول والمغادرة', 'لليوم الفندقي المفتوح ما لم يُحدَّد تاريخ.', [{ type: 'date', key: 'date', label: 'التاريخ' }], async (v) => {
    const d = await Api.get(`/reports/hotel/arrivals-departures${v.date ? `?date=${v.date}` : ''}`);
    return { rows: hrMap(d.rows, { status: H_STAY }), columns: [{ key: 'movement', label: 'الحركة' }, ...H_MOVE_COLS, { key: 'status', label: 'الحالة' }] };
  }),
  hrLeaf('hotel-inhouse', 'النزلاء الحاليون', 'رقم الوثيقة يظهر لمن يملك صلاحية بيانات الهوية فقط.', [], async () => ({ rows: hrMap(await Api.get('/reports/hotel/in-house'), { id_type: H_ID, id_number: (x, r) => (r.identityHidden ? '●●●●' : x) }), columns: [...H_MOVE_COLS, { key: 'guests_count', label: 'العدد' }, { key: 'nationality', label: 'الجنسية' }, { key: 'id_type', label: 'الوثيقة' }, { key: 'id_number', label: 'الرقم' }] })),
  hrLeaf('hotel-open-folios', 'الحسابات المفتوحة', 'كل حساب نزيل أو شركة مفتوح برصيده الحالي.', [], async () => {
    const rows = await Api.get('/reports/hotel/open-folios');
    return { rows: hrMap(rows, { payer_type: { guest: 'نزيل', company: 'شركة' } }), totals: { values: { balance: rows.reduce((s, r) => s + r.balance, 0) } }, columns: [{ key: 'folio_no', label: 'الحساب' }, { key: 'payer_name', label: 'الدافع' }, { key: 'payer_type', label: 'النوع' }, { key: 'room_no', label: 'الغرفة' }, { key: 'charges', label: 'البنود', type: 'money' }, { key: 'unbilled', label: 'غير مفوتر', type: 'money' }, { key: 'invoice_due', label: 'فواتير مستحقة', type: 'money' }, { key: 'deposit', label: 'عربون', type: 'money' }, { key: 'balance', label: 'الرصيد', type: 'money' }] };
  }),
  hrLeaf('hotel-cancellations', 'الملغاة وعدم الحضور', 'المحتجز من العربون صافٍ من الضريبة.', [hrPeriod], async (v) => ({ rows: hrMap(await Api.get(`/reports/hotel/cancellations?${hrQuery(v)}`), { status: H_STAY, source: H_SOURCE }), columns: [{ key: 'status_date', label: 'التاريخ' }, { key: 'status', label: 'الحالة' }, ...H_MOVE_COLS, { key: 'status_reason', label: 'السبب' }, { key: 'refunded', label: 'المردود', type: 'money' }, { key: 'forfeited', label: 'المحتجز', type: 'money' }] })),
  hrLeaf('hotel-room-status', 'حالة الغرف والتنظيف', 'الحالة الآن.', [], async () => ({ rows: hrMap(await Api.get('/reports/hotel/room-status'), { op_status: H_OP, hk_status: H_HK }), columns: [{ key: 'room_no', label: 'الغرفة' }, { key: 'floor', label: 'الطابق' }, { key: 'room_type_name', label: 'النوع' }, { key: 'op_status', label: 'التشغيل' }, { key: 'hk_status', label: 'التنظيف' }, { key: 'guest_name', label: 'النزيل' }] })),
  hrLeaf('hotel-hk-log', 'سجل التنظيف', 'من نظّف ومن فحص ومتى.', [hrPeriod], async (v) => ({ rows: hrMap(await Api.get(`/reports/hotel/housekeeping-log?${hrQuery(v)}`), { status: { pending: 'بانتظار', done: 'نُظِّفت', inspected: 'فُحِصت' } }), columns: [{ key: 'task_date', label: 'التاريخ' }, { key: 'floor', label: 'الطابق' }, { key: 'room_no', label: 'الغرفة' }, { key: 'employee_name', label: 'العاملة' }, { key: 'status', label: 'الحالة' }, { key: 'done_at', label: 'وقت التنظيف' }, { key: 'done_by_name', label: 'سجّلها' }, { key: 'inspected_at', label: 'وقت الفحص' }, { key: 'inspected_by_name', label: 'فحصها' }] })),
  hrLeaf('hotel-services', 'إيراد الخدمات الإضافية', 'يشمل ما حُمِّل من الكاشير على الغرف (إيراده على حساب مبيعات الكاشير).', [hrPeriod], async (v) => {
    const rows = await Api.get(`/reports/hotel/services?${hrQuery(v)}`);
    return { rows, totals: { values: { net: rows.reduce((s, r) => s + r.net, 0), vat: rows.reduce((s, r) => s + r.vat, 0), total: rows.reduce((s, r) => s + r.total, 0) } }, columns: [{ key: 'label', label: 'الخدمة' }, { key: 'qty', label: 'الكمية' }, { key: 'net', label: 'الصافي', type: 'money' }, { key: 'vat', label: 'الضريبة', type: 'money' }, { key: 'total', label: 'الإجمالي', type: 'money' }] };
  }),
  hrLeaf('hotel-overdue', 'المتأخرات', 'فواتير فندقية تجاوزت تاريخ استحقاقها. أعمار الديون الكاملة في تقارير العملاء.', [{ type: 'date', key: 'asOf', label: 'حتى تاريخ' }], async (v) => {
    const rows = await Api.get(`/reports/hotel/overdue${v.asOf ? `?asOf=${v.asOf}` : ''}`);
    return { rows, totals: { values: { remaining: rows.reduce((s, r) => s + r.remaining, 0) } }, columns: [{ key: 'customer_name', label: 'العميل' }, { key: 'number', label: 'الفاتورة' }, { key: 'business_date', label: 'التاريخ' }, { key: 'due_date', label: 'الاستحقاق' }, { key: 'days_overdue', label: 'أيام التأخير' }, { key: 'total', label: 'الإجمالي', type: 'money' }, { key: 'remaining', label: 'المتبقي', type: 'money' }] };
  }),
  hrLeaf('hotel-guest-history', 'تاريخ النزيل', '', [{ type: 'entityPicker', key: 'guestId', label: 'النزيل', fetchOptions: () => Api.get('/hotel/guests') }], async (v) => (v.guestId ? { rows: hrMap(await Api.get(`/reports/hotel/guest-history?guestId=${v.guestId}`), { status: H_STAY, source: H_SOURCE }), columns: [{ key: 'booking_no', label: 'الحجز' }, { key: 'arrival_date', label: 'الوصول' }, { key: 'departure_date', label: 'المغادرة' }, { key: 'room_no', label: 'الغرفة' }, { key: 'room_type_name', label: 'النوع' }, { key: 'status', label: 'الحالة' }, { key: 'source', label: 'المصدر' }, { key: 'total', label: 'الإجمالي', type: 'money' }] } : { columns: [{ key: 'x', label: '' }], rows: [] })),
  hrLeaf('hotel-vat', 'ملخص ضريبة المخرجات (الفندق)', 'ضريبة العربون تُستحق عند قبضه وتُطرح عند تسويته على الفاتورة فلا تُحتسب مرتين. مبيعات الكاشير المحمَّلة على الغرف ضمن تقرير الكاشير.', [hrPeriod], async (v) => { const d = await Api.get(`/reports/hotel/output-vat?${hrQuery(v)}`); return { rows: d.rows, totals: { label: 'صافي ضريبة المخرجات', values: { vat: d.totalVat } }, columns: [{ key: 'label', label: 'البيان' }, { key: 'net', label: 'الصافي', type: 'money' }, { key: 'vat', label: 'الضريبة', type: 'money' }] }; }),
  hrLeaf('hotel-reconciliation', 'مطابقة أرصدة النزلاء والشركات بميزان المراجعة', 'الفرق يجب أن يكون صفراً دائماً.', [], async () => ({ rows: (await Api.get('/reports/hotel/reconciliation')).rows, columns: [{ key: 'label', label: 'المطابقة' }, { key: 'ledger', label: 'ميزان المراجعة', type: 'money' }, { key: 'detail', label: 'التفصيل', type: 'money' }, { key: 'difference', label: 'الفرق', type: 'money' }] })),
];
