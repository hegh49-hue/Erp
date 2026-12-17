// Fiscal years & periods: generation, lock enforcement, and year-end closing. A date not
// covered by any fiscal year row is never treated as locked — this feature is purely
// additive, so every existing install (with zero fiscal_years rows until an admin creates
// one) keeps working exactly as before.
const { ApiError } = require('../middleware/asyncHandler');
const { postJournalEntry, accountBalance } = require('./accounting');

const MONTH_NAMES_AR = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
const QUARTER_NAMES_AR = ['الفصل الأول', 'الفصل الثاني', 'الفصل الثالث', 'الفصل الرابع'];

function toUtcDate(dateStr) { return new Date(`${dateStr}T00:00:00Z`); }
function toDateStr(d) { return d.toISOString().slice(0, 10); }
/** One day before `dateStr`, as a date string — used to build the end_date of a period that
 * ends the day before the next one starts (month/quarter boundaries never overlap). */
function dayBefore(dateStr) {
  const d = toUtcDate(dateStr);
  d.setUTCDate(d.getUTCDate() - 1);
  return toDateStr(d);
}
function addMonthsUTC(dateStr, n) {
  const d = toUtcDate(dateStr);
  d.setUTCMonth(d.getUTCMonth() + n);
  return toDateStr(d);
}

/** Generates 12 month periods + 4 quarter periods spanning [startDate, endDate) for a
 * fiscal year that already exists as a row — called right after INSERT INTO fiscal_years.
 * Works for a non-calendar fiscal year (any start month) since it only ever adds whole
 * months to the year's own start_date, never assumes January. */
async function generatePeriodsForYear(client, { fiscalYearId, startDate }) {
  const monthStarts = Array.from({ length: 12 }, (_, i) => addMonthsUTC(startDate, i));
  for (let m = 0; m < 12; m++) {
    const periodStart = monthStarts[m];
    const periodEnd = dayBefore(monthStarts[m + 1] ?? addMonthsUTC(startDate, 12));
    await client.query(
      `INSERT INTO fiscal_periods (fiscal_year_id, period_type, seq, name, start_date, end_date)
       VALUES ($1,'month',$2,$3,$4,$5)`,
      [fiscalYearId, m + 1, `${MONTH_NAMES_AR[new Date(`${periodStart}T00:00:00Z`).getUTCMonth()]} ${periodStart.slice(0, 4)}`, periodStart, periodEnd]
    );
  }
  for (let q = 0; q < 4; q++) {
    const periodStart = monthStarts[q * 3];
    const periodEnd = dayBefore(monthStarts[q * 3 + 3] ?? addMonthsUTC(startDate, 12));
    await client.query(
      `INSERT INTO fiscal_periods (fiscal_year_id, period_type, seq, name, start_date, end_date)
       VALUES ($1,'quarter',$2,$3,$4,$5)`,
      [fiscalYearId, q + 1, `${QUARTER_NAMES_AR[q]} ${periodStart.slice(0, 4)}`, periodStart, periodEnd]
    );
  }
}

/** Creates a fiscal year (12 months + 4 quarters) in one call — start/end dates are computed
 * from the company's fiscal_year_start_month unless explicit dates are given. */
async function createFiscalYear(client, { name, startDate, endDate }) {
  const computedEnd = endDate || dayBefore(addMonthsUTC(startDate, 12));
  const { rows } = await client.query(
    `INSERT INTO fiscal_years (name, start_date, end_date) VALUES ($1,$2,$3) RETURNING *`,
    [name, startDate, computedEnd]
  );
  const year = rows[0];
  await generatePeriodsForYear(client, { fiscalYearId: year.id, startDate });
  return year;
}

/** Bootstraps the very first fiscal year (12 months + 4 quarters) on an install that has
 * none at all yet, covering today's date according to the company's own
 * fiscal_year_start_month — so the login screen's "السنة المالية" dropdown always has
 * something sensible to offer without an admin having to find and use the settings screen
 * first. A no-op the moment ANY fiscal year row exists (including a later one someone
 * deliberately created without a current one — this never second-guesses that). */
async function ensureCurrentFiscalYear(client) {
  const { rows: existing } = await client.query('SELECT COUNT(*) AS n FROM fiscal_years');
  if (Number(existing[0].n) > 0) return null;

  const { rows: companyRows } = await client.query('SELECT fiscal_year_start_month FROM companies ORDER BY created_at LIMIT 1');
  const startMonth = companyRows[0]?.fiscal_year_start_month || 1;

  const now = new Date();
  const todayUtc = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  let startYear = todayUtc.getUTCFullYear();
  let startDate = toDateStr(new Date(Date.UTC(startYear, startMonth - 1, 1)));
  // If this calendar year's own start-month date is still in the future, today actually
  // falls inside the fiscal year that began the PREVIOUS calendar year instead.
  if (toUtcDate(startDate).getTime() > todayUtc.getTime()) {
    startYear -= 1;
    startDate = toDateStr(new Date(Date.UTC(startYear, startMonth - 1, 1)));
  }
  const name = startMonth === 1 ? String(startYear) : `${startYear}/${startYear + 1}`;
  return createFiscalYear(client, { name, startDate });
}

