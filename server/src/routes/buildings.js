/**
 * Building master data (entered once per building by the admin) and the daily records behind the dashboards.
 */
const router = require('express').Router();
const { Building, User, DailyRecord, Project } = require('../models');
const { requireRole, isAdmin } = require('../middleware/auth');
const wrap = require('../utils/wrap');
const F = require('../config/formulas');
const daily = require('../services/dailyRecords');

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MONTH = /^\d{4}-\d{2}$/;
const num = (v) => (v === '' || v === null || v === undefined ? undefined : Number(v));

/** Validates and normalises the admin form. Returns { data } or { error }. */
function clean(body, { partial = false } = {}) {
  const d = {};
  const err = (m) => ({ error: m });
  if (!partial || body.name !== undefined) { if (!String(body.name || '').trim()) return err('Building name is required'); d.name = String(body.name).trim(); }
  if (!partial || body.project !== undefined) { if (!body.project) return err('Project is required'); d.project = body.project; }
  if (!partial || body.startDate !== undefined) { if (!DATE.test(body.startDate || '')) return err('Start date must be YYYY-MM-DD'); d.startDate = body.startDate; }
  if (body.plannedFinish !== undefined && body.plannedFinish !== '') { if (!DATE.test(body.plannedFinish)) return err('Planned finish must be YYYY-MM-DD'); d.plannedFinish = body.plannedFinish; }
  if (body.engineer !== undefined) d.engineer = body.engineer || null;
  if (body.projectBuilding !== undefined) d.projectBuilding = String(body.projectBuilding || '').trim() || undefined;
  if (body.concreteSource !== undefined) {
    if (!['auto', 'checklist', 'activities'].includes(body.concreteSource)) return err('Concrete source must be auto, checklist or activities');
    d.concreteSource = body.concreteSource;
  }
  if (body.totals) {
    d.totals = {};
    for (const k of ['piles', 'concreteM3', 'slabs', 'slabAreaM2', 'invoiceInr']) {
      const v = num(body.totals[k]);
      if (v !== undefined && (!Number.isFinite(v) || v < 0)) return err(`Total ${k} must be a number ≥ 0`);
      if (v !== undefined) d.totals[k] = v;
    }
  }
  if (body.baseline) {
    d.baseline = { slabsCompleted: [] };
    if (body.baseline.asOf) { if (!DATE.test(body.baseline.asOf)) return err('Baseline date must be YYYY-MM-DD'); d.baseline.asOf = body.baseline.asOf; }
    for (const k of ['piles', 'concreteM3', 'slabAreaM2', 'invoiceInr']) {
      const v = num(body.baseline[k]);
      if (v !== undefined && (!Number.isFinite(v) || v < 0)) return err(`Baseline ${k} must be a number ≥ 0`);
      if (v !== undefined) d.baseline[k] = v;
    }
    for (const s of body.baseline.slabsCompleted || []) {
      if (!DATE.test(s.completed_on || '')) return err('Each completed slab needs a completion date YYYY-MM-DD');
      d.baseline.slabsCompleted.push({ slab_no: num(s.slab_no), completed_on: s.completed_on, area_m2: num(s.area_m2) });
    }
  }
  if (body.actualStart) {
    d.actualStart = {};
    for (const k of ['piles', 'concrete', 'slab']) if (body.actualStart[k]) { if (!DATE.test(body.actualStart[k])) return err('Actual start dates must be YYYY-MM-DD'); d.actualStart[k] = body.actualStart[k]; }
  }
  if (body.phases) {
    d.phases = [];
    for (const p of body.phases) {
      if (!DATE.test(p.start || '') || !DATE.test(p.finish || '')) return err(`Phase ${p.phase}: start and finish must be YYYY-MM-DD`);
      if (p.finish < p.start) return err(`Phase ${p.phase}: finish is before start`);
      if (p.finishedOn && !DATE.test(p.finishedOn)) return err(`Phase ${p.phase}: finished on must be YYYY-MM-DD`);
      if (p.finishedOn && p.finishedOn < p.start) return err(`Phase ${p.phase}: finished on is before its start`);
      if (p.finishedOn && p.finishedOn > require('../services/planning').dayKey()) return err(`Phase ${p.phase}: finished on cannot be in the future`);
      d.phases.push({ phase: Number(p.phase), name: p.name, work: p.work, start: p.start, finish: p.finish, finishedOn: p.finishedOn || undefined });
    }
  }
  if (body.monthlyTargets) {
    const seen = new Set();
    d.monthlyTargets = [];
    for (const t of body.monthlyTargets) {
      if (!MONTH.test(t.month || '')) return err('Each monthly target needs a month YYYY-MM');
      if (seen.has(t.month)) return err(`Month ${t.month} is entered twice`);
      seen.add(t.month);
      const row = { month: t.month };
      for (const k of ['piles', 'concreteM3', 'slabAreaM2', 'invoiceInr']) { const v = num(t[k]); if (v !== undefined) { if (!Number.isFinite(v) || v < 0) return err(`Target ${k} for ${t.month} must be ≥ 0`); row[k] = v; } }
      // the plan of the other work quantities, and who entered the month's plan (from the monthly plan page): kept
      const items = (Array.isArray(t.items) ? t.items : []).filter((x) => x && x.key && Number.isFinite(Number(x.qty)) && Number(x.qty) >= 0).map((x) => ({ key: String(x.key), qty: Number(x.qty) }));
      const plan = Object.keys(row).length > 1 || items.length;
      if (items.length) row.items = items;
      if (t.note) row.note = String(t.note).slice(0, 500);
      if (plan && t.setBy) row.setBy = t.setBy?._id || t.setBy;
      if (plan && t.setAt) row.setAt = t.setAt;
      if (plan) d.monthlyTargets.push(row);
    }
    d.monthlyTargets.sort((a, z) => (a.month < z.month ? -1 : 1));
  }
  if (body.csrNorms) {
    d.csrNorms = [];
    for (const n of body.csrNorms) {
      if (!n.trade || !['piles', 'concrete', 'slab'].includes(n.metric)) return err('Each CSR norm needs a trade and a work type (piles, concrete or slab)');
      const v = num(n.manDaysPerUnit);
      if (!Number.isFinite(v) || v < 0) return err(`CSR norm for ${n.trade} must be ≥ 0`);
      d.csrNorms.push({ trade: n.trade, metric: n.metric, manDaysPerUnit: v });
    }
  }
  if (body.plannedPM) {
    d.plannedPM = [];
    for (const p of body.plannedPM) { const v = num(p.planned); if (!p.type) return err('Each planned P&M row needs an equipment type'); if (v !== undefined && (!Number.isFinite(v) || v < 0)) return err(`Planned ${p.type} must be ≥ 0`); d.plannedPM.push({ type: p.type, planned: v ?? 0 }); }
  }
  if (body.procurementPlan) {
    d.procurementPlan = [];
    for (const p of body.procurementPlan) {
      if (!p.material) return err('Each procurement row needs a material');
      const row = { material: String(p.material).toLowerCase(), label: p.label || p.material, unit: p.unit || '' };
      for (const k of ['perConcreteM3', 'leadTimeDays', 'openingStock']) { const v = num(p[k]); if (v !== undefined) { if (!Number.isFinite(v) || v < 0) return err(`${p.material}: ${k} must be ≥ 0`); row[k] = v; } }
      d.procurementPlan.push(row);
    }
  }
  if (body.scopeItems) {
    const r = require('../services/monthlyPlan').cleanScopeItems(body.scopeItems);
    if (r.error) return err(r.error);
    d.scopeItems = r.items;
  }
  if (body.holidays) {
    d.holidays = [];
    for (const h of body.holidays) { if (!DATE.test(h)) return err(`Holiday ${h} must be YYYY-MM-DD`); d.holidays.push(h); }
  }
  return { data: d };
}

