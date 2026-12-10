/**
 * AI conversation flow shared by the web app (chat / browser voice), WhatsApp and phone calls:
 * start a conversation, process an answer (structured extraction -> validation -> engine ->
 * records + progress history), and finish with a PowerPoint report.
 */
const { Conversation, Record, User, WorkItem, ProgressUpdate, Building, Project } = require('../models');
const { loadContext, applyOps } = require('./context');
const engine = require('./questionEngine');
const llm = require('./llm');
const check = require('./answerCheck');
const { validateHints } = require('./validation');
const realtime = require('../realtime');
const notifier = require('./notifier');
const { generateReport } = require('./reportJob');
const log = require('../utils/log');
const checklist = require('./checklistEngine');
const daily = require('./dailyRecords');
const P = require('./planning');
const understanding = require('./understanding');
const importance = require('./importance');
const detour = require('./detour');
const spoken = require('./spoken');

const httpError = (status, message, data) => Object.assign(new Error(message), { status, data });
const progressOf = (state) => (!state ? null : state.sections ? checklist.progress(state) : { step: Math.max(state.idx + 1, 1), total: (state.agenda || []).length, mode: state.mode });
const ctxArgs = (conv) => ({
  project: conv.project, building: conv.building, floor: conv.floor, engineer: conv.engineer,
  scope: conv.scope, activities: conv.activities, initiator: conv.initiator || 'admin', conversation: conv._id, purpose: conv.purpose,
});

/* ------------------------------------------------------------------ */
/* What the engineer said vs what was understood (one turn)             */
/* ------------------------------------------------------------------ */
const HEARD = new WeakMap(); // conv -> { raw, understood, fixes, source, alternatives, confidence }
/** The engineer's message as stored: their own words, plus what the chatbot understood when that differs. */
function engMsg(conv, answer) {
  const h = HEARD.get(conv);
  if (!h) return { role: 'engineer', text: answer };
  const understood = h.understood && h.understood !== h.raw ? h.understood : null;
  return {
    role: 'engineer', text: h.raw,
    ...(understood ? { normalized: understood } : {}),
    ...(h.fixes && h.fixes.length ? { fixes: h.fixes.slice(0, 8) } : {}),
    ...(h.alternatives && h.alternatives.length ? { alternatives: h.alternatives.slice(0, 3) } : {}),
    ...(h.confidence != null ? { confidence: h.confidence } : {}),
  };
}
const heardOf = (conv, answer) => HEARD.get(conv)?.raw || answer;
/** The engineer's message with the chatbot's judgement: is it important (kept when the conversation ends)? */
function engMsgJudged(conv, answer, how) {
  const msg = engMsg(conv, answer);
  const j = importance.judge({ text: msg.text, ...how });
  return { ...msg, important: j.important, ...(j.note ? { note: j.note } : {}) };
}

