const express = require('express');
const { pool, withTransaction } = require('../db/pool');
const { asyncHandler, ApiError } = require('../middleware/asyncHandler');
const { postJournalEntry, accountBalance } = require('../services/accounting');
const { getAccountByCode, getInventoryControlAccount, getStockBalance, upsertStockBalance, receiveStock, issueStock } = require('../services/inventory');
const { requireRole } = require('../middleware/auth');
const recovery = require('../services/recovery');
const backup = require('../services/backup');
const { checkItemDeletable } = require('../services/itemDeletion');
const customFields = require('../services/customFields');
const { itemFactorToStock, toStockQtyForLine } = require('../services/units');

const router = express.Router();
const adminOnly = requireRole('admin');

// ---------- Warehouses (analytical elements under account 1200) ----------
router.get('/warehouses', asyncHandler(async (req, res) => {
  const invAccount = await getInventoryControlAccount(pool);
  const { rows: warehouses } = await pool.query(
    'SELECT * FROM subledger_entities WHERE control_account_id = $1 AND is_active ORDER BY code',
    [invAccount.id]
  );
  const withBalance = await Promise.all(warehouses.map(async (w) => {
    const { debit, credit } = await accountBalance(pool, { accountId: invAccount.id, entityId: w.id });
    const { rows: qtyRows } = await pool.query(
      'SELECT COALESCE(SUM(qty),0)::numeric AS total_qty FROM stock_balances WHERE warehouse_id = $1', [w.id]
    );
    return { ...w, value: debit - credit, totalQty: Number(qtyRows[0].total_qty) };
  }));
  res.json(withBalance);
}));

router.post('/warehouses', adminOnly, asyncHandler(async (req, res) => {
  const { name, code } = req.body;
  if (!name) throw new ApiError(400, 'اسم المستودع مطلوب');
  const invAccount = await getInventoryControlAccount(pool);
  let finalCode = code;
  if (!finalCode) {
    const { rows } = await pool.query('SELECT COUNT(*)::int AS n FROM subledger_entities WHERE control_account_id = $1', [invAccount.id]);
    finalCode = `WH-${rows[0].n + 1}`;
  }
  try {
    const { rows } = await pool.query(
      `INSERT INTO subledger_entities (control_account_id, code, name) VALUES ($1,$2,$3) RETURNING *`,
      [invAccount.id, finalCode, name]
    );
    res.status(201).json(rows[0]);
  } catch (err) {
    if (err.code === 'SQLITE_CONSTRAINT_UNIQUE') throw new ApiError(409, 'رمز المستودع مستخدم مسبقاً');
    throw err;
  }
}));

// ---------- Items catalog ----------
router.get('/items', asyncHandler(async (req, res) => {
  // Default stays "active only" exactly as before (every existing caller — POS pickers,
  // supplier catalog links, the reports tree — relies on that and must keep seeing it).
  // ?status=archived|all is additive, for the items management screen's own list.
  const { status } = req.query;
  const where = status === 'archived' ? 'NOT it.is_active' : status === 'all' ? 'TRUE' : 'it.is_active';
  const { rows: items } = await pool.query(
    `SELECT it.*,
            su.code AS stock_unit_code, su.name_ar AS stock_unit_name,
            pu.code AS purchase_unit_code, pu.name_ar AS purchase_unit_name,
            sl.code AS sell_unit_code, sl.name_ar AS sell_unit_name
     FROM items it
     LEFT JOIN units su ON su.id = it.stock_unit_id
     LEFT JOIN units pu ON pu.id = it.purchase_unit_id
     LEFT JOIN units sl ON sl.id = it.sell_unit_id
     WHERE ${where} ORDER BY it.name`
  );
  const { rows: balances } = await pool.query(
    `SELECT sb.item_id, sb.warehouse_id, sb.qty, sb.avg_cost, e.code AS warehouse_code, e.name AS warehouse_name
     FROM stock_balances sb JOIN subledger_entities e ON e.id = sb.warehouse_id`
  );
  const byItem = new Map();
  for (const b of balances) {
    if (!byItem.has(b.item_id)) byItem.set(b.item_id, []);
    byItem.get(b.item_id).push(b);
  }
  res.json(items.map((it) => {
    const stock = byItem.get(it.id) || [];
    return { ...it, stock, totalQty: stock.reduce((s, b) => s + Number(b.qty), 0) };
  }));
}));

router.get('/items/:id', asyncHandler(async (req, res) => {
  const { rows } = await pool.query('SELECT * FROM items WHERE id = $1', [req.params.id]);
  if (!rows[0]) throw new ApiError(404, 'صنف غير موجود');
  const customFieldValues = await customFields.getValues(pool, 'item', req.params.id);
  res.json({ ...rows[0], customFieldValues });
}));

