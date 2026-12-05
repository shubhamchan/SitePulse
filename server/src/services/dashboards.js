/**
 * Data for the four dashboards (Portfolio, Building progress, Safety, Procurement).
 * All arithmetic is done by config/formulas.js; this file only gathers records and shapes the output.
 * Any value that was not reported stays null (the screens and exports show "Not reported").
 */
const M = require('../models');
const F = require('../config/formulas');
const P = require('./planning');
const R = require('./buildingRollup');

const D = F.DEFAULTS;
const METRICS = ['piles', 'concrete', 'slab'];
const LABEL = { piles: 'Piles', concrete: 'Concrete', slab: 'Slab area', invoice: 'Invoice' };
const tradeLabel = (k) => D.trades.find((t) => t.key === k)?.label || k.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
const sum = (arr) => arr.reduce((s, v) => s + (Number(v) || 0), 0);
const avg = (arr) => (arr.length ? F.round(sum(arr) / arr.length, 1) : null);
const uniq = (arr) => [...new Set(arr)];

/* ---------------- loading ---------------- */
const isOid = (id) => /^[a-f0-9]{24}$/i.test(String(id));
const realIds = (list) => list.map((b) => b._id).filter(isOid);
// one building = all its floors ("Hospital 1B - 1st Floor" belongs to "Hospital 1B")
const keyOf = (project, name) => `${String(project?._id || project)}|${F.normName(R.baseBuilding(name))}`;

/**
 * Buildings visible to the user, filtered by project / building ids. Engineers see only their own building.
 * Besides the buildings set up on the Buildings page, project buildings that only have activities
 * (e.g. "Hospital 1B" with concrete activities on several floors) are shown too ("from activities").
 * Each building carries its activity data; when its concrete comes from activity updates, its concrete
 * figures are prepared so that all floors add up to one building total.
 */
async function visibleBuildings(user, { project, buildings } = {}) {
  const admin = !user || user.role === 'admin';
  const where = { active: { $ne: false } };
  if (!admin) where.engineer = user._id;
  if (project) where.project = project;
  let list = await M.Building.find(where).sort({ name: 1 }).populate('project', 'name code').populate('engineer', 'name email phone').lean();

  // activities of the projects concerned
  const actWhere = project ? { project } : {};
  if (!admin) actWhere.responsibleEngineer = user._id;
  const acts = await M.WorkItem.find(actWhere).select('-history').lean();
  const projectIds = uniq([...list.map((b) => String(b.project?._id || b.project)), ...acts.map((a) => String(a.project))]);
  const projects = projectIds.length ? await M.Project.find({ _id: { $in: projectIds } }).select('name code').lean() : [];
  const projById = new Map(projects.map((p) => [String(p._id), p]));
  // activities of a master building (when the engineer filter applies, a master building still gets all its activities)
  const allActs = admin ? acts : await M.WorkItem.find({ project: { $in: list.map((b) => b.project?._id || b.project) } }).select('-history').lean();
  const actsByKey = new Map();
  for (const a of [...allActs, ...acts]) {
    const k = keyOf(a.project, a.building);
    if (!actsByKey.has(k)) actsByKey.set(k, new Map());
    actsByKey.get(k).set(String(a._id), a);
  }
  const masterKeys = new Set(list.map((b) => keyOf(b.project, b.projectBuilding || b.name)));
  // project buildings known only from activities
  const auto = [];
  for (const [k, m] of actsByKey) {
    if (masterKeys.has(k)) continue;
    const items = [...m.values()];
    const name = R.baseBuilding(items[0].building);
    if (!name) continue;
    const proj = projById.get(String(items[0].project));
    if (!proj) continue;
    auto.push({ _id: `act-${String(proj._id)}-${[...name].map((c) => c.codePointAt(0).toString(16).padStart(4, '0')).join('')}`, name, project: proj, engineer: null, auto: true, noProgram: true, totals: {}, baseline: {}, monthlyTargets: [], csrNorms: [], plannedPM: [], procurementPlan: [] });
  }
  list = [...list, ...auto.sort((a, z) => a.name.localeCompare(z.name))];
  const ids = (Array.isArray(buildings) ? buildings : String(buildings || '').split(',')).map((x) => String(x).trim()).filter(Boolean);
  if (ids.length) list = list.filter((b) => ids.includes(String(b._id)));

  // progress history of the concrete activities
  const actsOf = (b) => [...(actsByKey.get(keyOf(b.project, b.projectBuilding || b.name))?.values() || [])];
  const concreteIds = list.flatMap((b) => actsOf(b).filter((a) => F.isConcreteActivity(a) || isPilingActivity(a)).map((a) => a._id));
  const updates = concreteIds.length ? await M.ProgressUpdate.find({ activity: { $in: concreteIds } }).sort({ date: 1, reportedAt: 1 }).lean() : [];
  const updBy = new Map();
  for (const u of updates) { const k = String(u.activity); if (!updBy.has(k)) updBy.set(k, []); updBy.get(k).push(u); }
  return list.map((b) => withActivities(b, actsOf(b), updBy));
}

