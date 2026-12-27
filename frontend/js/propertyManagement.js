// إدارة الأملاك والإيجارات (طلب K) — شاشات الإعدادات/التشغيل. يعيد استخدام pcMsg/pcAttachmentsHtml/
// pcRenderAttachmentsList/scCustomerOptionsHtml/depCashierOptionsHtml/accountOptionsHtml/loadAccounts
// الموجودة أصلاً بدل اختراع نسخ جديدة منها (نفس اصطلاح govtServices.js).
function pmMsg(el, ok, text) { el.className = 'msg ' + (ok ? 'ok' : 'err'); el.textContent = (ok ? '✓ ' : '') + text; el.style.display = 'block'; }
function pmDash(v) { return v == null || v === '' ? '—' : escapeHtml(String(v)); }
const PM_UNIT_STATUS_LABELS = { vacant: 'شاغرة', leased: 'مؤجَّرة', maintenance: 'تحت الصيانة' };
const PM_LEASE_STATUS_LABELS = { draft: 'مسودة', active: 'نشِط', renewed: 'مجدَّد', terminated: 'منتهٍ/مُخلى', expired: 'منتهي المدة' };
const PM_PERIOD_LABELS = { monthly: 'شهري', quarterly: 'ربع سنوي', semi_annual: 'نصف سنوي', annual: 'سنوي' };
const PM_RUN_STATUS_LABELS = { draft: 'مسودة', approved: 'مُعتمَد (مفوتَر)' };
const PM_CHEQUE_STATUS_LABELS = { in_hand: 'بالحوزة', deposited: 'مودَع بالبنك', collected: 'محصَّل', bounced: 'مرتجع', replaced: 'مستبدَل' };
const PM_TAX_LABELS = { taxable: 'خاضع (15%)', zero_rated: 'نسبة صفرية', exempt: 'معفى', out_of_scope: 'خارج النطاق' };
function pmTaxOptionsHtml(selected) {
  return Object.entries(PM_TAX_LABELS).map(([k, l]) => `<option value="${k}" ${k === (selected || 'taxable') ? 'selected' : ''}>${l}</option>`).join('');
}

// ============================================================================================
// 1) الأملاك والوحدات
// ============================================================================================
let pmSelectedPropertyId = null;

async function renderPropertiesPanel() {
  const panel = document.getElementById('sp-properties');
  panel.innerHTML = `
    <div class="panel-header"><h2>الأملاك والوحدات</h2></div>
    <div class="form-card">
      <h3>ملك جديد</h3>
      <div class="field-row">
        <div class="field"><label>الرمز</label><input id="pmPropCode" placeholder="PLZ1"></div>
        <div class="field" style="flex:2;"><label>الاسم</label><input id="pmPropName"></div>
      </div>
      <div class="field"><label>العنوان</label><input id="pmPropAddress"></div>
      <div class="field"><label>ملاحظات</label><input id="pmPropNotes"></div>
      <button class="btn btn-blue" id="pmPropSaveBtn">حفظ</button>
      <div class="msg" id="pmPropMsg" style="display:none;"></div>
    </div>
    <div class="form-card">
      <table><thead><tr><th>الرمز</th><th>الاسم</th><th>الوحدات</th><th>المؤجَّرة</th><th></th></tr></thead><tbody id="pmPropertiesTableBody"></tbody></table>
    </div>
    <div id="pmPropertyDetail"></div>`;

  document.getElementById('pmPropSaveBtn').onclick = async () => {
    const msg = document.getElementById('pmPropMsg');
    try {
      await Api.post('/properties', {
        code: document.getElementById('pmPropCode').value.trim(),
        name: document.getElementById('pmPropName').value.trim(),
        address: document.getElementById('pmPropAddress').value.trim() || undefined,
        notes: document.getElementById('pmPropNotes').value.trim() || undefined,
      });
      pmMsg(msg, true, 'تم حفظ الملك');
      document.getElementById('pmPropCode').value = ''; document.getElementById('pmPropName').value = '';
      document.getElementById('pmPropAddress').value = ''; document.getElementById('pmPropNotes').value = '';
      await loadPmPropertiesList();
    } catch (err) { pmMsg(msg, false, err.message); }
  };

  await loadPmPropertiesList();
  if (pmSelectedPropertyId) await openPmPropertyDetail(pmSelectedPropertyId);
}

async function loadPmPropertiesList() {
  const rows = await Api.get('/properties');
  document.getElementById('pmPropertiesTableBody').innerHTML = rows.map((r) => `
    <tr><td>${pmDash(r.code)}</td><td>${pmDash(r.name)}</td><td>${r.unit_count}</td><td>${r.leased_count}</td>
      <td><button class="btn" data-pm-prop-detail="${r.id}">تفاصيل</button></td></tr>`
  ).join('') || '<tr><td colspan="5" style="text-align:center; color:var(--muted);">لا توجد أملاك بعد</td></tr>';
  document.querySelectorAll('[data-pm-prop-detail]').forEach((btn) => {
    btn.onclick = () => openPmPropertyDetail(btn.dataset.pmPropDetail);
  });
}

