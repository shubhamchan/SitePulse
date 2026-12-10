/**
 * Monthly plan against the work done (admin): the plan the admin enters at the start of each month, and the work the
 * site engineers' chats report, day and night shift added up, month by month and till date.
 */
const router = require('express').Router();
const { requireRole } = require('../middleware/auth');
const wrap = require('../utils/wrap');
const MP = require('../services/monthlyPlan');
const realtime = require('../realtime');

router.use(requireRole('admin'));

// GET /api/monthly-plan?building=<id>&to=YYYY-MM-DD&month=YYYY-MM (the month shown day by day)
router.get('/', wrap(async (req, res) => {
  const data = await MP.view(req.user, { building: req.query.building, to: req.query.to, month: req.query.month });
  if (!data) return res.status(404).json({ error: 'No building found' });
  res.json(data);
}));

// buildings whose plan for this month is not entered yet
router.get('/missing', wrap(async (req, res) => res.json(await MP.missingPlans())));

// PUT /api/monthly-plan/<building>/<YYYY-MM> { values: { piles, concrete, slab, <work key> }, note }
router.put('/:building/:month', wrap(async (req, res) => {
  try {
    const row = await MP.savePlan(req.params.building, req.params.month, req.body || {}, req.user);
    realtime.toAdmins('dashboard:update', { building: req.params.building });
    res.json({ ok: true, plan: row });
  } catch (e) {
    if (e.status) return res.status(e.status).json({ error: e.message });
    throw e;
  }
}));

// POST /api/monthly-plan/<building>/items { name, unit, total, activity | element }: a new work in the plan
router.post('/:building/items', wrap(async (req, res) => {
  try {
    res.status(201).json(await MP.addItem(req.params.building, req.body || {}));
  } catch (e) {
    if (e.status) return res.status(e.status).json({ error: e.message });
    throw e;
  }
}));

module.exports = router;
