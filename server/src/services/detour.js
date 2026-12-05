/**
 * A new topic in the middle of a question — "Actually, a worker fell while working at height."
 *
 * The engineer can change the subject at any time. The question that was open is parked (the question engines'
 * state is not touched), the new topic is talked through one question at a time, and then the chatbot comes back
 * to the parked question: "Now, coming back to what I asked earlier: How many additional workers are required?"
 *
 *  - Safety incidents (a fall, an injury, fire, electric shock, a collapse) come first, always: the project office
 *    is alerted at once, and the chatbot asks about the person, the place, how it happened and whether the area is
 *    safe — skipping anything the engineer already said.
 *  - Other new topics (material, manpower, machinery, drawings, approvals, quality, …) are noted as an action item
 *    after one or two questions (which work is affected, by when).
 *
 * Pure functions: they return messages, records and ops; callService saves them.
 */
const X = require('./extractor');

const PERSON = '(worker|workers|labour|labourer|labor|labours|mazdoor|majdoor|helper|mistri|mistry|karigar|carpenter|fitter|operator|mason|welder|electrician|plumber|painter|rigger|someone|somebody|man|aadmi|admi|banda|person|guy|ladka|he|she|wo|woh|ek)';
const RE = {
  fall: [
    new RegExp(`\\b${PERSON}\\b[^.?!]{0,40}?\\b(fell|has fallen|fallen|slipped|fall|gir (gaya|gayi|gaye|pada|padi|pade)|gira|girgaya)\\b`, 'i'),
    /\b(fell|fallen|falling|slipped|gir (gaya|gayi|pada)|gira)\b[^.?!]{0,30}\b(from|off|se)\b[^.?!]{0,25}\b(height|scaffold\w*|upar|top|slab|floor|ladder|seedhi|sidhi|shuttering|roof|chhat|terrace|building|tower|lift (pit|shaft)|staging|platform)\b/i,
    /\b(fall from height|upar se gir\w*|fell from height|working at height[^.?!]{0,20}(fell|fall|gir))\b/i,
  ],
  injury: [
    new RegExp(`\\b${PERSON}\\b[^.?!]{0,40}?\\b(injured|got hurt|hurt|chot (lagi|lag gayi|aayi|aai)|ghayal|zakhmi|bleeding|fracture)\\b`, 'i'),
    /\b(injury|injuries|accident|haadsa|hadsa|durghatna|chot lagi|chot lag gayi|ghayal ho\w*|haddi tut\w*)\b/i,
  ],
  medical: [/\b(hospital|ambulance|first aid|unconscious|behosh)\b/i],
  electric: [/\b(electric shock|shock (laga|lag gaya|lagi)|current (laga|lag gaya|lagi)|electrocut\w*)\b/i],
  fire: [/\b(caught fire|fire (broke|has broken|accident|at site|in the|on the|lag)|aag (lag|lagi|lag gayi))\b/i],
  collapse: [/\b(collapsed?|collapse (ho|hua|hui)|(wall|deewar|diwar|slab|shuttering|scaffold\w*|trench|excavation|staging|formwork|centering) (fell|gir|dhas|collapsed?|came down)|cave[- ]?in|dhas (gaya|gayi))\b/i],
  death: [/\b(died|dead|death|expired|maut|mar gaya|fatal|fatality)\b/i],
};
const NEGATED = /\b(no|koi|zero|nil|without|bina)\s+(accidents?|incidents?|injur(y|ies)|haadsa|chot)\b|\b(accident|incident|injury)[- ]free\b|\bno ?(one|body) (was |got )?(hurt|injured)\b|\bkoi (chot|accident|incident) nahi\b|\b(accident|incident|injury) nahi hu(a|i)\b/i;
const NEAR_MISS = /\bnear ?miss\b|\bbal bal bach\w*|\bbach gaya\b/i;
const UNSAFE = /\b(no helmet|without helmet|bina helmet|no harness|without harness|bina harness|unsafe|ppe (nahi|missing|not)|open edge|no railing|no barricad\w*|safety net (missing|nahi)|safety (issue|problem|hazard|concern)|serious safety)\b/i;
const SWITCH = /\b(actually|by the way|btw|one more thing|ek aur baat|aur ek baat|also|waise|ek problem|another (issue|problem)|ek issue|separately|alag se|important baat|urgent)\b/i;
// a clear change of subject at the start of the reply ("Actually, …", "Ek aur baat …", "By the way …")
const SWITCH_START = /^\s*(sir[,\s]+|ji[,\s]+)?(actually|by the way|btw|one more thing|ek aur baat|aur ek baat|ek baat aur|another (issue|problem|thing)|separately|alag se|waise|important baat|urgent)\b/i;
const LOCATION = /\b(\d+(st|nd|rd|th)?\s*(floor|manzil|level)|ground floor|basement|terrace|roof|lift (pit|shaft)|stair(case)?|tower\s+\w+|block\s+\w+|wing\s+\w+|first floor|second floor|third floor|fourth floor|fifth floor)\b/i;

