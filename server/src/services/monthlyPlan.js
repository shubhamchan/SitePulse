/**
 * Monthly plan against the work done, per building.
 *
 * The admin enters each month's plan at the start of the month (Building.monthlyTargets). The work done comes from
 * the site engineers' chats: the day shift and the night shift added up (a night counts on the day it began), and
 * added to everything done before (cumulative).
 *  - Piles, concrete and slab area: the building's own quantities (Buildings page totals). Their plan fields are the
 *    same as the monthly targets (piles, concreteM3, slabAreaM2), so Building progress uses the same plan.
 *  - Other work (raft, brickwork, plaster …): Building.scopeItems, each with its total and where its figure comes from:
 *    an activity of the building (every floor added up), or a concrete element (raft, column …).
 * Work tracked in % is turned into the item's unit with the activity's own quantity, else the item total shared
 * equally between the floors.
 */
const M = require('../models');
const F = require('../config/formulas');
const P = require('./planning');
const R = require('./buildingRollup');
const Dash = require('./dashboards');
const { hhmm } = require('./productivity');

const D = F.DEFAULTS;
const BUILT_IN = [
  { key: 'piles', name: 'Piles', unit: D.units.piles, field: 'piles' },
  { key: 'concrete', name: 'Concrete', unit: D.units.concrete, field: 'concreteM3' },
  { key: 'slab', name: 'Slab area', unit: D.units.slab, field: 'slabAreaM2' },
];
const BUILT_IN_KEYS = BUILT_IN.map((x) => x.key);
const ELEMENTS = ['pile cap', 'raft', 'footing', 'column', 'beam', 'slab', 'wall', 'staircase', 'lintel'];
const MONTH = /^\d{4}-\d{2}$/;
const round = (v, d = 2) => (v == null ? null : F.round(v, d));
const sum = (arr) => arr.reduce((s, v) => s + (Number(v) || 0), 0);
const cap = (s) => String(s || '').replace(/^./, (c) => c.toUpperCase());

/* ---------------- the work done, day by day and shift by shift ---------------- */

function add(map, date, shift, qty) {
  if (!date || !qty || !Number.isFinite(qty)) return;
  const e = map.get(date) || { day: 0, night: 0, other: 0 };
  e[shift === 'day' || shift === 'night' ? shift : 'other'] += qty;
  map.set(date, e);
}

/**
 * The day and shift a progress update's work belongs to. A night shift's work told before noon belongs to the night
 * that began the day before; the end-of-shift question says which shift it was. Office entries have no shift.
 */
function whenOf(u, ctx) {
  const check = u.conversation && ctx.checks.get(String(u.conversation));
  if (check) return { date: check.date, shift: check.shift === 'night' ? 'night' : 'day' };
  const at = u.reportedAt ? new Date(u.reportedAt) : null;
  const day = u.date || (at ? P.dayKey(at) : null);
  if (u.source === 'admin' || !u.engineer) return { date: day, shift: null };
  if (ctx.users.get(String(u.engineer))?.shift === 'night' && at) {
    const local = P.dayKey(at);
    return { date: hhmm(at) < '12:00' ? P.addDaysKey(local, -1) : local, shift: 'night' };
  }
  return { date: day, shift: 'day' };
}

/**
 * Work from activity updates. qtyPerPct(a): the item's quantity for 1 % of an activity tracked in % (null = cannot
 * be turned into the unit). Progress from before the chats is the opening figure, not work of a month.
 */
function activityWork(acts, ctx, qtyPerPct) {
  const days = new Map();
  let opening = 0;
  let unconverted = 0;
  for (const a of acts) {
    const byQty = a.measure === 'quantity';
    const k = byQty ? 1 : qtyPerPct(a);
    if (!k) { unconverted += 1; continue; }
    let run = null;
    for (const u of ctx.updBy.get(String(a._id)) || []) {
      if (run === null) { // what was already done before the first update
        const prev = Number(byQty ? u.previousQuantity : u.previousPercent);
        run = prev > 0 ? prev : 0;
        opening += run * k;
      }
      let delta = null;
      if (byQty) {
        if (u.cumulativeQuantity != null) { delta = u.cumulativeQuantity - run; run = u.cumulativeQuantity; } else if (u.todayQuantity != null) { delta = Number(u.todayQuantity); run += delta; }
      } else if (u.currentPercent != null) { delta = u.currentPercent - run; run = u.currentPercent; }
      if (!delta) continue;
      const w = whenOf(u, ctx);
      add(days, w.date, w.shift, delta * k);
    }
    const done = byQty ? Number(a.completedQuantity) || 0 : P.percentOf(a) || 0;
    if (run === null) opening += done * k; // never updated in a chat: all of it is earlier progress
    else if (Math.abs(done - run) > 1e-6) add(days, P.dayKey(a.progressUpdatedAt || a.updatedAt || new Date()), null, (done - run) * k);
  }
  return { days, opening, unconverted };
}

