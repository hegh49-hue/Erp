const { pool, withTransaction } = require('../db/pool');
const { convertBranchOrdersToProduction } = require('./production');
const { computeBusinessDate } = require('./businessDay');

const CHECK_INTERVAL_MS = 60 * 1000;
let timer = null;

/**
 * Runs once a minute (cheap: one row read) and converts the day's approved branch orders into
 * a production order automatically once, at or after the admin-configured time — the same
 * action the "تحويل إلى أمر إنتاج" button performs manually. Guarded by
 * branch_order_last_auto_run_date so it only fires once per business day even though the check
 * itself repeats every minute.
 */
async function checkAndRun() {
  const { rows } = await pool.query('SELECT * FROM companies ORDER BY created_at LIMIT 1');
  const company = rows[0];
  if (!company || !company.branch_order_auto_convert) return;
  if (!company.production_source_warehouse_id || !company.production_target_warehouse_id) return;

  const today = computeBusinessDate(new Date(), company.business_day_start_hour ?? 6);
  if (company.branch_order_last_auto_run_date === today) return;

  const [h, m] = String(company.branch_order_auto_convert_time || '22:00').split(':').map(Number);
  const now = new Date();
  const nowMinutes = now.getUTCHours() * 60 + now.getUTCMinutes();
  const targetMinutes = (h || 0) * 60 + (m || 0);
  if (nowMinutes < targetMinutes) return;

  try {
    await withTransaction((client) => convertBranchOrdersToProduction(client, {
      date: today,
      sourceWarehouseId: company.production_source_warehouse_id,
      targetWarehouseId: company.production_target_warehouse_id,
      createdBy: null,
    }));
    console.log(`scheduler: auto-converted branch orders for ${today} into a production order`);
  } catch (err) {
    // Most commonly "no approved branch orders for today" — not an error worth crashing or
    // retrying every minute for; just skip today either way so it doesn't throw every minute.
    console.log(`scheduler: skipped auto-convert for ${today}: ${err.message}`);
  }
  await pool.query('UPDATE companies SET branch_order_last_auto_run_date = $1 WHERE id = $2', [today, company.id]);
}

function start() {
  if (timer) return;
  timer = setInterval(() => { checkAndRun().catch((err) => console.error('scheduler error:', err)); }, CHECK_INTERVAL_MS);
  checkAndRun().catch((err) => console.error('scheduler error:', err));
}

function stop() {
  if (timer) { clearInterval(timer); timer = null; }
}

module.exports = { start, stop };
