// "الفروع والإنتاج": daily branch ordering -> aggregated admin review -> BOM-based production
// order -> automatic delivery back to each branch's warehouse. Reuses the inventory app's
// cachedWarehouses/cachedItems/warehouseOptionsHtml/itemOptionsHtml helpers (js/inventory.js,
// loaded before this file) and the shared Excel/PDF export convention (js/export.js).

const BRANCH_ORDER_STATUS_LABELS = {
  draft: 'مسودة', submitted: 'مرسلة للإدارة', approved: 'معتمدة', in_production: 'قيد الإنتاج',
  ready: 'جاهزة', delivered: 'مسلّمة', cancelled: 'ملغاة',
};
const PRODUCTION_STATUS_LABELS = {
  draft: 'مسودة', approved: 'معتمد', in_progress: 'قيد التشغيل', finished: 'منتهي', cancelled: 'ملغى',
};

function renderSimpleTable(containerId, columns, rows) {
  const wrap = document.getElementById(containerId);
  if (!rows || rows.length === 0) { wrap.innerHTML = '<div class="empty-note">لا توجد بيانات</div>'; return; }
  wrap.innerHTML = `<table><thead><tr>${columns.map((c) => `<th>${escapeHtml(c.label)}</th>`).join('')}</tr></thead><tbody>${
    rows.map((r) => `<tr>${columns.map((c) => `<td>${escapeHtml(String(r[c.key] ?? ''))}</td>`).join('')}</tr>`).join('')
  }</tbody></table>`;
}

// ---------- 1) Branch's own daily order ----------
let boCurrentOrder = null;

function currentBoWarehouseId() {
  if (currentUser.role === 'admin') return document.getElementById('boWarehousePick').value || null;
  return currentUser.branchWarehouseId || null;
}

async function renderMyBranchOrder() {
  await loadWarehouses();
  await loadItems();
  const pickWrap = document.getElementById('boWarehousePickWrap');
  if (currentUser.role === 'admin') {
    pickWrap.style.display = 'block';
    document.getElementById('boWarehousePick').innerHTML = warehouseOptionsHtml('');
  } else {
    pickWrap.style.display = 'none';
  }
  if (!document.getElementById('boDate').value) document.getElementById('boDate').value = todayISO();
  document.getElementById('boItemPick').innerHTML = itemOptionsHtml('', false);
  await loadMyBranchOrder();
}

async function loadMyBranchOrder() {
  const warehouseId = currentBoWarehouseId();
  const date = document.getElementById('boDate').value;
  boCurrentOrder = null;
  if (warehouseId && date) {
    try {
      boCurrentOrder = await Api.get(`/branch-orders/mine?date=${date}&warehouseId=${warehouseId}`);
    } catch { boCurrentOrder = null; }
  }
  renderBoOrderUi();
}

async function ensureBoOrder() {
  if (boCurrentOrder) return boCurrentOrder;
  const date = document.getElementById('boDate').value;
  const warehouseId = currentBoWarehouseId();
  if (!date) { alert('اختر التاريخ'); return null; }
  if (!warehouseId) { alert('اختر الفرع'); return null; }
  const deliveryVal = document.getElementById('boDeliveryAt').value;
  const body = { date, note: document.getElementById('boNote').value.trim() || undefined, requestedDeliveryAt: deliveryVal || undefined };
  if (currentUser.role === 'admin') body.warehouseId = warehouseId;
  boCurrentOrder = await Api.post('/branch-orders', body);
  return boCurrentOrder;
}

function renderBoOrderUi() {
  const order = boCurrentOrder;
  const badge = document.getElementById('boStatusBadge');
  badge.textContent = order ? BRANCH_ORDER_STATUS_LABELS[order.status] || order.status : 'لا توجد طلبية بعد';
  badge.className = order && order.status === 'cancelled' ? 'badge warn' : 'badge';
  document.getElementById('boNote').value = order?.note || '';
  document.getElementById('boDeliveryAt').value = order?.requested_delivery_at ? order.requested_delivery_at.slice(0, 16) : '';
  document.getElementById('boSubmitBtn').style.display = order && order.status === 'draft' ? 'inline-block' : 'none';
  document.getElementById('boConfirmDeliveryBtn').style.display = order && order.status === 'ready' ? 'inline-block' : 'none';
  const canEdit = !order || ['draft', 'submitted'].includes(order.status) || currentUser.role === 'admin';
  document.getElementById('boAddLineBtn').disabled = !canEdit;
  renderBoLinesTable(order, canEdit);
}

