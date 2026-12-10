/**
 * Site question engine.
 *
 * Pure logic: takes the backend context (work items, milestones, open items from
 * earlier calls) and the engineer's latest answer, and returns
 *   - the next single question,
 *   - records to store (every Q&A + extracted facts),
 *   - DB operations (update progress, create/close open items, revise milestones).
 *
 * Because tomorrow's agenda is built from what today's call stored
 * (open items, updated progress, revised dates), every call follows up on the last one.
 */
const X = require('./extractor');
const P = require('./planning');
const F = require('../config/formulas');
const R = require('./buildingRollup');

const TZ = process.env.APP_TIMEZONE || 'Asia/Kolkata';
const HORIZON_DAYS = 21;

const CHECKS = {
  material: { label: 'Material', q: 'Apart from what we discussed, is any other material running short for the coming week?' },
  manpower: { label: 'Manpower', q: 'Is there any manpower shortage in any trade at this location?' },
  machinery: { label: 'Machinery', q: 'Is any machinery or equipment broken down or unavailable?' },
  quality: { label: 'Quality', q: 'Is there any quality issue, rework or pending inspection at this location?' },
  safety: { label: 'Safety', q: 'Was any safety issue or near-miss observed at site today?' },
  combined: { label: 'Other issues', q: 'Apart from this, is there any other issue at site (material, manpower, equipment, quality or safety) that needs attention?' },
};

const fmt = (d) => (d ? new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: TZ }) : 'not set');
const byId = (list, id) => (list || []).find((x) => String(x._id) === String(id));
const clone = (o) => JSON.parse(JSON.stringify(o));
const iso = (d) => (d ? new Date(d).toISOString() : null);
const n = (v) => (v === null || v === undefined ? '—' : Number(v).toLocaleString('en-IN', { maximumFractionDigits: 1 }));
const isQty = (w) => P.isQuantity(w);
const unitOf = (w) => w.unit || 'units';
/** " (Hospital Building, First Floor)" for an activity that has a location, else "". */
const locOf = (w) => ([w.building, w.floor].filter(Boolean).length ? ` (${[w.building, w.floor].filter(Boolean).join(', ')})` : '');

/* ---------- structured hints (validated JSON from the LLM) take priority over the rule-based extractor ---------- */
const H = (out, key) => (out.hints && out.hints[key] !== undefined && out.hints[key] !== null ? out.hints[key] : undefined);
const getYesNo = (t, out) => (H(out, 'yesNo') !== undefined ? H(out, 'yesNo') : X.yesNo(t));
const getDate = (t, out, now) => {
  const h = H(out, 'date');
  if (h) return { date: new Date(h), relative: false };
  return X.extractDate(t, now);
};
const getCount = (t, out) => (H(out, 'count') !== undefined ? H(out, 'count') : X.extractNumber(t));
const getPercent = (t, out) => (H(out, 'percent') !== undefined ? H(out, 'percent') : X.extractPercent(t, { bareNumber: true }));
const getReasons = (t, out) => (H(out, 'reasonCategory') ? [H(out, 'reasonCategory')] : X.classifyReason(t));
function getQuantity(t, out) {
  const h = out.hints || {};
  if (h.quantity !== undefined && h.quantity !== null) {
    return { value: h.quantity, kind: h.quantityKind || null, daily: h.quantityKind === 'daily' ? h.quantity : h.dailyQuantity ?? null, cumulative: h.quantityKind === 'cumulative' ? h.quantity : h.cumulativeQuantity ?? null };
  }
  return X.extractQuantity(t);
}

/* ------------------------------------------------------------------ */
/* Agenda: what to ask, in priority order                              */
/* ------------------------------------------------------------------ */
/**
 * An activity the engineer gave a completion date for is not asked about every day: only on its check-in days
 * (P.checkInDue) and from the date on. An activity with a daily target is still asked every day — its daily
 * output is the point of the report.
 */
function restingUntilDate(w, c) {
  if (isQty(w) && Number(w.dailyTarget) > 0) return false;
  const pr = promiseOf(c, w).finish;
  if (!pr || !pr.date) return false;
  return !P.checkInDue({ date: pr.date, givenAt: pr.saidAt, lastAt: w.progressUpdatedAt, today: P.dayKey(new Date(c.now)) });
}
/**
 * An open issue is asked about on its check-in days and from its expected date on — not every day.
 * Without a date: every 3 days. Escalated to the office ("not resolved by its date"): not asked until the office
 * has replied (the reply and any new date are passed on to the engineer).
 */
function followUpToday(o, c) {
  if (o.awaitingOffice) return false;
  const today = P.dayKey(new Date(c.now));
  const last = o.lastAskedAt || (o.updates || []).map((u) => u.at).filter(Boolean).sort((a, b) => new Date(a) - new Date(b)).pop() || o.createdAt;
  if (!o.dueDate) return !o.lastAskedAt || (new Date(`${today}T00:00:00Z`) - new Date(`${P.dayKey(o.lastAskedAt)}T00:00:00Z`)) / 864e5 >= P.CHECK_IN.midEvery;
  return P.checkInDue({ date: o.dueDate, givenAt: o.officeReplyAt || last, lastAt: last, today });
}

function buildAgenda(c) {
  const now = new Date(c.now).getTime();
  const horizon = HORIZON_DAYS * 864e5;
  const t = (d) => (d ? new Date(d).getTime() : Infinity);
  const agenda = [];

  // Activities: progress vs record and target. An engineer round covers exactly the activities it was started for.
  // An engineer's activities go floor by floor (building, then basement → ground → upper floors → terrace).
  const open = (c.workItems || [])
    .filter((w) => w.status !== 'completed' && (c.scope === 'engineer' || w.status === 'in_progress' || t(w.plannedDate) - now < horizon));
  // activities with a date given earlier rest until their check-in day — unless the conversation was started for
  // just those activities (then they are what it is about)
  const awake = open.filter((w) => !restingUntilDate(w, c));
  const work = (awake.length ? awake : open)
    .sort((a, b) => (c.scope === 'engineer' ? floorOrder(a, b) : t(a.plannedDate) - t(b.plannedDate)))
    .map((w) => ({ type: 'workItem', ref: String(w._id) }));
  // Follow-ups from earlier days (not ones raised today), most overdue first, at most 3 per conversation,
  // so "has this been resolved?" is not asked again and again
  const todayKey = P.dayKey(new Date(c.now));
  const followUps = [...(c.openItems || [])]
    .filter((o) => P.dayKey(o.raisedOn || o.createdAt || c.now) < todayKey)
    .filter((o) => followUpToday(o, c))
    .sort((a, b) => t(a.dueDate) - t(b.dueDate))
    .slice(0, 3)
    .map((o) => ({ type: 'openItem', ref: String(o._id) }));
  // an engineer's report starts with the work going on; earlier items follow
  if (c.scope === 'engineer') agenda.push(...work, ...followUps);
  else agenda.push(...followUps, ...work);

  // 3. Upcoming / overdue milestones not already covered through an activity
  (c.milestones || [])
    .filter((m) => m.status !== 'completed' && t(m.revisedDate || m.plannedDate) - now < horizon)
    .sort((a, b) => t(a.revisedDate || a.plannedDate) - t(b.revisedDate || b.plannedDate))
    .forEach((m) => agenda.push({ type: 'milestone', ref: String(m._id) }));

  // 4. Standard checks, then next-day plan (quantity activities already ask for tomorrow's production)
  const checks = c.checksMode || (c.scope === 'engineer' ? 'combined' : 'detailed');
  if (checks === 'combined') agenda.push({ type: 'check', key: 'combined' });
  if (checks === 'detailed') ['material', 'manpower', 'machinery', 'quality', 'safety'].forEach((key) => agenda.push({ type: 'check', key }));
  const hasQty = agenda.some((i) => i.type === 'workItem' && isQty(byId(c.workItems, i.ref)));
  if (!hasQty) agenda.push({ type: 'plan' });
  return agenda;
}

/* ---------------- floor by floor ---------------- */
const floorOfW = (w) => w.floor || R.splitBuilding(w.building || '').floor || '';
const buildingOfW = (w) => R.baseBuilding(w.building || '') || '';
const placeOf = (w) => [buildingOfW(w), floorOfW(w)].filter(Boolean).join(', ');
const floorOrder = (a, b) => buildingOfW(a).localeCompare(buildingOfW(b), undefined, { numeric: true }) || R.levelOf(floorOfW(a)) - R.levelOf(floorOfW(b));
/** Open activities grouped by building + floor, in floor order. */
function byPlace(acts) {
  const groups = [];
  for (const w of [...acts].sort(floorOrder)) {
    const key = placeOf(w);
    let g = groups.find((x) => x.key === key);
    if (!g) { g = { key, building: buildingOfW(w), floor: floorOfW(w), acts: [] }; groups.push(g); }
    g.acts.push(w);
  }
  return groups;
}
const multiFloor = (c) => byPlace(openActivities(c)).length > 1;
/** "Ground floor complete" / "1st floor ka sab ho gaya": the floors whose work the engineer says is complete. */
function floorsCompleteIn(text, acts) {
  if (!X.isComplete(text)) return [];
  const floors = [...new Set(acts.map(floorOfW).filter(Boolean))];
  return [...new Set(R.floorsNamed(X.normalizeText(String(text || '')).toLowerCase(), floors).map((h) => h.floor))];
}
/** The answer names floors, none of them this activity's ("ground floor complete" while asked about the 1st floor). */
function namesOtherFloor(t, w, c) {
  const floors = [...new Set((c.workItems || []).map(floorOfW).filter(Boolean))];
  if (floors.length < 2) return false;
  const named = R.floorsNamed(X.normalizeText(String(t || '')).toLowerCase(), floors).map((h) => h.floor);
  return named.length > 0 && !named.includes(floorOfW(w));
}
/** Text that completes an activity: 100% or its full quantity. */
const completeText = (w) => (isQty(w) ? 'work complete' : '100%');

function locationLabel(c) {
  return c.building || c.floor ? `${c.floor} of ${c.building}` : 'site';
}

/** First question about a quantity activity, worded from the stored progress and dates. */
function qtyFirst(w, c) {
  const unit = unitOf(w);
  const prev = Number(w.completedQuantity) || 0;
  const today = P.dayKey(c.now);
  const lastKey = w.lastUpdateAt ? P.dayKey(w.lastUpdateAt) : null;
  const yesterday = P.addDaysKey(today, -1);
  const prevWorking = P.previousWorkingDay(today, c.workingDays);
  const name = `${w.activity}${locOf(w)}`;
  const of = `${n(prev)} of ${n(w.quantity)} ${unit}`;
  if (!prev && !lastKey) {
    return { phase: 'q_progress', ctx: { askCumulative: true }, text: `No progress has been recorded yet for ${name} (total scope ${n(w.quantity)} ${unit}). How many ${unit} have been completed so far?` };
  }
  if (lastKey === today) {
    return { phase: 'q_progress', ctx: { askCumulative: true, sameDay: true }, text: `Earlier today, the recorded progress for ${name} was ${of}. What is the latest total completed?` };
  }
  if (lastKey === yesterday || lastKey === prevWorking) {
    const when = lastKey === yesterday ? 'Yesterday' : `On ${fmt(w.lastUpdateAt)}`;
    if (c.initiator === 'engineer') return { phase: 'q_progress', ctx: { askCumulative: false }, text: `Now ${name}: ${when.toLowerCase() === 'yesterday' ? 'yesterday' : when.replace(/^On/, 'on')} it was at ${of}. How many ${unit} were completed today?` };
    return { phase: 'q_progress', ctx: { askCumulative: false }, text: `${when}, the completed progress for ${name} was ${of}. What is the current progress?` };
  }
  const since = lastKey ? `As per the last update on ${fmt(w.lastUpdateAt)}` : 'As per the project record';
  return { phase: 'q_progress', ctx: { askCumulative: true }, text: `${since}, ${name} had ${of} completed. How many ${unit} have been completed in total so far?` };
}

function firstQuestion(item, s, c) {
  const L = locationLabel(c);
  if (item.type === 'openItem') {
    const o = byId(c.openItems, item.ref);
    if (!o) return null;
    const when = o.dueDate ? `, expected by ${fmt(o.dueDate)}` : '';
    const who = o.responsible ? ` (responsible: ${o.responsible})` : '';
    return { phase: 'oi_check', text: `In the call on ${fmt(o.createdAt)}, this was recorded: "${o.description}"${when}${who}. Has this been resolved?` };
  }
  if (item.type === 'workItem') {
    const w = byId(c.workItems, item.ref);
    if (!w || w.status === 'completed') return null;
    if (isQty(w)) return qtyFirst(w, c);
    const WL = c.scope === 'engineer' ? (locOf(w).trim() ? locOf(w).trim().slice(1, -1) : 'site') : L;
    if (!w.progress) {
      const plan = w.plannedDate ? ` It is planned to be completed by ${fmt(w.plannedDate)}.` : '';
      return { phase: 'wi_progress', text: `${w.activity} on the ${WL} has no progress recorded yet.${plan} What is the current status?` };
    }
    const when = w.progressUpdatedAt ? ` (${fmt(w.progressUpdatedAt)})` : '';
    return { phase: 'wi_progress', text: `As per the latest record${when}, ${w.activity} on the ${WL} was ${w.progress}% completed. What is the current status?` };
  }
  if (item.type === 'milestone') {
    const m = byId(c.milestones, item.ref);
    if (!m || m.status === 'completed' || s.covered.milestones.includes(String(m._id))) return null;
    return { phase: 'ms_check', text: `Is ${m.name} on the ${L} still on track for ${fmt(m.revisedDate || m.plannedDate)}?` };
  }
  if (item.type === 'check') {
    // "Apart from this" only makes sense when something was discussed before
    const first = !s.agenda.slice(0, s.idx).some((x) => x.type !== 'check' && x.type !== 'plan');
    const q = CHECKS[item.key].q;
    return { phase: 'ck_ask', text: first ? q.replace(/^Apart from this, is there any other issue/, 'Is there any issue') : q };
  }
  if (item.type === 'plan') return { phase: 'pl_ask', text: c.building || c.floor ? `What is the work plan for tomorrow at the ${L}?` : 'What is the work plan for tomorrow?' };
  return null;
}

/* ------------------------------------------------------------------ */
/* State + flow                                                        */
/* ------------------------------------------------------------------ */
function newState(c) {
  return { agenda: buildAgenda(c), idx: -1, phase: null, ctx: {}, cur: null, pu: {}, covered: { milestones: [] }, summary: [], lastQuestion: null, mode: 'agenda', retries: 0, corrections: 0 };
}

function advance(s, c) {
  while (++s.idx < s.agenda.length) {
    const item = s.agenda[s.idx];
    const q = firstQuestion(item, s, c);
    if (q) {
      s.phase = q.phase;
      s.ctx = q.ctx || {};
      s.cur = item.type === 'workItem' ? item.ref : null;
      s.retries = 0;
      // floor by floor: say when the questions move to the next floor
      if (item.type === 'workItem' && c.scope === 'engineer' && multiFloor(c)) {
        const w = byId(c.workItems, item.ref);
        const place = w ? placeOf(w) : '';
        if (place && s.lastPlace !== undefined && place !== s.lastPlace) { s.lastPlace = place; return `Now ${place}. ${q.text}`; }
        s.lastPlace = place;
      }
      return q.text;
    }
  }
  s.mode = 'confirm';
  s.phase = 'confirm';
  s.cur = null;
  const lines = s.summary.length ? s.summary.map((l) => `• ${l}`).join('\n') : '• No updates were recorded.';
  return `That covers everything for today. Here is a summary of what I recorded:\n${lines}\n\nPlease reply "yes" to confirm, or tell me what needs to be corrected.`;
}

function greeting(c) {
  const hour = +new Intl.DateTimeFormat('en-GB', { hour: 'numeric', hour12: false, timeZone: TZ }).format(new Date(c.now));
  const g = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
  const who = `${g} ${(c.engineer?.name || '').split(' ')[0]} ji.`;
  // short: thanks, then the questions one by one — no list of what is coming
  if (c.initiator === 'engineer') return `Thanks ${(c.engineer?.name || '').split(' ')[0]} for updating. Let's start today's report one by one.`;
  if (c.lead) return `${who} ${c.lead}`;
  if (c.scope === 'engineer') return `${who} This is Site for ${c.project?.name || 'the project'}. Let's do today's report one by one.`;
  return `${who} This is Site, your project assistant, with today's review for the ${c.floor}, ${c.building} (${c.project?.name || 'project'}).`;
}

/** With work on several floors, an activity is named with its floor ("Brickwork (Ground Floor)"). */
function labelWorkItems(c) {
  if (!c || !Array.isArray(c.workItems)) return;
  const multi = c.scope === 'engineer' && multiFloor(c);
  for (const w of c.workItems) {
    const f = floorOfW(w);
    Object.defineProperty(w, '_label', { value: multi && f ? `${w.activity} (${f})` : w.activity, writable: true, configurable: true, enumerable: false });
  }
}

function start(c) {
  labelWorkItems(c);
  const s = newState(c);
  // one by one for everyone (an answer that covers several activities is still taken in, see takeInMore)
  const q = advance(s, c).replace(/^Now /, '');
  s.lastQuestion = q;
  return { state: s, message: `${greeting(c)}\n\n${q}`, question: q };
}

/** Upcoming questions for the next call (used in the report). */
function previewQuestions(c, limit = 6) {
  const s = newState(c);
  return s.agenda
    .filter((i) => i.type !== 'check' && i.type !== 'plan')
    .map((i) => firstQuestion(i, s, c))
    .filter(Boolean)
    .slice(0, limit)
    .map((q) => q.text);
}

