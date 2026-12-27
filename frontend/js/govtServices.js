// مكتب خدمات وتعقيب معاملات (طلب G)، المرحلة 1 — شاشات الإعدادات/التشغيل. يعيد استخدام
// pcMsg/pcDash/pcBadge/scCustomerOptionsHtml/woEmployeeOptionsHtml/depCashierOptionsHtml/
// accountOptionsHtml الموجودة أصلاً بدل اختراع نسخ جديدة منها.
function govMsg(el, ok, text) { el.className = 'msg ' + (ok ? 'ok' : 'err'); el.textContent = (ok ? '✓ ' : '') + text; el.style.display = 'block'; }
function govDash(v) { return v == null || v === '' ? '—' : escapeHtml(String(v)); }
const GOVT_TAX_LABELS = { taxable: 'خاضع (15%)', zero_rated: 'نسبة صفرية', exempt: 'معفى', out_of_scope: 'خارج النطاق' };
function govTaxOptionsHtml(selected) {
  return Object.entries(GOVT_TAX_LABELS).map(([k, l]) => `<option value="${k}" ${k === selected ? 'selected' : ''}>${l}</option>`).join('');
}

// ---------- كتالوج الخدمات ----------
async function renderGovtCatalogPanel() {
  const panel = document.getElementById('sp-govt-catalog');
  await loadAccounts();
  panel.innerHTML = `
    <div class="panel-header"><h2>كتالوج الخدمات</h2></div>
    <div class="form-card">
      <h3>خدمة جديدة</h3>
      <div class="field-row">
        <div class="field"><label>الرمز</label><input id="govCatCode" placeholder="residency-renewal"></div>
        <div class="field" style="flex:2;"><label>الاسم</label><input id="govCatName" placeholder="تجديد إقامة"></div>
      </div>
      <div class="field-row">
        <div class="field"><label>حساب رسم المكتب</label><select id="govCatOfficeAccount">${accountOptionsHtml('')}</select></div>
        <div class="field"><label>المعاملة الضريبية (رسم المكتب)</label><select id="govCatOfficeTax">${govTaxOptionsHtml('taxable')}</select></div>
        <div class="field"><label>قيمة افتراضية (اختياري)</label><input type="number" step="0.01" id="govCatOfficeDefault"></div>
      </div>
      <div class="field-row">
        <div class="field"><label><input type="checkbox" id="govCatHasGovtFee" checked> لهذه الخدمة رسم جهة حكومية</label></div>
        <div class="field"><label>حساب الرسم الحكومي (الذمم بالنيابة)</label><select id="govCatGovtAccount">${accountOptionsHtml('')}</select></div>
        <div class="field"><label>المعاملة الضريبية (الرسم الحكومي)</label><select id="govCatGovtTax">${govTaxOptionsHtml('out_of_scope')}</select></div>
      </div>
      <button class="btn btn-blue" id="govCatSaveBtn">حفظ</button>
      <div class="msg" id="govCatMsg" style="display:none;"></div>
    </div>
    <div class="form-card">
      <table><thead><tr><th>الرمز</th><th>الاسم</th><th>رسم المكتب</th><th>رسم حكومي؟</th><th>نشِط</th></tr></thead><tbody id="govCatTableBody"></tbody></table>
    </div>`;

  document.getElementById('govCatSaveBtn').onclick = async () => {
    const msg = document.getElementById('govCatMsg');
    try {
      await Api.post('/govt-services/catalog', {
        code: document.getElementById('govCatCode').value.trim(),
        name: document.getElementById('govCatName').value.trim(),
        officeFeeAccountId: document.getElementById('govCatOfficeAccount').value || null,
        officeFeeTaxTreatment: document.getElementById('govCatOfficeTax').value,
        officeFeeDefaultAmount: Number(document.getElementById('govCatOfficeDefault').value) || null,
        hasGovtFee: document.getElementById('govCatHasGovtFee').checked,
        govtFeeAccountId: document.getElementById('govCatGovtAccount').value || null,
        govtFeeTaxTreatment: document.getElementById('govCatGovtTax').value,
      });
      govMsg(msg, true, 'تم حفظ الخدمة');
      renderGovtCatalogPanel();
    } catch (err) { govMsg(msg, false, err.message); }
  };

  const rows = await Api.get('/govt-services/catalog');
  document.getElementById('govCatTableBody').innerHTML = rows.map((r) => `
    <tr><td>${govDash(r.code)}</td><td>${govDash(r.name)}</td><td>${GOVT_TAX_LABELS[r.office_fee_tax_treatment] || ''}${r.office_fee_default_amount ? ' (' + r.office_fee_default_amount + ')' : ''}</td>
    <td>${r.has_govt_fee ? 'نعم' : 'لا'}</td><td>${r.is_active ? 'نعم' : 'لا'}</td></tr>`
  ).join('') || '<tr><td colspan="5" style="text-align:center; color:var(--muted);">لا توجد خدمات بعد</td></tr>';
}

