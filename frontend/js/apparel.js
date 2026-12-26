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
let variantMatrixLastCells = [];
document.getElementById('variantMatrixPrintLabelsBtn').onclick = () => {
  if (variantMatrixLastCells.length === 0) { alert('لا متغيّرات لطباعة ملصقاتها'); return; }
  if (typeof printApparelLabels === 'function') printApparelLabels(variantMatrixLastCells);
};
async function renderVariantMatrixTable() {
  const wrap = document.getElementById('variantMatrixTableWrap');
  wrap.innerHTML = '<p class="empty-note">جارٍ التحميل...</p>';
  const warehouseId = document.getElementById('variantMatrixWarehouse').value;
  const matrix = await Api.get(`/inventory/items/${variantMatrixCurrentItem.id}/variant-matrix?warehouseId=${warehouseId}`);
  variantMatrixLastCells = matrix.cells;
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

// ---------- العروض والخصومات (طلب E، مرحلة 2) ----------
const PROMO_KIND_LABELS = { percent_off: 'نسبة خصم', amount_off: 'مبلغ خصم', buy_x_get_discount: 'اشترِ وخصم', fixed_price: 'سعر ثابت' };
const PROMO_SCOPE_LABELS = { item: 'صنف محدَّد', brand: 'علامة تجارية', season: 'موسم', department: 'قسم', all: 'كل الأصناف' };
async function renderPromotionsPanel() {
  const panel = document.getElementById('sp-promotions');
  panel.innerHTML = `
    <div class="panel-header"><h2>العروض والخصومات</h2></div>
    <div class="form-card">
      <h3 style="margin-top:0;">عرض جديد</h3>
      <div class="field-row">
        <div class="field"><label>الاسم</label><input id="promoName"></div>
        <div class="field"><label>النوع</label><select id="promoKind">
          <option value="percent_off">نسبة خصم</option><option value="amount_off">مبلغ خصم</option>
          <option value="fixed_price">سعر ثابت</option><option value="buy_x_get_discount">اشترِ كمية واحصل على خصم</option>
        </select></div>
        <div class="field"><label>النطاق</label><select id="promoScopeType">
          <option value="all">كل الأصناف</option><option value="item">صنف محدَّد</option>
          <option value="brand">علامة تجارية</option><option value="season">موسم</option><option value="department">قسم</option>
        </select></div>
      </div>
      <div class="field-row">
        <div class="field" id="promoItemWrap" style="display:none;"><label>الصنف</label><select id="promoItemId"></select></div>
        <div class="field" id="promoScopeValueWrap" style="display:none;"><label>القيمة</label><input id="promoScopeValue" placeholder="مثال: نايكي، شتوي، رجالي"></div>
        <div class="field" id="promoPercentWrap"><label>نسبة الخصم %</label><input type="number" step="0.5" id="promoDiscountPercent"></div>
        <div class="field" id="promoAmountWrap" style="display:none;"><label>مبلغ الخصم</label><input type="number" step="0.01" id="promoDiscountAmount"></div>
        <div class="field" id="promoFixedPriceWrap" style="display:none;"><label>السعر الثابت</label><input type="number" step="0.01" id="promoFixedPrice"></div>
        <div class="field" id="promoBuyQtyWrap" style="display:none;"><label>الكمية المطلوبة</label><input type="number" step="1" id="promoBuyQty"></div>
      </div>
      <div class="field-row">
        <div class="field"><label>تاريخ البدء (اختياري)</label><input type="date" id="promoStartsAt"></div>
        <div class="field"><label>تاريخ الانتهاء (اختياري)</label><input type="date" id="promoEndsAt"></div>
      </div>
      <button class="btn btn-blue" id="promoSaveBtn">حفظ</button>
      <div id="promoMsg" class="msg" style="display:none; margin-top:8px;"></div>
    </div>
    <table><thead><tr><th>الاسم</th><th>النوع</th><th>النطاق</th><th>الفترة</th><th>الحالة</th><th></th></tr></thead><tbody id="promoBody"></tbody></table>`;
  await loadItems();
  document.getElementById('promoItemId').innerHTML = itemOptionsHtml();
  document.getElementById('promoScopeType').onchange = (e) => {
    document.getElementById('promoItemWrap').style.display = e.target.value === 'item' ? 'block' : 'none';
    document.getElementById('promoScopeValueWrap').style.display = ['brand', 'season', 'department'].includes(e.target.value) ? 'block' : 'none';
  };
  document.getElementById('promoKind').onchange = (e) => {
    document.getElementById('promoPercentWrap').style.display = ['percent_off', 'buy_x_get_discount'].includes(e.target.value) ? 'block' : 'none';
    document.getElementById('promoAmountWrap').style.display = ['amount_off', 'buy_x_get_discount'].includes(e.target.value) ? 'block' : 'none';
    document.getElementById('promoFixedPriceWrap').style.display = e.target.value === 'fixed_price' ? 'block' : 'none';
    document.getElementById('promoBuyQtyWrap').style.display = e.target.value === 'buy_x_get_discount' ? 'block' : 'none';
  };
  document.getElementById('promoSaveBtn').onclick = async () => {
    const msg = document.getElementById('promoMsg');
    const body = {
      name: document.getElementById('promoName').value.trim(),
      kind: document.getElementById('promoKind').value,
      scopeType: document.getElementById('promoScopeType').value,
      itemId: document.getElementById('promoItemId').value || undefined,
      scopeValue: document.getElementById('promoScopeValue').value.trim() || undefined,
      discountPercent: document.getElementById('promoDiscountPercent').value || undefined,
      discountAmount: document.getElementById('promoDiscountAmount').value || undefined,
      fixedPrice: document.getElementById('promoFixedPrice').value || undefined,
      buyQty: document.getElementById('promoBuyQty').value || undefined,
      startsAt: document.getElementById('promoStartsAt').value || undefined,
      endsAt: document.getElementById('promoEndsAt').value || undefined,
    };
    try {
      await Api.post('/promotions', body);
      msg.style.display = 'none';
      document.getElementById('promoName').value = ''; document.getElementById('promoScopeValue').value = '';
      await loadAndRenderPromotions();
    } catch (err) { msg.className = 'msg err'; msg.textContent = err.message; msg.style.display = 'block'; }
  };
  await loadAndRenderPromotions();
}
async function loadAndRenderPromotions() {
  const promos = await Api.get('/promotions');
  document.getElementById('promoBody').innerHTML = promos.map((p) => `
    <tr><td>${escapeHtml(p.name)}</td><td>${PROMO_KIND_LABELS[p.kind] || p.kind}</td>
    <td>${PROMO_SCOPE_LABELS[p.scope_type] || p.scope_type}${p.scope_value ? ' — ' + escapeHtml(p.scope_value) : ''}</td>
    <td class="mono">${p.starts_at || '—'} / ${p.ends_at || '—'}</td>
    <td><span class="badge ${p.is_active ? '' : 'err'}">${p.is_active ? 'نشط' : 'متوقف'}</span></td>
    <td><button class="btn btn-sm" data-promo-toggle="${p.id}" data-active="${p.is_active ? 1 : 0}">${p.is_active ? 'إيقاف' : 'تفعيل'}</button>
      <button class="btn btn-sm" data-promo-delete="${p.id}" style="color:#B3261E;">حذف</button></td></tr>`).join('')
    || '<tr><td colspan="6" class="empty-note">لا توجد عروض بعد</td></tr>';
  document.querySelectorAll('[data-promo-toggle]').forEach((btn) => {
    btn.onclick = async () => { await Api.put(`/promotions/${btn.dataset.promoToggle}/toggle`, { isActive: btn.dataset.active !== '1' }); loadAndRenderPromotions(); };
  });
  document.querySelectorAll('[data-promo-delete]').forEach((btn) => {
    btn.onclick = async () => { if (confirm('حذف هذا العرض؟')) { await Api.del(`/promotions/${btn.dataset.promoDelete}`); loadAndRenderPromotions(); } };
  });
}

// ---------- عمولات البائعين (طلب E، مرحلة 2) ----------
async function renderCommissionRulesPanel() {
  const panel = document.getElementById('sp-commission-rules');
  panel.innerHTML = `
    <div class="panel-header"><h2>عمولات البائعين</h2></div>
    <div class="form-card">
      <h3 style="margin-top:0;">قاعدة عمولة جديدة</h3>
      <div class="field-row">
        <div class="field"><label>النطاق</label><select id="commScopeType"><option value="global">عامة (كل الأصناف)</option><option value="department">قسم محدَّد</option></select></div>
        <div class="field" id="commScopeValueWrap" style="display:none;"><label>اسم القسم</label><input id="commScopeValue" placeholder="مثال: رجالي، أحذية"></div>
        <div class="field"><label>نسبة % (من صافي البيع)</label><input type="number" step="0.5" id="commRatePercent"></div>
        <div class="field"><label>أو مبلغ ثابت لكل وحدة مباعة</label><input type="number" step="0.01" id="commFixedAmount"></div>
      </div>
      <button class="btn btn-blue" id="commSaveBtn">حفظ</button>
      <div id="commMsg" class="msg" style="display:none; margin-top:8px;"></div>
    </div>
    <table><thead><tr><th>النطاق</th><th>النسبة/المبلغ</th><th>الحالة</th><th></th></tr></thead><tbody id="commBody"></tbody></table>`;
  document.getElementById('commScopeType').onchange = (e) => {
    document.getElementById('commScopeValueWrap').style.display = e.target.value === 'department' ? 'block' : 'none';
  };
  document.getElementById('commSaveBtn').onclick = async () => {
    const msg = document.getElementById('commMsg');
    try {
      await Api.post('/commission-rules', {
        scopeType: document.getElementById('commScopeType').value,
        scopeValue: document.getElementById('commScopeValue').value.trim() || undefined,
        ratePercent: document.getElementById('commRatePercent').value || undefined,
        fixedAmount: document.getElementById('commFixedAmount').value || undefined,
      });
      msg.style.display = 'none';
      document.getElementById('commScopeValue').value = ''; document.getElementById('commRatePercent').value = ''; document.getElementById('commFixedAmount').value = '';
      await loadAndRenderCommissionRules();
    } catch (err) { msg.className = 'msg err'; msg.textContent = err.message; msg.style.display = 'block'; }
  };
  await loadAndRenderCommissionRules();
}
async function loadAndRenderCommissionRules() {
  const rules = await Api.get('/commission-rules');
  document.getElementById('commBody').innerHTML = rules.map((r) => `
    <tr><td>${r.scope_type === 'global' ? 'عامة' : 'قسم: ' + escapeHtml(r.scope_value || '')}</td>
    <td class="mono">${r.rate_percent != null ? Number(r.rate_percent) + '%' : money(r.fixed_amount)}</td>
    <td><span class="badge ${r.is_active ? '' : 'err'}">${r.is_active ? 'نشطة' : 'متوقفة'}</span></td>
    <td><button class="btn btn-sm" data-comm-toggle="${r.id}" data-active="${r.is_active ? 1 : 0}">${r.is_active ? 'إيقاف' : 'تفعيل'}</button>
      <button class="btn btn-sm" data-comm-delete="${r.id}" style="color:#B3261E;">حذف</button></td></tr>`).join('')
    || '<tr><td colspan="4" class="empty-note">لا توجد قواعد عمولة بعد</td></tr>';
  document.querySelectorAll('[data-comm-toggle]').forEach((btn) => {
    btn.onclick = async () => { await Api.put(`/commission-rules/${btn.dataset.commToggle}/toggle`, { isActive: btn.dataset.active !== '1' }); loadAndRenderCommissionRules(); };
  });
  document.querySelectorAll('[data-comm-delete]').forEach((btn) => {
    btn.onclick = async () => { if (confirm('حذف هذه القاعدة؟')) { await Api.del(`/commission-rules/${btn.dataset.commDelete}`); loadAndRenderCommissionRules(); } };
  });
}

// ---------- سياسات المبيعات: نافذة الإرجاع ومفتاح الولاء (طلب E، مرحلة 2) ----------
async function renderSalesPoliciesPanel() {
  const panel = document.getElementById('sp-sales-policies');
  const company = await Api.get('/settings/company');
  panel.innerHTML = `
    <div class="panel-header"><h2>سياسات المبيعات</h2></div>
    <div class="form-card">
      <div class="field"><label>نافذة الإرجاع (أيام) — اتركها فارغة لعدم وجود حدّ</label><input type="number" min="1" id="spoReturnWindow" value="${company.return_window_days ?? ''}"></div>
      <label style="display:flex; align-items:center; gap:8px; margin-top:10px;"><input type="checkbox" id="spoLoyaltyEnabled" ${company.loyalty_enabled !== false ? 'checked' : ''}> تفعيل نظام نقاط الولاء</label>
      <button class="btn btn-blue" id="spoSaveBtn" style="margin-top:12px;">حفظ</button>
      <div id="spoMsg" class="msg" style="display:none; margin-top:8px;"></div>
    </div>`;
  document.getElementById('spoSaveBtn').onclick = async () => {
    const msg = document.getElementById('spoMsg');
    try {
      await Api.put('/settings/sales-policies', {
        returnWindowDays: document.getElementById('spoReturnWindow').value || null,
        loyaltyEnabled: document.getElementById('spoLoyaltyEnabled').checked,
      });
      msg.className = 'msg ok'; msg.textContent = '✓ تم الحفظ'; msg.style.display = 'block';
    } catch (err) { msg.className = 'msg err'; msg.textContent = err.message; msg.style.display = 'block'; }
  };
}

// ---------- طباعة ملصقات الأصناف (طلب E، مرحلة 2) ----------
// إعادة استخدام كاملة لأنبوب طباعة الملصقات الذي بناه قطاع المنتجات الطازجة (produce.js's
// buildProduceLabelHtml/printProduceLabel) — نفس buildPrintDocument/window.electronPrint/
// طابعة الملصقات المُعدَّة من الإعدادات ونفس رمز QR (qrCodeDataUrl، pos.js). الفرق الوحيد هو
// محتوى الملصق نفسه: باركود+اسم+سعر فقط (الاسم يتضمّن اللون والمقاس أصلاً لأن اسم كل متغيّر
// هو "اسم الأب - اللون - المقاس")، بلا وزن/تاريخ صلاحية — فلا حاجة لأي محرك طباعة جديد.
function buildApparelLabelHtml(item) {
  const qr = qrCodeDataUrl(item.barcode || item.sku || item.id || item.itemId);
  return `
    <div style="text-align:center; padding:4px 0; border-bottom:1px dashed #000; margin-bottom:4px;">
      <div style="font-weight:700; font-size:12px;">${escapeHtml(item.name)}</div>
      <div style="font-size:14px; font-weight:700;">${money(item.price)}</div>
      ${qr ? `<img src="${qr}" style="width:26mm; height:26mm; margin-top:4px;">` : ''}
      ${item.barcode ? `<div class="mono" style="font-size:9px;">${escapeHtml(item.barcode)}</div>` : ''}
    </div>`;
}
async function printApparelLabels(items) {
  const list = Array.isArray(items) ? items : [items];
  const countStr = list.length === 1 ? prompt('عدد الملصقات المطلوب طباعتها لهذا الصنف:', '1') : null;
  const count = list.length === 1 ? Math.max(1, parseInt(countStr, 10) || 1) : 1;
  const body = list.flatMap((it) => Array(count).fill(buildApparelLabelHtml(it))).join('');
  const deviceName = companyCache?.printer_label_name;
  if (window.electronPrint && deviceName) {
    try {
      await window.electronPrint.printHtml({ html: buildPrintDocument(body), deviceName, copies: 1, paperWidthSetting: companyCache?.printer_paper_width_mm });
      return;
    } catch (err) { alert(`تعذّرت الطباعة الصامتة: ${err.message} — ستُفتح نافذة طباعة يدوية بدلاً منها`); }
  }
  openPrintWindow(body);
}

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
