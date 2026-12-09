let posCart = [];
let posInited = false;
let posBomOutputItemIds = new Set();

async function initPosSell() {
  const [, , , boms] = await Promise.all([loadWarehouses(), loadItems(), loadChannelsCache(), Api.get('/inventory/boms')]);
  posBomOutputItemIds = new Set(boms.map((b) => b.output_item_id));
  await populateCashierSelect();
  populatePosWarehouseSelect();
  populatePosPayMethod();
  renderPosCategories();
  renderPosItemsGrid();
  renderPosCart();
}

async function populateCashierSelect() {
  const sel = document.getElementById('posCashierSelect');
  const cur = sel.value;
  const cashiers = await Api.get('/pos/cashiers');
  sel.innerHTML = cashiers.map((c) => `<option value="${c.id}" ${c.id === cur ? 'selected' : ''}>${escapeHtml(c.name)}</option>`).join('') + '<option value="__new__">+ إضافة كاشير جديد…</option>';
}
document.getElementById('posCashierSelect').addEventListener('change', async (e) => {
  if (e.target.value === '__new__') {
    const name = prompt('اسم الكاشير الجديد:');
    if (name && name.trim()) {
      const cashier = await Api.post('/pos/cashiers', { name: name.trim() });
      await populateCashierSelect();
      document.getElementById('posCashierSelect').value = cashier.id;
    } else {
      populateCashierSelect();
    }
  }
});
function populatePosWarehouseSelect() {
  const sel = document.getElementById('posWarehouseSelect');
  const cur = sel.value;
  sel.innerHTML = warehouseOptionsHtml(cur);
}
function populatePosPayMethod() {
  const sel = document.getElementById('posPayMethod');
  const cur = sel.value;
  let html = '<option value="نقدي">نقدي</option><option value="شبكة">شبكة</option><option value="تحويل">تحويل</option>';
  html += '<option value="credit_customer">آجل — عميل</option>';
  if (cachedChannels.length > 0) {
    html += '<optgroup label="آجل — قنوات خارجية">' + cachedChannels.map((c) => `<option value="channel:${c.id}">${escapeHtml(c.name)} (${escapeHtml(c.extra?.type || '')})</option>`).join('') + '</optgroup>';
  }
  sel.innerHTML = html;
  if (cur) sel.value = cur;
}

let posActiveCat = 'الكل';
function renderPosCategories() {
  const sellable = cachedItems.filter((i) => i.is_sellable);
  const cats = ['الكل', ...new Set(sellable.map((i) => i.category || 'عام'))];
  const wrap = document.getElementById('posCatTabs');
  wrap.innerHTML = '';
  if (!cats.includes(posActiveCat)) posActiveCat = 'الكل';
  cats.forEach((c) => {
    const b = document.createElement('button');
    b.className = 'subtab-btn' + (c === posActiveCat ? ' active' : '');
    b.textContent = c;
    b.onclick = () => { posActiveCat = c; renderPosCategories(); renderPosItemsGrid(); };
    wrap.appendChild(b);
  });
}
function renderPosItemsGrid() {
  const grid = document.getElementById('posItemsGrid');
  grid.innerHTML = '';
  const list = cachedItems.filter((i) => i.is_sellable && (posActiveCat === 'الكل' || (i.category || 'عام') === posActiveCat));
  if (list.length === 0) { grid.innerHTML = '<div class="empty-note" style="grid-column:1/-1;">لا توجد أصناف قابلة للبيع في هذا التصنيف</div>'; return; }
  list.forEach((item) => {
    const isBomItem = posBomOutputItemIds.has(item.id);
    const card = document.createElement('div');
    card.className = 'pos-item-card';
    const availLine = isBomItem ? '<div class="pc">وصفة تصنيع</div>' : (item.is_stock_tracked ? `<div class="pc">متوفر ${item.totalQty}</div>` : '<div class="pc">خدمي</div>');
    card.innerHTML = `<div class="pn">${escapeHtml(item.name)}</div>${availLine}<div class="pp">${money(item.price)}</div>`;
    card.onclick = () => {
      if (!isBomItem && item.is_stock_tracked && item.totalQty <= 0) { alert('الكمية غير متوفرة بالمخزون'); return; }
      addToPosCart(item);
    };
    grid.appendChild(card);
  });
}
function addToPosCart(item) {
  const isBomItem = posBomOutputItemIds.has(item.id);
  const line = posCart.find((c) => c.id === item.id);
  const inCartQty = line ? line.qty : 0;
  if (!isBomItem && item.is_stock_tracked && inCartQty + 1 > item.totalQty) { alert('الكمية المتاحة في المخزون غير كافية'); return; }
  if (line) line.qty += 1; else posCart.push({ id: item.id, name: item.name, price: Number(item.price), taxable: item.taxable, qty: 1, tracked: item.is_stock_tracked && !isBomItem, isBom: isBomItem, avail: item.totalQty });
  renderPosCart();
}
function changePosCartQty(id, delta) {
  const line = posCart.find((c) => c.id === id);
  if (!line) return;
  if (delta > 0 && line.tracked && line.qty + 1 > line.avail) { alert('الكمية المتاحة بالمخزون غير كافية'); return; }
  line.qty += delta;
  if (line.qty <= 0) posCart = posCart.filter((c) => c.id !== id);
  renderPosCart();
}
document.getElementById('posClearCartBtn').onclick = () => { posCart = []; renderPosCart(); };
function renderPosCart() {
  const list = document.getElementById('posCartList');
  if (posCart.length === 0) { list.innerHTML = '<div class="empty-note">أضف أصنافاً من القائمة</div>'; }
  else {
    list.innerHTML = '';
    posCart.forEach((c) => {
      const row = document.createElement('div');
      row.className = 'cart-row';
      row.innerHTML = `<div style="flex:1;"><div class="cn">${escapeHtml(c.name)}</div><div class="mono" style="font-size:11px; color:var(--muted);">${money(c.price)}</div></div>
        <div class="qty-ctrl"><button data-d="1">+</button><b>${c.qty}</b><button data-d="-1">−</button></div>`;
      row.querySelectorAll('button').forEach((b) => b.onclick = () => changePosCartQty(c.id, parseInt(b.dataset.d)));
      list.appendChild(row);
    });
  }
  let sub = 0, vat = 0;
  posCart.forEach((c) => {
    const lineTotal = c.price * c.qty;
    if (c.taxable) { const lineVat = lineTotal - (lineTotal / 1.15); sub += lineTotal - lineVat; vat += lineVat; }
    else sub += lineTotal;
  });
  document.getElementById('posSub').textContent = sub.toFixed(2);
  document.getElementById('posVat').textContent = vat.toFixed(2);
  document.getElementById('posTotal').textContent = (sub + vat).toFixed(2);
  document.getElementById('posCheckoutBtn').disabled = posCart.length === 0;

  const requiresWarehouse = posCart.some((c) => c.tracked || c.isBom);
  document.getElementById('posWarehouseField').style.display = requiresWarehouse ? 'block' : 'none';
}