async function openPmPropertyDetail(propertyId) {
  pmSelectedPropertyId = propertyId;
  const p = await Api.get(`/properties/${propertyId}`);
  const wrap = document.getElementById('pmPropertyDetail');
  const docs = await Api.get(`/properties/${propertyId}/documents`);
  wrap.innerHTML = `
    <div class="form-card">
      <h3>${escapeHtml(p.name)} (${escapeHtml(p.code)}) — الوحدات</h3>
      <table><thead><tr><th>الرمز</th><th>الوصف</th><th>المساحة</th><th>النوع</th><th>الحالة</th></tr></thead>
        <tbody>${p.units.map((u) => `
          <tr><td>${pmDash(u.code)}</td><td>${pmDash(u.description)}</td><td>${u.area_sqm != null ? u.area_sqm : '—'}</td><td>${pmDash(u.unit_type)}</td>
            <td><span class="badge">${PM_UNIT_STATUS_LABELS[u.status] || u.status}</span>
              ${u.status !== 'leased' ? `<select data-pm-unit-status="${u.id}" style="margin-right:6px;">
                <option value="vacant" ${u.status === 'vacant' ? 'selected' : ''}>شاغرة</option>
                <option value="maintenance" ${u.status === 'maintenance' ? 'selected' : ''}>تحت الصيانة</option>
              </select>` : ''}
            </td></tr>`).join('') || '<tr><td colspan="5" style="text-align:center; color:var(--muted);">لا توجد وحدات</td></tr>'}
        </tbody></table>
      <div class="field-row" style="margin-top:12px;">
        <div class="field"><label>رمز وحدة جديدة</label><input id="pmUnitCode" placeholder="U1"></div>
        <div class="field" style="flex:2;"><label>الوصف</label><input id="pmUnitDesc" placeholder="محل أرضي"></div>
        <div class="field"><label>المساحة (م²)</label><input type="number" step="0.01" id="pmUnitArea"></div>
        <div class="field"><label>النوع</label><input id="pmUnitType" placeholder="محل تجاري / شقة / مكتب"></div>
      </div>
      <button class="btn" id="pmUnitSaveBtn">إضافة وحدة</button>
      <div class="msg" id="pmUnitMsg" style="display:none; margin-top:6px;"></div>
    </div>
    <div class="form-card">
      <h3>مستندات الملك المنتهية (صك/رخصة/دفاع مدني/تأمين)</h3>
      <table><thead><tr><th>النوع</th><th>الرقم</th><th>تاريخ الإصدار</th><th>تاريخ الانتهاء</th></tr></thead>
        <tbody>${docs.map((d) => `<tr><td>${pmDash(d.doc_type)}</td><td>${pmDash(d.doc_number)}</td><td>${pmDash(d.issue_date)}</td><td>${pmDash(d.expiry_date)}</td></tr>`).join('') || '<tr><td colspan="4" style="text-align:center; color:var(--muted);">لا توجد مستندات</td></tr>'}
        </tbody></table>
      <div class="field-row" style="margin-top:12px;">
        <div class="field"><label>نوع المستند</label><input id="pmDocType" placeholder="صك ملكية / رخصة بلدية / دفاع مدني / تأمين"></div>
        <div class="field"><label>الرقم</label><input id="pmDocNumber"></div>
        <div class="field"><label>تاريخ الإصدار</label><input type="date" id="pmDocIssue"></div>
        <div class="field"><label>تاريخ الانتهاء</label><input type="date" id="pmDocExpiry"></div>
      </div>
      <button class="btn" id="pmDocSaveBtn">إضافة مستند</button>
      <div class="msg" id="pmDocMsg" style="display:none; margin-top:6px;"></div>
    </div>
    <div class="form-card">
      <h3>مرفقات الملك</h3>
      ${pcAttachmentsHtml('pmPropAtt')}
    </div>`;
  pcRenderAttachmentsList('pmPropAtt', '/properties', propertyId, p.attachments, () => openPmPropertyDetail(propertyId));

  wrap.querySelectorAll('[data-pm-unit-status]').forEach((sel) => {
    sel.onchange = async () => { await Api.put(`/properties/units/${sel.dataset.pmUnitStatus}`, { status: sel.value }); await openPmPropertyDetail(propertyId); };
  });
  document.getElementById('pmUnitSaveBtn').onclick = async () => {
    const msg = document.getElementById('pmUnitMsg');
    try {
      await Api.post(`/properties/${propertyId}/units`, {
        code: document.getElementById('pmUnitCode').value.trim(),
        description: document.getElementById('pmUnitDesc').value.trim() || undefined,
        areaSqm: Number(document.getElementById('pmUnitArea').value) || undefined,
        unitType: document.getElementById('pmUnitType').value.trim() || undefined,
      });
      pmMsg(msg, true, 'تمت إضافة الوحدة');
      await openPmPropertyDetail(propertyId);
      await loadPmPropertiesList();
    } catch (err) { pmMsg(msg, false, err.message); }
  };
  document.getElementById('pmDocSaveBtn').onclick = async () => {
    const msg = document.getElementById('pmDocMsg');
    try {
      await Api.post(`/properties/${propertyId}/documents`, {
        docType: document.getElementById('pmDocType').value.trim(),
        docNumber: document.getElementById('pmDocNumber').value.trim() || undefined,
        issueDate: document.getElementById('pmDocIssue').value || undefined,
        expiryDate: document.getElementById('pmDocExpiry').value || undefined,
      });
      pmMsg(msg, true, 'تمت إضافة المستند');
      await openPmPropertyDetail(propertyId);
    } catch (err) { pmMsg(msg, false, err.message); }
  };
}

