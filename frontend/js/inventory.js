const ITEM_TYPE_LABELS = { raw: 'خام', semi_finished: 'نصف مصنّع', finished: 'تام', packaging: 'تعبئة', consumable: 'مستهلكات' };
let cachedWarehouses = [];
let cachedItems = [];

async function loadWarehouses() { cachedWarehouses = await Api.get('/inventory/warehouses'); return cachedWarehouses; }
// Always active-only — every existing caller (POS, reservations, branch orders, BOM pickers)
// needs that and must never be affected by the items MANAGEMENT screen's own status filter
// below (loadItemsForManagement/cachedItemsManagement are kept separate on purpose).
async function loadItems() { cachedItems = await Api.get('/inventory/items'); return cachedItems; }

let cachedItemsManagement = [];
async function loadItemsForManagement() {
  const status = document.getElementById('itemsStatusFilter')?.value || 'active';
  cachedItemsManagement = await Api.get(`/inventory/items?status=${status}`);
  return cachedItemsManagement;
}

function warehouseOptionsHtml(selectedId) {
  return cachedWarehouses.map((w) => `<option value="${w.id}" ${w.id === selectedId ? 'selected' : ''}>${escapeHtml(w.code)} - ${escapeHtml(w.name)}</option>`).join('') || '<option value="">لا توجد مستودعات — أضف واحداً أولاً</option>';
}
function itemOptionsHtml(selectedId, onlyStockTracked) {
  // onlyStockTracked === 'bomOutput' (طلب I، الصالون): مُخرَج وصفة قد يكون سلعياً متتبَّعاً أو
  // خدمياً الآن (routes/inventory.js's /boms POST يقبل كلاهما) — لا يزال مكوّن الوصفة نفسه
  // سلعياً متتبَّعاً فقط (true، دون تغيير).
  const list = onlyStockTracked === 'bomOutput' ? cachedItems.filter((i) => i.is_stock_tracked || i.nature === 'service')
    : onlyStockTracked ? cachedItems.filter((i) => i.is_stock_tracked) : cachedItems;
  return '<option value="">اختر الصنف</option>' + list.map((i) => `<option value="${i.id}" ${i.id === selectedId ? 'selected' : ''}>${escapeHtml(i.name)} (${escapeHtml(i.unit)})</option>`).join('');
}

// ---------- Warehouses ----------
document.getElementById('addWarehouseBtn').onclick = async () => {
  const name = document.getElementById('whName').value.trim();
  if (!name) { alert('يرجى إدخال اسم المستودع'); return; }
  try {
    await Api.post('/inventory/warehouses', { name });
    document.getElementById('whName').value = '';
    renderWarehouses();
  } catch (err) { alert(err.message); }
};
async function renderWarehouses() {
  const grid = document.getElementById('warehousesGrid');
  grid.innerHTML = '<div class="empty-note">جارٍ التحميل...</div>';
  await loadWarehouses();
  grid.innerHTML = '';
  if (cachedWarehouses.length === 0) { grid.innerHTML = '<div class="empty-note">لا توجد مستودعات بعد — أضف أول مستودع أعلاه</div>'; return; }
  cachedWarehouses.forEach((w) => {
    const card = document.createElement('div');
    card.className = 'wh-card';
    card.innerHTML = `<div class="wname">${escapeHtml(w.name)} <span class="mono" style="color:var(--muted); font-size:11px;">${escapeHtml(w.code)}</span></div>
      <div class="wstat"><span>قيمة المخزون</span><span class="mono">${money(w.value)}</span></div>
      <div class="wstat"><span>إجمالي الكمية</span><span class="mono">${w.totalQty}</span></div>`;
    grid.appendChild(card);
  });
}

// ---------- Items & stock ----------
const ITEM_NATURE_LABELS = { goods: 'سلعي', service: 'خدمي' };
document.getElementById('itNature').addEventListener('change', (e) => {
  document.getElementById('itTypeWrap').style.display = e.target.value === 'service' ? 'none' : 'block';
});

let cachedUnits = [];
async function loadUnits() { cachedUnits = await Api.get(`/units?bizType=${companyCache?.business_type || ''}`); return cachedUnits; }
function unitOptionsHtml(selectedId) {
  return '<option value="">—</option>' + cachedUnits.map((u) => `<option value="${u.id}" ${u.id === selectedId ? 'selected' : ''}>${escapeHtml(u.name_ar)}</option>`).join('');
}
function parentItemOptionsHtml(selectedId, excludeId) {
  return '<option value="">— ليس متغيراً —</option>' + cachedItemsManagement
    .filter((i) => i.id !== excludeId && !i.parent_item_id)
    .map((i) => `<option value="${i.id}" ${i.id === selectedId ? 'selected' : ''}>${escapeHtml(i.name)}</option>`).join('');
}
async function refreshItemFormPickers() {
  await loadUnits();
  document.getElementById('itStockUnit').innerHTML = unitOptionsHtml(document.getElementById('itStockUnit').value);
  document.getElementById('itPurchaseUnit').innerHTML = unitOptionsHtml(document.getElementById('itPurchaseUnit').value);
  document.getElementById('itSellUnit').innerHTML = unitOptionsHtml(document.getElementById('itSellUnit').value);
  document.getElementById('itParent').innerHTML = parentItemOptionsHtml(document.getElementById('itParent').value, document.getElementById('itEditingId').value);
}

/** Renders whatever custom fields this facility's activity template defines for items
 * (server-driven — see custom_field_defs/migration 035), with any already-saved values
 * pre-filled when editing. Nothing shown at all for a template with none configured yet. */
