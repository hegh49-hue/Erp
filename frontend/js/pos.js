let posCart = [];
let posInited = false;
let posBomOutputItemIds = new Set();

async function initPosSell() {
  const [, , , boms] = await Promise.all([loadWarehouses(), loadItems(), loadChannelsCache(), Api.get('/inventory/boms')]);
  posBomOutputItemIds = new Set(boms.map((b) => b.output_item_id));
  await populateCashierSelect();
  populatePosWarehouseSelect();
  await loadPosHotelRooms();
  populatePosPayMethod();
  populatePosSalespersonSelect();
  await populatePosFuelNozzleCache();
  renderPosCategories();
  renderPosQuickSellRow();
  renderPosItemsGrid();
  renderPosCart();
}

// البائع المرتبط بالفاتورة لحساب العمولة (طلب E، مرحلة 2) — اختياري بالكامل؛ تركه فارغاً لا
// يغيّر شيئاً (commission_amount يبقى صفراً كما كان قبل هذه المرحلة). الموظفون subledger_
// entities تحت حساب 1500 الموجود أصلاً — إعادة استخدام GET /employees بلا أي نداء جديد.
let posSalonStaffCache = [];
async function populatePosSalespersonSelect() {
  const field = document.getElementById('posSalespersonField');
  const sel = document.getElementById('posSalespersonSelect');
  try {
    const employees = await Api.get('/employees/salespersons');
    posSalonStaffCache = employees;
    if (!employees.length) { field.style.display = 'none'; } else {
      sel.innerHTML = '<option value="">بلا بائع</option>' + employees.map((e) => `<option value="${e.id}">${escapeHtml(e.name)}</option>`).join('');
      field.style.display = 'block';
    }
  } catch { field.style.display = 'none'; }
  // إكرامية/موظفة منفّذة لكل سطر (طلب I، الصالون) — فقط لهذا النشاط، ونفس قائمة الموظفين
  // بلا نداء ثانٍ. تختفي كلياً لغير الصالون فلا يتغيّر شيء لبقية الأنشطة.
  const isSalon = companyCache?.business_type === 'beauty_salon';
  const tipField = document.getElementById('posTipField');
  tipField.style.display = isSalon && posSalonStaffCache.length ? 'block' : 'none';
  document.getElementById('posTipStaffSelect').innerHTML = '<option value="">اختر الموظفة المستفيدة</option>'
    + posSalonStaffCache.map((e) => `<option value="${e.id}">${escapeHtml(e.name)}</option>`).join('');
}
function posStaffOptionsHtml(selectedId) {
  return '<option value="">—</option>' + posSalonStaffCache.map((e) => `<option value="${e.id}" ${e.id === selectedId ? 'selected' : ''}>${escapeHtml(e.name)}</option>`).join('');
}
function posNozzleOptionsHtml(selectedId) {
  return '<option value="">اختر الطرمبة...</option>' + posFuelOpenReadingsCache.map((r) => `<option value="${r.nozzle_id}" ${r.nozzle_id === selectedId ? 'selected' : ''}>${escapeHtml(r.pump_code)} / ${escapeHtml(r.nozzle_code)}</option>`).join('');
}

async function populateCashierSelect() {
  const sel = document.getElementById('posCashierSelect');
  const cur = sel.value;
  const cashiers = await Api.get('/pos/cashiers');
  sel.innerHTML = cashiers.map((c) => `<option value="${c.id}" ${c.id === cur ? 'selected' : ''}>${escapeHtml(c.name)}</option>`).join('') + '<option value="__new__">+ إضافة كاشير جديد…</option>';
}
document.getElementById('posCashierSelect').addEventListener('change', async (e) => {
  if (e.target.value === '__new__') {
    const name = prompt('اسم الكاشير الجديد:');
    if (name && name.trim()) {
      const cashier = await Api.post('/pos/cashiers', { name: name.trim() });
      await populateCashierSelect();
      document.getElementById('posCashierSelect').value = cashier.id;
    } else {
      populateCashierSelect();
    }
  }
  await populatePosFuelNozzleCache();
  renderPosCart();
});
// الطرمبات ذات قراءة عدّاد مفتوحة حالياً على شفت هذا الكاشير (طلب J، محطة الوقود) — فقط لهذا
// النشاط. فارغة دوماً لغير محطات الوقود، فلا يظهر أي اختيار طرمبة في السلة إطلاقاً لهم.
let posFuelOpenReadingsCache = [];
async function populatePosFuelNozzleCache() {
  posFuelOpenReadingsCache = [];
  if (companyCache?.business_type !== 'fuel_station') return;
  const cashierId = document.getElementById('posCashierSelect').value;
  if (!cashierId || cashierId === '__new__') return;
  try {
    const shift = await Api.get(`/pos/shifts/open/${cashierId}`);
    if (!shift) return;
    posFuelOpenReadingsCache = await Api.get(`/fuel/nozzles/open-readings?cashierShiftId=${shift.id}`);
  } catch { /* لا شفت مفتوح — لا طرمبات متاحة، ليس خطأً يستحق إزعاج الكاشير */ }
}
function populatePosWarehouseSelect() {
  const sel = document.getElementById('posWarehouseSelect');
  const cur = sel.value;
  sel.innerHTML = warehouseOptionsHtml(cur);
}
// "تحميل على الغرفة" — نشاط الفندق فقط؛ الغرف المسجَّلة الدخول الآن.
let posHotelRooms = [];
async function loadPosHotelRooms() {
  posHotelRooms = [];
  if (!hotelEnabled()) return;
  try { posHotelRooms = (await Api.get('/hotel/rooms')).filter((r) => r.stay_id); } catch { /* البيع العادي لا يتأثر */ }
}
function populatePosPayMethod() {
  const sel = document.getElementById('posPayMethod');
  const cur = sel.value;
  let html = '<option value="نقدي">نقدي</option><option value="شبكة">شبكة</option><option value="تحويل">تحويل</option>';
  html += '<option value="credit_customer">آجل — عميل</option>';
  if (cachedChannels.length > 0) {
    html += '<optgroup label="آجل — قنوات خارجية">' + cachedChannels.map((c) => `<option value="channel:${c.id}">${escapeHtml(c.name)} (${escapeHtml(c.extra?.type || '')})</option>`).join('') + '</optgroup>';
  }
  if (posHotelRooms.length > 0) {
    html += '<optgroup label="تحميل على الغرفة">' + posHotelRooms.map((r) => `<option value="room:${r.stay_id}">غرفة ${escapeHtml(r.room_no)} — ${escapeHtml(r.guest_name)}</option>`).join('') + '</optgroup>';
  }
  sel.innerHTML = html;
  if (cur && [...sel.options].some((o) => o.value === cur)) sel.value = cur;
}

let posActiveCat = 'الكل';
let posItemSearchTerm = '';
function renderPosCategories() {
  const sellable = cachedItems.filter((i) => i.is_sellable);
  const cats = ['الكل', ...new Set(sellable.map((i) => i.category || 'عام'))];
  const wrap = document.getElementById('posCatTabs');
  wrap.innerHTML = '';
  if (!cats.includes(posActiveCat)) posActiveCat = 'الكل';
  cats.forEach((c) => {
    const b = document.createElement('button');
    b.className = 'subtab-btn' + (c === posActiveCat ? ' active' : '');
    b.textContent = c;
    b.onclick = () => { posActiveCat = c; renderPosCategories(); renderPosItemsGrid(); };
    wrap.appendChild(b);
  });
}
document.getElementById('posItemSearch').addEventListener('input', (e) => {
  posItemSearchTerm = e.target.value.trim();
  renderPosItemsGrid();
});
// وزن/خضار وفواكه (طلب D): أي صنف وحدة بيعه كجم/جم يُعتبر "يُباع بالوزن" — لا حاجة لعلم صريح
// جديد، فوحدات القياس المولَّدة أصلاً (common-foundations) تكفي لتمييزه.
function posItemIsWeightBased(item) {
  const code = item.sell_unit_code || item.stock_unit_code;
  return code === 'kg' || code === 'g';
}
// أزرار الإدخال السريع (طلب I، الصالون — وتعمّم لأي قطاع): تعتمد على العلم العام
// show_in_quick_sell المخزَّن أصلاً على الصنف منذ طلب D (نموذج الصنف)، ولم يكن يُستهلَك
// فعلياً في شاشة الكاشير — هذا يسدّ تلك الفجوة بلا أي عمود/حقل جديد.
function renderPosQuickSellRow() {
  const row = document.getElementById('posQuickSellRow');
  const quick = cachedItems.filter((i) => i.is_sellable && i.show_in_quick_sell);
  if (!quick.length) { row.innerHTML = ''; row.style.display = 'none'; return; }
  row.style.display = 'flex';
  row.innerHTML = '<div style="width:100%; font-size:12px; color:#888;">⚡ إدخال سريع</div>' + quick.map((item) => `
    <button type="button" class="btn btn-outline pos-quick-btn" data-item="${item.id}" style="padding:10px 14px;">
      ${escapeHtml(item.name)}<br><span class="mono" style="font-size:12px;">${money(item.price)}</span>
    </button>`).join('');
  row.querySelectorAll('.pos-quick-btn').forEach((btn) => {
    btn.onclick = () => {
      const item = cachedItems.find((i) => i.id === btn.dataset.item);
      if (!item) return;
      posHandleItemClick(item);
    };
  });
}
function posHandleItemClick(item) {
  const isBomItem = posBomOutputItemIds.has(item.id);
  if (!isBomItem && item.is_stock_tracked && item.totalQty <= 0) { alert('الكمية غير متوفرة بالمخزون'); return; }
  if (posItemIsWeightBased(item)) openPosWeightModal(item); else addToPosCart(item, 1);
}
function renderPosItemsGrid() {
  const grid = document.getElementById('posItemsGrid');
  grid.innerHTML = '';
  let list = cachedItems.filter((i) => i.is_sellable && (posActiveCat === 'الكل' || (i.category || 'عام') === posActiveCat));
  if (posItemSearchTerm) list = list.filter((i) => i.name.includes(posItemSearchTerm));
  if (list.length === 0) { grid.innerHTML = '<div class="empty-note" style="grid-column:1/-1;">لا توجد أصناف مطابقة</div>'; return; }
  list.forEach((item) => {
    const isBomItem = posBomOutputItemIds.has(item.id);
    const card = document.createElement('div');
    card.className = 'pos-item-card';
    const availLine = isBomItem ? '<div class="pc">وصفة تصنيع</div>' : (item.is_stock_tracked ? `<div class="pc">متوفر ${item.totalQty}</div>` : '<div class="pc">خدمي</div>');
    const imgHtml = item.image ? `<img src="${item.image}" style="width:100%; height:64px; object-fit:cover; border-radius:6px; margin-bottom:4px;">` : '';
    card.innerHTML = `${imgHtml}<div class="pn">${escapeHtml(item.name)}</div>${availLine}<div class="pp">${money(item.price)}</div>`;
    card.onclick = () => posHandleItemClick(item);
    grid.appendChild(card);
  });
}
function addToPosCart(item, qty) {
  const isBomItem = posBomOutputItemIds.has(item.id);
  const line = posCart.find((c) => c.id === item.id);
  const inCartQty = line ? line.qty : 0;
  const addQty = Number(qty) || 1;
  if (!isBomItem && item.is_stock_tracked && inCartQty + addQty > item.totalQty) { alert('الكمية المتاحة في المخزون غير كافية'); return; }
  if (line) line.qty += addQty; else posCart.push({
    id: item.id, name: item.name, price: Number(item.price), taxable: item.taxable, qty: addQty,
    tracked: item.is_stock_tracked && !isBomItem, isBom: isBomItem, avail: item.totalQty,
    unitId: item.sell_unit_id || null, unitLabel: item.sell_unit_name || item.unit,
    usesBatches: !!item.uses_batches, batchId: null, staffEntityId: null, nozzleId: null,
  });
  renderPosCart();
}

