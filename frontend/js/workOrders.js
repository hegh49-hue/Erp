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
      <div class="field"><label>النوع (تسمية حرة)</label><input id="woKind" value="production" placeholder="production / تفصيل / service_ticket..."></div>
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
    <!-- مشغل نسائي (طلب H): حقول خاصة بأوامر التفصيل، تظهر فقط عند النوع "تفصيل" -->
    <div id="woWorkshopFields" style="display:none; border-top:1px dashed var(--line); margin-top:10px; padding-top:10px;">
      <div class="field-row">
        <div class="field"><label>تاريخ المناسبة (اختياري)</label><input type="date" id="woOccasionDate"></div>
        <div class="field"><label>درجة الاستعجال</label><select id="woUrgency"><option value="normal">عادي</option><option value="urgent">مستعجل</option><option value="rush">فوري (rush)</option></select></div>
        <div class="field"><label>موديل مرجعي (اختياري)</label><input id="woReferenceModel"></div>
      </div>
      <div class="field-row">
        <div class="field" style="flex:0 0 auto; align-self:center;"><label><input type="checkbox" id="woIsCustomerFabric"> قماش من العميلة (أمانة، بلا دخول للمخزون)</label></div>
        <div class="field" style="flex:0 0 auto; align-self:center;"><label><input type="checkbox" id="woIsAlteration"> تعديل ثوب جاهز فقط (بلا قماش، رسم ثابت)</label></div>
      </div>
      <div id="woCustomerFabricFields" style="display:none;" class="field-row">
        <div class="field" style="flex:2;"><label>وصف القماش</label><input id="woFabricDesc" placeholder="مثال: قماش حرير أحمر"></div>
        <div class="field"><label>الكمية</label><input type="number" step="0.01" id="woFabricQty" value="1"></div>
        <div class="field"><label>الوحدة</label><input id="woFabricUnit" value="متر"></div>
      </div>
    </div>
    <div style="margin-top:12px; display:flex; gap:8px;"><button class="btn btn-blue" id="woSaveBtn">حفظ</button><button class="btn" id="woCancelFormBtn">إغلاق</button></div>
    <div id="woFormMsg" class="msg" style="display:none; margin-top:8px;"></div>`;
  const toggleWorkshopFields = () => {
    const isTailoring = document.getElementById('woKind').value.trim() === 'تفصيل';
    document.getElementById('woWorkshopFields').style.display = isTailoring ? 'block' : 'none';
  };
  document.getElementById('woKind').addEventListener('input', toggleWorkshopFields);
  toggleWorkshopFields();
  document.getElementById('woIsCustomerFabric').addEventListener('change', (e) => {
    document.getElementById('woCustomerFabricFields').style.display = e.target.checked ? 'flex' : 'none';
  });
  document.getElementById('woCancelFormBtn').onclick = () => { card.style.display = 'none'; card.innerHTML = ''; };
  document.getElementById('woSaveBtn').onclick = async () => {
    const msg = document.getElementById('woFormMsg');
    const isCustomerFabric = document.getElementById('woIsCustomerFabric').checked;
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
        occasionDate: document.getElementById('woOccasionDate').value || undefined,
        urgency: document.getElementById('woUrgency').value || undefined,
        referenceModel: document.getElementById('woReferenceModel').value.trim() || undefined,
        isCustomerFabric,
        orderSubtype: document.getElementById('woIsAlteration').checked ? 'alteration' : undefined,
        customerFabric: isCustomerFabric ? [{
          description: document.getElementById('woFabricDesc').value.trim(),
          qty: parseFloat(document.getElementById('woFabricQty').value) || 0,
          unit: document.getElementById('woFabricUnit').value.trim() || undefined,
        }] : undefined,
      });
      pcMsg(msg, true, `تم إنشاء أمر العمل ${created.doc_no}`);
      await loadWoList();
      setTimeout(() => openWoDetail(created.id), 600);
    } catch (err) { pcMsg(msg, false, err.message); }
  };
}

/** Two different print layouts from the same تفصيل order's data, exactly as the mandate asks
 * for — a customer receipt (prices, totals) and a workshop job card (stages/materials, no
 * prices, for the person actually cutting/sewing) — reusing pos.js's buildPrintDocument/
 * openPrintWindow (the same 80mm-roll-or-A4 print pipeline every other receipt in the app
 * already goes through), not a new print mechanism. */
function woPrintCustomerReceipt(wo) {
  const materialsHtml = (wo.components || []).map((c) => `<div class="r-row"><span>${escapeHtml(c.item_name)} × ${Number(c.qty)} ${escapeHtml(c.unit || '')}</span><span>${money(c.qty * c.unit_cost)}</span></div>`).join('');
  const body = `
    <h3>${escapeHtml(companyCache?.name || 'منشأتي')}</h3>
    <div class="r-sub">إيصال أمر تفصيل</div>
    <div class="r-line"></div>
    <div class="r-row"><span>رقم الأمر</span><span>${escapeHtml(wo.doc_no)}</span></div>
    <div class="r-row"><span>العميل</span><span>${escapeHtml(wo.customer_name || '')}</span></div>
    <div class="r-row"><span>الصنف/الخدمة</span><span>${escapeHtml(wo.output_item_name || '')}</span></div>
    ${wo.due_date ? `<div class="r-row"><span>موعد التسليم</span><span>${escapeHtml(wo.due_date)}</span></div>` : ''}
    <div class="r-line"></div>
    ${materialsHtml}
    <div class="r-line"></div>
    <div class="r-row" style="font-weight:700;"><span>تكلفة المواد</span><span>${money(wo.actual_material_cost)}</span></div>
    <div class="r-footer">شكراً لثقتكم</div>`;
  openPrintWindow(body);
}
function woPrintJobCard(wo) {
  const materialsHtml = (wo.components || []).map((c) => `<div class="r-row"><span>${escapeHtml(c.item_name)}</span><span>${Number(c.qty)} ${escapeHtml(c.unit || '')}</span></div>`).join('');
  const body = `
    <h3>بطاقة عمل — ورشة التفصيل</h3>
    <div class="r-sub">${escapeHtml(wo.doc_no)}</div>
    <div class="r-line"></div>
    <div class="r-row"><span>العميل</span><span>${escapeHtml(wo.customer_name || '')}</span></div>
    <div class="r-row"><span>الصنف/الخدمة</span><span>${escapeHtml(wo.output_item_name || '')}</span></div>
    <div class="r-row"><span>المرحلة الحالية</span><span>${escapeHtml(wo.stage_label || '')}</span></div>
    ${wo.due_date ? `<div class="r-row"><span>موعد التسليم</span><span>${escapeHtml(wo.due_date)}</span></div>` : ''}
    ${wo.note ? `<div class="r-row"><span>ملاحظة</span><span>${escapeHtml(wo.note)}</span></div>` : ''}
    <div class="r-line"></div>
    <div class="r-row"><span>المواد المصروفة</span></div>
    ${materialsHtml || '<div style="color:#555; font-size:12px;">لا شيء بعد</div>'}
    <div class="r-footer">بدون أسعار — لاستخدام الورشة فقط</div>`;
  openPrintWindow(body, undefined, 'kitchen');
}

/** Direct customer invoice for a completed work order with no backing sales order (e.g. a
 * walk-in تفصيل order) — calls the new POST /work-orders/:id/invoice, which reuses
 * performCheckout and auto-settles any open deposit the same way salesInvoices.js's
 * from-order endpoint does. Mirrors sales.js's openInvoiceFromOrderForm exactly. */
async function renderWoInvoiceForm(wrap, id, wo) {
  const [cashiers, items] = await Promise.all([Api.get('/sales-invoices/cashiers'), pcLoadItems()]);
  let extraLines = [];
  const renderExtraLines = () => {
    document.getElementById('woInvExtraLinesWrap').innerHTML = extraLines.map((l, i) => `
      <div class="field-row" data-extra-line="${i}">
        <div class="field" style="flex:2;"><select data-extra-item="${i}">${pcItemOptionsHtml(items, l.itemId)}</select></div>
        <div class="field"><input type="number" step="0.001" data-extra-qty="${i}" value="${l.qty}" placeholder="الكمية"></div>
        <div class="field"><input type="number" step="0.01" data-extra-price="${i}" value="${l.unitPrice}" placeholder="السعر"></div>
        <button class="btn" data-extra-remove="${i}" style="align-self:flex-end; color:#B3261E;">حذف</button>
      </div>`).join('') || '<div style="color:var(--muted); font-size:12.5px;">لا بنود إضافية (تطريز/تكسير/إكسسوارات...)</div>';
    document.querySelectorAll('[data-extra-item]').forEach((el) => { el.onchange = () => { extraLines[Number(el.dataset.extraItem)].itemId = el.value; }; });
    document.querySelectorAll('[data-extra-qty]').forEach((el) => { el.oninput = () => { extraLines[Number(el.dataset.extraQty)].qty = parseFloat(el.value) || 0; }; });
    document.querySelectorAll('[data-extra-price]').forEach((el) => { el.oninput = () => { extraLines[Number(el.dataset.extraPrice)].unitPrice = parseFloat(el.value) || 0; }; });
    document.querySelectorAll('[data-extra-remove]').forEach((el) => { el.onclick = () => { extraLines.splice(Number(el.dataset.extraRemove), 1); renderExtraLines(); }; });
  };
  wrap.innerHTML = `
    <div class="form-card" style="margin-top:0;">
      <h4 style="margin-top:0;">إنشاء فاتورة مباشرة لهذا الأمر</h4>
      <div class="field-row">
        <div class="field"><label>الصندوق/الكاشير المسؤول محاسبياً</label><select id="woInvCashier">${cashiers.map((c) => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join('')}</select></div>
        <div class="field"><label>طريقة الدفع</label><select id="woInvPayMethod"><option value="credit_customer">آجل على العميل</option><option value="cash">نقدي</option></select></div>
        <div class="field"><label>الكمية</label><input type="number" step="0.001" id="woInvQty" value="${Number(wo.produced_qty) || 1}"></div>
        <div class="field"><label>سعر الوحدة (شامل أجرة التفصيل)</label><input type="number" step="0.01" id="woInvUnitPrice" placeholder="السعر"></div>
      </div>
      <h5 style="margin:10px 0 4px;">بنود إضافية (تطريز، تكسير، إكسسوارات...) — اختياري</h5>
      <div id="woInvExtraLinesWrap"></div>
      <button class="btn" id="woInvAddExtraLineBtn" style="margin-top:6px;">+ إضافة بند</button>
      <button class="btn btn-blue" id="woInvSubmitBtn" style="margin-top:12px;">إنشاء الفاتورة</button>
      <div id="woInvMsg" class="msg" style="display:none; margin-top:8px;"></div>
    </div>`;
  renderExtraLines();
  document.getElementById('woInvAddExtraLineBtn').onclick = () => { extraLines.push({ itemId: '', qty: 1, unitPrice: 0 }); renderExtraLines(); };
  document.getElementById('woInvSubmitBtn').onclick = async () => {
    const msg = document.getElementById('woInvMsg');
    const cashierId = document.getElementById('woInvCashier').value;
    const unitPrice = parseFloat(document.getElementById('woInvUnitPrice').value);
    if (!cashierId) { pcMsg(msg, false, 'اختر الصندوق/الكاشير'); return; }
    if (!(unitPrice >= 0)) { pcMsg(msg, false, 'أدخل سعر وحدة صحيحاً'); return; }
    const badExtra = extraLines.find((l) => !l.itemId || !(l.qty > 0) || !(l.unitPrice >= 0));
    if (badExtra) { pcMsg(msg, false, 'أكمل بيانات كل بند إضافي (الصنف/الكمية/السعر) أو احذفه'); return; }
    const payMethod = document.getElementById('woInvPayMethod').value;
    try {
      const result = await Api.post(`/work-orders/${id}/invoice`, {
        cashierId, payMethod, payMethodLabel: payMethod === 'cash' ? 'نقدي' : 'آجل',
        qty: parseFloat(document.getElementById('woInvQty').value) || 1, unitPrice,
        extraItems: extraLines.length ? extraLines.map((l) => ({ itemId: l.itemId, qty: l.qty, unitPrice: l.unitPrice })) : undefined,
      });
      pcMsg(msg, true, `تم إنشاء الفاتورة رقم ${result.number} بإجمالي ${money(result.total)}${result.depositSettled > 0 ? ` — تمت تسوية دفعة مقدمة بمبلغ ${money(result.depositSettled)}` : ''}`);
      setTimeout(() => openWoDetail(id), 800);
    } catch (err) { pcMsg(msg, false, err.message); }
  };
}

/** Overdue/ready work-order alert badge — mirrors settingsTree.js's own
 * refreshPendingResetRequestsBadge pattern exactly (refreshed at the same lifecycle points:
 * login success, settings-tree-open, after a settings change — never on a polling interval). */
let woAlertsCount = 0;
async function refreshWoAlertsBadge() {
  try {
    const { overdue, ready } = await Api.get('/work-orders/alerts-count');
    woAlertsCount = (overdue || 0) + (ready || 0);
  } catch { woAlertsCount = 0; }
  const navBtn = document.querySelector('#appNav button[data-app="settings"]');
  if (navBtn) {
    navBtn.querySelector('.wo-nav-badge')?.remove();
    if (woAlertsCount > 0) {
      const b = document.createElement('span');
      b.className = 'badge warn wo-nav-badge';
      b.style.marginRight = '6px';
      b.textContent = woAlertsCount;
      navBtn.appendChild(b);
    }
  }
  if (document.getElementById('view-settings')?.classList.contains('active')) {
    renderSettingsTreeSidebar(document.getElementById('settingsTreeSearch').value);
  }
}

async function openWoDetail(id) {
  const card = document.getElementById('woFormCard');
  card.style.display = 'block';
  const [wo, stages, employees, items, attachments] = await Promise.all([
    Api.get(`/work-orders/${id}`), Api.get('/work-orders/stages'), woLoadEmployees(), pcLoadItems(),
    // قد تُحجَب مرفقات أمر تفصيل (صور مرجعية) عن مستخدم بلا صلاحية "عرض مقاسات العملاء" — 403
    // هنا لا يجب أن يمنع عرض بقية بيانات الأمر (الحالة/التواريخ/السعر) إطلاقاً.
    Api.get(`/work-orders/${id}/attachments`).catch(() => null),
  ]);
  const attachmentsBlocked = attachments === null;
  const canAct = ['approved', 'in_progress'].includes(wo.status);
  const canInvoice = wo.status === 'completed' && wo.customer_entity_id && wo.output_item_id;
  card.innerHTML = `
    <div class="panel-header" style="padding:0 0 10px;"><h3 style="margin:0;">${escapeHtml(wo.doc_no)} — ${pcDash(wo.output_item_name)} ${pcBadge(wo.status)}</h3></div>
    <p style="color:var(--muted); font-size:12.5px;">المرحلة الحالية: <strong>${pcDash(wo.stage_label)}</strong> — المخطط: ${Number(wo.planned_qty)} — المنتَج فعلياً: ${Number(wo.produced_qty)} — الهالك: ${Number(wo.waste_qty)}</p>
    <p style="color:var(--muted); font-size:12.5px;">التكلفة الفعلية حتى الآن: مواد ${money(wo.actual_material_cost)} + عمالة ${money(wo.actual_labor_cost)} ${Number(wo.actual_waste_cost) > 0 ? '+ هالك مُقفل ' + money(wo.actual_waste_cost) : ''}</p>
    ${wo.occasion_date || wo.urgency !== 'normal' || wo.reference_model || wo.is_customer_fabric || wo.order_subtype ? `
    <p style="color:var(--muted); font-size:12.5px;">
      ${wo.occasion_date ? `تاريخ المناسبة: <strong>${escapeHtml(wo.occasion_date)}</strong> — ` : ''}
      الاستعجال: <strong>${{ normal: 'عادي', urgent: 'مستعجل', rush: 'فوري' }[wo.urgency] || wo.urgency}</strong>
      ${wo.reference_model ? ` — موديل مرجعي: ${escapeHtml(wo.reference_model)}` : ''}
      ${wo.order_subtype === 'alteration' ? ' — <span class="badge">تعديل ثوب جاهز</span>' : ''}
      ${wo.is_customer_fabric ? ' — <span class="badge warn">قماش من العميلة</span>' : ''}
    </p>` : ''}
    <div style="display:flex; gap:8px; flex-wrap:wrap; margin:10px 0;">
      ${wo.status === 'draft' ? `<button class="btn btn-blue" id="woApproveBtn">اعتماد</button>` : ''}
      ${canAct ? `<button class="btn" id="woCancelBtn" style="color:#B3261E;">إلغاء الأمر</button>` : ''}
      <button class="btn" id="woPrintReceiptBtn">طباعة إيصال العميل</button>
      <button class="btn" id="woPrintJobCardBtn">طباعة بطاقة عمل الورشة</button>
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
    ${(wo.is_customer_fabric || (wo.fabricBailments || []).length) ? `
    <h4>قماش من العميلة (أمانة — بلا دخول للمخزون)</h4>
    <table><thead><tr><th>الوصف</th><th>المستلم</th><th>المرتجَع</th><th>المتبقي</th><th></th></tr></thead><tbody>
      ${(wo.fabricBailments || []).map((b) => {
        const remaining = Number(b.qty) - Number(b.returned_qty || 0);
        return `<tr><td>${escapeHtml(b.description || '')}</td><td>${Number(b.qty)} ${escapeHtml(b.unit || '')}</td><td>${Number(b.returned_qty || 0)}</td><td>${remaining.toFixed(2)}</td>
          <td>${canAct && remaining > 0 ? `<button class="btn" data-bailment-return="${b.id}" data-remaining="${remaining}">إرجاع للعميلة</button>` : ''}</td></tr>`;
      }).join('') || '<tr><td colspan="5" style="text-align:center; color:var(--muted);">لا شيء بعد</td></tr>'}
    </tbody></table>` : ''}
    ${wo.kind === 'تفصيل' ? `
    <h4>تعيين عاملة وأجر القطعة لكل مرحلة</h4>
    <p style="color:var(--muted); font-size:12px; margin-top:-4px;">يُستحَق الأجر تلقائياً للعاملة عند وصول الأمر فعلياً لتلك المرحلة.</p>
    <table><thead><tr><th>المرحلة</th><th>العاملة المسؤولة</th><th>أجر القطعة</th></tr></thead><tbody>
      ${stages.map((s) => {
        const existing = (wo.stageAssignments || []).find((a) => a.stage_id === s.id);
        if (!canAct) return existing ? `<tr><td>${escapeHtml(s.label)}</td><td>${pcDash(existing.employee_name)}</td><td>${money(existing.piece_rate)}</td></tr>` : '';
        return `<tr><td>${escapeHtml(s.label)}</td>
          <td><select data-stage-emp="${s.id}">${woEmployeeOptionsHtml(employees, existing?.employee_entity_id)}</select></td>
          <td><input type="number" step="0.01" data-stage-rate="${s.id}" value="${existing ? Number(existing.piece_rate) : ''}" placeholder="0.00" style="width:90px;"></td></tr>`;
      }).join('') || '<tr><td colspan="3" style="text-align:center; color:var(--muted);">لا مراحل بعد</td></tr>'}
    </tbody></table>
    ${canAct ? `<button class="btn" id="woSaveStageAssignmentsBtn" style="margin-top:6px;">حفظ التعيينات</button>` : ''}` : ''}
    <div id="woMeasurementsWrap"></div>
    ${wo.customer_entity_id && wo.kind === 'تفصيل' && Number(companyCache?.tailoring_default_deposit_percent) > 0 ? `
    <p style="color:var(--muted); font-size:12px;">النسبة الافتراضية المقترحة للعربون: <strong>${Number(companyCache.tailoring_default_deposit_percent)}%</strong> من المبلغ المتفَق عليه مع العميلة (تُحسَب يدوياً عند التسجيل).</p>` : ''}
    <div id="woDepositsWrap"></div>
    ${canInvoice ? `<div id="woInvoiceWrap"></div>` : ''}
    <h4>المرفقات</h4>
    ${attachmentsBlocked ? '<p style="color:var(--muted); font-size:12.5px;">مرفقات هذا الأمر (صور/مقاسات مرجعية) محجوبة عنك — تتطلب صلاحية "عرض مقاسات العملاء".</p>' : pcAttachmentsHtml('woAtt')}
    <div id="woDetailMsg" class="msg" style="display:none; margin-top:8px;"></div>
    <button class="btn" id="woCloseDetailBtn" style="margin-top:10px;">إغلاق</button>`;
  document.getElementById('woCloseDetailBtn').onclick = () => { card.style.display = 'none'; card.innerHTML = ''; };
  document.getElementById('woPrintReceiptBtn').onclick = () => woPrintCustomerReceipt(wo);
  document.getElementById('woPrintJobCardBtn').onclick = () => woPrintJobCard(wo);
  if (wo.customer_entity_id) renderDepositsForRef(document.getElementById('woDepositsWrap'), 'work_order', id, wo.customer_entity_id);
  if (wo.customer_entity_id && typeof renderMeasurementProfilesEmbedded === 'function') renderMeasurementProfilesEmbedded(document.getElementById('woMeasurementsWrap'), wo.customer_entity_id);
  if (!attachmentsBlocked) pcRenderAttachmentsList('woAtt', '/work-orders', id, attachments, () => openWoDetail(id));
  if (canInvoice) renderWoInvoiceForm(document.getElementById('woInvoiceWrap'), id, wo);
  const msg = () => document.getElementById('woDetailMsg');
  card.querySelectorAll('[data-bailment-return]').forEach((btn) => {
    btn.onclick = async () => {
      const max = parseFloat(btn.dataset.remaining);
      const input = prompt(`الكمية المرتجَعة للعميلة (الحد الأقصى ${max}):`, String(max));
      if (input === null) return;
      const returnedQty = parseFloat(input);
      if (!(returnedQty > 0) || returnedQty > max) { pcMsg(msg(), false, 'كمية غير صحيحة'); return; }
      try {
        await Api.post(`/work-orders/fabric-bailments/${btn.dataset.bailmentReturn}/return`, { returnedQty });
        pcMsg(msg(), true, 'تم تسجيل إرجاع القماش'); setTimeout(() => openWoDetail(id), 600);
      } catch (err) { pcMsg(msg(), false, err.message); }
    };
  });
  if (document.getElementById('woSaveStageAssignmentsBtn')) document.getElementById('woSaveStageAssignmentsBtn').onclick = async () => {
    const toSave = stages
      .map((s) => ({ stageId: s.id, employeeEntityId: card.querySelector(`[data-stage-emp="${s.id}"]`)?.value, pieceRate: parseFloat(card.querySelector(`[data-stage-rate="${s.id}"]`)?.value) || 0 }))
      .filter((a) => a.employeeEntityId);
    try {
      await Promise.all(toSave.map((a) => Api.put(`/work-orders/${id}/stage-assignments`, a)));
      pcMsg(msg(), true, 'تم حفظ تعيينات المراحل'); setTimeout(() => openWoDetail(id), 600);
    } catch (err) { pcMsg(msg(), false, err.message); }
  };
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

// ---------- إعدادات المشغل (طلب H): أيام التنبيه بقرب المناسبة + نسبة العربون الافتراضية ----------
async function renderTailoringSettings() {
  const panel = document.getElementById('sp-tailoring-settings');
  const company = await Api.get('/settings/company');
  panel.innerHTML = `
    <div class="panel-header"><h2>إعدادات المشغل (التفصيل)</h2></div>
    <div class="form-card" style="max-width:520px;">
      <div class="field-row">
        <div class="field"><label>التنبيه بقرب المناسبة (عدد الأيام)</label><input type="number" step="1" id="twOccasionAlertDays" value="${company.tailoring_occasion_alert_days ?? 3}"></div>
        <div class="field"><label>نسبة العربون الافتراضية %</label><input type="number" step="0.01" id="twDefaultDepositPercent" value="${company.tailoring_default_deposit_percent ?? 50}"></div>
      </div>
      <button class="btn btn-blue" id="twSaveBtn">حفظ</button>
      <div id="twMsg" class="msg" style="display:none; margin-top:8px;"></div>
    </div>`;
  document.getElementById('twSaveBtn').onclick = async () => {
    const msg = document.getElementById('twMsg');
    try {
      companyCache = await Api.put('/settings/tailoring', {
        occasionAlertDays: parseFloat(document.getElementById('twOccasionAlertDays').value),
        defaultDepositPercent: parseFloat(document.getElementById('twDefaultDepositPercent').value),
      });
      pcMsg(msg, true, 'تم حفظ الإعدادات');
    } catch (err) { pcMsg(msg, false, err.message); }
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
