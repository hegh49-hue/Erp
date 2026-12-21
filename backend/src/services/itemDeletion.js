// Shared with routes/inventory.js's DELETE /items/:id and POST /items/bulk-delete, and with
// scripts/test-item-deletion.js (the automated proof that deletion is actually safe) — kept
// as its own service so the check can be exercised directly without going through HTTP.
//
// Every table that references an item — covers invoices, purchases/receipts (stock_moves' own
// 'receipt' move type), opening balance (also a stock_moves 'receipt'), counts, transfers,
// recipes (as either a component or the output), branch orders, production orders,
// reservations, and a supplier's catalog of items it supplies. If none of these has a single
// row, the item has genuinely never been touched and hard deletion is safe.
const ITEM_MOVEMENT_SOURCES = [
  { table: 'stock_moves', column: 'item_id', label: 'حركات مخزنية (استلام/صرف/تحويل/تسوية)' },
  { table: 'pos_invoice_lines', column: 'item_id', label: 'فواتير بيع' },
  { table: 'stock_count_lines', column: 'item_id', label: 'جرد مخزون' },
  { table: 'stock_transfer_lines', column: 'item_id', label: 'تحويلات بين المستودعات' },
  { table: 'bom_lines', column: 'component_item_id', label: 'وصفة تصنيع (كمكوّن)' },
  { table: 'boms', column: 'output_item_id', label: 'وصفة تصنيع (كصنف ناتج)' },
  { table: 'branch_order_lines', column: 'item_id', label: 'طلبات فروع' },
  { table: 'production_order_lines', column: 'item_id', label: 'أوامر إنتاج' },
  { table: 'reservation_lines', column: 'item_id', label: 'حجوزات عملاء' },
  { table: 'reservation_loaned_items', column: 'item_id', label: 'أصناف مُعارة ضمن حجوزات' },
  { table: 'supplier_items', column: 'item_id', label: 'مرتبط بكتالوج مورّد' },
];

async function checkItemDeletable(client, itemId) {
  const reasons = [];
  for (const src of ITEM_MOVEMENT_SOURCES) {
    const { rows } = await client.query(`SELECT COUNT(*)::int AS n FROM ${src.table} WHERE ${src.column} = $1`, [itemId]);
    if (rows[0].n > 0) reasons.push({ label: src.label, count: rows[0].n });
  }
  return { deletable: reasons.length === 0, reasons };
}

module.exports = { checkItemDeletable, ITEM_MOVEMENT_SOURCES };
