let companyCache = null;
let cachedChannels = [];
let pendingLogo = null;

async function loadChannelsCache() { cachedChannels = await Api.get('/channels'); return cachedChannels; }

function resizeImageToBase64(file, maxDim, quality) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      const img = new Image();
      img.onload = () => {
        let w = img.width, h = img.height;
        if (w > h) { if (w > maxDim) { h = Math.round(h * maxDim / w); w = maxDim; } }
        else { if (h > maxDim) { w = Math.round(w * maxDim / h); h = maxDim; } }
        const canvas = document.createElement('canvas'); canvas.width = w; canvas.height = h;
        canvas.getContext('2d').drawImage(img, 0, 0, w, h);
        resolve(canvas.toDataURL('image/jpeg', quality));
      };
      img.onerror = reject; img.src = e.target.result;
    };
    reader.onerror = reject; reader.readAsDataURL(file);
  });
}
function renderLogoPreview() {
  const slot = document.getElementById('logoPreviewSlot');
  slot.innerHTML = pendingLogo
    ? `<img src="${pendingLogo}" style="width:56px;height:56px;border-radius:10px;object-fit:cover;border:1px solid var(--line);">`
    : '<div style="width:56px;height:56px;border-radius:10px;border:1px dashed var(--line); display:flex; align-items:center; justify-content:center; color:var(--muted); font-size:10px; text-align:center;">لا يوجد</div>';
}
document.getElementById('logoInput').addEventListener('change', async (e) => {
  const file = e.target.files[0]; if (!file) return;
  pendingLogo = await resizeImageToBase64(file, 200, 0.8);
  renderLogoPreview();
});

(function populateBusinessDayHourSelect() {
  const sel = document.getElementById('setBusinessDayStartHour');
  sel.innerHTML = Array.from({ length: 24 }, (_, h) => `<option value="${h}">${String(h).padStart(2, '0')}:00</option>`).join('');
})();

// ---------- عام > بيانات المنشأة ----------
async function renderCompanyPanel() {
  companyCache = await Api.get('/settings/company');
  document.getElementById('setCompanyName').value = companyCache?.name || '';
  document.getElementById('setVatNumber').value = companyCache?.vat_number || '';
  document.getElementById('setPhone').value = companyCache?.phone || '';
  document.getElementById('setAddress').value = companyCache?.address || '';
  document.getElementById('setCommercialRegistration').value = companyCache?.commercial_registration || '';
  document.getElementById('setBusinessType').value = companyCache?.business_type || 'other';
  document.getElementById('setBusinessDayStartHour').value = companyCache?.business_day_start_hour ?? 6;
  pendingLogo = companyCache?.logo || null;
  renderLogoPreview();
}

// ---------- المستخدمون والصلاحيات > ملف مدير النظام ----------
function renderSecurityPanel() {
  document.getElementById('secUsername').value = currentUser?.username || '';
  document.getElementById('secEmail').value = currentUser?.email || '';
  document.getElementById('secPhone').value = currentUser?.phone || '';
}

// ---------- Device performance / support tools (desktop app only) ----------
async function renderDevicePerformanceSection() {
  const card = document.getElementById('devicePerformanceCard');
  if (!window.electronApp) { card.style.display = 'none'; return; }
  card.style.display = '';
  try {
    const { lowSpecMode } = await window.electronApp.getPrefs();
    document.getElementById('lowSpecModeToggle').checked = !!lowSpecMode;
  } catch { /* leave default unchecked */ }
}

document.getElementById('lowSpecModeToggle').addEventListener('change', async (e) => {
  const msg = document.getElementById('devicePerformanceMsg');
  try {
    await window.electronApp.setLowSpecMode(e.target.checked);
    msg.className = 'msg ok';
    msg.textContent = 'تم الحفظ — يلزم إعادة تشغيل البرنامج لتفعيل التغيير.';
    msg.style.display = 'block';
    if (confirm('يلزم إعادة تشغيل البرنامج الآن لتطبيق التغيير. إعادة التشغيل الآن؟')) {
      await window.electronApp.restartNow();
    }
  } catch (err) {
    msg.className = 'msg err'; msg.textContent = err.message; msg.style.display = 'block';
    e.target.checked = !e.target.checked;
  }
});

