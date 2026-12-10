const router = require('express').Router();
const { Project, Conversation, OpenItem, Milestone, Record, WorkItem, Message } = require('../models');
const { requireRole, isAdmin } = require('../middleware/auth');
const wrap = require('../utils/wrap');
const M = require('../models');
const R = require('../services/buildingRollup');
const P = require('../services/planning');
const { withPlace } = require('../services/itemPlace');

/**
 * The project's buildings, each with all its floors together: one entry per building
 * (a building written with its floor, "Hospital 1B - 1st Floor", belongs to "Hospital 1B").
 */
async function buildingGroups(project, workItems) {
  const groups = new Map();
  const groupOf = (name) => {
    const base = R.baseBuilding(name);
    const k = base.toLowerCase();
    if (!groups.has(k)) groups.set(k, { name: base, sources: [], locations: [] });
    const g = groups.get(k);
    if (!g.sources.includes(name)) g.sources.push(name);
    return g;
  };
  const addLoc = (g, building, floor) => {
    const key = `${building}|${floor}`;
    if (g.locations.some((l) => l.key === key)) return;
    g.locations.push({ key, building, floor, label: floor || R.splitBuilding(building).floor || building });
  };
  for (const b of project.buildings || []) {
    const g = groupOf(b.name);
    if ((b.floors || []).length) b.floors.forEach((f) => addLoc(g, b.name, f));
    else addLoc(g, b.name, '');
  }
  for (const a of workItems) if (a.building) addLoc(groupOf(a.building), a.building, a.floor || '');
  const wd = project.settings?.workingDays?.length ? project.settings.workingDays : undefined;
  const updates = await R.loadUpdates(M, workItems.map((a) => a._id));
  const today = P.dayKey();
  return [...groups.values()].map((g) => {
    const items = workItems.filter((a) => a.building && R.sameBuilding(a.building, g.name));
    g.locations.sort((x, z) => R.byLevel(x.label, z.label));
    return { ...g, floors: g.locations.length, rollup: items.length ? R.rollup(items, { asOf: today, wd, updates, timeline: true }) : null };
  });
}

const startOfToday = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d; };

// Admin dashboard
router.get('/dashboard', requireRole('admin'), wrap(async (req, res) => {
  const p = req.query.project ? { project: req.query.project } : {};
  const soon = new Date(Date.now() + 14 * 864e5);
  const [projects, openItems, milestones, conversations, toVerify, activeCalls, callsToday] = await Promise.all([
    Project.countDocuments(),
    OpenItem.find({ ...p, status: 'open' }).sort({ dueDate: 1 }).populate('project', 'name').populate('engineer', 'name').populate('workItem', 'activity building floor').lean(),
    Milestone.find({ ...p, status: { $ne: 'completed' }, $or: [{ plannedDate: { $lte: soon } }, { revisedDate: { $lte: soon } }, { status: { $in: ['at_risk', 'delayed'] } }] })
      .sort({ plannedDate: 1 }).populate('project', 'name').lean(),
    Conversation.find(p).sort({ createdAt: -1 }).limit(8).select('-state -messages').populate('project', 'name').populate('engineer', 'name').lean(),
    Record.countDocuments({ ...p, confirmation: 'verify' }),
    Conversation.countDocuments({ ...p, status: 'active' }),
    Conversation.countDocuments({ ...p, createdAt: { $gte: startOfToday() } }),
  ]);
  const now = Date.now();
  res.json({
    stats: {
      projects, activeCalls, callsToday, toVerify,
      openItems: openItems.length,
      overdueItems: openItems.filter((o) => o.dueDate && new Date(o.dueDate) < now).length,
      milestonesAtRisk: milestones.filter((m) => ['at_risk', 'delayed'].includes(m.status)).length,
    },
    openItems: openItems.map(withPlace), milestones, conversations,
  });
}));

// Engineer home
router.get('/me/home', wrap(async (req, res) => {
  const me = req.user._id;
  const [activeCalls, recentCalls, openItems, unread, lastMessage] = await Promise.all([
    Conversation.find({ engineer: me, status: 'active' }).sort({ createdAt: -1 }).select('-state -messages -report -saveErrors').populate('project', 'name').lean(),
    Conversation.find({ engineer: me, status: { $ne: 'active' } }).sort({ createdAt: -1 }).limit(5).select('-state -messages -report -saveErrors').populate('project', 'name').lean(),
    OpenItem.find({ status: 'open', $or: [{ engineer: me }, { responsible: req.user.name }] }).sort({ dueDate: 1 }).populate('project', 'name').populate('engineer', 'name').populate('workItem', 'activity building floor').lean(),
    Message.countDocuments({ engineer: me, senderRole: { $ne: 'engineer' }, readByEngineerAt: null }),
    Message.findOne({ engineer: me }).sort({ createdAt: -1 }).populate('sender', 'name role').lean(),
  ]);
  res.json({ activeCalls, recentCalls, openItems: openItems.map(withPlace), unread, lastMessage });
}));

// Per-project summary cards
router.get('/projects/stats', wrap(async (req, res) => {
  const [progress, issues, risk, calls] = await Promise.all([
    WorkItem.aggregate([{ $group: { _id: '$project', avg: { $avg: '$progress' }, count: { $sum: 1 } } }]),
    OpenItem.aggregate([{ $match: { status: 'open' } }, { $group: { _id: '$project', count: { $sum: 1 } } }]),
    Milestone.aggregate([{ $match: { status: { $in: ['at_risk', 'delayed'] } } }, { $group: { _id: '$project', count: { $sum: 1 } } }]),
    Conversation.aggregate([{ $group: { _id: '$project', last: { $max: '$createdAt' } } }]),
  ]);
  const out = {};
  const put = (rows, fn) => rows.forEach((r) => { out[r._id] = { ...(out[r._id] || {}), ...fn(r) }; });
  put(progress, (r) => ({ avgProgress: Math.round(r.avg || 0), workItems: r.count }));
  put(issues, (r) => ({ openItems: r.count }));
  put(risk, (r) => ({ atRisk: r.count }));
  put(calls, (r) => ({ lastCallAt: r.last }));
  res.json(out);
}));

// Full project view
router.get('/projects/:id/overview', wrap(async (req, res) => {
  const project = await Project.findById(req.params.id).lean();
  if (!project) return res.status(404).json({ error: 'Project not found' });
  const where = { project: project._id };
  const convWhere = isAdmin(req) ? where : { ...where, engineer: req.user._id };
  const [workItems, milestones, openItems, conversations] = await Promise.all([
    WorkItem.find(where).sort({ building: 1, floor: 1, plannedDate: 1 }).lean(),
    Milestone.find(where).sort({ plannedDate: 1 }).lean(),
    OpenItem.find(where).sort({ status: -1, dueDate: 1 }).lean(),
    Conversation.find(convWhere).sort({ createdAt: -1 }).select('-state -messages').populate('engineer', 'name').lean(),
  ]);
  res.json({ project, workItems, milestones, openItems, conversations, buildingGroups: await buildingGroups(project, workItems) });
}));

module.exports = router;
