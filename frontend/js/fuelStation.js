// شاشات محطة الوقود (طلب J) — خزانات ومعايرة، مضخات/طرمبات، قراءات العدّاد (ضمن لوحة الشفت
// في pos.js)، استلام الوايتات، والمطابقة اليومية للخزان. كل شاشة هنا واجهة رفيعة فوق مسارات
// backend/src/routes/fuelStation.js — لا منطق محاسبي أو تحويل وحدات جديد هنا إطلاقاً.

// ---------- قراءات عدّادات الطرمبات (مضمَّنة في لوحة الشفت الحالي، pos.js) ----------
async function renderShiftFuelReadings(shift) {
  const wrap = document.getElementById('shFuelReadings');
  if (!wrap) return;
  wrap.innerHTML = '<h3 style="font-size:13px; margin:0 0 8px 0;">قراءات عدّادات الطرمبات</h3><div class="empty-note">جارٍ التحميل...</div>';
  const [nozzles, allReadings] = await Promise.all([Api.get('/fuel/nozzles'), Api.get('/fuel/nozzle-readings')]);
  const openReadings = allReadings.filter((r) => r.closing_reading == null);
  const myOpenReadings = openReadings.filter((r) => r.cashier_shift_id === shift.id);
  const busyNozzleIds = new Set(openReadings.map((r) => r.nozzle_id));
  const availableNozzles = nozzles.filter((n) => !busyNozzleIds.has(n.id));
  wrap.innerHTML = `
    <h3 style="font-size:13px; margin:0 0 8px 0;">قراءات عدّادات الطرمبات (هذا الشفت)</h3>
    <table><thead><tr><th>الطرمبة</th><th>القراءة الافتتاحية</th><th>سعر اللتر</th><th>القراءة الختامية</th></tr></thead><tbody>
      ${myOpenReadings.length ? myOpenReadings.map((r) => `
        <tr data-reading-id="${r.id}" data-opening="${r.opening_reading}">
          <td>${escapeHtml(r.pump_code)} / ${escapeHtml(r.nozzle_code)}</td>
          <td class="mono">${Number(r.opening_reading).toFixed(3)}</td>
          <td class="mono">${Number(r.price_per_liter).toFixed(4)}</td>
          <td><input class="fuel-closing-input mono" type="number" step="0.001" placeholder="القراءة الختامية" style="width:110px;"> <button class="btn btn-sm fuel-close-btn">إغلاق</button></td>
        </tr>`).join('') : '<tr><td colspan="4" class="empty-note">لا توجد قراءات مفتوحة على هذا الشفت.</td></tr>'}
    </tbody></table>
    ${availableNozzles.length ? `
    <div class="field-row" style="margin-top:8px;">
      <div class="field"><label>فتح قراءة لطرمبة</label><select id="fuelOpenNozzle">${availableNozzles.map((n) => `<option value="${n.id}" data-price="${n.catalog_price}">${escapeHtml(n.pump_code)} / ${escapeHtml(n.code)} (${escapeHtml(n.fuel_item_name)})</option>`).join('')}</select></div>
      <div class="field"><label>القراءة الافتتاحية</label><input id="fuelOpenReading" type="number" step="0.001"></div>
      <div class="field"><label>سعر اللتر</label><input id="fuelOpenPrice" type="number" step="0.0001"></div>
      <button class="btn btn-outline btn-sm" id="fuelOpenBtn" style="align-self:flex-end;">فتح القراءة</button>
    </div>` : '<div class="empty-note" style="margin-top:8px;">لا توجد طرمبات متاحة لفتح قراءة جديدة (كلها مفتوحة حالياً على شفتات أخرى).</div>'}
    <div id="fuelReadingsMsg" class="msg" style="display:none; margin-top:6px;"></div>`;

  const nozzleSelect = document.getElementById('fuelOpenNozzle');
  if (nozzleSelect) {
    const priceInput = document.getElementById('fuelOpenPrice');
    const syncPrice = () => { priceInput.value = nozzleSelect.selectedOptions[0]?.dataset.price || ''; };
    nozzleSelect.addEventListener('change', syncPrice);
    syncPrice();
    document.getElementById('fuelOpenBtn').onclick = async () => {
      const msg = document.getElementById('fuelReadingsMsg');
      const nozzleId = nozzleSelect.value;
      const openingReading = parseFloat(document.getElementById('fuelOpenReading').value);
      const pricePerLiter = parseFloat(priceInput.value);
      if (!(openingReading >= 0)) { pcMsg(msg, false, 'أدخل القراءة الافتتاحية'); return; }
      if (!(pricePerLiter > 0)) { pcMsg(msg, false, 'أدخل سعر اللتر'); return; }
      try {
        await Api.post('/fuel/nozzle-readings/open', { cashierShiftId: shift.id, nozzleId, openingReading, pricePerLiter });
        pcMsg(msg, true, 'تم فتح القراءة');
        await renderShiftFuelReadings(shift);
        if (typeof populatePosFuelNozzleCache === 'function') { await populatePosFuelNozzleCache(); renderPosCart(); }
      } catch (err) { pcMsg(msg, false, err.message); }
    };
  }
  wrap.querySelectorAll('.fuel-close-btn').forEach((btn) => {
    btn.onclick = async () => {
      const row = btn.closest('tr');
      const readingId = row.dataset.readingId;
      const opening = Number(row.dataset.opening);
      const closingReading = parseFloat(row.querySelector('.fuel-closing-input').value);
      const msg = document.getElementById('fuelReadingsMsg');
      if (!(closingReading >= 0)) { pcMsg(msg, false, 'أدخل القراءة الختامية'); return; }
      let overrideReason;
      if (closingReading < opening) {
        overrideReason = (prompt('القراءة الختامية أقل من الافتتاحية — أدخل سبب التصحيح (يتطلب صلاحية):', '') || '').trim();
        if (!overrideReason) { pcMsg(msg, false, 'التصحيح يتطلب إدخال سبب'); return; }
      }
      try {
        await Api.post(`/fuel/nozzle-readings/${readingId}/close`, { closingReading, overrideReason: overrideReason || undefined });
        pcMsg(msg, true, 'تم إغلاق القراءة');
        await renderShiftFuelReadings(shift);
        if (typeof populatePosFuelNozzleCache === 'function') { await populatePosFuelNozzleCache(); renderPosCart(); }
      } catch (err) { pcMsg(msg, false, err.message); }
    };
  });
}

