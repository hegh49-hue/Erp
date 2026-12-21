// Employees module frontend — talks to backend/src/routes/employees.js.
// An employee is a subledger_entities row (account 1500), same reuse pattern as suppliers.
const EMP_GENDER_LABELS = { male: 'ذكر', female: 'أنثى' };
const EMP_MARITAL_LABELS = { single: 'أعزب', married: 'متزوج', divorced: 'مطلّق', widowed: 'أرمل' };
const EMP_STATUS_LABELS = { active: 'على رأس العمل', on_leave: 'إجازة', suspended: 'موقوف', terminated: 'منتهي الخدمة' };
const EMP_DOC_TYPE_LABELS = { national_id: 'الهوية الوطنية', iqama: 'الإقامة', passport: 'جواز السفر', work_permit: 'رخصة العمل', certificate: 'شهادة', other: 'أخرى' };

let employeesListCache = [];
let employeesBranchesCache = null;
let empCurrentDocuments = [];
let empEditingId = null;
let empPendingPhoto = null;

async function renderEmployeesPanel() {
  document.getElementById('empSearchInput').oninput = debounceEmployeeSearch;
  document.getElementById('empStatusFilter').onchange = loadEmployeesList;
  document.getElementById('empSelectAll').onchange = (e) => {
    document.querySelectorAll('.emp-row-check').forEach((c) => { c.checked = e.target.checked; });
  };
  document.getElementById('empNewBtn').onclick = () => openEmployeeForm(null);
  document.getElementById('empCancelBtn').onclick = closeEmployeeForm;
  document.getElementById('empSaveBtn').onclick = saveEmployeeForm;
  document.getElementById('empEmploymentStatus').onchange = updateEmploymentStatusFieldsVisibility;
  document.getElementById('empPhotoInput').onchange = handleEmployeePhotoSelected;
  document.getElementById('empDeleteBtn').onclick = deleteEmployee;
  document.getElementById('empArchiveToggleBtn').onclick = toggleEmployeeArchive;
  document.getElementById('empDocFileInput').onchange = uploadEmployeeDocument;
  document.getElementById('empBulkDeleteBtn').onclick = bulkDeleteEmployees;
  document.getElementById('empBulkDeleteBtn').style.display = currentUser?.role === 'admin' ? '' : 'none';
  closeEmployeeForm();
  await loadEmployeesList();
}

let empSearchTimer = null;
function debounceEmployeeSearch() {
  clearTimeout(empSearchTimer);
  empSearchTimer = setTimeout(loadEmployeesList, 300);
}

async function loadEmployeesList() {
  const q = document.getElementById('empSearchInput').value.trim();
  const status = document.getElementById('empStatusFilter').value;
  const params = new URLSearchParams();
  if (q) params.set('query', q);
  if (status) params.set('status', status);
  try {
    employeesListCache = await Api.get('/employees' + (params.toString() ? `?${params}` : ''));
    renderEmployeesTable();
  } catch (err) {
    const msg = document.getElementById('empListMsg');
    msg.className = 'msg err'; msg.textContent = err.message; msg.style.display = 'block';
  }
}

function renderEmployeesTable() {
  const body = document.getElementById('empTableBody');
  document.getElementById('empSelectAll').checked = false;
  body.innerHTML = employeesListCache.map((e) => `
    <tr>
      <td><input type="checkbox" class="emp-row-check" data-id="${e.id}"></td>
      <td class="mono">${escapeHtml(e.code)}</td>
      <td><a href="#" onclick="openEmployeeForm('${e.id}'); return false;">${escapeHtml(e.name)}</a></td>
      <td>${escapeHtml(e.extra?.department || '')}</td>
      <td>${escapeHtml(e.extra?.jobTitle || '')}</td>
      <td>${EMP_STATUS_LABELS[e.extra?.employmentStatus] || ''}</td>
      <td><button class="btn" onclick="openEmployeeForm('${e.id}')">فتح</button></td>
    </tr>`).join('') || '<tr><td colspan="7" style="text-align:center; color:var(--muted);">لا يوجد موظفون</td></tr>';
}

async function ensureEmployeesBranchesCache() {
  if (employeesBranchesCache) return employeesBranchesCache;
  try { employeesBranchesCache = await Api.get('/inventory/warehouses'); } catch { employeesBranchesCache = []; }
  return employeesBranchesCache;
}

function branchOptions(selectedId) {
  return '<option value="">—</option>' + (employeesBranchesCache || [])
    .map((w) => `<option value="${w.id}" ${String(w.id) === String(selectedId) ? 'selected' : ''}>${escapeHtml(w.name)}</option>`).join('');
}

