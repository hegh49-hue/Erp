// Generic report-table engine — every report-tree leaf (frontend/js/reportsTree.js) that
// just needs "filters → table → totals → Excel/PDF export → print" calls renderGenericReport
// with a config instead of hand-writing its own markup. Reuses the existing
// renderExportButtons(containerId, dataProviderFn) convention (js/export.js) and the
// .printable-report CSS class (css/style.css) for printing.
let reportsFetchedPeriods = null;
async function fetchFiscalPeriodsForFilter() {
  if (reportsFetchedPeriods) return reportsFetchedPeriods;
  try {
    const years = await Api.get('/fiscal-years');
    const all = [];
    for (const y of years) {
      const periods = await Api.get(`/fiscal-years/${y.id}/periods`);
      periods.forEach((p) => all.push({ ...p, yearName: y.name }));
    }
    reportsFetchedPeriods = all;
  } catch { reportsFetchedPeriods = []; }
  return reportsFetchedPeriods;
}

function firstDayOfMonthISO() { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`; }

function reportFilterFieldHtml(f, idx) {
  const id = `rpFilter_${idx}`;
  if (f.type === 'period') {
    // requireDefault: this report's own backend math breaks on an open-ended (null) range
    // (e.g. cash-flow's opening-balance calc), so pre-fill the current month instead of
    // leaving "من/إلى" empty the way every other period-filtered report safely can.
    const defFrom = f.requireDefault ? firstDayOfMonthISO() : '';
    const defTo = f.requireDefault ? todayISO() : '';
    return `<div class="field"><label>الفترة المالية (اختياري)</label><select id="${id}"><option value="">—</option></select></div>
      <div class="field"><label>من</label><input type="date" id="${id}_from" value="${defFrom}"></div>
      <div class="field"><label>إلى</label><input type="date" id="${id}_to" value="${defTo}"></div>`;
  }
  if (f.type === 'date') return `<div class="field"><label>${escapeHtml(f.label)}</label><input type="date" id="${id}" value="${f.default || ''}"></div>`;
  if (f.type === 'number') return `<div class="field"><label>${escapeHtml(f.label)}</label><input type="number" id="${id}" value="${f.default ?? ''}"></div>`;
  if (f.type === 'select') return `<div class="field"><label>${escapeHtml(f.label)}</label><select id="${id}">${(f.options || []).map((o) => `<option value="${o.value}">${escapeHtml(o.label)}</option>`).join('')}</select></div>`;
  if (f.type === 'entityPicker') return `<div class="field"><label>${escapeHtml(f.label)}</label><select id="${id}"><option value="">اختر...</option></select></div>`;
  if (f.type === 'checkbox') return `<div class="field" style="flex:0 0 auto; align-self:flex-end;"><label><input type="checkbox" id="${id}"> ${escapeHtml(f.label)}</label></div>`;
  return '';
}

async function populateReportFilterField(f, idx) {
  const id = `rpFilter_${idx}`;
  if (f.type === 'period') {
    const periods = await fetchFiscalPeriodsForFilter();
    document.getElementById(id).innerHTML = '<option value="">—</option>' +
      periods.map((p) => `<option value="${p.id}">${escapeHtml(p.yearName)} — ${escapeHtml(p.name)}</option>`).join('');
  }
  if (f.type === 'entityPicker' && f.fetchOptions) {
    const options = await f.fetchOptions();
    document.getElementById(id).innerHTML = '<option value="">اختر...</option>' +
      options.map((o) => `<option value="${o.id}">${escapeHtml(o.name)}${o.code ? ' (' + escapeHtml(o.code) + ')' : ''}</option>`).join('');
  }
}

function readReportFilterValues(filters) {
  const values = {};
  filters.forEach((f, idx) => {
    const id = `rpFilter_${idx}`;
    if (f.type === 'period') {
      values.periodId = document.getElementById(id).value || undefined;
      values.from = document.getElementById(`${id}_from`).value || undefined;
      values.to = document.getElementById(`${id}_to`).value || undefined;
    } else if (f.type === 'checkbox') {
      values[f.key] = document.getElementById(id).checked;
    } else {
      values[f.key] = document.getElementById(id).value || undefined;
    }
  });
  return values;
}

let reportsLastExportData = null;

/** cfg = { title, description, groupId, available (default true), unavailableReason,
 *   filters: [...], load: async (filterValues) => ({ columns:[{key,label}], rows:[...],
 *   totals?: {label, values:{key:value}} }) }. `load` does the Api.get() call(s) itself and
 *   returns data already shaped for the table/export. */
async function renderGenericReport(containerId, cfg) {
  const container = document.getElementById(containerId);
  if (cfg.available === false) {
    container.innerHTML = `
      <div class="panel-header"><h2>${escapeHtml(cfg.title)}</h2></div>
      <div class="form-card">
        <p style="color:var(--muted); font-size:13px; line-height:1.9;">${escapeHtml(cfg.description || '')}</p>
        <div class="msg err" style="display:block;">⚠ غير متاح حالياً — ${escapeHtml(cfg.unavailableReason || 'لا توجد بيانات كافية لهذا التقرير في هذا الإصدار.')}</div>
      </div>`;
    return;
  }

  const filters = cfg.filters || [{ type: 'period' }];
  container.innerHTML = `
    <div class="panel-header"><h2>${escapeHtml(cfg.title)}</h2></div>
    ${cfg.description ? `<p style="color:var(--muted); font-size:12.5px; margin:-6px 0 12px 0;">${escapeHtml(cfg.description)}</p>` : ''}
    <div class="form-card">
      <div class="field-row" id="rpFiltersRow">${filters.map(reportFilterFieldHtml).join('')}</div>
      <div style="display:flex; gap:8px; align-items:center; margin-top:4px;">
        <button class="btn btn-blue" id="rpApplyBtn">تطبيق</button>
        <div id="rpExportButtons" style="display:flex; gap:8px;"></div>
        <button class="btn" id="rpPrintBtn">🖨 طباعة</button>
      </div>
    </div>
    <div class="printable-report">
      <div id="rpTableWrap"></div>
    </div>`;

  await Promise.all(filters.map((f, idx) => populateReportFilterField(f, idx)));

  async function runLoad() {
    const values = readReportFilterValues(filters);
    const wrap = document.getElementById('rpTableWrap');
    wrap.innerHTML = '<p style="color:var(--muted);">جارٍ التحميل...</p>';
    try {
      const result = await cfg.load(values);
      renderReportTable(wrap, cfg, result);
      reportsLastExportData = {
        title: cfg.title,
        subtitle: cfg.description || '',
        columns: result.columns,
        rows: result.rows,
      };
    } catch (err) {
      wrap.innerHTML = `<div class="msg err" style="display:block;">${escapeHtml(err.message)}</div>`;
      reportsLastExportData = null;
    }
  }

  document.getElementById('rpApplyBtn').onclick = runLoad;
  document.getElementById('rpPrintBtn').onclick = () => window.print();
  renderExportButtons('rpExportButtons', () => reportsLastExportData);
  await runLoad();
}

function renderReportTable(wrap, cfg, result) {
  const { columns, rows, totals } = result;
  if (!rows || rows.length === 0) {
    wrap.innerHTML = '<p style="color:var(--muted); text-align:center; padding:20px;">لا توجد بيانات ضمن هذه الفلاتر</p>';
    return;
  }
  const fmtCell = (col, val) => {
    if (val == null) return '';
    if (col.type === 'money') return money(val);
    if (col.type === 'pct') return Number(val).toFixed(1) + '%';
    return escapeHtml(String(val));
  };
  wrap.innerHTML = `
    <table>
      <thead><tr>${columns.map((c) => `<th>${escapeHtml(c.label)}</th>`).join('')}</tr></thead>
      <tbody>
        ${rows.map((r) => `<tr>${columns.map((c) => `<td class="${c.type === 'money' || c.type === 'pct' ? 'mono' : ''}">${fmtCell(c, r[c.key])}</td>`).join('')}</tr>`).join('')}
      </tbody>
      ${totals ? `<tfoot><tr><td><strong>${escapeHtml(totals.label || 'الإجمالي')}</strong></td>${columns.slice(1).map((c) => `<td class="mono"><strong>${totals.values[c.key] != null ? fmtCell(c, totals.values[c.key]) : ''}</strong></td>`).join('')}</tr></tfoot>` : ''}
    </table>`;
}