/** What is already recorded in this conversation (for the AI's understanding). */
function factsOf(state) {
  const st = state || {};
  if (Array.isArray(st.summary) && st.summary.length) return st.summary.slice(-12).map(String);
  if (st.record && typeof st.record === 'object') {
    return Object.entries(st.record).slice(-12).map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`.slice(0, 160));
  }
  return [];
}

/** What the open question of the daily report expects. */
function checklistExpected(state) {
  const ph = String(state?.phase || '');
  if (/:(confirm|conflict)$/.test(ph)) return 'confirm';
  if (/(detail|plan|issues|shortages|late|owner|due|element|start)$/.test(ph) || state?.mode !== 'checklist') return 'text';
  if (/(cast|area_confirm|no_confirm|start_confirm|on_time)$/.test(ph)) return 'yes_no';
  return 'numbers';
}

/** The question that is open now (asked again after a new topic). */
function openQuestionOf(state) {
  const st = state || {};
  if (st._challenge?.followUp) return st._challenge.followUp;
  return String(st.lastQuestion || '').replace(/^(Sorry, I (didn't catch|could not understand)[^.?]*[.?]\s*)+/i, '').trim() || null;
}

/** Remembers the topics raised and the questions parked during the conversation (shown in the office view). */
function remember(mem, { topic, parked, done } = {}) {
  const m = { topics: [], parked: [], ...(mem || {}) };
  if (topic) m.topics = [...m.topics, { ...topic, status: 'open', at: new Date().toISOString() }].slice(-12);
  if (parked) m.parked = [...m.parked.filter((q) => q !== parked), parked].slice(-6);
  if (done) {
    m.topics = m.topics.map((t, i) => (i === m.topics.length - 1 && t.status === 'open' ? { ...t, status: 'done' } : t));
    m.parked = m.parked.filter((q) => q !== done);
  }
  return m;
}

/** Urgent safety: the project office hears about it at once (not at the end of the conversation). */
async function alertOffice(conv, d) {
  try {
    const [who, project] = await Promise.all([
      User.findById(conv.engineer?._id || conv.engineer).select('name').lean(),
      Project.findById(conv.project?._id || conv.project).select('name').lean(),
    ]);
    const payload = { conversationId: conv._id, engineer: who?.name || 'Site engineer', project: project?.name || null, building: conv.building || null, floor: conv.floor || null, summary: d.summary, kinds: d.kinds, at: new Date() };
    realtime.toAdmins('safety:alert', payload);
    log.warn('safety.incident_reported', { conversation: String(conv._id), ...payload });
  } catch (e) { log.warn('safety.alert_failed', { conversation: String(conv._id), error: e.message }); }
}

/** An issue is still not resolved by its date: every admin sees it at once, to reply with the reason or a plan. */
async function alertIssue(conv, records, answer) {
  try {
    const [who, project] = await Promise.all([
      User.findById(conv.engineer?._id || conv.engineer).select('name').lean(),
      Project.findById(conv.project?._id || conv.project).select('name').lean(),
    ]);
    const payload = {
      conversationId: conv._id, projectId: conv.project?._id || conv.project, engineer: who?.name || 'Site engineer', engineerId: who?._id || conv.engineer?._id || conv.engineer, project: project?.name || null,
      items: records.map((r) => ({ id: r.itemId || null, description: r.value, dueDate: r.previousValue || null })), said: answer, at: new Date(),
    };
    realtime.toAdmins('issue:alert', payload);
    log.warn('issue.not_resolved', { conversation: String(conv._id), ...payload });
  } catch (e) { log.warn('issue.alert_failed', { conversation: String(conv._id), error: e.message }); }
}

/**
 * Understands the reply before an engine reads it (spoken words, the conversation, a new topic).
 * Returns understanding.understand()'s decision; never throws (the reply is then used as said).
 */
async function understandTurn(conv, heard, ctx, { via, alternatives, confidence }) {
  const st = conv.state || {};
  const pending = st._challenge || null;
  const building = conv.scope === 'building';
  let expected = 'text';
  try {
    if (pending && pending.kind !== 'clarify') expected = 'text';
    else if (building) expected = checklistExpected(st);
    else {
      const { _challenge, ...rest } = st; // eslint-disable-line no-unused-vars
      expected = engine.expectation(rest, ctx).type;
    }
  } catch { expected = 'text'; }
  try {
    return await understanding.understand({
      answer: heard, via, alternatives, confidence, expected,
      question: openQuestionOf(st) || '', phase: pending && pending.kind !== 'clarify' ? 'slip_why' : st.phase,
      history: (conv.messages || []).slice(-10).map((m) => ({ role: m.role, text: m.text })),
      facts: factsOf(st), language: conv.language || 'english',
    });
  } catch (e) {
    log.warn('understanding.failed', { conversation: String(conv._id), error: e.message });
    return { action: 'answer', text: heard, fixes: [], source: null, ai: null };
  }
}

/**
 * Starts talking about a new topic. The open question is parked: the engine's state is untouched, so after the
 * topic the same question is asked again and the next answer goes where it belongs.
 */
async function beginDetour(conv, U, { parked, ctx }) {
  const d = detour.start(U.topic, U.statement, { parked, ctx, now: new Date(ctx?.now || Date.now()) });
  conv.state = {
    ...conv.state,
    _detour: d.detour,
    _memory: remember(conv.state?._memory, { topic: { category: d.detour.category, urgent: d.detour.urgent, summary: d.detour.summary }, parked }),
  };
  conv.markModified('state');
  const base = { conversation: conv._id, project: conv.project, building: conv.building, floor: conv.floor, engineer: conv.engineer, answer: heardOf(conv, U.statement) };
  try { await Record.insertMany(d.records.map((r) => ({ ...base, question: parked, ...r }))); } catch (e) { log.error('records.save_failed', { conversation: String(conv._id), error: e.message }); }
  if (d.alert) await alertOffice(conv, d.detour);
  log.info('conversation.new_topic', { conversation: String(conv._id), category: d.detour.category, urgent: d.detour.urgent, parked: Boolean(parked) });
  return d;
}

/** "Actually, a worker fell …" instead of an answer: the topic now, the open question afterwards. */
async function startDetour(conv, heard, U, { by, via, ctx }) {
  const parked = openQuestionOf(conv.state);
  const d = await beginDetour(conv, U, { parked, ctx });
  conv.messages.push({ ...engMsgJudged(conv, heard, { kind: 'new_topic', note: d.detour.summary }), by, via, check: { verdict: 'new_topic', understood: d.detour.summary, source: U.ai ? 'ai' : 'rule' } });
  const phrased = await llm.phraseQuestion(d.message, conv.language);
  conv.messages.push({ role: 'ai', text: phrased, via: via === 'voice' ? 'voice' : via });
  conv.lastActivityAt = new Date();
  if (['pending', 'initiated', 'ringing'].includes(conv.communicationStatus)) conv.communicationStatus = 'in_progress';
  await conv.save();
  await sendToWhatsApp(conv, phrased);
  notify(conv, 'call:update', { done: false });
  return { message: phrased, done: false, savedRecords: d.records.length, report: null, progress: progressOf(conv.state), extracted: null, topic: { category: d.detour.category, urgent: d.detour.urgent } };
}

/** An answer inside a new topic: its next question, or — when it is talked through — back to the parked question. */
async function answerDetour(conv, heard, { by, via }) {
  const d = JSON.parse(JSON.stringify(conv.state._detour));
  const n = spoken.normalize(heard, { via });
  HEARD.set(conv, { raw: heard, understood: n.text, fixes: n.fixes.filter((f) => f.heard !== 'number words') });
  const r = detour.reply(d, n.text, { meaningless: check.meaningless, now: new Date() });
  let state = { ...conv.state, _detour: r.detour };
  let message = r.message;
  const records = [...r.records];
  let save = null;
  if (r.finished) {
    state._memory = remember(state._memory, { done: d.parked });
    if (Array.isArray(state.summary) && r.summaryLine) state.summary = [...state.summary, r.summaryLine];
    // daily report: an incident or near miss counts in today's safety figures
    if (conv.scope === 'building' && d.category === 'safety' && (d.urgent || (d.kinds || []).includes('near_miss')) && state.mode === 'checklist') {
      const near = !d.urgent;
      const ctx = await daily.loadBuildingContext(conv);
      if (state.phase === 'safety:incidents') {
        const out = checklist.reply({ ...state, _detour: null }, ctx, near ? '1 near miss, no incidents' : '1 incident, no near misses');
        state = out.state;
        message = `${message.replace(/\s*Now, coming back to what I asked earlier:[\s\S]*$/, '')} I've counted it in today's safety figures. ${out.message}`;
        records.push(...(out.records || []));
        save = out.save || null;
      } else if ((state.done || []).includes('safety')) {
        const sf = { ...(state.record?.safety || {}) };
        if (near) sf.near_misses = (sf.near_misses || 0) + 1; else sf.incidents = (sf.incidents || 0) + 1;
        state.record = { ...(state.record || {}), safety: sf };
        save = { safety: sf };
      } else if (state.cur?.key === 'safety') {
        state.cur = { ...state.cur, draft: { ...(state.cur.draft || {}), ...(near ? { near_misses: 1, incidents: state.cur.draft?.incidents ?? 0 } : { incidents: 1, near_misses: state.cur.draft?.near_misses ?? 0 }) } };
      } else {
        state.prefill = { ...(state.prefill || {}), safety: { ...(state.prefill?.safety || {}), ...(near ? { near_misses: 1 } : { incidents: 1 }) } };
      }
      if (save && ctx.building) {
        try { const rec = await daily.saveFields(conv, save, { building: ctx.building, engineer: ctx.engineer }); conv.dailyRecord = rec._id; } catch (e) { log.error('checklist.save_failed', { conversation: String(conv._id), error: e.message }); }
      }
    }
  }
  const base = { conversation: conv._id, project: conv.project, building: conv.building, floor: conv.floor, engineer: conv.engineer, answer: heard };
  try { if (records.length) await Record.insertMany(records.map((x) => ({ ...base, question: x.question || d.parked, ...x }))); } catch (e) { log.error('records.save_failed', { conversation: String(conv._id), error: e.message }); }
  if (r.ops.length) await applyOps(r.ops, conv);
  conv.state = state;
  conv.markModified('state');
  conv.messages.push({ ...engMsgJudged(conv, heard, { kind: r.clarify ? 'unclear' : 'new_topic', records, note: r.summaryLine || null }), by, via, ...(r.clarify ? { check: { verdict: 'meaningless', understood: null, source: 'rule' } } : {}) });
  const phrased = await llm.phraseQuestion(message, conv.language);
  conv.messages.push({ role: 'ai', text: phrased, via: via === 'voice' ? 'voice' : via });
  conv.lastActivityAt = new Date();
  await conv.save();
  await sendToWhatsApp(conv, phrased);
  notify(conv, 'call:update', { done: false });
  return { message: phrased, done: false, savedRecords: records.length, report: null, progress: progressOf(conv.state), extracted: null, topic: r.finished ? { done: true } : { category: d.category, urgent: d.urgent } };
}

const RETRY_MSG = /\b(didn'?t catch|did not catch|could not understand|please answer yes or no|please give|please tell me|please name)\b/i;
/** Would the question engine just ask the same question again with this answer? (tried on a copy, nothing saved) */
function wouldAskAgain(conv, ctx, state, answer) {
  try {
    if (conv.scope === 'building') {
      const out = checklist.reply(state, ctx, answer);
      return !out.done && !out.setBuilding && Boolean(out.state?.cur && state.cur) && out.state.cur.key === state.cur.key && out.state.cur.step === state.cur.step && RETRY_MSG.test(out.message);
    }
    const out = engine.reply(state, ctx, answer, {});
    return !out.done && out.state.idx === state.idx && out.state.phase === state.phase && out.state.mode === state.mode && RETRY_MSG.test(out.message);
  } catch { return false; }
}

/** What the related information is about, for the record and the read-back. */
function relatedLabels(conv, U, ctx) {
  const st = conv.state || {};
  const w = conv.scope !== 'building' ? (ctx?.workItems || []).find((x) => String(x._id) === String(st.cur)) : null;
  const label = w ? `${w.activity}${w.floor ? ` (${w.floor})` : ''}` : (conv.scope === 'building' && st.cur ? checklist.TITLE[st.cur.key] : null);
  const prevAi = [...(conv.messages || [])].reverse().find((m) => m.role === 'ai')?.text || '';
  const aboutReason = Boolean(U.related.elaboration) || /\b(reason|why|short|holding up|delay)\b/i.test(prevAi);
  const detail = U.related.detail
    .replace(/^\s*(due to|because( of)?|bcoz|bcz|coz|cause of|kyunki|kyuki|kyonki|since|the reason (is|was)|reason (is|was))\s+/i, '')
    .replace(/[.\s]+$/, '');
  return { w, label, prevAi, aboutReason, detail };
}

/** Saves related information: a record for the office and a line in the read-back. */
async function saveRelated(conv, heard, U, ctx) {
  const { w, label, prevAi, aboutReason, detail } = relatedLabels(conv, U, ctx);
  const record = {
    conversation: conv._id, project: conv.project, building: conv.building, floor: conv.floor, engineer: conv.engineer, answer: heard,
    question: prevAi.slice(0, 500), category: aboutReason ? 'delay' : (U.related.category || 'note'), field: aboutReason ? 'reason_detail' : 'related_info',
    value: detail, kind: 'note', ...(w ? { activity: w.activity } : {}),
  };
  try { await Record.create(record); } catch (e) { log.error('records.save_failed', { conversation: String(conv._id), error: e.message }); }
  const st = conv.state || {};
  if (Array.isArray(st.summary)) {
    conv.state = { ...st, summary: [...st.summary, `${label ? `${label}: ` : ''}${aboutReason ? 'more on the reason' : 'also said'}: ${detail}`] };
    conv.markModified('state');
  }
  return { w, label, prevAi, aboutReason, detail };
}

/** The question again, following on from what the engineer just said. */
function followOn(question, expected, { w, blocked }) {
  const q = String(question || '').trim().replace(/^((Understood|Noted|Okay|Thanks|Thank you)[.,!]?\s+)+/i, '');
  const unit = w?.unit ? String(w.unit) : null;
  let ask = q.replace(/^What is your expected production of ([^?]+) tomorrow\?/i, (m0, what) => (unit ? `So, how many ${unit} of ${what} do you expect to complete tomorrow?` : `So, how much ${what} do you expect to complete tomorrow?`));
  const oneSentence = !/[.?!]\s+\S/.test(ask.replace(/\?\s*$/, ''));
  if (ask === q && oneSentence) {
    const low = ask.charAt(0).toLowerCase() + ask.slice(1);
    if (/^(what|how|when|which|who|by when|where)\b/i.test(ask)) ask = `So, ${low}`;
    else if (/^(is|are|was|were|will|has|have|did|does|do|can)\b/i.test(ask)) ask = `Just to confirm — ${low}`;
  }
  const numeric = ['count', 'quantity', 'percent', 'number', 'numbers'].includes(expected);
  const hint = numeric && blocked ? (/\b(workers?|manpower|labou?r|trade)\b/i.test(ask) ? ' If nobody came, you can say 0 or "not sure".' : ' If the work stays on hold, you can say 0 or "not sure".')
    : expected === 'date' ? ' If it is not known yet, you can say "not sure".'
      : expected === 'yes_no' && !/\byes or no\b/i.test(ask) ? ' (yes or no)' : '';
  return `${ask}${hint}`;
}

/**
 * Related information instead of the answer — "yes, due to piling not completed …" to "how much excavation
 * tomorrow?", "mistri dusri site pe gaye hain" to "how many workers?", "mechanic kal aayega" to "is the rig working?".
 * It is noted with the item (record + read-back), anything in it that answers a later question is kept for that
 * question (a reason, a date), and the open question follows on from it — not "Sorry, I didn't catch a number".
 */
async function noteRelated(conv, heard, U, { by, via, ctx, question }) {
  const info = await saveRelated(conv, heard, U, ctx);
  const st = { ...(conv.state || {}) };
  // never ask later for what this already said
  if (conv.scope !== 'building' && st.mode === 'agenda' && info.w) {
    const id = String(info.w._id);
    if (U.related.reason && /^(q_progress|wi_progress)$/.test(String(st.phase || '')) && !st.prefill?.[id]?.reason) {
      st.prefill = { ...(st.prefill || {}), [id]: { ...(st.prefill?.[id] || {}), reason: U.text } };
    }
  }
  if (conv.scope !== 'building' && st.ctx) st.ctx = { ...st.ctx, relatedSaid: info.detail };
  st._related = { q: question, n: 1 };
  conv.state = st;
  conv.markModified('state');
  conv.messages.push({ ...engMsgJudged(conv, heard, { kind: 'related', note: `${info.label ? `${info.label}: ` : ''}${info.aboutReason ? 'reason' : 'said'}: ${info.detail}` }), by, via, check: { verdict: 'ok', understood: `${info.aboutReason ? 'More on the reason' : 'Related information'}: ${info.detail}`, source: U.ai ? 'ai' : 'rule' } });
  const short = info.detail.length > 120 ? `${info.detail.slice(0, 117)}…` : info.detail;
  const text = U.related.followUp
    || `Thanks — ${info.aboutReason ? "I've added that to the reason" : "I've noted that"}: "${short}". ${followOn(question, U.expected, { w: info.w, blocked: U.related.blocked })}`;
  const phrased = await llm.phraseQuestion(text, conv.language);
  conv.messages.push({ role: 'ai', text: phrased, via: via === 'voice' ? 'voice' : via });
  conv.lastActivityAt = new Date();
  if (['pending', 'initiated', 'ringing'].includes(conv.communicationStatus)) conv.communicationStatus = 'in_progress';
  await conv.save();
  await sendToWhatsApp(conv, phrased);
  notify(conv, 'call:update', { done: false });
  return { message: phrased, done: false, savedRecords: 1, report: null, progress: progressOf(conv.state), extracted: null, related: true };
}

/**
 * The reply both answered the question and raised something urgent ("9 workers chahiye — aur ek worker gir
 * gaya"): the answer is taken, then the topic is talked through before the next question.
 */
async function detourAfterAnswer(conv, U, out, { ctx }) {
  if (out.done) {
    // the conversation is complete: the incident is still recorded, sent to the office and put on the action list
    const d = await beginDetour(conv, U, { parked: null, ctx });
    const f = detour.finish(d.detour);
    await applyOps(f.ops, conv);
    conv.state = { ...conv.state, _detour: null };
    conv.markModified('state');
    return { message: `${out.message} I've also recorded the ${d.detour.urgent ? 'safety incident and alerted the project office as urgent' : 'issue for the project office'}.` };
  }
  const parked = openQuestionOf(conv.state);
  const d = await beginDetour(conv, U, { parked, ctx });
  return { message: `Noted. ${d.message}` };
}

