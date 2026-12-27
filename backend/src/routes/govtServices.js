// مكتب خدمات وتعقيب معاملات (طلب G)، المرحلة 1 — كتالوج الخدمات، المعاملات (أوامر عمل عامة)،
// المصروفات نيابة عن العميل، عهدة المستندات، مستندات العميل المنتهية، والعقود المتكررة. انظر
// services/govtTransactions.js و migration 049 لتبرير كل قرار تصميم.
const express = require('express');
const { pool, withTransaction } = require('../db/pool');
const { asyncHandler, ApiError } = require('../middleware/asyncHandler');
const { requireRole } = require('../middleware/auth');
const gov = require('../services/govtTransactions');
const recovery = require('../services/recovery');

const router = express.Router();
const staff = requireRole('admin', 'accountant');
const adminOnly = requireRole('admin');

async function getCompany(client) {
  const { rows } = await client.query('SELECT * FROM companies ORDER BY created_at LIMIT 1');
  return rows[0];
}

// ---------- كتالوج الخدمات ----------
router.get('/catalog', staff, asyncHandler(async (req, res) => {
  const { rows } = await pool.query('SELECT * FROM govt_services ORDER BY name');
  res.json(rows);
}));

router.post('/catalog', adminOnly, asyncHandler(async (req, res) => {
  const { code, name, officeFeeAccountId, officeFeeTaxTreatment, officeFeeDefaultAmount, govtFeeAccountId, govtFeeTaxTreatment, govtFeeDefaultAmount, hasGovtFee, defaultExpectedDays } = req.body;
  if (!code || !name) throw new ApiError(400, 'الرمز والاسم مطلوبان');
  const { rows } = await pool.query(
    `INSERT INTO govt_services (code, name, office_fee_account_id, office_fee_tax_treatment, office_fee_default_amount,
       govt_fee_account_id, govt_fee_tax_treatment, govt_fee_default_amount, has_govt_fee, default_expected_days, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
    [code, name, officeFeeAccountId || null, officeFeeTaxTreatment || 'taxable', officeFeeDefaultAmount || null,
      govtFeeAccountId || null, govtFeeTaxTreatment || 'out_of_scope', govtFeeDefaultAmount || null, hasGovtFee !== false, defaultExpectedDays || null, req.user.id]
  );
  await recovery.logSecurityEvent(pool, { eventType: 'govt_service_catalog_created', userId: req.user.id, email: req.user.username, detail: `إضافة خدمة "${name}" للكتالوج` });
  res.status(201).json(rows[0]);
}));

router.put('/catalog/:id', adminOnly, asyncHandler(async (req, res) => {
  const { name, officeFeeAccountId, officeFeeTaxTreatment, officeFeeDefaultAmount, govtFeeAccountId, govtFeeTaxTreatment, govtFeeDefaultAmount, hasGovtFee, defaultExpectedDays, isActive } = req.body;
  const { rows } = await pool.query(
    `UPDATE govt_services SET name=$1, office_fee_account_id=$2, office_fee_tax_treatment=$3, office_fee_default_amount=$4,
       govt_fee_account_id=$5, govt_fee_tax_treatment=$6, govt_fee_default_amount=$7, has_govt_fee=$8, default_expected_days=$9, is_active=$10
     WHERE id=$11 RETURNING *`,
    [name, officeFeeAccountId || null, officeFeeTaxTreatment, officeFeeDefaultAmount || null, govtFeeAccountId || null,
      govtFeeTaxTreatment, govtFeeDefaultAmount || null, hasGovtFee !== false, defaultExpectedDays || null, isActive !== false, req.params.id]
  );
  if (!rows[0]) throw new ApiError(404, 'خدمة غير موجودة');
  await recovery.logSecurityEvent(pool, { eventType: 'govt_service_catalog_updated', userId: req.user.id, email: req.user.username, detail: `تعديل خدمة "${rows[0].name}"` });
  res.json(rows[0]);
}));

// ---------- المعاملات (أوامر عمل عامة kind='govt_transaction') ----------
router.post('/transactions', staff, asyncHandler(async (req, res) => {
  const { customerEntityId, govtServiceId, agentEntityId, officeFeeAmount, dueDate, note } = req.body;
  const result = await withTransaction((client) => gov.createTransaction(client, {
    customerEntityId, govtServiceId, agentEntityId, officeFeeAmount, dueDate, note, createdBy: req.user.id,
  }));
  await recovery.logSecurityEvent(pool, { eventType: 'govt_transaction_created', userId: req.user.id, email: req.user.username, detail: `فتح معاملة "${result.doc_no}"` });
  res.status(201).json(result);
}));

router.get('/transactions', staff, asyncHandler(async (req, res) => {
  const { status, customerId, agentId } = req.query;
  const conds = [`w.kind = 'govt_transaction'`];
  const params = [];
  if (status) { params.push(status); conds.push(`w.status = $${params.length}`); }
  if (customerId) { params.push(customerId); conds.push(`w.customer_entity_id = $${params.length}`); }
  if (agentId) { params.push(agentId); conds.push(`w.agent_entity_id = $${params.length}`); }
  const { rows } = await pool.query(
    `SELECT w.*, s.label AS stage_label, c.name AS customer_name, a.name AS agent_name, g.name AS service_name, g.code AS service_code
     FROM work_orders w
     LEFT JOIN work_order_stages s ON s.id = w.current_stage_id
     LEFT JOIN subledger_entities c ON c.id = w.customer_entity_id
     LEFT JOIN subledger_entities a ON a.id = w.agent_entity_id
     LEFT JOIN govt_services g ON g.id = w.govt_service_id
     WHERE ${conds.join(' AND ')} ORDER BY w.created_at DESC`,
    params
  );
  res.json(rows);
}));

router.get('/transactions/:id', staff, asyncHandler(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT w.*, s.label AS stage_label, c.name AS customer_name, a.name AS agent_name, g.name AS service_name, g.code AS service_code
     FROM work_orders w
     LEFT JOIN work_order_stages s ON s.id = w.current_stage_id
     LEFT JOIN subledger_entities c ON c.id = w.customer_entity_id
     LEFT JOIN subledger_entities a ON a.id = w.agent_entity_id
     LEFT JOIN govt_services g ON g.id = w.govt_service_id
     WHERE w.id = $1 AND w.kind = 'govt_transaction'`,
    [req.params.id]
  );
  if (!rows[0]) throw new ApiError(404, 'المعاملة غير موجودة');
  const { rows: fees } = await pool.query('SELECT * FROM govt_transaction_fees WHERE work_order_id = $1', [req.params.id]);
  const { rows: expenses } = await pool.query('SELECT * FROM onbehalf_expenses WHERE work_order_id = $1 ORDER BY created_at', [req.params.id]);
  const { rows: custody } = await pool.query('SELECT * FROM document_custody WHERE work_order_id = $1 ORDER BY received_at', [req.params.id]);
  const { rows: stageLog } = await pool.query(
    `SELECT sl.*, st.label AS stage_label, u.full_name AS entered_by_name FROM work_order_stage_log sl
     JOIN work_order_stages st ON st.id = sl.stage_id LEFT JOIN users u ON u.id = sl.entered_by
     WHERE sl.work_order_id = $1 ORDER BY sl.entered_at`,
    [req.params.id]
  );
  res.json({ ...rows[0], fees, expenses, custody, stageLog });
}));

