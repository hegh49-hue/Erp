// شركة إدارة أملاك للغير (طلب R) — طبقة فوق propertyManagement.js (طلب K). يعيد استخدام
// pmMsg/pmDash/pmTaxOptionsHtml/PM_TAX_LABELS من propertyManagement.js، وpcAttachmentsHtml/
// pcRenderAttachmentsList من purchasing.js، وdepCashierOptionsHtml من deposits.js، وloadAccounts/
// accountOptionsHtml من accounting.js — بدل اختراع نسخ جديدة منها (نفس اصطلاح كل ملف سابق).
const OC_EXP_STATUS_LABELS = { pending_approval: 'بانتظار الاعتماد', posted: 'مُرحَّل', rejected: 'مرفوض' };
const OC_PAYOUT_STATUS_LABELS = { pending_approval: 'بانتظار الاعتماد', approved: 'مُعتمَد', paid: 'مصروف', rejected: 'مرفوض' };
const OC_LEAD_STATUS_LABELS = { new: 'جديد', viewing: 'معاينة', negotiation: 'تفاوض', contract: 'عقد', lost: 'خسارة' };

async function ocAccountOptionsHtml(selected) {
  await loadAccounts();
  return accountOptionsHtml(selected);
}

// ============================================================================================
// 1) الملّاك + ملكية العقار (بند 1)
// ============================================================================================
let ocSelectedOwnerId = null;

async function renderOwnersPanel() {
  const panel = document.getElementById('sp-owners');
  panel.innerHTML = `
    <div class="panel-header"><h2>الملّاك</h2></div>
    <div class="form-card">
      <h3>مالك جديد</h3>
      <div class="field-row">
        <div class="field" style="flex:2;"><label>الاسم</label><input id="ocOwnName"></div>
        <div class="field"><label>الهوية/السجل التجاري</label><input id="ocOwnNationalId"></div>
        <div class="field"><label>الرقم الضريبي</label><input id="ocOwnVat"></div>
        <div class="field"><label>الجوال</label><input id="ocOwnPhone"></div>
      </div>
      <div class="field-row">
        <div class="field" style="flex:2;"><label>العنوان</label><input id="ocOwnAddress"></div>
        <div class="field"><label>اسم البنك</label><input id="ocOwnBankName"></div>
        <div class="field" style="flex:2;"><label>الآيبان</label><input id="ocOwnIban" placeholder="SA..."></div>
      </div>
      <div class="field"><label>ملاحظات</label><input id="ocOwnNotes"></div>
      <div id="ocOwnCfWrap"></div>
      <button class="btn btn-blue" id="ocOwnSaveBtn">حفظ</button>
      <div class="msg" id="ocOwnMsg" style="display:none;"></div>
      <p style="color:var(--muted); font-size:11px;">الحساب البنكي والآيبان يظهران فقط لمن يملك صلاحية "عرض الحساب البنكي والآيبان الخاص بالمالك".</p>
    </div>
    <div class="form-card"><table><thead><tr><th>الرمز</th><th>الاسم</th><th>الجوال</th><th>الرصيد</th><th></th></tr></thead><tbody id="ocOwnersTableBody"></tbody></table></div>
    <div id="ocOwnerDetail"></div>`;

  await ocRenderOwnerCustomFields([]);
  document.getElementById('ocOwnSaveBtn').onclick = async () => {
    const msg = document.getElementById('ocOwnMsg');
    try {
      await Api.post('/owners', {
        name: document.getElementById('ocOwnName').value.trim(),
        nationalId: document.getElementById('ocOwnNationalId').value.trim() || undefined,
        vatNumber: document.getElementById('ocOwnVat').value.trim() || undefined,
        phone: document.getElementById('ocOwnPhone').value.trim() || undefined,
        address: document.getElementById('ocOwnAddress').value.trim() || undefined,
        bankName: document.getElementById('ocOwnBankName').value.trim() || undefined,
        ibanAccount: document.getElementById('ocOwnIban').value.trim() || undefined,
        notes: document.getElementById('ocOwnNotes').value.trim() || undefined,
        customFieldValues: ocCollectOwnerCustomFields(),
      });
      pmMsg(msg, true, 'تم حفظ المالك');
      ['ocOwnName', 'ocOwnNationalId', 'ocOwnVat', 'ocOwnPhone', 'ocOwnAddress', 'ocOwnBankName', 'ocOwnIban', 'ocOwnNotes'].forEach((id) => { document.getElementById(id).value = ''; });
      await loadOcOwnersList();
    } catch (err) { pmMsg(msg, false, err.message); }
  };

  await loadOcOwnersList();
  if (ocSelectedOwnerId) await openOcOwnerDetail(ocSelectedOwnerId);
}