function notify(conv, event, extra = {}) {
  const payload = {
    conversationId: conv._id, status: conv.status, communicationStatus: conv.communicationStatus,
    building: conv.building, floor: conv.floor, channel: conv.channel, ...extra,
  };
  realtime.toUser(conv.engineer._id || conv.engineer, event, payload);
  realtime.toAdmins(event, payload);
}

async function sendToWhatsApp(conv, text, kind = 'call_question') {
  if (conv.channel !== 'whatsapp') return null;
  const engineer = await User.findById(conv.engineer).lean();
  const where = conv.scope === 'engineer' ? 'your activities' : conv.scope === 'building' ? `${conv.building || 'your building'} (daily report)` : `${conv.building}, ${conv.floor}`;
  return notifier.deliver(engineer, { kind, text, values: { text: `Site progress update for ${where}. Please reply to answer.` }, ref: { conversation: conv._id } });
}

/**
 * Start a conversation.
 * scope "engineer": activities = the activities this engineer is responsible for (AI update round)
 * scope "location": building + floor (manual site call)
 */
async function startCall(args) {
  if (args.scope === 'building') return startChecklist(args);
  return startActivityCall(args);
}

async function startActivityCall({ project, building, floor, engineer, channel = 'chat', startedBy, startedById, scope, activities, trigger = 'manual', next, intro, lead, purpose }) {
  const isEngineerScope = scope === 'engineer' || (Array.isArray(activities) && activities.length > 0);
  if (!project || !engineer) throw httpError(400, 'Project and engineer are required');
  if (!isEngineerScope && (!building || !floor)) throw httpError(400, 'Building and floor are required');
  if (!['chat', 'whatsapp', 'voice'].includes(channel)) throw httpError(400, 'Channel must be chat, whatsapp or voice');

  const eng = await User.findOne({ _id: engineer, role: 'engineer', deletedAt: null, active: true }).lean();
  if (!eng) throw httpError(400, 'This engineer is not active');
  if (channel === 'whatsapp') {
    const reason = notifier.unreachableReason(eng);
    if (reason) throw httpError(400, `Cannot start the conversation on WhatsApp: ${reason}`);
  }
  if (channel === 'voice') {
    const voice = require('./twilioVoice');
    const reason = voice.unreachableReason(eng);
    if (reason) throw httpError(400, `Cannot place the phone call: ${reason}`);
  }

  let activityIds = [];
  if (isEngineerScope) {
    const acts = await WorkItem.find({ _id: { $in: (activities || []).map(String) }, project, status: { $ne: 'completed' } }).lean();
    if (!acts.length) throw httpError(400, 'No open activities were selected for this engineer');
    activityIds = acts.map((a) => String(a._id));
  }

  // One active conversation per engineer + project (+ location for site calls): no duplicates
  const dupWhere = { engineer, project, status: 'active', ...(isEngineerScope ? { scope: 'engineer' } : { building, floor }) };
  const active = await Conversation.findOne(dupWhere);
  if (active) throw httpError(409, 'A conversation is already in progress for this engineer', { conversationId: active._id });
  if (channel === 'whatsapp') {
    const waActive = await Conversation.findOne({ engineer, status: 'active', channel: 'whatsapp' });
    if (waActive) throw httpError(409, 'This engineer already has a conversation running on WhatsApp', { conversationId: waActive._id });
  }

  // The engineer opened the update themselves (from the app): the AI receives the report like the project office
  const initiator = trigger === 'manual' && startedById && String(startedById) === String(engineer) && channel === 'chat' ? 'engineer' : 'admin';
  const args = { project, building: building || '', floor: floor || '', engineer, scope: isEngineerScope ? 'engineer' : 'location', activities: activityIds, initiator };
  const ctx = await loadContext({ ...args, purpose });
  if (lead) ctx.lead = lead; // said right after the greeting: why this conversation starts (e.g. the productivity follow-up)
  const { state, message } = engine.start(ctx);
  const language = eng.language || 'english';
  const text = `${intro ? `${intro}\n\n` : ''}${await llm.phraseQuestion(message, language)}`;
  const conv = await Conversation.create({
    ...args, channel, language, trigger, startedBy: startedById, state, ...(next ? { next } : {}), ...(purpose ? { purpose } : {}),
    communicationStatus: 'pending', lastActivityAt: new Date(),
    messages: [{ role: 'ai', text, via: channel === 'voice' ? 'voice' : channel === 'whatsapp' ? 'whatsapp' : 'app' }],
  });
  log.info('conversation.started', { id: String(conv._id), engineer: String(engineer), channel, scope: conv.scope, activities: activityIds.length, trigger });

  let delivery = null;
  if (channel === 'whatsapp') {
    delivery = await sendToWhatsApp(conv, text, 'call');
    conv.communicationStatus = delivery.status === 'failed' ? 'failed' : 'initiated';
    if (delivery.error) conv.communicationError = delivery.error;
  } else if (channel === 'voice') {
    const voice = require('./twilioVoice');
    try {
      const call = await voice.placeCall(conv, eng);
      conv.voice = { callSid: call.sid, status: call.status };
      conv.communicationStatus = 'initiated';
      delivery = { status: 'initiated', error: null };
    } catch (e) {
      conv.communicationStatus = 'failed';
      conv.communicationError = e.message;
      delivery = { status: 'failed', error: e.message };
      log.error('voice.call_failed', { id: String(conv._id), error: e.message });
    }
  }
  conv.attempts = 1;
  await conv.save();
  notify(conv, 'call:new', { projectName: ctx.project.name, startedBy, initiator: conv.initiator });
  return { conv, message: text, delivery };
}

