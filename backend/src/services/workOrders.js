// Generic Work Order engine — common-foundations Phase 3. One document type reused by every
// sector via a plain `kind` label (production order, tailoring order, service ticket, ...),
// rather than a separate schema per sector. Costing deliberately mirrors
// services/production.js's existing IAS-2 waste treatment (good-share capitalized, waste-share
// expensed to 5900) rather than inventing a new costing philosophy; the one genuinely new piece
// is a minimal WIP account (1250) so inventory stays reconciled with the GL across separate,
// incremental /consume calls — production.js never needed this because it issues every
// component and receives the finished good in one single atomic transaction.
const { ApiError } = require('../middleware/asyncHandler');
const { postJournalEntry } = require('./accounting');
const { getAccountByCode, getInventoryControlAccount, getStockBalance, issueStock, receiveStock } = require('./inventory');
const { deductFromBatch, toStockQtyForLine } = require('./units');
const { nextDocNumber } = require('./docNumbering');
const { round2 } = require('./money');

async function getBomDetail(client, bomId) {
  const { rows: bomRows } = await client.query('SELECT * FROM boms WHERE id = $1', [bomId]);
  const bom = bomRows[0];
  if (!bom) throw new ApiError(404, 'الوصفة (BOM) غير موجودة');
  const { rows: components } = await client.query(
    `SELECT bl.*, i.name AS component_name, i.unit AS component_unit FROM bom_lines bl JOIN items i ON i.id = bl.component_item_id WHERE bl.bom_id = $1`,
    [bomId]
  );
  const { rows: labor } = await client.query('SELECT * FROM bom_labor_lines WHERE bom_id = $1', [bomId]);
  return { bom, components, labor };
}

/** Planning-time estimate only (current moving-average costs) — the real, posted cost always
 * comes from what was actually consumed/recorded via /consume and /labor, exactly like
 * production.js never trusts a planned figure for the real journal entry. Labor lines scale
 * with the batch the same way material lines do (per bom.output_qty), since a BOM's labor is
 * modeled as "the labor needed to produce one output batch", not a fixed one-off. */
async function computePlannedCost(client, { bomId, plannedQty, warehouseId }) {
  if (!bomId) return { materialCost: 0, laborCost: 0 };
  const { bom, components, labor } = await getBomDetail(client, bomId);
  const scale = Number(plannedQty) / Number(bom.output_qty);
  let materialCost = 0;
  for (const c of components) {
    const stockQty = c.unit_id ? await toStockQtyForLine(client, c.component_item_id, Number(c.qty) * scale, c.unit_id) : Number(c.qty) * scale;
    const balance = await getStockBalance(client, c.component_item_id, warehouseId);
    materialCost += stockQty * Number(balance.avg_cost);
  }
  let laborCost = 0;
  for (const l of labor) laborCost += Number(l.hours) * Number(l.rate) * scale;
  const wastePct = Number(bom.estimated_waste_percent) || 0;
  return { materialCost: round2(materialCost), laborCost: round2(laborCost), estimatedWastePercent: wastePct };
}