/** وزن يدوي أو عبر ميزان إلكتروني (اختياري تماماً) + خصم وزن العبوة الافتراضي للصنف — طلب D.
 * الزر "قراءة من الميزان" لا يظهر إطلاقاً إن لم يُفعَّل ميزان في الإعدادات (window.electronScale
 * غير موجود، أو الإعداد معطَّل) — الكاشير يعمل بشكل طبيعي تماماً بإدخال الوزن يدوياً دوماً. */
let posWeightCurrentItem = null;
function openPosWeightModal(item) {
  posWeightCurrentItem = item;
  document.getElementById('posWeightItemName').textContent = `${item.name} — الوزن بـ${item.sell_unit_name || item.unit}`;
  document.getElementById('posWeightGross').value = '';
  document.getElementById('posWeightTare').value = Number(item.default_tare_weight) || 0;
  document.getElementById('posWeightNet').value = '';
  document.getElementById('posWeightScaleMsg').style.display = 'none';
  const scaleBtn = document.getElementById('posWeightReadScaleBtn');
  scaleBtn.style.display = (window.electronScale && companyCache?.scale_port) ? 'inline-block' : 'none';
  document.getElementById('posWeightOverlay').style.display = 'flex';
  document.getElementById('posWeightGross').focus();
}
function posRecomputeWeightNet() {
  const gross = parseFloat(document.getElementById('posWeightGross').value) || 0;
  const tare = parseFloat(document.getElementById('posWeightTare').value) || 0;
  document.getElementById('posWeightNet').value = Math.max(0, gross - tare).toFixed(3);
}
document.getElementById('posWeightGross').addEventListener('input', posRecomputeWeightNet);
document.getElementById('posWeightTare').addEventListener('input', posRecomputeWeightNet);
document.getElementById('posWeightCloseBtn').onclick = () => { document.getElementById('posWeightOverlay').style.display = 'none'; posWeightCurrentItem = null; };
document.getElementById('posWeightReadScaleBtn').onclick = async () => {
  const msg = document.getElementById('posWeightScaleMsg');
  msg.className = 'msg'; msg.textContent = 'جارٍ القراءة من الميزان...'; msg.style.display = 'block';
  try {
    const result = await window.electronScale.readWeight({ port: companyCache?.scale_port, baudRate: companyCache?.scale_baud_rate, format: companyCache?.scale_reading_format });
    if (result.ok) {
      document.getElementById('posWeightGross').value = result.weight;
      posRecomputeWeightNet();
      msg.style.display = 'none';
    } else {
      msg.className = 'msg err'; msg.textContent = `تعذّرت القراءة من الميزان (${result.error}) — يرجى إدخال الوزن يدوياً`; msg.style.display = 'block';
    }
  } catch (err) { msg.className = 'msg err'; msg.textContent = 'تعذّرت القراءة من الميزان — يرجى إدخال الوزن يدوياً'; msg.style.display = 'block'; }
};
document.getElementById('posWeightConfirmBtn').onclick = () => {
  const net = parseFloat(document.getElementById('posWeightNet').value);
  if (!(net > 0)) { alert('الوزن الصافي يجب أن يكون أكبر من صفر'); return; }
  if (posWeightCurrentItem) addToPosCart(posWeightCurrentItem, net);
  document.getElementById('posWeightOverlay').style.display = 'none';
  posWeightCurrentItem = null;
};

/** فك ترميز باركود الوزن/السعر (اصطلاح EAN-13 شائع قابل للتهيئة من الإعدادات) — بالكامل من
 * جهة العميل مقابل cachedItems المُحمَّلة أصلاً، بلا أي نداء خادم إضافي. غير مفعَّل افتراضياً
 * (weight_barcode_enabled=false) فلا يؤثر إطلاقاً على أي باركود اعتيادي ما لم يُفعَّل. */
function posDecodeWeightBarcode(code) {
  if (!companyCache?.weight_barcode_enabled) return null;
  const prefix = companyCache.weight_barcode_prefix || '20';
  if (!code.startsWith(prefix) || code.length !== 13) return null;
  const codeDigits = Number(companyCache.weight_barcode_code_digits) || 5;
  const valueDigits = Number(companyCache.weight_barcode_value_digits) || 5;
  const itemCode = code.slice(prefix.length, prefix.length + codeDigits);
  const valueRaw = Number(code.slice(prefix.length + codeDigits, prefix.length + codeDigits + valueDigits));
  const item = cachedItems.find((i) => i.sku === itemCode);
  if (!item) return null;
  if (companyCache.weight_barcode_value_type === 'price_cents') {
    const price = valueRaw / 100;
    const qty = Number(item.price) > 0 ? price / Number(item.price) : 0;
    return { item, qty };
  }
  return { item, qty: valueRaw / 1000 }; // weight_grams -> kg
}
document.getElementById('posBarcodeInput').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter') return;
  const code = e.target.value.trim();
  e.target.value = '';
  if (!code) return;
  const decoded = posDecodeWeightBarcode(code);
  if (decoded && decoded.qty > 0) { addToPosCart(decoded.item, decoded.qty); return; }
  const item = cachedItems.find((i) => i.barcode === code);
  if (item) { addToPosCart(item, 1); return; }
  alert('لم يُعثر على صنف بهذا الباركود');
});
function changePosCartQty(id, delta) {
  const line = posCart.find((c) => c.id === id);
  if (!line) return;
  if (delta > 0 && line.tracked && line.qty + delta > line.avail) { alert('الكمية المتاحة بالمخزون غير كافية'); return; }
  line.qty = Math.round((line.qty + delta) * 1000) / 1000;
  if (line.qty <= 0) posCart = posCart.filter((c) => c.id !== id);
  renderPosCart();
}
function setPosCartQty(id, qty) {
  const line = posCart.find((c) => c.id === id);
  if (!line) return;
  const n = Number(qty);
  if (!(n > 0)) { posCart = posCart.filter((c) => c.id !== id); renderPosCart(); return; }
  if (line.tracked && n > line.avail) { alert('الكمية المتاحة بالمخزون غير كافية'); renderPosCart(); return; }
  line.qty = n;
  renderPosCart();
}
document.getElementById('posClearCartBtn').onclick = () => { posCart = []; renderPosCart(); };
document.getElementById('posManualDiscountPercent').addEventListener('input', renderPosCart);

/** Roll/batch picker for a cart line — shows the cashier every available roll (batch_no) and
 * its remaining length/lot number, exactly as the mandate asked ("show the cashier available
 * rolls+lengths at POS"). Left on "تلقائي" (no explicit batchId) falls back to the existing
 * FEFO auto-pick in services/posCheckout.js — unchanged behavior for a cashier who doesn't
 * care which specific roll a sale comes from. */
async function populatePosCartBatchSelect(cartLine, selectEl) {
  const warehouseId = document.getElementById('posWarehouseSelect').value;
  if (!warehouseId) { selectEl.innerHTML = '<option value="">يرجى اختيار المستودع أولاً</option>'; return; }
  const batches = await Api.get(`/units/batches/${cartLine.id}/${warehouseId}`);
  selectEl.innerHTML = '<option value="">تلقائي (الأقرب انتهاءً/الأقدم استلاماً)</option>'
    + batches.map((b) => `<option value="${b.id}" ${b.id === cartLine.batchId ? 'selected' : ''}>${escapeHtml(b.batch_no)}${b.lot_number ? ' — دفعة صبغ ' + escapeHtml(b.lot_number) : ''} (متبقي ${Number(b.remaining_qty)})</option>`).join('');
  selectEl.onchange = (e) => { cartLine.batchId = e.target.value || null; };
}

/** "بيع الرول كامل" — sets the line's qty to exactly the selected roll's remaining length (a
 * fabric-specific convenience; harmless no-op for any other batch-tracked item). */
async function sellWholePosCartRoll(cartItemId) {
  const line = posCart.find((c) => c.id === cartItemId);
  if (!line || !line.batchId) { alert('يرجى اختيار رول/دفعة محددة أولاً'); return; }
  const warehouseId = document.getElementById('posWarehouseSelect').value;
  const batches = await Api.get(`/units/batches/${cartItemId}/${warehouseId}`);
  const batch = batches.find((b) => b.id === line.batchId);
  if (!batch) return;
  setPosCartQty(cartItemId, Number(batch.remaining_qty));
}
function renderPosCart() {
  const list = document.getElementById('posCartList');
  if (posCart.length === 0) { list.innerHTML = '<div class="empty-note">أضف أصنافاً من القائمة</div>'; }
  else {
    list.innerHTML = '';
    posCart.forEach((c) => {
      const row = document.createElement('div');
      row.className = 'cart-row';
      const isSalon = companyCache?.business_type === 'beauty_salon';
      const isFuelStation = companyCache?.business_type === 'fuel_station';
      row.innerHTML = `<div style="flex:1;"><div class="cn">${escapeHtml(c.name)}</div><div class="mono" style="font-size:11px; color:var(--muted);">${money(c.price)}${c.unitLabel ? ' / ' + escapeHtml(c.unitLabel) : ''}</div>
          ${c.usesBatches ? `<div class="pos-batch-picker" data-item="${c.id}" style="margin-top:4px;"><select class="pos-batch-select" style="width:100%; font-size:11px;"><option value="">...جارِ تحميل الرولات/الدفعات</option></select></div>` : ''}
          ${isSalon && posSalonStaffCache.length ? `<select class="pos-staff-select" style="width:100%; font-size:11px; margin-top:4px;">${posStaffOptionsHtml(c.staffEntityId)}</select>` : ''}
          ${isFuelStation && posFuelOpenReadingsCache.length ? `<select class="pos-nozzle-select" style="width:100%; font-size:11px; margin-top:4px;">${posNozzleOptionsHtml(c.nozzleId)}</select>` : ''}</div>
        <div class="qty-ctrl">
          <input type="number" min="0" step="0.001" value="${c.qty}" class="cart-qty-input" style="width:64px; text-align:center;">
          <button data-d="0.5">+0.5</button><button data-d="1">+1</button><button data-d="2">+2</button><button data-d="-1">−</button>
          ${c.usesBatches ? `<button class="pos-sell-whole-roll-btn" title="بيع الرول/الدفعة المختارة بالكامل">الرول كامل</button>` : ''}
        </div>`;
      row.querySelectorAll('.qty-ctrl > button[data-d]').forEach((b) => b.onclick = () => changePosCartQty(c.id, parseFloat(b.dataset.d)));
      row.querySelector('.cart-qty-input').addEventListener('change', (e) => setPosCartQty(c.id, e.target.value));
      if (c.usesBatches) {
        row.querySelector('.pos-sell-whole-roll-btn').onclick = () => sellWholePosCartRoll(c.id);
        populatePosCartBatchSelect(c, row.querySelector('.pos-batch-select'));
      }
      const staffSelect = row.querySelector('.pos-staff-select');
      if (staffSelect) staffSelect.onchange = (e) => { c.staffEntityId = e.target.value || null; };
      const nozzleSelect = row.querySelector('.pos-nozzle-select');
      if (nozzleSelect) nozzleSelect.onchange = (e) => { c.nozzleId = e.target.value || null; };
      list.appendChild(row);
    });
  }
  // خصم كاشير يدوي (طلب E، مرحلة 2) — معاينة فقط هنا؛ التحقق من الصلاحية والحدّ الفعلي يتمّان
  // في performCheckout على الخادم، فمجرّد إظهار المعاينة هنا لا يمنح أي صلاحية.
  const manualDiscountPercent = parseFloat(document.getElementById('posManualDiscountPercent')?.value) || 0;
  let sub = 0, vat = 0;
  posCart.forEach((c) => {
    const effectivePrice = manualDiscountPercent > 0 ? c.price * (1 - manualDiscountPercent / 100) : c.price;
    const lineTotal = effectivePrice * c.qty;
    if (c.taxable) { const lineVat = lineTotal - (lineTotal / 1.15); sub += lineTotal - lineVat; vat += lineVat; }
    else sub += lineTotal;
  });
  document.getElementById('posSub').textContent = sub.toFixed(2);
  document.getElementById('posVat').textContent = vat.toFixed(2);
  document.getElementById('posTotal').textContent = (sub + vat).toFixed(2);
  document.getElementById('posCheckoutBtn').disabled = posCart.length === 0;

  const requiresWarehouse = posCart.some((c) => c.tracked || c.isBom);
  document.getElementById('posWarehouseField').style.display = requiresWarehouse ? 'block' : 'none';
}