/** Shift of a daily report: the engineer's shift; figures filled in by the office have none. */
const recordShift = (r, ctx) => (['admin', 'app'].includes(r.source) || !r.engineer ? null : ctx.users.get(String(r.engineer))?.shift === 'night' ? 'night' : 'day');

/**
 * Work from the daily site report (piles, concrete, slab area). The day's total is the building's figure (cumulative
 * piles and the baseline included, as on Building progress); the engineers' own reports split it into day and night.
 */
function recordWork(b, recs, raw, metric, ctx, asOf) {
  const days = new Map();
  const base = Number(b.baseline?.[{ piles: 'piles', concrete: 'concreteM3', slab: 'slabAreaM2' }[metric]]) || 0; // as in F.achievedTillDate
  let prev = base;
  const dates = [...new Set(recs.filter((r) => r.date <= asOf && F.dailyValue(r, metric) != null || (metric === 'piles' && r.piles_cumulative != null && r.date <= asOf)).map((r) => r.date))].sort();
  for (const date of dates) {
    const cum = F.achievedTillDate(b, recs, metric, date);
    if (cum == null) continue;
    const delta = cum - prev;
    prev = cum;
    if (!delta) continue;
    if (delta < 0) { add(days, date, null, delta); continue; }
    const by = { day: 0, night: 0, other: 0 };
    for (const r of raw) if (r.date === date) { const v = F.dailyValue(r, metric); if (v) by[recordShift(r, ctx) || 'other'] += v; }
    const night = Math.min(by.night, delta);
    const office = Math.min(by.other, delta - night);
    add(days, date, 'night', night);
    add(days, date, null, office);
    add(days, date, 'day', delta - night - office);
  }
  return { days, opening: base, unconverted: 0 };
}

/** Concrete of one element (raft, column …) from the daily site report. */
function elementWork(raw, element, ctx, asOf) {
  const days = new Map();
  for (const r of raw) {
    if (r.date > asOf || !Array.isArray(r.concrete)) continue;
    for (const c of r.concrete) if (F.concreteElementOf(c.element) === element) add(days, r.date, recordShift(r, ctx), Number(c.qty_m3) || 0);
  }
  return { days, opening: 0, unconverted: 0 };
}

/* ---------------- the plan ---------------- */

/** The admin's plan for an item in a month (null = not entered). */
function planOf(doc, month, item) {
  const t = (doc?.monthlyTargets || []).find((x) => x.month === month);
  if (!t) return null;
  if (item.field) return t[item.field] ?? null;
  return (t.items || []).find((x) => x.key === item.key)?.qty ?? null;
}

/**
 * One item: a month day by day (this month, or the month picked), every month from the first plan or work until the
 * handover, and the whole work till date. asOf: today (or the date picked); view: the month shown day by day (≤ asOf);
 * handover: the building's handover month (the months run until then).
 */