async function ocRenderOwnerCustomFields(values) {
  const defs = await Api.get(`/custom-fields/owner?bizType=${companyCache?.business_type || ''}`);
  const wrap = document.getElementById('ocOwnCfWrap');
  if (!defs.length) { wrap.innerHTML = ''; return; }
  const byKey = new Map((values || []).map((v) => [v.fieldKey, v.value]));
  wrap.innerHTML = '<div class="field-row">' + defs.map((d) => {
    const val = byKey.get(d.fieldKey);
    const type = d.field_type === 'number' ? 'number' : d.field_type === 'date' ? 'date' : 'text';
    return `<div class="field"><label>${escapeHtml(d.label)}${d.is_required ? ' *' : ''}</label><input class="oc-own-cf-input" data-key="${d.field_key}" type="${type}" value="${val != null ? escapeHtml(String(val)) : ''}"${d.is_required ? ' required' : ''}></div>`;
  }).join('') + '</div>';
}
function ocCollectOwnerCustomFields() {
  const out = {};
  document.querySelectorAll('#ocOwnCfWrap .oc-own-cf-input').forEach((el) => { out[el.dataset.key] = el.value || null; });
  return out;
}

async function loadOcOwnersList() {
  const [rows, balances] = await Promise.all([Api.get('/owners'), Api.get('/reports/owners/owners/balances')]);
  const balanceById = new Map(balances.map((b) => [b.id, b.balance]));
  document.getElementById('ocOwnersTableBody').innerHTML = rows.map((r) => `
    <tr><td>${pmDash(r.code)}</td><td>${escapeHtml(r.name)}</td><td>${pmDash(r.extra?.phone)}</td><td>${money(balanceById.get(r.id))}</td>
      <td><button class="btn" data-oc-owner-detail="${r.id}">تفاصيل</button></td></tr>`
  ).join('') || '<tr><td colspan="5" style="text-align:center; color:var(--muted);">لا يوجد ملّاك بعد</td></tr>';
  document.querySelectorAll('[data-oc-owner-detail]').forEach((btn) => { btn.onclick = () => openOcOwnerDetail(btn.dataset.ocOwnerDetail); });
}

async function openOcOwnerDetail(ownerId) {
  ocSelectedOwnerId = ownerId;
  const [owner, properties] = await Promise.all([Api.get(`/owners/${ownerId}`), Api.get('/properties')]);
  const wrap = document.getElementById('ocOwnerDetail');
  wrap.innerHTML = `
    <div class="form-card">
      <h3>${escapeHtml(owner.name)} (${escapeHtml(owner.code)}) — الرصيد: ${money(owner.balance)}</h3>
      <p style="color:var(--muted); font-size:12.5px;">
        الهوية/السجل: ${pmDash(owner.extra?.nationalId)} — الرقم الضريبي: ${pmDash(owner.extra?.vatNumber)} — الجوال: ${pmDash(owner.extra?.phone)}<br>
        ${owner.extra?.bankInfoHidden ? 'الحساب البنكي/الآيبان: محجوب (بلا صلاحية)' : `البنك: ${pmDash(owner.extra?.bankName)} — الآيبان: ${pmDash(owner.extra?.ibanAccount)}`}
      </p>
      <h4>ملكية العقارات</h4>
      <table><thead><tr><th>الملك</th><th>النسبة %</th><th></th></tr></thead>
        <tbody>${(owner.properties || []).map((p) => `<tr><td>${escapeHtml(p.property_name)}</td><td>${p.ownership_percent}</td>
          <td><button class="btn" data-oc-unlink-property="${p.property_id}" data-oc-unlink-link="${p.id}" style="color:#B3261E;">فصل</button></td></tr>`).join('') || '<tr><td colspan="3" style="text-align:center; color:var(--muted);">لا توجد عقارات مرتبطة</td></tr>'}
        </tbody></table>
      <div class="field-row" style="margin-top:10px;">
        <div class="field" style="flex:2;"><label>ربط عقار</label><select id="ocLinkPropertySel"><option value="">اختر عقاراً...</option>${properties.map((p) => `<option value="${p.id}">${escapeHtml(p.name)} (${escapeHtml(p.code)})</option>`).join('')}</select></div>
        <div class="field"><label>نسبة الملكية %</label><input type="number" step="0.01" id="ocLinkPercent" value="100"></div>
        <button class="btn" id="ocLinkBtn" style="align-self:flex-end;">ربط</button>
      </div>
      <div class="msg" id="ocOwnerDetailMsg" style="display:none; margin-top:6px;"></div>
      <h4 style="margin-top:14px;">مرفقات (صك/وكالة/عقد إدارة)</h4>
      ${pcAttachmentsHtml('ocOwnerAtt')}
    </div>`;
  pcRenderAttachmentsList('ocOwnerAtt', '/owners', ownerId, owner.attachments, () => openOcOwnerDetail(ownerId));
  wrap.querySelectorAll('[data-oc-unlink-link]').forEach((btn) => {
    btn.onclick = async () => {
      if (!confirm('فصل ملكية هذا العقار عن المالك؟')) return;
      await Api.del(`/properties/${btn.dataset.ocUnlinkProperty}/owners/${btn.dataset.ocUnlinkLink}`);
      await openOcOwnerDetail(ownerId);
    };
  });
  document.getElementById('ocLinkBtn').onclick = async () => {
    const msg = document.getElementById('ocOwnerDetailMsg');
    const propertyId = document.getElementById('ocLinkPropertySel').value;
    if (!propertyId) { pmMsg(msg, false, 'اختر عقاراً'); return; }
    try {
      await Api.post(`/properties/${propertyId}/owners`, { ownerEntityId: ownerId, ownershipPercent: Number(document.getElementById('ocLinkPercent').value) || 100 });
      pmMsg(msg, true, 'تم الربط');
      await openOcOwnerDetail(ownerId);
    } catch (err) { pmMsg(msg, false, err.message); }
  };
}