document.getElementById('posCheckoutBtn').onclick = async () => {
  const cashierId = document.getElementById('posCashierSelect').value;
  const warehouseId = document.getElementById('posWarehouseSelect').value;
  const requiresWarehouse = posCart.some((c) => c.tracked || c.isBom);
  if (!cashierId || cashierId === '__new__') { alert('يرجى اختيار الكاشير أولاً'); return; }
  if (requiresWarehouse && !warehouseId) { alert('يرجى اختيار المستودع أولاً — السلة تحتوي أصنافاً سلعية'); return; }
  const payMethodRaw = document.getElementById('posPayMethod').value;
  const payMethodLabel = document.querySelector('#posPayMethod option:checked').textContent;
  const payMethod = payMethodRaw.startsWith('channel:') ? 'channel' : payMethodRaw.startsWith('room:') ? 'room_charge' : payMethodRaw;
  const payEntityId = payMethodRaw.startsWith('channel:') ? payMethodRaw.replace('channel:', '') : null;
  if (payMethod === 'credit_customer' && !posSelectedCustomer) { alert('يرجى اختيار العميل للبيع الآجل'); return; }
  const redeemInput = document.getElementById('posLoyaltyRedeem');
  const fullTaxCheckbox = document.getElementById('posFullTaxInvoice');
  const body = {
    cashierId, warehouseId, payMethod, payEntityId, payMethodLabel,
    hotelStayId: payMethod === 'room_charge' ? payMethodRaw.replace('room:', '') : undefined,
    orderType: document.getElementById('posOrderType').value,
    orderSource: document.getElementById('posOrderSource').value,
    items: posCart.map((c) => ({ itemId: c.id, qty: c.qty, unitId: c.unitId || undefined, batchId: c.batchId || undefined, manualDiscountPercent: parseFloat(document.getElementById('posManualDiscountPercent')?.value) || 0, staffEntityId: c.staffEntityId || undefined, nozzleId: c.nozzleId || undefined })),
    customerId: posSelectedCustomer?.id || null,
    loyaltyPointsToRedeem: redeemInput ? parseInt(redeemInput.value, 10) || 0 : 0,
    customerName: document.getElementById('posOrderCustomerName').value.trim(),
    customerPhone: document.getElementById('posOrderCustomerPhone').value.trim(),
    customerArea: document.getElementById('posOrderCustomerArea').value.trim(),
    orderNote: document.getElementById('posOrderNote').value.trim(),
    isFullTaxInvoice: fullTaxCheckbox ? fullTaxCheckbox.checked : false,
    salespersonId: document.getElementById('posSalespersonSelect')?.value || null,
    tipAmount: parseFloat(document.getElementById('posTipAmount')?.value) || 0,
    tipStaffEntityId: document.getElementById('posTipStaffSelect')?.value || undefined,
  };
  // Silent printing (electron/main.js's print:html) has no popup to block, so a window only
  // needs pre-opening here as a fallback for whichever copy *won't* go through it — otherwise
  // browsers treat a window.open() made after the checkout request's await as an unsolicited
  // popup and block it. Decided up front, before that await, since companyCache/electronPrint
  // can't change mid-flow in practice.
  const useSilentCustomer = !!(window.electronPrint && companyCache?.printer_customer_name);
  const useSilentKitchen = !!(window.electronPrint && companyCache?.printer_kitchen_name);
  try {
    const receiptWin = useSilentCustomer ? null : window.open('', '_blank', 'width=380,height=640');
    const kitchenWin = useSilentKitchen ? null : window.open('', '_blank', 'width=380,height=640');
    let invoice;
    try {
      invoice = await Api.post('/pos/checkout', body);
    } catch (err) {
      if (receiptWin) receiptWin.close();
      if (kitchenWin) kitchenWin.close();
      throw err;
    }
    posCart = [];
    renderPosCart();
    const tipAmountInput = document.getElementById('posTipAmount');
    if (tipAmountInput) tipAmountInput.value = '0';
    const tipStaffSelect = document.getElementById('posTipStaffSelect');
    if (tipStaffSelect) tipStaffSelect.value = '';
    await loadItems();
    renderPosItemsGrid();
    posSelectedCustomer = null;
    document.getElementById('posCustomerSelected').style.display = 'none';
    document.getElementById('posCustomerSelected').innerHTML = '';
    document.getElementById('posOrderCustomerName').value = '';
    document.getElementById('posOrderCustomerPhone').value = '';
    document.getElementById('posOrderCustomerArea').value = '';
    document.getElementById('posOrderNote').value = '';
    document.getElementById('posManualDiscountPercent').value = '0';
    invoice.cashier_name = document.querySelector('#posCashierSelect option:checked').textContent;
    showPosReceipt(invoice);
    await printInvoiceAuto(invoice, receiptWin, kitchenWin);
    // Non-blocking — the sale already went through; this is a heads-up for the admin/cashier
    // to review, not a reason to undo anything (see services/priceLists.js checkBelowCost()).
    if (invoice.belowCostWarnings?.length) {
      alert('تنبيه: بعض الأصناف بيعت بسعر أقل من التكلفة:\n' + invoice.belowCostWarnings.map((w) => `${w.name}: السعر ${w.unitPrice.toFixed(2)} / التكلفة ${w.unitCost.toFixed(2)}`).join('\n'));
    }
    // Non-blocking, same pattern as belowCostWarnings above — selling from two rolls of
    // different dye lots for the same item in one sale is usually a mistake worth flagging,
    // never a reason to undo the sale (fabric/tailoring — see services/posCheckout.js).
    if (invoice.dyeLotWarnings?.length) {
      alert('تنبيه: تم البيع من أكثر من دفعة/رول بأرقام دفعة صبغ مختلفة لنفس الصنف:\n' + invoice.dyeLotWarnings.map((w) => `${w.name}: ${w.lots.join(' / ')}`).join('\n'));
    }
    // تنبيه عدم تطابق سعر اللتر المباع مع سعر القراءة المفتوحة على الطرمبة (محطة وقود) — غير
    // معطِّل للبيع، فقط تنبيه للمراجعة (نفس نمط belowCostWarnings أعلاه).
    if (invoice.priceMismatchWarnings?.length) {
      alert('تنبيه: سعر البيع يختلف عن السعر المعتمد على قراءة الطرمبة:\n' + invoice.priceMismatchWarnings.map((w) => `${w.name}: السعر المباع ${w.soldAt.toFixed(2)} / سعر القراءة المعتمد ${w.approvedAt.toFixed(2)}`).join('\n'));
    }
    // استخدام قسيمة/رصيد عميل على هذه الفاتورة (طلب E، مرحلة 2) — فقط للبيع الآجل (نفس قيد
    // تسوية الدفعة المقدمة لأمر بيع، انظر services/deposits.js's redeemVoucher لشرح السبب)؛
    // خطوة ثانية اختيارية بعد إصدار الفاتورة، لا تغيّر شيئاً إن تُرك كود القسيمة فارغاً.
    if (body.payMethod === 'credit_customer' && body.customerId) {
      const code = prompt('كود قسيمة لاستخدامها على هذه الفاتورة (اتركه فارغاً إن لا يوجد):', '');
      if (code && code.trim()) {
        try {
          const redeemRes = await Api.post('/deposits/vouchers/redeem', { code: code.trim(), customerEntityId: body.customerId, invoiceId: invoice.id, invoiceTotal: invoice.total });
          alert(`✓ تم استخدام ${redeemRes.settledTotal.toFixed(2)} ر.س من القسيمة — المتبقي على الفاتورة بعد ذلك: ${(invoice.total - redeemRes.settledTotal).toFixed(2)} ر.س`);
        } catch (err) { alert('تعذّر استخدام القسيمة: ' + err.message); }
      }
    }
    // استهلاك من باقة مسبقة الدفع (طلب I، الصالون) — نفس نمط القسيمة أعلاه تماماً: خطوة ثانية
    // اختيارية بعد إصدار الفاتورة، آجل فقط لنفس السبب (settleDepositCore ينتهي بتسوية ضد 1100).
    if (body.payMethod === 'credit_customer' && body.customerId) {
      try {
        const openPackages = await Api.get(`/deposits/package/for-customer/${body.customerId}`);
        if (openPackages.length) {
          const options = openPackages.map((p, i) => `${i + 1}) ${p.total_sessions != null ? `${p.total_sessions - p.consumed_sessions} جلسة متبقّية` : 'باقة'} — ${p.id.slice(0, 8)}`).join('\n');
          const pick = prompt(`استهلاك باقة على هذه الفاتورة؟ اكتب رقم الباقة أو اتركه فارغاً:\n${options}`, '');
          const idx = parseInt(pick, 10) - 1;
          if (pick && openPackages[idx]) {
            const sessions = parseFloat(prompt('عدد الجلسات المُستهلَكة لهذه الزيارة:', '1')) || 1;
            const dd = await Api.post(`/deposits/package/${openPackages[idx].id}/drawdown`, {
              customerEntityId: body.customerId, invoiceId: invoice.id, invoiceTotal: invoice.total, sessionsConsumed: sessions,
            });
            alert(`✓ تم استهلاك ${sessions} جلسة من الباقة — المتبقي على الفاتورة بعد ذلك: ${(invoice.total - dd.settledTotal).toFixed(2)} ر.س`);
          }
        }
      } catch (err) { alert('تعذّر استهلاك الباقة: ' + err.message); }
    }
  } catch (err) { alert(err.message); }
};