const any = (list, t) => list.some((re) => re.test(t));

/**
 * What new topic does this text raise? { category, urgent, kinds: [...], person, nearMiss, location, medical } or null.
 * Urgent = a person is (or may be) hurt, or a fire / collapse / electric shock / death.
 */
function detect(text) {
  const t = X.indic(String(text || ''));
  const kinds = Object.keys(RE).filter((k) => any(RE[k], t));
  const negated = NEGATED.test(t);
  const hard = kinds.filter((k) => ['fall', 'electric', 'fire', 'collapse', 'death'].includes(k));
  const soft = kinds.filter((k) => ['injury', 'medical'].includes(k));
  const nearMiss = NEAR_MISS.test(t);
  const info = {
    person: new RegExp(`\\b${PERSON}\\b`, 'i').test(t) && kinds.length > 0,
    location: LOCATION.test(t),
    // already said how the person is (then "is the worker getting medical attention?" is not asked)
    medical: /\b(hospital|ambulance|first aid|doctor|stable|discharged|dressing|bandage|ilaaj|treatment|(minor|small|chhoti|halki|serious|gambhir) (injury|injuries|chot)|not (seriously )?(hurt|injured)|is (fine|ok|okay) now|theek hai (woh|wo)|(woh|wo) theek hai)\b/i.test(t),
    nearMiss,
  };
  if (hard.length || (soft.length && !negated)) return { category: 'safety', urgent: !nearMiss || hard.some((k) => k !== 'fall'), kinds: [...hard, ...(negated ? [] : soft)], ...info };
  if (nearMiss || UNSAFE.test(t)) return { category: 'safety', urgent: false, kinds: nearMiss ? ['near_miss'] : ['unsafe'], ...info };
  const cats = X.classifyReason(t).filter((c) => c !== 'safety');
  if (cats.length) return { category: cats[0], urgent: false, kinds: [], ...info };
  return null;
}

/** "9 workers chahiye. Also a worker fell from the scaffolding" → { incident: "Also a worker fell …", rest: "9 workers chahiye" } */
function splitIncident(text) {
  const parts = String(text || '').split(/(?<=[.!?;])\s+|\s*,\s*(?=(?:and|aur|but|lekin|also|par|actually|waise)\b)|\s+(?=(?:and|aur|but|lekin|par)\s+(?:ek|a|one|the|hamara|our|my|\d+)\b)/i).map((p) => p.trim()).filter(Boolean);
  const incident = [];
  const rest = [];
  for (const p of parts) (detect(p)?.urgent || (detect(p)?.category === 'safety' && detect(p).kinds.length) ? incident : rest).push(p);
  return { incident: incident.join(' '), rest: rest.join(' ').replace(/^(and|aur|but|lekin|also|par)\s+/i, '').trim() };
}

/** The category a question is about (so "labour kam hai" to a manpower question is an answer, not a new topic). */
function categoryOfQuestion(phase, question) {
  const p = String(phase || '');
  if (/^q_mp|^is_mp|labour|^manpower/.test(p)) return 'manpower';
  if (/^q_equip|^is_mc|^pm:/.test(p)) return 'machinery';
  if (/^is_(which|qty)|^procurement:/.test(p)) return 'material';
  if (/^safety:/.test(p)) return 'safety';
  if (/^(q_reason|wi_reason|ck_ask|ck_detail|issues:|slip_why|oi_new)/.test(p)) return 'any'; // a reason / an issue: any topic is an answer
  const q = String(question || '').toLowerCase();
  if (/\b(holding up|reason|why|issue|problem|incident|near miss|hindrance)\b/.test(q)) return 'any';
  // a question inside a thread ("When will the additional workers be available?") belongs to that thread
  if (/\b(workers?|labou?r|manpower|trade|mason|helper|carpenter|mistri)\b/.test(q)) return 'manpower';
  if (/\b(material|cement|steel|sand|aggregate|plywood|bricks?|deliver\w*|arrive|supply)\b/.test(q)) return 'material';
  if (/\b(machine|machinery|rig|crane|mixer|pump|repair\w*|operational|equipment)\b/.test(q)) return 'machinery';
  if (/\b(responsible|who will|who is)\b/.test(q)) return 'any';
  return 'progress';
}

