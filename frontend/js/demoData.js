// بيانات تجريبية (طلب F) — تحميل/حذف، admin فقط. تأكيد مزدوج حقيقي لكلا الفعلين (خطوة أولى
// تعرض تحذيراً، خطوة ثانية منفصلة تُنفِّذ فعلياً — وللحذف تحديداً كتابة كلمة "حذف" صراحةً قبل
// تفعيل زر التأكيد، لأنه أخطر من التحميل).
function demoDataCountsHtml(counts) {
  const nonZero = Object.entries(counts).filter(([, n]) => n > 0);
  if (nonZero.length === 0) return '<p style="color:var(--muted); font-size:13px;">لا توجد بيانات تجريبية محمَّلة حالياً.</p>';
  return `<table style="font-size:12.5px;"><tbody>${nonZero.map(([t, n]) => `<tr><td>${escapeHtml(t)}</td><td class="mono">${n}</td></tr>`).join('')}</tbody></table>`;
}

async function refreshDemoDataStatus() {
  const box = document.getElementById('demoDataStatusBox');
  try {
    const status = await Api.get('/demo-data/status');
    box.innerHTML = `
      <div class="msg ${status.hasRealData ? 'err' : 'ok'}" style="display:block;">
        ${status.hasRealData ? '⚠ توجد بيانات حقيقية (فواتير فعلية) في النظام — التحميل يتطلب تأكيداً إضافياً.' : '✓ لا توجد بيانات حقيقية بعد.'}
      </div>
      <div style="margin-top:8px;">${demoDataCountsHtml(status.demoCounts)}</div>`;
    return status;
  } catch (err) {
    box.innerHTML = `<div class="msg err" style="display:block;">${escapeHtml(err.message)}</div>`;
    return null;
  }
}

async function renderDemoDataPanel() {
  await refreshDemoDataStatus();

  document.getElementById('demoDataLoadStepBtn').onclick = () => {
    document.getElementById('demoDataLoadConfirmBox').style.display = 'block';
  };
  document.getElementById('demoDataLoadCancelBtn').onclick = () => {
    document.getElementById('demoDataLoadConfirmBox').style.display = 'none';
  };
  document.getElementById('demoDataLoadConfirmBtn').onclick = async () => {
    const templates = Array.from(document.querySelectorAll('.demoTplCheck:checked')).map((el) => el.value);
    const msg = document.getElementById('demoDataLoadMsg');
    if (templates.length === 0) { msg.className = 'msg err'; msg.textContent = 'اختر قالباً واحداً على الأقل'; msg.style.display = 'block'; return; }
    const btn = document.getElementById('demoDataLoadConfirmBtn');
    btn.disabled = true; btn.textContent = 'جارٍ التحميل... (قد يستغرق دقيقة)';
    try {
      const result = await Api.post('/demo-data/load', { templates, confirm: true });
      msg.className = 'msg ok';
      msg.textContent = `✓ تم التحميل. نسخة احتياطية: ${result.backup.path}. تم وسم: ${Object.entries(result.tagged).filter(([, n]) => n > 0).map(([t, n]) => `${t}=${n}`).join('، ')}`;
      msg.style.display = 'block';
      document.getElementById('demoDataLoadConfirmBox').style.display = 'none';
      await refreshDemoDataStatus();
    } catch (err) {
      msg.className = 'msg err'; msg.textContent = err.message; msg.style.display = 'block';
    } finally {
      btn.disabled = false; btn.textContent = 'تأكيد التحميل';
    }
  };

  document.getElementById('demoDataDeleteStepBtn').onclick = () => {
    document.getElementById('demoDataDeleteConfirmBox').style.display = 'block';
  };
  document.getElementById('demoDataDeleteCancelBtn').onclick = () => {
    document.getElementById('demoDataDeleteConfirmBox').style.display = 'none';
    document.getElementById('demoDataDeleteTypeConfirm').value = '';
    document.getElementById('demoDataDeleteConfirmBtn').disabled = true;
  };
  document.getElementById('demoDataDeleteTypeConfirm').addEventListener('input', (e) => {
    document.getElementById('demoDataDeleteConfirmBtn').disabled = e.target.value.trim() !== 'حذف';
  });
  document.getElementById('demoDataDeleteConfirmBtn').onclick = async () => {
    const msg = document.getElementById('demoDataDeleteMsg');
    const btn = document.getElementById('demoDataDeleteConfirmBtn');
    btn.disabled = true; btn.textContent = 'جارٍ الحذف...';
    try {
      const result = await Api.post('/demo-data/delete', { confirm: true });
      msg.className = 'msg ok';
      msg.textContent = `✓ تم حذف كل البيانات التجريبية. نسخة احتياطية قبل الحذف: ${result.backup.path}`;
      msg.style.display = 'block';
      document.getElementById('demoDataDeleteConfirmBox').style.display = 'none';
      document.getElementById('demoDataDeleteTypeConfirm').value = '';
      await refreshDemoDataStatus();
    } catch (err) {
      msg.className = 'msg err'; msg.textContent = err.message; msg.style.display = 'block';
    } finally {
      btn.textContent = 'تأكيد الحذف';
    }
  };
}