function formatAddress(addr) {
  if (!addr) return '';
  return [addr.street, addr.district, addr.city, addr.postalCode].filter(Boolean).join('، ');
}

/** Renders a QR into a detached (never-attached-to-DOM) div and returns its data URL,
 * so print windows can embed it as a plain <img> without needing the qrcodejs library
 * loaded in that window at all. */
function qrCodeDataUrl(text) {
  if (!text || !window.QRCode) return null;
  const tmp = document.createElement('div');
  new QRCode(tmp, { text, width: 130, height: 130, correctLevel: QRCode.CorrectLevel.M });
  const canvas = tmp.querySelector('canvas');
  if (canvas) return canvas.toDataURL('image/png');
  return tmp.querySelector('img')?.src || null;
}

/** Printable-area width (mm) for a configured paper roll — 80mm rolls print a 72mm-wide
 * area, 58mm rolls a 48mm-wide area (near-universal across thermal printer drivers). Must
 * match electron/main.js's PRINTABLE_WIDTH_MM (print:html IPC handler) exactly. */
function printableWidthMmFor(paperWidthSetting) {
  return String(paperWidthSetting) === '58' ? 48 : 72;
}

/** Converts a string's ASCII 0-9 into Eastern Arabic-Indic digits when the admin has opted
 * into that in Settings → الطابعات (companies.printer_use_arabic_indic_digits) — print
 * documents only; on-screen numbers (money(), the receipt preview modal, etc.) always stay
 * Latin, matching the rest of the app, which never calls this. */
function printDigits(str) {
  if (!companyCache?.printer_use_arabic_indic_digits) return String(str);
  return String(str).replace(/[0-9]/g, (d) => '٠١٢٣٤٥٦٧٨٩'[+d]);
}
/** Date/time for a print document, Latin digits by default regardless of the browser's
 * locale default (the ar-SA locale's own digits are Eastern Arabic) via the -u-nu-latn
 * Unicode extension, then optionally swapped to Eastern Arabic by printDigits() above. */
function printDateTime(date) {
  return printDigits(new Date(date).toLocaleString('ar-SA-u-nu-latn', { dateStyle: 'short', timeStyle: 'short' }));
}

/** Wraps print-ready inner HTML in a standalone, fully self-contained document (the bold
 * Arabic font is embedded as base64 data URIs — see frontend/js/printFonts.js — so a
 * thermal receipt never depends on a system font or a network connection) that auto-prints
 * itself on load and closes itself once the print dialog is dismissed. This is the manual
 * fallback path for when silent printing isn't available (see printOneCopy below) — it
 * still gets every CSS/font fix below, so even a dev/browser context without a configured
 * printer prints a clear, high-contrast receipt. `pageSize` 'a4' is used by reservations.js
 * for documents printed on a regular printer; everything else (the default) is the thermal
 * roll, sized to the configured paper width. `variant` 'kitchen' bumps every size up for a
 * kitchen/packing ticket meant to be read at a glance across a counter. */
function buildPrintDocument(bodyHtml, pageSize, variant) {
  const isA4 = pageSize === 'a4';
  const isKitchen = variant === 'kitchen';
  const widthMM = isA4 ? null : printableWidthMmFor(companyCache?.printer_paper_width_mm);
  const baseSize = isA4 ? 14 : isKitchen ? 16 : 12.5;
  return `<!doctype html>
<html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>طباعة</title>
<style>
  @font-face {
    font-family: 'TajawalPrint'; font-weight: 700; font-style: normal; font-display: block;
    src: url(data:font/woff2;base64,${PRINT_FONT_TAJAWAL_BOLD_ARABIC_B64}) format('woff2');
    unicode-range: U+0600-06FF, U+0750-077F, U+0870-0891, U+0897-08E1, U+08E3-08FF, U+200C-200E, U+2010-2011, U+204F, U+2E41, U+FB50-FDFF, U+FE70-FE74, U+FE76-FEFC, U+102E0-102FB, U+10E60-10E7E, U+10EC2-10EC7, U+10EC9-10EEE, U+10EF0-10EFF, U+1EE00-1EE03, U+1EE05-1EE1F, U+1EE21-1EE22, U+1EE24, U+1EE27, U+1EE29-1EE32, U+1EE34-1EE37, U+1EE39, U+1EE3B, U+1EE42, U+1EE47, U+1EE49, U+1EE4B, U+1EE4D-1EE4F, U+1EE51-1EE52, U+1EE54, U+1EE57, U+1EE59, U+1EE5B, U+1EE5D, U+1EE5F, U+1EE61-1EE62, U+1EE64, U+1EE67-1EE6A, U+1EE6C-1EE72, U+1EE74-1EE77, U+1EE79-1EE7C, U+1EE7E, U+1EE80-1EE89, U+1EE8B-1EE9B, U+1EEA1-1EEA3, U+1EEA5-1EEA9, U+1EEAB-1EEBB, U+1EEF0-1EEF1;
  }
  @font-face {
    font-family: 'TajawalPrint'; font-weight: 700; font-style: normal; font-display: block;
    src: url(data:font/woff2;base64,${PRINT_FONT_TAJAWAL_BOLD_LATIN_B64}) format('woff2');
    unicode-range: U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD;
  }
  @page { size: ${isA4 ? 'A4' : widthMM + 'mm auto'}; margin: 0; }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; }
  body { width: ${isA4 ? '100%; max-width: 180mm' : widthMM + 'mm'}; margin: 0 auto; font-family: 'TajawalPrint', Tajawal, Tahoma, Arial, sans-serif; font-weight: 700; font-size: ${baseSize}px; color: #000; direction: rtl; }
  h3 { text-align:center; margin:6px 0 2px 0; font-size:${isA4 ? 20 : isKitchen ? 22 : 15}px; }
  .r-sub { text-align:center; color:#000; font-size:${isA4 ? 13 : isKitchen ? 14 : 11}px; margin-bottom:6px; }
  .r-line { border-top:2px solid #000; margin:6px 0; }
  .r-row { display:flex; justify-content:space-between; gap:8px; margin-bottom:4px; }
  .r-item { font-size:${isKitchen ? 20 : 14}px; }
  .r-footer { text-align:center; font-size:${isKitchen ? 13 : 11}px; color:#000; margin-top:8px; }
  img.receipt-logo { display:block; max-width:50mm; max-height:20mm; margin:0 auto 4px auto; }
  #posQrcode, #posQrcode img { display:block; margin:8px auto; }
</style></head>
<body>${bodyHtml}
<script>
  window.onload = function () { setTimeout(function () { window.focus(); window.print(); }, 150); };
  window.onafterprint = function () { window.close(); };
<\/script>
</body></html>`;
}

function openPrintWindow(bodyHtml, pageSize, variant) {
  const w = window.open('', '_blank', pageSize === 'a4' ? 'width=720,height=860' : 'width=380,height=640');
  if (!w) return null;
  w.document.open();
  w.document.write(buildPrintDocument(bodyHtml, pageSize, variant));
  w.document.close();
  return w;
}

/** Prints one document to the role's ('customer' | 'kitchen') configured printer, silently,
 * when running in the desktop app with that printer set in Settings → الطابعات — one
 * independent print job per call, so the printer's own "cut at end of document" driver
 * setting cuts between copies even when both roles share the same physical printer.
 * Otherwise falls back to the old manual print-dialog window: written into `fallbackWin` if
 * the caller already pre-opened one (only needed to dodge popup-blocking when this runs
 * after an awaited request — see the checkout handler above), or opened fresh otherwise. */
async function printOneCopy(bodyHtml, role, variant, fallbackWin) {
  const deviceName = role === 'kitchen' ? companyCache?.printer_kitchen_name : companyCache?.printer_customer_name;
  const html = buildPrintDocument(bodyHtml, undefined, variant);
  if (window.electronPrint && deviceName) {
    const copies = role === 'customer' ? Math.max(1, Number(companyCache?.printer_customer_copies) || 1) : 1;
    try {
      await window.electronPrint.printHtml({ html, deviceName, copies, paperWidthSetting: companyCache?.printer_paper_width_mm || '80' });
    } catch (err) {
      alert(`تعذّرت طباعة ${role === 'kitchen' ? 'تذكرة المطبخ' : 'فاتورة العميل'} (${deviceName}): ${err.message}`);
    }
    return;
  }
  const w = fallbackWin !== undefined ? fallbackWin : window.open('', '_blank', 'width=380,height=640');
  if (!w || w.closed) return;
  w.document.open();
  w.document.write(html);
  w.document.close();
}

