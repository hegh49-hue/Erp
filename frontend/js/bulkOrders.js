// أوامر التجميع (مدارس/مصانع/شركات) — متجر الأقمشة والتفصيل، المرحلة الثانية. أمر جملة واحد
// لجهة واحدة يحمل عدة بنود (كل بند = مقاس/قياس فردي)، وكل بند يولّد أمر عمل تفصيل خاص به عبر
// backend/src/services/bulkOrders.js — انظر تعليق تلك الوحدة لتفصيل سبب هذا الاختيار المعماري.
const BO_STATUS_LABELS = { draft: 'مسودة', approved: 'معتمد', in_progress: 'قيد التنفيذ', completed: 'مكتمل', cancelled: 'ملغى' };
function boBadge(s) { return `<span class="badge">${escapeHtml(BO_STATUS_LABELS[s] || s || '')}</span>`; }

async function renderBulkOrdersPanel() {
  const panel = document.getElementById('sp-bulk-orders');
  panel.innerHTML = `
    <div class="panel-header"><h2>أوامر التجميع (مدارس/مصانع)</h2></div>
    <div class="form-card">
      <div class="field-row">
        <div class="field"><label>الحالة</label><select id="boStatusFilter"><option value="">الكل</option>${Object.keys(BO_STATUS_LABELS).map((k) => `<option value="${k}">${BO_STATUS_LABELS[k]}</option>`).join('')}</select></div>
        <button class="btn" id="boApplyFilterBtn" style="align-self:flex-end;">تطبيق</button>
        <button class="btn btn-blue" id="boNewBtn" style="align-self:flex-end; margin-right:auto;">+ أمر جملة جديد</button>
      </div>
      <div id="boListMsg" class="msg" style="display:none;"></div>
      <table><thead><tr><th>الرقم</th><th>الجهة</th><th>الحالة</th><th>عدد البنود</th><th>الإجمالي</th><th>المسلَّم</th><th></th></tr></thead><tbody id="boTableBody"></tbody></table>
    </div>
    <div id="boFormCard" class="form-card" style="display:none;"></div>`;
  document.getElementById('boApplyFilterBtn').onclick = loadBoList;
  document.getElementById('boNewBtn').onclick = () => openBoNewForm();
  await loadBoList();
}

async function loadBoList() {
  const params = new URLSearchParams();
  const status = document.getElementById('boStatusFilter').value; if (status) params.set('status', status);
  try {
    const rows = await Api.get('/bulk-orders' + (params.toString() ? '?' + params : ''));
    document.getElementById('boTableBody').innerHTML = rows.map((r) => `
      <tr><td>${escapeHtml(r.doc_no)}</td><td>${pcDash(r.customer_name)}</td><td>${boBadge(r.status)}</td>
      <td>${r.line_count}</td><td>${Number(r.total_qty)}</td><td>${Number(r.delivered_qty)}</td>
      <td><button class="btn" onclick="openBoDetail('${r.id}')">فتح</button></td></tr>`
    ).join('') || '<tr><td colspan="7" style="text-align:center; color:var(--muted);">لا توجد أوامر جملة</td></tr>';
  } catch (err) { pcMsg(document.getElementById('boListMsg'), false, err.message); }
}

function boLineRowHtml(line, idx, items) {
  return `<tr>
    <td><select data-bf="itemId" data-i="${idx}" style="min-width:150px;">${pcItemOptionsHtml(items, line.itemId)}</select></td>
    <td><input data-bf="personName" data-i="${idx}" value="${line.personName || ''}" placeholder="الاسم" style="width:110px;"></td>
    <td><input data-bf="sizeLabel" data-i="${idx}" value="${line.sizeLabel || ''}" placeholder="المقاس" style="width:80px;"></td>
    <td><input type="number" step="0.001" min="0" data-bf="qty" data-i="${idx}" value="${line.qty ?? 1}" style="width:70px;"></td>
    <td><input type="number" step="0.01" min="0" data-bf="unitPrice" data-i="${idx}" value="${line.unitPrice ?? ''}" style="width:85px;"></td>
    <td><input data-bf="personNote" data-i="${idx}" value="${line.personNote || ''}" placeholder="ملاحظة" style="width:110px;"></td>
    <td><button type="button" class="btn" data-boremove="${idx}" style="color:#B3261E;">حذف</button></td>
  </tr>`;
}
function boRenderLines(lines, items) {
  document.getElementById('boLinesBody').innerHTML = lines.map((l, i) => boLineRowHtml(l, i, items)).join('')
    || '<tr><td colspan="7" style="text-align:center; color:var(--muted);">لا توجد بنود بعد</td></tr>';
  document.getElementById('boLinesBody').querySelectorAll('[data-bf]').forEach((el) => {
    el.onchange = () => {
      const i = Number(el.dataset.i), f = el.dataset.bf;
      lines[i][f] = ['qty', 'unitPrice'].includes(f) ? Number(el.value) : el.value;
    };
  });
  document.getElementById('boLinesBody').querySelectorAll('[data-boremove]').forEach((el) => {
    el.onclick = () => { lines.splice(Number(el.dataset.boremove), 1); boRenderLines(lines, items); };
  });
}