/** Structured extraction (LLM, validated) for the field the current question expects. */
async function hintsFor(conv, ctx, answer) {
  if (!llm.enabled()) return null;
  const expectation = engine.expectation(conv.state, ctx);
  if (expectation.type === 'text') return null;
  const raw = await llm.extractStructured(expectation, answer, ctx.now);
  const hints = validateHints(raw, expectation);
  if (raw && !hints && Object.values(raw).some((v) => v !== null && v !== undefined)) log.warn('extraction.rejected', { conversation: String(conv._id), expectation: expectation.type, raw });
  return hints;
}

/**
 * Message alert for the admins: an engineer answered in a site conversation
 * (who, what, and where it came from: app chat, WhatsApp or phone call, project · building · floor).
 */
async function announceAnswer(conv, answer, by, via) {
  try {
    const [who, project] = await Promise.all([
      User.findById(by || conv.engineer?._id || conv.engineer).select('name role').lean(),
      Project.findById(conv.project?._id || conv.project).select('name').lean(),
    ]);
    if (who && who.role === 'admin') return; // an admin answering on the engineer's behalf
    realtime.toAdmins('conv:message', {
      conversationId: conv._id, from: { _id: who?._id || null, name: who?.name || 'Site engineer', role: 'engineer' }, text: answer.slice(0, 300),
      via: via === 'whatsapp' ? 'whatsapp' : via === 'voice' ? 'voice' : 'app', project: project?.name || null, building: conv.building || null, floor: conv.floor || null, scope: conv.scope, at: new Date(),
    });
  } catch (e) { log.warn('announce.failed', { conversation: String(conv._id), error: e.message }); }
}

/**
 * One answer from the engineer. Before any question engine reads it, it is understood (spoken words, the
 * conversation so far) and checked for a new topic; then the work conversation or the daily report takes it.
 */
async function answerCall(conv, text, { by, via = 'app', alternatives = [], confidence = null } = {}) {
  if (conv.status !== 'active') throw httpError(400, `This conversation is ${conv.status}`);
  const heard = String(text || '').trim();
  if (!heard) throw httpError(400, 'Answer is empty');
  if (heard.length > 2000) throw httpError(400, 'Answer is too long');
  const alts = (Array.isArray(alternatives) ? alternatives : []).map((a) => String(a || '').trim().slice(0, 500)).filter(Boolean).slice(0, 4);
  const conf = Number.isFinite(Number(confidence)) && confidence !== null && confidence !== '' ? Math.max(0, Math.min(1, Number(confidence))) : null;
  announceAnswer(conv, heard, by, via);
  // a new topic is being talked through (a safety incident, …): its questions first, then back to the open question
  if (conv.state?._detour) return answerDetour(conv, heard, { by, via });

  const building = conv.scope === 'building';
  const ctx = building ? await daily.loadBuildingContext(conv) : await loadContext(ctxArgs(conv));
  const U = await understandTurn(conv, heard, ctx, { via, alternatives: alts, confidence: conf });
  HEARD.set(conv, { raw: heard, understood: U.text || heard, fixes: U.fixes || [], source: U.source, alternatives: alts, confidence: conf });
  // "sorry, I wanted to say 678": the engineer corrects the figure given just before — not an answer (or an
  // unclear / unrelated one) to the question now asked: it goes to the engine as said
  const corrects = !building && !conv.state?._challenge && engine.isCorrection(conv.state, ctx, heard);
  if (corrects) return answerWork(conv, heard, { by, via, ctx, U: null });
  if (U.action === 'detour') return startDetour(conv, heard, U, { by, via, ctx });
  const pendingNow = conv.state?._challenge || null;
  if (U.action === 'clarify' && (!pendingNow || pendingNow.kind === 'clarify')) {
    const tries = pendingNow?.kind === 'clarify' ? (pendingNow.tries || 1) : 0;
    const { _challenge, ...rest } = conv.state || {}; // eslint-disable-line no-unused-vars
    if (tries < check.MAX_CLARIFY) return askClarify(conv, heard, { code: U.code, source: U.source, followUp: U.clarify || '', understood: U.ai?.meaning || null }, rest, tries + 1, { by, via });
  }
  const answer = U.action === 'clarify' ? heard : (U.text || heard);
  const opts = { by, via, ctx, U };
  // related information instead of the answer: noted, and the question follows on from it (never repeated as is)
  if (U.related && (!pendingNow || pendingNow.kind === 'clarify')) {
    const { _challenge, ...rest } = conv.state || {}; // eslint-disable-line no-unused-vars
    if (wouldAskAgain(conv, ctx, rest, answer)) {
      const question = openQuestionOf(rest) || '';
      const seen = rest._related && rest._related.q === question ? rest._related.n : 0;
      if (seen < 1) return noteRelated(conv, heard, U, { by, via, ctx, question });
      // the second time: noted as well, and the question is left for now instead of being asked a third time
      const info = await saveRelated(conv, heard, U, ctx);
      const keep = { note: `${info.label ? `${info.label}: ` : ''}${info.aboutReason ? 'reason' : 'said'}: ${info.detail}` };
      return building
        ? answerChecklist(conv, 'skip', { ...opts, keep, lead: "Thanks, I've noted that too. Let's leave this question for now." })
        : answerWork(conv, 'skip', { ...opts, keep, lead: "Thanks, I've noted that too." });
    }
  }
  return building ? answerChecklist(conv, answer, opts) : answerWork(conv, answer, opts);
}

