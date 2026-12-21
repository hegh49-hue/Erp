// Suppliers module frontend — talks to backend/src/routes/suppliers.js.
// A supplier is a subledger_entities row (account 2000), same pattern as customers.
const SUPPLIER_TYPE_LABELS = { company: 'شركة', institution: 'مؤسسة', individual: 'فرد' };
const SUPPLIER_PAYMENT_TERMS_LABELS = { cash: 'نقدي', net30: 'آجل 30 يوماً', net60: 'آجل 60 يوماً', net90: 'آجل 90 يوماً' };
const SUPPLIER_VAT_STATUS_LABELS = { subject: 'خاضع', exempt: 'غير خاضع', zero_rated: 'صفري', imported: 'مستورد' };
const SUPPLIER_ATTACHMENT_TYPE_LABELS = { commercial_registration: 'السجل التجاري', vat_certificate: 'شهادة الضريبة', contract: 'العقد', other: 'أخرى' };

let suppliersListCache = [];
let suppliersItemsCache = null; // lazy-loaded from /inventory/items for the supplier-items picker
let suppCurrentContacts = [];
let suppCurrentItems = [];
let suppCurrentAttachments = [];
let suppEditingId = null;

function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (e) => resolve(e.target.result);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

async function renderSuppliersPanel() {
  document.getElementById('suppSearchInput').oninput = debounceSupplierSearch;
  document.getElementById('suppStatusFilter').onchange = loadSuppliersList;
  document.getElementById('suppSelectAll').onchange = (e) => {
    document.querySelectorAll('.supp-row-check').forEach((c) => { c.checked = e.target.checked; });
  };
  document.getElementById('suppBulkDeleteBtn').style.display = currentUser?.role === 'admin' ? '' : 'none';
  document.getElementById('suppNewBtn').onclick = () => openSupplierForm(null);
  document.getElementById('suppCancelBtn').onclick = closeSupplierForm;
  document.getElementById('suppSaveBtn').onclick = saveSupplierForm;
  document.getElementById('suppAddContactBtn').onclick = () => { suppCurrentContacts.push({ name: '', phone: '', email: '', title: '', isPrimary: suppCurrentContacts.length === 0 }); renderSupplierContacts(); };
  document.getElementById('suppAddItemBtn').onclick = () => { suppCurrentItems.push({ itemId: '', agreedPrice: '' }); renderSupplierItems(); };
  document.getElementById('suppDeleteBtn').onclick = deleteSupplier;
  document.getElementById('suppArchiveToggleBtn').onclick = toggleSupplierArchive;
  document.getElementById('suppAttachmentFileInput').onchange = uploadSupplierAttachment;
  document.getElementById('suppRecordPaymentBtn').onclick = recordSupplierPayment;
  document.getElementById('suppBulkDeleteBtn').onclick = bulkDeleteSuppliers;
  closeSupplierForm();
  await loadSuppliersList();
}

let suppSearchTimer = null;
function debounceSupplierSearch() {
  clearTimeout(suppSearchTimer);
  suppSearchTimer = setTimeout(loadSuppliersList, 300);
}

async function loadSuppliersList() {
  const q = document.getElementById('suppSearchInput').value.trim();
  const status = document.getElementById('suppStatusFilter').value;
  const params = new URLSearchParams();
  if (q) params.set('query', q);
  if (status) params.set('status', status);
  try {
    suppliersListCache = await Api.get('/suppliers' + (params.toString() ? `?${params}` : ''));
    renderSuppliersTable();
  } catch (err) {
    const msg = document.getElementById('suppListMsg');
    msg.className = 'msg err'; msg.textContent = err.message; msg.style.display = 'block';
  }
}

