// الدفعات المقدمة والتأمينات المستردة — common-foundations Phase 4. A generic panel any
// document's detail screen can embed by calling renderDepositsForRef(container, refType, refId,
// customerEntityId) — reuses the exact same escapeHtml/num/Api helpers and card/field/table
// markup conventions as purchasing.js/sales.js/workOrders.js rather than inventing new ones.
// Also registered standalone in the settings tree (renderDepositsPanel) for browsing every open
// deposit/security-deposit across all documents.

function depMsg(el, ok, text) { el.className = 'msg ' + (ok ? 'ok' : 'err'); el.textContent = (ok ? '✓ ' : '') + text; el.style.display = 'block'; }
function depDash(v) { return v == null || v === '' ? '—' : escapeHtml(String(v)); }
function depKindLabel(k) { return k === 'advance' ? 'دفعة مقدمة' : 'تأمين مسترد'; }
function depStatusLabel(s) {
  return ({ open: 'مفتوحة', settled: 'مُسوّاة', cancelled: 'ملغاة', refunded: 'مُرجَعة' })[s] || s;
}

async function depCashierOptionsHtml(selected) {
  const cashiers = await Api.get('/deposits/cashiers');
  return cashiers.map((c) => `<option value="${c.id}" ${c.id === selected ? 'selected' : ''}>${escapeHtml(c.name)}</option>`).join('');
}