// ============================================================================================
// 2) عقود الإيجار
// ============================================================================================
let pmSelectedLeaseId = null;
let pmLeaseUnitChoices = [];

async function renderLeasesPanel() {
  const panel = document.getElementById('sp-leases');
  panel.innerHTML = `
    <div class="panel-header"><h2>عقود الإيجار</h2></div>
    <div class="field-row">
      <div class="field"><label>الحالة</label><select id="pmLeaseStatusFilter">
        <option value="">الكل</option>
        <option value="draft">مسودة</option><option value="active">نشِط</option><option value="renewed">مجدَّد</option>
        <option value="terminated">منتهٍ/مُخلى</option><option value="expired">منتهي المدة</option>
      </select></div>
      <button class="btn" id="pmLeaseFilterBtn" style="align-self:flex-end;">تطبيق</button>
      <button class="btn btn-blue" id="pmLeaseNewBtn" style="align-self:flex-end; margin-right:auto;">+ عقد إيجار جديد</button>
    </div>
    <div class="form-card"><table><thead><tr><th>رقم العقد</th><th>المستأجر</th><th>الوحدات</th><th>الإيجار الأساسي</th><th>الدورية</th><th>البداية</th><th>النهاية</th><th>الحالة</th><th></th></tr></thead><tbody id="pmLeasesTableBody"></tbody></table></div>
    <div id="pmLeaseFormCard" style="display:none;"></div>
    <div id="pmLeaseDetail"></div>`;

  document.getElementById('pmLeaseFilterBtn').onclick = loadPmLeasesList;
  document.getElementById('pmLeaseNewBtn').onclick = openPmLeaseForm;
  await loadPmLeasesList();
  if (pmSelectedLeaseId) await openPmLeaseDetail(pmSelectedLeaseId);
}

async function loadPmLeasesList() {
  const status = document.getElementById('pmLeaseStatusFilter').value;
  const rows = await Api.get(`/leases${status ? '?status=' + status : ''}`);
  document.getElementById('pmLeasesTableBody').innerHTML = rows.map((r) => `
    <tr><td>${pmDash(r.lease_no)}</td><td>${escapeHtml(r.tenant_name)}</td><td>${pmDash(r.units_label)}</td>
      <td>${money(r.base_rent)}</td><td>${PM_PERIOD_LABELS[r.period_type] || r.period_type}</td>
      <td>${pmDash(r.start_date)}</td><td>${pmDash(r.end_date)}</td>
      <td><span class="badge">${PM_LEASE_STATUS_LABELS[r.status] || r.status}</span></td>
      <td><button class="btn" data-pm-lease-detail="${r.id}">تفاصيل</button></td></tr>`
  ).join('') || '<tr><td colspan="9" style="text-align:center; color:var(--muted);">لا توجد عقود بعد</td></tr>';
  document.querySelectorAll('[data-pm-lease-detail]').forEach((btn) => {
    btn.onclick = () => openPmLeaseDetail(btn.dataset.pmLeaseDetail);
  });
}

async function pmTenantOptionsHtml(selected) {
  const tenants = await Api.get('/customers?customerType=tenant');
  return '<option value="">اختر مستأجراً...</option>' + tenants.map((c) => `<option value="${c.id}" ${c.id === selected ? 'selected' : ''}>${escapeHtml(c.name)}</option>`).join('');
}