function renderSuppliersTable() {
  const body = document.getElementById('suppTableBody');
  document.getElementById('suppSelectAll').checked = false;
  body.innerHTML = suppliersListCache.map((s) => `
    <tr>
      <td><input type="checkbox" class="supp-row-check" data-id="${s.id}"></td>
      <td class="mono">${escapeHtml(s.code)}</td>
      <td><a href="#" onclick="openSupplierForm('${s.id}'); return false;">${escapeHtml(s.name)}</a></td>
      <td>${SUPPLIER_TYPE_LABELS[s.extra?.supplierType] || ''}</td>
      <td>${money(s.balance ?? 0)}</td>
      <td>${s.is_active ? 'نشط' : 'موقوف'}</td>
      <td><button class="btn" onclick="openSupplierForm('${s.id}')">فتح</button></td>
    </tr>`).join('') || '<tr><td colspan="7" style="text-align:center; color:var(--muted);">لا يوجد موردون</td></tr>';
}

async function ensureSupplierItemsCache() {
  if (suppliersItemsCache) return suppliersItemsCache;
  suppliersItemsCache = await Api.get('/inventory/items');
  return suppliersItemsCache;
}

function supplierItemOptions(selectedId) {
  return (suppliersItemsCache || []).map((it) => `<option value="${it.id}" ${String(it.id) === String(selectedId) ? 'selected' : ''}>${escapeHtml(it.name)} (${escapeHtml(it.sku || '')})</option>`).join('');
}

function renderSupplierContacts() {
  const el = document.getElementById('suppContactsList');
  el.innerHTML = suppCurrentContacts.map((c, i) => `
    <div class="field-row" style="align-items:flex-end;">
      <div class="field"><label>الاسم</label><input data-i="${i}" data-k="name" class="supp-contact-field" value="${escapeHtml(c.name)}"></div>
      <div class="field"><label>الجوال</label><input data-i="${i}" data-k="phone" class="supp-contact-field" value="${escapeHtml(c.phone || '')}"></div>
      <div class="field"><label>البريد</label><input data-i="${i}" data-k="email" class="supp-contact-field" value="${escapeHtml(c.email || '')}"></div>
      <div class="field"><label>الصفة</label><input data-i="${i}" data-k="title" class="supp-contact-field" value="${escapeHtml(c.title || '')}"></div>
      <div class="field" style="flex:0 0 auto;"><label><input type="checkbox" data-i="${i}" class="supp-contact-primary" ${c.isPrimary ? 'checked' : ''}> أساسي</label></div>
      <button class="btn" data-i="${i}" onclick="removeSupplierContact(${i})" style="color:#B3261E;">حذف</button>
    </div>`).join('');
  el.querySelectorAll('.supp-contact-field').forEach((inp) => {
    inp.oninput = () => { suppCurrentContacts[inp.dataset.i][inp.dataset.k] = inp.value; };
  });
  el.querySelectorAll('.supp-contact-primary').forEach((inp) => {
    inp.onchange = () => { suppCurrentContacts[inp.dataset.i].isPrimary = inp.checked; };
  });
}
function removeSupplierContact(i) { suppCurrentContacts.splice(i, 1); renderSupplierContacts(); }

function renderSupplierItems() {
  const el = document.getElementById('suppItemsList');
  el.innerHTML = suppCurrentItems.map((it, i) => `
    <div class="field-row" style="align-items:flex-end;">
      <div class="field" style="flex:2;"><label>الصنف</label>
        <select data-i="${i}" class="supp-item-select">${supplierItemOptions(it.itemId)}</select>
      </div>
      <div class="field"><label>السعر المتفق عليه</label><input data-i="${i}" type="number" step="0.01" class="supp-item-price" value="${it.agreedPrice ?? ''}"></div>
      <button class="btn" onclick="removeSupplierItem(${i})" style="color:#B3261E;">حذف</button>
    </div>`).join('');
  el.querySelectorAll('.supp-item-select').forEach((sel) => { sel.onchange = () => { suppCurrentItems[sel.dataset.i].itemId = sel.value; }; });
  el.querySelectorAll('.supp-item-price').forEach((inp) => { inp.oninput = () => { suppCurrentItems[inp.dataset.i].agreedPrice = inp.value; }; });
}
function removeSupplierItem(i) { suppCurrentItems.splice(i, 1); renderSupplierItems(); }