/** The month period and quarter period (if any) covering `date`, plus their fiscal year. */
async function resolvePeriodsForDate(client, date) {
  const { rows } = await client.query(
    `SELECT fp.*, fy.name AS fiscal_year_name, fy.status AS fiscal_year_status
     FROM fiscal_periods fp JOIN fiscal_years fy ON fy.id = fp.fiscal_year_id
     WHERE fp.start_date <= $1 AND fp.end_date >= $1`,
    [date]
  );
  return {
    month: rows.find((r) => r.period_type === 'month') || null,
    quarter: rows.find((r) => r.period_type === 'quarter') || null,
  };
}

/** Throws a clear 409 if `date` falls inside a locked (closed) month or quarter, or inside a
 * closed fiscal year. A date outside every fiscal year ever defined is never locked — this
 * keeps the feature fully backward-compatible for installs that haven't set up fiscal years
 * at all, or for dates before/after the years anyone bothered to define. */
async function assertPeriodOpen(client, date) {
  if (!date) return;
  const { month, quarter } = await resolvePeriodsForDate(client, date);
  const locked = [month, quarter].find((p) => p && (p.status === 'closed' || p.fiscal_year_status === 'closed'));
  if (locked) {
    throw new ApiError(409, `لا يمكن الإضافة أو التعديل بتاريخ ${date} — ${locked.period_type === 'month' ? 'الشهر' : 'الفصل'} "${locked.name}" مقفل. افتحه من الإعدادات ← عام ← السنوات المالية والفترات إن كان ذلك مقصوداً.`);
  }
}

async function lockPeriod(client, { periodId, lockedBy }) {
  const { rows } = await client.query('UPDATE fiscal_periods SET status = $1, closed_at = $2, closed_by = $3 WHERE id = $4 AND status = $5 RETURNING *',
    ['closed', new Date().toISOString(), lockedBy, periodId, 'open']);
  if (!rows[0]) throw new ApiError(404, 'الفترة غير موجودة أو مقفلة مسبقاً');
  return rows[0];
}
async function unlockPeriod(client, { periodId }) {
  const { rows } = await client.query('UPDATE fiscal_periods SET status = $1, closed_at = NULL, closed_by = NULL WHERE id = $2 AND status = $3 RETURNING *',
    ['open', periodId, 'closed']);
  if (!rows[0]) throw new ApiError(404, 'الفترة غير موجودة أو مفتوحة مسبقاً');
  return rows[0];
}

/** Year-end closing: posts ONE balanced journal entry (dated the year's last day) that debits
 * every revenue account and credits every expense account for exactly what THAT YEAR earned/
 * spent (never lifetime-cumulative, so closing year 2 after year 1 is already closed only
 * zeroes year 2's own slice), netting the difference to account 3100 (الأرباح المرحلة —
 * equity_move_type='retainedEarnings'). The entry carries source_type='year_closing' so
 * reports.js's income-statement queries can exclude it when they ask "how did this year do"
 * (otherwise closing would reset every account's own revenue/expense reading to zero even
 * for date ranges exactly covering the year it describes).
 *
 * Re-closing: if this year was already closed once and was explicitly re-opened to fix
 * something, the old closing entry (fiscal_years.closing_entry_id) is deleted and replaced
 * with a fresh one reflecting the corrected totals — this is what makes opening balances for
 * the following year "update" rather than go stale (see accountBalance/incomeStatement's
 * cumulative-since-inception model in accounting.js/reports.js: nothing else needs an actual
 * "opening balance" row, since every balance-sheet account's balance is already the running
 * total of all its postings forever, automatically carrying forward with no separate step).
 */