let cachedItemCustomFieldDefs = [];
async function renderItemCustomFields(values) {
  cachedItemCustomFieldDefs = await Api.get(`/custom-fields/item?bizType=${companyCache?.business_type || ''}`);
  const wrap = document.getElementById('itCustomFieldsWrap');
  if (cachedItemCustomFieldDefs.length === 0) { wrap.innerHTML = ''; return; }
  const byKey = new Map((values || []).map((v) => [v.fieldKey, v.value]));
  wrap.innerHTML = '<div class="field-row">' + cachedItemCustomFieldDefs.map((d) => {
    const val = byKey.get(d.fieldKey);
    const req = d.is_required ? ' required' : '';
    let input;
    if (d.field_type === 'select') {
      // الخادم (SQLite) يُرجِع أعمدة نصية تشبه JSON مُحلَّلة بالفعل (db/pool.js's tryParseJson —
      // نفس سلوك عميل pg لأعمدة jsonb)، فـ select_options يصل هنا مصفوفة جاهزة لا نصاً، إلا في
      // حال لم يُحفَظ لهذا الحقل أي خيارات بعد (تصل عندها null). التعامل مع الحالتين معاً بدل
      // افتراض نص JSON دائماً — أول استخدام فعلي لنوع الحقل "select" (طلب E) كشف هذا الافتراض
      // الخاطئ القديم في هذه الدالة (لم يكن له أثر قبل اليوم لأن لا حقل "select" استُخدم فعلياً).
      const options = Array.isArray(d.select_options) ? d.select_options : (d.select_options ? JSON.parse(d.select_options) : []);
      input = `<select class="it-cf-input" data-key="${d.field_key}"${req}><option value="">—</option>${options.map((o) => `<option value="${escapeHtml(o)}" ${o === val ? 'selected' : ''}>${escapeHtml(o)}</option>`).join('')}</select>`;
    } else {
      const type = d.field_type === 'number' ? 'number' : d.field_type === 'date' ? 'date' : 'text';
      input = `<input class="it-cf-input" data-key="${d.field_key}" type="${type}" value="${val != null ? escapeHtml(String(val)) : ''}"${req}>`;
    }
    return `<div class="field"><label>${escapeHtml(d.label)}${d.is_required ? ' *' : ''}</label>${input}</div>`;
  }).join('') + '</div>';
}
function collectCustomFieldValues() {
  const out = {};
  document.querySelectorAll('#itCustomFieldsWrap .it-cf-input').forEach((el) => { out[el.dataset.key] = el.value || null; });
  return out;
}

function resetItemForm() {
  document.getElementById('itEditingId').value = '';
  document.getElementById('itName').value = ''; document.getElementById('itPrice').value = ''; document.getElementById('itCategory').value = '';
  document.getElementById('itBarcode').value = ''; document.getElementById('itParent').value = ''; document.getElementById('itUsesBatches').checked = false;
  document.getElementById('itTracksSerials').checked = false; document.getElementById('itExpiryAlertDays').value = '';
  document.getElementById('itStockUnit').value = ''; document.getElementById('itPurchaseUnit').value = ''; document.getElementById('itSellUnit').value = '';
  document.getElementById('itBorrowable').checked = false; document.getElementById('itBorrowDeposit').value = '0';
  document.getElementById('itImageInput').value = ''; document.getElementById('itImagePreview').style.display = 'none'; document.getElementById('itImagePreview').src = '';
  document.getElementById('itShowInQuickSell').checked = false; document.getElementById('itDefaultTareWeight').value = '0'; document.getElementById('itPurchaseLossPercent').value = '0';
  document.getElementById('itDurationMinutes').value = '';
  pendingItemImage = null;
  document.getElementById('addItemBtn').textContent = 'إضافة صنف';
  document.getElementById('cancelEditItemBtn').style.display = 'none';
  renderItemCustomFields([]);
}
// خضار وفواكه وبهارات (طلب D): نفس اصطلاح companies.logo (settings.js's pendingLogo) تماماً —
// يُهيَّأ دائماً بالقيمة الحالية (أو null) عند فتح نموذج جديد/تعديل، ويُرسَل دائماً كاملاً مع
// كل حفظ، بدل اعتماد "undefined = لم يتغيّر" الذي يُسقِط الصورة الحالية بالخطأ عند أي تعديل.
let pendingItemImage = null;
document.getElementById('itImageInput').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  pendingItemImage = await fileToDataUrl(file);
  document.getElementById('itImagePreview').src = pendingItemImage;
  document.getElementById('itImagePreview').style.display = 'inline-block';
});
document.getElementById('cancelEditItemBtn').onclick = resetItemForm;