router.post('/items', adminOnly, asyncHandler(async (req, res) => {
  const {
    sku, name, category, nature, itemType, unit, price, taxable, isSellable, isStockTracked, reorderPoint, isBorrowable, borrowDepositAmount,
    barcode, parentItemId, stockUnitId, purchaseUnitId, sellUnitId, usesBatches, tracksSerials, expiryAlertDays, customFieldValues,
    image, showInQuickSell, defaultTareWeight, purchaseLossPercent, defaultDurationMinutes,
  } = req.body;
  if (!name) throw new ApiError(400, 'اسم الصنف مطلوب');
  const finalNature = nature === 'service' ? 'service' : 'goods';
  const finalStockTracked = finalNature === 'service' ? false : (isStockTracked !== false);
  try {
    const result = await withTransaction(async (client) => {
      const { rows } = await client.query(
        `INSERT INTO items (sku, name, category, nature, item_type, unit, price, taxable, is_sellable, is_stock_tracked, reorder_point, is_borrowable, borrow_deposit_amount,
            barcode, parent_item_id, stock_unit_id, purchase_unit_id, sell_unit_id, uses_batches, tracks_serials, expiry_alert_days,
            image, show_in_quick_sell, default_tare_weight, purchase_loss_percent, default_duration_minutes)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26) RETURNING *`,
        [sku || null, name, category || 'عام', finalNature, itemType || 'finished', unit || 'قطعة', Number(price) || 0,
          taxable !== false, isSellable !== false, finalStockTracked, Number(reorderPoint) || 0, !!isBorrowable, Number(borrowDepositAmount) || 0,
          barcode || null, parentItemId || null, stockUnitId || null, purchaseUnitId || null, sellUnitId || null, !!usesBatches,
          !!tracksSerials, expiryAlertDays != null ? Number(expiryAlertDays) : null,
          image || null, !!showInQuickSell, Number(defaultTareWeight) || 0, Number(purchaseLossPercent) || 0,
          defaultDurationMinutes != null && defaultDurationMinutes !== '' ? Number(defaultDurationMinutes) : null]
      );
      if (customFieldValues) await customFields.setValues(client, 'item', rows[0].id, customFieldValues);
      return rows[0];
    });
    res.status(201).json(result);
  } catch (err) {
    if (err.code === 'SQLITE_CONSTRAINT_UNIQUE') throw new ApiError(409, 'رمز الصنف (SKU) أو الباركود مستخدم مسبقاً');
    throw err;
  }
}));

router.put('/items/:id', adminOnly, asyncHandler(async (req, res) => {
  const { id } = req.params;
  const {
    name, category, nature, itemType, unit, price, taxable, isSellable, isStockTracked, reorderPoint,
    barcode, parentItemId, stockUnitId, purchaseUnitId, sellUnitId, usesBatches, tracksSerials, expiryAlertDays, customFieldValues,
    image, showInQuickSell, defaultTareWeight, purchaseLossPercent, defaultDurationMinutes,
  } = req.body;
  const finalNature = nature === 'service' ? 'service' : 'goods';
  const finalStockTracked = finalNature === 'service' ? false : !!isStockTracked;
  try {
    const result = await withTransaction(async (client) => {
      const { rows: beforeRows } = await client.query('SELECT price FROM items WHERE id = $1', [id]);
      const { rows } = await client.query(
        `UPDATE items SET name=$1, category=$2, nature=$3, item_type=$4, unit=$5, price=$6, taxable=$7, is_sellable=$8, is_stock_tracked=$9, reorder_point=$10,
            barcode=$11, parent_item_id=$12, stock_unit_id=$13, purchase_unit_id=$14, sell_unit_id=$15, uses_batches=$16, tracks_serials=$17, expiry_alert_days=$18,
            image=$19, show_in_quick_sell=$20, default_tare_weight=$21, purchase_loss_percent=$22, default_duration_minutes=$23, updated_at=now()
         WHERE id=$24 RETURNING *`,
        [name, category, finalNature, itemType, unit, Number(price) || 0, !!taxable, !!isSellable, finalStockTracked, Number(reorderPoint) || 0,
          barcode || null, parentItemId || null, stockUnitId || null, purchaseUnitId || null, sellUnitId || null, !!usesBatches,
          !!tracksSerials, expiryAlertDays != null ? Number(expiryAlertDays) : null,
          image || null, !!showInQuickSell, Number(defaultTareWeight) || 0, Number(purchaseLossPercent) || 0,
          defaultDurationMinutes != null && defaultDurationMinutes !== '' ? Number(defaultDurationMinutes) : null, id]
      );
      if (!rows[0]) throw new ApiError(404, 'صنف غير موجود');
      if (beforeRows[0] && Number(beforeRows[0].price) !== Number(rows[0].price)) {
        await require('../services/priceLists').logPriceChange(client, {
          itemId: id, priceListId: null, unitId: null, oldPrice: beforeRows[0].price, newPrice: rows[0].price, changedBy: req.user.id,
        });
      }
      if (customFieldValues) await customFields.setValues(client, 'item', id, customFieldValues);
      return rows[0];
    });
    res.json(result);
  } catch (err) {
    if (err.code === 'SQLITE_CONSTRAINT_UNIQUE') throw new ApiError(409, 'الباركود مستخدم مسبقاً لصنف آخر');
    throw err;
  }
}));

router.post('/items/:id/archive', adminOnly, asyncHandler(async (req, res) => {
  const { id } = req.params;
  const result = await withTransaction(async (client) => {
    const { rows } = await client.query('UPDATE items SET is_active = 0, updated_at = now() WHERE id = $1 RETURNING *', [id]);
    if (!rows[0]) throw new ApiError(404, 'صنف غير موجود');
    await recovery.logSecurityEvent(client, { eventType: 'item_archived', userId: req.user.id, email: req.user.username, detail: `إيقاف الصنف "${rows[0].name}"` });
    return rows[0];
  });
  res.json(result);
}));