// ---------- الخزانات وجدول المعايرة ----------
async function renderFuelTanksPanel() {
  const container = document.getElementById('sp-fuel-tanks');
  await Promise.all([loadWarehouses(), loadItems()]);
  container.innerHTML = `
    <div class="panel-header"><h2>خزانات الوقود</h2></div>
    <div class="form-card">
      <h3>إضافة خزان جديد</h3>
      <div class="field-row">
        <div class="field"><label>المستودع (الخزان الفعلي)</label><select id="tankWarehouse">${warehouseOptionsHtml()}</select></div>
        <div class="field"><label>صنف الوقود</label><select id="tankFuelItem">${itemOptionsHtml(null, true)}</select></div>
      </div>
      <div class="field-row">
        <div class="field"><label>السعة (لتر)</label><input id="tankCapacity" type="number" min="0" step="1"></div>
        <div class="field"><label>نسبة التسامح المسموحة % (اختياري — تُدخلها المحطة)</label><input id="tankTolerance" type="number" min="0" step="0.01"></div>
      </div>
      <button class="btn btn-blue" id="tankAddBtn">إضافة الخزان</button>
      <div id="tankMsg" class="msg" style="display:none; margin-top:8px;"></div>
    </div>
    <div class="card" style="margin-top:12px;">
      <h4>الخزانات القائمة</h4>
      <div id="tankList">...جارِ التحميل</div>
    </div>
    <div class="card" style="margin-top:12px; display:none;" id="tankCalibCard"></div>`;
  document.getElementById('tankAddBtn').onclick = async () => {
    const msg = document.getElementById('tankMsg');
    const warehouseId = document.getElementById('tankWarehouse').value;
    const fuelItemId = document.getElementById('tankFuelItem').value;
    const capacityLiters = parseFloat(document.getElementById('tankCapacity').value) || 0;
    const toleranceRaw = document.getElementById('tankTolerance').value;
    if (!warehouseId || !fuelItemId) { pcMsg(msg, false, 'المستودع وصنف الوقود مطلوبان'); return; }
    try {
      await Api.post('/fuel/tanks', { warehouseId, fuelItemId, capacityLiters, tolerancePercent: toleranceRaw === '' ? undefined : parseFloat(toleranceRaw) });
      pcMsg(msg, true, 'تمت إضافة الخزان');
      document.getElementById('tankCapacity').value = ''; document.getElementById('tankTolerance').value = '';
      await loadFuelTanksList();
    } catch (err) { pcMsg(msg, false, err.message); }
  };
  await loadFuelTanksList();
}
async function loadFuelTanksList() {
  const tanks = await Api.get('/fuel/tanks');
  const list = document.getElementById('tankList');
  list.innerHTML = tanks.length === 0 ? '<p>لا توجد خزانات مسجَّلة.</p>' : `
    <table><thead><tr><th>المستودع</th><th>صنف الوقود</th><th>الرصيد الحالي (لتر)</th><th>متوسط التكلفة</th><th>السعة</th><th>نسبة التسامح %</th><th></th></tr></thead><tbody>
      ${tanks.map((t) => `<tr>
        <td>${escapeHtml(t.warehouse_name)}</td><td>${escapeHtml(t.fuel_item_name)}</td>
        <td class="mono">${Number(t.current_liters).toFixed(3)}</td><td class="mono">${Number(t.avg_cost).toFixed(4)}</td>
        <td class="mono">${pcDash(t.capacity_liters)}</td><td class="mono">${pcDash(t.tolerance_percent)}</td>
        <td><button class="btn btn-sm tank-calib-btn" data-tank-id="${t.id}" data-tank-name="${escapeHtml(t.warehouse_name)}">جدول المعايرة</button></td>
      </tr>`).join('')}
    </tbody></table>`;
  list.querySelectorAll('.tank-calib-btn').forEach((b) => { b.onclick = () => renderTankCalibration(b.dataset.tankId, b.dataset.tankName); });
}
async function renderTankCalibration(tankId, tankName) {
  const card = document.getElementById('tankCalibCard');
  card.style.display = 'block';
  card.innerHTML = '<div class="empty-note">...جارِ التحميل</div>';
  card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  const points = await Api.get(`/fuel/tanks/${tankId}/calibration`);
  card.innerHTML = `
    <h4>جدول معايرة الخزان: ${escapeHtml(tankName)}</h4>
    <p class="empty-note">كل نقطة (ارتفاع ⟶ لترات) تُدخلها المحطة — لا تُحسب ولا تُفترض من النظام. يُحسب ما بينها بالاستيفاء الخطي فقط.</p>
    <table><thead><tr><th>الارتفاع (سم)</th><th>اللترات</th><th></th></tr></thead><tbody>
      ${points.length ? points.map((p) => `<tr><td class="mono">${Number(p.height_cm).toFixed(1)}</td><td class="mono">${Number(p.liters).toFixed(1)}</td><td><button class="btn del-entry" data-calib-del="${p.id}">حذف</button></td></tr>`).join('') : '<tr><td colspan="3" class="empty-note">لا توجد نقاط معايرة بعد.</td></tr>'}
    </tbody></table>
    <div class="field-row" style="margin-top:8px;">
      <div class="field"><label>الارتفاع (سم)</label><input id="calibHeight" type="number" min="0" step="0.1"></div>
      <div class="field"><label>اللترات</label><input id="calibLiters" type="number" min="0" step="0.1"></div>
      <button class="btn btn-outline btn-sm" id="calibAddBtn" style="align-self:flex-end;">إضافة نقطة</button>
    </div>
    <div class="field" style="margin-top:8px;"><label>استيراد من إكسل (عمودان: الارتفاع، اللترات)</label><input id="calibImportFile" type="file" accept=".xlsx,.xls"></div>
    <div id="calibMsg" class="msg" style="display:none; margin-top:8px;"></div>`;
  document.getElementById('calibAddBtn').onclick = async () => {
    const msg = document.getElementById('calibMsg');
    const heightCm = parseFloat(document.getElementById('calibHeight').value);
    const liters = parseFloat(document.getElementById('calibLiters').value);
    if (!(heightCm >= 0) || !(liters >= 0)) { pcMsg(msg, false, 'أدخل ارتفاعاً ولترات صحيحة'); return; }
    try {
      await Api.post(`/fuel/tanks/${tankId}/calibration`, { heightCm, liters });
      pcMsg(msg, true, 'تمت الإضافة');
      await renderTankCalibration(tankId, tankName);
    } catch (err) { pcMsg(msg, false, err.message); }
  };
  card.querySelectorAll('[data-calib-del]').forEach((b) => {
    b.onclick = async () => { await Api.del(`/fuel/calibration/${b.dataset.calibDel}`); await renderTankCalibration(tankId, tankName); };
  });
  document.getElementById('calibImportFile').onchange = async (e) => {
    const file = e.target.files[0];
    const msg = document.getElementById('calibMsg');
    if (!file) return;
    try {
      const dataUrl = await fileToDataUrl(file);
      const result = await Api.post(`/fuel/tanks/${tankId}/calibration/import`, { fileDataBase64: dataUrl });
      e.target.value = '';
      pcMsg(msg, result.errors.length === 0, `تم استيراد ${result.points.length} نقطة` + (result.errors.length ? ` — أخطاء: ${result.errors.map((er) => `صف ${er.row}: ${er.message}`).join(' | ')}` : ''));
      await renderTankCalibration(tankId, tankName);
    } catch (err) { pcMsg(msg, false, err.message); }
  };
}