document.getElementById('posCheckoutBtn').onclick = async () => {
  const cashierId = document.getElementById('posCashierSelect').value;
  const warehouseId = document.getElementById('posWarehouseSelect').value;
  const requiresWarehouse = posCart.some((c) => c.tracked || c.isBom);
  if (!cashierId || cashierId === '__new__') { alert('يرجى اختيار الكاشير أولاً'); return; }
  if (requiresWarehouse && !warehouseId) { alert('يرجى اختيار المستودع أولاً — السلة تحتوي أصنافاً سلعية'); return; }
  const payMethodRaw = document.getElementById('posPayMethod').value;
  const payMethodLabel = document.querySelector('#posPayMethod option:checked').textContent;
  const payMethod = payMethodRaw.startsWith('channel:') ? 'channel' : payMethodRaw;
  const payEntityId = payMethodRaw.startsWith('channel:') ? payMethodRaw.replace('channel:', '') : null;
  if (payMethod === 'credit_customer' && !posSelectedCustomer) { alert('يرجى اختيار العميل للبيع الآجل'); return; }
  const redeemInput = document.getElementById('posLoyaltyRedeem');
  const fullTaxCheckbox = document.getElementById('posFullTaxInvoice');
  const body = {
    cashierId, warehouseId, payMethod, payEntityId, payMethodLabel,
    orderType: document.getElementById('posOrderType').value,
    orderSource: document.getElementById('posOrderSource').value,
    items: posCart.map((c) => ({ itemId: c.id, qty: c.qty })),
    customerId: posSelectedCustomer?.id || null,
    loyaltyPointsToRedeem: redeemInput ? parseInt(redeemInput.value, 10) || 0 : 0,
    customerName: document.getElementById('posOrderCustomerName').value.trim(),
    customerPhone: document.getElementById('posOrderCustomerPhone').value.trim(),
    customerArea: document.getElementById('posOrderCustomerArea').value.trim(),
    orderNote: document.getElementById('posOrderNote').value.trim(),
    isFullTaxInvoice: fullTaxCheckbox ? fullTaxCheckbox.checked : false,
  };
  try {
    // Pre-open the two print windows synchronously, still inside this click handler,
    // before the async checkout request — otherwise browsers treat window.open() calls
    // made after an await as unsolicited popups and block them.
    const receiptWin = window.open('', '_blank', 'width=380,height=640');
    const kitchenWin = window.open('', '_blank', 'width=380,height=640');
    let invoice;
    try {
      invoice = await Api.post('/pos/checkout', body);
    } catch (err) {
      if (receiptWin) receiptWin.close();
      if (kitchenWin) kitchenWin.close();
      throw err;
    }
    posCart = [];
    renderPosCart();
    await loadItems();
    renderPosItemsGrid();
    posSelectedCustomer = null;
    document.getElementById('posCustomerSelected').style.display = 'none';
    document.getElementById('posCustomerSelected').innerHTML = '';
    document.getElementById('posOrderCustomerName').value = '';
    document.getElementById('posOrderCustomerPhone').value = '';
    document.getElementById('posOrderCustomerArea').value = '';
    document.getElementById('posOrderNote').value = '';
    invoice.cashier_name = document.querySelector('#posCashierSelect option:checked').textContent;
    showPosReceipt(invoice);
    printInvoiceAuto(invoice, receiptWin, kitchenWin);
  } catch (err) { alert(err.message); }
};

function formatAddress(addr) {
  if (!addr) return '';
  return [addr.street, addr.district, addr.city, addr.postalCode].filter(Boolean).join('، ');
}

/** Renders a QR into a detached (never-attached-to-DOM) div and returns its data URL,
 * so print windows can embed it as a plain <img> without needing the qrcodejs library
 * loaded in that window at all. */
function qrCodeDataUrl(text) {
  if (!text || !window.QRCode) return null;
  const tmp = document.createElement('div');
  new QRCode(tmp, { text, width: 130, height: 130, correctLevel: QRCode.CorrectLevel.M });
  const canvas = tmp.querySelector('canvas');
  if (canvas) return canvas.toDataURL('image/png');
  return tmp.querySelector('img')?.src || null;
}

/** Wraps print-ready inner HTML in a standalone document that auto-prints itself on load and
 * closes itself once the print dialog is dismissed — a temporary stand-in for silent printing
 * until this becomes a desktop app. pageSize 'a4' is used by documents reservations.js prints
 * on a regular printer (reservation vouchers, A4 copies of invoices/receipts); everything else
 * (the default) keeps the original 80mm thermal-receipt layout unchanged. */
function buildPrintDocument(bodyHtml, pageSize) {
  const isA4 = pageSize === 'a4';
  return `<!doctype html>
<html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>طباعة</title>
<style>
  @page { ${isA4 ? 'size: A4; margin: 15mm;' : 'size: 80mm auto; margin: 2mm;'} }
  * { box-sizing: border-box; }
  body { width: ${isA4 ? '100%; max-width: 180mm' : '76mm'}; margin: 0 auto; font-family: Tahoma, Arial, sans-serif; font-size: ${isA4 ? '14px' : '12px'}; color: #111; direction: rtl; }
  h3 { text-align:center; margin:6px 0 2px 0; font-size:${isA4 ? '20px' : '15px'}; }
  .r-sub { text-align:center; color:#555; font-size:${isA4 ? '13px' : '10.5px'}; margin-bottom:6px; }
  .r-line { border-top:1px dashed #777; margin:6px 0; }
  .r-row { display:flex; justify-content:space-between; gap:8px; margin-bottom:3px; }
  .r-footer { text-align:center; font-size:10.5px; color:#555; margin-top:8px; }
  img.receipt-logo { display:block; max-width:50mm; max-height:20mm; margin:0 auto 4px auto; }
  #posQrcode, #posQrcode img { display:block; margin:8px auto; }
</style></head>
<body>${bodyHtml}
<script>
  window.onload = function () { setTimeout(function () { window.focus(); window.print(); }, 150); };
  window.onafterprint = function () { window.close(); };
<\/script>
</body></html>`;
}

function openPrintWindow(bodyHtml, pageSize) {
  const w = window.open('', '_blank', pageSize === 'a4' ? 'width=720,height=860' : 'width=380,height=640');
  if (!w) return null;
  w.document.open();
  w.document.write(buildPrintDocument(bodyHtml, pageSize));
  w.document.close();
  return w;
}

