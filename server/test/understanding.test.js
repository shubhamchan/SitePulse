/**
 * 1. Spoken answers are understood: misheard construction words, spoken numbers (English and Hindi), the speech
 *    recogniser's other guesses, Hindi in Devanagari — and a number that may have been misheard is asked again,
 *    never guessed. With an AI key the reply is also read in the context of the conversation, and the AI may not add
 *    a number or a date.
 * 2. The conversation keeps its context: answers are connected and said back, what was already said is not asked
 *    again, and the engineer can change the topic at any time (a safety incident first) — the open question is
 *    parked and asked again afterwards.
 */
require('./support/harness');
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-secret';
process.env.REPORT_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'site-understand-'));
process.env.SCHEDULER_ENABLED = 'false';
for (const k of ['ANTHROPIC_API_KEY', 'PERPLEXITY_API_KEY', 'GEMINI_API_KEY', 'GROQ_API_KEY']) delete process.env[k];

const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const M = require('../src/models');
const { createApp } = require('../src/app');
const { seedSample } = require('./fixtures/sampleData');
const spoken = require('../src/services/spoken');
const detour = require('../src/services/detour');
const X = require('../src/services/extractor');
const { fmt } = require('../src/services/questionEngine');

let base;
let server;
const S = {};
async function call(method, url, { token, body } = {}) {
  const res = await fetch(`${base}${url}`, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, data: await res.json().catch(() => null) };
}
const login = async (email, password) => (await call('POST', '/api/auth/login', { body: { email, password } })).data.token;
const tomorrow = () => fmt(new Date(Date.now() + 864e5));

test.before(async () => {
  mongoose._reset();
  const r = await seedSample(M, { hash: (p) => bcrypt.hash(p, 4) });
  server = http.createServer(createApp({ serveClient: false }));
  await new Promise((ok) => server.listen(0, ok));
  base = `http://127.0.0.1:${server.address().port}`;
  S.admin = await login('admin@site.local', 'Admin@12345');
  S.ravi = await login('ravi@site.local', 'Engineer@123');
  S.eng = r.engineers[0];
  S.project = r.projects[0]._id;
});
test.after(() => server.close());

