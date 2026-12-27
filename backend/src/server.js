require('dotenv').config();
const path = require('path');
const express = require('express');
const cors = require('cors');

const { requireAuth, requireRole } = require('./middleware/auth');
const setupRoutes = require('./routes/setup');
const authRoutes = require('./routes/auth');
const accountsRoutes = require('./routes/accounts');
const subledgerRoutes = require('./routes/subledger');
const journalRoutes = require('./routes/journal');
const reportsRoutes = require('./routes/reports');
const reportsCustomersRoutes = require('./routes/reportsCustomers');
const reportsSuppliersRoutes = require('./routes/reportsSuppliers');
const reportsInventoryRoutes = require('./routes/reportsInventory');
const reportsWorkOrdersRoutes = require('./routes/reportsWorkOrders');
const reportsSalesRoutes = require('./routes/reportsSales');
const reportsManagementRoutes = require('./routes/reportsManagement');
const settingsRoutes = require('./routes/settings');
const channelsRoutes = require('./routes/channels');
const inventoryRoutes = require('./routes/inventory');
const unitsRoutes = require('./routes/units');
const priceListsRoutes = require('./routes/priceLists');
const customFieldsRoutes = require('./routes/customFields');
const serialsRoutes = require('./routes/serials');
const stockReservationsRoutes = require('./routes/stockReservations');
const wasteRoutes = require('./routes/waste');
const workOrdersRoutes = require('./routes/workOrders');
const depositsRoutes = require('./routes/deposits');
const govtServicesRoutes = require('./routes/govtServices');
const propertiesRoutes = require('./routes/properties');
const leasesRoutes = require('./routes/leases');
const reportsPropertiesRoutes = require('./routes/reportsProperties');
const ownersRoutes = require('./routes/owners');
const managementContractsRoutes = require('./routes/managementContracts');
const ownerExpensesRoutes = require('./routes/ownerExpenses');
const ownerPayoutsRoutes = require('./routes/ownerPayouts');
const leadsRoutes = require('./routes/leads');
const reportsOwnersRoutes = require('./routes/reportsOwners');
const measurementProfilesRoutes = require('./routes/measurementProfiles');
const bulkOrdersRoutes = require('./routes/bulkOrders');
const packingOrdersRoutes = require('./routes/packingOrders');
const itemVariantsRoutes = require('./routes/itemVariants');
const promotionsRoutes = require('./routes/promotions');
const commissionRulesRoutes = require('./routes/commissionRules');
const appointmentsRoutes = require('./routes/appointments');
const reportsDepositsRoutes = require('./routes/reportsDeposits');
const reportsGovtServicesRoutes = require('./routes/reportsGovtServices');
const reportsSalonRoutes = require('./routes/reportsSalon');
const fuelStationRoutes = require('./routes/fuelStation');
const reportsFuelStationRoutes = require('./routes/reportsFuelStation');
const hotelRoutes = require('./routes/hotel');
const reportsHotelRoutes = require('./routes/reportsHotel');
const reportsApparelRoutes = require('./routes/reportsApparel');
const demoDataRoutes = require('./routes/demoData');
const posRoutes = require('./routes/pos');
const usersRoutes = require('./routes/users');
const customersRoutes = require('./routes/customers');
const suppliersRoutes = require('./routes/suppliers');
const employeesRoutes = require('./routes/employees');
const disbursementsRoutes = require('./routes/disbursements');
const purchaseRequestsRoutes = require('./routes/purchaseRequests');
const purchaseQuoteRequestsRoutes = require('./routes/purchaseQuoteRequests');
const purchaseRequisitionsRoutes = require('./routes/purchaseRequisitions');
const purchaseOrdersRoutes = require('./routes/purchaseOrders');
const purchaseInvoicesRoutes = require('./routes/purchaseInvoices');
const purchaseReturnsRoutes = require('./routes/purchaseReturns');
const salesQuotesRoutes = require('./routes/salesQuotes');
const salesOrdersRoutes = require('./routes/salesOrders');
const salesInvoicesRoutes = require('./routes/salesInvoices');
const salesReturnsRoutes = require('./routes/salesReturns');
const exportRoutes = require('./routes/export');
const branchOrdersRoutes = require('./routes/branchOrders');
const productionRoutes = require('./routes/production');
const reservationsRoutes = require('./routes/reservations');
const fiscalYearsRoutes = require('./routes/fiscalYears');
const licenseRoutes = require('./routes/license');
const vendorRoutes = require('./routes/vendor');
const backupRoutes = require('./routes/backup');

const app = express();
app.use(cors({ origin: process.env.CORS_ORIGIN || true, credentials: true }));
app.use(express.json({ limit: '5mb' }));

app.get('/api/health', (req, res) => res.json({ ok: true }));

