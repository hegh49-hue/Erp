let currentUser = null;

function showLogin() {
  document.getElementById('setupWrap').style.display = 'none';
  document.getElementById('loginWrap').style.display = 'flex';
  document.getElementById('appShell').style.display = 'none';
  document.getElementById('vendorShell').style.display = 'none';
}
function showSetup() {
  document.getElementById('loginWrap').style.display = 'none';
  document.getElementById('setupWrap').style.display = 'flex';
  document.getElementById('appShell').style.display = 'none';
  document.getElementById('vendorShell').style.display = 'none';
}
function showApp() {
  document.getElementById('setupWrap').style.display = 'none';
  document.getElementById('loginWrap').style.display = 'none';
  document.getElementById('forcedChangeWrap').style.display = 'none';
  document.getElementById('vendorShell').style.display = 'none';
  document.getElementById('appShell').style.display = 'flex';
}
function showForcedPasswordChange(mustSetupIdentity) {
  document.getElementById('setupWrap').style.display = 'none';
  document.getElementById('loginWrap').style.display = 'none';
  document.getElementById('appShell').style.display = 'none';
  document.getElementById('vendorShell').style.display = 'none';
  document.getElementById('forcedChangeError').textContent = '';
  ['forcedChangeCurrent', 'forcedChangeUsername', 'forcedChangeNew', 'forcedChangeConfirm'].forEach((id) => { document.getElementById(id).value = ''; });
  document.getElementById('forcedChangeUsernameField').style.display = mustSetupIdentity ? 'block' : 'none';
  if (mustSetupIdentity) {
    document.getElementById('forcedChangeTitle').textContent = 'إعداد حساب المدير';
    document.getElementById('forcedChangeSub').textContent = 'تمت إعادة تعيين حسابك — اختر اسم مستخدم وكلمة مرور جديدين قبل المتابعة';
  } else {
    document.getElementById('forcedChangeTitle').textContent = 'كلمة مرور جديدة';
    document.getElementById('forcedChangeSub').textContent = 'تم تعيين كلمة مرور مؤقتة لحسابك — يجب تعيين كلمة مرور جديدة قبل المتابعة';
  }
  document.getElementById('forcedChangeWrap').dataset.mustSetupIdentity = mustSetupIdentity ? '1' : '';
  document.getElementById('forcedChangeWrap').style.display = 'flex';
}
function showVendorShell() {
  document.getElementById('setupWrap').style.display = 'none';
  document.getElementById('loginWrap').style.display = 'none';
  document.getElementById('forcedChangeWrap').style.display = 'none';
  document.getElementById('appShell').style.display = 'none';
  document.getElementById('vendorShell').style.display = 'flex';
}

// Which top-level apps and POS sub-tabs each role may open — mirrors the
// backend's requireRole() gates so the nav never dangles a link that 403s.
const ROLE_APPS = {
  admin: ['home', 'accounting', 'pos', 'hotel', 'inventory', 'branches', 'reports', 'settings'],
  accountant: ['home', 'accounting', 'pos', 'hotel', 'reports'],
  cashier: ['home', 'pos', 'hotel', 'branches'],
};
const ROLE_POS_SUBTABS = {
  admin: null, // null = all
  cashier: ['sell', 'invoices', 'returns', 'shifts', 'disbursements', 'purchase-requests', 'reservations', 'settings'],
  accountant: ['disbursements'],
};
const ROLE_BRANCH_SUBTABS = {
  admin: null, // null = all
  cashier: ['myorder'],
};
function applyRoleVisibility() {
  // "الفندق" يظهر لنشاط الفندق فقط؛ لذلك تُعاد هذه الدالة بعد تحميل بيانات المنشأة (loadCompanyHeader).
  const allowedApps = (ROLE_APPS[currentUser.role] || ['home']).filter((a) => a !== 'hotel' || hotelEnabled());
  document.querySelectorAll('#appNav button').forEach((b) => {
    b.style.display = allowedApps.includes(b.dataset.app) ? '' : 'none';
  });
  document.querySelectorAll('.app-card').forEach((c) => {
    c.style.display = allowedApps.includes(c.dataset.openApp) ? '' : 'none';
  });
  const allowedPosTabs = ROLE_POS_SUBTABS[currentUser.role];
  document.querySelectorAll('#posSubnav button').forEach((b) => {
    b.style.display = !allowedPosTabs || allowedPosTabs.includes(b.dataset.possub) ? '' : 'none';
  });
  const allowedBranchTabs = ROLE_BRANCH_SUBTABS[currentUser.role];
  document.querySelectorAll('#branchesSubnav button').forEach((b) => {
    b.style.display = !allowedBranchTabs || allowedBranchTabs.includes(b.dataset.branchview) ? '' : 'none';
  });
}

