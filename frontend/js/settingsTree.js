// Unified, collapsible settings tree — replaces the old scattered settings screens (a long
// scrolling page under "الإعدادات", plus separate tabs buried inside POS/Branches/Reservations).
// Every existing settings feature still exists; this file only organizes how they're reached.
//
// ---------- How to add a new settings screen later ----------
// 1. Add its markup as a new `<div class="settings-panel" id="sp-<yourId>" style="display:none;">
//      ...your fields...
//    </div>` inside #settingsContent in index.html (anywhere in that block — order there
//    doesn't matter, only the tree below controls what order it appears in).
// 2. Write a normal render function for it (sync or async, no particular signature) that
//    fills in that markup — exactly like the existing renderXxxPanel functions already do.
// 3. Add one entry to SETTINGS_TREE below, inside the right category's `children` array:
//      { id: 'yourId', label: 'اسم الشاشة المعروض', render: renderYourPanel }
//    A brand-new top-level category is just a new `{ id, label, children: [...] }` object
//    in SETTINGS_TREE. That's the whole integration — no other file needs to change, and a
//    category with no visible children (e.g. all its leaves are role-restricted for the
//    current user) simply doesn't render its header.
//
// `roles` on a leaf restricts which logged-in roles may see/open it (defaults to admin-only,
// matching every existing settings screen today — see main.js's ROLE_APPS/ROLE_POS_SUBTABS).
// `bizTypes` on a leaf (or a whole category) restricts it to facilities whose
// companies.business_type is in that list — e.g. the fabric/tailoring screens below only
// show up when the facility chose "خياطة وأقمشة" at setup/settings. Omitting it (every
// pre-existing leaf) means "show for every business type", so no existing install's
// settings tree changes at all.