/** Piling entered as an activity counted in numbers ("Pile installation", 1,216 nos) — not pile caps. */
function isPilingActivity(a) {
  if (a.measure !== 'quantity') return false;
  const name = String(a.activity || '').toLowerCase();
  return /\bpil(e|es|ing)\b/.test(name) && !/pile ?caps?\b/.test(name) && !F.isConcreteActivity(a);
}
/** Day-by-day piles from the piling activities' progress history (earlier progress counted on its own day). */
function pileDaysOf(acts, updBy) {
  const byDate = new Map();
  for (const a of acts) {
    let run = 0;
    for (const u of updBy.get(String(a._id)) || []) {
      let delta = null;
      if (u.cumulativeQuantity != null) { delta = u.cumulativeQuantity - run; run = u.cumulativeQuantity; } else if (u.todayQuantity != null) { delta = u.todayQuantity; run += u.todayQuantity; }
      if (delta) byDate.set(u.date, (byDate.get(u.date) || 0) + delta);
    }
    const done = Number(a.completedQuantity) || 0;
    if (Math.abs(done - run) > 1e-6) { const d = a.progressUpdatedAt ? P.dayKey(a.progressUpdatedAt) : P.dayKey(a.updatedAt || new Date()); byDate.set(d, (byDate.get(d) || 0) + done - run); }
  }
  return [...byDate.entries()].sort(([x], [z]) => (x < z ? -1 : 1)).map(([date, piles]) => ({ date, piles_today: F.round(piles, 2) }));
}

/** Attach activity data; with concrete from activities, prepare the building so all floors add up. */
function withActivities(b, acts, updBy) {
  const concreteActs = acts.filter(F.isConcreteActivity);
  const pileActs = acts.filter(isPilingActivity);
  const source = b.concreteSource && b.concreteSource !== 'auto' ? b.concreteSource : concreteActs.length ? 'activities' : 'checklist';
  const out = { ...b, activities: acts, concreteActs, concreteByPercent: acts.filter(F.isConcreteByPercent), concreteFrom: source };
  // piles entered as an activity: the piles come from its updates (the daily report does not ask them then)
  if (pileActs.length) {
    out.pilesFrom = 'activities';
    out.pileDays = pileDaysOf(pileActs, updBy);
    out.baseline = { ...(out.baseline || {}), piles: 0 };
    out.totals = { ...(out.totals || {}) };
    if (!out.totals.piles) out.totals.piles = sum(pileActs.map((a) => Number(a.quantity) || 0)) || null;
  }
  out.concreteDays = concreteDaysOf(concreteActs, updBy);
  const lastUpd = concreteActs.flatMap((a) => updBy.get(String(a._id)) || []).map((u) => u.date).sort().pop() || null;
  out.lastActivityUpdate = lastUpd;
  // planned window of all the building's activities (all floors)
  const aStarts = acts.map((a) => (a.plannedStart ? P.dayKey(a.plannedStart) : null)).filter(Boolean).sort();
  const aFinishes = acts.map((a) => (a.plannedDate ? P.dayKey(a.plannedDate) : null)).filter(Boolean).sort();
  out.activityWindow = { start: aStarts[0] || null, finish: aFinishes[aFinishes.length - 1] || null };
  if (b.auto && source !== 'activities') out.startDate = out.activityWindow.start || null;
  if (source !== 'activities') return out;
  const starts = concreteActs.map((a) => (a.plannedStart ? P.dayKey(a.plannedStart) : null)).filter(Boolean);
  const finishes = concreteActs.map((a) => (a.plannedDate ? P.dayKey(a.plannedDate) : null)).filter(Boolean);
  const firstDay = out.concreteDays[0]?.date || null;
  const start = [...starts, firstDay].filter(Boolean).sort()[0] || null;
  const finish = finishes.length ? finishes.sort().pop() : null;
  out.baseline = { ...(out.baseline || b.baseline || {}), concreteM3: 0 }; // activities carry their own earlier progress
  out.totals = { ...(out.totals || b.totals || {}) };
  if (!out.totals.concreteM3) {
    out.totals.concreteM3 = F.round(sum(concreteActs.map((a) => a.quantity)), 2) || null;
    if (start) out.windows = { ...(b.windows || {}), concrete: { start, finish } };
    // planned concrete per month from the activities' planned dates (all floors together)
    const hasOwnTargets = (b.monthlyTargets || []).some((t) => t.concreteM3 != null);
    if (!hasOwnTargets && start && finish) {
      const months = [];
      for (let m = F.monthOf(start); `${m}-01` <= finish; m = F.nextMonth(m)) months.push(m);
      const plannedAt = (key) => sum(concreteActs.map((a) => P.plannedToDate(a, key) || 0));
      const targets = (b.monthlyTargets || []).map((t) => ({ ...t }));
      for (const m of months) {
        const v = F.round(plannedAt(F.monthEnd(m)) - plannedAt(F.addDays(`${m}-01`, -1)), 2);
        const t = targets.find((x) => x.month === m);
        if (t) t.concreteM3 = v; else targets.push({ month: m, concreteM3: v });
      }
      out.monthlyTargets = targets.sort((x, z) => (x.month < z.month ? -1 : 1));
      out.planIncomplete = concreteActs.some((a) => !a.plannedStart || !a.plannedDate);
    }
  }
  if (b.auto) out.startDate = [start, out.activityWindow.start].filter(Boolean).sort()[0] || P.dayKey();
  return out;
}

/** Day-by-day concrete placed, from the activities' progress history (each floor and element kept). */
function concreteDaysOf(acts, updBy) {
  const byDate = new Map();
  const add = (date, item) => { if (!byDate.has(date)) byDate.set(date, []); byDate.get(date).push(item); };
  for (const a of acts) {
    let run = 0;
    const element = F.concreteElementOf(a.activity);
    for (const u of updBy.get(String(a._id)) || []) {
      let delta = null;
      if (u.cumulativeQuantity != null) { delta = u.cumulativeQuantity - run; run = u.cumulativeQuantity; } else if (u.todayQuantity != null) { delta = u.todayQuantity; run += u.todayQuantity; }
      if (delta) add(u.date, { element, qty_m3: F.round(delta, 2), floor: a.floor || '', activity: a.activity, baseline: u.source === 'admin' });
    }
    const done = Number(a.completedQuantity) || 0;
    if (Math.abs(done - run) > 1e-6) add(a.progressUpdatedAt ? P.dayKey(a.progressUpdatedAt) : P.dayKey(a.updatedAt || new Date()), { element, qty_m3: F.round(done - run, 2), floor: a.floor || '', activity: a.activity, baseline: true });
  }
  return [...byDate.entries()].sort(([x], [z]) => (x < z ? -1 : 1)).map(([date, concrete]) => ({ date, concrete, _synthetic: true }));
}