async function answerWork(conv, answer, { by, via, ctx, U = null, lead = null, keep = null }) {
  // an earlier answer was questioned: a "why?" (challenge) or "that was not an answer" (clarify)
  const pending = conv.state?._challenge || null;
  let stateIn = conv.state;
  let useAnswer = answer;
  let explanation = null;
  let clarifyTries = 0;
  if (pending) {
    const { _challenge, ...rest } = conv.state; // eslint-disable-line no-unused-vars
    stateIn = rest;
    if (pending.kind === 'clarify') {
      clarifyTries = pending.tries || 1; // the reply is the answer to the same question
    } else if (check.meaningless(answer)) {
      // "why?" answered with nonsense: asked again; after that the figure stays, marked "no reason given"
      if ((pending.tries || 0) < check.MAX_CLARIFY) return repeatChallenge(conv, answer, pending, { by, via });
      useAnswer = pending.answer; explanation = NOT_EXPLAINED;
    } else {
      const how = check.resolve(answer);
      if (how === 'redo') return askAgain(conv, answer, pending, rest, { by, via });
      if (how === 'explain') { useAnswer = pending.answer; explanation = answer; } else useAnswer = check.correctionOf(answer);
    }
  }
  let hints = null;
  // the AI already read this answer in context: its clear English goes to the engine as it is
  if (U?.source !== 'ai') {
    try { hints = await hintsFor(conv, ctx, useAnswer); } catch (e) { log.warn('extraction.failed', { conversation: String(conv._id), error: e.message }); }
  }

  let out;
  try {
    out = engine.reply(stateIn, ctx, useAnswer, { hints });
  } catch (e) {
    // Never break the conversation: keep the state, save the answer and ask again politely
    log.error('engine.failed', { conversation: String(conv._id), phase: conv.state?.phase, answer, error: e.message, stack: e.stack });
    return recoverTurn(conv, answer, { by, via, step: 'understanding the answer', error: e });
  }

  // the thinking step: is it an answer at all? does it fit? (nothing is noted down before this)
  let thought = null;
  if (!pending || pending.kind === 'clarify') {
    try { thought = await check.checkWork({ before: stateIn, after: out, ctx, answer, expected: engine.expectation(stateIn, ctx).type }); } catch (e) { log.warn('answer_check.failed', { conversation: String(conv._id), error: e.message }); }
    if (thought?.kind === 'clarify') {
      if (clarifyTries < check.MAX_CLARIFY) return askClarify(conv, answer, thought, stateIn, clarifyTries + 1, { by, via });
      // asked twice and still no answer: "Not reported" — the words are not noted down as data
      try { out = engine.reply(stateIn, ctx, 'skip', {}); } catch (e) { return recoverTurn(conv, answer, { by, via, step: 'understanding the answer', error: e }); }
      out.message = `I could not understand that, so I have marked it as not reported — the project office will follow up. ${String(out.message || '').replace(/^Okay, I've marked [^.]*\.\s*(The project office will follow up\.\s*)?/, '').replace(/^(Noted\.|Okay\.)\s*/, '')}`;
      thought = { ...thought, kind: 'gave_up' };
    } else if (thought?.kind === 'challenge' && !pending) return askChallenge(conv, answer, thought, { by, via, ctx });
  }
  if (pending && pending.kind !== 'clarify') {
    const unexplained = explanation === NOT_EXPLAINED;
    out.records.push({ question: pending.followUp, category: 'verification', field: explanation ? 'explanation' : 'correction', value: explanation || answer, kind: 'note', flags: ['challenged', pending.code, unexplained && 'needs_verification'].filter(Boolean), ...(pending.activity ? { activity: pending.activity } : {}) });
    if (explanation) out.state.summary = [...(out.state.summary || []), unexplained ? `${pending.label}: kept as reported — no reason given, to be verified` : `${pending.label}: kept as reported — reason: "${explanation}"`];
    out.message = `${unexplained ? 'I could not understand the reason, so the figure is kept and marked for verification by the office.' : explanation ? 'Thanks, noted the reason.' : 'Thanks, corrected.'} ${String(out.message || '').replace(/^(Noted\.|Okay\.)\s*/, '')}`;
  }

  // 1. Store every Q&A / extracted fact immediately
  const problems = [];
  const base = { conversation: conv._id, project: conv.project, building: conv.building, floor: conv.floor, engineer: conv.engineer, answer: heardOf(conv, answer) };
  // the chatbot's judgement of the answer: important ones are kept (with their question) when the conversation ends
  const how = keep ? 'forced'
    : pending && pending.kind !== 'clarify' ? (explanation === NOT_EXPLAINED ? 'unclear' : explanation ? 'explained' : 'corrected')
      : thought?.kind === 'gave_up' ? 'retry'
        : out.records.some((r) => r.field === 'follow_up_not_resolved') ? 'unresolved'
          : U?.action === 'answer_then_detour' ? 'new_topic' : 'answer';
  const judged = engMsgJudged(conv, answer, { kind: how, records: out.records, ai: U?.ai || null, note: keep ? keep.note : thought?.understood || null });
  // a routine answer that recorded nothing ("ok", "yes", "no issue") is not stored as a record either
  const toSave = out.records.length ? out.records
    : thought?.kind === 'gave_up' ? [{ question: stateIn.lastQuestion, category: 'note', field: 'not_understood', value: 'Not reported', kind: 'note', flags: ['not_understood'] }]
      : judged.important && !keep ? [{ question: conv.state.lastQuestion, category: 'note', field: 'answer', value: answer, kind: 'note' }] : [];
  let saved = [];
  try {
    if (toSave.length) saved = await Record.insertMany(toSave.map((r) => ({ ...base, ...r })));
  } catch (e) {
    log.error('records.save_failed', { conversation: String(conv._id), error: e.message, stack: e.stack });
    problems.push({ step: 'saving the answer details', error: e.message });
  }

  // 2. Update activities / progress history / milestones / action items (each step on its own)
  const applied = await applyOps(out.ops, conv);
  problems.push(...applied.failed.map((f) => ({ step: f.step, error: f.error })));
  // an issue not resolved by its date: the project office is alerted at once (its reply goes back to the engineer)
  const notResolved = out.records.filter((r) => r.field === 'follow_up_not_resolved');
  if (notResolved.length) await alertIssue(conv, notResolved, answer);

  conv.messages.push({ ...judged, by, via, ...(thought ? { check: { verdict: thought.kind === 'ok' ? 'ok' : thought.code, understood: thought.understood || null, source: thought.source } } : {}) });
  // the question was answered (or left): "related information" counting starts again for the next one
  conv.state = { ...out.state, _related: null, ...(conv.state?._memory ? { _memory: conv.state._memory } : {}) };
  conv.summary = out.state.summary;
  conv.lastActivityAt = new Date();
  if (['pending', 'initiated', 'ringing'].includes(conv.communicationStatus)) conv.communicationStatus = 'in_progress';
  conv.markModified('state');
  if (problems.length) {
    conv.saveErrors = [...(conv.saveErrors || []), ...problems.map((p) => ({ ...p, at: new Date(), answer }))].slice(-50);
    log.error('answer.partially_saved', { conversation: String(conv._id), problems });
  }

  let reply = out.message;
  if (out.done) {
    conv.status = 'completed';
    conv.completedAt = new Date();
    conv.communicationStatus = 'completed';
    conv.corrected = out.state.corrections > 0;
    // corrected, or the engineer was not sure about the summary: the project office verifies it
    const notConfirmed = conv.corrected || Boolean(out.state.unconfirmed);
    const confirmation = notConfirmed ? 'unconfirmed' : 'confirmed';
    if (!notConfirmed) {
      const recIds = (await Record.find({ conversation: conv._id }).lean()).filter((r) => r.kind === 'fact' && r.confirmation === 'unconfirmed').map((r) => r._id);
      await Record.updateMany({ _id: { $in: recIds } }, { $set: { confirmation: 'confirmed' } });
      await WorkItem.updateMany({ 'history.conversation': conv._id, progressConfirmation: 'unconfirmed' }, { $set: { progressConfirmation: 'confirmed' } });
    }
    await ProgressUpdate.updateMany({ conversation: conv._id, confirmation: 'unconfirmed' }, { $set: { confirmation } });
  }
  // the reply also raised something urgent: it comes before the next question
  if (U?.action === 'answer_then_detour') {
    try { reply = (await detourAfterAnswer(conv, U, { ...out, message: reply }, { ctx })).message; } catch (e) { log.error('detour.failed', { conversation: String(conv._id), error: e.message }); }
  }
  reply = mentionTopics(conv.state, reply);
  if (lead && !out.done) reply = `${lead} ${String(reply).replace(/^(Noted\.\s*)/, '')}`;
  // a date question about something the engineer already talked about: say so, instead of asking as if new
  const said = conv.state?.ctx?.relatedSaid;
  if (said && !lead && !out.done && stateIn.idx === out.state.idx && engine.expectation(out.state, ctx).type === 'date' && require('./extractor').extractDate(said, new Date(ctx.now)) && !/You mentioned/.test(reply)) {
    reply = `You mentioned "${said.length > 90 ? `${said.slice(0, 87)}…` : said}". ${reply}`;
    conv.state = { ...conv.state, ctx: { ...conv.state.ctx, relatedSaid: null } };
  }
  const phrased = await llm.phraseQuestion(reply, conv.language);
  conv.messages.push({ role: 'ai', text: phrased, via: via === 'voice' ? 'voice' : via });
  if (out.done) importance.compact(conv);
  await conv.save();

  let report = null;
  if (out.done) {
    log.info('conversation.completed', { id: String(conv._id), records: saved.length });
    try {
      report = await generateReport(conv._id);
      reply = `${phrased} The project office has received your update.`;
    } catch (e) {
      log.error('report.failed', { conversation: String(conv._id), error: e.message });
      reply = phrased; // the admin can regenerate the report from the conversation page
    }
  }
  await sendToWhatsApp(conv, phrased);
  notify(conv, 'call:update', { done: out.done });
  const next = out.done ? await startNext(conv) : null;
  return {
    next: next && { conversationId: next.conv._id, scope: next.conv.scope },
    message: out.done ? `${reply}${next ? " Now today's site report for your work." : ''}` : phrased, done: out.done, savedRecords: saved.length,
    spoken: phrased, // the chatbot's last words (a phone call ends with them; the stored chat keeps only the important points)
    report: report && { _id: report._id, fileName: report.fileName, version: report.version },
    progress: progressOf(out.state), extracted: hints || null,
  };
}