function renderBoLinesTable(order, canEdit) {
  const body = document.getElementById('boLinesBody');
  if (!order || !order.lines || order.lines.length === 0) {
    body.innerHTML = '<tr><td colspan="6" class="empty-note">لا توجد أصناف بعد</td></tr>';
    return;
  }
  body.innerHTML = order.lines.map((l) => `
    <tr>
      <td>${escapeHtml(l.item_name)} (${escapeHtml(l.item_unit)})</td>
      <td>${l.qty_requested}</td>
      <td>${l.qty_approved ?? '—'}</td>
      <td>${escapeHtml(l.note || '')}</td>
      <td>${l.rejected ? `<span class="badge warn">مرفوض: ${escapeHtml(l.reject_reason || '')}</span>` : '—'}</td>
      <td>${canEdit ? `<button class="btn btn-outline btn-sm" data-del-line="${l.id}">حذف</button>` : ''}</td>
    </tr>`).join('');
  body.querySelectorAll('[data-del-line]').forEach((btn) => {
    btn.onclick = async () => {
      try { await Api.del(`/branch-orders/${order.id}/lines/${btn.dataset.delLine}`); await loadMyBranchOrder(); }
      catch (err) { alert(err.message); }
    };
  });
}

// ---------- 2) Admin: all branches aggregated for a date ----------
let aoData = [];

async function renderAdminBranchOrders() {
  await loadWarehouses();
  document.getElementById('pcSourceWh').innerHTML = warehouseOptionsHtml('');
  document.getElementById('pcTargetWh').innerHTML = warehouseOptionsHtml('');
  if (!document.getElementById('aoDate').value) document.getElementById('aoDate').value = todayISO();
  renderExportButtons('aoExportBtns', buildAoExportData);
  await loadAggregate();
}

async function loadAggregate() {
  const date = document.getElementById('aoDate').value;
  const wrap = document.getElementById('aoTableWrap');
  wrap.innerHTML = '<div class="empty-note">جارٍ التحميل...</div>';
  try { aoData = await Api.get(`/branch-orders/aggregate/by-date?date=${date}`); }
  catch (err) { wrap.innerHTML = `<div class="empty-note">${escapeHtml(err.message)}</div>`; return; }
  renderAoTable();
}

function renderAoTable() {
  const wrap = document.getElementById('aoTableWrap');
  if (aoData.length === 0) { wrap.innerHTML = '<div class="empty-note">لا توجد طلبيات لهذا اليوم</div>'; return; }
  wrap.innerHTML = `<table><thead><tr><th>الصنف</th><th>إجمالي المطلوب</th><th>إجمالي المعتمد</th><th>تفاصيل الفروع</th></tr></thead><tbody>${
    aoData.map((g) => `<tr>
      <td>${escapeHtml(g.itemName)} (${escapeHtml(g.unit)})</td><td>${g.totalRequested}</td><td class="mono">${g.totalApproved}</td>
      <td>${g.branches.map((b) => `
        <div style="display:flex; gap:6px; align-items:center; margin-bottom:4px; flex-wrap:wrap;">
          <span style="min-width:110px;">${escapeHtml(b.warehouseName)}</span>
          <span class="mono" style="min-width:70px;">طلب: ${b.qtyRequested}</span>
          <input type="number" step="0.01" style="width:75px;" value="${b.qtyApproved ?? b.qtyRequested}" data-review-qty="${b.lineId}">
          <label style="margin:0; display:flex; gap:4px; align-items:center; font-size:12px;"><input type="checkbox" data-review-rejected="${b.lineId}" ${b.rejected ? 'checked' : ''}> رفض</label>
          <input placeholder="سبب الرفض" style="width:130px;" value="${escapeHtml(b.rejectReason || '')}" data-review-reason="${b.lineId}">
          <button class="btn btn-outline btn-sm" data-review-save="${b.lineId}">حفظ</button>
        </div>`).join('')}</td>
    </tr>`).join('')
  }</tbody></table>`;
  wrap.querySelectorAll('[data-review-save]').forEach((btn) => {
    btn.onclick = async () => {
      const lineId = btn.dataset.reviewSave;
      const qty = wrap.querySelector(`[data-review-qty="${lineId}"]`).value;
      const rejected = wrap.querySelector(`[data-review-rejected="${lineId}"]`).checked;
      const reason = wrap.querySelector(`[data-review-reason="${lineId}"]`).value.trim();
      if (rejected && !reason) { alert('أدخل سبب الرفض'); return; }
      try {
        await Api.put(`/branch-orders/lines/${lineId}/review`, { qtyApproved: qty, rejected, rejectReason: reason || undefined });
        await loadAggregate();
      } catch (err) { alert(err.message); }
    };
  });
}