/* ------------------------------------------------------------------ */
/* the detour itself                                                    */
/* ------------------------------------------------------------------ */
const ACK = {
  death: "I'm very sorry to hear this.",
  fall: "I'm sorry to hear that — the worker's safety comes first.",
  injury: "I'm sorry to hear that — the worker's safety comes first.",
  electric: "That's serious — the worker's safety comes first.",
  fire: "That's serious — I hope everyone is safe.",
  collapse: "That's serious — I hope nobody is hurt.",
  near_miss: 'Thank you for reporting the near miss — that matters.',
  unsafe: 'Thank you for raising it — safety comes first.',
};
const Q = {
  what: 'What happened — is anyone hurt?',
  care: 'Is the worker getting medical attention, and how serious is the injury?',
  death_actions: 'Has the work been stopped, and have the project head and the authorities been informed?',
  where: 'Where did it happen — which building and floor?',
  how_fall: 'How did the fall happen — was the worker wearing a safety harness, and was there edge protection or a safety net?',
  how_fire: 'Is the fire fully out now, and was anyone hurt?',
  how_electric: 'Has the power supply there been isolated and checked?',
  how_collapse: 'What collapsed, and is anyone trapped or hurt?',
  how: 'Briefly, how did it happen?',
  secure: 'Has the work there been stopped and the area made safe until it is checked?',
  prevent: "What has been done so that it doesn't happen again?",
};
const ISSUE_Q = {
  impact: 'Which work or floor is this affecting?',
  count: 'How many more workers are needed?',
  when: {
    material: 'By when do you need it at site?',
    manpower: 'By when do you need them?',
    machinery: 'When do you expect it to be working again?',
    drawing: 'By when do you need it?',
    approval: 'By when do you need it?',
    payment: 'By when does it need to be cleared?',
    weather: 'How long do you expect the work to be affected?',
    quality: 'What is being done to fix it?',
    other: 'By when should this be sorted out?',
  },
};
const LABEL = { material: 'material issue', manpower: 'manpower shortage', machinery: 'machinery problem', drawing: 'drawing issue', approval: 'approval issue', payment: 'payment issue', weather: 'weather hold-up', quality: 'quality issue', other: 'issue', safety: 'safety issue' };

function safetySteps(topic, known = {}) {
  const k = new Set(topic.kinds || []);
  const steps = [];
  if (!k.size || (k.size === 1 && k.has('unsafe') && !known.what)) steps.push('what');
  if (k.has('death')) steps.push('death_actions');
  else if (topic.person && (k.has('fall') || k.has('injury') || k.has('electric')) && !topic.medical) steps.push('care');
  if (!topic.location) steps.push('where');
  if (k.has('fall')) steps.push('how_fall');
  else if (k.has('fire')) steps.push('how_fire');
  else if (k.has('electric')) steps.push('how_electric');
  else if (k.has('collapse')) steps.push('how_collapse');
  else if (k.size && !k.has('unsafe')) steps.push('how');
  steps.push(topic.nearMiss ? 'prevent' : 'secure');
  return [...new Set(steps)];
}

function issueSteps(topic, text) {
  const steps = [];
  if (!topic.location && !topic.activityNamed) steps.push('impact');
  if (topic.category === 'manpower' && X.extractCount(text) == null && !/\d/.test(text)) steps.push('count');
  if (!X.extractDate(text)) steps.push('when');
  return steps;
}

const summaryOf = (text) => {
  const t = String(text || '').replace(/^\s*(actually|by the way|btw|one more thing|also|waise|ek aur baat|aur ek baat|sir|ji)[,:]?\s*/i, '').replace(/\s+/g, ' ').trim();
  return t.length > 160 ? `${t.slice(0, 157)}…` : t;
};

