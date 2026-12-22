// وثائق الهالك/التلف — a deliberate inventory-reduction event (damage, spoilage, samples,
// other configurable reasons), distinct from a stock-count variance (routes/inventory.js's
// existing /counts flow, left untouched). Posts to account 5950 (see migration 036's header
// note on why a new account rather than reusing 5900).
const express = require('express');
const { pool, withTransaction } = require('../db/pool');
const { asyncHandler, ApiError } = require('../middleware/asyncHandler');
const { requireRole } = require('../middleware/auth');
const { postJournalEntry } = require('../services/accounting');
const { getAccountByCode, getInventoryControlAccount, issueStock } = require('../services/inventory');
const { deductFromBatch } = require('../services/units');
const { nextDocNumber } = require('../services/docNumbering');
const { round2 } = require('../services/money');
const recovery = require('../services/recovery');

const router = express.Router();
const staff = requireRole('admin', 'accountant');
const adminOnly = requireRole('admin');

router.get('/reasons', asyncHandler(async (req, res) => {
  const { rows } = await pool.query('SELECT * FROM waste_reasons WHERE is_active ORDER BY label');
  res.json(rows);
}));

router.post('/reasons', adminOnly, asyncHandler(async (req, res) => {
  const { label } = req.body;
  if (!label) throw new ApiError(400, 'اسم السبب مطلوب');
  const { rows } = await pool.query('INSERT INTO waste_reasons (label) VALUES ($1) RETURNING *', [label]);
  res.status(201).json(rows[0]);
}));

router.put('/reasons/:id', adminOnly, asyncHandler(async (req, res) => {
  const { label, isActive } = req.body;
  const { rows } = await pool.query('UPDATE waste_reasons SET label=$1, is_active=$2 WHERE id=$3 RETURNING *', [label, isActive !== false, req.params.id]);
  if (!rows[0]) throw new ApiError(404, 'سبب غير موجود');
  res.json(rows[0]);
}));

router.get('/', staff, asyncHandler(async (req, res) => {
  const { status, warehouseId } = req.query;
  const params = [];
  let where = 'TRUE';
  if (status) { params.push(status); where += ` AND d.status = $${params.length}`; }
  if (warehouseId) { params.push(warehouseId); where += ` AND d.warehouse_id = $${params.length}`; }
  const { rows } = await pool.query(
    `SELECT d.*, w.name AS warehouse_name, r.label AS reason_label,
            (SELECT COALESCE(SUM(line_value),0) FROM waste_document_lines WHERE doc_id = d.id) AS total_value
     FROM waste_documents d JOIN subledger_entities w ON w.id = d.warehouse_id JOIN waste_reasons r ON r.id = d.reason_id
     WHERE ${where} ORDER BY d.created_at DESC`,
    params
  );
  res.json(rows);
}));

router.get('/:id', staff, asyncHandler(async (req, res) => {
  const { rows: docRows } = await pool.query(
    `SELECT d.*, w.name AS warehouse_name, r.label AS reason_label FROM waste_documents d
     JOIN subledger_entities w ON w.id = d.warehouse_id JOIN waste_reasons r ON r.id = d.reason_id WHERE d.id = $1`,
    [req.params.id]
  );
  if (!docRows[0]) throw new ApiError(404, 'مستند غير موجود');
  const { rows: lines } = await pool.query(
    `SELECT l.*, i.name AS item_name, i.unit, b.batch_no FROM waste_document_lines l
     JOIN items i ON i.id = l.item_id LEFT JOIN item_batches b ON b.id = l.batch_id WHERE l.doc_id = $1`,
    [req.params.id]
  );
  res.json({ ...docRows[0], lines });
}));