function buildAoExportData() {
  const date = document.getElementById('aoDate').value;
  const columns = [{ key: 'item', label: 'الصنف' }, { key: 'branch', label: 'الفرع' }, { key: 'requested', label: 'المطلوب' },
    { key: 'approved', label: 'المعتمد' }, { key: 'rejected', label: 'مرفوض' }, { key: 'reason', label: 'سبب الرفض' }];
  const rows = [];
  for (const g of aoData) for (const b of g.branches) {
    rows.push({ item: g.itemName, branch: b.warehouseName, requested: b.qtyRequested, approved: b.qtyApproved ?? '', rejected: b.rejected ? 'نعم' : 'لا', reason: b.rejectReason || '' });
  }
  return { title: `طلبيات الفروع اليومية - ${date}`, subtitle: `التاريخ: ${date}`, columns, rows };
}

// ---------- 3) Production orders ----------
let poSelected = null;

async function renderProductionOrders() {
  await loadWarehouses();
  poSelected = null;
  document.getElementById('poDetailWrap').innerHTML = '';
  await loadProductionList();
}

async function loadProductionList() {
  const date = document.getElementById('poFilterDate').value;
  const wrap = document.getElementById('poListWrap');
  wrap.innerHTML = '<div class="empty-note">جارٍ التحميل...</div>';
  const list = await Api.get(`/production-orders${date ? `?date=${date}` : ''}`);
  if (list.length === 0) { wrap.innerHTML = '<div class="empty-note">لا توجد أوامر إنتاج</div>'; return; }
  wrap.innerHTML = `<table><thead><tr><th>رقم الأمر</th><th>التاريخ</th><th>المصدر (خام)</th><th>الهدف (تام)</th><th>الحالة</th><th></th></tr></thead><tbody>${
    list.map((p) => `<tr>
      <td class="mono">${escapeHtml(p.order_no)}</td><td>${p.order_date}</td>
      <td>${escapeHtml(p.source_warehouse_name)}</td><td>${escapeHtml(p.target_warehouse_name)}</td>
      <td><span class="badge ${p.status === 'cancelled' ? 'warn' : ''}">${PRODUCTION_STATUS_LABELS[p.status] || p.status}</span></td>
      <td><button class="btn btn-outline btn-sm" data-po-view="${p.id}">عرض</button></td>
    </tr>`).join('')
  }</tbody></table>`;
  wrap.querySelectorAll('[data-po-view]').forEach((btn) => { btn.onclick = () => loadProductionDetail(btn.dataset.poView); });
}

async function loadProductionDetail(id) {
  poSelected = await Api.get(`/production-orders/${id}`);
  renderProductionDetail();
}

function showPoMsg(text, isErr) {
  const el = document.getElementById('poMsg');
  if (!el) return;
  el.className = isErr ? 'msg err' : 'msg ok';
  el.textContent = text; el.style.display = 'block';
}

async function poAction(path, orderId) {
  try {
    await Api.put(path);
    // approve/start/cancel return only the bare order row — reload the full detail
    // (lines + materialNeeds) rather than assume its shape.
    await loadProductionDetail(orderId);
    await loadProductionList();
  } catch (err) { alert(err.message); }
}