async function openBoNewForm() {
  const card = document.getElementById('boFormCard');
  card.style.display = 'block';
  const [items, warehouses, customers] = await Promise.all([pcLoadItems(), pcLoadWarehouses(), scLoadCustomers()]);
  const lines = [];
  card.innerHTML = `
    <h3>أمر جملة جديد</h3>
    <div class="field-row">
      <div class="field" style="flex:2;"><label>الجهة (عميل)</label><select id="boCustomer">${scCustomerOptionsHtml(customers)}</select></div>
      <div class="field"><label>تاريخ الأمر</label><input type="date" id="boOrderDate" value="${new Date().toISOString().slice(0, 10)}"></div>
      <div class="field"><label>موعد التسليم</label><input type="date" id="boDueDate"></div>
    </div>
    <div class="field-row">
      <div class="field"><label>مستودع المصدر (المواد)</label><select id="boSourceWarehouse">${pcWarehouseOptionsHtml(warehouses)}</select></div>
      <div class="field"><label>مستودع الهدف (المنتج التام)</label><select id="boTargetWarehouse">${pcWarehouseOptionsHtml(warehouses)}</select></div>
    </div>
    <div class="field"><label>ملاحظات</label><input id="boNote"></div>
    <div class="field-row" style="margin-top:10px; align-items:flex-end;">
      <div class="field"><label>استيراد البنود من إكسل</label><input type="file" id="boImportFile" accept=".xlsx"></div>
      <button class="btn" id="boImportBtn">استيراد</button>
      <button class="btn" id="boAddLineBtn" style="margin-right:auto;">+ إضافة بند</button>
    </div>
    <div id="boImportMsg" class="msg" style="display:none; margin-top:6px;"></div>
    <table style="margin-top:8px;"><thead><tr><th>الصنف (نوع الملبس)</th><th>الاسم</th><th>المقاس</th><th>الكمية</th><th>سعر الوحدة</th><th>ملاحظة</th><th></th></tr></thead><tbody id="boLinesBody"></tbody></table>
    <div style="margin-top:12px; display:flex; gap:8px;"><button class="btn btn-blue" id="boSaveBtn">حفظ</button><button class="btn" id="boCancelFormBtn">إغلاق</button></div>
    <div id="boFormMsg" class="msg" style="display:none; margin-top:8px;"></div>`;
  boRenderLines(lines, items);
  document.getElementById('boCancelFormBtn').onclick = () => { card.style.display = 'none'; card.innerHTML = ''; };
  document.getElementById('boAddLineBtn').onclick = () => { lines.push({ qty: 1 }); boRenderLines(lines, items); };
  document.getElementById('boImportBtn').onclick = async () => {
    const input = document.getElementById('boImportFile');
    const file = input.files[0];
    const msg = document.getElementById('boImportMsg');
    if (!file) { pcMsg(msg, false, 'اختر ملف إكسل أولاً'); return; }
    try {
      const dataUrl = await fileToDataUrl(file);
      const result = await Api.post('/bulk-orders/import-lines', { fileDataBase64: dataUrl });
      result.lines.forEach((l) => lines.push({ itemId: l.itemId, qty: l.qty, unitPrice: l.unitPrice, sizeLabel: l.sizeLabel, personName: l.personName, personNote: l.personNote }));
      boRenderLines(lines, items);
      input.value = '';
      if (result.errors.length > 0) pcMsg(msg, false, `تم استيراد ${result.lines.length} بند — أخطاء: ${result.errors.map((e) => `صف ${e.row}: ${e.message}`).join(' | ')}`);
      else pcMsg(msg, true, `تم استيراد ${result.lines.length} بند بنجاح`);
    } catch (err) { pcMsg(msg, false, err.message); }
  };
  document.getElementById('boSaveBtn').onclick = async () => {
    const msg = document.getElementById('boFormMsg');
    const customerEntityId = document.getElementById('boCustomer').value;
    if (!customerEntityId) { pcMsg(msg, false, 'اختر الجهة (العميل)'); return; }
    if (lines.length === 0 || lines.some((l) => !l.itemId || !(l.qty > 0))) { pcMsg(msg, false, 'أضف بنداً واحداً على الأقل، وتأكد من اختيار الصنف وكمية صحيحة لكل بند'); return; }
    try {
      const created = await Api.post('/bulk-orders', {
        customerEntityId, orderDate: document.getElementById('boOrderDate').value || undefined, dueDate: document.getElementById('boDueDate').value || undefined,
        sourceWarehouseId: document.getElementById('boSourceWarehouse').value || undefined, targetWarehouseId: document.getElementById('boTargetWarehouse').value || undefined,
        note: document.getElementById('boNote').value.trim() || undefined, lines,
      });
      pcMsg(msg, true, `تم إنشاء أمر الجملة ${created.doc_no}`);
      await loadBoList();
      setTimeout(() => openBoDetail(created.id), 600);
    } catch (err) { pcMsg(msg, false, err.message); }
  };
}

