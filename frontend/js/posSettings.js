// Each of this file's render functions (renderUsersPanel, renderCustomerLoyaltyPanel, the
// items/BOM shortcut buttons) is now a leaf in the unified settings tree (js/settingsTree.js)
// instead of a subtab of its own "إعدادات نقاط البيع" screen — see SETTINGS_TREE there. The
// functions themselves are unchanged; only how/when they're invoked moved.

// ---------- Users & roles (admin only) ----------
document.getElementById('usrRole').addEventListener('change', (e) => {
  document.getElementById('usrCashierNameWrap').style.display = e.target.value === 'cashier' ? 'block' : 'none';
});
document.getElementById('usrCreateBtn').onclick = async () => {
  const fullName = document.getElementById('usrFullName').value.trim();
  const username = document.getElementById('usrUsername').value.trim();
  const password = document.getElementById('usrPassword').value;
  const role = document.getElementById('usrRole').value;
  const cashierName = document.getElementById('usrCashierName').value.trim();
  const msg = document.getElementById('usrCreateMsg');
  if (!fullName || !username || !password) { alert('يرجى تعبئة كل الحقول'); return; }
  try {
    const { user, recoveryCode } = await Api.post('/users', { fullName, username, password, role, cashierName });
    document.getElementById('usrFullName').value = ''; document.getElementById('usrUsername').value = '';
    document.getElementById('usrPassword').value = ''; document.getElementById('usrCashierName').value = '';
    msg.className = 'msg ok'; msg.textContent = '✓ تمت إضافة المستخدم'; msg.style.display = 'block';
    renderUsersPanel();
    if (recoveryCode) showRecoveryCodeModal(recoveryCode, user.username, null);
  } catch (err) { msg.className = 'msg err'; msg.textContent = err.message; msg.style.display = 'block'; }
};
const USER_ROLE_LABELS = { admin: 'مدير نظام', accountant: 'محاسب', cashier: 'كاشير' };
let posSettingsPermRegistryCache = null;
async function renderUsersPanel() {
  if (currentUser.role !== 'admin') {
    document.getElementById('sp-users-list').innerHTML = '<div class="empty-note">هذه الشاشة متاحة لمدير النظام فقط</div>';
    return;
  }
  const body = document.getElementById('usrTableBody');
  if (!body) return;
  body.innerHTML = '<tr><td colspan="6" class="empty-note">جارٍ التحميل...</td></tr>';
  const users = await Api.get('/users');
  body.innerHTML = '';
  users.forEach((u) => {
    const tr = document.createElement('tr');
    tr.innerHTML = `<td>${escapeHtml(u.full_name)}</td><td class="mono">${escapeHtml(u.username)}</td><td><span class="badge">${USER_ROLE_LABELS[u.role]}</span></td>
      <td>${escapeHtml(u.cashier_name || '-')}</td><td>${u.is_active ? '✓' : '✕'}</td>
      <td><button class="btn btn-outline btn-sm toggle-active-btn">${u.is_active ? 'تعطيل' : 'تفعيل'}</button></td>
      <td>${u.role === 'admin' ? '' : '<button class="btn btn-outline btn-sm perms-btn">صلاحيات دقيقة</button>'}</td>`;
    tr.querySelector('.toggle-active-btn').onclick = async () => {
      await Api.put(`/users/${u.id}`, { isActive: !u.is_active });
      renderUsersPanel();
    };
    const permsBtn = tr.querySelector('.perms-btn');
    if (permsBtn) permsBtn.onclick = () => togglePermsRow(tr, u);
    body.appendChild(tr);
  });
}

/** صلاحيات دقيقة مستقلة عن الدور (طلب H) — أول استخدام: "عرض مقاسات العملاء". صف قابل للطي
 * تحت صف المستخدم مباشرة بدل نافذة منفصلة، يحمّل السجل العام (registry) مرة واحدة فقط. */
async function togglePermsRow(userTr, user) {
  const existing = userTr.nextElementSibling;
  if (existing && existing.classList.contains('perms-row')) { existing.remove(); return; }
  if (!posSettingsPermRegistryCache) posSettingsPermRegistryCache = await Api.get('/users/permissions/registry');
  const granted = await Api.get(`/users/${user.id}/permissions`);
  const row = document.createElement('tr');
  row.className = 'perms-row';
  const td = document.createElement('td');
  td.colSpan = 7;
  td.style.background = 'var(--bg)';
  td.innerHTML = `
    <div style="padding:8px 12px; display:flex; flex-wrap:wrap; gap:14px; align-items:center;">
      ${posSettingsPermRegistryCache.map((p) => `
        <label style="display:flex; align-items:center; gap:6px; font-size:13px;">
          <input type="checkbox" class="perm-check" value="${p.key}" ${granted.includes(p.key) ? 'checked' : ''}> ${escapeHtml(p.label)}
        </label>`).join('')}
      <button class="btn btn-blue btn-sm perms-save-btn">حفظ</button>
      <span class="msg" style="display:none;"></span>
    </div>`;
  row.appendChild(td);
  userTr.after(row);
  row.querySelector('.perms-save-btn').onclick = async () => {
    const permissionKeys = [...row.querySelectorAll('.perm-check:checked')].map((c) => c.value);
    const msg = row.querySelector('.msg');
    try {
      await Api.put(`/users/${user.id}/permissions`, { permissionKeys });
      msg.className = 'msg ok'; msg.textContent = '✓ تم الحفظ'; msg.style.display = 'inline';
    } catch (err) { msg.className = 'msg err'; msg.textContent = err.message; msg.style.display = 'inline'; }
  };
}