function buildReceiptHtml(inv, qrImgSrc, forPrint) {
  const num = (n) => forPrint ? printDigits(Number(n).toFixed(2)) : Number(n).toFixed(2);
  const dateStr = forPrint ? printDateTime(inv.issued_at) : new Date(inv.issued_at).toLocaleString('ar-SA');
  const invNumber = forPrint ? printDigits(inv.number) : inv.number;
  const lineTotal = (it) => (it.price ?? it.unit_price ?? 0) * it.qty;
  // Reservation deposit invoices carry no items (the goods aren't delivered yet) — show a
  // plain description line instead of an empty items section.
  const itemsHtml = inv.invoice_kind === 'reservation_deposit'
    ? `<div class="r-row r-item"><span>دفعة مقدمة - حجز ${escapeHtml(inv.reservation_no || '')}</span><span>${num(inv.total)}</span></div>`
    : inv.lines.map((it) => `<div class="r-row r-item"><span>${escapeHtml(it.name)} × ${forPrint ? printDigits(it.qty) : it.qty}</span><span>${num(lineTotal(it))}</span></div>`).join('');
  // Reservation final invoices only carry the *remaining* amount in subtotal/vat/total (so VAT
  // is never double-counted against the deposit invoice(s)) — show the full reservation value
  // and prior deposits for clarity, exactly as the user's spec asks for.
  const reservationBreakdownHtml = inv.invoice_kind === 'reservation_final' ? `
    <div class="r-line"></div>
    <div class="r-row"><span>إجمالي الحجز</span><span>${num(inv.reservation_full_total)}</span></div>
    <div class="r-row"><span>دفعات مقدمة سابقة</span><span>-${num(inv.reservation_deposits_total)}</span></div>` : '';
  const customerHtml = (inv.customer_name || inv.customer_phone || inv.customer_area) ? `
    <div class="r-row"><span>العميل</span><span>${escapeHtml(inv.customer_name || '')}</span></div>
    ${inv.customer_phone ? `<div class="r-row"><span>الجوال</span><span>${escapeHtml(inv.customer_phone)}</span></div>` : ''}
    ${inv.customer_area ? `<div class="r-row"><span>المنطقة</span><span>${escapeHtml(inv.customer_area)}</span></div>` : ''}
    <div class="r-line"></div>` : '';
  const buyerTaxHtml = inv.is_full_tax_invoice ? `
    <div class="r-row" style="font-weight:700;"><span>بيانات المشتري (فاتورة ضريبية متكاملة)</span></div>
    <div class="r-row"><span>الاسم</span><span>${escapeHtml(inv.customer_trade_name || inv.customer_entity_name || '')}</span></div>
    <div class="r-row"><span>الرقم الضريبي</span><span>${escapeHtml(inv.customer_vat_number || '')}</span></div>
    <div class="r-row"><span>العنوان الوطني</span><span>${escapeHtml(formatAddress(inv.customer_address))}</span></div>
    <div class="r-line"></div>` : '';
  const noteHtml = inv.order_note ? `<div class="r-line"></div><div class="r-row" style="font-weight:700;"><span>ملاحظة</span></div><div style="font-size:12px; padding:4px 0;">${escapeHtml(inv.order_note)}</div>` : '';
  const invoiceTitle = inv.is_full_tax_invoice ? 'فاتورة ضريبية' : 'فاتورة ضريبية مبسطة';
  const logoHtml = companyCache?.logo ? `<img class="receipt-logo" src="${companyCache.logo}">` : '';
  // ≥35mm so a phone camera can scan it without hunting for focus — only the print path
  // passes a qrImgSrc at all; the on-screen receipt modal renders its own (smaller) QR
  // directly into #posQrcode via the qrcodejs library instead (see showPosReceipt below).
  const qrHtml = qrImgSrc ? `<div style="text-align:center;"><img src="${qrImgSrc}" style="width:35mm;height:35mm;"></div>` : '<div id="posQrcode"></div>';
  return `
    ${logoHtml}
    <h3>${escapeHtml((companyCache?.name && companyCache.name !== 'منشأتي') ? companyCache.name : 'هشامكو')}</h3>
    <div class="r-sub">${escapeHtml(companyCache?.address || '')}</div>
    <div class="r-sub">الرقم الضريبي: ${escapeHtml(companyCache?.vat_number || '-')}</div>
    <div class="r-line"></div>
    <div class="r-row"><span>${invoiceTitle}</span><span>#${invNumber}</span></div>
    <div class="r-row"><span>التاريخ</span><span>${dateStr}</span></div>
    <div class="r-row"><span>الكاشير</span><span>${escapeHtml(inv.cashier_name || '')}</span></div>
    <div class="r-row"><span>نوع الطلب</span><span>${escapeHtml(inv.order_type || '')}</span></div>
    <div class="r-row"><span>الدفع</span><span>${escapeHtml(inv.pay_method_label)}</span></div>
    <div class="r-line"></div>
    ${customerHtml}
    ${buyerTaxHtml}
    ${itemsHtml}
    ${reservationBreakdownHtml}
    <div class="r-line"></div>
    <div class="r-row"><span>قبل الضريبة</span><span>${num(inv.subtotal)}</span></div>
    <div class="r-row"><span>ضريبة 15%</span><span>${num(inv.vat)}</span></div>
    <div class="r-row" style="font-weight:700; font-size:14px; border-top:2px solid #000; padding-top:6px;"><span>${inv.invoice_kind === 'reservation_final' ? 'المتبقي للدفع الآن' : 'الإجمالي'}</span><span>${num(inv.total)} ر.س</span></div>
    ${noteHtml}
    ${qrHtml}
    <div class="r-footer">شكراً لزيارتكم</div>`;
}

function showPosReceipt(inv, cashierName) {
  if (cashierName && !inv.cashier_name) inv.cashier_name = cashierName;
  const el = document.getElementById('posReceiptContent');
  el.innerHTML = buildReceiptHtml(inv);
  document.getElementById('posQrcode').innerHTML = '';
  if (inv.qr_base64 && window.QRCode) new QRCode(document.getElementById('posQrcode'), { text: inv.qr_base64, width: 110, height: 110, correctLevel: QRCode.CorrectLevel.M });
  document.getElementById('posKitchenTicketContent').dataset.invoice = JSON.stringify(inv);
  document.getElementById('posReceiptContent').style.display = 'block';
  document.getElementById('posKitchenTicketContent').style.display = 'none';
  document.getElementById('posReceiptOverlay').classList.add('open');
}
document.getElementById('posCloseReceiptBtn').onclick = () => document.getElementById('posReceiptOverlay').classList.remove('open');
document.getElementById('posNewSaleBtn').onclick = () => document.getElementById('posReceiptOverlay').classList.remove('open');

/** Kitchen/packing ticket: meant to be read at a glance across a counter, so every field is
 * oversized on purpose (see buildPrintDocument's 'kitchen' variant for the base sizes this
 * builds on) — big bold item/qty lines, a huge order number, and no prices anywhere. */
function buildKitchenTicketHtml(inv) {
  const dateStr = printDateTime(inv.issued_at);
  const itemsHtml = inv.lines.map((it) => `<div class="r-row r-item"><span>${escapeHtml(it.name)}</span><span>× ${printDigits(it.qty)}</span></div>`).join('');
  return `
    <h3>نسخة المطبخ / التغليف</h3>
    <div style="text-align:center; font-size:34px; font-weight:700; margin:4px 0 8px 0; border:3px solid #000; border-radius:10px; padding:4px 0;">#${printDigits(inv.number)}</div>
    <div style="text-align:center; font-size:19px; font-weight:700; margin-bottom:6px;">${escapeHtml(inv.order_type || '')}${inv.order_source ? ' — ' + escapeHtml(inv.order_source) : ''}</div>
    <div class="r-row"><span>الوقت</span><span>${dateStr}</span></div>
    ${(inv.customer_name || inv.customer_phone || inv.customer_area) ? `
      <div class="r-line"></div>
      <div class="r-row"><span>العميل</span><span>${escapeHtml(inv.customer_name || '')}</span></div>
      ${inv.customer_phone ? `<div class="r-row"><span>الجوال</span><span>${printDigits(escapeHtml(inv.customer_phone))}</span></div>` : ''}
      ${inv.customer_area ? `<div class="r-row"><span>المنطقة</span><span>${escapeHtml(inv.customer_area)}</span></div>` : ''}` : ''}
    <div class="r-line"></div>
    ${itemsHtml}
    <div class="r-line"></div>
    ${inv.order_note ? `<div style="border:3px solid #000; border-radius:8px; padding:10px; margin-top:8px;">
        <div style="font-weight:700; font-size:15px; margin-bottom:4px;">⚠ ملاحظة</div>
        <div style="font-size:18px; font-weight:700;">${escapeHtml(inv.order_note)}</div>
      </div>` : '<div class="r-sub">لا توجد ملاحظات</div>'}`;
}
document.getElementById('posPrintKitchenBtn').onclick = () => {
  const raw = document.getElementById('posKitchenTicketContent').dataset.invoice;
  if (!raw) return;
  printOneCopy(buildKitchenTicketHtml(JSON.parse(raw)), 'kitchen', 'kitchen');
};
document.getElementById('posPrintBtn').onclick = () => {
  const raw = document.getElementById('posKitchenTicketContent').dataset.invoice;
  if (!raw) { window.print(); return; }
  const inv = JSON.parse(raw);
  printOneCopy(buildReceiptHtml(inv, qrCodeDataUrl(inv.qr_base64), true), 'customer');
};

/** Prints both copies right after a successful checkout — the customer invoice first, then
 * the kitchen ticket, each fully awaited before the next is sent (see printOneCopy). */
async function printInvoiceAuto(inv, receiptWin, kitchenWin) {
  await printOneCopy(buildReceiptHtml(inv, qrCodeDataUrl(inv.qr_base64), true), 'customer', undefined, receiptWin);
  await printOneCopy(buildKitchenTicketHtml(inv), 'kitchen', 'kitchen', kitchenWin);
}

async function renderPosInvoices() {
  const body = document.getElementById('posInvBody');
  body.innerHTML = '<tr><td colspan="7" class="empty-note">جارٍ التحميل...</td></tr>';
  const invoices = await Api.get('/pos/invoices');
  body.innerHTML = '';
  const todayBusinessDate = currentBusinessDate(companyCache?.business_day_start_hour ?? 6);
  let todayNet = 0, todayCount = 0;
  invoices.forEach((inv) => {
    const isReturn = inv.doc_type === 'credit_note';
    if (inv.business_date.slice(0, 10) === todayBusinessDate) { todayNet += isReturn ? -Number(inv.total) : Number(inv.total); todayCount++; }
    const tr = document.createElement('tr');
    const badge = isReturn ? `<span class="badge warn">مردود${inv.original_invoice_number ? ' — أصل #' + escapeHtml(inv.original_invoice_number) : ''}</span>` : '';
    tr.innerHTML = `<td class="mono">#${inv.number} ${badge}</td><td>${new Date(inv.issued_at).toLocaleString('ar-SA')}</td><td>${escapeHtml(inv.cashier_name)}</td><td>${escapeHtml(inv.warehouse_name || '—')}</td><td>${escapeHtml(inv.pay_method_label)}</td>
      <td class="mono" style="color:${isReturn ? 'var(--stamp)' : 'inherit'};">${isReturn ? '-' : ''}${money(inv.total)}</td>
      <td><button class="del-entry" data-id="${inv.id}">عرض</button></td>`;
    tr.querySelector('button').onclick = async () => {
      const detail = await Api.get('/pos/invoices/' + inv.id);
      showPosReceipt(detail, inv.cashier_name);
    };
    body.appendChild(tr);
  });
  document.getElementById('posInvSummary').textContent = `اليوم: ${todayCount} مستند • صافي ${todayNet.toFixed(2)} ر.س`;
  if (invoices.length === 0) body.innerHTML = '<tr><td colspan="7" class="empty-note">لا توجد فواتير مسجّلة بعد</td></tr>';
}