// ---------- المضخات والطرمبات ----------
async function renderFuelPumpsPanel() {
  const container = document.getElementById('sp-fuel-pumps');
  const tanks = await Api.get('/fuel/tanks');
  container.innerHTML = `
    <div class="panel-header"><h2>المضخات والطرمبات</h2></div>
    <div class="form-card">
      <h3>إضافة مضخة</h3>
      <div class="field-row">
        <div class="field"><label>رمز المضخة</label><input id="pumpCode"></div>
        <div class="field"><label>الاسم</label><input id="pumpName"></div>
        <button class="btn btn-blue" id="pumpAddBtn" style="align-self:flex-end;">إضافة</button>
      </div>
      <div id="pumpMsg" class="msg" style="display:none; margin-top:8px;"></div>
    </div>
    <div class="card" style="margin-top:12px;"><h4>المضخات</h4><div id="pumpList">...جارِ التحميل</div></div>
    <div class="form-card" style="margin-top:12px;">
      <h3>إضافة طرمبة (نوزل)</h3>
      <div class="field-row">
        <div class="field"><label>المضخة</label><select id="nozzlePump"></select></div>
        <div class="field"><label>الخزان</label><select id="nozzleTank">${tanks.map((t) => `<option value="${t.id}">${escapeHtml(t.warehouse_name)} (${escapeHtml(t.fuel_item_name)})</option>`).join('') || '<option value="">لا توجد خزانات — أضف واحداً أولاً</option>'}</select></div>
        <div class="field"><label>رمز الطرمبة</label><input id="nozzleCode"></div>
        <div class="field"><label>وصف (اختياري)</label><input id="nozzleLabel"></div>
      </div>
      <button class="btn btn-blue" id="nozzleAddBtn">إضافة الطرمبة</button>
      <div id="nozzleMsg" class="msg" style="display:none; margin-top:8px;"></div>
    </div>
    <div class="card" style="margin-top:12px;"><h4>الطرمبات</h4><div id="nozzleList">...جارِ التحميل</div></div>`;
  document.getElementById('pumpAddBtn').onclick = async () => {
    const msg = document.getElementById('pumpMsg');
    const code = document.getElementById('pumpCode').value.trim();
    const name = document.getElementById('pumpName').value.trim();
    if (!code || !name) { pcMsg(msg, false, 'رمز المضخة واسمها مطلوبان'); return; }
    try {
      await Api.post('/fuel/pumps', { code, name });
      pcMsg(msg, true, 'تمت الإضافة');
      document.getElementById('pumpCode').value = ''; document.getElementById('pumpName').value = '';
      await loadFuelPumpsAndNozzles();
    } catch (err) { pcMsg(msg, false, err.message); }
  };
  document.getElementById('nozzleAddBtn').onclick = async () => {
    const msg = document.getElementById('nozzleMsg');
    const pumpId = document.getElementById('nozzlePump').value;
    const tankId = document.getElementById('nozzleTank').value;
    const code = document.getElementById('nozzleCode').value.trim();
    const label = document.getElementById('nozzleLabel').value.trim();
    if (!pumpId || !tankId || !code) { pcMsg(msg, false, 'المضخة والخزان ورمز الطرمبة مطلوبة'); return; }
    try {
      await Api.post('/fuel/nozzles', { pumpId, tankId, code, label: label || undefined });
      pcMsg(msg, true, 'تمت إضافة الطرمبة');
      document.getElementById('nozzleCode').value = ''; document.getElementById('nozzleLabel').value = '';
      await loadFuelPumpsAndNozzles();
    } catch (err) { pcMsg(msg, false, err.message); }
  };
  await loadFuelPumpsAndNozzles();
}
async function loadFuelPumpsAndNozzles() {
  const [pumps, nozzles] = await Promise.all([Api.get('/fuel/pumps'), Api.get('/fuel/nozzles')]);
  document.getElementById('pumpList').innerHTML = pumps.length === 0 ? '<p>لا توجد مضخات مسجَّلة.</p>' : `
    <table><thead><tr><th>الرمز</th><th>الاسم</th></tr></thead><tbody>
      ${pumps.map((p) => `<tr><td class="mono">${escapeHtml(p.code)}</td><td>${escapeHtml(p.name)}</td></tr>`).join('')}
    </tbody></table>`;
  const nozzlePumpSelect = document.getElementById('nozzlePump');
  if (nozzlePumpSelect) nozzlePumpSelect.innerHTML = pumps.map((p) => `<option value="${p.id}">${escapeHtml(p.code)} - ${escapeHtml(p.name)}</option>`).join('') || '<option value="">لا توجد مضخات — أضف واحدة أولاً</option>';
  document.getElementById('nozzleList').innerHTML = nozzles.length === 0 ? '<p>لا توجد طرمبات مسجَّلة.</p>' : `
    <table><thead><tr><th>المضخة</th><th>الرمز</th><th>الوصف</th><th>الخزان</th><th>الوقود</th></tr></thead><tbody>
      ${nozzles.map((n) => `<tr><td class="mono">${escapeHtml(n.pump_code)}</td><td class="mono">${escapeHtml(n.code)}</td><td>${pcDash(n.label)}</td><td>${escapeHtml(n.tank_name)}</td><td>${escapeHtml(n.fuel_item_name)}</td></tr>`).join('')}
    </tbody></table>`;
}