document.getElementById('openLogsFolderBtn').addEventListener('click', () => window.electronApp.openLogsFolder());

document.getElementById('exportLogsZipBtn').addEventListener('click', async () => {
  const msg = document.getElementById('devicePerformanceMsg');
  try {
    const result = await window.electronApp.exportLogsZip();
    if (result.cancelled) return;
    msg.className = 'msg ok'; msg.textContent = `✓ تم الحفظ في: ${result.path}`; msg.style.display = 'block';
  } catch (err) {
    msg.className = 'msg err'; msg.textContent = err.message; msg.style.display = 'block';
  }
});

// ---------- Printers ----------
async function renderPrinterSection() {
  const box = document.getElementById('printerStatusBox');
  document.getElementById('printerCustomerCopies').value = companyCache?.printer_customer_copies ?? 1;
  document.getElementById('printerPaperWidth').value = companyCache?.printer_paper_width_mm || '80';
  document.getElementById('printerDigitStyle').value = companyCache?.printer_use_arabic_indic_digits ? 'arabic' : 'latin';

  if (!window.electronPrint) {
    box.innerHTML = '<div class="msg err" style="display:block;">هذه الميزة متاحة فقط داخل تطبيق سطح المكتب</div>';
    ['printerCustomerSelect', 'printerKitchenSelect', 'printerLabelSelect', 'printerCustomerTestBtn', 'printerKitchenTestBtn', 'printerLabelTestBtn', 'printerRefreshBtn'].forEach((id) => { document.getElementById(id).disabled = true; });
    return;
  }
  box.innerHTML = '';
  const printers = await window.electronPrint.listPrinters().catch(() => []);
  const options = '<option value="">—</option>' + printers.map((p) => `<option value="${escapeHtml(p.name)}">${escapeHtml(p.displayName || p.name)}</option>`).join('');
  if (printers.length === 0) box.innerHTML = '<div class="msg err" style="display:block;">لم يتم العثور على أي طابعة مثبّتة على هذا الجهاز</div>';
  document.getElementById('printerCustomerSelect').innerHTML = options;
  document.getElementById('printerKitchenSelect').innerHTML = options;
  document.getElementById('printerLabelSelect').innerHTML = options;
  document.getElementById('printerCustomerSelect').value = companyCache?.printer_customer_name || '';
  document.getElementById('printerKitchenSelect').value = companyCache?.printer_kitchen_name || '';
  document.getElementById('printerLabelSelect').value = companyCache?.printer_label_name || '';
}

function printerTestPageHtml() {
  return `<h3>${escapeHtml(companyCache?.name || 'منشأتي')}</h3>
    <div class="r-sub">صفحة طباعة تجريبية</div>
    <div class="r-line"></div>
    <div class="r-row r-item"><span>اختبار الخط العريض</span><span>Test 0-9</span></div>
    <div class="r-row"><span>التاريخ والوقت</span><span>${printDateTime(new Date())}</span></div>
    <div class="r-line"></div>
    <div class="r-footer">إذا وصلت هذه الصفحة واضحة ومقصوصة بشكل صحيح، فالإعداد سليم</div>`;
}
async function testPrintTo(selectId) {
  const deviceName = document.getElementById(selectId).value;
  if (!deviceName) { alert('اختر طابعة أولاً'); return; }
  try {
    await window.electronPrint.printHtml({
      html: buildPrintDocument(printerTestPageHtml()),
      deviceName,
      copies: 1,
      paperWidthSetting: document.getElementById('printerPaperWidth').value,
    });
  } catch (err) { alert(`تعذّرت الطباعة التجريبية: ${err.message}`); }
}
document.getElementById('printerCustomerTestBtn').onclick = () => testPrintTo('printerCustomerSelect');
document.getElementById('printerKitchenTestBtn').onclick = () => testPrintTo('printerKitchenSelect');
document.getElementById('printerLabelTestBtn').onclick = () => testPrintTo('printerLabelSelect');
document.getElementById('printerRefreshBtn').onclick = () => renderPrinterSection();