function renderProductionDetail() {
  const wrap = document.getElementById('poDetailWrap');
  const p = poSelected;
  if (!p) { wrap.innerHTML = ''; return; }
  const open = !['finished', 'cancelled'].includes(p.status);
  let html = `<div class="form-card">
    <div class="panel-header" style="padding:0 0 10px 0;"><h3 style="font-size:14px; margin:0;">أمر الإنتاج ${escapeHtml(p.order_no)} — <span class="badge">${PRODUCTION_STATUS_LABELS[p.status] || p.status}</span></h3></div>
    <table><thead><tr><th>الصنف</th><th>المخطط</th><th>المنتج</th><th>الهالك</th>${open ? '<th>منتج (إدخال)</th><th>هالك (إدخال)</th>' : ''}<th>الفروع المصدر</th></tr></thead><tbody>`;
  for (const l of p.lines) {
    html += `<tr><td>${escapeHtml(l.item_name)} (${escapeHtml(l.item_unit)})</td><td>${l.planned_qty}</td><td>${l.produced_qty}</td><td>${l.waste_qty}</td>`;
    if (open) {
      html += `<td><input type="number" step="0.01" style="width:80px;" data-produced="${l.id}" value="${l.planned_qty}"></td><td><input type="number" step="0.01" style="width:70px;" data-waste="${l.id}" value="0"></td>`;
    }
    html += `<td>${l.sources.map((s) => `${escapeHtml(s.branch_warehouse_name)}: ${s.qty}`).join('، ')}</td></tr>`;
  }
  html += '</tbody></table>';
  if (p.materialNeeds && p.materialNeeds.length) {
    html += `<h4 style="font-size:13px; margin:14px 0 8px 0;">احتياج المواد الخام من المستودع المصدر</h4>
      <table><thead><tr><th>المادة الخام</th><th>المطلوب</th><th>المتوفر</th><th>النقص</th></tr></thead><tbody>${
        p.materialNeeds.map((m) => `<tr${m.shortage > 0 ? ' style="color:var(--stamp); font-weight:700;"' : ''}>
          <td>${escapeHtml(m.componentName)} (${escapeHtml(m.unit)})</td><td>${m.needed.toFixed(3)}</td><td>${m.available.toFixed(3)}</td><td>${m.shortage.toFixed(3)}</td>
        </tr>`).join('')
      }</tbody></table>`;
  }
  html += '<div style="margin-top:14px; display:flex; gap:10px; flex-wrap:wrap;">';
  if (p.status === 'draft') html += '<button class="btn btn-blue" id="poApproveBtn">اعتماد أمر الإنتاج</button>';
  if (p.status === 'approved') html += '<button class="btn btn-blue" id="poStartBtn">بدء التشغيل</button>';
  if (p.status === 'approved' || p.status === 'in_progress') html += '<button class="btn btn-blue" id="poFinishBtn">إنهاء الإنتاج وتسليم الفروع</button>';
  if (p.status === 'draft' || p.status === 'approved') html += '<button class="btn btn-outline" id="poCancelBtn">إلغاء</button>';
  html += '</div><div id="poMsg" class="msg" style="display:none;"></div></div>';
  wrap.innerHTML = html;

  const approveBtn = document.getElementById('poApproveBtn');
  if (approveBtn) approveBtn.onclick = () => poAction(`/production-orders/${p.id}/approve`, p.id);
  const startBtn = document.getElementById('poStartBtn');
  if (startBtn) startBtn.onclick = () => poAction(`/production-orders/${p.id}/start`, p.id);
  const cancelBtn = document.getElementById('poCancelBtn');
  if (cancelBtn) cancelBtn.onclick = () => poAction(`/production-orders/${p.id}/cancel`, p.id);
  const finishBtn = document.getElementById('poFinishBtn');
  if (finishBtn) finishBtn.onclick = async () => {
    const lines = p.lines.map((l) => ({
      lineId: l.id,
      producedQty: parseFloat(wrap.querySelector(`[data-produced="${l.id}"]`)?.value) || 0,
      wasteQty: parseFloat(wrap.querySelector(`[data-waste="${l.id}"]`)?.value) || 0,
    }));
    try {
      poSelected = await Api.put(`/production-orders/${p.id}/finish`, { lines });
      renderProductionDetail();
      await loadProductionList();
    } catch (err) { showPoMsg(err.message, true); }
  };
}

// ---------- 4) Reports ----------
let brRepOrdersRows = [];
let brRepVarianceRows = [];

async function renderBranchReports() {
  if (!document.getElementById('brRepDate').value) document.getElementById('brRepDate').value = todayISO();
  await loadBranchReports();
}

