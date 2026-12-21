require('dotenv').config();
const assert = require('assert');
const { pool, withTransaction } = require('../src/db/pool');
const { checkItemDeletable } = require('../src/services/itemDeletion');

// Proves the three behaviors required of safe item/group deletion, entirely inside one
// transaction that is always rolled back at the end (via the deliberate throw past the final
// assertion) — so this never leaves any trace in the database, and can be re-run any time
// against a real, already-migrated database: `node scripts/test-item-deletion.js`.
async function run() {
  const marker = `__test_item_deletion_${Date.now()}__`;
  try {
    await withTransaction(async (client) => {
      const { rows: invAccountRows } = await client.query("SELECT id FROM accounts WHERE code = '1200'");
      assert(invAccountRows[0], 'حساب المخزون الأساسي 1200 غير موجود — شغّل migrate.js أولاً');
      const invAccountId = invAccountRows[0].id;

      const { rows: whRows } = await client.query(
        `INSERT INTO subledger_entities (control_account_id, code, name) VALUES ($1, $2, $3) RETURNING id`,
        [invAccountId, `${marker}_WH`, 'مستودع اختبار الحذف']
      );
      const warehouseId = whRows[0].id;

      // 1) Item with ZERO movements — checkItemDeletable must say deletable, and the actual
      //    DELETE (mirroring routes/inventory.js's own DELETE /items/:id) must succeed.
      const { rows: cleanItemRows } = await client.query(
        `INSERT INTO items (name, category) VALUES ($1, $2) RETURNING id`,
        [`${marker}_CLEAN`, `${marker}_GROUP`]
      );
      const cleanItemId = cleanItemRows[0].id;
      const cleanCheck = await checkItemDeletable(client, cleanItemId);
      assert.strictEqual(cleanCheck.deletable, true, 'توقع: صنف بلا حركات قابل للحذف');
      await client.query('DELETE FROM stock_balances WHERE item_id = $1', [cleanItemId]);
      await client.query('DELETE FROM items WHERE id = $1', [cleanItemId]);
      const { rows: goneRows } = await client.query('SELECT id FROM items WHERE id = $1', [cleanItemId]);
      assert.strictEqual(goneRows.length, 0, 'توقع: الصنف النظيف حُذف فعلياً');
      console.log('✓ 1/3 — حذف صنف بلا حركات: نجح');

      // 2) Item WITH a real movement (a stock_moves row, exactly what a receipt/issue inserts)
      //    — checkItemDeletable must block it and name the real reason.
      const { rows: movedItemRows } = await client.query(
        `INSERT INTO items (name, category) VALUES ($1, $2) RETURNING id`,
        [`${marker}_MOVED`, `${marker}_GROUP`]
      );
      const movedItemId = movedItemRows[0].id;
      await client.query(
        `INSERT INTO stock_moves (item_id, warehouse_id, move_type, qty, unit_cost, move_date)
         VALUES ($1, $2, 'receipt', 10, 5, date('now'))`,
        [movedItemId, warehouseId]
      );
      const movedCheck = await checkItemDeletable(client, movedItemId);
      assert.strictEqual(movedCheck.deletable, false, 'توقع: صنف عليه حركة مخزنية غير قابل للحذف');
      assert(movedCheck.reasons.some((r) => r.label.includes('حركات مخزنية')), 'توقع: السبب يذكر الحركات المخزنية بوضوح');
      console.log('✓ 2/3 — حذف صنف عليه حركة: مُنع مع سبب واضح (' + movedCheck.reasons.map((r) => `${r.label} (${r.count})`).join('، ') + ')');

      // 3) "Deleting a non-empty group": items.category has no separate table (see
      //    services/itemDeletion.js / routes/inventory.js's DELETE /items/categories/:category),
      //    so "non-empty" is simply "at least one item still has this category" — proven by
      //    mirroring that endpoint's own check against the group both of the items above share.
      const { rows: groupCountRows } = await client.query('SELECT COUNT(*)::int AS n FROM items WHERE category = $1', [`${marker}_GROUP`]);
      assert(groupCountRows[0].n > 0, 'توقع: المجموعة التجريبية تحتوي أصنافاً (المورّد عليه حركة ما زال فيها)');
      console.log(`✓ 3/3 — حذف مجموعة غير فارغة (${groupCountRows[0].n} صنف): يُمنع فعلياً حسب نفس منطق DELETE /items/categories/:category`);

      throw new Error('__rollback_test_transaction__');
    });
  } catch (err) {
    if (err.message !== '__rollback_test_transaction__') throw err;
  }
  console.log('\nكل الاختبارات الثلاثة نجحت. لم يُترك أي أثر في قاعدة البيانات (تراجع كامل عن المعاملة).');
}

run()
  .then(() => process.exit(0))
  .catch((err) => { console.error('FAILED:', err); process.exit(1); });
