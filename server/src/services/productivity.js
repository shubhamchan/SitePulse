/**
 * Productivity of each shift: the AI asks every engineer what their crew got done, at the end of their shift.
 *
 * The engineer's shift (set when the engineer is added, User.shift):
 *   - day shift: asked the same evening at settings.eveningAt (18:00) — or one hour after the labour report when that is
 *     later;
 *   - night shift: asked the next morning at settings.morningAt (09:00) about the night that began the evening before.
 * Without a set shift the time of the labour report decides: before settings.nightFrom (20:00) = day shift, from then
 * (or before 05:00) = night shift.
 *
 * When it starts:
 *   - after the engineer's labour report (home page or the daily chat report): onLabour plans it;
 *   - an engineer with a set shift is asked every working day at the end of the shift even without a labour report
 *     (planShifts) — work goes on round the clock.
 * Engineers of the two shifts on the same building and work are each other's shift partners (User.shiftPartners):
 * each is asked about the shared activities, and only their own shift's work counts for them. Activities the engineer
 * already updated in the shift are not asked again; nothing left to ask = nothing is sent. An engineer busy in
 * another conversation is asked again 30 minutes later.
 *
 * rows(): per engineer and shift, the workers (by trade) and the work done in that working time, with the output per
 * worker; combined: per building and day, the day and night shifts added up (24 hours).
 */
const M = require('../models');
const P = require('./planning');
const R = require('./buildingRollup');
const F = require('../config/formulas');
const realtime = require('../realtime');
const log = require('../utils/log');

const { ProductivityCheck, DailyRecord, Project, WorkItem, ProgressUpdate, Conversation, User, Building } = M;

const TZ = () => process.env.APP_TIMEZONE || 'Asia/Kolkata';
const DEFAULTS = { enabled: true, eveningAt: '18:00', nightFrom: '20:00', morningAt: '09:00', channel: 'chat' };
const EARLY = '05:00'; // (shift not set) labour given before this belongs to the night that began the evening before
const NOON = '12:00'; // (night shift) labour given before noon belongs to the night that began the evening before
const NIGHT_ENDS = '14:00'; // a night shift's work is reported by this time the next day
const RETRY_MIN = 30; // the engineer was busy in another conversation: asked again this much later …
const MAX_TRIES = 6; // … for about three hours
const LATE_HOURS = 8; // the server was off: a follow-up this late is not sent any more
const HOUR = 3600e3;

const settingsOf = (project) => {
  const s = project?.settings?.productivityAsk || {};
  const out = { ...DEFAULTS };
  for (const k of Object.keys(DEFAULTS)) if (s[k] !== undefined && s[k] !== null && s[k] !== '') out[k] = s[k];
  return out;
};

/** "18:05" in the site's time zone. */
function hhmm(d) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: TZ(), hourCycle: 'h23', hour: '2-digit', minute: '2-digit' }).formatToParts(new Date(d)).map((x) => [x.type, x.value]));
  return `${p.hour}:${p.minute}`;
}

/** The moment a site day ("2026-12-09") reaches a site time ("18:00"). */
function atLocal(key, hm) {
  const [y, mo, d] = key.split('-').map(Number);
  const [h, mi] = hm.split(':').map(Number);
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: TZ(), hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
    .formatToParts(new Date(guess)).map((x) => [x.type, x.value]));
  const shown = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute);
  return new Date(guess - (shown - guess));
}

/** "6:00 pm" */
const time12 = (d) => new Date(d).toLocaleTimeString('en-IN', { timeZone: TZ(), hour: 'numeric', minute: '2-digit', hour12: true }).replace(/\s?([ap])\.?m\.?/i, (m, x) => ` ${x.toLowerCase()}m`);

/**
 * The shift of a labour report given at `at` (shift: the engineer's set shift, if any): which day the shift began,
 * and when its follow-up goes out.
 */
