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
const settingsRoutes = require('./routes/settings');
const channelsRoutes = require('./routes/channels');
const inventoryRoutes = require('./routes/inventory');
const posRoutes = require('./routes/pos');
const usersRoutes = require('./routes/users');
const customersRoutes = require('./routes/customers');
const disbursementsRoutes = require('./routes/disbursements');
const purchaseRequestsRoutes = require('./routes/purchaseRequests');
const exportRoutes = require('./routes/export');
const branchOrdersRoutes = require('./routes/branchOrders');
const productionRoutes = require('./routes/production');
const reservationsRoutes = require('./routes/reservations');
const fiscalYearsRoutes = require('./routes/fiscalYears');
const backupRoutes = require('./routes/backup');

const app = express();
app.use(cors({ origin: process.env.CORS_ORIGIN || true, credentials: true }));
app.use(express.json({ limit: '5mb' }));

app.get('/api/health', (req, res) => res.json({ ok: true }));

app.use('/api/setup', setupRoutes);
app.use('/api/auth', authRoutes);
app.use('/api/accounts', requireAuth, requireRole('admin', 'accountant'), accountsRoutes);
app.use('/api/subledger', requireAuth, requireRole('admin', 'accountant'), subledgerRoutes);
app.use('/api/journal', requireAuth, requireRole('admin', 'accountant'), journalRoutes);
app.use('/api/reports', requireAuth, requireRole('admin', 'accountant'), reportsRoutes);
app.use('/api/settings', requireAuth, settingsRoutes);
app.use('/api/channels', requireAuth, channelsRoutes);
app.use('/api/inventory', requireAuth, inventoryRoutes);
app.use('/api/pos', requireAuth, posRoutes);
app.use('/api/users', requireAuth, requireRole('admin'), usersRoutes);
app.use('/api/customers', requireAuth, customersRoutes);
app.use('/api/disbursements', requireAuth, disbursementsRoutes);
app.use('/api/purchase-requests', requireAuth, purchaseRequestsRoutes);
app.use('/api/export', requireAuth, exportRoutes);
app.use('/api/branch-orders', requireAuth, branchOrdersRoutes);
app.use('/api/production-orders', requireAuth, productionRoutes);
app.use('/api/reservations', requireAuth, reservationsRoutes);
app.use('/api/fiscal-years', requireAuth, requireRole('admin', 'accountant'), fiscalYearsRoutes);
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
