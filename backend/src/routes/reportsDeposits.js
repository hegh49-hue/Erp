// تقارير الدفعات المقدمة والتأمينات المستردة — common-foundations Phase 4. Same generic
// report-engine pattern as every other reports/*.js file (plain JSON; Excel/PDF export happens
// generically on the frontend via renderGenericReport).
const express = require('express');
const { pool } = require('../db/pool');
const { asyncHandler } = require('../middleware/asyncHandler');

const router = express.Router();

// Every open (uncollected-in-full, unsettled) advance deposit, with its remaining balance.
router.get('/unsettled-advances', asyncHandler(async (req, res) => {
  const { refType } = req.query;
  const params = [];
  let where = "d.kind = 'advance' AND d.status = 'open'";
  if (refType) { params.push(refType); where += ` AND d.ref_type = $${params.length}`; }
  const { rows } = await pool.query(
    `SELECT d.id, d.ref_type, d.ref_id, d.created_at, c.name AS customer_name,
       COALESCE((SELECT SUM(amount) FROM deposit_payments WHERE deposit_id = d.id), 0) AS collected,
       COALESCE((SELECT SUM(settled_total) FROM deposit_settlements WHERE deposit_id = d.id), 0) AS settled
     FROM deposits d JOIN subledger_entities c ON c.id = d.customer_entity_id
     WHERE ${where} ORDER BY d.created_at`,
    params
  );
  res.json(rows.map((r) => ({ ...r, collected: Number(r.collected), settled: Number(r.settled), remaining: Math.round((Number(r.collected) - Number(r.settled)) * 100) / 100 })));
}));

// Every security/refundable deposit still holding assets 'out' (not yet returned/refunded).
router.get('/outstanding-security', asyncHandler(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT d.id, d.ref_type, d.ref_id, d.created_at, c.name AS customer_name,
       COALESCE((SELECT SUM(unit_value * qty) FROM deposit_assets WHERE deposit_id = d.id), 0) AS total_value,
       (SELECT COUNT(*)::int FROM deposit_assets WHERE deposit_id = d.id AND status = 'out') AS assets_out
     FROM deposits d JOIN subledger_entities c ON c.id = d.customer_entity_id
     WHERE d.kind = 'security' AND d.status != 'refunded' ORDER BY d.created_at`
  );
  res.json(rows.map((r) => ({ ...r, total_value: Number(r.total_value) })).filter((r) => r.assets_out > 0));
}));

// Asset-level detail of everything currently held at a customer (the flip side of the above,
// one row per asset rather than per deposit).
router.get('/assets-held', asyncHandler(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT a.id, a.description, a.qty, a.unit_value, a.created_at, d.ref_type, d.ref_id, c.name AS customer_name
     FROM deposit_assets a JOIN deposits d ON d.id = a.deposit_id JOIN subledger_entities c ON c.id = d.customer_entity_id
     WHERE a.status = 'out' ORDER BY a.created_at`
  );
  res.json(rows.map((r) => ({ ...r, qty: Number(r.qty), unit_value: Number(r.unit_value), total_value: Math.round(Number(r.qty) * Number(r.unit_value) * 100) / 100 })));
}));

// أرصدة القسائم/رصيد العميل القائمة (طلب E، المرحلة 2) — نفس استعلام unsettled-advances
// أعلاه تماماً لكن kind='voucher'، مع كود القسيمة وتاريخ انتهائها وعلامة انتهاء الصلاحية
// (لا تُمنع القسيمة المنتهية من الظهور هنا — التقرير إحصائي فقط، والمنع الفعلي من
// الاستخدام يتم في services/deposits.js عند محاولة الاسترداد الفعلية).
router.get('/vouchers-outstanding', asyncHandler(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT d.id, d.voucher_code, d.expires_at, d.created_at, c.name AS customer_name,
       COALESCE((SELECT SUM(amount) FROM deposit_payments WHERE deposit_id = d.id), 0) AS collected,
       COALESCE((SELECT SUM(settled_total) FROM deposit_settlements WHERE deposit_id = d.id), 0) AS settled
     FROM deposits d JOIN subledger_entities c ON c.id = d.customer_entity_id
     WHERE d.kind = 'voucher' AND d.status = 'open' ORDER BY d.created_at`
  );
  res.json(rows.map((r) => ({
    ...r, collected: Number(r.collected), settled: Number(r.settled),
    remaining: Math.round((Number(r.collected) - Number(r.settled)) * 100) / 100,
    expired: r.expires_at ? new Date(r.expires_at).getTime() < Date.now() : false,
  })).filter((r) => r.remaining > 0.009));
}));

// Aging of every open deposit (advance or security) by days outstanding since collection.
router.get('/aging', asyncHandler(async (req, res) => {
  const { refType } = req.query;
  const params = [];
  let where = "d.status IN ('open')";
  if (refType) { params.push(refType); where += ` AND d.ref_type = $${params.length}`; }
  const { rows } = await pool.query(
    `SELECT d.id, d.kind, d.ref_type, d.ref_id, d.created_at, c.name AS customer_name,
       CAST(julianday('now') - julianday(d.created_at) AS INTEGER) AS days_outstanding,
       CASE WHEN d.kind = 'advance' THEN
         COALESCE((SELECT SUM(amount) FROM deposit_payments WHERE deposit_id = d.id), 0) - COALESCE((SELECT SUM(settled_total) FROM deposit_settlements WHERE deposit_id = d.id), 0)
       ELSE
         COALESCE((SELECT SUM(unit_value * qty) FROM deposit_assets WHERE deposit_id = d.id AND status = 'out'), 0)
       END AS amount
     FROM deposits d JOIN subledger_entities c ON c.id = d.customer_entity_id
     WHERE ${where} ORDER BY days_outstanding DESC`,
    params
  );
  res.json(rows.map((r) => ({ ...r, amount: Number(r.amount) })).filter((r) => r.amount > 0.009));
}));

module.exports = router;