function planAsk(at, settings = DEFAULTS, shift) {
  const s = { ...DEFAULTS, ...settings };
  const day = P.dayKey(at);
  const t = hhmm(at);
  const hourLater = new Date(new Date(at).getTime() + HOUR);
  const later = (d) => (d > hourLater ? d : hourLater);
  const night = shift ? shift === 'night' : t < EARLY || t >= s.nightFrom;
  if (!night) return { shift: 'day', date: day, askAt: later(atLocal(day, s.eveningAt)) };
  if (t < (shift === 'night' ? NOON : EARLY)) return { shift: 'night', date: P.addDaysKey(day, -1), askAt: later(atLocal(day, s.morningAt)) };
  return { shift: 'night', date: day, askAt: atLocal(P.addDaysKey(day, 1), s.morningAt) };
}

/** When the work of a shift starts and stops counting. */
function windowOf(row) {
  if (row.shift === 'night') {
    const noon = atLocal(row.date, NOON);
    const midnight = atLocal(P.addDaysKey(row.date, 1), '00:00');
    const given = row.labourAt ? new Date(row.labourAt) : null;
    return { from: given && given > noon && given < midnight ? given : noon, to: atLocal(P.addDaysKey(row.date, 1), NIGHT_ENDS) };
  }
  return { from: atLocal(row.date, '00:00'), to: atLocal(P.addDaysKey(row.date, 1), '00:00') };
}

const workersOf = (labour) => (labour && typeof labour === 'object' ? Object.values(labour).reduce((s, n) => s + (Number(n) || 0), 0) : 0);

/** The engineer's open work, their own and their shift partners' (the same building and work on the other shift). */
async function openWorkOf(eng, { names = [], projectIds = null, now }) {
  const who = [eng._id, ...(eng.shiftPartners || [])];
  const today = P.dayKey(now);
  const acts = (await WorkItem.find({ ...(projectIds ? { project: { $in: projectIds } } : {}), responsibleEngineer: { $in: who }, status: { $nin: ['completed', 'on_hold'] } }).lean())
    .filter((a) => !names.length || names.some((n) => R.sameBuilding(a.building, n)))
    .filter((a) => !a.plannedStart || P.dayKey(a.plannedStart) <= today || a.status === 'in_progress');
  const promises = await require('./context').promisesFor(acts);
  const QE = require('./questionEngine');
  return acts.filter((a) => !QE.restingUntilDate(a, { promises, now }));
}

/**
 * The engineer gave labour for a day (home page or chat): note it with its shift, and plan the follow-up when this is
 * the shift's first labour. Returns { shift, askAt, status } for the engineer's screen.
 */
async function onLabour({ engineer, date, at = new Date() }) {
  const recs = await DailyRecord.find({ engineer, date, labourByOffice: { $ne: true } }).select('labour labourAt building buildingName project').lean();
  const given = recs.filter((r) => r.labour && typeof r.labour === 'object');
  if (!given.length) return null;
  const buildings = given.map((r) => ({ building: r.building, name: r.buildingName, workers: workersOf(r.labour) }));
  const total = buildings.reduce((s, b) => s + b.workers, 0);
  const project = await Project.findById(given[0].project).select('settings').lean();
  const s = settingsOf(project);
  const eng = await User.findById(engineer).select('name shift').lean();
  const brief = (c) => ({ shift: c.shift, askAt: c.askAt, status: c.status });
  const changed = (c) => realtime.toAdmins('productivity:update', { engineer: String(engineer), date: c.date });

  // labour given again for the same record, or the shift's follow-up already planned (shift round): the same check
  let existing = await ProductivityCheck.findOne({ engineer, labourDate: date });
  const plan = planAsk(existing?.labourAt || at, s, eng?.shift);
  if (!existing) existing = await ProductivityCheck.findOne({ engineer, date: plan.date });
  if (existing) {
    Object.assign(existing, { labourDate: date, buildings, labourTotal: total });
    if (!existing.labourAt) existing.labourAt = at;
    if (existing.status === 'no_workers' && total > 0) Object.assign(existing, { status: s.enabled ? 'waiting' : 'off', shift: plan.shift, askAt: plan.askAt, labourAt: at });
    else if (existing.status === 'waiting' && total === 0) existing.status = 'no_workers';
    await existing.save();
    changed(existing);
    return brief(existing);
  }
  const doc = {
    engineer, engineerName: eng?.name, project: given[0].project, date: plan.date, labourDate: date, shift: plan.shift, labourAt: at, labourTotal: total, buildings,
    askAt: plan.askAt, status: !s.enabled ? 'off' : total === 0 ? 'no_workers' : 'waiting', ...(!s.enabled ? { note: 'The productivity follow-up is switched off for this project.' } : {}),
  };
  try {
    const c = await ProductivityCheck.create(doc);
    changed(c);
    return brief(c);
  } catch (e) {
    if (e.code !== 11000) throw e;
    return onLabour({ engineer, date, at }); // given twice at the same moment: the other call created it
  }
}