// ============================================================================================
// 2) عقود إدارة الملّاك (بند 2)
// ============================================================================================
async function renderManagementContractsPanel() {
  const panel = document.getElementById('sp-management-contracts');
  const [properties, owners] = await Promise.all([Api.get('/properties'), Api.get('/owners')]);
  panel.innerHTML = `
    <div class="panel-header"><h2>عقود إدارة الملّاك</h2></div>
    <div class="form-card">
      <h3>عقد إدارة جديد</h3>
      <div class="field-row">
        <div class="field"><label>العقار</label><select id="ocMcProperty"><option value="">اختر عقاراً...</option>${properties.map((p) => `<option value="${p.id}">${escapeHtml(p.name)} (${escapeHtml(p.code)})</option>`).join('')}</select></div>
        <div class="field"><label>المالك</label><select id="ocMcOwner"><option value="">اختر مالكاً...</option>${owners.map((o) => `<option value="${o.id}">${escapeHtml(o.name)}</option>`).join('')}</select></div>
        <div class="field"><label>تاريخ البداية</label><input type="date" id="ocMcStart" value="${todayISO()}"></div>
        <div class="field"><label>تاريخ النهاية (اختياري)</label><input type="date" id="ocMcEnd"></div>
      </div>
      <div class="field-row">
        <div class="field"><label>أساس أتعاب الإدارة</label><select id="ocMcFeeBasis"><option value="collected">% من المُحصَّل (الافتراضي)</option><option value="due">% من المستحق (عند أول تحصيل)</option></select></div>
        <div class="field"><label>نسبة الأتعاب %</label><input type="number" step="0.01" id="ocMcFeePct"></div>
        <div class="field"><label>أو مبلغ أتعاب ثابت دوري</label><input type="number" step="0.01" id="ocMcFeeAmt"></div>
        <div class="field"><label>المعاملة الضريبية للأتعاب</label><select id="ocMcFeeTax">${pmTaxOptionsHtml('taxable')}</select></div>
      </div>
      <div class="field-row">
        <div class="field"><label>عمولة تأجير جديد %</label><input type="number" step="0.01" id="ocMcLeasePct"></div>
        <div class="field"><label>أو مبلغ ثابت</label><input type="number" step="0.01" id="ocMcLeaseAmt"></div>
        <div class="field"><label>عمولة تجديد %</label><input type="number" step="0.01" id="ocMcRenewPct"></div>
        <div class="field"><label>أو مبلغ ثابت</label><input type="number" step="0.01" id="ocMcRenewAmt"></div>
      </div>
      <div class="field-row">
        <div class="field"><label>مهلة الصرف بعد التحصيل (أيام)</label><input type="number" id="ocMcPayoutDays" value="0"></div>
        <div class="field"><label>الحد الأدنى للرصيد المحتجز</label><input type="number" step="0.01" id="ocMcMinBalance" value="0"></div>
        <div class="field"><label>سقف مصروفات الصيانة بلا موافقة</label><input type="number" step="0.01" id="ocMcExpenseThreshold" placeholder="يرث حد المنشأة إن تُرِك فارغاً"></div>
      </div>
      <p style="color:var(--muted); font-size:11.5px; line-height:1.8;">
        ملاحظة: جهة إصدار فاتورة الإيجار نفسها (باسم المالك أو باسم الشركة) تُضبَط لكل عقد إيجار على حدة من شاشة "عقود الإيجار"، لا من هنا.
      </p>
      <button class="btn btn-blue" id="ocMcSaveBtn">حفظ عقد الإدارة</button>
      <div class="msg" id="ocMcMsg" style="display:none;"></div>
    </div>
    <div class="form-card"><table><thead><tr><th>العقار</th><th>المالك</th><th>أساس الأتعاب</th><th>النسبة/المبلغ</th><th>الحالة</th><th></th></tr></thead><tbody id="ocMcTableBody"></tbody></table></div>`;

  document.getElementById('ocMcSaveBtn').onclick = async () => {
    const msg = document.getElementById('ocMcMsg');
    const propertyId = document.getElementById('ocMcProperty').value;
    const ownerEntityId = document.getElementById('ocMcOwner').value;
    if (!propertyId || !ownerEntityId) { pmMsg(msg, false, 'اختر العقار والمالك'); return; }
    try {
      await Api.post('/management-contracts', {
        propertyId, ownerEntityId,
        startDate: document.getElementById('ocMcStart').value, endDate: document.getElementById('ocMcEnd').value || undefined,
        feeBasis: document.getElementById('ocMcFeeBasis').value,
        feePercent: Number(document.getElementById('ocMcFeePct').value) || undefined,
        feeAmount: Number(document.getElementById('ocMcFeeAmt').value) || undefined,
        feeTaxTreatment: document.getElementById('ocMcFeeTax').value,
        leasingCommissionPercent: Number(document.getElementById('ocMcLeasePct').value) || undefined,
        leasingCommissionAmount: Number(document.getElementById('ocMcLeaseAmt').value) || undefined,
        renewalCommissionPercent: Number(document.getElementById('ocMcRenewPct').value) || undefined,
        renewalCommissionAmount: Number(document.getElementById('ocMcRenewAmt').value) || undefined,
        payoutTermsDays: Number(document.getElementById('ocMcPayoutDays').value) || 0,
        minRetainedBalance: Number(document.getElementById('ocMcMinBalance').value) || 0,
        expenseApprovalThreshold: document.getElementById('ocMcExpenseThreshold').value ? Number(document.getElementById('ocMcExpenseThreshold').value) : undefined,
      });
      pmMsg(msg, true, 'تم حفظ عقد الإدارة');
      await loadOcManagementContractsList();
    } catch (err) { pmMsg(msg, false, err.message); }
  };
  await loadOcManagementContractsList();
}