async function loadBranchReports() {
  const date = document.getElementById('brRepDate').value;
  const orders = await Api.get(`/branch-orders?date=${date}`);

  brRepOrdersRows = [];
  for (const o of orders) {
    for (const l of o.lines) {
      brRepOrdersRows.push({
        branch: o.warehouse_name, item: l.item_name, unit: l.item_unit,
        requested: l.qty_requested, approved: l.qty_approved ?? '', rejected: l.rejected ? 'نعم' : 'لا',
        reason: l.reject_reason || '', status: BRANCH_ORDER_STATUS_LABELS[o.status] || o.status,
      });
    }
  }
  const ordersColumns = [{ key: 'branch', label: 'الفرع' }, { key: 'item', label: 'الصنف' }, { key: 'unit', label: 'الوحدة' },
    { key: 'requested', label: 'المطلوب' }, { key: 'approved', label: 'المعتمد' }, { key: 'rejected', label: 'مرفوض' },
    { key: 'reason', label: 'سبب الرفض' }, { key: 'status', label: 'حالة الطلبية' }];
  renderSimpleTable('brRepOrdersTableWrap', ordersColumns, brRepOrdersRows);
  renderExportButtons('brRepOrdersExport', () => ({ title: `طلبيات الفروع اليومية - ${date}`, subtitle: `التاريخ: ${date}`, columns: ordersColumns, rows: brRepOrdersRows }));

  // Variance: requested/approved vs. actually delivered (from stock_transfers linked to each
  // branch order — the same delivery records production.js's auto-delivery step created).
  const branchOrderIds = new Set(orders.map((o) => o.id));
  const transfers = await Api.get('/inventory/transfers');
  const deliveredByKey = new Map();
  for (const t of transfers) {
    if (!t.branch_order_id || !branchOrderIds.has(t.branch_order_id)) continue;
    for (const l of t.lines) {
      const key = `${t.branch_order_id}|${l.item_id}`;
      deliveredByKey.set(key, (deliveredByKey.get(key) || 0) + Number(l.qty));
    }
  }
  brRepVarianceRows = [];
  for (const o of orders) {
    for (const l of o.lines) {
      const delivered = deliveredByKey.get(`${o.id}|${l.item_id}`) || 0;
      brRepVarianceRows.push({
        branch: o.warehouse_name, item: l.item_name, unit: l.item_unit,
        requested: Number(l.qty_requested), approved: l.qty_approved ?? '', delivered,
        variance: (delivered - Number(l.qty_requested)).toFixed(3),
      });
    }
  }
  const varianceColumns = [{ key: 'branch', label: 'الفرع' }, { key: 'item', label: 'الصنف' }, { key: 'unit', label: 'الوحدة' },
    { key: 'requested', label: 'المطلوب' }, { key: 'approved', label: 'المعتمد' }, { key: 'delivered', label: 'المُسلَّم' }, { key: 'variance', label: 'الفرق (مُسلَّم - مطلوب)' }];
  renderSimpleTable('brRepVarianceTableWrap', varianceColumns, brRepVarianceRows);
  renderExportButtons('brRepVarianceExport', () => ({ title: `فروقات تسليم الفروع - ${date}`, subtitle: `التاريخ: ${date}`, columns: varianceColumns, rows: brRepVarianceRows }));
}

// ---------- 5) Settings: automatic daily conversion ----------
async function renderBranchSettings() {
  await loadWarehouses();
  const company = await Api.get('/settings/company');
  document.getElementById('psAutoConvert').checked = !!company.branch_order_auto_convert;
  document.getElementById('psAutoConvertTime').value = company.branch_order_auto_convert_time || '22:00';
  document.getElementById('psSourceWh').innerHTML = warehouseOptionsHtml(company.production_source_warehouse_id);
  document.getElementById('psTargetWh').innerHTML = warehouseOptionsHtml(company.production_target_warehouse_id);
}

