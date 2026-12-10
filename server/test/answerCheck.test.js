/**
 * The chatbot does not simply accept an answer that does not fit: it asks the engineer to confirm or to give the
 * reason, keeps the reason with the figure — or takes the corrected figure. Rule checks always; the AI (when a key
 * is set) also reads the answer against the facts, but may never bring in a number of its own.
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
process.env.REPORT_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'site-check-'));
process.env.SCHEDULER_ENABLED = 'false';
delete process.env.ANTHROPIC_API_KEY;
delete process.env.PERPLEXITY_API_KEY;
delete process.env.GEMINI_API_KEY;

const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const M = require('../src/models');
const { createApp } = require('../src/app');
const { seedSample } = require('./fixtures/sampleData');
const P = require('../src/services/planning');
const check = require('../src/services/answerCheck');
const llm = require('../src/services/llm');

let base;
let server;
const S = {};
async function call(method, url, { token, body } = {}) {
  const res = await fetch(`${base}${url}`, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, data: await res.json().catch(() => null) };
}
const login = async (email, password) => (await call('POST', '/api/auth/login', { body: { email, password } })).data.token;

test.before(async () => {
  mongoose._reset();
  const r = await seedSample(M, { hash: (p) => bcrypt.hash(p, 4) });
  S.r = r;
  S.hospital = r.buildings.find((b) => b.name === 'Hospital');
  server = http.createServer(createApp({ serveClient: false }));
  await new Promise((ok) => server.listen(0, ok));
  base = `http://127.0.0.1:${server.address().port}`;
  S.admin = await login('admin@site.local', 'Admin@12345');
  S.ravi = await login('ravi@site.local', 'Engineer@123');
  S.eng = r.engineers[0];
  S.project = r.projects[0]._id;
  const yesterday = new Date(Date.now() - 864e5);
  S.brick = await M.WorkItem.create({ project: S.project, building: 'Tower A', floor: 'Ground Floor', activity: 'Brickwork', measure: 'percent', progress: 10, status: 'in_progress', responsibleEngineer: S.eng._id, progressUpdatedAt: yesterday });
});
test.after(() => server.close());

async function startOn(activity) {
  await M.Conversation.updateMany({ status: 'active' }, { $set: { status: 'completed' } });
  await M.WorkItem.updateOne({ _id: activity }, { $set: { progress: 10, status: 'in_progress', progressUpdatedAt: new Date(Date.now() - 864e5) } });
  await M.ProgressUpdate.deleteMany({ activity });
  const r = await call('POST', '/api/conversations', { token: S.admin, body: { project: String(S.project), engineer: String(S.eng._id), scope: 'engineer', activities: [String(activity)] } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return r.data.conversationId;
}
const say = async (id, text) => (await call('POST', `/api/conversations/${id}/reply`, { token: S.admin, body: { text } })).data;

test('which reply explains, which corrects, which says "wrong" without a figure', () => {
  assert.equal(check.resolve('haan sahi hai, do extra gang lagayi thi'), 'explain');
  assert.equal(check.resolve('yes, work done last week was not reported'), 'explain');
  assert.equal(check.resolve('nahi 30%'), 'correct');
  assert.equal(check.resolve('no, it is 30%'), 'correct');
  assert.equal(check.resolve('30%'), 'correct');
  assert.equal(check.resolve('galat hai'), 'redo');
  assert.equal(check.resolve('no'), 'redo');
});

test('a jump far beyond a normal day is questioned; the reason is kept with the figure', async () => {
  const id = await startOn(S.brick._id);
  let r = await say(id, '90%');
  assert.match(r.message, /^Brickwork \(Ground Floor\) went from 10% to 90% in one day\. That is much more than a normal day's work — is 90% correct\? If yes, what made it possible/);
  assert.equal((await M.WorkItem.findById(S.brick._id)).progress, 10, 'nothing is saved before the engineer confirms');
  r = await say(id, 'haan sahi hai, do extra gang lagayi thi aur pichhle hafte ka kaam report nahi hua tha');
  assert.match(r.message, /^Thanks, noted the reason\./);
  assert.equal((await M.WorkItem.findById(S.brick._id)).progress, 90);
  const why = await M.Record.findOne({ conversation: id, field: 'explanation' }).lean();
  assert.match(why.value, /extra gang/);
  assert.deepEqual(why.flags, ['challenged', 'jump']);
  const conv = await M.Conversation.findById(id).lean();
  assert.ok(conv.summary.some((l) => /Brickwork \(Ground Floor\): kept as reported — reason: "haan sahi hai, do extra gang/.test(l)));
});

test('the engineer corrects the figure instead', async () => {
  const id = await startOn(S.brick._id);
  await say(id, '90%');
  const r = await say(id, 'nahi, 30%');
  assert.match(r.message, /^Thanks, corrected\./);
  assert.equal((await M.WorkItem.findById(S.brick._id)).progress, 30);
  assert.ok(await M.Record.findOne({ conversation: id, field: 'correction' }));
});

test('"wrong" without a figure: the question is asked again, and not questioned a second time', async () => {
  const id = await startOn(S.brick._id);
  await say(id, '90%');
  let r = await say(id, 'galat hai');
  assert.match(r.message, /^Okay\. .*Brickwork/);
  r = await say(id, '85%');
  assert.doesNotMatch(r.message, /went from/, 'one question per activity');
  assert.equal((await M.WorkItem.findById(S.brick._id)).progress, 85);
});

test('daily report: piles with no rig working are questioned before the read-back; the reason is saved with the day', async () => {
  await M.Conversation.updateMany({ status: 'active' }, { $set: { status: 'completed' } });
  await M.DailyRecord.deleteMany({ building: S.hospital._id, date: P.dayKey() });
  const start = await call('POST', '/api/conversations', { token: S.ravi, body: { scope: 'building' } });
  assert.equal(start.status, 201, JSON.stringify(start.data));
  assert.match(start.data.message, /Piling: how many piles were completed today\?$/);
  const id = start.data.conversationId;
  const sayR = async (text) => (await call('POST', `/api/conversations/${id}/reply`, { token: S.ravi, body: { text } })).data;
  let r = await sayR('5 piles today, 0 rigs working');
  assert.equal(r.message, 'You said 5 piles today but no rig was working. How were the piles done — or is one of the figures wrong?');
  r = await sayR('rig from the next building was used for half a day, it is not our rig');
  assert.match(r.message, /^Thanks, noted the reason\. /);
  assert.doesNotMatch(r.message, /Correct\?$/, 'the explanation confirms the figures: the report moves on');
  const rec = await M.DailyRecord.findOne({ building: S.hospital._id, date: P.dayKey() }).lean();
  assert.equal(rec.piles_today, 5);
  assert.equal(rec.explanations[0].section, 'piling');
  assert.match(rec.explanations[0].answer, /next building/);
  await call('POST', `/api/conversations/${id}/abandon`, { token: S.ravi });
});

test('daily report: "no, 2 rigs" corrects the figure at the read-back', async () => {
  await M.Conversation.updateMany({ status: 'active' }, { $set: { status: 'completed' } });
  await M.DailyRecord.deleteMany({ building: S.hospital._id, date: P.dayKey() });
  const start = await call('POST', '/api/conversations', { token: S.ravi, body: { scope: 'building' } });
  const id = start.data.conversationId;
  const sayR = async (text) => (await call('POST', `/api/conversations/${id}/reply`, { token: S.ravi, body: { text } })).data;
  await sayR('5 piles today, 0 rigs working');
  const r = await sayR('no, 2 rigs working');
  assert.match(r.message, /5 piles today.*2 rigs working.*Correct\?/);
  await call('POST', `/api/conversations/${id}/abandon`, { token: S.ravi });
});

test('rule checks on the report: rigs but no piles, no workers but work done, manpower halved', () => {
  const ctx = { today: '2026-12-04', prevRecords: [{ date: '2026-12-03', labour: { mason: 30, helper: 30 } }], ownRecords: [] };
  assert.match(check._reportRule('piling', { piles_today: 0, rigs_working: 2 }, {}, ctx).followUp, /2 rigs were working but no pile was completed today\. What held the piling up\?/);
  assert.match(check._reportRule('labour', { trades: {} }, { piles_today: 4 }, ctx).followUp, /No workers on site, but 4 piles was done today/);
  assert.match(check._reportRule('labour', { trades: { mason: 10, helper: 15 } }, {}, ctx).followUp, /Manpower is 25 today against 60 on the last report\. Why the big drop\?/);
  assert.equal(check._reportRule('labour', { trades: { mason: 28, helper: 30 } }, {}, ctx), null, 'normal variation is fine');
});

test('AI review (Gemini): a contradiction gets a follow-up; a new number is never allowed; "ok" passes', async () => {
  process.env.GEMINI_API_KEY = 'test-key';
  const realFetch = global.fetch;
  const sent = [];
  let reply = { verdict: 'contradiction', issue: 'rig down but output above target', followUp: 'You said the rig was down all day, yet 25 piles were done. How was that possible?' };
  global.fetch = async (url, opts) => {
    if (!String(url).includes('generativelanguage.googleapis.com')) return realFetch(url, opts);
    sent.push({ url, headers: opts.headers, body: JSON.parse(opts.body) });
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(reply) } }] }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try {
    assert.equal(llm.providerName(), 'gemini');
    const facts = ['Activity: Pile installation. Daily target 20 piles.'];
    const r = await llm.reviewAnswer({ question: 'How many piles today?', answer: 'rig poore din band tha, 25 piles hue', facts });
    assert.equal(r.verdict, 'contradiction');
    assert.match(r.followUp, /How was that possible\?$/);
    assert.equal(sent[0].headers.authorization, 'Bearer test-key');
    assert.equal(sent[0].body.model, 'gemini-3.5-flash-lite');
    reply = { verdict: 'implausible', issue: 'x', followUp: 'Was it really 40 piles, not 25?' };
    assert.equal(await llm.reviewAnswer({ question: 'How many piles today?', answer: 'rig poore din band tha, 25 piles hue', facts }), null, '40 is not in the facts or the answer');
    reply = { verdict: 'ok', understood: '18 piles done today', issue: '', followUp: '' };
    const okr = await llm.reviewAnswer({ question: 'How many piles today?', answer: '18 piles', facts });
    assert.equal(okr.verdict, 'ok');
    assert.equal(okr.understood, '18 piles done today');
    // end to end: the AI's follow-up is asked in the conversation
    reply = { verdict: 'contradiction', issue: 'reason does not fit', followUp: 'You said more labour was on site, yet progress was lower. What was the actual reason?' };
    const id = await startOn(S.brick._id);
    const r2 = await say(id, '20%, kam hua kyunki labour zyada tha');
    assert.equal(r2.message, 'You said more labour was on site, yet progress was lower. What was the actual reason?');
    assert.equal(r2.questioned.source, 'ai');
    process.env.AI_REVIEW = 'off';
    assert.equal(await llm.reviewAnswer({ question: 'q', answer: 'rig band tha, 25 piles hue', facts }), null, 'AI_REVIEW=off');
  } finally {
    global.fetch = realFetch;
    delete process.env.GEMINI_API_KEY;
    delete process.env.AI_REVIEW;
  }
});

test('rules: gibberish, a greeting or "kuch bhi" is not an answer; real short answers are', () => {
  for (const t of ['hmm', 'kuch bhi', 'asdfgh', 'hello', '!!!', 'kya', 'qwerty']) assert.equal(check.meaningless(t), true, t);
  for (const t of ['20%', 'rain', 'labour kam hai', 'haan', 'not sure', 'Ramesh', 'kal tak', 'none', 'skip', 'same', 'ho gaya', 'B1 me shuttering', 'sab complete']) assert.equal(check.meaningless(t), false, t);
  // "ok" / "theek hai" is fine as a yes, not as a reason
  assert.equal(check.meaningless('ok'), false);
  assert.equal(check.meaningless('ok', { phase: 'q_reason' }), true);
  assert.equal(check.meaningless('theek hai', { phase: 'plan' }), true);
  assert.equal(check.meaningless('no issue', { phase: 'wi_reason' }), false);
});

test('without AI: nonsense is not noted down — asked again, and after two tries "Not reported"', async () => {
  const id = await startOn(S.brick._id);
  let r = await say(id, 'asdfgh');
  assert.match(r.message, /^Sorry, I could not understand "asdfgh"\. /);
  assert.equal(r.clarify.code, 'meaningless');
  assert.equal(r.savedRecords, 0);
  let wi = await M.WorkItem.findById(S.brick._id).lean();
  assert.equal(wi.progress, 10, 'nothing applied');
  // a real answer to the same question is taken normally
  r = await say(id, '25%');
  assert.ok(!r.clarify);
  wi = await M.WorkItem.findById(S.brick._id).lean();
  assert.equal(wi.progress, 25);
  const conv = await M.Conversation.findById(id).lean();
  const eng = conv.messages.filter((m) => m.role === 'engineer');
  assert.equal(eng[0].check.verdict, 'meaningless');
  assert.ok(!conv.state._challenge);

  // asked twice, still nonsense: Not reported, and the conversation moves on
  const id2 = await startOn(S.brick._id);
  await say(id2, 'hmm');
  await say(id2, 'kuch bhi');
  r = await say(id2, 'sdfg');
  assert.match(r.message, /^I could not understand that, so I have marked it as not reported — the project office will follow up\. /);
  const recs = await M.Record.find({ conversation: id2 }).lean();
  assert.ok(!recs.some((x) => /hmm|kuch bhi|sdfg/.test(String(x.value))), 'the nonsense is never saved as data');
  wi = await M.WorkItem.findById(S.brick._id).lean();
  assert.equal(wi.progress, 10);
});

test('without AI: "ok" is not accepted as a reason', async () => {
  const id = await startOn(S.brick._id);
  let r = await say(id, '12%');
  // a hold-up question follows a small step; "ok" is not a reason
  if (/holding up|reason/i.test(r.message)) {
    r = await say(id, 'ok');
    assert.match(r.message, /^Sorry, I could not understand "ok"\./);
    r = await say(id, 'shuttering material late aaya');
    assert.ok(!r.clarify);
  }
});

test('with AI: every answer is thought through — "unclear" / "not answered" gets the AI\'s own follow-up, nothing is noted', async () => {
  process.env.GEMINI_API_KEY = 'test-key';
  const realFetch = global.fetch;
  const asked = [];
  let reply = { verdict: 'not_answered', understood: 'talked about the weather', issue: 'did not give progress', followUp: 'Thanks. And how much of the Brickwork on the Ground Floor is done now, in percent?' };
  global.fetch = async (url, opts) => {
    if (!String(url).includes('generativelanguage.googleapis.com')) return realFetch(url, opts);
    const body = JSON.parse(opts.body);
    const sys = body.messages[0].content;
    if (/thinking step/.test(sys)) { asked.push(body.messages[1].content); return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(reply) } }] }), { status: 200 }); }
    return new Response(JSON.stringify({ choices: [{ message: { content: '{}' } }] }), { status: 200 });
  };
  try {
    const id = await startOn(S.brick._id);
    let r = await say(id, 'aaj mausam bahut accha tha site pe');
    assert.equal(r.message, 'Thanks. And how much of the Brickwork on the Ground Floor is done now, in percent?');
    assert.equal(r.clarify.source, 'ai');
    assert.match(asked[0], /Question asked: .*Brickwork/);
    assert.match(asked[0], /The question expects: percent/);
    let wi = await M.WorkItem.findById(S.brick._id).lean();
    assert.equal(wi.progress, 10, 'nothing noted');
    reply = { verdict: 'ok', understood: 'Brickwork is at 30%', issue: '', followUp: '' };
    r = await say(id, 'abhi tak 30% complete hua hai');
    assert.ok(!r.clarify);
    wi = await M.WorkItem.findById(S.brick._id).lean();
    assert.equal(wi.progress, 30);
    const conv = await M.Conversation.findById(id).lean();
    const eng = conv.messages.filter((m) => m.role === 'engineer');
    assert.equal(eng[0].check.verdict, 'not_answered');
    assert.equal(eng[1].check.verdict, 'ok');
    assert.equal(eng[1].check.understood, 'Brickwork is at 30%');
  } finally {
    global.fetch = realFetch;
    delete process.env.GEMINI_API_KEY;
  }
});

test('with AI: a valid answer said in a roundabout way is taken, even when the AI calls it unclear — the question is not asked again', async () => {
  process.env.GEMINI_API_KEY = 'test-key';
  const realFetch = global.fetch;
  // the AI misjudges both steps: "unclear" when listening, "not answered" when thinking
  global.fetch = async (url, opts) => {
    if (!String(url).includes('generativelanguage.googleapis.com')) return realFetch(url, opts);
    const sys = JSON.parse(opts.body).messages[0].content;
    const out = /listening part/.test(sys) ? { meaning: '', kind: 'unclear', topic: null, clarify: 'Sorry, how much of the brickwork is done?', fixes: [] }
      : /thinking step/.test(sys) ? { verdict: 'not_answered', understood: '', issue: 'unclear', followUp: 'How much of the Brickwork is done now, in percent?' } : {};
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(out) } }] }), { status: 200 });
  };
  try {
    const id = await startOn(S.brick._id);
    const r = await say(id, 'dekho sir kaam to chal raha hai, mistri log lage hue hain, abhi tak 20% ho gaya hoga');
    assert.ok(!r.clarify, 'not asked again');
    assert.doesNotMatch(r.message, /how much of the brickwork|could not understand/i);
    assert.equal((await M.WorkItem.findById(S.brick._id).lean()).progress, 20);
  } finally {
    global.fetch = realFetch;
    delete process.env.GEMINI_API_KEY;
  }
});

test('daily report: nonsense to a section question is asked again; after two tries the section is Not reported', async () => {
  await M.Conversation.updateMany({ status: 'active' }, { $set: { status: 'completed' } });
  await M.DailyRecord.deleteMany({ building: S.hospital._id, date: P.dayKey() });
  const st = await call('POST', '/api/conversations', { token: S.ravi, body: { scope: 'building' } });
  assert.equal(st.status, 201, JSON.stringify(st.data));
  const id = st.data.conversationId;
  const sayR = async (text) => (await call('POST', `/api/conversations/${id}/reply`, { token: S.ravi, body: { text } })).data;
  assert.match(st.data.message, /Piling: how many piles were completed today\?$/);
  let r = await sayR('hello');
  assert.match(r.message, /^Sorry, I could not understand "hello"\. Piling: how many piles were completed today\?$/);
  r = await sayR('qwerty');
  assert.match(r.message, /^Sorry, I could not understand "qwerty"\./);
  r = await sayR('xcvb');
  assert.match(r.message, /^I could not understand that, so I have marked it as not reported\. /);
  assert.doesNotMatch(r.message, /Piling: how many piles/);
  const conv = await M.Conversation.findById(id).lean();
  assert.ok(conv.state.notReported.some((x) => /piling/i.test(x)), JSON.stringify(conv.state.notReported));
  assert.ok(!JSON.stringify(conv.state.record).includes('xcvb'));
  // a real answer to the next section is taken normally
  r = await sayR('aaj 40 labour the');
  assert.ok(!r.clarify);
});