async function renderBoInvoiceForm(wrap, id) {
  const cashiers = await Api.get('/sales-invoices/cashiers');
  wrap.innerHTML = `
    <div class="form-card" style="margin-top:0;">
      <h4 style="margin-top:0;">فاتورة للكميات المسلَّمة وغير المفوتَرة بعد</h4>
      <div class="field-row">
        <div class="field"><label>الصندوق/الكاشير المسؤول محاسبياً</label><select id="boInvCashier">${cashiers.map((c) => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join('')}</select></div>
        <div class="field"><label>طريقة الدفع</label><select id="boInvPayMethod"><option value="credit_customer">آجل على الجهة</option><option value="cash">نقدي</option></select></div>
        <button class="btn btn-blue" id="boInvSubmitBtn" style="align-self:flex-end;">إصدار الفاتورة</button>
      </div>
      <div id="boInvMsg" class="msg" style="display:none; margin-top:6px;"></div>
    </div>`;
  document.getElementById('boInvSubmitBtn').onclick = async () => {
    const msg = document.getElementById('boInvMsg');
    const cashierId = document.getElementById('boInvCashier').value;
    if (!cashierId) { pcMsg(msg, false, 'اختر الصندوق/الكاشير'); return; }
    const payMethod = document.getElementById('boInvPayMethod').value;
    try {
      const inv = await Api.post(`/bulk-orders/${id}/invoice`, { cashierId, payMethod, payMethodLabel: payMethod === 'cash' ? 'نقدي' : 'آجل' });
      pcMsg(msg, true, `تم إصدار الفاتورة رقم ${inv.number} بإجمالي ${money(inv.total)}`);
      await loadBoList(); setTimeout(() => openBoDetail(id), 600);
    } catch (err) { pcMsg(msg, false, err.message); }
  };
}