/** Shows/fills the login screen's optional "الفرع"/"السنة المالية" fields from the no-auth
 * /setup/status check — a user already fixed to one branch never sees the selector anyway
 * (the server silently overrides whatever it submits, see POST /auth/login). */
async function applyLoginScreenOptions() {
  try {
    const status = await Api.get('/setup/status');
    // "منشأتي" is the seed's generic placeholder (never actually chosen by anyone) — show
    // the product's own brand name instead of a meaningless placeholder until an admin
    // deliberately sets a real facility name from "بيانات المنشأة" in settings.
    const loginDisplayName = (status.companyName && status.companyName !== 'منشأتي') ? status.companyName : 'هشامكو';
    document.getElementById('loginCompanyName').textContent = loginDisplayName;
    document.title = `${loginDisplayName} — نظام إدارة الأعمال المتكامل`;
    document.getElementById('loginBranchField').style.display = status.multipleBranches ? 'block' : 'none';
    if (status.multipleBranches) {
      const sel = document.getElementById('loginBranch');
      sel.innerHTML = '<option value="">(بدون تحديد)</option>' + (status.branches || []).map((b) => `<option value="${b.id}">${escapeHtml(b.name)}</option>`).join('');
    }
    document.getElementById('loginFiscalYearField').style.display = status.loginShowFiscalYear ? 'block' : 'none';
    if (status.loginShowFiscalYear) {
      const sel = document.getElementById('loginFiscalYear');
      const years = status.openFiscalYears || [];
      sel.innerHTML = years.map((y) => `<option value="${y.id}">${escapeHtml(y.name)}</option>`).join('') || '<option value="">(لا توجد سنة مالية مفتوحة)</option>';
      // Default to whichever open year's own date range actually covers today, if any.
      const todayStr = todayISO();
      const current = years.find((y) => y.start_date <= todayStr && y.end_date >= todayStr);
      if (current) sel.value = current.id;
    }
    window.vendorChallengeRequired = !!status.vendorChallengeRequired;
  } catch { /* both fields just stay hidden */ }
}

async function tryResumeSession() {
  try {
    const { needsSetup } = await Api.get('/setup/status');
    if (needsSetup) { showSetup(); return; }
  } catch (err) {
    // If the check itself fails, fall through to the normal login flow rather
    // than getting stuck on a blank screen — a real setup need will show up
    // again on the next load.
  }
  if (!Api.token) { showLogin(); applyLoginScreenOptions(); return; }
  try {
    const { user } = await Api.get('/auth/me');
    currentUser = user;
    if (user.mustChangePassword) { showForcedPasswordChange(user.mustSetupIdentity); return; }
    document.getElementById('hdrUserName').textContent = user.fullName;
    showApp();
    applyRoleVisibility();
    await loadCompanyHeader();
    refreshPendingResetRequestsBadge();
    if (typeof refreshWoAlertsBadge === 'function') refreshWoAlertsBadge();
    openApp(ROLE_APPS[user.role]?.includes('home') ? 'home' : ROLE_APPS[user.role][0]);
  } catch (err) {
    showLogin();
    applyLoginScreenOptions();
  }
}