function renderSupplierAttachments() {
  const el = document.getElementById('suppAttachmentsList');
  if (!suppEditingId) { el.innerHTML = '<div style="color:var(--muted); font-size:12.5px;">احفظ المورّد أولاً لإضافة مرفقات</div>'; return; }
  el.innerHTML = suppCurrentAttachments.map((a) => `
    <div style="display:flex; align-items:center; gap:8px; padding:4px 0;">
      <span style="flex:1;">${escapeHtml(SUPPLIER_ATTACHMENT_TYPE_LABELS[a.attachment_type] || a.attachment_type)} — ${escapeHtml(a.file_name)}</span>
      <span style="color:var(--muted); font-size:12px;">${a.expiry_date ? 'ينتهي: ' + a.expiry_date : ''}</span>
      <button class="btn" onclick="removeSupplierAttachment('${a.id}')" style="color:#B3261E;">حذف</button>
    </div>`).join('') || '<div style="color:var(--muted); font-size:12.5px;">لا توجد مرفقات</div>';
}

async function uploadSupplierAttachment(e) {
  const file = e.target.files[0];
  const msg = document.getElementById('suppAttachmentMsg');
  if (!file) return;
  if (!suppEditingId) { msg.className = 'msg err'; msg.textContent = 'احفظ المورّد أولاً'; msg.style.display = 'block'; e.target.value = ''; return; }
  try {
    const dataUrl = await fileToDataUrl(file);
    const attachmentType = document.getElementById('suppNewAttachmentType').value;
    const expiryDate = document.getElementById('suppNewAttachmentExpiry').value || null;
    await Api.post(`/suppliers/${suppEditingId}/attachments`, { attachmentType, fileName: file.name, fileDataBase64: dataUrl, expiryDate });
    msg.className = 'msg ok'; msg.textContent = '✓ تم رفع المرفق'; msg.style.display = 'block';
    e.target.value = '';
    await reloadSupplierAttachments();
  } catch (err) { msg.className = 'msg err'; msg.textContent = err.message; msg.style.display = 'block'; }
}

async function removeSupplierAttachment(attachmentId) {
  if (!confirm('حذف هذا المرفق؟')) return;
  await Api.del(`/suppliers/${suppEditingId}/attachments/${attachmentId}`);
  await reloadSupplierAttachments();
}

async function reloadSupplierAttachments() {
  const detail = await Api.get(`/suppliers/${suppEditingId}`);
  suppCurrentAttachments = detail.attachments || [];
  renderSupplierAttachments();
}

function setSupplierBankSectionVisibility() {
  const canSee = currentUser?.role === 'admin';
  document.getElementById('suppBankSectionHeader').style.display = canSee ? '' : 'none';
  document.getElementById('suppBankSection').style.display = canSee ? '' : 'none';
}

