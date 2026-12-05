/**
 * One building = all its floors.
 * Combines the activities of a building across every floor, for the project page, the dashboards,
 * the activity page and the exports.
 *
 *  - Same activity on several floors (e.g. "Column concreting" on floors 1–9) is one row:
 *      quantity activities: totals and work done are added up (e.g. 9 × 40 m³ = 360 m³)
 *      % activities: the floors' % complete are averaged (each floor counts the same)
 *  - Building % complete = average % complete of all its activities on all floors (each activity counts the same).
 *  - Planned % uses the activities' planned dates (and daily targets); activities without plan dates are left out of "planned".
 *  - A building name that carries a floor ("Hospital 1B - 1st Floor", "Tower A Floor 3", "Block C (GF)") belongs to
 *    the building without the floor ("Hospital 1B", "Tower A", "Block C").
 */
const F = require('../config/formulas');
const P = require('./planning');

const ORD = '(?:ground|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|eleventh|twelfth|top|terrace|roof|basement|lower ground|upper ground|stilt|mezzanine)';
const FLOOR_PART = `(?:${ORD}(?:\\s+(?:floor|level|flr))?|\\d+\\s*(?:st|nd|rd|th)?\\s*(?:floor|flr|fl|level|lvl)|(?:floor|flr|fl|level|lvl|storey|story)\\s*[-#.:]?\\s*\\(?\\s*\\d+(?:\\s*(?:-|to)\\s*\\d+)?\\s*\\)?|lgf|ugf|gf)`;
const FLOOR_SUFFIX = new RegExp(`^(.*?\\S)[\\s,:/|–-]*\\(?\\s*(${FLOOR_PART})\\s*\\)?$`, 'i');