async function govtServiceOptionsHtml(selected) {
  const rows = await Api.get('/govt-services/catalog');
  return '<option value="">اختر خدمة...</option>' + rows.filter((r) => r.is_active).map((r) => `<option value="${r.id}" data-default="${r.office_fee_default_amount || ''}" data-hasgovtfee="${r.has_govt_fee}" ${r.id === selected ? 'selected' : ''}>${escapeHtml(r.name)} (${escapeHtml(r.code)})</option>`).join('');
}

// ---------- المعاملات ----------
async function renderGovtTransactionsPanel() {
  const panel = document.getElementById('sp-govt-transactions');
  panel.innerHTML = `
    <div class="panel-header"><h2>المعاملات</h2></div>
    <div class="form-card">
      <div class="field-row">
        <div class="field"><label>الحالة</label><select id="govTxnStatusFilter"><option value="">الكل</option><option value="draft">مسودة</option><option value="approved">معتمد</option><option value="in_progress">قيد التنفيذ</option><option value="completed">مكتمل</option><option value="cancelled">ملغى</option></select></div>
        <button class="btn" id="govTxnFilterBtn" style="align-self:flex-end;">تطبيق</button>
        <button class="btn btn-blue" id="govTxnNewBtn" style="align-self:flex-end; margin-right:auto;">+ معاملة جديدة</button>
      </div>
      <table><thead><tr><th>الرقم</th><th>الخدمة</th><th>العميل</th><th>المعقّب</th><th>المرحلة</th><th>الحالة</th><th></th></tr></thead><tbody id="govTxnTableBody"></tbody></table>
    </div>
    <div id="govTxnFormCard" class="form-card" style="display:none;"></div>
    <div id="govTxnDetailCard" class="form-card" style="display:none;"></div>`;

  document.getElementById('govTxnFilterBtn').onclick = loadGovTxnList;
  document.getElementById('govTxnNewBtn').onclick = openGovTxnNewForm;
  await loadGovTxnList();
}

async function loadGovTxnList() {
  const status = document.getElementById('govTxnStatusFilter').value;
  const rows = await Api.get('/govt-services/transactions' + (status ? '?status=' + status : ''));
  document.getElementById('govTxnTableBody').innerHTML = rows.map((r) => `
    <tr><td>${govDash(r.doc_no)}</td><td>${govDash(r.service_name)}</td><td>${govDash(r.customer_name)}</td><td>${govDash(r.agent_name)}</td>
    <td>${govDash(r.stage_label)}</td><td>${govDash(r.status)}</td><td><button class="btn btn-sm" onclick="openGovTxnDetail('${r.id}')">فتح</button></td></tr>`
  ).join('') || '<tr><td colspan="7" style="text-align:center; color:var(--muted);">لا توجد معاملات</td></tr>';
}