function itemView(item, work, doc, cal, { asOf, view, handover }) {
  const current = F.monthOf(asOf);
  const month = view && view < current ? view : current;
  const dated = [...work.days.entries()].filter(([d]) => d <= asOf).sort(([x], [z]) => (x < z ? -1 : 1));
  const total = (e) => e.day + e.night + e.other;
  const achieved = work.opening + sum(dated.map(([, e]) => total(e)));
  const firstMonth = dated[0] ? F.monthOf(dated[0][0]) : null;
  // the plan of a month added up to a day, in proportion to its working days
  const planAt = (m, d) => {
    const plan = planOf(doc, m, item);
    if (plan == null) return null;
    const wd = F.workingDays(`${m}-01`, F.monthEnd(m), cal);
    return wd ? (plan * F.workingDays(`${m}-01`, d, cal)) / wd : plan;
  };

  // every month: from the first plan or work until the handover (and any month planned after it)
  const planMonths = (doc?.monthlyTargets || []).filter((t) => planOf(doc, t.month, item) != null).map((t) => t.month);
  const from = [...planMonths, firstMonth, current].filter(Boolean).sort()[0];
  let last = [...planMonths, current, handover].filter(Boolean).sort().pop();
  if (last > F.addMonths(`${from}-01`, 120).slice(0, 7)) last = F.addMonths(`${from}-01`, 120).slice(0, 7);
  const months = [];
  let cumPlan = 0;
  let cumDone = work.opening;
  for (let m = from; m <= last; m = F.nextMonth(m)) {
    const plan = planOf(doc, m, item);
    const inMonth = dated.filter(([d]) => d.startsWith(m));
    const day = sum(inMonth.map(([, e]) => e.day));
    const night = sum(inMonth.map(([, e]) => e.night));
    const other = sum(inMonth.map(([, e]) => e.other));
    const future = m > current;
    const started = (firstMonth && m >= firstMonth) || work.opening > 0; // work began before the chats: every month counts
    const done = future ? null : inMonth.length || plan != null || started ? day + night + other : null;
    cumPlan += plan || 0;
    if (done != null) cumDone += done;
    months.push({
      month: m, plan: round(plan), achieved: round(done), day: future ? null : round(day), night: future ? null : round(night), other: future ? null : round(other),
      pct: plan && done != null ? round((done / plan) * 100, 1) : null, future,
      cumPlan: planMonths.some((x) => x <= m) ? round(cumPlan) : null, cumAchieved: future ? null : round(cumDone),
    });
  }

  // the month shown, day by day: this month until today, an earlier month whole
  const start = `${month}-01`;
  const end = F.monthEnd(month);
  const cutoff = month < current ? end : asOf;
  const plan = planOf(doc, month, item);
  const wdMonth = F.workingDays(start, end, cal);
  const wdDone = F.workingDays(start, cutoff, cal);
  const wdLeft = F.workingDays(F.addDays(cutoff, 1), end, cal);
  const days = [];
  let run = 0;
  for (let d = start; d <= end; d = F.addDays(d, 1)) {
    const e = work.days.get(d) || { day: 0, night: 0, other: 0 };
    const past = d <= cutoff;
    if (past) run += total(e);
    days.push({ date: d, day: past ? round(e.day) : null, night: past ? round(e.night) : null, other: past ? round(e.other) : null, cum: past ? round(run) : null, plan: round(planAt(month, d)), working: F.workingDays(d, d, cal) === 1 });
  }
  const mDone = run;
  const mRow = months.find((x) => x.month === month);
  const planToDate = planAt(month, cutoff);
  const plannedBefore = sum(months.filter((x) => x.month < current).map((x) => x.plan));
  const anyPlan = planMonths.some((x) => x <= current);
  return {
    key: item.key, name: item.name, unit: item.unit, builtIn: Boolean(item.field), total: round(item.total), source: item.source, warning: item.warning || null,
    opening: round(work.opening),
    tillDate: {
      achieved: round(achieved), pct: item.total ? round((achieved / item.total) * 100, 1) : null,
      planned: anyPlan ? round(plannedBefore + (planAt(current, asOf) || 0)) : null, balance: item.total != null ? round(Math.max(0, item.total - achieved)) : null,
    },
    month: {
      month, whole: month < current, plan: round(plan), planToDate: round(planToDate), achieved: round(mDone), day: mRow?.day ?? 0, night: mRow?.night ?? 0, other: mRow?.other ?? 0,
      pct: plan ? round((mDone / plan) * 100, 1) : null, pctToDate: planToDate ? round((mDone / planToDate) * 100, 1) : null,
      balance: plan != null ? round(Math.max(0, plan - mDone)) : null, wdMonth, wdDone, wdLeft,
      perDayDone: wdDone ? round(mDone / wdDone) : null, perDayNeeded: plan != null && wdLeft ? round(Math.max(0, plan - mDone) / wdLeft) : null,
      days,
    },
    months,
  };
}

/* ---------------- the view ---------------- */

/** Activity names of a building (every floor), for linking a work quantity to them. */
function activityOptions(acts) {
  const by = new Map();
  for (const a of acts) {
    const k = F.normName(a.activity);
    const e = by.get(k) || { name: a.activity, floors: 0, measure: a.measure, unit: a.unit || null, quantity: 0 };
    e.floors += 1;
    if (a.measure === 'quantity') e.quantity += Number(a.quantity) || 0;
    by.set(k, e);
  }
  return [...by.values()].map((e) => ({ ...e, quantity: e.quantity ? round(e.quantity) : null })).sort((x, z) => x.name.localeCompare(z.name));
}

