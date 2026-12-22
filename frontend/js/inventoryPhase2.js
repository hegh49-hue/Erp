// شاشات المرحلة الثانية من "البنية التحتية المشتركة": الدفعات/الصلاحية، الأرقام التسلسلية،
// حجز المخزون الحقيقي، ومستندات الهالك. كلها تعيد استخدام مساعدات purchasing.js/sales.js
// العامة (pcItemOptionsHtml/pcWarehouseOptionsHtml/pcMsg/pcDash/pcRenderLineEditor/
// scCustomerOptionsHtml) بدل تكرارها.

// ---------------------------------------------------------------------------------------
// الدفعات والصلاحية (تخدم أيضاً الرولات/العبوات — نفس الجدول العام item_batches)
// ---------------------------------------------------------------------------------------
async function renderBatchesPanel() {
  const panel = document.getElementById('sp-inv-batches');
  const [items, warehouses] = await Promise.all([pcLoadItems(), pcLoadWarehouses()]);
  const batchItems = items.filter((i) => i.uses_batches);
  panel.innerHTML = `
    <div class="panel-header"><h2>الدفعات والصلاحية (والرولات/العبوات)</h2></div>
    <div class="form-card">
      <p style="color:var(--muted); margin-top:0;">لا تظهر هنا إلا الأصناف المفعَّل لها "يُدار بنظام الدفعات/الرولات" من بطاقة الصنف. البيع يختار الدفعة الأقرب انتهاءً تلقائياً (FEFO) ما لم تُحدَّد دفعة بعينها.</p>
      <div class="field-row">
        <div class="field"><label>الصنف</label><select id="batItem">${batchItems.length ? pcItemOptionsHtml(batchItems) : '<option value="">لا يوجد صنف مفعَّل لنظام الدفعات</option>'}</select></div>
        <div class="field"><label>المستودع</label><select id="batWarehouse">${pcWarehouseOptionsHtml(warehouses)}</select></div>
        <div class="field"><label>رقم الدفعة/الرول</label><input id="batNo" placeholder="مثال: B-1001"></div>
        <div class="field"><label>رقم اللوط (اختياري)</label><input id="batLot"></div>
      </div>
      <div class="field-row">
        <div class="field"><label>تاريخ الانتهاء (اختياري)</label><input type="date" id="batExpiry"></div>
        <div class="field"><label>الكمية الأصلية</label><input type="number" step="0.001" id="batQty" value="1"></div>
        <div class="field"><label>تكلفة الوحدة</label><input type="number" step="0.01" id="batCost" value="0"></div>
        <div class="field"><label>تاريخ الاستلام</label><input type="date" id="batDate" value="${todayISO()}"></div>
      </div>
      <button class="btn btn-blue" id="batAddBtn">استلام دفعة جديدة</button>
      <div id="batMsg" class="msg" style="display:none; margin-top:8px;"></div>
    </div>
    <div class="form-card">
      <div class="field-row"><div class="field"><label>عرض دفعات الصنف</label><select id="batViewItem">${batchItems.length ? pcItemOptionsHtml(batchItems) : '<option value="">—</option>'}</select></div></div>
      <table><thead><tr><th>رقم الدفعة</th><th>رقم اللوط</th><th>تاريخ الانتهاء</th><th>الكمية الأصلية</th><th>المتبقي</th><th>الحالة</th></tr></thead><tbody id="batTableBody"></tbody></table>
    </div>`;
  document.getElementById('batAddBtn').onclick = async () => {
    const msg = document.getElementById('batMsg');
    const itemId = document.getElementById('batItem').value;
    const warehouseId = document.getElementById('batWarehouse').value;
    const batchNo = document.getElementById('batNo').value.trim();
    if (!itemId || !warehouseId || !batchNo) { pcMsg(msg, false, 'الصنف والمستودع ورقم الدفعة مطلوبة'); return; }
    try {
      await Api.post('/units/batches', {
        itemId, warehouseId, batchNo, lotNumber: document.getElementById('batLot').value.trim() || undefined,
        expiryDate: document.getElementById('batExpiry').value || undefined,
        originalQty: parseFloat(document.getElementById('batQty').value) || 0,
        unitCost: parseFloat(document.getElementById('batCost').value) || 0,
        date: document.getElementById('batDate').value || todayISO(),
      });
      pcMsg(msg, true, 'تم استلام الدفعة بنجاح');
      document.getElementById('batNo').value = ''; document.getElementById('batLot').value = ''; document.getElementById('batExpiry').value = '';
      if (document.getElementById('batViewItem').value === itemId) await loadBatchesForItem(itemId);
    } catch (err) { pcMsg(msg, false, err.message); }
  };
  document.getElementById('batViewItem').onchange = (e) => loadBatchesForItem(e.target.value);
  if (batchItems[0]) { document.getElementById('batViewItem').value = batchItems[0].id; await loadBatchesForItem(batchItems[0].id); }
}
async function loadBatchesForItem(itemId) {
  const body = document.getElementById('batTableBody');
  if (!itemId) { body.innerHTML = ''; return; }
  const rows = await Api.get(`/units/batches/item/${itemId}`);
  body.innerHTML = rows.map((b) => `
    <tr><td>${escapeHtml(b.batch_no)}</td><td>${pcDash(b.lot_number)}</td><td>${pcDash(b.expiry_date)}</td>
    <td>${Number(b.original_qty)}</td><td>${Number(b.remaining_qty)}</td><td>${pcBadge(b.status === 'in_stock' ? (b.expiry_date && b.expiry_date < todayISO() ? 'expired' : 'in_stock') : b.status)}</td></tr>`
  ).join('') || '<tr><td colspan="6" style="text-align:center; color:var(--muted);">لا توجد دفعات لهذا الصنف</td></tr>';
}