async function openGovTxnNewForm() {
  const card = document.getElementById('govTxnFormCard');
  card.style.display = 'block';
  const [customers, employees, serviceOptions] = await Promise.all([scLoadCustomers(), woLoadEmployees(), govtServiceOptionsHtml('')]);
  card.innerHTML = `
    <h3>معاملة جديدة</h3>
    <div class="field-row">
      <div class="field"><label>العميل</label><select id="govTxnCustomer">${scCustomerOptionsHtml(customers)}</select></div>
      <div class="field"><label>الخدمة</label><select id="govTxnService">${serviceOptions}</select></div>
      <div class="field"><label>المعقّب (اختياري)</label><select id="govTxnAgent">${woEmployeeOptionsHtml(employees)}</select></div>
    </div>
    <div class="field-row">
      <div class="field"><label>رسم المكتب المتَّفق عليه</label><input type="number" step="0.01" id="govTxnOfficeFee"></div>
      <div class="field"><label>موعد الاستحقاق</label><input type="date" id="govTxnDueDate"></div>
      <div class="field" style="flex:2;"><label>ملاحظة</label><input id="govTxnNote"></div>
    </div>
    <button class="btn btn-blue" id="govTxnSaveBtn">حفظ</button>
    <div class="msg" id="govTxnFormMsg" style="display:none;"></div>`;

  document.getElementById('govTxnService').onchange = (e) => {
    const opt = e.target.selectedOptions[0];
    if (opt && opt.dataset.default) document.getElementById('govTxnOfficeFee').value = opt.dataset.default;
  };

  document.getElementById('govTxnSaveBtn').onclick = async () => {
    const msg = document.getElementById('govTxnFormMsg');
    try {
      const customerId = document.getElementById('govTxnCustomer').value;
      const serviceId = document.getElementById('govTxnService').value;
      if (!customerId || !serviceId) throw new Error('العميل والخدمة مطلوبان');
      await Api.post('/govt-services/transactions', {
        customerEntityId: customerId, govtServiceId: serviceId, agentEntityId: document.getElementById('govTxnAgent').value || null,
        officeFeeAmount: Number(document.getElementById('govTxnOfficeFee').value) || null,
        dueDate: document.getElementById('govTxnDueDate').value || null, note: document.getElementById('govTxnNote').value || null,
      });
      govMsg(msg, true, 'تم فتح المعاملة');
      card.style.display = 'none';
      loadGovTxnList();
    } catch (err) { govMsg(msg, false, err.message); }
  };
}

