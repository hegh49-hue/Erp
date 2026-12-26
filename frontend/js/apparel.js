// متجر الملابس والأحذية والشماغات (طلب E)، المرحلة 1. شاشة جداول المقاسات + نافذتا توليد
// المتغيّرات ومصفوفة لون×مقاس المستدعاتان من شاشة إدارة الأصناف (inventory.js). زر "توليد
// متغيّرات"/"مصفوفة لون×مقاس" يظهران فقط إذا كانت هذه الدوال معرَّفة (نفس أسلوب
// printProduceLabel في produce.js) — بلا أي تغيير على شاشة الأصناف لمن لا يستخدم هذا الملف.

// ---------- جداول المقاسات (settingsTree leaf) ----------
let cachedSizeCharts = [];
async function renderSizeChartsPanel() {
  const panel = document.getElementById('sp-size-charts');
  panel.innerHTML = `
    <div class="panel-header"><h2>جداول المقاسات</h2></div>
    <div class="form-card">
      <h3 style="margin-top:0;">جدول مقاسات جديد</h3>
      <div class="field-row">
        <div class="field"><label>الاسم</label><input id="scName" placeholder="مثال: مقاسات رجالي S-XXL"></div>
        <div class="field"><label>المقاسات (افصل بينها بفاصلة، بالترتيب)</label><input id="scValues" placeholder="S، M، L، XL، XXL"></div>
      </div>
      <button class="btn btn-blue" id="scSaveBtn">حفظ</button>
      <div id="scMsg" class="msg" style="display:none; margin-top:8px;"></div>
    </div>
    <table><thead><tr><th>الاسم</th><th>المقاسات</th><th></th></tr></thead><tbody id="scBody"></tbody></table>`;
  document.getElementById('scSaveBtn').onclick = async () => {
    const msg = document.getElementById('scMsg');
    const name = document.getElementById('scName').value.trim();
    const values = document.getElementById('scValues').value.split(/[،,]/).map((v) => v.trim()).filter(Boolean);
    if (!name || values.length === 0) { msg.className = 'msg err'; msg.textContent = 'أدخل الاسم ومقاساً واحداً على الأقل'; msg.style.display = 'block'; return; }
    try {
      await Api.post('/inventory/size-charts', { name, values });
      document.getElementById('scName').value = ''; document.getElementById('scValues').value = '';
      msg.style.display = 'none';
      await loadAndRenderSizeCharts();
    } catch (err) { msg.className = 'msg err'; msg.textContent = err.message; msg.style.display = 'block'; }
  };
  await loadAndRenderSizeCharts();
}
async function loadAndRenderSizeCharts() {
  cachedSizeCharts = await Api.get('/inventory/size-charts');
  document.getElementById('scBody').innerHTML = cachedSizeCharts.map((c) => `
    <tr><td>${escapeHtml(c.name)}</td><td class="mono">${c.values.map((v) => escapeHtml(v.value)).join('، ')}</td>
    <td><button class="btn btn-sm" data-sc-deactivate="${c.id}" style="color:#B3261E;">إيقاف</button></td></tr>`).join('')
    || '<tr><td colspan="3" class="empty-note">لا توجد جداول مقاسات بعد</td></tr>';
  document.querySelectorAll('[data-sc-deactivate]').forEach((btn) => {
    btn.onclick = async () => {
      if (!confirm('إيقاف جدول المقاسات هذا؟ لن يظهر بعدها عند توليد متغيّرات جديدة، ولن يؤثر على المتغيّرات الموجودة أصلاً.')) return;
      await Api.put(`/inventory/size-charts/${btn.dataset.scDeactivate}`, { isActive: false });
      await loadAndRenderSizeCharts();
    };
  });
}