async function openBoDetail(id) {
  const card = document.getElementById('boFormCard');
  card.style.display = 'block';
  const bulkOrder = await Api.get(`/bulk-orders/${id}`);
  const c = bulkOrder.consumption || {};
  card.innerHTML = `
    <div class="panel-header" style="padding:0 0 10px;"><h3 style="margin:0;">${escapeHtml(bulkOrder.doc_no)} — ${escapeHtml(bulkOrder.customer_name)} ${boBadge(bulkOrder.status)}</h3></div>
    <p style="color:var(--muted); font-size:12.5px;">استهلاك المواد: مخطط ${money(c.planned_material_cost)} — فعلي ${money(c.actual_material_cost)} | العمالة: مخطط ${money(c.planned_labor_cost)} — فعلي ${money(c.actual_labor_cost)}</p>
    <div style="display:flex; gap:8px; margin:10px 0;">
      ${bulkOrder.status === 'draft' ? `<button class="btn btn-blue" id="boApproveBtn">اعتماد وتوليد أوامر الإنتاج</button>` : ''}
    </div>
    <div id="boInvoiceWrap"></div>
    <table><thead><tr><th>الصنف</th><th>الاسم</th><th>المقاس</th><th>الكمية</th><th>المسلَّم</th><th>المفوتَر</th><th>أوامر العمل</th></tr></thead><tbody>
      ${bulkOrder.lines.map((l) => `
        <tr>
          <td>${escapeHtml(l.item_name)}</td><td>${pcDash(l.person_name)}</td><td>${pcDash(l.size_label)}</td>
          <td>${Number(l.qty)}</td><td>${Number(l.delivered_qty)}</td><td>${Number(l.invoiced_qty)}</td>
          <td>
            ${l.workOrders.map((w) => `
              <div style="margin-bottom:4px;">${escapeHtml(w.doc_no)} ${pcBadge(w.status)} (${pcDash(w.stage_label)})
                ${!['completed', 'cancelled'].includes(w.status) ? `<button class="btn" data-bocompletewo="${w.id}" style="font-size:11px; padding:2px 6px;">إنهاء الدفعة</button>` : ''}
              </div>`).join('')}
            ${Number(l.delivered_qty) < Number(l.qty) && bulkOrder.status !== 'draft' ? `<button class="btn" data-boaddbatch="${l.id}" style="font-size:11px; padding:2px 6px;">دفعة إضافية</button>` : ''}
          </td>
        </tr>`).join('')}
    </tbody></table>
    <div id="boDetailMsg" class="msg" style="display:none; margin-top:8px;"></div>
    <button class="btn" id="boCloseDetailBtn" style="margin-top:10px;">إغلاق</button>`;
  const msg = () => document.getElementById('boDetailMsg');
  document.getElementById('boCloseDetailBtn').onclick = () => { card.style.display = 'none'; card.innerHTML = ''; };
  if (document.getElementById('boApproveBtn')) document.getElementById('boApproveBtn').onclick = async () => {
    try { await Api.post(`/bulk-orders/${id}/approve`); pcMsg(msg(), true, 'تم الاعتماد وتوليد أوامر العمل'); await loadBoList(); setTimeout(() => openBoDetail(id), 600); } catch (err) { pcMsg(msg(), false, err.message); }
  };
  if (['approved', 'in_progress', 'completed'].includes(bulkOrder.status) && bulkOrder.lines.some((l) => Number(l.delivered_qty) > Number(l.invoiced_qty))) {
    await renderBoInvoiceForm(document.getElementById('boInvoiceWrap'), id);
  }
  card.querySelectorAll('[data-boaddbatch]').forEach((btn) => {
    btn.onclick = async () => {
      const qty = prompt('كمية الدفعة الإضافية؟');
      if (!qty || !(parseFloat(qty) > 0)) return;
      try { await Api.post(`/bulk-orders/lines/${btn.dataset.boaddbatch}/batch`, { qty: parseFloat(qty) }); pcMsg(msg(), true, 'تم إنشاء أمر عمل للدفعة الإضافية'); setTimeout(() => openBoDetail(id), 600); } catch (err) { pcMsg(msg(), false, err.message); }
    };
  });
  card.querySelectorAll('[data-bocompletewo]').forEach((btn) => {
    btn.onclick = async () => {
      const producedQty = prompt('الكمية المنتَجة فعلياً؟');
      if (producedQty === null || !(parseFloat(producedQty) >= 0)) return;
      const wasteQty = prompt('كمية الهالك؟ (اختياري)', '0');
      try {
        await Api.post(`/bulk-orders/work-orders/${btn.dataset.bocompletewo}/complete`, { producedQty: parseFloat(producedQty) || 0, wasteQty: parseFloat(wasteQty) || 0 });
        pcMsg(msg(), true, 'تم إنهاء الدفعة'); setTimeout(() => openBoDetail(id), 600);
      } catch (err) { pcMsg(msg(), false, err.message); }
    };
  });
}