document.getElementById('addItemBtn').onclick = async () => {
  const editingId = document.getElementById('itEditingId').value;
  const name = document.getElementById('itName').value.trim();
  const nature = document.getElementById('itNature').value;
  const category = document.getElementById('itCategory').value.trim() || 'عام';
  const itemType = document.getElementById('itType').value;
  const unit = document.getElementById('itUnit').value.trim() || 'قطعة';
  const price = parseFloat(document.getElementById('itPrice').value) || 0;
  const taxable = document.getElementById('itTaxable').value === 'yes';
  const isSellable = document.getElementById('itSellable').value === 'yes';
  const isBorrowable = document.getElementById('itBorrowable').checked;
  const borrowDepositAmount = parseFloat(document.getElementById('itBorrowDeposit').value) || 0;
  const barcode = document.getElementById('itBarcode').value.trim() || null;
  const parentItemId = document.getElementById('itParent').value || null;
  const usesBatches = document.getElementById('itUsesBatches').checked;
  const tracksSerials = document.getElementById('itTracksSerials').checked;
  const expiryAlertDaysRaw = document.getElementById('itExpiryAlertDays').value;
  const expiryAlertDays = expiryAlertDaysRaw === '' ? null : parseInt(expiryAlertDaysRaw, 10);
  const stockUnitId = document.getElementById('itStockUnit').value || null;
  const purchaseUnitId = document.getElementById('itPurchaseUnit').value || null;
  const sellUnitId = document.getElementById('itSellUnit').value || null;
  const showInQuickSell = document.getElementById('itShowInQuickSell').checked;
  const defaultTareWeight = parseFloat(document.getElementById('itDefaultTareWeight').value) || 0;
  const purchaseLossPercent = parseFloat(document.getElementById('itPurchaseLossPercent').value) || 0;
  const durationRaw = document.getElementById('itDurationMinutes').value;
  const defaultDurationMinutes = durationRaw === '' ? null : parseInt(durationRaw, 10);
  const customFieldValues = collectCustomFieldValues();
  if (!name) { alert('يرجى إدخال اسم الصنف'); return; }
  const body = {
    name, nature, category, itemType, unit, price, taxable, isSellable, isStockTracked: nature !== 'service', isBorrowable, borrowDepositAmount,
    barcode, parentItemId, usesBatches, tracksSerials, expiryAlertDays, stockUnitId, purchaseUnitId, sellUnitId, customFieldValues,
    showInQuickSell, defaultTareWeight, purchaseLossPercent, defaultDurationMinutes, image: pendingItemImage,
  };
  try {
    if (editingId) await Api.put(`/inventory/items/${editingId}`, body);
    else await Api.post('/inventory/items', body);
    resetItemForm();
    renderInventoryItems();
  } catch (err) { alert(err.message); }
};
async function renderInventoryItems() {
  const body = document.getElementById('itemsBody');
  body.innerHTML = '<tr><td colspan="10" class="empty-note">جارٍ التحميل...</td></tr>';
  await Promise.all([loadItemsForManagement(), loadItems(), loadWarehouses()]);
  if (!document.getElementById('itEditingId').value) { refreshItemFormPickers(); renderItemCustomFields([]); }
  body.innerHTML = '';
  document.getElementById('itemsSelectAll').checked = false;
  if (cachedItemsManagement.length === 0) { body.innerHTML = '<tr><td colspan="10" class="empty-note">لا توجد أصناف بعد</td></tr>'; }
  cachedItemsManagement.forEach((it) => {
    const isService = it.nature === 'service';
    const lowStock = !isService && it.reorder_point > 0 && it.totalQty <= Number(it.reorder_point);
    const perWh = isService
      ? '<span class="stock-pill">—</span>'
      : (it.stock.map((s) => `<span class="stock-pill ${Number(s.qty) <= 0 ? 'low' : ''}">${escapeHtml(s.warehouse_code)}: ${Number(s.qty)}</span>`).join(' ') || '<span class="stock-pill">لا يوجد رصيد</span>');
    const tr = document.createElement('tr');
    tr.innerHTML = `<td><input type="checkbox" class="item-row-check" data-id="${it.id}"></td>
      <td>${escapeHtml(it.name)}</td>
      <td><span class="badge ${isService ? '' : 'warn'}" style="${isService ? '' : 'background:var(--blue-soft); color:var(--blue);'}">${ITEM_NATURE_LABELS[it.nature]}</span></td>
      <td>${escapeHtml(it.category)}</td><td>${escapeHtml(it.unit)}</td><td class="mono">${money(it.price)}</td>
      <td class="mono" style="color:${lowStock ? 'var(--stamp)' : 'inherit'};">${isService ? '—' : (it.totalQty + (lowStock ? ' ⚠' : ''))}</td>
      <td>${perWh}</td>
      <td>${it.is_active ? 'نشط' : 'موقوف'}</td>
      <td style="white-space:nowrap;">
        <button class="btn btn-sm item-edit-btn" data-id="${it.id}">تعديل</button>
        <button class="btn btn-sm item-archive-btn" data-id="${it.id}" data-active="${it.is_active ? 1 : 0}">${it.is_active ? 'إيقاف' : 'إعادة تفعيل'}</button>
        ${(typeof printApparelLabels === 'function' && it.parent_item_id) || (typeof printProduceLabel === 'function' && !it.parent_item_id) ? `<button class="btn btn-sm item-label-btn" data-id="${it.id}">طباعة ملصق</button>` : ''}
        ${typeof openGenerateVariantsModal === 'function' && !it.parent_item_id ? `<button class="btn btn-sm item-gen-variants-btn" data-id="${it.id}">توليد متغيّرات</button>` : ''}
        ${typeof showVariantMatrix === 'function' && !it.parent_item_id ? `<button class="btn btn-sm item-matrix-btn" data-id="${it.id}">مصفوفة لون×مقاس</button>` : ''}
        <button class="btn btn-sm item-delete-btn" data-id="${it.id}" data-name="${escapeHtml(it.name)}" style="color:#B3261E;">حذف</button>
      </td>`;
    body.appendChild(tr);
  });
  // populate the receive/adjust selects
  document.getElementById('rcvItem').innerHTML = itemOptionsHtml(document.getElementById('rcvItem').value, true);
  document.getElementById('rcvWarehouse').innerHTML = warehouseOptionsHtml(document.getElementById('rcvWarehouse').value);
}