router.post('/items/:id/unarchive', adminOnly, asyncHandler(async (req, res) => {
  const { id } = req.params;
  const result = await withTransaction(async (client) => {
    const { rows } = await client.query('UPDATE items SET is_active = 1, updated_at = now() WHERE id = $1 RETURNING *', [id]);
    if (!rows[0]) throw new ApiError(404, 'صنف غير موجود');
    await recovery.logSecurityEvent(client, { eventType: 'item_unarchived', userId: req.user.id, email: req.user.username, detail: `إعادة تفعيل الصنف "${rows[0].name}"` });
    return rows[0];
  });
  res.json(result);
}));

router.delete('/items/:id', adminOnly, asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { rows: existing } = await pool.query('SELECT * FROM items WHERE id = $1', [id]);
  if (!existing[0]) throw new ApiError(404, 'صنف غير موجود');
  const check = await checkItemDeletable(pool, id);
  if (!check.deletable) {
    const detail = check.reasons.map((r) => `${r.label} (${r.count})`).join('، ');
    throw new ApiError(409, `لا يمكن حذف الصنف "${existing[0].name}" نهائياً — توجد عليه حركات: ${detail}. استخدم "إيقاف" بدلاً من الحذف.`);
  }
  await withTransaction(async (client) => {
    // A zero-balance stock_balances row (created once a warehouse context exists for this
    // item but never actually moved) isn't a "movement" — safe to clear before deleting.
    await client.query('DELETE FROM stock_balances WHERE item_id = $1', [id]);
    await client.query('DELETE FROM items WHERE id = $1', [id]);
    await recovery.logSecurityEvent(client, { eventType: 'item_deleted', userId: req.user.id, email: req.user.username, detail: `حذف الصنف "${existing[0].name}" نهائياً` });
  });
  res.status(204).end();
}));

router.post('/items/bulk-delete', adminOnly, asyncHandler(async (req, res) => {
  const { ids } = req.body;
  if (!Array.isArray(ids) || ids.length === 0) throw new ApiError(400, 'قائمة المعرّفات مطلوبة');

  let backupResult;
  try { backupResult = await backup.runAutoBackup(); } catch (err) { backupResult = { ok: false, error: err.message }; }

  const results = [];
  for (const id of ids) {
    const { rows: existing } = await pool.query('SELECT * FROM items WHERE id = $1', [id]);
    if (!existing[0]) { results.push({ id, deleted: false, reason: 'غير موجود' }); continue; }
    const check = await checkItemDeletable(pool, id);
    if (!check.deletable) {
      results.push({ id, name: existing[0].name, deleted: false, reason: check.reasons.map((r) => `${r.label} (${r.count})`).join('، ') });
      continue;
    }
    await withTransaction(async (client) => {
      await client.query('DELETE FROM stock_balances WHERE item_id = $1', [id]);
      await client.query('DELETE FROM items WHERE id = $1', [id]);
      await recovery.logSecurityEvent(client, { eventType: 'item_deleted', userId: req.user.id, email: req.user.username, detail: `حذف الصنف "${existing[0].name}" نهائياً (حذف جماعي)` });
    });
    results.push({ id, name: existing[0].name, deleted: true });
  }
  res.json({ backup: backupResult, results });
}));

/** "المجموعات" — items.category is a free-text column, not a separate table (no formal
 * group/sub-group hierarchy exists in this schema). This lists the distinct values actually
 * in use, with a count; a category with zero items simply never appears here at all, so
 * there is no real "delete an empty group" action beyond that already being true. The one
 * meaningful group-management operation this data model supports is renaming/merging one
 * category into another, which is what this gives the admin instead of inventing a fake
 * standalone "delete group" button for something that isn't a real deletable entity. */