async function openSupplierForm(id) {
  await ensureSupplierItemsCache();
  suppEditingId = id;
  suppCurrentContacts = [];
  suppCurrentItems = [];
  suppCurrentAttachments = [];
  document.getElementById('suppFormCard').style.display = 'block';
  document.getElementById('suppFormMsg').style.display = 'none';
  document.getElementById('suppPaymentMsg').style.display = 'none';
  document.getElementById('suppAttachmentMsg').style.display = 'none';
  setSupplierBankSectionVisibility();

  const paymentSectionVisible = !!id;
  document.querySelectorAll('#suppFormCard h4').forEach((h) => { if (h.textContent === 'سداد للمورّد') h.style.display = paymentSectionVisible ? '' : 'none'; });
  document.getElementById('suppRecordPaymentBtn').style.display = paymentSectionVisible ? '' : 'none';
  document.getElementById('suppPaymentAmount').closest('.field-row').style.display = paymentSectionVisible ? '' : 'none';
  document.getElementById('suppPaymentDescription').closest('.field').style.display = paymentSectionVisible ? '' : 'none';

  if (!id) {
    document.getElementById('suppFormTitle').textContent = 'مورّد جديد';
    document.getElementById('suppCode').value = '';
    document.getElementById('suppStatus').value = 'active';
    document.getElementById('suppName').value = '';
    document.getElementById('suppNameEn').value = '';
    document.getElementById('suppType').value = 'company';
    document.getElementById('suppVat').value = '';
    document.getElementById('suppCr').value = '';
    document.getElementById('suppCrExpiry').value = '';
    document.getElementById('suppMunicipalLicense').value = '';
    document.getElementById('suppAddrBuilding').value = '';
    document.getElementById('suppAddrStreet').value = '';
    document.getElementById('suppAddrDistrict').value = '';
    document.getElementById('suppAddrCity').value = '';
    document.getElementById('suppAddrPostal').value = '';
    document.getElementById('suppAddrAdditional').value = '';
    document.getElementById('suppAddrRegion').value = '';
    document.getElementById('suppAddrCountry').value = 'المملكة العربية السعودية';
    document.getElementById('suppPaymentTerms').value = 'cash';
    document.getElementById('suppCreditLimit').value = '';
    document.getElementById('suppCurrency').value = 'SAR';
    document.getElementById('suppPreferredPaymentMethod').value = '';
    document.getElementById('suppLeadTime').value = '';
    document.getElementById('suppMinOrder').value = '';
    document.getElementById('suppDefaultDiscount').value = '';
    document.getElementById('suppVatStatus').value = 'subject';
    document.getElementById('suppBankName').value = '';
    document.getElementById('suppBankIban').value = '';
    document.getElementById('suppBankBeneficiary').value = '';
    document.getElementById('suppArchiveToggleBtn').style.display = 'none';
    document.getElementById('suppDeleteBtn').style.display = 'none';
    renderSupplierContacts();
    renderSupplierItems();
    renderSupplierAttachments();
    document.getElementById('suppFormCard').scrollIntoView({ behavior: 'smooth' });
    return;
  }

  try {
    const s = await Api.get(`/suppliers/${id}`);
    document.getElementById('suppFormTitle').textContent = `مورّد: ${s.name}`;
    document.getElementById('suppCode').value = s.code;
    document.getElementById('suppStatus').value = s.is_active ? 'active' : 'archived';
    document.getElementById('suppName').value = s.name;
    const ex = s.extra || {};
    document.getElementById('suppNameEn').value = ex.nameEn || '';
    document.getElementById('suppType').value = ex.supplierType || 'company';
    document.getElementById('suppVat').value = ex.vatNumber || '';
    document.getElementById('suppCr').value = ex.crNumber || '';
    document.getElementById('suppCrExpiry').value = ex.crExpiryDate || '';
    document.getElementById('suppMunicipalLicense').value = ex.municipalLicenseNumber || '';
    const addr = ex.nationalAddress || {};
    document.getElementById('suppAddrBuilding').value = addr.buildingNumber || '';
    document.getElementById('suppAddrStreet').value = addr.street || '';
    document.getElementById('suppAddrDistrict').value = addr.district || '';
    document.getElementById('suppAddrCity').value = addr.city || '';
    document.getElementById('suppAddrPostal').value = addr.postalCode || '';
    document.getElementById('suppAddrAdditional').value = addr.additionalNumber || '';
    document.getElementById('suppAddrRegion').value = addr.region || '';
    document.getElementById('suppAddrCountry').value = addr.country || 'المملكة العربية السعودية';
    document.getElementById('suppPaymentTerms').value = ex.paymentTerms || 'cash';
    document.getElementById('suppCreditLimit').value = ex.creditLimit || '';
    document.getElementById('suppCurrency').value = ex.currency || 'SAR';
    document.getElementById('suppPreferredPaymentMethod').value = ex.preferredPaymentMethod || '';
    document.getElementById('suppLeadTime').value = ex.leadTimeDays || '';
    document.getElementById('suppMinOrder').value = ex.minOrderAmount || '';
    document.getElementById('suppDefaultDiscount').value = ex.defaultDiscountPercent || '';
    document.getElementById('suppVatStatus').value = ex.vatStatus || 'subject';
    const bank = ex.bank || {};
    document.getElementById('suppBankName').value = bank.bankName || '';
    document.getElementById('suppBankIban').value = bank.iban || '';
    document.getElementById('suppBankBeneficiary').value = bank.beneficiary || '';

    suppCurrentContacts = (s.contacts || []).map((c) => ({ name: c.name, phone: c.phone, email: c.email, title: c.title, isPrimary: !!c.is_primary }));
    suppCurrentItems = (s.items || []).map((it) => ({ itemId: it.item_id, agreedPrice: it.agreed_price }));
    suppCurrentAttachments = s.attachments || [];
    renderSupplierContacts();
    renderSupplierItems();
    renderSupplierAttachments();

    document.getElementById('suppArchiveToggleBtn').style.display = '';
    document.getElementById('suppArchiveToggleBtn').textContent = s.is_active ? 'إيقاف' : 'إعادة تفعيل';
    document.getElementById('suppDeleteBtn').style.display = currentUser?.role === 'admin' ? '' : 'none';
    document.getElementById('suppPaymentDate').value = todayISO();

    document.getElementById('suppFormCard').scrollIntoView({ behavior: 'smooth' });
  } catch (err) {
    const msg = document.getElementById('suppFormMsg');
    msg.className = 'msg err'; msg.textContent = err.message; msg.style.display = 'block';
  }
}

