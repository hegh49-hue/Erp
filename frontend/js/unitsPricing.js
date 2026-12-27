// Settings screens for the "common foundations" engines: units of measure, price lists
// (+ bulk update), and generic custom field definitions. Reuses cachedUnits/loadUnits() and
// cachedItems/loadItems()/itemOptionsHtml() from inventory.js (loaded before this file —
// see index.html's script order).

// ---------- Units of measure ----------
async function renderUnitsPanel() {
  document.getElementById('addUnitBtn').onclick = async () => {
    const code = document.getElementById('unCode').value.trim();
    const nameAr = document.getElementById('unName').value.trim();
    const decimalPlaces = parseInt(document.getElementById('unDecimals').value, 10) || 0;
    const msg = document.getElementById('unitsMsg');
    if (!code || !nameAr) { msg.className = 'msg err'; msg.textContent = 'رمز الوحدة واسمها مطلوبان'; msg.style.display = 'block'; return; }
    try {
      await Api.post('/units', { code, nameAr, decimalPlaces });
      document.getElementById('unCode').value = ''; document.getElementById('unName').value = ''; document.getElementById('unDecimals').value = '0';
      msg.style.display = 'none';
      renderUnitsTable();
    } catch (err) { msg.className = 'msg err'; msg.textContent = err.message; msg.style.display = 'block'; }
  };
  await renderUnitsTable();
}
async function renderUnitsTable() {
  const units = await Api.get('/units?bizType=custom');
  const body = document.getElementById('unitsBody');
  body.innerHTML = units.map((u) => `<tr><td class="mono">${escapeHtml(u.code)}</td><td>${escapeHtml(u.name_ar)}</td><td>${u.decimal_places}</td><td>${u.is_active ? 'نشطة' : 'موقوفة'}</td></tr>`).join('')
    || '<tr><td colspan="4" class="empty-note">لا توجد وحدات</td></tr>';
}