document.getElementById('itemsStatusFilter').addEventListener('change', renderInventoryItems);
document.getElementById('itemsSelectAll').addEventListener('change', (e) => {
  document.querySelectorAll('.item-row-check').forEach((c) => { c.checked = e.target.checked; });
});
document.getElementById('itemsBody').addEventListener('click', async (e) => {
  const editBtn = e.target.closest('.item-edit-btn');
  const archiveBtn = e.target.closest('.item-archive-btn');
  const deleteBtn = e.target.closest('.item-delete-btn');
  const labelBtn = e.target.closest('.item-label-btn');
  const genVariantsBtn = e.target.closest('.item-gen-variants-btn');
  const matrixBtn = e.target.closest('.item-matrix-btn');
  const msg = document.getElementById('itemsListMsg');
  if (labelBtn) {
    const item = cachedItemsManagement.find((i) => i.id === labelBtn.dataset.id);
    if (item) { if (item.parent_item_id && typeof printApparelLabels === 'function') printApparelLabels(item); else printProduceLabel(item); }
    return;
  }
  if (genVariantsBtn) {
    const item = cachedItemsManagement.find((i) => i.id === genVariantsBtn.dataset.id);
    if (item) openGenerateVariantsModal(item);
    return;
  }
  if (matrixBtn) {
    const item = cachedItemsManagement.find((i) => i.id === matrixBtn.dataset.id);
    if (item) showVariantMatrix(item);
    return;
  }
  if (editBtn) {
    const it = await Api.get(`/inventory/items/${editBtn.dataset.id}`);
    document.getElementById('itEditingId').value = it.id;
    document.getElementById('itName').value = it.name;
    document.getElementById('itNature').value = it.nature;
    document.getElementById('itNature').dispatchEvent(new Event('change'));
    document.getElementById('itCategory').value = it.category;
    document.getElementById('itDurationMinutes').value = it.default_duration_minutes != null ? it.default_duration_minutes : '';
    document.getElementById('itType').value = it.item_type;
    document.getElementById('itUnit').value = it.unit;
    document.getElementById('itPrice').value = it.price;
    document.getElementById('itTaxable').value = it.taxable ? 'yes' : 'no';
    document.getElementById('itSellable').value = it.is_sellable ? 'yes' : 'no';
    document.getElementById('itBorrowable').checked = !!it.is_borrowable;
    document.getElementById('itBorrowDeposit').value = it.borrow_deposit_amount || 0;
    document.getElementById('itBarcode').value = it.barcode || '';
    document.getElementById('itUsesBatches').checked = !!it.uses_batches;
    document.getElementById('itTracksSerials').checked = !!it.tracks_serials;
    document.getElementById('itExpiryAlertDays').value = it.expiry_alert_days ?? '';
    document.getElementById('itShowInQuickSell').checked = !!it.show_in_quick_sell;
    document.getElementById('itDefaultTareWeight').value = it.default_tare_weight ?? 0;
    document.getElementById('itPurchaseLossPercent').value = it.purchase_loss_percent ?? 0;
    pendingItemImage = it.image || null;
    document.getElementById('itImagePreview').src = pendingItemImage || '';
    document.getElementById('itImagePreview').style.display = pendingItemImage ? 'inline-block' : 'none';
    await refreshItemFormPickers();
    document.getElementById('itParent').value = it.parent_item_id || '';
    document.getElementById('itStockUnit').value = it.stock_unit_id || '';
    document.getElementById('itPurchaseUnit').value = it.purchase_unit_id || '';
    document.getElementById('itSellUnit').value = it.sell_unit_id || '';
    await renderItemCustomFields(it.customFieldValues);
    document.getElementById('addItemBtn').textContent = 'حفظ التعديلات';
    document.getElementById('cancelEditItemBtn').style.display = 'inline-block';
    document.getElementById('itName').scrollIntoView({ behavior: 'smooth', block: 'center' });
    return;
  }
  if (archiveBtn) {
    const isActive = archiveBtn.dataset.active === '1';
    try {
      await Api.post(`/inventory/items/${archiveBtn.dataset.id}/${isActive ? 'archive' : 'unarchive'}`, {});
      renderInventoryItems();
    } catch (err) { msg.className = 'msg err'; msg.textContent = err.message; msg.style.display = 'block'; }
  } else if (deleteBtn) {
    const name = deleteBtn.dataset.name;
    if (!confirm(`هل أنت متأكد من حذف الصنف "${name}" نهائياً؟ لا يمكن التراجع عن هذا الإجراء.`)) return;
    try {
      await Api.del(`/inventory/items/${deleteBtn.dataset.id}`);
      msg.style.display = 'none';
      renderInventoryItems();
    } catch (err) { msg.className = 'msg err'; msg.textContent = err.message; msg.style.display = 'block'; }
  }
});
document.getElementById('itemsBulkDeleteBtn').addEventListener('click', async () => {
  const ids = Array.from(document.querySelectorAll('.item-row-check:checked')).map((c) => c.dataset.id);
  if (!ids.length) { alert('يرجى تحديد صنف واحد على الأقل'); return; }
  if (!confirm(`سيتم إنشاء نسخة احتياطية تلقائية ثم محاولة حذف ${ids.length} صنفاً نهائياً. الأصناف التي عليها حركات سيتم تخطّيها مع ذكر السبب. متابعة؟`)) return;
  const msg = document.getElementById('itemsListMsg');
  try {
    const res = await Api.post('/inventory/items/bulk-delete', { ids });
    const lines = res.results.map((r) => `${escapeHtml(r.name || ('#' + r.id))}: ${r.deleted ? '✓ تم الحذف' : '✗ ' + escapeHtml(r.reason)}`);
    msg.className = 'msg ' + (res.results.every((r) => r.deleted) ? 'ok' : 'err');
    msg.innerHTML = (res.backup?.ok === false ? '⚠ تعذّر إنشاء نسخة احتياطية تلقائية قبل الحذف.<br>' : '') + lines.join('<br>');
    msg.style.display = 'block';
    renderInventoryItems();
  } catch (err) { msg.className = 'msg err'; msg.textContent = err.message; msg.style.display = 'block'; }
});

document.getElementById('manageCategoriesBtn').addEventListener('click', async () => {
  const panel = document.getElementById('categoriesPanel');
  panel.style.display = panel.style.display === 'none' ? 'block' : 'none';
  if (panel.style.display === 'block') await renderCategoriesPanel();
});
async function renderCategoriesPanel() {
  const body = document.getElementById('categoriesBody');
  body.innerHTML = '<tr><td colspan="3" class="empty-note">جارٍ التحميل...</td></tr>';
  const rows = await Api.get('/inventory/items/categories');
  body.innerHTML = rows.map((r) => `
    <tr>
      <td>${escapeHtml(r.category)}</td>
      <td class="mono">${r.item_count}</td>
      <td class="mono">${r.active_item_count}</td>
      <td><button class="btn btn-sm category-rename-btn" data-category="${escapeHtml(r.category)}">إعادة تسمية/دمج</button></td>
      <td><button class="btn btn-sm category-delete-btn" data-category="${escapeHtml(r.category)}" style="color:#B3261E;">حذف</button></td>
    </tr>`).join('') || '<tr><td colspan="5" class="empty-note">لا توجد مجموعات بعد</td></tr>';
}
document.getElementById('categoriesBody').addEventListener('click', async (e) => {
  const renameBtn = e.target.closest('.category-rename-btn');
  const deleteBtn = e.target.closest('.category-delete-btn');
  const msg = document.getElementById('categoriesMsg');
  if (renameBtn) {
    const from = renameBtn.dataset.category;
    const to = prompt(`إعادة تسمية/دمج المجموعة "${from}" إلى:`, from);
    if (!to || to.trim() === '' || to.trim() === from) return;
    try {
      const res = await Api.post('/inventory/items/categories/rename', { from, to: to.trim() });
      msg.className = 'msg ok'; msg.textContent = `✓ تم نقل ${res.itemsMoved} صنف إلى المجموعة "${to.trim()}"`; msg.style.display = 'block';
      await renderCategoriesPanel();
      renderInventoryItems();
    } catch (err) { msg.className = 'msg err'; msg.textContent = err.message; msg.style.display = 'block'; }
  } else if (deleteBtn) {
    const category = deleteBtn.dataset.category;
    if (!confirm(`حذف المجموعة "${category}"؟`)) return;
    try {
      await Api.del(`/inventory/items/categories/${encodeURIComponent(category)}`);
      msg.className = 'msg ok'; msg.textContent = `✓ تم حذف المجموعة "${category}"`; msg.style.display = 'block';
      await renderCategoriesPanel();
    } catch (err) { msg.className = 'msg err'; msg.textContent = err.message; msg.style.display = 'block'; }
  }
});