async function loadOcManagementContractsList() {
  const rows = await Api.get('/management-contracts');
  document.getElementById('ocMcTableBody').innerHTML = rows.map((r) => `
    <tr><td>${pmDash(r.property_name)}</td><td>${pmDash(r.owner_name)}</td><td>${r.fee_basis === 'due' ? 'من المستحق' : 'من المُحصَّل'}</td>
      <td>${r.fee_percent ? r.fee_percent + '%' : money(r.fee_amount)}</td>
      <td><span class="badge">${r.status === 'active' ? 'نشِط' : r.status === 'ended' ? 'منتهٍ' : 'مسودة'}</span></td>
      <td>${r.status === 'active' ? `<button class="btn" data-oc-mc-end="${r.id}" style="color:#B3261E;">إنهاء</button>` : ''}</td></tr>`
  ).join('') || '<tr><td colspan="6" style="text-align:center; color:var(--muted);">لا توجد عقود إدارة بعد</td></tr>';
  document.querySelectorAll('[data-oc-mc-end]').forEach((btn) => {
    btn.onclick = async () => { if (!confirm('إنهاء عقد الإدارة هذا؟')) return; await Api.post(`/management-contracts/${btn.dataset.ocMcEnd}/end`, {}); await loadOcManagementContractsList(); };
  });
}

// ============================================================================================
// 3) مصروفات نيابة عن مالك (بند 6)
// ============================================================================================
async function renderOwnerExpensesPanel() {
  const panel = document.getElementById('sp-owner-expenses');
  const [properties, owners, accountsHtml, cashierOptions, openMaintenance] = await Promise.all([
    Api.get('/properties'), Api.get('/owners'), ocAccountOptionsHtml(''), depCashierOptionsHtml(''), Api.get('/reports/owners/maintenance-open'),
  ]);
  panel.innerHTML = `
    <div class="panel-header"><h2>مصروفات نيابة عن مالك</h2></div>
    <div class="form-card">
      <h3>تسجيل مصروف</h3>
      <div class="field-row">
        <div class="field"><label>العقار</label><select id="ocExpProperty"><option value="">اختر عقاراً...</option>${properties.map((p) => `<option value="${p.id}">${escapeHtml(p.name)}</option>`).join('')}</select></div>
        <div class="field"><label>المالك</label><select id="ocExpOwner"><option value="">اختر مالكاً...</option>${owners.map((o) => `<option value="${o.id}">${escapeHtml(o.name)}</option>`).join('')}</select></div>
        <div class="field"><label>المبلغ</label><input type="number" step="0.01" id="ocExpAmount"></div>
      </div>
      <div class="field-row">
        <div class="field" style="flex:2;"><label>الوصف</label><input id="ocExpDesc"></div>
        <div class="field"><label>طلب الصيانة (اختياري)</label><select id="ocExpWorkOrder"><option value="">—</option>${openMaintenance.map((w) => `<option value="${w.id}">${escapeHtml(w.doc_no)}${w.property_name ? ` — ${escapeHtml(w.property_name)} / ${escapeHtml(w.unit_code)}` : ''}</option>`).join('')}</select></div>
        <div class="field"><label>المرجع (رقم الفاتورة/السند...)</label><input id="ocExpRef"></div>
      </div>
      <div class="field-row">
        <div class="field"><label>حساب الدفع (نقد/بنك)</label><select id="ocExpPayAccount">${accountsHtml}</select></div>
        <div class="field"><label>الصندوق/الكاشير</label><select id="ocExpPayEntity"><option value="">—</option>${cashierOptions}</select></div>
      </div>
      <button class="btn btn-blue" id="ocExpSaveBtn">حفظ</button>
      <div class="msg" id="ocExpMsg" style="display:none;"></div>
      <p style="color:var(--muted); font-size:11px;">مصروف أعلى من السقف المتفق عليه مع المالك (في عقد الإدارة أو حد المنشأة الافتراضي) يبقى بانتظار الاعتماد ولا يُرحَّل حتى يُعتمَد.</p>
    </div>
    <div class="form-card"><table><thead><tr><th>العقار</th><th>المالك</th><th>المبلغ</th><th>الوصف</th><th>الحالة</th><th></th></tr></thead><tbody id="ocExpTableBody"></tbody></table></div>`;

  document.getElementById('ocExpSaveBtn').onclick = async () => {
    const msg = document.getElementById('ocExpMsg');
    const propertyId = document.getElementById('ocExpProperty').value;
    const ownerEntityId = document.getElementById('ocExpOwner').value;
    if (!propertyId || !ownerEntityId) { pmMsg(msg, false, 'اختر العقار والمالك'); return; }
    try {
      await Api.post('/owner-expenses', {
        propertyId, ownerEntityId, amount: Number(document.getElementById('ocExpAmount').value),
        description: document.getElementById('ocExpDesc').value.trim() || undefined,
        workOrderId: document.getElementById('ocExpWorkOrder').value || undefined,
        referenceNo: document.getElementById('ocExpRef').value.trim() || undefined,
        payAccountId: document.getElementById('ocExpPayAccount').value || undefined,
        payEntityId: document.getElementById('ocExpPayEntity').value || undefined,
      });
      pmMsg(msg, true, 'تم تسجيل المصروف');
      document.getElementById('ocExpAmount').value = ''; document.getElementById('ocExpDesc').value = ''; document.getElementById('ocExpRef').value = '';
      await loadOcOwnerExpensesList();
    } catch (err) { pmMsg(msg, false, err.message); }
  };
  await loadOcOwnerExpensesList();
}