// ---------- Sales returns (credit notes) ----------
async function initPosReturns() {
  document.getElementById('retSearchResult').innerHTML = '';
  document.getElementById('retInvoiceNumber').value = '';
  renderPosReturnsHistory();
}
document.getElementById('retSearchBtn').onclick = async () => {
  const number = document.getElementById('retInvoiceNumber').value.trim();
  const out = document.getElementById('retSearchResult');
  if (!number) { alert('أدخل رقم الفاتورة'); return; }
  out.innerHTML = '<div class="empty-note">جارٍ البحث...</div>';
  try {
    const inv = await Api.get('/pos/invoices/by-number/' + encodeURIComponent(number));
    renderReturnForm(inv);
  } catch (err) {
    out.innerHTML = `<div class="msg err" style="display:block;">${escapeHtml(err.message)}</div>`;
  }
};
function renderReturnForm(inv) {
  const out = document.getElementById('retSearchResult');
  const returnableLines = inv.lines.filter((l) => l.remainingQty > 0);
  if (returnableLines.length === 0) {
    out.innerHTML = `<div class="msg" style="display:block;">لا توجد كميات متبقية قابلة للإرجاع في الفاتورة #${escapeHtml(inv.number)}</div>`;
    return;
  }
  const rows = returnableLines.map((l) => `<tr data-item="${l.itemId}" data-max="${l.remainingQty}">
      <td>${escapeHtml(l.name)} (${escapeHtml(l.unit)})</td>
      <td class="mono">${l.soldQty}</td>
      <td class="mono">${l.alreadyReturnedQty}</td>
      <td class="mono">${l.remainingQty}</td>
      <td><input type="number" step="0.0001" min="0" max="${l.remainingQty}" class="return-qty-input" style="width:100px;" value="0"></td>
    </tr>`).join('');
  // استرداد كقسيمة/رصيد عميل بدل النقد/الحساب الأصلي، وتبادل سريع بصنف آخر بفارق سعر (طلب E،
  // مرحلة 2) — كلاهما اختياري تماماً؛ بلا أي منهما السلوك مطابق تماماً للسابق (POST العادي
  // لمسار /return). القسيمة تتطلب عميلاً على الفاتورة الأصلية (يتحقق الخادم من هذا).
  const exchangeSearchHtml = typeof cachedItems !== 'undefined' ? `
    <div id="retExchangeWrap" style="display:none; margin-top:10px; border-top:1px dashed var(--border); padding-top:10px;">
      <label style="font-size:13px;">ابحث عن الصنف البديل</label>
      <input id="retExchangeSearch" placeholder="اكتب اسم الصنف..." style="width:100%;">
      <div id="retExchangeResults" style="margin-top:6px;"></div>
      <div id="retExchangeChosen" style="margin-top:6px; font-size:13px;"></div>
    </div>` : '';
  out.innerHTML = `
    <div class="form-card">
      <div class="panel-header" style="margin-bottom:10px;"><h2 style="font-size:15px;">فاتورة #${escapeHtml(inv.number)} — ${escapeHtml(inv.cashier_name)}</h2></div>
      <table><thead><tr><th>الصنف</th><th>الكمية المباعة</th><th>مُرجَع سابقاً</th><th>المتبقي القابل للإرجاع</th><th>الكمية المرتجَعة الآن</th></tr></thead>
      <tbody>${rows}</tbody></table>
      <div class="field-row" style="margin-top:10px;">
        <div class="field"><label>طريقة الاسترداد</label><select id="retRefundMode"><option value="original">نقدي/للحساب الأصلي</option><option value="voucher">قسيمة/رصيد عميل${inv.customer_id ? '' : ' (يتطلب عميلاً على الفاتورة)'}</option></select></div>
        <label style="display:flex; align-items:center; gap:6px; font-size:13px; margin-top:22px;"><input type="checkbox" id="retExchangeToggle"> تبادل بصنف آخر (مقاس/لون مختلف)</label>
      </div>
      ${exchangeSearchHtml}
      <div id="retPriceDiffNote" style="display:none; margin-top:8px; font-size:13px; font-weight:700;"></div>
      <button class="btn btn-primary" id="retSubmitBtn" style="width:100%; margin-top:12px;">تنفيذ الإرجاع</button>
      <div id="retMsg" class="msg" style="display:none;"></div>
    </div>`;
  let retNewLines = [];
  document.getElementById('retExchangeToggle').onchange = (e) => {
    document.getElementById('retExchangeWrap').style.display = e.target.checked ? 'block' : 'none';
    if (!e.target.checked) { retNewLines = []; renderRetChosen(); }
  };
  function renderRetChosen() {
    const el = document.getElementById('retExchangeChosen');
    if (!el) return;
    el.innerHTML = retNewLines.length ? 'المختار: ' + retNewLines.map((l) => `${escapeHtml(l.name)} (${money(l.price)})`).join('، ') : '';
  }
  const exSearch = document.getElementById('retExchangeSearch');
  if (exSearch) {
    exSearch.addEventListener('input', (e) => {
      const term = e.target.value.trim();
      const resultsEl = document.getElementById('retExchangeResults');
      if (!term) { resultsEl.innerHTML = ''; return; }
      const matches = cachedItems.filter((i) => i.is_sellable && i.name.includes(term)).slice(0, 15);
      resultsEl.innerHTML = matches.map((i) => `<button type="button" class="btn btn-sm btn-outline" data-ex-item="${i.id}" style="margin:2px;">${escapeHtml(i.name)} — ${money(i.price)}</button>`).join('') || '<span class="empty-note">لا نتائج</span>';
      resultsEl.querySelectorAll('[data-ex-item]').forEach((btn) => {
        btn.onclick = () => {
          const item = cachedItems.find((i) => i.id === btn.dataset.exItem);
          if (item) { retNewLines.push({ itemId: item.id, qty: 1, name: item.name, price: item.price }); renderRetChosen(); }
        };
      });
    });
  }
  document.getElementById('retSubmitBtn').onclick = async () => {
    const lines = [...out.querySelectorAll('tr[data-item]')].map((tr) => ({
      itemId: tr.dataset.item, qty: parseFloat(tr.querySelector('.return-qty-input').value) || 0,
    })).filter((l) => l.qty > 0);
    const msg = document.getElementById('retMsg');
    if (lines.length === 0) { alert('أدخل كمية إرجاع لصنف واحد على الأقل'); return; }
    const refundMode = document.getElementById('retRefundMode').value;
    const isExchange = document.getElementById('retExchangeToggle').checked && retNewLines.length > 0;
    try {
      let result;
      if (isExchange) {
        result = await Api.post(`/pos/invoices/${inv.id}/exchange`, { returnLines: lines, newLines: retNewLines.map((l) => ({ itemId: l.itemId, qty: l.qty })) });
        msg.className = 'msg ok';
        msg.textContent = `✓ تم التبادل — إشعار دائن #${result.creditNote.number}${result.newInvoice ? ` وفاتورة جديدة #${result.newInvoice.number}` : ''} — الفرق: ${money(Math.abs(result.priceDifference))} ${result.priceDifference > 0 ? '(على العميل دفعه)' : result.priceDifference < 0 ? '(يُرد للعميل)' : ''}`;
        msg.style.display = 'block';
      } else {
        result = await Api.post(`/pos/invoices/${inv.id}/return`, { lines, refundMode, voucherExpiresDays: refundMode === 'voucher' ? 365 : undefined });
        msg.className = 'msg ok';
        msg.textContent = result.voucher ? `✓ تم إصدار إشعار دائن #${result.number} — كود القسيمة: ${result.voucher.code} بقيمة ${money(result.voucher.amount)}` : `✓ تم إصدار إشعار دائن #${result.number}`;
        msg.style.display = 'block';
      }
      setTimeout(() => { document.getElementById('retSearchResult').innerHTML = ''; document.getElementById('retInvoiceNumber').value = ''; }, isExchange || result.voucher ? 4000 : 1500);
      renderPosReturnsHistory();
    } catch (err) {
      msg.className = 'msg err'; msg.textContent = err.message; msg.style.display = 'block';
    }
  };
}
async function renderPosReturnsHistory() {
  const wrap = document.getElementById('retHistoryList');
  wrap.innerHTML = '<div class="empty-note">جارٍ التحميل...</div>';
  const invoices = await Api.get('/pos/invoices');
  const returns = invoices.filter((i) => i.doc_type === 'credit_note');
  if (returns.length === 0) { wrap.innerHTML = '<div class="empty-note">لا توجد مردودات مسجّلة بعد</div>'; return; }
  wrap.innerHTML = '';
  returns.forEach((cn) => {
    const card = document.createElement('div');
    card.className = 'entry-card';
    card.innerHTML = `<div class="entry-head" style="cursor:default;">
      <div class="eh-left"><span class="eh-date">${new Date(cn.issued_at).toLocaleString('ar-SA')}</span>
        <span class="eh-desc">#${escapeHtml(cn.number)} — مرجع فاتورة #${escapeHtml(cn.original_invoice_number || '-')}</span></div>
      <span class="eh-total mono" style="color:var(--stamp);">-${money(cn.total)}</span></div>`;
    wrap.appendChild(card);
  });
}