/** Daily records per building; with concrete from activities, the activity concrete replaces the checklist's. */
async function recordsFor(buildings, to) {
  const ids = realIds(buildings);
  // several engineers can report their floors of one building: one combined record per building per day
  const rows = ids.length ? require('./dailyRecords').combineByDay(await M.DailyRecord.find({ building: { $in: ids }, date: { $lte: to } }).sort({ date: 1 }).lean()) : [];
  const by = new Map(buildings.map((b) => [String(b._id), []]));
  for (const r of rows) by.get(String(r.building))?.push(r);
  for (const b of buildings) {
    if (b.pilesFrom === 'activities') {
      const recs = by.get(String(b._id)).map((r) => ({ ...r, piles_today: null, piles_cumulative: null }));
      const map = new Map(recs.map((r) => [r.date, r]));
      for (const d of b.pileDays || []) {
        if (d.date > to) continue;
        if (map.has(d.date)) map.get(d.date).piles_today = d.piles_today;
        else map.set(d.date, { date: d.date, piles_today: d.piles_today, _synthetic: true });
      }
      by.set(String(b._id), [...map.values()].sort((x, z) => (x.date < z.date ? -1 : 1)));
    }
    if (b.concreteFrom !== 'activities') continue;
    const recs = by.get(String(b._id)).map((r) => ({ ...r, concrete: null }));
    const map = new Map(recs.map((r) => [r.date, r]));
    for (const d of b.concreteDays || []) {
      if (d.date > to) continue;
      if (map.has(d.date)) map.get(d.date).concrete = d.concrete;
      else map.set(d.date, { ...d });
    }
    by.set(String(b._id), [...map.values()].sort((x, z) => (x.date < z.date ? -1 : 1)));
  }
  return by;
}
const dailyOnly = (recs) => recs.filter((r) => !r._synthetic);

/** As-of date: the `to` filter if given, else the latest daily record or activity update (never after today). */
async function resolveDates(buildings, q = {}) {
  const today = P.dayKey();
  let to = q.to && /^\d{4}-\d{2}-\d{2}$/.test(q.to) ? q.to : null;
  if (!to) {
    const ids = realIds(buildings);
    const last = ids.length ? await M.DailyRecord.findOne({ building: { $in: ids }, date: { $lte: today } }).sort({ date: -1 }).lean() : null;
    const lastAct = buildings.map((b) => b.lastActivityUpdate).filter((d) => d && d <= today).sort().pop();
    to = [last?.date, lastAct].filter(Boolean).sort().pop() || today;
  }
  const from = q.from && /^\d{4}-\d{2}-\d{2}$/.test(q.from) && q.from <= to ? q.from : F.addDays(to, -29);
  return { today, asOf: to, from, to };
}

/** Where each building's dashboard data comes from (shown on every dashboard). */
async function sourcesOf(buildings, recBy, safetyItems = null) {
  return buildings.map((b) => {
    const daily = dailyOnly(recBy.get(String(b._id)) || []);
    const floors = uniq(b.concreteActs.map((a) => a.floor).filter(Boolean));
    return {
      id: b._id, building: b.name, project: b.project?.name || null, auto: Boolean(b.auto), engineer: b.engineer?.name || null,
      dailyReports: daily.length, lastDailyReport: daily[daily.length - 1]?.date || null,
      safetyReports: daily.filter((r) => r.safety && r.safety.sts_raised != null).length,
      concreteFrom: b.concreteFrom, concreteActivities: b.concreteActs.length, concreteFloors: floors,
      concreteByPercent: b.concreteByPercent.map((a) => `${a.activity}${a.floor ? ` (${a.floor})` : ''}`).slice(0, 8),
      activities: b.activities.length, lastActivityUpdate: b.lastActivityUpdate || null,
      safetyItems: safetyItems ? safetyItems.filter((o) => o._b === String(b._id)).length : null,
      planIncomplete: Boolean(b.planIncomplete),
    };
  });
}

/** Safety observations of the buildings: from the daily checklist and from activity conversations. */
async function safetyItemsFor(buildings) {
  const ids = realIds(buildings);
  const projects = uniq(buildings.map((b) => String(b.project?._id || b.project)));
  const [byId, byName] = await Promise.all([
    ids.length ? M.OpenItem.find({ buildingId: { $in: ids }, category: 'safety' }).lean() : [],
    projects.length ? M.OpenItem.find({ project: { $in: projects }, category: 'safety' }).lean() : [],
  ]);
  const seen = new Set();
  const out = [];
  const byKey = new Map(buildings.map((b) => [keyOf(b.project, b.projectBuilding || b.name), String(b._id)]));
  for (const o of [...byId, ...byName]) {
    if (seen.has(String(o._id))) continue;
    const b = o.buildingId ? String(o.buildingId) : byKey.get(keyOf(o.project, o.building));
    if (!b || !buildings.some((x) => String(x._id) === b)) continue;
    seen.add(String(o._id));
    out.push({ ...o, _b: b, _from: o.buildingId ? 'checklist' : 'activity' });
  }
  return out;
}

const masterOf = (b) => ({ ...b, csrNorms: b.csrNorms?.length ? b.csrNorms : D.csrNorms });

