let currentUser = null;
let companyCache = null;
let cachedItems = [];
let myCustomers = [];
let sellCart = [];
let sellCustomer = null;
let sellPayMethod = 'cash';
let receiptMethod = 'cash';
let receiptCustomerInvoices = [];

function showLogin() {
  document.getElementById('appShell').style.display = 'none';
  document.getElementById('loginWrap').style.display = 'flex';
}
function showApp() {
  document.getElementById('loginWrap').style.display = 'none';
  document.getElementById('appShell').style.display = 'flex';
}

async function tryResumeSession() {
  if (!Api.token) { showLogin(); return; }
  try {
    const { user } = await Api.get('/auth/me');
    currentUser = user;
    document.getElementById('hdrRepName').textContent = user.fullName || user.email;
    showApp();
    await bootApp();
  } catch (err) {
    showLogin();
  }
}

document.getElementById('loginBtn').addEventListener('click', async () => {
  const email = document.getElementById('loginEmail').value.trim();
  const password = document.getElementById('loginPassword').value;
  const msg = document.getElementById('loginMsg');
  msg.style.display = 'none';
  if (!email || !password) { msg.textContent = 'أدخل البريد وكلمة المرور'; msg.style.display = 'block'; return; }
  try {
    const { token, user } = await Api.post('/auth/login', { email, password });
    Api.setToken(token);
    currentUser = user;
    document.getElementById('hdrRepName').textContent = user.fullName || user.email;
    showApp();
    await bootApp();
  } catch (err) {
    msg.textContent = err.message;
    msg.style.display = 'block';
  }
});

document.getElementById('logoutBtn').addEventListener('click', () => {
  Api.setToken(null);
  currentUser = null;
  showLogin();
});

function openTab(tabKey) {
  document.querySelectorAll('.view-screen').forEach((el) => el.classList.remove('active'));
  document.querySelectorAll('nav.bottom-nav button').forEach((el) => el.classList.remove('active'));
  document.getElementById('view-' + tabKey).classList.add('active');
  document.querySelector(`nav.bottom-nav button[data-tab="${tabKey}"]`).classList.add('active');
  if (tabKey === 'home') renderHome();
  else if (tabKey === 'stock') renderStock();
  else if (tabKey === 'sell') renderSell();
  else if (tabKey === 'customers') renderCustomersList();
  else if (tabKey === 'receipt') renderReceiptScreen();
  else if (tabKey === 'invoices') renderInvoicesList();
}

document.querySelectorAll('nav.bottom-nav button').forEach((btn) => {
  btn.addEventListener('click', () => openTab(btn.dataset.tab));
});
document.querySelectorAll('[data-goto]').forEach((btn) => {
  btn.addEventListener('click', () => openTab(btn.dataset.goto));
});

async function bootApp() {
  try {
    companyCache = await Api.get('/settings/company');
    document.getElementById('hdrCompanyName').textContent = companyCache?.name || '';
  } catch (err) { /* non-fatal */ }
  try {
    cachedItems = await Api.get('/items');
  } catch (err) { /* will retry when sell tab opens */ }
  try {
    myCustomers = await Api.get('/customers');
  } catch (err) { /* will retry when needed */ }
  openTab('home');
}

// ---------------- HOME ----------------
async function renderHome() {
  try {
    const s = await Api.get('/me/summary');
    document.getElementById('homeStockValue').textContent = money(s.stockValue);
    document.getElementById('homeCash').textContent = money(s.cashOnHand);
    document.getElementById('homeTodaySales').textContent = s.todayInvoiceCount;
    document.getElementById('homeTodayTotal').textContent = money(s.todayTotal);
  } catch (err) { /* keep last known values */ }
}