async function checkEngineer(engineer, buildingId) {
  if (!engineer) return null;
  const u = await User.findOne({ _id: engineer, role: 'engineer', deletedAt: null }).lean();
  if (!u) return 'Choose an active site engineer';
  const other = await Building.findOne({ engineer, active: { $ne: false }, ...(buildingId ? { _id: { $ne: buildingId } } : {}) }).lean();
  if (other) return `${u.name} already reports for ${other.name}. An engineer is the main engineer of one building — unassign there first, or let them report for some floors of this building from the project page (Engineers on this building).`;
  return null;
}
async function linkProject(engineer, project) {
  if (engineer && project) await User.updateOne({ _id: engineer }, { $addToSet: { projects: project } });
}

// defaults the admin form starts from (from config/formulas.js)
router.get('/defaults', wrap(async (req, res) => {
  const D = F.DEFAULTS;
  res.json({ phases: D.phases, programMonths: D.programMonths, slabCycleDays: D.slabCycleDays, pmTypes: D.pmTypes.map((t) => t.type), trades: D.trades.map((t) => ({ key: t.key, label: t.label })), csrNorms: D.csrNorms, materials: D.materials.map(({ key, label, unit, perConcreteM3, leadTimeDays, justInTime }) => ({ key, label, unit, perConcreteM3, leadTimeDays, justInTime: Boolean(justInTime) })), holidays: D.holidays });
}));
// program dates computed from a start date (for the form)
router.get('/program', wrap(async (req, res) => {
  if (!DATE.test(req.query.start || '')) return res.status(400).json({ error: 'start must be YYYY-MM-DD' });
  res.json(F.buildProgram(req.query.start));
}));