/** Embeddable panel for one document's deposits (sales order detail, work order detail, ...). */
async function renderDepositsForRef(container, refType, refId, customerEntityId) {
  const [list, cashierOptions] = await Promise.all([
    Api.get(`/deposits/for/${refType}/${refId}`),
    depCashierOptionsHtml(''),
  ]);
  container.innerHTML = `
    <div class="form-card">
      <h3 style="font-size:13px; margin:0 0 8px 0;">الدفعات المقدمة والتأمينات المستردة</h3>
      <div id="depList"></div>
      <div style="display:flex; gap:8px; margin-top:10px;">
        <button class="btn btn-sm" id="depNewAdvanceBtn">+ دفعة مقدمة</button>
        <button class="btn btn-sm" id="depNewSecurityBtn">+ تأمين مسترد</button>
      </div>
      <div id="depForm"></div>
      <div class="msg" id="depMsg" style="display:none;"></div>
    </div>`;

  const listEl = container.querySelector('#depList');
  if (list.length === 0) {
    listEl.innerHTML = '<p style="color:#888;">لا توجد دفعات/تأمينات مسجّلة على هذا المستند.</p>';
  } else {
    listEl.innerHTML = `<table><thead><tr><th>النوع</th><th>الحالة</th><th>القيمة</th><th>المتبقي/الحالة</th><th></th></tr></thead><tbody>
      ${list.map((d) => {
        const value = d.kind === 'advance' ? d.collected : (d.assets || []).reduce((s, a) => s + Number(a.unit_value) * Number(a.qty), 0);
        const remaining = d.kind === 'advance' ? `${d.remaining}` : `${(d.assets || []).filter((a) => a.status !== 'returned').length} صنف خارج`;
        return `<tr>
          <td>${depKindLabel(d.kind)}</td>
          <td>${depStatusLabel(d.status)}</td>
          <td>${value}</td>
          <td>${remaining}</td>
          <td>
            ${d.kind === 'advance' && d.status === 'open' ? `<button class="btn btn-sm dep-cancel-btn" data-id="${d.id}">إلغاء</button>` : ''}
            ${d.kind === 'security' && d.status !== 'refunded' ? `<button class="btn btn-sm dep-return-btn" data-id="${d.id}">إرجاع</button>` : ''}
          </td>
        </tr>`;
      }).join('')}
    </tbody></table>`;
  }

  const msgEl = container.querySelector('#depMsg');
  const formEl = container.querySelector('#depForm');

  container.querySelector('#depNewAdvanceBtn').onclick = () => {
    formEl.innerHTML = `
      <div class="field"><label>المبلغ</label><input type="number" step="0.01" id="depAdvAmount"></div>
      <div class="field"><label>طريقة الدفع</label><input type="text" id="depAdvMethod" value="نقدي"></div>
      <div class="field"><label>الصندوق/الكاشير</label><select id="depAdvCashier">${cashierOptions}</select></div>
      <button class="btn btn-blue btn-sm" id="depAdvSubmit">تسجيل</button>`;
    document.getElementById('depAdvSubmit').onclick = async () => {
      try {
        await Api.post('/deposits/advance', {
          refType, refId, customerEntityId,
          amount: Number(document.getElementById('depAdvAmount').value),
          payMethodLabel: document.getElementById('depAdvMethod').value,
          cashierId: document.getElementById('depAdvCashier').value,
        });
        await renderDepositsForRef(container, refType, refId, customerEntityId);
      } catch (e) { depMsg(msgEl, false, e.message); }
    };
  };

  container.querySelector('#depNewSecurityBtn').onclick = () => {
    const assets = [{ description: '', qty: 1, unitValue: 0 }];
    const renderAssetRows = () => {
      const box = formEl.querySelector('#depSecAssetsBox');
      box.innerHTML = assets.map((a, i) => `
        <div style="display:flex; gap:6px; margin-bottom:4px;">
          <input placeholder="الوصف" value="${escapeHtml(a.description)}" data-i="${i}" class="dep-asset-desc" style="flex:2;">
          <input type="number" step="0.001" value="${a.qty}" data-i="${i}" class="dep-asset-qty" style="flex:1; width:80px;" placeholder="الكمية">
          <input type="number" step="0.01" value="${a.unitValue}" data-i="${i}" class="dep-asset-value" style="flex:1; width:100px;" placeholder="قيمة الوحدة">
        </div>`).join('');
      box.querySelectorAll('.dep-asset-desc').forEach((el) => { el.onchange = (e) => { assets[Number(e.target.dataset.i)].description = e.target.value; }; });
      box.querySelectorAll('.dep-asset-qty').forEach((el) => { el.onchange = (e) => { assets[Number(e.target.dataset.i)].qty = Number(e.target.value); }; });
      box.querySelectorAll('.dep-asset-value').forEach((el) => { el.onchange = (e) => { assets[Number(e.target.dataset.i)].unitValue = Number(e.target.value); }; });
    };
    formEl.innerHTML = `
      <div id="depSecAssetsBox"></div>
      <button class="btn btn-sm" id="depSecAddAsset">+ إضافة صنف</button>
      <div class="field"><label>الصندوق/الكاشير</label><select id="depSecCashier">${cashierOptions}</select></div>
      <button class="btn btn-blue btn-sm" id="depSecSubmit">تسجيل</button>`;
    renderAssetRows();
    formEl.querySelector('#depSecAddAsset').onclick = () => { assets.push({ description: '', qty: 1, unitValue: 0 }); renderAssetRows(); };
    formEl.querySelector('#depSecSubmit').onclick = async () => {
      try {
        await Api.post('/deposits/security', {
          refType, refId, customerEntityId, assets, cashierId: formEl.querySelector('#depSecCashier').value,
        });
        await renderDepositsForRef(container, refType, refId, customerEntityId);
      } catch (e) { depMsg(msgEl, false, e.message); }
    };
  };

  listEl.querySelectorAll('.dep-cancel-btn').forEach((btn) => {
    btn.onclick = () => {
      formEl.innerHTML = `
        <div class="field"><label>سياسة الإلغاء</label>
          <select id="depCancelPolicy">
            <option value="partial_refund">استرداد جزئي (حسب نسبة الحجز الافتراضية)</option>
            <option value="full_refund">استرداد كامل</option>
            <option value="forfeit">مصادرة كاملة</option>
          </select>
        </div>
        <div class="field"><label>السبب (اختياري)</label><input type="text" id="depCancelReason"></div>
        <div class="field"><label>الصندوق/الكاشير لصرف الاسترداد</label><select id="depCancelCashier">${cashierOptions}</select></div>
        <button class="btn btn-blue btn-sm" id="depCancelSubmit">تنفيذ الإلغاء</button>`;
      document.getElementById('depCancelSubmit').onclick = async () => {
        try {
          await Api.post(`/deposits/advance/${btn.dataset.id}/cancel`, {
            policy: document.getElementById('depCancelPolicy').value,
            reason: document.getElementById('depCancelReason').value,
            cashierId: document.getElementById('depCancelCashier').value,
          });
          await renderDepositsForRef(container, refType, refId, customerEntityId);
        } catch (e) { depMsg(msgEl, false, e.message); }
      };
    };
  });

  listEl.querySelectorAll('.dep-return-btn').forEach((btn) => {
    btn.onclick = async () => {
      const detail = await Api.get(`/deposits/${btn.dataset.id}`);
      const outAssets = (detail.assets || []).filter((a) => a.status !== 'returned');
      formEl.innerHTML = `
        <div class="field"><label>الصندوق/الكاشير لصرف الإرجاع</label><select id="depReturnCashier">${cashierOptions}</select></div>
        <table><thead><tr><th>الصنف</th><th>الكمية</th><th>مُرجَع</th><th>تالف</th><th>مفقود</th></tr></thead><tbody>${
          outAssets.map((a) => `<tr><td>${escapeHtml(a.description)}</td><td>${a.qty}</td>
            <td><input type="number" step="0.001" style="width:70px;" data-ret-returned="${a.id}" value="${a.qty}"></td>
            <td><input type="number" step="0.001" style="width:70px;" data-ret-damaged="${a.id}" value="0"></td>
            <td><input type="number" step="0.001" style="width:70px;" data-ret-lost="${a.id}" value="0"></td></tr>`).join('')
        }</tbody></table>
        <button class="btn btn-blue btn-sm" id="depReturnSubmit" style="margin-top:8px;">تسجيل الإرجاع</button>`;
      document.getElementById('depReturnSubmit').onclick = async () => {
        const returns = outAssets.map((a) => ({
          assetId: a.id,
          qtyReturned: parseFloat(formEl.querySelector(`[data-ret-returned="${a.id}"]`).value) || 0,
          qtyDamaged: parseFloat(formEl.querySelector(`[data-ret-damaged="${a.id}"]`).value) || 0,
          qtyLost: parseFloat(formEl.querySelector(`[data-ret-lost="${a.id}"]`).value) || 0,
        }));
        try {
          await Api.post(`/deposits/security/${btn.dataset.id}/return`, { returns, cashierId: document.getElementById('depReturnCashier').value });
          await renderDepositsForRef(container, refType, refId, customerEntityId);
        } catch (e) { depMsg(msgEl, false, e.message); }
      };
    };
  });
}