async function loadOcOwnerExpensesList() {
  const rows = await Api.get('/owner-expenses');
  document.getElementById('ocExpTableBody').innerHTML = rows.map((r) => `
    <tr><td>${pmDash(r.property_name)}</td><td>${pmDash(r.owner_name)}</td><td>${money(r.amount)}</td><td>${pmDash(r.description)}</td>
      <td><span class="badge">${OC_EXP_STATUS_LABELS[r.status] || r.status}</span></td>
      <td>${r.status === 'pending_approval' ? `<button class="btn" data-oc-exp-approve="${r.id}">اعتماد</button>` : ''}</td></tr>`
  ).join('') || '<tr><td colspan="6" style="text-align:center; color:var(--muted);">لا توجد مصروفات بعد</td></tr>';
  document.querySelectorAll('[data-oc-exp-approve]').forEach((btn) => {
    btn.onclick = async () => {
      try { await Api.post(`/owner-expenses/${btn.dataset.ocExpApprove}/approve`, {}); await loadOcOwnerExpensesList(); }
      catch (err) { alert(err.message); }
    };
  });
}

// ============================================================================================
// 4) صرف الملّاك (بند 7)
// ============================================================================================
async function renderOwnerPayoutsPanel() {
  const panel = document.getElementById('sp-owner-payouts');
  const [owners, accountsHtml, cashierOptions] = await Promise.all([Api.get('/owners'), ocAccountOptionsHtml(''), depCashierOptionsHtml('')]);
  panel.innerHTML = `
    <div class="panel-header"><h2>صرف دفعات الملّاك</h2></div>
    <div class="form-card">
      <h3>صرف جديد</h3>
      <div class="field-row">
        <div class="field"><label>المالك</label><select id="ocPayoutOwner"><option value="">اختر مالكاً...</option>${owners.map((o) => `<option value="${o.id}">${escapeHtml(o.name)}</option>`).join('')}</select></div>
        <div class="field"><label>الرصيد الحالي</label><input id="ocPayoutBalance" readonly></div>
        <div class="field"><label>المبلغ</label><input type="number" step="0.01" id="ocPayoutAmount"></div>
        <div class="field"><label>تاريخ الصرف</label><input type="date" id="ocPayoutDate" value="${todayISO()}"></div>
      </div>
      <div class="field-row">
        <div class="field"><label>حساب الصرف (نقد/بنك)</label><select id="ocPayoutAccount">${accountsHtml}</select></div>
        <div class="field"><label>الصندوق/الكاشير</label><select id="ocPayoutEntity"><option value="">—</option>${cashierOptions}</select></div>
        <div class="field" style="flex:2;"><label>ملاحظة</label><input id="ocPayoutNote"></div>
      </div>
      <button class="btn btn-blue" id="ocPayoutSaveBtn">تسجيل الصرف</button>
      <div class="msg" id="ocPayoutMsg" style="display:none;"></div>
      <p style="color:var(--muted); font-size:11px;">يُسجَّل الصرف بانتظار الاعتماد، ولا يُعتمَد أبداً إن كان أكبر من رصيد المالك الحالي.</p>
    </div>
    <div class="form-card"><table><thead><tr><th>المالك</th><th>المبلغ</th><th>التاريخ</th><th>الحالة</th><th></th></tr></thead><tbody id="ocPayoutTableBody"></tbody></table></div>`;

  document.getElementById('ocPayoutOwner').onchange = async (e) => {
    if (!e.target.value) { document.getElementById('ocPayoutBalance').value = ''; return; }
    const r = await Api.get(`/owner-payouts/owner/${e.target.value}/balance`);
    document.getElementById('ocPayoutBalance').value = money(r.balance);
  };
  document.getElementById('ocPayoutSaveBtn').onclick = async () => {
    const msg = document.getElementById('ocPayoutMsg');
    const ownerEntityId = document.getElementById('ocPayoutOwner').value;
    if (!ownerEntityId) { pmMsg(msg, false, 'اختر المالك'); return; }
    try {
      await Api.post('/owner-payouts', {
        ownerEntityId, amount: Number(document.getElementById('ocPayoutAmount').value),
        payoutDate: document.getElementById('ocPayoutDate').value,
        payAccountId: document.getElementById('ocPayoutAccount').value || undefined,
        payEntityId: document.getElementById('ocPayoutEntity').value || undefined,
        note: document.getElementById('ocPayoutNote').value.trim() || undefined,
      });
      pmMsg(msg, true, 'تم تسجيل طلب الصرف (بانتظار الاعتماد)');
      document.getElementById('ocPayoutAmount').value = ''; document.getElementById('ocPayoutNote').value = '';
      await loadOcOwnerPayoutsList();
    } catch (err) { pmMsg(msg, false, err.message); }
  };
  await loadOcOwnerPayoutsList();
}