async function openGovTxnDetail(id) {
  document.getElementById('govTxnFormCard').style.display = 'none';
  const card = document.getElementById('govTxnDetailCard');
  card.style.display = 'block';
  const [t, stages, cashierOptions] = await Promise.all([
    Api.get('/govt-services/transactions/' + id), Api.get('/work-orders/stages'), depCashierOptionsHtml(''),
  ]);
  card.innerHTML = `
    <h3>معاملة ${govDash(t.doc_no)} — ${govDash(t.service_name)}</h3>
    <p>العميل: ${govDash(t.customer_name)} &nbsp; المعقّب: ${govDash(t.agent_name)} &nbsp; الحالة: ${govDash(t.status)} &nbsp; المرحلة: ${govDash(t.stage_label)}</p>
    <div class="field-row">
      ${t.status === 'draft' ? `<button class="btn" id="govTxnApproveBtn">اعتماد</button>` : ''}
      <select id="govTxnStageSelect">${stages.map((s) => `<option value="${s.id}" ${s.id === t.current_stage_id ? 'selected' : ''}>${escapeHtml(s.label)}</option>`).join('')}</select>
      <button class="btn" id="govTxnAdvanceBtn">تحديث المرحلة</button>
    </div>
    <div class="msg" id="govTxnDetailMsg" style="display:none;"></div>

    <h4 style="margin-top:14px;">الرسوم والمصروفات بالنيابة</h4>
    <table><thead><tr><th>النوع</th><th>المبلغ</th><th>مفوتَر؟</th></tr></thead><tbody>
      ${t.fees.map((f) => `<tr><td>${f.component === 'office_fee' ? 'رسم مكتب' : 'رسم حكومي'}</td><td>${f.amount}</td><td>${f.is_invoiced ? 'نعم' : 'لا'}</td></tr>`).join('')}
      ${t.expenses.map((e) => `<tr><td>مصروف نيابة (${govDash(e.authority)})</td><td>${e.amount}</td><td>${e.is_invoiced ? 'نعم' : 'لا'}</td></tr>`).join('')}
    </table>

    <div class="field-row" style="margin-top:10px;">
      <div class="field"><label>جهة حكومية</label><input id="govTxnExpAuthority" placeholder="الجوازات"></div>
      <div class="field"><label>المبلغ المدفوع</label><input type="number" step="0.01" id="govTxnExpAmount"></div>
      <div class="field"><label>رقم مرجعي</label><input id="govTxnExpRef"></div>
      <div class="field"><label>الصندوق</label><select id="govTxnExpCashier">${cashierOptions}</select></div>
      <button class="btn btn-sm" id="govTxnAddExpenseBtn" style="align-self:flex-end;">تسجيل مصروف</button>
    </div>

    <h4 style="margin-top:14px;">الفوترة</h4>
    <div class="field-row">
      <div class="field"><label>الصندوق</label><select id="govTxnInvCashier">${cashierOptions}</select></div>
      <div class="field"><label><input type="checkbox" id="govTxnInvFull"> فاتورة ضريبية كاملة</label></div>
      <button class="btn btn-blue" id="govTxnInvoiceBtn">فوترة المعاملة الآن</button>
    </div>

    <h4 style="margin-top:14px;">عهدة المستندات الأصلية</h4>
    <table><thead><tr><th>النوع</th><th>الرقم</th><th>الحالة</th><th></th></tr></thead><tbody id="govTxnCustodyBody">
      ${t.custody.map((c) => `<tr><td>${govDash(c.doc_type)}</td><td>${govDash(c.doc_number)}</td><td>${c.status === 'held' ? 'بالعهدة' : 'أُعيد'}</td>
        <td>${c.status === 'held' ? `<button class="btn btn-sm" onclick="govtReturnCustody('${c.id}', '${id}')">إعادة</button>` : ''}</td></tr>`).join('')}
    </tbody></table>
    <div class="field-row">
      <div class="field"><label>نوع المستند</label><input id="govTxnCustDocType" placeholder="جواز سفر"></div>
      <div class="field"><label>الرقم</label><input id="govTxnCustDocNumber"></div>
      <button class="btn btn-sm" id="govTxnReceiveCustodyBtn" style="align-self:flex-end;">استلام عهدة</button>
    </div>

    <h4 style="margin-top:14px;">سجل المراحل</h4>
    <table><thead><tr><th>المرحلة</th><th>بواسطة</th><th>التاريخ</th></tr></thead><tbody>
      ${t.stageLog.map((s) => `<tr><td>${govDash(s.stage_label)}</td><td>${govDash(s.entered_by_name)}</td><td>${govDash(s.entered_at)}</td></tr>`).join('')}
    </table>`;

  const msg = document.getElementById('govTxnDetailMsg');
  const approveBtn = document.getElementById('govTxnApproveBtn');
  if (approveBtn) approveBtn.onclick = async () => {
    try { await Api.post(`/work-orders/${id}/approve`, {}); govMsg(msg, true, 'تم الاعتماد'); openGovTxnDetail(id); } catch (err) { govMsg(msg, false, err.message); }
  };
  document.getElementById('govTxnAdvanceBtn').onclick = async () => {
    try { await Api.post(`/work-orders/${id}/advance-stage`, { stageId: document.getElementById('govTxnStageSelect').value }); govMsg(msg, true, 'تم تحديث المرحلة'); openGovTxnDetail(id); } catch (err) { govMsg(msg, false, err.message); }
  };
  document.getElementById('govTxnAddExpenseBtn').onclick = async () => {
    try {
      await Api.post(`/govt-services/transactions/${id}/onbehalf-expenses`, {
        customerEntityId: t.customer_entity_id, authority: document.getElementById('govTxnExpAuthority').value,
        amount: Number(document.getElementById('govTxnExpAmount').value), referenceNo: document.getElementById('govTxnExpRef').value,
        cashierId: document.getElementById('govTxnExpCashier').value,
      });
      govMsg(msg, true, 'تم تسجيل المصروف'); openGovTxnDetail(id);
    } catch (err) { govMsg(msg, false, err.message); }
  };
  document.getElementById('govTxnInvoiceBtn').onclick = async () => {
    try {
      const result = await Api.post(`/govt-services/transactions/${id}/invoice`, {
        cashierId: document.getElementById('govTxnInvCashier').value, isFullTaxInvoice: document.getElementById('govTxnInvFull').checked,
      });
      govMsg(msg, true, `تم إصدار الفاتورة رقم ${result.invoice.number} بإجمالي ${result.invoice.total}`); openGovTxnDetail(id);
    } catch (err) { govMsg(msg, false, err.message); }
  };
  document.getElementById('govTxnReceiveCustodyBtn').onclick = async () => {
    try {
      await Api.post('/govt-services/document-custody', {
        customerEntityId: t.customer_entity_id, workOrderId: id, docType: document.getElementById('govTxnCustDocType').value,
        docNumber: document.getElementById('govTxnCustDocNumber').value,
      });
      govMsg(msg, true, 'تم استلام المستند'); openGovTxnDetail(id);
    } catch (err) { govMsg(msg, false, err.message); }
  };
}