// ---------- Static bindings (set once; subviews above only (re)fill data) ----------
document.getElementById('boDate').addEventListener('change', loadMyBranchOrder);
document.getElementById('boWarehousePick').addEventListener('change', loadMyBranchOrder);
document.getElementById('boNote').addEventListener('blur', async () => {
  if (!boCurrentOrder) return;
  try { boCurrentOrder = await Api.put(`/branch-orders/${boCurrentOrder.id}`, { note: document.getElementById('boNote').value.trim() }); } catch { /* ignore */ }
});
document.getElementById('boDeliveryAt').addEventListener('blur', async () => {
  if (!boCurrentOrder) return;
  try { boCurrentOrder = await Api.put(`/branch-orders/${boCurrentOrder.id}`, { requestedDeliveryAt: document.getElementById('boDeliveryAt').value || null }); } catch { /* ignore */ }
});
document.getElementById('boAddLineBtn').onclick = async () => {
  const itemId = document.getElementById('boItemPick').value;
  const qty = parseFloat(document.getElementById('boItemQty').value);
  const note = document.getElementById('boItemNote').value.trim();
  const msg = document.getElementById('boMsg');
  if (!itemId || !(qty > 0)) { msg.className = 'msg err'; msg.textContent = 'اختر الصنف وأدخل كمية صحيحة'; msg.style.display = 'block'; return; }
  try {
    const order = await ensureBoOrder();
    if (!order) return;
    await Api.post(`/branch-orders/${order.id}/lines`, { itemId, qty, note: note || undefined });
    document.getElementById('boItemQty').value = ''; document.getElementById('boItemNote').value = '';
    msg.className = 'msg ok'; msg.textContent = '✓ تمت الإضافة'; msg.style.display = 'block';
    await loadMyBranchOrder();
  } catch (err) { msg.className = 'msg err'; msg.textContent = err.message; msg.style.display = 'block'; }
};
document.getElementById('boSubmitBtn').onclick = async () => {
  if (!boCurrentOrder) { alert('أضف أصنافاً أولاً'); return; }
  try { boCurrentOrder = await Api.post(`/branch-orders/${boCurrentOrder.id}/submit`); renderBoOrderUi(); }
  catch (err) { alert(err.message); }
};
document.getElementById('boConfirmDeliveryBtn').onclick = async () => {
  if (!boCurrentOrder) return;
  try { boCurrentOrder = await Api.put(`/branch-orders/${boCurrentOrder.id}/confirm-delivery`); renderBoOrderUi(); }
  catch (err) { alert(err.message); }
};

document.getElementById('aoLoadBtn').onclick = loadAggregate;
document.getElementById('aoApproveDayBtn').onclick = async () => {
  const date = document.getElementById('aoDate').value;
  const msg = document.getElementById('aoMsg');
  try {
    const r = await Api.post('/branch-orders/approve-day', { date });
    msg.className = 'msg ok'; msg.textContent = `✓ تم اعتماد ${r.approvedCount} طلبية`; msg.style.display = 'block';
    await loadAggregate();
  } catch (err) { msg.className = 'msg err'; msg.textContent = err.message; msg.style.display = 'block'; }
};
document.getElementById('pcConvertBtn').onclick = async () => {
  const date = document.getElementById('aoDate').value;
  const sourceWarehouseId = document.getElementById('pcSourceWh').value;
  const targetWarehouseId = document.getElementById('pcTargetWh').value;
  const msg = document.getElementById('pcMsg');
  if (!sourceWarehouseId || !targetWarehouseId) { msg.className = 'msg err'; msg.textContent = 'اختر مستودعي المصدر والهدف'; msg.style.display = 'block'; return; }
  try {
    const po = await Api.post('/production-orders/convert', { date, sourceWarehouseId, targetWarehouseId });
    msg.className = 'msg ok'; msg.textContent = `✓ تم إنشاء أمر الإنتاج ${po.order_no} — راجعه من تبويب "أوامر الإنتاج"`; msg.style.display = 'block';
    await loadAggregate();
  } catch (err) { msg.className = 'msg err'; msg.textContent = err.message; msg.style.display = 'block'; }
};

document.getElementById('poRefreshBtn').onclick = loadProductionList;

document.getElementById('brRepLoadBtn').onclick = loadBranchReports;

document.getElementById('psSaveBtn').onclick = async () => {
  const msg = document.getElementById('psMsg');
  try {
    await Api.put('/settings/production', {
      autoConvert: document.getElementById('psAutoConvert').checked,
      autoConvertTime: document.getElementById('psAutoConvertTime').value,
      sourceWarehouseId: document.getElementById('psSourceWh').value,
      targetWarehouseId: document.getElementById('psTargetWh').value,
    });
    msg.className = 'msg ok'; msg.textContent = '✓ تم حفظ الإعدادات'; msg.style.display = 'block';
  } catch (err) { msg.className = 'msg err'; msg.textContent = err.message; msg.style.display = 'block'; }
};