document.getElementById('loginBtn').onclick = async () => {
  const username = document.getElementById('loginUsername').value.trim();
  const password = document.getElementById('loginPassword').value;
  const branchWarehouseId = document.getElementById('loginBranch').value || null;
  const fiscalYearField = document.getElementById('loginFiscalYearField');
  const fiscalYearId = fiscalYearField.style.display !== 'none' ? (document.getElementById('loginFiscalYear').value || null) : null;
  const errEl = document.getElementById('loginError');
  errEl.textContent = '';
  try {
    const { token, user } = await Api.post('/auth/login', { username, password, branchWarehouseId, fiscalYearId });
    Api.setToken(token);
    currentUser = user;
    if (user.mustChangePassword) { showForcedPasswordChange(user.mustSetupIdentity); return; }
    document.getElementById('hdrUserName').textContent = user.fullName;
    showApp();
    applyRoleVisibility();
    await loadCompanyHeader();
    refreshPendingResetRequestsBadge();
    if (typeof refreshWoAlertsBadge === 'function') refreshWoAlertsBadge();
    openApp('home');
  } catch (err) {
    errEl.textContent = err.message;
  }
};
document.getElementById('loginPassword').addEventListener('keydown', (e) => { if (e.key === 'Enter') document.getElementById('loginBtn').click(); });

document.getElementById('setupBtn').onclick = async () => {
  const companyName = document.getElementById('setupCompanyName').value.trim();
  const businessType = document.getElementById('setupBusinessType').value;
  const username = document.getElementById('setupUsername').value.trim();
  const password = document.getElementById('setupPassword').value;
  const confirm = document.getElementById('setupPasswordConfirm').value;
  const errEl = document.getElementById('setupError');
  errEl.textContent = '';
  if (!companyName) { errEl.textContent = 'اسم المنشأة مطلوب'; return; }
  if (!username || !password) { errEl.textContent = 'اسم المستخدم وكلمة المرور مطلوبان'; return; }
  if (password.length < 8) { errEl.textContent = 'كلمة المرور يجب ألا تقل عن 8 أحرف'; return; }
  if (password !== confirm) { errEl.textContent = 'كلمة المرور وتأكيدها غير متطابقين'; return; }
  try {
    const { user, recoveryCode } = await Api.post('/setup/admin', { username, password, companyName, businessType });
    showRecoveryCodeModal(recoveryCode, user.username, () => {
      document.getElementById('loginUsername').value = username;
      document.getElementById('loginPassword').value = '';
      showLogin();
      applyLoginScreenOptions();
      document.getElementById('loginError').textContent = 'تم إنشاء حساب المدير — سجّل الدخول الآن';
    });
  } catch (err) {
    errEl.textContent = err.message;
  }
};
document.getElementById('setupPasswordConfirm').addEventListener('keydown', (e) => { if (e.key === 'Enter') document.getElementById('setupBtn').click(); });

document.getElementById('logoutBtn').onclick = () => { Api.setToken(null); currentUser = null; showLogin(); applyLoginScreenOptions(); };

document.getElementById('forcedChangeBtn').onclick = async () => {
  const currentPassword = document.getElementById('forcedChangeCurrent').value;
  const mustSetupIdentity = document.getElementById('forcedChangeWrap').dataset.mustSetupIdentity === '1';
  const newUsername = document.getElementById('forcedChangeUsername').value.trim();
  const newPassword = document.getElementById('forcedChangeNew').value;
  const confirmPassword = document.getElementById('forcedChangeConfirm').value;
  const errEl = document.getElementById('forcedChangeError');
  errEl.textContent = '';
  if (!currentPassword || !newPassword) { errEl.textContent = 'كل الحقول مطلوبة'; return; }
  if (mustSetupIdentity && !newUsername) { errEl.textContent = 'اسم المستخدم الجديد مطلوب'; return; }
  if (newPassword.length < 8) { errEl.textContent = 'كلمة المرور الجديدة يجب ألا تقل عن 8 أحرف'; return; }
  if (newPassword !== confirmPassword) { errEl.textContent = 'كلمة المرور الجديدة وتأكيدها غير متطابقين'; return; }
  try {
    const { user } = await Api.put('/auth/me', { currentPassword, newUsername: mustSetupIdentity ? newUsername : undefined, newPassword, confirmPassword });
    currentUser = user;
    document.getElementById('hdrUserName').textContent = user.fullName;
    showApp();
    applyRoleVisibility();
    await loadCompanyHeader();
    refreshPendingResetRequestsBadge();
    if (typeof refreshWoAlertsBadge === 'function') refreshWoAlertsBadge();
    openApp('home');
  } catch (err) {
    errEl.textContent = err.message;
  }
};
document.getElementById('forcedChangeConfirm').addEventListener('keydown', (e) => { if (e.key === 'Enter') document.getElementById('forcedChangeBtn').click(); });

