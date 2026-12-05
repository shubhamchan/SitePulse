/**
 * Database side of the daily building checklist: loads what the checklist engine needs and saves
 * each confirmed section to the day's DailyRecord (one per building per day).
 */
const { Building, DailyRecord, OpenItem, User, Project, WorkItem } = require('../models');
const T = require('./team');
const F = require('../config/formulas');
const P = require('./planning');
const log = require('../utils/log');

const dayAt = (key, hourUtc = 12) => new Date(`${key}T${String(hourUtc).padStart(2, '0')}:00:00.000Z`);

/**
 * Buildings an engineer gives the daily site report for: as the building's engineer (whole building),
 * or assigned to some floors with "gives the daily site report". [{ building, floors }] (floors [] = whole building)
 */
async function reportBuildingsOf(engineerId, project) {
  const where = { active: { $ne: false } };
  if (project) where.project = project;
  const masters = await Building.find(where).sort({ name: 1 }).lean();
  const own = masters.filter((b) => String(b.engineer) === String(engineerId)).map((b) => ({ building: b, floors: [] }));
  const projIds = [...new Set(masters.map((b) => String(b.project)))];
  const projects = projIds.length ? await Project.find({ _id: { $in: projIds } }).select('buildings').lean() : [];
  const pBy = new Map(projects.map((p) => [String(p._id), p]));
  const assigned = [];
  for (const b of masters) {
    if (own.some((o) => String(o.building._id) === String(b._id))) continue;
    const r = T.reportersOf(pBy.get(String(b.project)), b.projectBuilding || b.name).find((x) => String(x.engineer) === String(engineerId));
    if (r) assigned.push({ building: b, floors: r.floors });
  }
  return [...own, ...assigned];
}

/** The building an engineer reports for (null when none is assigned); `_reportFloors` = their floors ([] = whole building). */
async function buildingOf(engineerId, project) {
  const list = await reportBuildingsOf(engineerId, project);
  return list[0] ? { ...list[0].building, _reportFloors: list[0].floors } : null;
}

/** The floors an engineer reports for in a building ([] = the whole building). */
async function reportFloorsOf(engineerId, building) {
  if (!building || String(building.engineer) === String(engineerId)) return [];
  const p = await Project.findById(building.project).select('buildings').lean();
  return T.reportersOf(p, building.projectBuilding || building.name).find((x) => String(x.engineer) === String(engineerId))?.floors || [];
}

const NUMERIC_SAFETY = ['sts_raised', 'sts_approved', 'obs_raised', 'obs_closed', 'obs_closed_on_time', 'incidents', 'near_misses'];
const NUMERIC_PROC = ['requests', 'pos_issued', 'deliveries', 'deliveries_on_time'];
const addUp = (vals) => { const v = vals.filter((x) => x != null && !Number.isNaN(Number(x))); return v.length ? v.reduce((s, x) => s + Number(x), 0) : undefined; };

/**
 * One building's reports of one day, added up (several engineers can report their floors):
 * counts are added, P&M and labour are added per type/trade, concrete pours are listed together,
 * cumulative piles take the highest figure, shortages are combined, texts are joined.
 */