/** Standalone settings-tree screen: browse every open advance/security deposit across all
 * documents (reuses the reports endpoints for listing — a deposit's own detail/actions are
 * reached from the document it's attached to, via renderDepositsForRef above). */
async function renderDepositsPanel() {
  const container = document.getElementById('sp-deposits');
  container.innerHTML = `
    <div class="panel-header"><h2>الدفعات المقدمة والتأمينات المستردة</h2></div>
    <div class="card">
      <h4>الدفعات المقدمة المفتوحة (غير مُسوّاة)</h4>
      <div id="depAdvList">...جارِ التحميل</div>
    </div>
    <div class="card" style="margin-top:12px;">
      <h4>التأمينات المستردة المفتوحة</h4>
      <div id="depSecList">...جارِ التحميل</div>
    </div>`;
  const [advances, security] = await Promise.all([
    Api.get('/reports/deposits/unsettled-advances'),
    Api.get('/reports/deposits/outstanding-security'),
  ]);
  const advList = container.querySelector('#depAdvList');
  advList.innerHTML = advances.length === 0 ? '<p>لا توجد دفعات مقدمة مفتوحة.</p>' : `
    <table><thead><tr><th>العميل</th><th>المستند</th><th>المحصّل</th><th>المسوّى</th><th>المتبقي</th></tr></thead><tbody>
      ${advances.map((a) => `<tr><td>${depDash(a.customer_name)}</td><td>${depDash(a.ref_type)}</td><td>${a.collected}</td><td>${a.settled}</td><td>${a.remaining}</td></tr>`).join('')}
    </tbody></table>`;
  const secList = container.querySelector('#depSecList');
  secList.innerHTML = security.length === 0 ? '<p>لا توجد تأمينات مفتوحة.</p>' : `
    <table><thead><tr><th>العميل</th><th>المستند</th><th>القيمة الإجمالية</th><th>أصناف خارجة</th></tr></thead><tbody>
      ${security.map((s) => `<tr><td>${depDash(s.customer_name)}</td><td>${depDash(s.ref_type)}</td><td>${s.total_value}</td><td>${s.assets_out}</td></tr>`).join('')}
    </tbody></table>`;
}
