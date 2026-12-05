/**
 * Project activities (stored as WorkItem): admin data entry, schedule status, progress history.
 * Progress is never overwritten silently: every change creates a ProgressUpdate record.
 */
const router = require('express').Router();
const { WorkItem, Project, User, ProgressUpdate, OpenItem } = require('../models');
const { validateActivity } = require('../services/validation');
const P = require('../services/planning');
const R = require('../services/buildingRollup');
const { requireRole } = require('../middleware/auth');
const wrap = require('../utils/wrap');

const workingDaysOf = (project) => (project?.settings?.workingDays?.length ? project.settings.workingDays : P.DEFAULT_WORKING_DAYS);

async function decorate(list) {
  if (!list.length) return [];
  const projectIds = [...new Set(list.map((a) => String(a.project)))];
  const [projects, engineers, updates] = await Promise.all([
    Project.find({ _id: { $in: projectIds } }).select('name settings').lean(),
    User.find({ _id: { $in: list.map((a) => a.responsibleEngineer).filter(Boolean) } }).select('name phone').lean(),
    ProgressUpdate.find({ activity: { $in: list.map((a) => a._id) } }).sort({ reportedAt: -1 }).limit(list.length * 2 + 20).lean(),
  ]);
  const proj = Object.fromEntries(projects.map((p) => [String(p._id), p]));
  const eng = Object.fromEntries(engineers.map((e) => [String(e._id), e]));
  const last = {};
  for (const u of updates) if (!last[String(u.activity)]) last[String(u.activity)] = u;
  const key = P.dayKey();
  return list.map((a) => {
    const wd = workingDaysOf(proj[String(a.project)]);
    return {
      ...a,
      projectName: proj[String(a.project)]?.name,
      engineer: a.responsibleEngineer ? eng[String(a.responsibleEngineer)] || null : null,
      schedule: P.scheduleStatus(a, key, wd),
      todayTarget: P.targetFor(a, key, wd),
      lastUpdate: last[String(a._id)] || null,
    };
  });
}

async function checkRefs(data, projectId) {
  if (data.responsibleEngineer) {
    const e = await User.findOne({ _id: data.responsibleEngineer, role: 'engineer', deletedAt: null }).lean();
    if (!e) return 'The responsible engineer was not found';
  }
  if (projectId && !(await Project.exists({ _id: projectId }))) return 'Project not found';
  return null;
}

/** Records an admin change of progress as a history entry. */
async function adminProgressRecord(activity, before, after, by, note) {
  const qty = P.isQuantity(after);
  await ProgressUpdate.create({
    project: after.project, activity: after._id, engineer: after.responsibleEngineer || undefined, source: 'admin',
    date: P.dayKey(after.lastUpdateAt || new Date()), reportedAt: new Date(), activityName: after.activity, measure: qty ? 'quantity' : 'percent', unit: qty ? after.unit : '%',
    totalQuantity: qty ? after.quantity : null, previousQuantity: qty ? before?.completedQuantity ?? null : null, cumulativeQuantity: qty ? after.completedQuantity : null,
    remainingQuantity: qty ? Math.max(0, after.quantity - after.completedQuantity) : null,
    previousPercent: before ? P.percentOf(before) : null, currentPercent: P.percentOf(after), confirmation: 'confirmed',
    notes: `${note} by ${by}`,
  });
}

function derive(data, current = {}) {
  const merged = { ...current, ...data };
  const qty = merged.measure === 'quantity' || (!merged.measure && merged.quantity > 0 && merged.unit);
  if (qty) {
    merged.measure = 'quantity';
    const done = Number(merged.completedQuantity) || 0;
    data.measure = 'quantity';
    data.progress = Math.min(100, Math.round((done / Number(merged.quantity)) * 1000) / 10);
    if (!data.status && current.status !== 'on_hold') data.status = done >= merged.quantity ? 'completed' : done > 0 ? 'in_progress' : current.status === 'in_progress' ? 'in_progress' : 'not_started';
  } else {
    data.measure = 'percent';
    if (data.progress !== undefined && !data.status && current.status !== 'on_hold') data.status = data.progress >= 100 ? 'completed' : data.progress > 0 ? 'in_progress' : 'not_started';
  }
  return data;
}