router.get('/items/categories', adminOnly, asyncHandler(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT category, COUNT(*)::int AS item_count, COUNT(*) FILTER (WHERE is_active)::int AS active_item_count
     FROM items GROUP BY category ORDER BY category`
  );
  res.json(rows);
}));

router.post('/items/categories/rename', adminOnly, asyncHandler(async (req, res) => {
  const { from, to } = req.body;
  if (!from || !to) throw new ApiError(400, 'اسم المجموعة الحالي والجديد مطلوبان');
  const result = await withTransaction(async (client) => {
    const { rows } = await client.query('UPDATE items SET category = $1, updated_at = now() WHERE category = $2 RETURNING id', [to, from]);
    await recovery.logSecurityEvent(client, { eventType: 'item_category_renamed', userId: req.user.id, email: req.user.username, detail: `إعادة تسمية المجموعة "${from}" إلى "${to}" (${rows.length} صنف)` });
    return rows.length;
  });
  res.json({ itemsMoved: result });
}));

/** The literal "حذف مجموعة" action: blocked whenever any item (active or archived) still
 * carries this category — which, given items.category is free text with no separate table,
 * is every category this endpoint could ever be called with from the management screen's own
 * list (that list only ever shows categories currently in use). Kept anyway so the admin gets
 * the same "attempt delete → clear blocked reason, or rename/merge instead" pattern as every
 * other entity in this app, rather than a silently missing button. */
router.delete('/items/categories/:category', adminOnly, asyncHandler(async (req, res) => {
  const { category } = req.params;
  const { rows } = await pool.query('SELECT COUNT(*)::int AS n FROM items WHERE category = $1', [category]);
  if (rows[0].n > 0) {
    throw new ApiError(409, `لا يمكن حذف المجموعة "${category}" — توجد بها ${rows[0].n} صنف (نشط أو موقوف). استخدم "إعادة تسمية/دمج" لنقل أصنافها إلى مجموعة أخرى أولاً.`);
  }
  res.status(204).end();
}));

// ---------- Manual receipt (opening balance / stock intake before a Purchases module exists) ----------
router.post('/items/:id/receive', adminOnly, asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { warehouseId, qty, unitCost, date, note, unitId } = req.body;
  if (!warehouseId) throw new ApiError(400, 'المستودع مطلوب');
  const { rows: itemRows } = await pool.query('SELECT * FROM items WHERE id = $1', [id]);
  if (!itemRows[0]) throw new ApiError(404, 'صنف غير موجود');
  if (!itemRows[0].is_stock_tracked) throw new ApiError(400, 'هذا صنف خدمي ولا يُدار كمخزون');
  const result = await withTransaction(async (client) => {
    const invAccount = await getInventoryControlAccount(client);
    const openingAccount = await getAccountByCode(client, '3900');
    const moveDate = date || new Date().toISOString().slice(0, 10);
    // `qty`/`unitCost` are in whatever unit the admin typed (unitId) — converted to the
    // item's stock unit right here, same as every document-line entry point (see migration
    // 035's note). `value` (the journal amount) uses the ORIGINAL entered qty*unitCost
    // (unit-agnostic, same total value either way), not the converted stock qty.
    const factor = unitId ? await itemFactorToStock(client, itemRows[0], unitId) : 1;
    const stockQty = Number(qty) * factor;
    const stockUnitCost = factor > 0 ? (Number(unitCost) || 0) / factor : (Number(unitCost) || 0);
    const stock = await receiveStock(client, {
      itemId: id, warehouseId, qty: stockQty, unitCost: stockUnitCost,
      moveDate, note, refType: 'manual_receipt', createdBy: req.user.id,
    });
    const value = Number(qty) * (Number(unitCost) || 0);
    let entry = null;
    if (value > 0) {
      entry = await postJournalEntry(client, {
        entryDate: moveDate,
        description: note || 'استلام مخزون يدوي',
        sourceType: 'inventory_receipt',
        sourceId: id,
        createdBy: req.user.id,
        lines: [
          { accountId: invAccount.id, debit: value, credit: 0, entityId: warehouseId },
          { accountId: openingAccount.id, debit: 0, credit: value },
        ],
      });
    }
    return { stock, entry };
  });
  res.status(201).json(result);
}));

// ---------- Manual adjustment (+/-) e.g. damage, shrinkage found outside a formal count ----------
router.post('/items/:id/adjust', adminOnly, asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { warehouseId, qty, date, note, unitId } = req.body;
  if (!warehouseId) throw new ApiError(400, 'المستودع مطلوب');
  if (!Number(qty)) throw new ApiError(400, 'كمية التسوية يجب ألا تساوي صفر');
  const { rows: itemRows } = await pool.query('SELECT * FROM items WHERE id = $1', [id]);
  if (!itemRows[0]) throw new ApiError(404, 'صنف غير موجود');
  if (!itemRows[0].is_stock_tracked) throw new ApiError(400, 'هذا صنف خدمي ولا يُدار كمخزون');
  const result = await withTransaction(async (client) => {
    const invAccount = await getInventoryControlAccount(client);
    const varianceAccount = await getAccountByCode(client, '5900');
    const moveDate = date || new Date().toISOString().slice(0, 10);
    const factor = unitId ? await itemFactorToStock(client, itemRows[0], unitId) : 1;
    const delta = Number(qty) * factor;
    const current = await getStockBalance(client, id, warehouseId);
    let value;
    if (delta > 0) {
      value = delta * Number(current.avg_cost);
      await upsertStockBalance(client, { itemId: id, warehouseId, qty: Number(current.qty) + delta, avgCost: current.avg_cost });
      await client.query(
        `INSERT INTO stock_moves (item_id, warehouse_id, move_type, qty, unit_cost, ref_type, move_date, note, created_by)
         VALUES ($1,$2,'adjustment_in',$3,$4,'manual_adjustment',$5,$6,$7)`,
        [id, warehouseId, delta, current.avg_cost, moveDate, note || null, req.user.id]
      );
    } else {
      const outQty = -delta;
      if (Number(current.qty) < outQty) throw new ApiError(400, 'الكمية المتوفرة غير كافية لهذه التسوية');
      value = outQty * Number(current.avg_cost);
      await upsertStockBalance(client, { itemId: id, warehouseId, qty: Number(current.qty) - outQty, avgCost: current.avg_cost });
      await client.query(
        `INSERT INTO stock_moves (item_id, warehouse_id, move_type, qty, unit_cost, ref_type, move_date, note, created_by)
         VALUES ($1,$2,'adjustment_out',$3,$4,'manual_adjustment',$5,$6,$7)`,
        [id, warehouseId, outQty, current.avg_cost, moveDate, note || null, req.user.id]
      );
    }
    let entry = null;
    if (value > 0) {
      const lines = delta > 0
        ? [{ accountId: invAccount.id, debit: value, credit: 0, entityId: warehouseId }, { accountId: varianceAccount.id, debit: 0, credit: value }]
        : [{ accountId: varianceAccount.id, debit: value, credit: 0 }, { accountId: invAccount.id, debit: 0, credit: value, entityId: warehouseId }];
      entry = await postJournalEntry(client, {
        entryDate: moveDate,
        description: note || 'تسوية مخزون يدوية',
        sourceType: 'inventory_adjustment',
        sourceId: id,
        createdBy: req.user.id,
        lines,
      });
    }
    return { entry };
  });
  res.status(201).json(result);
}));

// ---------- Transfers between warehouses ----------
router.get('/transfers', asyncHandler(async (req, res) => {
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

router.post('/transfers', adminOnly, asyncHandler(async (req, res) => {
  const { fromWarehouseId, toWarehouseId, date, note, lines, requireConfirmation } = req.body;
  if (!fromWarehouseId || !toWarehouseId) throw new ApiError(400, 'المستودع المصدر والوجهة مطلوبان');
  if (fromWarehouseId === toWarehouseId) throw new ApiError(400, 'لا يمكن التحويل لنفس المستودع');
  if (!Array.isArray(lines) || lines.length === 0) throw new ApiError(400, 'أضف صنفاً واحداً على الأقل للتحويل');

  const result = await withTransaction(async (client) => {
    const invAccount = await getInventoryControlAccount(client);
    const moveDate = date || new Date().toISOString().slice(0, 10);
    const { rows: transferRows } = await client.query(
      `INSERT INTO stock_transfers (transfer_date, from_warehouse_id, to_warehouse_id, note, created_by, status)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      [moveDate, fromWarehouseId, toWarehouseId, note || null, req.user.id, requireConfirmation ? 'in_transit' : 'completed']
    );
    const transfer = transferRows[0];
    let totalValue = 0;
    for (const line of lines) {
      const qty = Number(line.qty);
      if (!(qty > 0)) throw new ApiError(400, 'كمية غير صحيحة ضمن سطور التحويل');
      const fromBalance = await getStockBalance(client, line.itemId, fromWarehouseId);
      if (Number(fromBalance.qty) < qty) throw new ApiError(400, `الكمية غير كافية بالمستودع المصدر للصنف`);
      const unitCost = Number(fromBalance.avg_cost);
      await issueStock(client, {
        itemId: line.itemId, warehouseId: fromWarehouseId, qty, moveDate,
        note: 'تحويل صادر', refType: 'transfer', refId: transfer.id, createdBy: req.user.id,
      });
      // التحويل الفوري (الافتراضي، السلوك الموجود أصلاً بلا أي تغيير) يستلم في الوجهة في نفس
      // الخطوة. التحويل الذي يطلب تأكيد استلام لا يستلم الآن إطلاقاً — يبقى "بالطريق" حتى
      // /transfers/:id/confirm (انظر أدناه)، فلا كمية تُضاف لمستودع الوجهة قبل التأكيد الفعلي.
      if (!requireConfirmation) {
        await receiveStock(client, {
          itemId: line.itemId, warehouseId: toWarehouseId, qty, unitCost, moveDate,
          note: 'تحويل وارد', refType: 'transfer', refId: transfer.id, createdBy: req.user.id,
        });
      }
      await client.query(
        `INSERT INTO stock_transfer_lines (transfer_id, item_id, qty, unit_cost, received_qty) VALUES ($1,$2,$3,$4,$5)`,
        [transfer.id, line.itemId, qty, unitCost, requireConfirmation ? null : qty]
      );
      totalValue += qty * unitCost;
    }

    let entry = null;
    if (totalValue > 0) {
      const destAccount = requireConfirmation ? await getAccountByCode(client, '1205') : invAccount;
      entry = await postJournalEntry(client, {
        entryDate: moveDate,
        description: note || (requireConfirmation ? 'شحن تحويل مخزون بين فروع (بالطريق)' : 'تحويل مخزون بين مستودعين'),
        sourceType: 'inventory_transfer',
        sourceId: transfer.id,
        createdBy: req.user.id,
        lines: [
          { accountId: destAccount.id, debit: totalValue, credit: 0, entityId: requireConfirmation ? undefined : toWarehouseId },
          { accountId: invAccount.id, debit: 0, credit: totalValue, entityId: fromWarehouseId },
        ],
      });
      await client.query('UPDATE stock_transfers SET journal_entry_id = $1 WHERE id = $2', [entry.id, transfer.id]);
    }
    return { ...transfer, journal_entry_id: entry?.id || null, totalValue };
  });
  res.status(201).json(result);
}));