document.getElementById('printerSettingsSaveBtn').onclick = async () => {
  const msg = document.getElementById('printerSettingsMsg');
  try {
    companyCache = await Api.put('/settings/printers', {
      printerCustomerName: document.getElementById('printerCustomerSelect')?.value || null,
      printerKitchenName: document.getElementById('printerKitchenSelect')?.value || null,
      printerLabelName: document.getElementById('printerLabelSelect')?.value || null,
      printerCustomerCopies: parseInt(document.getElementById('printerCustomerCopies').value, 10) || 1,
      printerPaperWidthMm: document.getElementById('printerPaperWidth').value,
      printerUseArabicIndicDigits: document.getElementById('printerDigitStyle').value === 'arabic',
    });
    msg.className = 'msg ok'; msg.textContent = '✓ تم الحفظ'; msg.style.display = 'block';
    setTimeout(() => { msg.style.display = 'none'; }, 2000);
  } catch (err) { msg.className = 'msg err'; msg.textContent = err.message; msg.style.display = 'block'; }
};

// ---------- Backup / Restore ----------
const BACKUP_ACTION_LABELS = { export: 'تصدير يدوي', auto: 'تلقائي', pre_restore: 'أمان قبل الاستعادة', restore: 'استعادة' };
function backupStatusBoxHtml(status) {
  const lastStr = status.lastBackupAt ? new Date(status.lastBackupAt).toLocaleString('ar-SA') : 'لا توجد نسخة سابقة';
  const cls = status.isStale ? 'msg err' : 'msg ok';
  const daysStr = status.daysSinceLastBackup != null ? ` (منذ ${status.daysSinceLastBackup.toFixed(1)} يوم)` : '';
  return `<div class="${cls}" style="display:block;">آخر نسخة احتياطية: ${lastStr}${daysStr}${status.isStale ? ' — يُنصح بأخذ نسخة الآن' : ''}</div>`;
}
async function renderBackupSection() {
  let status;
  try { status = await Api.get('/backup/status'); } catch (err) { document.getElementById('backupStatusBox').innerHTML = `<div class="msg err" style="display:block;">${escapeHtml(err.message)}</div>`; return; }
  document.getElementById('backupStatusBox').innerHTML = backupStatusBoxHtml(status);
  document.getElementById('backupDirDisplay').value = status.settings.backupDir + (status.settings.usingDefaultDir ? ' (افتراضي محلي)' : '');
  document.getElementById('backupDailyTime').value = status.settings.backupDailyTime || '';
  document.getElementById('backupRetentionCount').value = status.settings.backupRetentionCount;
  document.getElementById('backupPeakHours').value = status.settings.backupPeakHours || '';

  const log = await Api.get('/backup/log').catch(() => []);
  const body = document.getElementById('backupLogBody');
  body.innerHTML = log.length === 0 ? '<tr><td colspan="5" class="empty-note">لا يوجد سجل بعد</td></tr>' : log.map((r) => `
    <tr>
      <td>${new Date(r.happened_at).toLocaleString('ar-SA')}</td>
      <td>${BACKUP_ACTION_LABELS[r.action] || r.action}</td>
      <td>${r.status === 'success' ? '✓ ناجحة' : `✗ فشلت${r.error_message ? ': ' + escapeHtml(r.error_message) : ''}`}</td>
      <td>${escapeHtml(r.created_by_name || '-')}</td>
      <td class="mono" style="font-size:10.5px;">${escapeHtml(r.file_path || '-')}</td>
    </tr>`).join('');
}