/**
 * Asks the engineer to confirm or explain an answer that does not fit (nothing of it is applied yet). The original
 * answer is kept; the next reply either explains it (the figure is kept with the reason) or corrects it.
 */
async function askChallenge(conv, answer, ch, { by, via, ctx }) {
  const w = (ctx?.workItems || []).find((x) => String(x._id) === String(conv.state?.cur));
  const label = w ? `${w.activity}${w.floor ? ` (${w.floor})` : ''}` : 'Answer';
  conv.state = {
    ...conv.state,
    _challenge: { kind: 'challenge', answer, followUp: ch.followUp, code: ch.code, source: ch.source, key: ch.key, question: conv.state?.lastQuestion || '', activity: w?.activity || null, label },
    _challenged: [...(conv.state?._challenged || []), ch.key],
  };
  conv.markModified('state');
  conv.messages.push({ ...engMsgJudged(conv, answer, { kind: 'questioned', note: ch.understood || null }), by, via, check: { verdict: ch.code, understood: ch.understood || null, source: ch.source } });
  const phrased = await llm.phraseQuestion(ch.followUp, conv.language);
  conv.messages.push({ role: 'ai', text: phrased, via: via === 'voice' ? 'voice' : via });
  conv.lastActivityAt = new Date();
  if (['pending', 'initiated', 'ringing'].includes(conv.communicationStatus)) conv.communicationStatus = 'in_progress';
  try {
    await Record.create({ conversation: conv._id, project: conv.project, building: conv.building, floor: conv.floor, engineer: conv.engineer, answer, question: conv.state._challenge.question, category: 'verification', field: 'questioned_answer', value: answer, kind: 'note', flags: ['challenged', ch.code, ch.source].filter(Boolean), ...(w ? { activity: w.activity } : {}), summary: ch.followUp });
  } catch (e) { log.warn('records.save_failed', { conversation: String(conv._id), error: e.message }); }
  await conv.save();
  log.info('answer.questioned', { conversation: String(conv._id), code: ch.code, source: ch.source });
  await sendToWhatsApp(conv, phrased);
  notify(conv, 'call:update', { done: false });
  return { message: phrased, done: false, savedRecords: 0, report: null, progress: progressOf(conv.state), extracted: null, questioned: { code: ch.code, source: ch.source } };
}

/**
 * The reply was not an answer (gibberish, a greeting, something else): nothing is noted down, the same question is
 * asked again — in the AI's words when it has a good follow-up, otherwise as "Sorry, I could not understand …".
 */