// ---------------------------------------------------------------------------------------
// الأرقام التسلسلية
// ---------------------------------------------------------------------------------------
async function renderSerialsPanel() {
  const panel = document.getElementById('sp-inv-serials');
  const [items, warehouses] = await Promise.all([pcLoadItems(), pcLoadWarehouses()]);
  const serialItems = items.filter((i) => i.tracks_serials);
  panel.innerHTML = `
    <div class="panel-header"><h2>الأرقام التسلسلية</h2></div>
    <div class="form-card">
      <p style="color:var(--muted); margin-top:0;">لا تظهر هنا إلا الأصناف المفعَّل لها "يُدار بأرقام تسلسلية" من بطاقة الصنف.</p>
      <div class="field-row">
        <div class="field"><label>الصنف</label><select id="serItem">${serialItems.length ? pcItemOptionsHtml(serialItems) : '<option value="">لا يوجد صنف مفعَّل للأرقام التسلسلية</option>'}</select></div>
        <div class="field"><label>المستودع</label><select id="serWarehouse">${pcWarehouseOptionsHtml(warehouses)}</select></div>
        <div class="field"><label>تاريخ الشراء (اختياري)</label><input type="date" id="serPurchaseDate"></div>
        <div class="field"><label>الضمان حتى (اختياري)</label><input type="date" id="serWarranty"></div>
      </div>
      <div class="field"><label>الأرقام التسلسلية (رقم واحد في كل سطر — لتسجيل عدة وحدات دفعة واحدة)</label><textarea id="serNumbers" rows="3" placeholder="SN-0001&#10;SN-0002"></textarea></div>
      <button class="btn btn-blue" id="serAddBtn">تسجيل</button>
      <div id="serMsg" class="msg" style="display:none; margin-top:8px;"></div>
    </div>
    <div class="form-card">
      <div class="field-row"><div class="field"><label>بحث برقم تسلسلي</label><input id="serSearch" placeholder="اكتب جزءاً من الرقم..."></div><button class="btn" id="serSearchBtn" style="align-self:flex-end;">بحث</button></div>
      <table><thead><tr><th>الصنف</th><th>الرقم التسلسلي</th><th>المستودع</th><th>الحالة</th><th>تاريخ الشراء</th><th>الضمان حتى</th></tr></thead><tbody id="serTableBody"></tbody></table>
    </div>`;
  document.getElementById('serAddBtn').onclick = async () => {
    const msg = document.getElementById('serMsg');
    const itemId = document.getElementById('serItem').value;
    const warehouseId = document.getElementById('serWarehouse').value;
    const serialNos = document.getElementById('serNumbers').value.split('\n').map((s) => s.trim()).filter(Boolean);
    if (!itemId || serialNos.length === 0) { pcMsg(msg, false, 'الصنف وقائمة الأرقام التسلسلية مطلوبة'); return; }
    try {
      await Api.post('/serials/bulk', {
        itemId, warehouseId: warehouseId || undefined, serialNos,
        purchaseDate: document.getElementById('serPurchaseDate').value || undefined,
        warrantyUntil: document.getElementById('serWarranty').value || undefined,
      });
      pcMsg(msg, true, `تم تسجيل ${serialNos.length} رقماً تسلسلياً`);
      document.getElementById('serNumbers').value = '';
    } catch (err) { pcMsg(msg, false, err.message); }
  };
  document.getElementById('serSearchBtn').onclick = async () => {
    const q = document.getElementById('serSearch').value.trim();
    const rows = q ? await Api.get(`/serials/search?q=${encodeURIComponent(q)}`) : [];
    document.getElementById('serTableBody').innerHTML = rows.map((s) => `
      <tr><td>${escapeHtml(s.item_name)}</td><td class="mono">${escapeHtml(s.serial_no)}</td><td>${pcDash(s.warehouse_name)}</td>
      <td>${pcBadge(s.status)}</td><td>${pcDash(s.purchase_date)}</td><td>${pcDash(s.warranty_until)}</td></tr>`
    ).join('') || '<tr><td colspan="6" style="text-align:center; color:var(--muted);">اكتب جزءاً من الرقم للبحث</td></tr>';
  };
}

