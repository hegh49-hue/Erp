// المستخدمون والصلاحيات settings leaf "السنوات المالية والفترات" — create fiscal years,
// lock/unlock individual months or quarters, run (or re-run, after fixing entries) the
// year-end closing process. See backend src/services/fiscalPeriods.js for the accounting
// behind this (closing posts one journal entry moving the year's own revenue/expense into
// retained earnings — opening balances for every other account carry forward automatically,
// with nothing to do here, since this app's balance-sheet accounts are already cumulative).

const FY_STATUS_LABELS = { open: 'مفتوحة', closed: 'مقفلة' };
const FY_PERIOD_TYPE_LABELS = { month: 'شهر', quarter: 'فصل' };

async function renderFiscalYearsPanel() {
  const company = await Api.get('/settings/company').catch(() => null);
  if (company) {
    document.getElementById('fyStartMonth').value = company.fiscal_year_start_month || 1;
    document.getElementById('fyShowAtLogin').checked = !!company.login_show_fiscal_year;
  }
  await renderFiscalYearsList();
}

document.getElementById('fySaveSettingsBtn').addEventListener('click', async () => {
  const msg = document.getElementById('fySettingsMsg');
  msg.style.display = 'none';
  try {
    const company = await Api.get('/settings/company');
    await Api.put('/settings/company', {
      name: company.name, vatNumber: company.vat_number, phone: company.phone, address: company.address, logo: company.logo,
      businessDayStartHour: company.business_day_start_hour,
      fiscalYearStartMonth: Number(document.getElementById('fyStartMonth').value),
      loginShowFiscalYear: document.getElementById('fyShowAtLogin').checked,
    });
    msg.className = 'msg ok'; msg.textContent = '✓ تم الحفظ'; msg.style.display = 'block';
  } catch (err) { msg.className = 'msg err'; msg.textContent = err.message; msg.style.display = 'block'; }
});

document.getElementById('fyCreateBtn').addEventListener('click', async () => {
  const name = document.getElementById('fyNewName').value.trim();
  const startDate = document.getElementById('fyNewStart').value;
  const msg = document.getElementById('fyCreateMsg');
  msg.style.display = 'none';
  if (!name || !startDate) { msg.className = 'msg err'; msg.textContent = 'الاسم وتاريخ البداية مطلوبان'; msg.style.display = 'block'; return; }
  try {
    await Api.post('/fiscal-years', { name, startDate });
    document.getElementById('fyNewName').value = ''; document.getElementById('fyNewStart').value = '';
    msg.className = 'msg ok'; msg.textContent = '✓ تم إنشاء السنة المالية وتوليد فتراتها (12 شهراً + 4 فصول)'; msg.style.display = 'block';
    await renderFiscalYearsList();
  } catch (err) { msg.className = 'msg err'; msg.textContent = err.message; msg.style.display = 'block'; }
});

async function renderFiscalYearsList() {
  const wrap = document.getElementById('fyYearsList');
  wrap.innerHTML = '<div class="empty-note">جارٍ التحميل...</div>';
  const years = await Api.get('/fiscal-years');
  if (years.length === 0) { wrap.innerHTML = '<div class="empty-note">لا توجد سنوات مالية بعد — أنشئ واحدة أعلاه</div>'; return; }
  wrap.innerHTML = '';
  for (const year of years) {
    const card = document.createElement('div');
    card.className = 'form-card';
    card.style.maxWidth = '720px';
    card.innerHTML = `
      <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:10px;">
        <div><b>${escapeHtml(year.name)}</b> <span style="font-size:12px; color:var(--muted);">(${year.start_date} → ${year.end_date})</span>
          <span class="badge${year.status === 'closed' ? '' : ' warn'}">${FY_STATUS_LABELS[year.status]}</span>
        </div>
        <div style="display:flex; gap:8px;">
          ${year.status === 'open'
            ? `<button class="btn btn-blue btn-sm fy-close-btn">إقفال السنة نهائياً</button>`
            : `<button class="btn btn-outline btn-sm fy-reopen-btn">فتح السنة لتعديل قيودها</button>`}
        </div>
      </div>
      <table style="margin-top:0;"><thead><tr><th>الفترة</th><th>من</th><th>إلى</th><th>الحالة</th><th></th></tr></thead><tbody class="fy-periods-body"><tr><td colspan="5" class="empty-note">جارٍ التحميل...</td></tr></tbody></table>
    `;
    wrap.appendChild(card);

    card.querySelector('.fy-close-btn')?.addEventListener('click', async () => {
      if (!confirm(`إقفال السنة المالية "${year.name}" نهائياً؟\n\nسيُرحَّل صافي الدخل إلى حساب "الأرباح المرحلة" عبر قيد إقفال، وتُقفل كل فتراتها (الأشهر والفصول) تلقائياً. يمكنك فتحها لاحقاً لتصحيح قيد ثم إعادة الإقفال إن احتجت.`)) return;
      try {
        const result = await Api.post(`/fiscal-years/${year.id}/close`, {});
        alert(`تم الإقفال — صافي الدخل المُرحَّل: ${money(result.netIncome)}`);
        renderFiscalYearsList();
      } catch (err) { alert(err.message); }
    });
    card.querySelector('.fy-reopen-btn')?.addEventListener('click', async () => {
      if (!confirm(`فتح السنة المالية "${year.name}" مجدداً؟\n\nستُفتح كل فتراتها (يمكنك إقفال أشهر/فصول بعينها لاحقاً). بعد تصحيح أي قيود، أعد الإقفال لتحديث الترحيل إلى الأرباح المرحلة.`)) return;
      try {
        await Api.post(`/fiscal-years/${year.id}/reopen`, {});
        renderFiscalYearsList();
      } catch (err) { alert(err.message); }
    });

    const periods = await Api.get(`/fiscal-years/${year.id}/periods`);
    const body = card.querySelector('.fy-periods-body');
    body.innerHTML = '';
    periods.forEach((p) => {
      const tr = document.createElement('tr');
      tr.innerHTML = `<td>${FY_PERIOD_TYPE_LABELS[p.period_type]} — ${escapeHtml(p.name)}</td><td class="mono">${p.start_date}</td><td class="mono">${p.end_date}</td>
        <td><span class="badge${p.status === 'closed' ? '' : ' warn'}">${FY_STATUS_LABELS[p.status]}</span></td><td></td>`;
      const actionTd = tr.lastElementChild;
      const btn = document.createElement('button');
      btn.className = 'btn btn-outline btn-sm';
      btn.textContent = p.status === 'open' ? 'قفل' : 'فتح';
      btn.disabled = year.status === 'closed';
      btn.title = year.status === 'closed' ? 'افتح السنة أولاً' : '';
      btn.onclick = async () => {
        try {
          await Api.post(`/fiscal-years/periods/${p.id}/${p.status === 'open' ? 'lock' : 'unlock'}`, {});
          renderFiscalYearsList();
        } catch (err) { alert(err.message); }
      };
      actionTd.appendChild(btn);
      body.appendChild(tr);
    });
  }
}