async function loadCompanyHeader() {
  try {
    companyCache = await Api.get('/settings/company');
    if (currentUser) applyRoleVisibility();
    // Same fallback convention as the login screen: show the product's own brand name
    // rather than the meaningless seeded placeholder "منشأتي" until a real name is set.
    const displayName = (companyCache?.name && companyCache.name !== 'منشأتي') ? companyCache.name : 'هشامكو';
    document.getElementById('hdrCompanyName').textContent = displayName;
    document.title = `${displayName} — نظام إدارة الأعمال المتكامل`;
    const wrap = document.getElementById('hdrLogoWrap');
    wrap.innerHTML = companyCache?.logo
      ? `<img src="${companyCache.logo}" style="width:100%;height:100%;object-fit:cover;border-radius:8px;">`
      : 'م';
  } catch (err) { /* ignore */ }
}

// ---------- App / subnav navigation ----------
function openApp(appKey) {
  const leavingSettings = document.getElementById('view-settings').classList.contains('active') && appKey !== 'settings';
  if (leavingSettings && typeof confirmLeaveSettingsTree === 'function' && !confirmLeaveSettingsTree()) return;

  document.querySelectorAll('#appNav button').forEach((b) => b.classList.toggle('active', b.dataset.app === appKey));
  document.querySelectorAll('.view').forEach((v) => v.classList.remove('active'));
  document.getElementById('view-' + appKey).classList.add('active');
  document.getElementById('accountingSubnav').style.display = appKey === 'accounting' ? 'flex' : 'none';
  document.getElementById('inventorySubnav').style.display = appKey === 'inventory' ? 'flex' : 'none';
  document.getElementById('posSubnav').style.display = appKey === 'pos' ? 'flex' : 'none';
  document.getElementById('branchesSubnav').style.display = appKey === 'branches' ? 'flex' : 'none';
  document.getElementById('hotelSubnav').style.display = appKey === 'hotel' ? 'flex' : 'none';

  if (appKey === 'accounting') {
    const activeSub = document.querySelector('#view-accounting .subview.active');
    openAccountingSub(activeSub ? activeSub.id.replace('view-', '') : 'accounts');
  } else if (appKey === 'inventory') {
    const activeSub = document.querySelector('#view-inventory .subview.active');
    openInventorySub(activeSub ? activeSub.id.replace('inv-', '') : 'warehouses');
  } else if (appKey === 'pos') {
    const allowedPosTabs = ROLE_POS_SUBTABS[currentUser.role];
    // Business-type-driven default LANDING tab only — a convenience, never a restriction:
    // every tab a role can already see stays reachable regardless of this facility's type.
    // "حجوزات العملاء" is the closest existing screen to order pickup/delivery/status
    // tracking, so a laundry/services facility lands there by default instead of "بيع".
    const BUSINESS_TYPE_DEFAULT_POS_TAB = { laundry: 'reservations', services: 'reservations' };
    const bizDefault = BUSINESS_TYPE_DEFAULT_POS_TAB[companyCache?.business_type] || 'sell';
    const defaultTab = allowedPosTabs ? (allowedPosTabs.includes(bizDefault) ? bizDefault : allowedPosTabs[0]) : bizDefault;
    const activeSub = document.querySelector('#view-pos .possub.active');
    const currentTab = activeSub ? activeSub.id.replace('pos-', '') : defaultTab;
    openPosSub(!allowedPosTabs || allowedPosTabs.includes(currentTab) ? currentTab : defaultTab);
  } else if (appKey === 'branches') {
    const allowedBranchTabs = ROLE_BRANCH_SUBTABS[currentUser.role];
    const defaultTab = allowedBranchTabs ? allowedBranchTabs[0] : 'myorder';
    const activeSub = document.querySelector('#view-branches .subview.active');
    const currentTab = activeSub ? activeSub.id.replace('branch-', '') : defaultTab;
    openBranchesSub(!allowedBranchTabs || allowedBranchTabs.includes(currentTab) ? currentTab : defaultTab);
  } else if (appKey === 'hotel') {
    openHotelSub(hotelView);
  } else if (appKey === 'reports') {
    initReportsTree();
  } else if (appKey === 'settings') {
    initSettingsTree();
  } else if (appKey === 'home') {
    checkDefaultCredentialsAlert();
    checkBackupAlert();
    checkLicenseAlert();
  }
}