function combineDay(list) {
  if (!list || list.length <= 1) return list?.[0] || null;
  const first = list[0];
  const out = { ...first, _parts: list.length, engineers: list.map((r) => r.engineerName).filter(Boolean), floors: [...new Set(list.flatMap((r) => r.floors || []))] };
  out.piles_today = addUp(list.map((r) => r.piles_today));
  out.rigs_working = addUp(list.map((r) => r.rigs_working));
  out.invoice_inr = addUp(list.map((r) => r.invoice_inr));
  const cum = list.map((r) => r.piles_cumulative).filter((x) => x != null);
  out.piles_cumulative = cum.length ? Math.max(...cum) : undefined;
  const pours = list.map((r) => r.concrete).filter((c) => c !== undefined && c !== null);
  out.concrete = pours.length ? pours.flatMap((c) => (Array.isArray(c) ? c : [])) : (list.some((r) => r.concrete === null) ? null : undefined);
  out.slab = list.map((r) => r.slab).find((x) => x?.cast) || list.map((r) => r.slab).find((x) => x != null);
  const labours = list.map((r) => r.labour).filter((l) => l && typeof l === 'object');
  if (labours.length) { out.labour = {}; for (const l of labours) for (const [k, v] of Object.entries(l)) if (v != null) out.labour[k] = (out.labour[k] || 0) + Number(v); }
  const pms = list.map((r) => r.pm).filter(Array.isArray);
  if (pms.length) {
    const by = new Map();
    for (const p of pms.flat()) { const k = String(p.type || '').toLowerCase(); const x = by.get(k) || { type: p.type, on_site: 0, working: 0, breakdown: 0 }; for (const f of ['on_site', 'working', 'breakdown']) x[f] += Number(p[f]) || 0; by.set(k, x); }
    out.pm = [...by.values()];
  }
  const safeties = list.map((r) => r.safety).filter(Boolean);
  if (safeties.length) { out.safety = {}; for (const f of NUMERIC_SAFETY) { const v = addUp(safeties.map((x) => x[f])); if (v !== undefined) out.safety[f] = v; } }
  const procs = list.map((r) => r.procurement).filter(Boolean);
  if (procs.length) {
    out.procurement = {};
    for (const f of NUMERIC_PROC) { const v = addUp(procs.map((x) => x[f])); if (v !== undefined) out.procurement[f] = v; }
    const sh = procs.map((x) => x.shortages).filter((x) => x != null);
    if (sh.length) out.procurement.shortages = [...new Set(sh.flatMap((x) => (Array.isArray(x) ? x : [])))];
    const stocks = procs.map((x) => x.stock).filter((x) => x && typeof x === 'object');
    if (stocks.length) out.procurement.stock = Object.assign({}, ...stocks.reverse());
  }
  const join = (k) => { const v = list.map((r) => r[k]).filter(Boolean); return v.length ? v.join('; ') : undefined; };
  const expl = list.flatMap((r) => (Array.isArray(r.explanations) ? r.explanations.map((e) => ({ ...e, engineer: r.engineerName })) : []));
  if (expl.length) out.explanations = expl;
  out.issues = join('issues');
  out.plan_tomorrow = join('plan_tomorrow');
  out.raw_text = list.map((r) => `--- ${r.engineerName || 'Engineer'}${(r.floors || []).length ? ` (${r.floors.join(', ')})` : ''} ---\n${r.raw_text || ''}`).join('\n\n');
  return out;
}
/** Records of many days (possibly several per day) → one record per building per day. */
function combineByDay(rows) {
  const by = new Map();
  for (const r of rows) { const k = `${r.building}|${r.date}`; if (!by.has(k)) by.set(k, []); by.get(k).push(r); }
  return [...by.values()].map(combineDay).sort((a, z) => (a.date < z.date ? -1 : a.date > z.date ? 1 : 0));
}

/** Buildings an engineer could report for when none is assigned: active buildings of their projects. */
async function buildingOptions(engineer) {
  const projects = (engineer.projects || []).map(String);
  const list = await Building.find({ active: { $ne: false }, ...(projects.length ? { project: { $in: projects } } : {}) }).sort({ name: 1 }).lean();
  return list.map((b) => ({ id: String(b._id), name: b.name, project: String(b.project) }));
}

/** Everything the checklist engine needs for one conversation. */
async function loadBuildingContext(conv, { initiator } = {}) {
  const engineer = await User.findById(conv.engineer).lean();
  const today = conv.reportDate || P.dayKey();
  const base = { engineer, initiator: initiator || conv.initiator || 'admin', today, now: new Date() };
  if (!conv.buildingId) return { ...base, building: null, buildingOptions: await buildingOptions(engineer || {}) };
  const building = await Building.findById(conv.buildingId).lean();
  if (!building) return { ...base, building: null, buildingOptions: await buildingOptions(engineer || {}) };
  const reportFloors = await reportFloorsOf(conv.engineer, building);
  const [allPrev, todayRecord, obs, hind] = await Promise.all([
    DailyRecord.find({ building: building._id, date: { $lt: today } }).sort({ date: 1 }).lean(),
    DailyRecord.findOne({ building: building._id, date: today, engineer: conv.engineer }).lean(),
    OpenItem.find({ buildingId: building._id, category: 'safety', status: 'open' }).sort({ dueDate: 1 }).lean(),
    OpenItem.find({ buildingId: building._id, category: 'hindrance', status: 'open' }).sort({ createdAt: 1 }).lean(),
  ]);
  // the engineer's own earlier reports (several engineers can report their floors); otherwise the building's
  const own = allPrev.filter((r) => String(r.engineer) === String(conv.engineer));
  const prevRecords = own.length ? own : combineByDay(allPrev);
  // what this engineer is asked: by their work (finishing, PHE, HVAC …); the building's main engineer: everything
  const proj = await Project.findById(building.project).select('buildings').lean();
  const profile = T.profileFor(proj, building.projectBuilding || building.name, conv.engineer);
  // the building's structure work tracked by activities → the report does not ask piles / concrete / slab
  const buildingActs = await WorkItem.find({ project: building.project }).select('building activity').lean();
  const workTracked = T.structureTracked(building.projectBuilding || building.name, buildingActs);
  // a floor whose work (of this engineer) is all complete is not mentioned any more
  const mineActs = reportFloors.length ? await WorkItem.find({ project: building.project, responsibleEngineer: conv.engineer }).select('building floor status activity responsibleEngineer').lean() : [];
  const doneFloors = new Set(T.floorWorkOf(building.projectBuilding || building.name, conv.engineer, mineActs).complete);
  const openFloors = reportFloors.filter((f) => !doneFloors.has(f));
  return {
    ...base, building, prevRecords, ownRecords: own, todayRecord, reportFloors: openFloors.length ? openFloors : reportFloors, profile, workTracked,
    openObservations: obs.map((o) => ({ id: String(o._id), description: o.description, responsible: o.responsible || null, due: o.dueDate ? P.dayKey(o.dueDate) : null })),
    openHindrances: hind.map((h) => ({ id: String(h._id), description: h.description, raisedOn: h.raisedOn || P.dayKey(h.createdAt) })),
  };
}