// ---------- Price lists ----------
let cachedPriceLists = [];
let currentPriceListId = null;
async function renderPriceListsPanel() {
  document.getElementById('plItemsPanel').style.display = 'none';
  document.getElementById('addPriceListBtn').onclick = async () => {
    const name = document.getElementById('plName').value.trim();
    const kind = document.getElementById('plKind').value;
    const msg = document.getElementById('priceListsMsg');
    if (!name) { msg.className = 'msg err'; msg.textContent = 'اسم القائمة مطلوب'; msg.style.display = 'block'; return; }
    try {
      await Api.post('/price-lists', { name, kind });
      document.getElementById('plName').value = '';
      msg.style.display = 'none';
      renderPriceListsTable();
    } catch (err) { msg.className = 'msg err'; msg.textContent = err.message; msg.style.display = 'block'; }
  };
  await renderPriceListsTable();
}
const PL_KIND_LABELS = { retail: 'تجزئة', wholesale: 'جملة', customer_specific: 'عقد عميل محدد', other: 'أخرى' };
async function renderPriceListsTable() {
  cachedPriceLists = await Api.get('/price-lists');
  const body = document.getElementById('priceListsBody');
  body.innerHTML = cachedPriceLists.map((pl) => `<tr>
      <td>${escapeHtml(pl.name)}</td><td>${PL_KIND_LABELS[pl.kind] || pl.kind}</td><td>${pl.is_default ? 'نعم' : ''}</td>
      <td><button class="btn btn-sm pl-manage-btn" data-id="${pl.id}" data-name="${escapeHtml(pl.name)}">إدارة الأسعار</button></td>
    </tr>`).join('') || '<tr><td colspan="4" class="empty-note">لا توجد قوائم أسعار</td></tr>';
  body.querySelectorAll('.pl-manage-btn').forEach((btn) => btn.onclick = () => openPriceListItems(btn.dataset.id, btn.dataset.name));
}
async function openPriceListItems(priceListId, name) {
  currentPriceListId = priceListId;
  document.getElementById('plItemsTitle').textContent = `أسعار صنف ضمن قائمة: ${name}`;
  document.getElementById('plItemsPanel').style.display = 'block';
  await Promise.all([loadItems(), loadUnits()]);
  document.getElementById('pliItem').innerHTML = itemOptionsHtml();
  document.getElementById('pliUnit').innerHTML = unitOptionsHtml();
  await renderPriceListItemsTable();
  document.getElementById('plItemsPanel').scrollIntoView({ behavior: 'smooth', block: 'start' });
}
async function renderPriceListItemsTable() {
  const rows = await Api.get(`/price-lists/${currentPriceListId}/items`);
  const body = document.getElementById('plItemsBody');
  body.innerHTML = rows.map((r) => `<tr>
      <td>${escapeHtml(r.item_name)}</td><td>${escapeHtml(r.unit_name || '—')}</td><td class="mono">${Number(r.min_qty)}</td><td class="mono">${money(r.price)}</td>
      <td><button class="btn btn-sm pli-delete-btn" data-id="${r.id}" style="color:#B3261E;">حذف</button></td>
    </tr>`).join('') || '<tr><td colspan="5" class="empty-note">لا توجد أسعار بعد لهذه القائمة</td></tr>';
  body.querySelectorAll('.pli-delete-btn').forEach((btn) => btn.onclick = async () => {
    await Api.del(`/price-lists/${currentPriceListId}/items/${btn.dataset.id}`);
    renderPriceListItemsTable();
  });
}
document.getElementById('addPriceListItemBtn').onclick = async () => {
  const itemId = document.getElementById('pliItem').value;
  const unitId = document.getElementById('pliUnit').value || null;
  const minQty = parseFloat(document.getElementById('pliMinQty').value) || 0;
  const price = parseFloat(document.getElementById('pliPrice').value);
  if (!itemId || Number.isNaN(price)) { alert('يرجى اختيار الصنف وإدخال السعر'); return; }
  try {
    await Api.put(`/price-lists/${currentPriceListId}/items/${itemId}`, { unitId, minQty, price });
    document.getElementById('pliPrice').value = '';
    renderPriceListItemsTable();
  } catch (err) { alert(err.message); }
};
// تحديث سريع جماعي للأسعار مع معاينة الهامش حياً — طلب D (خضار وفواكه)، لكن مفيد لأي قطاع.
// يستبدل الأسلوب القديم القائم على prompt() بجدول حقيقي؛ يعيد استخدام نفس نقطة النهاية
// POST /price-lists/bulk-update (وبالتالي نفس سجل تغيّر السعر وتحذير البيع تحت التكلفة
// الموجودين أصلاً في services/priceLists.js) دون أي منطق تسعير جديد.
function qpuItemCost(item) {
  const stock = item.stock || [];
  const totalQty = stock.reduce((s, b) => s + Number(b.qty), 0);
  if (totalQty <= 0) return 0;
  return stock.reduce((s, b) => s + Number(b.qty) * Number(b.avg_cost), 0) / totalQty;
}
function qpuComputeNewPrice(currentPrice) {
  const mode = document.getElementById('qpuMode').value;
  const value = parseFloat(document.getElementById('qpuValue').value) || 0;
  if (mode === 'set') return value;
  if (mode === 'increase_pct') return currentPrice * (1 + value / 100);
  return currentPrice + value;
}
function renderQpuTable() {
  const term = document.getElementById('qpuSearch').value.trim();
  const list = cachedItems.filter((i) => !term || i.name.includes(term));
  document.getElementById('qpuBody').innerHTML = list.map((i) => {
    const cost = qpuItemCost(i);
    const newPrice = qpuComputeNewPrice(Number(i.price));
    const margin = newPrice > 0 ? ((newPrice - cost) / newPrice) * 100 : 0;
    return `<tr><td><input type="checkbox" class="qpu-check" data-id="${i.id}"></td><td>${escapeHtml(i.name)}</td>
      <td class="mono">${money(cost)}</td><td class="mono">${money(i.price)}</td>
      <td class="mono">${money(newPrice)}</td><td class="mono" style="color:${margin < 0 ? '#B3261E' : 'inherit'};">${margin.toFixed(1)}%</td></tr>`;
  }).join('') || '<tr><td colspan="6" class="empty-note">لا أصناف مطابقة</td></tr>';
}
document.getElementById('bulkUpdatePricesBtn').onclick = () => {
  const panel = document.getElementById('qpuPanel');
  panel.style.display = panel.style.display === 'none' ? 'block' : 'none';
  if (panel.style.display === 'block') renderQpuTable();
};
document.getElementById('qpuSearch').addEventListener('input', renderQpuTable);
document.getElementById('qpuMode').addEventListener('change', renderQpuTable);
document.getElementById('qpuValue').addEventListener('input', renderQpuTable);
document.getElementById('qpuSelectAll').addEventListener('change', (e) => {
  document.querySelectorAll('.qpu-check').forEach((c) => { c.checked = e.target.checked; });
});
document.getElementById('qpuApplyBtn').onclick = async () => {
  const msg = document.getElementById('qpuMsg');
  const itemIds = Array.from(document.querySelectorAll('.qpu-check:checked')).map((c) => c.dataset.id);
  if (itemIds.length === 0) { msg.className = 'msg err'; msg.textContent = 'حدد صنفاً واحداً على الأقل'; msg.style.display = 'block'; return; }
  const mode = document.getElementById('qpuMode').value;
  const value = parseFloat(document.getElementById('qpuValue').value) || 0;
  try {
    const res = await Api.post('/price-lists/bulk-update', { priceListId: currentPriceListId, itemIds, mode, value });
    msg.className = 'msg ok'; msg.textContent = `✓ تم تحديث ${res.updated.length} صنفاً`; msg.style.display = 'block';
    await loadItems();
    renderQpuTable();
    renderPriceListItemsTable();
  } catch (err) { msg.className = 'msg err'; msg.textContent = err.message; msg.style.display = 'block'; }
};