// Once a license has lapsed past its grace period with expiry_behavior='read_only_after_grace',
// block new writes to core business data — but never logins, settings, user management,
// backup/export, or license activation/vendor access, since point 5 explicitly requires data
// never to be held hostage and export/backup to always stay available. A missing or still-
// valid license is the overwhelmingly common case and costs one cheap indexed query.
const { getActiveLicense, computeLicenseStatus } = require('./services/licensing');
const { pool: _pool } = require('./db/pool');
async function blockWritesIfReadOnly(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  try {
    const license = await getActiveLicense(_pool);
    const status = computeLicenseStatus(license);
    if (status.isReadOnly) {
      return res.status(403).json({ error: `انتهت مدة الاشتراك وفترة السماح (${license.grace_period_days} يوماً) — البرنامج في وضع القراءة فقط الآن. التصدير والنسخ الاحتياطي ما زالا متاحين، ولن تُفقد أي بيانات. جدّد الترخيص من الإعدادات ← عام ← الاشتراك والترخيص.` });
    }
  } catch { /* licensing not configured on this install at all — never block */ }
  next();
}

app.use('/api/setup', setupRoutes);
app.use('/api/auth', authRoutes);
app.use('/api/accounts', requireAuth, requireRole('admin', 'accountant'), blockWritesIfReadOnly, accountsRoutes);
app.use('/api/subledger', requireAuth, requireRole('admin', 'accountant'), blockWritesIfReadOnly, subledgerRoutes);
app.use('/api/journal', requireAuth, requireRole('admin', 'accountant'), blockWritesIfReadOnly, journalRoutes);
app.use('/api/reports', requireAuth, requireRole('admin', 'accountant'), reportsRoutes);
app.use('/api/reports/customers', requireAuth, requireRole('admin', 'accountant'), reportsCustomersRoutes);
app.use('/api/reports/suppliers', requireAuth, requireRole('admin', 'accountant'), reportsSuppliersRoutes);
app.use('/api/reports/inventory', requireAuth, requireRole('admin', 'accountant'), reportsInventoryRoutes);
app.use('/api/reports/work-orders', requireAuth, requireRole('admin', 'accountant'), reportsWorkOrdersRoutes);
app.use('/api/reports/deposits', requireAuth, requireRole('admin', 'accountant'), reportsDepositsRoutes);
app.use('/api/reports/govt-services', requireAuth, requireRole('admin', 'accountant'), reportsGovtServicesRoutes);
app.use('/api/reports/salon', requireAuth, requireRole('admin', 'accountant'), reportsSalonRoutes);
app.use('/api/reports/apparel', requireAuth, requireRole('admin', 'accountant'), reportsApparelRoutes);
app.use('/api/demo-data', requireAuth, demoDataRoutes);
app.use('/api/reports/sales', requireAuth, requireRole('admin', 'accountant'), reportsSalesRoutes);
app.use('/api/reports/management', requireAuth, requireRole('admin', 'accountant'), reportsManagementRoutes);
app.use('/api/settings', requireAuth, settingsRoutes);
app.use('/api/channels', requireAuth, blockWritesIfReadOnly, channelsRoutes);
app.use('/api/inventory', requireAuth, blockWritesIfReadOnly, inventoryRoutes);
app.use('/api/units', requireAuth, blockWritesIfReadOnly, unitsRoutes);
app.use('/api/price-lists', requireAuth, blockWritesIfReadOnly, priceListsRoutes);
app.use('/api/custom-fields', requireAuth, blockWritesIfReadOnly, customFieldsRoutes);
app.use('/api/serials', requireAuth, blockWritesIfReadOnly, serialsRoutes);
app.use('/api/stock-reservations', requireAuth, blockWritesIfReadOnly, stockReservationsRoutes);
app.use('/api/waste', requireAuth, blockWritesIfReadOnly, wasteRoutes);
app.use('/api/work-orders', requireAuth, blockWritesIfReadOnly, workOrdersRoutes);
app.use('/api/deposits', requireAuth, blockWritesIfReadOnly, depositsRoutes);
app.use('/api/govt-services', requireAuth, blockWritesIfReadOnly, govtServicesRoutes);
app.use('/api/measurement-profiles', requireAuth, blockWritesIfReadOnly, measurementProfilesRoutes);
app.use('/api/bulk-orders', requireAuth, blockWritesIfReadOnly, bulkOrdersRoutes);
app.use('/api/packing-orders', requireAuth, blockWritesIfReadOnly, packingOrdersRoutes);
app.use('/api/inventory', requireAuth, blockWritesIfReadOnly, itemVariantsRoutes);
app.use('/api/promotions', requireAuth, blockWritesIfReadOnly, promotionsRoutes);
app.use('/api/commission-rules', requireAuth, blockWritesIfReadOnly, commissionRulesRoutes);
app.use('/api/appointments', requireAuth, blockWritesIfReadOnly, appointmentsRoutes);
app.use('/api/fuel', requireAuth, blockWritesIfReadOnly, fuelStationRoutes);
app.use('/api/reports/fuel', requireAuth, requireRole('admin', 'accountant'), reportsFuelStationRoutes);
app.use('/api/properties', requireAuth, blockWritesIfReadOnly, propertiesRoutes);
app.use('/api/leases', requireAuth, blockWritesIfReadOnly, leasesRoutes);
app.use('/api/reports/properties', requireAuth, requireRole('admin', 'accountant'), reportsPropertiesRoutes);
app.use('/api/owners', requireAuth, blockWritesIfReadOnly, ownersRoutes);
app.use('/api/management-contracts', requireAuth, blockWritesIfReadOnly, managementContractsRoutes);
app.use('/api/owner-expenses', requireAuth, blockWritesIfReadOnly, ownerExpensesRoutes);
app.use('/api/owner-payouts', requireAuth, blockWritesIfReadOnly, ownerPayoutsRoutes);
app.use('/api/leads', requireAuth, blockWritesIfReadOnly, leadsRoutes);
app.use('/api/reports/owners', requireAuth, requireRole('admin', 'accountant'), reportsOwnersRoutes);
app.use('/api/hotel', requireAuth, blockWritesIfReadOnly, hotelRoutes);
app.use('/api/reports/hotel', requireAuth, requireRole('admin', 'accountant'), reportsHotelRoutes);
app.use('/api/pos', requireAuth, blockWritesIfReadOnly, posRoutes);
app.use('/api/users', requireAuth, requireRole('admin'), usersRoutes);
app.use('/api/customers', requireAuth, blockWritesIfReadOnly, customersRoutes);
app.use('/api/suppliers', requireAuth, blockWritesIfReadOnly, suppliersRoutes);
app.use('/api/employees', requireAuth, blockWritesIfReadOnly, employeesRoutes);
app.use('/api/disbursements', requireAuth, blockWritesIfReadOnly, disbursementsRoutes);
app.use('/api/purchase-requests', requireAuth, blockWritesIfReadOnly, purchaseRequestsRoutes);
app.use('/api/purchase-quote-requests', requireAuth, blockWritesIfReadOnly, purchaseQuoteRequestsRoutes);
app.use('/api/purchase-requisitions', requireAuth, blockWritesIfReadOnly, purchaseRequisitionsRoutes);
app.use('/api/purchase-orders', requireAuth, blockWritesIfReadOnly, purchaseOrdersRoutes);
app.use('/api/purchase-invoices', requireAuth, blockWritesIfReadOnly, purchaseInvoicesRoutes);
app.use('/api/purchase-returns', requireAuth, blockWritesIfReadOnly, purchaseReturnsRoutes);
app.use('/api/sales-quotes', requireAuth, blockWritesIfReadOnly, salesQuotesRoutes);
app.use('/api/sales-orders', requireAuth, blockWritesIfReadOnly, salesOrdersRoutes);
app.use('/api/sales-invoices', requireAuth, blockWritesIfReadOnly, salesInvoicesRoutes);
app.use('/api/sales-returns', requireAuth, blockWritesIfReadOnly, salesReturnsRoutes);
app.use('/api/export', requireAuth, exportRoutes);
app.use('/api/branch-orders', requireAuth, blockWritesIfReadOnly, branchOrdersRoutes);
app.use('/api/production-orders', requireAuth, blockWritesIfReadOnly, productionRoutes);
app.use('/api/reservations', requireAuth, blockWritesIfReadOnly, reservationsRoutes);
app.use('/api/fiscal-years', requireAuth, requireRole('admin', 'accountant'), fiscalYearsRoutes);
app.use('/api/license', requireAuth, licenseRoutes);
app.use('/api/vendor', vendorRoutes);
app.use('/api/backup', requireAuth, requireRole('admin'), backupRoutes);