const rawText = (conv) => (conv.messages || []).map((m) => `${m.role === 'ai' ? 'Assistant' : 'Engineer'}: ${m.text}`).join('\n');

/** Save confirmed fields (and the chat so far) to the day's record. */
async function saveFields(conv, fields, { building, engineer }) {
  const date = conv.reportDate;
  const eid = engineer?._id || conv.engineer;
  const floors = await reportFloorsOf(eid, building);
  const clean = {};
  for (const [k, v] of Object.entries(fields || {})) if (v !== undefined && v !== null) clean[k] = v; // "Not reported" never overwrites a value
  const set = {
    ...clean, raw_text: rawText(conv), conversation: conv._id,
    buildingName: building.name, engineer: eid, engineerName: engineer?.name, project: building.project, floors,
    source: conv.channel === 'whatsapp' ? 'whatsapp' : conv.channel === 'voice' ? 'voice' : 'chat',
  };
  const rec = await DailyRecord.findOneAndUpdate({ building: building._id, date, engineer: eid }, { $set: set, $setOnInsert: { building: building._id, date } }, { upsert: true, new: true });
  return rec;
}

/** Safety observations and hindrances raised / closed in the chat. */
async function applyItemOps(conv, ops, { building, today }) {
  const failed = [];
  for (const op of ops || []) {
    try {
      if (op.op === 'createObservation' || op.op === 'createHindrance') {
        await OpenItem.create({
          project: building.project, building: building.name, buildingId: building._id, engineer: conv.engineer,
          category: op.op === 'createObservation' ? 'safety' : 'hindrance', description: op.description,
          responsible: op.responsible || undefined, dueDate: op.due ? dayAt(op.due) : undefined, raisedOn: today,
          sourceConversation: conv._id, confirmation: 'confirmed',
        });
      } else if (op.op === 'closeItem') {
        await OpenItem.updateOne({ _id: op.id, buildingId: building._id }, {
          $set: { status: 'closed', closedOn: today, closedAt: new Date(), closedInConversation: conv._id },
          $push: { updates: { at: new Date(), text: 'Closed in the daily site report', conversation: conv._id } },
        });
      }
    } catch (e) {
      log.error('checklist.item_failed', { conversation: String(conv._id), op: op.op, error: e.message });
      failed.push({ step: op.op === 'closeItem' ? 'closing the observation / hindrance' : 'saving the observation / hindrance', error: e.message });
    }
  }
  return failed;
}

/** Has this building's report for the day been saved (any confirmed section)? Keys: building id, and "building|engineer". */
async function reportedOn(buildingIds, date) {
  const rows = await DailyRecord.find({ building: { $in: buildingIds }, date }).select('building engineer').lean();
  return new Set(rows.flatMap((r) => [String(r.building), `${r.building}|${r.engineer}`]));
}

module.exports = { buildingOf, reportBuildingsOf, reportFloorsOf, buildingOptions, loadBuildingContext, saveFields, applyItemOps, rawText, reportedOn, combineDay, combineByDay, dayAt, F };
