// Owner/support ("vendor") access + licensing UI. The vendor session uses its OWN token
// (never mixed with the regular user token) since it's cryptographically distinct from a
// normal login — see backend src/routes/vendor.js. currentVendorToken only ever lives in
// memory (not localStorage) — a vendor session never survives a page reload, by design;
// anyone walking up to the machine mid-session already sees the persistent red banner with
// its own "إنهاء الجلسة" button, and a reload just drops back to the login screen.
let currentVendorSession = null;
let currentVendorToken = null;

async function vendorApi(method, path, body) {
  const res = await fetch('/api' + path, {
    method, headers: { 'Content-Type': 'application/json', ...(currentVendorToken ? { Authorization: `Bearer ${currentVendorToken}` } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'حدث خطأ غير متوقع');
  return data;
}

// ---------- Login screen: "دخول المورّد" modal ----------
function openVendorLoginModal() {
  document.getElementById('vendorAccessCode').value = '';
  document.getElementById('vendorChallengeInput').value = '';
  document.getElementById('vendorChallengeFieldWrap').style.display = window.vendorChallengeRequired ? 'block' : 'none';
  document.getElementById('vendorLoginMsg').style.display = 'none';
  document.getElementById('vendorLoginOverlay').classList.add('open');
}
document.getElementById('vendorLoginLink').addEventListener('click', (e) => { e.preventDefault(); openVendorLoginModal(); });
document.getElementById('vendorLoginCloseBtn').addEventListener('click', () => document.getElementById('vendorLoginOverlay').classList.remove('open'));

document.getElementById('vendorLoginBtn').addEventListener('click', async () => {
  const accessCode = document.getElementById('vendorAccessCode').value.trim();
  const challengeNonce = document.getElementById('vendorChallengeInput').value.trim();
  const msg = document.getElementById('vendorLoginMsg');
  msg.style.display = 'none';
  if (!accessCode) { msg.className = 'msg err'; msg.textContent = 'رمز الدخول مطلوب'; msg.style.display = 'block'; return; }
  try {
    const result = await vendorApi('POST', '/vendor/login', { accessCode, challengeNonce: challengeNonce || undefined });
    currentVendorToken = result.token;
    currentVendorSession = result;
    document.getElementById('vendorLoginOverlay').classList.remove('open');
    renderVendorShell();
    showVendorShell();
  } catch (err) {
    msg.className = 'msg err'; msg.textContent = err.message; msg.style.display = 'block';
  }
});

// ---------- Vendor shell ----------
async function renderVendorShell() {
  document.getElementById('vsLevelLabel').textContent = currentVendorSession.level === 'owner' ? 'مالك البرنامج' : 'الدعم الفني';
  document.getElementById('vsScopeLabel').textContent = { read: 'قراءة فقط', read_config: 'قراءة وإعداد', full: 'كامل' }[currentVendorSession.scope];
  document.getElementById('vsExpiryLabel').textContent = new Date(currentVendorSession.expiresAt).toLocaleString('ar-SA');
  document.getElementById('vsResetAdminCard').style.display = (currentVendorSession.level === 'owner' && currentVendorSession.scope === 'full') ? 'block' : 'none';
  try {
    const overview = await vendorApi('GET', '/vendor/overview');
    const usersLine = (overview.usersByRole || []).map((r) => `${r.role}: ${r.n}`).join('، ') || 'لا يوجد';
    document.getElementById('vsOverview').innerHTML = `
      <div class="fs-row"><span>اسم المنشأة</span><span>${escapeHtml(overview.company?.name || '-')}</span></div>
      <div class="fs-row"><span>المستخدمون النشطون</span><span>${escapeHtml(usersLine)}</span></div>
      <div class="fs-row"><span>الترخيص</span><span>${overview.license ? `${escapeHtml(overview.license.licenseId)} — ينتهي ${overview.license.subscriptionEnd}` : 'لا يوجد'}</span></div>
    `;
  } catch (err) { document.getElementById('vsOverview').textContent = err.message; }
}

async function endVendorSession() {
  try { await vendorApi('POST', '/vendor/session/end', {}); } catch { /* best effort */ }
  currentVendorToken = null; currentVendorSession = null;
  showLogin(); applyLoginScreenOptions();
}
document.getElementById('vendorEndSessionBtn').addEventListener('click', endVendorSession);

document.getElementById('vsResetAdminBtn').addEventListener('click', async () => {
  const username = document.getElementById('vsResetAdminUsername').value.trim();
  const msg = document.getElementById('vsResetAdminMsg');
  msg.style.display = 'none';
  if (!username) { msg.className = 'msg err'; msg.textContent = 'اسم المستخدم مطلوب'; msg.style.display = 'block'; return; }
  if (!confirm(`إعادة تعيين كلمة مرور الحساب "${username}"؟ سيُسجَّل هذا الإجراء بشكل دائم ويظهر لمدير المنشأة.`)) return;
  try {
    const { tempPassword } = await vendorApi('POST', '/vendor/reset-facility-admin-password', { username });
    msg.className = 'msg ok';
    msg.innerHTML = `✓ كلمة المرور المؤقتة: <span class="mono" style="font-size:15px; font-weight:800;">${escapeHtml(tempPassword)}</span> — سلّمها للعميل، وسيُطلب منه تغييرها عند أول دخول.`;
    msg.style.display = 'block';
  } catch (err) { msg.className = 'msg err'; msg.textContent = err.message; msg.style.display = 'block'; }
});

// ---------- Settings leaf: "حسابات المورّد" (facility admin's own read-only view) ----------
async function renderVendorAccountsPanel() {
  const challengeArea = document.getElementById('vaChallengeArea');
  try {
    const status = await Api.get('/setup/status');
    if (status.vendorChallengeRequired) {
      challengeArea.innerHTML = `
        <div class="msg" style="background:var(--panel);">انتهى اشتراكك أو أن ترخيصك يتطلب موافقتك صراحةً في كل مرة — لا يستطيع المورّد الدخول دون رقم تحدٍّ توافق عليه أنت. اضغط الزر لتوليد رقم تحدٍّ صالح 30 دقيقة، وأرسله لمن تثق به.</div>
        <button class="btn btn-outline" id="vaGenerateChallengeBtn" style="margin-top:8px;">توليد رقم تحدٍّ</button>
        <textarea id="vaChallengeOutput" readonly rows="3" style="display:none; width:100%; margin-top:10px; font-family:'IBM Plex Mono',monospace; font-size:11px; padding:8px; border:1px solid var(--line); border-radius:8px; box-sizing:border-box;"></textarea>
      `;
      document.getElementById('vaGenerateChallengeBtn').addEventListener('click', async () => {
        try {
          const { challenge, expiresAt } = await Api.post('/vendor/challenge', {});
          const out = document.getElementById('vaChallengeOutput');
          out.value = challenge;
          out.style.display = 'block';
        } catch (err) { alert(err.message); }
      });
    } else {
      challengeArea.innerHTML = '<div class="msg ok">الاشتراك نشط — يمكن للمورّد الدخول دون طلب رقم تحدٍّ منك، ضمن مدة كل رمز دخول (ساعتان افتراضياً، أقصاها 24 ساعة).</div>';
    }
  } catch { challengeArea.innerHTML = ''; }

  const sessionsBody = document.getElementById('vaSessionsBody');
  try {
    const sessions = await Api.get('/vendor/sessions-history');
    sessionsBody.innerHTML = sessions.map((s) => `<tr>
      <td>${s.level === 'owner' ? 'مالك البرنامج' : 'الدعم الفني'}</td>
      <td>${{ read: 'قراءة فقط', read_config: 'قراءة وإعداد', full: 'كامل' }[s.scope]}</td>
      <td>${new Date(s.started_at).toLocaleString('ar-SA')}</td>
      <td>${s.ended_at ? `منتهية (${s.ended_reason || ''})` : '<span class="badge warn">نشطة الآن</span>'}</td>
    </tr>`).join('') || '<tr><td colspan="4" class="empty-note">لا توجد جلسات بعد</td></tr>';
  } catch (err) { sessionsBody.innerHTML = `<tr><td colspan="4" class="empty-note">${escapeHtml(err.message)}</td></tr>`; }

  try {
    const { rows, integrity } = await Api.get('/vendor/audit-log');
    const badge = document.getElementById('vaIntegrityBadge');
    badge.textContent = integrity.ok ? `✓ السجل سليم (${integrity.recordCount} سجلاً)` : `⚠ تم اكتشاف تلاعب عند السجل رقم ${integrity.brokenAtSeq}`;
    badge.className = 'badge' + (integrity.ok ? '' : ' warn');
    document.getElementById('vaAuditBody').innerHTML = rows.map((r) => `<tr>
      <td class="mono" style="font-size:11px;">${new Date(r.occurred_at).toLocaleString('ar-SA')}</td>
      <td>${r.level ? (r.level === 'owner' ? 'مالك البرنامج' : 'الدعم الفني') : '-'}</td>
      <td>${escapeHtml(r.event_type)}</td>
      <td style="font-size:12px;">${escapeHtml(r.detail || '-')}</td>
    </tr>`).join('') || '<tr><td colspan="4" class="empty-note">لا توجد سجلات بعد</td></tr>';
  } catch (err) { document.getElementById('vaAuditBody').innerHTML = `<tr><td colspan="4" class="empty-note">${escapeHtml(err.message)}</td></tr>`; }
}

// ---------- Settings leaf: "الاشتراك والترخيص" ----------
function licenseStatusHtml(status) {
  if (!status.hasLicense) return '<div class="empty-note">لا يوجد ترخيص مُفعّل على هذا الجهاز بعد.</div>';
  const l = status.license;
  let badgeHtml;
  if (status.isReadOnly) badgeHtml = '<span class="badge warn">وضع القراءة فقط — انتهت فترة السماح</span>';
  else if (status.isExpired) badgeHtml = `<span class="badge warn">انتهى الاشتراك — ضمن فترة السماح حتى ${status.graceEndDate}</span>`;
  else if (status.daysUntilExpiry <= 7) badgeHtml = `<span class="badge warn">ينتهي خلال ${status.daysUntilExpiry} يوماً</span>`;
  else badgeHtml = '<span class="badge">نشط</span>';
  return `
    <div class="fs-row"><span>رقم الترخيص</span><span class="mono">${escapeHtml(l.license_id)}</span></div>
    <div class="fs-row"><span>اسم المنشأة</span><span>${escapeHtml(l.customer_name)}</span></div>
    <div class="fs-row"><span>بداية الاشتراك</span><span class="mono">${l.subscription_start}</span></div>
    <div class="fs-row"><span>نهاية الاشتراك</span><span class="mono">${l.subscription_end}</span></div>
    <div class="fs-row"><span>الحالة</span><span>${badgeHtml}</span></div>
    <div class="fs-row"><span>الحد الأقصى للمستخدمين</span><span>${l.max_users || 'غير محدود'}</span></div>
    <div class="fs-row"><span>الحد الأقصى للفروع</span><span>${l.max_branches || 'غير محدود'}</span></div>
  `;
}
async function renderLicensePanel() {
  const box = document.getElementById('licStatusBox');
  box.innerHTML = '<div class="empty-note">جارٍ التحميل...</div>';
  try {
    const status = await Api.get('/license/status');
    box.innerHTML = licenseStatusHtml(status);
  } catch (err) { box.innerHTML = `<div class="empty-note">${escapeHtml(err.message)}</div>`; }
}
document.getElementById('licFileInput').addEventListener('change', (e) => {
  const file = e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => { document.getElementById('licFileText').value = String(reader.result || '').trim(); };
  reader.readAsText(file);
});
document.getElementById('licActivateBtn').addEventListener('click', async () => {
  const licenseFile = document.getElementById('licFileText').value.trim();
  const msg = document.getElementById('licActivateMsg');
  msg.style.display = 'none';
  if (!licenseFile) { msg.className = 'msg err'; msg.textContent = 'الصق محتوى ملف الترخيص أو اختره'; msg.style.display = 'block'; return; }
  try {
    await Api.post('/license/activate', { licenseFile });
    msg.className = 'msg ok'; msg.textContent = '✓ تم تفعيل الترخيص بنجاح'; msg.style.display = 'block';
    document.getElementById('licFileText').value = '';
    renderLicensePanel();
  } catch (err) { msg.className = 'msg err'; msg.textContent = err.message; msg.style.display = 'block'; }
});

// ---------- Home-screen expiry alert (60/30/7 days, and the read-only/grace states) ----------
async function checkLicenseAlert() {
  const banner = document.getElementById('homeLicenseAlert');
  if (currentUser.role !== 'admin') { banner.style.display = 'none'; return; }
  try {
    const status = await Api.get('/license/status');
    if (!status.hasLicense) { banner.style.display = 'none'; return; }
    if (status.isReadOnly) {
      banner.textContent = `⚠ انتهت مدة الاشتراك وفترة السماح — البرنامج في وضع القراءة فقط الآن. جدّد الترخيص من الإعدادات ← عام... النظام ← الاشتراك والترخيص.`;
      banner.style.display = 'block';
    } else if (status.isExpired) {
      banner.textContent = `⚠ انتهى الاشتراك — البرنامج ضمن فترة السماح حتى ${status.graceEndDate}. جدّد الترخيص قريباً.`;
      banner.style.display = 'block';
    } else if (status.shouldAlert) {
      banner.textContent = `⚠ تنبيه: سينتهي اشتراكك خلال ${status.nextAlertDay} يوماً (${status.license.subscription_end}).`;
      banner.style.display = 'block';
    } else {
      banner.style.display = 'none';
    }
  } catch { banner.style.display = 'none'; }
}