const SETTINGS_TREE = [
  {
    id: 'general', label: 'عام', children: [
      { id: 'company', label: 'بيانات المنشأة', render: renderCompanyPanel },
      { id: 'fiscal-years', label: 'السنوات المالية والفترات', render: renderFiscalYearsPanel },
    ],
  },
  {
    id: 'users', label: 'المستخدمون والصلاحيات', children: [
      { id: 'users-list', label: 'المستخدمون', render: renderUsersPanel },
      { id: 'admin-profile', label: 'ملف مدير النظام', render: renderSecurityPanel },
      { id: 'reset-requests', label: 'طلبات استعادة كلمات المرور', render: renderResetRequestsPanel },
      { id: 'vendor-accounts', label: 'حسابات المورّد', render: renderVendorAccountsPanel },
    ],
  },
  {
    id: 'pos', label: 'نقاط البيع', children: [
      { id: 'items-shortcut', label: 'الأصناف والمجموعات', render: null },
      { id: 'bom-shortcut', label: 'الوصفات (BOM)', render: null },
      { id: 'loyalty', label: 'العملاء وبرنامج الولاء', render: renderCustomerLoyaltyPanel },
      { id: 'channels', label: 'القنوات الخارجية', render: renderChannelsTable },
      { id: 'delivery', label: 'مندوبو التوصيل', render: () => renderCustomerPanel('riderPanel', 'delivery_rider') },
      { id: 'reservations-policy', label: 'سياسة حجوزات العملاء', render: renderResSettings },
    ],
  },
  {
    id: 'suppliers', label: 'الموردين', children: [
      { id: 'suppliers-list', label: 'قائمة الموردين وبطاقة مورد', roles: ['admin', 'accountant'], render: renderSuppliersPanel },
      // عمليات الدورة المستندية (عروض أسعار → طلب شراء داخلي → أمر شراء → فاتورة → مردود → سند سداد)
      { id: 'supp-quote-requests', label: 'عروض أسعار الموردين', roles: ['admin', 'accountant'], render: renderPurchaseQuoteRequestsPanel },
      { id: 'supp-requisitions', label: 'طلبات الشراء الداخلية', roles: ['admin', 'accountant'], render: renderPurchaseRequisitionsPanel },
      { id: 'supp-orders', label: 'أوامر الشراء', roles: ['admin', 'accountant'], render: renderPurchaseOrdersPanel },
      { id: 'supp-invoices', label: 'فواتير المشتريات', roles: ['admin', 'accountant'], render: renderPurchaseInvoicesPanel },
      { id: 'supp-returns', label: 'مردودات المشتريات', roles: ['admin', 'accountant'], render: renderPurchaseReturnsPanel },
      { id: 'supp-payment-vouchers', label: 'سندات صرف/سداد الموردين', roles: ['admin', 'accountant'], render: renderSupplierPaymentVouchersPanel },
    ],
  },
  {
    id: 'customers-ops', label: 'العملاء', children: [
      { id: 'cust-quotes', label: 'عروض أسعار العملاء', roles: ['admin', 'accountant'], render: renderSalesQuotesPanel },
      { id: 'cust-orders', label: 'أوامر البيع', roles: ['admin', 'accountant'], render: renderSalesOrdersPanel },
      { id: 'cust-invoices', label: 'فواتير المبيعات', roles: ['admin', 'accountant'], render: renderSalesInvoicesPanel },
      { id: 'cust-returns', label: 'مردودات المبيعات', roles: ['admin', 'accountant'], render: renderSalesReturnsPanel },
      { id: 'cust-receipts-vouchers', label: 'سندات قبض العملاء', roles: ['admin', 'accountant'], render: renderCustomerReceiptsPanel },
    ],
  },
  {
    id: 'employees', label: 'الموظفون', children: [
      { id: 'employees-list', label: 'قائمة الموظفين وبطاقة موظف', roles: ['admin', 'accountant'], render: renderEmployeesPanel },
    ],
  },
  {
    id: 'branches', label: 'الفروع والإنتاج', children: [
      { id: 'branch-autoconvert', label: 'التحويل الآلي اليومي', render: renderBranchSettings },
    ],
  },
  {
    id: 'printing', label: 'الطباعة والأجهزة', children: [
      { id: 'printers', label: 'الطابعات', render: renderPrinterSection },
    ],
  },
  {
    id: 'units-pricing', label: 'الوحدات والتسعير', children: [
      { id: 'units', label: 'وحدات القياس', render: renderUnitsPanel },
      { id: 'price-lists', label: 'قوائم الأسعار', render: renderPriceListsPanel },
      { id: 'custom-fields', label: 'الحقول المخصصة', render: renderCustomFieldsPanel },
    ],
  },
  {
    id: 'inventory-advanced', label: 'المخزون المتقدم', children: [
      { id: 'inv-batches', label: 'الدفعات والصلاحية', roles: ['admin'], render: renderBatchesPanel },
      { id: 'inv-serials', label: 'الأرقام التسلسلية', roles: ['admin', 'accountant'], render: renderSerialsPanel },
      { id: 'inv-reservations', label: 'حجز المخزون', roles: ['admin', 'accountant'], render: renderStockReservationsPanel },
      { id: 'inv-waste', label: 'مستندات الهالك والتلف', roles: ['admin', 'accountant'], render: renderWasteDocumentsPanel },
    ],
  },
  {
    id: 'work-orders-cat', label: 'أوامر العمل', children: [
      { id: 'work-orders', label: 'أوامر العمل', roles: ['admin', 'accountant'], render: renderWorkOrdersPanel },
      { id: 'work-orders-board', label: 'لوحة المتابعة', roles: ['admin', 'accountant'], render: renderWorkOrdersBoardPanel },
    ],
  },
  {
    id: 'deposits-cat', label: 'الدفعات والتأمينات', children: [
      { id: 'deposits', label: 'الدفعات المقدمة والتأمينات المستردة', roles: ['admin', 'accountant'], render: renderDepositsPanel },
    ],
  },
  {
    // بلا bizTypes على الفئة نفسها (خلافاً لـ fabric-tailoring-cat أدناه) لأن appointments
    // مشتركة بين نشاطين الآن (مشغل نسائي وصالون) — القيد هنا على المواعيد نفسها عبر bizTypes
    // الموجود على العنصر، لا على الفئة، وإلا اختفت كل عناصر الفئة لمن ليس نشاطه الأول في القائمة.
    id: 'appointments-cat', label: 'المواعيد', children: [
      { id: 'appointments', label: 'المواعيد', bizTypes: ['fabric_tailoring', 'beauty_salon'], roles: ['admin', 'accountant', 'cashier'], render: renderAppointmentsPanel },
    ],
  },
  {
    id: 'salon-cat', label: 'الصالون', bizTypes: ['beauty_salon'], children: [
      { id: 'salon-packages', label: 'الباقات مسبقة الدفع', roles: ['admin', 'accountant', 'cashier'], render: renderSalonPackagesPanel },
      { id: 'resource-schedules', label: 'ساعات العمل والإجازات', roles: ['admin', 'accountant'], render: renderResourceSchedulesPanel },
    ],
  },
  {
    id: 'employee-payouts-cat', label: 'مستحقات الموظفين', children: [
      { id: 'employee-payouts', label: 'تسوية مستحقات موظف', roles: ['admin', 'accountant'], render: renderEmployeePayoutsPanel },
    ],
  },
  {
    id: 'fuel-station-cat', label: 'محطة الوقود', bizTypes: ['fuel_station'], children: [
      { id: 'fuel-tanks', label: 'الخزانات وجدول المعايرة', roles: ['admin', 'accountant'], render: renderFuelTanksPanel },
      { id: 'fuel-pumps', label: 'المضخات والطرمبات', roles: ['admin', 'accountant'], render: renderFuelPumpsPanel },
      { id: 'fuel-tanker-receipts', label: 'استلام الوايتات', roles: ['admin', 'accountant'], render: renderFuelTankerReceiptsPanel },
      { id: 'fuel-daily-gauge', label: 'المطابقة اليومية للخزان', roles: ['admin', 'accountant'], render: renderFuelDailyGaugePanel },
    ],
  },
  {
    // bizTypes يشمل property_management_agency أيضاً (طلب R) — شركة إدارة الأملاك للغير تحتاج
    // نفس شاشات الأملاك/الوحدات/عقود الإيجار المبنية في طلب K بالضبط، فوقها طبقة محاسبة الأمانات
    // فقط (فئة "إدارة أملاك للغير" أدناه)، لا إعادة بناء هذه الشاشات من الصفر.
    id: 'property-management-cat', label: 'إدارة الأملاك والإيجارات', bizTypes: ['property_management', 'property_management_agency'], children: [
      { id: 'properties', label: 'الأملاك والوحدات', roles: ['admin', 'accountant'], render: renderPropertiesPanel },
      { id: 'leases', label: 'عقود الإيجار', roles: ['admin', 'accountant'], render: renderLeasesPanel },
      { id: 'lease-cheques', label: 'سجل الشيكات', roles: ['admin', 'accountant'], render: renderLeaseChequesPanel },
      { id: 'utility-charge-types', label: 'كتالوج رسوم المرافق', roles: ['admin'], render: renderUtilityChargeTypesPanel },
    ],
  },
  {
    id: 'property-management-agency-cat', label: 'إدارة أملاك للغير', bizTypes: ['property_management_agency'], children: [
      { id: 'owners', label: 'الملّاك', roles: ['admin', 'accountant'], render: renderOwnersPanel },
      { id: 'management-contracts', label: 'عقود إدارة الملّاك', roles: ['admin', 'accountant'], render: renderManagementContractsPanel },
      { id: 'owner-expenses', label: 'مصروفات نيابة عن مالك', roles: ['admin', 'accountant'], render: renderOwnerExpensesPanel },
      { id: 'owner-payouts', label: 'صرف دفعات الملّاك', roles: ['admin', 'accountant'], render: renderOwnerPayoutsPanel },
      { id: 'leads', label: 'الوحدات الشاغرة والعملاء المحتملون', roles: ['admin', 'accountant'], render: renderLeadsPanel },
      { id: 'property-maintenance', label: 'طلبات الصيانة', roles: ['admin', 'accountant'], render: renderPropertyMaintenancePanel },
    ],
  },
  {
    // شاشات التشغيل اليومية في تطبيق "الفندق" بالشريط العلوي (يصلها الاستقبال)؛ هنا الإعداد فقط.
    id: 'hotel-cat', label: 'الفندق والشقق', bizTypes: ['hotel'], children: [
      { id: 'hotel-rooms', label: 'الغرف وأنواعها', roles: ['admin'], render: renderHotelRoomsSettings },
      { id: 'hotel-rates', label: 'أسعار المواسم والعطلات والاتفاقيات', roles: ['admin'], render: renderHotelRatesSettings },
      { id: 'hotel-charges', label: 'الخدمات والإضافات والرسوم', roles: ['admin'], render: renderHotelChargeItems },
      { id: 'hotel-companies', label: 'عملاء الشركات', roles: ['admin'], render: renderHotelCompanies },
      { id: 'utility-charge-types', label: 'كتالوج رسوم المرافق (كهرباء/ماء)', roles: ['admin'], render: renderUtilityChargeTypesPanel },
      { id: 'hotel-policy', label: 'سياسة الإلغاء وأوقات الفندق', roles: ['admin'], render: renderHotelPolicy },
    ],
  },
  {
    id: 'fabric-tailoring-cat', label: 'متجر الأقمشة والتفصيل', bizTypes: ['fabric_tailoring'], children: [
      { id: 'measurement-profiles', label: 'ملفات مقاسات العملاء', roles: ['admin', 'accountant', 'cashier'], render: renderMeasurementProfilesPanel },
      { id: 'bulk-orders', label: 'أوامر التجميع (مدارس/مصانع)', roles: ['admin', 'accountant'], render: renderBulkOrdersPanel },
      { id: 'tailoring-settings', label: 'إعدادات المشغل', roles: ['admin'], render: renderTailoringSettings },
    ],
  },
  {
    id: 'produce-cat', label: 'خضار وفواكه وبهارات', bizTypes: ['produce'], children: [
      { id: 'quick-cash-purchase', label: 'مشتريات نقدية سريعة من السوق', roles: ['admin', 'accountant'], render: renderQuickCashPurchasePanel },
      { id: 'packing-orders', label: 'أوامر إعادة التعبئة/الوزن', roles: ['admin', 'accountant'], render: renderPackingOrdersPanel },
      { id: 'produce-settings', label: 'الميزان الإلكتروني وباركود الوزن', roles: ['admin'], render: renderProduceSettingsPanel },
    ],
  },
  {
    id: 'apparel-cat', label: 'ملابس وأحذية وشماغات', bizTypes: ['retail'], children: [
      { id: 'size-charts', label: 'جداول المقاسات', roles: ['admin'], render: renderSizeChartsPanel },
      { id: 'promotions', label: 'العروض والخصومات', roles: ['admin'], render: renderPromotionsPanel },
      { id: 'commission-rules', label: 'عمولات البائعين', roles: ['admin'], render: renderCommissionRulesPanel },
      { id: 'sales-policies', label: 'سياسات المبيعات (الإرجاع والولاء)', roles: ['admin'], render: renderSalesPoliciesPanel },
    ],
  },
  {
    id: 'govt-services-cat', label: 'مكتب خدمات وتعقيب معاملات', bizTypes: ['govt_office'], children: [
      { id: 'govt-catalog', label: 'كتالوج الخدمات', roles: ['admin'], render: renderGovtCatalogPanel },
      { id: 'govt-transactions', label: 'المعاملات', roles: ['admin', 'accountant'], render: renderGovtTransactionsPanel },
      { id: 'govt-trust-funds', label: 'أموال الأمانة/العهدة', roles: ['admin', 'accountant'], render: renderGovtTrustFundsPanel },
      { id: 'govt-customer-documents', label: 'عهدة ومستندات العملاء', roles: ['admin', 'accountant'], render: renderGovtCustomerDocumentsPanel },
      { id: 'govt-recurring-contracts', label: 'العقود المتكررة', roles: ['admin', 'accountant'], render: renderGovtRecurringContractsPanel },
    ],
  },
  {
    id: 'system', label: 'النظام', children: [
      { id: 'backup', label: 'النسخ الاحتياطي والاستعادة', render: renderBackupSection },
      { id: 'device', label: 'أداء الجهاز والدعم الفني', render: renderDevicePerformanceSection },
      { id: 'smtp', label: 'البريد (SMTP)', render: renderSmtpPanel },
      { id: 'license', label: 'الاشتراك والترخيص', render: renderLicensePanel },
      { id: 'demo-data', label: 'بيانات تجريبية (تجربة النظام)', roles: ['admin'], render: renderDemoDataPanel },
    ],
  },
];