function questionFor(d, step) {
  if (d.category === 'safety') return Q[step];
  if (step === 'when') return ISSUE_Q.when[d.category] || ISSUE_Q.when.other;
  return ISSUE_Q[step];
}

/**
 * Starts talking about a new topic. `parked` is the question that was open (asked again at the end).
 * Returns { detour, message, records, ops, alert }.
 */
function start(topic, statement, { parked, ctx = {}, now = new Date() }) {
  const activityNamed = (ctx.workItems || []).some((w) => String(statement).toLowerCase().includes(String(w.activity || '').toLowerCase()));
  const t = { ...topic, activityNamed };
  const steps = t.category === 'safety' ? safetySteps(t) : issueSteps(t, statement);
  const summary = summaryOf(statement);
  const d = { category: t.category, urgent: Boolean(t.urgent), kinds: t.kinds || [], summary, statement: String(statement), steps, answers: {}, parked: parked || null, startedAt: now.toISOString(), tries: 0 };
  const records = [{
    category: t.category === 'safety' ? 'safety' : t.category, field: t.category === 'safety' ? (t.urgent ? 'incident' : 'safety_issue') : 'issue',
    value: summary, kind: 'note', confirmation: t.category === 'safety' ? 'verify' : 'unconfirmed',
    flags: [...(t.urgent ? ['urgent', 'incident'] : []), 'raised_in_conversation', ...(t.kinds || [])],
  }];
  const ack = t.category === 'safety'
    ? ACK[(t.kinds || []).find((k) => ACK[k]) || 'unsafe']
    : `Noted — ${LABEL[t.category] || 'issue'}: ${summary.replace(/[.\s]+$/, '')}.`;
  const lead = t.category !== 'safety' && parked ? ' Let me note this first, then we will come back to my question.' : '';
  const step = steps[0];
  const msg = step ? `${ack}${lead} ${questionFor(d, step)}` : ack;
  d.asked = step || null;
  return { detour: d, message: msg.trim(), records, ops: [], alert: t.urgent };
}