/** The line said after the greeting. */
function leadOf(check) {
  const night = check.shift === 'night';
  if (!check.labourTotal) {
    return night
      ? "Last night's shift is over. Let's note what your crew got done in the night, one by one."
      : "Your day shift is ending. Let's note what your crew got done today, one by one.";
  }
  const n = check.labourTotal;
  const where = [...new Set((check.buildings || []).filter((b) => b.workers > 0).map((b) => b.name).filter(Boolean))].join(' and ') || 'site';
  const crew = `${n} worker${n === 1 ? '' : 's'} on ${where}`;
  const given = check.labourAt ? ` (labour given at ${time12(check.labourAt)})` : '';
  return night
    ? `Last night you had ${crew}${given}. Let's note what they got done — the night's productivity, one by one.`
    : `Today you had ${crew}${given}. Let's note what they got done — today's productivity, one by one.`;
}

/** Ask one follow-up that is due. */
async function ask(check, now) {
  const set = (patch) => Object.assign(check, patch).save();
  if (now - new Date(check.askAt) > LATE_HOURS * HOUR) return set({ status: 'missed', note: 'The server was off at the follow-up time.' });
  const eng = await User.findOne({ _id: check.engineer, role: 'engineer', deletedAt: null }).lean();
  if (!eng || eng.active === false) return set({ status: 'missed', note: 'The engineer is not active.' });

  const buildings = await Building.find({ _id: { $in: (check.buildings || []).map((b) => b.building).filter(Boolean) } }).lean();
  const projectIds = [...new Set([...buildings.map((b) => String(b.project)), ...(buildings.length || !check.project ? [] : [String(check.project)])])];
  const projects = await Project.find({ _id: { $in: projectIds } }).lean();
  const s = settingsOf(projects.find((p) => String(p._id) === String(check.project)) || projects[0]);
  if (!s.enabled) return set({ status: 'off', note: 'The productivity follow-up is switched off for this project.' });

  // the engineer's open work (and their shift partner's) in the buildings of the shift
  const open = await openWorkOf(eng, { names: buildings.map((b) => b.projectBuilding || b.name), projectIds, now });
  if (!open.length) return set({ status: 'nothing_to_ask', note: 'No open activity of this engineer in these buildings.' });
  const win = windowOf(check);
  // only this engineer's own updates count: the other shift's report does not answer for this crew
  const updated = new Set((await ProgressUpdate.find({ activity: { $in: open.map((a) => a._id) }, engineer: eng._id, reportedAt: { $gte: win.from, $lt: win.to } }).select('activity').lean()).map((u) => String(u.activity)));
  const toAsk = open.filter((a) => !updated.has(String(a._id)));
  if (!toAsk.length) return set({ status: 'already_reported', note: 'The engineer had already updated all their work for this shift.' });

  const calls = require('./callService');
  const started = [];
  let busy = null;
  for (const pid of [...new Set(toAsk.map((a) => String(a.project)))]) {
    const ids = toAsk.filter((a) => String(a.project) === pid).map((a) => a._id);
    const start = (channel) => calls.startCall({ project: pid, engineer: String(eng._id), channel, scope: 'engineer', activities: ids, trigger: 'schedule', startedBy: 'Productivity follow-up', lead: leadOf(check), purpose: 'productivity' });
    try {
      started.push((await start(s.channel)).conv._id);
    } catch (e) {
      if (e.status === 409) { busy = e; continue; }
      if (e.status === 400 && s.channel !== 'chat') { started.push((await start('chat')).conv._id); continue; } // WhatsApp / phone not reachable: the site app
      throw e;
    }
  }
  if (started.length) {
    await set({ status: 'asked', askedAt: now, conversations: [...(check.conversations || []), ...started], note: busy ? 'Another conversation was going on for one project.' : undefined });
  } else if (busy && (check.tries || 0) + 1 < MAX_TRIES) {
    const again = new Date(now.getTime() + RETRY_MIN * 60e3);
    await set({ status: 'waiting', askAt: again, tries: (check.tries || 0) + 1, note: `Another conversation was going on; asked again at ${time12(again)}.` });
  } else {
    await set({ status: 'missed', note: 'Another conversation was going on the whole time.' });
  }
  return check;
}

