// أمر العمل العام — common-foundations Phase 3. Reuses purchasing.js/sales.js's existing
// generic helpers (pcItemOptionsHtml/pcWarehouseOptionsHtml/pcMsg/pcDash/pcBadge,
// scCustomerOptionsHtml) instead of duplicating them. One screen serves every future sector
// (production/tailoring/service-ticket/maintenance) via the plain `kind` label.
async function woLoadEmployees() { return Api.get('/employees'); }
function woEmployeeOptionsHtml(employees, selectedId) {
  return '<option value="">اختر عاملاً/موظفاً...</option>' + employees.map((e) => `<option value="${e.id}" ${e.id === selectedId ? 'selected' : ''}>${escapeHtml(e.name)}${e.code ? ' (' + escapeHtml(e.code) + ')' : ''}</option>`).join('');
}
async function woLoadBoms() { return Api.get('/inventory/boms'); }
function woBomOptionsHtml(boms, selectedId) {
  return '<option value="">بلا وصفة (لا يُصرف مواد تلقائياً)</option>' + boms.map((b) => `<option value="${b.id}" ${b.id === selectedId ? 'selected' : ''}>${escapeHtml(b.output_item_name)} — ${escapeHtml(b.name)}</option>`).join('');
}

async function renderWorkOrdersPanel() {
  const panel = document.getElementById('sp-work-orders');
  panel.innerHTML = `
    <div class="panel-header"><h2>أوامر العمل</h2></div>
    <div class="form-card">
      <div class="field-row">
        <div class="field"><label>الحالة</label><select id="woStatusFilter"><option value="">الكل</option><option value="draft">مسودة</option><option value="approved">معتمد</option><option value="in_progress">قيد التنفيذ</option><option value="completed">مكتمل</option><option value="cancelled">ملغى</option></select></div>
        <button class="btn" id="woApplyFilterBtn" style="align-self:flex-end;">تطبيق</button>
        <button class="btn btn-blue" id="woNewBtn" style="align-self:flex-end; margin-right:auto;">+ أمر عمل جديد</button>
      </div>
      <div id="woListMsg" class="msg" style="display:none;"></div>
      <table><thead><tr><th>الرقم</th><th>النوع</th><th>الصنف/الخدمة</th><th>العميل</th><th>المرحلة</th><th>الحالة</th><th>الاستحقاق</th><th></th></tr></thead><tbody id="woTableBody"></tbody></table>
    </div>
    <div id="woFormCard" class="form-card" style="display:none;"></div>`;
  document.getElementById('woApplyFilterBtn').onclick = loadWoList;
  document.getElementById('woNewBtn').onclick = () => openWoNewForm();
  await loadWoList();
}

async function loadWoList() {
  const params = new URLSearchParams();
  const status = document.getElementById('woStatusFilter').value; if (status) params.set('status', status);
  try {
    const rows = await Api.get('/work-orders' + (params.toString() ? '?' + params : ''));
    document.getElementById('woTableBody').innerHTML = rows.map((r) => `
      <tr><td>${escapeHtml(r.doc_no)}</td><td>${pcDash(r.kind)}</td><td>${pcDash(r.output_item_name)}</td><td>${pcDash(r.customer_name)}</td>
      <td>${pcDash(r.stage_label)}</td><td>${pcBadge(r.status)}</td><td>${r.isOverdue ? `<span style="color:#B3261E;">${pcDash(r.due_date)} (متأخر)</span>` : pcDash(r.due_date)}</td>
      <td><button class="btn" onclick="openWoDetail('${r.id}')">فتح</button></td></tr>`
    ).join('') || '<tr><td colspan="8" style="text-align:center; color:var(--muted);">لا توجد أوامر عمل</td></tr>';
  } catch (err) { pcMsg(document.getElementById('woListMsg'), false, err.message); }
}