const SKIP = /^\s*(skip|later|baad (mein|me)|leave it|chhodo|chodo|that's all|bas|bas itna|nothing more|aur kuch nahi)\s*[.!]?\s*$/i;

/**
 * The engineer's answer to the detour's current question. Returns { detour (null when finished), message, records,
 * ops, finished, summaryLine }.
 */
function reply(d, answer, { meaningless = () => false, now = new Date() } = {}) {
  const step = d.asked;
  const a = String(answer || '').trim();
  const records = [];
  if (step && !SKIP.test(a)) {
    if (meaningless(a) && d.tries < 1) {
      d.tries += 1;
      return { detour: d, message: `Sorry, I could not understand "${a.length > 40 ? `${a.slice(0, 37)}…` : a}". ${questionFor(d, step)}`, records, ops: [], finished: false, clarify: true };
    }
    d.tries = 0;
    if (!meaningless(a)) {
      d.answers[step] = a;
      records.push({ category: d.category === 'safety' ? 'safety' : d.category, field: `${d.category === 'safety' ? 'incident' : 'issue'}_${step.replace(/^how_.*/, 'how')}`, value: a, kind: 'note', question: questionFor(d, step), flags: d.urgent ? ['urgent'] : [] });
    }
    d.steps = d.steps.filter((s) => s !== step);
    // "what happened" told us more: plan the rest again (a person hurt → ask about them, …)
    if (step === 'what' && d.category === 'safety') {
      const again = detect(`${d.statement}. ${a}`);
      if (again && again.category === 'safety') {
        d.kinds = [...new Set([...(d.kinds || []), ...again.kinds])];
        d.urgent = d.urgent || again.urgent;
        d.steps = safetySteps({ ...again, kinds: d.kinds }, { what: true }).filter((s) => s !== 'what' && !(s in d.answers));
      }
    }
    if (step !== 'what' && d.category !== 'safety') {
      // a date or a number given early answers later steps too
      if (X.extractDate(a, now)) d.steps = d.steps.filter((s) => s !== 'when');
    }
  } else {
    d.steps = [];
  }
  const next = d.steps[0];
  if (next) {
    d.asked = next;
    return { detour: d, message: `${reaction(step, a, d)} ${questionFor(d, next)}`, records, ops: [], finished: false };
  }
  const done = finish(d, now);
  return { ...done, records: [...records, ...done.records] };
}

const NO = /\b(no|nahi|not yet|abhi nahi|nope|na)\b/i;
const MISSING_PROTECTION = /\b(no|nahi|bina|without|not)\b[^.?!]{0,20}\b(harness|railing|net|edge protection|barricad\w*|guard ?rail)\b|\b(harness|railing|net|edge protection|barricad\w*|guard ?rail)\b[^.?!]{0,20}\b(nahi|not|missing|no)\b/i;
/** A short, human reaction to what the engineer just said (then the next question). */
function reaction(step, a, d) {
  if (step === 'care' && NO.test(a) && !/\b(hospital|first aid|doctor)\b/i.test(a)) return 'Please make sure the worker gets first aid and medical attention right away.';
  if (step === 'care' && /\b(hospital|first aid|doctor|ambulance)\b/i.test(a)) return 'Good that he is being looked after.';
  if (/^how/.test(step) && MISSING_PROTECTION.test(a)) return 'Noted — the protection was missing; that has to be in place before anyone works there again.';
  if (step === 'where') return 'Okay.';
  const acks = ['Thank you.', 'Understood.', 'Okay, noted.'];
  return acks[Object.keys(d.answers || {}).length % acks.length];
}

/** The topic is done: one action item for the project office, one line for the read-back, back to the question. */
function finish(d, now = new Date()) {
  const A = d.answers || {};
  const due = A.when ? X.extractDate(A.when, now) : X.extractDate(d.statement, now);
  const parts = [d.summary];
  if (A.care || A.death_actions) parts.push(`condition/action: ${A.care || A.death_actions}`);
  if (A.where || A.impact) parts.push(`where: ${A.where || A.impact}`);
  const how = A.how_fall || A.how_fire || A.how_electric || A.how_collapse || A.how;
  if (how) parts.push(`how: ${how}`);
  if (A.count) parts.push(`workers needed: ${A.count}`);
  if (A.secure) parts.push(`area made safe: ${A.secure}`);
  if (A.prevent) parts.push(`prevention: ${A.prevent}`);
  if (A.when && !due) parts.push(`when: ${A.when}`);
  const description = d.category === 'safety'
    ? `${d.urgent ? 'URGENT safety incident' : 'Safety issue'}: ${parts.join('; ')}`
    : `${(LABEL[d.category] || 'issue').replace(/^./, (ch) => ch.toUpperCase())}: ${parts.join('; ')}`;
  const ops = [{
    op: 'createOpenItem',
    data: { category: d.category === 'safety' ? 'safety' : d.category, description: description.slice(0, 500), responsible: null, dueDate: due ? due.date.toISOString() : (d.urgent ? now.toISOString() : null), escalate: Boolean(d.urgent), confirmation: 'unconfirmed' },
  }];
  const summaryLine = d.category === 'safety'
    ? `${d.urgent ? 'Safety incident (urgent)' : 'Safety issue'}: ${parts.join(' — ')}`
    : `${(LABEL[d.category] || 'Issue').replace(/^./, (ch) => ch.toUpperCase())}: ${parts.join(' — ')}${due ? ` (by ${due.date.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })})` : ''}`;
  const unsafeNow = d.category === 'safety' && A.secure && NO.test(A.secure) && !/\b(yes|haan|ha|done|ho gaya|kar diya|rok diya|stopped)\b/i.test(A.secure)
    ? 'Please stop the work there and make the area safe right away. ' : '';
  const closing = unsafeNow + (d.category === 'safety'
    ? (d.urgent ? "Thank you for telling me straight away. I've recorded the incident and alerted the project office as urgent — they will follow up with you." : "Thank you. I've recorded it for the project office.")
    : "Thank you — I've added it to the action items for the project office.");
  const back = d.parked ? ` Now, coming back to what I asked earlier: ${d.parked}` : '';
  return { detour: null, message: `${closing}${back}`, records: [], ops, finished: true, summaryLine };
}

module.exports = { detect, splitIncident, categoryOfQuestion, start, reply, finish, SWITCH, SWITCH_START, _safetySteps: safetySteps };
