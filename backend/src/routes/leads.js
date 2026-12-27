// طلب R — التسويق والعملاء المحتملون (بند 9، غير اختياري بنص المواصفة).
const express = require('express');
const { pool, withTransaction } = require('../db/pool');
const { asyncHandler, ApiError } = require('../middleware/asyncHandler');
const { requireRole } = require('../middleware/auth');
const leasesService = require('../services/leases');
const { getAccountByCode } = require('../services/inventory');
const recovery = require('../services/recovery');
const ownerTrust = require('../services/ownerTrust');

const router = express.Router();
const staff = requireRole('admin', 'accountant');

// ---------- الوحدات الشاغرة المعروضة للتسويق ----------
router.get('/vacant-units', staff, asyncHandler(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT u.*, p.name AS property_name, p.code AS property_code, p.address
     FROM property_units u JOIN properties p ON p.id = u.property_id
     WHERE u.status = 'vacant' AND u.is_active ORDER BY p.name, u.code`
  );
  res.json(rows);
}));

// ---------- العملاء المحتملون ----------
router.get('/', staff, asyncHandler(async (req, res) => {
  const { status } = req.query;
  const params = []; let where = '1=1';
  if (status) { params.push(status); where += ` AND status = $${params.length}`; }
  const { rows } = await pool.query(`SELECT * FROM leads WHERE ${where} ORDER BY created_at DESC`, params);
  res.json(rows);
}));

router.get('/:id', staff, asyncHandler(async (req, res) => {
  const { rows } = await pool.query('SELECT * FROM leads WHERE id = $1', [req.params.id]);
  if (!rows[0]) throw new ApiError(404, 'العميل المحتمل غير موجود');
  const { rows: viewings } = await pool.query(
    `SELECT v.*, u.code AS unit_code, p.name AS property_name FROM lead_viewings v
     JOIN property_units u ON u.id = v.unit_id JOIN properties p ON p.id = u.property_id
     WHERE v.lead_id = $1 ORDER BY v.scheduled_at DESC`,
    [req.params.id]
  );
  res.json({ ...rows[0], viewings });
}));

router.post('/', staff, asyncHandler(async (req, res) => {
  const { name, phone, budgetMin, budgetMax, areaPreference, unitTypePreference, notes } = req.body;
  if (!name) throw new ApiError(400, 'اسم العميل المحتمل مطلوب');
  const { rows } = await pool.query(
    `INSERT INTO leads (name, phone, budget_min, budget_max, area_preference, unit_type_preference, notes, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
    [name, phone || null, budgetMin || null, budgetMax || null, areaPreference || null, unitTypePreference || null, notes || null, req.user.id]
  );
  res.status(201).json(rows[0]);
}));

router.put('/:id', staff, asyncHandler(async (req, res) => {
  const { status, notes, phone, budgetMin, budgetMax, areaPreference, unitTypePreference } = req.body;
  const { rows } = await pool.query(
    `UPDATE leads SET status = COALESCE($1, status), notes = COALESCE($2, notes), phone = COALESCE($3, phone),
       budget_min = COALESCE($4, budget_min), budget_max = COALESCE($5, budget_max),
       area_preference = COALESCE($6, area_preference), unit_type_preference = COALESCE($7, unit_type_preference),
       updated_at = now() WHERE id = $8 RETURNING *`,
    [status || null, notes ?? null, phone ?? null, budgetMin ?? null, budgetMax ?? null, areaPreference ?? null, unitTypePreference ?? null, req.params.id]
  );
  if (!rows[0]) throw new ApiError(404, 'العميل المحتمل غير موجود');
  res.json(rows[0]);
}));

router.post('/:id/viewings', staff, asyncHandler(async (req, res) => {
  const { unitId, scheduledAt, note } = req.body;
  if (!unitId || !scheduledAt) throw new ApiError(400, 'الوحدة وموعد المعاينة مطلوبان');
  const { rows } = await pool.query(
    `INSERT INTO lead_viewings (lead_id, unit_id, scheduled_at, note, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING *`,
    [req.params.id, unitId, scheduledAt, note || null, req.user.id]
  );
  await pool.query(`UPDATE leads SET status = CASE WHEN status = 'new' THEN 'viewing' ELSE status END, updated_at = now() WHERE id = $1`, [req.params.id]);
  res.status(201).json(rows[0]);
}));