// List activities (filters: project, engineer, status, delayed=true)
router.get('/', wrap(async (req, res) => {
  const q = {};
  if (req.query.project) q.project = req.query.project;
  if (req.query.engineer) q.responsibleEngineer = req.query.engineer;
  if (req.query.status) q.status = req.query.status;
  if (req.user.role === 'engineer' && req.query.mine === 'true') q.responsibleEngineer = req.user._id;
  const list = await decorate(await WorkItem.find(q).select('-history').sort({ plannedStart: 1, activity: 1 }).lean());
  res.json(req.query.delayed === 'true' ? list.filter((a) => a.schedule.behind || (a.lastUpdate && a.lastUpdate.shortfall > 0)) : list);
}));

// One activity with its full progress history and the planned vs actual curve
// common activities with their default way of measuring progress (for the admin's activity form)
router.get('/types', wrap(async (req, res) => res.json(require('../config/activityTypes').ACTIVITY_TYPES)));

router.get('/:id', wrap(async (req, res) => {
  const a = await WorkItem.findById(req.params.id).select('-history').lean();
  if (!a) return res.status(404).json({ error: 'Activity not found' });
  const [decorated] = await decorate([a]);
  const project = await Project.findById(a.project).select('name settings').lean();
  const wd = workingDaysOf(project);
  const [history, actionItems] = await Promise.all([
    ProgressUpdate.find({ activity: a._id }).sort({ reportedAt: 1 }).populate('engineer', 'name').lean(),
    OpenItem.find({ workItem: a._id }).sort({ status: -1, dueDate: 1 }).lean(),
  ]);
  // planned vs actual series by day
  const today = P.dayKey();
  const startKey = a.plannedStart ? P.dayKey(a.plannedStart) : history[0]?.date || today;
  const endKey = [today, a.plannedDate ? P.dayKey(a.plannedDate) : today].sort()[1];
  const span = Math.max(1, Math.round((P.keyToDate(endKey) - P.keyToDate(startKey)) / 864e5));
  const step = Math.max(1, Math.ceil(span / 60));
  const actualByDay = {};
  for (const u of history) {
    const v = P.isQuantity(a) ? u.cumulativeQuantity : u.currentPercent;
    if (v !== null && v !== undefined && u.date) actualByDay[u.date] = v;
  }
  const curve = [];
  let lastActual = null;
  for (let k = startKey, i = 0; k <= endKey; k = P.addDaysKey(k, 1), i++) {
    if (actualByDay[k] !== undefined) lastActual = actualByDay[k];
    if (i % step === 0 || k === endKey || actualByDay[k] !== undefined) {
      curve.push({ date: k, planned: P.plannedToDate(a, k, wd), actual: k <= today ? lastActual : null });
    }
  }
  // the same activity on all floors of this building, added together
  let combined = null;
  if (a.building) {
    const siblings = (await WorkItem.find({ project: a.project }).select('-history').lean())
      .filter((x) => x.building && R.sameBuilding(x.building, a.building) && R.typeKey(x) === R.typeKey(a));
    if (siblings.length > 1) {
      const updates = await R.loadUpdates(require('../models'), siblings.map((x) => x._id));
      const roll = R.rollup(siblings, { asOf: today, wd, updates });
      combined = { building: R.baseBuilding(a.building), ...roll.byType[0], ...R.typeCurve(siblings, { today, wd, updates }) };
    }
  }
  res.json({ ...decorated, project, history, actionItems, curve, combined });
}));

/** Validates and creates one activity. Returns { status, doc } or { status, error }. */
async function createActivity(body, user) {
  const { data, errors } = validateActivity(body);
  if (!body.project) errors.push('Project is required');
  if (errors.length) return { status: 400, error: errors.join('. '), errors };
  const refError = await checkRefs(data, body.project);
  if (refError) return { status: 400, error: refError };
  const dup = await WorkItem.exists({ project: body.project, activity: data.activity, building: data.building || '', floor: data.floor || '' });
  if (dup) return { status: 409, error: 'An activity with this name already exists at this location' };

  derive(data);
  // no engineer chosen: the engineer assigned to this floor and work in the building
  if (!data.responsibleEngineer && data.building) {
    const proj = await Project.findById(body.project).select('buildings').lean();
    const eid = require('../services/team').engineerFor(proj, data.building, data.floor, data.activity);
    if (eid) data.responsibleEngineer = eid;
  }
  const hasProgress = (data.measure === 'quantity' ? data.completedQuantity : data.progress) > 0;
  // "Progress as of": the date the entered progress refers to (defaults to the previous working day)
  const asOf = body.progressAsOf ? new Date(`${String(body.progressAsOf).slice(0, 10)}T12:00:00Z`) : null;
  if (hasProgress) {
    const project = await Project.findById(body.project).select('settings').lean();
    data.lastUpdateAt = asOf || new Date(`${P.previousWorkingDay(P.dayKey(), workingDaysOf(project))}T12:00:00Z`);
    data.progressUpdatedAt = data.lastUpdateAt;
  }
  const created = await WorkItem.create({ ...data, project: body.project });
  if (hasProgress) await adminProgressRecord(created, null, created.toObject(), user.name, 'Baseline progress entered');
  return { status: 201, doc: created };
}

