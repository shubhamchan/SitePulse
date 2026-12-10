/**
 * Express application: middleware + all API routes.
 * Created without listening, so tests can mount it on any HTTP server.
 */
const path = require('node:path');
const express = require('express');
const cors = require('cors');
const morgan = require('morgan');
// Works with both CommonJS export styles of these packages (default vs named export)
const helmetPkg = require('helmet');
const helmet = typeof helmetPkg === 'function' ? helmetPkg : helmetPkg.default;
const rateLimitPkg = require('express-rate-limit');
const rateLimit = rateLimitPkg.rateLimit || rateLimitPkg.default || rateLimitPkg;
const { dbStatus } = require('./config/db');
const M = require('./models');
const crud = require('./routes/crud');
const llm = require('./services/llm');
const { requireAuth, requireRole } = require('./middleware/auth');
const log = require('./utils/log');

function createApp({ serveClient = true } = {}) {
  const app = express();
  app.set('trust proxy', 1);
  app.use(helmet({ contentSecurityPolicy: false, crossOriginEmbedderPolicy: false }));
  app.use(cors({ origin: process.env.CLIENT_URL || true, exposedHeaders: ['Content-Disposition'] }));
  const keepRaw = (req, res, buf) => { req.rawBody = buf; }; // raw body for webhook signatures
  app.use(express.json({ limit: '1mb', verify: keepRaw }));
  app.use(express.urlencoded({ extended: false, limit: '256kb', verify: keepRaw })); // Twilio posts form data
  if (process.env.NODE_ENV !== 'test') app.use(morgan(process.env.NODE_ENV === 'production' ? 'combined' : 'dev'));

  app.get('/api/health', (req, res) => {
    const db = dbStatus();
    res.json({
      ok: true, db: db.connected, dbError: db.connected ? null : db.error, llm: llm.enabled(),
      whatsapp: require('./services/whatsapp').enabled(), voice: require('./services/twilioVoice').enabled(),
      scheduler: process.env.SCHEDULER_ENABLED !== 'false',
    });
  });

  // Every other API call needs the database
  app.use('/api', (req, res, next) => (dbStatus().connected ? next() : res.status(503).json({
    error: 'The database is not connected. Check MONGO_URI in server/.env and make sure MongoDB is running.',
    code: 'DB_NOT_CONNECTED',
  })));

  // Public
  const authLimiter = (max) => rateLimit({ windowMs: 15 * 60 * 1000, limit: max, standardHeaders: true, legacyHeaders: false, message: { error: 'Too many attempts. Try again in a few minutes.' } });
  app.use('/api/auth/login', authLimiter(20));
  app.use('/api/auth/register', authLimiter(10));
  app.use('/api/auth/forgot', authLimiter(5));
  app.use('/api/auth/reset', authLimiter(10));
  app.use('/api/auth', require('./routes/auth'));

  // Provider webhooks (public, verified by signatures)
  app.use('/api/webhooks/whatsapp', require('./routes/whatsappWebhook'));
  app.use('/api/voice/twilio', require('./routes/voice'));

  // Everything below needs a signed-in user
  app.use('/api', requireAuth);
  app.use('/api', require('./routes/dashboard')); // before CRUD so /projects/stats is not read as an id
  app.use('/api/activities', require('./routes/activities'));
  app.use('/api/analytics', requireRole('admin'), require('./routes/analytics'));
  app.use('/api/rounds', requireRole('admin'), require('./routes/rounds'));
  app.use('/api/reports', require('./routes/reports'));
  app.use('/api/engineers', requireRole('admin'), require('./routes/engineers'));
  app.use('/api/settings', requireRole('admin'), require('./routes/settings'));
  app.use('/api/chats', require('./routes/chat'));
  app.use('/api/conversations', require('./routes/conversations'));
  app.use('/api/buildings', require('./routes/buildings'));
  app.use('/api/dashboards', require('./routes/dashboards'));
  app.use('/api/constraints', require('./routes/constraints'));
  app.use('/api/pm', require('./routes/pm')); // engineers for their own building, admins for any
  app.use('/api/labour', require('./routes/labour')); // each engineer their own labour; the admin the building's total
  app.use('/api/productivity', require('./routes/productivity')); // labour against the work done, per engineer and day
  app.use('/api/monthly-plan', require('./routes/monthlyPlan')); // the admin's monthly plan against the work done (day + night)
  app.use('/api/daily-records', require('./routes/dailyRecordFill')); // admin only, checked on the route
  app.use('/api/daily-records', requireRole('admin'), crud(M.DailyRecord, { filters: ['project', 'building', 'date', 'engineer'], sort: { date: -1 }, readOnly: true }));
  app.use('/api/projects', require('./routes/projectTeam'));
  app.use('/api/projects', crud(M.Project, { sort: { name: 1 }, allowDelete: false }));
  app.use('/api/workitems', crud(M.WorkItem, { filters: ['project', 'building', 'floor', 'status'], sort: { plannedDate: 1 } }));
  app.use('/api/milestones', crud(M.Milestone, { filters: ['project', 'building', 'floor', 'status'], sort: { plannedDate: 1 } }));
  app.use('/api/openitems', require('./routes/openItemReply')); // admin only, checked on the route
  app.use('/api/openitems', crud(M.OpenItem, { filters: ['project', 'building', 'floor', 'status', 'category', 'workItem', 'engineer'], sort: { dueDate: 1 }, updateRole: ['admin', 'engineer'] }));
  app.use('/api/progress-updates', crud(M.ProgressUpdate, { filters: ['project', 'activity', 'engineer', 'conversation', 'date', 'source'], sort: { reportedAt: -1 }, readOnly: true }));
  app.use('/api/records', crud(M.Record, { filters: ['project', 'conversation', 'category', 'confirmation'], sort: { createdAt: -1 }, readOnly: true }));
  app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));

  if (serveClient) {
    // Serve the built React app in production
    const clientDist = path.join(__dirname, '..', '..', 'client', 'dist');
    app.use(express.static(clientDist));
    app.get(/^\/(?!api|socket\.io).*/, (req, res, next) => res.sendFile(path.join(clientDist, 'index.html'), (err) => err && next()));
  }

  // Error handler
  app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
    const status = err.status || err.statusCode || (err.name === 'ValidationError' || err.name === 'CastError' ? 400 : err.code === 11000 ? 409 : 500);
    if (status >= 500) log.error('request.failed', { method: req.method, url: req.originalUrl, error: err.message, stack: err.stack });
    // In development the real reason is shown so problems can be reported precisely
    const detail = process.env.NODE_ENV === 'production' ? '' : ` (${err.message})`;
    const message = status >= 500 ? `The server hit an error. Please try again.${detail}` : err.code === 11000 ? 'This record already exists.' : err.message;
    res.status(status).json({ error: message });
  });
  return app;
}

module.exports = { createApp };