router.put('/viewings/:viewingId', staff, asyncHandler(async (req, res) => {
  const { status, note } = req.body;
  const { rows } = await pool.query(
    `UPDATE lead_viewings SET status = COALESCE($1, status), note = COALESCE($2, note) WHERE id = $3 RETURNING *`,
    [status || null, note ?? null, req.params.viewingId]
  );
  if (!rows[0]) throw new ApiError(404, 'المعاينة غير موجودة');
  res.json(rows[0]);
}));

// ---------- تحويل عميل محتمل إلى مستأجر وعقد بزر واحد ----------
router.post('/:id/convert', staff, asyncHandler(async (req, res) => {
  const {
    propertyUnitIds, startDate, endDate, rentAmount, periodType, payTiming,
    escalationPercent, escalationAmount, gracePeriodDays, securityDepositAmount,
    leaseNo, taxTreatment, cashierId, payMethodLabel,
  } = req.body;
  const result = await withTransaction(async (client) => {
    const { rows: leadRows } = await client.query('SELECT * FROM leads WHERE id = $1', [req.params.id]);
    const lead = leadRows[0];
    if (!lead) throw new ApiError(404, 'العميل المحتمل غير موجود');
    // تحويل إلى بطاقة عميل بنوع "مستأجر" — نفس بناء customers.js's POST / بالحرف، بدل تكراره
    // بشكل مختلف، فيبقى المستأجر الناتج بطاقة عميل عادية تماماً كأي مستأجر أُنشئ من شاشة العملاء.
    const arAccount = await getAccountByCode(client, '1100');
    const { rows: countRows } = await client.query('SELECT COUNT(*)::int AS n FROM subledger_entities WHERE control_account_id = $1', [arAccount.id]);
    const code = `CUST-${countRows[0].n + 1}`;
    const extra = { phone: lead.phone || null, notes: null, customerType: 'tenant', loyaltyPoints: 0 };
    const { rows: tenantRows } = await client.query(
      `INSERT INTO subledger_entities (control_account_id, code, name, extra) VALUES ($1,$2,$3,$4) RETURNING *`,
      [arAccount.id, code, lead.name, extra]
    );
    const tenant = tenantRows[0];
    const { rows: companyRows } = await client.query('SELECT * FROM companies ORDER BY created_at LIMIT 1');
    const company = companyRows[0];
    const leaseResult = await leasesService.createLease(client, {
      propertyUnitIds, tenantEntityId: tenant.id, startDate, endDate, rentAmount, periodType, payTiming,
      escalationPercent, escalationAmount, gracePeriodDays, securityDepositAmount, leaseNo,
      taxTreatment, cashierId, payMethodLabel, company, createdBy: req.user.id,
    });
    await client.query(
      `UPDATE leads SET status = 'contract', converted_tenant_id = $1, converted_lease_id = $2, updated_at = now() WHERE id = $3`,
      [tenant.id, leaseResult.lease.id, req.params.id]
    );
    // نفس استدعاء عمولة التأجير الجديد في POST /leases (routes/leases.js) — لا يُتوقَّف بلا عمولة
    // لمجرد أن العقد مرّ عبر تحويل عميل محتمل بدل شاشة عقود الإيجار مباشرة.
    await ownerTrust.postLeasingCommission(client, { leaseId: leaseResult.lease.id, kind: 'new', createdBy: req.user.id, entryDate: startDate });
    return { tenant, lease: leaseResult.lease };
  });
  await recovery.logSecurityEvent(pool, { eventType: 'lead_converted', userId: req.user.id, email: req.user.username, detail: `تحويل عميل محتمل ${req.params.id} إلى عقد إيجار` });
  res.status(201).json(result);
}));

module.exports = router;
