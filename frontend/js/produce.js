// خضار وفواكه وبهارات (طلب D) — الشاشات الجديدة فعلياً فقط: إعدادات الميزان/باركود الوزن،
// مشتريات نقدية سريعة من السوق (المرحلة 1)، وأوامر إعادة التعبئة/الوزن (المرحلة 2). كل شيء
// آخر (وحدات، قوائم أسعار، كشف حساب/تقادم العملاء، الهالك، الدفعات/الصلاحية، المزج عبر
// الوصفات) موجود أصلاً وعام تماماً منذ common-foundations — لا تكرار له هنا.

// ---------- إعدادات الميزان الإلكتروني وباركود الوزن/السعر ----------
async function renderProduceSettingsPanel() {
  const panel = document.getElementById('sp-produce-settings');
  const company = await Api.get('/settings/company');
  panel.innerHTML = `
    <div class="panel-header"><h2>الميزان الإلكتروني وباركود الوزن</h2></div>
    <div class="form-card" style="max-width:640px;">
      <h4 style="margin-top:0;">الميزان الإلكتروني (اختياري)</h4>
      <p style="color:var(--muted); font-size:12.5px; margin-top:-6px;">
        اتركه بلا منفذ ليعمل الكاشير بالوزن اليدوي فقط دون أي تأثير. يتطلب جهاز ميزان متصل عبر USB/Serial وتعريفه كمنفذ COM من نظام التشغيل.
      </p>
      <div class="field-row">
        <div class="field"><label>المنفذ (مثال: COM3)</label><input id="prdScalePort" value="${company.scale_port || ''}" placeholder="بلا — تعطيل"></div>
        <div class="field"><label>سرعة الاتصال (Baud)</label><input type="number" id="prdScaleBaud" value="${company.scale_baud_rate ?? 9600}"></div>
        <button class="btn" id="prdListPortsBtn" style="align-self:flex-end;">عرض المنافذ المتاحة</button>
      </div>
      <div id="prdPortsListMsg" class="msg" style="display:none;"></div>
      <h4>باركود الوزن/السعر (اختياري)</h4>
      <p style="color:var(--muted); font-size:12.5px; margin-top:-6px;">اصطلاح شائع لباركود EAN-13 يتضمن كود الصنف (رمز الصنف SKU) ووزنه أو سعره، يُطبَع على ملصق الصنف ويُفَكّ تلقائياً عند مسحه بنقطة البيع.</p>
      <div class="field-row" style="align-items:center;">
        <div class="field" style="flex:0 0 auto; display:flex; align-items:center; gap:8px; margin-bottom:0;">
          <input type="checkbox" id="prdWeightBarcodeEnabled" ${company.weight_barcode_enabled ? 'checked' : ''} style="width:auto;">
          <label style="margin-bottom:0;">تفعيل فك ترميز باركود الوزن/السعر</label>
        </div>
      </div>
      <div class="field-row">
        <div class="field"><label>البادئة (رقمان)</label><input id="prdWbPrefix" value="${company.weight_barcode_prefix || '20'}" maxlength="2"></div>
        <div class="field"><label>عدد خانات كود الصنف</label><input type="number" id="prdWbCodeDigits" value="${company.weight_barcode_code_digits ?? 5}"></div>
        <div class="field"><label>عدد خانات القيمة</label><input type="number" id="prdWbValueDigits" value="${company.weight_barcode_value_digits ?? 5}"></div>
        <div class="field"><label>نوع القيمة</label><select id="prdWbValueType">
          <option value="weight_grams" ${company.weight_barcode_value_type === 'weight_grams' ? 'selected' : ''}>وزن بالجرام</option>
          <option value="price_cents" ${company.weight_barcode_value_type === 'price_cents' ? 'selected' : ''}>سعر بالهللة</option>
        </select></div>
      </div>
      <button class="btn btn-blue" id="prdSaveSettingsBtn">حفظ</button>
      <div id="prdSettingsMsg" class="msg" style="display:none; margin-top:8px;"></div>
    </div>`;
  document.getElementById('prdListPortsBtn').onclick = async () => {
    const msg = document.getElementById('prdPortsListMsg');
    if (!window.electronScale) { msg.className = 'msg err'; msg.textContent = 'هذه الميزة متاحة فقط في نسخة سطح المكتب (Electron)'; msg.style.display = 'block'; return; }
    const ports = await window.electronScale.listPorts();
    msg.className = 'msg'; msg.style.display = 'block';
    msg.textContent = ports.length ? `المنافذ المتاحة: ${ports.join('، ')}` : 'لم يُعثر على أي منفذ — تأكد من توصيل الميزان';
  };
  document.getElementById('prdSaveSettingsBtn').onclick = async () => {
    const msg = document.getElementById('prdSettingsMsg');
    try {
      companyCache = await Api.put('/settings/produce', {
        scalePort: document.getElementById('prdScalePort').value.trim() || null,
        scaleBaudRate: parseInt(document.getElementById('prdScaleBaud').value, 10) || 9600,
        weightBarcodeEnabled: document.getElementById('prdWeightBarcodeEnabled').checked,
        weightBarcodePrefix: document.getElementById('prdWbPrefix').value.trim() || '20',
        weightBarcodeCodeDigits: parseInt(document.getElementById('prdWbCodeDigits').value, 10) || 5,
        weightBarcodeValueDigits: parseInt(document.getElementById('prdWbValueDigits').value, 10) || 5,
        weightBarcodeValueType: document.getElementById('prdWbValueType').value,
      });
      pcMsg(msg, true, 'تم حفظ الإعدادات');
    } catch (err) { pcMsg(msg, false, err.message); }
  };
}