// تأكيد استلام تحويل "بالطريق" — بالكمية المستلمة فعلياً لكل سطر (قد تقل عن المشحونة)، بنفس
// تكلفة الوحدة المسجَّلة عند الشحن تماماً (فلا تضيع التكلفة أثناء النقل). أي نقص بين المشحون
// والمستلم يُحمَّل على حساب الهالك الموجود أصلاً (5950) بدل أن يبقى عالقاً في حساب "بضاعة
// بالطريق" (1205) إلى الأبد. لا يمكن استلام أكثر من المشحون — فائض كهذا لا معنى محاسبياً له هنا.
router.post('/transfers/:id/confirm', adminOnly, asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { receivedLines, date } = req.body;
  if (!Array.isArray(receivedLines) || receivedLines.length === 0) throw new ApiError(400, 'أدخل الكمية المستلمة لكل سطر');
  const result = await withTransaction(async (client) => {
    const { rows: tRows } = await client.query('SELECT * FROM stock_transfers WHERE id = $1 FOR UPDATE', [id]);
    const transfer = tRows[0];
    if (!transfer) throw new ApiError(404, 'التحويل غير موجود');
    if (transfer.status !== 'in_transit') throw new ApiError(409, 'هذا التحويل ليس بحالة "بالطريق"');
    const { rows: lines } = await client.query('SELECT * FROM stock_transfer_lines WHERE transfer_id = $1', [id]);
    const invAccount = await getInventoryControlAccount(client);
    const transitAccount = await getAccountByCode(client, '1205');
    const wasteAccount = await getAccountByCode(client, '5950');
    const moveDate = date || new Date().toISOString().slice(0, 10);
    let receivedValue = 0, shortageValue = 0;
    for (const rl of receivedLines) {
      const line = lines.find((l) => l.item_id === rl.itemId);
      if (!line) throw new ApiError(400, 'سطر غير موجود ضمن هذا التحويل');
      const receivedQty = Number(rl.receivedQty);
      if (!(receivedQty >= 0)) throw new ApiError(400, 'كمية مستلمة غير صحيحة');
      if (receivedQty > Number(line.qty) + 0.0001) throw new ApiError(400, 'الكمية المستلمة تتجاوز الكمية المشحونة');
      const unitCost = Number(line.unit_cost);
      if (receivedQty > 0) {
        await receiveStock(client, {
          itemId: line.item_id, warehouseId: transfer.to_warehouse_id, qty: receivedQty, unitCost, moveDate,
          note: 'تحويل وارد (تأكيد استلام)', refType: 'transfer', refId: transfer.id, createdBy: req.user.id,
        });
      }
      await client.query('UPDATE stock_transfer_lines SET received_qty = $1 WHERE id = $2', [receivedQty, line.id]);
      receivedValue += receivedQty * unitCost;
      shortageValue += (Number(line.qty) - receivedQty) * unitCost;
    }
    const journalLines = [{ accountId: transitAccount.id, debit: 0, credit: receivedValue + shortageValue, entityId: undefined }];
    if (receivedValue > 0) journalLines.push({ accountId: invAccount.id, debit: receivedValue, credit: 0, entityId: transfer.to_warehouse_id });
    if (shortageValue > 0) journalLines.push({ accountId: wasteAccount.id, debit: shortageValue, credit: 0 });
    let entry = null;
    if (receivedValue + shortageValue > 0) {
      entry = await postJournalEntry(client, {
        entryDate: moveDate, description: 'تأكيد استلام تحويل مخزون بين فروع',
        sourceType: 'inventory_transfer_confirm', sourceId: transfer.id, createdBy: req.user.id, lines: journalLines,
      });
    }
    await client.query(
      `UPDATE stock_transfers SET status = 'completed', confirmed_by = $1, confirmed_at = now(), receiving_journal_entry_id = $2 WHERE id = $3`,
      [req.user.id, entry?.id || null, id]
    );
    await recovery.logSecurityEvent(client, { eventType: 'inventory_transfer_confirmed', userId: req.user.id, email: req.user.username, detail: `تأكيد استلام تحويل مخزون (فرق ${shortageValue})` });
    return { id, shortageValue, receivedValue };
  });
  res.json(result);
}));

