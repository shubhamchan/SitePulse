/**
 * A project's buildings: floors (generated from basements / ground / upper floors / terrace) and the
 * floor-wise, work-wise engineer assignments. Mounted before the generic project routes.
 */
const router = require('express').Router();
const M = require('../models');
const { Project, User, WorkItem } = M;
const { requireRole } = require('../middleware/auth');
const wrap = require('../utils/wrap');
const T = require('../services/team');
const R = require('../services/buildingRollup');
const F = require('../config/formulas');

const httpError = (status, message) => Object.assign(new Error(message), { status });
const isId = (v) => /^[a-f0-9]{24}$/i.test(String(v || ''));

/** Floor list for a building from its counts (preview for the project form). */
router.get('/floors', wrap(async (req, res) => {
  res.json({ floors: T.generateFloors({ basements: req.query.basements, ground: req.query.ground !== 'false', upperFloors: req.query.upperFloors, terrace: req.query.terrace === 'true' }) });
}));

/** Keep the engineer assignments when the project form saves its buildings (the form does not send them). */
router.patch('/:id', requireRole('admin'), wrap(async (req, res, next) => {
  if (!Array.isArray(req.body?.buildings) || !isId(req.params.id)) return next();
  const current = await Project.findById(req.params.id).select('buildings').lean();
  if (!current) return next();
  req.body.buildings = req.body.buildings.map((b) => {
    if (Array.isArray(b.assignments)) return b;
    const was = (current.buildings || []).find((x) => F.normName(x.name) === F.normName(b.name));
    return was ? { ...b, assignments: was.assignments || [] } : b;
  });
  return next();
}));

async function loadProject(id) {
  if (!isId(id)) throw httpError(404, 'Project not found');
  const p = await Project.findById(id);
  if (!p) throw httpError(404, 'Project not found');
  return p;
}
const entryIndex = (p, name) => (p.buildings || []).findIndex((b) => F.normName(b.name) === F.normName(name));

/** Buildings with their floors and who works where. */
router.get('/:id/team', wrap(async (req, res) => {
  const p = await loadProject(req.params.id);
  const masters = await M.Building.find({ project: p._id, active: { $ne: false } }).select('name projectBuilding engineer').lean();
  const ids = [...new Set([...(p.buildings || []).flatMap((b) => (b.assignments || []).map((a) => String(a.engineer))), ...masters.filter((m) => m.engineer).map((m) => String(m.engineer))])];
  const [users, acts] = await Promise.all([
    ids.length ? User.find({ _id: { $in: ids } }).select('name phone active').lean() : [],
    WorkItem.find({ project: p._id }).select('building floor activity responsibleEngineer status progress completedQuantity plannedStart').lean(),
  ]);
  /** Engineers of this building and their work floor by floor (asked floor by floor; complete floors are not asked any more). */
  const workOf = (b) => {
    const master = masters.find((m) => R.sameBuilding(m.projectBuilding || m.name, b.name));
    const list = [];
    if (master?.engineer) list.push({ engineer: String(master.engineer), main: true });
    for (const a of b.assignments || []) if (!list.some((x) => x.engineer === String(a.engineer))) list.push({ engineer: String(a.engineer), main: false });
    return list.map((r) => ({ engineer: uBy.get(r.engineer) || { _id: r.engineer, name: 'Unknown engineer' }, main: r.main, ...T.floorWorkOf(b.name, r.engineer, acts) }))
      .filter((r) => r.open.length || r.complete.length);
  };
  const uBy = new Map(users.map((u) => [String(u._id), u]));
  res.json({
    buildings: (p.buildings || []).map((b) => ({
      name: b.name, floors: b.floors, basements: b.basements, ground: b.ground, upperFloors: b.upperFloors, terrace: b.terrace,
      assignments: (b.assignments || []).map((a) => {
        const kinds = T.kindsOfAssignment(a);
        const profile = T.makeProfile(kinds);
        return { _id: a._id, engineer: uBy.get(String(a.engineer)) || { _id: a.engineer, name: 'Unknown engineer' }, floors: a.floors, works: a.works, dailyReport: Boolean(a.dailyReport), discipline: a.discipline || '', floorsLabel: T.floorsLabel(a.floors, b.floors), kind: profile.label, asks: T.profileSummary(profile) };
      }),
      floorWork: workOf(b),
      activities: acts.filter((a) => R.sameBuilding(a.building, b.name)).length,
      unassigned: acts.filter((a) => R.sameBuilding(a.building, b.name) && !a.responsibleEngineer).length,
    })),
    works: [...new Set(acts.map((a) => a.activity))].sort(),
    kinds: F.DEFAULTS.workProfiles.map((p) => ({ key: p.key, label: p.label })),
  });
}));

/** The engineer an activity should get (prefill in the activity form). */
router.get('/:id/assignee', wrap(async (req, res) => {
  const p = await loadProject(req.params.id);
  const eid = T.engineerFor(p, req.query.building, req.query.floor, req.query.activity);
  const u = eid ? await User.findById(eid).select('name').lean() : null;
  res.json({ engineer: u ? { _id: u._id, name: u.name } : null });
}));

/** Apply the assignments to the building's activities: "empty" (only those without an engineer) or "all". */
async function applyAssignments(p, buildingName, mode = 'empty') {
  const acts = (await WorkItem.find({ project: p._id }).select('building floor activity responsibleEngineer status').lean()).filter((a) => R.sameBuilding(a.building, buildingName));
  let changed = 0;
  for (const a of acts) {
    if (mode !== 'all' && a.responsibleEngineer) continue;
    const eid = T.engineerFor(p, a.building, a.floor, a.activity);
    if (!eid || String(eid) === String(a.responsibleEngineer || '')) continue;
    await WorkItem.updateOne({ _id: a._id }, { $set: { responsibleEngineer: eid } });
    changed += 1;
  }
  return { changed, activities: acts.length };
}