document.getElementById('rcvMode').addEventListener('change', (e) => {
  document.getElementById('rcvCostWrap').style.display = e.target.value === 'receive' ? 'block' : 'none';
});
document.getElementById('rcvSubmitBtn').onclick = async () => {
  const itemId = document.getElementById('rcvItem').value;
  const warehouseId = document.getElementById('rcvWarehouse').value;
  const mode = document.getElementById('rcvMode').value;
  const qty = parseFloat(document.getElementById('rcvQty').value);
  const cost = parseFloat(document.getElementById('rcvCost').value) || 0;
  const note = document.getElementById('rcvNote').value.trim();
  const msg = document.getElementById('rcvMsg');
  msg.style.display = 'none';
  if (!itemId || !warehouseId) { alert('يرجى اختيار الصنف والمستودع'); return; }
  if (!qty) { alert('يرجى إدخال كمية صحيحة'); return; }
  try {
    if (mode === 'receive') {
      await Api.post(`/inventory/items/${itemId}/receive`, { warehouseId, qty, unitCost: cost, note });
    } else {
      await Api.post(`/inventory/items/${itemId}/adjust`, { warehouseId, qty, note });
    }
    msg.className = 'msg ok'; msg.textContent = '✓ تم التنفيذ بنجاح'; msg.style.display = 'block';
    document.getElementById('rcvQty').value = ''; document.getElementById('rcvNote').value = '';
    renderInventoryItems();
  } catch (err) {
    msg.className = 'msg err'; msg.textContent = err.message; msg.style.display = 'block';
  }
};
// استلام/تسوية بالجملة بمصفوفة لون×مقاس — يستدعي نفس المسارات الفردية /receive أو /adjust
// مرة لكل خلية مُدخَلة (بنفس المستودع ونفس تكلفة الوحدة المُدخَلة مرة واحدة للاستلام، بلا
// تكلفة للتسوية)، ويُعيد استخدام مكوّن apparel.js العام بدل بناء منطق مصفوفة جديد.
document.getElementById('rcvMatrixBtn').onclick = async () => {
  if (typeof openMatrixEntryModal !== 'function') return;
  const warehouseId = document.getElementById('rcvWarehouse').value;
  if (!warehouseId) { alert('يرجى اختيار المستودع أولاً'); return; }
  const mode = document.getElementById('rcvMode').value;
  await openMatrixEntryModal({
    title: mode === 'receive' ? 'استلام بمصفوفة لون×مقاس' : 'تسوية بمصفوفة لون×مقاس',
    warehouseId,
    onApply: async (lines) => {
      let unitCost = 0;
      if (mode === 'receive') {
        const input = prompt('تكلفة الوحدة لكل الأصناف المُدخلة أعلاه (تُطبَّق على جميعها)', '0');
        if (input === null) throw new Error('تم الإلغاء');
        unitCost = parseFloat(input) || 0;
      }
      const note = document.getElementById('rcvNote').value.trim();
      for (const l of lines) {
        if (mode === 'receive') await Api.post(`/inventory/items/${l.itemId}/receive`, { warehouseId, qty: l.qty, unitCost, note });
        else await Api.post(`/inventory/items/${l.itemId}/adjust`, { warehouseId, qty: l.qty, note });
      }
      renderInventoryItems();
    },
  });
};