// إلغاء تحويل لا يزال "بالطريق" (قبل التأكيد) — يعكس خصم المستودع المصدر بالكامل، ولا يمسّ
// مستودع الوجهة إطلاقاً (لم يستلم شيئاً بعد).
router.post('/transfers/:id/cancel-in-transit', adminOnly, asyncHandler(async (req, res) => {
  const { id } = req.params;
  const result = await withTransaction(async (client) => {
    const { rows: tRows } = await client.query('SELECT * FROM stock_transfers WHERE id = $1 FOR UPDATE', [id]);
    const transfer = tRows[0];
    if (!transfer) throw new ApiError(404, 'التحويل غير موجود');
    if (transfer.status !== 'in_transit') throw new ApiError(409, 'هذا التحويل ليس بحالة "بالطريق"');
    const { rows: lines } = await client.query('SELECT * FROM stock_transfer_lines WHERE transfer_id = $1', [id]);
    const invAccount = await getInventoryControlAccount(client);
    const transitAccount = await getAccountByCode(client, '1205');
    const moveDate = new Date().toISOString().slice(0, 10);
    let totalValue = 0;
    for (const line of lines) {
      await receiveStock(client, {
        itemId: line.item_id, warehouseId: transfer.from_warehouse_id, qty: Number(line.qty), unitCost: Number(line.unit_cost), moveDate,
        note: 'إلغاء تحويل بالطريق', refType: 'transfer_cancel', refId: transfer.id, createdBy: req.user.id,
      });
      totalValue += Number(line.qty) * Number(line.unit_cost);
    }
    let entry = null;
    if (totalValue > 0) {
      entry = await postJournalEntry(client, {
        entryDate: moveDate, description: 'إلغاء تحويل مخزون بالطريق', sourceType: 'inventory_transfer_cancel',
        sourceId: transfer.id, createdBy: req.user.id,
        lines: [
          { accountId: invAccount.id, debit: totalValue, credit: 0, entityId: transfer.from_warehouse_id },
          { accountId: transitAccount.id, debit: 0, credit: totalValue },
        ],
      });
    }
    await client.query(`UPDATE stock_transfers SET status = 'cancelled' WHERE id = $1`, [id]);
    await recovery.logSecurityEvent(client, { eventType: 'inventory_transfer_cancelled', userId: req.user.id, email: req.user.username, detail: `إلغاء تحويل بالطريق` });
    return { id, journalEntryId: entry?.id || null };
  });
  res.json(result);
}));

// ---------- Physical stock counts (جرد) ----------
router.get('/counts', asyncHandler(async (req, res) => {
  const { rows: counts } = await pool.query(
    `SELECT c.*, w.name AS warehouse_name FROM stock_counts c JOIN subledger_entities w ON w.id = c.warehouse_id ORDER BY c.created_at DESC`
  );
  res.json(counts);
}));