async function openWoNewForm() {
  const card = document.getElementById('woFormCard');
  card.style.display = 'block';
  const [items, warehouses, customers, boms] = await Promise.all([pcLoadItems(), pcLoadWarehouses(), scLoadCustomers(), woLoadBoms()]);
  card.innerHTML = `
    <h3>أمر عمل جديد</h3>
    <div class="field-row">
      <div class="field"><label>النوع (تسمية حرة)</label><input id="woKind" value="production" placeholder="production / tailoring_order / service_ticket..."></div>
      <div class="field"><label>العميل (اختياري)</label><select id="woCustomer">${scCustomerOptionsHtml(customers)}</select></div>
      <div class="field"><label>موعد الاستحقاق</label><input type="date" id="woDueDate"></div>
    </div>
    <div class="field-row">
      <div class="field" style="flex:2;"><label>الوصفة (BOM) — اختياري</label><select id="woBom">${woBomOptionsHtml(boms)}</select></div>
      <div class="field" style="flex:2;"><label>الصنف/الخدمة الناتجة</label><select id="woOutputItem">${pcItemOptionsHtml(items)}</select></div>
      <div class="field"><label>الكمية المخططة</label><input type="number" step="0.001" id="woPlannedQty" value="1"></div>
    </div>
    <div class="field-row">
      <div class="field"><label>مستودع المصدر (المواد)</label><select id="woSourceWarehouse">${pcWarehouseOptionsHtml(warehouses)}</select></div>
      <div class="field"><label>مستودع الهدف (المنتج التام)</label><select id="woTargetWarehouse">${pcWarehouseOptionsHtml(warehouses)}</select></div>
    </div>
    <div class="field"><label>ملاحظات</label><input id="woNote"></div>
    <div style="margin-top:12px; display:flex; gap:8px;"><button class="btn btn-blue" id="woSaveBtn">حفظ</button><button class="btn" id="woCancelFormBtn">إغلاق</button></div>
    <div id="woFormMsg" class="msg" style="display:none; margin-top:8px;"></div>`;
  document.getElementById('woCancelFormBtn').onclick = () => { card.style.display = 'none'; card.innerHTML = ''; };
  document.getElementById('woSaveBtn').onclick = async () => {
    const msg = document.getElementById('woFormMsg');
    try {
      const created = await Api.post('/work-orders', {
        kind: document.getElementById('woKind').value.trim() || 'work_order',
        customerEntityId: document.getElementById('woCustomer').value || undefined,
        bomId: document.getElementById('woBom').value || undefined,
        outputItemId: document.getElementById('woOutputItem').value || undefined,
        plannedQty: parseFloat(document.getElementById('woPlannedQty').value) || 1,
        sourceWarehouseId: document.getElementById('woSourceWarehouse').value || undefined,
        targetWarehouseId: document.getElementById('woTargetWarehouse').value || undefined,
        dueDate: document.getElementById('woDueDate').value || undefined,
        note: document.getElementById('woNote').value.trim() || undefined,
      });
      pcMsg(msg, true, `تم إنشاء أمر العمل ${created.doc_no}`);
      await loadWoList();
      setTimeout(() => openWoDetail(created.id), 600);
    } catch (err) { pcMsg(msg, false, err.message); }
  };
}