async function govtReturnCustody(custodyId, txnId) {
  const returnedTo = prompt('سُلِّم المستند إلى:') || '';
  try { await Api.post(`/govt-services/document-custody/${custodyId}/return`, { returnedTo }); openGovTxnDetail(txnId); } catch (err) { alert(err.message); }
}

// ---------- أموال الأمانة/العهدة ----------
async function renderGovtTrustFundsPanel() {
  const panel = document.getElementById('sp-govt-trust-funds');
  const [customers, cashierOptions] = await Promise.all([scLoadCustomers(), depCashierOptionsHtml('')]);
  panel.innerHTML = `
    <div class="panel-header"><h2>أموال الأمانة/العهدة</h2></div>
    <div class="form-card">
      <h3>تحصيل أمانة جديدة</h3>
      <div class="field-row">
        <div class="field"><label>العميل</label><select id="govTrustCustomer">${scCustomerOptionsHtml(customers)}</select></div>
        <div class="field"><label>المبلغ</label><input type="number" step="0.01" id="govTrustAmount"></div>
        <div class="field"><label>الصندوق</label><select id="govTrustCashier">${cashierOptions}</select></div>
        <button class="btn btn-blue" id="govTrustSaveBtn" style="align-self:flex-end;">تحصيل</button>
      </div>
      <div class="msg" id="govTrustMsg" style="display:none;"></div>
    </div>
    <div class="form-card">
      <div class="field-row">
        <div class="field" style="flex:2;"><label>عرض أموال أمانة عميل</label><select id="govTrustViewCustomer">${scCustomerOptionsHtml(customers)}</select></div>
        <button class="btn" id="govTrustViewBtn" style="align-self:flex-end;">عرض</button>
      </div>
      <div id="govTrustList"></div>
    </div>`;

  document.getElementById('govTrustSaveBtn').onclick = async () => {
    const msg = document.getElementById('govTrustMsg');
    try {
      await Api.post('/deposits/trust', {
        customerEntityId: document.getElementById('govTrustCustomer').value, amount: Number(document.getElementById('govTrustAmount').value),
        cashierId: document.getElementById('govTrustCashier').value,
      });
      govMsg(msg, true, 'تم تحصيل الأمانة');
    } catch (err) { govMsg(msg, false, err.message); }
  };

  document.getElementById('govTrustViewBtn').onclick = async () => {
    const customerId = document.getElementById('govTrustViewCustomer').value;
    const rows = await Api.get(`/deposits/trust/for-customer/${customerId}`);
    const listEl = document.getElementById('govTrustList');
    listEl.innerHTML = (await Promise.all(rows.map(async (d) => {
      const st = await Api.get(`/deposits/trust/${d.id}/statement`);
      return `<div class="form-card" style="margin-top:8px;">
        <p>الحالة: ${govDash(d.status)} — مُستلَم: ${st.received} — متبقٍ: ${st.remaining}</p>
        <table><thead><tr><th>المعاملة</th><th>مسحوب</th></tr></thead><tbody>
          ${st.byTransaction.map((b) => `<tr><td>${govDash(b.doc_no)}</td><td>${b.drawn}</td></tr>`).join('') || '<tr><td colspan="2">لا سحوبات بعد</td></tr>'}
        </table>
        ${d.status === 'open' && st.remaining > 0 ? `<button class="btn btn-sm" onclick="govtRefundTrust('${d.id}')">استرداد المتبقي</button>` : ''}
      </div>`;
    }))).join('') || '<p style="color:var(--muted);">لا توجد أموال أمانة لهذا العميل</p>';
  };
}

async function govtRefundTrust(depositId) {
  const cashierId = prompt('معرّف الصندوق لصرف الاسترداد (اختياري — سيُطلب لاحقاً من القائمة):');
  try {
    await Api.post(`/deposits/trust/${depositId}/refund`, { cashierId });
    alert('تم الاسترداد'); document.getElementById('govTrustViewBtn').click();
  } catch (err) { alert(err.message); }
}