function managerOptions(selectedId, excludeId) {
  return '<option value="">—</option>' + employeesListCache
    .filter((e) => e.id !== excludeId)
    .map((e) => `<option value="${e.id}" ${String(e.id) === String(selectedId) ? 'selected' : ''}>${escapeHtml(e.name)}</option>`).join('');
}

function updateEmploymentStatusFieldsVisibility() {
  const terminated = document.getElementById('empEmploymentStatus').value === 'terminated';
  document.getElementById('empTerminationWrap').style.display = terminated ? '' : 'none';
  document.getElementById('empTerminationReasonWrap').style.display = terminated ? '' : 'none';
}

async function handleEmployeePhotoSelected(e) {
  const file = e.target.files[0];
  if (!file) return;
  empPendingPhoto = await resizeImageToBase64(file, 300, 0.85);
  renderEmployeePhotoPreview();
}

function renderEmployeePhotoPreview() {
  const slot = document.getElementById('empPhotoPreview');
  slot.innerHTML = empPendingPhoto
    ? `<img src="${empPendingPhoto}" style="width:100%; height:100%; object-fit:cover;">`
    : 'لا يوجد';
}

function renderEmployeeDocuments() {
  const el = document.getElementById('empDocumentsList');
  if (!empEditingId) { el.innerHTML = '<div style="color:var(--muted); font-size:12.5px;">احفظ الموظف أولاً لإضافة وثائق</div>'; return; }
  el.innerHTML = empCurrentDocuments.map((d) => `
    <div style="display:flex; align-items:center; gap:8px; padding:4px 0;">
      <span style="flex:1;">${escapeHtml(EMP_DOC_TYPE_LABELS[d.document_type] || d.document_type)}${d.document_number ? ' — ' + escapeHtml(d.document_number) : ''}${d.file_name ? ' (' + escapeHtml(d.file_name) + ')' : ''}</span>
      <span style="color:var(--muted); font-size:12px;">${d.expiry_date ? 'ينتهي: ' + d.expiry_date : ''}</span>
      <button class="btn" onclick="removeEmployeeDocument('${d.id}')" style="color:#B3261E;">حذف</button>
    </div>`).join('') || '<div style="color:var(--muted); font-size:12.5px;">لا توجد وثائق</div>';
}

async function uploadEmployeeDocument(e) {
  const file = e.target.files[0];
  const msg = document.getElementById('empDocMsg');
  if (!file) return;
  if (!empEditingId) { msg.className = 'msg err'; msg.textContent = 'احفظ الموظف أولاً'; msg.style.display = 'block'; e.target.value = ''; return; }
  try {
    const dataUrl = await fileToDataUrl(file);
    const documentType = document.getElementById('empNewDocType').value;
    const documentNumber = document.getElementById('empNewDocNumber').value.trim() || null;
    const issueDate = document.getElementById('empNewDocIssue').value || null;
    const expiryDate = document.getElementById('empNewDocExpiry').value || null;
    await Api.post(`/employees/${empEditingId}/documents`, { documentType, documentNumber, issueDate, expiryDate, fileName: file.name, fileDataBase64: dataUrl });
    msg.className = 'msg ok'; msg.textContent = '✓ تم رفع الوثيقة'; msg.style.display = 'block';
    e.target.value = '';
    document.getElementById('empNewDocNumber').value = '';
    document.getElementById('empNewDocIssue').value = '';
    document.getElementById('empNewDocExpiry').value = '';
    await reloadEmployeeDocuments();
  } catch (err) { msg.className = 'msg err'; msg.textContent = err.message; msg.style.display = 'block'; }
}

async function removeEmployeeDocument(documentId) {
  if (!confirm('حذف هذه الوثيقة؟')) return;
  await Api.del(`/employees/${empEditingId}/documents/${documentId}`);
  await reloadEmployeeDocuments();
}

async function reloadEmployeeDocuments() {
  const detail = await Api.get(`/employees/${empEditingId}`);
  empCurrentDocuments = detail.documents || [];
  renderEmployeeDocuments();
}