let settingsOpenNodeId = null;
let settingsDirty = false;

// Pending password-reset-request count — shown as a badge both on the header's "الإعدادات"
// nav button and on the "طلبات استعادة كلمات المرور" tree leaf itself, so the admin notices
// a new request without having to open settings first.
let pendingResetRequestsCount = 0;
async function refreshPendingResetRequestsBadge() {
  if (currentUser?.role !== 'admin') { pendingResetRequestsCount = 0; return; }
  try {
    const { count } = await Api.get('/users/reset-requests/pending-count');
    pendingResetRequestsCount = count || 0;
  } catch { pendingResetRequestsCount = 0; }
  const navBtn = document.querySelector('#appNav button[data-app="settings"]');
  if (navBtn) {
    navBtn.querySelector('.settings-nav-badge')?.remove();
    if (pendingResetRequestsCount > 0) {
      const b = document.createElement('span');
      b.className = 'badge warn settings-nav-badge';
      b.style.marginRight = '6px';
      b.textContent = pendingResetRequestsCount;
      navBtn.appendChild(b);
    }
  }
  if (document.getElementById('view-settings')?.classList.contains('active')) {
    renderSettingsTreeSidebar(document.getElementById('settingsTreeSearch').value);
  }
}

const SETTINGS_STATE_KEY = 'erp_settings_tree_state';
function loadSettingsTreeState() {
  try { return JSON.parse(localStorage.getItem(SETTINGS_STATE_KEY)) || {}; } catch { return {}; }
}
function saveSettingsTreeState(patch) {
  const state = { ...loadSettingsTreeState(), ...patch };
  try { localStorage.setItem(SETTINGS_STATE_KEY, JSON.stringify(state)); } catch { /* best effort */ }
  return state;
}

