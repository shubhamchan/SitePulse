/** Admin monitoring: activity-wise planned vs actual, delays and reasons, today's AI conversations. */
const router = require('express').Router();
const { WorkItem, Project, ProgressUpdate, Conversation, OpenItem, Report, User } = require('../models');
const P = require('../services/planning');
const R = require('../services/buildingRollup');
const wrap = require('../utils/wrap');

router.get('/overview', wrap(async (req, res) => {
  const pq = req.query.project ? { project: req.query.project } : {};
  const today = P.dayKey();
  const since = P.addDaysKey(today, -30);
  const startOfToday = new Date(`${today}T00:00:00Z`);
  startOfToday.setTime(startOfToday.getTime() - 6 * 3600 * 1000); // covers IST/UTC differences for "today"
  const [acts, projects, recent, convs, openItems, reports, engineers] = await Promise.all([
    WorkItem.find({ ...pq }).select('-history').lean(),
    Project.find(req.query.project ? { _id: req.query.project } : {}).select('name settings').lean(),
    ProgressUpdate.find({ ...pq, date: { $gte: since } }).sort({ reportedAt: -1 }).lean(),
    Conversation.find({ ...pq, $or: [{ status: 'active' }, { createdAt: { $gte: startOfToday } }] }).select('-state -messages').populate('engineer', 'name').populate('activities', 'activity building floor').lean(),
    OpenItem.find({ ...pq, status: 'open' }).lean(),
    Report.find({ ...pq, status: 'ready' }).sort({ generatedAt: -1 }).limit(6).populate('engineer', 'name').populate('activities', 'activity building floor').lean(),
    User.find({ role: 'engineer', deletedAt: null }).select('name').lean(),
  ]);
  const proj = Object.fromEntries(projects.map((p) => [String(p._id), p]));
  const eng = Object.fromEntries(engineers.map((e) => [String(e._id), e.name]));
  const lastBy = {};
  for (const u of recent) if (u.source === 'ai_conversation' && !lastBy[String(u.activity)]) lastBy[String(u.activity)] = u;

  const activities = acts.map((a) => {
    const wd = proj[String(a.project)]?.settings?.workingDays;
    const sched = P.scheduleStatus(a, today, wd);
    const u = lastBy[String(a._id)] || null;
    return {
      _id: a._id, activity: a.activity, project: a.project, projectName: proj[String(a.project)]?.name, location: [a.building, a.floor].filter(Boolean).join(', '),
      measure: a.measure, unit: a.measure === 'quantity' ? a.unit : '%', quantity: a.quantity, completedQuantity: a.completedQuantity, progress: a.progress,
      dailyTarget: a.dailyTarget, todayTarget: P.targetFor(a, today, wd), status: a.status, plannedStart: a.plannedStart, plannedDate: a.plannedDate,
      engineer: a.responsibleEngineer ? { _id: a.responsibleEngineer, name: eng[String(a.responsibleEngineer)] || 'Unknown' } : null,
      schedule: sched,
      updatedToday: Boolean(u && u.date === today),
      lastUpdate: u && { date: u.date, todayQuantity: u.todayQuantity, plannedTarget: u.plannedTarget, shortfall: u.shortfall, delayReason: u.delayReason, delayCategory: u.delayCategory, tomorrowTarget: u.tomorrowTarget, expectedRecoveryDate: u.expectedRecoveryDate, conversation: u.conversation },
    };
  });
  const delayed = activities.filter((a) => a.status !== 'completed' && (a.schedule.behind || (a.lastUpdate && a.lastUpdate.date === today && a.lastUpdate.shortfall > 0)));
  const reasons = {};
  for (const u of recent) {
    if (!u.delayCategory) continue;
    const r = (reasons[u.delayCategory] = reasons[u.delayCategory] || { category: u.delayCategory, count: 0, examples: [] });
    r.count += 1;
    if (r.examples.length < 3 && u.delayReason && !r.examples.includes(u.delayReason)) r.examples.push(u.delayReason);
  }
  // each building with all its floors together: one row per activity (floors added up / averaged)
  const recentBy = new Map();
  for (const u of [...recent].reverse()) { const k = String(u.activity); if (!recentBy.has(k)) recentBy.set(k, []); recentBy.get(k).push({ ...u, date: u.date || P.dayKey(u.reportedAt) }); }
  const decoratedById = new Map(activities.map((x) => [String(x._id), x]));
  const bGroups = new Map();
  for (const a of acts) {
    if (!a.building) continue;
    const k = `${a.project}|${R.baseBuilding(a.building).toLowerCase()}`;
    if (!bGroups.has(k)) bGroups.set(k, []);
    bGroups.get(k).push(a);
  }
  const byBuilding = [...bGroups.values()].map((items) => {
    const p = proj[String(items[0].project)];
    const wd = p?.settings?.workingDays?.length ? p.settings.workingDays : undefined;
    const r = R.rollup(items, { asOf: today, wd, updates: recentBy });
    const pendingOf = (rows) => rows.filter((f) => { const x = decoratedById.get(String(f.id)); return x && x.status !== 'completed' && !x.updatedToday && x.engineer; }).length;
    return {
      project: items[0].project, projectName: p?.name, building: R.baseBuilding(items[0].building), overall: r.overall,
      types: r.byType.map((t) => ({ ...t, pendingFloors: pendingOf(t.floorRows), updatedFloors: t.floorRows.filter((f) => decoratedById.get(String(f.id))?.updatedToday).length })),
    };
  }).sort((x, z) => `${x.projectName}|${x.building}`.localeCompare(`${z.projectName}|${z.building}`, undefined, { numeric: true }));
  const overdue = openItems.filter((o) => o.dueDate && P.dayKey(o.dueDate) < today).length;
  res.json({
    date: today,
    stats: {
      activities: activities.length,
      delayed: delayed.length,
      updatedToday: activities.filter((a) => a.updatedToday).length,
      pendingUpdates: activities.filter((a) => a.status !== 'completed' && !a.updatedToday && a.engineer).length,
      activeConversations: convs.filter((c) => c.status === 'active').length,
      completedToday: convs.filter((c) => c.status === 'completed').length,
      openActions: openItems.length,
      overdueActions: overdue,
    },
    activities, delayed, byBuilding,
    reasons: Object.values(reasons).sort((a, b) => b.count - a.count),
    conversations: convs.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)),
    reports,
  });
}));

// Action items (open items) with their project, activity and engineer
router.get('/actions', wrap(async (req, res) => {
  const q = {};
  ['project', 'status', 'category', 'engineer'].forEach((k) => req.query[k] && (q[k] = req.query[k]));
  const items = await OpenItem.find(q).sort({ status: -1, dueDate: 1, createdAt: -1 }).limit(Math.min(+req.query.limit || 500, 2000))
    .populate('project', 'name').populate('workItem', 'activity unit building floor').populate('engineer', 'name').lean();
  const today = P.dayKey();
  const { withPlace } = require('../services/itemPlace');
  res.json(items.map(withPlace).map((o) => ({ ...o, overdue: o.status === 'open' && Boolean(o.dueDate) && P.dayKey(o.dueDate) < today })));
}));

module.exports = router;