async function loadOcOwnerPayoutsList() {
  const rows = await Api.get('/owner-payouts');
  document.getElementById('ocPayoutTableBody').innerHTML = rows.map((r) => `
    <tr><td>${pmDash(r.owner_name)}</td><td>${money(r.amount)}</td><td>${pmDash(r.payout_date)}</td>
      <td><span class="badge">${OC_PAYOUT_STATUS_LABELS[r.status] || r.status}</span></td>
      <td>${r.status === 'pending_approval' ? `<button class="btn" data-oc-payout-approve="${r.id}">اعتماد</button>` : ''}</td></tr>`
  ).join('') || '<tr><td colspan="5" style="text-align:center; color:var(--muted);">لا توجد عمليات صرف بعد</td></tr>';
  document.querySelectorAll('[data-oc-payout-approve]').forEach((btn) => {
    btn.onclick = async () => {
      try { await Api.post(`/owner-payouts/${btn.dataset.ocPayoutApprove}/approve`, {}); await loadOcOwnerPayoutsList(); }
      catch (err) { alert(err.message); }
    };
  });
}

// ============================================================================================
// 5) التسويق والعملاء المحتملون (بند 9)
// ============================================================================================
async function renderLeadsPanel() {
  const panel = document.getElementById('sp-leads');
  panel.innerHTML = `
    <div class="panel-header"><h2>الوحدات الشاغرة والعملاء المحتملون</h2></div>
    <div class="form-card">
      <h3>الوحدات الشاغرة للتسويق</h3>
      <table><thead><tr><th>العقار</th><th>الوحدة</th><th>المساحة</th><th>النوع</th></tr></thead><tbody id="ocVacantUnitsBody"></tbody></table>
    </div>
    <div class="form-card">
      <h3>عميل محتمل جديد</h3>
      <div class="field-row">
        <div class="field" style="flex:2;"><label>الاسم</label><input id="ocLeadName"></div>
        <div class="field"><label>الجوال</label><input id="ocLeadPhone"></div>
      </div>
      <div class="field-row">
        <div class="field"><label>الميزانية من</label><input type="number" step="0.01" id="ocLeadBudgetMin"></div>
        <div class="field"><label>الميزانية إلى</label><input type="number" step="0.01" id="ocLeadBudgetMax"></div>
        <div class="field"><label>المنطقة المفضَّلة</label><input id="ocLeadArea"></div>
        <div class="field"><label>نوع الوحدة المفضَّل</label><input id="ocLeadUnitType"></div>
      </div>
      <div class="field"><label>ملاحظات</label><input id="ocLeadNotes"></div>
      <button class="btn btn-blue" id="ocLeadSaveBtn">حفظ</button>
      <div class="msg" id="ocLeadMsg" style="display:none;"></div>
    </div>
    <div class="form-card"><table><thead><tr><th>الاسم</th><th>الجوال</th><th>الميزانية</th><th>الحالة</th><th></th></tr></thead><tbody id="ocLeadsTableBody"></tbody></table></div>
    <div id="ocLeadDetail"></div>`;

  const vacant = await Api.get('/leads/vacant-units');
  document.getElementById('ocVacantUnitsBody').innerHTML = vacant.map((u) => `
    <tr><td>${escapeHtml(u.property_name)}</td><td>${escapeHtml(u.code)}</td><td>${u.area_sqm != null ? u.area_sqm : '—'}</td><td>${pmDash(u.unit_type)}</td></tr>`
  ).join('') || '<tr><td colspan="4" style="text-align:center; color:var(--muted);">لا توجد وحدات شاغرة حالياً</td></tr>';

  document.getElementById('ocLeadSaveBtn').onclick = async () => {
    const msg = document.getElementById('ocLeadMsg');
    try {
      await Api.post('/leads', {
        name: document.getElementById('ocLeadName').value.trim(),
        phone: document.getElementById('ocLeadPhone').value.trim() || undefined,
        budgetMin: Number(document.getElementById('ocLeadBudgetMin').value) || undefined,
        budgetMax: Number(document.getElementById('ocLeadBudgetMax').value) || undefined,
        areaPreference: document.getElementById('ocLeadArea').value.trim() || undefined,
        unitTypePreference: document.getElementById('ocLeadUnitType').value.trim() || undefined,
        notes: document.getElementById('ocLeadNotes').value.trim() || undefined,
      });
      pmMsg(msg, true, 'تم حفظ العميل المحتمل');
      ['ocLeadName', 'ocLeadPhone', 'ocLeadBudgetMin', 'ocLeadBudgetMax', 'ocLeadArea', 'ocLeadUnitType', 'ocLeadNotes'].forEach((id) => { document.getElementById(id).value = ''; });
      await loadOcLeadsList();
    } catch (err) { pmMsg(msg, false, err.message); }
  };
  await loadOcLeadsList();
}