router.post('/transactions/:id/onbehalf-expenses', staff, asyncHandler(async (req, res) => {
  const { customerEntityId, authority, amount, referenceNo, payMethodLabel, cashierId, businessDateOverride } = req.body;
  const result = await withTransaction((client) => gov.recordOnbehalfExpense(client, {
    workOrderId: req.params.id, customerEntityId, authority, amount: Number(amount), referenceNo, payMethodLabel, cashierId, businessDateOverride, user: req.user,
  }));
  await recovery.logSecurityEvent(pool, { eventType: 'onbehalf_expense_recorded', userId: req.user.id, email: req.user.username, detail: `تسجيل مصروف نيابة عن عميل (${authority}) ${amount}` });
  res.status(201).json(result);
}));

router.post('/transactions/:id/invoice', staff, asyncHandler(async (req, res) => {
  const { cashierId, payMethod, payEntityId, payMethodLabel, isFullTaxInvoice, drawFromTrustDepositId, businessDateOverride } = req.body;
  const result = await withTransaction(async (client) => {
    const company = await getCompany(client);
    return gov.invoiceTransaction(client, {
      workOrderId: req.params.id, cashierId, payMethod, payEntityId, payMethodLabel, isFullTaxInvoice, drawFromTrustDepositId, businessDateOverride, user: req.user, company,
    });
  });
  await recovery.logSecurityEvent(pool, { eventType: 'govt_transaction_invoiced', userId: req.user.id, email: req.user.username, detail: `فوترة معاملة (${result.invoice.total})` });
  res.status(201).json(result);
}));