// ---------- عهدة ومستندات العملاء المنتهية ----------
async function renderGovtCustomerDocumentsPanel() {
  const panel = document.getElementById('sp-govt-customer-documents');
  const customers = await scLoadCustomers();
  panel.innerHTML = `
    <div class="panel-header"><h2>عهدة ومستندات العملاء</h2></div>
    <div class="form-card">
      <h3>مستند عميل جديد (للتنبيه بالانتهاء)</h3>
      <div class="field-row">
        <div class="field"><label>العميل</label><select id="govDocCustomer">${scCustomerOptionsHtml(customers)}</select></div>
        <div class="field"><label>نوع المستند</label><input id="govDocType" placeholder="إقامة / سجل تجاري / رخصة..."></div>
        <div class="field"><label>الرقم</label><input id="govDocNumber"></div>
        <div class="field"><label>تاريخ الانتهاء</label><input type="date" id="govDocExpiry"></div>
        <button class="btn btn-blue" id="govDocSaveBtn" style="align-self:flex-end;">حفظ</button>
      </div>
      <div class="msg" id="govDocMsg" style="display:none;"></div>
    </div>
    <div class="form-card">
      <div class="field-row">
        <div class="field"><label>التنبيه خلال (أيام)</label><input type="number" id="govDocDays" value="30"></div>
        <button class="btn" id="govDocLoadBtn" style="align-self:flex-end;">عرض المستندات القريبة من الانتهاء</button>
      </div>
      <table><thead><tr><th>العميل</th><th>النوع</th><th>الرقم</th><th>تاريخ الانتهاء</th><th>الأيام المتبقية</th><th></th></tr></thead><tbody id="govDocTableBody"></tbody></table>
    </div>`;

  document.getElementById('govDocSaveBtn').onclick = async () => {
    const msg = document.getElementById('govDocMsg');
    try {
      await Api.post('/govt-services/customer-documents', {
        customerEntityId: document.getElementById('govDocCustomer').value, docType: document.getElementById('govDocType').value,
        docNumber: document.getElementById('govDocNumber').value, expiryDate: document.getElementById('govDocExpiry').value || null,
      });
      govMsg(msg, true, 'تم الحفظ');
    } catch (err) { govMsg(msg, false, err.message); }
  };

  document.getElementById('govDocLoadBtn').onclick = async () => {
    const days = Number(document.getElementById('govDocDays').value) || 30;
    const rows = await Api.get(`/govt-services/customer-documents/expiring?days=${days}`);
    document.getElementById('govDocTableBody').innerHTML = rows.map((r) => `
      <tr><td>${govDash(r.customer_name)}</td><td>${govDash(r.doc_type)}</td><td>${govDash(r.doc_number)}</td><td>${govDash(r.expiry_date)}</td>
      <td style="color:${r.days_left < 0 ? '#B3261E' : 'inherit'};">${r.days_left}</td>
      <td><button class="btn btn-sm" onclick="alert('نص رسالة مقترح:\\n' + 'عزيزي ' + '${escapeHtml(r.customer_name)}'.replace(/&#39;/g,\"'\") + '، نود تذكيركم بقرب انتهاء ${escapeHtml(r.doc_type)} رقم ${escapeHtml(r.doc_number || '')} بتاريخ ${r.expiry_date}. يرجى التواصل معنا لتجديده.')">نص رسالة</button></td></tr>`
    ).join('') || '<tr><td colspan="6" style="text-align:center; color:var(--muted);">لا توجد مستندات قريبة من الانتهاء</td></tr>';
  };
  document.getElementById('govDocLoadBtn').click();
}