async function openPmLeaseForm() {
  const card = document.getElementById('pmLeaseFormCard');
  card.style.display = 'block';
  const [properties, tenantOptions, cashierOptions] = await Promise.all([Api.get('/properties'), pmTenantOptionsHtml(''), depCashierOptionsHtml('')]);
  card.innerHTML = `
    <div class="form-card">
      <h3>عقد إيجار جديد</h3>
      <div class="field-row">
        <div class="field"><label>الملك</label><select id="pmLPropertySel"><option value="">اختر ملكاً...</option>${properties.map((p) => `<option value="${p.id}">${escapeHtml(p.name)} (${escapeHtml(p.code)})</option>`).join('')}</select></div>
        <div class="field" style="flex:2;"><label>الوحدات (شاغرة فقط)</label><div id="pmLUnitsWrap" style="color:var(--muted); font-size:12.5px;">اختر الملك أولاً</div></div>
      </div>
      <div class="field-row">
        <div class="field" style="flex:2;"><label>المستأجر</label><select id="pmLTenantSel">${tenantOptions}</select></div>
        <div class="field"><label>رقم تسجيل العقد (حر — بلا ربط بأي منصة)</label><input id="pmLLeaseNo"></div>
        <div class="field"><label>تاريخ تسجيل العقد</label><input type="date" id="pmLRegisteredAt"></div>
      </div>
      <div class="field-row">
        <div class="field"><label>تاريخ البداية</label><input type="date" id="pmLStart" value="${todayISO()}"></div>
        <div class="field"><label>تاريخ النهاية</label><input type="date" id="pmLEnd"></div>
        <div class="field"><label>الإيجار (شامل الضريبة — نفس اصطلاح كل مبلغ آخر في النظام)</label><input type="number" step="0.01" id="pmLRent"></div>
        <div class="field"><label>الدورية</label><select id="pmLPeriod">
          <option value="monthly">شهري</option><option value="quarterly">ربع سنوي</option><option value="semi_annual">نصف سنوي</option><option value="annual">سنوي</option>
        </select></div>
        <div class="field"><label>توقيت الدفع</label><select id="pmLPayTiming"><option value="advance">مقدماً</option><option value="arrears">مؤخراً</option></select></div>
      </div>
      <div class="field-row">
        <div class="field"><label>الزيادة السنوية (%)</label><input type="number" step="0.01" id="pmLEscPct"></div>
        <div class="field"><label>أو الزيادة السنوية (مبلغ ثابت)</label><input type="number" step="0.01" id="pmLEscAmt"></div>
        <div class="field"><label>فترة السماح (أيام)</label><input type="number" id="pmLGrace" value="0"></div>
        <div class="field"><label>المعاملة الضريبية</label><select id="pmLTax">${pmTaxOptionsHtml('taxable')}</select></div>
      </div>
      <div class="field-row">
        <div class="field"><label>مبلغ التأمين المسترد</label><input type="number" step="0.01" id="pmLDeposit" value="0"></div>
        <div class="field"><label>الصندوق المستلم للتأمين (إن وُجد مبلغ)</label><select id="pmLCashier"><option value="">—</option>${cashierOptions}</select></div>
      </div>
      <div class="field-row">
        <div class="field"><label>غرامة التأخير (%)</label><input type="number" step="0.01" id="pmLLateFeePct"></div>
        <div class="field"><label>أو غرامة التأخير (مبلغ ثابت)</label><input type="number" step="0.01" id="pmLLateFeeAmt"></div>
        <div class="field"><label>الإيجار النسبي (% من المبيعات المُبلَّغة)</label><input type="number" step="0.01" id="pmLPctRentPct"></div>
        <div class="field"><label>الحد الأدنى للإيجار النسبي</label><input type="number" step="0.01" id="pmLPctRentMin"></div>
      </div>
      <div class="field-row">
        <div class="field" style="flex:2;"><label>شروط التجديد (حر)</label><input id="pmLRenewalTerms"></div>
        <div class="field"><label>الاعتراف بالإيراد</label><select id="pmLRecognition">
          <option value="accrual">عند الاستحقاق (الافتراضي)</option>
          <option value="straight_line">بالقسط الثابت (IFRS 16 — يحتاج مراجعة، لم يُفعَّل أثره بعد)</option>
        </select></div>
        <div class="field"><label>جهة إصدار فاتورة الإيجار (طلب R — إدارة أملاك للغير)</label><select id="pmLInvoiceIssuer">
          <option value="company">الشركة</option>
          <option value="owner">المالك (الشركة وكيلة عنه)</option>
        </select></div>
      </div>
      <p style="color:var(--muted); font-size:11.5px; line-height:1.8;">
        ملاحظة: معاملة إيجار المحلات التجارية ضريبياً، وإثبات العقد إلكترونياً، مسألتان نظاميتان لم يُفترَض فيهما شيء — المعاملة الضريبية أعلاه حقل قابل للضبط لكل عقد، ورقم التسجيل حقل حر بلا ربط بأي منصة حكومية. وجهة إصدار الفاتورة أعلاه تُسجَّل وتُعرَض فقط — لا تغيّر شكل مستند الفاتورة نفسه بعد (يحتاج مراجعتك).
      </p>
      <button class="btn btn-blue" id="pmLSaveBtn">حفظ العقد</button>
      <button class="btn" id="pmLCancelBtn">إلغاء</button>
      <div class="msg" id="pmLFormMsg" style="display:none; margin-top:8px;"></div>
    </div>`;

  document.getElementById('pmLPropertySel').onchange = async (e) => {
    const unitsWrap = document.getElementById('pmLUnitsWrap');
    if (!e.target.value) { unitsWrap.innerHTML = 'اختر الملك أولاً'; pmLeaseUnitChoices = []; return; }
    const p = await Api.get(`/properties/${e.target.value}`);
    pmLeaseUnitChoices = p.units.filter((u) => u.status === 'vacant');
    unitsWrap.innerHTML = pmLeaseUnitChoices.map((u) => `<label style="display:inline-block; margin-left:10px;"><input type="checkbox" value="${u.id}" class="pmUnitCheck"> ${escapeHtml(u.code)} — ${escapeHtml(u.description || '')}</label>`).join('') || '<span style="color:var(--muted); font-size:12.5px;">لا توجد وحدات شاغرة في هذا الملك</span>';
  };
  document.getElementById('pmLCancelBtn').onclick = () => { card.style.display = 'none'; };
  document.getElementById('pmLSaveBtn').onclick = savePmLease;
}

