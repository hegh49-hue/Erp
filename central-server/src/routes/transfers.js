const express = require('express');
const { pool, withTransaction } = require('../db/pool');
const { asyncHandler, ApiError } = require('../middleware/asyncHandler');
const { requireRole } = require('../middleware/auth');
const { getInventoryControlAccount, getStockBalance, issueStock, receiveStock } = require('../services/inventory');
const { postJournalEntry } = require('../services/accounting');

const router = express.Router();
router.use(requireRole('admin'));

// Loading a rep (point 2): a stock transfer from the factory's warehouse into the rep's van
// warehouse — identical pattern to the desktop app's own POST /inventory/transfers.
router.get('/', asyncHandler(async (req, res) => {
  const { rows: transfers } = await pool.query(
    `SELECT t.*, fw.name AS from_warehouse_name, tw.name AS to_warehouse_name
     FROM stock_transfers t
     JOIN subledger_entities fw ON fw.id = t.from_warehouse_id
     JOIN subledger_entities tw ON tw.id = t.to_warehouse_id
     ORDER BY t.transfer_date DESC, t.created_at DESC`
  );
  const { rows: lines } = await pool.query(
    `SELECT tl.*, i.name AS item_name FROM stock_transfer_lines tl JOIN items i ON i.id = tl.item_id`
  );
  const byTransfer = new Map();
  for (const l of lines) {
    if (!byTransfer.has(l.transfer_id)) byTransfer.set(l.transfer_id, []);
    byTransfer.get(l.transfer_id).push(l);
  }
  res.json(transfers.map((t) => ({ ...t, lines: byTransfer.get(t.id) || [] })));
}));

router.post('/', asyncHandler(async (req, res) => {
  const { fromWarehouseId, toWarehouseId, date, note, lines } = req.body;
  if (!fromWarehouseId || !toWarehouseId) throw new ApiError(400, 'المستودع المصدر والوجهة مطلوبان');
  if (fromWarehouseId === toWarehouseId) throw new ApiError(400, 'لا يمكن التحويل لنفس المستودع');
  if (!Array.isArray(lines) || lines.length === 0) throw new ApiError(400, 'أضف صنفاً واحداً على الأقل للتحويل');

  const result = await withTransaction(async (client) => {
    const invAccount = await getInventoryControlAccount(client);
    const moveDate = date || new Date().toISOString().slice(0, 10);
    const { rows: transferRows } = await client.query(
      `INSERT INTO stock_transfers (transfer_date, from_warehouse_id, to_warehouse_id, note, created_by)
       VALUES ($1,$2,$3,$4,$5) RETURNING *`,
      [moveDate, fromWarehouseId, toWarehouseId, note || null, req.user.id]
    );
    const transfer = transferRows[0];
    let totalValue = 0;
    for (const line of lines) {
      const qty = Number(line.qty);
      if (!(qty > 0)) throw new ApiError(400, 'كمية غير صحيحة ضمن سطور التحويل');
      const fromBalance = await getStockBalance(client, line.itemId, fromWarehouseId);
      if (Number(fromBalance.qty) < qty) throw new ApiError(400, 'الكمية غير كافية بالمستودع المصدر للصنف');
      const unitCost = Number(fromBalance.avg_cost);
      await issueStock(client, {
        itemId: line.itemId, warehouseId: fromWarehouseId, qty, moveDate,
        note: 'تحويل صادر - تحميل مندوب', refType: 'transfer', refId: transfer.id, createdBy: req.user.id,
      });
      await receiveStock(client, {
        itemId: line.itemId, warehouseId: toWarehouseId, qty, unitCost, moveDate,
        note: 'تحويل وارد - تحميل مندوب', refType: 'transfer', refId: transfer.id, createdBy: req.user.id,
      });
      await client.query(
        `INSERT INTO stock_transfer_lines (transfer_id, item_id, qty, unit_cost) VALUES ($1,$2,$3,$4)`,
        [transfer.id, line.itemId, qty, unitCost]
      );
      totalValue += qty * unitCost;
    }

    let entry = null;
    if (totalValue > 0) {
      entry = await postJournalEntry(client, {
        entryDate: moveDate,
        description: note || 'تحميل مندوب - تحويل مخزون',
        sourceType: 'rep_load',
        sourceId: transfer.id,
        createdBy: req.user.id,
        lines: [
          { accountId: invAccount.id, debit: totalValue, credit: 0, entityId: toWarehouseId },
          { accountId: invAccount.id, debit: 0, credit: totalValue, entityId: fromWarehouseId },
        ],
      });
      await client.query('UPDATE stock_transfers SET journal_entry_id = $1 WHERE id = $2', [entry.id, transfer.id]);
    }
    return { ...transfer, journal_entry_id: entry?.id || null, totalValue };
  });
  res.status(201).json(result);
}));

module.exports = router;