/* ---------------- per-metric helpers ---------------- */
/** Achieved till a date, but unknown (null) for dates before the baseline was recorded. */
function achievedAt(b, recs, metric, date) {
  if (date < b.startDate) return 0; // before the building started
  if (b.baseline?.asOf && date < b.baseline.asOf && !(metric === 'concrete' && b.concreteFrom === 'activities')) return null; // before the baseline was recorded: unknown
  const v = F.achievedTillDate(b, recs, metric, date);
  if (v == null && b.baseline?.asOf && date >= b.baseline.asOf && !recs.some((r) => r.date <= date && F.dailyValue(r, metric) != null)) {
    const base = b.baseline[{ piles: 'piles', concrete: 'concreteM3', slab: 'slabAreaM2' }[metric]];
    if (base != null && date === b.baseline.asOf) return base; // the baseline itself is master data
  }
  return v;
}
/** S-curve points (month ends + as-of): planned, achieved (to as-of), expected (from as-of). */
function sCurve(b, recs, metric, asOf) {
  const s = F.metricSummary(b, recs, metric, asOf);
  const win = F.metricWindow(b, metric);
  if (!win || s.total == null) return { summary: s, points: [] };
  const cal = F.calendar(b);
  let end = win.finish;
  if (s.expectedFinish && s.expectedFinish > end) end = s.expectedFinish < F.addMonths(win.finish, 18) ? s.expectedFinish : F.addMonths(win.finish, 18);
  const dates = [];
  for (let m = F.monthOf(win.start); `${m}-01` <= end; m = F.nextMonth(m)) dates.push(F.monthEnd(m) < end ? F.monthEnd(m) : end);
  if (b.baseline?.asOf && b.baseline.asOf > win.start && b.baseline.asOf < asOf) dates.push(b.baseline.asOf);
  if (!dates.includes(asOf) && asOf >= win.start && asOf <= end) dates.push(asOf);
  const points = uniq(dates).sort().map((date) => ({
    date,
    planned: F.round(F.plannedTillDate(b, metric, date), 1),
    achieved: date <= asOf ? (s.notStarted ? 0 : achievedAt(b, recs, metric, date)) : null,
    expected: date >= asOf && !s.notStarted ? F.expectedAt(s.achieved, s.strike, asOf, date, s.total, cal) : null,
  }));
  return { summary: s, points };
}
/** Weekly strike vs asking rate points (each Saturday and the as-of date) from the first daily record. */
function rateTrend(b, recs, metric, asOf) {
  const first = recs.find((r) => F.dailyValue(r, metric) != null);
  if (!first) return [];
  const out = [];
  let k = first.date;
  while (new Date(`${k}T00:00:00Z`).getUTCDay() !== 6) k = F.addDays(k, 1);
  for (; k < asOf; k = F.addDays(k, 7)) out.push(k);
  out.push(asOf);
  return out.map((date) => {
    const s = F.metricSummary(b, recs, metric, date);
    return { date, strike: s.strike, asking: Number.isFinite(s.asking) ? s.asking : null, status: s.status };
  }).filter((p) => p.strike != null || p.asking != null);
}
/** Monthly log rows with drill-down to the daily entries. */
function monthlyLog(b, recs, metric, asOf) {
  const win = F.metricWindow(b, metric);
  if (!win) return [];
  const firstRec = recs[0]?.date;
  const fromMonth = F.monthOf(firstRec && firstRec > win.start ? firstRec : win.start);
  const rows = [];
  for (let m = fromMonth; `${m}-01` <= asOf; m = F.nextMonth(m)) {
    const end = F.monthEnd(m) < asOf ? F.monthEnd(m) : asOf;
    const prevEnd = F.addDays(`${m}-01`, -1);
    const pEnd = F.plannedTillDate(b, metric, F.monthEnd(m), { raw: true });
    const pPrev = F.plannedTillDate(b, metric, prevEnd, { raw: true });
    const planned = pEnd == null || pPrev == null ? null : F.round(pEnd - pPrev, 1);
    const inMonth = recs.filter((r) => r.date.startsWith(m) && r.date <= asOf && (!r._synthetic || metric === 'concrete'));
    const aEnd = achievedAt(b, recs, metric, end);
    const aPrev = achievedAt(b, recs, metric, prevEnd) ?? (b.baseline?.asOf && b.baseline.asOf.startsWith(m) ? achievedAt(b, recs, metric, b.baseline.asOf) : null);
    const reported = inMonth.some((r) => F.dailyValue(r, metric) != null);
    const achieved = reported && aEnd != null && aPrev != null ? F.round(aEnd - aPrev, 1) : null;
    const s = F.metricSummary(b, recs, metric, end);
    rows.push({
      month: m, planned, achieved,
      pct: planned && achieved != null ? F.round((achieved / planned) * 100, 1) : null,
      strike: s.strike, asking: Number.isFinite(s.asking) ? s.asking : null, status: s.status,
      remarks: uniq(inMonth.map((r) => r.issues).filter(Boolean)).slice(0, 3),
      floors: metric === 'concrete' && b.concreteFrom === 'activities' ? floorTotals(inMonth) : undefined,
      days: inMonth.map((r) => ({ date: r.date, value: F.dailyValue(r, metric), cumulative: metric === 'piles' ? r.piles_cumulative ?? null : null, issues: r.issues || null, plan: r.plan_tomorrow || null })),
    });
  }
  return rows;
}
/** Concrete per floor from day records that carry a floor (activity updates). */
function floorTotals(recs) {
  const acc = {};
  for (const r of recs) for (const c of Array.isArray(r.concrete) ? r.concrete : []) { const f = c.floor || 'No floor'; acc[f] = (acc[f] || 0) + (Number(c.qty_m3) || 0); }
  return Object.entries(acc).map(([floor, qty]) => ({ floor, qty: F.round(qty, 1) }));
}
const plannedBetween = (b, metric, from, to) => {
  const a = F.plannedTillDate(b, metric, to, { raw: true });
  const z = F.plannedTillDate(b, metric, F.addDays(from, -1), { raw: true });
  return a == null || z == null ? null : Math.max(0, a - z);
};