async function savePmLease() {
  const msg = document.getElementById('pmLFormMsg');
  const propertyUnitIds = Array.from(document.querySelectorAll('.pmUnitCheck:checked')).map((cb) => cb.value);
  const tenantEntityId = document.getElementById('pmLTenantSel').value;
  if (propertyUnitIds.length === 0) { pmMsg(msg, false, 'اختر وحدة واحدة على الأقل'); return; }
  if (!tenantEntityId) { pmMsg(msg, false, 'اختر المستأجر'); return; }
  const securityDepositAmount = Number(document.getElementById('pmLDeposit').value) || 0;
  const cashierId = document.getElementById('pmLCashier').value || undefined;
  if (securityDepositAmount > 0 && !cashierId) { pmMsg(msg, false, 'اختر الصندوق المستلم للتأمين'); return; }
  try {
    const result = await Api.post('/leases', {
      propertyUnitIds, tenantEntityId,
      startDate: document.getElementById('pmLStart').value, endDate: document.getElementById('pmLEnd').value,
      rentAmount: Number(document.getElementById('pmLRent').value),
      periodType: document.getElementById('pmLPeriod').value, payTiming: document.getElementById('pmLPayTiming').value,
      escalationPercent: Number(document.getElementById('pmLEscPct').value) || undefined,
      escalationAmount: Number(document.getElementById('pmLEscAmt').value) || undefined,
      gracePeriodDays: Number(document.getElementById('pmLGrace').value) || 0,
      securityDepositAmount, cashierId,
      leaseNo: document.getElementById('pmLLeaseNo').value.trim() || undefined,
      leaseRegisteredAt: document.getElementById('pmLRegisteredAt').value || undefined,
      renewalTerms: document.getElementById('pmLRenewalTerms').value.trim() || undefined,
      lateFeePercent: Number(document.getElementById('pmLLateFeePct').value) || undefined,
      lateFeeAmount: Number(document.getElementById('pmLLateFeeAmt').value) || undefined,
      percentageRentPercent: Number(document.getElementById('pmLPctRentPct').value) || undefined,
      percentageRentMin: Number(document.getElementById('pmLPctRentMin').value) || undefined,
      taxTreatment: document.getElementById('pmLTax').value,
      revenueRecognitionMethod: document.getElementById('pmLRecognition').value,
      invoiceIssuer: document.getElementById('pmLInvoiceIssuer').value,
    });
    pmMsg(msg, true, 'تم إنشاء العقد وتوليد جدول الاستحقاقات');
    document.getElementById('pmLeaseFormCard').style.display = 'none';
    await loadPmLeasesList();
    await openPmLeaseDetail(result.lease.id);
  } catch (err) { pmMsg(msg, false, err.message); }
}