// ---------------- STOCK ----------------
async function renderStock() {
  const wrap = document.getElementById('stockList');
  wrap.innerHTML = '<div class="empty-note">جارٍ التحميل...</div>';
  try {
    const rows = await Api.get(`/warehouses/${currentUser.warehouseEntityId}/stock`);
    if (!rows.length) { wrap.innerHTML = '<div class="empty-note">لا يوجد مخزون في سيارتك حالياً</div>'; return; }
    wrap.innerHTML = rows.map((r) => `
      <div class="list-row">
        <div><div class="name">${escapeHtml(r.name)}</div><div class="sub">${escapeHtml(r.sku || '')}</div></div>
        <div class="val">${Number(r.qty)} ${escapeHtml(r.unit)}</div>
      </div>
    `).join('');
  } catch (err) {
    wrap.innerHTML = `<div class="empty-note">${escapeHtml(err.message)}</div>`;
  }
}

// ---------------- SELL ----------------
async function renderSell() {
  sellCart = [];
  sellCustomer = null;
  sellPayMethod = 'cash';
  document.getElementById('sellCustSelected').textContent = '';
  document.getElementById('sellCustResults').innerHTML = '';
  document.getElementById('sellCustSearch').value = '';
  document.getElementById('sellCustNewForm').style.display = 'none';
  document.getElementById('sellFullTax').checked = false;
  document.getElementById('payCashBtn').classList.add('active');
  document.getElementById('payCreditBtn').classList.remove('active');
  document.getElementById('sellMsg').style.display = 'none';
  renderCart();
  if (!cachedItems.length) { try { cachedItems = await Api.get('/items'); } catch (err) { /* ignore */ } }
  try { myCustomers = await Api.get('/customers'); } catch (err) { /* ignore */ }
  renderItemGrid();
}

function renderItemGrid() {
  const grid = document.getElementById('sellItemsGrid');
  if (!cachedItems.length) { grid.innerHTML = '<div class="empty-note">لا توجد أصناف</div>'; return; }
  grid.innerHTML = cachedItems.map((it) => `
    <div class="item-pick-card" data-item-id="${it.id}">
      <div class="pn">${escapeHtml(it.name)}</div>
      <div class="pp">${money(it.distributor_price != null ? it.distributor_price : it.price)}</div>
      <div class="pq">${escapeHtml(it.unit)}</div>
    </div>
  `).join('');
  grid.querySelectorAll('.item-pick-card').forEach((card) => {
    card.addEventListener('click', () => addToCart(card.dataset.itemId));
  });
}

function addToCart(itemId) {
  const item = cachedItems.find((i) => i.id === itemId);
  if (!item) return;
  const unitPrice = item.distributor_price != null ? Number(item.distributor_price) : Number(item.price);
  const existing = sellCart.find((l) => l.itemId === itemId);
  if (existing) existing.qty += 1;
  else sellCart.push({ itemId, name: item.name, unit: item.unit, taxable: item.taxable, unitPrice, qty: 1 });
  renderCart();
}

function renderCart() {
  const wrap = document.getElementById('sellCartList');
  if (!sellCart.length) {
    wrap.innerHTML = '<div class="empty-note">السلة فارغة</div>';
  } else {
    wrap.innerHTML = sellCart.map((l, idx) => `
      <div class="cart-row">
        <div class="ci"><div class="cn">${escapeHtml(l.name)}</div><div class="cp">${money(l.unitPrice)} / ${escapeHtml(l.unit)}</div></div>
        <div class="qty-ctrl">
          <button data-dec="${idx}">－</button><b>${l.qty}</b><button data-inc="${idx}">＋</button>
        </div>
      </div>
    `).join('');
    wrap.querySelectorAll('[data-inc]').forEach((b) => b.addEventListener('click', () => { sellCart[+b.dataset.inc].qty += 1; renderCart(); }));
    wrap.querySelectorAll('[data-dec]').forEach((b) => b.addEventListener('click', () => {
      const i = +b.dataset.dec;
      sellCart[i].qty -= 1;
      if (sellCart[i].qty <= 0) sellCart.splice(i, 1);
      renderCart();
    }));
  }
  let subtotal = 0, vat = 0;
  for (const l of sellCart) {
    const lineTotal = l.unitPrice * l.qty;
    if (l.taxable) { const lineVat = lineTotal - (lineTotal / 1.15); subtotal += lineTotal - lineVat; vat += lineVat; }
    else subtotal += lineTotal;
  }
  document.getElementById('sellSub').textContent = money(subtotal);
  document.getElementById('sellVat').textContent = money(vat);
  document.getElementById('sellTotal').textContent = money(subtotal + vat);
}