document.getElementById('backupExportBtn').onclick = async () => {
  const msg = document.getElementById('backupActionMsg');
  msg.className = 'msg'; msg.textContent = 'جارٍ إنشاء النسخة الاحتياطية...'; msg.style.display = 'block';
  try {
    const result = await Api.post('/backup/export', {});
    if (result.cancelled) { msg.style.display = 'none'; return; }
    msg.className = 'msg ok'; msg.textContent = `✓ تم الحفظ في: ${result.path}`;
    renderBackupSection();
  } catch (err) { msg.className = 'msg err'; msg.textContent = err.message; }
};

document.getElementById('backupChooseFolderBtn').onclick = async () => {
  try {
    const result = await Api.post('/backup/choose-folder', {});
    if (result.cancelled) return;
    document.getElementById('backupDirDisplay').value = result.path;
  } catch (err) { alert(err.message); }
};

document.getElementById('backupSettingsSaveBtn').onclick = async () => {
  const msg = document.getElementById('backupSettingsMsg');
  const dirValue = document.getElementById('backupDirDisplay').value.replace(/\s*\(افتراضي محلي\)$/, '').trim();
  try {
    await Api.put('/settings/backup', {
      backupDir: dirValue || null,
      backupDailyTime: document.getElementById('backupDailyTime').value || null,
      backupRetentionCount: parseInt(document.getElementById('backupRetentionCount').value, 10) || 14,
      backupPeakHours: document.getElementById('backupPeakHours').value.trim(),
    });
    msg.className = 'msg ok'; msg.textContent = '✓ تم الحفظ'; msg.style.display = 'block';
    setTimeout(() => { msg.style.display = 'none'; }, 2000);
    renderBackupSection();
  } catch (err) { msg.className = 'msg err'; msg.textContent = err.message; msg.style.display = 'block'; }
};

let backupRestoreCandidate = null;
document.getElementById('backupRestoreBtn').onclick = async () => {
  const msg = document.getElementById('backupActionMsg');
  msg.className = 'msg'; msg.textContent = 'اختر ملف النسخة الاحتياطية...'; msg.style.display = 'block';
  try {
    const result = await Api.post('/backup/restore/validate', {});
    msg.style.display = 'none';
    if (result.cancelled) return;
    if (!result.ok) { alert(`تعذّرت استعادة هذا الملف:\n${result.reason}`); return; }
    backupRestoreCandidate = result.path;
    document.getElementById('backupRestoreInfo').innerHTML = `
      <div class="field-row"><b>الملف:</b> <span class="mono" style="font-size:11.5px;">${escapeHtml(result.path)}</span></div>
      <div style="font-size:12px; color:var(--muted); margin-top:6px;">عدد الترحيلات المطبّقة في هذه النسخة: ${result.appliedCount}${result.missingCount > 0 ? ` (سيتم تطبيق ${result.missingCount} ترحيل إضافي تلقائياً بعد الاستعادة)` : ''}</div>`;
    document.getElementById('backupRestorePassword').value = '';
    document.getElementById('backupRestoreMsg').style.display = 'none';
    document.getElementById('backupRestoreOverlay').classList.add('open');
  } catch (err) { msg.className = 'msg err'; msg.textContent = err.message; }
};
document.getElementById('backupRestoreCloseBtn').onclick = () => document.getElementById('backupRestoreOverlay').classList.remove('open');