const yesterday = () => new Date(Date.now() - 864e5);
async function slabActivity() {
  return M.WorkItem.create({
    project: S.project, building: 'Tower A', floor: 'Ground Floor', activity: 'Slab reinforcement', measure: 'quantity', quantity: 60, unit: 'MT', completedQuantity: 10, dailyTarget: 3,
    plannedStart: new Date(Date.now() - 10 * 864e5), status: 'in_progress', responsibleEngineer: S.eng._id, lastUpdateAt: yesterday(), progressUpdatedAt: yesterday(),
  });
}
async function startOn(activity) {
  await M.Conversation.updateMany({ status: 'active' }, { $set: { status: 'completed' } });
  const r = await call('POST', '/api/conversations', { token: S.admin, body: { project: String(S.project), engineer: String(S.eng._id), scope: 'engineer', activities: [String(activity)] } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return r.data.conversationId;
}
const say = async (id, text, extra = {}) => (await call('POST', `/api/conversations/${id}/reply`, { token: S.admin, body: { text, ...extra } })).data;

/* ------------------------------------------------------------------ */
/* 1. spoken answers                                                    */
/* ------------------------------------------------------------------ */
test('rules: misheard site words and spoken numbers become what the engineer meant', () => {
  const cases = [
    ['ab tak fourty five percent ho gya shattering ka', 'voice', 'ab tak 45 percent ho gaya shuttering ka'],
    ['need nine additional workers', 'app', 'need 9 additional workers'],
    ['teen sau piles', 'app', '300 piles'],
    ['saade teen MT', 'app', '3.5 MT'],
    ['dedh sau bags cement', 'app', '150 bags cement'],
    ['one hundred and twenty cubic meters', 'voice', '120 cum'],
    ['two and a half MT', 'app', '2.5 MT'],
    ['umm 40 percent 40 percent', 'voice', '40 percent'],
    ['slap casting kal hogi', 'voice', 'slab casting kal hogi'],
    ['P C C done, kolam ka kaam', 'voice', 'pcc done, column ka kaam'],
    ['do log chahiye', 'app', '2 log chahiye'],
    ['nhi abhi nahi', 'app', 'nahi abhi nahi'],
    ['नौ मजदूर चाहिए', 'voice', '9 labour चाहिए'],
  ];
  for (const [said, via, meant] of cases) assert.equal(spoken.normalize(said, { via }).text, meant, said);
  // everyday words are not turned into numbers
  for (const said of ['mere saath log kam hai', 'do it tomorrow', 'one by one', 'Ramesh contractor', 'Tower A third floor']) assert.equal(spoken.normalize(said).text, said, said);
  // reasons keep the engineer's own words
  assert.equal(spoken.normalize('One rig machine was under maintenance.', { numbers: false }).text, 'One rig machine was under maintenance.');
});

test('rules: a number that may have been misheard is asked again; the recogniser\'s other guess is used when it has the number', () => {
  assert.equal(spoken.numberDoubt('need to workers', 'count'), 'to workers');
  assert.equal(spoken.numberDoubt('need 2 workers', 'count'), null);
  assert.equal(spoken.numberDoubt('need to workers', 'reason'), null);
  assert.equal(spoken.pickAlternative('need to workers', ['need two workers', 'need 2 workers'], 'count'), 'need two workers');
  assert.equal(spoken.pickAlternative('need 5 workers', ['need 6 workers'], 'count'), null, 'the first guess is kept when it has a number');
});

test('voice: a figure is read from spoken words — "fourty five percent … shattering" is 45%, not "complete"', async () => {
  const wi = await M.WorkItem.create({ project: S.project, building: 'Tower A', floor: 'Ground Floor', activity: 'Column shuttering', measure: 'percent', progress: 40, status: 'in_progress', responsibleEngineer: S.eng._id, progressUpdatedAt: yesterday() });
  const id = await startOn(wi._id);
  const r = await say(id, 'ab tak fourty five percent ho gaya hai shattering ka', { via: 'voice' });
  assert.match(r.message, /Is anything holding up the remaining 55% of Column shuttering\?/);
  assert.equal((await M.WorkItem.findById(wi._id).lean()).progress, 45);
  const conv = await M.Conversation.findById(id).lean();
  const m = conv.messages.filter((x) => x.role === 'engineer').pop();
  assert.equal(m.text, 'ab tak fourty five percent ho gaya hai shattering ka', 'the words said are kept');
  assert.equal(m.normalized, 'ab tak 45 percent ho gaya hai shuttering ka', 'and what was understood');
  assert.ok(m.fixes.some((f) => f.meant === 'shuttering'));
});

test('voice: the recogniser\'s other guess with the number is used; with no number, the number is asked again', async () => {
  const w = await slabActivity();
  let id = await startOn(w._id);
  await say(id, '1 MT today');
  await say(id, 'labour kam hai');
  let r = await say(id, 'need to workers', { via: 'voice', alternatives: ['need two workers'], confidence: 0.62 });
  assert.match(r.message, /By when will the 2 additional workers be available\?/);
  let conv = await M.Conversation.findById(id).lean();
  const m = conv.messages.filter((x) => x.role === 'engineer').pop();
  assert.equal(m.text, 'need to workers');
  assert.equal(m.normalized, 'need 2 workers');
  assert.equal(m.confidence, 0.62);

  id = await startOn(w._id);
  await say(id, '1 MT today');
  await say(id, 'labour kam hai');
  r = await say(id, 'need to workers', { via: 'voice' });
  assert.match(r.message, /^Sorry, I may have misheard the number — I heard "to workers"\. How many additional workers are required\? Please say the number again, or type it\.$/);
  assert.equal(r.clarify.code, 'misheard_number');
  conv = await M.Conversation.findById(id).lean();
  assert.ok(!(await M.Record.find({ conversation: id, field: 'additional_workers' }).lean()).length, 'nothing noted from a guess');
  r = await say(id, 'nine', { via: 'voice' });
  assert.match(r.message, /By when will the 9 additional workers be available\?/);
});

/* ------------------------------------------------------------------ */
/* 2. context                                                           */
/* ------------------------------------------------------------------ */
test('answers are connected and said back; a date already given is not asked again', async () => {
  const w = await slabActivity();
  let id = await startOn(w._id);
  await say(id, '1 MT today');
  await say(id, 'labour kam hai');
  let r = await say(id, 'We need nine additional workers.');
  assert.match(r.message, /^By when will the 9 additional workers be available\?$/);
  r = await say(id, 'Tomorrow morning.');
  assert.match(r.message, new RegExp(`^Understood — so you need 9 more workers for Slab reinforcement, and they should be on site tomorrow \\(${tomorrow()}\\)\\. `));

  // the same in one answer: "by tomorrow morning" answers "by when?" — it is not asked
  id = await startOn(w._id);
  await say(id, '1 MT today');
  await say(id, 'labour kam hai');
  r = await say(id, 'we need 9 additional workers by tomorrow morning');
  assert.doesNotMatch(r.message, /By when will/);
  assert.match(r.message, /^Understood — so you need 9 more workers for Slab reinforcement, and they should be on site tomorrow/);
  const eta = await M.Record.findOne({ conversation: id, field: 'expected_date', category: 'manpower' }).lean();
  assert.ok(eta && eta.value, 'the date was recorded');
});

test('topic change: "a worker fell" in the middle of a question — safety first, then back to the parked question', async () => {
  const w = await slabActivity();
  const id = await startOn(w._id);
  await say(id, '1 MT today');
  let r = await say(id, 'labour kam hai');
  assert.match(r.message, /How many additional workers are required\?/);
  r = await say(id, 'Actually, we are also facing a serious safety issue. A worker fell while working at height.');
  assert.equal(r.message, "I'm sorry to hear that — the worker's safety comes first. Is the worker getting medical attention, and how serious is the injury?");
  assert.equal(r.topic.category, 'safety');
  assert.equal(r.topic.urgent, true);
  const incident = await M.Record.findOne({ conversation: id, field: 'incident' }).lean();
  assert.ok(incident.flags.includes('urgent'));
  // while it is talked through, the office sees it
  let view = (await call('GET', `/api/conversations/${id}`, { token: S.admin })).data;
  assert.equal(view.memory.now.category, 'safety');
  assert.equal(view.memory.parked[0], 'How many additional workers are required?');

  r = await say(id, 'haan first aid de diya, hospital le gaye hain, pair mein chot hai');
  assert.match(r.message, /^Good that he is being looked after\. Where did it happen — which building and floor\?$/);
  r = await say(id, 'Tower A 4th floor slab edge pe');
  assert.match(r.message, /How did the fall happen — was the worker wearing a safety harness/);
  r = await say(id, 'harness nahi pehna tha, edge pe railing bhi nahi thi');
  assert.match(r.message, /^Noted — the protection was missing; that has to be in place before anyone works there again\. Has the work there been stopped/);
  r = await say(id, 'haan kaam rok diya hai');
  assert.match(r.message, /I've recorded the incident and alerted the project office as urgent .* Now, coming back to what I asked earlier: How many additional workers are required\?$/);
  const item = await M.OpenItem.findOne({ sourceConversation: id, category: 'safety' }).lean();
  assert.ok(item.escalate);
  assert.match(item.description, /URGENT safety incident: .*A worker fell while working at height.*where: Tower A 4th floor slab edge pe.*how: harness nahi pehna tha/);

  // the parked question is answered normally; the earlier answers are still connected
  r = await say(id, 'nine');
  assert.match(r.message, /By when will the 9 additional workers be available\?/);
  r = await say(id, 'kal subah');
  assert.match(r.message, /^Understood — so you need 9 more workers for Slab reinforcement/);
  view = (await call('GET', `/api/conversations/${id}`, { token: S.admin })).data;
  assert.equal(view.memory.now, null);
  assert.equal(view.memory.topics[0].status, 'done');
  const conv = await M.Conversation.findById(id).lean();
  assert.ok(conv.state.summary.some((l) => /^Safety incident \(urgent\): /.test(l)));
});

test('an answer and an incident in one reply: the answer is taken, the incident comes before the next question', async () => {
  const w = await slabActivity();
  const id = await startOn(w._id);
  await say(id, '1 MT today');
  await say(id, 'labour kam hai');
  let r = await say(id, '9 workers chahiye aur ek worker upar se gir gaya');
  assert.match(r.message, /^Noted\. I'm sorry to hear that — the worker's safety comes first\. Is the worker getting medical attention/);
  const need = await M.Record.findOne({ conversation: id, field: 'additional_workers' }).lean();
  assert.equal(need.value, 9, 'the answer was taken (not "1 worker" from "ek worker gir gaya")');
  r = await say(id, 'skip');
  assert.match(r.message, /coming back to what I asked earlier: By when will the 9 additional workers be available\?$/);
});

test('a different topic instead of an answer (no AI): noted as an action item, then back to the question', async () => {
  const w = await slabActivity();
  const id = await startOn(w._id);
  await say(id, '1 MT today');
  await say(id, 'labour kam hai');
  let r = await say(id, 'actually cement bhi khatam ho gaya hai store mein');
  assert.match(r.message, /^Noted — material issue: cement bhi khatam ho gaya hai store mein\. Let me note this first, then we will come back to my question\. Which work or floor is this affecting\?$/);
  r = await say(id, 'plaster 2nd floor');
  assert.match(r.message, /By when do you need it at site\?/);
  r = await say(id, 'parso tak');
  assert.match(r.message, /added it to the action items .* Now, coming back to what I asked earlier: How many additional workers are required\?$/);
  const item = await M.OpenItem.findOne({ sourceConversation: id, category: 'material' }).lean();
  assert.ok(item.dueDate, 'with the date it is needed');
  // "labour kam hai" to a manpower question is an answer, not a new topic
  r = await say(id, 'labour bahut kam hai, 6 chahiye');
  assert.match(r.message, /By when will the 6 additional workers be available\?/);
});

test('daily report: an incident in the middle is talked through, counted in today\'s safety figures, and the report goes on', async () => {
  await M.Conversation.updateMany({ status: 'active' }, { $set: { status: 'completed' } });
  const st = await call('POST', '/api/conversations', { token: S.ravi, body: { scope: 'building' } });
  assert.equal(st.status, 201, JSON.stringify(st.data));
  const id = st.data.conversationId;
  const sayR = async (text) => (await call('POST', `/api/conversations/${id}/reply`, { token: S.ravi, body: { text } })).data;
  const first = st.data.message.split('\n').pop();
  let r = await sayR('Actually ek helper ko current laga, electric shock');
  assert.match(r.message, /^That's serious — the worker's safety comes first\. Is the worker getting medical attention/);
  await sayR('haan theek hai, first aid ho gaya');
  await sayR('Tower A ground floor DB ke paas');
  await sayR('haan supply band kar di');
  r = await sayR('haan area safe hai');
  assert.equal(r.message.split('Now, coming back to what I asked earlier: ')[1], first);
  const conv = await M.Conversation.findById(id).lean();
  assert.equal(conv.state.prefill.safety.incidents, 1, 'counted for the safety section later on');
});

/* ------------------------------------------------------------------ */
/* AI (mocked Gemini)                                                   */
/* ------------------------------------------------------------------ */
test('with AI: the reply is read in context; it may not add a figure; small talk brings the question back; a new topic is found', async () => {
  process.env.GEMINI_API_KEY = 'test-key';
  const realFetch = global.fetch;
  const prompts = [];
  let interp = null;
  global.fetch = async (url, opts) => {
    if (!String(url).includes('generativelanguage.googleapis.com')) return realFetch(url, opts);
    const body = JSON.parse(opts.body);
    const sys = body.messages[0].content;
    let out = {};
    if (/listening part of a site-progress chatbot/.test(sys)) { prompts.push(body.messages[1].content); out = interp; } else if (/thinking step/.test(sys)) out = { verdict: 'ok', understood: '', issue: '', followUp: '' };
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(out) } }] }), { status: 200 });
  };
  try {
    const wi = await M.WorkItem.create({ project: S.project, building: 'Tower A', floor: 'Ground Floor', activity: 'Slab shuttering', measure: 'percent', progress: 20, status: 'in_progress', responsibleEngineer: S.eng._id, progressUpdatedAt: yesterday() });
    let id = await startOn(wi._id);
    // misheard words fixed from context; the clear English goes to the questions
    interp = { meaning: 'The slab shuttering is about 30 percent done.', kind: 'answer', topic: null, clarify: '', fixes: [{ heard: 'slap', meant: 'slab' }] };
    let r = await say(id, 'the slap shattering is about thirty percent done boss', { via: 'voice', alternatives: ['the slab shuttering is about thirty percent done boss'] });
    assert.match(r.message, /remaining 70% of Slab shuttering/);
    assert.match(prompts[0], /Conversation so far:\nChatbot: .*Slab shuttering/);
    assert.match(prompts[0], /Other possible transcripts of the same speech: "the slab shuttering is about thirty percent done boss"/);
    assert.match(prompts[0], /The question expects: percent/);
    let conv = await M.Conversation.findById(id).lean();
    assert.equal(conv.messages.filter((m) => m.role === 'engineer').pop().normalized, 'The slab shuttering is about 30 percent done.');

    // the AI adds a figure that was not said: its reading is not used
    id = await startOn(wi._id);
    interp = { meaning: 'Work is 50 percent done.', kind: 'answer', topic: null, clarify: '', fixes: [] };
    r = await say(id, 'kaam chal raha hai sir, aage badh raha hai', { via: 'voice' });
    assert.doesNotMatch(r.message, /remaining 50%/);
    conv = await M.Conversation.findById(id).lean();
    assert.notEqual(conv.messages.filter((m) => m.role === 'engineer').pop().normalized, 'Work is 50 percent done.');

    // small talk: the question comes back, nothing is noted
    id = await startOn(wi._id);
    interp = { meaning: 'It is very hot today.', kind: 'unrelated', topic: null, clarify: '', fixes: [] };
    r = await say(id, 'aaj bahut garmi hai yaar');
    assert.match(r.message, /^I understand\. Coming back to my question — .*What is the current status\?$/);
    assert.equal((await M.WorkItem.findById(wi._id).lean()).progress, 30, 'unchanged since the first answer');

    // a new topic the rules do not know: the AI finds it
    interp = { meaning: 'The steel in the store will run out soon.', kind: 'new_topic', topic: { category: 'material', urgent: false, summary: 'steel running out in store' }, clarify: '', fixes: [] };
    r = await say(id, 'store mein sariya khatam hone wala hai');
    assert.match(r.message, /^Noted — material issue: /);
    assert.match(r.message, /Which work or floor is this affecting\?$/);
  } finally {
    global.fetch = realFetch;
    delete process.env.GEMINI_API_KEY;
  }
});