// ---------- Transfers ----------
let trLines = [];
function trNewLine() { return { itemId: '', qty: '' }; }
function renderTrLines() {
  const container = document.getElementById('trLinesContainer');
  container.innerHTML = '';
  trLines.forEach((line, idx) => {
    const row = document.createElement('div');
    row.className = 'line-row';
    row.innerHTML = `<select class="acc-select" style="flex:2;">${itemOptionsHtml(line.itemId, true)}</select>
      <input class="amount-input" type="number" step="0.0001" placeholder="الكمية" value="${line.qty}">
      <button class="remove-line">✕</button>`;
    row.querySelector('select').onchange = (e) => { trLines[idx].itemId = e.target.value; };
    row.querySelector('input').oninput = (e) => { trLines[idx].qty = e.target.value; };
    row.querySelector('.remove-line').onclick = () => { trLines.splice(idx, 1); renderTrLines(); };
    container.appendChild(row);
  });
}
document.getElementById('trAddLineBtn').onclick = () => { trLines.push(trNewLine()); renderTrLines(); };
document.getElementById('trSubmitBtn').onclick = async () => {
  const fromWarehouseId = document.getElementById('trFrom').value;
  const toWarehouseId = document.getElementById('trTo').value;
  const date = document.getElementById('trDate').value || todayISO();
  const note = document.getElementById('trNote').value.trim();
  const msg = document.getElementById('trMsg');
  msg.style.display = 'none';
  const lines = trLines.filter((l) => l.itemId && parseFloat(l.qty) > 0).map((l) => ({ itemId: l.itemId, qty: parseFloat(l.qty) }));
  if (!fromWarehouseId || !toWarehouseId) { alert('يرجى اختيار المستودعين'); return; }
  if (lines.length === 0) { alert('أضف صنفاً واحداً على الأقل'); return; }
  const requireConfirmation = document.getElementById('trRequireConfirmation').checked;
  try {
    await Api.post('/inventory/transfers', { fromWarehouseId, toWarehouseId, date, note, lines, requireConfirmation });
    msg.className = 'msg ok'; msg.textContent = requireConfirmation ? '✓ تم شحن التحويل — بانتظار تأكيد الاستلام بالفرع الوجهة' : '✓ تم تنفيذ التحويل'; msg.style.display = 'block';
    trLines = [trNewLine()]; renderTrLines();
    document.getElementById('trNote').value = '';
    document.getElementById('trRequireConfirmation').checked = false;
    renderTransfers();
  } catch (err) { msg.className = 'msg err'; msg.textContent = err.message; msg.style.display = 'block'; }
};
// تأكيد استلام تحويل "بالطريق" — نافذة بسيطة تسأل عن الكمية المستلمة فعلياً لكل سطر (تُعرَض
// مسبقة التعبئة بالكمية المشحونة، يمكن تنقيصها فقط). انظر routes/inventory.js's /transfers/
// :id/confirm لشرح معالجة الفارق (يُحمَّل على حساب الهالك 5950) وحساب "بضاعة بالطريق" (1205).
async function confirmTransferReceipt(transfer) {
  const receivedLines = [];
  for (const l of transfer.lines) {
    const input = prompt(`الكمية المستلمة فعلياً لصنف "${l.item_name}" (المشحون: ${Number(l.qty)})`, String(Number(l.qty)));
    if (input === null) return; // المستخدم ألغى العملية بالكامل
    const receivedQty = parseFloat(input);
    if (!(receivedQty >= 0) || receivedQty > Number(l.qty) + 0.0001) { alert('كمية غير صحيحة'); return; }
    receivedLines.push({ itemId: l.item_id, receivedQty });
  }
  try {
    const res = await Api.post(`/inventory/transfers/${transfer.id}/confirm`, { receivedLines });
    alert(res.shortageValue > 0 ? `تم تأكيد الاستلام — فارق نقص بقيمة ${res.shortageValue.toFixed(2)} حُمِّل على حساب الهالك` : 'تم تأكيد الاستلام بالكامل دون أي فارق');
    renderTransfers();
  } catch (err) { alert(err.message); }
}
async function cancelInTransitTransfer(transferId) {
  if (!confirm('إلغاء هذا التحويل قبل استلامه؟ سيعود المخزون كاملاً لمستودع المصدر.')) return;
  try { await Api.post(`/inventory/transfers/${transferId}/cancel-in-transit`); renderTransfers(); }
  catch (err) { alert(err.message); }
}
async function renderTransfers() {
  await Promise.all([loadWarehouses(), loadItems()]);
  document.getElementById('trFrom').innerHTML = warehouseOptionsHtml(document.getElementById('trFrom').value);
  document.getElementById('trTo').innerHTML = warehouseOptionsHtml(document.getElementById('trTo').value);
  if (trLines.length === 0) trLines = [trNewLine()];
  renderTrLines();
  if (!document.getElementById('trDate').value) document.getElementById('trDate').value = todayISO();

  const list = document.getElementById('transfersList');
  list.innerHTML = '<div class="empty-note">جارٍ التحميل...</div>';
  const transfers = await Api.get('/inventory/transfers');
  if (transfers.length === 0) { list.innerHTML = '<div class="empty-note">لا توجد تحويلات مسجّلة بعد</div>'; return; }
  list.innerHTML = '';
  const statusLabel = { completed: 'مكتمل', in_transit: 'بالطريق', cancelled: 'ملغى' };
  const statusClass = { completed: 'ok', in_transit: 'warn', cancelled: 'err' };
  transfers.forEach((t) => {
    const linesHtml = t.lines.map((l) => `${escapeHtml(l.item_name)} × ${Number(l.qty)}${l.received_qty != null && Number(l.received_qty) !== Number(l.qty) ? ` (استُلم ${Number(l.received_qty)})` : ''}`).join('، ');
    const card = document.createElement('div');
    card.className = 'entry-card';
    card.innerHTML = `<div class="entry-head" style="cursor:default;">
      <div class="eh-left"><span class="eh-date">${t.transfer_date.slice(0, 10)}</span>
        <span class="eh-desc">${escapeHtml(t.from_warehouse_name)} ← ${escapeHtml(t.to_warehouse_name)}</span>
        <span class="badge ${statusClass[t.status] || ''}">${statusLabel[t.status] || t.status}</span></div>
      <span class="mono" style="color:var(--muted); font-size:12px;">${escapeHtml(linesHtml)}</span></div>
      ${t.status === 'in_transit' ? `<div style="display:flex; gap:8px; padding:6px 0;">
        <button class="btn btn-sm btn-blue" data-confirm-transfer="${t.id}">تأكيد الاستلام</button>
        <button class="btn btn-sm btn-outline" data-cancel-transfer="${t.id}" style="color:#B3261E;">إلغاء</button>
      </div>` : ''}`;
    list.appendChild(card);
  });
  list.querySelectorAll('[data-confirm-transfer]').forEach((btn) => {
    btn.onclick = () => confirmTransferReceipt(transfers.find((t) => t.id === btn.dataset.confirmTransfer));
  });
  list.querySelectorAll('[data-cancel-transfer]').forEach((btn) => {
    btn.onclick = () => cancelInTransitTransfer(btn.dataset.cancelTransfer);
  });
}

