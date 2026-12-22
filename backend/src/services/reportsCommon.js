// Shared helpers for the reports-tree additions (reportsCustomers.js, reportsSuppliers.js,
// reportsInventory.js, reportsSales.js, reportsManagement.js). Computes balances for every
// subledger entity under a control account in ONE aggregate query (not N+1 accountBalance
// calls per row), for "أرصدة العملاء/الموردين" and the aging reports below.
async function getSubledgerBalances(client, { controlAccountId, asOf, activeOnly } = {}) {
  const { rows: accountRows } = await client.query('SELECT * FROM accounts WHERE id = $1', [controlAccountId]);
  const account = accountRows[0];
  const isDebitNormal = ['asset', 'expense'].includes(account?.type);
  const params = [controlAccountId];
  let dateFilter = 'TRUE';
  if (asOf) { params.push(asOf); dateFilter = `je.entry_date <= $${params.length}`; }
  let activeFilter = '';
  if (activeOnly) activeFilter = 'AND se.is_active';
  const { rows } = await client.query(
    `SELECT se.id, se.code, se.name, se.is_active, se.extra,
       COALESCE(SUM(${isDebitNormal ? 'jl.debit - jl.credit' : 'jl.credit - jl.debit'}), 0)::numeric AS balance,
       MAX(je.entry_date) AS last_movement_date
     FROM subledger_entities se
     LEFT JOIN journal_lines jl ON jl.entity_id = se.id AND jl.account_id = se.control_account_id AND ${dateFilter}
     LEFT JOIN journal_entries je ON je.id = jl.entry_id
     WHERE se.control_account_id = $1 ${activeFilter}
     GROUP BY se.id, se.code, se.name, se.is_active, se.extra
     ORDER BY se.name`,
    params
  );
  return rows.map((r) => ({ ...r, balance: Number(r.balance) }));
}

/** Simplified aging — the whole current balance is bucketed by the age of that entity's most
 * recent accounting movement, NOT by individual open invoices: this app has no open-item
 * (invoice-level payment matching) system, so there is no real per-invoice due date to bucket
 * by. This is a defensible, honest simplification (real dates, real balances — just a coarser
 * bucket than a full AR/AP aging report would give), and is labelled as such wherever it's
 * shown in the reports tree. */
function bucketAge(days) {
  if (days == null) return '0-30';
  if (days <= 30) return '0-30';
  if (days <= 60) return '31-60';
  if (days <= 90) return '61-90';
  if (days <= 120) return '91-120';
  return '120+';
}

async function getSubledgerAging(client, { controlAccountId, asOf }) {
  const asOfDate = asOf ? new Date(`${asOf}T00:00:00Z`) : new Date();
  const balances = await getSubledgerBalances(client, { controlAccountId, asOf, activeOnly: false });
  const buckets = { '0-30': 0, '31-60': 0, '61-90': 0, '91-120': 0, '120+': 0 };
  const rows = [];
  for (const b of balances) {
    if (Math.abs(b.balance) < 0.01) continue;
    const lastMove = b.last_movement_date ? new Date(`${b.last_movement_date}T00:00:00Z`) : null;
    const days = lastMove ? Math.floor((asOfDate - lastMove) / (1000 * 60 * 60 * 24)) : null;
    const bucket = bucketAge(days);
    buckets[bucket] += b.balance;
    rows.push({ id: b.id, code: b.code, name: b.name, balance: b.balance, lastMovementDate: b.last_movement_date, ageDays: days, bucket });
  }
  return { rows, buckets };
}

module.exports = { getSubledgerBalances, getSubledgerAging, bucketAge };
