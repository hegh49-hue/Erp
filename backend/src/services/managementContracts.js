// طلب R — عقد الإدارة مع المالك: قواعد الأتعاب والعمولات وشروط الصرف والسقف (بند 2 من
// المواصفة). محتوى تجاري بحت هنا، لا محاسبة — كل القيود الفعلية في services/ownerTrust.js الذي
// يقرأ هذا الجدول وقت الحاجة فقط.
const { ApiError } = require('../middleware/asyncHandler');

async function listManagementContracts(client, { propertyId, ownerEntityId, status } = {}) {
  const params = []; let where = '1=1';
  if (propertyId) { params.push(propertyId); where += ` AND mc.property_id = $${params.length}`; }
  if (ownerEntityId) { params.push(ownerEntityId); where += ` AND mc.owner_entity_id = $${params.length}`; }
  if (status) { params.push(status); where += ` AND mc.status = $${params.length}`; }
  const { rows } = await client.query(
    `SELECT mc.*, p.name AS property_name, p.code AS property_code, se.name AS owner_name
     FROM management_contracts mc JOIN properties p ON p.id = mc.property_id JOIN subledger_entities se ON se.id = mc.owner_entity_id
     WHERE ${where} ORDER BY mc.created_at DESC`,
    params
  );
  return rows;
}

async function getManagementContract(client, id) {
  const { rows } = await client.query('SELECT * FROM management_contracts WHERE id = $1', [id]);
  if (!rows[0]) throw new ApiError(404, 'عقد الإدارة غير موجود');
  return rows[0];
}

/** عقد الإدارة الفعّال الوحيد لعقار معيّن الآن (بند 12 في migration 055: عقار بعقدي إدارة
 * فعّالين من مالكين مختلفين غير مدعوم عمداً). يُستخدَم من ownerTrust.js لحل قواعد الأتعاب. */
async function getActiveManagementContractForProperty(client, propertyId) {
  const { rows } = await client.query(
    `SELECT * FROM management_contracts WHERE property_id = $1 AND status = 'active' LIMIT 1`,
    [propertyId]
  );
  return rows[0] || null;
}

function validateFeeFields({ feePercent, feeAmount, leasingCommissionPercent, leasingCommissionAmount, renewalCommissionPercent, renewalCommissionAmount }) {
  if (feePercent != null && feeAmount != null) throw new ApiError(400, 'أتعاب الإدارة إما نسبة أو مبلغ ثابت، وليس كلاهما');
  if (leasingCommissionPercent != null && leasingCommissionAmount != null) throw new ApiError(400, 'عمولة التأجير إما نسبة أو مبلغ ثابت، وليس كلاهما');
  if (renewalCommissionPercent != null && renewalCommissionAmount != null) throw new ApiError(400, 'عمولة التجديد إما نسبة أو مبلغ ثابت، وليس كلاهما');
}

async function createManagementContract(client, {
  propertyId, ownerEntityId, startDate, endDate, feeBasis, feePercent, feeAmount,
  leasingCommissionPercent, leasingCommissionAmount, renewalCommissionPercent, renewalCommissionAmount,
  feeTaxTreatment, payoutTermsDays, minRetainedBalance, expenseApprovalThreshold, createdBy,
}) {
  if (!propertyId || !ownerEntityId || !startDate) throw new ApiError(400, 'العقار والمالك وتاريخ البداية مطلوبة');
  validateFeeFields({ feePercent, feeAmount, leasingCommissionPercent, leasingCommissionAmount, renewalCommissionPercent, renewalCommissionAmount });
  if (feePercent == null && feeAmount == null) throw new ApiError(400, 'يرجى تحديد أتعاب الإدارة (نسبة أو مبلغ ثابت)');
  const existing = await getActiveManagementContractForProperty(client, propertyId);
  if (existing) throw new ApiError(409, 'يوجد عقد إدارة فعّال بالفعل لهذا العقار — أنهِه أولاً قبل إضافة عقد جديد');
  const { rows } = await client.query(
    `INSERT INTO management_contracts (
       property_id, owner_entity_id, start_date, end_date, fee_basis, fee_percent, fee_amount,
       leasing_commission_percent, leasing_commission_amount, renewal_commission_percent, renewal_commission_amount,
       fee_tax_treatment, payout_terms_days, min_retained_balance, expense_approval_threshold, created_by
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) RETURNING *`,
    [propertyId, ownerEntityId, startDate, endDate || null, feeBasis || 'collected', feePercent || null, feeAmount || null,
      leasingCommissionPercent || null, leasingCommissionAmount || null, renewalCommissionPercent || null, renewalCommissionAmount || null,
      feeTaxTreatment || 'taxable', payoutTermsDays || 0, minRetainedBalance || 0, expenseApprovalThreshold || null, createdBy]
  );
  return rows[0];
}

async function endManagementContract(client, { id, endDate }) {
  const { rows } = await client.query(
    `UPDATE management_contracts SET status = 'ended', end_date = COALESCE($1, end_date) WHERE id = $2 RETURNING *`,
    [endDate || null, id]
  );
  if (!rows[0]) throw new ApiError(404, 'عقد الإدارة غير موجود');
  return rows[0];
}

module.exports = {
  listManagementContracts, getManagementContract, getActiveManagementContractForProperty,
  createManagementContract, endManagementContract,
};