document.getElementById('backupRestoreConfirmBtn').onclick = async () => {
  const password = document.getElementById('backupRestorePassword').value;
  const msg = document.getElementById('backupRestoreMsg');
  if (!password) { msg.className = 'msg err'; msg.textContent = 'كلمة مرور المدير مطلوبة'; msg.style.display = 'block'; return; }
  if (!confirm('هل أنت متأكد؟ سيتم استبدال كل البيانات الحالية ولا يمكن التراجع.')) return;
  msg.className = 'msg'; msg.textContent = 'جارٍ الاستعادة — سيُعاد تشغيل البرنامج تلقائياً...'; msg.style.display = 'block';
  try {
    await Api.post('/backup/restore/confirm', { path: backupRestoreCandidate, adminPassword: password });
    // A successful restore makes the backend process exit (to relaunch) before it can send
    // a response — reaching here (instead of the catch below) just means it hadn't yet.
  } catch (err) {
    // On success, app.exit() kills the process (to relaunch) before any HTTP response is
    // sent — the browser sees that as a raw network failure (TypeError), not a server error
    // response, which is exactly the expected outcome here. Only show a message for an
    // actual server-returned error (wrong password, invalid file, etc).
    if (!(err instanceof TypeError)) {
      msg.className = 'msg err'; msg.textContent = err.message; msg.style.display = 'block';
    }
  }
};
document.getElementById('saveCompanyBtn').onclick = async () => {
  const body = {
    name: document.getElementById('setCompanyName').value.trim(),
    vatNumber: document.getElementById('setVatNumber').value.trim(),
    phone: document.getElementById('setPhone').value.trim(),
    address: document.getElementById('setAddress').value.trim(),
    commercialRegistration: document.getElementById('setCommercialRegistration').value.trim(),
    businessType: document.getElementById('setBusinessType').value,
    logo: pendingLogo,
    businessDayStartHour: parseInt(document.getElementById('setBusinessDayStartHour').value, 10),
  };
  try {
    companyCache = await Api.put('/settings/company', body);
    await loadCompanyHeader();
    const msg = document.getElementById('settingsMsg');
    msg.style.display = 'block'; setTimeout(() => msg.style.display = 'none', 2000);
  } catch (err) { alert(err.message); }
};

document.getElementById('saveSecurityBtn').onclick = async () => {
  const newUsername = document.getElementById('secUsername').value.trim();
  const newEmail = document.getElementById('secEmail').value.trim();
  const newPhone = document.getElementById('secPhone').value.trim();
  const currentPassword = document.getElementById('secCurrentPassword').value;
  const newPassword = document.getElementById('secNewPassword').value;
  const confirmPassword = document.getElementById('secConfirmPassword').value;
  const msg = document.getElementById('securityMsg');
  if (!currentPassword) { msg.className = 'msg err'; msg.textContent = 'أدخل كلمة المرور الحالية للتأكيد'; msg.style.display = 'block'; return; }
  if (!newUsername) { msg.className = 'msg err'; msg.textContent = 'اسم المستخدم مطلوب'; msg.style.display = 'block'; return; }
  if (newPassword && newPassword !== confirmPassword) { msg.className = 'msg err'; msg.textContent = 'كلمة المرور الجديدة غير مطابقة للتأكيد'; msg.style.display = 'block'; return; }
  try {
    await Api.put('/auth/me', { currentPassword, newUsername, newEmail, newPhone, newPassword: newPassword || undefined, confirmPassword: newPassword ? confirmPassword : undefined });
    msg.className = 'msg ok'; msg.textContent = '✓ تم الحفظ — يرجى تسجيل الدخول من جديد'; msg.style.display = 'block';
    setTimeout(() => {
      Api.setToken(null);
      currentUser = null;
      document.getElementById('loginUsername').value = document.getElementById('secUsername').value;
      document.getElementById('loginPassword').value = '';
      showLogin();
      applyLoginScreenOptions();
    }, 1200);
  } catch (err) { msg.className = 'msg err'; msg.textContent = err.message; msg.style.display = 'block'; }
};