/** "Hospital 1B - 1st Floor" → { base: "Hospital 1B", floor: "1st Floor" }; "Tower 1" → { base: "Tower 1", floor: "" } */
function splitBuilding(name) {
  const s = String(name || '').trim().replace(/\s+/g, ' ');
  const m = s.match(FLOOR_SUFFIX);
  if (m) {
    const base = m[1].replace(/[\s,:/|(–-]+$/, '').trim();
    let floor = m[2].trim();
    if (floor.endsWith(')') && !floor.includes('(')) floor = floor.slice(0, -1).trim();
    if (base.length >= 2 && !new RegExp(`^${FLOOR_PART}$`, 'i').test(base)) return { base, floor };
  }
  return { base: s, floor: '' };
}
const baseBuilding = (name) => splitBuilding(name).base;
const sameBuilding = (a, b) => F.normName(baseBuilding(a)) === F.normName(baseBuilding(b));
/** The floor of an activity: its own floor, or the floor written in its building name. */
const floorOf = (a) => String(a.floor || '').trim() || splitBuilding(a.building).floor || '';

const isQty = (a) => P.isQuantity(a);
const typeKey = (a) => `${F.normName(a.activity)}|${isQty(a) ? `q:${F.normName(a.unit).replace(/\.$/, '')}` : 'pct'}`;
const r1 = (v) => (v == null || Number.isNaN(v) ? null : Math.round(v * 10) / 10);
const mean = (vals) => { const v = vals.filter((x) => x != null && !Number.isNaN(x)); return v.length ? v.reduce((s, x) => s + x, 0) / v.length : null; };
const total = (vals) => vals.reduce((s, x) => s + (Number(x) || 0), 0);
/** Sort key for a floor name: basements below ground, then 1st, 2nd …, terrace/roof on top. */
const ORDINAL_WORDS = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth', 'eleventh', 'twelfth', 'thirteenth', 'fourteenth', 'fifteenth', 'sixteenth', 'seventeenth', 'eighteenth', 'nineteenth', 'twentieth'];
function levelOf(floor) {
  const x = String(floor || '').toLowerCase();
  if (/foundation|footing|raft|pile|plinth|sub ?structure/.test(x)) return -0.5;
  const w = ORDINAL_WORDS.findIndex((o) => new RegExp(`\\b${o}\\b`).test(x));
  if (w >= 0 && !/basement/.test(x)) return w + 1;
  if (/basement|cellar|^b\s*\d|lower ground/.test(x)) { const n = x.match(/\d+/); return -(n ? Number(n[0]) : 1); }
  if (/ground|^gf$|stilt|podium/.test(x)) return 0;
  if (/terrace|roof|top|mumty|ohwt|head room/.test(x)) return 999;
  const n = x.match(/\d+/);
  return n ? Number(n[0]) : 500;
}
const byLevel = (a, z) => levelOf(a) - levelOf(z) || String(a).localeCompare(String(z), undefined, { numeric: true });
const byFloor = (x, z) => byLevel(x.floor, z.floor);

/** Planned % complete of one activity by the end of `key` (null when it has no plan dates). */
function plannedPct(a, key, wd) {
  const pl = P.plannedToDate(a, key, wd);
  if (pl == null) return null;
  if (!isQty(a)) return pl;
  const q = Number(a.quantity);
  return q ? Math.min(100, (pl / q) * 100) : null;
}

/** Progress updates per activity id, oldest first; updates saved without a day get the day they were reported. */
async function loadUpdates(M, ids) {
  const map = new Map();
  if (!ids.length) return map;
  const rows = await M.ProgressUpdate.find({ activity: { $in: ids } }).select('activity date reportedAt createdAt cumulativeQuantity previousQuantity todayQuantity plannedTarget currentPercent previousPercent delayReason').lean();
  for (const u of rows) {
    const date = u.date || P.dayKey(u.reportedAt || u.createdAt || new Date());
    const k = String(u.activity);
    if (!map.has(k)) map.set(k, []);
    map.get(k).push({ ...u, date });
  }
  for (const list of map.values()) list.sort((x, z) => (x.date < z.date ? -1 : x.date > z.date ? 1 : new Date(x.reportedAt || 0) - new Date(z.reportedAt || 0)));
  return map;
}

/** Work done by the end of `key`: quantity for quantity activities, % otherwise. */
function valueAt(a, list = [], key) {
  const qty = isQty(a);
  let v = null;
  for (const u of list) {
    if (u.date > key) break;
    const x = qty ? u.cumulativeQuantity : u.currentPercent;
    if (x != null) v = Number(x);
  }
  if (v != null) return v;
  const first = list.find((u) => u.date > key);
  if (first) return Number(qty ? first.previousQuantity : first.previousPercent) || 0;
  const since = a.progressUpdatedAt || a.createdAt;
  return !since || P.dayKey(since) <= key ? Number(qty ? a.completedQuantity : a.progress) || 0 : 0;
}
const pctAt = (a, list, key) => {
  const v = valueAt(a, list, key);
  if (!isQty(a)) return Math.min(100, v);
  const q = Number(a.quantity);
  return q ? Math.min(100, (v / q) * 100) : null;
};

/**
 * Combine the activities of ONE building (all floors).
 * @param items    WorkItems of the building
 * @param opts     { asOf, wd (working days), updates: Map from loadUpdates (for the timeline), timeline: boolean }
 */
function rollup(items, { asOf = P.dayKey(), wd, updates = null, timeline = false } = {}) {
  const groups = new Map();
  for (const a of items) {
    const k = typeKey(a);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(a);
  }
  const lastReasonOf = (list) => {
    const last = list.map((a) => ({ a, u: (updates?.get(String(a._id)) || []).filter((u) => u.delayReason).pop() })).filter((x) => x.u).sort((x, z) => (x.u.date < z.u.date ? -1 : 1)).pop();
    if (last) return { text: last.u.delayReason, date: last.u.date, floor: floorOf(last.a) };
    const w = list.filter((a) => a.lastDelayReason).sort((x, z) => new Date(x.progressUpdatedAt || 0) - new Date(z.progressUpdatedAt || 0)).pop();
    return w ? { text: w.lastDelayReason, date: w.progressUpdatedAt ? P.dayKey(w.progressUpdatedAt) : null, floor: floorOf(w) } : null;
  };
  const byType = [...groups.values()].map((list) => {
    const a0 = list[0];
    const qty = isQty(a0);
    const floorRows = list.map((a) => {
      const s = P.scheduleStatus(a, asOf, wd);
      return { id: a._id, floor: floorOf(a) || '—', actualPct: r1(P.percentOf(a)), plannedPct: r1(plannedPct(a, asOf, wd)), done: qty ? r1(Number(a.completedQuantity) || 0) : null, total: qty ? r1(Number(a.quantity) || 0) : null, behind: s.behind, completed: s.completed };
    }).sort(byFloor);
    const withPlan = list.filter((a) => plannedPct(a, asOf, wd) != null);
    let actualPct;
    let plan;
    let done = null;
    let tot = null;
    let planned = null;
    if (qty) {
      tot = total(list.map((a) => a.quantity));
      done = total(list.map((a) => a.completedQuantity));
      actualPct = tot ? Math.min(100, (done / tot) * 100) : null;
      const planTot = total(withPlan.map((a) => a.quantity));
      planned = withPlan.length ? total(withPlan.map((a) => P.plannedToDate(a, asOf, wd))) : null;
      plan = withPlan.length && planTot ? Math.min(100, (planned / planTot) * 100) : null;
    } else {
      actualPct = mean(list.map((a) => Number(a.progress) || 0));
      plan = mean(withPlan.map((a) => plannedPct(a, asOf, wd)));
    }
    return {
      key: typeKey(a0), activity: a0.activity, measure: qty ? 'quantity' : 'percent', unit: qty ? a0.unit : '%',
      floors: floorRows.length, floorNames: floorRows.map((f) => f.floor),
      total: tot == null ? null : r1(tot), done: done == null ? null : r1(done), planned: planned == null ? null : r1(planned),
      actualPct: r1(actualPct), plannedPct: r1(plan), variancePts: plan == null || actualPct == null ? null : r1(actualPct - plan),
      behindFloors: floorRows.filter((f) => f.behind).length, completedFloors: floorRows.filter((f) => f.completed).length,
      planCoverage: `${withPlan.length}/${list.length}`, lastReason: lastReasonOf(list), floorRows,
    };
  }).sort((x, z) => x.activity.localeCompare(z.activity));

  const itemPct = items.map((a) => P.percentOf(a));
  const itemPlan = items.map((a) => plannedPct(a, asOf, wd)).filter((v) => v != null);
  const floors = [...new Set(items.map(floorOf).filter(Boolean))].sort(byLevel);
  const out = {
    overall: {
      actualPct: r1(mean(itemPct)), plannedPct: r1(mean(itemPlan)),
      activities: items.length, types: byType.length, floors, floorCount: floors.length,
      behind: items.filter((a) => P.scheduleStatus(a, asOf, wd).behind).length,
      completed: items.filter((a) => P.scheduleStatus(a, asOf, wd).completed).length,
      planCoverage: `${itemPlan.length}/${items.length}`,
    },
    byType,
  };
  if (timeline && items.length) out.timeline = timelineOf(items, { asOf, wd, updates });
  return out;
}

/** Building % complete over time (all activities, all floors): weekly points, planned vs actual. */
function timelineOf(items, { asOf, wd, updates }) {
  const starts = items.flatMap((a) => [a.plannedStart ? P.dayKey(a.plannedStart) : null, (updates?.get(String(a._id)) || [])[0]?.date || null]).filter(Boolean).sort();
  let start = starts[0] || asOf;
  if (F.daysBetween(start, asOf) > 7 * 52) start = F.addDays(asOf, -7 * 52);
  const finishes = items.map((a) => (a.plannedDate ? P.dayKey(a.plannedDate) : null)).filter(Boolean).sort();
  const end = [asOf, finishes[finishes.length - 1] || asOf].sort()[1];
  const keys = [];
  for (let k = asOf; k >= start; k = F.addDays(k, -7)) keys.unshift(k);
  if (keys[0] !== start) keys.unshift(start);
  for (let k = F.addDays(asOf, 7); k <= end && keys.length < 120; k = F.addDays(k, 7)) keys.push(k);
  if (keys[keys.length - 1] < end && keys.length < 120) keys.push(end);
  return keys.map((k) => ({
    date: k,
    actualPct: k <= asOf ? r1(mean(items.map((a) => pctAt(a, updates?.get(String(a._id)), k)))) : null,
    plannedPct: r1(mean(items.map((a) => plannedPct(a, k, wd)))),
  }));
}

/**
 * One activity type on all floors of a building, for the activity page:
 * cumulative planned vs actual (quantity added up, or average %), and daily output vs target.
 */
function typeCurve(items, { today = P.dayKey(), wd, updates }) {
  const qty = isQty(items[0]);
  const starts = items.flatMap((a) => [a.plannedStart ? P.dayKey(a.plannedStart) : null, (updates.get(String(a._id)) || [])[0]?.date || null]).filter(Boolean).sort();
  const startKey = starts[0] || today;
  const finishes = items.map((a) => (a.plannedDate ? P.dayKey(a.plannedDate) : null)).filter(Boolean).sort();
  const endKey = [today, finishes[finishes.length - 1] || today].sort()[1];
  const span = Math.max(1, F.daysBetween(startKey, endKey));
  const step = Math.max(1, Math.ceil(span / 60));
  const updDays = new Set(items.flatMap((a) => (updates.get(String(a._id)) || []).map((u) => u.date)));
  const curve = [];
  for (let k = startKey, i = 0; k <= endKey; k = P.addDaysKey(k, 1), i += 1) {
    if (!(i % step === 0 || k === endKey || updDays.has(k))) continue;
    const plans = items.map((a) => P.plannedToDate(a, k, wd));
    const planned = plans.every((v) => v == null) ? null : qty ? r1(total(plans)) : r1(mean(plans));
    const actual = k <= today ? (qty ? r1(total(items.map((a) => valueAt(a, updates.get(String(a._id)), k)))) : r1(mean(items.map((a) => valueAt(a, updates.get(String(a._id)), k))))) : null;
    curve.push({ date: k, planned, actual });
  }
  let daily = [];
  if (qty) {
    const byDay = new Map();
    for (const a of items) for (const u of updates.get(String(a._id)) || []) {
      if (u.todayQuantity == null && u.plannedTarget == null) continue;
      const d = byDay.get(u.date) || { date: u.date, quantity: 0, target: 0, reported: false };
      if (u.todayQuantity != null) { d.quantity += Number(u.todayQuantity) || 0; d.reported = true; }
      d.target += Number(u.plannedTarget ?? P.targetFor(a, u.date, wd)) || 0;
      byDay.set(u.date, d);
    }
    daily = [...byDay.values()].filter((d) => d.reported).sort((x, z) => (x.date < z.date ? -1 : 1)).slice(-30).map((d) => ({ ...d, quantity: r1(d.quantity), target: r1(d.target) }));
  }
  return { curve, daily };
}


/* ---------- floors named in a message ("ground floor", "1st floor", "b1", "terrace") ---------- */
const escFloor = (v) => String(v).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function floorPattern(f) {
  const x = String(f || '').trim().toLowerCase();
  let m;
  const WORDS = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth', 'eleventh', 'twelfth'];
  const w = x.match(/^(\w+) floor$/);
  if (w && WORDS.includes(w[1])) { const n = WORDS.indexOf(w[1]) + 1; return `\\b${w[1]}(?:\\s*(?:floor|flr))?\\b|\\b${n}(?:st|nd|rd|th)\\b(?:\\s*(?:floor|flr))?|\\b${n}\\s*(?:floor|flr|manzil)\\b`; }
  if ((m = x.match(/^(\d+)(?:st|nd|rd|th) floor$/))) return `\\b${m[1]}(?:st|nd|rd|th)\\b(?:\\s*(?:floor|flr))?|\\b${m[1]}\\s*(?:floor|flr|manzil)\\b|\\bfloor\\s*${m[1]}\\b`;
  if (/^ground/.test(x)) return '\\bground(?:\\s*floor)?\\b|\\bgf\\b';
  if ((m = x.match(/^basement\s*(\d+)$/))) return `\\bbasement\\s*${m[1]}\\b|\\bb${m[1]}\\b`;
  if (x === 'basement') return '\\bbasement\\b';
  if (/terrace|roof/.test(x)) return '\\bterrace\\b|\\broof\\b';
  return `\\b${escFloor(x)}\\b`;
}

/** Floors (of the given list) named in a text, in the order they appear: [{ floor, at, end }]. */
function floorsNamed(text, floors) {
  const x = String(text || '').toLowerCase();
  const hits = [];
  for (const f of floors || []) {
    if (!f) continue;
    const g = new RegExp(floorPattern(f), 'g');
    let m;
    while ((m = g.exec(x))) hits.push({ floor: f, at: m.index, end: m.index + m[0].length });
  }
  hits.sort((a, z) => a.at - z.at || (z.end - z.at) - (a.end - a.at));
  const kept = [];
  for (const h of hits) if (!kept.length || h.at >= kept[kept.length - 1].end) kept.push(h);
  return kept;
}

module.exports = {
  levelOf, byLevel, floorPattern, floorsNamed, splitBuilding, baseBuilding, sameBuilding, floorOf, typeKey, plannedPct, loadUpdates, valueAt, rollup, timelineOf, typeCurve };
