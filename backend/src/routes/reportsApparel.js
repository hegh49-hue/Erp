// تقارير متجر الملابس والأحذية والشماغات (طلب E)، المرحلة 2 — نفس نمط التقارير العام في كل
// هذه الجلسة (JSON بسيط، التصدير Excel/PDF يحدث بالكامل في الواجهة عبر renderGenericReport).
// لا حسابات جديدة: مبيعات/هامش مبنية على pos_invoice_lines (list_price/promotion_id/
// discount_source من migration 046) والحقول المخصصة الموجودة أصلاً من مرحلة 1
// (variant_color/variant_size/brand/season/department)، والقسائم هي kind='voucher' على جدول
// deposits الموجود (common foundations Phase 4) — انظر routes/reportsDeposits.js لتقرير
// أرصدة القسائم القائمة (أُضيف هناك لا هنا، لأنه امتداد مباشر لأسلوب "unsettled-advances"
// الموجود في نفس ذلك الملف لنفس الجدول).
const express = require('express');
const { pool } = require('../db/pool');
const { asyncHandler } = require('../middleware/asyncHandler');
const { resolveRangeFromQuery } = require('../services/reportRanges');

const router = express.Router();

// مطابقة groupBy لحقل مخصّص حقيقي أو عمود حقيقي فقط — لا قيمة تُمرَّر كجزء خام من SQL.
const CUSTOM_FIELD_GROUPS = { size: 'variant_size', color: 'variant_color', brand: 'brand', season: 'season', department: 'department' };

// ---------- المبيعات بحسب المقاس/اللون/الماركة/الموسم/القسم/البائع/الفرع ----------
// نفس المصدر أيضاً يخدم "أفضل/أسوأ المقاسات مبيعاً" (groupBy=size) — الواجهة ترتّب وتعرض
// أعلى/أدنى صفوف من نفس النتيجة بدل استعلام مستقل مكرر لنفس البيانات.
router.get('/sales-by', asyncHandler(async (req, res) => {
  const { from, to } = await resolveRangeFromQuery(req.query);
  const groupBy = req.query.groupBy;
  const params = [from || null, to || null];
  let selectExpr, joinClause, groupExpr;
  if (CUSTOM_FIELD_GROUPS[groupBy]) {
    params.push(CUSTOM_FIELD_GROUPS[groupBy]);
    joinClause = `LEFT JOIN custom_field_values cfv ON cfv.entity_id = l.item_id
        AND cfv.field_def_id = (SELECT id FROM custom_field_defs WHERE entity_type = 'item' AND field_key = $3)`;
    selectExpr = `COALESCE(cfv.value_text, 'غير محدد')`;
    groupExpr = selectExpr;
  } else if (groupBy === 'salesperson') {
    joinClause = `LEFT JOIN subledger_entities se ON se.id = pi.salesperson_id`;
    selectExpr = `COALESCE(se.name, 'بلا بائع')`;
    groupExpr = selectExpr;
  } else if (groupBy === 'branch') {
    joinClause = `LEFT JOIN subledger_entities se ON se.id = pi.warehouse_id`;
    selectExpr = `COALESCE(se.name, 'غير محدد')`;
    groupExpr = selectExpr;
  } else {
    return res.status(400).json({ error: 'groupBy غير صالح' });
  }
  const { rows } = await pool.query(
    `SELECT ${selectExpr} AS group_value, SUM(l.qty)::numeric AS qty,
       SUM(l.qty * l.unit_price)::numeric AS revenue, COUNT(DISTINCT pi.id) AS invoice_count
     FROM pos_invoice_lines l JOIN pos_invoices pi ON pi.id = l.invoice_id
     ${joinClause}
     WHERE pi.doc_type = 'sale' AND ($1::date IS NULL OR pi.business_date >= $1) AND ($2::date IS NULL OR pi.business_date <= $2)
     GROUP BY ${groupExpr} ORDER BY revenue DESC`,
    params
  );
  res.json(rows.map((r) => ({ group_value: r.group_value, qty: Number(r.qty), revenue: Number(r.revenue), invoice_count: Number(r.invoice_count) })));
}));