/* ------------------------------------------------------------------ */
/* Recording helpers                                                   */
/* ------------------------------------------------------------------ */
function rec(out, s, r, summaryLine) {
  out.records.push({
    question: s.lastQuestion,
    kind: 'fact',
    confirmation: 'unconfirmed',
    flags: [],
    ...(s.cur ? { activityId: s.cur } : {}),
    ...(out.hints ? { extracted: out.hints } : {}),
    ...r,
    summary: summaryLine || null,
  });
  if (summaryLine) s.summary.push(summaryLine);
}

/* ------------------------------------------------------------------ */
/* Progress update (one historical record per activity per call)       */
/* ------------------------------------------------------------------ */
function touchPU(s, out, w, patch) {
  const id = String(w._id);
  const cur = s.pu[id] || {
    activityName: w.activity, measure: isQty(w) ? 'quantity' : 'percent', unit: isQty(w) ? unitOf(w) : '%',
    totalQuantity: isQty(w) ? Number(w.quantity) : null, flags: [],
  };
  const next = { ...cur, ...patch };
  if (patch.flags) next.flags = [...new Set([...(cur.flags || []), ...patch.flags])];
  for (const k of ['equipment', 'manpower', 'material']) if (patch[k]) next[k] = { ...(cur[k] || {}), ...patch[k] };
  s.pu[id] = next;
  out.ops = out.ops.filter((o) => !(o.op === 'upsertProgressUpdate' && o.activity === id));
  out.ops.push({ op: 'upsertProgressUpdate', activity: id, data: next });
}

/* ------------------------------------------------------------------ */
/* Shared issue flow: what / qty / eta / responsible -> open item      */
/* ------------------------------------------------------------------ */
/** The same issue (same material / trade / machine / cause) already explained earlier in this conversation. */
function issueKeyOf(category, text, items) {
  if (category === 'material') return `material:${F.normName(items || X.findMaterials(text).join(' and ')) || 'unspecified'}`;
  if (category === 'manpower') { const tr = F.DEFAULTS.trades.find((x) => x.key !== 'other' && x.words.some((w) => new RegExp(`\\b${w}s?\\b`, 'i').test(X.normalizeText(text)))); return `manpower:${tr ? tr.key : 'general'}`; }
  if (category === 'machinery') { const eq = X.findEquipment(text); return `machinery:${F.normName(eq?.name || eq || 'general')}`; }
  return category;
}
const withPrefix = (next, prefix) => (next ? { ...next, prefix: [prefix, next.prefix].filter(Boolean).join(' ') } : null);

function beginIssue(s, category, text, activity, workItemId) {
  // already explained for another activity in this call: do not ask the same questions again
  const prev = (s.issuesDone || []).find((x) => x.key === issueKeyOf(category, text));
  if (prev && (category !== 'material' || X.findMaterials(text).length)) {
    const what = category === 'material' ? `${prev.items} shortage` : category === 'manpower' ? 'manpower shortage' : category === 'machinery' ? 'machine problem' : `${category} issue`;
    const prefix = `Noted — the same ${what} as reported for ${prev.activity || 'the earlier item'}${prev.dueDate ? `, expected by ${fmt(prev.dueDate)}` : ''}${prev.responsible ? ` (${prev.responsible})` : ''}.`;
    s.summary.push(`${what[0].toUpperCase()}${what.slice(1)} also affects ${activity || 'this item'} (same as ${prev.activity || 'earlier'})`);
    return { reuse: true, prefix, prev };
  }
  const I = { category, text, activity: activity || null, workItem: workItemId || null };
  s.ctx.issue = I;
  if (category === 'material') {
    const mats = X.findMaterials(text);
    if (!mats.length) return { phase: 'is_which', text: `Which material is short${activity ? ` for ${activity}` : ''}?` };
    I.items = mats.join(' and ');
    return { phase: 'is_qty', text: `What quantity of ${I.items} is required?` };
  }
  if (category === 'manpower') {
    if (X.extractCount(text) != null && /[a-z]{4,}/i.test(text.replace(/\b(need|needed|required|more|workers?|labou?r)\b/gi, ''))) { I.detail = text.trim(); return etaQ(I); }
    return { phase: 'is_mp', text: 'Which trade is short, and how many workers are needed?' };
  }
  if (category === 'machinery') {
    if (X.classifyReason(text).includes('machinery') && text.trim().split(/\s+/).length > 3) { I.detail = text.trim(); return etaQ(I); }
    return { phase: 'is_mc', text: 'Which machine is affected, and what is its current condition?' };
  }
  return etaQ(I);
}

function etaQ(I) {
  const q = {
    material: `When do you expect the ${I.items} to arrive at site?`,
    manpower: 'When will the additional workers be available?',
    machinery: 'When will the machine be repaired or replaced?',
  }[I.category] || 'By when do you expect this issue to be resolved?';
  return { phase: 'is_eta', text: q };
}

function describeIssue(I) {
  const forAct = I.activity ? ` for ${I.activity}` : '';
  switch (I.category) {
    case 'material': return `${I.items[0].toUpperCase()}${I.items.slice(1)} required${I.qty ? ` (${I.qty})` : ''}${forAct}`;
    case 'manpower': return `Manpower shortage${forAct}: ${I.detail || I.text}`;
    case 'machinery': return `Machinery issue${forAct}: ${I.detail || I.text}`;
    default: return `${I.category[0].toUpperCase()}${I.category.slice(1)} issue${forAct}: ${I.text}`;
  }
}

// A bare "yes" / "no" / "ok" is not a usable answer to "which material", "how much" or "who".
const bare = (t) => /^\s*(yes|yeah|yep|haan|ha|ji|ok|okay|no|nahi|nope|done|right|correct|sure)\s*[.!]?\s*$/i.test(String(t || ''));