// ---------- العقود المتكررة ----------
async function renderGovtRecurringContractsPanel() {
  const panel = document.getElementById('sp-govt-recurring-contracts');
  await loadAccounts();
  const [customers, cashierOptions] = await Promise.all([scLoadCustomers(), depCashierOptionsHtml('')]);
  panel.innerHTML = `
    <div class="panel-header"><h2>العقود المتكررة</h2></div>
    <div class="form-card">
      <h3>عقد جديد</h3>
      <div class="field-row">
        <div class="field"><label>العميل</label><select id="govRcCustomer">${scCustomerOptionsHtml(customers)}</select></div>
        <div class="field" style="flex:2;"><label>الوصف</label><input id="govRcDescription" placeholder="عقد متابعة شهري"></div>
        <div class="field"><label>الدورية</label><select id="govRcPeriod"><option value="monthly">شهري</option><option value="quarterly">ربع سنوي</option><option value="annual">سنوي</option></select></div>
      </div>
      <div class="field-row">
        <div class="field"><label>القيمة</label><input type="number" step="0.01" id="govRcAmount"></div>
        <div class="field"><label>حساب الإيراد</label><select id="govRcAccount">${accountOptionsHtml('')}</select></div>
        <div class="field"><label>المعاملة الضريبية</label><select id="govRcTax">${govTaxOptionsHtml('taxable')}</select></div>
        <div class="field"><label>تاريخ البدء</label><input type="date" id="govRcStart"></div>
      </div>
      <button class="btn btn-blue" id="govRcSaveBtn">حفظ</button>
      <div class="msg" id="govRcMsg" style="display:none;"></div>
    </div>
    <div class="form-card">
      <div class="field-row">
        <button class="btn" id="govRcGenerateBtn">توليد دورات الفوترة المستحقة الآن</button>
      </div>
      <table><thead><tr><th>العميل</th><th>الوصف</th><th>تاريخ الاستحقاق التالي</th><th>الحالة</th></tr></thead><tbody id="govRcTableBody"></tbody></table>
    </div>
    <div class="form-card">
      <h3>دورات الفوترة (مسودة بانتظار الاعتماد)</h3>
      <div class="field-row">
        <div class="field"><label>الصندوق</label><select id="govRcRunCashier">${cashierOptions}</select></div>
      </div>
      <table><thead><tr><th>العميل</th><th>الوصف</th><th>الفترة</th><th>المبلغ</th><th></th></tr></thead><tbody id="govRcRunsTableBody"></tbody></table>
    </div>`;

  async function loadContracts() {
    const rows = await Api.get('/govt-services/recurring-contracts');
    document.getElementById('govRcTableBody').innerHTML = rows.map((r) => `
      <tr><td>${govDash(r.customer_name)}</td><td>${govDash(r.description)}</td><td>${govDash(r.next_invoice_date)}</td><td>${govDash(r.status)}</td></tr>`
    ).join('') || '<tr><td colspan="4" style="text-align:center; color:var(--muted);">لا توجد عقود</td></tr>';
  }
  async function loadDraftRuns() {
    const rows = await Api.get('/govt-services/recurring-contract-runs?status=draft');
    document.getElementById('govRcRunsTableBody').innerHTML = rows.map((r) => `
      <tr><td>${govDash(r.customer_name)}</td><td>${govDash(r.description)}</td><td>${govDash(r.period_start)} - ${govDash(r.period_end)}</td><td>${r.amount}</td>
      <td><button class="btn btn-sm" onclick="govtApproveRecurringRun('${r.id}')">اعتماد وإصدار فاتورة</button></td></tr>`
    ).join('') || '<tr><td colspan="5" style="text-align:center; color:var(--muted);">لا توجد دورات بانتظار الاعتماد</td></tr>';
  }

  document.getElementById('govRcSaveBtn').onclick = async () => {
    const msg = document.getElementById('govRcMsg');
    try {
      await Api.post('/govt-services/recurring-contracts', {
        customerEntityId: document.getElementById('govRcCustomer').value, description: document.getElementById('govRcDescription').value,
        periodType: document.getElementById('govRcPeriod').value, amount: Number(document.getElementById('govRcAmount').value),
        revenueAccountId: document.getElementById('govRcAccount').value || null, taxTreatment: document.getElementById('govRcTax').value,
        startDate: document.getElementById('govRcStart').value,
      });
      govMsg(msg, true, 'تم حفظ العقد'); loadContracts();
    } catch (err) { govMsg(msg, false, err.message); }
  };
  document.getElementById('govRcGenerateBtn').onclick = async () => {
    await Api.post('/govt-services/recurring-contracts/generate-runs', {});
    loadContracts(); loadDraftRuns();
  };

  await Promise.all([loadContracts(), loadDraftRuns()]);
  window._govtRcRunCashierEl = () => document.getElementById('govRcRunCashier').value;
}

async function govtApproveRecurringRun(runId) {
  const cashierId = window._govtRcRunCashierEl ? window._govtRcRunCashierEl() : null;
  if (!cashierId) { alert('يرجى اختيار الصندوق أولاً'); return; }
  try {
    const result = await Api.post(`/govt-services/recurring-contract-runs/${runId}/approve`, { cashierId });
    alert(`تم إصدار فاتورة بإجمالي ${result.total}`);
    renderGovtRecurringContractsPanel();
  } catch (err) { alert(err.message); }
}
