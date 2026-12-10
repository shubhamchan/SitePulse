/**
 * Dashboards: Portfolio (admin), Building progress (admin only), Safety, Procurement,
 * and their PowerPoint export (admin only).
 */
const router = require('express').Router();
const { requireRole } = require('../middleware/auth');
const wrap = require('../utils/wrap');
const D = require('../services/dashboards');
const daily = require('../services/dailyRecords');

router.get('/meta', wrap(async (req, res) => {
  const meta = await D.meta(req.user);
  meta.myBuilding = req.user.role === 'admin' ? null : (await daily.buildingOf(req.user._id))?._id || null;
  res.json(meta);
}));
router.get('/portfolio', requireRole('admin'), wrap(async (req, res) => res.json(await D.portfolio(req.user, req.query))));
// where each building stands today (current phase from its progress, days late, days left): shown on every dashboard
router.get('/status', requireRole('admin'), wrap(async (req, res) => res.json(await D.buildingStatus(req.user, req.query))));
// PowerPoint export (admin only): title slide, summary slide, one slide per chart / table
router.get('/:kind/export.pptx', requireRole('admin'), wrap(async (req, res) => {
  const { buildDashboardPpt } = require('../services/dashboardPpt');
  const kind = req.params.kind;
  if (!['portfolio', 'building'].includes(kind)) return res.status(404).json({ error: 'Unknown dashboard' });
  const data = kind === 'portfolio' ? await D.portfolio(req.user, req.query) : await D.buildingProgress(req.user, req.query.building, req.query);
  if (!data) return res.status(404).json({ error: 'Building not found' });
  const { buffer, fileName } = await buildDashboardPpt(kind, data);
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.presentationml.presentation');
  res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
  res.send(buffer);
}));

async function building(req, res) {
  const data = await D.buildingProgress(req.user, req.params.id, req.query);
  if (!data) return res.status(req.params.id ? 403 : 404).json({ error: req.params.id ? 'You can only see your own building' : 'No building is assigned to you yet' });
  res.json(data);
}
// the building dashboard is for the admin only
router.get('/building', requireRole('admin'), wrap(building));
router.get('/building/:id', requireRole('admin'), wrap(building));

module.exports = router;