async function askClarify(conv, answer, thought, state, tries, { by, via }) {
  const question = String(state.lastQuestion || '').replace(/^(Sorry, I didn't catch[^.]*\.|Sorry, I could not understand[^.]*\.)\s*/, '');
  const said = heardOf(conv, answer);
  const text = thought.followUp || `Sorry, I could not understand "${said.length > 40 ? `${said.slice(0, 37)}…` : said}". ${question}`;
  conv.state = { ...state, _challenge: { kind: 'clarify', tries, question, followUp: text, code: thought.code, source: thought.source } };
  conv.markModified('state');
  conv.messages.push({ ...engMsg(conv, answer), important: false, by, via, check: { verdict: thought.code, understood: thought.understood || null, source: thought.source } });
  const phrased = await llm.phraseQuestion(text, conv.language);
  conv.messages.push({ role: 'ai', text: phrased, via: via === 'voice' ? 'voice' : via });
  conv.lastActivityAt = new Date();
  if (['pending', 'initiated', 'ringing'].includes(conv.communicationStatus)) conv.communicationStatus = 'in_progress';
  await conv.save();
  log.info('answer.not_understood', { conversation: String(conv._id), code: thought.code, source: thought.source, tries });
  await sendToWhatsApp(conv, phrased);
  notify(conv, 'call:update', { done: false });
  return { message: phrased, done: false, savedRecords: 0, report: null, progress: progressOf(conv.state), extracted: null, clarify: { code: thought.code, source: thought.source, tries } };
}

const NOT_EXPLAINED = 'no reason given (to be verified)';

/** The "why?" was answered with nonsense: the same "why?" again (nothing is noted down). */
async function repeatChallenge(conv, answer, pending, { by, via }) {
  const text = `Sorry, I could not understand "${answer.length > 40 ? `${answer.slice(0, 37)}…` : answer}". ${pending.followUp}`;
  conv.state = { ...conv.state, _challenge: { ...pending, tries: (pending.tries || 0) + 1 } };
  conv.markModified('state');
  conv.messages.push({ ...engMsg(conv, answer), important: false, by, via, check: { verdict: 'meaningless', understood: null, source: 'rule' } });
  const phrased = await llm.phraseQuestion(text, conv.language);
  conv.messages.push({ role: 'ai', text: phrased, via: via === 'voice' ? 'voice' : via });
  conv.lastActivityAt = new Date();
  await conv.save();
  await sendToWhatsApp(conv, phrased);
  notify(conv, 'call:update', { done: false });
  return { message: phrased, done: false, savedRecords: 0, report: null, progress: progressOf(conv.state), extracted: null, clarify: { code: 'meaningless', source: 'rule', tries: (pending.tries || 0) + 1 } };
}

/** "No, that is wrong" without a figure: the original question is asked again. */
async function askAgain(conv, answer, pending, state, { by, via }) {
  conv.state = state;
  conv.markModified('state');
  const text = `Okay. ${pending.question || state.lastQuestion || ''}`.trim();
  conv.messages.push({ ...engMsg(conv, answer), important: false, by, via });
  const phrased = await llm.phraseQuestion(text, conv.language);
  conv.messages.push({ role: 'ai', text: phrased, via: via === 'voice' ? 'voice' : via });
  conv.lastActivityAt = new Date();
  await conv.save();
  await sendToWhatsApp(conv, phrased);
  notify(conv, 'call:update', { done: false });
  return { message: phrased, done: false, savedRecords: 0, report: null, progress: progressOf(conv.state), extracted: null };
}

/** The answer could not be processed: keep the question, save the answer, ask again. */
async function recoverTurn(conv, answer, { by, via, step, error }) {
  const again = conv.state?.lastQuestion || '';
  // the same answer failed twice already: stop instead of asking the same question again
  const failedBefore = (() => { let k = 0; for (let i = conv.messages.length - 1; i >= 0 && k < 5; i -= 1) { const m = conv.messages[i]; if (m.role === 'engineer') continue; if (m.role === 'ai' && /^Sorry, I could not process that answer/.test(m.text)) k += 1; else break; } return k; })();
  if (failedBefore >= 2) {
    const text = 'Sorry, I am having trouble saving this answer. Everything you told me so far is saved, and the project office has been informed — they will follow up with you.';
    conv.messages.push({ ...engMsgJudged(conv, answer, {}), by, via });
    conv.messages.push({ role: 'ai', text, via: via === 'voice' ? 'voice' : via });
    conv.saveErrors = [...(conv.saveErrors || []), { at: new Date(), step, error: error.message, answer }].slice(-50);
    conv.status = 'completed';
    conv.completedAt = new Date();
    conv.communicationStatus = 'completed';
    conv.summary = `${conv.summary ? `${conv.summary} · ` : ''}Stopped after an answer could not be processed 3 times — please check with the engineer`;
    conv.lastActivityAt = new Date();
    importance.compact(conv);
    await conv.save();
    await sendToWhatsApp(conv, text);
    notify(conv, 'call:update', { done: true });
    return { message: text, done: true, savedRecords: 0, report: null, progress: progressOf(conv.state), extracted: null, recovered: true };
  }
  const text = `Sorry, I could not process that answer. Please say it again in a different way.${again ? ` ${again}` : ''}`;
  conv.messages.push({ ...engMsgJudged(conv, answer, {}), by, via });
  conv.messages.push({ role: 'ai', text, via: via === 'voice' ? 'voice' : via });
  conv.saveErrors = [...(conv.saveErrors || []), { at: new Date(), step, error: error.message, answer }].slice(-50);
  conv.lastActivityAt = new Date();
  await conv.save();
  await sendToWhatsApp(conv, text);
  notify(conv, 'call:update', { done: false });
  return { message: text, done: false, savedRecords: 0, report: null, progress: progressOf(conv.state), extracted: null, recovered: true };
}

/* =====================================================================
 * Daily building checklist (dashboards data capture)
 * =================================================================== */

/** Delivery on WhatsApp / phone for a new conversation (shared with activity calls). */
async function deliver(conv, eng, text) {
  let delivery = null;
  if (conv.channel === 'whatsapp') {
    delivery = await sendToWhatsApp(conv, text, 'call');
    conv.communicationStatus = delivery.status === 'failed' ? 'failed' : 'initiated';
    if (delivery.error) conv.communicationError = delivery.error;
  } else if (conv.channel === 'voice') {
    const voice = require('./twilioVoice');
    try {
      const call = await voice.placeCall(conv, eng);
      conv.voice = { callSid: call.sid, status: call.status };
      conv.communicationStatus = 'initiated';
      delivery = { status: 'initiated', error: null };
    } catch (e) {
      conv.communicationStatus = 'failed';
      conv.communicationError = e.message;
      delivery = { status: 'failed', error: e.message };
      log.error('voice.call_failed', { id: String(conv._id), error: e.message });
    }
  }
  return delivery;
}

/**
 * Start the daily checklist for a building. The building comes from the engineer's assignment;
 * when none is assigned the chat asks which building (buildingId may be empty).
 */
/** Open activities of this engineer in this building (their floors) that still need today's progress. */
async function pendingWorkOf(engineer, building, floors = []) {
  const key = P.dayKey();
  const R = require('./buildingRollup');
  const base = building.projectBuilding || building.name;
  const norm = (v) => String(v || '').trim().toLowerCase();
  const acts = (await WorkItem.find({ project: building.project, responsibleEngineer: engineer, status: { $nin: ['completed', 'on_hold'] } }).lean())
    .filter((a) => R.sameBuilding(a.building, base))
    .filter((a) => !floors.length || !a.floor || floors.some((f) => norm(f) === norm(a.floor)))
    .filter((a) => !a.plannedStart || P.dayKey(a.plannedStart) <= key || a.status === 'in_progress');
  if (!acts.length) return [];
  const done = new Set((await ProgressUpdate.find({ activity: { $in: acts.map((a) => a._id) }, date: key }).select('activity').lean()).map((u) => String(u.activity)));
  return acts.filter((a) => !done.has(String(a._id)));
}

/** Work first, then the site report: when the work conversation is finished, its daily report starts. */
async function startNext(conv) {
  const nx = conv.next;
  if (!nx || nx.scope !== 'building' || conv.nextConversation) return null;
  try {
    const r = await startChecklist({ project: conv.project, engineer: conv.engineer, buildingId: nx.buildingId, channel: conv.channel, startedBy: nx.startedBy || 'AI', startedById: conv.startedBy, trigger: conv.trigger, workFirst: false, chained: true });
    await Conversation.updateOne({ _id: conv._id }, { $set: { nextConversation: r.conv._id } });
    return r;
  } catch (e) {
    log.warn('conversation.next_failed', { conversation: String(conv._id), error: e.message });
    return null;
  }
}

async function startChecklist({ project, engineer, buildingId, channel = 'chat', startedBy, startedById, trigger = 'manual', workFirst = true, chained = false }) {
  if (!engineer) throw httpError(400, 'Engineer is required');
  if (!['chat', 'whatsapp', 'voice'].includes(channel)) throw httpError(400, 'Channel must be chat, whatsapp or voice');
  const eng = await User.findOne({ _id: engineer, role: 'engineer', deletedAt: null, active: true }).lean();
  if (!eng) throw httpError(400, 'This engineer is not active');
  if (channel === 'whatsapp') { const reason = notifier.unreachableReason(eng); if (reason) throw httpError(400, `Cannot start the conversation on WhatsApp: ${reason}`); }
  if (channel === 'voice') { const reason = require('./twilioVoice').unreachableReason(eng); if (reason) throw httpError(400, `Cannot place the phone call: ${reason}`); }

  let building = null;
  if (buildingId) {
    building = await Building.findOne({ _id: buildingId, active: { $ne: false } }).lean();
    if (!building) throw httpError(404, 'Building not found');
    if (building.engineer && String(building.engineer) !== String(engineer)) {
      const mine = await daily.reportBuildingsOf(engineer);
      if (!mine.some((m) => String(m.building._id) === String(building._id))) throw httpError(400, `${building.name} is reported by another engineer`);
    }
    building._reportFloors = await daily.reportFloorsOf(engineer, building);
  } else {
    building = await daily.buildingOf(engineer, project || undefined);
  }
  const floorsText = building?._reportFloors?.length ? require('./team').floorsLabel(building._reportFloors, (await require('../models').Project.findById(building.project).select('buildings').lean())?.buildings?.find((x) => require('./buildingRollup').sameBuilding(x.name, building.projectBuilding || building.name))?.floors) : '';
  const proj = building ? building.project : project || (eng.projects || [])[0];
  if (!proj) throw httpError(400, 'No project found for this engineer');

  const active = await Conversation.findOne({ engineer, status: 'active', scope: 'building' });
  if (active) throw httpError(409, 'A daily report conversation is already in progress for this engineer', { conversationId: active._id });
  const workRunning = await Conversation.findOne({ engineer, status: 'active', scope: 'engineer', 'next.scope': 'building' });
  if (workRunning) throw httpError(409, "Your work update is in progress; today's site report follows it", { conversationId: workRunning._id });

  // first the work going on (the engineer's activities, floor by floor), then the site report
  if (workFirst && building) {
    const busy = await Conversation.findOne({ engineer, project: building.project, status: 'active', scope: 'engineer' }).lean();
    if (!busy) {
      // the activities going on at site (on the engineer's floors), one by one
      const pending = await pendingWorkOf(engineer, building, building._reportFloors || []);
      if (pending.length) {
        const names = [...new Set(pending.map((a) => a.activity))];
        return startActivityCall({ project: building.project, engineer, channel, startedBy, startedById, scope: 'engineer', activities: pending.map((a) => a._id), trigger, next: { scope: 'building', buildingId: String(building._id), startedBy } });
      }
    }
  }
  if (channel === 'whatsapp') {
    const waActive = await Conversation.findOne({ engineer, status: 'active', channel: 'whatsapp' });
    if (waActive) throw httpError(409, 'This engineer already has a conversation running on WhatsApp', { conversationId: waActive._id });
  }

  const initiator = trigger === 'manual' && startedById && String(startedById) === String(engineer) && channel === 'chat' ? 'engineer' : 'admin';
  const reportDate = P.dayKey();
  const draft = { engineer, buildingId: building?._id, reportDate, initiator, channel };
  const ctx = await daily.loadBuildingContext(draft, { initiator });
  if (chained) ctx.chained = true;
  const out = checklist.start(ctx);
  const text = await llm.phraseQuestion(out.message, eng.language || 'english');
  const conv = await Conversation.create({
    project: proj, scope: 'building', building: building?.name || '', floor: floorsText, buildingId: building?._id, reportDate,
    engineer, channel, language: eng.language || 'english', trigger, startedBy: startedById, initiator, state: out.state,
    status: out.done ? 'completed' : 'active', completedAt: out.done ? new Date() : undefined,
    communicationStatus: 'pending', lastActivityAt: new Date(),
    messages: [{ role: 'ai', text, via: channel === 'voice' ? 'voice' : channel === 'whatsapp' ? 'whatsapp' : 'app' }],
  });
  log.info('checklist.started', { id: String(conv._id), engineer: String(engineer), building: building?.name || null, channel, trigger });
  const delivery = out.done ? null : await deliver(conv, eng, text);
  conv.attempts = 1;
  await conv.save();
  notify(conv, 'call:new', { projectName: building?.name || 'Daily site report', startedBy, initiator: conv.initiator });
  return { conv, message: text, delivery };
}

async function answerChecklist(conv, answer, { by, via, ctx: given = null, U = null, lead = null, keep = null }) {
  let ctx = given;
  let out;
  let explained = null;
  let corrected = false;
  let redo = false; // "no, that is wrong" without the right figure: the read-back asks again
  let clarifyTries = 0;
  let stateBefore = conv.state;
  try {
    if (!ctx) ctx = await daily.loadBuildingContext(conv);
    // a question about doubtful figures is open (the section is waiting for its read-back)
    const pending = conv.state?._challenge || null;
    let stateIn = conv.state;
    let useAnswer = answer;
    if (pending?.kind === 'clarify') {
      const { _challenge, ...rest } = conv.state; // eslint-disable-line no-unused-vars
      stateIn = rest; // the reply is the answer to the same question
      clarifyTries = pending.tries || 1;
    } else if (pending && check.meaningless(answer) && (pending.tries || 0) < check.MAX_CLARIFY) {
      return repeatChallenge(conv, answer, pending, { by, via });
    } else if (pending) {
      const { _challenge, ...rest } = conv.state; // eslint-disable-line no-unused-vars
      const how = check.meaningless(answer) ? 'explain' : check.resolve(answer);
      // explained: the figures stand, with the reason; "no …": the read-back step takes the correction
      if (how === 'explain') {
        explained = { section: pending.section, question: pending.followUp, answer: check.meaningless(answer) ? NOT_EXPLAINED : answer, code: pending.code, at: new Date() };
        stateIn = { ...rest, explanations: [...(rest.explanations || []), explained] };
        useAnswer = 'yes';
      } else { stateIn = rest; corrected = true; redo = how === 'redo'; useAnswer = redo ? 'no' : check.correctionOf(answer); }
    }
    stateBefore = stateIn;
    out = checklist.reply(stateIn, ctx, useAnswer);
    if (out.setBuilding) {
      const b = await Building.findById(out.setBuilding).lean();
      conv.buildingId = b._id;
      conv.building = b.name;
      conv.project = b.project;
      ctx = await daily.loadBuildingContext(conv);
      const r = checklist.resume(out.state, ctx);
      out = { ...out, state: r.state, message: `${out.message} ${r.message}` };
    }
  } catch (e) {
    log.error('checklist.failed', { conversation: String(conv._id), phase: conv.state?.phase, answer, error: e.message, stack: e.stack });
    return recoverTurn(conv, answer, { by, via, step: 'understanding the answer', error: e });
  }

  // the thinking step: an answer at all? figures that do not fit (piles with no rig, work with no workers …)?
  let questioned = null;
  let thought = null;
  if ((!conv.state?._challenge || conv.state._challenge.kind === 'clarify') && !out.setBuilding) {
    try { thought = await check.checkReport({ before: stateBefore, after: out, ctx, answer }); } catch (e) { log.warn('answer_check.failed', { conversation: String(conv._id), error: e.message }); }
    if (thought?.kind === 'clarify') {
      if (clarifyTries < check.MAX_CLARIFY) return askClarify(conv, answer, thought, stateBefore, clarifyTries + 1, { by, via });
      // asked twice and still no answer: "Not reported" — the words are not noted down as data
      out = checklist.reply(stateBefore, ctx, 'skip');
      out.message = `I could not understand that, so I have marked it as not reported. ${String(out.message || '').replace(/^Okay, skipping [^—]*— it is saved as Not reported\.\s*/, '').replace(/^(No problem[^.]*\.|Okay\.)\s*/, '')}`;
      thought = { ...thought, kind: 'gave_up' };
    } else if (thought?.kind === 'challenge') questioned = thought;
  }
  if (questioned) {
    out.state = {
      ...out.state,
      _challenge: { kind: 'challenge', followUp: questioned.followUp, code: questioned.code, source: questioned.source, key: questioned.key, section: out.state.cur?.key, readback: out.message },
      _challenged: [...(out.state._challenged || []), questioned.key],
    };
    out.message = `${/^Saved\./.test(out.message) ? 'Saved. ' : ''}${questioned.followUp}`;
    out.records = [...(out.records || []), { question: questioned.followUp, category: 'verification', field: 'questioned_answer', value: answer, kind: 'note', flags: ['challenged', questioned.code, questioned.source].filter(Boolean) }];
    log.info('answer.questioned', { conversation: String(conv._id), code: questioned.code, source: questioned.source });
  }
  if (explained) {
    const unexplained = explained.answer === NOT_EXPLAINED;
    out.message = `${unexplained ? 'I could not understand the reason, so the figures are kept and marked for verification by the office.' : 'Thanks, noted the reason.'} ${String(out.message || '').replace(/^(Saved\.)\s*/, 'Saved. ')}`;
    out.records = [...(out.records || []), { question: explained.question, category: 'verification', field: 'explanation', value: explained.answer, kind: 'note', flags: ['challenged', explained.code, unexplained && 'needs_verification'].filter(Boolean) }];
    out.save = { ...(out.save || {}), explanations: out.state.explanations || [explained] };
  } else if (corrected && out.records) {
    out.records = [...out.records, { question: conv.state?._challenge?.followUp, category: 'verification', field: 'correction', value: answer, kind: 'note', flags: ['challenged'] }];
  }

  // the chatbot's judgement of the answer: important ones are kept (with their question) when the conversation ends
  const how = keep ? 'forced'
    : explained ? (explained.answer === NOT_EXPLAINED ? 'unclear' : 'explained')
      : redo ? 'again'
        : corrected ? 'corrected'
          : thought?.kind === 'gave_up' ? 'retry'
            : questioned ? 'questioned'
              : U?.action === 'answer_then_detour' ? 'new_topic' : 'answer';
  const judged = engMsgJudged(conv, answer, { kind: how, records: out.records, ai: U?.ai || null, note: keep ? keep.note : thought?.understood || null });
  // a routine answer ("yes" to a read-back, "no issue") is not stored as a record either
  if (!judged.important) out.records = (out.records || []).filter((r) => r.category !== 'checklist');
  conv.messages.push({ ...judged, by, via, ...(thought ? { check: { verdict: thought.kind === 'ok' ? 'ok' : thought.code, understood: thought.understood || null, source: thought.source } } : {}) });
  out.state = { ...out.state, _related: null, ...(conv.state?._memory ? { _memory: conv.state._memory } : {}) };
  if (U?.action === 'answer_then_detour') {
    conv.state = out.state;
    try { out.message = (await detourAfterAnswer(conv, U, out, { ctx })).message; out.state = conv.state; } catch (e) { log.error('detour.failed', { conversation: String(conv._id), error: e.message }); }
  }
  if (lead && !out.done) out.message = `${lead} ${String(out.message).replace(/^(Okay, skipping [^—]*— it is saved as Not reported\.\s*|No problem[^.]*\.\s*)/, '')}`;
  const phrased = await llm.phraseQuestion(out.message, conv.language);
  conv.messages.push({ role: 'ai', text: phrased, via: via === 'voice' ? 'voice' : via });
  const problems = [];
  try {
    if (out.records.length) await Record.insertMany(out.records.map((r) => ({ conversation: conv._id, project: conv.project, building: conv.building, engineer: conv.engineer, answer: heardOf(conv, answer), ...r })));
  } catch (e) { problems.push({ step: 'saving the answer details', error: e.message }); }

  // save each confirmed section straight away (and the chat with it)
  if (ctx.building && (out.save || out.done)) {
    try {
      const rec = await daily.saveFields(conv, out.save || {}, { building: ctx.building, engineer: ctx.engineer });
      conv.dailyRecord = rec._id;
    } catch (e) {
      log.error('checklist.save_failed', { conversation: String(conv._id), error: e.message, stack: e.stack });
      problems.push({ step: 'saving the daily record', error: e.message });
    }
  }
  if (ctx.building && out.itemOps?.length) problems.push(...await daily.applyItemOps(conv, out.itemOps, { building: ctx.building, today: conv.reportDate }));

  conv.state = out.state;
  conv.markModified('state');
  conv.lastActivityAt = new Date();
  if (['pending', 'initiated', 'ringing'].includes(conv.communicationStatus)) conv.communicationStatus = 'in_progress';
  if (problems.length) conv.saveErrors = [...(conv.saveErrors || []), ...problems.map((p) => ({ ...p, at: new Date(), answer }))].slice(-50);
  if (out.done) {
    conv.status = 'completed';
    conv.completedAt = new Date();
    conv.communicationStatus = 'completed';
    conv.corrected = (out.state.corrections || 0) > 0;
    conv.summary = `Daily report ${conv.reportDate}${out.state.notReported?.length ? ` · Not reported: ${out.state.notReported.join(', ')}` : ''}`;
    importance.compact(conv);
  }
  await conv.save();
  await sendToWhatsApp(conv, phrased);
  notify(conv, 'call:update', { done: out.done });
  if (out.done) realtime.toAdmins('dashboard:update', { building: conv.building, buildingId: conv.buildingId, date: conv.reportDate });
  return { message: phrased, done: out.done, savedRecords: out.records.length, report: null, progress: progressOf(out.state), extracted: null };
}

/** "Apart from this, is there any other issue …" — after topics the engineer already raised, say so. */
function mentionTopics(state, message) {
  const topics = (state?._memory?.topics || []).filter((t) => t.summary);
  if (!topics.length || !/Apart from this, is there any other issue at site/.test(String(message))) return message;
  const what = topics.slice(-2).map((t) => (t.category === 'safety' ? `the safety ${t.urgent ? 'incident' : 'issue'}` : `the ${t.category} issue`));
  return String(message).replace('Apart from this, is there any other issue at site', `Apart from ${[...new Set(what)].join(' and ')} you told me about, is there any other issue at site`);
}

module.exports = { startCall, answerCall, progressOf, notify, httpError, startNext, pendingWorkOf };