// ---------------------------------------------------------------------------------------
// حجز المخزون الحقيقي
// ---------------------------------------------------------------------------------------
async function renderStockReservationsPanel() {
  const panel = document.getElementById('sp-inv-reservations');
  const [items, warehouses, customers] = await Promise.all([pcLoadItems(), pcLoadWarehouses(), scLoadCustomers()]);
  panel.innerHTML = `
    <div class="panel-header"><h2>حجز المخزون</h2></div>
    <div class="form-card">
      <p style="color:var(--muted); margin-top:0;">المتاح للبيع = الرصيد − مجموع الحجوزات النشطة لغير صاحبها. يُحرَّر الحجز تلقائياً عند تسليم كامل الكمية لصاحبه (عبر الكاشير أو فاتورة من أمر بيع)، أو يدوياً من هنا.</p>
      <div class="field-row">
        <div class="field"><label>الصنف</label><select id="resItem">${pcItemOptionsHtml(items)}</select></div>
        <div class="field"><label>المستودع</label><select id="resWarehouse">${pcWarehouseOptionsHtml(warehouses)}</select></div>
        <div class="field"><label>الكمية</label><input type="number" step="0.001" id="resQty" value="1"></div>
        <div class="field"><label>محجوز لصالح (اختياري)</label><select id="resCustomer">${scCustomerOptionsHtml(customers).replace('اختر عميلاً...', '— بدون عميل محدد —')}</select></div>
        <div class="field"><label>مدة الحجز بالساعات (اختياري)</label><input type="number" id="resHoldHours" placeholder="الافتراضي من الإعدادات"></div>
      </div>
      <button class="btn btn-blue" id="resAddBtn">إنشاء حجز</button>
      <div id="resMsg" class="msg" style="display:none; margin-top:8px;"></div>
    </div>
    <div class="form-card">
      <div class="panel-header" style="padding:0 0 10px;"><h3 style="margin:0;">الحجوزات النشطة</h3><button class="btn" id="resRefreshBtn">تحديث</button></div>
      <table><thead><tr><th>الصنف</th><th>المستودع</th><th>الكمية</th><th>محجوز لصالح</th><th>ينتهي في</th><th></th></tr></thead><tbody id="resTableBody"></tbody></table>
    </div>`;
  document.getElementById('resAddBtn').onclick = async () => {
    const msg = document.getElementById('resMsg');
    try {
      await Api.post('/stock-reservations', {
        itemId: document.getElementById('resItem').value, warehouseId: document.getElementById('resWarehouse').value,
        qty: parseFloat(document.getElementById('resQty').value) || 0,
        heldForEntityId: document.getElementById('resCustomer').value || undefined,
        holdHours: document.getElementById('resHoldHours').value || undefined,
      });
      pcMsg(msg, true, 'تم إنشاء الحجز بنجاح');
      await loadActiveReservations();
    } catch (err) { pcMsg(msg, false, err.message); }
  };
  document.getElementById('resRefreshBtn').onclick = loadActiveReservations;
  await loadActiveReservations();
}
async function loadActiveReservations() {
  const rows = await Api.get('/stock-reservations');
  document.getElementById('resTableBody').innerHTML = rows.map((r) => `
    <tr><td>${escapeHtml(r.item_name)}</td><td>${escapeHtml(r.warehouse_name)}</td><td>${Number(r.qty)}</td>
    <td>${pcDash(r.held_for_name)}</td><td>${r.expires_at ? new Date(r.expires_at).toLocaleString('ar-SA') : '—'}</td>
    <td><button class="btn" onclick="releaseStockReservation('${r.id}')">تحرير</button></td></tr>`
  ).join('') || '<tr><td colspan="6" style="text-align:center; color:var(--muted);">لا توجد حجوزات نشطة</td></tr>';
}
async function releaseStockReservation(id) {
  if (!confirm('تحرير هذا الحجز؟')) return;
  try { await Api.post(`/stock-reservations/${id}/release`); await loadActiveReservations(); } catch (err) { alert(err.message); }
}