/* ---------------- manpower (CSR) ---------------- */
function csrRows(b, recs, from, to) {
  const cal = F.calendar(b);
  const wd = F.workingDays(from, to, cal);
  const norms = masterOf(b).csrNorms;
  const inRange = recs.filter((r) => r.date >= from && r.date <= to && r.labour && typeof r.labour === 'object');
  const trades = uniq([...norms.map((n) => n.trade), ...inRange.flatMap((r) => Object.keys(r.labour))]);
  return trades.map((trade) => {
    const parts = norms.filter((n) => n.trade === trade).map((n) => {
      const qty = plannedBetween(b, n.metric, from, to);
      return { metric: n.metric, unit: D.units[n.metric], plannedQty: qty == null ? null : F.round(qty, 1), norm: n.manDaysPerUnit };
    }).filter((p) => p.plannedQty);
    const required = parts.length ? F.round(sum(parts.map((p) => F.csrRequired(p.plannedQty, p.norm, wd) || 0)), 1) : null;
    const values = inRange.map((r) => r.labour[trade]).filter((v) => v != null);
    const available = inRange.length ? avg(values.length ? values : [0]) : null;
    const pct = F.availablePct(available, required);
    return {
      building: b.name, trade, tradeLabel: tradeLabel(trade), parts,
      plannedQtyText: parts.map((p) => `${fmt(p.plannedQty)} ${p.metric === 'piles' ? 'piles' : p.unit}`).join(' + ') || 'No CSR norm',
      normText: parts.map((p) => `${p.norm} md/${p.metric === 'piles' ? 'pile' : p.unit}`).join(' + ') || '—',
      required, available, gap: F.manpowerGap(available, required) == null ? null : F.round(required - available, 1), availablePct: pct, rag: F.manpowerRag(pct),
    };
  }).filter((r) => r.required != null || r.available);
}
const fmt = (v) => (v == null ? 'Not reported' : Number(v).toLocaleString('en-IN', { maximumFractionDigits: 1 }));

/* ---------------- program Gantt ---------------- */
function gantt(b, recs, asOf) {
  const program = F.programOf(b);
  if (!program.length) return [];
  const piles = F.metricSummary(b, recs, 'piles', asOf);
  const cycles = F.slabCycles(b, recs);
  const avgC = F.averageCycle(cycles);
  const shift = (key, days) => (key ? F.addDays(key, days) : key);
  const out = program.map((p) => ({ ...p, expectedStart: p.start, expectedFinish: p.finish }));
  // phase 1: piling expected finish
  if (piles.total && piles.balance > 0 && piles.expectedFinish) out[0].expectedFinish = piles.expectedFinish > out[0].finish ? piles.expectedFinish : out[0].finish;
  const d1 = Math.max(0, F.daysBetween(out[0].finish, out[0].expectedFinish));
  // phase 2: structure, from the slab cycle once slabs have started, else shifted by the piling delay
  if (cycles.length && b.totals?.slabs) {
    const exp = F.expectedStructureCompletion(cycles, b.totals.slabs, avgC);
    out[1].expectedFinish = exp && exp > out[1].finish ? exp : out[1].finish;
  } else if (d1) {
    out[1].expectedStart = shift(out[1].start, d1);
    out[1].expectedFinish = shift(out[1].finish, d1);
  }
  const d2 = Math.max(0, F.daysBetween(out[1].finish, out[1].expectedFinish));
  for (const i of [2, 3]) { out[i].expectedStart = shift(out[i].start, d2); out[i].expectedFinish = shift(out[i].finish, d2); }
  return out.map((p) => ({ ...p, delayDays: Math.max(0, F.daysBetween(p.finish, p.expectedFinish)) }));
}

/* ---------------- overall header ---------------- */
function overall(b, recs, asOf) {
  const w = D.overallWeights;
  let num = 0;
  let den = 0;
  for (const m of METRICS) {
    const s = F.metricSummary(b, recs, m, asOf);
    if (!s.total) continue;
    den += w[m];
    if (s.achieved != null) num += w[m] * Math.min(1, s.achieved / s.total);
  }
  return den ? F.round((num / den) * 100, 1) : null;
}

/* =========================================================================
 * Dashboard 1: Portfolio
 * ======================================================================= */