/**
 * Engineers with a set shift are asked at the end of every working shift, labour report or not: the day engineer in
 * the evening, the night engineer the next morning.
 */
async function planShifts(now = new Date()) {
  const engs = await User.find({ role: 'engineer', deletedAt: null, active: { $ne: false }, shift: { $in: ['day', 'night'] } }).select('name shift shiftPartners').lean();
  const today = P.dayKey(now);
  const made = [];
  for (const eng of engs) {
    const date = eng.shift === 'night' ? P.addDaysKey(today, -1) : today;
    if (await ProductivityCheck.exists({ engineer: eng._id, date })) continue;
    const one = await WorkItem.findOne({ responsibleEngineer: { $in: [eng._id, ...(eng.shiftPartners || [])] }, status: { $nin: ['completed', 'on_hold'] } }).select('project').lean();
    if (!one) continue;
    const project = await Project.findById(one.project).select('settings').lean();
    const s = settingsOf(project);
    if (!s.enabled) continue;
    const askAt = atLocal(today, eng.shift === 'night' ? s.morningAt : s.eveningAt);
    if (now < askAt || now - askAt > LATE_HOURS * HOUR) continue;
    const wd = project?.settings?.workingDays?.length ? project.settings.workingDays : P.DEFAULT_WORKING_DAYS;
    if (!P.isWorkingDay(date, wd)) continue;
    const open = await openWorkOf(eng, { now });
    if (!open.length) continue;
    const projectIds = [...new Set(open.map((a) => String(a.project)))];
    const bdocs = (await Building.find({ project: { $in: projectIds } }).lean()).filter((b) => open.some((a) => R.sameBuilding(a.building, b.projectBuilding || b.name)));
    try {
      made.push(await ProductivityCheck.create({
        engineer: eng._id, engineerName: eng.name, project: projectIds[0], date, shift: eng.shift, labourTotal: null,
        buildings: bdocs.map((b) => ({ building: b._id, name: b.name, workers: 0 })), askAt, status: 'waiting', note: 'End of shift: no labour report for this shift.',
      }));
    } catch (e) {
      if (e.code !== 11000) throw e;
    }
  }
  return made;
}

/**
 * Labour given while the follow-up was not planned (the server was off, or before this feature): plan it now, for
 * yesterday and today, when it can still go out in time. Run once when the server starts.
 */