async function closeFiscalYear(client, { fiscalYearId, closedBy }) {
  const { rows: yearRows } = await client.query('SELECT * FROM fiscal_years WHERE id = $1', [fiscalYearId]);
  const year = yearRows[0];
  if (!year) throw new ApiError(404, 'السنة المالية غير موجودة');
  if (year.status === 'closed') throw new ApiError(409, 'هذه السنة مقفلة مسبقاً — افتحها أولاً إن كنت تريد إعادة الإقفال بعد تعديل');

  if (year.closing_entry_id) {
    // Null the reference first — fiscal_years.closing_entry_id is itself a foreign key into
    // journal_entries, so deleting that row while this one still points to it would violate
    // the constraint.
    await client.query('UPDATE fiscal_years SET closing_entry_id = NULL WHERE id = $1', [fiscalYearId]);
    await client.query('DELETE FROM journal_entries WHERE id = $1', [year.closing_entry_id]);
  }

  const { rows: accounts } = await client.query("SELECT id, code, name, type FROM accounts WHERE type IN ('revenue','expense') AND is_active");
  const lines = [];
  let totalRevenue = 0, totalExpense = 0;
  for (const a of accounts) {
    const { debit, credit } = await accountBalance(client, { accountId: a.id, from: year.start_date, to: year.end_date, excludeSourceTypes: ['year_closing'] });
    const net = a.type === 'revenue' ? (credit - debit) : (debit - credit);
    if (Math.abs(net) < 0.005) continue;
    if (a.type === 'revenue') { lines.push({ accountId: a.id, debit: net, credit: 0 }); totalRevenue += net; }
    else { lines.push({ accountId: a.id, debit: 0, credit: net }); totalExpense += net; }
  }
  const netIncome = totalRevenue - totalExpense;
  if (lines.length === 0) {
    // Nothing to close (no revenue/expense activity this year) — still mark the year closed.
    const { rows: closedYearRows } = await client.query(
      'UPDATE fiscal_years SET status = $1, closed_at = $2, closed_by = $3, closing_entry_id = NULL WHERE id = $4 RETURNING *',
      ['closed', new Date().toISOString(), closedBy, fiscalYearId]
    );
    await client.query("UPDATE fiscal_periods SET status = 'closed', closed_at = $1, closed_by = $2 WHERE fiscal_year_id = $3 AND status = 'open'",
      [new Date().toISOString(), closedBy, fiscalYearId]);
    return { year: closedYearRows[0], netIncome: 0, closingEntry: null };
  }
  const { rows: retainedRows } = await client.query("SELECT id FROM accounts WHERE equity_move_type = 'retainedEarnings' LIMIT 1");
  if (!retainedRows[0]) throw new ApiError(500, 'لا يوجد حساب "الأرباح المرحلة" في شجرة الحسابات');
  if (netIncome > 0) lines.push({ accountId: retainedRows[0].id, debit: 0, credit: netIncome });
  else if (netIncome < 0) lines.push({ accountId: retainedRows[0].id, debit: -netIncome, credit: 0 });

  const closingEntry = await postJournalEntry(client, {
    entryDate: year.end_date,
    description: `قيد إقفال نهاية السنة المالية ${year.name}`,
    sourceType: 'year_closing',
    sourceId: fiscalYearId,
    createdBy: closedBy,
    lines,
  });

  const { rows: closedYearRows } = await client.query(
    'UPDATE fiscal_years SET status = $1, closed_at = $2, closed_by = $3, closing_entry_id = $4 WHERE id = $5 RETURNING *',
    ['closed', new Date().toISOString(), closedBy, closingEntry.id, fiscalYearId]
  );
  await client.query("UPDATE fiscal_periods SET status = 'closed', closed_at = $1, closed_by = $2 WHERE fiscal_year_id = $3 AND status = 'open'",
    [new Date().toISOString(), closedBy, fiscalYearId]);

  return { year: closedYearRows[0], netIncome, closingEntry };
}

/** Re-opens a closed fiscal year (and its periods) so entries can be corrected before a
 * fresh closeFiscalYear() call — does NOT delete the old closing entry by itself; the next
 * closeFiscalYear() call does that as its first step. */
async function reopenFiscalYear(client, { fiscalYearId }) {
  const { rows } = await client.query('UPDATE fiscal_years SET status = $1, closed_at = NULL, closed_by = NULL WHERE id = $2 AND status = $3 RETURNING *',
    ['open', fiscalYearId, 'closed']);
  if (!rows[0]) throw new ApiError(404, 'السنة غير موجودة أو مفتوحة مسبقاً');
  await client.query("UPDATE fiscal_periods SET status = 'open', closed_at = NULL, closed_by = NULL WHERE fiscal_year_id = $1", [fiscalYearId]);
  return rows[0];
}

/** For the balance sheet's "net income to date" figure: net income since inception is wrong
 * once any year has been closed (that year's P&L is already folded into retained earnings
 * via its closing entry), so the floor becomes the most recently closed year's end date
 * instead of "the beginning of time". Returns null when nothing is closed yet (unchanged,
 * pre-existing behavior). */
function dayAfter(dateStr) {
  const d = toUtcDate(dateStr);
  d.setUTCDate(d.getUTCDate() + 1);
  return toDateStr(d);
}
async function netIncomeFloorDate(client, asOf) {
  const { rows } = await client.query(
    "SELECT MAX(end_date) AS d FROM fiscal_years WHERE status = 'closed' AND end_date <= $1",
    [asOf || '9999-12-31']
  );
  // The day AFTER the closed year's last day — using the end_date itself as an inclusive
  // ">=" floor would double-count that one closing day's own real revenue/expense entries
  // (on top of them already being folded into retained earnings by the closing entry).
  return rows[0]?.d ? dayAfter(rows[0].d) : null;
}

module.exports = {
  createFiscalYear, ensureCurrentFiscalYear, generatePeriodsForYear, resolvePeriodsForDate, assertPeriodOpen,
  lockPeriod, unlockPeriod, closeFiscalYear, reopenFiscalYear, netIncomeFloorDate,
};