document.getElementById('sellCustSearch').addEventListener('input', (e) => {
  const q = e.target.value.trim().toLowerCase();
  const results = document.getElementById('sellCustResults');
  if (!q) { results.innerHTML = ''; return; }
  const matches = myCustomers.filter((c) =>
    c.name.toLowerCase().includes(q) || (c.extra?.phone || '').includes(q)
  ).slice(0, 8);
  results.innerHTML = matches.map((c) => `
    <div class="list-row" data-pick-cust="${c.id}" style="cursor:pointer;">
      <div><div class="name">${escapeHtml(c.name)}</div><div class="sub">${escapeHtml(c.extra?.phone || '')}</div></div>
      <div class="val">${money(c.balanceDue)}</div>
    </div>
  `).join('') || '<div class="empty-note">لا نتائج</div>';
  results.querySelectorAll('[data-pick-cust]').forEach((row) => {
    row.addEventListener('click', () => pickSellCustomer(row.dataset.pickCust));
  });
});

function pickSellCustomer(id) {
  const c = myCustomers.find((x) => x.id === id);
  if (!c) return;
  sellCustomer = c;
  document.getElementById('sellCustSelected').textContent = `العميل المختار: ${c.name}`;
  document.getElementById('sellCustResults').innerHTML = '';
  document.getElementById('sellCustSearch').value = '';
}

document.getElementById('sellCustNewBtn').addEventListener('click', () => {
  const form = document.getElementById('sellCustNewForm');
  form.style.display = form.style.display === 'none' ? 'block' : 'none';
});

document.getElementById('newCustSaveBtn').addEventListener('click', async () => {
  const name = document.getElementById('newCustName').value.trim();
  const msg = document.getElementById('sellMsg');
  msg.style.display = 'none';
  if (!name) { msg.textContent = 'اسم العميل مطلوب'; msg.style.display = 'block'; return; }
  const phone = document.getElementById('newCustPhone').value.trim();
  const city = document.getElementById('newCustCity').value.trim();
  const district = document.getElementById('newCustDistrict').value.trim();
  const street = document.getElementById('newCustStreet').value.trim();
  const vatNumber = document.getElementById('newCustVat').value.trim();
  const creditLimit = document.getElementById('newCustLimit').value;
  try {
    const created = await Api.post('/customers', {
      name, phone: phone || null,
      address: (city || district || street) ? { city, district, street } : null,
      vatNumber: vatNumber || null,
      creditLimit: Number(creditLimit) || 0,
    });
    myCustomers.push(created);
    pickSellCustomer(created.id);
    document.getElementById('sellCustNewForm').style.display = 'none';
    ['newCustName', 'newCustPhone', 'newCustCity', 'newCustDistrict', 'newCustStreet', 'newCustVat'].forEach((id) => { document.getElementById(id).value = ''; });
    document.getElementById('newCustLimit').value = '0';
  } catch (err) {
    msg.textContent = err.message; msg.style.display = 'block';
  }
});

document.getElementById('payCashBtn').addEventListener('click', () => {
  sellPayMethod = 'cash';
  document.getElementById('payCashBtn').classList.add('active');
  document.getElementById('payCreditBtn').classList.remove('active');
});
document.getElementById('payCreditBtn').addEventListener('click', () => {
  sellPayMethod = 'credit';
  document.getElementById('payCreditBtn').classList.add('active');
  document.getElementById('payCashBtn').classList.remove('active');
});