/** The items of a building and where each one's work comes from. */
function itemsOf(b, doc) {
  const acts = b.activities || [];
  const isPile = (a) => a.measure === 'quantity' && /\bpil(e|es|ing)\b/i.test(a.activity || '') && !/pile ?caps?\b/i.test(a.activity || '') && !F.isConcreteActivity(a);
  const out = BUILT_IN.map((x) => {
    const from = x.key === 'piles' ? (b.pilesFrom === 'activities' ? { acts: acts.filter(isPile), text: 'Piling activity updates (all floors)' } : { metric: 'piles', text: 'Daily site report' })
      : x.key === 'concrete' ? (b.concreteFrom === 'activities' ? { acts: b.concreteActs || [], text: 'Concrete activity updates (all floors)' } : { metric: 'concrete', text: 'Daily site report' })
        : { metric: 'slab', text: 'Daily site report (slabs cast)' };
    return { ...x, total: F.totalScope(b, x.key), source: from.text, from };
  });
  for (const s of doc?.scopeItems || []) {
    const item = { key: s.key, name: s.name, unit: s.unit || '', total: s.total ?? null, activity: s.activity || null, element: s.element || null };
    if (s.activity) {
      const matched = acts.filter((a) => F.normName(a.activity) === F.normName(s.activity));
      item.source = `Activity "${s.activity}" (${matched.length} floor${matched.length === 1 ? '' : 's'})`;
      item.from = { acts: matched, pct: true };
      if (!matched.length) item.warning = `No activity called "${s.activity}" in ${b.name} yet.`;
      else if (matched.some((a) => a.measure !== 'quantity' && !(Number(a.quantity) > 0)) && !s.total) item.warning = 'Updated in %: enter the total quantity so the % can be turned into the unit.';
    } else if (s.element) {
      const concrete = b.concreteFrom === 'activities';
      item.source = `${cap(s.element)} concrete from the ${concrete ? 'concrete activity updates' : 'daily site report'}`;
      item.from = concrete ? { acts: (b.concreteActs || []).filter((a) => F.concreteElementOf(a.activity) === s.element) } : { element: s.element };
    } else {
      item.source = 'Not linked to an activity';
      item.from = { none: true };
      item.warning = 'Link it to an activity of the building so the chats count its work.';
    }
    out.push(item);
  }
  return out;
}

/**
 * Monthly plan against the work done, for one building, as of a date (default today). month: the month shown day by
 * day (default this month); the months run until the building's handover.
 */