async function openEmployeeForm(id) {
  await ensureEmployeesBranchesCache();
  empEditingId = id;
  empCurrentDocuments = [];
  empPendingPhoto = null;
  document.getElementById('empFormCard').style.display = 'block';
  document.getElementById('empFormMsg').style.display = 'none';
  document.getElementById('empDocMsg').style.display = 'none';
  document.getElementById('empBranch').innerHTML = branchOptions(null);

  if (!id) {
    document.getElementById('empFormTitle').textContent = 'موظف جديد';
    document.getElementById('empCode').value = '';
    document.getElementById('empStatus').value = 'active';
    document.getElementById('empName').value = '';
    document.getElementById('empNameEn').value = '';
    document.getElementById('empNationality').value = '';
    document.getElementById('empGender').value = '';
    document.getElementById('empBirthDate').value = '';
    document.getElementById('empMaritalStatus').value = '';
    document.getElementById('empDepartment').value = '';
    document.getElementById('empJobTitle').value = '';
    document.getElementById('empManager').innerHTML = managerOptions(null, null);
    document.getElementById('empHireDate').value = '';
    document.getElementById('empProbationEndDate').value = '';
    document.getElementById('empEmploymentStatus').value = 'active';
    document.getElementById('empTerminationDate').value = '';
    document.getElementById('empTerminationReason').value = '';
    document.getElementById('empMobile').value = '';
    document.getElementById('empAltMobile').value = '';
    document.getElementById('empEmail').value = '';
    document.getElementById('empAddress').value = '';
    document.getElementById('empEmergencyName').value = '';
    document.getElementById('empEmergencyPhone').value = '';
    document.getElementById('empEmergencyRelation').value = '';
    document.getElementById('empStatedProfession').value = '';
    document.getElementById('empArchiveToggleBtn').style.display = 'none';
    document.getElementById('empDeleteBtn').style.display = 'none';
    renderEmployeePhotoPreview();
    updateEmploymentStatusFieldsVisibility();
    renderEmployeeDocuments();
    document.getElementById('empFormCard').scrollIntoView({ behavior: 'smooth' });
    return;
  }

  try {
    const e = await Api.get(`/employees/${id}`);
    document.getElementById('empFormTitle').textContent = `موظف: ${e.name}`;
    document.getElementById('empCode').value = e.code;
    document.getElementById('empStatus').value = e.is_active ? 'active' : 'archived';
    document.getElementById('empName').value = e.name;
    const ex = e.extra || {};
    document.getElementById('empNameEn').value = ex.nameEn || '';
    document.getElementById('empNationality').value = ex.nationality || '';
    document.getElementById('empGender').value = ex.gender || '';
    document.getElementById('empBirthDate').value = ex.birthDate || '';
    document.getElementById('empMaritalStatus').value = ex.maritalStatus || '';
    empPendingPhoto = ex.photo || null;
    renderEmployeePhotoPreview();
    document.getElementById('empBranch').innerHTML = branchOptions(ex.branchEntityId);
    document.getElementById('empDepartment').value = ex.department || '';
    document.getElementById('empJobTitle').value = ex.jobTitle || '';
    document.getElementById('empManager').innerHTML = managerOptions(ex.managerEntityId, id);
    document.getElementById('empHireDate').value = ex.hireDate || '';
    document.getElementById('empProbationEndDate').value = ex.probationEndDate || '';
    document.getElementById('empEmploymentStatus').value = ex.employmentStatus || 'active';
    document.getElementById('empTerminationDate').value = ex.terminationDate || '';
    document.getElementById('empTerminationReason').value = ex.terminationReason || '';
    updateEmploymentStatusFieldsVisibility();
    document.getElementById('empMobile').value = ex.mobile || '';
    document.getElementById('empAltMobile').value = ex.altMobile || '';
    document.getElementById('empEmail').value = ex.email || '';
    document.getElementById('empAddress').value = ex.address || '';
    document.getElementById('empEmergencyName').value = ex.emergencyContactName || '';
    document.getElementById('empEmergencyPhone').value = ex.emergencyContactPhone || '';
    document.getElementById('empEmergencyRelation').value = ex.emergencyContactRelation || '';
    document.getElementById('empStatedProfession').value = ex.statedProfession || '';

    empCurrentDocuments = e.documents || [];
    renderEmployeeDocuments();

    document.getElementById('empArchiveToggleBtn').style.display = '';
    document.getElementById('empArchiveToggleBtn').textContent = e.is_active ? 'إيقاف' : 'إعادة تفعيل';
    document.getElementById('empDeleteBtn').style.display = currentUser?.role === 'admin' ? '' : 'none';

    document.getElementById('empFormCard').scrollIntoView({ behavior: 'smooth' });
  } catch (err) {
    const msg = document.getElementById('empFormMsg');
    msg.className = 'msg err'; msg.textContent = err.message; msg.style.display = 'block';
  }
}

function closeEmployeeForm() {
  empEditingId = null;
  document.getElementById('empFormCard').style.display = 'none';
}