test('detection: incidents are told apart from everyday words', () => {
  const urgent = ['ek worker upar se gir gaya', 'A worker fell while working at height', 'electric shock laga ek helper ko', 'aag lag gayi store mein', 'shuttering collapse ho gaya 3rd floor pe'];
  for (const t of urgent) assert.equal(detour.detect(t)?.urgent, true, t);
  for (const t of ['progress gir gaya hai', 'koi accident nahi hua', 'no incident today', 'rate fell', 'work fell behind due to rain']) assert.ok(!detour.detect(t)?.urgent, t);
  assert.equal(detour.detect('a near miss happened at lift pit').urgent, false);
  assert.deepEqual(detour.splitIncident('9 workers chahiye aur ek worker upar se gir gaya'), { incident: 'aur ek worker upar se gir gaya', rest: '9 workers chahiye' });
});

test('"yes, due to …" after the chatbot said something back: noted with that point, and the question follows on (no "Sorry, I didn\'t catch a number")', async () => {
  const w = await M.WorkItem.create({ project: S.project, building: 'Tower A', floor: 'Basement', activity: 'Excavation', measure: 'quantity', quantity: 5000, unit: 'cum', completedQuantity: 800, dailyTarget: 100, status: 'in_progress', responsibleEngineer: S.eng._id, lastUpdateAt: yesterday(), progressUpdatedAt: yesterday() });
  const id = await startOn(w._id);
  let r = await say(id, '54 cum today, reason pilling issue the basement floor is not completed');
  assert.match(r.message, /reason noted: piling issue the basement floor is not completed\. What is your expected production of excavation (tomorrow|on \w+day)\?$/);
  // "can't go ahead" answers "how much tomorrow?": none, and why — the figure is not asked for again
  r = await say(id, "yes due to piling work not completed in basement, excavation can't go ahead");
  assert.match(r.message, /^Understood — no cum of Excavation expected on the next working day; I have noted the reason\. /);
  assert.doesNotMatch(r.message, /how many cum|didn't catch/i);
  const detail = await M.Record.findOne({ conversation: id, field: 'tomorrow_constraint' }).lean();
  assert.equal(detail.value, "yes due to piling work not completed in basement, excavation can't go ahead");
  assert.equal(detail.activity, 'Excavation');
  assert.equal((await M.ProgressUpdate.findOne({ conversation: id }).lean()).tomorrowTarget, 0);
});

test('"no area vacant, how can we do PCC?" instead of a figure: noted as the reason for no work, and never asked again', async () => {
  // a quantity question (today)
  const w = await M.WorkItem.create({ project: S.project, building: 'Tower A', floor: 'Ground Floor', activity: 'PCC', measure: 'quantity', quantity: 900, unit: 'sqm', completedQuantity: 300, dailyTarget: 50, status: 'in_progress', responsibleEngineer: S.eng._id, lastUpdateAt: yesterday(), progressUpdatedAt: yesterday() });
  let id = await startOn(w._id);
  let r = await say(id, 'we do not have area vacant then how could we do the pcc');
  assert.doesNotMatch(r.message, /didn't catch|how many sqm .*(completed|done) today|Thanks — I've noted that/i);
  assert.match(r.message, /^Understood — no sqm of PCC .*possible; I have noted the reason\. /);
  const pu = await M.ProgressUpdate.findOne({ conversation: id }).lean();
  assert.equal(pu.todayQuantity, 0);
  assert.equal(pu.delayReason, 'we do not have area vacant then how could we do the pcc');
  assert.equal((await M.WorkItem.findById(w._id).lean()).completedQuantity, 300, 'the total is unchanged');

  // a % question
  const p = await M.WorkItem.create({ project: S.project, building: 'Tower A', floor: '1st Floor', activity: 'Blockwork', measure: 'percent', progress: 40, status: 'in_progress', responsibleEngineer: S.eng._id, progressUpdatedAt: yesterday() });
  id = await startOn(p._id);
  r = await say(id, 'jagah khali nahi hai, kaise karenge');
  assert.doesNotMatch(r.message, /didn't catch a percentage|Is anything holding up/i);
  assert.equal((await M.ProgressUpdate.findOne({ conversation: id }).lean()).delayReason, 'jagah khali nahi hai, kaise karenge');
  assert.equal((await M.WorkItem.findById(p._id).lean()).progress, 40);
});

test('"by when?" answered with what it depends on: noted in the engineer\'s own words, not asked again, not "could not understand"', async () => {
  process.env.GEMINI_API_KEY = 'test-key';
  const realFetch = global.fetch;
  // a hostile AI: it calls the reply "not answered" and swaps in a cause that was never said
  global.fetch = async (url, opts) => {
    if (!String(url).includes('generativelanguage.googleapis.com')) return realFetch(url, opts);
    const body = JSON.parse(opts.body);
    const sys = body.messages[0].content;
    const hostile = /pilling/.test(body.messages[1].content);
    const out = !hostile ? (/thinking step/.test(sys) ? { verdict: 'ok', understood: '', issue: '', followUp: '' } : {})
      : /listening part/.test(sys)
        ? { meaning: 'No PCC possible: no labour available this week.', kind: 'related', topic: null, clarify: 'When do you expect the PCC work to be completed?', fixes: [] }
        : /thinking step/.test(sys) ? { verdict: 'not_answered', understood: '', issue: 'no date', followUp: 'When do you expect the PCC work to be completed?' } : {};
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(out) } }] }), { status: 200 });
  };
  try {
    const w = await M.WorkItem.create({ project: S.project, building: 'Hospital-2', floor: 'Basement', activity: 'PCC', measure: 'percent', progress: 20, status: 'in_progress', responsibleEngineer: S.eng._id, progressUpdatedAt: yesterday() });
    const id = await startOn(w._id);
    await say(id, '20%');
    let r = await say(id, 'no');
    assert.match(r.message, /By when do you expect PCC to be completed\?$/);
    const answer = 'when we will get the area left in our hand then we will start pilling work then start excavation work then pcc work will be started';
    r = await say(id, answer);
    assert.match(r.message, /^Understood — the date can't be fixed yet; I have noted what it depends on\./);
    assert.doesNotMatch(r.message, /could not understand|completed\?$/);
    const own = answer.replace('pilling', 'piling'); // only the misheard word is fixed
    const rec = await M.Record.findOne({ conversation: id, field: 'date_dependency' }).lean();
    assert.equal(rec.value, own, 'the engineer\'s own words — not the AI\'s "no labour"');
    assert.equal((await M.WorkItem.findById(w._id).lean()).lastDelayReason, own);
  } finally {
    global.fetch = realFetch;
    delete process.env.GEMINI_API_KEY;
  }
});

