// شاشات الصالون الإدارية (طلب I، المرحلة 2) — باقات مسبقة الدفع، تسوية مستحقات الموظفين (سدّ
// ثغرة حساب 2250)، ساعات عمل/إجازات الموارد. كل شاشة هنا واجهة رفيعة فوق مسارات بُنيت أصلاً
// في المرحلة الأولى — لا منطق محاسبي جديد هنا إطلاقاً.

// ---------- الباقات مسبقة الدفع ----------
async function renderSalonPackagesPanel() {
  const container = document.getElementById('sp-salon-packages');
  const [customers, cashiers] = await Promise.all([scLoadCustomers(), Api.get('/deposits/cashiers')]);
  container.innerHTML = `
    <div class="panel-header"><h2>الباقات مسبقة الدفع</h2></div>
    <div class="form-card">
      <h3>بيع باقة جديدة</h3>
      <div class="field-row">
        <div class="field" style="flex:2;"><label>العميلة</label><select id="pkgCustomer">${scCustomerOptionsHtml(customers)}</select></div>
        <div class="field"><label>الصندوق/الكاشير</label><select id="pkgCashier">${cashiers.map((c) => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join('')}</select></div>
      </div>
      <div class="field-row">
        <div class="field"><label>المبلغ (شامل الضريبة)</label><input id="pkgAmount" type="number" min="0" step="0.01"></div>
        <div class="field"><label>عدد الجلسات (اختياري)</label><input id="pkgSessions" type="number" min="1" step="1"></div>
        <div class="field"><label>الصلاحية (أيام، اختياري)</label><input id="pkgExpiresDays" type="number" min="1" step="1"></div>
      </div>
      <div class="field"><label>ملاحظة</label><input id="pkgNote"></div>
      <button class="btn btn-blue" id="pkgSellBtn">بيع الباقة</button>
      <div id="pkgMsg" class="msg" style="display:none; margin-top:8px;"></div>
    </div>
    <div class="card" style="margin-top:12px;">
      <h4>الباقات والقسائم القائمة</h4>
      <div id="pkgList">...جارِ التحميل</div>
    </div>`;
  document.getElementById('pkgSellBtn').onclick = async () => {
    const msg = document.getElementById('pkgMsg');
    const customerEntityId = document.getElementById('pkgCustomer').value;
    const cashierId = document.getElementById('pkgCashier').value;
    const amount = parseFloat(document.getElementById('pkgAmount').value);
    const totalSessions = document.getElementById('pkgSessions').value ? parseInt(document.getElementById('pkgSessions').value, 10) : undefined;
    const expiresDays = document.getElementById('pkgExpiresDays').value ? parseInt(document.getElementById('pkgExpiresDays').value, 10) : undefined;
    const note = document.getElementById('pkgNote').value.trim();
    if (!customerEntityId) { pcMsg(msg, false, 'يرجى اختيار العميلة'); return; }
    if (!(amount > 0)) { pcMsg(msg, false, 'المبلغ يجب أن يكون أكبر من صفر'); return; }
    try {
      await Api.post('/deposits/package', { customerEntityId, cashierId, amount, totalSessions, expiresDays, note });
      pcMsg(msg, true, 'تم بيع الباقة');
      document.getElementById('pkgAmount').value = ''; document.getElementById('pkgSessions').value = ''; document.getElementById('pkgExpiresDays').value = ''; document.getElementById('pkgNote').value = '';
      await loadSalonPackagesList();
    } catch (err) { pcMsg(msg, false, err.message); }
  };
  await loadSalonPackagesList();
}
async function loadSalonPackagesList() {
  const rows = await Api.get('/reports/salon/package-voucher-balances');
  const list = document.getElementById('pkgList');
  list.innerHTML = rows.length === 0 ? '<p>لا توجد باقات أو قسائم قائمة.</p>' : `
    <table><thead><tr><th>النوع</th><th>العميلة</th><th>الكود</th><th>المتبقي</th><th>الجلسات المتبقية</th><th>الانتهاء</th></tr></thead><tbody>
      ${rows.map((r) => `<tr><td>${r.kind === 'package' ? 'باقة' : 'قسيمة'}</td><td>${pcDash(r.customer_name)}</td><td class="mono">${pcDash(r.voucher_code)}</td><td class="mono">${money(r.remaining)}</td><td>${pcDash(r.remaining_sessions)}</td><td>${pcDash(r.expires_at)}</td></tr>`).join('')}
    </tbody></table>`;
}

