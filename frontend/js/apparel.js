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