// ---------- استلام الوايتات (Tanker receiving) ----------
async function renderFuelTankerReceiptsPanel() {
  const container = document.getElementById('sp-fuel-tanker-receipts');
  const [tanks, draftInvoices] = await Promise.all([Api.get('/fuel/tanks'), Api.get('/purchase-invoices?status=draft')]);
  container.innerHTML = `
    <div class="panel-header"><h2>استلام الوايتات</h2></div>
    <p class="empty-note">الخطوات: 1) أنشئ فاتورة مشتريات عادية (مسوَّدة) بصنف الوقود والكمية المفوترة من المورّد. 2) سجّل استلام الوايت هنا بقراءات العدّاد قبل/بعد التفريغ — يحسب النظام الكمية الفعلية المستلمة من جدول معايرة الخزان ويضبط كمية/تكلفة الاستلام فقط (دون تغيير مبلغ الفاتورة). 3) ارجع لشاشة المشتريات ورحّل الفاتورة عادياً — يُستهلك الضبط تلقائياً.</p>
    <div class="form-card">
      <h3>تسجيل استلام وايت جديد</h3>
      <div class="field-row">
        <div class="field"><label>الخزان</label><select id="trTank">${tanks.map((t) => `<option value="${t.id}">${escapeHtml(t.warehouse_name)} (${escapeHtml(t.fuel_item_name)})</option>`).join('') || '<option value="">لا توجد خزانات</option>'}</select></div>
        <div class="field"><label>فاتورة المشتريات (مسوَّدة)</label><select id="trInvoice">${draftInvoices.map((i) => `<option value="${i.id}">${escapeHtml(i.supplier_name)} — ${i.supplier_invoice_number || i.invoice_date}</option>`).join('') || '<option value="">لا توجد فواتير مسوَّدة — أنشئ واحدة أولاً</option>'}</select></div>
      </div>
      <div class="field" id="trLineWrap"><label>بند الفاتورة</label><select id="trLine"></select></div>
      <div class="field-row">
        <div class="field"><label>رقم الوايت</label><input id="trTankerNumber"></div>
        <div class="field"><label>اسم السائق</label><input id="trDriverName"></div>
      </div>
      <div class="field-row">
        <div class="field"><label>قراءة مقياس الخزان قبل التفريغ (سم)</label><input id="trGaugeBefore" type="number" min="0" step="0.1"></div>
        <div class="field"><label>قراءة مقياس الخزان بعد التفريغ (سم)</label><input id="trGaugeAfter" type="number" min="0" step="0.1"></div>
      </div>
      <div class="field-row">
        <div class="field"><label>الكثافة (اختياري)</label><input id="trDensity" type="number" min="0" step="0.001"></div>
        <div class="field"><label>الحرارة °م (اختياري)</label><input id="trTemperature" type="number" step="0.1"></div>
      </div>
      <button class="btn btn-blue" id="trSubmitBtn">تسجيل الاستلام</button>
      <div id="trMsg" class="msg" style="display:none; margin-top:8px;"></div>
    </div>
    <div class="card" style="margin-top:12px;"><h4>استلامات الوايتات المسجَّلة</h4><div id="trList">...جارِ التحميل</div></div>`;
  async function refreshLineOptions() {
    const invoiceId = document.getElementById('trInvoice').value;
    const lineSelect = document.getElementById('trLine');
    if (!invoiceId) { lineSelect.innerHTML = ''; return; }
    const invoice = await Api.get(`/purchase-invoices/${invoiceId}`);
    lineSelect.innerHTML = invoice.lines.map((l) => `<option value="${l.id}">${escapeHtml(l.item_name)} — ${l.qty} ${escapeHtml(l.unit)} @ ${l.unit_cost.toFixed(4)}</option>`).join('') || '<option value="">لا توجد بنود</option>';
  }
  document.getElementById('trInvoice').addEventListener('change', refreshLineOptions);
  await refreshLineOptions();
  document.getElementById('trSubmitBtn').onclick = async () => {
    const msg = document.getElementById('trMsg');
    const tankId = document.getElementById('trTank').value;
    const purchaseInvoiceId = document.getElementById('trInvoice').value;
    const purchaseInvoiceLineId = document.getElementById('trLine').value;
    const tankerNumber = document.getElementById('trTankerNumber').value.trim();
    const driverName = document.getElementById('trDriverName').value.trim();
    const gaugeBeforeCm = parseFloat(document.getElementById('trGaugeBefore').value);
    const gaugeAfterCm = parseFloat(document.getElementById('trGaugeAfter').value);
    const density = document.getElementById('trDensity').value ? parseFloat(document.getElementById('trDensity').value) : undefined;
    const temperatureC = document.getElementById('trTemperature').value ? parseFloat(document.getElementById('trTemperature').value) : undefined;
    if (!tankId || !purchaseInvoiceId || !purchaseInvoiceLineId) { pcMsg(msg, false, 'الخزان وفاتورة المشتريات وبندها مطلوبة'); return; }
    if (!(gaugeBeforeCm >= 0) || !(gaugeAfterCm >= 0)) { pcMsg(msg, false, 'أدخل قراءتَي المقياس قبل وبعد التفريغ'); return; }
    try {
      const result = await Api.post('/fuel/tanker-receipts', { tankId, tankerNumber: tankerNumber || undefined, driverName: driverName || undefined, purchaseInvoiceId, purchaseInvoiceLineId, gaugeBeforeCm, gaugeAfterCm, density, temperatureC });
      pcMsg(msg, true, `تم التسجيل — الكمية الفعلية المستلمة: ${Number(result.actual_received_liters).toFixed(3)} لتر (الفرق عن الفاتورة: ${Number(result.variance_liters).toFixed(3)} لتر). يمكنك الآن ترحيل فاتورة المشتريات.`);
      document.getElementById('trTankerNumber').value = ''; document.getElementById('trDriverName').value = '';
      document.getElementById('trGaugeBefore').value = ''; document.getElementById('trGaugeAfter').value = '';
      await loadFuelTankerReceiptsList();
    } catch (err) { pcMsg(msg, false, err.message); }
  };
  await loadFuelTankerReceiptsList();
}
async function loadFuelTankerReceiptsList() {
  const rows = await Api.get('/fuel/tanker-receipts');
  document.getElementById('trList').innerHTML = rows.length === 0 ? '<p>لا توجد استلامات مسجَّلة.</p>' : `
    <table><thead><tr><th>الخزان</th><th>المورّد</th><th>الفاتورة</th><th>رقم الوايت</th><th>المفوترة</th><th>الفعلية</th><th>الفرق</th><th>الحالة</th></tr></thead><tbody>
      ${rows.map((r) => `<tr>
        <td>${escapeHtml(r.tank_name)}</td><td>${pcDash(r.supplier_name)}</td><td>${pcDash(r.invoice_number)}</td><td>${pcDash(r.tanker_number)}</td>
        <td class="mono">${Number(r.invoiced_qty_liters).toFixed(3)}</td><td class="mono">${Number(r.actual_received_liters).toFixed(3)}</td>
        <td class="mono" style="color:${Number(r.variance_liters) === 0 ? 'inherit' : 'var(--stamp)'};">${Number(r.variance_liters).toFixed(3)}</td>
        <td>${r.status === 'posted' ? 'مُرحَّل' : 'مسوَّدة'}</td>
      </tr>`).join('')}
    </tbody></table>`;
}