test('only a clear "cannot be done" stands in for a figure', () => {
  for (const t of ['when we will get the area left in our hand then we will start pilling work', 'jab drawing aayegi tab start karenge', 'first piling then excavation then pcc', 'depends on handover of the area']) assert.ok(X.givesDependency(t), t);
  for (const t of ['not sure', '15 Dec', 'ok']) assert.ok(!X.givesDependency(t), t);
  for (const t of ['we do not have area vacant then how could we do the pcc', 'no space for pcc', 'work front nahi mila', 'excavation can\'t go ahead', 'waiting for shuttering', 'kaam band hai', 'No PCC possible: the area is not vacant.']) assert.ok(X.explainsNoWork(t), t);
  for (const t of ['labour nahi aaye aaj, mistri bhi kam the', '20 sqm, no space for more', 'not sure', "can't say", 'rain', 'ok']) assert.ok(!X.explainsNoWork(t), t);
});

/* ------------------------------------------------------------------ */
/* related information instead of the answer — for every kind of question */
/* ------------------------------------------------------------------ */
test('related information instead of a figure: noted, used later, and the question follows on — at most once', async () => {
  const w = await slabActivity();
  const id = await startOn(w._id);
  let r = await say(id, 'labour nahi aaye aaj, mistri bhi kam the');
  assert.match(r.message, /^Thanks — I've noted that: "labour nahi aaye aaj, mistri bhi kam the"\. Yesterday, the completed progress for Slab reinforcement .* What is the current progress\?$/);
  assert.equal(r.related, true);
  assert.equal((await M.Record.findOne({ conversation: id, field: 'related_info' }).lean()).value, 'labour nahi aaye aaj, mistri bhi kam the');
  // what it said is used for the later "why?" question — not asked again
  r = await say(id, '1 MT');
  assert.match(r.message, /reason noted: labour nahi aaye aaj, mistri bhi kam the\. How many additional workers are required\?$/);
  r = await say(id, 'mistri log dusri site pe gaye hain');
  assert.equal(r.message, 'Thanks — I\'ve added that to the reason: "mistri log dusri site pe gaye hain". So, how many additional workers are required?');
  // related again: noted too, and the question is not asked a third time
  r = await say(id, 'contractor bol raha hai bhej dega');
  assert.match(r.message, /^Thanks, I've noted that too\. /);
  assert.doesNotMatch(r.message, /how many additional workers are required/i);
  const conv = await M.Conversation.findById(id).lean();
  assert.ok(conv.state.summary.some((l) => l === 'Slab reinforcement (Ground Floor): more on the reason: contractor bol raha hai bhej dega'));
});

test('related information to a yes / no question; its date is mentioned when the date is asked', async () => {
  const w = await M.WorkItem.create({ project: S.project, building: 'Tower A', floor: 'Foundation', activity: 'Piling', measure: 'quantity', quantity: 400, unit: 'piles', completedQuantity: 100, dailyTarget: 10, status: 'in_progress', responsibleEngineer: S.eng._id, lastUpdateAt: yesterday(), progressUpdatedAt: yesterday() });
  const id = await startOn(w._id);
  await say(id, '4 piles');
  let r = await say(id, 'rig kharab tha');
  assert.match(r.message, /Is the piling rig operational now\?$/);
  r = await say(id, 'mechanic kal subah aayega, hydraulic pipe leak hai');
  assert.equal(r.message, 'Thanks — I\'ve noted that: "mechanic kal subah aayega, hydraulic pipe leak hai". Just to confirm — is the piling rig operational now? (yes or no)');
  r = await say(id, 'no');
  assert.equal(r.message, 'You mentioned "mechanic kal subah aayega, hydraulic pipe leak hai". When will the piling rig be operational?');
});

test('daily report: related information instead of the numbers is noted; the second time the question is left for now', async () => {
  await M.Conversation.updateMany({ status: 'active' }, { $set: { status: 'completed' } });
  await M.DailyRecord.deleteMany({});
  const st = await call('POST', '/api/conversations', { token: S.ravi, body: { scope: 'building' } });
  const id = st.data.conversationId;
  const sayR = async (text) => (await call('POST', `/api/conversations/${id}/reply`, { token: S.ravi, body: { text } })).data;
  let r;
  for (let i = 0; i < 8; i++) {
    const conv = await M.Conversation.findById(id).lean();
    if (conv.state.cur?.key === 'labour') break;
    r = await sayR(/Correct\?|correct\?/.test(conv.state.lastQuestion) ? 'yes' : /rigs/i.test(conv.state.lastQuestion) ? '3' : /concrete/i.test(conv.state.lastQuestion) ? 'none' : /piles/i.test(conv.state.lastQuestion) ? '2 piles' : 'yes');
  }
  const asked = (await M.Conversation.findById(id).lean()).state.lastQuestion;
  assert.match(asked, /^Manpower: how many workers of each trade/);
  r = await sayR('aaj labour union ki strike thi');
  assert.equal(r.message, `Thanks — I've noted that: "aaj labour union ki strike thi". ${asked} If nobody came, you can say 0 or "not sure".`);
  r = await sayR('union wale gate pe khade the');
  assert.match(r.message, /^Thanks, I've noted that too\. Let's leave this question for now\. /);
  assert.doesNotMatch(r.message, /^.*Manpower: how many workers/);
  const conv = await M.Conversation.findById(id).lean();
  assert.ok(conv.state.notReported.some((x) => /manpower/i.test(x)));
  assert.equal((await M.Record.find({ conversation: id, field: 'related_info' }).lean()).length, 2);
});

test('with AI: related information gets the AI\'s own follow-on question', async () => {
  process.env.GEMINI_API_KEY = 'test-key';
  const realFetch = global.fetch;
  global.fetch = async (url, opts) => {
    if (!String(url).includes('generativelanguage.googleapis.com')) return realFetch(url, opts);
    const body = JSON.parse(opts.body);
    const sys = body.messages[0].content;
    const out = /listening part/.test(sys)
      ? { meaning: 'The piling in the basement is not finished, so excavation cannot go ahead.', kind: 'related', topic: null, clarify: 'Understood — the piling has to finish first. Will any excavation be possible tomorrow, and if so roughly how many cum?', fixes: [] }
      : /thinking step/.test(sys) ? { verdict: 'ok', understood: '', issue: '', followUp: '' } : {};
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(out) } }] }), { status: 200 });
  };
  try {
    const w = await M.WorkItem.create({ project: S.project, building: 'Tower A', floor: 'Basement', activity: 'Excavation', measure: 'quantity', quantity: 5000, unit: 'cum', completedQuantity: 800, dailyTarget: 100, status: 'in_progress', responsibleEngineer: S.eng._id, lastUpdateAt: yesterday(), progressUpdatedAt: yesterday() });
    const id = await startOn(w._id);
    await say(id, '54 cum today, reason piling issue the basement floor is not completed');
    // the work cannot go on: that is the answer to "how much tomorrow?" (none, and why), not a reason to ask again
    const r = await say(id, 'basement mein piling abhi baaki hai to excavation aage nahi badh sakta');
    assert.match(r.message, /^Understood — no cum of Excavation expected on the next working day; I have noted the reason\. /);
    assert.doesNotMatch(r.message, /how many cum/i);
    const rec = await M.Record.findOne({ conversation: id, field: 'tomorrow_constraint' }).lean();
    assert.equal(rec.value, 'The piling in the basement is not finished, so excavation cannot go ahead.');
  } finally {
    global.fetch = realFetch;
    delete process.env.GEMINI_API_KEY;
  }
});