// ---------- POS reports ----------
document.getElementById('rptFrom').addEventListener('change', renderPosReports);
document.getElementById('rptTo').addEventListener('change', renderPosReports);
document.getElementById('rptGroupBy').addEventListener('change', renderPosReports);
async function renderPosReports() {
  if (!document.getElementById('rptFrom').value) {
    const now = new Date();
    document.getElementById('rptFrom').value = todayISO(new Date(now.getFullYear(), now.getMonth(), 1));
    document.getElementById('rptTo').value = todayISO();
  }
  const from = document.getElementById('rptFrom').value, to = document.getElementById('rptTo').value;
  const out = document.getElementById('rptOutput');
  out.innerHTML = '<div class="empty-note">جارٍ التحميل...</div>';

  if (activePosRpt === 'payment') {
    const r = await Api.get(`/reports/pos-by-payment?from=${from}&to=${to}`);
    if (r.methods.length === 0) { out.innerHTML = '<div class="empty-note">لا توجد بيانات في هذه الفترة</div>'; return; }
    const methodsHtml = r.methods.map((m) => `
      <div class="entry-card">
        <div class="entry-head" style="cursor:default;">
          <div class="eh-left"><span class="eh-desc">${escapeHtml(m.payMethodLabel)}</span><span class="badge">${m.salesCount} بيع${m.returnsCount ? ' / ' + m.returnsCount + ' مردود' : ''}</span></div>
          <span class="eh-total mono">${money(m.netAmount)}</span>
        </div>
        <div style="padding:0 16px 14px 16px;">
          <table style="margin-top:0;"><thead><tr><th>الكاشير</th><th>عدد المبيعات</th><th>عدد المردودات</th><th>الصافي</th></tr></thead>
          <tbody>${m.byCashier.map((c) => `<tr><td>${escapeHtml(c.cashierName)}</td><td class="mono">${c.salesCount}</td><td class="mono">${c.returnsCount}</td><td class="mono">${money(c.netAmount)}</td></tr>`).join('')}</tbody></table>
        </div>
      </div>`).join('');
    out.innerHTML = `${methodsHtml}
      <div class="stat-cards">
        <div class="stat-card"><div class="label">إجمالي عدد المبيعات</div><div class="value mono">${r.grandSalesCount}</div></div>
        <div class="stat-card"><div class="label">إجمالي عدد المردودات</div><div class="value mono">${r.grandReturnsCount}</div></div>
        <div class="stat-card"><div class="label">الإجمالي العام (صافي)</div><div class="value mono">${money(r.grandTotal)}</div></div>
      </div>`;
    renderExportButtons('posRptExportBtns', () => ({
      title: 'تقرير المبيعات حسب طريقة الدفع', subtitle: `من ${from} إلى ${to}`,
      columns: [{ key: 'method', label: 'طريقة الدفع' }, { key: 'cashier', label: 'الكاشير' }, { key: 'salesCount', label: 'عدد المبيعات' }, { key: 'returnsCount', label: 'عدد المردودات' }, { key: 'netAmount', label: 'الصافي' }],
      rows: r.methods.flatMap((m) => m.byCashier.map((c) => ({ method: m.payMethodLabel, cashier: c.cashierName, salesCount: c.salesCount, returnsCount: c.returnsCount, netAmount: c.netAmount.toFixed(2) }))),
    }));
  } else if (activePosRpt === 'items') {
    const groupBy = document.getElementById('rptGroupBy').value;
    const r = await Api.get(`/reports/pos-sales-by-item?from=${from}&to=${to}&groupBy=${groupBy}`);
    if (r.rows.length === 0) { out.innerHTML = '<div class="empty-note">لا توجد بيانات في هذه الفترة</div>'; return; }
    const headLabel = groupBy === 'category' ? 'المجموعة' : 'الصنف';
    const rows = r.rows.map((row) => `<tr><td>${escapeHtml(row.label || 'غير مصنّف')}</td><td class="mono">${row.qty}</td><td class="mono">${money(row.revenue)}</td>${groupBy === 'category' ? `<td class="mono">${row.pct.toFixed(1)}%</td>` : ''}</tr>`).join('');
    out.innerHTML = `
      <table><thead><tr><th>${headLabel}</th><th>الكمية المباعة</th><th>الإيراد</th>${groupBy === 'category' ? '<th>النسبة من الإجمالي</th>' : ''}</tr></thead>
      <tbody>${rows}</tbody>
      <tfoot><tr class="total-row"><td>الإجمالي</td><td class="mono">${r.totalQty}</td><td class="mono">${money(r.totalRevenue)}</td>${groupBy === 'category' ? '<td class="mono">100%</td>' : ''}</tr></tfoot></table>`;
    renderExportButtons('posRptExportBtns', () => ({
      title: groupBy === 'category' ? 'المبيعات حسب المجموعة' : 'المبيعات حسب الصنف', subtitle: `من ${from} إلى ${to}`,
      columns: groupBy === 'category'
        ? [{ key: 'label', label: 'المجموعة' }, { key: 'qty', label: 'الكمية' }, { key: 'revenue', label: 'الإيراد' }, { key: 'pct', label: 'النسبة%' }]
        : [{ key: 'label', label: 'الصنف' }, { key: 'qty', label: 'الكمية' }, { key: 'revenue', label: 'الإيراد' }],
      rows: r.rows.map((row) => ({ label: row.label || 'غير مصنّف', qty: row.qty, revenue: row.revenue.toFixed(2), pct: row.pct?.toFixed(1) })),
    }));
  } else {
    if (!document.getElementById('rptClosingDate').value) {
      document.getElementById('rptClosingDate').value = currentBusinessDate(companyCache?.business_day_start_hour ?? 6);
    }
    const businessDate = document.getElementById('rptClosingDate').value;
    const r = await Api.get(`/reports/pos-daily-closing?businessDate=${businessDate}`);
    const payRows = r.byPaymentMethod.map((m) => `<tr><td>${escapeHtml(m.payMethodLabel)}</td><td class="mono">${m.salesCount}</td><td class="mono">${m.returnsCount}</td><td class="mono">${money(m.netAmount)}</td></tr>`).join('');
    const topRows = r.topItems.map((it, idx) => `<tr><td>${idx + 1}</td><td>${escapeHtml(it.name)}</td><td class="mono">${it.qty}</td><td class="mono">${money(it.revenue)}</td></tr>`).join('') || '<tr><td colspan="4" class="empty-note">لا توجد بيانات</td></tr>';
    out.innerHTML = `
      <div class="printable-report">
        <h3 style="margin:0 0 4px 0;">تقرير إغلاق يوم العمل — ${escapeHtml(r.businessDate)}</h3>
        <div class="stat-cards">
          <div class="stat-card"><div class="label">قبل الضريبة</div><div class="value mono">${money(r.subtotal)}</div></div>
          <div class="stat-card"><div class="label">الضريبة</div><div class="value mono">${money(r.vat)}</div></div>
          <div class="stat-card"><div class="label">إجمالي المبيعات</div><div class="value mono">${money(r.total)}</div></div>
          <div class="stat-card"><div class="label">عدد الفواتير</div><div class="value mono">${r.invoiceCount}</div></div>
        </div>
        <div class="stat-cards">
          <div class="stat-card"><div class="label">عدد المردودات</div><div class="value mono">${r.returnsCount}</div></div>
          <div class="stat-card"><div class="label">قيمة المردودات</div><div class="value mono">${money(r.returnsTotal)}</div></div>
          <div class="stat-card"><div class="label">صافي المبيعات</div><div class="value mono" style="color:var(--green);">${money(r.netTotal)}</div></div>
        </div>
        <h3 style="font-size:14px; margin:16px 0 8px 0;">توزيع المبيعات حسب طريقة الدفع</h3>
        <table><thead><tr><th>الطريقة</th><th>عدد المبيعات</th><th>عدد المردودات</th><th>الصافي</th></tr></thead><tbody>${payRows || '<tr><td colspan="4" class="empty-note">لا توجد بيانات</td></tr>'}</tbody></table>
        <h3 style="font-size:14px; margin:16px 0 8px 0;">أعلى 5 أصناف مبيعاً</h3>
        <table><thead><tr><th>#</th><th>الصنف</th><th>الكمية</th><th>الإيراد</th></tr></thead><tbody>${topRows}</tbody></table>
      </div>`;
    renderExportButtons('posRptExportBtns', () => ({
      title: 'تقرير إغلاق يوم العمل', subtitle: `يوم العمل ${r.businessDate}`,
      columns: [{ key: 'section', label: 'القسم' }, { key: 'item', label: 'البند' }, { key: 'value', label: 'القيمة' }],
      rows: [
        { section: 'الإجماليات', item: 'قبل الضريبة', value: r.subtotal.toFixed(2) },
        { section: 'الإجماليات', item: 'الضريبة', value: r.vat.toFixed(2) },
        { section: 'الإجماليات', item: 'إجمالي المبيعات', value: r.total.toFixed(2) },
        { section: 'الإجماليات', item: 'عدد الفواتير', value: r.invoiceCount },
        { section: 'الإجماليات', item: 'عدد المردودات', value: r.returnsCount },
        { section: 'الإجماليات', item: 'قيمة المردودات', value: r.returnsTotal.toFixed(2) },
        { section: 'الإجماليات', item: 'صافي المبيعات', value: r.netTotal.toFixed(2) },
        ...r.byPaymentMethod.map((m) => ({ section: 'طرق الدفع', item: m.payMethodLabel, value: m.netAmount.toFixed(2) })),
        ...r.topItems.map((it, i) => ({ section: 'أعلى الأصناف', item: `${i + 1}. ${it.name}`, value: `${it.qty} — ${it.revenue.toFixed(2)}` })),
      ],
    }));
  }
}
document.getElementById('rptClosingDate').addEventListener('change', renderPosReports);
document.getElementById('rptPrintBtn').addEventListener('click', () => window.print());

// ---------- Cashier shifts (till reconciliation) ----------
async function initPosShifts() {
  const sel = document.getElementById('shCashierSelect');
  const cur = sel.value;
  const cashiers = await Api.get('/pos/cashiers');
  sel.innerHTML = cashiers.map((c) => `<option value="${c.id}" ${c.id === cur ? 'selected' : ''}>${escapeHtml(c.name)}</option>`).join('');
  if (!sel.value && cashiers[0]) sel.value = cashiers[0].id;
  await refreshShiftsView();
}
document.getElementById('shCashierSelect').addEventListener('change', refreshShiftsView);
async function refreshShiftsView() {
  const cashierId = document.getElementById('shCashierSelect').value;
  if (!cashierId) { document.getElementById('shCurrentShift').innerHTML = '<div class="empty-note">أضف كاشيراً أولاً من نقطة البيع</div>'; document.getElementById('shHistoryList').innerHTML = ''; return; }
  await Promise.all([renderCurrentShift(cashierId), renderShiftsHistory(cashierId)]);
}