// records that are not the engineer's daily report: figures the office filled in, a P&M update from the home page
const NOT_A_REPORT = ['admin', 'app'];

router.get('/', wrap(async (req, res) => {
  const where = { active: { $ne: false } };
  if (req.query.project) where.project = req.query.project;
  if (!isAdmin(req)) {
    // an engineer: the buildings they give the daily site report for (whole building, or their floors)
    const mine = await daily.reportBuildingsOf(req.user._id, req.query.project || undefined);
    where._id = { $in: mine.map((m) => m.building._id) };
    const floorsBy = new Map(mine.map((m) => [String(m.building._id), m.floors]));
    const list = await Building.find(where).sort({ name: 1 }).populate('project', 'name').populate('engineer', 'name email phone').lean();
    const last = await Promise.all(list.map((b) => DailyRecord.findOne({ building: b._id, engineer: req.user._id, source: { $nin: NOT_A_REPORT } }).sort({ date: -1 }).select('date').lean()));
    return res.json(list.map((b, i) => ({ ...b, lastReport: last[i]?.date || null, reportFloors: floorsBy.get(String(b._id)) || [], program: F.programOf(b) })));
  }
  const list = await Building.find(where).sort({ name: 1 }).populate('project', 'name').populate('engineer', 'name email phone').lean();
  const last = await Promise.all(list.map((b) => DailyRecord.findOne({ building: b._id, source: { $nin: NOT_A_REPORT } }).sort({ date: -1 }).select('date').lean()));
  res.json(list.map((b, i) => ({ ...b, lastReport: last[i]?.date || null, program: F.programOf(b) })));
}));

router.get('/:id', wrap(async (req, res) => {
  const b = await Building.findById(req.params.id).populate('project', 'name').populate('engineer', 'name email').lean();
  if (!b) return res.status(404).json({ error: 'Not found' });
  if (!isAdmin(req) && String(b.engineer?._id) !== String(req.user._id)) return res.status(403).json({ error: 'Not allowed' });
  res.json({ ...b, program: F.programOf(b) });
}));