document.getElementById('sellSubmitBtn').addEventListener('click', async () => {
  const msg = document.getElementById('sellMsg');
  msg.style.display = 'none';
  if (!sellCustomer) { msg.textContent = 'اختر عميلاً أولاً'; msg.style.display = 'block'; return; }
  if (!sellCart.length) { msg.textContent = 'السلة فارغة'; msg.style.display = 'block'; return; }
  const payload = {
    customerId: sellCustomer.id,
    payMethod: sellPayMethod,
    isFullTaxInvoice: document.getElementById('sellFullTax').checked,
    items: sellCart.map((l) => ({ itemId: l.itemId, qty: l.qty, unitPrice: l.unitPrice })),
  };
  try {
    const invoice = await Api.post('/sales', payload);
    try { myCustomers = await Api.get('/customers'); } catch (err) { /* ignore */ }
    showInvoiceModal(invoice);
    renderSell();
    openTab('sell');
  } catch (err) {
    msg.textContent = err.message; msg.style.display = 'block';
  }
});

function showInvoiceModal(inv) {
  const content = document.getElementById('invoiceModalContent');
  content.innerHTML = `
    <div class="r-row"><span>رقم الفاتورة</span><span>${escapeHtml(inv.number)}</span></div>
    <div class="r-row"><span>التاريخ</span><span>${fmtDateTime(inv.issued_at)}</span></div>
    <div class="r-row"><span>طريقة الدفع</span><span>${inv.pay_method === 'cash' ? 'نقدي' : 'آجل'}</span></div>
    <div class="r-line"></div>
    <div class="r-row"><span>قبل الضريبة</span><span>${money(inv.subtotal)}</span></div>
    <div class="r-row"><span>ضريبة 15%</span><span>${money(inv.vat)}</span></div>
    <div class="r-row" style="font-weight:800;"><span>الإجمالي</span><span>${money(inv.total)}</span></div>
    <div class="r-line"></div>
    <div id="invoiceQr"></div>
  `;
  document.getElementById('invoiceModalOverlay').classList.add('open');
  if (inv.qr_base64 && window.QRCode) {
    new QRCode(document.getElementById('invoiceQr'), { text: inv.qr_base64, width: 160, height: 160, correctLevel: QRCode.CorrectLevel.M });
  }
}
document.getElementById('invoiceModalCloseBtn').addEventListener('click', () => {
  document.getElementById('invoiceModalOverlay').classList.remove('open');
});

// ---------------- CUSTOMERS ----------------
async function renderCustomersList() {
  const wrap = document.getElementById('customersList');
  wrap.innerHTML = '<div class="empty-note">جارٍ التحميل...</div>';
  try {
    myCustomers = await Api.get('/customers');
    if (!myCustomers.length) { wrap.innerHTML = '<div class="empty-note">لا يوجد عملاء بعد</div>'; return; }
    wrap.innerHTML = myCustomers.map((c) => `
      <div class="list-row">
        <div><div class="name">${escapeHtml(c.name)}</div><div class="sub">${escapeHtml(c.extra?.phone || '')} · حد ائتماني ${money(c.credit_limit)}</div></div>
        <div class="val">${money(c.balanceDue)}</div>
      </div>
    `).join('');
  } catch (err) {
    wrap.innerHTML = `<div class="empty-note">${escapeHtml(err.message)}</div>`;
  }
}

// ---------------- RECEIPT ----------------
async function renderReceiptScreen() {
  receiptMethod = 'cash';
  document.getElementById('rMethodCashBtn').classList.add('active');
  document.getElementById('rMethodTransferBtn').classList.remove('active');
  document.getElementById('receiptAmount').value = '';
  document.getElementById('receiptInvoicesWrap').innerHTML = '';
  document.getElementById('receiptMsg').style.display = 'none';
  try { myCustomers = await Api.get('/customers'); } catch (err) { /* ignore */ }
  const sel = document.getElementById('receiptCustSelect');
  sel.innerHTML = '<option value="">— اختر العميل —</option>' +
    myCustomers.map((c) => `<option value="${c.id}">${escapeHtml(c.name)} (${money(c.balanceDue)})</option>`).join('');
  sel.onchange = () => loadReceiptCustomerInvoices(sel.value);
}