async function view(user, { building, to, month: viewMonth } = {}) {
  const list = await Dash.visibleBuildings(user, {});
  if (!list.length) return null;
  const pick = building ? list.find((x) => String(x._id) === String(building)) : list.find((x) => !x.auto) || list[0];
  if (!pick) return null;
  const b = Dash.masterOf(pick);
  const today = P.dayKey();
  const asOf = to && /^\d{4}-\d{2}-\d{2}$/.test(to) ? to : today;
  const doc = b.auto ? null : await M.Building.findById(b._id).lean();
  const cal = F.calendar(b);
  const items = itemsOf(b, doc);
  const current = F.monthOf(asOf);
  const view = MONTH.test(viewMonth || '') && viewMonth < current ? viewMonth : current;
  const handoverDate = b.plannedFinish || F.programOf(b).slice(-1)[0]?.finish || b.activityWindow?.finish || null;
  const handover = handoverDate ? F.monthOf(handoverDate) : null;

  // what the chats said: updates of the activities concerned, the engineers' shifts, the end-of-shift questions
  const actIds = [...new Set(items.flatMap((i) => (i.from.acts || []).map((a) => String(a._id))))];
  const ups = actIds.length ? await M.ProgressUpdate.find({ activity: { $in: actIds } }).sort({ reportedAt: 1 }).lean() : [];
  const updBy = new Map();
  for (const u of ups) { const k = String(u.activity); if (!updBy.has(k)) updBy.set(k, []); updBy.get(k).push(u); }
  const raw = b.auto ? [] : await M.DailyRecord.find({ building: b._id, date: { $lte: asOf } }).select('date engineer source piles_today piles_cumulative concrete slab').lean();
  const engIds = [...new Set([...ups.map((u) => u.engineer), ...raw.map((r) => r.engineer)].filter(Boolean).map(String))];
  const users = new Map((engIds.length ? await M.User.find({ _id: { $in: engIds } }).select('shift').lean() : []).map((u) => [String(u._id), u]));
  const convIds = new Set(ups.map((u) => u.conversation && String(u.conversation)).filter(Boolean));
  const checks = new Map();
  if (convIds.size) {
    for (const c of await M.ProductivityCheck.find({ project: b.project?._id || b.project }).select('date shift conversations').lean()) {
      for (const id of c.conversations || []) if (convIds.has(String(id))) checks.set(String(id), c);
    }
  }
  const ctx = { updBy, users, checks };
  const needRecs = items.some((i) => i.from.metric);
  const recs = needRecs ? (await Dash.recordsFor([b], asOf)).get(String(b._id)) || [] : [];

  const views = items.map((item) => {
    const f = item.from;
    const perPct = (a) => {
      const base = Number(a.quantity) > 0 ? Number(a.quantity) : item.total && f.acts.length ? item.total / f.acts.length : null;
      return base ? base / 100 : null;
    };
    const work = f.acts ? activityWork(f.acts, ctx, perPct)
      : f.metric ? recordWork(b, recs, raw, f.metric, ctx, asOf)
        : f.element ? elementWork(raw, f.element, ctx, asOf)
          : { days: new Map(), opening: 0, unconverted: 0 };
    return itemView(item, work, doc, cal, { asOf, view, handover });
  });
  // piles / concrete / slab are shown when the building has them (a total, a plan or work); the admin's own items always
  const shown = views.filter((v) => !v.builtIn || v.total != null || v.months.some((m) => m.plan != null || m.achieved));

  // is this month's plan in?
  const t = (doc?.monthlyTargets || []).find((x) => x.month === current);
  const entered = Boolean(t && items.some((i) => planOf(doc, current, i) != null));
  // the months that can be shown day by day: from the first plan or work to this month
  const firstMonth = shown.flatMap((v) => v.months.map((x) => x.month)).sort()[0] || current;
  const monthOptions = [];
  for (let m = firstMonth; m <= current; m = F.nextMonth(m)) monthOptions.push(m);
  const setBy = t?.setBy ? (await M.User.findById(t.setBy).select('name').lean())?.name || null : null;
  return {
    kind: 'monthly-plan', today, asOf, month: view, currentMonth: current, monthOptions, handover: handoverDate,
    building: { id: b._id, name: b.name, project: pick.project?.name || null, projectId: pick.project?._id || null, auto: Boolean(b.auto), engineer: pick.engineer?.name || null },
    buildings: list.map((x) => ({ id: x._id, name: x.name, project: x.project?.name, auto: Boolean(x.auto) })),
    plan: { month: current, entered, setBy, setAt: t?.setAt || null, note: t?.note || null },
    items: shown,
    allItems: views.map((v) => ({ key: v.key, name: v.name, unit: v.unit, builtIn: v.builtIn, total: v.total, source: v.source })),
    activities: activityOptions(b.activities || []),
    elements: ELEMENTS,
  };
}

/**
 * Plans for one month, entered by the admin: values { piles, concrete, slab, <item key> } (null / '' clears one).
 * The other months and the invoice target are kept.
 */