async function createWorkOrder(client, {
  kind, refType, refId, customerEntityId, bomId, outputItemId, plannedQty, sourceWarehouseId, targetWarehouseId,
  dueDate, note, createdBy, lines, occasionDate, urgency, isCustomerFabric, orderSubtype, referenceModel,
}) {
  if (!(Number(plannedQty) > 0)) throw new ApiError(400, 'الكمية المخططة يجب أن تكون أكبر من صفر');
  const date = new Date().toISOString().slice(0, 10);
  const docNo = await nextDocNumber(client, { name: 'work_order', date, prefix: 'WO' });
  let planned = { materialCost: 0, laborCost: 0 };
  if (bomId && sourceWarehouseId) planned = await computePlannedCost(client, { bomId, plannedQty, warehouseId: sourceWarehouseId });
  const { rows: stageRows } = await client.query(`SELECT * FROM work_order_stages WHERE is_active ORDER BY sort_order LIMIT 1`);
  const firstStage = stageRows[0] || null;
  const { rows } = await client.query(
    `INSERT INTO work_orders (doc_no, kind, ref_type, ref_id, customer_entity_id, bom_id, output_item_id, planned_qty,
       source_warehouse_id, target_warehouse_id, current_stage_id, due_date, note, planned_material_cost, planned_labor_cost, created_by,
       occasion_date, urgency, is_customer_fabric, order_subtype, reference_model)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21) RETURNING *`,
    [docNo, kind || 'work_order', refType || null, refId || null, customerEntityId || null, bomId || null, outputItemId || null, plannedQty,
      sourceWarehouseId || null, targetWarehouseId || null, firstStage?.id || null, dueDate || null, note || null,
      planned.materialCost, planned.laborCost, createdBy || null,
      occasionDate || null, urgency || 'normal', !!isCustomerFabric, orderSubtype || null, referenceModel || null]
  );
  const workOrder = rows[0];
  const outputLines = Array.isArray(lines) && lines.length > 0 ? lines : (outputItemId ? [{ itemId: outputItemId, qty: plannedQty }] : []);
  for (const l of outputLines) {
    if (!l.itemId || !(Number(l.qty) > 0)) continue;
    await client.query('INSERT INTO work_order_lines (work_order_id, item_id, qty) VALUES ($1,$2,$3)', [workOrder.id, l.itemId, l.qty]);
  }
  if (firstStage) {
    await client.query('INSERT INTO work_order_stage_log (work_order_id, stage_id, entered_by) VALUES ($1,$2,$3)', [workOrder.id, firstStage.id, createdBy || null]);
  }
  return workOrder;
}

async function approveWorkOrder(client, id, userId) {
  const { rows } = await client.query(
    `UPDATE work_orders SET status = 'approved', approved_by = $1, approved_at = now(), updated_at = now() WHERE id = $2 AND status = 'draft' RETURNING *`,
    [userId, id]
  );
  if (!rows[0]) throw new ApiError(409, 'لا يمكن الاعتماد إلا من حالة مسودة');
  return rows[0];
}

async function advanceStage(client, id, stageId, userId) {
  const { rows: woRows } = await client.query('SELECT * FROM work_orders WHERE id = $1 FOR UPDATE', [id]);
  const wo = woRows[0];
  if (!wo) throw new ApiError(404, 'أمر العمل غير موجود');
  if (!['approved', 'in_progress'].includes(wo.status)) throw new ApiError(409, 'لا يمكن تغيير مرحلة أمر غير معتمد أو مكتمل/ملغى');
  const { rows: stageRows } = await client.query('SELECT * FROM work_order_stages WHERE id = $1 AND is_active', [stageId]);
  if (!stageRows[0]) throw new ApiError(400, 'مرحلة غير صالحة');
  const newStatus = wo.status === 'approved' ? 'in_progress' : wo.status;
  const { rows } = await client.query(
    `UPDATE work_orders SET current_stage_id = $1, status = $2, started_at = COALESCE(started_at, now()), updated_at = now() WHERE id = $3 RETURNING *`,
    [stageId, newStatus, id]
  );
  await client.query('INSERT INTO work_order_stage_log (work_order_id, stage_id, entered_by) VALUES ($1,$2,$3)', [id, stageId, userId || null]);

  // صلاحية-تفصيل المشغل النسائي: إن وُجد عامل+أجر بالقطعة مُعَيَّن لهذه المرحلة تحديداً على هذا
  // الأمر، يُستحَق أجره الآن (عند الوصول الفعلي للمرحلة)، لا فقط عند إنهاء الأمر بالكامل — عبر
  // recordLabor نفسه الموجود أصلاً، لا آلية أجور جديدة. لا أثر على أي أمر عمل آخر لا يملك صفاً
  // في work_order_stage_assignments (كل أوامر القطاعات الأخرى، وأغلب أوامر هذا القطاع نفسه).
  const { rows: assignmentRows } = await client.query(
    `SELECT * FROM work_order_stage_assignments WHERE work_order_id = $1 AND stage_id = $2 AND wage_accrued = false`,
    [id, stageId]
  );
  if (assignmentRows[0] && Number(assignmentRows[0].piece_rate) > 0) {
    const assignment = assignmentRows[0];
    const stageLabel = stageRows[0].label;
    await recordLabor(client, {
      workOrderId: id, employeeEntityId: assignment.employee_entity_id, stageId, label: stageLabel,
      amount: assignment.piece_rate, createdBy: userId,
    });
    await client.query('UPDATE work_order_stage_assignments SET wage_accrued = true WHERE id = $1', [assignment.id]);
  }

  return rows[0];
}