// ---------- مشتريات نقدية سريعة من السوق ----------
// ليست مستنداً جديداً: نفس فاتورة المشتريات العادية (POST /purchase-invoices + /:id/post)
// تماماً، ببنود غير خاضعة للضريبة دوماً (لا فاتورة ضريبية حقيقية من بائع السوق) + علم تصنيف
// isCashMarketPurchase للتقارير، ثم تُسوّى فوراً نقداً من صندوق الكاشير عبر نفس نقطة سداد
// الموردين (routes/suppliers.js) بعد توسيعها هنا لتقبل النقدية (1000) لا البنك (1010) فقط.
let prdQcLines = [];
async function renderQuickCashPurchasePanel() {
  const panel = document.getElementById('sp-quick-cash-purchase');
  const [suppliers, items, cashiers, warehouses] = await Promise.all([
    Api.get('/suppliers'), pcLoadItems(), Api.get('/pos/cashiers'), pcLoadWarehouses(),
  ]);
  prdQcLines = [];
  panel.innerHTML = `
    <div class="panel-header"><h2>مشتريات نقدية سريعة من السوق</h2></div>
    <div class="form-card">
      <p style="color:var(--muted); font-size:12.5px; margin-top:-6px;">فاتورة مشتريات عادية بالكامل، بلا ضريبة (لا فاتورة ضريبية من بائع السوق)، تُسوَّى نقداً فوراً من صندوق الكاشير المحدَّد.</p>
      <div class="field-row">
        <div class="field" style="flex:2;"><label>المورّد/البائع</label><select id="qcSupplier">${suppliers.map((s) => `<option value="${s.id}">${escapeHtml(s.name)}</option>`).join('')}</select></div>
        <button class="btn" id="qcNewSupplierBtn" style="align-self:flex-end;">+ مورّد سريع</button>
        <div class="field"><label>التاريخ</label><input type="date" id="qcDate" value="${todayISO()}"></div>
      </div>
      <div class="field-row">
        <div class="field"><label>الصندوق/الكاشير (الذي دفع نقداً)</label><select id="qcCashier">${cashiers.map((c) => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join('')}</select></div>
        <div class="field"><label>المستودع</label><select id="qcWarehouse">${pcWarehouseOptionsHtml(warehouses)}</select></div>
      </div>
      <h4>الأصناف</h4>
      <div id="qcLinesWrap"></div>
      <button class="btn" id="qcAddLineBtn" style="margin-top:6px;">+ إضافة صنف</button>
      <div style="margin-top:12px; font-weight:700;">الإجمالي: <span id="qcTotal">0.00</span></div>
      <button class="btn btn-blue" id="qcSubmitBtn" style="margin-top:10px;">تسجيل وسداد فوري نقداً</button>
      <div id="qcMsg" class="msg" style="display:none; margin-top:8px;"></div>
    </div>`;
  const renderLines = () => {
    document.getElementById('qcLinesWrap').innerHTML = prdQcLines.map((l, i) => `
      <div class="field-row" data-qc-line="${i}">
        <div class="field" style="flex:2;"><select data-qc-item="${i}">${pcItemOptionsHtml(items, l.itemId)}</select></div>
        <div class="field"><input type="number" step="0.001" data-qc-qty="${i}" value="${l.qty}" placeholder="الكمية"></div>
        <div class="field"><input type="number" step="0.01" data-qc-cost="${i}" value="${l.unitCost}" placeholder="سعر الوحدة"></div>
        <button class="btn" data-qc-remove="${i}" style="align-self:flex-end; color:#B3261E;">حذف</button>
      </div>`).join('') || '<div style="color:var(--muted); font-size:12.5px;">لا أصناف بعد</div>';
    const recalcTotal = () => { document.getElementById('qcTotal').textContent = money(prdQcLines.reduce((s, l) => s + (Number(l.qty) || 0) * (Number(l.unitCost) || 0), 0)); };
    document.querySelectorAll('[data-qc-item]').forEach((el) => { el.onchange = () => { prdQcLines[Number(el.dataset.qcItem)].itemId = el.value; }; });
    document.querySelectorAll('[data-qc-qty]').forEach((el) => { el.oninput = () => { prdQcLines[Number(el.dataset.qcQty)].qty = parseFloat(el.value) || 0; recalcTotal(); }; });
    document.querySelectorAll('[data-qc-cost]').forEach((el) => { el.oninput = () => { prdQcLines[Number(el.dataset.qcCost)].unitCost = parseFloat(el.value) || 0; recalcTotal(); }; });
    document.querySelectorAll('[data-qc-remove]').forEach((el) => { el.onclick = () => { prdQcLines.splice(Number(el.dataset.qcRemove), 1); renderLines(); recalcTotal(); }; });
    recalcTotal();
  };
  renderLines();
  document.getElementById('qcAddLineBtn').onclick = () => { prdQcLines.push({ itemId: '', qty: 1, unitCost: 0 }); renderLines(); };
  document.getElementById('qcNewSupplierBtn').onclick = async () => {
    const name = prompt('اسم المورّد/البائع الجديد:');
    if (!name || !name.trim()) return;
    try {
      const created = await Api.post('/suppliers', { name: name.trim() });
      document.getElementById('qcSupplier').innerHTML += `<option value="${created.id}" selected>${escapeHtml(created.name)}</option>`;
    } catch (err) { alert(err.message); }
  };
  document.getElementById('qcSubmitBtn').onclick = async () => {
    const msg = document.getElementById('qcMsg');
    const supplierEntityId = document.getElementById('qcSupplier').value;
    const cashierId = document.getElementById('qcCashier').value;
    const warehouseId = document.getElementById('qcWarehouse').value;
    const invoiceDate = document.getElementById('qcDate').value;
    const lines = prdQcLines.filter((l) => l.itemId && l.qty > 0);
    if (!supplierEntityId) { pcMsg(msg, false, 'اختر المورّد/البائع'); return; }
    if (!cashierId) { pcMsg(msg, false, 'اختر الصندوق/الكاشير'); return; }
    if (!warehouseId) { pcMsg(msg, false, 'اختر المستودع'); return; }
    if (lines.length === 0) { pcMsg(msg, false, 'أضف صنفاً واحداً على الأقل'); return; }
    try {
      const invoice = await Api.post('/purchase-invoices', {
        supplierEntityId, invoiceDate, warehouseId, isCashMarketPurchase: true,
        lines: lines.map((l) => ({ itemId: l.itemId, qty: l.qty, unitCost: l.unitCost, taxStatus: 'exempt' })),
      });
      await Api.post(`/purchase-invoices/${invoice.id}/post`, {});
      const posted = await Api.get(`/purchase-invoices/${invoice.id}`);
      await Api.post(`/suppliers/${supplierEntityId}/payments`, {
        amount: posted.total, paymentAccountCode: '1000', cashierId, entryDate: invoiceDate,
        description: 'سداد فوري نقدي — مشتريات سريعة من السوق', allocations: [{ invoiceId: invoice.id, amount: posted.total }],
      });
      pcMsg(msg, true, `تم تسجيل وسداد المشتريات (${money(posted.total)}) نقداً بنجاح`);
      prdQcLines = []; renderLines();
    } catch (err) { pcMsg(msg, false, err.message); }
  };
}