async function openWoDetail(id) {
  const card = document.getElementById('woFormCard');
  card.style.display = 'block';
  const [wo, stages, employees, items] = await Promise.all([
    Api.get(`/work-orders/${id}`), Api.get('/work-orders/stages'), woLoadEmployees(), pcLoadItems(),
  ]);
  const canAct = ['approved', 'in_progress'].includes(wo.status);
  card.innerHTML = `
    <div class="panel-header" style="padding:0 0 10px;"><h3 style="margin:0;">${escapeHtml(wo.doc_no)} — ${pcDash(wo.output_item_name)} ${pcBadge(wo.status)}</h3></div>
    <p style="color:var(--muted); font-size:12.5px;">المرحلة الحالية: <strong>${pcDash(wo.stage_label)}</strong> — المخطط: ${Number(wo.planned_qty)} — المنتَج فعلياً: ${Number(wo.produced_qty)} — الهالك: ${Number(wo.waste_qty)}</p>
    <p style="color:var(--muted); font-size:12.5px;">التكلفة الفعلية حتى الآن: مواد ${money(wo.actual_material_cost)} + عمالة ${money(wo.actual_labor_cost)} ${Number(wo.actual_waste_cost) > 0 ? '+ هالك مُقفل ' + money(wo.actual_waste_cost) : ''}</p>
    <div style="display:flex; gap:8px; flex-wrap:wrap; margin:10px 0;">
      ${wo.status === 'draft' ? `<button class="btn btn-blue" id="woApproveBtn">اعتماد</button>` : ''}
      ${canAct ? `<button class="btn" id="woCancelBtn" style="color:#B3261E;">إلغاء الأمر</button>` : ''}
    </div>
    ${canAct ? `
    <div class="form-card" style="margin-top:0;">
      <h4 style="margin-top:0;">تقدّم المرحلة</h4>
      <div class="field-row"><div class="field" style="flex:2;"><select id="woAdvanceStage">${stages.map((s) => `<option value="${s.id}" ${s.id === wo.current_stage_id ? 'selected' : ''}>${escapeHtml(s.label)}</option>`).join('')}</select></div><button class="btn" id="woAdvanceBtn" style="align-self:flex-end;">تحديث المرحلة</button></div>
    </div>
    <div class="form-card">
      <h4 style="margin-top:0;">صرف مكوّنات</h4>
      <div class="field-row">
        <div class="field" style="flex:2;"><select id="woConsumeItem">${pcItemOptionsHtml(items)}</select></div>
        <div class="field"><input type="number" step="0.001" id="woConsumeQty" placeholder="الكمية"></div>
        <button class="btn" id="woConsumeBtn" style="align-self:flex-end;">صرف</button>
      </div>
    </div>
    <div class="form-card">
      <h4 style="margin-top:0;">تسجيل أجر عامل</h4>
      <div class="field-row">
        <div class="field" style="flex:2;"><select id="woLaborEmployee">${woEmployeeOptionsHtml(employees)}</select></div>
        <div class="field"><input id="woLaborLabel" placeholder="وصف العمل"></div>
        <div class="field"><input type="number" step="0.01" id="woLaborHours" placeholder="ساعات"></div>
        <div class="field"><input type="number" step="0.01" id="woLaborRate" placeholder="سعر الساعة"></div>
        <button class="btn" id="woLaborBtn" style="align-self:flex-end;">تسجيل</button>
      </div>
    </div>
    <div class="form-card">
      <h4 style="margin-top:0;">إنهاء أمر العمل</h4>
      <div class="field-row">
        <div class="field"><input type="number" step="0.001" id="woCompleteProduced" placeholder="الكمية الجيدة المنتَجة"></div>
        <div class="field"><input type="number" step="0.001" id="woCompleteWaste" placeholder="كمية الهالك" value="0"></div>
        <button class="btn btn-blue" id="woCompleteBtn" style="align-self:flex-end;">إنهاء</button>
      </div>
    </div>` : ''}
    <h4>سجل المراحل</h4>
    <table><thead><tr><th>المرحلة</th><th>التاريخ</th><th>بواسطة</th></tr></thead><tbody>
      ${wo.stageLog.map((s) => `<tr><td>${escapeHtml(s.stage_label)}</td><td>${new Date(s.entered_at).toLocaleString('ar-SA')}</td><td>${pcDash(s.entered_by_name)}</td></tr>`).join('')}
    </tbody></table>
    <h4>المكوّنات المصروفة</h4>
    <table><thead><tr><th>الصنف</th><th>الكمية</th><th>التكلفة</th></tr></thead><tbody>
      ${wo.components.map((c) => `<tr><td>${escapeHtml(c.item_name)}</td><td>${Number(c.qty)} ${escapeHtml(c.unit)}</td><td>${money(c.qty * c.unit_cost)}</td></tr>`).join('') || '<tr><td colspan="3" style="text-align:center; color:var(--muted);">لا شيء بعد</td></tr>'}
    </tbody></table>
    <h4>الأجور المسجَّلة</h4>
    <table><thead><tr><th>العامل</th><th>الوصف</th><th>الساعات</th><th>المبلغ</th></tr></thead><tbody>
      ${wo.labor.map((l) => `<tr><td>${escapeHtml(l.employee_name)}</td><td>${pcDash(l.label)}</td><td>${Number(l.hours)}</td><td>${money(l.amount)}</td></tr>`).join('') || '<tr><td colspan="4" style="text-align:center; color:var(--muted);">لا شيء بعد</td></tr>'}
    </tbody></table>
    <div id="woDepositsWrap"></div>
    <div id="woDetailMsg" class="msg" style="display:none; margin-top:8px;"></div>
    <button class="btn" id="woCloseDetailBtn" style="margin-top:10px;">إغلاق</button>`;
  document.getElementById('woCloseDetailBtn').onclick = () => { card.style.display = 'none'; card.innerHTML = ''; };
  if (wo.customer_entity_id) renderDepositsForRef(document.getElementById('woDepositsWrap'), 'work_order', id, wo.customer_entity_id);
  const msg = () => document.getElementById('woDetailMsg');
  if (document.getElementById('woApproveBtn')) document.getElementById('woApproveBtn').onclick = async () => {
    try { await Api.post(`/work-orders/${id}/approve`); pcMsg(msg(), true, 'تم الاعتماد'); await loadWoList(); setTimeout(() => openWoDetail(id), 600); } catch (err) { pcMsg(msg(), false, err.message); }
  };
  if (document.getElementById('woCancelBtn')) document.getElementById('woCancelBtn').onclick = async () => {
    if (!confirm('إلغاء أمر العمل؟ سيُعدَم رصيد الأعمال تحت التشغيل المستهلك إن وُجد.')) return;
    try { await Api.post(`/work-orders/${id}/cancel`); pcMsg(msg(), true, 'تم الإلغاء'); await loadWoList(); setTimeout(() => openWoDetail(id), 600); } catch (err) { pcMsg(msg(), false, err.message); }
  };
  if (document.getElementById('woAdvanceBtn')) document.getElementById('woAdvanceBtn').onclick = async () => {
    try { await Api.post(`/work-orders/${id}/advance-stage`, { stageId: document.getElementById('woAdvanceStage').value }); pcMsg(msg(), true, 'تم تحديث المرحلة'); await loadWoList(); setTimeout(() => openWoDetail(id), 600); } catch (err) { pcMsg(msg(), false, err.message); }
  };
  if (document.getElementById('woConsumeBtn')) document.getElementById('woConsumeBtn').onclick = async () => {
    const itemId = document.getElementById('woConsumeItem').value;
    const qty = parseFloat(document.getElementById('woConsumeQty').value);
    if (!itemId || !(qty > 0)) { pcMsg(msg(), false, 'اختر صنفاً وكمية صحيحة'); return; }
    try { await Api.post(`/work-orders/${id}/consume`, { items: [{ itemId, qty }] }); pcMsg(msg(), true, 'تم الصرف'); setTimeout(() => openWoDetail(id), 600); } catch (err) { pcMsg(msg(), false, err.message); }
  };
  if (document.getElementById('woLaborBtn')) document.getElementById('woLaborBtn').onclick = async () => {
    const employeeEntityId = document.getElementById('woLaborEmployee').value;
    if (!employeeEntityId) { pcMsg(msg(), false, 'اختر عاملاً/موظفاً'); return; }
    try {
      await Api.post(`/work-orders/${id}/labor`, {
        employeeEntityId, label: document.getElementById('woLaborLabel').value.trim() || undefined,
        hours: parseFloat(document.getElementById('woLaborHours').value) || 0, rate: parseFloat(document.getElementById('woLaborRate').value) || 0,
      });
      pcMsg(msg(), true, 'تم تسجيل الأجر'); setTimeout(() => openWoDetail(id), 600);
    } catch (err) { pcMsg(msg(), false, err.message); }
  };
  if (document.getElementById('woCompleteBtn')) document.getElementById('woCompleteBtn').onclick = async () => {
    const producedQty = parseFloat(document.getElementById('woCompleteProduced').value) || 0;
    const wasteQty = parseFloat(document.getElementById('woCompleteWaste').value) || 0;
    try { await Api.post(`/work-orders/${id}/complete`, { producedQty, wasteQty }); pcMsg(msg(), true, 'تم إنهاء أمر العمل'); await loadWoList(); setTimeout(() => openWoDetail(id), 600); } catch (err) { pcMsg(msg(), false, err.message); }
  };
}