async function catchUp(now = new Date()) {
  const today = P.dayKey(now);
  const days = [P.addDaysKey(today, -1), today];
  const recs = await DailyRecord.find({ date: { $in: days }, engineer: { $ne: null }, labourByOffice: { $ne: true } }).select('engineer date labour labourAt project').lean();
  const firsts = new Map();
  for (const r of recs) {
    if (!r.labour || typeof r.labour !== 'object' || !r.labourAt) continue;
    const k = `${r.engineer}|${r.date}`;
    if (!firsts.has(k) || new Date(r.labourAt) < new Date(firsts.get(k).labourAt)) firsts.set(k, r);
  }
  const planned = [];
  for (const r of firsts.values()) {
    if (await ProductivityCheck.exists({ engineer: r.engineer, labourDate: r.date })) continue;
    const [project, user] = await Promise.all([Project.findById(r.project).select('settings').lean(), User.findById(r.engineer).select('shift').lean()]);
    const plan = planAsk(r.labourAt, settingsOf(project), user?.shift);
    if (await ProductivityCheck.exists({ engineer: r.engineer, date: plan.date })) continue;
    if (now - plan.askAt > LATE_HOURS * HOUR) continue; // too late to ask about that shift
    const c = await onLabour({ engineer: r.engineer, date: r.date, at: new Date(r.labourAt) });
    if (c) planned.push({ engineer: String(r.engineer), date: plan.date, ...c });
  }
  if (planned.length) log.info('productivity.catch_up', { planned: planned.length });
  return planned;
}

/** Send the follow-ups that are due (called by the scheduler every 30 seconds). */
async function tick(now = new Date()) {
  await planShifts(now);
  const due = await ProductivityCheck.find({ status: 'waiting', askAt: { $lte: now } }).sort({ askAt: 1 }).limit(50).lean();
  const done = [];
  for (const d of due) {
    const check = await ProductivityCheck.findOneAndUpdate({ _id: d._id, status: 'waiting' }, { $set: { status: 'asking' } }, { new: true });
    if (!check) continue; // another server took it
    try {
      await ask(check, now);
    } catch (e) {
      log.error('productivity.ask_failed', { check: String(check._id), error: e.message });
      Object.assign(check, { status: 'failed', note: e.message });
      await check.save();
    }
    log.info('productivity.follow_up', { engineer: check.engineerName, date: check.date, shift: check.shift, status: check.status });
    realtime.toAdmins('productivity:update', { engineer: String(check.engineer), date: check.date, status: check.status });
    done.push(check);
  }
  return done;
}

/* ---------------- labour against productivity ---------------- */

const round1 = (n) => Math.round(n * 10) / 10;
const round2 = (n) => Math.round(n * 100) / 100;
const buildingKey = (name) => F.normName(R.baseBuilding(name || ''));