async function loadReceiptCustomerInvoices(customerId) {
  const wrap = document.getElementById('receiptInvoicesWrap');
  wrap.innerHTML = '';
  receiptCustomerInvoices = [];
  if (!customerId) return;
  try {
    const all = await Api.get('/sales');
    const open = all.filter((i) => i.customer_id === customerId && i.pay_method === 'credit');
    receiptCustomerInvoices = open;
    if (!open.length) return;
    wrap.innerHTML = '<div class="field"><label>تخصيص السند على فواتير (اختياري)</label></div>' + open.map((i) => `
      <div class="list-row">
        <div><div class="name">${escapeHtml(i.number)}</div><div class="sub">${fmtDateTime(i.issued_at)}</div></div>
        <input type="number" step="0.01" min="0" data-apply-inv="${i.id}" style="width:110px; padding:8px; border:1px solid var(--line); border-radius:8px;" placeholder="${Number(i.total).toFixed(2)}">
      </div>
    `).join('');
  } catch (err) { /* non-fatal: receipt can still be recorded without per-invoice application */ }
}

document.getElementById('rMethodCashBtn').addEventListener('click', () => {
  receiptMethod = 'cash';
  document.getElementById('rMethodCashBtn').classList.add('active');
  document.getElementById('rMethodTransferBtn').classList.remove('active');
});
document.getElementById('rMethodTransferBtn').addEventListener('click', () => {
  receiptMethod = 'transfer';
  document.getElementById('rMethodTransferBtn').classList.add('active');
  document.getElementById('rMethodCashBtn').classList.remove('active');
});

document.getElementById('receiptSubmitBtn').addEventListener('click', async () => {
  const msg = document.getElementById('receiptMsg');
  msg.style.display = 'none';
  const customerId = document.getElementById('receiptCustSelect').value;
  const amount = Number(document.getElementById('receiptAmount').value);
  if (!customerId) { msg.textContent = 'اختر العميل'; msg.style.display = 'block'; return; }
  if (!(amount > 0)) { msg.textContent = 'أدخل قيمة صحيحة'; msg.style.display = 'block'; return; }
  const applications = [];
  document.querySelectorAll('[data-apply-inv]').forEach((inp) => {
    const v = Number(inp.value);
    if (v > 0) applications.push({ invoiceId: inp.dataset.applyInv, amount: v });
  });
  try {
    await Api.post('/receipts', { customerId, amount, method: receiptMethod, applications });
    msg.className = 'msg ok'; msg.textContent = 'تم تسجيل السند بنجاح'; msg.style.display = 'block';
    renderReceiptScreen();
  } catch (err) {
    msg.className = 'msg err'; msg.textContent = err.message; msg.style.display = 'block';
  }
});

// ---------------- INVOICES ----------------
async function renderInvoicesList() {
  const wrap = document.getElementById('invoicesList');
  wrap.innerHTML = '<div class="empty-note">جارٍ التحميل...</div>';
  try {
    const rows = await Api.get('/sales');
    if (!rows.length) { wrap.innerHTML = '<div class="empty-note">لا توجد فواتير بعد</div>'; return; }
    wrap.innerHTML = rows.map((i) => `
      <div class="list-row">
        <div>
          <div class="name">${escapeHtml(i.number)} <span class="badge badge-${i.pay_method}">${i.pay_method === 'cash' ? 'نقدي' : 'آجل'}</span></div>
          <div class="sub">${escapeHtml(i.customer_name)} · ${fmtDateTime(i.issued_at)}</div>
        </div>
        <div class="val">${money(i.total)}</div>
      </div>
    `).join('');
  } catch (err) {
    wrap.innerHTML = `<div class="empty-note">${escapeHtml(err.message)}</div>`;
  }
}

tryResumeSession();

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => { navigator.serviceWorker.register('/service-worker.js').catch(() => {}); });
}