function closeSupplierForm() {
  suppEditingId = null;
  document.getElementById('suppFormCard').style.display = 'none';
}

function collectSupplierNationalAddress() {
  const building = document.getElementById('suppAddrBuilding').value.trim();
  const street = document.getElementById('suppAddrStreet').value.trim();
  const district = document.getElementById('suppAddrDistrict').value.trim();
  const city = document.getElementById('suppAddrCity').value.trim();
  const postalCode = document.getElementById('suppAddrPostal').value.trim();
  const additionalNumber = document.getElementById('suppAddrAdditional').value.trim();
  const region = document.getElementById('suppAddrRegion').value.trim();
  const country = document.getElementById('suppAddrCountry').value.trim();
  if (!building && !street && !district && !city && !postalCode && !additionalNumber && !region) return null;
  return { buildingNumber: building, street, district, city, postalCode, additionalNumber, region, country };
}

async function saveSupplierForm() {
  const msg = document.getElementById('suppFormMsg');
  msg.style.display = 'none';
  const name = document.getElementById('suppName').value.trim();
  if (!name) { msg.className = 'msg err'; msg.textContent = 'اسم المورّد مطلوب'; msg.style.display = 'block'; return; }
  const bankName = document.getElementById('suppBankName').value.trim();
  const bankIban = document.getElementById('suppBankIban').value.trim();
  const bankBeneficiary = document.getElementById('suppBankBeneficiary').value.trim();
  const canSeeBank = currentUser?.role === 'admin';
  const payload = {
    name,
    nameEn: document.getElementById('suppNameEn').value.trim() || null,
    supplierType: document.getElementById('suppType').value,
    vatNumber: document.getElementById('suppVat').value.trim() || null,
    crNumber: document.getElementById('suppCr').value.trim() || null,
    crExpiryDate: document.getElementById('suppCrExpiry').value || null,
    municipalLicenseNumber: document.getElementById('suppMunicipalLicense').value.trim() || null,
    nationalAddress: collectSupplierNationalAddress(),
    paymentTerms: document.getElementById('suppPaymentTerms').value,
    creditLimit: document.getElementById('suppCreditLimit').value || 0,
    currency: document.getElementById('suppCurrency').value.trim() || 'SAR',
    preferredPaymentMethod: document.getElementById('suppPreferredPaymentMethod').value.trim() || null,
    leadTimeDays: document.getElementById('suppLeadTime').value || 0,
    minOrderAmount: document.getElementById('suppMinOrder').value || 0,
    defaultDiscountPercent: document.getElementById('suppDefaultDiscount').value || 0,
    vatStatus: document.getElementById('suppVatStatus').value,
    contacts: suppCurrentContacts.filter((c) => c.name && c.name.trim()),
    items: suppCurrentItems.filter((it) => it.itemId),
  };
  if (canSeeBank && (bankName || bankIban || bankBeneficiary)) {
    payload.bank = { bankName, iban: bankIban, beneficiary: bankBeneficiary };
  } else if (canSeeBank) {
    payload.bank = null;
  }
  try {
    if (suppEditingId) {
      await Api.put(`/suppliers/${suppEditingId}`, payload);
      msg.className = 'msg ok'; msg.textContent = '✓ تم حفظ التعديلات'; msg.style.display = 'block';
      await loadSuppliersList();
      await openSupplierForm(suppEditingId);
    } else {
      const created = await Api.post('/suppliers', payload);
      msg.className = 'msg ok'; msg.textContent = '✓ تم إنشاء المورّد'; msg.style.display = 'block';
      await loadSuppliersList();
      await openSupplierForm(created.id);
    }
  } catch (err) { msg.className = 'msg err'; msg.textContent = err.message; msg.style.display = 'block'; }
}