// ---------- المطابقة اليومية للخزان ----------
async function renderFuelDailyGaugePanel() {
  const container = document.getElementById('sp-fuel-daily-gauge');
  const tanks = await Api.get('/fuel/tanks');
  container.innerHTML = `
    <div class="panel-header"><h2>المطابقة اليومية للخزان</h2></div>
    <div class="form-card">
      <div class="field-row">
        <div class="field"><label>الخزان</label><select id="dgTank">${tanks.map((t) => `<option value="${t.id}">${escapeHtml(t.warehouse_name)} (${escapeHtml(t.fuel_item_name)})</option>`).join('') || '<option value="">لا توجد خزانات</option>'}</select></div>
        <div class="field"><label>تاريخ المطابقة</label><input id="dgDate" type="date" value="${todayISO()}"></div>
      </div>
      <div class="field-row">
        <div class="field"><label>قراءة المقياس الافتتاحية (سم)</label><input id="dgOpeningCm" type="number" min="0" step="0.1"></div>
        <div class="field"><label>قراءة المقياس الختامية (سم)</label><input id="dgClosingCm" type="number" min="0" step="0.1"></div>
      </div>
      <div class="field-row">
        <button class="btn btn-outline" id="dgPreviewBtn">معاينة المطابقة</button>
        <button class="btn btn-blue" id="dgSaveBtn" disabled>حفظ المطابقة</button>
      </div>
      <div id="dgPreviewResult" style="margin-top:8px;"></div>
      <div id="dgMsg" class="msg" style="display:none; margin-top:8px;"></div>
    </div>
    <div class="card" style="margin-top:12px;"><h4>سجل المطابقات</h4><div id="dgList">...جارِ التحميل</div></div>`;
  let lastPreview = null;
  function renderPreview(p) {
    const wrap = document.getElementById('dgPreviewResult');
    wrap.innerHTML = `
      <div class="stat-cards">
        <div class="stat-card"><div class="label">المستلم خلال اليوم</div><div class="value mono">${Number(p.receivedLiters).toFixed(3)} لتر</div></div>
        <div class="stat-card"><div class="label">المباع بالعدّاد خلال اليوم</div><div class="value mono">${Number(p.meteredSalesLiters).toFixed(3)} لتر</div></div>
        <div class="stat-card"><div class="label">المتوقع ختامياً</div><div class="value mono">${Number(p.expectedClosingLiters).toFixed(3)} لتر</div></div>
        <div class="stat-card"><div class="label">الفرق الفعلي</div><div class="value mono" style="color:${p.toleranceExceeded ? 'var(--stamp)' : 'var(--green)'};">${Number(p.varianceLiters).toFixed(3)} لتر (${p.variancePercent != null ? Number(p.variancePercent).toFixed(2) + '%' : '—'})</div></div>
      </div>
      ${p.toleranceExceeded ? '<p class="msg err" style="display:block; margin-top:8px;">الفرق يتجاوز نسبة التسامح المحدَّدة لهذا الخزان — يحتاج اعتماد المدير عند الحفظ.</p>' : ''}`;
  }
  document.getElementById('dgPreviewBtn').onclick = async () => {
    const msg = document.getElementById('dgMsg');
    const tankId = document.getElementById('dgTank').value;
    const gaugeDate = document.getElementById('dgDate').value;
    const openingGaugeCm = parseFloat(document.getElementById('dgOpeningCm').value);
    const closingGaugeCm = parseFloat(document.getElementById('dgClosingCm').value);
    if (!tankId || !gaugeDate) { pcMsg(msg, false, 'الخزان وتاريخ المطابقة مطلوبان'); return; }
    if (!(openingGaugeCm >= 0) || !(closingGaugeCm >= 0)) { pcMsg(msg, false, 'أدخل قراءتَي المقياس الافتتاحية والختامية'); return; }
    try {
      lastPreview = await Api.post(`/fuel/tanks/${tankId}/daily-gauge/preview`, { gaugeDate, openingGaugeCm, closingGaugeCm });
      renderPreview(lastPreview);
      document.getElementById('dgSaveBtn').disabled = false;
      msg.style.display = 'none';
    } catch (err) { pcMsg(msg, false, err.message); }
  };
  document.getElementById('dgSaveBtn').onclick = async () => {
    const msg = document.getElementById('dgMsg');
    const tankId = document.getElementById('dgTank').value;
    const gaugeDate = document.getElementById('dgDate').value;
    const openingGaugeCm = parseFloat(document.getElementById('dgOpeningCm').value);
    const closingGaugeCm = parseFloat(document.getElementById('dgClosingCm').value);
    try {
      await Api.post(`/fuel/tanks/${tankId}/daily-gauge`, { gaugeDate, openingGaugeCm, closingGaugeCm });
      pcMsg(msg, true, 'تم حفظ المطابقة (بانتظار الاعتماد)');
      document.getElementById('dgSaveBtn').disabled = true;
      document.getElementById('dgPreviewResult').innerHTML = '';
      await loadFuelDailyGaugesList();
    } catch (err) { pcMsg(msg, false, err.message); }
  };
  await loadFuelDailyGaugesList();
}
async function loadFuelDailyGaugesList() {
  const rows = await Api.get('/fuel/daily-gauges');
  const list = document.getElementById('dgList');
  list.innerHTML = rows.length === 0 ? '<p>لا توجد مطابقات مسجَّلة.</p>' : `
    <table><thead><tr><th>التاريخ</th><th>الخزان</th><th>المستلم</th><th>المباع</th><th>المتوقع</th><th>الفرق</th><th>النسبة</th><th>الحالة</th><th></th></tr></thead><tbody>
      ${rows.map((r) => `<tr>
        <td>${pcDash(r.gauge_date)}</td><td>${escapeHtml(r.tank_name)}</td>
        <td class="mono">${Number(r.received_liters).toFixed(3)}</td><td class="mono">${Number(r.metered_sales_liters).toFixed(3)}</td>
        <td class="mono">${Number(r.expected_closing_liters).toFixed(3)}</td><td class="mono">${Number(r.variance_liters).toFixed(3)}</td>
        <td class="mono">${r.variance_percent != null ? Number(r.variance_percent).toFixed(2) + '%' : '—'}</td>
        <td>${r.status === 'approved' ? 'مُعتمَدة' : 'مسوَّدة'}</td>
        <td>${r.status === 'draft' ? `<button class="btn btn-sm dg-approve-btn" data-dg-id="${r.id}">اعتماد</button>` : ''}</td>
      </tr>`).join('')}
    </tbody></table>`;
  list.querySelectorAll('.dg-approve-btn').forEach((b) => {
    b.onclick = async () => {
      if (!confirm('اعتماد هذه المطابقة يُنشئ قيد تسوية مخزون فعلي بالفرق. متابعة؟')) return;
      try { await Api.post(`/fuel/daily-gauges/${b.dataset.dgId}/approve`); await loadFuelDailyGaugesList(); }
      catch (err) { alert(err.message); }
    };
  });
}
