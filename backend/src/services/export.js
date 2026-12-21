const ExcelJS = require('exceljs');
const puppeteer = require('puppeteer-core');
const bridge = require('../electronBridge');

async function buildXlsxBuffer({ title, subtitle, columns, rows, company }) {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet(title.slice(0, 31) || 'تقرير');
  sheet.views = [{ rightToLeft: true }];
  const companyDisplayName = (company?.name && company.name !== 'منشأتي') ? company.name : 'هشامكو';
  if (company) {
    const companyRow = sheet.addRow([companyDisplayName]);
    sheet.mergeCells(companyRow.number, 1, companyRow.number, columns.length);
    companyRow.getCell(1).font = { bold: true, size: 13 };
    sheet.addRow([]);
  }
  if (subtitle) {
    const subtitleRow = sheet.addRow([subtitle]);
    sheet.mergeCells(subtitleRow.number, 1, subtitleRow.number, columns.length);
    subtitleRow.getCell(1).font = { italic: true, color: { argb: 'FF666666' } };
    sheet.addRow([]);
  }
  const headerRow = sheet.addRow(columns.map((c) => c.label));
  headerRow.font = { bold: true };
  headerRow.eachCell((cell) => { cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1EDE2' } }; });
  rows.forEach((r) => sheet.addRow(columns.map((c) => r[c.key])));
  sheet.columns.forEach((col) => { col.width = 20; });
  return workbook.xlsx.writeBuffer();
}

function escapeHtml(str) {
  return String(str ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function renderReportHtml({ title, subtitle, columns, rows, company }) {
  const logoHtml = company?.logo ? `<img src="${company.logo}" style="width:48px;height:48px;object-fit:cover;border-radius:8px;">` : '';
  const headCells = columns.map((c) => `<th>${escapeHtml(c.label)}</th>`).join('');
  const bodyRows = rows.map((r) => `<tr>${columns.map((c) => `<td>${escapeHtml(r[c.key])}</td>`).join('')}</tr>`).join('');
  return `<!DOCTYPE html>
<html lang="ar" dir="rtl"><head><meta charset="UTF-8">
<style>
  body{font-family:'Tajawal','Segoe UI',sans-serif; padding:24px; color:#1B1A17;}
  header{display:flex; align-items:center; gap:12px; border-bottom:2px solid #2C5A7A; padding-bottom:12px; margin-bottom:16px;}
  .company-name{font-weight:800; font-size:16px;}
  h1{font-size:16px; margin:0 0 4px 0;}
  .subtitle{color:#8A8375; font-size:12px; margin-bottom:16px;}
  table{width:100%; border-collapse:collapse; font-size:11.5px;}
  th,td{border:1px solid #DBD5C4; padding:6px 8px; text-align:right;}
  th{background:#F1EDE2; font-weight:700;}
</style></head>
<body>
  <header>${logoHtml}<div class="company-name">${escapeHtml((company?.name && company.name !== 'منشأتي') ? company.name : 'هشامكو')}</div></header>
  <h1>${escapeHtml(title)}</h1>
  ${subtitle ? `<div class="subtitle">${escapeHtml(subtitle)}</div>` : ''}
  <table><thead><tr>${headCells}</tr></thead><tbody>${bodyRows}</tbody></table>
</body></html>`;
}

async function buildPdfBuffer({ title, subtitle, columns, rows, company }) {
  const html = renderReportHtml({ title, subtitle, columns, rows, company });

  // Inside the Electron desktop build there is no separate Chromium to configure —
  // Electron already bundles one, so a hidden BrowserWindow (in the main process, via
  // electronBridge — this backend process itself has no Electron API) renders the PDF
  // itself (zero extra install weight, nothing to point CHROMIUM_PATH at on a Windows
  // PC). The dev/Docker/CLI path (plain `node src/server.js`, no Electron involved)
  // keeps using puppeteer-core against a configured Chromium/Chrome exactly as before.
  if (bridge.isAvailable()) {
    return bridge.printToPdf(html, {
      pageSize: 'A4',
      printBackground: true,
      margins: { marginType: 'custom', top: 0.4, bottom: 0.4, left: 0.3, right: 0.3 },
    });
  }

  const executablePath = process.env.CHROMIUM_PATH;
  if (!executablePath) throw new Error('CHROMIUM_PATH غير مُهيّأ على الخادم — تصدير PDF غير متاح');
  const browser = await puppeteer.launch({ executablePath, headless: true, args: ['--no-sandbox', '--disable-setuid-sandbox'] });
  try {
    const page = await browser.newPage();
    await page.setContent(html, { waitUntil: 'load' });
    const pdf = await page.pdf({ format: 'A4', printBackground: true, margin: { top: '15mm', bottom: '15mm', left: '10mm', right: '10mm' } });
    return pdf;
  } finally {
    await browser.close();
  }
}

module.exports = { buildXlsxBuffer, buildPdfBuffer };