/** Day and night shifts of each building and day added up: the 24-hour productivity. */
function combine(rows) {
  const slots = new Map();
  const slot = (date, name) => {
    const k = `${date}|${buildingKey(name)}`;
    if (!slots.has(k)) {
      const side = () => ({ workers: 0, labour: false, engineers: new Set() });
      slots.set(k, { date, building: R.baseBuilding(name || '') || '—', day: side(), night: side(), work: new Map() });
    }
    return slots.get(k);
  };
  for (const r of rows) {
    const sh = r.shift === 'night' ? 'night' : 'day';
    for (const b of r.buildings) {
      if (!b.name) continue;
      const c = slot(r.date, b.name);
      c[sh].workers += b.workers || 0;
      c[sh].labour = true;
      c[sh].engineers.add(r.engineer);
    }
    for (const w of r.work) {
      const c = slot(r.date, w.building || r.buildings[0]?.name);
      c[sh].engineers.add(r.engineer);
      const k = `${w.activity}|${w.floor || ''}`;
      const x = c.work.get(k) || { activity: w.activity, floor: w.floor || null, measure: w.measure, unit: w.unit, day: 0, night: 0, dayPct: 0, nightPct: 0 };
      if (w.measure === 'quantity') x[sh] += w.qty || 0;
      x[`${sh}Pct`] += w.pct || 0;
      c.work.set(k, x);
    }
  }
  return [...slots.values()].map((c) => {
    const side = (x) => ({ workers: x.labour ? x.workers : null, engineers: [...x.engineers].sort() });
    const day = side(c.day);
    const night = side(c.night);
    const workers = day.workers === null && night.workers === null ? null : (day.workers || 0) + (night.workers || 0);
    const work = [...c.work.values()].map((w) => ({
      ...w, day: round1(w.day), night: round1(w.night), total: round1(w.day + w.night),
      dayPct: round1(w.dayPct), nightPct: round1(w.nightPct), totalPct: round1(w.dayPct + w.nightPct),
    })).sort((a, b) => (b.total || b.totalPct) - (a.total || a.totalPct));
    const units = new Map();
    for (const w of work) {
      if (w.measure !== 'quantity' || !w.unit || !(w.total > 0)) continue;
      const u = units.get(w.unit) || { unit: w.unit, day: 0, night: 0 };
      u.day += w.day;
      u.night += w.night;
      units.set(w.unit, u);
    }
    const output = [...units.values()].map((u) => ({
      unit: u.unit, day: round1(u.day), night: round1(u.night), total: round1(u.day + u.night),
      perWorker: workers > 0 ? round2((u.day + u.night) / workers) : null,
      dayPerWorker: day.workers > 0 ? round2(u.day / day.workers) : null,
      nightPerWorker: night.workers > 0 ? round2(u.night / night.workers) : null,
    }));
    return { date: c.date, building: c.building, day, night, workers, work, output, bothShifts: (day.engineers.length > 0) && (night.engineers.length > 0) };
  }).filter((c) => c.workers !== null || c.work.length)
    .sort((a, b) => (a.date === b.date ? a.building.localeCompare(b.building) : a.date < b.date ? 1 : -1));
}

/**
 * Per engineer and shift: the workers they had and the work done in that working time; per building and day, both
 * shifts together. { from, to, rows, engineers, combined }
 */