router.get('/counts/:id', asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { rows: countRows } = await pool.query(
    `SELECT c.*, w.name AS warehouse_name FROM stock_counts c JOIN subledger_entities w ON w.id = c.warehouse_id WHERE c.id = $1`,
    [id]
  );
  if (!countRows[0]) throw new ApiError(404, 'جرد غير موجود');
  const { rows: lines } = await pool.query(
    `SELECT cl.*, i.name AS item_name, i.unit FROM stock_count_lines cl JOIN items i ON i.id = cl.item_id WHERE cl.count_id = $1 ORDER BY i.name`,
    [id]
  );
  res.json({ ...countRows[0], lines });
}));

router.post('/counts', adminOnly, asyncHandler(async (req, res) => {
  const { warehouseId, date, note } = req.body;
  if (!warehouseId) throw new ApiError(400, 'المستودع مطلوب');
  const result = await withTransaction(async (client) => {
    const { rows: countRows } = await client.query(
      `INSERT INTO stock_counts (warehouse_id, count_date, note, created_by) VALUES ($1,$2,$3,$4) RETURNING *`,
      [warehouseId, date || new Date().toISOString().slice(0, 10), note || null, req.user.id]
    );
    const count = countRows[0];
    const { rows: balances } = await client.query(
      `SELECT sb.item_id, sb.qty, sb.avg_cost FROM stock_balances sb
       JOIN items i ON i.id = sb.item_id
       WHERE sb.warehouse_id = $1 AND i.is_stock_tracked AND i.is_active AND sb.qty <> 0`,
      [warehouseId]
    );
    for (const b of balances) {
      await client.query(
        `INSERT INTO stock_count_lines (count_id, item_id, system_qty, unit_cost) VALUES ($1,$2,$3,$4)`,
        [count.id, b.item_id, b.qty, b.avg_cost]
      );
    }
    return count;
  });
  res.status(201).json(result);
}));

router.put('/counts/:id/lines', adminOnly, asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { lines } = req.body;
  const { rows: countRows } = await pool.query('SELECT status FROM stock_counts WHERE id = $1', [id]);
  if (!countRows[0]) throw new ApiError(404, 'جرد غير موجود');
  if (countRows[0].status !== 'draft') throw new ApiError(409, 'لا يمكن تعديل جرد مُرحَّل');
  await withTransaction(async (client) => {
    for (const line of lines || []) {
      // countedQty may be entered in an alternate unit (line.unitId) — converted to the
      // item's stock unit here so `counted_qty` stays directly comparable to `system_qty`
      // (always stock-unit), exactly like every other document line in this app.
      const stockQty = await toStockQtyForLine(client, line.itemId, line.countedQty, line.unitId);
      await client.query(
        `UPDATE stock_count_lines SET counted_qty = $1, unit_id = $2, entered_qty = $3 WHERE count_id = $4 AND item_id = $5`,
        [stockQty, line.unitId || null, line.countedQty, id, line.itemId]
      );
    }
  });
  res.status(204).end();
}));

router.post('/counts/:id/post', adminOnly, asyncHandler(async (req, res) => {
  const { id } = req.params;
  const result = await withTransaction(async (client) => {
    const { rows: countRows } = await client.query('SELECT * FROM stock_counts WHERE id = $1 FOR UPDATE', [id]);
    const count = countRows[0];
    if (!count) throw new ApiError(404, 'جرد غير موجود');
    if (count.status !== 'draft') throw new ApiError(409, 'هذا الجرد مُرحَّل بالفعل');
    const { rows: lines } = await client.query('SELECT * FROM stock_count_lines WHERE count_id = $1', [id]);
    if (lines.some((l) => l.counted_qty === null)) throw new ApiError(400, 'أكمل إدخال الكمية الفعلية لكل الأصناف قبل الترحيل');

    let sumPositive = 0, sumNegative = 0;
    for (const line of lines) {
      const variance = Number(line.counted_qty) - Number(line.system_qty);
      if (variance === 0) continue;
      const unitCost = Number(line.unit_cost);
      await upsertStockBalance(client, { itemId: line.item_id, warehouseId: count.warehouse_id, qty: Number(line.counted_qty), avgCost: unitCost });
      await client.query(
        `INSERT INTO stock_moves (item_id, warehouse_id, move_type, qty, unit_cost, ref_type, ref_id, move_date, note, created_by)
         VALUES ($1,$2,'count_adjustment',$3,$4,'stock_count',$5,$6,$7,$8)`,
        [line.item_id, count.warehouse_id, Math.abs(variance), unitCost, count.id, count.count_date, 'فرق جرد', req.user.id]
      );
      if (variance > 0) sumPositive += variance * unitCost; else sumNegative += -variance * unitCost;
    }

    const invAccount = await getInventoryControlAccount(client);
    const varianceAccount = await getAccountByCode(client, '5900');
    const journalLines = [];
    if (sumPositive > 0) {
      journalLines.push({ accountId: invAccount.id, debit: sumPositive, credit: 0, entityId: count.warehouse_id });
      journalLines.push({ accountId: varianceAccount.id, debit: 0, credit: sumPositive });
    }
    if (sumNegative > 0) {
      journalLines.push({ accountId: varianceAccount.id, debit: sumNegative, credit: 0 });
      journalLines.push({ accountId: invAccount.id, debit: 0, credit: sumNegative, entityId: count.warehouse_id });
    }
    let entry = null;
    if (journalLines.length) {
      entry = await postJournalEntry(client, {
        entryDate: count.count_date,
        description: `ترحيل جرد مخزون - ${count.id}`,
        sourceType: 'stock_count',
        sourceId: count.id,
        createdBy: req.user.id,
        lines: journalLines,
      });
    }
    await client.query(
      `UPDATE stock_counts SET status='posted', posted_at=now(), journal_entry_id=$1 WHERE id=$2`,
      [entry?.id || null, id]
    );
    return { id, journalEntryId: entry?.id || null, sumPositive, sumNegative };
  });
  res.json(result);
}));