// ---------- طباعة ملصق السعر/الباركود (المرحلة 2) ----------
// يعيد استخدام أنبوب الطباعة الصامتة الموجود أصلاً بالكامل (buildPrintDocument/openPrintWindow/
// window.electronPrint من pos.js) وطابعة ملصقات مُعَدَّة من الإعدادات، بلا أي محرك طباعة جديد.
// الرمز القابل للمسح هو نفس رمز QR المستخدم أصلاً في إيصالات الكاشير (مكتبة qrcodejs
// الموجودة أصلاً) بدل إضافة مكتبة باركود أحادي (1D) جديدة — يعمل مع أي قارئ ثنائي الأبعاد؛
// التوافق مع قارئ ليزري أحادي قديم يحتاج تأكيداً على جهاز العميل الفعلي (انظر التقرير النهائي).
function buildProduceLabelHtml(item, { weight, expiryDate, packDate } = {}) {
  const qr = qrCodeDataUrl(item.sku || item.barcode || item.id);
  return `
    <div style="text-align:center; padding:4px 0; border-bottom:1px dashed #000; margin-bottom:4px;">
      <div style="font-weight:700; font-size:13px;">${escapeHtml(item.name)}</div>
      ${weight ? `<div style="font-size:12px;">الوزن: ${Number(weight)} ${escapeHtml(item.unit || '')}</div>` : ''}
      <div style="font-size:14px; font-weight:700;">${money(weight ? Number(weight) * Number(item.price) : item.price)}</div>
      ${packDate ? `<div style="font-size:10px;">تاريخ التعبئة: ${escapeHtml(packDate)}</div>` : ''}
      ${expiryDate ? `<div style="font-size:10px;">الصلاحية حتى: ${escapeHtml(expiryDate)}</div>` : ''}
      ${qr ? `<img src="${qr}" style="width:28mm; height:28mm; margin-top:4px;">` : ''}
    </div>`;
}
async function printProduceLabel(item) {
  const weightStr = posItemIsWeightBased(item) ? prompt(`وزن هذا الملصق بـ${item.unit || 'كجم'} (اتركه فارغاً إن لم ينطبق):`, '') : null;
  const weight = weightStr ? parseFloat(weightStr) : null;
  const expiryDate = prompt('تاريخ الصلاحية (YYYY-MM-DD) — اختياري:', '') || null;
  const countStr = prompt('عدد الملصقات المطلوب طباعتها:', '1');
  const count = Math.max(1, parseInt(countStr, 10) || 1);
  const oneLabel = buildProduceLabelHtml(item, { weight, expiryDate, packDate: todayISO() });
  const body = Array(count).fill(oneLabel).join('');
  const deviceName = companyCache?.printer_label_name;
  if (window.electronPrint && deviceName) {
    try {
      await window.electronPrint.printHtml({ html: buildPrintDocument(body), deviceName, copies: 1, paperWidthSetting: companyCache?.printer_paper_width_mm });
      return;
    } catch (err) { alert(`تعذّرت الطباعة الصامتة: ${err.message} — ستُفتح نافذة طباعة يدوية بدلاً منها`); }
  }
  openPrintWindow(body);
}