async function portfolio(user, q = {}) {
  // buildings known only from activities appear when they have concrete activities
  const visible = await visibleBuildings(user, q);
  const buildings = visible.filter((b) => !b.auto || b.concreteFrom === 'activities');
  const dates = await resolveDates(buildings, q);
  const { asOf, from, to } = dates;
  const recBy = await recordsFor(buildings, to);
  const rows = buildings.map((raw) => {
    const b = masterOf(raw);
    const recs = recBy.get(String(b._id)) || [];
    const conc = sCurve(b, recs, 'concrete', asOf);
    const slab = sCurve(b, recs, 'slab', asOf);
    const cycles = F.slabCycles(b, recs);
    const avgC = F.averageCycle(cycles);
    const plannedSlabs = F.plannedSlabDates(b);
    return { b, recs, conc, slab, cycles, avgC, plannedSlabs, csr: csrRows(b, recs, from, to), gantt: gantt(b, recs, asOf) };
  });
  const tot = (key, pick) => {
    const vals = rows.map((r) => pick(r[key].summary)).filter((v) => v != null);
    return vals.length ? F.round(sum(vals), 1) : null;
  };
  const allCycles = rows.flatMap((r) => r.cycles);
  // manpower KPI: trades that have a CSR norm (required can be calculated)
  const normed = rows.flatMap((r) => r.csr).filter((c) => c.required != null);
  const req = normed.map((c) => c.required);
  const avl = normed.map((c) => c.available).filter((v) => v != null);
  const kpis = {
    concrete: { planned: tot('conc', (s) => s.planned), achieved: tot('conc', (s) => s.achieved), total: tot('conc', (s) => s.total), unit: 'm³' },
    slab: { planned: tot('slab', (s) => s.planned), achieved: tot('slab', (s) => s.achieved), total: tot('slab', (s) => s.total), unit: 'm²' },
    slabCycle: { average: F.averageCycle(allCycles), planned: D.slabCycleDays, variance: F.cycleVariance(F.averageCycle(allCycles)), unit: 'days' },
    manpower: { required: req.length ? F.round(sum(req), 0) : null, available: avl.length ? F.round(sum(avl), 0) : null, unit: 'nos' },
  };
  for (const k of ['concrete', 'slab']) kpis[k].pct = kpis[k].planned && kpis[k].achieved != null ? F.round((kpis[k].achieved / kpis[k].planned) * 100, 1) : null;
  kpis.manpower.pct = F.availablePct(kpis.manpower.available, kpis.manpower.required);

  const bar = (key) => rows.map((r) => ({
    building: r.b.name, buildingId: r.b._id, source: key === 'conc' ? r.b.concreteFrom : undefined, floors: key === 'conc' ? uniq((r.b.concreteActs || []).map((a) => a.floor).filter(Boolean)).length : undefined, planned: r[key].summary.planned, achieved: r[key].summary.achieved,
    expected: r[key].summary.expectedAtPlannedFinish, total: r[key].summary.total, status: r[key].summary.status, pctOfPlan: r[key].summary.planned ? F.round((r[key].summary.achieved / r[key].summary.planned) * 100, 1) : null,
  }));
  // progress of every building's activities, all floors together
  const withActs = visible.filter((b) => (b.activities || []).length);
  const wdBy = new Map((withActs.length ? await M.Project.find({ _id: { $in: uniq(withActs.map((b) => String(b.project?._id || b.project))) } }).select('settings').lean() : []).map((p) => [String(p._id), p.settings?.workingDays]));
  const activityProgress = withActs.map((b) => {
    const wd = wdBy.get(String(b.project?._id || b.project));
    const r = R.rollup(b.activities, { asOf, wd: wd?.length ? wd : undefined });
    return { building: b.name, buildingId: b._id, project: b.project?.name || null, ...r.overall };
  });
  return {
    kind: 'portfolio', ...dates,
    activityProgress,
    filters: { buildings: buildings.map((b) => ({ id: b._id, name: b.name, project: b.project?.name })) },
    kpis,
    concreteByBuilding: bar('conc'),
    concreteSCurves: rows.map((r) => ({ building: r.b.name, unit: 'm³', points: r.conc.points, summary: r.conc.summary, source: r.b.concreteFrom })),
    slabByBuilding: bar('slab'),
    slabCycle: {
      planned: D.slabCycleDays,
      byBuilding: rows.map((r) => ({
        building: r.b.name, planned: D.slabCycleDays, average: r.avgC, variance: F.cycleVariance(r.avgC), slabsDone: r.cycles.length, slabsTotal: r.b.totals?.slabs ?? null,
        plannedStructureCompletion: r.plannedSlabs.length ? r.plannedSlabs[r.plannedSlabs.length - 1].planned : null,
        expectedStructureCompletion: F.expectedStructureCompletion(r.cycles, r.b.totals?.slabs, r.avgC),
      })),
      perSlab: rows.flatMap((r) => r.cycles.map((c) => ({ building: r.b.name, slab: c.slab, completed: c.completed, days: c.days }))),
    },
    gantt: rows.filter((r) => r.gantt.length).map((r) => ({ building: r.b.name, phases: r.gantt })),
    sources: await sourcesOf(buildings, recBy),
    manpower: {
      period: { from, to },
      rows: rows.flatMap((r) => r.csr),
      byBuilding: rows.map((r) => {
        const rq = r.csr.filter((c) => c.required != null).map((c) => c.required);
        const av = r.csr.filter((c) => c.required != null).map((c) => c.available).filter((v) => v != null);
        return { building: r.b.name, required: rq.length ? F.round(sum(rq), 0) : null, available: av.length ? F.round(sum(av), 0) : null };
      }),
    },
  };
}

/* =========================================================================
 * Dashboard 2: Building progress (one building)
 * ======================================================================= */
