require('dotenv').config();
const path = require('path');
const express = require('express');
const cors = require('cors');

const { requireAuth } = require('./middleware/auth');
const authRoutes = require('./routes/auth');
const repsRoutes = require('./routes/reps');
const customersRoutes = require('./routes/customers');
const itemsRoutes = require('./routes/items');
const warehousesRoutes = require('./routes/warehouses');
const transfersRoutes = require('./routes/transfers');
const salesRoutes = require('./routes/sales');
const receiptsRoutes = require('./routes/receipts');
const settingsRoutes = require('./routes/settings');
const meRoutes = require('./routes/me');

const app = express();
app.use(cors({ origin: process.env.CORS_ORIGIN || true, credentials: true }));
app.use(express.json({ limit: '2mb' }));

app.get('/api/health', (req, res) => res.json({ ok: true }));

app.use('/api/auth', authRoutes);
app.use('/api/reps', requireAuth, repsRoutes);
app.use('/api/customers', requireAuth, customersRoutes);
app.use('/api/items', requireAuth, itemsRoutes);
app.use('/api/warehouses', requireAuth, warehousesRoutes);
app.use('/api/transfers', requireAuth, transfersRoutes);
app.use('/api/sales', requireAuth, salesRoutes);
app.use('/api/receipts', requireAuth, receiptsRoutes);
app.use('/api/settings', requireAuth, settingsRoutes);
app.use('/api/me', requireAuth, meRoutes);

// The rep PWA is a plain static site served from the same origin as the API — one Railway
// service, no separate frontend host or CORS dance for the phone to deal with.
const pwaDir = path.join(__dirname, '..', '..', 'rep-pwa');
app.use(express.static(pwaDir));
app.get(/^(?!\/api).*/, (req, res) => res.sendFile(path.join(pwaDir, 'index.html')));

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  const status = err.status || 500;
  if (status >= 500) console.error(err);
  res.status(status).json({ error: err.message || 'خطأ في الخادم' });
});

const port = process.env.PORT || 4100;
const host = process.env.HOST || '0.0.0.0';
app.listen(port, host, () => console.log(`Central server listening on ${host}:${port}`));

module.exports = { app };
