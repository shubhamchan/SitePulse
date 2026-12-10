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

// records that are not an engineer's daily report: figures the office filled in, P&M kept on a home page
const SIDE_SOURCES = ['admin', 'app'];
const NUMERIC_SAFETY = ['sts_raised', 'sts_approved', 'obs_raised', 'obs_closed', 'obs_closed_on_time', 'incidents', 'near_misses'];
const NUMERIC_PROC = ['requests', 'pos_issued', 'deliveries', 'deliveries_on_time'];
const addUp = (vals) => { const v = vals.filter((x) => x != null && !Number.isNaN(Number(x))); return v.length ? v.reduce((s, x) => s + Number(x), 0) : undefined; };

/* ---------- Labour: civil and MEP ----------
 * Every engineer gives their own crew (home page or chat). An engineer whose work in the building is all MEP
 * (HVAC, fire fighting, PHE, electrical) gives the building's MEP labour: counted apart from the civil labour, and
 * only its MEP trades. Everyone else's crew is the civil labour.
 */
const PROFILES = () => F.DEFAULTS.workProfiles || [];
const MEP_KINDS = () => PROFILES().filter((p) => p.mep).map((p) => p.key);
/** The trades of MEP work (electrician, plumber, pipe fitter, duct fitter …; helpers and welders of MEP crews too). */
const mepTrades = () => [...new Set([...PROFILES().filter((p) => p.mep).flatMap((p) => p.trades || []), 'other'])];
/** A trade counted in MEP labour: an MEP trade, or one the engineer named themselves (not a known civil trade). */
const isMepTrade = (key) => mepTrades().includes(key) || !F.DEFAULTS.trades.some((t) => t.key === key);
/** 'mep' when all of an engineer's work in the building is MEP; otherwise null (civil). */
const labourGroupOf = (kinds) => (kinds?.length && kinds.every((k) => MEP_KINDS().includes(k)) ? 'mep' : null);
const kindLabel = (k) => PROFILES().find((p) => p.key === k)?.label || k;

/**
 * The kinds of work of an engineer in a building: their assignment rows there; with no row, their activities there
 * (ducting → HVAC, brickwork → finishing …). null = all work, or nothing known (the building's main engineer).
 */
async function workKindsIn(engineerId, building) {
  const project = await Project.findById(building.project).select('buildings').lean();
  const name = building.projectBuilding || building.name;
  const rows = T.assignmentsOf(project, name).filter((a) => String(a.engineer?._id || a.engineer) === String(engineerId));
  if (rows.length) { const p = T.profileFor(project, name, engineerId); return p.all ? null : p.keys; }
  const norm = (x) => String(x || '').trim().toLowerCase();
  const acts = await WorkItem.find({ project: building.project, responsibleEngineer: engineerId }).select('building activity').lean();
  const here = acts.filter((a) => norm(a.building) === norm(name) || norm(a.building) === norm(building.name));
  const kinds = [...new Set(here.flatMap((a) => T.workKindsOf(a.activity)))];
  return kinds.length ? kinds : null;
}

const hasLabour = (r) => r.labour && typeof r.labour === 'object';
const addLabour = (recs, keep = () => true) => {
  const out = {};
  for (const r of recs) for (const [k, v] of Object.entries(r.labour)) if (v != null && keep(k)) out[k] = (out[k] || 0) + Number(v);
  return out;
};
/** Who gave a day's labour: the engineers' names ("project office" for figures the office filled in). */
const labourBy = (recs) => [...new Set(recs.filter(hasLabour).map((r) => (r.labourByOffice ? 'project office' : r.engineerName)).filter(Boolean))];

/**
 * A day's labour from its records, added up per trade:
 *  - labour: the civil labour — figures the office filled in count only while no (civil) engineer gave theirs;
 *  - labourMep: the MEP engineers' crews (only MEP trades), with labourMepBy: who gave it, their work and count.
 */
function labourOfDay(list) {
  const civil = list.filter((r) => hasLabour(r) && r.labourGroup !== 'mep');
  const mep = list.filter((r) => hasLabour(r) && r.labourGroup === 'mep');
  const fromEngineers = civil.filter((r) => !r.labourByOffice);
  const civilRecs = fromEngineers.length ? fromEngineers : civil;
  const out = {
    labour: civilRecs.length ? addLabour(civilRecs) : (list.some((r) => r.labour === null) ? null : undefined),
    labourBy: labourBy(civilRecs), labourByOffice: civilRecs.length > 0 && !fromEngineers.length,
    labourMep: mep.length ? addLabour(mep, isMepTrade) : undefined, labourMepBy: [],
  };
  for (const r of mep) {
    const total = Object.entries(r.labour).filter(([k, v]) => v != null && isMepTrade(k)).reduce((s, [, v]) => s + Number(v), 0);
    out.labourMepBy.push({ name: r.engineerName || 'Engineer', work: (r.labourKinds || []).map(kindLabel).join(' + ') || 'MEP', total });
  }
  return out;
}

/**
 * One building's reports of one day, added up (several engineers can report their floors):
 * counts are added, P&M and labour are added per type/trade, concrete pours are listed together,
 * cumulative piles take the highest figure, shortages are combined, texts are joined.
 */