async function toggleSupplierArchive() {
  if (!suppEditingId) return;
  const isArchiving = document.getElementById('suppArchiveToggleBtn').textContent === 'إيقاف';
  try {
    await Api.post(`/suppliers/${suppEditingId}/${isArchiving ? 'archive' : 'unarchive'}`, {});
    await loadSuppliersList();
    await openSupplierForm(suppEditingId);
  } catch (err) {
    const msg = document.getElementById('suppFormMsg');
    msg.className = 'msg err'; msg.textContent = err.message; msg.style.display = 'block';
  }
}

async function deleteSupplier() {
  if (!suppEditingId) return;
  const name = document.getElementById('suppName').value;
  const code = document.getElementById('suppCode').value;
  if (!confirm(`هل أنت متأكد من حذف المورّد "${name}" (${code}) نهائياً؟ لا يمكن التراجع عن هذا الإجراء.`)) return;
  try {
    await Api.del(`/suppliers/${suppEditingId}`);
    closeSupplierForm();
    await loadSuppliersList();
  } catch (err) {
    const msg = document.getElementById('suppFormMsg');
    msg.className = 'msg err'; msg.textContent = err.message; msg.style.display = 'block';
  }
}

async function bulkDeleteSuppliers() {
  const ids = Array.from(document.querySelectorAll('.supp-row-check:checked')).map((c) => c.dataset.id);
  if (!ids.length) { alert('يرجى تحديد مورّد واحد على الأقل'); return; }
  if (!confirm(`سيتم إنشاء نسخة احتياطية تلقائية ثم محاولة حذف ${ids.length} مورّد نهائياً. المورّدون الذين عليهم حركات محاسبية سيتم تخطّيهم مع ذكر السبب. متابعة؟`)) return;
  const msg = document.getElementById('suppListMsg');
  try {
    const res = await Api.post('/suppliers/bulk-delete', { ids });
    const lines = res.results.map((r) => `${escapeHtml(r.name || ('#' + r.id))}: ${r.deleted ? '✓ تم الحذف' : '✗ ' + escapeHtml(r.reason)}`);
    msg.className = 'msg ' + (res.results.every((r) => r.deleted) ? 'ok' : 'err');
    msg.innerHTML = (res.backup?.ok === false ? '⚠ تعذّر إنشاء نسخة احتياطية تلقائية قبل الحذف.<br>' : '') + lines.join('<br>');
    msg.style.display = 'block';
    await loadSuppliersList();
  } catch (err) { msg.className = 'msg err'; msg.textContent = err.message; msg.style.display = 'block'; }
}

async function recordSupplierPayment() {
  if (!suppEditingId) return;
  const msg = document.getElementById('suppPaymentMsg');
  const amount = document.getElementById('suppPaymentAmount').value;
  const entryDate = document.getElementById('suppPaymentDate').value;
  const description = document.getElementById('suppPaymentDescription').value.trim();
  try {
    await Api.post(`/suppliers/${suppEditingId}/payments`, { amount, paymentAccountCode: '1010', entryDate, description: description || undefined });
    msg.className = 'msg ok'; msg.textContent = '✓ تم تسجيل السداد'; msg.style.display = 'block';
    document.getElementById('suppPaymentAmount').value = '';
    document.getElementById('suppPaymentDescription').value = '';
    await openSupplierForm(suppEditingId);
    await loadSuppliersList();
  } catch (err) { msg.className = 'msg err'; msg.textContent = err.message; msg.style.display = 'block'; }
}