// ---------- النظام > البريد (SMTP) ----------
async function renderSmtpPanel() {
  const company = await Api.get('/settings/company').catch(() => null);
  if (company) {
    document.getElementById('smtpHost').value = company.smtp_host || '';
    document.getElementById('smtpPort').value = company.smtp_port || '';
    document.getElementById('smtpUser').value = company.smtp_user || '';
    document.getElementById('smtpPassword').value = '';
    document.getElementById('smtpPassword').placeholder = company.smtp_password_set ? '•••••• (محفوظة — اتركه فارغاً للإبقاء عليها)' : 'اتركه فارغاً إن لم يكن الخادم يتطلب كلمة مرور';
    document.getElementById('smtpSender').value = company.smtp_sender || '';
    document.getElementById('smtpSecure').checked = !!company.smtp_secure;
  }
}
document.getElementById('smtpSaveBtn').addEventListener('click', async () => {
  const msg = document.getElementById('smtpMsg');
  msg.style.display = 'none';
  const smtpPassword = document.getElementById('smtpPassword').value;
  try {
    await Api.put('/settings/smtp', {
      smtpHost: document.getElementById('smtpHost').value.trim() || null,
      smtpPort: Number(document.getElementById('smtpPort').value) || null,
      smtpUser: document.getElementById('smtpUser').value.trim() || null,
      smtpPassword: smtpPassword || undefined,
      smtpSender: document.getElementById('smtpSender').value.trim() || null,
      smtpSecure: document.getElementById('smtpSecure').checked,
    });
    msg.className = 'msg ok'; msg.textContent = '✓ تم الحفظ'; msg.style.display = 'block';
    renderSmtpPanel();
  } catch (err) { msg.className = 'msg err'; msg.textContent = err.message; msg.style.display = 'block'; }
});
document.getElementById('smtpTestBtn').addEventListener('click', async () => {
  const msg = document.getElementById('smtpMsg');
  msg.className = 'msg'; msg.textContent = 'جارٍ الإرسال...'; msg.style.display = 'block';
  try {
    await Api.post('/settings/smtp/test', {});
    msg.className = 'msg ok'; msg.textContent = `✓ تم إرسال بريد تجريبي إلى ${currentUser?.email || 'بريد المدير'}`; msg.style.display = 'block';
  } catch (err) { msg.className = 'msg err'; msg.textContent = err.message; msg.style.display = 'block'; }
});

document.getElementById('addChannelBtn').onclick = async () => {
  const name = document.getElementById('chName').value.trim();
  const type = document.getElementById('chType').value;
  const commissionPct = parseFloat(document.getElementById('chCommission').value) || 0;
  const settlementCycle = document.getElementById('chCycle').value;
  if (!name) { alert('يرجى إدخال اسم القناة'); return; }
  try {
    await Api.post('/channels', { name, type, commissionPct, settlementCycle });
    document.getElementById('chName').value = ''; document.getElementById('chCommission').value = '';
    renderChannelsTable();
  } catch (err) { alert(err.message); }
};
async function renderChannelsTable() {
  const body = document.getElementById('channelsBody');
  body.innerHTML = '<tr><td colspan="6" class="empty-note">جارٍ التحميل...</td></tr>';
  await loadChannelsCache();
  body.innerHTML = '';
  if (cachedChannels.length === 0) { body.innerHTML = '<tr><td colspan="6" class="empty-note">لا توجد قنوات مسجّلة بعد</td></tr>'; return; }
  cachedChannels.forEach((ch) => {
    const tr = document.createElement('tr');
    tr.innerHTML = `<td>${escapeHtml(ch.name)}</td><td>${escapeHtml(ch.extra?.type || '-')}</td><td class="mono">${ch.extra?.commissionPct || 0}%</td><td>${escapeHtml(ch.extra?.settlementCycle || '-')}</td>
      <td class="mono">${money(ch.due)}</td>
      <td><button class="btn btn-outline btn-sm settle-btn" ${ch.due <= 0 ? 'disabled' : ''}>تسوية</button></td>`;
    tr.querySelector('.settle-btn').onclick = async () => {
      if (!confirm(`تسوية "${ch.name}"؟ سيتم ترحيل قيد الصافي المحوَّل للبنك وعمولة القناة.`)) return;
      try { await Api.post(`/channels/${ch.id}/settle`, {}); renderChannelsTable(); } catch (err) { alert(err.message); }
    };
    body.appendChild(tr);
  });
}