// ---------- تقرير الإرجاع/التبادل ----------
// كل إشعار دائن (مردود)، مع فارق السعر وبيان الصنف الجديد فقط عندما يكون المردود جزءاً فعلياً
// من تبادل سريع (pos_invoices.exchange_new_invoice_id من migration 047) — لا تخمين لأي ربط
// بين مستندين غير مرتبطين فعلياً في قاعدة البيانات.
router.get('/exchanges-returns', asyncHandler(async (req, res) => {
  const { from, to } = await resolveRangeFromQuery(req.query);
  const { rows } = await pool.query(
    `SELECT pi.number, pi.issued_at, pi.business_date, pi.total AS return_total, pi.return_reason,
       orig.number AS original_invoice_number, newinv.number AS new_invoice_number, newinv.total AS new_invoice_total,
       CASE WHEN pi.exchange_new_invoice_id IS NOT NULL THEN newinv.total - pi.total ELSE NULL END AS price_difference,
       CASE WHEN pi.exchange_new_invoice_id IS NOT NULL THEN 'تبادل' ELSE 'إرجاع' END AS kind,
       CASE WHEN pi.pay_account_id = (SELECT id FROM accounts WHERE code = '2200') THEN 'قسيمة/رصيد عميل' ELSE 'نقدي/أصلي' END AS refund_mode
     FROM pos_invoices pi
     LEFT JOIN pos_invoices orig ON orig.id = pi.original_invoice_id
     LEFT JOIN pos_invoices newinv ON newinv.id = pi.exchange_new_invoice_id
     WHERE pi.doc_type = 'credit_note' AND ($1::date IS NULL OR pi.business_date >= $1) AND ($2::date IS NULL OR pi.business_date <= $2)
     ORDER BY pi.issued_at DESC`,
    [from || null, to || null]
  );
  res.json(rows.map((r) => ({
    ...r, return_total: Number(r.return_total), new_invoice_total: r.new_invoice_total != null ? Number(r.new_invoice_total) : null,
    price_difference: r.price_difference != null ? Number(r.price_difference) : null,
  })));
}));

// ---------- أثر الخصم (عروض/يدوي) على الهامش ----------
// الهامش = الإيراد الصافي (بعد الضريبة) ناقص تكلفة البضاعة المباعة — نفس تعريف الهامش
// المستخدَم في reports/management/profit-by-branch، على مستوى السطر بدل الفاتورة كاملة.
router.get('/discount-impact', asyncHandler(async (req, res) => {
  const { from, to } = await resolveRangeFromQuery(req.query);
  const { rows } = await pool.query(
    `SELECT
       CASE WHEN l.discount_source = 'promotion' THEN COALESCE(p.name, 'عرض محذوف') ELSE 'خصم يدوي (كاشير)' END AS label,
       l.discount_source,
       SUM(l.qty)::numeric AS qty,
       SUM((l.list_price - l.unit_price) * l.qty)::numeric AS discount_gross,
       SUM((l.list_price - l.unit_price) * l.qty / (CASE WHEN l.taxable THEN 1.15 ELSE 1 END))::numeric AS discount_net,
       SUM(l.qty * l.unit_price / (CASE WHEN l.taxable THEN 1.15 ELSE 1 END))::numeric AS revenue_net,
       SUM(l.qty * l.unit_cost)::numeric AS cogs
     FROM pos_invoice_lines l
     JOIN pos_invoices pi ON pi.id = l.invoice_id
     LEFT JOIN promotions p ON p.id = l.promotion_id
     WHERE pi.doc_type = 'sale' AND l.discount_source IS NOT NULL
       AND ($1::date IS NULL OR pi.business_date >= $1) AND ($2::date IS NULL OR pi.business_date <= $2)
     GROUP BY label, l.discount_source
     ORDER BY discount_gross DESC`,
    [from || null, to || null]
  );
  res.json(rows.map((r) => {
    const revenueNet = Number(r.revenue_net), cogs = Number(r.cogs), discountNet = Number(r.discount_net);
    const marginAfter = Math.round((revenueNet - cogs) * 100) / 100;
    const marginBefore = Math.round((marginAfter + discountNet) * 100) / 100;
    return {
      label: r.label, discount_source: r.discount_source, qty: Number(r.qty),
      discount_gross: Number(r.discount_gross), discount_net: discountNet,
      margin_before: marginBefore, margin_after: marginAfter,
    };
  }));
}));

module.exports = router;