function buildReceiptHtml(inv, qrImgSrc) {
  const dateStr = new Date(inv.issued_at).toLocaleString('ar-SA');
  const lineTotal = (it) => (it.price ?? it.unit_price ?? 0) * it.qty;
  // Reservation deposit invoices carry no items (the goods aren't delivered yet) — show a
  // plain description line instead of an empty items section.
  const itemsHtml = inv.invoice_kind === 'reservation_deposit'
    ? `<div class="r-row"><span>دفعة مقدمة - حجز ${escapeHtml(inv.reservation_no || '')}</span><span>${Number(inv.total).toFixed(2)}</span></div>`
    : inv.lines.map((it) => `<div class="r-row"><span>${escapeHtml(it.name)} × ${it.qty}</span><span>${lineTotal(it).toFixed(2)}</span></div>`).join('');
  // Reservation final invoices only carry the *remaining* amount in subtotal/vat/total (so VAT
  // is never double-counted against the deposit invoice(s)) — show the full reservation value
  // and prior deposits for clarity, exactly as the user's spec asks for.
  const reservationBreakdownHtml = inv.invoice_kind === 'reservation_final' ? `
    <div class="r-line"></div>
    <div class="r-row"><span>إجمالي الحجز</span><span>${Number(inv.reservation_full_total).toFixed(2)}</span></div>
    <div class="r-row"><span>دفعات مقدمة سابقة</span><span>-${Number(inv.reservation_deposits_total).toFixed(2)}</span></div>` : '';
  const customerHtml = (inv.customer_name || inv.customer_phone || inv.customer_area) ? `
    <div class="r-row"><span>العميل</span><span>${escapeHtml(inv.customer_name || '')}</span></div>
    ${inv.customer_phone ? `<div class="r-row"><span>الجوال</span><span>${escapeHtml(inv.customer_phone)}</span></div>` : ''}
    ${inv.customer_area ? `<div class="r-row"><span>المنطقة</span><span>${escapeHtml(inv.customer_area)}</span></div>` : ''}
    <div class="r-line"></div>` : '';
  const buyerTaxHtml = inv.is_full_tax_invoice ? `
    <div class="r-row" style="font-weight:700;"><span>بيانات المشتري (فاتورة ضريبية متكاملة)</span></div>
    <div class="r-row"><span>الاسم</span><span>${escapeHtml(inv.customer_trade_name || inv.customer_entity_name || '')}</span></div>
    <div class="r-row"><span>الرقم الضريبي</span><span>${escapeHtml(inv.customer_vat_number || '')}</span></div>
    <div class="r-row"><span>العنوان الوطني</span><span>${escapeHtml(formatAddress(inv.customer_address))}</span></div>
    <div class="r-line"></div>` : '';
  const noteHtml = inv.order_note ? `<div class="r-line"></div><div class="r-row" style="font-weight:700;"><span>ملاحظة</span></div><div style="font-size:12px; padding:4px 0;">${escapeHtml(inv.order_note)}</div>` : '';
  const invoiceTitle = inv.is_full_tax_invoice ? 'فاتورة ضريبية' : 'فاتورة ضريبية مبسطة';
  const logoHtml = companyCache?.logo ? `<img class="receipt-logo" src="${companyCache.logo}">` : '';
  const qrHtml = qrImgSrc ? `<div style="text-align:center;"><img src="${qrImgSrc}" style="width:120px;height:120px;"></div>` : '<div id="posQrcode"></div>';
  return `
    ${logoHtml}
    <h3>${escapeHtml(companyCache?.name || 'منشأتي')}</h3>
    <div class="r-sub">${escapeHtml(companyCache?.address || '')}</div>
    <div class="r-sub">الرقم الضريبي: ${escapeHtml(companyCache?.vat_number || '-')}</div>
    <div class="r-line"></div>
    <div class="r-row"><span>${invoiceTitle}</span><span>#${inv.number}</span></div>
    <div class="r-row"><span>التاريخ</span><span>${dateStr}</span></div>
    <div class="r-row"><span>الكاشير</span><span>${escapeHtml(inv.cashier_name || '')}</span></div>
    <div class="r-row"><span>الدفع</span><span>${escapeHtml(inv.pay_method_label)}</span></div>
    <div class="r-line"></div>
    ${customerHtml}
    ${buyerTaxHtml}
    ${itemsHtml}
    ${reservationBreakdownHtml}
    <div class="r-line"></div>
    <div class="r-row"><span>قبل الضريبة</span><span>${Number(inv.subtotal).toFixed(2)}</span></div>
    <div class="r-row"><span>ضريبة 15%</span><span>${Number(inv.vat).toFixed(2)}</span></div>
    <div class="r-row" style="font-weight:700; font-size:13px; border-top:1px dashed #999; padding-top:6px;"><span>${inv.invoice_kind === 'reservation_final' ? 'المتبقي للدفع الآن' : 'الإجمالي'}</span><span>${Number(inv.total).toFixed(2)} ر.س</span></div>
    ${noteHtml}
    ${qrHtml}
    <div class="r-footer">شكراً لزيارتكم</div>`;
}

function showPosReceipt(inv, cashierName) {
  if (cashierName && !inv.cashier_name) inv.cashier_name = cashierName;
  const el = document.getElementById('posReceiptContent');
  el.innerHTML = buildReceiptHtml(inv);
  document.getElementById('posQrcode').innerHTML = '';
  if (inv.qr_base64 && window.QRCode) new QRCode(document.getElementById('posQrcode'), { text: inv.qr_base64, width: 110, height: 110, correctLevel: QRCode.CorrectLevel.M });
  document.getElementById('posKitchenTicketContent').dataset.invoice = JSON.stringify(inv);
  document.getElementById('posReceiptContent').style.display = 'block';
  document.getElementById('posKitchenTicketContent').style.display = 'none';
  document.getElementById('posReceiptOverlay').classList.add('open');
}
document.getElementById('posCloseReceiptBtn').onclick = () => document.getElementById('posReceiptOverlay').classList.remove('open');
document.getElementById('posNewSaleBtn').onclick = () => document.getElementById('posReceiptOverlay').classList.remove('open');

function buildKitchenTicketHtml(inv) {
  const dateStr = new Date(inv.issued_at).toLocaleString('ar-SA');
  const itemsHtml = inv.lines.map((it) => `<div class="r-row" style="font-size:15px; font-weight:600;"><span>${escapeHtml(it.name)}</span><span>× ${it.qty}</span></div>`).join('');
  return `
    <h3>نسخة المطبخ / التغليف</h3>
    <div class="r-row"><span>فاتورة</span><span>#${inv.number}</span></div>
    <div class="r-row"><span>التاريخ</span><span>${dateStr}</span></div>
    <div class="r-row"><span>نوع الطلب</span><span>${escapeHtml(inv.order_type || '')}</span></div>
    <div class="r-row"><span>مصدر الطلب</span><span>${escapeHtml(inv.order_source || '')}</span></div>
    ${(inv.customer_name || inv.customer_phone || inv.customer_area) ? `
      <div class="r-line"></div>
      <div class="r-row"><span>العميل</span><span>${escapeHtml(inv.customer_name || '')}</span></div>
      ${inv.customer_phone ? `<div class="r-row"><span>الجوال</span><span>${escapeHtml(inv.customer_phone)}</span></div>` : ''}
      ${inv.customer_area ? `<div class="r-row"><span>المنطقة</span><span>${escapeHtml(inv.customer_area)}</span></div>` : ''}` : ''}
    <div class="r-line"></div>
    ${itemsHtml}
    <div class="r-line"></div>
    ${inv.order_note ? `<div style="border:2px solid var(--stamp); border-radius:8px; padding:10px; margin-top:8px;">
        <div style="font-weight:700; font-size:13px; margin-bottom:4px;">⚠ ملاحظة</div>
        <div style="font-size:15px; font-weight:700;">${escapeHtml(inv.order_note)}</div>
      </div>` : '<div class="r-sub">لا توجد ملاحظات</div>'}`;
}
document.getElementById('posPrintKitchenBtn').onclick = () => {
  const raw = document.getElementById('posKitchenTicketContent').dataset.invoice;
  if (!raw) return;
  openPrintWindow(buildKitchenTicketHtml(JSON.parse(raw)));
};
document.getElementById('posPrintBtn').onclick = () => {
  const raw = document.getElementById('posKitchenTicketContent').dataset.invoice;
  if (!raw) { window.print(); return; }
  const inv = JSON.parse(raw);
  openPrintWindow(buildReceiptHtml(inv, qrCodeDataUrl(inv.qr_base64)));
};