// ---------------------------------------------------------------------------------------
// لوحة متابعة أوامر العمل — generic, reusable by any future sector's work orders.
// ---------------------------------------------------------------------------------------
async function renderWorkOrdersBoardPanel() {
  const panel = document.getElementById('sp-work-orders-board');
  panel.innerHTML = `<div class="panel-header"><h2>لوحة متابعة أوامر العمل</h2><button class="btn" id="woBoardRefreshBtn">تحديث</button></div><div id="woBoardWrap" style="display:flex; gap:12px; overflow-x:auto; padding-bottom:8px;"></div>`;
  document.getElementById('woBoardRefreshBtn').onclick = loadWoBoard;
  await loadWoBoard();
}
async function loadWoBoard() {
  const board = await Api.get('/work-orders/board');
  const wrap = document.getElementById('woBoardWrap');
  wrap.innerHTML = board.map((col) => `
    <div style="flex:0 0 260px; background:var(--panel); border:1px solid var(--line); border-radius:10px; padding:10px;">
      <h4 style="margin:0 0 8px 0;">${escapeHtml(col.stage.label)} (${col.orders.length})</h4>
      ${col.orders.map((o) => `
        <div style="background:var(--bg); border:1px solid var(--line); border-radius:8px; padding:8px; margin-bottom:8px; cursor:pointer;" onclick="openSettingsNode('work-orders').then(()=>setTimeout(()=>openWoDetail('${o.id}'),400))">
          <div style="font-weight:600; font-size:12.5px;">${escapeHtml(o.doc_no)}</div>
          <div style="font-size:11.5px; color:var(--muted);">${pcDash(o.output_item_name)} — ${pcDash(o.customer_name)}</div>
          ${o.due_date ? `<div style="font-size:11px; ${o.isOverdue ? 'color:#B3261E;' : 'color:var(--muted);'}">${o.due_date}${o.isOverdue ? ' (متأخر)' : ''}</div>` : ''}
        </div>`).join('') || '<div style="color:var(--muted); font-size:12px;">لا شيء</div>'}
    </div>`
  ).join('');
}