/** DEFAULT_ADMIN_ONE's counterpart on the frontend: a persistent reminder on the home page
 * for as long as the admin account is still sitting on un-customized credentials — the app
 * never forces a screen for this (see services/defaultAdminReset.js), it just keeps nagging
 * here until "ملف مدير النظام" in settings is used to pick a real username/password. */
function checkDefaultCredentialsAlert() {
  const banner = document.getElementById('homeDefaultCredentialsAlert');
  if (currentUser.role !== 'admin' || currentUser.credentialsCustomized) { banner.style.display = 'none'; return; }
  banner.textContent = '⚠ تستخدم بيانات الدخول الافتراضية — غيّرها من الإعدادات ← المستخدمون والصلاحيات ← ملف مدير النظام.';
  banner.style.display = 'block';
}

async function checkBackupAlert() {
  const banner = document.getElementById('homeBackupAlert');
  if (currentUser.role !== 'admin') { banner.style.display = 'none'; return; }
  try {
    const status = await Api.get('/backup/status');
    if (!status.isStale) { banner.style.display = 'none'; return; }
    const lastStr = status.lastBackupAt ? `آخر نسخة كانت قبل ${status.daysSinceLastBackup.toFixed(0)} يوم` : 'لم تُؤخذ أي نسخة احتياطية بعد';
    banner.textContent = `⚠ تنبيه: ${lastStr} — يُرجى أخذ نسخة احتياطية من الإعدادات.`;
    banner.style.display = 'block';
  } catch { banner.style.display = 'none'; }
}
document.querySelectorAll('#appNav button').forEach((btn) => btn.addEventListener('click', () => openApp(btn.dataset.app)));
document.querySelectorAll('.app-card').forEach((card) => card.addEventListener('click', () => openApp(card.dataset.openApp)));

function openAccountingSub(subKey) {
  document.querySelectorAll('#accountingSubnav button').forEach((b) => b.classList.toggle('active', b.dataset.view === subKey));
  document.querySelectorAll('#view-accounting .subview').forEach((v) => { v.classList.remove('active'); v.style.display = 'none'; });
  const el = document.getElementById('view-' + subKey);
  el.classList.add('active'); el.style.display = 'block';
  if (subKey === 'accounts') renderAccountsTable();
  if (subKey === 'journal') { resetJournalFormIfNeeded(); renderEntriesList(); }
  if (subKey === 'subledger') { populateSubAccSelect(); }
  if (subKey === 'ledger') { populateLedgerAccounts(); }
  if (subKey === 'trial') renderTrialBalance();
  if (subKey === 'statements') renderStatements();
  if (subKey === 'cashier-control') renderCashierControl();
}
document.querySelectorAll('#accountingSubnav button').forEach((btn) => btn.addEventListener('click', () => openAccountingSub(btn.dataset.view)));

function openBranchesSub(subKey) {
  // "إعدادات التحويل الآلي" now lives in the unified settings tree (point 6: a module's own
  // "الإعدادات" button jumps straight into that module's node there) instead of showing an
  // in-place subview here.
  if (subKey === 'settings') { openApp('settings'); openSettingsNode('branch-autoconvert'); return; }
  document.querySelectorAll('#branchesSubnav button').forEach((b) => b.classList.toggle('active', b.dataset.branchview === subKey));
  document.querySelectorAll('#view-branches .subview').forEach((v) => { v.classList.remove('active'); v.style.display = 'none'; });
  const el = document.getElementById('branch-' + subKey);
  el.classList.add('active'); el.style.display = 'block';
  if (subKey === 'myorder') renderMyBranchOrder();
  if (subKey === 'admin-orders') renderAdminBranchOrders();
  if (subKey === 'production') renderProductionOrders();
  if (subKey === 'reports') renderBranchReports();
}
document.querySelectorAll('#branchesSubnav button').forEach((btn) => btn.addEventListener('click', () => openBranchesSub(btn.dataset.branchview)));