async function savePlan(buildingId, month, { values = {}, note } = {}, user) {
  const err = (m) => Object.assign(new Error(m), { status: 400 });
  if (!MONTH.test(month || '')) throw err('Month must be YYYY-MM');
  const doc = await M.Building.findById(buildingId).lean();
  if (!doc) throw Object.assign(new Error('Building not found'), { status: 404 });
  const keys = new Set([...BUILT_IN_KEYS, ...(doc.scopeItems || []).map((s) => s.key)]);
  const targets = (doc.monthlyTargets || []).map((t) => ({ ...t, items: (t.items || []).map((x) => ({ key: x.key, qty: x.qty })) }));
  let row = targets.find((t) => t.month === month);
  if (!row) { row = { month, items: [] }; targets.push(row); }
  for (const [key, v] of Object.entries(values || {})) {
    if (!keys.has(key)) throw err(`Unknown work "${key}"`);
    const empty = v === null || v === undefined || v === '';
    const n = Number(v);
    if (!empty && (!Number.isFinite(n) || n < 0)) throw err(`The plan for ${BUILT_IN.find((x) => x.key === key)?.name || (doc.scopeItems || []).find((s) => s.key === key)?.name || key} must be a number ≥ 0`);
    const builtIn = BUILT_IN.find((x) => x.key === key);
    if (builtIn) { if (empty) delete row[builtIn.field]; else row[builtIn.field] = n; continue; }
    row.items = row.items.filter((x) => x.key !== key);
    if (!empty) row.items.push({ key, qty: n });
  }
  if (note !== undefined) row.note = String(note || '').slice(0, 500) || undefined;
  row.setBy = user?._id;
  row.setAt = new Date();
  const kept = targets.filter((t) => t.month !== month || BUILT_IN.some((x) => t[x.field] != null) || t.invoiceInr != null || t.items.length || t.note)
    .map(({ _id, ...t }) => t)
    .sort((a, z) => (a.month < z.month ? -1 : 1));
  await M.Building.findByIdAndUpdate(buildingId, { $set: { monthlyTargets: kept } });
  return kept.find((t) => t.month === month) || null;
}

/** A new work quantity added from the plan form (kept in the building's master data with the others). */
async function addItem(buildingId, body = {}) {
  const err = (m, status = 400) => Object.assign(new Error(m), { status });
  const doc = await M.Building.findById(buildingId).lean();
  if (!doc) throw err('Building not found', 404);
  const name = String(body.name || '').trim();
  if (!name) throw err('Enter the name of the work');
  const builtIn = BUILT_IN.find((x) => F.normName(x.name) === F.normName(name));
  if (builtIn) throw err(`${builtIn.name} is already in the plan`);
  if ((doc.scopeItems || []).some((x) => F.normName(x.name) === F.normName(name))) throw err(`${name} is already in the plan`);
  const r = cleanScopeItems([...(doc.scopeItems || []), { name, unit: body.unit, total: body.total, activity: body.activity, element: body.element }]);
  if (r.error) throw err(r.error);
  await M.Building.findByIdAndUpdate(buildingId, { $set: { scopeItems: r.items } });
  return r.items[r.items.length - 1];
}

/** Work quantities entered on the Buildings page: [{ key, name, unit, total, activity | element }]. */
function cleanScopeItems(list) {
  if (!Array.isArray(list)) return { error: 'Work quantities must be a list' };
  const out = [];
  const seen = new Set(BUILT_IN_KEYS);
  const names = new Set();
  for (const s of list) {
    const name = String(s?.name || '').trim();
    if (!name) continue;
    const unit = String(s.unit || '').trim().slice(0, 20);
    const total = s.total === '' || s.total == null ? undefined : Number(s.total);
    if (total !== undefined && (!Number.isFinite(total) || total < 0)) return { error: `${name}: the total must be a number ≥ 0` };
    const activity = String(s.activity || '').trim() || undefined;
    const element = ELEMENTS.includes(s.element) ? s.element : undefined;
    if (names.has(F.normName(name))) return { error: `${name} is entered twice` };
    names.add(F.normName(name));
    // the key links the monthly plans to the item: kept when the item is renamed
    let key = /^[a-z0-9_]{1,40}$/.test(s.key || '') && !seen.has(s.key) ? s.key : F.normName(name).replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 36) || 'work';
    if (seen.has(key)) { let n = 2; while (seen.has(`${key}_${n}`)) n += 1; key = `${key}_${n}`; }
    seen.add(key);
    out.push({ key, name: name.slice(0, 80), unit, total, activity: activity ? activity.slice(0, 120) : undefined, element: activity ? undefined : element });
  }
  return { items: out };
}

/** Buildings whose plan for this month is not entered yet (for the admin's reminder). */
async function missingPlans(month = F.monthOf(P.dayKey())) {
  const list = await M.Building.find({ active: { $ne: false } }).select('name monthlyTargets scopeItems totals').lean();
  return list.filter((b) => {
    const t = (b.monthlyTargets || []).find((x) => x.month === month);
    return !t || !(BUILT_IN.some((x) => t[x.field] != null) || (t.items || []).length);
  }).map((b) => ({ id: b._id, name: b.name }));
}

module.exports = { view, savePlan, addItem, cleanScopeItems, missingPlans, activityOptions, whenOf, activityWork, BUILT_IN, ELEMENTS };