async function rows({ from, to, project, engineer } = {}) {
  // a night's labour given after midnight is on the next day's record: read one day more
  const q = { date: { $gte: from, $lte: P.addDaysKey(to, 1) }, engineer: engineer || { $ne: null } };
  if (project) q.project = project;
  const [recs, checks] = await Promise.all([
    DailyRecord.find(q).select('engineer engineerName building buildingName project date labour labourAt labourByOffice').lean(),
    ProductivityCheck.find({ date: { $gte: from, $lte: to }, ...(engineer ? { engineer } : {}), ...(project ? { project } : {}) }).lean(),
  ]);
  const projects = await Project.find(project ? { _id: project } : {}).select('settings').lean();
  const settingsBy = Object.fromEntries(projects.map((p) => [String(p._id), settingsOf(p)]));
  const userIds = [...new Set([...recs.map((r) => String(r.engineer)), ...checks.map((c) => String(c.engineer))])];
  const users = Object.fromEntries((await User.find({ _id: { $in: userIds } }).select('name shift').lean()).map((u) => [String(u._id), u]));
  const byLabour = new Map();
  for (const c of checks) byLabour.set(`${c.engineer}|${c.labourDate || c.date}`, c);

  // the labour, per engineer and shift (all their buildings together)
  const byKey = new Map();
  const rowFor = (eid, date, name) => {
    const k = `${eid}|${date}`;
    if (!byKey.has(k)) byKey.set(k, { key: k, engineerId: eid, engineer: name || null, date, workers: null, trades: {}, buildings: [], labourAt: null, byOffice: false, shift: null, work: new Map(), check: null });
    return byKey.get(k);
  };
  for (const r of recs) {
    if (!r.labour || typeof r.labour !== 'object') continue;
    const eid = String(r.engineer);
    const c = byLabour.get(`${eid}|${r.date}`);
    const plan = !c && r.labourAt && !r.labourByOffice ? planAsk(r.labourAt, settingsBy[String(r.project)], users[eid]?.shift) : null;
    const date = c ? c.date : plan ? plan.date : r.date;
    if (date < from || date > to) continue;
    const row = rowFor(eid, date, r.engineerName);
    const n = workersOf(r.labour);
    row.workers = (row.workers || 0) + n;
    for (const [t, v] of Object.entries(r.labour)) row.trades[t] = (row.trades[t] || 0) + (Number(v) || 0);
    row.buildings.push({ id: String(r.building), name: r.buildingName, workers: n });
    if (r.labourByOffice) row.byOffice = true;
    else if (r.labourAt && (!row.labourAt || new Date(r.labourAt) < new Date(row.labourAt))) row.labourAt = r.labourAt;
    if (plan && !row.shift) row.shift = plan.shift;
  }
  for (const c of checks) {
    const row = rowFor(String(c.engineer), c.date, c.engineerName);
    row.check = c;
  }
  for (const row of byKey.values()) {
    if (row.check) { row.shift = row.check.shift; row.labourAt = row.labourAt || row.check.labourAt; }
    row.shift = row.shift || users[row.engineerId]?.shift || 'day';
  }

  // the work done: the follow-up conversation's updates, else the updates given in the shift
  const ups = await ProgressUpdate.find({
    ...(engineer ? { engineer } : {}), ...(project ? { project } : {}),
    reportedAt: { $gte: atLocal(from, '00:00'), $lt: atLocal(P.addDaysKey(to, 2), '00:00') },
  }).sort({ reportedAt: 1 }).lean();
  const acts = Object.fromEntries((await WorkItem.find({ _id: { $in: [...new Set(ups.map((u) => String(u.activity)))] } }).select('activity building floor unit measure').lean()).map((a) => [String(a._id), a]));
  const byConv = new Map();
  for (const row of byKey.values()) for (const c of row.check?.conversations || []) byConv.set(String(c), row);
  const nights = [...byKey.values()].filter((r) => r.shift === 'night').map((r) => ({ row: r, win: windowOf(r) }));
  for (const u of ups) {
    if (!u.engineer) continue;
    const eid = String(u.engineer);
    const at = new Date(u.reportedAt);
    const fromShift = u.conversation && byConv.get(String(u.conversation));
    let row = fromShift || nights.find((n) => n.row.engineerId === eid && at >= n.win.from && at < n.win.to)?.row;
    if (!row) {
      if (!u.date || u.date < from || u.date > to) continue;
      row = rowFor(eid, u.date, null); // a day's update (or progress without a labour report)
      if (!row.shift) row.shift = users[eid]?.shift || 'day';
    }
    const a = acts[String(u.activity)] || {};
    const id = String(u.activity);
    const w = row.work.get(id) || { activity: u.activityName || a.activity, building: a.building || null, floor: a.floor || null, measure: u.measure || a.measure, unit: u.unit || a.unit || null, qty: 0, pct: 0, target: 0 };
    if (w.measure === 'quantity') {
      // a shift report without "today's" figure: the work since the last record is this shift's
      const qty = u.todayQuantity != null ? Number(u.todayQuantity) : fromShift && u.cumulativeQuantity != null && u.previousQuantity != null ? u.cumulativeQuantity - u.previousQuantity : 0;
      w.qty += Number(qty) || 0;
      if (Number(u.plannedTarget) > 0) w.target += Number(u.plannedTarget);
    }
    if (Number.isFinite(u.currentPercent) && Number.isFinite(u.previousPercent)) w.pct += u.currentPercent - u.previousPercent;
    row.work.set(id, w);
  }

  const names = Object.fromEntries((await User.find({ _id: { $in: [...byKey.values()].map((r) => r.engineerId) } }).select('name').lean()).map((u) => [String(u._id), u.name]));
  const convIds = [...byConv.keys()];
  const convStatus = Object.fromEntries((await Conversation.find({ _id: { $in: convIds } }).select('status').lean()).map((c) => [String(c._id), c.status]));

  const out = [...byKey.values()].map((r) => {
    const work = [...r.work.values()].map((w) => ({ ...w, qty: round1(w.qty), pct: round1(w.pct), target: w.target ? round1(w.target) : null }));
    const units = new Map();
    for (const w of work) if (w.measure === 'quantity' && w.qty > 0 && w.unit) units.set(w.unit, (units.get(w.unit) || 0) + w.qty);
    const output = [...units].map(([unit, qty]) => ({ unit, qty: round1(qty), perWorker: r.workers > 0 ? round2(qty / r.workers) : null }));
    const c = r.check;
    const conversations = (c?.conversations || []).map((id) => ({ id: String(id), status: convStatus[String(id)] || null }));
    const followUp = c ? {
      status: c.status === 'asked' && conversations.some((x) => x.status === 'completed') ? 'answered' : c.status,
      askAt: c.askAt, askedAt: c.askedAt || null, note: c.note || null, conversations,
    } : null;
    return {
      date: r.date, engineerId: r.engineerId, engineer: names[r.engineerId] || r.engineer || '—', shift: r.shift,
      labourAt: r.labourAt, byOffice: r.byOffice, workers: r.workers, trades: r.trades, buildings: r.buildings,
      work: work.sort((a, b) => (b.qty || b.pct) - (a.qty || a.pct)), output, followUp,
    };
  }).filter((r) => r.workers !== null || r.work.length || r.followUp)
    .sort((a, b) => (a.date === b.date ? (a.shift === b.shift ? a.engineer.localeCompare(b.engineer) : a.shift === 'day' ? -1 : 1) : a.date < b.date ? 1 : -1));

  // per engineer over the period
  const sums = new Map();
  for (const r of out) {
    const s = sums.get(r.engineerId) || { engineerId: r.engineerId, engineer: r.engineer, shift: users[r.engineerId]?.shift || null, days: 0, manDays: 0, nights: 0, withWork: 0, units: new Map(), asked: 0, answered: 0, noLabour: 0 };
    if (r.workers > 0) { s.days += 1; s.manDays += r.workers; if (r.shift === 'night') s.nights += 1; }
    if (r.workers === null) s.noLabour += 1;
    if (r.workers > 0 && r.work.length) s.withWork += 1;
    if (r.workers > 0) for (const o of r.output) s.units.set(o.unit, (s.units.get(o.unit) || 0) + o.qty);
    if (r.followUp && ['asked', 'answered'].includes(r.followUp.status)) s.asked += 1;
    if (r.followUp?.status === 'answered') s.answered += 1;
    sums.set(r.engineerId, s);
  }
  const summary = [...sums.values()].map((s) => ({
    engineerId: s.engineerId, engineer: s.engineer, shift: s.shift, days: s.days, nights: s.nights, manDays: s.manDays,
    avgWorkers: s.days ? round1(s.manDays / s.days) : null, daysWithWork: s.withWork, daysWithoutLabour: s.noLabour,
    output: [...s.units].map(([unit, qty]) => ({ unit, qty: round1(qty), perManDay: s.manDays ? round2(qty / s.manDays) : null })).sort((a, b) => b.qty - a.qty),
    followUps: { asked: s.asked, answered: s.answered },
  })).sort((a, b) => b.manDays - a.manDays || a.engineer.localeCompare(b.engineer));

  return { from, to, rows: out, engineers: summary, combined: combine(out) };
}

module.exports = { DEFAULTS, settingsOf, planAsk, windowOf, onLabour, planShifts, catchUp, tick, ask, rows, combine, leadOf, atLocal, hhmm };