async function openPmLeaseDetail(leaseId) {
  pmSelectedLeaseId = leaseId;
  const [lease, cheques, utilityTypes, utilityCharges, cashierOptions] = await Promise.all([
    Api.get(`/leases/${leaseId}`), Api.get(`/leases/cheques/all`), Api.get('/leases/utility-charge-types'),
    Api.get(`/leases/${leaseId}/utility-charges`), depCashierOptionsHtml(''),
  ]);
  const leaseCheques = cheques.filter((c) => c.lease_id === leaseId);
  const wrap = document.getElementById('pmLeaseDetail');
  wrap.innerHTML = `
    <div class="form-card">
      <h3>عقد ${pmDash(lease.lease_no)} — ${escapeHtml(lease.tenant_name)} <span class="badge">${PM_LEASE_STATUS_LABELS[lease.status] || lease.status}</span></h3>
      <p style="color:var(--muted); font-size:12.5px;">
        الوحدات: ${lease.units.map((u) => escapeHtml(u.property_code + '/' + u.code)).join('، ')} —
        الإيجار الأساسي: ${money(lease.base_rent)} (${PM_PERIOD_LABELS[lease.period_type] || lease.period_type}) —
        من ${pmDash(lease.start_date)} إلى ${pmDash(lease.end_date)} —
        التأمين: ${money(lease.security_deposit_amount)} —
        جهة إصدار الفاتورة: ${lease.invoice_issuer === 'owner' ? 'المالك (وكالة)' : 'الشركة'}
      </p>
      <div class="field-row" style="margin-top:10px;">
        <div class="field"><label>الصندوق/الكاشير (لاعتماد الاستحقاقات كفواتير، ولاسترداد التأمين عند الإخلاء)</label><select id="pmLActionCashier"><option value="">اختر الصندوق...</option>${cashierOptions}</select></div>
      </div>
      ${lease.status === 'active' ? `
        <button class="btn" id="pmLLateFeeBtn">احتساب غرامة تأخير</button>
        <button class="btn" id="pmLPctRentBtn">تسجيل إيجار نسبي من مبيعات</button>
        <button class="btn" id="pmLRenewBtn">تجديد العقد</button>
        <button class="btn" id="pmLTerminateBtn" style="color:#B3261E;">إنهاء/إخلاء</button>` : ''}
    </div>

    <div class="form-card">
      <h3>جدول الاستحقاقات</h3>
      <table><thead><tr><th>الفترة</th><th>الاستحقاق</th><th>المبلغ</th><th>النوع</th><th>الحالة</th><th></th></tr></thead>
        <tbody>${lease.schedule.map((r) => `
          <tr><td>${pmDash(r.period_start)} → ${pmDash(r.period_end)}</td><td>${pmDash(r.due_date)}</td><td>${money(r.amount)}</td>
            <td>${r.is_late_fee ? 'غرامة تأخير' : r.is_percentage_rent ? 'إيجار نسبي' : r.is_grace ? 'إيجار (فترة سماح)' : 'إيجار'}</td>
            <td><span class="badge">${PM_RUN_STATUS_LABELS[r.status] || r.status}</span></td>
            <td>${r.status === 'draft' ? `<button class="btn" data-pm-approve-run="${r.id}">اعتماد كفاتورة</button>` : (r.invoice_id ? `<span style="color:var(--muted); font-size:11.5px;">فاتورة #${r.invoice_id.slice(0, 8)}</span>` : '')}</td></tr>`).join('')}
        </tbody></table>
    </div>

    <div class="form-card">
      <h3>رسوم المرافق (كهرباء/ماء/صيانة/نظافة/تكييف)</h3>
      <table><thead><tr><th>الرسم</th><th>الفترة</th><th>المبلغ المحتسَب</th><th>الحالة</th></tr></thead>
        <tbody>${utilityCharges.map((c) => `<tr><td>${escapeHtml(c.charge_name)}</td><td>${pmDash(c.period_start)} → ${pmDash(c.period_end)}</td><td>${money(c.computed_amount)}</td><td>${c.status === 'invoiced' ? 'مفوتَر' : 'مسودة'}</td></tr>`).join('') || '<tr><td colspan="4" style="text-align:center; color:var(--muted);">لا توجد رسوم بعد</td></tr>'}
        </tbody></table>
      <div class="field-row" style="margin-top:10px;">
        <div class="field"><label>نوع الرسم</label><select id="pmUcTypeSel">${utilityTypes.map((t) => `<option value="${t.id}" data-mode="${t.billing_mode}">${escapeHtml(t.name)}</option>`).join('') || ''}</select></div>
        <div class="field"><label>من</label><input type="date" id="pmUcFrom"></div>
        <div class="field"><label>إلى</label><input type="date" id="pmUcTo"></div>
        <div class="field"><label>القراءة السابقة (عدّاد)</label><input type="number" step="0.01" id="pmUcPrev"></div>
        <div class="field"><label>القراءة الحالية (عدّاد)</label><input type="number" step="0.01" id="pmUcCurr"></div>
        <div class="field"><label>أو مبلغ ثابت</label><input type="number" step="0.01" id="pmUcFixed"></div>
      </div>
      ${utilityTypes.length === 0 ? '<p style="color:var(--muted); font-size:11.5px;">لا توجد أنواع رسوم مُعرَّفة — أضفها من "كتالوج رسوم المرافق" في الإعدادات.</p>' : '<button class="btn" id="pmUcSaveBtn">إضافة رسم</button>'}
      <div class="msg" id="pmUcMsg" style="display:none; margin-top:6px;"></div>
    </div>

    <div class="form-card">
      <h3>الشيكات</h3>
      <table><thead><tr><th>الرقم</th><th>البنك</th><th>المبلغ</th><th>الاستحقاق</th><th>الحالة</th><th></th></tr></thead>
        <tbody>${leaseCheques.map((c) => `
          <tr><td>${pmDash(c.cheque_number)}</td><td>${pmDash(c.bank_name)}</td><td>${money(c.amount)}</td><td>${pmDash(c.due_date)}</td>
            <td><span class="badge">${PM_CHEQUE_STATUS_LABELS[c.status] || c.status}</span></td>
            <td>${['in_hand', 'deposited'].includes(c.status) ? `
              ${c.status === 'in_hand' ? `<button class="btn" data-pm-cheque-status="${c.id}" data-status="deposited">إيداع بالبنك</button>` : ''}
              <button class="btn" data-pm-cheque-status="${c.id}" data-status="collected">تحصيل</button>
              <button class="btn" data-pm-cheque-status="${c.id}" data-status="bounced" style="color:#B3261E;">ارتجاع</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="6" style="text-align:center; color:var(--muted);">لا توجد شيكات</td></tr>'}
        </tbody></table>
      <div class="field-row" style="margin-top:10px;">
        <div class="field"><label>رقم الشيك</label><input id="pmChqNumber"></div>
        <div class="field"><label>البنك</label><input id="pmChqBank"></div>
        <div class="field"><label>المبلغ</label><input type="number" step="0.01" id="pmChqAmount"></div>
        <div class="field"><label>تاريخ الاستحقاق</label><input type="date" id="pmChqDue" value="${todayISO()}"></div>
      </div>
      <p style="color:var(--muted); font-size:11.5px;">يُسجَّل الشيك كاستلام عام لحساب المستأجر (بلا تخصيص لفاتورة مُحدَّدة من هذه الشاشة — خصّصه من شاشة "سندات القبض" في العملاء إن لزم).</p>
      <button class="btn" id="pmChqSaveBtn">استلام شيك</button>
      <div class="msg" id="pmChqMsg" style="display:none; margin-top:6px;"></div>
    </div>

    <div class="form-card">
      <h3>مرفقات العقد</h3>
      ${pcAttachmentsHtml('pmLeaseAtt')}
    </div>`;
  pcRenderAttachmentsList('pmLeaseAtt', '/leases', leaseId, lease.attachments, () => openPmLeaseDetail(leaseId));

  wrap.querySelectorAll('[data-pm-approve-run]').forEach((btn) => {
    btn.onclick = async () => {
      const cashierId = document.getElementById('pmLActionCashier').value;
      if (!cashierId) { alert('اختر الصندوق/الكاشير أولاً'); return; }
      try {
        await Api.post(`/leases/schedule-runs/${btn.dataset.pmApproveRun}/approve`, { cashierId, payMethodLabel: 'آجل - عميل' });
        await openPmLeaseDetail(leaseId);
      } catch (err) { alert(err.message); }
    };
  });
  wrap.querySelectorAll('[data-pm-cheque-status]').forEach((btn) => {
    btn.onclick = async () => {
      if (btn.dataset.status === 'bounced' && !confirm('تأكيد ارتجاع الشيك؟ سيُعاد فتح دين المستأجر بقيد عكسي حقيقي.')) return;
      try { await Api.post(`/leases/cheques/${btn.dataset.pmChequeStatus}/status`, { status: btn.dataset.status }); await openPmLeaseDetail(leaseId); }
      catch (err) { alert(err.message); }
    };
  });
  const ucSaveBtn = document.getElementById('pmUcSaveBtn');
  if (ucSaveBtn) ucSaveBtn.onclick = async () => {
    const msg = document.getElementById('pmUcMsg');
    try {
      await Api.post(`/leases/${leaseId}/utility-charges`, {
        chargeTypeId: document.getElementById('pmUcTypeSel').value,
        periodStart: document.getElementById('pmUcFrom').value, periodEnd: document.getElementById('pmUcTo').value,
        previousReading: document.getElementById('pmUcPrev').value || undefined, currentReading: document.getElementById('pmUcCurr').value || undefined,
        fixedAmount: document.getElementById('pmUcFixed').value || undefined,
      });
      pmMsg(msg, true, 'تمت إضافة الرسم'); await openPmLeaseDetail(leaseId);
    } catch (err) { pmMsg(msg, false, err.message); }
  };
  document.getElementById('pmChqSaveBtn').onclick = async () => {
    const msg = document.getElementById('pmChqMsg');
    try {
      await Api.post(`/leases/${leaseId}/cheques`, {
        chequeNumber: document.getElementById('pmChqNumber').value.trim(), bankName: document.getElementById('pmChqBank').value.trim() || undefined,
        amount: Number(document.getElementById('pmChqAmount').value), dueDate: document.getElementById('pmChqDue').value,
      });
      pmMsg(msg, true, 'تم تسجيل استلام الشيك'); await openPmLeaseDetail(leaseId);
    } catch (err) { pmMsg(msg, false, err.message); }
  };

  const lateFeeBtn = document.getElementById('pmLLateFeeBtn');
  if (lateFeeBtn) lateFeeBtn.onclick = async () => {
    try {
      const r = await Api.post(`/leases/${leaseId}/late-fee-draft`, {});
      alert(`غرامة محتسَبة: ${money(r.run.amount)} (من إجمالي متأخرات ${money(r.overdueTotal)}) — بحالة "مسودة"، اعتمدها من جدول الاستحقاقات أعلاه.`);
      await openPmLeaseDetail(leaseId);
    } catch (err) { alert(err.message); }
  };
  const pctRentBtn = document.getElementById('pmLPctRentBtn');
  if (pctRentBtn) pctRentBtn.onclick = async () => {
    const periodStart = prompt('بداية فترة المبيعات المُبلَّغة (YYYY-MM-DD):', todayISO());
    if (!periodStart) return;
    const periodEnd = prompt('نهاية الفترة (YYYY-MM-DD):', todayISO());
    if (!periodEnd) return;
    const reportedSales = Number(prompt('إجمالي المبيعات المُبلَّغة عنها من المستأجر:', '0'));
    try {
      const r = await Api.post(`/leases/${leaseId}/percentage-rent`, { periodStart, periodEnd, reportedSales });
      alert(`الإيجار النسبي المحتسَب: ${money(r.amount)} — بحالة "مسودة"، اعتمده من جدول الاستحقاقات أعلاه.`);
      await openPmLeaseDetail(leaseId);
    } catch (err) { alert(err.message); }
  };
  const renewBtn = document.getElementById('pmLRenewBtn');
  if (renewBtn) renewBtn.onclick = async () => {
    const newStartDate = prompt('تاريخ بداية العقد الجديد:', lease.end_date);
    if (!newStartDate) return;
    const newEndDate = prompt('تاريخ نهاية العقد الجديد:');
    if (!newEndDate) return;
    const newRentAmount = Number(prompt('الإيجار الجديد (شامل الضريبة):', lease.base_rent));
    const cashierId = document.getElementById('pmLActionCashier').value || undefined;
    try {
      const r = await Api.post(`/leases/${leaseId}/renew`, { newStartDate, newEndDate, newRentAmount, cashierId, payMethodLabel: 'آجل - عميل' });
      alert('تم تجديد العقد بعقد جديد وجدول استحقاقات جديد.');
      await loadPmLeasesList();
      await openPmLeaseDetail(r.lease.id);
    } catch (err) { alert(err.message); }
  };
  const terminateBtn = document.getElementById('pmLTerminateBtn');
  if (terminateBtn) terminateBtn.onclick = async () => {
    if (!confirm('تأكيد إنهاء/إخلاء العقد؟ ستعود الوحدات شاغرة ويُسوَّى/يُسترَد التأمين.')) return;
    const note = prompt('ملاحظة الإخلاء (اختياري):') || undefined;
    const cashierId = document.getElementById('pmLActionCashier').value || undefined;
    if (Number(lease.security_deposit_amount) > 0 && !cashierId) {
      if (!confirm('لم تختر صندوقاً — لن يُسترَد أي مبلغ من التأمين الآن حتى لو تبقّى منه رصيد. المتابعة؟')) return;
    }
    try {
      const r = await Api.post(`/leases/${leaseId}/terminate`, { note, cashierId });
      alert(`تم الإخلاء.${r.securityDepositRefund ? ` استُرِد ${money(r.securityDepositRefund.refundAmount)} من التأمين.` : ''}`);
      await loadPmLeasesList();
      await openPmLeaseDetail(leaseId);
    } catch (err) { alert(err.message); }
  };
}

// ============================================================================================
// 3) سجل الشيكات العام
// ============================================================================================
async function renderLeaseChequesPanel() {
  const panel = document.getElementById('sp-lease-cheques');
  panel.innerHTML = `
    <div class="panel-header"><h2>سجل شيكات الإيجار</h2></div>
    <div class="field-row">
      <div class="field"><label>الحالة</label><select id="pmChqFilter">
        <option value="">الكل</option><option value="in_hand">بالحوزة</option><option value="deposited">مودَع بالبنك</option>
        <option value="collected">محصَّل</option><option value="bounced">مرتجع</option><option value="replaced">مستبدَل</option>
      </select></div>
      <button class="btn" id="pmChqFilterBtn" style="align-self:flex-end;">تطبيق</button>
    </div>
    <div class="form-card"><table><thead><tr><th>الرقم</th><th>المستأجر</th><th>العقد</th><th>البنك</th><th>المبلغ</th><th>الاستحقاق</th><th>الحالة</th></tr></thead><tbody id="pmAllChequesBody"></tbody></table></div>`;
  document.getElementById('pmChqFilterBtn').onclick = loadPmAllCheques;
  await loadPmAllCheques();
}
async function loadPmAllCheques() {
  const status = document.getElementById('pmChqFilter').value;
  const rows = await Api.get(`/leases/cheques/all${status ? '?status=' + status : ''}`);
  document.getElementById('pmAllChequesBody').innerHTML = rows.map((c) => `
    <tr><td>${pmDash(c.cheque_number)}</td><td>${escapeHtml(c.tenant_name)}</td><td>${pmDash(c.lease_no)}</td><td>${pmDash(c.bank_name)}</td>
      <td>${money(c.amount)}</td><td>${pmDash(c.due_date)}</td><td><span class="badge">${PM_CHEQUE_STATUS_LABELS[c.status] || c.status}</span></td></tr>`
  ).join('') || '<tr><td colspan="7" style="text-align:center; color:var(--muted);">لا توجد شيكات</td></tr>';
}

// ============================================================================================
// 4) كتالوج رسوم المرافق
// ============================================================================================
async function renderUtilityChargeTypesPanel() {
  const panel = document.getElementById('sp-utility-charge-types');
  await loadAccounts();
  panel.innerHTML = `
    <div class="panel-header"><h2>كتالوج رسوم المرافق</h2></div>
    <div class="form-card">
      <h3>نوع رسم جديد</h3>
      <div class="field-row">
        <div class="field"><label>الرمز</label><input id="pmUctCode" placeholder="elec"></div>
        <div class="field" style="flex:2;"><label>الاسم</label><input id="pmUctName" placeholder="كهرباء"></div>
        <div class="field"><label>نمط الفوترة</label><select id="pmUctMode"><option value="fixed">مبلغ ثابت</option><option value="metered">بحسب قراءة عدّاد</option></select></div>
      </div>
      <div class="field-row">
        <div class="field"><label>سعر الوحدة (للعدّاد فقط)</label><input type="number" step="0.0001" id="pmUctPrice"></div>
        <div class="field"><label>حساب الإيراد</label><select id="pmUctAccount">${accountOptionsHtml('')}</select></div>
        <div class="field"><label>المعاملة الضريبية</label><select id="pmUctTax">${pmTaxOptionsHtml('taxable')}</select></div>
      </div>
      <button class="btn btn-blue" id="pmUctSaveBtn">حفظ</button>
      <div class="msg" id="pmUctMsg" style="display:none;"></div>
    </div>
    <div class="form-card"><table><thead><tr><th>الرمز</th><th>الاسم</th><th>النمط</th><th>سعر الوحدة</th></tr></thead><tbody id="pmUctTableBody"></tbody></table></div>`;

  document.getElementById('pmUctSaveBtn').onclick = async () => {
    const msg = document.getElementById('pmUctMsg');
    try {
      await Api.post('/leases/utility-charge-types', {
        code: document.getElementById('pmUctCode').value.trim(), name: document.getElementById('pmUctName').value.trim(),
        billingMode: document.getElementById('pmUctMode').value, unitPrice: Number(document.getElementById('pmUctPrice').value) || undefined,
        revenueAccountId: document.getElementById('pmUctAccount').value || undefined, taxTreatment: document.getElementById('pmUctTax').value,
      });
      pmMsg(msg, true, 'تم حفظ نوع الرسم');
      await loadPmUtilityChargeTypes();
    } catch (err) { pmMsg(msg, false, err.message); }
  };
  await loadPmUtilityChargeTypes();
}
async function loadPmUtilityChargeTypes() {
  const rows = await Api.get('/leases/utility-charge-types');
  document.getElementById('pmUctTableBody').innerHTML = rows.map((r) => `
    <tr><td>${pmDash(r.code)}</td><td>${pmDash(r.name)}</td><td>${r.billing_mode === 'metered' ? 'بحسب العدّاد' : 'مبلغ ثابت'}</td><td>${r.unit_price != null ? r.unit_price : '—'}</td></tr>`
  ).join('') || '<tr><td colspan="4" style="text-align:center; color:var(--muted);">لا توجد أنواع رسوم بعد</td></tr>';
}