async function renderCurrentShift(cashierId) {
  const wrap = document.getElementById('shCurrentShift');
  wrap.innerHTML = '<div class="empty-note">جارٍ التحميل...</div>';
  const shift = await Api.get('/pos/shifts/open/' + cashierId);
  if (!shift) {
    wrap.innerHTML = `
      <div class="form-card">
        <div class="field"><label>الرصيد الافتتاحي (العهدة النقدية)</label><input id="shOpeningFloat" type="number" step="0.01" placeholder="0.00"></div>
        <div class="field"><label>ملاحظة</label><input id="shOpenNote" placeholder="اختياري"></div>
        <button class="btn btn-blue" id="shOpenBtn" style="width:100%;">فتح شفت جديد</button>
        <div id="shOpenMsg" class="msg" style="display:none;"></div>
      </div>`;
    document.getElementById('shOpenBtn').onclick = async () => {
      const openingFloat = parseFloat(document.getElementById('shOpeningFloat').value) || 0;
      const note = document.getElementById('shOpenNote').value.trim();
      const msg = document.getElementById('shOpenMsg');
      try {
        await Api.post('/pos/shifts/open', { cashierId, openingFloat, note });
        refreshShiftsView();
      } catch (err) { msg.className = 'msg err'; msg.textContent = err.message; msg.style.display = 'block'; }
    };
    return;
  }
  const denominations = companyCache?.currency_denominations || [500, 200, 100, 50, 20, 10, 5, 1, 0.5, 0.25];

  wrap.innerHTML = `
    <div class="form-card">
      <div class="panel-header" style="margin-bottom:10px;"><h2 style="font-size:15px;">شفت مفتوح منذ ${new Date(shift.opened_at).toLocaleString('ar-SA')}</h2><span class="badge">${escapeHtml(shift.cashier_name)}</span></div>

      <h3 style="font-size:13px; margin:6px 0 8px 0;">1. رصيد العهدة النقدية (الافتتاحي)</h3>
      <div class="stat-cards"><div class="stat-card"><div class="label">مُدخل عند فتح الشفت — للعرض فقط، غير مُدرج في حساب الفارق أدناه</div><div class="value mono">${money(shift.opening_float)}</div></div></div>

      <div id="shFuelReadings"></div>

      <h3 style="font-size:13px; margin:14px 0 8px 0;">2. عدّ النقدية حسب الفئة</h3>
      <div id="shDenomRows"></div>
      <div class="lines-total"><span>إجمالي المعدود نقداً</span><span class="mono" id="shDenomSum">0.00</span></div>

      <h3 style="font-size:13px; margin:14px 0 8px 0;">3. الشبكة</h3>
      <div class="field"><label>مبلغ الشبكة الفعلي (من كشف جهاز الشبكة)</label><input id="shNetworkCounted" type="number" step="0.01" placeholder="0.00"></div>

      <h3 style="font-size:13px; margin:14px 0 8px 0;">4. التحويلات البنكية</h3>
      <div class="field"><label>مبيعات محصَّلة عبر تحويل بنكي مباشر لهذا الشفت (إن وُجدت)</label><input id="shTransfersAmount" type="number" step="0.01" placeholder="0.00" value="0"></div>

      <h3 style="font-size:13px; margin:14px 0 8px 0;">5. المصروفات والمشتريات</h3>
      <div id="shExpenseRows"></div>
      <button class="btn btn-outline btn-sm" id="shAddExpenseBtn" style="margin-top:6px;">+ إضافة بند</button>
      <div class="lines-total"><span>إجمالي المصروفات والمشتريات</span><span class="mono" id="shExpenseSum">0.00</span></div>

      <div class="stat-cards" style="margin-top:14px;">
        <div class="stat-card"><div class="label">6. الإجمالي (نقد + شبكة + تحويلات − مصروفات/مشتريات)</div><div class="value mono" id="shTotalCounted">0.00</div></div>
        <div class="stat-card"><div class="label">7. إجمالي المبيعات النقدية من النظام (حتى الآن)</div><div class="value mono">${money(shift.live.systemNetSales)}</div></div>
      </div>

      <div class="field" style="margin-top:10px;"><label>ملاحظة</label><input id="shCloseNote" placeholder="اختياري"></div>
      <button class="btn btn-primary" id="shCloseBtn" style="width:100%; margin-top:6px;">إغلاق الشفت وتصفيته</button>
      <div id="shCloseMsg" class="msg" style="display:none;"></div>
    </div>`;

  const denomRows = document.getElementById('shDenomRows');
  denomRows.innerHTML = denominations.map((v) => `
    <div class="line-row">
      <span style="flex:1;">فئة ${v} ر.س</span>
      <input class="denom-qty-input mono" data-value="${v}" type="number" min="0" step="1" value="0" style="flex:1;">
      <span class="mono denom-line-total" style="flex:1;">0.00</span>
    </div>`).join('');

  const expenseRows = document.getElementById('shExpenseRows');
  function addExpenseRow() {
    const row = document.createElement('div');
    row.className = 'line-row';
    row.innerHTML = `
      <input class="sh-exp-desc" placeholder="الوصف" style="flex:2;">
      <select class="sh-exp-type" style="flex:1;"><option value="expense">مصروف</option><option value="purchase">مشتريات</option></select>
      <input class="sh-exp-amount mono" type="number" min="0" step="0.01" value="0" style="flex:1;">
      <button type="button" class="sh-exp-remove" style="flex:0;">✕</button>`;
    row.querySelector('.sh-exp-amount').addEventListener('input', updateTotals);
    row.querySelector('.sh-exp-remove').onclick = () => { row.remove(); updateTotals(); };
    expenseRows.appendChild(row);
  }
  document.getElementById('shAddExpenseBtn').onclick = addExpenseRow;

  function updateTotals() {
    let denomSum = 0;
    denomRows.querySelectorAll('.denom-qty-input').forEach((inp) => {
      const value = Number(inp.dataset.value);
      const qty = Number(inp.value) || 0;
      const lineTotal = value * qty;
      denomSum += lineTotal;
      inp.closest('.line-row').querySelector('.denom-line-total').textContent = lineTotal.toFixed(2);
    });
    document.getElementById('shDenomSum').textContent = denomSum.toFixed(2);

    let expenseSum = 0;
    expenseRows.querySelectorAll('.sh-exp-amount').forEach((inp) => { expenseSum += Number(inp.value) || 0; });
    document.getElementById('shExpenseSum').textContent = expenseSum.toFixed(2);

    const networkCounted = Number(document.getElementById('shNetworkCounted').value) || 0;
    const transfersAmount = Number(document.getElementById('shTransfersAmount').value) || 0;
    const totalCounted = denomSum + networkCounted + transfersAmount - expenseSum;
    document.getElementById('shTotalCounted').textContent = totalCounted.toFixed(2);
    return { denomSum, expenseSum, networkCounted, transfersAmount, totalCounted };
  }
  denomRows.querySelectorAll('.denom-qty-input').forEach((inp) => inp.addEventListener('input', updateTotals));
  document.getElementById('shNetworkCounted').addEventListener('input', updateTotals);
  document.getElementById('shTransfersAmount').addEventListener('input', updateTotals);
  updateTotals();

  // قراءات عدّاد الطرمبات (طلب J، محطة الوقود) — فقط لهذا النشاط، بلا أي تغيير لغير محطات
  // الوقود. يُفتح ويُغلَق على نفس الشفت (cashier_shifts) بلا أي مفهوم "شفت" مواز.
  if (companyCache?.business_type === 'fuel_station') await renderShiftFuelReadings(shift);

  document.getElementById('shCloseBtn').onclick = async () => {
    const denomValues = {};
    denomRows.querySelectorAll('.denom-qty-input').forEach((inp) => { denomValues[inp.dataset.value] = Number(inp.value) || 0; });
    const networkCounted = document.getElementById('shNetworkCounted').value;
    const transfersAmount = document.getElementById('shTransfersAmount').value;
    const note = document.getElementById('shCloseNote').value.trim();
    const msg = document.getElementById('shCloseMsg');
    if (networkCounted === '') { alert('أدخل مبلغ الشبكة الفعلي'); return; }
    const expenseItems = [...expenseRows.querySelectorAll('.line-row')].map((row) => ({
      description: row.querySelector('.sh-exp-desc').value.trim(),
      itemType: row.querySelector('.sh-exp-type').value,
      amount: parseFloat(row.querySelector('.sh-exp-amount').value) || 0,
    })).filter((it) => it.amount > 0);
    if (expenseItems.some((it) => !it.description)) { alert('يرجى إدخال وصف لكل بند مصروفات/مشتريات'); return; }
    if (!confirm('إغلاق الشفت نهائي ولا يمكن التراجع عنه. متابعة؟')) return;
    try {
      const closed = await Api.post(`/pos/shifts/${shift.id}/close`, {
        denominations: denomValues, networkCounted: parseFloat(networkCounted), transfersAmount: parseFloat(transfersAmount) || 0, expenseItems, note,
      });
      renderShiftReport(closed);
      refreshShiftsView();
    } catch (err) { msg.className = 'msg err'; msg.textContent = err.message; msg.style.display = 'block'; }
  };
}

function varianceColorOf(v) { return Number(v) === 0 ? 'var(--green)' : (Number(v) > 0 ? 'var(--blue)' : 'var(--stamp)'); }
function varianceLabelOf(v) { return Number(v) === 0 ? 'مطابق تماماً' : (Number(v) > 0 ? 'زيادة' : 'عجز'); }

const SHIFT_ITEM_TYPE_LABELS = { expense: 'مصروف', purchase: 'مشتريات' };
const SHIFT_CLASSIFICATION_LABELS = { awaiting_classification: 'بانتظار التصنيف', classified: 'مصنَّف' };
function renderShiftReport(shift) {
  const denominations = shift.denominations || {};
  const denomRowsHtml = Object.entries(denominations).filter(([, qty]) => Number(qty) > 0)
    .map(([value, qty]) => `<tr><td>فئة ${value} ر.س</td><td class="mono">${qty}</td><td class="mono">${(Number(value) * Number(qty)).toFixed(2)}</td></tr>`).join('')
    || '<tr><td colspan="3" class="empty-note">لا يوجد تفصيل فئات</td></tr>';
  const items = shift.expense_items || [];
  const classification = shift.expenseItemsClassification || [];
  const itemsRowsHtml = items.length
    ? items.map((it, idx) => {
        const cls = classification[idx];
        const clsHtml = cls
          ? `<span class="badge ${cls.status === 'classified' ? '' : 'warn'}">${SHIFT_CLASSIFICATION_LABELS[cls.status] || cls.status}${cls.status === 'classified' ? ' — ' + (cls.supervisor_name ? 'حُمِّل على ' + escapeHtml(cls.supervisor_name) : escapeHtml(cls.expense_account_code || '') + ' ' + escapeHtml(cls.expense_account_name || '')) : ''}</span>`
          : '';
        return `<tr><td>${escapeHtml(it.description)}</td><td>${SHIFT_ITEM_TYPE_LABELS[it.itemType] || it.itemType}</td><td class="mono">${money(it.amount)}</td><td>${clsHtml}</td></tr>`;
      }).join('')
    : '<tr><td colspan="4" class="empty-note">لا توجد بنود مصروفات أو مشتريات لهذا الشفت</td></tr>';
  const html = `
    <div class="printable-report">
      <h3 style="margin:0 0 4px 0;">تقرير تصفية شفت — ${escapeHtml(shift.cashier_name)}</h3>
      <div style="font-size:12px; color:var(--muted); margin-bottom:10px;">من ${new Date(shift.opened_at).toLocaleString('ar-SA')} إلى ${new Date(shift.closed_at).toLocaleString('ar-SA')}</div>

      <h3 style="font-size:13px; margin:10px 0 6px 0;">1. رصيد العهدة النقدية (الافتتاحي — للعرض فقط)</h3>
      <div class="stat-cards"><div class="stat-card"><div class="value mono">${money(shift.opening_float)}</div></div></div>

      <h3 style="font-size:13px; margin:14px 0 6px 0;">2. عدّ النقدية حسب الفئة</h3>
      <table><thead><tr><th>الفئة</th><th>العدد</th><th>الإجمالي</th></tr></thead><tbody>${denomRowsHtml}</tbody></table>

      <div class="stat-cards" style="margin-top:10px;">
        <div class="stat-card"><div class="label">3. الشبكة (فعلي)</div><div class="value mono">${money(shift.network_counted)}</div></div>
        <div class="stat-card"><div class="label">4. التحويلات البنكية</div><div class="value mono">${money(shift.transfers_amount)}</div></div>
      </div>

      <h3 style="font-size:13px; margin:14px 0 6px 0;">5. المصروفات والمشتريات (إجمالي ${money(shift.disbursements_total)})</h3>
      <table><thead><tr><th>الوصف</th><th>النوع</th><th>المبلغ</th><th>حالة التصنيف المحاسبي</th></tr></thead><tbody>${itemsRowsHtml}</tbody></table>

      <div class="stat-cards" style="margin-top:14px;">
        <div class="stat-card"><div class="label">6. الإجمالي (نقد + شبكة + تحويلات − مصروفات/مشتريات)</div><div class="value mono">${money(shift.counted_amount)}</div></div>
        <div class="stat-card"><div class="label">7. إجمالي المبيعات النقدية من النظام</div><div class="value mono">${money(shift.expected_amount)}</div></div>
        <div class="stat-card"><div class="label">8. الفارق</div><div class="value mono" style="color:${varianceColorOf(shift.variance)};">${money(shift.variance)} (${varianceLabelOf(shift.variance)})</div></div>
      </div>
      ${shift.note ? `<div style="font-size:12.5px; color:var(--muted); margin-top:10px;">ملاحظة: ${escapeHtml(shift.note)}</div>` : ''}
    </div>
    <button class="btn btn-outline" id="shReportPrintBtn" style="margin-top:10px;">طباعة</button>`;
  document.getElementById('countModalContent').innerHTML = html;
  document.getElementById('countModalOverlay').classList.add('open');
  document.getElementById('shReportPrintBtn').onclick = () => window.print();
}

async function renderShiftsHistory(cashierId) {
  const wrap = document.getElementById('shHistoryList');
  wrap.innerHTML = '<div class="empty-note">جارٍ التحميل...</div>';
  const shifts = await Api.get('/pos/shifts?cashierId=' + cashierId);
  const closed = shifts.filter((s) => s.status === 'closed');
  if (closed.length === 0) { wrap.innerHTML = '<div class="empty-note">لا توجد شفتات مغلقة بعد</div>'; return; }
  wrap.innerHTML = '';
  closed.forEach((s) => {
    const card = document.createElement('div');
    card.className = 'entry-card';
    card.innerHTML = `<div class="entry-head">
      <div class="eh-left"><span class="eh-date">${new Date(s.opened_at).toLocaleString('ar-SA')}</span><span class="eh-desc">إلى ${new Date(s.closed_at).toLocaleString('ar-SA')}</span></div>
      <span class="eh-total mono" style="color:${varianceColorOf(s.variance)};">${money(s.variance)}</span></div>`;
    card.querySelector('.entry-head').onclick = async () => {
      const detail = await Api.get('/pos/shifts/' + s.id);
      renderShiftReport(detail);
    };
    wrap.appendChild(card);
  });
}