/** Progressive/partial material consumption — one call can consume several items at once (all
 * under one WIP journal entry), and separate calls are fully independent transactions, each
 * immediately reconciled (issueStock's inventory decrease and the Dr 1250/Cr 1200 entry commit
 * together), unlike production.js's single end-of-order entry which only works because
 * everything happens in one atomic transaction there. */
async function consumeComponents(client, { workOrderId, items, stageId, createdBy }) {
  const { rows: woRows } = await client.query('SELECT * FROM work_orders WHERE id = $1 FOR UPDATE', [workOrderId]);
  const wo = woRows[0];
  if (!wo) throw new ApiError(404, 'أمر العمل غير موجود');
  if (!['approved', 'in_progress'].includes(wo.status)) throw new ApiError(409, 'لا يمكن صرف مكوّنات لأمر غير معتمد أو مكتمل/ملغى');
  if (!wo.source_warehouse_id) throw new ApiError(400, 'أمر العمل بلا مستودع مصدر محدَّد');
  const moveDate = new Date().toISOString().slice(0, 10);
  let totalCost = 0;
  const rowsToInsert = [];
  for (const it of items) {
    if (!it.itemId || !(Number(it.qty) > 0)) continue;
    let unitCost;
    if (it.batchId) {
      const result = await deductFromBatch(client, {
        batchId: it.batchId, qty: it.qty, moveDate, note: `استهلاك أمر عمل ${wo.doc_no}`,
        refType: 'work_order', refId: workOrderId, createdBy,
      });
      unitCost = result.unitCost;
    } else {
      const result = await issueStock(client, {
        itemId: it.itemId, warehouseId: wo.source_warehouse_id, qty: it.qty, moveDate,
        note: `استهلاك أمر عمل ${wo.doc_no}`, refType: 'work_order', refId: workOrderId, createdBy,
      });
      unitCost = result.unitCost;
    }
    const lineCost = round2(Number(it.qty) * unitCost);
    totalCost += lineCost;
    rowsToInsert.push({ itemId: it.itemId, qty: it.qty, unitCost, batchId: it.batchId || null });
  }
  if (rowsToInsert.length === 0) throw new ApiError(400, 'لا توجد كميات صالحة للصرف');

  let entry = null;
  if (totalCost > 0) {
    const wipAccount = await getAccountByCode(client, '1250');
    const invAccount = await getInventoryControlAccount(client);
    entry = await postJournalEntry(client, {
      entryDate: moveDate,
      description: `صرف مكوّنات لأمر العمل ${wo.doc_no}`,
      sourceType: 'work_order_consume',
      sourceId: workOrderId,
      createdBy,
      lines: [
        { accountId: wipAccount.id, debit: totalCost, credit: 0 },
        { accountId: invAccount.id, debit: 0, credit: totalCost, entityId: wo.source_warehouse_id },
      ],
    });
  }
  for (const r of rowsToInsert) {
    await client.query(
      `INSERT INTO work_order_components (work_order_id, item_id, batch_id, stage_id, qty, unit_cost, journal_entry_id, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [workOrderId, r.itemId, r.batchId, stageId || null, r.qty, r.unitCost, entry?.id || null, createdBy || null]
    );
  }
  await client.query('UPDATE work_orders SET actual_material_cost = actual_material_cost + $1, updated_at = now() WHERE id = $2', [totalCost, workOrderId]);
  return { totalCost, journalEntry: entry };
}

/** Records a worker's wage/commission against a work order as an immediate accrual (IAS 2:
 * direct labor capitalizes into WIP same as materials) — settled later via an ordinary payment
 * voucher against account 2250, exactly like any other staff-payable balance. The 2250 credit
 * line deliberately carries NO entityId: postJournalEntry rejects an entityId whose own
 * control_account_id doesn't match the line's account (confirmed by reading
 * services/accounting.js's validation), and employee entities already belong to control
 * account 1500 (migration 032) — exactly why 2250 was given has_subledger=false in the first
 * place (see migration 037's header). The new "تسوية مستحقات موظف" payout screen (routes/
 * employees.js) instead tracks the per-employee breakdown the same way this table already
 * does — a side table (work_order_labor.employee_entity_id, already existed) outside the
 * journal's own entity system, same convention as onbehalf_expenses/waste_qty. */
async function recordLabor(client, { workOrderId, employeeEntityId, stageId, label, hours, rate, amount, createdBy }) {
  const { rows: woRows } = await client.query('SELECT * FROM work_orders WHERE id = $1 FOR UPDATE', [workOrderId]);
  const wo = woRows[0];
  if (!wo) throw new ApiError(404, 'أمر العمل غير موجود');
  if (!['approved', 'in_progress'].includes(wo.status)) throw new ApiError(409, 'لا يمكن تسجيل أجر لأمر غير معتمد أو مكتمل/ملغى');
  if (!employeeEntityId) throw new ApiError(400, 'العامل/الموظف مطلوب');
  const finalAmount = amount != null ? round2(Number(amount)) : round2(Number(hours || 0) * Number(rate || 0));
  if (!(finalAmount > 0)) throw new ApiError(400, 'قيمة الأجر يجب أن تكون أكبر من صفر');
  const moveDate = new Date().toISOString().slice(0, 10);
  const wipAccount = await getAccountByCode(client, '1250');
  const wagesPayableAccount = await getAccountByCode(client, '2250');
  const entry = await postJournalEntry(client, {
    entryDate: moveDate,
    description: `استحقاق أجر على أمر العمل ${wo.doc_no}`,
    sourceType: 'work_order_labor',
    sourceId: workOrderId,
    createdBy,
    lines: [
      { accountId: wipAccount.id, debit: finalAmount, credit: 0 },
      { accountId: wagesPayableAccount.id, debit: 0, credit: finalAmount },
    ],
  });
  await client.query(
    `INSERT INTO work_order_labor (work_order_id, employee_entity_id, stage_id, label, hours, rate, amount, journal_entry_id, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [workOrderId, employeeEntityId, stageId || null, label || null, hours || 0, rate || 0, finalAmount, entry.id, createdBy || null]
  );
  await client.query('UPDATE work_orders SET actual_labor_cost = actual_labor_cost + $1, updated_at = now() WHERE id = $2', [finalAmount, workOrderId]);
  return { amount: finalAmount, journalEntry: entry };
}

/** Completion: relieves the accumulated WIP balance exactly like production.js's
 * finishProductionOrderLine splits raw cost between the good share (capitalized into the
 * output item's inventory value, if it's a stock-tracked good) and the waste share (expensed
 * to 5900, same account production.js already uses) — same formula, same account, not a new
 * costing philosophy. A SERVICE output (not stock-tracked, or no output item at all) has
 * nothing to capitalize into, so its entire WIP balance is recognized as cost-of-service
 * (account 5000, the same COGS account the rest of this app already uses) the moment the work
 * is marked ready to invoice. */
async function completeWorkOrder(client, { workOrderId, producedQty, wasteQty, createdBy }) {
  const { rows: woRows } = await client.query('SELECT * FROM work_orders WHERE id = $1 FOR UPDATE', [workOrderId]);
  const wo = woRows[0];
  if (!wo) throw new ApiError(404, 'أمر العمل غير موجود');
  if (!['approved', 'in_progress'].includes(wo.status)) throw new ApiError(409, 'لا يمكن إنهاء أمر غير معتمد أو مكتمل/ملغى بالفعل');
  const produced = Math.max(0, Number(producedQty) || 0);
  const waste = Math.max(0, Number(wasteQty) || 0);
  const totalWip = round2(Number(wo.actual_material_cost) + Number(wo.actual_labor_cost));
  const moveDate = new Date().toISOString().slice(0, 10);

  const { rows: itemRows } = await client.query('SELECT * FROM items WHERE id = $1', [wo.output_item_id]);
  const outputItem = itemRows[0] || null;
  const isStockedGood = !!(outputItem && outputItem.is_stock_tracked);

  let entry = null;
  let goodCost = 0, wasteCost = 0;
  if (isStockedGood) {
    const totalAttempted = produced + waste;
    wasteCost = totalAttempted > 0 ? round2((totalWip * waste) / totalAttempted) : 0;
    goodCost = round2(totalWip - wasteCost);
    if (produced > 0 && wo.target_warehouse_id) {
      await receiveStock(client, {
        itemId: wo.output_item_id, warehouseId: wo.target_warehouse_id, qty: produced, unitCost: produced > 0 ? goodCost / produced : 0,
        moveDate, note: `إنجاز أمر العمل ${wo.doc_no}`, refType: 'work_order', refId: workOrderId, createdBy,
      });
    }
    if (totalWip > 0) {
      const wipAccount = await getAccountByCode(client, '1250');
      const invAccount = await getInventoryControlAccount(client);
      const wasteAccount = await getAccountByCode(client, '5900');
      const lines = [];
      if (goodCost > 0 && produced > 0) lines.push({ accountId: invAccount.id, debit: goodCost, credit: 0, entityId: wo.target_warehouse_id });
      if (wasteCost > 0) lines.push({ accountId: wasteAccount.id, debit: wasteCost, credit: 0 });
      lines.push({ accountId: wipAccount.id, debit: 0, credit: totalWip });
      entry = await postJournalEntry(client, {
        entryDate: moveDate, description: `إنهاء أمر العمل ${wo.doc_no}`, sourceType: 'work_order_complete', sourceId: workOrderId, createdBy, lines,
      });
    }
  } else {
    // Service (or no output item at all): the whole WIP balance becomes cost-of-service now.
    goodCost = totalWip;
    if (totalWip > 0) {
      const wipAccount = await getAccountByCode(client, '1250');
      const cogsAccount = await getAccountByCode(client, '5000');
      entry = await postJournalEntry(client, {
        entryDate: moveDate, description: `إنهاء أمر العمل (خدمة) ${wo.doc_no}`, sourceType: 'work_order_complete', sourceId: workOrderId, createdBy,
        lines: [
          { accountId: cogsAccount.id, debit: totalWip, credit: 0 },
          { accountId: wipAccount.id, debit: 0, credit: totalWip },
        ],
      });
    }
  }

  const { rows } = await client.query(
    `UPDATE work_orders SET status = 'completed', produced_qty = $1, waste_qty = $2, actual_waste_cost = $3,
       completion_journal_entry_id = $4, completed_at = now(), updated_at = now() WHERE id = $5 RETURNING *`,
    [produced, waste, wasteCost, entry?.id || null, workOrderId]
  );
  return { workOrder: rows[0], goodCost, wasteCost, journalEntry: entry };
}

/** Cancelling a work order that already has WIP costs incurred writes them off as a loss (same
 * account as production/stock waste, 5900) rather than leaving an orphaned WIP balance. */
async function cancelWorkOrder(client, { workOrderId, createdBy }) {
  const { rows: woRows } = await client.query('SELECT * FROM work_orders WHERE id = $1 FOR UPDATE', [workOrderId]);
  const wo = woRows[0];
  if (!wo) throw new ApiError(404, 'أمر العمل غير موجود');
  if (!['draft', 'approved', 'in_progress'].includes(wo.status)) throw new ApiError(409, 'لا يمكن إلغاء أمر مكتمل أو ملغى بالفعل');
  const totalWip = round2(Number(wo.actual_material_cost) + Number(wo.actual_labor_cost));
  const moveDate = new Date().toISOString().slice(0, 10);
  let entry = null;
  if (totalWip > 0) {
    const wipAccount = await getAccountByCode(client, '1250');
    const wasteAccount = await getAccountByCode(client, '5900');
    entry = await postJournalEntry(client, {
      entryDate: moveDate, description: `إلغاء أمر العمل ${wo.doc_no} — إعدام ما استُهلك`, sourceType: 'work_order_cancel', sourceId: workOrderId, createdBy,
      lines: [
        { accountId: wasteAccount.id, debit: totalWip, credit: 0 },
        { accountId: wipAccount.id, debit: 0, credit: totalWip },
      ],
    });
  }
  const { rows } = await client.query(
    `UPDATE work_orders SET status = 'cancelled', cancelled_at = now(), updated_at = now(), completion_journal_entry_id = COALESCE(completion_journal_entry_id, $1) WHERE id = $2 RETURNING *`,
    [entry?.id || null, workOrderId]
  );
  return rows[0];
}

module.exports = {
  getBomDetail, computePlannedCost, createWorkOrder, approveWorkOrder, advanceStage,
  consumeComponents, recordLabor, completeWorkOrder, cancelWorkOrder,
};