// ---------- أوامر إعادة التعبئة/الوزن (المرحلة 2) ----------
// تحويل صنف جملة (كيس بهارات 25كجم) إلى عدة أحجام معبّأة في حدث واحد. ليست محركاً جديداً: كل
// بند يُنشئ أمر عمل حقيقي خاص به (بوصفته الخاصة) فور الإنشاء — الصرف الفعلي وإنهاء كل أمر (بما
// فيه توزيع هالك الوزن على الكمية الجيدة) يتمّان من شاشة أمر العمل الاعتيادية الموجودة أصلاً
// (زر "فتح" أدناه)؛ هذه الشاشة فقط لتجميع/تتبّع أوامر عمل التعبئة الناتجة عن نفس الكيس.
let prkLines = [];
async function renderPackingOrdersPanel() {
  const panel = document.getElementById('sp-packing-orders');
  panel.innerHTML = `
    <div class="panel-header"><h2>أوامر إعادة التعبئة/الوزن</h2></div>
    <div class="form-card">
      <h4 style="margin-top:0;">أمر تعبئة جديد</h4>
      <p style="color:var(--muted); font-size:12.5px; margin-top:-6px;">كل بند أدناه (حجم معبأة) يُنشئ أمر عمل خاصاً به تلقائياً — افتحه من قائمة الأوامر لصرف الكمية فعلياً ثم إنهائه (تُوزَّع كلفة أي هالك وزن تلقائياً على الكمية الجيدة المعبّأة).</p>
      <div class="field-row">
        <div class="field" style="flex:2;"><label>الصنف الجملة (المصدر)</label><select id="prkSourceItem"></select></div>
        <div class="field"><label>المستودع</label><select id="prkWarehouse"></select></div>
        <div class="field"><label>التاريخ</label><input type="date" id="prkDate" value="${todayISO()}"></div>
      </div>
      <div class="field"><label>ملاحظة</label><input id="prkNote"></div>
      <h4>الأحجام المعبّأة</h4>
      <div id="prkLinesWrap"></div>
      <button class="btn" id="prkAddLineBtn" style="margin-top:6px;">+ إضافة حجم تعبئة</button>
      <button class="btn btn-blue" id="prkSubmitBtn" style="margin-top:12px;">إنشاء أمر التعبئة</button>
      <div id="prkFormMsg" class="msg" style="display:none; margin-top:8px;"></div>
    </div>
    <div class="panel-header" style="padding:0 0 10px;"><h3 style="margin:0;">أوامر التعبئة</h3><button class="btn" id="prkRefreshBtn">تحديث</button></div>
    <table><thead><tr><th>الرقم</th><th>التاريخ</th><th>الصنف الجملة</th><th>عدد البنود</th><th></th></tr></thead><tbody id="prkDocsBody"></tbody></table>
    <div id="prkDetailWrap"></div>`;
  const [items, warehouses, boms] = await Promise.all([pcLoadItems(), pcLoadWarehouses(), Api.get('/inventory/boms')]);
  document.getElementById('prkSourceItem').innerHTML = pcItemOptionsHtml(items);
  document.getElementById('prkWarehouse').innerHTML = pcWarehouseOptionsHtml(warehouses);
  prkLines = [];
  const renderPrkLines = () => {
    const sourceItemId = document.getElementById('prkSourceItem').value;
    document.getElementById('prkLinesWrap').innerHTML = prkLines.map((l, i) => {
      const eligibleBoms = boms.filter((b) => b.lines.some((bl) => bl.component_item_id === sourceItemId));
      return `<div class="field-row" data-prk-line="${i}">
        <div class="field" style="flex:2;"><select data-prk-item="${i}">${pcItemOptionsHtml(items, l.outputItemId)}</select></div>
        <div class="field" style="flex:2;"><select data-prk-bom="${i}">${eligibleBoms.length ? eligibleBoms.map((b) => `<option value="${b.id}" ${b.id === l.bomId ? 'selected' : ''}>${escapeHtml(b.output_item_name)} — ${escapeHtml(b.name)}</option>`).join('') : '<option value="">لا توجد وصفة تستهلك هذا الصنف — أنشئ واحدة أولاً</option>'}</select></div>
        <div class="field"><input type="number" step="0.001" data-prk-qty="${i}" value="${l.plannedQty}" placeholder="الكمية المخططة"></div>
        <button class="btn" data-prk-remove="${i}" style="align-self:flex-end; color:#B3261E;">حذف</button>
      </div>`;
    }).join('') || '<div style="color:var(--muted); font-size:12.5px;">لا بنود بعد</div>';
    document.querySelectorAll('[data-prk-item]').forEach((el) => { el.onchange = () => { prkLines[Number(el.dataset.prkItem)].outputItemId = el.value; prkLines[Number(el.dataset.prkItem)].bomId = ''; renderPrkLines(); }; });
    document.querySelectorAll('[data-prk-bom]').forEach((el) => { el.onchange = () => { prkLines[Number(el.dataset.prkBom)].bomId = el.value; }; });
    document.querySelectorAll('[data-prk-qty]').forEach((el) => { el.oninput = () => { prkLines[Number(el.dataset.prkQty)].plannedQty = parseFloat(el.value) || 0; }; });
    document.querySelectorAll('[data-prk-remove]').forEach((el) => { el.onclick = () => { prkLines.splice(Number(el.dataset.prkRemove), 1); renderPrkLines(); }; });
  };
  document.getElementById('prkSourceItem').addEventListener('change', renderPrkLines);
  document.getElementById('prkAddLineBtn').onclick = () => { prkLines.push({ outputItemId: '', bomId: '', plannedQty: 1 }); renderPrkLines(); };
  renderPrkLines();
  document.getElementById('prkSubmitBtn').onclick = async () => {
    const msg = document.getElementById('prkFormMsg');
    const sourceItemId = document.getElementById('prkSourceItem').value;
    const sourceWarehouseId = document.getElementById('prkWarehouse').value;
    const lines = prkLines.filter((l) => l.outputItemId && l.bomId && l.plannedQty > 0);
    if (!sourceItemId || !sourceWarehouseId) { pcMsg(msg, false, 'اختر الصنف الجملة والمستودع'); return; }
    if (lines.length === 0) { pcMsg(msg, false, 'أضف بنداً واحداً على الأقل بوصفة صالحة'); return; }
    try {
      const created = await Api.post('/packing-orders', {
        sourceItemId, sourceWarehouseId, orderDate: document.getElementById('prkDate').value || todayISO(),
        note: document.getElementById('prkNote').value.trim() || undefined, lines,
      });
      pcMsg(msg, true, `تم إنشاء أمر التعبئة ${created.doc_no} بعدد ${created.lines.length} أمر عمل — افتح كل أمر لصرف الكمية وإنهائه`);
      prkLines = []; renderPrkLines();
      await loadPackingOrders();
    } catch (err) { pcMsg(msg, false, err.message); }
  };
  document.getElementById('prkRefreshBtn').onclick = loadPackingOrders;
  await loadPackingOrders();
}
async function loadPackingOrders() {
  const rows = await Api.get('/packing-orders');
  document.getElementById('prkDocsBody').innerHTML = rows.map((r) => `
    <tr><td>${escapeHtml(r.doc_no)}</td><td>${pcDash(r.order_date)}</td><td>${pcDash(r.source_item_name)}</td><td>${r.line_count}</td>
    <td><button class="btn" onclick="openPackingOrderDetail('${r.id}')">فتح</button></td></tr>`
  ).join('') || '<tr><td colspan="5" style="text-align:center; color:var(--muted);">لا توجد أوامر تعبئة</td></tr>';
}
async function openPackingOrderDetail(id) {
  const wrap = document.getElementById('prkDetailWrap');
  const [order] = await Promise.all([Api.get(`/packing-orders/${id}`), pcLoadItems()]);
  wrap.innerHTML = `
    <div class="form-card">
      <h4 style="margin-top:0;">${escapeHtml(order.doc_no)} — من ${escapeHtml(order.source_item_name)} (${escapeHtml(order.source_warehouse_name)})</h4>
      <table><thead><tr><th>الحجم المعبّأ</th><th>الوصفة</th><th>الكمية المخططة</th><th>أمر العمل</th><th>الحالة</th><th></th></tr></thead><tbody>
        ${order.lines.map((l) => `<tr><td>${escapeHtml(l.output_item_name)}</td><td>${escapeHtml(l.bom_name)}</td><td>${Number(l.planned_qty)}</td>
          <td>${pcDash(l.work_order_doc_no)}</td><td>${pcBadge(l.work_order_status)}</td>
          <td style="white-space:nowrap;">
            <button class="btn" onclick="openSettingsNode('work-orders').then(()=>setTimeout(()=>openWoDetail('${l.work_order_id}'),400))">فتح أمر العمل</button>
            <button class="btn" data-prk-label="${l.output_item_id}">طباعة ملصق</button>
          </td></tr>`).join('')}
      </tbody></table>
    </div>`;
  wrap.querySelectorAll('[data-prk-label]').forEach((btn) => {
    btn.onclick = () => { const item = cachedItems.find((i) => i.id === btn.dataset.prkLabel); if (item) printProduceLabel(item); };
  });
  wrap.scrollIntoView({ behavior: 'smooth', block: 'start' });
}
