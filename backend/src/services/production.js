const { ApiError } = require('../middleware/asyncHandler');
const { postJournalEntry } = require('./accounting');
const { getInventoryControlAccount, getAccountByCode, getStockBalance, issueStock, receiveStock } = require('./inventory');

/**
 * Same "most recently created active BOM wins, never merged" rule used by the POS checkout's
 * recipe consumption (routes/pos.js) — kept as its own copy here rather than shared, since the
 * two call sites differ enough (this one also needs output_qty on its own) that sharing would
 * mean threading an extra parameter through pos.js for no real benefit.
 */
async function getBomMap(client, itemIds) {
  if (itemIds.length === 0) return new Map();
  const { rows } = await client.query(
    `SELECT b.id AS bom_id, b.output_item_id, b.output_qty, bl.component_item_id, bl.qty AS component_qty
     FROM boms b JOIN bom_lines bl ON bl.bom_id = b.id
     WHERE b.output_item_id = ANY($1::uuid[]) AND b.is_active
     ORDER BY b.created_at DESC`,
    [itemIds]
  );
  const chosenBomIdByItem = new Map();
  const bomByItem = new Map();
  for (const r of rows) {
    if (!chosenBomIdByItem.has(r.output_item_id)) chosenBomIdByItem.set(r.output_item_id, r.bom_id);
    if (chosenBomIdByItem.get(r.output_item_id) !== r.bom_id) continue;
    if (!bomByItem.has(r.output_item_id)) bomByItem.set(r.output_item_id, { outputQty: Number(r.output_qty), components: [] });
    bomByItem.get(r.output_item_id).components.push({ componentItemId: r.component_item_id, qty: Number(r.component_qty) });
  }
  return bomByItem;
}

/**
 * For a planned production mix (lines = [{itemId, qty}]), scales each item's BOM by qty and
 * sums the raw-material requirement across all lines, then compares it to what the source
 * (raw-materials) warehouse actually has on hand right now — so the admin sees the shortage
 * *before* committing to a production order, not after finishing fails partway through.
 */
async function computeMaterialNeeds(client, { lines, warehouseId }) {
  const itemIds = lines.map((l) => l.itemId);
  const bomByItem = await getBomMap(client, itemIds);
  const neededByComponent = new Map();
  for (const line of lines) {
    const bom = bomByItem.get(line.itemId);
    if (!bom) continue;
    for (const comp of bom.components) {
      const qtyNeeded = (comp.qty * Number(line.qty)) / bom.outputQty;
      neededByComponent.set(comp.componentItemId, (neededByComponent.get(comp.componentItemId) || 0) + qtyNeeded);
    }
  }
  const componentIds = [...neededByComponent.keys()];
  if (componentIds.length === 0) return [];
  const { rows: items } = await client.query(
    `SELECT id, name, unit FROM items WHERE id = ANY($1::uuid[])`, [componentIds]
  );
  const itemsById = new Map(items.map((i) => [i.id, i]));
  const result = [];
  for (const [componentItemId, needed] of neededByComponent) {
    const balance = await getStockBalance(client, componentItemId, warehouseId);
    const available = Number(balance.qty);
    const item = itemsById.get(componentItemId);
    result.push({
      componentItemId,
      componentName: item?.name || componentItemId,
      unit: item?.unit || '',
      needed,
      available,
      shortage: Math.max(0, needed - available),
    });
  }
  return result.sort((a, b) => b.shortage - a.shortage);
}

/**
 * One production order per call, aggregating every approved (and not individually rejected)
 * branch-order line for `date` into a single planned-qty-per-item list — several branches
 * ordering the same item become one production line, with production_order_line_sources
 * recording exactly how much of it came from which branch order for traceability.
 */