// ---------- تسوية مستحقات الموظفين (سدّ ثغرة حساب 2250) ----------
async function renderEmployeePayoutsPanel() {
  const container = document.getElementById('sp-employee-payouts');
  const employees = await woLoadEmployees();
  container.innerHTML = `
    <div class="panel-header"><h2>تسوية مستحقات الموظفين (أجور وعمولات وإكراميات)</h2></div>
    <div class="form-card">
      <div class="field"><label>الموظف</label><select id="payoutEmployee">${woEmployeeOptionsHtml(employees)}</select></div>
      <div id="payoutBalanceWrap" style="margin:8px 0; font-weight:700;"></div>
      <div class="field-row">
        <div class="field"><label>المبلغ</label><input id="payoutAmount" type="number" min="0" step="0.01"></div>
        <div class="field"><label>طريقة الصرف</label><select id="payoutAccount"><option value="1000">نقدي</option><option value="1010">تحويل بنكي</option></select></div>
        <div class="field" id="payoutCashierWrap"><label>الصندوق/الكاشير</label><select id="payoutCashier"></select></div>
      </div>
      <div class="field"><label>ملاحظة</label><input id="payoutNote"></div>
      <button class="btn btn-blue" id="payoutSubmitBtn">صرف المستحقات</button>
      <div id="payoutMsg" class="msg" style="display:none; margin-top:8px;"></div>
    </div>
    <div class="card" style="margin-top:12px;">
      <h4>سجل الصرف لهذا الموظف</h4>
      <div id="payoutHistory">اختر موظفاً لعرض السجل</div>
    </div>`;
  const cashiers = await Api.get('/deposits/cashiers');
  document.getElementById('payoutCashier').innerHTML = cashiers.map((c) => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join('');
  document.getElementById('payoutAccount').addEventListener('change', (e) => {
    document.getElementById('payoutCashierWrap').style.display = e.target.value === '1000' ? 'block' : 'none';
  });
  document.getElementById('payoutEmployee').addEventListener('change', refreshEmployeePayoutView);
  await refreshEmployeePayoutView();
  document.getElementById('payoutSubmitBtn').onclick = async () => {
    const msg = document.getElementById('payoutMsg');
    const employeeId = document.getElementById('payoutEmployee').value;
    const amount = parseFloat(document.getElementById('payoutAmount').value);
    const paymentAccountCode = document.getElementById('payoutAccount').value;
    const cashierId = paymentAccountCode === '1000' ? document.getElementById('payoutCashier').value : undefined;
    const note = document.getElementById('payoutNote').value.trim();
    if (!employeeId) { pcMsg(msg, false, 'يرجى اختيار الموظف'); return; }
    if (!(amount > 0)) { pcMsg(msg, false, 'المبلغ يجب أن يكون أكبر من صفر'); return; }
    try {
      await Api.post(`/employees/${employeeId}/payouts`, { amount, paymentAccountCode, cashierId, note, entryDate: todayISO() });
      pcMsg(msg, true, 'تم صرف المستحقات');
      document.getElementById('payoutAmount').value = ''; document.getElementById('payoutNote').value = '';
      await refreshEmployeePayoutView();
    } catch (err) { pcMsg(msg, false, err.message); }
  };
}
async function refreshEmployeePayoutView() {
  const employeeId = document.getElementById('payoutEmployee').value;
  const balanceWrap = document.getElementById('payoutBalanceWrap');
  const historyWrap = document.getElementById('payoutHistory');
  if (!employeeId) { balanceWrap.textContent = ''; historyWrap.textContent = 'اختر موظفاً لعرض السجل'; return; }
  const [{ balance }, history] = await Promise.all([
    Api.get(`/employees/${employeeId}/wages-payable`),
    Api.get(`/employees/${employeeId}/payouts`),
  ]);
  balanceWrap.textContent = `الرصيد المستحق حالياً: ${money(balance)}`;
  historyWrap.innerHTML = history.length === 0 ? '<p>لا يوجد صرف سابق.</p>' : `
    <table><thead><tr><th>التاريخ</th><th>المبلغ</th><th>الحساب</th><th>ملاحظة</th></tr></thead><tbody>
      ${history.map((h) => `<tr><td>${pcDash(h.created_at)}</td><td class="mono">${money(h.amount)}</td><td>${pcDash(h.pay_account_name)}</td><td>${pcDash(h.note)}</td></tr>`).join('')}
    </tbody></table>`;
}

// ---------- ساعات عمل/إجازات الموارد (عام، ليس خاصاً بالصالون — services/appointments.js) ----------
async function renderResourceSchedulesPanel() {
  const container = document.getElementById('sp-resource-schedules');
  const employees = await woLoadEmployees();
  container.innerHTML = `
    <div class="panel-header"><h2>ساعات العمل والإجازات (للمواعيد)</h2></div>
    <div class="form-card">
      <div class="field"><label>الموظفة/المورد</label><select id="rsResource">${woEmployeeOptionsHtml(employees)}</select></div>
      <h3>ساعات العمل الأسبوعية</h3>
      <div class="field-row">
        <div class="field"><label>اليوم</label><select id="rsWeekday">
          <option value="0">الأحد</option><option value="1">الاثنين</option><option value="2">الثلاثاء</option>
          <option value="3">الأربعاء</option><option value="4">الخميس</option><option value="5">الجمعة</option><option value="6">السبت</option>
        </select></div>
        <div class="field"><label>من</label><input id="rsStart" type="time" value="09:00"></div>
        <div class="field"><label>إلى</label><input id="rsEnd" type="time" value="17:00"></div>
        <button class="btn btn-blue" id="rsAddBtn" style="align-self:flex-end;">إضافة</button>
      </div>
      <div id="rsScheduleList">...جارِ التحميل</div>
      <h3 style="margin-top:16px;">الإجازات</h3>
      <div class="field-row">
        <div class="field"><label>من</label><input id="rsLeaveStart" type="datetime-local"></div>
        <div class="field"><label>إلى</label><input id="rsLeaveEnd" type="datetime-local"></div>
        <div class="field" style="flex:2;"><label>السبب (اختياري)</label><input id="rsLeaveReason"></div>
        <button class="btn btn-blue" id="rsLeaveAddBtn" style="align-self:flex-end;">إضافة إجازة</button>
      </div>
      <div id="rsLeaveList">...جارِ التحميل</div>
      <div id="rsMsg" class="msg" style="display:none; margin-top:8px;"></div>
    </div>`;
  document.getElementById('rsResource').addEventListener('change', refreshResourceScheduleView);
  document.getElementById('rsAddBtn').onclick = async () => {
    const msg = document.getElementById('rsMsg');
    const resourceId = document.getElementById('rsResource').value;
    if (!resourceId) { pcMsg(msg, false, 'يرجى اختيار الموظفة'); return; }
    try {
      await Api.post('/appointments/resource-schedules', {
        resourceType: 'employee', resourceId,
        weekday: parseInt(document.getElementById('rsWeekday').value, 10),
        startTime: document.getElementById('rsStart').value, endTime: document.getElementById('rsEnd').value,
      });
      pcMsg(msg, true, 'تمت الإضافة');
      await refreshResourceScheduleView();
    } catch (err) { pcMsg(msg, false, err.message); }
  };
  document.getElementById('rsLeaveAddBtn').onclick = async () => {
    const msg = document.getElementById('rsMsg');
    const resourceId = document.getElementById('rsResource').value;
    const startsAt = document.getElementById('rsLeaveStart').value;
    const endsAt = document.getElementById('rsLeaveEnd').value;
    if (!resourceId || !startsAt || !endsAt) { pcMsg(msg, false, 'يرجى إدخال المورد ووقت البداية/النهاية'); return; }
    try {
      await Api.post('/appointments/resource-leaves', {
        resourceType: 'employee', resourceId,
        startsAt: new Date(startsAt).toISOString(), endsAt: new Date(endsAt).toISOString(),
        reason: document.getElementById('rsLeaveReason').value.trim() || undefined,
      });
      pcMsg(msg, true, 'تمت إضافة الإجازة');
      await refreshResourceScheduleView();
    } catch (err) { pcMsg(msg, false, err.message); }
  };
  await refreshResourceScheduleView();
}
const RS_WEEKDAY_LABELS = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
async function refreshResourceScheduleView() {
  const resourceId = document.getElementById('rsResource').value;
  const scheduleList = document.getElementById('rsScheduleList');
  const leaveList = document.getElementById('rsLeaveList');
  if (!resourceId) { scheduleList.textContent = ''; leaveList.textContent = ''; return; }
  const [schedules, leaves] = await Promise.all([
    Api.get(`/appointments/resource-schedules?resourceType=employee&resourceId=${resourceId}`),
    Api.get(`/appointments/resource-leaves?resourceType=employee&resourceId=${resourceId}`),
  ]);
  scheduleList.innerHTML = schedules.length === 0 ? '<p>بلا قيد ساعات عمل — متاحة طوال الوقت.</p>' : `
    <table><thead><tr><th>اليوم</th><th>من</th><th>إلى</th><th></th></tr></thead><tbody>
      ${schedules.map((s) => `<tr><td>${RS_WEEKDAY_LABELS[s.weekday]}</td><td class="mono">${s.start_time}</td><td class="mono">${s.end_time}</td><td><button class="btn del-entry" data-rs-del="${s.id}">حذف</button></td></tr>`).join('')}
    </tbody></table>`;
  scheduleList.querySelectorAll('[data-rs-del]').forEach((b) => { b.onclick = async () => { await Api.del(`/appointments/resource-schedules/${b.dataset.rsDel}`); await refreshResourceScheduleView(); }; });
  leaveList.innerHTML = leaves.length === 0 ? '<p>لا توجد إجازات مسجَّلة.</p>' : `
    <table><thead><tr><th>من</th><th>إلى</th><th>السبب</th><th></th></tr></thead><tbody>
      ${leaves.map((l) => `<tr><td>${new Date(l.starts_at).toLocaleString('ar-SA')}</td><td>${new Date(l.ends_at).toLocaleString('ar-SA')}</td><td>${pcDash(l.reason)}</td><td><button class="btn del-entry" data-rl-del="${l.id}">حذف</button></td></tr>`).join('')}
    </tbody></table>`;
  leaveList.querySelectorAll('[data-rl-del]').forEach((b) => { b.onclick = async () => { await Api.del(`/appointments/resource-leaves/${b.dataset.rlDel}`); await refreshResourceScheduleView(); }; });
}