function leafAllowed(leaf) {
  if (leaf.roles && !leaf.roles.includes(currentUser?.role)) return false;
  if (companyCache?.business_type === 'custom') return true;
  if (leaf.bizTypes && !leaf.bizTypes.includes(companyCache?.business_type)) return false;
  return true;
}
function categoryVisibleChildren(cat) {
  if (companyCache?.business_type !== 'custom' && cat.bizTypes && !cat.bizTypes.includes(companyCache?.business_type)) return [];
  return cat.children.filter(leafAllowed);
}
function findLeaf(leafId) {
  // شاشة مشتركة بين نشاطين (رسوم المرافق) تظهر تحت فئتين: الفئة الظاهرة لهذا النشاط أولاً.
  for (const cat of [...SETTINGS_TREE].sort((a, b) => (categoryVisibleChildren(b).length > 0) - (categoryVisibleChildren(a).length > 0))) {
    const leaf = cat.children.find((l) => l.id === leafId);
    if (leaf) return { cat, leaf };
  }
  return null;
}
function flattenAllowedLeaves() {
  const out = [];
  SETTINGS_TREE.forEach((cat) => categoryVisibleChildren(cat).forEach((leaf) => out.push({ cat, leaf })));
  return out;
}

function renderSettingsTreeSidebar(filterText) {
  const state = loadSettingsTreeState();
  const nav = document.getElementById('settingsTree');
  const q = (filterText || '').trim().toLowerCase();

  const html = SETTINGS_TREE.map((cat) => {
    const visibleChildren = categoryVisibleChildren(cat);
    if (visibleChildren.length === 0) return '';
    const matched = q ? visibleChildren.filter((l) => l.label.toLowerCase().includes(q)) : visibleChildren;
    if (q && matched.length === 0) return '';
    const collapsed = q ? false : !!state.collapsed?.[cat.id];
    return `
      <div class="settings-cat" data-cat="${cat.id}">
        <button class="settings-cat-btn" data-cat-toggle="${cat.id}" aria-expanded="${!collapsed}">
          <span class="settings-cat-arrow">${collapsed ? '◀' : '▼'}</span>
          <span>${escapeHtml(cat.label)}</span>
        </button>
        <div class="settings-cat-children" style="display:${collapsed ? 'none' : 'block'};">
          ${matched.map((leaf) => `
            <button class="settings-leaf-btn${leaf.id === settingsOpenNodeId ? ' active' : ''}" data-leaf="${leaf.id}">${escapeHtml(leaf.label)}${leaf.id === 'reset-requests' && pendingResetRequestsCount > 0 ? ` <span class="badge warn">${pendingResetRequestsCount}</span>` : ''}${leaf.id === 'work-orders' && typeof woAlertsCount !== 'undefined' && woAlertsCount > 0 ? ` <span class="badge warn">${woAlertsCount}</span>` : ''}</button>
          `).join('')}
        </div>
      </div>`;
  }).join('');
  nav.innerHTML = html || '<div class="empty-note" style="padding:14px;">لا توجد نتائج</div>';

  nav.querySelectorAll('[data-cat-toggle]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const catId = btn.dataset.catToggle;
      const st = loadSettingsTreeState();
      const collapsed = { ...(st.collapsed || {}) };
      collapsed[catId] = !collapsed[catId];
      saveSettingsTreeState({ collapsed });
      renderSettingsTreeSidebar(document.getElementById('settingsTreeSearch').value);
    });
  });
  nav.querySelectorAll('[data-leaf]').forEach((btn) => {
    btn.addEventListener('click', () => openSettingsNode(btn.dataset.leaf));
  });
}