async function saveEmployeeForm() {
  const msg = document.getElementById('empFormMsg');
  msg.style.display = 'none';
  const name = document.getElementById('empName').value.trim();
  if (!name) { msg.className = 'msg err'; msg.textContent = 'اسم الموظف مطلوب'; msg.style.display = 'block'; return; }
  const payload = {
    name,
    code: document.getElementById('empCode').value.trim() || undefined,
    nameEn: document.getElementById('empNameEn').value.trim() || null,
    nationality: document.getElementById('empNationality').value.trim() || null,
    gender: document.getElementById('empGender').value || null,
    birthDate: document.getElementById('empBirthDate').value || null,
    maritalStatus: document.getElementById('empMaritalStatus').value || null,
    photo: empPendingPhoto,
    branchEntityId: document.getElementById('empBranch').value || null,
    department: document.getElementById('empDepartment').value.trim() || null,
    jobTitle: document.getElementById('empJobTitle').value.trim() || null,
    managerEntityId: document.getElementById('empManager').value || null,
    hireDate: document.getElementById('empHireDate').value || null,
    probationEndDate: document.getElementById('empProbationEndDate').value || null,
    employmentStatus: document.getElementById('empEmploymentStatus').value,
    terminationDate: document.getElementById('empTerminationDate').value || null,
    terminationReason: document.getElementById('empTerminationReason').value.trim() || null,
    mobile: document.getElementById('empMobile').value.trim() || null,
    altMobile: document.getElementById('empAltMobile').value.trim() || null,
    email: document.getElementById('empEmail').value.trim() || null,
    address: document.getElementById('empAddress').value.trim() || null,
    emergencyContactName: document.getElementById('empEmergencyName').value.trim() || null,
    emergencyContactPhone: document.getElementById('empEmergencyPhone').value.trim() || null,
    emergencyContactRelation: document.getElementById('empEmergencyRelation').value.trim() || null,
    statedProfession: document.getElementById('empStatedProfession').value.trim() || null,
  };
  try {
    if (empEditingId) {
      await Api.put(`/employees/${empEditingId}`, payload);
      msg.className = 'msg ok'; msg.textContent = '✓ تم حفظ التعديلات'; msg.style.display = 'block';
      await loadEmployeesList();
      await openEmployeeForm(empEditingId);
    } else {
      const created = await Api.post('/employees', payload);
      msg.className = 'msg ok'; msg.textContent = '✓ تم إنشاء الموظف'; msg.style.display = 'block';
      await loadEmployeesList();
      await openEmployeeForm(created.id);
    }
  } catch (err) { msg.className = 'msg err'; msg.textContent = err.message; msg.style.display = 'block'; }
}

async function toggleEmployeeArchive() {
  if (!empEditingId) return;
  const isArchiving = document.getElementById('empArchiveToggleBtn').textContent === 'إيقاف';
  try {
    await Api.post(`/employees/${empEditingId}/${isArchiving ? 'archive' : 'unarchive'}`, {});
    await loadEmployeesList();
    await openEmployeeForm(empEditingId);
  } catch (err) {
    const msg = document.getElementById('empFormMsg');
    msg.className = 'msg err'; msg.textContent = err.message; msg.style.display = 'block';
  }
}

async function deleteEmployee() {
  if (!empEditingId) return;
  const name = document.getElementById('empName').value;
  const code = document.getElementById('empCode').value;
  if (!confirm(`هل أنت متأكد من حذف الموظف "${name}" (${code}) نهائياً؟ لا يمكن التراجع عن هذا الإجراء.`)) return;
  try {
    await Api.del(`/employees/${empEditingId}`);
    closeEmployeeForm();
    await loadEmployeesList();
  } catch (err) {
    const msg = document.getElementById('empFormMsg');
    msg.className = 'msg err'; msg.textContent = err.message; msg.style.display = 'block';
  }
}

async function bulkDeleteEmployees() {
  const ids = Array.from(document.querySelectorAll('.emp-row-check:checked')).map((c) => c.dataset.id);
  if (!ids.length) { alert('يرجى تحديد موظف واحد على الأقل'); return; }
  if (!confirm(`سيتم إنشاء نسخة احتياطية تلقائية ثم محاولة حذف ${ids.length} موظف نهائياً. من عليهم حركات محاسبية سيتم تخطّيهم مع ذكر السبب. متابعة؟`)) return;
  const msg = document.getElementById('empListMsg');
  try {
    const res = await Api.post('/employees/bulk-delete', { ids });
    const lines = res.results.map((r) => `${escapeHtml(r.name || ('#' + r.id))}: ${r.deleted ? '✓ تم الحذف' : '✗ ' + escapeHtml(r.reason)}`);
    msg.className = 'msg ' + (res.results.every((r) => r.deleted) ? 'ok' : 'err');
    msg.innerHTML = (res.backup?.ok === false ? '⚠ تعذّر إنشاء نسخة احتياطية تلقائية قبل الحذف.<br>' : '') + lines.join('<br>');
    msg.style.display = 'block';
    await loadEmployeesList();
  } catch (err) { msg.className = 'msg err'; msg.textContent = err.message; msg.style.display = 'block'; }
}