async function buildingProgress(user, buildingId, q = {}) {
  const list = await visibleBuildings(user, {});
  if (!list.length) return null;
  const raw = buildingId ? list.find((b) => String(b._id) === String(buildingId)) : list[0];
  if (!raw) return null;
  const b = masterOf(raw);
  const dates = await resolveDates([b], q);
  const { asOf } = dates;
  const recs = (await recordsFor([b], asOf)).get(String(b._id)) || [];
  const cal = F.calendar(b);
  const program = F.programOf(b);
  const phase = F.currentPhase(program, asOf);
  const month = F.monthOf(asOf);
  const monthStart = `${month}-01`;
  const daily = dailyOnly(recs);
  const latest = daily[daily.length - 1] || null;
  // all activities of the building, all floors together
  const acts = b.activities || [];
  const wd = acts.length ? (await M.Project.findById(b.project?._id || b.project).select('settings').lean())?.settings?.workingDays : null;
  const activities = acts.length ? R.rollup(acts, { asOf, wd: wd?.length ? wd : undefined, updates: await R.loadUpdates(M, acts.map((a) => a._id)), timeline: true }) : null;
  const plannedFinish = program.length ? program[program.length - 1].finish : [b.windows?.concrete?.finish, b.auto ? b.activityWindow?.finish : null].filter(Boolean).sort().pop() || null;

  const metrics = {};
  for (const m of METRICS) {
    const c = sCurve(b, recs, m, asOf);
    const s = c.summary;
    if (s.total == null) { metrics[m] = { summary: s, applicable: false }; continue; }
    const achievedPrev = achievedAt(b, recs, m, F.addDays(monthStart, -1));
    const reportedThisMonth = recs.some((r) => r.date >= monthStart && F.dailyValue(r, m) != null);
    metrics[m] = {
      applicable: true,
      summary: s,
      plannedThisMonth: F.round(plannedBetween(b, m, monthStart, F.monthEnd(month)), 1),
      plannedThisMonthToDate: F.round(plannedBetween(b, m, monthStart, asOf), 1),
      achievedThisMonth: reportedThisMonth && s.achieved != null && achievedPrev != null ? F.round(s.achieved - achievedPrev, 1) : (s.notStarted ? 0 : null),
      sCurve: c.points,
      monthly: monthlyLog(b, recs, m, asOf),
      rateTrend: rateTrend(b, recs, m, asOf),
      forecast: s.notStarted || s.balance === 0 ? [] : F.forecast3Months(b, recs, m, asOf),
    };
  }

  // invoice (₹): monthly planned vs actual with cumulative lines
  const invMonths = [];
  if (b.startDate && !b.auto) for (let m = F.monthOf(b.startDate); `${m}-01` <= asOf; m = F.nextMonth(m)) invMonths.push(m);
  let cumP = 0;
  let cumA = b.baseline?.invoiceInr || 0;
  const baseMonth = b.baseline?.asOf ? F.monthOf(b.baseline.asOf) : null;
  const invoiceMonthly = invMonths.map((m) => {
    const planned = (b.monthlyTargets || []).find((t) => t.month === m)?.invoiceInr ?? null;
    const vals = recs.filter((r) => r.date.startsWith(m) && r.invoice_inr != null).map((r) => r.invoice_inr);
    const before = baseMonth && m < baseMonth;
    const actual = vals.length ? sum(vals) : null;
    cumP += planned || 0;
    if (!before) cumA += actual || 0;
    return { month: m, planned, actual: before ? null : actual, cumPlanned: cumP, cumActual: before ? null : cumA };
  }).filter((r) => !baseMonth || r.month >= baseMonth);
  const invoice = {
    unit: '₹',
    thisMonth: invoiceMonthly.find((r) => r.month === month)?.actual ?? null,
    plannedThisMonth: (b.monthlyTargets || []).find((t) => t.month === month)?.invoiceInr ?? null,
    cumulative: recs.some((r) => r.invoice_inr != null) || b.baseline?.invoiceInr ? cumA : null,
    plannedCumulative: F.plannedTillDate(b, 'invoice', F.monthEnd(month)),
    monthly: invoiceMonthly,
  };

  // labour by trade
  const csr = csrRows(b, recs, monthStart, F.monthEnd(month));
  const monthRecs = recs.filter((r) => r.date >= monthStart && r.labour && typeof r.labour === 'object');
  const todayLabour = latest?.date === asOf && latest.labour ? latest.labour : null;
  const trades = uniq([...csr.map((c) => c.trade), ...monthRecs.flatMap((r) => Object.keys(r.labour))]);
  const labourRows = trades.map((t) => {
    const c = csr.find((x) => x.trade === t);
    const vals = monthRecs.map((r) => r.labour[t]).filter((v) => v != null);
    const avgMonth = monthRecs.length ? avg(vals.length ? vals : [0]) : null;
    const required = c?.required ?? null;
    return {
      trade: t, tradeLabel: tradeLabel(t), today: todayLabour ? todayLabour[t] ?? 0 : null, avgMonth, required,
      gap: required != null && avgMonth != null ? F.round(required - avgMonth, 1) : null, availablePct: F.availablePct(avgMonth, required), rag: F.manpowerRag(F.availablePct(avgMonth, required)),
    };
  });
  const trendFrom = F.addDays(asOf, -59);
  const labourTrend = daily.filter((r) => r.date >= trendFrom).map((r) => ({
    date: r.date, total: r.labour && typeof r.labour === 'object' ? sum(Object.values(r.labour)) : null,
    byTrade: r.labour && typeof r.labour === 'object' ? r.labour : null,
  }));

  // plant & machinery (latest report on or before the as-of date)
  const pmRec = [...daily].reverse().find((r) => Array.isArray(r.pm));
  const pmTypes = uniq([...D.pmTypes.filter((t) => !t.extra).map((t) => t.type), ...(b.plannedPM || []).map((x) => x.type), ...((pmRec?.pm || []).map((x) => x.type))]);
  const pmRows = pmTypes.map((type) => {
    const planned = (b.plannedPM || []).find((x) => x.type === type)?.planned ?? null;
    const e = pmRec?.pm.find((x) => x.type === type);
    const onSite = pmRec ? (e ? e.on_site : 0) : null;
    const working = pmRec ? (e ? e.working : 0) : null;
    const breakdown = pmRec ? (e ? e.breakdown ?? Math.max(0, (e.on_site || 0) - (e.working || 0)) : 0) : null;
    const util = F.pmUtilisation(working, onSite);
    return { type, planned, onSite, working, breakdown, utilisation: util, rag: F.pmRag(util) };
  });

  const cycles = F.slabCycles(b, recs);
  const avgC = F.averageCycle(cycles);
  const hind = isOid(b._id) ? await M.OpenItem.find({ buildingId: b._id, category: 'hindrance', status: 'open' }).sort({ raisedOn: 1, createdAt: 1 }).lean() : [];
  // open issues raised in activity conversations at this building (any floor)
  const actIssues = (await M.OpenItem.find({ project: b.project?._id || b.project, status: 'open' }).lean())
    .filter((o) => !o.buildingId && o.category !== 'safety' && R.sameBuilding(o.building, b.projectBuilding || b.name));
  // concrete by floor (activities): total, planned till date and achieved, each floor
  const floorMap = new Map();
  for (const a of b.concreteActs || []) {
    const f = a.floor || 'No floor';
    const e = floorMap.get(f) || { floor: f, total: 0, planned: 0, achieved: 0, activities: [], planMissing: false };
    e.total += Number(a.quantity) || 0;
    e.achieved += Number(a.completedQuantity) || 0;
    const pl = P.plannedToDate(a, asOf);
    if (pl == null) e.planMissing = true; else e.planned += pl;
    e.activities.push({ id: a._id, activity: a.activity, quantity: a.quantity, done: a.completedQuantity || 0, unit: a.unit, plannedFinish: a.plannedDate ? P.dayKey(a.plannedDate) : null });
    floorMap.set(f, e);
  }
  const concreteByFloor = [...floorMap.values()].map((e) => ({ ...e, total: F.round(e.total, 1), achieved: F.round(e.achieved, 1), planned: e.planMissing && !e.planned ? null : F.round(e.planned, 1) }))
    .sort((x, z) => x.floor.localeCompare(z.floor, undefined, { numeric: true }));

  return {
    kind: 'building', ...dates,
    building: { id: b._id, name: b.name, project: raw.project?.name, projectId: raw.project?._id, engineer: raw.engineer?.name || null, startDate: b.startDate || null, plannedFinish, auto: Boolean(b.auto), concreteFrom: b.concreteFrom },
    buildings: list.map((x) => ({ id: x._id, name: x.name, project: x.project?.name, auto: Boolean(x.auto) })),
    header: {
      date: asOf, phase: phase ? { phase: phase.phase, name: phase.name } : null,
      overallPct: b.auto && activities ? activities.overall.actualPct : overall(b, recs, asOf), overallBasis: b.auto && activities ? 'activities' : D.overallWeights,
      overallPlannedPct: b.auto && activities ? activities.overall.plannedPct : null,
      daysElapsed: b.startDate ? Math.max(0, F.daysBetween(b.startDate, asOf) + 1) : null, daysRemaining: plannedFinish ? Math.max(0, F.daysBetween(asOf, plannedFinish)) : null,
      workingDaysRemaining: plannedFinish ? F.workingDays(F.addDays(asOf, 1), plannedFinish, cal) : null,
      lastReport: latest?.date || null,
    },
    program, metrics, invoice,
    labour: { rows: labourRows, trend: labourTrend, month, latestDate: todayLabour ? asOf : null },
    pm: { rows: pmRows, date: pmRec?.date || null },
    slabCycle: {
      planned: D.slabCycleDays, average: avgC, variance: F.cycleVariance(avgC), cycles, plannedDates: F.plannedSlabDates(b),
      expectedStructureCompletion: F.expectedStructureCompletion(cycles, b.totals?.slabs, avgC),
    },
    concreteByFloor,
    activities,
    concreteByElement: Object.entries(recs.reduce((acc, r) => { for (const c of Array.isArray(r.concrete) ? r.concrete : []) acc[c.element] = (acc[c.element] || 0) + (Number(c.qty_m3) || 0); return acc; }, {}))
      .map(([element, qty]) => ({ element, qty: F.round(qty, 1) })).sort((a, z) => z.qty - a.qty),
    hindrances: [
      ...hind.map((h) => ({ id: h._id, description: h.description, raisedOn: h.raisedOn || P.dayKey(h.createdAt), responsible: h.responsible || null, daysOpen: F.daysBetween(h.raisedOn || P.dayKey(h.createdAt), asOf), from: 'Daily report' })),
      ...actIssues.map((h) => ({ id: h._id, description: h.description, raisedOn: P.dayKey(h.createdAt), responsible: h.responsible || null, daysOpen: Math.max(0, F.daysBetween(P.dayKey(h.createdAt), asOf)), from: `Activity update${h.floor ? ` · ${h.floor}` : ''}` })),
    ],
    gantt: gantt(b, recs, asOf),
    sources: await sourcesOf([b], new Map([[String(b._id), recs]]), await safetyItemsFor([b])),
  };
}

/** Filter options: projects and buildings the user can see. */
async function meta(user) {
  const buildings = await visibleBuildings(user, {});
  const projects = uniq(buildings.map((b) => String(b.project?._id))).map((id) => {
    const b = buildings.find((x) => String(x.project?._id) === id);
    return { id, name: b.project?.name };
  });
  return { projects, buildings: buildings.map((b) => ({ id: b._id, name: b.name, project: b.project?._id, projectName: b.project?.name, engineer: b.engineer?.name || null, auto: Boolean(b.auto), concreteFrom: b.concreteFrom })), today: P.dayKey(), defaults: { slabCycleDays: D.slabCycleDays, safetyTargets: D.safetyTargets, colours: D.colours } };
}

module.exports = { portfolio, buildingProgress, meta, visibleBuildings, LABEL };