function issueStep(s, c, t, out) {
  const I = s.ctx.issue;
  const again = (text) => (s.retries++ < 1 ? { phase: s.phase, text } : null);
  const label = I.category === 'material' && I.items ? I.items[0].toUpperCase() + I.items.slice(1) : I.category[0].toUpperCase() + I.category.slice(1);
  switch (s.phase) {
    case 'is_which': {
      if (bare(t) || X.isUnknown(t)) { const r = again('Please name the material that is short (for example cement, steel or sand).'); if (r) return r; }
      I.items = X.findMaterials(t).join(' and ') || (bare(t) || X.isUnknown(t) ? 'material (not specified)' : t.trim());
      rec(out, s, { category: 'material', activity: I.activity, field: 'material_short', value: I.items });
      return { phase: 'is_qty', text: `What quantity of ${I.items} is required?` };
    }
    case 'is_qty': {
      if (bare(t)) { const r = again(`Please give the quantity of ${I.items} required (for example 50 bags or 5 MT).`); if (r) return r; }
      const dq = futureDateIn(t, c);
      if (dq && !/\d/.test(t.replace(/\b\d{1,2}(st|nd|rd|th)?\s*(of\s+)?(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b/gi, ''))) {
        // "by next Monday" to "what quantity?": the date is kept for the "when?" question
        s.ctx.carryDate = t;
        const r = again(`Noted — ${I.items} needed ${whenWords(dq.date, c)}. And what quantity of ${I.items} is required?`);
        if (r) return r;
      }
      I.qty = X.isUnknown(t) || bare(t) ? null : t.trim();
      rec(out, s, { category: 'material', activity: I.activity, field: 'quantity_required', value: I.qty || 'not known', flags: I.qty ? [] : ['gap'] },
        `Material short: ${I.items}${I.qty ? ` (${I.qty})` : ' (quantity not given)'}`);
      return etaQ(I);
    }
    case 'is_mp':
    case 'is_mc': {
      if (bare(t)) { const r = again(I.category === 'manpower' ? 'Please tell me which trade is short and how many workers are needed.' : 'Please tell me which machine has the problem and what is wrong.'); if (r) return r; }
      I.detail = t.trim();
      rec(out, s, { category: I.category, activity: I.activity, field: 'issue_detail', value: I.detail }, `${label}: ${I.detail}`);
      return etaQ(I);
    }
    case 'is_eta': {
      const d = X.extractDate(t, new Date(c.now));
      if (!d && !X.isUnknown(t) && s.retries++ < 1) {
        return { phase: 'is_eta', text: 'Sorry, I didn\'t catch a date. By when do you expect it? For example "22 Nov", "Saturday" or "in 3 days". You can also say "not sure".' };
      }
      I.dueDate = d ? iso(d.date) : null;
      rec(out, s, { category: I.category, activity: I.activity, field: 'expected_date', value: I.dueDate || t.trim(), kind: 'forecast', flags: d ? [] : ['gap'] },
        `${label}: ${I.category === 'material' ? 'expected at site' : 'to be resolved'} by ${d ? fmt(d.date) : `unclear ("${t.trim()}")`}`);
      if (I.category === 'weather' || X.classifyReason(I.text || '').includes('weather')) {
        // nobody is "responsible" for rain: keep a follow-up with the expected date only
        out.ops.push({ op: 'createOpenItem', data: { category: 'delay', description: describeIssue(I), responsible: null, dueDate: I.dueDate, workItem: I.workItem, confirmation: 'unconfirmed' } });
        s.issuesDone = [...(s.issuesDone || []), { key: issueKeyOf(I.category, I.text, I.items), activity: I.activity, items: I.items, dueDate: I.dueDate, responsible: null }];
        return 'END';
      }
      const what = I.category === 'material' ? `arranging the ${I.items}` : 'resolving this';
      return { phase: 'is_resp', text: `Who is responsible for ${what}?` };
    }
    case 'is_resp': {
      const onlyDate = X.extractDate(t, new Date(c.now)) && t.trim().split(/\s+/).length <= 2;
      if ((onlyDate || bare(t)) && s.retries++ < 2) return { phase: 'is_resp', text: 'Sorry, I didn\'t catch a name. Who is responsible? For example "store incharge Ramesh" or "contractor". You can also say "not sure".' };
      I.responsible = onlyDate || bare(t) ? null : X.extractResponsible(t, s.engineerName);
      rec(out, s, { category: I.category, activity: I.activity, field: 'responsible', value: I.responsible || 'not assigned', flags: I.responsible ? [] : ['gap'] },
        `${label}, responsible: ${I.responsible || 'not assigned yet'}`);
      out.ops.push({
        op: 'createOpenItem',
        data: { category: I.category, description: describeIssue(I), responsible: I.responsible, dueDate: I.dueDate, workItem: I.workItem, confirmation: 'unconfirmed' },
      });
      const w = I.workItem && byId(c.workItems, I.workItem);
      if (w && I.category === 'material') touchPU(s, out, w, { material: { items: I.items, quantity: I.qty || null, expectedDate: I.dueDate } });
      s.issuesDone = [...(s.issuesDone || []), { key: issueKeyOf(I.category, I.text, I.items), activity: I.activity, items: I.items, dueDate: I.dueDate, responsible: I.responsible }];
      const by = I.dueDate ? whenWords(I.dueDate, c) : null;
      const forAct = I.activity ? ` for ${I.activity}` : '';
      s.recapNext = I.category === 'material'
        ? `Understood — ${qtyWords(I.qty) ? `${qtyWords(I.qty)} of ` : ''}${I.items} needed${forAct}${by ? `, expected at site ${by}` : ''}${I.responsible ? `, and ${I.responsible} is arranging it` : ''}.`
        : `Understood — ${I.category === 'manpower' ? 'the manpower shortage' : I.category === 'machinery' ? 'the machine problem' : `the ${I.category} issue`}${forAct}${by ? ` should be sorted out ${by}` : ''}${I.responsible ? `, with ${I.responsible} responsible` : ''}.`;
      return 'END';
    }
    default:
      return 'END';
  }
}

/* ------------------------------------------------------------------ */
/* Handlers per agenda item type                                       */
/* ------------------------------------------------------------------ */
/* ------------------------------------------------------------------ */
/* Held against what was said before: a date or a figure the engineer  */
/* gave in an EARLIER conversation (context.promisesFor)                */
/* ------------------------------------------------------------------ */
const promiseOf = (c, w) => ((c && c.promises) || {})[String(w._id)] || {};
const dayNum = (d) => Date.parse(`${P.dayKey(d)}T00:00:00Z`) / 86400000;
const dayDiff = (a, b) => Math.round(dayNum(b) - dayNum(a));
const saidOn = (at, c) => (!at ? 'Last time you said' : c && P.dayKey(at) === P.dayKey(c.now) ? 'Earlier today you said' : `On ${fmt(at)} you said`);
const LAST_LINE = (s) => s.summary[s.summary.length - 1] || null;

/**
 * A date that moved later than what the engineer said before: ask why (nothing is undone — the new date is already
 * recorded; the reason is added to it). `next` is what would have been asked otherwise.
 */
function slipAsk(s, { kind, pr, newDate, intro, label, next = null, ref = null }) {
  if (!pr || !pr.date || !newDate) return next;
  const days = dayDiff(pr.date, newDate);
  if (days < 1) return next; // the same date or earlier: nothing to explain
  s.ctx.slip = { kind, from: iso(pr.date), to: iso(newDate), days, moves: pr.moves || 0, label, next, ref, line: LAST_LINE(s), asked: false };
  const again = pr.moves >= 1 ? ` This date has already moved ${pr.moves === 1 ? 'once' : `${pr.moves} times`} before${pr.first ? ` (first given as ${fmt(pr.first)})` : ''}.` : '';
  return { phase: 'slip_why', text: `${intro} Now you say ${fmt(newDate)}, ${days} day${days === 1 ? '' : 's'} later.${again} What is the reason for this delay?` };
}

/** "50 bags, kal tak aa jayega" → "50 bags" (only the quantity, for saying it back). */
function qtyWords(q) {
  const m = String(q || '').match(/\d+(?:\.\d+)?\s*(?:bags?|mt|tons?|tonnes?|cum|sqm|rmt|nos|kg|kgs|trucks?|loads?|trips?|pieces?|pcs|bundles?|sheets?|cft|brass|litres?|l|m|meters?|metres?)?\b/i);
  return m ? m[0].trim() : (String(q || '').split(/\s+/).length <= 3 ? String(q || '').trim() : '');
}

/** "today", "tomorrow (5 Dec)", "by 14 Dec" — a date said back the way people say it. */
function whenWords(date, c) {
  if (!date) return '';
  const k = dayDiff(c.now, date);
  if (k === 0) return 'today';
  if (k === 1) return `tomorrow (${fmt(date)})`;
  if (k === 2) return `the day after tomorrow (${fmt(date)})`;
  return `by ${fmt(date)}`;
}

/** Does an answer give a reason, or only a date ("30 Dec tak")? */
function hasReason(t) {
  if (X.classifyReason(t).length) return true;
  const rest = X.normalizeText(t).replace(/\d+(st|nd|rd|th)?/g, ' ')
    .replace(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\b/g, ' ')
    .replace(/\b(by|till|until|tak|se|ko|on|the|of|date|new|now|ab|abhi|expected|expect|next|week|month|monday|tuesday|wednesday|thursday|friday|saturday|sunday|kal|parso|tomorrow|day|days|din|in|after|baad|hoga|ho|jayega|jaega|jaayega|jayegi|ga|gi|karenge|kar|denge|dena|it|will|be|done|complete|completed|ok|okay|haan|nahi|no|yes|probably|around|approx|lagbhag|tha|thi|hai|h|sir|ji|mein|me)\b/g, ' ')
    .replace(/[^a-z\u0900-\u097f\s]/g, ' ').trim();
  return rest.split(/\s+/).filter((x) => x.length > 2).length >= 2;
}

/** The answer to "why did the date move / why less than you said?" */
function slipStep(item, s, c, t, out) {
  const sl = s.ctx.slip;
  if (!sl) return null;
  const w = item.type === 'workItem' ? byId(c.workItems, item.ref) : null;
  const o = item.type === 'openItem' ? byId(c.openItems, item.ref) : null;
  const now = new Date(c.now);
  // "no, 13 Dec" — the engineer corrects the date instead of explaining it: the corrected date is held again
  const d = sl.kind !== 'tomorrow' ? X.extractDate(t, now) : null;
  // one correction is taken; after that a date with no reason is not an answer to "why?" (never a loop)
  if (d && !hasReason(t) && dayDiff(d.date, sl.to) !== 0 && !(s.ctx.slipFixes >= 1)) {
    s.ctx.slipFixes = (s.ctx.slipFixes || 0) + 1;
    if (sl.line) s.summary = s.summary.filter((x) => x !== sl.line);
    s.ctx.slip = null;
    if (sl.kind === 'finish' && w) return wiForecast(w, s, d.date, t, out, c);
    if (sl.kind === 'recovery' && w) return recoveryApply(w, s, c, d, t, out);
    if (sl.kind === 'followup' && o) return followUpDate(o, s, c, d, t, out);
    return sl.next;
  }
  // a bare "yes" / "no" / "kuch nahi" (or only a date again) is not a reason: asked once more
  const bareReply = ((X.yesNo(t) !== null || X.isNothing(t)) && t.trim().split(/\s+/).length <= 2) || Boolean(d && !hasReason(t));
  if (bareReply && !sl.asked) {
    sl.asked = true;
    return { phase: 'slip_why', text: 'Please tell me the reason — for example material, manpower, machinery, drawings, approval, weather or site conditions.' };
  }
  const reason = bareReply ? 'no reason given (to be verified)' : t.trim();
  const flags = ['date_moved', ...(sl.moves >= 1 ? ['escalation'] : []), ...(bareReply ? ['needs_verification'] : [])];
  const cats = X.classifyReason(t);
  if (sl.kind === 'tomorrow') {
    rec(out, s, { category: 'delay', activity: w && w.activity, field: 'promise_missed_reason', value: reason, previousValue: sl.promised, unit: sl.unit, kind: 'fact', flags: ['promise_missed', ...(bareReply ? ['needs_verification'] : [])] },
      `${sl.label}: ${n(sl.actual)} ${sl.unit} done against ${n(sl.promised)} promised — reason: ${reason}`);
  } else {
    const what = sl.kind === 'finish' ? 'completion date' : sl.kind === 'recovery' ? 'backlog recovery date' : 'expected date';
    rec(out, s, { category: 'delay', activity: (w && w.activity) || (o && o.description), field: 'date_moved_reason', value: reason, previousValue: sl.from, unit: cats[0] || 'other', kind: 'forecast', flags },
      `${sl.label}: ${what} moved ${fmt(sl.from)} → ${fmt(sl.to)} (${sl.days} day${sl.days === 1 ? '' : 's'}) — reason: ${reason}`);
  }
  if (w && !bareReply) out.ops.push({ op: 'updateWorkItem', id: String(w._id), set: { lastDelayReason: reason } });
  if (o) out.ops.push({ op: 'updateOpenItem', id: String(o._id), set: {}, push: { text: `Date moved ${fmt(sl.from)} → ${fmt(sl.to)}: ${reason}` } });
  s.ctx.slip = null;
  return sl.next;
}

function targetQ(w, s, c) {
  const pr = promiseOf(c, w).finish;
  if (pr && pr.date && s) {
    s.ctx.promiseDate = iso(pr.date);
    if (P.dayKey(pr.date) >= P.dayKey(c.now)) {
      return { phase: 'wi_target_check', text: `${saidOn(pr.saidAt, c)} ${w._label || w.activity} would be completed by ${fmt(pr.date)}. Is that still the date?` };
    }
    const at = s.ctx.progress != null ? ` (it is at ${s.ctx.progress}%)` : '';
    return { phase: 'wi_target_new', text: `${saidOn(pr.saidAt, c)} ${w._label || w.activity} would be completed by ${fmt(pr.date)}, but it is not complete yet${at}. What is the new expected completion date?` };
  }
  if (w.plannedDate) return { phase: 'wi_target_check', text: `Will ${w.activity} be completed by the planned date of ${fmt(w.plannedDate)}?` };
  return { phase: 'wi_target_new', text: `By when do you expect ${w.activity} to be completed?` };
}

function impactQ(w, s, c) {
  const m = w.milestone && byId(c.milestones, w.milestone);
  if (m && m.status !== 'completed') {
    s.covered.milestones.push(String(m._id));
    s.ctx.milestone = String(m._id);
    return { phase: 'wi_impact', text: `Has this affected the planned ${m.name} date of ${fmt(m.revisedDate || m.plannedDate)}?` };
  }
  return targetQ(w, s, c);
}

function afterProgress(w, s, c, p, out, conflict) {
  const prev = w.progress || 0;
  const status = p >= 100 ? 'completed' : p > 0 ? 'in_progress' : 'not_started';
  rec(out, s, {
    category: 'progress', activity: w.activity, field: 'progress', value: p, previousValue: prev, unit: '%',
    confirmation: conflict ? 'verify' : 'unconfirmed', flags: conflict ? ['conflict'] : [],
  }, `${w._label || w.activity}: ${prev}% → ${p}%${conflict ? ' (lower than record, needs verification)' : ''}`);
  out.ops.push({
    op: 'updateWorkItem', id: String(w._id),
    set: { progress: p, status, progressUpdatedAt: iso(c.now), progressConfirmation: conflict ? 'verify' : 'unconfirmed' },
    history: { progress: p, previous: prev, source: 'engineer', confirmation: conflict ? 'verify' : 'unconfirmed' },
  });
  s.ctx.progress = p;
  const key = P.dayKey(c.now);
  const sched = P.scheduleStatus({ ...w, progress: p, status }, key, c.workingDays);
  touchPU(s, out, w, {
    date: key, previousPercent: prev, currentPercent: p, plannedToDate: sched.planned, scheduleVariance: sched.variance, delayed: sched.behind,
    ...(conflict ? { flags: ['conflict'] } : {}),
  });
  if (p >= 100) return null;
  return { phase: 'wi_reason', text: `Is anything holding up the remaining ${Math.round(100 - p)}% of ${w.activity}?` };
}

/** The engineer's hold-up for a %-measured activity: noted, followed up as an issue, then the impact / date. */
function wiHoldUp(w, s, c, t, out) {
  const reason = X.classifyReason(t)[0] || 'other';
  s.ctx.reasonText = t.trim();
  rec(out, s, { category: 'delay', activity: w.activity, field: 'delay_reason', value: t.trim(), unit: reason },
    `${w.activity} held up: ${t.trim()}`);
  touchPU(s, out, w, { delayReason: t.trim(), delayCategory: reason, delayed: true });
  out.ops.push({ op: 'updateWorkItem', id: String(w._id), set: { lastDelayReason: t.trim() } });
  const category = ['material', 'manpower', 'machinery', 'drawing', 'approval'].includes(reason) ? reason : 'delay';
  const bi = beginIssue(s, category, t, w.activity, String(w._id));
  return bi.reuse ? withPrefix(impactQ(w, s, c), bi.prefix) : bi;
}

/** A reason given where a quantity was asked: noted as the delay reason, as if asked "why?" (never asked again). */
function qtyBlocker(w, s, c, t, out, next) {
  const unit = unitOf(w);
  s.recapNext = `Understood — no ${unit} of ${w._label || w.activity} possible; I have noted the reason.`;
  if (next && next.phase === 'q_reason') {
    s.phase = 'q_reason';
    s.ctx.askedWhy = true; // the answer already is the reason: "Could you share the specific reason" is not asked
    return qtyStep(w, s, c, t, out);
  }
  if (!s.ctx.reasonText) {
    const reason = getReasons(t, out)[0] || 'other';
    s.ctx.reasonText = t.trim();
    rec(out, s, { category: 'delay', activity: w.activity, field: 'delay_reason', value: t.trim(), unit: reason }, `${w.activity} reason: ${t.trim()}`);
    touchPU(s, out, w, { delayReason: t.trim(), delayCategory: reason, delayed: true });
    out.ops.push({ op: 'updateWorkItem', id: String(w._id), set: { lastDelayReason: t.trim() } });
  }
  return next;
}

function workItemStep(item, s, c, t, out) {
  const w = byId(c.workItems, item.ref);
  if (!w) return null;
  if (s.phase === 'slip_why') return slipStep(item, s, c, t, out);
  if (isQty(w)) return qtyStep(w, s, c, t, out);
  const now = new Date(c.now);

  if (s.phase.startsWith('is_')) {
    const r = issueStep(s, c, t, out);
    return r === 'END' ? impactQ(w, s, c) : r;
  }

  switch (s.phase) {
    case 'wi_progress': {
      let p = getPercent(t, out);
      if (p == null && X.isNoChange(t)) p = w.progress || 0;
      if (p == null && X.isNotStarted(t)) p = 0;
      if (p == null && X.isComplete(t) && !namesOtherFloor(t, w, c)) p = 100;
      if (p == null && X.explainsNoWork(t)) {
        // "no area vacant, how can we do it?": progress stays where it was, and the answer is the hold-up
        const next = afterProgress(w, s, c, w.progress || 0, out, false);
        if (!next || next.phase !== 'wi_reason') return next;
        s.recapNext = `Understood — no progress on ${w._label || w.activity}; I have noted the reason.`;
        return wiHoldUp(w, s, c, t, out);
      }
      if (p == null) {
        if (s.retries++ < 1) return { phase: 'wi_progress', text: `Sorry, I didn't catch a percentage. Roughly how much of ${w.activity} is complete? For example "60%". You can also say "not sure".` };
        rec(out, s, { category: 'progress', activity: w.activity, field: 'progress', value: t.trim(), confirmation: 'verify', flags: ['gap'] },
          `${w._label || w.activity}: completion % not given`);
        return null;
      }
      if (p < (w.progress || 0)) {
        s.ctx.claimed = p;
        return { phase: 'wi_conflict', text: `The last record shows ${w.activity} at ${w.progress}%, but you mentioned ${p}%. Please confirm the correct percentage, and whether any work was dismantled or redone.` };
      }
      return afterProgress(w, s, c, p, out, false);
    }
    case 'wi_conflict': {
      const p = X.extractPercent(t, { bareNumber: true }) ?? s.ctx.claimed;
      rec(out, s, { category: 'progress', activity: w.activity, field: 'conflict_explanation', value: t.trim(), confirmation: 'verify', flags: ['conflict'] });
      return afterProgress(w, s, c, p, out, p < (w.progress || 0));
    }
    case 'wi_reason': {
      if (X.isOnTrack(t) || X.isNothing(t)) {
        rec(out, s, { category: 'delay', activity: w.activity, field: 'hold_up', value: 'none reported' });
        return targetQ(w, s, c);
      }
      const cats = X.classifyReason(t);
      // the engineer repeated the progress ("current status is 34%") instead of naming a hold-up
      const restated = X.extractPercent(t, { bareNumber: true });
      const rest = X.normalizeText(t).replace(/\d+(\.\d+)?\s*(%|percent|per cent|pratishat)?/g, ' ')
        .replace(/\b(current|currently|status|progress|is|was|it|its|it's|basically|approx|approximately|about|around|done|complete|completed|now|abhi|hai|hua|ho gaya|tak|the|of|at|on|work|actually|sorry|correction|correct|make it|kar do|nahi|no)\b/g, ' ')
        .replace(new RegExp(`\\b${X.normalizeText(w.activity).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'g'), ' ').replace(/[.,!]/g, ' ').trim();
      if (restated !== null && !cats.length && !rest) {
        if (s.ctx.askedRestated && restated === s.ctx.progress) {
          rec(out, s, { category: 'delay', activity: w.activity, field: 'hold_up', value: 'none reported' });
          return targetQ(w, s, c);
        }
        s.ctx.askedRestated = true;
        if (restated !== s.ctx.progress) {
          s.phase = 'wi_progress';
          return workItemStep(item, s, c, t, out);
        }
        return { phase: 'wi_reason', text: `Noted, ${w.activity} is at ${restated}%. Is anything holding up the remaining work? If not, just say "no issue".` };
      }
      if (!cats.length && X.yesNo(t) === true && t.trim().split(/\s+/).length <= 3 && !s.ctx.askedWhy) {
        s.ctx.askedWhy = true;
        return { phase: 'wi_reason', text: `What is the reason?` };
      }
      return wiHoldUp(w, s, c, t, out);
    }
    case 'wi_impact':
    case 'wi_impact_amt': {
      const m = byId(c.milestones, s.ctx.milestone);
      const base = new Date(m.revisedDate || m.plannedDate);
      if (s.phase === 'wi_impact' && X.yesNo(t) === false && !X.mentionsDelay(t)) {
        rec(out, s, { category: 'milestone', activity: m.name, field: 'impact', value: 'no impact reported', kind: 'forecast' }, `${m.name}: no impact on ${fmt(base)} reported`);
        return null;
      }
      const days = X.extractDays(t);
      const d = X.extractDate(t, now);
      const revised = days != null ? X.addDays(base, days) : d && !d.relative ? d.date : null;
      if (!revised) {
        if (s.phase === 'wi_impact') return { phase: 'wi_impact_amt', text: `By how many days, or to which date, is the ${m.name} likely to shift?` };
        rec(out, s, { category: 'milestone', activity: m.name, field: 'revised_date', value: t.trim(), kind: 'forecast', confirmation: 'verify', flags: ['gap'] },
          `${m.name}: affected, revised date not clear`);
        out.ops.push({ op: 'updateMilestone', id: String(m._id), set: { status: 'at_risk', delayReason: s.ctx.reasonText }, history: { status: 'at_risk', note: t.trim(), confirmation: 'unconfirmed' } });
        return { phase: 'wi_alt', text: 'Is any alternative arrangement being made to avoid this delay?' };
      }
      rec(out, s, { category: 'milestone', activity: m.name, field: 'revised_date', value: iso(revised), previousValue: iso(base), kind: 'forecast' },
        `${m.name}: may shift from ${fmt(base)} to ${fmt(revised)} (unconfirmed)`);
      out.ops.push({ op: 'updateMilestone', id: String(m._id), set: { revisedDate: iso(revised), status: 'at_risk', delayReason: s.ctx.reasonText }, history: { revisedDate: iso(revised), status: 'at_risk', note: t.trim(), confirmation: 'unconfirmed' } });
      return { phase: 'wi_alt', text: 'Is any alternative arrangement being made to avoid this delay?' };
    }
    case 'wi_alt': {
      const none = X.isNothing(t);
      rec(out, s, { category: 'action', activity: w.activity, field: 'alternative_arrangement', value: none ? 'none' : t.trim() },
        `Alternative arrangement: ${none ? 'none' : t.trim()}`);
      touchPU(s, out, w, { alternativeArrangement: none ? 'none' : t.trim() });
      return null;
    }
    case 'wi_target_check': {
      const d = X.extractDate(t, now);
      const base = s.ctx.promiseDate || w.plannedDate;
      const same = X.isNoChange(t) || /^\s*(same|same date|wahi|wohi|vahi|wahi date|haan wahi)\b/i.test(t);
      if ((X.yesNo(t) === true || same) && !X.mentionsDelay(t) && !d) {
        rec(out, s, { category: 'progress', activity: w.activity, field: 'target_on_track', value: iso(base), kind: 'forecast' }, `${w._label || w.activity}: on track for ${fmt(base)}`);
        return null;
      }
      if (d) return wiForecast(w, s, d.date, t, out, c);
      return { phase: 'wi_target_new', text: `What is the new expected completion date for ${w.activity}?` };
    }
    case 'wi_target_new': {
      const d = X.extractDate(t, now);
      if (d) return wiForecast(w, s, d.date, t, out, c);
      if (s.ctx.heldBy) return null; // what the date depends on is already noted
      rec(out, s, { category: 'progress', activity: w.activity, field: 'forecast_date', value: t.trim(), kind: 'forecast', confirmation: 'verify', flags: ['gap'] },
        `${w._label || w.activity}: completion date not clear`);
      return null;
    }
    default:
      return null;
  }
}

/* ------------------------------------------------------------------ */
/* Quantity activities (e.g. 1216 piles, 20 per day)                  */
/* ------------------------------------------------------------------ */
function inferKind(value, prev, target, total) {
  const plausibleDaily = !target || value <= target * 3;
  const plausibleTotal = value >= prev && value <= total && (!target || value - prev <= target * 6);
  if (value < prev) return plausibleDaily ? 'daily' : null; // a total cannot go down
  if (plausibleDaily && !plausibleTotal) return 'daily';
  if (plausibleTotal && !plausibleDaily) return 'cumulative';
  if (plausibleDaily && plausibleTotal) return prev === 0 ? 'cumulative' : null;
  return null;
}

function tomorrowQ(w, c) {
  const key = P.dayKey(c.now);
  const next = P.nextWorkingDay(key, c.workingDays);
  const day = next === P.addDaysKey(key, 1) ? 'tomorrow' : `on ${new Date(`${next}T12:00:00Z`).toLocaleDateString('en-IN', { weekday: 'long' })}`;
  return { phase: 'q_tomorrow', text: `What is your expected production of ${w.activity.toLowerCase()} ${day}?` };
}

function recoveryQ(w, s, c) {
  const x = s.ctx;
  const pr = promiseOf(c, w).recovery;
  const earlier = pr && pr.date ? ` ${saidOn(pr.saidAt, c)} the backlog would be recovered by ${fmt(pr.date)}.` : '';
  return { phase: 'q_recovery', text: `As per the plan, ${n(x.planned)} ${unitOf(w)} should have been completed by today; the actual is ${n(x.cumulative)}, which is ${n(x.backlog)} ${unitOf(w)} behind.${earlier} By when do you ${earlier ? 'now ' : ''}expect to recover this backlog?` };
}

/** The recovery date is saved, and held against the date given last time. */
function recoveryApply(w, s, c, d, t, out) {
  const date = d ? iso(d.date) : null;
  const pr = promiseOf(c, w).recovery;
  const moved = d && pr && pr.date && dayDiff(pr.date, d.date) >= 1;
  touchPU(s, out, w, { expectedRecoveryDate: date });
  if (date) out.ops.push({ op: 'updateWorkItem', id: String(w._id), set: { expectedRecoveryDate: date } });
  rec(out, s, { category: 'progress', activity: w.activity, field: 'expected_recovery_date', value: date || t.trim(), previousValue: moved ? iso(pr.date) : undefined, kind: 'forecast', flags: [...(d ? [] : ['gap']), ...(moved ? ['date_moved'] : [])] },
    `${w._label || w.activity}: backlog to be recovered by ${d ? fmt(d.date) : '(date not given)'}${moved ? ` (earlier said ${fmt(pr.date)})` : ''}`);
  const next = tomorrowQ(w, c);
  if (!d) return next;
  return slipAsk(s, { kind: 'recovery', pr, newDate: d.date, label: w._label || w.activity, next, intro: pr ? `${saidOn(pr.saidAt, c)} the backlog of ${w._label || w.activity} would be recovered by ${fmt(pr.date)}.` : '' });
}

/** After the reason flow: recovery date if behind plan, then tomorrow's production. */
function afterReason(w, s, c) {
  // a recovery date given earlier is not asked for again every day: only on its check-in days and from the date on
  const pr = promiseOf(c, w).recovery;
  const recoveryResting = pr && pr.date && !P.checkInDue({ date: pr.date, givenAt: pr.saidAt, lastAt: pr.saidAt, today: P.dayKey(new Date(c.now)) });
  if (s.ctx.behind && !s.ctx.askedRecovery && !recoveryResting) { s.ctx.askedRecovery = true; return recoveryQ(w, s, c); }
  return tomorrowQ(w, c);
}

// Units an engineer may say; used to catch an answer given in a different unit than the activity's.
const UNIT_WORDS = {
  cum: /\b(cum|cu\.?\s?m|m3|cubic\s*met(?:er|re)s?)\b/i,
  sqm: /\b(sqm|sq\.?\s?m|m2|square\s*met(?:er|re)s?)\b/i,
  mt: /\b(mt|tonnes?|tons?|metric\s*tons?)\b/i,
  piles: /\b(piles?)\b/i,
  rmt: /\b(rmt|running\s*met(?:er|re)s?)\b/i,
  kg: /\b(kgs?|kilograms?)\b/i,
  bags: /\b(bags?)\b/i,
  nos: /\b(nos|numbers)\b/i,
};
function canonicalUnit(unit) {
  const u = String(unit || '').trim();
  return Object.keys(UNIT_WORDS).find((k) => UNIT_WORDS[k].test(u)) || null;
}
/** The unit the engineer mentioned, when it is clearly not the activity's unit. */
function unitMismatch(text, unit) {
  const own = canonicalUnit(unit);
  if (!own) return null;
  const said = Object.keys(UNIT_WORDS).filter((k) => UNIT_WORDS[k].test(text));
  if (!said.length || said.includes(own)) return null;
  return String(text).match(UNIT_WORDS[said[0]])[0];
}

function applyQuantity(w, s, c, out, value, kind, { conflict = false, over = false, high = false } = {}) {
  const ctxBefore = clone(s.ctx || {});
  const unit = unitOf(w);
  const total = Number(w.quantity);
  const prev = Number(w.completedQuantity) || 0;
  const key = P.dayKey(c.now);
  const lastKey = w.lastUpdateAt ? P.dayKey(w.lastUpdateAt) : null;
  const continuous = lastKey && (lastKey === P.addDaysKey(key, -1) || lastKey === P.previousWorkingDay(key, c.workingDays));
  let daily;
  let cumulative;
  if (kind === 'daily') {
    daily = value;
    cumulative = prev + value;
  } else {
    cumulative = value;
    // later the same day: the day's figure so far plus the new work — in a shift report, only this shift's work
    if (s.ctx.sameDay) daily = c.shiftReport ? value - prev : (Number(w.lastDailyQuantity) || 0) + (value - prev);
    else daily = continuous ? value - prev : null;
  }
  if (!conflict && cumulative < prev) {
    s.ctx.pendingTotal = cumulative;
    return { phase: 'q_conflict', text: `The last record shows ${n(prev)} ${unit} completed, but the total you mentioned is ${n(cumulative)}. Please confirm the correct total completed so far.` };
  }
  if (!over && cumulative > total) {
    return { phase: 'q_over', text: `The total scope of ${w.activity} is ${n(total)} ${unit}, but the reported total is ${n(cumulative)}. Please confirm the correct figure.` };
  }
  const plannedToday = P.targetFor(w, P.dayKey(c.now), c.workingDays);
  if (!high && daily != null && plannedToday > 0 && daily > plannedToday * 3) {
    s.ctx.pendingDaily = daily;
    s.ctx.pendingValue = value;
    s.ctx.pendingKind = kind;
    return { phase: 'q_high', text: `${n(daily)} ${unit} in one day is more than three times the daily target of ${n(plannedToday)} ${unit}. Please confirm the quantity completed today.` };
  }
  const flags = [];
  if (conflict && cumulative < prev) {
    flags.push('conflict');
    if (kind !== 'daily') daily = null; // a corrected (lower) total says nothing about today's output
  }
  if (over && cumulative > total) flags.push('conflict');
  const capped = Math.min(cumulative, total);
  const target = P.targetFor(w, key, c.workingDays);
  const pct = Math.round((capped / total) * 1000) / 10;
  const status = capped >= total ? 'completed' : capped > 0 ? 'in_progress' : 'not_started';
  const sched = P.scheduleStatus({ ...w, completedQuantity: capped, status }, key, c.workingDays);
  const shortfall = target != null && daily != null ? target - daily : null;
  const verify = flags.length > 0;

  // the figure just taken: "no, it's 678" on the next turn corrects it (see correctionTurn)
  s.lastQty = {
    wId: String(w._id), idx: s.idx, cur: s.cur || null, kind, value, prev, lastDaily: w.lastDailyQuantity ?? null, lastUpdateAt: w.lastUpdateAt || null,
    ctx: ctxBefore, summaryAt: s.summary.length,
  };
  rec(out, s, { category: 'progress', activity: w.activity, field: 'cumulative_quantity', value: capped, previousValue: prev, unit, confirmation: verify ? 'verify' : 'unconfirmed', flags },
    `${w._label || w.activity}: ${daily != null ? `${n(daily)} ${unit} today` : `${n(capped - prev)} ${unit} since ${fmt(w.lastUpdateAt)}`}${target != null && daily != null ? ` (target ${n(target)}${shortfall > 0 ? `, shortfall ${n(shortfall)}` : shortfall < 0 ? `, ${n(-shortfall)} above target` : ', target met'})` : ''}; total ${n(capped)} of ${n(total)}`);
  if (daily != null) rec(out, s, { category: 'progress', activity: w.activity, field: 'daily_quantity', value: daily, previousValue: target, unit, confirmation: verify ? 'verify' : 'unconfirmed' });

  out.ops.push({
    op: 'updateWorkItem', id: String(w._id),
    set: { completedQuantity: capped, progress: pct, status, lastDailyQuantity: daily, lastUpdateAt: iso(c.now), progressUpdatedAt: iso(c.now), progressConfirmation: verify ? 'verify' : 'unconfirmed' },
    history: { progress: pct, previous: Math.round((prev / total) * 1000) / 10, completedQuantity: capped, source: 'engineer', confirmation: verify ? 'verify' : 'unconfirmed' },
  });
  touchPU(s, out, w, {
    date: key, previousQuantity: prev, todayQuantity: daily, cumulativeQuantity: capped, remainingQuantity: Math.max(0, total - capped),
    plannedTarget: target, shortfall, achievementPct: target && daily != null ? Math.round((daily / target) * 1000) / 10 : null,
    plannedToDate: sched.planned, scheduleVariance: sched.variance, delayed: sched.behind || (shortfall != null && shortfall > 0),
    previousPercent: Math.round((prev / total) * 1000) / 10, currentPercent: pct, flags,
  });
  Object.assign(s.ctx, { daily, cumulative: capped, target, shortfall, planned: sched.planned, backlog: sched.variance != null ? -sched.variance : null, behind: sched.behind });

  if (status === 'completed') {
    s.summary.push(`${w._label || w.activity}: completed (${n(total)} ${unit})`);
    return null;
  }
  const last = (c.lastUpdates || {})[String(w._id)];
  const repeat = last && last.delayReason && last.shortfall > 0 ? ` On the last update the shortfall was due to "${last.delayReason}".` : '';
  // what the engineer promised for today in an earlier conversation ("tomorrow 20 cum")
  const tp = promiseOf(c, w).tomorrow;
  const promised = tp && daily != null && Number(tp.value) > 0 && P.nextWorkingDay(tp.saidDay, c.workingDays) === key ? Number(tp.value) : null;
  const missed = promised != null && daily < promised && promised - daily >= Math.max(1, promised * 0.1);
  const promiseNote = missed ? ` ${saidOn(tp.saidAt, c)} you would complete ${n(promised)} ${unit} today.` : '';
  if (daily != null && target && daily < target) {
    return {
      phase: 'q_reason',
      text: daily === 0
        ? `No ${unit} were completed today against the planned target of ${n(target)}.${promiseNote}${repeat} What was the reason?`
        : `Your planned daily target was ${n(target)} ${unit}.${promiseNote} Why ${daily === 1 ? 'was' : 'were'} only ${n(daily)} ${unit} completed today?${repeat}`,
    };
  }
  if (daily == null && sched.behind) {
    s.ctx.askedRecovery = false;
    return { phase: 'q_reason', text: `As per the plan, ${n(sched.planned)} ${unit} should have been completed by today; the actual is ${n(capped)} (${n(-sched.variance)} behind). What is the main reason for the delay?` };
  }
  const today = daily != null ? `${n(daily)} ${unit} today${kind !== 'daily' ? ` (total ${n(capped)})` : ''}` : null;
  const prefix = daily != null && target ? (daily > target ? `Good, ${today} — that is ${n(daily - target)} ${unit} above the planned target of ${n(target)}.` : `Good, ${today} — that meets the planned target of ${n(target)} ${unit}.`) : 'Noted.';
  const nextQ = afterReason(w, s, c);
  if (missed) {
    // the plan is met, but not what the engineer said: ask what held back the rest
    s.ctx.slip = { kind: 'tomorrow', promised, actual: daily, unit, label: w._label || w.activity, next: nextQ, asked: false };
    return { phase: 'slip_why', text: `${saidOn(tp.saidAt, c)} you would complete ${n(promised)} ${unit} of ${w.activity.toLowerCase()} today; ${n(daily)} ${unit} were done. What held back the rest?`, prefix };
  }
  return { ...nextQ, prefix };
}

function qtyStep(w, s, c, t, out) {
  const unit = unitOf(w);
  const now = new Date(c.now);
  const prev = Number(w.completedQuantity) || 0;

  if (s.phase.startsWith('is_')) {
    const r = issueStep(s, c, t, out);
    return r === 'END' ? afterReason(w, s, c) : r;
  }

  switch (s.phase) {
    case 'q_progress': {
      const q = getQuantity(t, out);
      if (!q) {
        if (X.isNoChange(t)) return applyQuantity(w, s, c, out, s.ctx.askCumulative ? prev : 0, s.ctx.askCumulative ? 'cumulative' : 'daily');
        if (X.isComplete(t) && !namesOtherFloor(t, w, c) && Number(w.quantity) > 0) return applyQuantity(w, s, c, out, Number(w.quantity), 'cumulative', { high: true });
        if (X.explainsNoWork(t)) {
          // "no area vacant, how can we do PCC?": nothing done, and the answer is the reason
          return qtyBlocker(w, s, c, t, out, applyQuantity(w, s, c, out, s.ctx.askCumulative ? prev : 0, s.ctx.askCumulative ? 'cumulative' : 'daily'));
        }
        if (s.retries++ < 1) return { phase: 'q_progress', text: `Sorry, I didn't catch the number. How many ${unit} ${s.ctx.askCumulative ? 'have been completed in total so far' : 'were completed today'}? For example "15". You can also say "not sure".` };
        rec(out, s, { category: 'progress', activity: w.activity, field: 'cumulative_quantity', value: t.trim(), confirmation: 'verify', flags: ['gap'] }, `${w._label || w.activity}: progress not given`);
        touchPU(s, out, w, { date: P.dayKey(now), previousQuantity: prev, flags: ['gap'], notes: `No quantity given: "${t.trim()}"` });
        return null;
      }
      if (q.daily != null && q.cumulative != null) {
        // both given: trust the daily figure, flag if they disagree with the record
        const consistent = q.cumulative === prev + q.daily;
        const r = applyQuantity(w, s, c, out, consistent ? q.cumulative : prev + q.daily, consistent ? 'cumulative' : 'daily');
        if (!consistent) rec(out, s, { category: 'progress', activity: w.activity, field: 'reported_total', value: q.cumulative, previousValue: prev + q.daily, unit, confirmation: 'verify', flags: ['conflict'] });
        return r;
      }
      const wrongUnit = unitMismatch(t, unit);
      if (wrongUnit && !s.ctx.unitChecked) {
        s.ctx.unitChecked = true;
        return { phase: 'q_progress', text: `${w.activity} is measured in ${unit}, but you mentioned "${wrongUnit}". How many ${unit} ${s.ctx.askCumulative ? 'have been completed in total so far' : 'were completed today'}?` };
      }
      // "0" asked for the latest total while the record has more: nothing more since the last update
      if (s.ctx.askCumulative && q.value === 0 && prev > 0 && q.kind !== 'cumulative') return applyQuantity(w, s, c, out, prev, 'cumulative');
      let kind = q.kind || (s.ctx.askCumulative ? 'cumulative' : null);
      if (!kind) kind = inferKind(q.value, prev, Number(w.dailyTarget) || 0, Number(w.quantity));
      if (!kind) {
        s.ctx.pendingValue = q.value;
        return { phase: 'q_clarify', text: `Is ${n(q.value)} ${unit} the quantity completed today, or the total completed so far? (The last record is ${n(prev)}.)` };
      }
      return applyQuantity(w, s, c, out, q.value, kind);
    }
    case 'q_clarify': {
      const q = getQuantity(t, out);
      const kind = (q && q.kind) || X.quantityKind(t) || (/\b(day|daily|aaj)\b/i.test(t) ? 'daily' : /\b(total|so far|cumulative)\b/i.test(t) ? 'cumulative' : null);
      const value = q && q.value != null ? q.value : s.ctx.pendingValue;
      if (!kind && s.retries++ < 1) return { phase: 'q_clarify', text: `Please reply "today" if ${n(value)} ${unit} were completed today, or "total" if ${n(value)} is the total so far.` };
      return applyQuantity(w, s, c, out, value, kind || 'daily');
    }
    case 'q_conflict': {
      const q = getQuantity(t, out);
      const value = q ? q.value : s.ctx.pendingTotal;
      rec(out, s, { category: 'progress', activity: w.activity, field: 'conflict_explanation', value: t.trim(), confirmation: 'verify', flags: ['conflict'] });
      return applyQuantity(w, s, c, out, value, q && q.kind === 'daily' ? 'daily' : 'cumulative', { conflict: true });
    }
    case 'q_over': {
      const q = getQuantity(t, out);
      // confirmed once: the "more than the scope" and "three times the target" checks are not asked again
      s.ctx.okOver = true;
      return applyQuantity(w, s, c, out, q ? q.value : Number(w.quantity), q && q.kind === 'daily' ? 'daily' : 'cumulative', { over: true, high: Boolean(s.ctx.okHigh) });
    }
    case 'q_high': {
      // "yes" keeps the reported figure; a number replaces it
      const q = getQuantity(t, out);
      if (!q && getYesNo(t, out) !== true && s.retries++ < 1) {
        return { phase: 'q_high', text: `Please give the correct quantity of ${unit} completed today, or reply "yes" if ${n(s.ctx.pendingDaily)} is correct.` };
      }
      // "yes, two extra rigs worked": a number without the unit after a "yes" is not a new quantity
      const yes = getYesNo(t, out) === true;
      const own = canonicalUnit(unit);
      const newFigure = q && (!yes || q.kind || (own && UNIT_WORDS[own].test(t)));
      s.ctx.okHigh = true;
      // "yes": the figure as it was reported (a total stays a total — it is not added again)
      if (!newFigure) {
        return applyQuantity(w, s, c, out, s.ctx.pendingValue ?? s.ctx.pendingDaily, s.ctx.pendingKind || 'daily', { high: true, over: Boolean(s.ctx.okOver) });
      }
      // a new figure: a total when it says so or is at least the recorded total ("678"); otherwise today's
      // quantity — later the same day that is the whole day's figure, which replaces the earlier one
      if (q.kind === 'cumulative' || (q.kind !== 'daily' && prev > 0 && q.value >= prev)) return applyQuantity(w, s, c, out, q.value, 'cumulative', { high: true });
      if (s.ctx.sameDay && !c.shiftReport) return applyQuantity(w, s, c, out, Math.max(0, prev - (Number(w.lastDailyQuantity) || 0)) + q.value, 'cumulative', { high: true });
      return applyQuantity(w, s, c, out, q.value, 'daily', { high: true });
    }
    case 'q_reason': {
      const cats = getReasons(t, out);
      if ((!cats.length && (X.isNothing(t) || X.isUnknown(t) || t.trim().split(/\s+/).length <= 2)) && !s.ctx.askedWhy) {
        s.ctx.askedWhy = true;
        return { phase: 'q_reason', text: 'Could you share the specific reason, for example machinery, manpower, material, weather or site conditions?' };
      }
      const reason = cats[0] || 'other';
      const text = t.trim();
      s.ctx.reasonText = text;
      rec(out, s, { category: 'delay', activity: w.activity, field: 'delay_reason', value: text, unit: reason }, `${w.activity} reason: ${text}`);
      touchPU(s, out, w, { delayReason: text, delayCategory: reason, delayed: true });
      out.ops.push({ op: 'updateWorkItem', id: String(w._id), set: { lastDelayReason: text } });
      if (reason === 'machinery') {
        const name = X.findEquipment(text) || 'machine';
        s.ctx.equipment = name;
        const status = X.operationalStatus(text);
        if (status === 'operational' && /\b(now|ab|repaired|fixed|back)\b/i.test(text)) {
          touchPU(s, out, w, { equipment: { name, operational: true } });
          rec(out, s, { category: 'machinery', activity: w.activity, field: 'equipment_status', value: `${name}: operational` }, `${name}: operational again`);
          return afterReason(w, s, c);
        }
        touchPU(s, out, w, { equipment: { name, operational: false } });
        return { phase: 'q_equip_status', text: `Understood. Is the ${name} operational now?` };
      }
      if (reason === 'manpower') {
        const count = workersMentioned(text) ?? getCount(text, out);
        if (count && /\b(more|additional|extra|short|need|required|chahiye)\b/i.test(text)) {
          s.ctx.workers = count;
          touchPU(s, out, w, { manpower: { additionalRequired: count } });
          return { phase: 'q_mp_eta', text: `When will the ${n(count)} additional workers be available?` };
        }
        return { phase: 'q_mp_count', text: 'How many additional workers are required?' };
      }
      if (['material', 'drawing', 'approval'].includes(reason)) {
        const bi = beginIssue(s, reason, text, w.activity, String(w._id));
        return bi.reuse ? withPrefix(afterReason(w, s, c), bi.prefix) : bi;
      }
      return afterReason(w, s, c);
    }
    case 'q_equip_status': {
      const name = s.ctx.equipment || 'machine';
      const st = X.operationalStatus(t);
      const yn = getYesNo(t, out);
      const ok = st === 'operational' || (yn === true && st !== 'down');
      const down = st === 'down' || yn === false;
      if (!ok && !down) {
        if (s.retries++ < 1) return { phase: 'q_equip_status', text: `Sorry, I didn't catch that. Is the ${name} working now? Please answer yes or no.` };
      }
      touchPU(s, out, w, { equipment: { name, operational: ok } });
      rec(out, s, { category: 'machinery', activity: w.activity, field: 'equipment_status', value: `${name}: ${ok ? 'operational' : 'not operational'}` }, `${name}: ${ok ? 'operational now' : 'not operational yet'}`);
      if (ok) return afterReason(w, s, c);
      return { phase: 'q_equip_eta', text: `When will the ${name} be operational?` };
    }
    case 'q_equip_eta': {
      const name = s.ctx.equipment || 'machine';
      const d = getDate(t, out, now);
      if (!d && !X.isUnknown(t) && s.retries++ < 1) return { phase: 'q_equip_eta', text: 'Sorry, I didn\'t catch a date. When do you expect it? For example "tomorrow", "Saturday" or "28 Nov". You can also say "not sure".' };
      s.ctx.equipDate = d ? iso(d.date) : null;
      touchPU(s, out, w, { equipment: { name, operational: false, expectedDate: s.ctx.equipDate } });
      rec(out, s, { category: 'machinery', activity: w.activity, field: 'expected_date', value: s.ctx.equipDate || t.trim(), kind: 'forecast', flags: d ? [] : ['gap'] }, `${name}: expected operational ${d ? fmt(d.date) : '(date not given)'}`);
      return { phase: 'q_equip_resp', text: `Who is responsible for getting the ${name} repaired?` };
    }
    case 'q_equip_resp': {
      const name = s.ctx.equipment || 'machine';
      if (bare(t) && s.retries++ < 1) return { phase: 'q_equip_resp', text: `Please tell me the name or role of the person responsible for the ${name}.` };
      const who = bare(t) ? null : X.extractResponsible(t, s.engineerName);
      rec(out, s, { category: 'machinery', activity: w.activity, field: 'responsible', value: who || 'not assigned', flags: who ? [] : ['gap'] }, `${name} repair, responsible: ${who || 'not assigned'}`);
      out.ops.push({ op: 'createOpenItem', data: { category: 'machinery', description: `Make the ${name} operational for ${w.activity}`, responsible: who, dueDate: s.ctx.equipDate, workItem: String(w._id), confirmation: 'unconfirmed' } });
      s.recapNext = `Understood — the ${name} for ${w._label || w.activity} should be working again ${s.ctx.equipDate ? whenWords(s.ctx.equipDate, c) : '(date not given yet)'}${who ? `, and ${who} is getting it repaired` : ''}.`;
      return afterReason(w, s, c);
    }
    case 'q_mp_count': {
      const count = getCount(t, out);
      if (!count && s.retries++ < 1) return { phase: 'q_mp_count', text: 'Sorry, I didn\'t catch a number. How many additional workers are needed? For example "6". You can also say "not sure".' };
      s.ctx.workers = count || null;
      touchPU(s, out, w, { manpower: { additionalRequired: count || null, trade: t.trim() } });
      rec(out, s, { category: 'manpower', activity: w.activity, field: 'additional_workers', value: count || t.trim(), flags: count ? [] : ['gap'] }, `${w._label || w.activity}: ${count ? `${n(count)} additional workers required` : 'additional workers not quantified'}`);
      return { phase: 'q_mp_eta', text: count ? `By when will the ${n(count)} additional workers be available?` : 'By when will the additional workers be available?' };
    }
    case 'q_mp_eta': {
      const d = getDate(t, out, now);
      if (!d && !X.isUnknown(t) && s.retries++ < 1) return { phase: 'q_mp_eta', text: 'Sorry, I didn\'t catch a date. When do you expect it? For example "tomorrow", "Saturday" or "28 Nov". You can also say "not sure".' };
      const date = d ? iso(d.date) : null;
      touchPU(s, out, w, { manpower: { expectedDate: date } });
      rec(out, s, { category: 'manpower', activity: w.activity, field: 'expected_date', value: date || t.trim(), kind: 'forecast', flags: d ? [] : ['gap'] }, `Additional workers expected ${d ? fmt(d.date) : '(date not given)'}`);
      out.ops.push({ op: 'createOpenItem', data: { category: 'manpower', description: `Arrange ${s.ctx.workers ? `${n(s.ctx.workers)} ` : ''}additional workers for ${w.activity}`, responsible: w.responsiblePerson || s.engineerName, dueDate: date, workItem: String(w._id), confirmation: 'unconfirmed' } });
      // said back in one line, so the engineer hears that the answers were connected
      s.recapNext = `Understood — so you need ${s.ctx.workers ? `${n(s.ctx.workers)} more workers` : 'more workers'} for ${w._label || w.activity}${d ? `, and they should be on site ${whenWords(d.date, c)}` : ''}.`;
      return afterReason(w, s, c);
    }
    case 'q_recovery': {
      const d = getDate(t, out, now);
      if (!d && !X.isUnknown(t) && s.retries++ < 1) return { phase: 'q_recovery', text: 'Sorry, I didn\'t catch a date. By when will the backlog be recovered? For example "30 Nov", "Saturday" or "in 5 days". You can also say "not sure".' };
      return recoveryApply(w, s, c, d, t, out);
    }
    case 'q_tomorrow': {
      const q = getQuantity(t, out);
      const blocked = !q && X.explainsNoWork(t);
      let value = q ? q.value : blocked ? 0 : null;
      // "two more rigs are coming, so we will do 15": the figure for tomorrow, not the number of rigs
      const said = tomorrowFigure(t, unit);
      if (said != null && !(out.hints && out.hints.quantity != null)) value = said;
      if (blocked) {
        // "how can we do PCC when the area is not vacant?": nothing expected tomorrow, and why
        rec(out, s, { category: 'delay', activity: w.activity, field: 'tomorrow_constraint', value: t.trim(), unit: getReasons(t, out)[0] || 'other', kind: 'forecast' }, `${w._label || w.activity}: tomorrow held up — ${t.trim()}`);
        if (!s.ctx.reasonText) {
          s.ctx.reasonText = t.trim();
          touchPU(s, out, w, { delayReason: t.trim(), delayCategory: getReasons(t, out)[0] || 'other' });
          out.ops.push({ op: 'updateWorkItem', id: String(w._id), set: { lastDelayReason: t.trim() } });
        }
        s.recapNext = `Understood — no ${unit} of ${w._label || w.activity} expected on the next working day; I have noted the reason.`;
      }
      if (value == null && !X.isUnknown(t) && s.retries++ < 1) return { phase: 'q_tomorrow', text: `Sorry, I didn't catch a number. How many ${unit} do you expect to complete tomorrow? For example "20". You can also say "not sure".` };
      const check = tomorrowNotRealistic(w, s, c, value);
      if (check) {
        // how it will be done is already in the reply ("2 more rigs are coming, so 15"): noted, not asked
        const words = X.normalizeText(t).replace(/\d[\d,.]*/g, ' ').replace(/[^a-zऀ-ॿ]+/g, ' ').trim().split(/\s+/).filter(Boolean);
        if (check.phase === 'q_tomorrow_check' && s.ctx.pendingTomorrow === value && words.length >= 5) {
          rec(out, s, { category: 'plan', activity: w.activity, field: 'tomorrow_plan_basis', value: t.trim(), previousValue: value, unit, kind: 'forecast', confirmation: 'verify' },
            `${w._label || w.activity}: tomorrow ${n(value)} ${unit} (above the plan) — how: ${t.trim()}`);
          return tomorrowApply(w, s, c, t, out, value, { checked: true });
        }
        return check;
      }
      return tomorrowApply(w, s, c, t, out, value);
    }
    case 'q_tomorrow_check': {
      // the engineer explains how the high figure will be done, or gives the right figure
      const p = s.ctx.pendingTomorrow;
      const q = getQuantity(t, out);
      const words = X.normalizeText(t).replace(/\d[\d,.]*/g, ' ').replace(/[^a-zऀ-ॿ]+/g, ' ').trim().split(/\s+/).filter(Boolean);
      const newFigure = q && q.value !== p && words.length <= 4;
      if (newFigure) {
        const again = tomorrowNotRealistic(w, s, c, q.value);
        if (again) return again;
        return tomorrowApply(w, s, c, t, out, q.value);
      }
      if (getYesNo(t, out) === false && !q && words.length <= 3) {
        return { phase: 'q_tomorrow_check', text: `Then how many ${unit} do you expect to complete tomorrow?` };
      }
      rec(out, s, { category: 'plan', activity: w.activity, field: 'tomorrow_plan_basis', value: t.trim(), previousValue: p, unit, kind: 'forecast', confirmation: 'verify' },
        `${w._label || w.activity}: tomorrow ${n(p)} ${unit} (above the plan) — how: ${t.trim()}`);
      return tomorrowApply(w, s, c, t, out, p, { checked: true });
    }
    default:
      return null;
  }
}

/**
 * Tomorrow's figure has to be achievable: more than double the planned daily target, or more than what is
 * left of the scope, is asked about ("how will that be done?") before it is taken. Asked once per figure.
 */
function tomorrowNotRealistic(w, s, c, value) {
  if (value == null || value <= 0) return null;
  const unit = unitOf(w);
  const target = P.targetFor(w, P.nextWorkingDay(P.dayKey(new Date(c.now)), c.workingDays), c.workingDays);
  const remaining = Math.max(0, Number(w.quantity) - (s.ctx.cumulative ?? (Number(w.completedQuantity) || 0)));
  const asked = s.ctx.tomorrowAsked || [];
  if (asked.includes(value)) return null;
  if (Number(w.quantity) > 0 && value > remaining) {
    s.ctx.tomorrowAsked = [...asked, value];
    s.ctx.pendingTomorrow = Math.min(value, remaining);
    return { phase: 'q_tomorrow_check', text: `Only ${n(remaining)} ${unit} of ${w.activity.toLowerCase()} are left in the total scope, so ${n(value)} ${unit} tomorrow is not possible. How many ${unit} do you expect to complete tomorrow?` };
  }
  if (target > 0 && value > target * 2) {
    s.ctx.tomorrowAsked = [...asked, value];
    s.ctx.pendingTomorrow = value;
    return { phase: 'q_tomorrow_check', text: `The planned target for tomorrow is ${n(target)} ${unit}, and ${n(value)} ${unit} is more than double that. How will you achieve it (extra machines, more manpower, longer hours)? If the figure was a mistake, just tell me the correct number.` };
  }
  return null;
}

/**
 * With more than one number in the reply, the one that is tomorrow's figure: next to the unit ("15 piles"),
 * or after "do / complete / karenge / target"; otherwise the last one. null when no figure is typed.
 */
function tomorrowFigure(t, unit) {
  // read on the figures as typed: "two more rigs" or "do" (Hindi for two) in "we will do 15" are not the figure
  const x = String(t).toLowerCase();
  const nums = x.match(/\d[\d,]*(\.\d+)?/g) || [];
  const num = (v) => Number(String(v).replace(/,/g, ''));
  if (!nums.length) return null;
  if (nums.length === 1) return num(nums[0]);
  const units = '(cum|m3|sqm|m2|mt|tonnes?|tons?|piles?|rmt|kgs?|bags?|nos|numbers?' + (unit ? `|${String(unit).toLowerCase().replace(/[^a-z0-9 ]/g, '')}` : '') + ')';
  let m = x.match(new RegExp(`(\\d[\\d,]*(?:\\.\\d+)?)\\s*${units}\\b`));
  if (m) return num(m[1]);
  m = x.match(/\b(?:do|complete|finish|karenge|kar denge|kar lenge|target|expect|expecting|hoga|honge|ho jayega|ho jayenge)\s+(?:around\s+|about\s+|approx\s+|lagbhag\s+)?(\d[\d,]*(?:\.\d+)?)/);
  if (m) return num(m[1]);
  return num(nums[nums.length - 1]);
}

function tomorrowApply(w, s, c, t, out, value, { checked = false } = {}) {
  const unit = unitOf(w);
  const now = new Date(c.now);
  const prev = Number(w.completedQuantity) || 0;
  const target = P.targetFor(w, P.nextWorkingDay(P.dayKey(now), c.workingDays), c.workingDays);
  const below = value != null && target && value < target;
  const remaining = Number(w.quantity) - (s.ctx.cumulative ?? prev);
  const finish = P.forecastFinish({ ...w, completedQuantity: s.ctx.cumulative ?? prev }, value || target, P.dayKey(now), c.workingDays);
  touchPU(s, out, w, { tomorrowTarget: value, expectedCompletionDate: finish ? `${finish}T00:00:00.000Z` : null, flags: below ? ['below_target'] : [] });
  if (value != null) out.ops.push({ op: 'updateWorkItem', id: String(w._id), set: { tomorrowTarget: value } });
  const above = value != null && target > 0 && value > target * 2;
  rec(out, s, { category: 'plan', activity: w.activity, field: 'tomorrow_target', value: value ?? t.trim(), previousValue: target, unit, kind: 'forecast', flags: value == null ? ['gap'] : above ? ['above_plan'] : [], ...(above ? { confirmation: 'verify' } : {}) },
    `${w._label || w.activity}: tomorrow ${value != null ? `${n(value)} ${unit}` : 'not given'}${below ? ` (below the target of ${n(target)})` : above ? ` (more than double the target of ${n(target)}${checked ? '' : ', not explained'})` : ''}${remaining > 0 ? `; ${n(remaining)} ${unit} remaining` : ''}`);
  return null;
}

function wiForecast(w, s, date, t, out, c) {
  const late = w.plannedDate && date > new Date(w.plannedDate);
  const pr = promiseOf(c, w).finish;
  const moved = pr && pr.date && dayDiff(pr.date, date) >= 1;
  rec(out, s, { category: 'progress', activity: w.activity, field: 'forecast_date', value: iso(date), previousValue: iso(moved ? pr.date : w.plannedDate), kind: 'forecast', flags: [...(late ? ['delay'] : []), ...(moved ? ['date_moved'] : [])] },
    `${w._label || w.activity}: expected completion ${fmt(date)}${moved ? ` (earlier said ${fmt(pr.date)})` : ''}${late ? ` (planned ${fmt(w.plannedDate)})` : ''}`);
  out.ops.push({ op: 'updateWorkItem', id: String(w._id), set: { forecastDate: iso(date) }, history: { forecastDate: iso(date), source: 'engineer', confirmation: 'unconfirmed' } });
  touchPU(s, out, w, { expectedCompletionDate: iso(date) });
  return slipAsk(s, { kind: 'finish', pr, newDate: date, label: w._label || w.activity, intro: pr ? `${saidOn(pr.saidAt, c)} ${w._label || w.activity} would be completed by ${fmt(pr.date)}.` : '' });
}

function openItemStep(item, s, c, t, out) {
  const o = byId(c.openItems, item.ref);
  if (!o) return null;
  if (s.phase === 'slip_why') return slipStep(item, s, c, t, out);
  if (s.phase === 'oi_check') {
    const yn = X.yesNo(t);
    if (yn === true) {
      rec(out, s, { category: o.category, field: 'follow_up_resolved', value: o.description }, `Resolved: ${o.description}`);
      out.ops.push({ op: 'updateOpenItem', id: String(o._id), set: { status: 'closed', closedAt: iso(c.now), lastAskedAt: iso(c.now) }, push: { text: `Resolved: ${t.trim()}` }, close: true });
      return null;
    }
    if (yn === false || X.mentionsDelay(t) || /\b(partial|half|aadha|some|nahi hua|not done|not resolved|pending)\b/i.test(t)) {
      const short = o.description.length > 90 ? `${o.description.slice(0, 87)}…` : o.description;
      const due = o.dueDate && P.dayKey(o.dueDate) > P.dayKey(new Date(c.now));
      if (due) {
        // a check-in before its date: still being worked on — nothing to escalate yet, the date stays
        rec(out, s, { category: o.category, field: 'follow_up_in_progress', value: t.trim(), previousValue: iso(o.dueDate), kind: 'forecast' }, `In progress: ${o.description} (expected by ${fmt(o.dueDate)})`);
        out.ops.push({ op: 'updateOpenItem', id: String(o._id), set: { lastAskedAt: iso(c.now) }, push: { text: `Check-in: ${t.trim()}` } });
        s.recapNext = `Okay, noted that it is still in progress. I'll check again closer to ${fmt(o.dueDate)}.`;
        return null;
      }
      // its date has come and it is not resolved: no new date is asked — the project office is alerted, and its
      // reason / plan will be passed on to the engineer
      rec(out, s, { category: o.category, field: 'follow_up_not_resolved', value: o.description, itemId: String(o._id), previousValue: o.dueDate ? iso(o.dueDate) : undefined, flags: ['escalation'] },
        `Not resolved${o.dueDate ? ` by ${fmt(o.dueDate)}` : ''}: ${o.description} — escalated to the project office`);
      out.ops.push({ op: 'updateOpenItem', id: String(o._id), set: { escalate: true, awaitingOffice: true, escalatedAt: iso(c.now), lastAskedAt: iso(c.now) }, push: { text: `Not resolved${o.dueDate ? ` by ${fmt(o.dueDate)}` : ''} (engineer: "${t.trim()}") — escalated to the project office` } });
      s.recapNext = `Sorry that "${short}" is still not resolved. I have informed the project office; as soon as they reply with the reason or a plan, I will pass it on to you.`;
      return null;
    }
    if (s.retries++ < 1) return { phase: 'oi_check', text: `Please answer yes or no: has "${o.description.length > 60 ? `${o.description.slice(0, 57)}…` : o.description}" been resolved?` };
    rec(out, s, { category: o.category, field: 'follow_up_status', value: t.trim(), confirmation: 'verify', flags: ['gap'] }, `Unclear status: ${o.description}`);
    return null;
  }
  if (s.phase === 'oi_new') return followUpDate(o, s, c, X.extractDate(t, new Date(c.now)), t, out);
  return null;
}

/** A follow-up item is still open: the new date is saved; a later date with no reason gets "why?". */
function followUpDate(o, s, c, d, t, out) {
  const escalate = (o.postponeCount || 0) + 1 >= 2;
  const flags = [...(d ? [] : ['gap']), ...(escalate ? ['escalation'] : [])];
  rec(out, s, { category: o.category, field: 'follow_up_postponed', value: d ? iso(d.date) : t.trim(), previousValue: iso(o.dueDate), kind: 'forecast', flags },
    `Still open: ${o.description} — new date ${d ? fmt(d.date) : 'not given'}${escalate ? ' (postponed again, escalate)' : ''}`);
  out.ops.push({ op: 'updateOpenItem', id: String(o._id), set: { ...(d ? { dueDate: iso(d.date) } : {}), escalate }, inc: { postponeCount: 1 }, push: { text: t.trim() } });
  if (!d || !o.dueDate || hasReason(t)) return null;
  const short = o.description.length > 60 ? `${o.description.slice(0, 57)}…` : o.description;
  return slipAsk(s, { kind: 'followup', pr: { date: o.dueDate, moves: o.postponeCount || 0 }, newDate: d.date, label: short, intro: `"${short}" was expected by ${fmt(o.dueDate)}.` });
}

function milestoneStep(item, s, c, t, out) {
  const m = byId(c.milestones, item.ref);
  if (!m) return null;
  const base = new Date(m.revisedDate || m.plannedDate);
  const now = new Date(c.now);
  const d = X.extractDate(t, now);
  if (s.phase === 'ms_check') {
    if (d && !d.relative && X.startOfDay(d.date).getTime() !== X.startOfDay(base).getTime()) {
      s.ctx.claimed = iso(d.date);
      return { phase: 'ms_confirm', text: `As per the project record, ${m.name} is planned for ${fmt(base)}. You mentioned ${fmt(d.date)}. Please confirm the revised date and the reason for the change.` };
    }
    if (X.isOnTrack(t) || (X.yesNo(t) === true && !X.mentionsDelay(t))) {
      rec(out, s, { category: 'milestone', activity: m.name, field: 'on_track', value: iso(base), kind: 'forecast' }, `${m.name}: on track for ${fmt(base)}`);
      out.ops.push({ op: 'updateMilestone', id: String(m._id), set: { status: 'on_track' }, history: { status: 'on_track', note: t.trim(), confirmation: 'unconfirmed' } });
      return null;
    }
    return { phase: 'ms_revised', text: `What is the expected revised date for ${m.name}, and the reason for the delay?` };
  }
  // ms_confirm / ms_revised
  const days = X.extractDays(t);
  const revised = d && !d.relative ? d.date : days != null ? X.addDays(base, days) : s.ctx.claimed ? new Date(s.ctx.claimed) : null;
  const conflict = s.phase === 'ms_confirm';
  rec(out, s, {
    category: 'milestone', activity: m.name, field: 'revised_date', value: revised ? iso(revised) : t.trim(), previousValue: iso(base), kind: 'forecast',
    confirmation: conflict ? 'verify' : 'unconfirmed', flags: [...(conflict ? ['conflict'] : []), ...(revised ? [] : ['gap'])],
  }, `${m.name}: revised to ${revised ? fmt(revised) : 'date not given'} from ${fmt(base)} — ${t.trim()}`);
  out.ops.push({ op: 'updateMilestone', id: String(m._id), set: { ...(revised ? { revisedDate: iso(revised) } : {}), status: 'at_risk', delayReason: t.trim() }, history: { revisedDate: iso(revised), status: 'at_risk', note: t.trim(), confirmation: conflict ? 'verify' : 'unconfirmed' } });
  return null;
}

function checkStep(item, s, c, t, out) {
  const ck = CHECKS[item.key];
  if (s.phase.startsWith('is_')) {
    const r = issueStep(s, c, t, out);
    return r === 'END' ? null : r;
  }
  if (s.phase === 'ck_ask' || s.phase === 'ck_detail') {
    if (X.isNothing(t)) {
      rec(out, s, { category: item.key === 'combined' ? 'check' : item.key, field: 'check', value: 'no issue reported' }, `${ck.label}: no issue reported`);
      return null;
    }
    if (s.phase === 'ck_ask' && X.yesNo(t) === true && t.trim().split(/\s+/).length <= 3) {
      return { phase: 'ck_detail', text: item.key === 'combined' ? 'Please tell me briefly what the issue is.' : `Please describe the ${ck.label.toLowerCase()} issue.` };
    }
    let category = item.key;
    if (category === 'combined') {
      const cats = getReasons(t, out).filter((x) => ['material', 'manpower', 'machinery', 'quality', 'safety', 'drawing', 'approval'].includes(x));
      category = cats[0] || 'other';
    }
    const label = category === 'other' ? 'Other' : CHECKS[category]?.label || category[0].toUpperCase() + category.slice(1);
    rec(out, s, { category, field: 'issue', value: t.trim(), confirmation: category === 'safety' ? 'verify' : 'unconfirmed' }, `${label} issue: ${t.trim()}`);
    const bi = beginIssue(s, category, t, null, null);
    return bi.reuse ? null : bi;
  }
  return null;
}

function planStep(item, s, c, t, out) {
  if (bare(t) && s.retries++ < 1) return { phase: 'pl_ask', text: 'Please tell me briefly which activities are planned for tomorrow (for example "complete shuttering, start reinforcement").' };
  rec(out, s, { category: 'plan', field: 'next_day_plan', value: t.trim(), kind: 'forecast' }, `Tomorrow's plan: ${t.trim()}`);
  return null;
}

const HANDLERS = { workItem: workItemStep, openItem: openItemStep, milestone: milestoneStep, check: checkStep, plan: planStep };

/* ------------------------------------------------------------------ */
/* "Not sure" / "pata nahi" / "skip": a normal answer, never an error   */
/* ------------------------------------------------------------------ */
const SKIP_RE = /^\s*(skip|pass|later|baad (mein|me)( (batata|bataunga|bata dunga))?( hu| hoon| hun)?|abhi nahi( pata)?)\s*[.!]?\s*$/i;
function unsureKind(t) {
  const x = String(t || '').trim();
  if (!x) return null;
  if (SKIP_RE.test(x)) return 'skip';
  if (/\d/.test(x) || x.split(/\s+/).length > 7) return null;
  const nx = X.normalizeText(x);
  if (X.isUnknown(x) || /\b(no idea|can'?t say|cannot say|not confirmed|unsure|idea nahi|confirm nahi|maloom nahi|malum nahi|pakka nahi|sure nahi|pata nahi)\b/i.test(nx)) return 'unsure';
  return null;
}

const QTY_PHASES = ['q_progress', 'q_clarify', 'q_conflict', 'q_over', 'q_high'];
const DATE_PHASES = ['q_equip_eta', 'q_mp_eta', 'q_recovery', 'is_eta', 'wi_target_new', 'oi_new', 'ms_revised', 'ms_confirm', 'wi_impact_amt'];

/**
 * An expected date that has already passed ("20 Sep" on 7 Dec) is not taken: the engineer cannot close a
 * question with a date that is over. Up to a week back it is likely a slip: the new date is asked, nothing more.
 * More than a week back: "Do you mean 20 Sep 2027 (next year)?" and, for a date that far, the reason is asked
 * (taken from the same reply when it is there). Once there is a date from today on, the question it answered
 * goes on as if that date had been said.
 * Returns { next } (what the step handler returns) when it took the turn, else null.
 */
/**
 * "no, it's 678" right after a figure was taken: the engineer corrects that figure, it is not the answer to
 * the question now asked (for example tomorrow's production). Only a short reply that is a number and
 * correction words ("no", "sorry", "actually", "galat", "it's", "not 674", "I mean"); anything more
 * ("no labour, only 2 came") is an answer. The figure is taken again from where it was before, the earlier
 * line of the summary is replaced, and the questions go on from the corrected figure.
 * Returns { next } when it took the turn, else null.
 */
// "no …" / "nahi …" at the start: a correction only when nothing but the figure follows ("no its 678")
const CORR_START = /^\s*(no+|nahi|nahin|nai|nope|wait|oops|arre)\b/i;
// clearly a correction of what was said before ("sorry i want to say 678", "galti se 0 likha, 678 hai")
const CORR_STRONG = /\b(sorry|actually|galat|galti|wrong|mistake|mistakenly|by mistake|correction|correct (one|figure|total|number|answer|value) is|i mean|i meant|meant|matlab|want(ed)? to (say|tell|write|type)|wanted to|should (be|have been)|it was|previous (answer|figure|one)|pehle wala|last answer|bolna (chahta|chahti|tha)|kehna (chahta|chahti|tha)|not\s+\d+)\b/i;
const CORR_FILLER = /\b(no+|nahi|nahin|nai|nope|sorry|actually|galat|galti|wrong|mistake|mistakenly|by|wait|oops|arre|correction|correct|corrected|sahi|it'?s|it|is|was|were|tha|thi|hai|he|h|the|a|figure|number|value|answer|total|today|aaj|so far|ab tak|i|mean|meant|matlab|mera|my|not|bola|likha|bolna|kehna|chahta|chahti|want|wanted|to|say|said|tell|told|write|wrote|written|type|typed|should|be|have|been|previous|earlier|last|pehle|wala|wali|se|ko|kar|do|karo|please|pls|ji|sir|one|of|that|this|for|in|actual|actually|completed|done|hua|hue|ho|gaya|gaye)\b/gi;
// a reply about tomorrow (the question now asked) is that answer, not a correction
const TOMORROW_WORDS = /\b(tomorrow|kal|next day|agle din|tmrw|tmr)\b/i;
/** The figure a reply corrects to, when it is a correction of the figure taken before ({ value, kind }), else null. */
function correctionFigure(c, t, lq) {
  if (!lq || !/\d/.test(t)) return null;
  const strong = CORR_STRONG.test(t);
  if (!strong && !CORR_START.test(t)) return null;
  if (TOMORROW_WORDS.test(t)) return null;
  if (X.extractDate(t, new Date(c.now))?.relative === false && !/^\D*\d+\D*$/.test(t)) return null; // "no, 12 Dec": a date, not a figure
  const w = byId(c.workItems, lq.wId);
  if (!w || !isQty(w)) return null;
  // a reason, a material or a blocker in the reply: it answers the question asked ("no labour, only 2 came")
  if (X.classifyReason(t).length || X.findMaterials(t).length || X.explainsNoWork(t)) return null;
  const unit = unitOf(w);
  const rest = X.normalizeText(t).replace(/\d[\d,.]*/g, ' ').replace(CORR_FILLER, ' ')
    .replace(/\b(cum|m3|sqm|m2|mt|tonnes?|tons?|piles?|rmt|kgs?|bags?|nos|numbers?)\b/gi, ' ')
    .replace(/[^a-zऀ-ॿ]+/g, ' ').trim();
  const left = rest ? rest.split(/\s+/).length : 0;
  if (left > (strong ? 2 : 0)) return null;
  const nums = (t.match(/\d[\d,]*(\.\d+)?/g) || []).map((x) => Number(x.replace(/,/g, '')));
  // "678 not 674": the figure before "not"; otherwise the last one ("I said 0 by mistake, it is 678")
  const notM = t.match(/(\d[\d,]*(?:\.\d+)?)\s*,?\s*(?:not|nahi)\s+\d/i);
  const value = notM ? Number(notM[1].replace(/,/g, '')) : nums[nums.length - 1];
  if (!Number.isFinite(value) || value === lq.value) return null;
  const kind = /\b(today|aaj)\b/i.test(t) ? 'daily' : /\b(total|so far|ab tak)\b/i.test(t) ? 'cumulative' : lq.kind;
  return { value, kind, w, unit };
}

/** The open figure that "no, it's …" can still correct in this state (see replyOnce). */
function lastQtyOf(s) {
  return s && s.lastQty && (s.lastQty.idx === s.idx || !s.lastQty.turns) ? s.lastQty : null;
}

/** Will this reply be taken as a correction of the figure just given? (the AI layer leaves such a reply to the engine) */
function isCorrection(state, c, text) {
  try { return Boolean(correctionFigure(c, String(text || ''), lastQtyOf(state))); } catch { return false; }
}

function correctionTurn(s, c, t, out, lq) {
  const f = correctionFigure(c, t, lq);
  if (!f) return null;
  const { value, kind, w, unit } = f;

  // back to how it was before the figure was taken, then take the corrected one
  const here = { idx: s.idx, cur: s.cur, ctx: s.ctx, phase: s.phase, question: s.lastQuestion };
  const sameItem = here.idx === lq.idx;
  s.summary.splice(lq.summaryAt);
  s.cur = lq.cur;
  s.ctx = clone(lq.ctx);
  rec(out, s, { category: 'progress', activity: w.activity, field: 'quantity_correction', value, previousValue: lq.value, unit, kind: 'note', confirmation: 'verify', flags: ['correction'] },
    null);
  const before = { ...w, completedQuantity: lq.prev, lastDailyQuantity: lq.lastDaily, lastUpdateAt: lq.lastUpdateAt };
  const next = applyQuantity(before, s, c, out, value, kind);
  const said = `Corrected — ${n(value)} ${unit}${kind === 'daily' ? ' today' : ' in total'} (earlier noted ${n(lq.value)}).`;
  if (sameItem) return { next: next ? { ...next, prefix: [said, next.prefix].filter(Boolean).join(' ') } : null, said };
  // the activity was already done with: its figure is corrected, and the question now open is asked again
  s.idx = here.idx; s.cur = here.cur; s.ctx = here.ctx;
  return { next: { phase: here.phase, text: here.question, prefix: said } };
}

const PAST_GRACE_DAYS = 7;
const keyDate = (k) => new Date(`${k}T12:00:00Z`);
const fmtY = (k) => keyDate(k).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const fmtK = (k) => keyDate(k).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const NEXT_YEAR_RE = /\b(next year|agle saal|agle sal|agla saal|next yr|coming year)\b/i;
/** Words left once yes/no, the date and filler are taken out: enough of them is a reason. */
function reasonIn(t) {
  const rest = X.normalizeText(t)
    .replace(/\b\d{1,4}([\/.-]\d{1,4}){0,2}\b/g, ' ')
    .replace(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\b/g, ' ')
    .replace(/\b(yes|yeah|haan|han|ha|ji|ok|okay|correct|right|sahi|theek|thik|no|nahi|next year|agle saal|agle sal|year|saal|the|i|mean|it|is|will|be|by|on|of|ka|ki|ke|hai|h|tak|so|because|kyunki|reason|wajah)\b/g, ' ')
    .replace(/[^a-z\u0900-\u097f]+/g, ' ').trim();
  return rest.split(/\s+/).filter((x) => x.length > 1).length >= 3;
}
function pastDateTurn(s, c, t, out, item) {
  const now = new Date(c.now);
  const today = P.dayKey(now);
  const w = item.type === 'workItem' ? byId(c.workItems, item.ref) : null;
  const what = w ? (w._label || w.activity) : 'Date';
  const resume = (text) => { const p = s.past; delete s.past; s.phase = p.phase; return { next: HANDLERS[item.type](item, s, c, text, out) }; };
  const noteReason = (reason, use) => {
    rec(out, s, { category: 'delay', activity: w?.activity, field: 'date_reason', value: reason.trim(), kind: 'note', confirmation: 'verify' },
      `${what}: expected only by ${fmtY(use)} — reason: ${reason.trim()}`);
    if (s.ctx && !s.ctx.reasonText) s.ctx.reasonText = reason.trim();
    if (w) {
      touchPU(s, out, w, { delayReason: reason.trim(), delayCategory: X.classifyReason(reason)[0] || 'other' });
      out.ops.push({ op: 'updateWorkItem', id: String(w._id), set: { lastDelayReason: reason.trim() } });
    }
  };
  // a date from today on is settled: the reason is asked for a far-off one, then the question goes on
  const settle = (use, reasonText) => {
    const p = s.past;
    if (!p.far || P.daysApart(today, use) <= PAST_GRACE_DAYS) return resume(use);
    if (reasonText && reasonIn(reasonText)) { noteReason(reasonText, use); return resume(use); }
    p.use = use;
    return { next: { phase: 'date_past_reason', text: `Noted, ${fmtY(use)}. What is the reason it will take until then?` } };
  };

  if (s.phase === 'date_past_reason' && s.past) {
    noteReason(t, s.past.use);
    return resume(s.past.use);
  }
  if (s.phase === 'date_past' && s.past) {
    const p = s.past;
    const d = X.extractDate(t, now);
    const dk = d && P.dayKey(d.date);
    const again = (text) => {
      if (p.tries >= 2) {
        rec(out, s, { category: 'progress', activity: w?.activity, field: 'date_not_valid', value: t, kind: 'note', confirmation: 'verify', flags: ['gap'] },
          `${what}: no valid date given (${p.said} had already passed)`);
        return resume('date not clear');
      }
      p.tries += 1;
      return { next: { phase: 'date_past', text } };
    };
    if (dk && dk < today) {
      if (P.daysApart(dk, today) > PAST_GRACE_DAYS) {
        const ny = new Date(d.date); ny.setFullYear(ny.getFullYear() + 1);
        if (P.dayKey(ny) >= today) { p.far = true; p.nextYear = P.dayKey(ny); return again(`${fmtK(dk)} has also passed — today is ${fmtK(today)}. Do you mean ${fmtY(p.nextYear)} (next year)? If not, please tell me a date from today onwards.`); }
      }
      return again(`${fmtK(dk)} has also passed — today is ${fmtK(today)}. Please tell me a date from today onwards.`);
    }
    if (dk) return settle(dk, t);
    if (p.nextYear && (X.yesNo(t) === true || NEXT_YEAR_RE.test(t))) return settle(p.nextYear, t);
    return again('Please tell me the correct expected date, from today onwards.');
  }
  if (!DATE_PHASES.includes(s.phase)) return null;
  const d = X.extractDate(t, now);
  if (!d) return null;
  const dk = P.dayKey(d.date);
  if (dk >= today) return null;
  const ago = P.daysApart(dk, today);
  const far = ago > PAST_GRACE_DAYS;
  const ny = new Date(d.date); ny.setFullYear(ny.getFullYear() + 1);
  const nextYear = far ? P.dayKey(ny) : null;
  s.past = { phase: s.phase, said: fmtY(dk), far, nextYear: nextYear && nextYear >= today ? nextYear : null, tries: 0 };
  rec(out, s, { category: 'note', activity: w?.activity, field: 'past_date_given', value: t, kind: 'note', confirmation: 'verify', flags: ['gap'] },
    `${what}: a date that had already passed was given (${fmtY(dk)}) — asked again`);
  const head = `${fmtK(dk)} has already passed — today is ${fmtK(today)}.`;
  if (!far) return { next: { phase: 'date_past', text: `${head} What is the new expected date?` } };
  if (!s.past.nextYear) return { next: { phase: 'date_past', text: `${head} Please tell me the correct expected date, and the reason it will take that long.` } };
  return { next: { phase: 'date_past', text: `${head} Do you mean ${fmtY(s.past.nextYear)} (next year)? If yes, please also tell me the reason it will take that long; if not, tell me the correct date.` } };
}

/**
 * Handles an unsure answer for the current question. Returns { result, prefix } where result is
 * what a step handler returns (next question, or null to move to the next topic), or null when
 * the normal handler should process the answer.
 */
function handleUnsure(s, c, t, out, kind) {
  const item = s.agenda[s.idx];
  const ph = s.phase;
  const w = item.type === 'workItem' ? byId(c.workItems, item.ref) : null;
  const key = `${s.idx}:${ph}`;
  const second = kind === 'skip' || s.unsureAt === key;
  s.unsureAt = key;
  const gap = (field, summary, extra = {}) => rec(out, s, { category: 'progress', activity: w?.activity, field, value: 'not sure', confirmation: 'verify', flags: ['gap'], ...extra }, summary);

  if (w && (QTY_PHASES.includes(ph) || ['wi_progress', 'wi_conflict'].includes(ph))) {
    const qty = QTY_PHASES.includes(ph);
    if (!second) {
      s.retries = Math.max(s.retries, 1);
      const what = qty ? `about how many ${unitOf(w)} of ${w.activity} were completed today` : `roughly what percentage of ${w.activity} is complete now`;
      return { result: { phase: ph, text: `No problem. An approximate figure is fine: ${what}? If you can't say right now, reply "skip" and I'll mark it as pending.` } };
    }
    gap('progress', `${w._label || w.activity}: today's progress not reported (engineer not sure)`);
    return { result: null, prefix: `Okay, I've marked today's progress for ${w.activity} as pending. The project office will follow up.` };
  }
  if (w && ['q_reason', 'wi_reason'].includes(ph)) {
    if (!second) {
      s.ctx.askedWhy = true;
      return { result: { phase: ph, text: 'Okay. Was it mainly due to machinery, manpower, material, weather, drawings, or something else?' } };
    }
    const text = 'Reason not known yet (engineer not sure)';
    gap('delay_reason', `${w._label || w.activity}: reason for the shortfall not known yet`, { category: 'delay' });
    touchPU(s, out, w, { delayReason: text, delayCategory: 'other', delayed: true });
    return { result: ph === 'q_reason' ? afterReason(w, s, c) : targetQ(w, s, c), prefix: "Okay, I've noted that the reason isn't known yet." };
  }
  if (ph === 'slip_why') {
    const sl = s.ctx.slip || {};
    rec(out, s, { category: 'delay', activity: w ? w.activity : undefined, field: sl.kind === 'tomorrow' ? 'promise_missed_reason' : 'date_moved_reason', value: 'not known yet (engineer not sure)', confirmation: 'verify', flags: ['gap', 'needs_verification'] },
      `${sl.label || 'Date'}: ${sl.kind === 'tomorrow' ? 'reason for doing less than promised' : `reason for moving the date ${fmt(sl.from)} → ${fmt(sl.to)}`} not known yet`);
    s.ctx.slip = null;
    return { result: sl.next || null, prefix: "Okay, I've noted that the reason isn't known yet. The project office will follow up." };
  }
  if (ph === 'oi_check') {
    const o = byId(c.openItems, item.ref);
    rec(out, s, { category: o?.category || 'other', field: 'follow_up_status', value: 'not sure', confirmation: 'verify', flags: ['gap'] }, `Still open (status not confirmed): ${o?.description || ''}`);
    return { result: null, prefix: "No problem. I'll keep it open and check again in the next update." };
  }
  if (w && ph === 'q_equip_status') {
    const name = s.ctx.equipment || 'machine';
    rec(out, s, { category: 'machinery', activity: w.activity, field: 'equipment_status', value: `${name}: status not confirmed`, confirmation: 'verify', flags: ['gap'] }, `${name}: status not confirmed`);
    return { result: afterReason(w, s, c), prefix: `Okay, I'll note the ${name} status as not confirmed.` };
  }
  if (w && ph === 'q_mp_count') {
    s.ctx.workers = null;
    gap('additional_workers', `${w._label || w.activity}: number of additional workers to be confirmed`, { category: 'manpower' });
    return { result: { phase: 'q_mp_eta', text: 'By when will the additional workers be available?' }, prefix: "Okay, I'll note the number of workers as to be confirmed." };
  }
  if (['wi_target_check', 'wi_impact', 'ms_check', 'wi_alt'].includes(ph)) {
    gap(ph === 'ms_check' ? 'milestone_status' : 'forecast', `${w?.activity || 'Milestone'}: not confirmed by the engineer`, { activity: w?.activity });
    return { result: null, prefix: "Okay, I'll note that as not confirmed yet." };
  }
  if (ph === 'ck_ask' || ph === 'ck_detail') {
    rec(out, s, { category: 'check', field: 'check', value: 'not sure' }, 'Other site issues: engineer not sure');
    return { result: null, prefix: 'Okay, no specific issue noted. If you notice anything later, message the project office.' };
  }
  if (ph === 'pl_ask') {
    rec(out, s, { category: 'plan', field: 'next_day_plan', value: 'not decided yet', kind: 'forecast', flags: ['gap'] }, "Tomorrow's plan: not decided yet");
    return { result: null, prefix: "Okay, I'll note that tomorrow's plan isn't decided yet." };
  }
  // dates, quantities for tomorrow, names and the issue details: the normal handler records the gap; skip its re-ask
  s.retries = Math.max(s.retries, 1);
  const prefix = DATE_PHASES.includes(ph) ? "Okay, I'll note that the date isn't confirmed yet."
    : ph === 'q_tomorrow' ? "Okay, tomorrow's figure isn't confirmed; the planned target stays as the reference."
      : ['is_resp', 'q_equip_resp'].includes(ph) ? "Okay, I'll mark the responsible person as to be decided."
        : "Okay, I'll note that as not confirmed yet.";
  return { result: undefined, prefix };
}

/* ------------------------------------------------------------------ */
/* Main entry: process one answer                                      */
/* ------------------------------------------------------------------ */
/* ------------------------------------------------------------------ */
/* Engineer-led update: the engineer reports in their own words and    */
/* the AI replies like the project office, asking only what is missing */
/* ------------------------------------------------------------------ */
const openActivities = (c) => (c.workItems || []).filter((w) => !['completed', 'on_hold'].includes(w.status));

function openPrompt(c) {
  const day = P.dayKey(c.now);
  const acts = openActivities(c);
  const lines = acts.map((w) => {
    if (!isQty(w)) return `• ${w.activity}${locOf(w)}: ${n(w.progress || 0)}% done`;
    const target = P.targetFor(w, day, c.workingDays);
    return `• ${w.activity}${locOf(w)}: ${n(Number(w.completedQuantity) || 0)} of ${n(w.quantity)} ${unitOf(w)} done${target ? `, today's target ${n(target)} ${unitOf(w)}` : ''}`;
  });
  const q = acts.find(isQty);
  const groups = byPlace(acts);
  if (groups.length > 1) {
    // floor by floor: what is open on each floor, and how much was done there today
    const line = (w) => {
      if (!isQty(w)) return `${w.activity} ${n(w.progress || 0)}% done`;
      const target = P.targetFor(w, day, c.workingDays);
      return `${w.activity} ${n(Number(w.completedQuantity) || 0)} of ${n(w.quantity)} ${unitOf(w)} done${target ? ` (today's target ${n(target)})` : ''}`;
    };
    const block = groups.map((g) => `${g.key || 'Site'}: ${g.acts.map(line).join('; ')}`).join('\n');
    const g0 = groups[0];
    const g1 = groups[1];
    const ex = (g, i) => `${(g.floor || g.key).toLowerCase()} ${g.acts[0].activity.toLowerCase()} ${isQty(g.acts[0]) ? `${[12, 8][i]} ${unitOf(g.acts[0])}` : `${[40, 25][i]}%`}`;
    return `Your work, floor by floor:\n${block}\n\nTell me how much was done today on each floor, for example: "${ex(g0, 0)}; ${ex(g1, 1)}". If all the work on a floor is complete, just say "${(g0.floor || g0.key).toLowerCase()} complete" — that floor will not be asked about again.`;
  }
  const example = q ? `${q.activity} ${Math.max(1, (P.targetFor(q, day, c.workingDays) || 10) - 5)} ${unitOf(q)} today, one machine was under maintenance` : `${acts[0].activity} is now 60% done`;
  return `Your activities:\n${lines.join('\n')}\n\nTell me today's progress in your own words, for example: "${example}". You can cover all activities in one message or go one by one.`;
}

const GENERIC_WORDS = new Set(['work', 'works', 'the', 'and', 'for', 'with', 'floor', 'level', 'block', 'tower', 'site', 'total', 'activity']);
const wordsOf = (x) => X.normalizeText(String(x || '')).toLowerCase().split(/[^a-z0-9\u0900-\u097f]+/).filter(Boolean);
const tokensOf = (name) => wordsOf(name).filter((x) => x.length >= 3 && !GENERIC_WORDS.has(x));
const sameStem = (a, b) => a === b || (a.length >= 4 && b.length >= 4 && (a.startsWith(b) || b.startsWith(a)));

const ws0 = (cl) => wordsOf(cl);
/** Splits a free-text update into what was said about each activity: progress, reason, tomorrow. */
function parseFreeUpdate(text, acts) {
  if (!acts.length) return {};
  const tokens = acts.map((w) => wordsOf(w.activity).filter((x) => x.length >= 3 && !GENERIC_WORDS.has(x)));
  const freq = {};
  tokens.flat().forEach((tk) => { freq[tk] = (freq[tk] || 0) + 1; });
  const clauses = String(text).split(/[.;\n|]+|,\s*|\s+(?:and|aur|but|lekin|also|plus)\s+/i).map((x) => x.trim()).filter(Boolean);
  const res = {};
  let current = acts.length === 1 ? acts[0] : null;
  let order = 0;
  const floors = [...new Set(acts.map(floorOfW).filter(Boolean))];
  let floorNow = null; // the floor last named: "ground floor brickwork 20%, plastering 5%"
  for (const cl of clauses) {
    const named = floors.length > 1 ? R.floorsNamed(X.normalizeText(cl).toLowerCase(), floors).map((h) => h.floor) : [];
    if (named.length) floorNow = named[named.length - 1];
    // "<floor> complete": every open activity on that floor
    const done = floorsCompleteIn(cl, acts);
    const nameHit = acts.some((w, i) => tokens[i].some((tk) => ws0(cl).some((x) => sameStem(x, tk))));
    if (done.length && !nameHit) {
      for (const w of acts.filter((a) => done.includes(floorOfW(a)))) {
        const r = (res[String(w._id)] = res[String(w._id)] || { order: order++ });
        r.progress = completeText(w);
        r.floorComplete = true;
      }
      continue;
    }
    const ws = wordsOf(cl);
    let best = null;
    let bestScore = 0;
    acts.forEach((w, i) => {
      let score = 0;
      if (floorNow && floors.length > 1) { if (floorOfW(w) !== floorNow) return; score += 0.5; }
      for (const tk of tokens[i]) if (ws.some((x) => sameStem(x, tk))) score += freq[tk] > 1 ? 1 : 2;
      const own = isQty(w) ? canonicalUnit(unitOf(w)) : null;
      if (own && UNIT_WORDS[own].test(cl)) score += 2;
      if (score > bestScore) { best = w; bestScore = score; }
    });
    let w = bestScore > 0.5 ? best : current;
    // a floor named without an activity name: the only open activity there, or the same activity as before on that floor
    if (floorNow && floors.length > 1 && (!w || floorOfW(w) !== floorNow)) {
      const there = acts.filter((a) => floorOfW(a) === floorNow);
      w = there.length === 1 ? there[0] : there.find((a) => current && a.activity === current.activity) || (bestScore > 0 ? best : null);
    }
    if (!w) continue;
    current = w;
    const r = (res[String(w._id)] = res[String(w._id)] || { order: order++ });
    const workersOnly = workersMentioned(cl) != null && !(isQty(w) && canonicalUnit(unitOf(w)) && UNIT_WORDS[canonicalUnit(unitOf(w))].test(cl));
    const hasNumber = !workersOnly && (isQty(w) ? Boolean(X.extractQuantity(cl)) : X.extractPercent(cl, { bareNumber: true }) != null);
    const forTomorrow = hasNumber && /\b(tomorrow|kal|agle din|next day)\b/i.test(X.normalizeText(cl)) && !/\b(today|aaj)\b/i.test(cl);
    if (forTomorrow) r.tomorrow = r.tomorrow || cl;
    else if (hasNumber && !r.progress) r.progress = cl;
    if (X.classifyReason(cl).length || workersMentioned(cl) != null || /\b(because|due to|kyunki|kyonki|wajah|reason)\b/i.test(cl)) {
      const part = reasonPart(cl);
      r.reason = r.reason ? `${r.reason}, ${part}` : part;
    }
  }
  for (const k of Object.keys(res)) if (!res[k].progress && !res[k].reason && !res[k].tomorrow) delete res[k];
  return res;
}

const WORKER_WORDS = '(?:more\\s+|additional\\s+|extra\\s+)?(?:log|logo|logon|people|persons?|workers?|labou?rs?|labourers?|majdoor|mazdoor|aadmi|helpers?|masons?|carpenters?|fitters?|bar\\s?benders?|welders?|operators?)';
/** "4 log chahiye", "need 6 more workers": the number that goes with a worker word. */
function workersMentioned(text) {
  const x = X.normalizeText(String(text || ''));
  const m = x.match(new RegExp(`(\\d+)\\s*${WORKER_WORDS}\\b`, 'i'));
  return m ? Number(m[1]) : null;
}
/** The reason part of "18 piles hue kyunki labour kam tha" -> "labour kam tha". */
function reasonPart(cl) {
  const m = String(cl).match(/\b(?:because(?: of)?|due to|kyunki|kyonki|kyuki|since|as|ki wajah se|wajah se|reason(?: is| was)?:?)\s+(.+)$/i);
  return (m ? m[1] : cl).trim();
}

const PREFILL_FOR = { q_progress: 'progress', wi_progress: 'progress', q_reason: 'reason', wi_reason: 'reason', q_tomorrow: 'tomorrow' };

/** What the AI understood from the engineer's own words, said back like a project manager would. */
function understood(s, c, ids) {
  return ids.map((id) => {
    const w = byId(c.workItems, id);
    const u = s.pu[id];
    if (!w || !u) return null;
    if (!isQty(w)) return u.currentPercent != null ? `${w._label || w.activity} is now ${n(u.currentPercent)}% complete` : null;
    if (u.todayQuantity == null) return null;
    const unit = unitOf(w);
    let x = `${w._label || w.activity}: ${n(u.todayQuantity)} ${unit} today`;
    if (u.plannedTarget) x += u.shortfall > 0 ? ` against the target of ${n(u.plannedTarget)} (${n(u.shortfall)} short)` : u.shortfall < 0 ? `, ${n(-u.shortfall)} above the target of ${n(u.plannedTarget)}` : ', target met';
    if (u.delayReason) x += `; reason noted: ${u.delayReason.replace(/[.\s]+$/, '')}`;
    return x;
  }).filter(Boolean);
}

/** Answers the current question from the engineer's earlier free-text update, as long as it covers it. */
function feedPrefill(r, c) {
  const fed = new Set();
  for (let guard = 0; guard < 12 && !r.done && r.state.mode === 'agenda'; guard++) {
    const st = r.state;
    const item = st.agenda[st.idx];
    const key = PREFILL_FOR[st.phase];
    const pre = item && item.type === 'workItem' && key ? st.prefill?.[item.ref] : null;
    if (!pre || !pre[key]) break;
    const text = pre[key];
    pre[key] = null; // used once
    const next = replyOnce(st, c, text, {});
    fed.add(item.ref);
    r = { ...next, records: [...r.records, ...next.records], ops: [...r.ops, ...next.ops] };
  }
  return { r, fed: [...fed] };
}

function reply(state, c, answer, opts = {}) {
  labelWorkItems(c);
  return require('./repeatGuard').guard(state, replyGuarded(state, c, answer, opts), (st) => replyGuarded(st, c, 'skip', opts));
}

/* ------------------------------------------------------------------ */
/* Never ask for what was already said: a date given early in a thread  */
/* ("9 more workers chahiye, kal subah tak") answers its "by when?"     */
/* ------------------------------------------------------------------ */
const THREAD_PHASES = /^(q_reason|wi_reason|q_mp_count|q_equip_status|is_which|is_qty|is_mp|is_mc|ck_ask|ck_detail)$/;
const CARRY_TO = new Set(['q_mp_eta', 'q_equip_eta', 'is_eta']);
/** A date in the future the engineer said ("kal subah tak", "by next Monday"); not "kal 30 tha" (yesterday). */
function futureDateIn(t, c) {
  const x = String(t || '');
  if (/\b(tha|thi|the|was|were|yesterday|kal tha|kal thi|last)\b/i.test(x)) return null;
  const d = X.extractDate(t, new Date(c.now));
  if (!d) return null;
  const k = dayDiff(c.now, d.date);
  // "aaj" / "today" is usually about what happened today; only "aaj shaam tak" / "by today" is a date to keep
  return k >= 1 || (k === 0 && /\b(tak|by|till|until|before)\b/i.test(x)) ? d : null;
}
function carryDates(before, r, c, answer) {
  if (r.done || !r.state || r.state.mode !== 'agenda') return r;
  // the answer to a thread question also said when: keep it for the "when?" question of the same item
  if (THREAD_PHASES.test(String(before.phase || '')) && r.state.idx === before.idx && !r.state.ctx.carryDate && futureDateIn(answer, c)) r.state.ctx.carryDate = answer;
  for (let guard = 0; guard < 2 && !r.done && r.state.mode === 'agenda' && CARRY_TO.has(r.state.phase) && r.state.ctx.carryDate; guard++) {
    const text = r.state.ctx.carryDate;
    r.state.ctx.carryDate = null;
    const next = replyOnce(r.state, c, text, {});
    r = { ...next, records: [...r.records, ...next.records], ops: [...r.ops, ...next.ops] };
  }
  return r;
}

function replyGuarded(state, c, answer, opts = {}) {
  state = repairState(clone(state));
  if (state.mode === 'open') return openReply(state, c, answer);
  const more = takeInMore(state, c, answer);
  if (more?.reask) return more.reask;
  const first = carryDates(state, replyOnce(state, c, more?.answer || answer, opts), c, more?.answer || answer);
  const { r, fed } = feedPrefill(first, c);
  if (more?.note) {
    if (!r.done) r.message = `${more.note} ${tidyAfterAck(r.message)}`;
    return r;
  }
  if (fed.length) {
    const said = understood(r.state, c, fed);
    if (said.length && !r.done) r.message = `Noted from your update: ${said.join('; ')}. ${tidyAfterAck(r.message)}`;
  }
  return r;
}

/**
 * Puts these activities next in the call (also ones asked earlier), right after the current question (where 'after')
 * or before it (where 'before': they are taken now, then the current question is asked again).
 */
function queueActivities(s, ids, where = 'after') {
  const set = new Set(ids.map(String));
  const curItem = s.agenda[s.idx];
  const before = s.agenda.slice(0, s.idx).filter((it) => !(it.type === 'workItem' && set.has(it.ref)));
  const after = s.agenda.slice(s.idx + 1).filter((it) => !(it.type === 'workItem' && set.has(it.ref)));
  const items = [...set].map((ref) => ({ type: 'workItem', ref }));
  s.agenda = where === 'after' ? [...before, curItem, ...items, ...after] : [...before, ...items, curItem, ...after];
  s.idx = where === 'after' ? before.length : before.length - 1;
}
/** Takes the queued activities now (from what the engineer said), then asks the current question again. */
function takeNowThenReask(s, c, note) {
  s.lastPlace = undefined;
  const q = advance(s, c);
  s.lastQuestion = q;
  const { r } = feedPrefill({ state: s, message: q, question: q, records: [], ops: [], hints: null, done: false }, c);
  r.message = `${note} ${tidyAfterAck(r.message)}`;
  return r;
}

/** "All work complete" / "sab kaam pura ho gaya" — no floor and no activity named. */
function allCompleteIn(text, acts) {
  if (!X.isComplete(text)) return false;
  const x = X.normalizeText(String(text || '')).toLowerCase();
  if (!/\b(all|sab|sabhi|saara|sara|saare|sare|everything|har|poora kaam|pura kaam)\b/.test(x)) return false;
  const floors = [...new Set(acts.map(floorOfW).filter(Boolean))];
  if (floors.length && R.floorsNamed(x, floors).length) return false;
  const tokens = acts.map((w) => tokensOf(w.activity));
  return !acts.some((w, i) => tokens[i].some((tk) => wordsOf(x).some((y) => sameStem(y, tk))));
}

/**
 * While going one by one, an answer can cover more than the activity asked:
 *  - "all work complete": every open activity is recorded complete and none is asked again;
 *  - "ground floor complete": all work on that floor;
 *  - "brickwork 40%, plastering 1st floor 20%": each activity named gets its figure.
 * Returns { answer } (what is left for the current activity), { note } or { reask }.
 */
function takeInMore(state, c, answer) {
  if (state.mode !== 'agenda' || !/^(wi_progress|q_progress)$/.test(String(state.phase || ''))) return null;
  const s = state;
  const acts = openActivities(c);
  const cur = byId(c.workItems, s.cur);
  if (!cur) return null;
  s.prefill = s.prefill || {};
  // everything complete
  if (allCompleteIn(answer, acts)) {
    const others = acts.filter((a) => String(a._id) !== String(s.cur));
    for (const w of others) s.prefill[String(w._id)] = { progress: completeText(w) };
    queueActivities(s, others.map((w) => w._id), 'after');
    return { answer: completeText(cur), note: `Noted: all your work is complete (${acts.length} activities).` };
  }
  // a floor complete
  const floors = floorsCompleteIn(answer, acts);
  if (floors.length) {
    const targets = acts.filter((a) => floors.includes(floorOfW(a)) && String(a._id) !== String(s.cur));
    for (const w of targets) s.prefill[String(w._id)] = { ...(s.prefill[String(w._id)] || {}), progress: completeText(w) };
    const names = [...new Set(acts.filter((a) => floors.includes(floorOfW(a))).map((a) => a.activity))].join(', ');
    const note = `Noted: all work on ${floors.join(', ')} is complete (${names}).`;
    if (floors.includes(floorOfW(cur))) { queueActivities(s, targets.map((w) => w._id), 'after'); return { note }; }
    queueActivities(s, targets.map((w) => w._id), 'before');
    return { reask: takeNowThenReask(s, c, note) };
  }
  // several activities in one answer
  const res = parseFreeUpdate(answer, acts);
  const named = R.floorsNamed(X.normalizeText(String(answer || '')).toLowerCase(), [...new Set(acts.map(floorOfW).filter(Boolean))]);
  if (!named.length) {
    // "brickwork 40%" while asked about Brickwork (1st Floor): it is about the activity asked
    for (const id of Object.keys(res)) {
      const w = byId(c.workItems, id);
      if (w && id !== String(s.cur) && w.activity === cur.activity && !res[String(s.cur)]) { res[String(s.cur)] = res[id]; delete res[id]; }
    }
  }
  const others = Object.keys(res).filter((id) => id !== String(s.cur));
  const mine = res[String(s.cur)];
  if (!others.length && !mine) return null;
  for (const id of others) s.prefill[id] = { ...(s.prefill[id] || {}), ...res[id] };
  if (mine) {
    if (others.length) queueActivities(s, others, 'after');
    const { progress, ...restOfMine } = mine;
    // "18 piles kyunki labour kam tha": the reason is used when the AI would ask for it
    if (restOfMine.reason || restOfMine.tomorrow) s.prefill[String(s.cur)] = { ...(s.prefill[String(s.cur)] || {}), ...restOfMine };
    return progress && others.length ? { answer: progress } : null;
  }
  queueActivities(s, others, 'before');
  return { reask: takeNowThenReask(s, c, 'Noted.') };
}

/** After "Noted: 25 cum against the target of 30" the next question need not repeat the target. */
const tidyAfterAck = (m) => m.replace(/^(Noted|Understood|Okay)\.\s*/, '').replace(/^Your planned daily target was [^.]+\.\s*/, '');

/** First answer of an engineer-led update: their own description of the day. */
function openReply(state, c, answer) {
  const s = clone(state);
  s.pu = s.pu || {};
  s.engineerName = c.engineer?.name;
  const t = String(answer || '').trim();
  const out = { records: [], ops: [], hints: null };
  const first = (c.engineer?.name || '').split(' ')[0];
  const pre = unsureKind(t) ? {} : parseFreeUpdate(t, openActivities(c));
  const mentioned = Object.entries(pre).sort((a, b) => a[1].order - b[1].order).map(([id]) => id);
  rec(out, s, { category: 'note', field: 'engineer_update', value: t, kind: 'note' });
  // activities the engineer talked about come first, in the order mentioned
  const isMentioned = (it) => it.type === 'workItem' && mentioned.includes(it.ref);
  s.agenda = [...mentioned.map((id) => s.agenda.find((it) => it.type === 'workItem' && it.ref === id)).filter(Boolean), ...s.agenda.filter((it) => !isMentioned(it))];
  s.prefill = pre;
  s.mode = 'agenda';
  s.idx = -1;
  const q = advance(s, c);
  s.lastQuestion = q;
  const { r, fed } = feedPrefill({ state: s, message: q, question: q, ...out, done: false }, c);
  const said = understood(r.state, c, fed);
  const later = mentioned.filter((id) => !fed.includes(id)).map((id) => byId(c.workItems, id)?.activity).filter(Boolean);
  const lead = said.length ? `Thanks${first ? `, ${first}` : ''}. Noted: ${said.join('; ')}.${later.length ? ` I'll come to ${later.join(' and ')} next.` : ''}` : `Thanks${first ? `, ${first}` : ''}. Let's go through it one by one.`;
  r.message = `${lead} ${tidyAfterAck(r.message)}`;
  return r;
}

/**
 * A state read back from MongoDB can miss parts that were empty objects when saved (Mongoose "minimize"
 * on older installs). Restore them so an answer never fails on a missing part.
 */
function repairState(s) {
  if (!s || typeof s !== 'object') return s;
  if (!s.ctx || typeof s.ctx !== 'object') s.ctx = {};
  if (!s.pu || typeof s.pu !== 'object') s.pu = {};
  if (!s.covered || typeof s.covered !== 'object') s.covered = { milestones: [] };
  if (!Array.isArray(s.covered.milestones)) s.covered.milestones = [];
  if (!Array.isArray(s.summary)) s.summary = [];
  if (!Array.isArray(s.agenda)) s.agenda = [];
  if (typeof s.retries !== 'number') s.retries = 0;
  if (typeof s.corrections !== 'number') s.corrections = 0;
  for (const k of Object.keys(s.pu)) if (!s.pu[k] || typeof s.pu[k] !== 'object') s.pu[k] = {};
  return s;
}

function replyOnce(state, c, answer, { hints } = {}) {
  const s = repairState(clone(state));
  s.pu = s.pu || {};
  s.engineerName = c.engineer?.name;
  const t = String(answer || '').trim();
  const out = { records: [], ops: [], hints: hints && Object.keys(hints).length ? hints : null };

  if (s.mode === 'done') throw new Error('Conversation already completed');

  const unsure = unsureKind(t);
  // the figure taken for an activity: "no, it's …" corrects it while that activity is talked about, and on
  // the turn right after it is left
  const lastQty = lastQtyOf(s);
  if (s.lastQty) s.lastQty.turns = (s.lastQty.turns || 0) + 1;
  if (s.lastQty && s.lastQty.idx !== s.idx && s.lastQty.turns > 1) delete s.lastQty;
  if (s.mode === 'confirm' && unsure) {
    const first = (c.engineer?.name || '').split(' ')[0];
    if (!s.unsureConfirm && unsure !== 'skip') {
      s.unsureConfirm = true;
      s.lastQuestion = 'No problem. Please read the summary above. Reply "yes" if it is correct, or tell me what to change (for example "today it was 18 piles").';
      return { state: s, message: s.lastQuestion, ...out, done: false };
    }
    s.mode = 'done';
    s.unconfirmed = true;
    rec(out, s, { category: 'confirmation', field: 'engineer_confirmation', value: 'not confirmed (engineer not sure)', kind: 'note', confirmation: 'verify' });
    return { state: s, message: `Okay${first ? ` ${first}` : ''}, I have saved your update as not yet confirmed. The project office will check it with you. Have a safe day at site.`, ...out, done: true };
  }

  if (s.mode === 'confirm') {
    const yn = s.phase === 'confirm' ? X.confirmYes(t) : X.yesNo(t);
    if ((s.phase === 'confirm' && yn === true && !/\b(but|except|lekin)\b/i.test(t)) ||
        (s.phase === 'confirm2' && (yn === false || X.isNothing(t)))) {
      s.mode = 'done';
      rec(out, s, { category: 'confirmation', field: 'engineer_confirmation', value: s.corrections ? 'confirmed with corrections' : 'confirmed', kind: 'note' });
      const first = (c.engineer?.name || '').split(' ')[0];
      return { state: s, message: `Thank you${first ? `, ${first}` : ''}. Your update has been recorded and shared with the project office. Have a safe day at site.`, ...out, done: true };
    }
    s.corrections += 1;
    rec(out, s, { category: 'correction', field: 'correction', value: t, confirmation: 'verify', flags: ['conflict'] });
    s.summary.push(`Correction by engineer: ${t}`);
    if (s.corrections >= 3) {
      s.mode = 'done';
      return { state: s, message: 'Noted. The corrections are marked for verification. Thank you.', ...out, done: true };
    }
    s.phase = 'confirm2';
    s.lastQuestion = 'Noted the correction. Is there anything else to correct?';
    return { state: s, message: s.lastQuestion, ...out, done: false };
  }

  const item = s.agenda[s.idx];
  const phaseBefore = s.phase;
  let next;
  let prefix = null;
  const u = unsure && !/^date_past/.test(s.phase) ? handleUnsure(s, c, t, out, unsure) : null;
  // "by when?" answered with what it depends on ("when we get the area, piling first, then PCC"): the date
  // cannot be fixed yet — the engineer's words are noted, and the date is not asked for again
  const held = !u && s.ctx && DATE_PHASES.includes(s.phase) && !X.extractDate(t, new Date(c.now)) && X.givesDependency(t);
  if (held) {
    const hw = item.type === 'workItem' ? byId(c.workItems, item.ref) : null;
    s.retries = Math.max(s.retries, 1);
    s.ctx.heldBy = t;
    rec(out, s, { category: 'delay', activity: hw?.activity, field: 'date_dependency', value: t, kind: 'forecast', confirmation: 'verify', flags: ['gap'] },
      `${hw ? hw._label || hw.activity : 'Date'}: date not fixed yet — depends on: ${t}`);
    if (hw && !s.ctx.reasonText) {
      s.ctx.reasonText = t;
      touchPU(s, out, hw, { delayReason: t, delayCategory: X.classifyReason(t)[0] || 'other' });
      out.ops.push({ op: 'updateWorkItem', id: String(hw._id), set: { lastDelayReason: t } });
    }
    prefix = "Understood — the date can't be fixed yet; I have noted what it depends on.";
  }
  const corr = !u && !held ? correctionTurn(s, c, t, out, lastQty) : null;
  const past = !corr && !u && !held ? pastDateTurn(s, c, t, out, item) : null;
  if (corr) { next = corr.next; if (!next) prefix = corr.said; }
  else if (past) next = past.next;
  else if (u && u.result !== undefined) next = u.result;
  else next = HANDLERS[item.type](item, s, c, t, out);
  if (held) delete s.ctx.heldBy;
  if (u) prefix = u.prefix || null;
  // a one-line recap of what was just connected ("Understood — so you need 9 more workers …")
  const recap = s.recapNext || null;
  s.recapNext = null;
  if (next && next.phase !== phaseBefore) s.retries = 0; // each new question gets its own clarification attempt
  let message;
  let question;
  if (next) {
    s.phase = next.phase;
    question = next.text;
    const pre = [prefix, recap, next.prefix].filter(Boolean).join(' ');
    message = pre ? `${pre} ${question}` : question;
  } else {
    question = advance(s, c);
    const pre = [prefix, recap].filter(Boolean).join(' ');
    message = pre ? `${pre} ${question}` : s.mode === 'confirm' ? question : `Noted. ${question}`;
  }
  s.lastQuestion = question;
  return { state: s, message, question, ...out, done: false };
}

/**
 * What kind of answer the current question expects. Used to ask the LLM for a structured
 * JSON extraction of exactly that field (validated before it is used).
 */
function expectation(state, c) {
  state = repairState(clone(state));
  const phase = state.phase || '';
  const item = state.agenda && state.agenda[state.idx];
  const w = item && item.type === 'workItem' ? byId(c.workItems, item.ref) : null;
  const base = { phase, question: state.lastQuestion };
  if (['q_progress', 'q_clarify', 'q_conflict', 'q_over', 'q_high'].includes(phase)) {
    return { ...base, type: 'quantity', unit: w && unitOf(w), previousQuantity: w && (Number(w.completedQuantity) || 0), totalQuantity: w && Number(w.quantity), dailyTarget: w && (Number(w.dailyTarget) || null) };
  }
  if (phase === 'q_tomorrow') return { ...base, type: 'quantity', unit: w && unitOf(w) };
  if (['wi_progress', 'wi_conflict'].includes(phase)) return { ...base, type: 'percent' };
  if (['q_reason', 'wi_reason', 'ck_ask', 'ck_detail', 'slip_why', 'date_past_reason'].includes(phase)) return { ...base, type: 'reason' };
  if (['q_mp_count'].includes(phase)) return { ...base, type: 'count' };
  if (['q_equip_eta', 'q_mp_eta', 'q_recovery', 'is_eta', 'wi_target_new', 'oi_new', 'ms_revised', 'ms_confirm', 'wi_impact_amt'].includes(phase)) return { ...base, type: 'date' };
  if (['q_equip_status', 'oi_check', 'wi_target_check', 'ms_check', 'wi_impact', 'confirm', 'confirm2'].includes(phase)) return { ...base, type: 'yes_no' };
  return { ...base, type: 'text' }; // includes 'open_update' (engineer's own words)
}

module.exports = { start, reply, buildAgenda, previewQuestions, expectation, fmt, restingUntilDate, isCorrection };