router.post('/', staff, asyncHandler(async (req, res) => {
  const { docDate, warehouseId, reasonId, note, lines } = req.body;
  if (!warehouseId || !reasonId) throw new ApiError(400, 'المستودع والسبب مطلوبان');
  if (!Array.isArray(lines) || lines.length === 0) throw new ApiError(400, 'لا يمكن إنشاء مستند بلا أصناف');
  const result = await withTransaction(async (client) => {
    const date = docDate || new Date().toISOString().slice(0, 10);
    const number = await nextDocNumber(client, { name: 'waste_document', date, prefix: 'WST' });
    const { rows: docRows } = await client.query(
      `INSERT INTO waste_documents (doc_no, doc_date, warehouse_id, reason_id, note, created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      [number, date, warehouseId, reasonId, note || null, req.user.id]
    );
    const doc = docRows[0];
    for (const l of lines) {
      if (!l.itemId || !(Number(l.qty) > 0)) continue;
      const { rows: itemRows } = await client.query('SELECT avg_cost FROM stock_balances WHERE item_id = $1 AND warehouse_id = $2', [l.itemId, warehouseId]);
      const unitCost = Number(itemRows[0]?.avg_cost) || 0;
      const lineValue = round2(Number(l.qty) * unitCost);
      await client.query(
        `INSERT INTO waste_document_lines (doc_id, item_id, batch_id, qty, unit_cost, line_value) VALUES ($1,$2,$3,$4,$5,$6)`,
        [doc.id, l.itemId, l.batchId || null, l.qty, unitCost, lineValue]
      );
    }
    await recovery.logSecurityEvent(client, { eventType: 'waste_document_created', userId: req.user.id, email: req.user.username, detail: `إنشاء مستند هالك (مسودة) "${number}"` });
    return doc;
  });
  res.status(201).json(result);
}));

router.post('/:id/post', staff, asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { allowExpired } = req.body || {};
  const result = await withTransaction(async (client) => {
    const { rows: docRows } = await client.query('SELECT * FROM waste_documents WHERE id = $1 FOR UPDATE', [id]);
    const doc = docRows[0];
    if (!doc) throw new ApiError(404, 'مستند غير موجود');
    if (doc.status !== 'draft') throw new ApiError(409, 'المستند مُرحَّل بالفعل');
    const { rows: lines } = await client.query('SELECT * FROM waste_document_lines WHERE doc_id = $1', [id]);
    if (lines.length === 0) throw new ApiError(400, 'لا يمكن ترحيل مستند بلا أصناف');

    const allowExpiredOverride = allowExpired && req.user.role === 'admin';
    let totalValue = 0;
    for (const l of lines) {
      if (l.batch_id) {
        const stock = await deductFromBatch(client, {
          batchId: l.batch_id, qty: l.qty, moveDate: doc.doc_date, note: `هالك - ${doc.doc_no}`,
          refType: 'waste_document', refId: doc.id, createdBy: req.user.id, allowExpired: allowExpiredOverride,
        });
        totalValue += stock.unitCost * Number(l.qty);
      } else {
        const stock = await issueStock(client, {
          itemId: l.item_id, warehouseId: doc.warehouse_id, qty: l.qty, moveDate: doc.doc_date,
          note: `هالك - ${doc.doc_no}`, refType: 'waste_document', refId: doc.id, createdBy: req.user.id,
        });
        totalValue += stock.unitCost * Number(l.qty);
      }
    }
    totalValue = round2(totalValue);

    let entry = null;
    if (totalValue > 0) {
      const wasteAccount = await getAccountByCode(client, '5950');
      const invAccount = await getInventoryControlAccount(client);
      entry = await postJournalEntry(client, {
        entryDate: doc.doc_date,
        description: `مستند هالك ${doc.doc_no}`,
        sourceType: 'waste_document',
        sourceId: doc.id,
        createdBy: req.user.id,
        lines: [
          { accountId: wasteAccount.id, debit: totalValue, credit: 0 },
          { accountId: invAccount.id, debit: 0, credit: totalValue, entityId: doc.warehouse_id },
        ],
      });
    }
    await client.query(`UPDATE waste_documents SET status='posted', posted_at=now(), journal_entry_id=$1 WHERE id=$2`, [entry?.id || null, id]);
    await recovery.logSecurityEvent(client, { eventType: 'waste_document_posted', userId: req.user.id, email: req.user.username, detail: `ترحيل مستند هالك "${doc.doc_no}" بقيمة ${totalValue}` });
    return { id, journalEntryId: entry?.id || null, totalValue };
  });
  res.json(result);
}));

router.delete('/:id', staff, asyncHandler(async (req, res) => {
  const { rows } = await pool.query('SELECT status FROM waste_documents WHERE id = $1', [req.params.id]);
  if (!rows[0]) throw new ApiError(404, 'مستند غير موجود');
  if (rows[0].status !== 'draft') throw new ApiError(409, 'لا يمكن حذف مستند مُرحَّل');
  await pool.query('DELETE FROM waste_documents WHERE id = $1', [req.params.id]);
  res.status(204).end();
}));

module.exports = router;