/** Auto-opens both print windows right after a successful checkout. The windows
 * themselves must be opened synchronously inside the click handler (before the
 * checkout request) so browsers don't treat them as unsolicited popups — see the
 * checkout click handler below. */
function printInvoiceAuto(inv, receiptWin, kitchenWin) {
  if (receiptWin && !receiptWin.closed) {
    receiptWin.document.open();
    receiptWin.document.write(buildPrintDocument(buildReceiptHtml(inv, qrCodeDataUrl(inv.qr_base64))));
    receiptWin.document.close();
  }
  if (kitchenWin && !kitchenWin.closed) {
    kitchenWin.document.open();
    kitchenWin.document.write(buildPrintDocument(buildKitchenTicketHtml(inv)));
    kitchenWin.document.close();
  }
}

async function renderPosInvoices() {
  const body = document.getElementById('posInvBody');
  body.innerHTML = '<tr><td colspan="7" class="empty-note">جارٍ التحميل...</td></tr>';
  const invoices = await Api.get('/pos/invoices');
  body.innerHTML = '';
  const todayBusinessDate = currentBusinessDate(companyCache?.business_day_start_hour ?? 6);
  let todayNet = 0, todayCount = 0;
  invoices.forEach((inv) => {
    const isReturn = inv.doc_type === 'credit_note';
    if (inv.business_date.slice(0, 10) === todayBusinessDate) { todayNet += isReturn ? -Number(inv.total) : Number(inv.total); todayCount++; }
    const tr = document.createElement('tr');
    const badge = isReturn ? `<span class="badge warn">مردود${inv.original_invoice_number ? ' — أصل #' + escapeHtml(inv.original_invoice_number) : ''}</span>` : '';
    tr.innerHTML = `<td class="mono">#${inv.number} ${badge}</td><td>${new Date(inv.issued_at).toLocaleString('ar-SA')}</td><td>${escapeHtml(inv.cashier_name)}</td><td>${escapeHtml(inv.warehouse_name || '—')}</td><td>${escapeHtml(inv.pay_method_label)}</td>
      <td class="mono" style="color:${isReturn ? 'var(--stamp)' : 'inherit'};">${isReturn ? '-' : ''}${money(inv.total)}</td>
      <td><button class="del-entry" data-id="${inv.id}">عرض</button></td>`;
    tr.querySelector('button').onclick = async () => {
      const detail = await Api.get('/pos/invoices/' + inv.id);
      showPosReceipt(detail, inv.cashier_name);
    };
    body.appendChild(tr);
  });
  document.getElementById('posInvSummary').textContent = `اليوم: ${todayCount} مستند • صافي ${todayNet.toFixed(2)} ر.س`;
  if (invoices.length === 0) body.innerHTML = '<tr><td colspan="7" class="empty-note">لا توجد فواتير مسجّلة بعد</td></tr>';
}

// ---------- Sales returns (credit notes) ----------
async function initPosReturns() {
  document.getElementById('retSearchResult').innerHTML = '';
  document.getElementById('retInvoiceNumber').value = '';
  renderPosReturnsHistory();
}
document.getElementById('retSearchBtn').onclick = async () => {
  const number = document.getElementById('retInvoiceNumber').value.trim();
  const out = document.getElementById('retSearchResult');
  if (!number) { alert('أدخل رقم الفاتورة'); return; }
  out.innerHTML = '<div class="empty-note">جارٍ البحث...</div>';
  try {
    const inv = await Api.get('/pos/invoices/by-number/' + encodeURIComponent(number));
    renderReturnForm(inv);
  } catch (err) {
    out.innerHTML = `<div class="msg err" style="display:block;">${escapeHtml(err.message)}</div>`;
  }
};
function renderReturnForm(inv) {
  const out = document.getElementById('retSearchResult');
  const returnableLines = inv.lines.filter((l) => l.remainingQty > 0);
  if (returnableLines.length === 0) {
    out.innerHTML = `<div class="msg" style="display:block;">لا توجد كميات متبقية قابلة للإرجاع في الفاتورة #${escapeHtml(inv.number)}</div>`;
    return;
  }
  const rows = returnableLines.map((l) => `<tr data-item="${l.itemId}" data-max="${l.remainingQty}">
      <td>${escapeHtml(l.name)} (${escapeHtml(l.unit)})</td>
      <td class="mono">${l.soldQty}</td>
      <td class="mono">${l.alreadyReturnedQty}</td>
      <td class="mono">${l.remainingQty}</td>
      <td><input type="number" step="0.0001" min="0" max="${l.remainingQty}" class="return-qty-input" style="width:100px;" value="0"></td>
    </tr>`).join('');
  out.innerHTML = `
    <div class="form-card">
      <div class="panel-header" style="margin-bottom:10px;"><h2 style="font-size:15px;">فاتورة #${escapeHtml(inv.number)} — ${escapeHtml(inv.cashier_name)}</h2></div>
      <table><thead><tr><th>الصنف</th><th>الكمية المباعة</th><th>مُرجَع سابقاً</th><th>المتبقي القابل للإرجاع</th><th>الكمية المرتجَعة الآن</th></tr></thead>
      <tbody>${rows}</tbody></table>
      <button class="btn btn-primary" id="retSubmitBtn" style="width:100%; margin-top:12px;">تنفيذ الإرجاع</button>
      <div id="retMsg" class="msg" style="display:none;"></div>
    </div>`;
  document.getElementById('retSubmitBtn').onclick = async () => {
    const lines = [...out.querySelectorAll('tr[data-item]')].map((tr) => ({
      itemId: tr.dataset.item, qty: parseFloat(tr.querySelector('.return-qty-input').value) || 0,
    })).filter((l) => l.qty > 0);
    const msg = document.getElementById('retMsg');
    if (lines.length === 0) { alert('أدخل كمية إرجاع لصنف واحد على الأقل'); return; }
    try {
      const cn = await Api.post(`/pos/invoices/${inv.id}/return`, { lines });
      msg.className = 'msg ok'; msg.textContent = `✓ تم إصدار إشعار دائن #${cn.number}`; msg.style.display = 'block';
      setTimeout(() => { document.getElementById('retSearchResult').innerHTML = ''; document.getElementById('retInvoiceNumber').value = ''; }, 1500);
      renderPosReturnsHistory();
    } catch (err) {
      msg.className = 'msg err'; msg.textContent = err.message; msg.style.display = 'block';
    }
  };
}
async function renderPosReturnsHistory() {
  const wrap = document.getElementById('retHistoryList');
  wrap.innerHTML = '<div class="empty-note">جارٍ التحميل...</div>';
  const invoices = await Api.get('/pos/invoices');
  const returns = invoices.filter((i) => i.doc_type === 'credit_note');
  if (returns.length === 0) { wrap.innerHTML = '<div class="empty-note">لا توجد مردودات مسجّلة بعد</div>'; return; }
  wrap.innerHTML = '';
  returns.forEach((cn) => {
    const card = document.createElement('div');
    card.className = 'entry-card';
    card.innerHTML = `<div class="entry-head" style="cursor:default;">
      <div class="eh-left"><span class="eh-date">${new Date(cn.issued_at).toLocaleString('ar-SA')}</span>
        <span class="eh-desc">#${escapeHtml(cn.number)} — مرجع فاتورة #${escapeHtml(cn.original_invoice_number || '-')}</span></div>
      <span class="eh-total mono" style="color:var(--stamp);">-${money(cn.total)}</span></div>`;
    wrap.appendChild(card);
  });
}