function combineDay(list) {
  if (!list || !list.length) return null;
  if (list.length === 1) return { ...list[0], ...labourOfDay(list) };
  // the day is shown as a report: not the office's figures or a P&M update from a home page
  const first = list.find((r) => !SIDE_SOURCES.includes(r.source)) || list[0];
  const out = { ...first, _parts: list.length, engineers: list.map((r) => r.engineerName).filter(Boolean), floors: [...new Set(list.flatMap((r) => r.floors || []))] };
  out.piles_today = addUp(list.map((r) => r.piles_today));
  out.rigs_working = addUp(list.map((r) => r.rigs_working));
  out.invoice_inr = addUp(list.map((r) => r.invoice_inr));
  const cum = list.map((r) => r.piles_cumulative).filter((x) => x != null);
  out.piles_cumulative = cum.length ? Math.max(...cum) : undefined;
  const pours = list.map((r) => r.concrete).filter((c) => c !== undefined && c !== null);
  out.concrete = pours.length ? pours.flatMap((c) => (Array.isArray(c) ? c : [])) : (list.some((r) => r.concrete === null) ? null : undefined);
  out.slab = list.map((r) => r.slab).find((x) => x?.cast) || list.map((r) => r.slab).find((x) => x != null);
  // labour: the civil labour and the MEP labour, each added up per trade (see labourOfDay)
  Object.assign(out, labourOfDay(list));
  // P&M: the building's one list as last edited (home page / office: pmShared, so nothing is counted twice) —
  // unless a report gave P&M after that edit; otherwise the reports' P&M added up
  const pmTime = (r) => new Date(r.pmAt || r.updatedAt || r.createdAt || 0).getTime();
  const edited = list.filter((r) => r.pmShared && Array.isArray(r.pm)).sort((a, z) => pmTime(a) - pmTime(z)).pop();
  const reported = list.filter((r) => !r.pmShared);
  const pms = reported.map((r) => r.pm).filter(Array.isArray);
  const lastReported = Math.max(0, ...reported.filter((r) => Array.isArray(r.pm)).map(pmTime));
  if (edited && pmTime(edited) >= lastReported) {
    out.pm = edited.pm.map((x) => ({ ...x }));
    out.pmBy = edited.pmBy;
    out.pmAt = edited.pmAt;
  } else if (pms.length) {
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

/**
 * Buildings whose plant & machinery an engineer keeps from the home page: the ones they give the daily site
 * report for, and the ones where they have activities (a building on the Buildings page, matched by name).
 */
async function pmBuildingsOf(engineerId) {
  const out = (await reportBuildingsOf(engineerId)).map((m) => m.building);
  const acts = await WorkItem.find({ responsibleEngineer: engineerId }).select('project building').lean();
  const norm = (x) => String(x || '').trim().toLowerCase();
  const keys = new Set(acts.filter((a) => a.building).map((a) => `${a.project}|${norm(a.building)}`));
  if (keys.size) {
    const projects = [...new Set(acts.map((a) => String(a.project)))];
    const masters = await Building.find({ active: { $ne: false }, project: { $in: projects } }).sort({ name: 1 }).lean();
    for (const b of masters) {
      const match = keys.has(`${b.project}|${norm(b.projectBuilding || b.name)}`) || keys.has(`${b.project}|${norm(b.name)}`);
      if (match && !out.some((x) => String(x._id) === String(b._id))) out.push(b);
    }
  }
  return out;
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
    // their report of today (labour or P&M given on the home page is not a report)
    DailyRecord.findOne({ building: building._id, date: today, engineer: conv.engineer, source: { $nin: SIDE_SOURCES } }).lean(),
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

// the chat kept with the day's record: the important exchanges only (no greetings, "ok", read-back "yes", re-asks)
const rawText = (conv) => require('./importance').keptText(conv.messages);

/** Save confirmed fields (and the chat so far) to the day's record. */
async function saveFields(conv, fields, { building, engineer }) {
  const date = conv.reportDate;
  const eid = engineer?._id || conv.engineer;
  const floors = await reportFloorsOf(eid, building);
  const clean = {};
  for (const [k, v] of Object.entries(fields || {})) if (v !== undefined && v !== null) clean[k] = v; // "Not reported" never overwrites a value
  // labour is this engineer's own crew: an MEP engineer's counts in the building's MEP labour
  const kinds = clean.labour ? await workKindsIn(eid, building) : null;
  const group = labourGroupOf(kinds);
  const set = {
    ...clean, raw_text: rawText(conv), conversation: conv._id,
    buildingName: building.name, engineer: eid, engineerName: engineer?.name, project: building.project, floors,
    source: conv.channel === 'whatsapp' ? 'whatsapp' : conv.channel === 'voice' ? 'voice' : 'chat',
    ...(clean.pm ? { pmAt: new Date(), pmBy: engineer?.name || null } : {}),
    ...(clean.labour ? { labourAt: new Date(), labourByOffice: false, labourGroup: group, labourKinds: group ? kinds : [] } : {}),
  };
  const rec = await DailyRecord.findOneAndUpdate({ building: building._id, date, engineer: eid }, { $set: set, $setOnInsert: { building: building._id, date } }, { upsert: true, new: true });
  // the engineer's labour of the day: the AI asks later what the crew got done
  if (clean.labour) await require('./productivity').onLabour({ engineer: eid, date }).catch((e) => log.error('productivity.labour_failed', { conversation: String(conv._id), error: e.message }));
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
  const rows = await DailyRecord.find({ building: { $in: buildingIds }, date, source: { $nin: ['admin', 'app'] } }).select('building engineer').lean();
  return new Set(rows.flatMap((r) => [String(r.building), `${r.building}|${r.engineer}`]));
}

module.exports = { buildingOf, reportBuildingsOf, pmBuildingsOf, SIDE_SOURCES, reportFloorsOf, buildingOptions, loadBuildingContext, saveFields, applyItemOps, rawText, reportedOn, combineDay, combineByDay, dayAt, F,
  workKindsIn, labourGroupOf, isMepTrade, mepTrades, kindLabel, addLabour };