/** Opens a settings leaf by id — the single entry point every "الإعدادات" button across the
 * app (POS/Branches/Reservations) now calls into, instead of each maintaining its own
 * in-place settings subview. Confirms before discarding unsaved edits in the panel being left. */
async function openSettingsNode(leafId) {
  const found = findLeaf(leafId);
  if (!found || !leafAllowed(found.leaf)) return;
  const { cat, leaf } = found;

  if (settingsDirty && settingsOpenNodeId && settingsOpenNodeId !== leafId) {
    if (!confirm('لديك تغييرات غير محفوظة في هذه الشاشة. هل تريد المغادرة دون حفظ؟')) return;
  }
  settingsDirty = false;

  // لوحات الإعدادات (sp-*) فقط: #rp-generic في التقارير يحمل نفس الصنف، وإخفاؤه هنا كان يُبقي كل
  // التقارير فارغة بعد زيارة الإعدادات حتى إعادة تحميل الصفحة.
  document.querySelectorAll('.settings-panel[id^="sp-"]').forEach((p) => { p.style.display = 'none'; });
  const panel = document.getElementById('sp-' + leafId);
  if (panel) panel.style.display = 'block';

  settingsOpenNodeId = leafId;
  saveSettingsTreeState({ lastNode: leafId });
  document.getElementById('settingsBreadcrumb').textContent = `الإعدادات › ${cat.label} › ${leaf.label}`;
  renderSettingsTreeSidebar(document.getElementById('settingsTreeSearch').value);

  if (typeof leaf.render === 'function') {
    try { await leaf.render(); } catch (err) { console.error(`settings leaf "${leafId}" render error:`, err); }
  }
}

