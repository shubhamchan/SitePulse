/**
 * Who works where: a building is entered once with its floors (basements, ground, upper floors, terrace),
 * and engineers are assigned floor-wise and work-wise. Everything else follows from that:
 * new activities get the engineer of their floor and work, AI rounds go to that engineer,
 * and engineers marked for it give the daily site report for their floors.
 */
const F = require('../config/formulas');
const R = require('./buildingRollup');

const ORDINAL = (n) => `${n}${(n % 100 >= 11 && n % 100 <= 13) ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th'} Floor`;

/** Basement 2, Basement 1, Ground Floor, 1st Floor … 10th Floor, Terrace */
function generateFloors({ basements = 0, ground = true, upperFloors = 0, terrace = false } = {}) {
  const b = Math.max(0, Math.min(10, Number(basements) || 0));
  const u = Math.max(0, Math.min(200, Number(upperFloors) || 0));
  const out = [];
  for (let i = b; i >= 1; i -= 1) out.push(b === 1 ? 'Basement' : `Basement ${i}`);
  if (ground) out.push('Ground Floor');
  for (let i = 1; i <= u; i += 1) out.push(ORDINAL(i));
  if (terrace) out.push('Terrace');
  return out;
}

const { levelOf, byLevel } = R;

/** The project's entries for one building (a building may have been entered more than once, e.g. once per floor). */
const entriesOf = (project, building) => (project?.buildings || []).filter((b) => R.sameBuilding(b.name, building));
const floorsOf = (project, building) => [...new Set(entriesOf(project, building).flatMap((b) => [...(b.floors || []), ...(R.splitBuilding(b.name).floor ? [R.splitBuilding(b.name).floor] : [])]))].sort(byLevel);
const assignmentsOf = (project, building) => entriesOf(project, building).flatMap((b) => (b.assignments || []).map((a) => ({ ...(a.toObject ? a.toObject() : a), buildingEntry: b.name })));

const norm = (v) => F.normName(v);
const floorMatches = (floors, floor) => !(floors || []).length || (floors || []).some((f) => norm(f) === norm(floor));
function workMatches(works, activity) {
  if (!(works || []).length) return true;
  const a = norm(activity);
  return works.some((w) => { const x = norm(w); return x && (a === x || a.includes(x) || x.includes(a)); });
}

/** The engineer for an activity on a floor: the most specific matching assignment (floor + work, then work, then floor, then all). */
function engineerFor(project, building, floor, activity) {
  const fl = String(floor || '').trim() || R.splitBuilding(building).floor;
  let best = null;
  let bestScore = -1;
  for (const a of assignmentsOf(project, building)) {
    if (!floorMatches(a.floors, fl) || !workMatches(a.works, activity)) continue;
    const score = ((a.works || []).length ? 2 : 0) + ((a.floors || []).length ? 1 : 0); // a specialist (HVAC on all floors) beats "all work on these floors"
    if (score > bestScore) { best = a; bestScore = score; }
  }
  return best ? best.engineer : null;
}

/** Engineers who give the daily site report for a building (and their floors). */
function reportersOf(project, building) {
  const out = new Map();
  for (const a of assignmentsOf(project, building)) {
    if (!a.dailyReport) continue;
    const k = String(a.engineer?._id || a.engineer);
    const prev = out.get(k);
    out.set(k, { engineer: a.engineer, floors: prev ? [...new Set([...prev.floors, ...(a.floors || [])])] : [...(a.floors || [])], all: (prev?.all) || !(a.floors || []).length });
  }
  return [...out.values()].map((r) => ({ ...r, floors: r.all ? [] : r.floors.sort(byLevel) }));
}

/** "Basement – 3rd Floor" / "Ground Floor, 2nd Floor" / "all floors" */
function floorsLabel(floors, all) {
  const list = [...(floors || [])].sort(byLevel);
  if (!list.length) return 'all floors';
  if (all && all.length) {
    const idx = list.map((f) => all.findIndex((x) => norm(x) === norm(f)));
    const consecutive = idx.every((v, i) => v >= 0 && (i === 0 || v === idx[i - 1] + 1));
    if (consecutive && list.length > 2) return `${list[0]} – ${list[list.length - 1]}`;
  }
  return list.join(', ');
}

/* ---------- what the daily site report asks an engineer: by their work ---------- */
const D = F.DEFAULTS;
const escRe = (v) => String(v).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const profileRe = (p) => new RegExp(`\\b(?:${p.words.map((w) => (w.length <= 3 ? `${escRe(w)}\\b` : escRe(w))).join('|')})`, 'i');
const PROFILE_KEYS = () => D.workProfiles.map((p) => p.key);