// ---------- Stock counts (جرد) ----------
document.getElementById('cntCreateBtn').onclick = async () => {
  const warehouseId = document.getElementById('cntWarehouse').value;
  const date = document.getElementById('cntDate').value || todayISO();
  if (!warehouseId) { alert('يرجى اختيار المستودع'); return; }
  try {
    const count = await Api.post('/inventory/counts', { warehouseId, date });
    renderCounts();
    openCountModal(count.id);
  } catch (err) { alert(err.message); }
};
async function renderCounts() {
  await loadWarehouses();
  document.getElementById('cntWarehouse').innerHTML = warehouseOptionsHtml(document.getElementById('cntWarehouse').value);
  if (!document.getElementById('cntDate').value) document.getElementById('cntDate').value = todayISO();

  const list = document.getElementById('countsList');
  list.innerHTML = '<div class="empty-note">جارٍ التحميل...</div>';
  const counts = await Api.get('/inventory/counts');
  if (counts.length === 0) { list.innerHTML = '<div class="empty-note">لا توجد عمليات جرد بعد</div>'; return; }
  list.innerHTML = '';
  counts.forEach((c) => {
    const card = document.createElement('div');
    card.className = 'entry-card';
    const statusBadge = c.status === 'posted' ? '<span class="badge">مُرحَّل</span>' : '<span class="badge warn">مسودة</span>';
    card.innerHTML = `<div class="entry-head">
      <div class="eh-left"><span class="eh-date">${c.count_date.slice(0, 10)}</span><span class="eh-desc">${escapeHtml(c.warehouse_name)}</span>${statusBadge}</div>
      <button class="btn btn-outline btn-sm">${c.status === 'draft' ? 'متابعة الجرد' : 'عرض'}</button></div>`;
    card.querySelector('button').onclick = () => openCountModal(c.id);
    list.appendChild(card);
  });
}
async function openCountModal(countId) {
  const overlay = document.getElementById('countModalOverlay');
  const content = document.getElementById('countModalContent');
  content.innerHTML = '<div class="empty-note">جارٍ التحميل...</div>';
  overlay.classList.add('open');
  const count = await Api.get('/inventory/counts/' + countId);
  const draft = count.status === 'draft';
  const rows = count.lines.map((l) => `<tr data-item="${l.item_id}">
      <td>${escapeHtml(l.item_name)} (${escapeHtml(l.unit)})</td>
      <td class="mono">${Number(l.system_qty)}</td>
      <td>${draft ? `<input type="number" step="0.0001" class="counted-input" value="${l.counted_qty ?? ''}" style="width:110px;">` : `<span class="mono">${l.counted_qty ?? '-'}</span>`}</td>
    </tr>`).join('');
  content.innerHTML = `
    <div class="panel-header"><h2>جرد — ${escapeHtml(count.warehouse_name)} (${count.count_date.slice(0, 10)})</h2></div>
    <table><thead><tr><th>الصنف</th><th>الرصيد الدفتري</th><th>الكمية الفعلية</th></tr></thead><tbody>${rows || '<tr><td colspan="3" class="empty-note">لا توجد أصناف برصيد في هذا المستودع</td></tr>'}</tbody></table>
    ${draft ? `<div style="display:flex; gap:10px; margin-top:14px;">
      <button class="btn btn-outline" id="cntMatrixBtn" style="flex:1;">إدخال بمصفوفة لون×مقاس</button>
      <button class="btn btn-outline" id="cntSaveLinesBtn" style="flex:1;">حفظ الكميات</button>
      <button class="btn btn-primary" id="cntPostBtn" style="flex:1;">ترحيل الجرد</button>
    </div>
    <div id="cntModalMsg" class="msg" style="display:none;"></div>` : ''}`;
  if (draft) {
    // مصفوفة لون×مقاس للجرد — تكتب القيم في حقول .counted-input الموجودة أصلاً لأي متغيّر
    // لديه سطر جرد مسبق (رصيد غير صفري)، وتضيف سطراً جديداً (برصيد دفتري صفري) لأي متغيّر لم
    // يكن له سطر بعد — لا نداء API جديد، فقط تهيئة الواجهة؛ الحفظ الفعلي عبر الزرّين الموجودين.
    document.getElementById('cntMatrixBtn').onclick = async () => {
      if (typeof openMatrixEntryModal !== 'function') return;
      await openMatrixEntryModal({
        title: 'إدخال جرد بمصفوفة لون×مقاس',
        warehouseId: count.warehouse_id,
        prefillFn: (itemId) => {
          const input = content.querySelector(`tr[data-item="${itemId}"] .counted-input`);
          return input ? input.value : '';
        },
        onApply: async (lines) => {
          const tbody = content.querySelector('table tbody');
          const emptyRow = tbody.querySelector('.empty-note');
          if (emptyRow) emptyRow.closest('tr').remove();
          lines.forEach(({ itemId, qty }) => {
            const existingInput = content.querySelector(`tr[data-item="${itemId}"] .counted-input`);
            if (existingInput) { existingInput.value = qty; return; }
            const itemObj = cachedItems.find((i) => i.id === itemId);
            const row = document.createElement('tr');
            row.dataset.item = itemId;
            row.innerHTML = `<td>${escapeHtml(itemObj ? `${itemObj.name} (${itemObj.unit})` : itemId)}</td>
              <td class="mono">0</td>
              <td><input type="number" step="0.0001" class="counted-input" value="${qty}" style="width:110px;"></td>`;
            tbody.appendChild(row);
          });
          showCntMsg('تم تعبئة الكميات من المصفوفة — لا تنسَ الضغط على "حفظ الكميات"', 'ok');
        },
      });
    };
    document.getElementById('cntSaveLinesBtn').onclick = async () => {
      const lines = [...content.querySelectorAll('tr[data-item]')].map((tr) => ({
        itemId: tr.dataset.item, countedQty: tr.querySelector('.counted-input').value === '' ? null : parseFloat(tr.querySelector('.counted-input').value),
      }));
      try { await Api.put(`/inventory/counts/${countId}/lines`, { lines }); showCntMsg('✓ تم الحفظ', 'ok'); } catch (err) { showCntMsg(err.message, 'err'); }
    };
    document.getElementById('cntPostBtn').onclick = async () => {
      if (!confirm('ترحيل الجرد سيحدّث الأرصدة الفعلية ويسجّل قيد فروقات إن وُجدت. متابعة؟')) return;
      const lines = [...content.querySelectorAll('tr[data-item]')].map((tr) => ({
        itemId: tr.dataset.item, countedQty: tr.querySelector('.counted-input').value === '' ? null : parseFloat(tr.querySelector('.counted-input').value),
      }));
      try {
        await Api.put(`/inventory/counts/${countId}/lines`, { lines });
        await Api.post(`/inventory/counts/${countId}/post`, {});
        showCntMsg('✓ تم ترحيل الجرد', 'ok');
        renderCounts();
        setTimeout(() => openCountModal(countId), 600);
      } catch (err) { showCntMsg(err.message, 'err'); }
    };
  }
  function showCntMsg(text, cls) {
    const el = document.getElementById('cntModalMsg');
    if (!el) return;
    el.className = 'msg ' + cls; el.textContent = text; el.style.display = 'block';
  }
}
document.getElementById('countModalCloseBtn').onclick = () => document.getElementById('countModalOverlay').classList.remove('open');