// ---------- عهدة المستندات الأصلية ----------
router.post('/document-custody', staff, asyncHandler(async (req, res) => {
  const { customerEntityId, workOrderId, docType, docNumber, note } = req.body;
  const result = await withTransaction((client) => gov.receiveDocumentCustody(client, { customerEntityId, workOrderId, docType, docNumber, note, createdBy: req.user.id }));
  await recovery.logSecurityEvent(pool, { eventType: 'document_custody_received', userId: req.user.id, email: req.user.username, detail: `استلام عهدة مستند (${docType})` });
  res.status(201).json(result);
}));

router.post('/document-custody/:id/return', staff, asyncHandler(async (req, res) => {
  const { returnedTo } = req.body;
  const result = await withTransaction((client) => gov.returnDocumentCustody(client, { id: req.params.id, returnedTo, createdBy: req.user.id }));
  await recovery.logSecurityEvent(pool, { eventType: 'document_custody_returned', userId: req.user.id, email: req.user.username, detail: `تسليم/إعادة عهدة مستند ${req.params.id}` });
  res.json(result);
}));

router.get('/document-custody', staff, asyncHandler(async (req, res) => {
  const { customerId, status } = req.query;
  const conds = [];
  const params = [];
  if (customerId) { params.push(customerId); conds.push(`dc.customer_entity_id = $${params.length}`); }
  if (status) { params.push(status); conds.push(`dc.status = $${params.length}`); }
  const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
  const { rows } = await pool.query(
    `SELECT dc.*, c.name AS customer_name FROM document_custody dc JOIN subledger_entities c ON c.id = dc.customer_entity_id ${where} ORDER BY dc.received_at DESC`,
    params
  );
  res.json(rows);
}));