// the building's activities (every floor), for linking a work quantity of the monthly plan to one of them
router.get('/:id/activity-names', requireRole('admin'), wrap(async (req, res) => {
  const b = await Building.findById(req.params.id).lean();
  if (!b) return res.status(404).json({ error: 'Not found' });
  const R = require('../services/buildingRollup');
  const acts = (await require('../models').WorkItem.find({ project: b.project }).select('activity building floor measure unit quantity').lean())
    .filter((a) => R.sameBuilding(a.building, b.projectBuilding || b.name));
  const MP = require('../services/monthlyPlan');
  res.json({ activities: MP.activityOptions(acts), elements: MP.ELEMENTS });
}));

// daily records of a building (drill-down); one day includes the raw chat text
router.get('/:id/records', wrap(async (req, res) => {
  const b = await Building.findById(req.params.id).lean();
  if (!b) return res.status(404).json({ error: 'Not found' });
  if (!isAdmin(req) && String(b.engineer) !== String(req.user._id) && !(await daily.reportBuildingsOf(req.user._id)).some((m) => String(m.building._id) === String(b._id))) return res.status(403).json({ error: 'Not allowed' });
  const where = { building: b._id };
  if (req.query.date) where.date = req.query.date;
  else if (req.query.month) where.date = { $gte: `${req.query.month}-01`, $lte: `${req.query.month}-31` };
  // an engineer sees only their own records (their labour is theirs; the building's total is the admin's)
  if (!isAdmin(req)) where.engineer = req.user._id;
  // one record per day: the reports of several engineers (their floors) added up
  const rows = daily.combineByDay(await DailyRecord.find(where).sort({ date: 1 }).limit(2000).lean());
  res.json(req.query.date ? rows : rows.map(({ raw_text, ...r }) => r)); // eslint-disable-line no-unused-vars
}));

router.post('/', requireRole('admin'), wrap(async (req, res) => {
  const { data, error } = clean(req.body);
  if (error) return res.status(400).json({ error });
  if (!await Project.findById(data.project).lean()) return res.status(400).json({ error: 'Project not found' });
  const problem = await checkEngineer(data.engineer);
  if (problem) return res.status(409).json({ error: problem });
  if (!data.phases?.length) data.phases = F.buildProgram(data.startDate).map(({ phase, name, work, start, finish }) => ({ phase, name, work, start, finish }));
  if (!data.plannedFinish) data.plannedFinish = data.phases[data.phases.length - 1].finish;
  const b = await Building.create(data);
  await linkProject(data.engineer, data.project);
  res.status(201).json(b);
}));

router.patch('/:id', requireRole('admin'), wrap(async (req, res) => {
  const { data, error } = clean(req.body, { partial: true });
  if (error) return res.status(400).json({ error });
  if (data.engineer !== undefined) {
    const problem = await checkEngineer(data.engineer, req.params.id);
    if (problem) return res.status(409).json({ error: problem });
  }
  const b = await Building.findByIdAndUpdate(req.params.id, { $set: data }, { new: true, runValidators: true });
  if (!b) return res.status(404).json({ error: 'Not found' });
  await linkProject(b.engineer, b.project);
  res.json(b);
}));

/* ---------- one building entered once per floor → combine into one building ---------- */
const R = require('../services/buildingRollup');
const TEAM = require('../services/team');
const groupKey = (b) => `${String(b.project?._id || b.project)}|${F.normName(R.baseBuilding(b.projectBuilding || b.name))}`;

/** Buildings that look like floors of one building ("Hospital 1A - 1st Floor", "Hospital 1A - 2nd Floor"). */
router.get('/tools/combine-suggestions', requireRole('admin'), wrap(async (req, res) => {
  const list = await Building.find({ active: { $ne: false } }).populate('engineer', 'name').lean();
  const groups = new Map();
  for (const b of list) { const k = groupKey(b); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(b); }
  res.json([...groups.values()].filter((g) => g.length > 1).map((g) => ({
    name: R.baseBuilding(g[0].projectBuilding || g[0].name), project: g[0].project,
    buildings: g.map((b) => ({ _id: b._id, name: b.name, floor: R.splitBuilding(b.name).floor || null, engineer: b.engineer || null })),
  })));
}));