// ---------- POS reports ----------
document.getElementById('rptFrom').addEventListener('change', renderPosReports);
document.getElementById('rptTo').addEventListener('change', renderPosReports);
document.getElementById('rptGroupBy').addEventListener('change', renderPosReports);
async function renderPosReports() {
  if (!document.getElementById('rptFrom').value) {
    const now = new Date();
    document.getElementById('rptFrom').value = todayISO(new Date(now.getFullYear(), now.getMonth(), 1));
    document.getElementById('rptTo').value = todayISO();
  }
  const from = document.getElementById('rptFrom').value, to = document.getElementById('rptTo').value;
  const out = document.getElementById('rptOutput');
  out.innerHTML = '<div class="empty-note">جارٍ التحميل...</div>';

  if (activePosRpt === 'payment') {
    const r = await Api.get(`/reports/pos-by-payment?from=${from}&to=${to}`);
    if (r.methods.length === 0) { out.innerHTML = '<div class="empty-note">لا توجد بيانات في هذه الفترة</div>'; return; }
    const methodsHtml = r.methods.map((m) => `
      <div class="entry-card">
        <div class="entry-head" style="cursor:default;">
          <div class="eh-left"><span class="eh-desc">${escapeHtml(m.payMethodLabel)}</span><span class="badge">${m.salesCount} بيع${m.returnsCount ? ' / ' + m.returnsCount + ' مردود' : ''}</span></div>
          <span class="eh-total mono">${money(m.netAmount)}</span>
        </div>
        <div style="padding:0 16px 14px 16px;">
          <table style="margin-top:0;"><thead><tr><th>الكاشير</th><th>عدد المبيعات</th><th>عدد المردودات</th><th>الصافي</th></tr></thead>
          <tbody>${m.byCashier.map((c) => `<tr><td>${escapeHtml(c.cashierName)}</td><td class="mono">${c.salesCount}</td><td class="mono">${c.returnsCount}</td><td class="mono">${money(c.netAmount)}</td></tr>`).join('')}</tbody></table>
        </div>
      </div>`).join('');
    out.innerHTML = `${methodsHtml}
      <div class="stat-cards">
        <div class="stat-card"><div class="label">إجمالي عدد المبيعات</div><div class="value mono">${r.grandSalesCount}</div></div>
        <div class="stat-card"><div class="label">إجمالي عدد المردودات</div><div class="value mono">${r.grandReturnsCount}</div></div>
        <div class="stat-card"><div class="label">الإجمالي العام (صافي)</div><div class="value mono">${money(r.grandTotal)}</div></div>
      </div>`;
    renderExportButtons('posRptExportBtns', () => ({
      title: 'تقرير المبيعات حسب طريقة الدفع', subtitle: `من ${from} إلى ${to}`,
      columns: [{ key: 'method', label: 'طريقة الدفع' }, { key: 'cashier', label: 'الكاشير' }, { key: 'salesCount', label: 'عدد المبيعات' }, { key: 'returnsCount', label: 'عدد المردودات' }, { key: 'netAmount', label: 'الصافي' }],
      rows: r.methods.flatMap((m) => m.byCashier.map((c) => ({ method: m.payMethodLabel, cashier: c.cashierName, salesCount: c.salesCount, returnsCount: c.returnsCount, netAmount: c.netAmount.toFixed(2) }))),
    }));
  } else if (activePosRpt === 'items') {
    const groupBy = document.getElementById('rptGroupBy').value;
    const r = await Api.get(`/reports/pos-sales-by-item?from=${from}&to=${to}&groupBy=${groupBy}`);
    if (r.rows.length === 0) { out.innerHTML = '<div class="empty-note">لا توجد بيانات في هذه الفترة</div>'; return; }
    const headLabel = groupBy === 'category' ? 'المجموعة' : 'الصنف';
    const rows = r.rows.map((row) => `<tr><td>${escapeHtml(row.label || 'غير مصنّف')}</td><td class="mono">${row.qty}</td><td class="mono">${money(row.revenue)}</td>${groupBy === 'category' ? `<td class="mono">${row.pct.toFixed(1)}%</td>` : ''}</tr>`).join('');
    out.innerHTML = `
      <table><thead><tr><th>${headLabel}</th><th>الكمية المباعة</th><th>الإيراد</th>${groupBy === 'category' ? '<th>النسبة من الإجمالي</th>' : ''}</tr></thead>
      <tbody>${rows}</tbody>
      <tfoot><tr class="total-row"><td>الإجمالي</td><td class="mono">${r.totalQty}</td><td class="mono">${money(r.totalRevenue)}</td>${groupBy === 'category' ? '<td class="mono">100%</td>' : ''}</tr></tfoot></table>`;
    renderExportButtons('posRptExportBtns', () => ({
      title: groupBy === 'category' ? 'المبيعات حسب المجموعة' : 'المبيعات حسب الصنف', subtitle: `من ${from} إلى ${to}`,
      columns: groupBy === 'category'
        ? [{ key: 'label', label: 'المجموعة' }, { key: 'qty', label: 'الكمية' }, { key: 'revenue', label: 'الإيراد' }, { key: 'pct', label: 'النسبة%' }]
        : [{ key: 'label', label: 'الصنف' }, { key: 'qty', label: 'الكمية' }, { key: 'revenue', label: 'الإيراد' }],
      rows: r.rows.map((row) => ({ label: row.label || 'غير مصنّف', qty: row.qty, revenue: row.revenue.toFixed(2), pct: row.pct?.toFixed(1) })),
    }));
  } else {
    if (!document.getElementById('rptClosingDate').value) {
      document.getElementById('rptClosingDate').value = currentBusinessDate(companyCache?.business_day_start_hour ?? 6);
    }
    const businessDate = document.getElementById('rptClosingDate').value;
    const r = await Api.get(`/reports/pos-daily-closing?businessDate=${businessDate}`);
    const payRows = r.byPaymentMethod.map((m) => `<tr><td>${escapeHtml(m.payMethodLabel)}</td><td class="mono">${m.salesCount}</td><td class="mono">${m.returnsCount}</td><td class="mono">${money(m.netAmount)}</td></tr>`).join('');
    const topRows = r.topItems.map((it, idx) => `<tr><td>${idx + 1}</td><td>${escapeHtml(it.name)}</td><td class="mono">${it.qty}</td><td class="mono">${money(it.revenue)}</td></tr>`).join('') || '<tr><td colspan="4" class="empty-note">لا توجد بيانات</td></tr>';
    out.innerHTML = `
      <div class="printable-report">
        <h3 style="margin:0 0 4px 0;">تقرير إغلاق يوم العمل — ${escapeHtml(r.businessDate)}</h3>
        <div class="stat-cards">
          <div class="stat-card"><div class="label">قبل الضريبة</div><div class="value mono">${money(r.subtotal)}</div></div>
          <div class="stat-card"><div class="label">الضريبة</div><div class="value mono">${money(r.vat)}</div></div>
          <div class="stat-card"><div class="label">إجمالي المبيعات</div><div class="value mono">${money(r.total)}</div></div>
          <div class="stat-card"><div class="label">عدد الفواتير</div><div class="value mono">${r.invoiceCount}</div></div>
        </div>
        <div class="stat-cards">
          <div class="stat-card"><div class="label">عدد المردودات</div><div class="value mono">${r.returnsCount}</div></div>
          <div class="stat-card"><div class="label">قيمة المردودات</div><div class="value mono">${money(r.returnsTotal)}</div></div>
          <div class="stat-card"><div class="label">صافي المبيعات</div><div class="value mono" style="color:var(--green);">${money(r.netTotal)}</div></div>
        </div>
        <h3 style="font-size:14px; margin:16px 0 8px 0;">توزيع المبيعات حسب طريقة الدفع</h3>
        <table><thead><tr><th>الطريقة</th><th>عدد المبيعات</th><th>عدد المردودات</th><th>الصافي</th></tr></thead><tbody>${payRows || '<tr><td colspan="4" class="empty-note">لا توجد بيانات</td></tr>'}</tbody></table>
        <h3 style="font-size:14px; margin:16px 0 8px 0;">أعلى 5 أصناف مبيعاً</h3>
        <table><thead><tr><th>#</th><th>الصنف</th><th>الكمية</th><th>الإيراد</th></tr></thead><tbody>${topRows}</tbody></table>
      </div>`;
    renderExportButtons('posRptExportBtns', () => ({
      title: 'تقرير إغلاق يوم العمل', subtitle: `يوم العمل ${r.businessDate}`,
      columns: [{ key: 'section', label: 'القسم' }, { key: 'item', label: 'البند' }, { key: 'value', label: 'القيمة' }],
      rows: [
        { section: 'الإجماليات', item: 'قبل الضريبة', value: r.subtotal.toFixed(2) },
        { section: 'الإجماليات', item: 'الضريبة', value: r.vat.toFixed(2) },
        { section: 'الإجماليات', item: 'إجمالي المبيعات', value: r.total.toFixed(2) },
        { section: 'الإجماليات', item: 'عدد الفواتير', value: r.invoiceCount },
        { section: 'الإجماليات', item: 'عدد المردودات', value: r.returnsCount },
        { section: 'الإجماليات', item: 'قيمة المردودات', value: r.returnsTotal.toFixed(2) },
        { section: 'الإجماليات', item: 'صافي المبيعات', value: r.netTotal.toFixed(2) },
        ...r.byPaymentMethod.map((m) => ({ section: 'طرق الدفع', item: m.payMethodLabel, value: m.netAmount.toFixed(2) })),
        ...r.topItems.map((it, i) => ({ section: 'أعلى الأصناف', item: `${i + 1}. ${it.name}`, value: `${it.qty} — ${it.revenue.toFixed(2)}` })),
      ],
    }));
  }
}
document.getElementById('rptClosingDate').addEventListener('change', renderPosReports);
document.getElementById('rptPrintBtn').addEventListener('click', () => window.print());