const frontendDir = path.join(__dirname, '..', '..', 'frontend');
app.use(express.static(frontendDir));
app.get(/^(?!\/api).*/, (req, res) => res.sendFile(path.join(frontendDir, 'index.html')));

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  const status = err.status || 500;
  if (status >= 500) console.error(err);
  res.status(status).json({ error: err.message || 'خطأ في الخادم' });
});

// PORT=0 asks the OS for a free ephemeral port instead of a fixed one — the Electron app
// uses this (see electron/backendHost.js) since nothing external needs to know the port in
// advance; the window is simply pointed at whatever port actually got bound. Docker/dev
// keep relying on a fixed, known port, so the default here stays 4000 when PORT is unset.
const port = process.env.PORT !== undefined ? Number(process.env.PORT) : 4000;
// The Electron app binds 127.0.0.1 only (no need/desire for LAN exposure); Docker/dev
// keep the previous 0.0.0.0 default so container port-publishing keeps working.
const host = process.env.HOST || '0.0.0.0';
let resolveReady;
const readyPromise = new Promise((resolve) => { resolveReady = resolve; });
const server = app.listen(port, host, () => {
  // With PORT=0 the OS picks the real port, which server.address().port reports — the
  // closed-over `port` variable would still just be 0 in that case.
  const actualPort = server.address().port;
  console.log(`ERP API listening on ${host}:${actualPort}`);
  require('./services/scheduler').start();
  require('./services/backup').recordPendingRestoreAudit().catch((err) => console.error('recordPendingRestoreAudit error:', err));
  require('./services/backupScheduler').start();
  resolveReady({ port: actualPort, host });
});

module.exports = { app, server, ready: readyPromise };