// ---------- BOM (recipe definitions; consumption happens in the Production module) ----------
router.get('/boms', asyncHandler(async (req, res) => {
  const { rows: boms } = await pool.query(
    `SELECT b.*, i.name AS output_item_name, i.unit AS output_unit FROM boms b JOIN items i ON i.id = b.output_item_id WHERE b.is_active ORDER BY b.created_at DESC`
  );
  const { rows: lines } = await pool.query(
    `SELECT bl.*, i.name AS component_name, i.unit AS component_unit, u.code AS unit_code FROM bom_lines bl JOIN items i ON i.id = bl.component_item_id LEFT JOIN units u ON u.id = bl.unit_id`
  );
  const { rows: laborLines } = await pool.query('SELECT * FROM bom_labor_lines');
  const byBom = new Map();
  for (const l of lines) {
    if (!byBom.has(l.bom_id)) byBom.set(l.bom_id, []);
    byBom.get(l.bom_id).push(l);
  }
  const laborByBom = new Map();
  for (const l of laborLines) {
    if (!laborByBom.has(l.bom_id)) laborByBom.set(l.bom_id, []);
    laborByBom.get(l.bom_id).push(l);
  }
  res.json(boms.map((b) => ({ ...b, lines: byBom.get(b.id) || [], laborLines: laborByBom.get(b.id) || [] })));
}));

router.post('/boms', adminOnly, asyncHandler(async (req, res) => {
  const { outputItemId, name, outputQty, lines, laborLines, estimatedWastePercent } = req.body;
  if (!outputItemId) throw new ApiError(400, 'الصنف الناتج مطلوب');
  if (!Array.isArray(lines) || lines.length === 0) throw new ApiError(400, 'أضف مكوّناً واحداً على الأقل للوصفة');
  const result = await withTransaction(async (client) => {
    const { rows: itemChecks } = await client.query(
      `SELECT id, is_stock_tracked, nature FROM items WHERE id = ANY($1::uuid[])`,
      [[outputItemId, ...lines.map((l) => l.componentItemId)]]
    );
    const trackedById = new Map(itemChecks.map((i) => [i.id, i.is_stock_tracked]));
    const natureById = new Map(itemChecks.map((i) => [i.id, i.nature]));
    // A service output (طلب I، الصالون — خدمة تستهلك مكوّنات عند إتمامها، مثل أي صنف سلعي
    // آخر له وصفة) لا يمكن أن يكون "صنفاً سلعياً يخضع لتتبّع المخزون" أصلاً — القيد الأصلي في
    // migration 005 يمنع ذلك (الخدمة لا تُخزَّن). فالشرط الصحيح: سلعي متتبَّع، أو خدمي — وليس
    // سلعياً غير متتبَّع (صنف سلعي non-stock لا معنى لإنتاجه عبر وصفة).
    if (!trackedById.get(outputItemId) && natureById.get(outputItemId) !== 'service') {
      throw new ApiError(400, 'الصنف الناتج يجب أن يكون صنفاً سلعياً يخضع لتتبّع المخزون أو صنفاً خدمياً');
    }
    for (const line of lines) {
      if (!trackedById.get(line.componentItemId)) throw new ApiError(400, 'لا يمكن استخدام صنف خدمي كمكوّن في وصفة تصنيع');
    }
    const { rows } = await client.query(
      `INSERT INTO boms (output_item_id, name, output_qty, estimated_waste_percent) VALUES ($1,$2,$3,$4) RETURNING *`,
      [outputItemId, name || 'وصفة قياسية', Number(outputQty) || 1, Number(estimatedWastePercent) || 0]
    );
    const bom = rows[0];
    for (const line of lines) {
      if (line.componentItemId === outputItemId) throw new ApiError(400, 'لا يمكن أن يكون الصنف الناتج مكوّناً في وصفته نفسها');
      await client.query(
        `INSERT INTO bom_lines (bom_id, component_item_id, qty, unit_id) VALUES ($1,$2,$3,$4)`,
        [bom.id, line.componentItemId, Number(line.qty), line.unitId || null]
      );
    }
    for (const l of (laborLines || [])) {
      if (!l.label || !(Number(l.rate) >= 0)) continue;
      await client.query(
        `INSERT INTO bom_labor_lines (bom_id, label, hours, rate) VALUES ($1,$2,$3,$4)`,
        [bom.id, l.label, Number(l.hours) || 1, Number(l.rate) || 0]
      );
    }
    return bom;
  });
  res.status(201).json(result);
}));

router.delete('/boms/:id', adminOnly, asyncHandler(async (req, res) => {
  await pool.query('UPDATE boms SET is_active = false WHERE id = $1', [req.params.id]);
  res.status(204).end();
}));

module.exports = router;