router.post('/', requireRole('admin'), wrap(async (req, res) => {
  const r = await createActivity(req.body, req.user);
  if (r.error) return res.status(r.status).json({ error: r.error, ...(r.errors ? { errors: r.errors } : {}) });
  res.status(201).json(r.doc);
}));

/**
 * Several activities at once, e.g. HVAC, plumbing and wiring on floors 1–9:
 * { project, building, floors: [...], items: [{ activity, measure, progress | quantity, unit, completedQuantity, dailyTarget }],
 *   plannedStart, plannedDate, responsibleEngineer, responsiblePerson, progressAsOf }
 * Every activity is validated on its own; duplicates are skipped and reported.
 */
router.post('/bulk', requireRole('admin'), wrap(async (req, res) => {
  const { project, building = '', floors, items, plannedStart, plannedDate, responsibleEngineer, responsiblePerson, progressAsOf } = req.body || {};
  if (!project) return res.status(400).json({ error: 'Project is required' });
  const list = (Array.isArray(items) ? items : []).filter((i) => i && String(i.activity || '').trim());
  if (!list.length) return res.status(400).json({ error: 'Choose at least one activity' });
  const where = Array.isArray(floors) && floors.length ? floors : [''];
  if (list.length * where.length > 300) return res.status(400).json({ error: 'Too many activities at once (maximum 300)' });
  const created = [];
  const skipped = [];
  for (const floor of where) {
    for (const item of list) {
      const body = {
        project, building, floor, plannedStart, plannedDate, responsibleEngineer, responsiblePerson, progressAsOf,
        ...item, measure: item.measure === 'quantity' ? 'quantity' : 'percent',
      };
      const r = await createActivity(body, req.user);
      if (r.doc) created.push({ _id: r.doc._id, activity: r.doc.activity, floor });
      else skipped.push({ activity: item.activity, floor, reason: r.error });
    }
  }
  res.status(created.length ? 201 : 400).json({ created, skipped, ...(created.length ? {} : { error: skipped[0]?.reason || 'Nothing was created' }) });
}));

router.patch('/:id', requireRole('admin'), wrap(async (req, res) => {
  const current = await WorkItem.findById(req.params.id).lean();
  if (!current) return res.status(404).json({ error: 'Activity not found' });
  const { data, errors } = validateActivity({ ...req.body, measure: req.body.measure || current.measure }, { partial: true });
  const merged = { ...current, ...data };
  if (merged.measure === 'quantity') {
    if (!(merged.quantity > 0)) errors.push('Total quantity is required for a quantity activity');
    if (merged.completedQuantity > merged.quantity) errors.push('Completed quantity cannot be more than the total quantity');
  }
  if (errors.length) return res.status(400).json({ error: errors.join('. '), errors });
  const refError = await checkRefs(data);
  if (refError) return res.status(400).json({ error: refError });
  derive(data, current);
  const progressChanged = (data.completedQuantity !== undefined && data.completedQuantity !== current.completedQuantity) || (current.measure !== 'quantity' && data.progress !== undefined && data.progress !== current.progress);
  if (progressChanged) {
    data.lastUpdateAt = req.body.progressAsOf ? new Date(`${String(req.body.progressAsOf).slice(0, 10)}T12:00:00Z`) : new Date();
    data.progressUpdatedAt = data.lastUpdateAt;
    data.progressConfirmation = 'confirmed';
  }
  const updated = await WorkItem.findByIdAndUpdate(req.params.id, { $set: data }, { new: true, runValidators: true }).lean();
  if (progressChanged) await adminProgressRecord(updated, current, updated, req.user.name, 'Progress corrected');
  res.json(updated);
}));

router.delete('/:id', requireRole('admin'), wrap(async (req, res) => {
  const used = await ProgressUpdate.exists({ activity: req.params.id, source: 'ai_conversation' });
  if (used) return res.status(409).json({ error: 'This activity has progress history from AI conversations. Put it on hold instead of deleting it, so the history is kept.' });
  await WorkItem.findByIdAndDelete(req.params.id);
  await ProgressUpdate.deleteMany({ activity: req.params.id });
  res.status(204).end();
}));

module.exports = router;