// ---------- Cashier shifts (till reconciliation) ----------
async function initPosShifts() {
  const sel = document.getElementById('shCashierSelect');
  const cur = sel.value;
  const cashiers = await Api.get('/pos/cashiers');
  sel.innerHTML = cashiers.map((c) => `<option value="${c.id}" ${c.id === cur ? 'selected' : ''}>${escapeHtml(c.name)}</option>`).join('');
  if (!sel.value && cashiers[0]) sel.value = cashiers[0].id;
  await refreshShiftsView();
}
document.getElementById('shCashierSelect').addEventListener('change', refreshShiftsView);
async function refreshShiftsView() {
  const cashierId = document.getElementById('shCashierSelect').value;
  if (!cashierId) { document.getElementById('shCurrentShift').innerHTML = '<div class="empty-note">أضف كاشيراً أولاً من نقطة البيع</div>'; document.getElementById('shHistoryList').innerHTML = ''; return; }
  await Promise.all([renderCurrentShift(cashierId), renderShiftsHistory(cashierId)]);
}

async function renderCurrentShift(cashierId) {
  const wrap = document.getElementById('shCurrentShift');
  wrap.innerHTML = '<div class="empty-note">جارٍ التحميل...</div>';
  const shift = await Api.get('/pos/shifts/open/' + cashierId);
  if (!shift) {
    wrap.innerHTML = `
      <div class="form-card">
        <div class="field"><label>الرصيد الافتتاحي (العهدة النقدية)</label><input id="shOpeningFloat" type="number" step="0.01" placeholder="0.00"></div>
        <div class="field"><label>ملاحظة</label><input id="shOpenNote" placeholder="اختياري"></div>
        <button class="btn btn-blue" id="shOpenBtn" style="width:100%;">فتح شفت جديد</button>
        <div id="shOpenMsg" class="msg" style="display:none;"></div>
      </div>`;
    document.getElementById('shOpenBtn').onclick = async () => {
      const openingFloat = parseFloat(document.getElementById('shOpeningFloat').value) || 0;
      const note = document.getElementById('shOpenNote').value.trim();
      const msg = document.getElementById('shOpenMsg');
      try {
        await Api.post('/pos/shifts/open', { cashierId, openingFloat, note });
        refreshShiftsView();
      } catch (err) { msg.className = 'msg err'; msg.textContent = err.message; msg.style.display = 'block'; }
    };
    return;
  }
  const denominations = companyCache?.currency_denominations || [500, 200, 100, 50, 20, 10, 5, 1, 0.5, 0.25];

  wrap.innerHTML = `
    <div class="form-card">
      <div class="panel-header" style="margin-bottom:10px;"><h2 style="font-size:15px;">شفت مفتوح منذ ${new Date(shift.opened_at).toLocaleString('ar-SA')}</h2><span class="badge">${escapeHtml(shift.cashier_name)}</span></div>

      <h3 style="font-size:13px; margin:6px 0 8px 0;">1. رصيد العهدة النقدية (الافتتاحي)</h3>
      <div class="stat-cards"><div class="stat-card"><div class="label">مُدخل عند فتح الشفت — للعرض فقط، غير مُدرج في حساب الفارق أدناه</div><div class="value mono">${money(shift.opening_float)}</div></div></div>

      <h3 style="font-size:13px; margin:14px 0 8px 0;">2. عدّ النقدية حسب الفئة</h3>
      <div id="shDenomRows"></div>
      <div class="lines-total"><span>إجمالي المعدود نقداً</span><span class="mono" id="shDenomSum">0.00</span></div>

      <h3 style="font-size:13px; margin:14px 0 8px 0;">3. الشبكة</h3>
      <div class="field"><label>مبلغ الشبكة الفعلي (من كشف جهاز الشبكة)</label><input id="shNetworkCounted" type="number" step="0.01" placeholder="0.00"></div>

      <h3 style="font-size:13px; margin:14px 0 8px 0;">4. التحويلات البنكية</h3>
      <div class="field"><label>مبيعات محصَّلة عبر تحويل بنكي مباشر لهذا الشفت (إن وُجدت)</label><input id="shTransfersAmount" type="number" step="0.01" placeholder="0.00" value="0"></div>

      <h3 style="font-size:13px; margin:14px 0 8px 0;">5. المصروفات والمشتريات</h3>
      <div id="shExpenseRows"></div>
      <button class="btn btn-outline btn-sm" id="shAddExpenseBtn" style="margin-top:6px;">+ إضافة بند</button>
      <div class="lines-total"><span>إجمالي المصروفات والمشتريات</span><span class="mono" id="shExpenseSum">0.00</span></div>

      <div class="stat-cards" style="margin-top:14px;">
        <div class="stat-card"><div class="label">6. الإجمالي (نقد + شبكة + تحويلات − مصروفات/مشتريات)</div><div class="value mono" id="shTotalCounted">0.00</div></div>
        <div class="stat-card"><div class="label">7. إجمالي المبيعات النقدية من النظام (حتى الآن)</div><div class="value mono">${money(shift.live.systemNetSales)}</div></div>
      </div>

      <div class="field" style="margin-top:10px;"><label>ملاحظة</label><input id="shCloseNote" placeholder="اختياري"></div>
      <button class="btn btn-primary" id="shCloseBtn" style="width:100%; margin-top:6px;">إغلاق الشفت وتصفيته</button>
      <div id="shCloseMsg" class="msg" style="display:none;"></div>
    </div>`;

  const denomRows = document.getElementById('shDenomRows');
  denomRows.innerHTML = denominations.map((v) => `
    <div class="line-row">
      <span style="flex:1;">فئة ${v} ر.س</span>
      <input class="denom-qty-input mono" data-value="${v}" type="number" min="0" step="1" value="0" style="flex:1;">
      <span class="mono denom-line-total" style="flex:1;">0.00</span>
    </div>`).join('');

  const expenseRows = document.getElementById('shExpenseRows');
  function addExpenseRow() {
    const row = document.createElement('div');
    row.className = 'line-row';
    row.innerHTML = `
      <input class="sh-exp-desc" placeholder="الوصف" style="flex:2;">
      <select class="sh-exp-type" style="flex:1;"><option value="expense">مصروف</option><option value="purchase">مشتريات</option></select>
      <input class="sh-exp-amount mono" type="number" min="0" step="0.01" value="0" style="flex:1;">
      <button type="button" class="sh-exp-remove" style="flex:0;">✕</button>`;
    row.querySelector('.sh-exp-amount').addEventListener('input', updateTotals);
    row.querySelector('.sh-exp-remove').onclick = () => { row.remove(); updateTotals(); };
    expenseRows.appendChild(row);
  }
  document.getElementById('shAddExpenseBtn').onclick = addExpenseRow;

  function updateTotals() {
    let denomSum = 0;
    denomRows.querySelectorAll('.denom-qty-input').forEach((inp) => {
      const value = Number(inp.dataset.value);
      const qty = Number(inp.value) || 0;
      const lineTotal = value * qty;
      denomSum += lineTotal;
      inp.closest('.line-row').querySelector('.denom-line-total').textContent = lineTotal.toFixed(2);
    });
    document.getElementById('shDenomSum').textContent = denomSum.toFixed(2);

    let expenseSum = 0;
    expenseRows.querySelectorAll('.sh-exp-amount').forEach((inp) => { expenseSum += Number(inp.value) || 0; });
    document.getElementById('shExpenseSum').textContent = expenseSum.toFixed(2);

    const networkCounted = Number(document.getElementById('shNetworkCounted').value) || 0;
    const transfersAmount = Number(document.getElementById('shTransfersAmount').value) || 0;
    const totalCounted = denomSum + networkCounted + transfersAmount - expenseSum;
    document.getElementById('shTotalCounted').textContent = totalCounted.toFixed(2);
    return { denomSum, expenseSum, networkCounted, transfersAmount, totalCounted };
  }
  denomRows.querySelectorAll('.denom-qty-input').forEach((inp) => inp.addEventListener('input', updateTotals));
  document.getElementById('shNetworkCounted').addEventListener('input', updateTotals);
  document.getElementById('shTransfersAmount').addEventListener('input', updateTotals);
  updateTotals();

  document.getElementById('shCloseBtn').onclick = async () => {
    const denomValues = {};
    denomRows.querySelectorAll('.denom-qty-input').forEach((inp) => { denomValues[inp.dataset.value] = Number(inp.value) || 0; });
    const networkCounted = document.getElementById('shNetworkCounted').value;
    const transfersAmount = document.getElementById('shTransfersAmount').value;
    const note = document.getElementById('shCloseNote').value.trim();
    const msg = document.getElementById('shCloseMsg');
    if (networkCounted === '') { alert('أدخل مبلغ الشبكة الفعلي'); return; }
    const expenseItems = [...expenseRows.querySelectorAll('.line-row')].map((row) => ({
      description: row.querySelector('.sh-exp-desc').value.trim(),
      itemType: row.querySelector('.sh-exp-type').value,
      amount: parseFloat(row.querySelector('.sh-exp-amount').value) || 0,
    })).filter((it) => it.amount > 0);
    if (expenseItems.some((it) => !it.description)) { alert('يرجى إدخال وصف لكل بند مصروفات/مشتريات'); return; }
    if (!confirm('إغلاق الشفت نهائي ولا يمكن التراجع عنه. متابعة؟')) return;
    try {
      const closed = await Api.post(`/pos/shifts/${shift.id}/close`, {
        denominations: denomValues, networkCounted: parseFloat(networkCounted), transfersAmount: parseFloat(transfersAmount) || 0, expenseItems, note,
      });
      renderShiftReport(closed);
      refreshShiftsView();
    } catch (err) { msg.className = 'msg err'; msg.textContent = err.message; msg.style.display = 'block'; }
  };
}