// ---------- BOM ----------
let bomLines = [];
let bomLaborLines = [];
function bomNewLaborLine() { return { label: '', hours: 1, rate: 0 }; }
function renderBomLaborLines() {
  const container = document.getElementById('bomLaborLinesContainer');
  container.innerHTML = '';
  bomLaborLines.forEach((line, idx) => {
    const row = document.createElement('div');
    row.className = 'line-row';
    row.innerHTML = `<input placeholder="وصف العمل (مثال: تجميع)" style="flex:2;" value="${escapeHtml(line.label)}">
      <input class="amount-input" type="number" step="0.01" placeholder="الساعات" value="${line.hours}">
      <input class="amount-input" type="number" step="0.01" placeholder="السعر بالساعة" value="${line.rate}">
      <button class="remove-line">✕</button>`;
    const inputs = row.querySelectorAll('input');
    inputs[0].oninput = (e) => { bomLaborLines[idx].label = e.target.value; };
    inputs[1].oninput = (e) => { bomLaborLines[idx].hours = e.target.value; };
    inputs[2].oninput = (e) => { bomLaborLines[idx].rate = e.target.value; };
    row.querySelector('.remove-line').onclick = () => { bomLaborLines.splice(idx, 1); renderBomLaborLines(); };
    container.appendChild(row);
  });
}
document.getElementById('bomAddLaborLineBtn').onclick = () => { bomLaborLines.push(bomNewLaborLine()); renderBomLaborLines(); };
function bomNewLine() { return { componentItemId: '', qty: '' }; }
function renderBomLines() {
  const container = document.getElementById('bomLinesContainer');
  container.innerHTML = '';
  bomLines.forEach((line, idx) => {
    const row = document.createElement('div');
    row.className = 'line-row';
    row.innerHTML = `<select class="acc-select" style="flex:2;">${itemOptionsHtml(line.componentItemId, true)}</select>
      <input class="amount-input" type="number" step="0.0001" placeholder="الكمية لكل وحدة ناتج" value="${line.qty}">
      <button class="remove-line">✕</button>`;
    row.querySelector('select').onchange = (e) => { bomLines[idx].componentItemId = e.target.value; };
    row.querySelector('input').oninput = (e) => { bomLines[idx].qty = e.target.value; };
    row.querySelector('.remove-line').onclick = () => { bomLines.splice(idx, 1); renderBomLines(); };
    container.appendChild(row);
  });
}
document.getElementById('bomAddLineBtn').onclick = () => { bomLines.push(bomNewLine()); renderBomLines(); };
document.getElementById('bomSubmitBtn').onclick = async () => {
  const outputItemId = document.getElementById('bomOutputItem').value;
  const name = document.getElementById('bomName').value.trim() || 'وصفة قياسية';
  const outputQty = parseFloat(document.getElementById('bomOutputQty').value) || 1;
  const msg = document.getElementById('bomMsg');
  msg.style.display = 'none';
  const lines = bomLines.filter((l) => l.componentItemId && parseFloat(l.qty) > 0).map((l) => ({ componentItemId: l.componentItemId, qty: parseFloat(l.qty) }));
  const laborLines = bomLaborLines.filter((l) => l.label && parseFloat(l.rate) >= 0).map((l) => ({ label: l.label, hours: parseFloat(l.hours) || 1, rate: parseFloat(l.rate) || 0 }));
  const estimatedWastePercent = parseFloat(document.getElementById('bomWastePercent').value) || 0;
  if (!outputItemId) { alert('يرجى اختيار الصنف الناتج'); return; }
  if (lines.length === 0) { alert('أضف مكوّناً واحداً على الأقل'); return; }
  try {
    await Api.post('/inventory/boms', { outputItemId, name, outputQty, lines, laborLines, estimatedWastePercent });
    msg.className = 'msg ok'; msg.textContent = '✓ تم حفظ الوصفة'; msg.style.display = 'block';
    bomLines = [bomNewLine()]; renderBomLines();
    bomLaborLines = []; renderBomLaborLines();
    document.getElementById('bomName').value = ''; document.getElementById('bomWastePercent').value = '0';
    renderBoms();
  } catch (err) { msg.className = 'msg err'; msg.textContent = err.message; msg.style.display = 'block'; }
};
async function renderBoms() {
  await loadItems();
  document.getElementById('bomOutputItem').innerHTML = itemOptionsHtml(document.getElementById('bomOutputItem').value, 'bomOutput');
  if (bomLines.length === 0) { bomLines = [bomNewLine()]; renderBomLines(); }
  renderBomLaborLines();

  const list = document.getElementById('bomsList');
  list.innerHTML = '<div class="empty-note">جارٍ التحميل...</div>';
  const boms = await Api.get('/inventory/boms');
  if (boms.length === 0) { list.innerHTML = '<div class="empty-note">لا توجد وصفات معرّفة بعد</div>'; return; }
  list.innerHTML = '';
  boms.forEach((b) => {
    const componentsHtml = b.lines.map((l) => `${escapeHtml(l.component_name)} × ${Number(l.qty)} ${escapeHtml(l.unit_code || l.component_unit)}`).join('، ');
    const laborHtml = (b.laborLines || []).map((l) => `${escapeHtml(l.label)} (${Number(l.hours)}س × ${money(l.rate)})`).join('، ');
    const card = document.createElement('div');
    card.className = 'entry-card';
    card.innerHTML = `<div class="entry-head" style="cursor:default;">
      <div class="eh-left"><span class="eh-desc">${escapeHtml(b.output_item_name)} — ${escapeHtml(b.name)}</span>
        <span class="badge">ينتج ${Number(b.output_qty)} ${escapeHtml(b.output_unit)}</span>
        ${Number(b.estimated_waste_percent) > 0 ? `<span class="badge">هالك مقدَّر ${Number(b.estimated_waste_percent)}%</span>` : ''}</div>
      <button class="del-entry" data-id="${b.id}">حذف</button></div>
      <div style="padding:0 16px 12px 16px; font-size:12.5px; color:var(--muted);">المكوّنات: ${escapeHtml(componentsHtml)}
        ${laborHtml ? `<br>العمالة: ${escapeHtml(laborHtml)}` : ''}</div>`;
    card.querySelector('.del-entry').onclick = async () => {
      if (!confirm('حذف هذه الوصفة؟')) return;
      try { await Api.del('/inventory/boms/' + b.id); renderBoms(); } catch (err) { alert(err.message); }
    };
    list.appendChild(card);
  });
}