function openInventorySub(subKey) {
  document.querySelectorAll('#inventorySubnav button').forEach((b) => b.classList.toggle('active', b.dataset.invview === subKey));
  document.querySelectorAll('#view-inventory .subview').forEach((v) => { v.classList.remove('active'); v.style.display = 'none'; });
  const el = document.getElementById('inv-' + subKey);
  el.classList.add('active'); el.style.display = 'block';
  if (subKey === 'warehouses') renderWarehouses();
  if (subKey === 'items') renderInventoryItems();
  if (subKey === 'transfers') renderTransfers();
  if (subKey === 'counts') renderCounts();
  if (subKey === 'bom') renderBoms();
}
document.querySelectorAll('#inventorySubnav button').forEach((btn) => btn.addEventListener('click', () => openInventorySub(btn.dataset.invview)));

function openPosSub(subKey) {
  // "إعدادات نقاط البيع" now lives in the unified settings tree (point 6) instead of its own
  // in-place subtab screen here — land on "المستخدمون" as a sensible default entry point.
  if (subKey === 'settings') { openApp('settings'); openSettingsNode('users-list'); return; }
  document.querySelectorAll('#posSubnav button').forEach((b) => b.classList.toggle('active', b.dataset.possub === subKey));
  document.querySelectorAll('#view-pos .possub').forEach((v) => { v.style.display = 'none'; v.classList.remove('active'); });
  const el = document.getElementById('pos-' + subKey);
  el.style.display = subKey === 'sell' ? 'flex' : 'block';
  el.classList.add('active');
  if (subKey === 'sell') initPosSell();
  if (subKey === 'invoices') renderPosInvoices();
  if (subKey === 'returns') initPosReturns();
  if (subKey === 'shifts') initPosShifts();
  if (subKey === 'disbursements') initPosDisbursements();
  if (subKey === 'purchase-requests') initPosPurchaseRequests();
  if (subKey === 'reservations') initReservations();
  if (subKey === 'reports') renderPosReports();
}
document.querySelectorAll('#posSubnav button').forEach((btn) => btn.addEventListener('click', () => openPosSub(btn.dataset.possub)));

let activePosRpt = 'payment';
document.querySelectorAll('#pos-reports .subtab-btn').forEach((b) => {
  b.onclick = () => {
    document.querySelectorAll('#pos-reports .subtab-btn').forEach((x) => x.classList.remove('active'));
    b.classList.add('active');
    activePosRpt = b.dataset.posrpt;
    document.getElementById('rptGroupWrap').style.display = activePosRpt === 'items' ? 'block' : 'none';
    document.getElementById('rptRangeFilters').style.display = activePosRpt === 'closing' ? 'none' : 'flex';
    document.getElementById('rptClosingFilters').style.display = activePosRpt === 'closing' ? 'flex' : 'none';
    renderPosReports();
  };
});

document.querySelectorAll('#view-statements .subtab-btn').forEach((b) => {
  b.onclick = () => {
    document.querySelectorAll('#view-statements .subtab-btn').forEach((x) => x.classList.remove('active'));
    b.classList.add('active');
    activeFs = b.dataset.fs;
    document.getElementById('fsIncomeFilters').style.display = activeFs === 'income' ? 'flex' : 'none';
    document.getElementById('fsBalanceFilters').style.display = activeFs === 'balance' ? 'flex' : 'none';
    document.getElementById('fsCashflowFilters').style.display = activeFs === 'cashflow' ? 'flex' : 'none';
    document.getElementById('fsEquityFilters').style.display = activeFs === 'equity' ? 'flex' : 'none';
    renderStatements();
  };
});

/** Only present inside the packaged Electron app (see electron/preload.js) — the plain
 * browser dev build (node src/server.js) has no window.electronApp, so the line just stays
 * empty there rather than erroring. This is the one place the real running app version is
 * visible to the end user without opening any menu. */
if (window.electronApp?.getVersion) {
  window.electronApp.getVersion().then((v) => {
    const line = VendorInfo.versionLine(v);
    document.getElementById('loginVersionLine').textContent = line;
    document.getElementById('appFooterVendorInfo').textContent = line;
  }).catch(() => {});
}

tryResumeSession();