async function convertBranchOrdersToProduction(client, { date, sourceWarehouseId, targetWarehouseId, createdBy }) {
  const { rows: candidateLines } = await client.query(
    `SELECT bol.id AS branch_order_line_id, bol.item_id, bol.branch_order_id,
            COALESCE(bol.qty_approved, bol.qty_requested) AS effective_qty
     FROM branch_order_lines bol
     JOIN branch_orders bo ON bo.id = bol.branch_order_id
     WHERE bo.order_date = $1 AND bo.status = 'approved' AND bol.rejected = false`,
    [date]
  );
  if (candidateLines.length === 0) throw new ApiError(400, 'لا توجد طلبيات فروع معتمدة لهذا اليوم لتحويلها');

  const byItem = new Map();
  for (const l of candidateLines) {
    if (!byItem.has(l.item_id)) byItem.set(l.item_id, { qty: 0, sources: [] });
    const g = byItem.get(l.item_id);
    g.qty += Number(l.effective_qty);
    g.sources.push({ branchOrderLineId: l.branch_order_line_id, qty: Number(l.effective_qty) });
  }

  const { rows: seqRows } = await client.query(
    "UPDATE seq_counters SET value = value + 1 WHERE name = 'production_order_seq' RETURNING value AS n"
  );
  const orderNo = `PRD-${String(seqRows[0].n).padStart(5, '0')}`;

  const { rows: orderRows } = await client.query(
    `INSERT INTO production_orders (order_no, order_date, source_warehouse_id, target_warehouse_id, created_by)
     VALUES ($1,$2,$3,$4,$5) RETURNING *`,
    [orderNo, date, sourceWarehouseId, targetWarehouseId, createdBy]
  );
  const productionOrder = orderRows[0];

  const lines = [];
  for (const [itemId, group] of byItem) {
    const { rows: lineRows } = await client.query(
      `INSERT INTO production_order_lines (production_order_id, item_id, planned_qty) VALUES ($1,$2,$3) RETURNING *`,
      [productionOrder.id, itemId, group.qty]
    );
    const line = lineRows[0];
    for (const src of group.sources) {
      await client.query(
        `INSERT INTO production_order_line_sources (production_order_line_id, branch_order_line_id, qty) VALUES ($1,$2,$3)`,
        [line.id, src.branchOrderLineId, src.qty]
      );
    }
    lines.push(line);
  }

  const branchOrderIds = [...new Set(candidateLines.map((l) => l.branch_order_id))];
  await client.query(
    `UPDATE branch_orders SET status = 'in_production', updated_at = now() WHERE id = ANY($1::uuid[])`,
    [branchOrderIds]
  );

  const materialNeeds = await computeMaterialNeeds(client, {
    lines: lines.map((l) => ({ itemId: l.item_id, qty: Number(l.planned_qty) })),
    warehouseId: sourceWarehouseId,
  });

  return { productionOrder, lines, materialNeeds };
}

/**
 * Finishing a line always consumes raw components for (produced + wasted) qty — the recipe was
 * used regardless of whether the output turned out usable. Abnormal waste's share of that raw
 * cost is expensed immediately (IAS 2 §16) rather than capitalised into the finished item's
 * cost, so only the "good" share debits the finished-goods warehouse.
 */
async function finishProductionOrderLine(client, { line, producedQty, wasteQty, sourceWarehouseId, targetWarehouseId, moveDate, createdBy }) {
  const totalAttempted = producedQty + wasteQty;
  let rawCost = 0;
  if (totalAttempted > 0) {
    const bomByItem = await getBomMap(client, [line.item_id]);
    const bom = bomByItem.get(line.item_id);
    if (bom) {
      for (const comp of bom.components) {
        const qtyNeeded = (comp.qty * totalAttempted) / bom.outputQty;
        if (qtyNeeded <= 0) continue;
        const { unitCost } = await issueStock(client, {
          itemId: comp.componentItemId, warehouseId: sourceWarehouseId, qty: qtyNeeded, moveDate,
          note: `استهلاك إنتاج ${line.item_id}`, refType: 'production', refId: line.production_order_id, createdBy,
        });
        rawCost += qtyNeeded * unitCost;
      }
    }
  }
  const wasteCost = totalAttempted > 0 ? (rawCost * wasteQty) / totalAttempted : 0;
  const goodCost = rawCost - wasteCost;
  if (producedQty > 0) {
    await receiveStock(client, {
      itemId: line.item_id, warehouseId: targetWarehouseId, qty: producedQty, unitCost: goodCost / producedQty,
      moveDate, note: 'إنتاج تام', refType: 'production', refId: line.production_order_id, createdBy,
    });
  }
  await client.query(
    `UPDATE production_order_lines SET produced_qty = $1, waste_qty = $2 WHERE id = $3`,
    [producedQty, wasteQty, line.id]
  );
  return { rawCost, goodCost, wasteCost };
}