/** Kinds of work a name belongs to ("Brickwork" → finishing, "CPVC piping" → phe). */
function workKindsOf(name) {
  const x = String(name || '').toLowerCase();
  return D.workProfiles.filter((p) => profileRe(p).test(x)).map((p) => p.key);
}

/** Kinds of work of one assignment row: chosen ("discipline"), else from its works, else everything (null). */
function kindsOfAssignment(a) {
  if (a?.discipline === 'all') return null;
  if (a?.discipline && PROFILE_KEYS().includes(a.discipline)) return [a.discipline];
  const kinds = [...new Set((a?.works || []).flatMap(workKindsOf))];
  return kinds.length ? kinds : null;
}

const uniqList = (arr) => [...new Set(arr)];
const tradeName = (k) => (D.trades.find((t) => t.key === k)?.label || k).toLowerCase();
const materialOf = (k) => [...D.materials, ...(D.workMaterials || [])].find((m) => m.key === k);

/** The questions' content for kinds of work (null = everything, as for the building's main engineer). */
function makeProfile(kinds) {
  if (!kinds || !kinds.length) return { all: true, keys: [], label: 'All work', structure: true, trades: null, pm: null, materials: null };
  const ps = kinds.map((k) => D.workProfiles.find((p) => p.key === k)).filter(Boolean);
  return {
    all: false, keys: ps.map((p) => p.key), label: ps.map((p) => p.label).join(' + '), structure: ps.some((p) => p.structure),
    trades: uniqList(ps.flatMap((p) => p.trades)), pm: uniqList(ps.flatMap((p) => p.pm)), materials: uniqList(ps.flatMap((p) => p.materials)),
  };
}

/** What the daily report asks this engineer in this building: the kinds of work of their rows; no row → everything. */
function profileFor(project, building, engineerId) {
  const mine = assignmentsOf(project, building).filter((a) => String(a.engineer?._id || a.engineer) === String(engineerId));
  if (!mine.length) return makeProfile(null);
  const kinds = [];
  for (const a of mine) {
    const k = kindsOfAssignment(a);
    if (!k) return makeProfile(null); // one row covers all work
    kinds.push(...k);
  }
  return makeProfile(uniqList(kinds));
}

/** One line for the admin: what this row's engineer is asked. */
function profileSummary(profile) {
  if (profile.all) return 'All questions (piles, concrete, slab, labour, P&M, safety, procurement)';
  const parts = [];
  if (profile.structure) parts.push('piles, concrete, slab');
  parts.push(`labour: ${profile.trades.filter((t) => t !== 'helper').slice(0, 4).map(tradeName).join(', ')}, helpers`);
  parts.push(`P&M: ${profile.pm.slice(0, 3).map((t) => t.toLowerCase()).join(', ')}`);
  parts.push('safety');
  parts.push(`procurement: ${profile.materials.slice(0, 3).map((k) => (materialOf(k)?.label || k).toLowerCase()).join(', ')}`);
  return parts.join(' · ');
}

/* ---------- productivity floor by floor ---------- */
/**
 * An engineer's activities in a building, by floor: the floors with open work (asked floor by floor) and the floors
 * where all their work is complete (not asked any more).
 */
function floorWorkOf(building, engineerId, acts = []) {
  const mine = acts
    .filter((a) => R.sameBuilding(a.building, building) && a.responsibleEngineer && String(a.responsibleEngineer?._id || a.responsibleEngineer) === String(engineerId))
    .map((a) => ({ ...a, floor: a.floor || R.splitBuilding(a.building).floor || '' }));
  const floors = uniqList(mine.map((a) => a.floor)).sort(byLevel);
  const open = floors
    .map((f) => ({ floor: f || 'Whole building', activities: mine.filter((a) => a.floor === f && !['completed', 'on_hold'].includes(a.status)).map((a) => a.activity) }))
    .filter((x) => x.activities.length);
  const complete = floors.filter((f) => f && mine.filter((a) => a.floor === f).every((a) => a.status === 'completed'));
  return { open, complete };
}

/** The building's structure work (piling, excavation, PCC, shuttering, reinforcement, concreting …) is entered as activities. */
function structureTracked(building, acts = []) {
  return acts.some((a) => R.sameBuilding(a.building, building) && workKindsOf(a.activity).includes('structure'));
}

module.exports = { structureTracked, floorWorkOf, generateFloors, levelOf, byLevel, entriesOf, floorsOf, assignmentsOf, engineerFor, reportersOf, workMatches, floorMatches, floorsLabel,
  workKindsOf, kindsOfAssignment, makeProfile, profileFor, profileSummary, tradeName, materialOf };