/** Entry point for openApp('settings') — lazily renders only the sidebar + whichever single
 * leaf is opened (the last one the user had open, remembered per browser profile, or the
 * first available one), never all settings screens at once. */
async function initSettingsTree() {
  refreshPendingResetRequestsBadge();
  if (typeof refreshWoAlertsBadge === 'function') refreshWoAlertsBadge();
  renderSettingsTreeSidebar('');
  const state = loadSettingsTreeState();
  const wanted = state.lastNode && findLeaf(state.lastNode) && leafAllowed(findLeaf(state.lastNode).leaf) ? state.lastNode : null;
  const fallback = flattenAllowedLeaves()[0]?.leaf.id;
  const target = wanted || fallback;
  if (target) await openSettingsNode(target);
}

/** Used by main.js's openApp() before switching AWAY from the settings app entirely (e.g. to
 * نقاط البيع) — same unsaved-changes guard as switching between tree nodes. Returns false to
 * cancel the navigation. */
function confirmLeaveSettingsTree() {
  if (!settingsDirty) return true;
  const ok = confirm('لديك تغييرات غير محفوظة في الإعدادات. هل تريد المغادرة دون حفظ؟');
  if (ok) settingsDirty = false;
  return ok;
}

document.getElementById('settingsTreeSearch').addEventListener('input', (e) => renderSettingsTreeSidebar(e.target.value));

// Any edit inside the currently-open panel marks it dirty; clicking any button inside it
// (in practice, always either a save action or a self-contained action like "اختبار طباعة")
// clears that flag again — simple and generic rather than threading state through every
// individual save handler.
document.getElementById('settingsContent').addEventListener('input', () => { settingsDirty = true; });
document.getElementById('settingsContent').addEventListener('change', () => { settingsDirty = true; });
document.getElementById('settingsContent').addEventListener('click', (e) => { if (e.target.closest('button')) settingsDirty = false; });

// Keyboard navigation: ↑/↓ move focus between visible category/leaf buttons in the tree.
document.getElementById('settingsTree').addEventListener('keydown', (e) => {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  const buttons = Array.from(document.querySelectorAll('#settingsTree .settings-cat-btn, #settingsTree .settings-leaf-btn'));
  const idx = buttons.indexOf(document.activeElement);
  if (idx === -1) return;
  e.preventDefault();
  const next = e.key === 'ArrowDown' ? buttons[Math.min(idx + 1, buttons.length - 1)] : buttons[Math.max(idx - 1, 0)];
  next.focus();
});