/** Splits each production line's actual output across the branches that ordered it,
 * proportionally to what each branch asked for, then records the hand-off as ordinary
 * warehouse-to-warehouse transfers (the same engine routes/inventory.js's /transfers uses) —
 * so "what each branch actually received" is just a normal, already-reportable stock_transfer. */
async function deliverToBranches(client, { productionOrder, lines, moveDate, createdBy }) {
  const lineIds = lines.map((l) => l.id);
  const { rows: sources } = await client.query(
    `SELECT pols.*, bol.branch_order_id, bo.warehouse_id AS branch_warehouse_id
     FROM production_order_line_sources pols
     JOIN branch_order_lines bol ON bol.id = pols.branch_order_line_id
     JOIN branch_orders bo ON bo.id = bol.branch_order_id
     WHERE pols.production_order_line_id = ANY($1::uuid[])`,
    [lineIds]
  );
  const lineById = new Map(lines.map((l) => [l.id, l]));
  const byBranch = new Map(); // branchWarehouseId -> { branchOrderId, items: Map(itemId -> qty) }
  for (const src of sources) {
    const line = lineById.get(src.production_order_line_id);
    if (!line || Number(line.planned_qty) <= 0) continue;
    const shortfallRatio = Number(line.produced_qty) / Number(line.planned_qty);
    const deliverQty = Number(src.qty) * shortfallRatio;
    if (deliverQty <= 0) continue;
    if (!byBranch.has(src.branch_warehouse_id)) {
      byBranch.set(src.branch_warehouse_id, { branchOrderId: src.branch_order_id, items: new Map() });
    }
    const b = byBranch.get(src.branch_warehouse_id);
    b.items.set(line.item_id, (b.items.get(line.item_id) || 0) + deliverQty);
  }

  const invAccount = await getInventoryControlAccount(client);
  const deliveredBranchOrderIds = new Set();
  for (const [branchWarehouseId, b] of byBranch) {
    const { rows: transferRows } = await client.query(
      `INSERT INTO stock_transfers (transfer_date, from_warehouse_id, to_warehouse_id, note, created_by, branch_order_id)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      [moveDate, productionOrder.target_warehouse_id, branchWarehouseId, `تسليم أمر الإنتاج ${productionOrder.order_no}`, createdBy, b.branchOrderId]
    );
    const transfer = transferRows[0];
    let totalValue = 0;
    for (const [itemId, qty] of b.items) {
      const fromBalance = await getStockBalance(client, itemId, productionOrder.target_warehouse_id);
      const unitCost = Number(fromBalance.avg_cost);
      await issueStock(client, {
        itemId, warehouseId: productionOrder.target_warehouse_id, qty, moveDate,
        note: 'تسليم للفرع', refType: 'transfer', refId: transfer.id, createdBy,
      });
      await receiveStock(client, {
        itemId, warehouseId: branchWarehouseId, qty, unitCost, moveDate,
        note: 'استلام من المصنع', refType: 'transfer', refId: transfer.id, createdBy,
      });
      await client.query(
        `INSERT INTO stock_transfer_lines (transfer_id, item_id, qty, unit_cost) VALUES ($1,$2,$3,$4)`,
        [transfer.id, itemId, qty, unitCost]
      );
      totalValue += qty * unitCost;
    }
    if (totalValue > 0) {
      const entry = await postJournalEntry(client, {
        entryDate: moveDate,
        description: `تسليم أمر الإنتاج ${productionOrder.order_no} للفرع`,
        sourceType: 'production_delivery',
        sourceId: transfer.id,
        createdBy,
        lines: [
          { accountId: invAccount.id, debit: totalValue, credit: 0, entityId: branchWarehouseId },
          { accountId: invAccount.id, debit: 0, credit: totalValue, entityId: productionOrder.target_warehouse_id },
        ],
      });
      await client.query('UPDATE stock_transfers SET journal_entry_id = $1 WHERE id = $2', [entry.id, transfer.id]);
    }
    deliveredBranchOrderIds.add(b.branchOrderId);
  }

  if (deliveredBranchOrderIds.size > 0) {
    await client.query(
      `UPDATE branch_orders SET status = 'ready', updated_at = now() WHERE id = ANY($1::uuid[])`,
      [[...deliveredBranchOrderIds]]
    );
  }
}

/** Finishes every line, posts one production journal entry for the whole order, and
 * immediately delivers the output to the branches that ordered it (step 5 of the module). */
async function finishProductionOrder(client, { productionOrder, lineResults, createdBy }) {
  const { rows: lines } = await client.query(
    `SELECT * FROM production_order_lines WHERE production_order_id = $1`, [productionOrder.id]
  );
  const resultByLineId = new Map(lineResults.map((r) => [r.lineId, r]));
  const moveDate = new Date().toISOString().slice(0, 10);

  let totalGoodCost = 0, totalWasteCost = 0, totalRawCost = 0;
  for (const line of lines) {
    const r = resultByLineId.get(line.id);
    const producedQty = Math.max(0, Number(r?.producedQty) || 0);
    const wasteQty = Math.max(0, Number(r?.wasteQty) || 0);
    const { rawCost, goodCost, wasteCost } = await finishProductionOrderLine(client, {
      line, producedQty, wasteQty,
      sourceWarehouseId: productionOrder.source_warehouse_id,
      targetWarehouseId: productionOrder.target_warehouse_id,
      moveDate, createdBy,
    });
    totalRawCost += rawCost; totalGoodCost += goodCost; totalWasteCost += wasteCost;
  }

  let entry = null;
  if (totalRawCost > 0) {
    const invAccount = await getInventoryControlAccount(client);
    const wasteAccount = await getAccountByCode(client, '5900');
    const lines2 = [];
    if (totalGoodCost > 0) lines2.push({ accountId: invAccount.id, debit: totalGoodCost, credit: 0, entityId: productionOrder.target_warehouse_id });
    if (totalWasteCost > 0) lines2.push({ accountId: wasteAccount.id, debit: totalWasteCost, credit: 0 });
    lines2.push({ accountId: invAccount.id, debit: 0, credit: totalRawCost, entityId: productionOrder.source_warehouse_id });
    entry = await postJournalEntry(client, {
      entryDate: moveDate,
      description: `إنهاء أمر الإنتاج ${productionOrder.order_no}`,
      sourceType: 'production_finish',
      sourceId: productionOrder.id,
      createdBy,
      lines: lines2,
    });
  }

  await client.query(
    `UPDATE production_orders SET status = 'finished', finished_at = now(), journal_entry_id = $1, updated_at = now() WHERE id = $2`,
    [entry?.id || null, productionOrder.id]
  );

  const { rows: updatedLines } = await client.query(
    `SELECT * FROM production_order_lines WHERE production_order_id = $1`, [productionOrder.id]
  );
  await deliverToBranches(client, { productionOrder, lines: updatedLines, moveDate, createdBy });

  return { journalEntry: entry, totals: { totalRawCost, totalGoodCost, totalWasteCost } };
}

module.exports = {
  getBomMap,
  computeMaterialNeeds,
  convertBranchOrdersToProduction,
  finishProductionOrder,
};