// ---------- مستندات العميل المنتهية ----------
router.post('/customer-documents', staff, asyncHandler(async (req, res) => {
  const { customerEntityId, docType, docNumber, issueDate, expiryDate, note } = req.body;
  if (!customerEntityId || !docType) throw new ApiError(400, 'العميل ونوع المستند مطلوبان');
  const { rows } = await pool.query(
    `INSERT INTO customer_documents (customer_entity_id, doc_type, doc_number, issue_date, expiry_date, note, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
    [customerEntityId, docType, docNumber || null, issueDate || null, expiryDate || null, note || null, req.user.id]
  );
  res.status(201).json(rows[0]);
}));

router.get('/customer-documents', staff, asyncHandler(async (req, res) => {
  const { customerId } = req.query;
  const { rows } = await pool.query(
    `SELECT cd.*, c.name AS customer_name FROM customer_documents cd JOIN subledger_entities c ON c.id = cd.customer_entity_id
     WHERE cd.is_active ${customerId ? 'AND cd.customer_entity_id = $1' : ''} ORDER BY cd.expiry_date`,
    customerId ? [customerId] : []
  );
  res.json(rows);
}));

router.get('/customer-documents/expiring', staff, asyncHandler(async (req, res) => {
  const days = Math.max(1, Number(req.query.days) || 30);
  const { rows } = await pool.query(
    `SELECT cd.*, c.name AS customer_name, c.code AS customer_code,
       CAST(julianday(cd.expiry_date) - julianday(date('now')) AS INTEGER) AS days_left
     FROM customer_documents cd JOIN subledger_entities c ON c.id = cd.customer_entity_id
     WHERE cd.is_active AND cd.expiry_date IS NOT NULL AND julianday(cd.expiry_date) - julianday(date('now')) <= $1
     ORDER BY cd.expiry_date`,
    [days]
  );
  res.json(rows);
}));

// ---------- عقود متكررة ----------
router.post('/recurring-contracts', staff, asyncHandler(async (req, res) => {
  const { customerEntityId, refType, refId, description, periodType, amount, revenueAccountId, taxTreatment, startDate, endDate, renewalAlertDays } = req.body;
  if (!customerEntityId || !description || !periodType || !(Number(amount) > 0) || !startDate) throw new ApiError(400, 'بيانات العقد غير مكتملة');
  const { rows } = await pool.query(
    `INSERT INTO recurring_contracts (customer_entity_id, ref_type, ref_id, description, period_type, amount, revenue_account_id, tax_treatment, start_date, end_date, next_invoice_date, renewal_alert_days, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$9,$11,$12) RETURNING *`,
    [customerEntityId, refType || null, refId || null, description, periodType, Number(amount), revenueAccountId || null, taxTreatment || 'taxable', startDate, endDate || null, renewalAlertDays || 30, req.user.id]
  );
  await recovery.logSecurityEvent(pool, { eventType: 'recurring_contract_created', userId: req.user.id, email: req.user.username, detail: `عقد متكرر جديد "${description}"` });
  res.status(201).json(rows[0]);
}));

router.get('/recurring-contracts', staff, asyncHandler(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT rc.*, c.name AS customer_name FROM recurring_contracts rc JOIN subledger_entities c ON c.id = rc.customer_entity_id ORDER BY rc.next_invoice_date`
  );
  res.json(rows);
}));

router.post('/recurring-contracts/generate-runs', staff, asyncHandler(async (req, res) => {
  const result = await withTransaction((client) => gov.generateDueRecurringRuns(client, { asOfDate: req.body.asOfDate }));
  res.status(201).json(result);
}));

router.get('/recurring-contract-runs', staff, asyncHandler(async (req, res) => {
  const { status } = req.query;
  const { rows } = await pool.query(
    `SELECT r.*, rc.description, rc.customer_entity_id, c.name AS customer_name FROM recurring_contract_runs r
     JOIN recurring_contracts rc ON rc.id = r.contract_id JOIN subledger_entities c ON c.id = rc.customer_entity_id
     ${status ? 'WHERE r.status = $1' : ''} ORDER BY r.period_start DESC`,
    status ? [status] : []
  );
  res.json(rows);
}));

router.post('/recurring-contract-runs/:id/approve', staff, asyncHandler(async (req, res) => {
  const { cashierId, payMethodLabel, isFullTaxInvoice } = req.body;
  const result = await withTransaction(async (client) => {
    const company = await getCompany(client);
    return gov.approveRecurringRun(client, { runId: req.params.id, cashierId, payMethodLabel, isFullTaxInvoice, createdBy: req.user.id, company });
  });
  await recovery.logSecurityEvent(pool, { eventType: 'recurring_contract_run_approved', userId: req.user.id, email: req.user.username, detail: `اعتماد دورة فوترة عقد متكرر (${result.total})` });
  res.status(201).json(result);
}));

module.exports = router;