function varianceColorOf(v) { return Number(v) === 0 ? 'var(--green)' : (Number(v) > 0 ? 'var(--blue)' : 'var(--stamp)'); }
function varianceLabelOf(v) { return Number(v) === 0 ? 'مطابق تماماً' : (Number(v) > 0 ? 'زيادة' : 'عجز'); }

const SHIFT_ITEM_TYPE_LABELS = { expense: 'مصروف', purchase: 'مشتريات' };
const SHIFT_CLASSIFICATION_LABELS = { awaiting_classification: 'بانتظار التصنيف', classified: 'مصنَّف' };
function renderShiftReport(shift) {
  const denominations = shift.denominations || {};
  const denomRowsHtml = Object.entries(denominations).filter(([, qty]) => Number(qty) > 0)
    .map(([value, qty]) => `<tr><td>فئة ${value} ر.س</td><td class="mono">${qty}</td><td class="mono">${(Number(value) * Number(qty)).toFixed(2)}</td></tr>`).join('')
    || '<tr><td colspan="3" class="empty-note">لا يوجد تفصيل فئات</td></tr>';
  const items = shift.expense_items || [];
  const classification = shift.expenseItemsClassification || [];
  const itemsRowsHtml = items.length
    ? items.map((it, idx) => {
        const cls = classification[idx];
        const clsHtml = cls
          ? `<span class="badge ${cls.status === 'classified' ? '' : 'warn'}">${SHIFT_CLASSIFICATION_LABELS[cls.status] || cls.status}${cls.status === 'classified' ? ' — ' + (cls.supervisor_name ? 'حُمِّل على ' + escapeHtml(cls.supervisor_name) : escapeHtml(cls.expense_account_code || '') + ' ' + escapeHtml(cls.expense_account_name || '')) : ''}</span>`
          : '';
        return `<tr><td>${escapeHtml(it.description)}</td><td>${SHIFT_ITEM_TYPE_LABELS[it.itemType] || it.itemType}</td><td class="mono">${money(it.amount)}</td><td>${clsHtml}</td></tr>`;
      }).join('')
    : '<tr><td colspan="4" class="empty-note">لا توجد بنود مصروفات أو مشتريات لهذا الشفت</td></tr>';
  const html = `
    <div class="printable-report">
      <h3 style="margin:0 0 4px 0;">تقرير تصفية شفت — ${escapeHtml(shift.cashier_name)}</h3>
      <div style="font-size:12px; color:var(--muted); margin-bottom:10px;">من ${new Date(shift.opened_at).toLocaleString('ar-SA')} إلى ${new Date(shift.closed_at).toLocaleString('ar-SA')}</div>

      <h3 style="font-size:13px; margin:10px 0 6px 0;">1. رصيد العهدة النقدية (الافتتاحي — للعرض فقط)</h3>
      <div class="stat-cards"><div class="stat-card"><div class="value mono">${money(shift.opening_float)}</div></div></div>

      <h3 style="font-size:13px; margin:14px 0 6px 0;">2. عدّ النقدية حسب الفئة</h3>
      <table><thead><tr><th>الفئة</th><th>العدد</th><th>الإجمالي</th></tr></thead><tbody>${denomRowsHtml}</tbody></table>

      <div class="stat-cards" style="margin-top:10px;">
        <div class="stat-card"><div class="label">3. الشبكة (فعلي)</div><div class="value mono">${money(shift.network_counted)}</div></div>
        <div class="stat-card"><div class="label">4. التحويلات البنكية</div><div class="value mono">${money(shift.transfers_amount)}</div></div>
      </div>

      <h3 style="font-size:13px; margin:14px 0 6px 0;">5. المصروفات والمشتريات (إجمالي ${money(shift.disbursements_total)})</h3>
      <table><thead><tr><th>الوصف</th><th>النوع</th><th>المبلغ</th><th>حالة التصنيف المحاسبي</th></tr></thead><tbody>${itemsRowsHtml}</tbody></table>

      <div class="stat-cards" style="margin-top:14px;">
        <div class="stat-card"><div class="label">6. الإجمالي (نقد + شبكة + تحويلات − مصروفات/مشتريات)</div><div class="value mono">${money(shift.counted_amount)}</div></div>
        <div class="stat-card"><div class="label">7. إجمالي المبيعات النقدية من النظام</div><div class="value mono">${money(shift.expected_amount)}</div></div>
        <div class="stat-card"><div class="label">8. الفارق</div><div class="value mono" style="color:${varianceColorOf(shift.variance)};">${money(shift.variance)} (${varianceLabelOf(shift.variance)})</div></div>
      </div>
      ${shift.note ? `<div style="font-size:12.5px; color:var(--muted); margin-top:10px;">ملاحظة: ${escapeHtml(shift.note)}</div>` : ''}
    </div>
    <button class="btn btn-outline" id="shReportPrintBtn" style="margin-top:10px;">طباعة</button>`;
  document.getElementById('countModalContent').innerHTML = html;
  document.getElementById('countModalOverlay').classList.add('open');
  document.getElementById('shReportPrintBtn').onclick = () => window.print();
}

async function renderShiftsHistory(cashierId) {
  const wrap = document.getElementById('shHistoryList');
  wrap.innerHTML = '<div class="empty-note">جارٍ التحميل...</div>';
  const shifts = await Api.get('/pos/shifts?cashierId=' + cashierId);
  const closed = shifts.filter((s) => s.status === 'closed');
  if (closed.length === 0) { wrap.innerHTML = '<div class="empty-note">لا توجد شفتات مغلقة بعد</div>'; return; }
  wrap.innerHTML = '';
  closed.forEach((s) => {
    const card = document.createElement('div');
    card.className = 'entry-card';
    card.innerHTML = `<div class="entry-head">
      <div class="eh-left"><span class="eh-date">${new Date(s.opened_at).toLocaleString('ar-SA')}</span><span class="eh-desc">إلى ${new Date(s.closed_at).toLocaleString('ar-SA')}</span></div>
      <span class="eh-total mono" style="color:${varianceColorOf(s.variance)};">${money(s.variance)}</span></div>`;
    card.querySelector('.entry-head').onclick = async () => {
      const detail = await Api.get('/pos/shifts/' + s.id);
      renderShiftReport(detail);
    };
    wrap.appendChild(card);
  });
}