async function loadOcLeadsList() {
  const rows = await Api.get('/leads');
  document.getElementById('ocLeadsTableBody').innerHTML = rows.map((r) => `
    <tr><td>${escapeHtml(r.name)}</td><td>${pmDash(r.phone)}</td><td>${r.budget_min || r.budget_max ? `${pmDash(r.budget_min)} - ${pmDash(r.budget_max)}` : '—'}</td>
      <td><span class="badge">${OC_LEAD_STATUS_LABELS[r.status] || r.status}</span></td>
      <td><button class="btn" data-oc-lead-detail="${r.id}">فتح</button></td></tr>`
  ).join('') || '<tr><td colspan="5" style="text-align:center; color:var(--muted);">لا يوجد عملاء محتملون بعد</td></tr>';
  document.querySelectorAll('[data-oc-lead-detail]').forEach((btn) => { btn.onclick = () => openOcLeadDetail(btn.dataset.ocLeadDetail); });
}

async function openOcLeadDetail(leadId) {
  const [lead, units] = await Promise.all([Api.get(`/leads/${leadId}`), Api.get('/leads/vacant-units')]);
  const wrap = document.getElementById('ocLeadDetail');
  wrap.innerHTML = `
    <div class="form-card">
      <h3>${escapeHtml(lead.name)} — <span class="badge">${OC_LEAD_STATUS_LABELS[lead.status] || lead.status}</span></h3>
      <div class="field-row">
        <div class="field"><label>الحالة</label><select id="ocLeadStatusSel">${Object.entries(OC_LEAD_STATUS_LABELS).map(([k, l]) => `<option value="${k}" ${k === lead.status ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
        <button class="btn" id="ocLeadStatusSaveBtn" style="align-self:flex-end;">حفظ الحالة</button>
      </div>
      <h4>المعاينات</h4>
      <table><thead><tr><th>الوحدة</th><th>الموعد</th><th>الحالة</th></tr></thead>
        <tbody>${(lead.viewings || []).map((v) => `<tr><td>${pmDash(v.unit_code)}</td><td>${pmDash(v.scheduled_at)}</td><td>${pmDash(v.status)}</td></tr>`).join('') || '<tr><td colspan="3" style="text-align:center; color:var(--muted);">لا توجد معاينات</td></tr>'}</tbody></table>
      <div class="field-row" style="margin-top:8px;">
        <div class="field"><label>وحدة</label><select id="ocLeadViewUnit"><option value="">اختر وحدة...</option>${units.map((u) => `<option value="${u.id}">${escapeHtml(u.property_name)} / ${escapeHtml(u.code)}</option>`).join('')}</select></div>
        <div class="field"><label>الموعد</label><input type="datetime-local" id="ocLeadViewAt"></div>
        <button class="btn" id="ocLeadViewSaveBtn" style="align-self:flex-end;">جدولة معاينة</button>
      </div>
      <div class="msg" id="ocLeadDetailMsg" style="display:none; margin-top:8px;"></div>
      <h4 style="margin-top:14px;">تحويل إلى مستأجر وعقد إيجار (زر واحد)</h4>
      <div class="field-row">
        <div class="field"><label>الوحدة</label><select id="ocConvertUnit"><option value="">اختر وحدة...</option>${units.map((u) => `<option value="${u.id}">${escapeHtml(u.property_name)} / ${escapeHtml(u.code)}</option>`).join('')}</select></div>
        <div class="field"><label>تاريخ البداية</label><input type="date" id="ocConvertStart" value="${todayISO()}"></div>
        <div class="field"><label>تاريخ النهاية</label><input type="date" id="ocConvertEnd"></div>
        <div class="field"><label>الإيجار (شامل الضريبة)</label><input type="number" step="0.01" id="ocConvertRent"></div>
        <div class="field"><label>الدورية</label><select id="ocConvertPeriod">${Object.entries(PM_PERIOD_LABELS).map(([k, l]) => `<option value="${k}">${l}</option>`).join('')}</select></div>
      </div>
      <button class="btn btn-blue" id="ocConvertBtn">تحويل إلى عقد إيجار</button>
    </div>`;

  document.getElementById('ocLeadStatusSaveBtn').onclick = async () => {
    await Api.put(`/leads/${leadId}`, { status: document.getElementById('ocLeadStatusSel').value });
    await loadOcLeadsList(); await openOcLeadDetail(leadId);
  };
  document.getElementById('ocLeadViewSaveBtn').onclick = async () => {
    const msg = document.getElementById('ocLeadDetailMsg');
    const unitId = document.getElementById('ocLeadViewUnit').value;
    if (!unitId || !document.getElementById('ocLeadViewAt').value) { pmMsg(msg, false, 'اختر الوحدة والموعد'); return; }
    try {
      await Api.post(`/leads/${leadId}/viewings`, { unitId, scheduledAt: document.getElementById('ocLeadViewAt').value });
      await openOcLeadDetail(leadId);
    } catch (err) { pmMsg(msg, false, err.message); }
  };
  document.getElementById('ocConvertBtn').onclick = async () => {
    const msg = document.getElementById('ocLeadDetailMsg');
    const propertyUnitId = document.getElementById('ocConvertUnit').value;
    if (!propertyUnitId) { pmMsg(msg, false, 'اختر الوحدة'); return; }
    try {
      const result = await Api.post(`/leads/${leadId}/convert`, {
        propertyUnitIds: [propertyUnitId], periodType: document.getElementById('ocConvertPeriod').value,
        startDate: document.getElementById('ocConvertStart').value, endDate: document.getElementById('ocConvertEnd').value,
        rentAmount: Number(document.getElementById('ocConvertRent').value),
      });
      alert('تم إنشاء المستأجر والعقد بنجاح');
      pmSelectedLeaseId = result.lease.id;
      await loadOcLeadsList();
    } catch (err) { pmMsg(msg, false, err.message); }
  };
}

// ============================================================================================
// 6) الصيانة — عرض مُفلتَر من لوحة أوامر العمل العامة (إعادة استخدام كاملة، بلا شاشة جديدة من
// الصفر؛ طلب صيانة = أمر عمل kind='maintenance' مرتبط بـ refType='property_unit').
// ============================================================================================
async function ocLoadAllUnits() {
  const properties = await Api.get('/properties');
  return (await Promise.all(properties.map(async (p) => {
    const detail = await Api.get(`/properties/${p.id}`);
    return detail.units.map((u) => ({ ...u, property_name: p.name }));
  }))).flat();
}
async function renderPropertyMaintenancePanel() {
  const panel = document.getElementById('sp-property-maintenance');
  const allUnits = await ocLoadAllUnits();

  panel.innerHTML = `
    <div class="panel-header"><h2>طلبات الصيانة (أملاك مُدارة)</h2></div>
    <div class="form-card">
      <h3>طلب صيانة جديد</h3>
      <div class="field-row">
        <div class="field" style="flex:2;"><label>الوحدة</label><select id="ocMaintUnit"><option value="">اختر وحدة...</option>${allUnits.map((u) => `<option value="${u.id}">${escapeHtml(u.property_name)} / ${escapeHtml(u.code)}</option>`).join('')}</select></div>
        <div class="field"><label>موعد الاستحقاق</label><input type="date" id="ocMaintDue"></div>
      </div>
      <div class="field"><label>وصف الطلب</label><input id="ocMaintNote"></div>
      <button class="btn btn-blue" id="ocMaintSaveBtn">حفظ</button>
      <div class="msg" id="ocMaintMsg" style="display:none;"></div>
      <p style="color:var(--muted); font-size:11px;">من يتحمَّل التكلفة (المالك/المستأجر/الشركة) يُحدَّد لاحقاً عند تسجيل التكلفة الفعلية: مصروف نيابة عن المالك (شاشة "مصروفات نيابة عن مالك")، أو مصروف شركة عادي، أو فاتورة للمستأجر — لا يُحدَّد عند إنشاء الطلب.</p>
    </div>
    <div class="form-card"><table><thead><tr><th>الرقم</th><th>الوحدة</th><th>المرحلة</th><th>الحالة</th><th>الاستحقاق</th><th></th></tr></thead><tbody id="ocMaintTableBody"></tbody></table></div>`;

  document.getElementById('ocMaintSaveBtn').onclick = async () => {
    const msg = document.getElementById('ocMaintMsg');
    const unitId = document.getElementById('ocMaintUnit').value;
    if (!unitId) { pmMsg(msg, false, 'اختر الوحدة'); return; }
    try {
      await Api.post('/work-orders', {
        kind: 'maintenance', refType: 'property_unit', refId: unitId, plannedQty: 1,
        dueDate: document.getElementById('ocMaintDue').value || undefined,
        note: document.getElementById('ocMaintNote').value.trim() || undefined,
      });
      pmMsg(msg, true, 'تم تسجيل طلب الصيانة');
      document.getElementById('ocMaintNote').value = '';
      await loadOcMaintenanceList();
    } catch (err) { pmMsg(msg, false, err.message); }
  };
  await loadOcMaintenanceList();
}

// بطاقة تفاصيل أمر العمل (woFormCard) تعيش داخل شاشة "أوامر العمل" العامة — تُفتَح تلك الشاشة أولاً.
async function ocOpenMaintenanceOrder(id) {
  await openSettingsNode('work-orders');
  await openWoDetail(id);
}
async function loadOcMaintenanceList() {
  const [rows, units] = await Promise.all([Api.get('/work-orders?kind=maintenance'), ocLoadAllUnits()]);
  const unitLabels = new Map(units.map((u) => [u.id, `${u.property_name} / ${u.code}`]));
  document.getElementById('ocMaintTableBody').innerHTML = rows.map((r) => `
    <tr><td>${escapeHtml(r.doc_no)}</td><td>${pmDash(unitLabels.get(r.ref_id))}</td><td>${pmDash(r.stage_label)}</td><td>${pmDash(r.status)}</td>
      <td>${pmDash(r.due_date)}</td><td><button class="btn" onclick="ocOpenMaintenanceOrder('${r.id}')">فتح</button></td></tr>`
  ).join('') || '<tr><td colspan="6" style="text-align:center; color:var(--muted);">لا توجد طلبات صيانة بعد</td></tr>';
}