/** Save who works where in one building: [{ engineer, floors: [], works: [], dailyReport }] */
router.put('/:id/buildings/:name/assignments', requireRole('admin'), wrap(async (req, res) => {
  const p = await loadProject(req.params.id);
  const i = entryIndex(p, req.params.name);
  if (i < 0) throw httpError(404, `Building "${req.params.name}" is not in this project`);
  const b = p.buildings[i];
  const list = Array.isArray(req.body?.assignments) ? req.body.assignments : null;
  if (!list) throw httpError(400, 'assignments must be a list');
  const engineerIds = [...new Set(list.map((a) => String(a.engineer?._id || a.engineer || '')))];
  if (engineerIds.some((e) => !isId(e))) throw httpError(400, 'Choose an engineer for every row');
  const engineers = await User.find({ _id: { $in: engineerIds }, role: 'engineer', deletedAt: null }).select('_id name projects').lean();
  if (engineers.length !== engineerIds.length) throw httpError(400, 'Every row needs an existing site engineer');
  const floorSet = new Set((b.floors || []).map((f) => F.normName(f)));
  const clean = list.map((a, n) => {
    const floors = [...new Set((a.floors || []).map((f) => String(f).trim()).filter(Boolean))];
    const bad = floors.find((f) => !floorSet.has(F.normName(f)));
    if (bad) throw httpError(400, `Row ${n + 1}: "${bad}" is not a floor of ${b.name}`);
    const discipline = String(a.discipline || '').trim();
    if (discipline && discipline !== 'all' && !F.DEFAULTS.workProfiles.some((p) => p.key === discipline)) throw httpError(400, `Row ${n + 1}: unknown kind of work "${discipline}"`);
    return { engineer: a.engineer?._id || a.engineer, floors, works: [...new Set((a.works || []).map((w) => String(w).trim()).filter(Boolean))].slice(0, 50), dailyReport: Boolean(a.dailyReport), discipline };
  });
  b.assignments = clean;
  await p.save();
  // assigned engineers can open the project
  await User.updateMany({ _id: { $in: engineerIds }, projects: { $ne: p._id } }, { $push: { projects: p._id } });
  const applied = req.body.apply ? await applyAssignments(p, b.name, req.body.apply === 'all' ? 'all' : 'empty') : null;
  res.json({ building: b.name, assignments: b.assignments, applied });
}));

router.post('/:id/buildings/:name/apply-assignments', requireRole('admin'), wrap(async (req, res) => {
  const p = await loadProject(req.params.id);
  if (entryIndex(p, req.params.name) < 0) throw httpError(404, `Building "${req.params.name}" is not in this project`);
  res.json(await applyAssignments(p, req.params.name, req.body?.mode === 'all' ? 'all' : 'empty'));
}));

/**
 * A building entered once per floor in the project ("Hospital 1A - 1st Floor", "Hospital 1A - 2nd Floor")
 * becomes one building with those floors; activities, milestones, action items and conversations are renamed
 * to building + floor. Engineer assignments of the old entries are kept.
 */
router.post('/:id/buildings/:name/merge-floors', requireRole('admin'), wrap(async (req, res) => {
  const p = await loadProject(req.params.id);
  const base = R.baseBuilding(req.params.name);
  const entries = (p.buildings || []).filter((b) => R.sameBuilding(b.name, base));
  if (!entries.length) throw httpError(404, `Building "${base}" is not in this project`);
  const legacy = entries.filter((b) => F.normName(b.name) !== F.normName(base));
  if (!legacy.length) return res.json({ building: base, merged: 0, renamed: 0 });
  const floors = [...new Set(entries.flatMap((b) => [...(b.floors || []), R.splitBuilding(b.name).floor].filter(Boolean)))].sort(T.byLevel);
  const assignments = entries.flatMap((b) => (b.assignments || []).map((a) => ({ ...(a.toObject ? a.toObject() : a), floors: (a.floors || []).length ? a.floors : R.splitBuilding(b.name).floor ? [R.splitBuilding(b.name).floor] : [] })));
  const keep = entries.find((b) => F.normName(b.name) === F.normName(base));
  const merged = { name: base, floors, assignments, ...(keep ? { basements: keep.basements, ground: keep.ground, upperFloors: keep.upperFloors, terrace: keep.terrace } : {}) };
  const at = p.buildings.findIndex((b) => R.sameBuilding(b.name, base));
  const rest = p.buildings.filter((b) => !R.sameBuilding(b.name, base)).map((b) => (b.toObject ? b.toObject() : b));
  rest.splice(at, 0, merged);
  p.buildings = rest;
  await p.save();
  let renamed = 0;
  for (const model of [WorkItem, M.Milestone, M.OpenItem, M.Conversation]) {
    for (const e of legacy) {
      const floor = R.splitBuilding(e.name).floor || '';
      const docs = await model.find({ project: p._id, building: e.name }).select('_id floor').lean();
      for (const d of docs) {
        await model.updateOne({ _id: d._id }, { $set: { building: base, ...(String(d.floor || '').trim() ? {} : { floor }) } });
        renamed += 1;
      }
    }
  }
  res.json({ building: base, floors, merged: legacy.length, renamed });
}));

module.exports = router;
module.exports.applyAssignments = applyAssignments;