// ---------------------------------------------------------------------------------------
// مستندات الهالك والتلف
// ---------------------------------------------------------------------------------------
let wasteLines = [{ itemId: '', qty: 1 }];
async function renderWasteDocumentsPanel() {
  const panel = document.getElementById('sp-inv-waste');
  const [warehouses, reasons] = await Promise.all([pcLoadWarehouses(), Api.get('/waste/reasons')]);
  panel.innerHTML = `
    <div class="panel-header"><h2>مستندات الهالك والتلف</h2></div>
    <div class="form-card">
      <div class="field-row">
        <div class="field"><label>المستودع</label><select id="wstWarehouse">${pcWarehouseOptionsHtml(warehouses)}</select></div>
        <div class="field"><label>السبب</label><select id="wstReason">${reasons.map((r) => `<option value="${r.id}">${escapeHtml(r.label)}</option>`).join('')}</select></div>
        <div class="field"><label>التاريخ</label><input type="date" id="wstDate" value="${todayISO()}"></div>
        <div class="field"><label>سبب جديد (اختياري)</label><div style="display:flex; gap:6px;"><input id="wstNewReason" placeholder="أضف سبباً..."><button class="btn" id="wstAddReasonBtn" type="button">+</button></div></div>
      </div>
      <div class="field"><label>ملاحظات</label><input id="wstNote"></div>
      <table><thead><tr><th>الصنف</th><th>الكمية</th><th></th></tr></thead><tbody id="wstLinesBody"></tbody></table>
      <button type="button" class="btn" id="wstAddLineBtn">+ إضافة صنف</button>
      <div style="margin-top:12px;"><button class="btn btn-blue" id="wstSaveBtn">حفظ كمسودة</button></div>
      <div id="wstFormMsg" class="msg" style="display:none; margin-top:8px;"></div>
    </div>
    <div class="form-card">
      <div class="panel-header" style="padding:0 0 10px;"><h3 style="margin:0;">المستندات</h3><button class="btn" id="wstRefreshBtn">تحديث</button></div>
      <table><thead><tr><th>الرقم</th><th>التاريخ</th><th>المستودع</th><th>السبب</th><th>القيمة</th><th>الحالة</th><th></th></tr></thead><tbody id="wstDocsBody"></tbody></table>
    </div>`;
  const items = await pcLoadItems();
  wasteLines = [{ itemId: '', qty: 1 }];
  pcRenderLineEditor('wstLinesBody', wasteLines, items, {});
  document.getElementById('wstAddLineBtn').onclick = () => { wasteLines.push({ itemId: '', qty: 1 }); pcRenderLineEditor('wstLinesBody', wasteLines, items, {}); };
  document.getElementById('wstAddReasonBtn').onclick = async () => {
    const label = document.getElementById('wstNewReason').value.trim();
    if (!label) return;
    const created = await Api.post('/waste/reasons', { label });
    const reasonSelect = document.getElementById('wstReason');
    reasonSelect.innerHTML += `<option value="${created.id}">${escapeHtml(created.label)}</option>`;
    reasonSelect.value = created.id;
    document.getElementById('wstNewReason').value = '';
  };
  document.getElementById('wstSaveBtn').onclick = async () => {
    const msg = document.getElementById('wstFormMsg');
    const validLines = wasteLines.filter((l) => l.itemId && Number(l.qty) > 0).map((l) => ({ itemId: l.itemId, qty: l.qty }));
    if (validLines.length === 0) { pcMsg(msg, false, 'أضف صنفاً واحداً على الأقل'); return; }
    try {
      await Api.post('/waste', {
        docDate: document.getElementById('wstDate').value || todayISO(), warehouseId: document.getElementById('wstWarehouse').value,
        reasonId: document.getElementById('wstReason').value, note: document.getElementById('wstNote').value.trim() || undefined, lines: validLines,
      });
      pcMsg(msg, true, 'تم حفظ المستند كمسودة — رحّله من القائمة أدناه');
      wasteLines = [{ itemId: '', qty: 1 }];
      pcRenderLineEditor('wstLinesBody', wasteLines, items, {});
      await loadWasteDocs();
    } catch (err) { pcMsg(msg, false, err.message); }
  };
  document.getElementById('wstRefreshBtn').onclick = loadWasteDocs;
  await loadWasteDocs();
}
async function loadWasteDocs() {
  const rows = await Api.get('/waste');
  document.getElementById('wstDocsBody').innerHTML = rows.map((d) => `
    <tr><td>${escapeHtml(d.doc_no)}</td><td>${d.doc_date}</td><td>${escapeHtml(d.warehouse_name)}</td><td>${escapeHtml(d.reason_label)}</td>
    <td>${money(d.total_value)}</td><td>${pcBadge(d.status)}</td>
    <td>${d.status === 'draft' ? `<button class="btn" onclick="postWasteDocument('${d.id}')">ترحيل</button>` : ''}</td></tr>`
  ).join('') || '<tr><td colspan="7" style="text-align:center; color:var(--muted);">لا توجد مستندات</td></tr>';
}
async function postWasteDocument(id) {
  if (!confirm('ترحيل مستند الهالك؟ سيُخصم من المخزون ويُقيَّد محاسبياً ولا يمكن التراجع عنه إلا بصلاحية.')) return;
  try { await Api.post(`/waste/${id}/post`); await loadWasteDocs(); } catch (err) { alert(err.message); }
}