// ---------- توليد متغيّرات بالجملة ----------
let genVariantsCurrentItem = null;
async function openGenerateVariantsModal(item) {
  genVariantsCurrentItem = item;
  document.getElementById('genVariantsItemName').textContent = `توليد متغيّرات — ${item.name}`;
  document.getElementById('genVariantsColors').value = '';
  const charts = await Api.get('/inventory/size-charts');
  document.getElementById('genVariantsSizeChart').innerHTML = '<option value="">بلا مقاس (مثل الشماغ)</option>' +
    charts.map((c) => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join('');
  document.getElementById('genVariantsMsg').style.display = 'none';
  document.getElementById('genVariantsOverlay').style.display = 'flex';
}
document.getElementById('genVariantsCloseBtn').onclick = () => { document.getElementById('genVariantsOverlay').style.display = 'none'; };
document.getElementById('genVariantsSubmitBtn').onclick = async () => {
  const msg = document.getElementById('genVariantsMsg');
  const colors = document.getElementById('genVariantsColors').value.split(/[،,]/).map((c) => c.trim()).filter(Boolean);
  const sizeChartId = document.getElementById('genVariantsSizeChart').value || undefined;
  if (colors.length === 0) { msg.className = 'msg err'; msg.textContent = 'أدخل لوناً واحداً على الأقل'; msg.style.display = 'block'; return; }
  try {
    const created = await Api.post(`/inventory/items/${genVariantsCurrentItem.id}/generate-variants`, { colors, sizeChartId });
    msg.className = 'msg ok'; msg.textContent = `✓ تم توليد ${created.length} متغيّراً جديداً`; msg.style.display = 'block';
    await renderInventoryItems();
  } catch (err) { msg.className = 'msg err'; msg.textContent = err.message; msg.style.display = 'block'; }
};

// ---------- مصفوفة لون×مقاس + رصيد عبر الفروع ----------
let variantMatrixCurrentItem = null;
async function showVariantMatrix(item) {
  variantMatrixCurrentItem = item;
  document.getElementById('variantMatrixItemName').textContent = `مصفوفة لون×مقاس — ${item.name}`;
  document.getElementById('variantMatrixWarehouse').innerHTML = warehouseOptionsHtml(cachedWarehouses[0]?.id);
  document.getElementById('variantMatrixOverlay').style.display = 'flex';
  await renderVariantMatrixTable();
}
document.getElementById('variantMatrixCloseBtn').onclick = () => { document.getElementById('variantMatrixOverlay').style.display = 'none'; };
document.getElementById('variantMatrixWarehouse').onchange = renderVariantMatrixTable;
async function renderVariantMatrixTable() {
  const wrap = document.getElementById('variantMatrixTableWrap');
  wrap.innerHTML = '<p class="empty-note">جارٍ التحميل...</p>';
  const warehouseId = document.getElementById('variantMatrixWarehouse').value;
  const matrix = await Api.get(`/inventory/items/${variantMatrixCurrentItem.id}/variant-matrix?warehouseId=${warehouseId}`);
  if (matrix.cells.length === 0) { wrap.innerHTML = '<p class="empty-note">لا متغيّرات لهذا الصنف بعد</p>'; return; }
  const sizes = matrix.sizes.length ? matrix.sizes : [null];
  const byColorSize = new Map(matrix.cells.map((c) => [`${c.color || ''}::${c.size || ''}`, c]));
  const colors = matrix.colors.length ? matrix.colors : [null];
  wrap.innerHTML = `<table><thead><tr><th>اللون</th>${sizes.map((s) => `<th>${escapeHtml(s || 'بلا مقاس')}</th>`).join('')}</tr></thead>
    <tbody>${colors.map((color) => `<tr><td>${escapeHtml(color || '—')}</td>${sizes.map((size) => {
      const cell = byColorSize.get(`${color || ''}::${size || ''}`);
      if (!cell) return '<td class="mono" style="color:var(--muted);">—</td>';
      return `<td class="mono" data-variant-cell="${cell.itemId}" style="cursor:pointer; text-decoration:underline dotted;">${cell.qty ?? '—'}</td>`;
    }).join('')}</tr>`).join('')}</tbody></table>`;
  wrap.querySelectorAll('[data-variant-cell]').forEach((td) => {
    td.onclick = async () => {
      const balances = await Api.get(`/inventory/items/${td.dataset.variantCell}/branch-balances`);
      alert(balances.length === 0 ? 'لا رصيد لهذا المتغيّر في أي فرع' :
        balances.map((b) => `${b.warehouse_name}: ${Number(b.qty)}`).join('\n'));
    };
  });
}

// ---------- إدخال بالجملة بمصفوفة لون×مقاس (مكوّن عام) ----------
// يُستدعى من: فاتورة المشتريات (purchasing.js، أسطر فقط، بلا مستودع)، الاستلام/التسوية
// اليدوية والجرد (inventory.js، بمستودع ثابت مُمرَّر مسبقاً فلا يظهر محدِّد المستودع هنا).
// opts: { title, warehouseId? (إن وُجد: يُستخدم في جلب المصفوفة ويُعرض رصيد كل خلية للسياق،
// ولا يظهر محدِّد مستودع في هذه النافذة نفسها — المستدعي هو من يحدّد المستودع)،
// prefillFn?(itemId) => قيمة ابتدائية لحقل الكمية، onApply(lines) حيث lines = [{itemId, qty}]
// لكل خلية أُدخلت فيها كمية > 0. يرمي onApply خطأً لعرضه في رسالة النافذة بدل إغلاقها.
let matrixEntryOpts = null;
async function openMatrixEntryModal(opts) {
  matrixEntryOpts = opts;
  document.getElementById('matrixEntryTitle').textContent = opts.title || 'إدخال بمصفوفة لون×مقاس';
  const parents = cachedItems.filter((i) => !i.parent_item_id && i.is_stock_tracked);
  document.getElementById('matrixEntryParentSelect').innerHTML = '<option value="">اختر صنفاً له متغيّرات...</option>' +
    parents.map((i) => `<option value="${i.id}">${escapeHtml(i.name)}</option>`).join('');
  document.getElementById('matrixEntryTableWrap').innerHTML = '';
  document.getElementById('matrixEntryMsg').style.display = 'none';
  document.getElementById('matrixEntryOverlay').style.display = 'flex';
}
document.getElementById('matrixEntryCloseBtn').onclick = () => { document.getElementById('matrixEntryOverlay').style.display = 'none'; };
document.getElementById('matrixEntryParentSelect').onchange = renderMatrixEntryGrid;
async function renderMatrixEntryGrid() {
  const wrap = document.getElementById('matrixEntryTableWrap');
  const parentId = document.getElementById('matrixEntryParentSelect').value;
  if (!parentId) { wrap.innerHTML = ''; return; }
  wrap.innerHTML = '<p class="empty-note">جارٍ التحميل...</p>';
  const qs = matrixEntryOpts.warehouseId ? `?warehouseId=${matrixEntryOpts.warehouseId}` : '';
  const matrix = await Api.get(`/inventory/items/${parentId}/variant-matrix${qs}`);
  if (matrix.cells.length === 0) { wrap.innerHTML = '<p class="empty-note">لا متغيّرات لهذا الصنف بعد</p>'; return; }
  const sizes = matrix.sizes.length ? matrix.sizes : [null];
  const colors = matrix.colors.length ? matrix.colors : [null];
  const byColorSize = new Map(matrix.cells.map((c) => [`${c.color || ''}::${c.size || ''}`, c]));
  wrap.innerHTML = `<table><thead><tr><th>اللون</th>${sizes.map((s) => `<th>${escapeHtml(s || 'بلا مقاس')}</th>`).join('')}</tr></thead>
    <tbody>${colors.map((color) => `<tr><td>${escapeHtml(color || '—')}</td>${sizes.map((size) => {
      const cell = byColorSize.get(`${color || ''}::${size || ''}`);
      if (!cell) return '<td class="mono" style="color:var(--muted);">—</td>';
      const prefill = matrixEntryOpts.prefillFn ? matrixEntryOpts.prefillFn(cell.itemId) : '';
      return `<td>${matrixEntryOpts.warehouseId ? `<div style="font-size:11px; color:var(--muted);">الرصيد: ${cell.qty ?? 0}</div>` : ''}<input type="number" step="0.0001" min="0" data-matrix-qty="${cell.itemId}" value="${prefill ?? ''}" style="width:72px;"></td>`;
    }).join('')}</tr>`).join('')}</tbody></table>`;
}
document.getElementById('matrixEntryApplyBtn').onclick = async () => {
  const wrap = document.getElementById('matrixEntryTableWrap');
  const lines = [...wrap.querySelectorAll('[data-matrix-qty]')]
    .map((inp) => ({ itemId: inp.dataset.matrixQty, qty: parseFloat(inp.value) }))
    .filter((l) => l.qty > 0);
  const msg = document.getElementById('matrixEntryMsg');
  if (lines.length === 0) { msg.className = 'msg err'; msg.textContent = 'أدخل كمية واحدة على الأقل'; msg.style.display = 'block'; return; }
  try {
    await matrixEntryOpts.onApply(lines);
    document.getElementById('matrixEntryOverlay').style.display = 'none';
  } catch (err) { msg.className = 'msg err'; msg.textContent = err.message; msg.style.display = 'block'; }
};

// ---------- بحث بالموديل (كاشير) ----------
// شاشة POS الحالية (pos.js) تعرض كل متغيّر كبلاطة مستقلة باسمه الكامل عند البحث باسم الصنف
// الأب (لأن اسم كل متغيّر هو "اسم الأب - اللون - المقاس") — يعمل، لكنه ليس عرضاً موحَّداً
// بمقاسات/أسعار. هذه نافذة بديلة اختيارية: تبحث عن صنف أب، ثم تعرض مصفوفة لون×مقاس بسعر كل
// خلية وتوفّرها بالمستودع الحالي (posWarehouseSelect)، مع زرّ "فروع أخرى" لكل خلية يستدعي نفس
// مسار /branch-balances المستخدم في شاشة الإدارة. النقر على خلية متوفرة يضيفها للسلة مباشرة
// عبر addToPosCart (نفس الدالة التي تستخدمها بلاطات الشبكة العادية وقارئ الباركود).
let posModelSearchParentId = null;
function openPosModelSearchModal() {
  posModelSearchParentId = null;
  document.getElementById('posModelSearchInput').value = '';
  document.getElementById('posModelSearchResults').innerHTML = '';
  document.getElementById('posModelSearchGridWrap').innerHTML = '';
  document.getElementById('posModelSearchOverlay').style.display = 'flex';
  document.getElementById('posModelSearchInput').focus();
}
document.getElementById('posModelSearchBtn').onclick = openPosModelSearchModal;
document.getElementById('posModelSearchCloseBtn').onclick = () => { document.getElementById('posModelSearchOverlay').style.display = 'none'; };
document.getElementById('posModelSearchInput').addEventListener('input', (e) => {
  const term = e.target.value.trim();
  const results = document.getElementById('posModelSearchResults');
  document.getElementById('posModelSearchGridWrap').innerHTML = '';
  if (!term) { results.innerHTML = ''; return; }
  const parents = cachedItems.filter((i) => !i.parent_item_id && i.is_sellable && i.name.includes(term));
  results.innerHTML = parents.length ? parents.map((i) => `<button class="btn btn-sm btn-outline" data-model-parent="${i.id}" style="margin:3px;">${escapeHtml(i.name)}</button>`).join('') : '<span class="empty-note">لا نتائج</span>';
  results.querySelectorAll('[data-model-parent]').forEach((btn) => {
    btn.onclick = () => { posModelSearchParentId = btn.dataset.modelParent; renderPosModelSearchGrid(); };
  });
});
async function renderPosModelSearchGrid() {
  const wrap = document.getElementById('posModelSearchGridWrap');
  wrap.innerHTML = '<p class="empty-note">جارٍ التحميل...</p>';
  const warehouseId = document.getElementById('posWarehouseSelect').value;
  const matrix = await Api.get(`/inventory/items/${posModelSearchParentId}/variant-matrix${warehouseId ? `?warehouseId=${warehouseId}` : ''}`);
  if (matrix.cells.length === 0) { wrap.innerHTML = '<p class="empty-note">لا متغيّرات لهذا الصنف</p>'; return; }
  const sizes = matrix.sizes.length ? matrix.sizes : [null];
  const colors = matrix.colors.length ? matrix.colors : [null];
  const byColorSize = new Map(matrix.cells.map((c) => [`${c.color || ''}::${c.size || ''}`, c]));
  wrap.innerHTML = `<table><thead><tr><th>اللون</th>${sizes.map((s) => `<th>${escapeHtml(s || 'بلا مقاس')}</th>`).join('')}</tr></thead>
    <tbody>${colors.map((color) => `<tr><td>${escapeHtml(color || '—')}</td>${sizes.map((size) => {
      const cell = byColorSize.get(`${color || ''}::${size || ''}`);
      if (!cell) return '<td style="color:var(--muted);">—</td>';
      const avail = cell.qty ?? 0;
      return `<td style="text-align:center; padding:4px;">
        <button class="btn btn-sm ${avail > 0 ? 'btn-blue' : 'btn-outline'}" data-pos-model-cell="${cell.itemId}" ${avail > 0 ? '' : 'disabled'} style="width:100%;">${money(cell.price)}<br><span style="font-size:10px;">متوفر ${avail}</span></button>
        <button class="btn btn-sm" data-pos-model-branches="${cell.itemId}" style="font-size:10px; margin-top:2px; width:100%;">فروع أخرى</button>
      </td>`;
    }).join('')}</tr>`).join('')}</tbody></table>`;
  wrap.querySelectorAll('[data-pos-model-cell]').forEach((btn) => {
    btn.onclick = () => {
      const item = cachedItems.find((i) => i.id === btn.dataset.posModelCell);
      if (!item) return;
      if (item.is_stock_tracked && item.totalQty <= 0) { alert('الكمية غير متوفرة بالمخزون'); return; }
      addToPosCart(item, 1);
      document.getElementById('posModelSearchOverlay').style.display = 'none';
    };
  });
  wrap.querySelectorAll('[data-pos-model-branches]').forEach((btn) => {
    btn.onclick = async (ev) => {
      ev.stopPropagation();
      const balances = await Api.get(`/inventory/items/${btn.dataset.posModelBranches}/branch-balances`);
      alert(balances.length === 0 ? 'لا رصيد لهذا المتغيّر في أي فرع' : balances.map((b) => `${b.warehouse_name}: ${Number(b.qty)}`).join('\n'));
    };
  });
}