// ---------- Custom field definitions ----------
async function renderCustomFieldsPanel() {
  document.getElementById('cfType').addEventListener('change', (e) => {
    document.getElementById('cfOptions').closest('.field').style.display = e.target.value === 'select' ? 'block' : 'none';
  });
  document.getElementById('addCustomFieldBtn').onclick = async () => {
    const entityType = document.getElementById('cfEntityType').value;
    const fieldKey = document.getElementById('cfKey').value.trim();
    const label = document.getElementById('cfLabel').value.trim();
    const fieldType = document.getElementById('cfType').value;
    const selectOptions = fieldType === 'select' ? document.getElementById('cfOptions').value.split(',').map((s) => s.trim()).filter(Boolean) : null;
    const applicableBizTypes = document.getElementById('cfBizType').value ? [document.getElementById('cfBizType').value] : null;
    const isRequired = document.getElementById('cfRequired').checked;
    const isSearchable = document.getElementById('cfSearchable').checked;
    const msg = document.getElementById('customFieldsMsg');
    if (!fieldKey || !label) { msg.className = 'msg err'; msg.textContent = 'مفتاح الحقل واسمه مطلوبان'; msg.style.display = 'block'; return; }
    try {
      await Api.post(`/custom-fields/${entityType}`, { fieldKey, label, fieldType, selectOptions, isRequired, isSearchable, applicableBizTypes });
      document.getElementById('cfKey').value = ''; document.getElementById('cfLabel').value = ''; document.getElementById('cfOptions').value = '';
      msg.style.display = 'none';
      renderCustomFieldsTable();
    } catch (err) { msg.className = 'msg err'; msg.textContent = err.message; msg.style.display = 'block'; }
  };
  await renderCustomFieldsTable();
}
const CF_ENTITY_LABELS = { item: 'صنف', customer: 'عميل', supplier: 'مورد', employee: 'موظف', hotel_guest: 'نزيل فندق', hotel_room: 'غرفة فندق', hotel_booking: 'حجز فندق' };
async function renderCustomFieldsTable() {
  const types = ['item', 'customer', 'supplier', 'hotel_guest', 'hotel_room', 'hotel_booking'];
  const all = (await Promise.all(types.map((t) => Api.get(`/custom-fields/${t}?bizType=custom`)))).flat();
  const body = document.getElementById('customFieldsBody');
  // applicable_biz_types يصل من الخادم مصفوفة جاهزة بالفعل (db/pool.js's tryParseJson يحلّل كل
  // عمود نصي يشبه JSON تلقائياً، تماماً كأعمدة jsonb في pg) — لا حاجة لـ JSON.parse هنا، وكان
  // استخدامه سابقاً يطرح استثناءً لكل حقل له applicable_biz_types (أي كل حقل خاص بقطاع معيّن).
  body.innerHTML = all.map((d) => `<tr>
      <td>${CF_ENTITY_LABELS[d.entity_type] || d.entity_type}</td><td>${escapeHtml(d.label)}</td><td>${d.field_type}</td>
      <td>${Array.isArray(d.applicable_biz_types) ? d.applicable_biz_types.join('، ') : 'الكل'}</td><td>${d.is_active ? 'نشط' : 'موقوف'}</td>
    </tr>`).join('') || '<tr><td colspan="5" class="empty-note">لا توجد حقول مخصصة بعد</td></tr>';
}