// ---------- Password-reset requests ("نسيت كلمة المرور؟" من مستخدم عادي) ----------
const RESET_REQUEST_STATUS_LABELS = { pending: 'بانتظار المراجعة', approved: 'تمت الموافقة', rejected: 'مرفوض' };
document.getElementById('rrShowAllCheck').addEventListener('change', () => renderResetRequestsPanel());
async function renderResetRequestsPanel() {
  if (currentUser.role !== 'admin') {
    document.getElementById('sp-reset-requests').innerHTML = '<div class="empty-note">هذه الشاشة متاحة لمدير النظام فقط</div>';
    return;
  }
  const showAll = document.getElementById('rrShowAllCheck').checked;
  const body = document.getElementById('rrTableBody');
  body.innerHTML = '<tr><td colspan="5" class="empty-note">جارٍ التحميل...</td></tr>';
  const requests = await Api.get(showAll ? '/users/reset-requests' : '/users/reset-requests?status=pending');
  body.innerHTML = '';
  if (requests.length === 0) { body.innerHTML = '<tr><td colspan="5" class="empty-note">لا توجد طلبات</td></tr>'; return; }
  requests.forEach((r) => {
    const tr = document.createElement('tr');
    tr.innerHTML = `<td>${escapeHtml(r.user_full_name || r.username_entered)}</td>
      <td>${new Date(r.requested_at).toLocaleString('ar-SA')}</td>
      <td style="font-size:11px; color:var(--muted);">${escapeHtml(r.device_info || '-')}</td>
      <td><span class="badge${r.status === 'pending' ? ' warn' : ''}">${RESET_REQUEST_STATUS_LABELS[r.status]}</span></td>
      <td></td>`;
    const actionsTd = tr.lastElementChild;
    if (r.status === 'pending') {
      const approveBtn = document.createElement('button');
      approveBtn.className = 'btn btn-blue btn-sm'; approveBtn.textContent = 'موافقة وتعيين كلمة مرور مؤقتة';
      approveBtn.onclick = async () => {
        try {
          const { tempPassword } = await Api.post(`/users/reset-requests/${r.id}/approve`, {});
          const msg = document.getElementById('rrMsg');
          msg.className = 'msg ok';
          msg.innerHTML = `✓ كلمة المرور المؤقتة لـ <b>${escapeHtml(r.user_full_name || r.username_entered)}</b>: <span class="mono" style="font-size:15px; font-weight:800;">${escapeHtml(tempPassword)}</span> — سلّمها للمستخدم شفهياً أو مكتوبة، ولن تظهر مرة أخرى. سيُطلب منه تغييرها عند أول دخول.`;
          msg.style.display = 'block';
          renderResetRequestsPanel();
        } catch (err) { alert(err.message); }
      };
      const rejectBtn = document.createElement('button');
      rejectBtn.className = 'btn btn-outline btn-sm'; rejectBtn.style.marginRight = '6px';
      rejectBtn.textContent = 'رفض';
      rejectBtn.onclick = async () => {
        if (!confirm('رفض طلب الاستعادة هذا؟')) return;
        await Api.post(`/users/reset-requests/${r.id}/reject`, {});
        renderResetRequestsPanel();
      };
      actionsTd.appendChild(approveBtn); actionsTd.appendChild(rejectBtn);
    } else {
      actionsTd.textContent = r.resolved_by_name ? `بواسطة ${r.resolved_by_name}` : '-';
      actionsTd.style.fontSize = '11px'; actionsTd.style.color = 'var(--muted)';
    }
    body.appendChild(tr);
  });
  refreshPendingResetRequestsBadge();
  if (typeof refreshWoAlertsBadge === 'function') refreshWoAlertsBadge();
}

// ---------- Loyalty program settings ----------
async function renderCustomerLoyaltyPanel() {
  const company = await Api.get('/settings/company').catch(() => null);
  if (company) {
    document.getElementById('loyRiyalPerPoint').value = company.loyalty_riyal_per_point;
    document.getElementById('loyPointValue').value = company.loyalty_point_value;
  }
  const isAdmin = currentUser.role === 'admin';
  document.getElementById('loyRiyalPerPoint').disabled = !isAdmin;
  document.getElementById('loyPointValue').disabled = !isAdmin;
  document.getElementById('loySaveBtn').style.display = isAdmin ? 'inline-block' : 'none';
  await renderCustomerPanel('custPanel', 'regular');
}
document.getElementById('loySaveBtn').addEventListener('click', async () => {
  const msg = document.getElementById('loyMsg');
  try {
    const company = await Api.get('/settings/company');
    await Api.put('/settings/company', {
      name: company.name, vatNumber: company.vat_number, phone: company.phone, address: company.address, logo: company.logo,
      businessDayStartHour: company.business_day_start_hour,
      loyaltyRiyalPerPoint: parseFloat(document.getElementById('loyRiyalPerPoint').value) || 10,
      loyaltyPointValue: parseFloat(document.getElementById('loyPointValue').value) || 0.5,
    });
    msg.className = 'msg ok'; msg.textContent = '✓ تم الحفظ'; msg.style.display = 'block';
  } catch (err) { msg.className = 'msg err'; msg.textContent = err.message; msg.style.display = 'block'; }
});

// ---------- Items/BOM shortcuts ----------
document.getElementById('possettingsGoToItemsBtn').addEventListener('click', () => {
  openApp('inventory'); openInventorySub('items');
});
document.getElementById('possettingsGoToBomBtn').addEventListener('click', () => {
  openApp('inventory'); openInventorySub('bom');
});
