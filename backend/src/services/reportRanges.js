// Shared period/date-range resolution for report routes (routes/reports.js and the
// reports-tree additions: reportsCustomers.js, reportsSuppliers.js, reportsInventory.js,
// reportsSales.js, reportsManagement.js) — extracted so every report can accept the same
// ?periodId=<fiscal year/month/quarter> shorthand without duplicating this logic per file.
const { pool } = require('../db/pool');

async function resolveRangeFromQuery(query) {
  if (query.periodId) {
    const { rows } = await pool.query('SELECT start_date, end_date FROM fiscal_periods WHERE id = $1', [query.periodId]);
    if (rows[0]) return { from: rows[0].start_date, to: rows[0].end_date };
  }
  return { from: query.from || null, to: query.to || null };
}

async function resolveAsOfFromQuery(query) {
  if (query.periodId) {
    const { rows } = await pool.query('SELECT end_date FROM fiscal_periods WHERE id = $1', [query.periodId]);
    if (rows[0]) return rows[0].end_date;
  }
  return query.asOf || null;
}

function shiftRangeOneYearBack({ from, to }) {
  const shift = (d) => {
    if (!d) return d;
    const dt = new Date(`${d}T00:00:00Z`);
    dt.setUTCFullYear(dt.getUTCFullYear() - 1);
    return dt.toISOString().slice(0, 10);
  };
  return { from: shift(from), to: shift(to) };
}

module.exports = { resolveRangeFromQuery, resolveAsOfFromQuery, shiftRangeOneYearBack };