const sumNum = (vals) => { const v = vals.filter((x) => x != null && !Number.isNaN(Number(x))); return v.length ? v.reduce((a, x) => a + Number(x), 0) : undefined; };

/**
 * Combine buildings that are floors of one building into ONE building: daily reports, observations,
 * hindrances and conversations move to it; scopes and targets are added up; the other buildings' engineers
 * become floor-wise engineers (who give the daily site report for their floor).
 */
router.post('/combine', requireRole('admin'), wrap(async (req, res) => {
  const ids = [...new Set((req.body?.ids || []).map(String))];
  if (ids.length < 2) return res.status(400).json({ error: 'Choose at least two buildings to combine' });
  const list = await Building.find({ _id: { $in: ids }, active: { $ne: false } });
  if (list.length !== ids.length) return res.status(400).json({ error: 'Some of these buildings were not found' });
  if (new Set(list.map((b) => String(b.project))).size > 1) return res.status(400).json({ error: 'Only buildings of the same project can be combined' });
  const base = String(req.body?.name || '').trim() || R.baseBuilding(list[0].projectBuilding || list[0].name);
  const target = list.find((b) => F.normName(b.name) === F.normName(base)) || list.find((b) => b.engineer) || list[0];
  const others = list.filter((b) => String(b._id) !== String(target._id));
  const project = await Project.findById(target.project);
  const all = [target, ...others];

  // scope and targets added up, equipment plan = the most of each type, dates = earliest start / latest finish
  const tot = {};
  for (const k of ['piles', 'concreteM3', 'slabs', 'slabAreaM2']) { const v = sumNum(all.map((b) => b.totals?.[k])); if (v !== undefined) tot[k] = v; }
  const baseline = {
    asOf: all.map((b) => b.baseline?.asOf).filter(Boolean).sort()[0],
    piles: sumNum(all.map((b) => b.baseline?.piles)) || 0, concreteM3: sumNum(all.map((b) => b.baseline?.concreteM3)) || 0,
    slabAreaM2: sumNum(all.map((b) => b.baseline?.slabAreaM2)) || 0, invoiceInr: sumNum(all.map((b) => b.baseline?.invoiceInr)) || 0,
    slabsCompleted: all.flatMap((b) => (b.baseline?.slabsCompleted || []).map((x) => (x.toObject ? x.toObject() : x))),
  };
  const months = new Map();
  for (const b of all) for (const t of b.monthlyTargets || []) {
    const m = months.get(t.month) || { month: t.month };
    for (const [k, v] of Object.entries(t.toObject ? t.toObject() : t)) if (k !== 'month' && k !== '_id' && typeof v === 'number') m[k] = (m[k] || 0) + v;
    months.set(t.month, m);
  }
  const pm = new Map();
  for (const b of all) for (const x of b.plannedPM || []) { const k = F.normName(x.type); const cur = pm.get(k); if (!cur || (x.planned || 0) > (cur.planned || 0)) pm.set(k, x.toObject ? x.toObject() : x); }
  const plan = (target.procurementPlan || []).map((x) => ({ ...(x.toObject ? x.toObject() : x), openingStock: sumNum(all.map((b) => (b.procurementPlan || []).find((y) => y.material === x.material)?.openingStock)) ?? x.openingStock }));
  target.name = base;
  target.projectBuilding = base;
  target.totals = { ...(target.totals?.toObject ? target.totals.toObject() : target.totals), ...tot };
  target.baseline = baseline;
  target.monthlyTargets = [...months.values()].sort((a, z) => (a.month < z.month ? -1 : 1));
  target.plannedPM = [...pm.values()];
  if (plan.length) target.procurementPlan = plan;
  const starts = all.map((b) => b.startDate).filter(Boolean).sort();
  if (starts.length) target.startDate = starts[0];
  const finishes = all.map((b) => b.plannedFinish).filter(Boolean).sort();
  if (finishes.length) target.plannedFinish = finishes[finishes.length - 1];
  if (!target.engineer) target.engineer = others.find((b) => b.engineer)?.engineer || null;

  // daily reports move; two reports of the same engineer on the same day are added together
  let moved = 0;
  let combined = 0;
  for (const m of others) {
    const floor = R.splitBuilding(m.name).floor;
    for (const r of await DailyRecord.find({ building: m._id }).lean()) {
      const same = await DailyRecord.findOne({ building: target._id, date: r.date, engineer: r.engineer || null }).lean();
      if (same) {
        const merged = daily.combineDay([same, { ...r, floors: r.floors?.length ? r.floors : floor ? [floor] : [] }]);
        const { _id, _parts, engineers, labourBy, labourMep, labourMepBy, ...set } = merged; // eslint-disable-line no-unused-vars
        // one engineer's two records: their own crew added up as it was given (civil or MEP alike)
        const crews = [same, r].filter((x) => x.labour && typeof x.labour === 'object');
        if (crews.length) set.labour = daily.addLabour(crews);
        await DailyRecord.updateOne({ _id: same._id }, { $set: { ...set, building: target._id, buildingName: base } });
        await DailyRecord.deleteOne({ _id: r._id });
        combined += 1;
      } else {
        await DailyRecord.updateOne({ _id: r._id }, { $set: { building: target._id, buildingName: base, floors: r.floors?.length ? r.floors : floor ? [floor] : [] } });
        moved += 1;
      }
    }
    await require('../models').OpenItem.updateMany({ buildingId: m._id }, { $set: { buildingId: target._id, building: base, ...(floor ? { floor } : {}) } });
    await require('../models').Conversation.updateMany({ buildingId: m._id }, { $set: { buildingId: target._id, building: base } });
  }

  // the project gets the building once, with all floors; the other buildings' engineers report for their floor
  if (project) {
    const entries = project.buildings.filter((b) => R.sameBuilding(b.name, base));
    let entry = entries.find((b) => F.normName(b.name) === F.normName(base));
    const floors = [...new Set([...entries.flatMap((b) => [...(b.floors || []), R.splitBuilding(b.name).floor].filter(Boolean)), ...others.map((m) => R.splitBuilding(m.name).floor).filter(Boolean)])].sort(TEAM.byLevel);
    const assignments = entries.flatMap((b) => (b.assignments || []).map((a) => (a.toObject ? a.toObject() : a)));
    for (const m of others) {
      if (!m.engineer || String(m.engineer) === String(target.engineer)) continue;
      const floor = R.splitBuilding(m.name).floor;
      if (!assignments.some((a) => String(a.engineer) === String(m.engineer) && (a.floors || []).includes(floor))) assignments.push({ engineer: m.engineer, floors: floor ? [floor] : [], works: [], dailyReport: true });
    }
    if (!entry) { project.buildings.push({ name: base, floors, assignments }); }
    else { entry.floors = floors; entry.assignments = assignments; }
    project.buildings = project.buildings.filter((b) => !R.sameBuilding(b.name, base) || F.normName(b.name) === F.normName(base));
    await project.save();
  }
  for (const m of others) { m.active = false; m.engineer = null; m.name = `${m.name} (combined into ${base})`; await m.save(); }
  await target.save();
  res.json({ building: target, combinedFrom: others.length, recordsMoved: moved, recordsAddedTogether: combined });
}));

// buildings are archived, never deleted, so their records stay
router.delete('/:id', requireRole('admin'), wrap(async (req, res) => {
  const b = await Building.findByIdAndUpdate(req.params.id, { $set: { active: false, engineer: null } }, { new: true });
  if (!b) return res.status(404).json({ error: 'Not found' });
  res.status(204).end();
}));

module.exports = router;
module.exports.clean = clean;
