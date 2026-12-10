/**
 * "Last time you said …": a date or figure the engineer gave in an earlier conversation is remembered. When a later
 * conversation moves the date later (or less is done than promised), the chatbot asks why, records the reason with
 * the new date, and counts how often the date has moved. A corrected date is held again; nonsense is asked again.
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
process.env.REPORT_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'site-promise-'));
process.env.SCHEDULER_ENABLED = 'false';
for (const k of ['ANTHROPIC_API_KEY', 'PERPLEXITY_API_KEY', 'GEMINI_API_KEY', 'GROQ_API_KEY']) delete process.env[k];

const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const M = require('../src/models');
const { createApp } = require('../src/app');
const { seedSample } = require('./fixtures/sampleData');
const P = require('../src/services/planning');
const { fmt } = require('../src/services/questionEngine');

let base;
let server;
const S = {};
async function call(method, url, { token, body } = {}) {
  const res = await fetch(`${base}${url}`, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, data: await res.json().catch(() => null) };
}
const login = async (email, password) => (await call('POST', '/api/auth/login', { body: { email, password } })).data.token;
const inDays = (k) => new Date(Date.now() + k * 864e5);
const said = (d) => fmt(d); // how the chatbot writes a date, e.g. "12 Dec"

test.before(async () => {
  mongoose._reset();
  const r = await seedSample(M, { hash: (p) => bcrypt.hash(p, 4) });
  server = http.createServer(createApp({ serveClient: false }));
  await new Promise((ok) => server.listen(0, ok));
  base = `http://127.0.0.1:${server.address().port}`;
  S.admin = await login('admin@site.local', 'Admin@12345');
  S.eng = r.engineers[0];
  S.project = r.projects[0]._id;
  const proj = await M.Project.findById(S.project).lean();
  S.workingDays = proj.settings?.workingDays?.length ? proj.settings.workingDays : P.DEFAULT_WORKING_DAYS;
  const yesterday = new Date(Date.now() - 864e5);
  S.brick = await M.WorkItem.create({ project: S.project, building: 'Tower A', floor: 'Ground Floor', activity: 'Brickwork', measure: 'percent', progress: 10, status: 'in_progress', responsibleEngineer: S.eng._id, progressUpdatedAt: yesterday });
  S.plaster = await M.WorkItem.create({ project: S.project, building: 'Tower A', floor: 'Ground Floor', activity: 'Plaster', measure: 'percent', progress: 10, status: 'in_progress', responsibleEngineer: S.eng._id, progressUpdatedAt: yesterday });
  S.piling = await M.WorkItem.create({
    project: S.project, building: 'Tower A', floor: 'Foundation', activity: 'Piling', measure: 'quantity', quantity: 200, unit: 'piles', completedQuantity: 10, dailyTarget: 5,
    plannedStart: new Date(Date.now() - 12 * 864e5), status: 'in_progress', responsibleEngineer: S.eng._id, lastUpdateAt: yesterday, progressUpdatedAt: yesterday,
  });
});
test.after(() => server.close());

async function startOn(activity) {
  await M.Conversation.updateMany({ status: 'active' }, { $set: { status: 'completed' } });
  const r = await call('POST', '/api/conversations', { token: S.admin, body: { project: String(S.project), engineer: String(S.eng._id), scope: 'engineer', activities: [String(activity)] } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return { id: r.data.conversationId, first: r.data.message };
}
const say = async (id, text) => (await call('POST', `/api/conversations/${id}/reply`, { token: S.admin, body: { text } })).data;

test('a finish date moved later in a new conversation: "last time you said 12 Dec, now 30 Dec — why?"', async () => {
  const d1 = inDays(8);
  const d2 = inDays(26);
  // 1st conversation: the engineer gives a date
  let { id } = await startOn(S.brick._id);
  await say(id, '20%');
  let r = await say(id, 'no issue');
  assert.match(r.message, /By when do you expect Brickwork to be completed\?/);
  r = await say(id, said(d1));
  assert.ok(!/reason for this delay/.test(r.message));

  // 2nd conversation: the same date is held up to the engineer, a later one is questioned
  ({ id } = await startOn(S.brick._id));
  await say(id, '30%');
  r = await say(id, 'no issue');
  assert.match(r.message, new RegExp(`Earlier today you said Brickwork would be completed by ${said(d1)}\\. Is that still the date\\?`));
  r = await say(id, `nahi, ${said(d2)} tak hoga`);
  const days = Math.round((P.dayKey(d2) === P.dayKey(d1) ? 0 : (Date.parse(`${P.dayKey(d2)}T00:00:00Z`) - Date.parse(`${P.dayKey(d1)}T00:00:00Z`)) / 864e5));
  assert.match(r.message, new RegExp(`would be completed by ${said(d1)}\\. Now you say ${said(d2)}, ${days} days later\\. What is the reason for this delay\\?`));
  let wi = await M.WorkItem.findById(S.brick._id).lean();
  assert.equal(P.dayKey(wi.forecastDate), P.dayKey(d2), 'the new date is saved straight away');
  // "ok" is not a reason
  r = await say(id, 'ok');
  assert.match(r.message, /^Sorry, I could not understand "ok"\. .*What is the reason for this delay\?/);
  r = await say(id, 'shuttering material late aaya aur labour bhi kam hai');
  assert.ok(!/reason for this delay/.test(r.message));
  const moved = await M.Record.findOne({ conversation: id, field: 'date_moved_reason' }).lean();
  assert.equal(moved.value, 'shuttering material late aaya aur labour bhi kam hai');
  assert.equal(P.dayKey(moved.previousValue), P.dayKey(d1));
  assert.ok(moved.flags.includes('date_moved'));
  wi = await M.WorkItem.findById(S.brick._id).lean();
  assert.equal(wi.lastDelayReason, 'shuttering material late aaya aur labour bhi kam hai');
  const conv = await M.Conversation.findById(id).lean();
  assert.ok(conv.state.summary.some((l) => l.includes(`completion date moved ${said(d1)} → ${said(d2)}`) && l.includes('reason: shuttering material late')), JSON.stringify(conv.state.summary));

  // 3rd conversation: it moves again — the chatbot says it has moved before
  const d3 = inDays(33);
  ({ id } = await startOn(S.brick._id));
  await say(id, '35%');
  r = await say(id, 'no issue');
  assert.match(r.message, new RegExp(`you said Brickwork would be completed by ${said(d2)}\\. Is that still the date\\?`));
  r = await say(id, said(d3));
  assert.match(r.message, new RegExp(`This date has already moved once before \\(first given as ${said(d1)}\\)\\. What is the reason for this delay\\?`));
  r = await say(id, 'pata nahi');
  assert.match(r.message, /reason isn't known yet/);
  const unknown = await M.Record.findOne({ conversation: id, field: 'date_moved_reason' }).lean();
  assert.ok(unknown.flags.includes('needs_verification'));
});

test('a corrected date is held again; an earlier or the same date needs no reason', async () => {
  const wi0 = await M.WorkItem.findById(S.brick._id).lean();
  const promised = wi0.forecastDate;
  let { id } = await startOn(S.brick._id);
  await say(id, '40%');
  await say(id, 'no issue');
  const later = new Date(new Date(promised).getTime() + 10 * 864e5);
  let r = await say(id, said(later));
  assert.match(r.message, /What is the reason for this delay\?/);
  // "no, <one day later>" — a correction, not a reason: asked again for the corrected date
  const oneLater = new Date(new Date(promised).getTime() + 864e5);
  r = await say(id, `nahi nahi, ${said(oneLater)}`);
  assert.match(r.message, new RegExp(`Now you say ${said(oneLater)}, 1 day later\\. .*What is the reason for this delay\\?`));
  r = await say(id, 'rain');
  const conv = await M.Conversation.findById(id).lean();
  assert.ok(!conv.state.summary.some((l) => l.includes(`expected completion ${said(later)}`)), 'the taken-back date is not in the read-back');
  assert.ok(conv.state.summary.some((l) => l.includes(`→ ${said(oneLater)}`) && l.includes('reason: rain')));
  const wi = await M.WorkItem.findById(S.brick._id).lean();
  assert.equal(P.dayKey(wi.forecastDate), P.dayKey(oneLater));

  // an earlier date: no "why?"
  ({ id } = await startOn(S.brick._id));
  await say(id, '45%');
  await say(id, 'no issue');
  r = await say(id, said(new Date(new Date(oneLater).getTime() - 3 * 864e5)));
  assert.ok(!/reason for this delay/.test(r.message));
});

/** The working day before today (when a "tomorrow" promise for today was given). */
function previousWorkingDay() {
  const today = P.dayKey(new Date());
  for (let k = 1; k <= 7; k++) {
    const d = P.dayKey(new Date(Date.now() - k * 864e5));
    if (P.nextWorkingDay(d, S.workingDays) === today) return d;
  }
  return null;
}

test('quantity work: less than promised "for tomorrow", and a recovery date that moves', async () => {
  const prevDay = previousWorkingDay();
  if (!prevDay) return; // today is not a working day
  const rec1 = inDays(10);
  let { id, first } = await startOn(S.piling._id);
  assert.match(first, /Piling .*What is the current progress\?/);
  let r = await say(id, '6 piles today');
  assert.match(r.message, /By when do you expect to recover this backlog\?/);
  r = await say(id, said(rec1));
  assert.match(r.message, /expected production of piling tomorrow|expected production of piling on/);
  await say(id, '10');
  // that conversation was the previous working day's report; the recovery date in it was given 4 days ago, so
  // today is a check-in day for it (10–30 days away: every 3 days — it is not asked again every day)
  const at = new Date(`${prevDay}T12:00:00+05:30`);
  const givenAt = inDays(-4);
  await M.ProgressUpdate.updateMany({ conversation: id }, { $set: { date: prevDay, reportedAt: givenAt } });
  await M.WorkItem.updateOne({ _id: S.piling._id }, { $set: { lastUpdateAt: at, progressUpdatedAt: at } });

  ({ id } = await startOn(S.piling._id));
  r = await say(id, '7 piles today');
  assert.match(r.message, new RegExp(`Good, 7 piles today — that is 2 piles above the planned target of 5\\.[\\s\\S]*On ${said(givenAt)} you said you would complete 10 piles of piling today; 7 piles were done\\. What held back the rest\\?`));
  r = await say(id, 'rig ka hydraulic pipe phat gaya tha');
  assert.match(r.message, new RegExp(`On ${said(givenAt)} you said the backlog would be recovered by ${said(rec1)}\\. By when do you now expect to recover this backlog\\?`));
  const missed = await M.Record.findOne({ conversation: id, field: 'promise_missed_reason' }).lean();
  assert.equal(missed.value, 'rig ka hydraulic pipe phat gaya tha');
  assert.equal(missed.previousValue, 10);
  const rec2 = inDays(18);
  r = await say(id, said(rec2));
  assert.match(r.message, new RegExp(`the backlog of Piling would be recovered by ${said(rec1)}\\. Now you say ${said(rec2)}, 8 days later\\. What is the reason for this delay\\?`));
  r = await say(id, 'second rig abhi tak nahi aaya');
  assert.match(r.message, /expected production of piling/);
  const moved = await M.Record.findOne({ conversation: id, field: 'date_moved_reason' }).lean();
  assert.equal(moved.value, 'second rig abhi tak nahi aaya');
});

test('an issue not resolved by its date: escalated to the office (no new date asked); the office reply goes to the engineer', async () => {
  const due = inDays(-2); // was due two days ago
  const item = await M.OpenItem.create({ project: S.project, engineer: S.eng._id, workItem: S.plaster._id, category: 'material', description: 'Arrange sand for Plaster', dueDate: due, status: 'open', raisedOn: P.dayKey(inDays(-5)) });
  let { id } = await startOn(S.plaster._id);
  await say(id, '20%');
  await say(id, 'no issue');
  let r = await say(id, 'not sure');
  assert.match(r.message, /Arrange sand for Plaster.*Has this been resolved\?/);
  r = await say(id, 'nahi, abhi tak nahi aaya');
  assert.match(r.message, /^Sorry that "Arrange sand for Plaster" is still not resolved\. I have informed the project office; as soon as they reply with the reason or a plan, I will pass it on to you\./);
  assert.doesNotMatch(r.message, /new expected date|By when/i);
  let oi = await M.OpenItem.findById(item._id).lean();
  assert.equal(oi.awaitingOffice, true);
  assert.equal(oi.escalate, true);
  assert.equal(P.dayKey(oi.dueDate), P.dayKey(due), 'the date is not changed by the chatbot');
  assert.ok(await M.Record.findOne({ conversation: id, field: 'follow_up_not_resolved' }).lean());

  // while it waits for the office, the engineer is not asked about it again
  ({ id } = await startOn(S.plaster._id));
  const asked = [];
  for (const a of ['25%', 'no issue', 'not sure', 'no', 'yes']) { const x = await say(id, a); asked.push(x.message); if (x.done) break; }
  assert.ok(!asked.some((m) => /Arrange sand/.test(m)), asked.join('\n'));

  // it waits in the office's list (to the engineer's chat) until someone replies, even if the alert was missed
  let wait = await call('GET', '/api/openitems/awaiting-office', { token: S.admin });
  assert.equal(wait.status, 200, JSON.stringify(wait.data));
  const w = wait.data.find((x) => String(x._id) === String(item._id));
  assert.ok(w, 'listed as waiting for the office');
  assert.equal(String(w.engineer._id), String(S.eng._id));

  // the office replies with the reason and a new date: the engineer gets it at once, as a message
  const later = inDays(15);
  const rep = await call('POST', `/api/openitems/${item._id}/office-reply`, { token: S.admin, body: { text: 'Supplier truck strike; sand is coming from the second vendor', dueDate: P.dayKey(later) } });
  assert.equal(rep.status, 200, JSON.stringify(rep.data));
  assert.equal(rep.data.sentTo, S.eng.name);
  const msg = await M.Message.findOne({ engineer: S.eng._id }).sort({ createdAt: -1 }).lean();
  assert.match(msg.text, /^Update from the project office on "Arrange sand for Plaster": Supplier truck strike; sand is coming from the second vendor New expected date: /);
  oi = await M.OpenItem.findById(item._id).lean();
  assert.equal(oi.awaitingOffice, false);
  assert.equal(P.dayKey(oi.dueDate), P.dayKey(later));
  assert.ok(rep.data.message && /Update from the project office/.test(rep.data.message.text), 'the chat message comes back to the reply box');
  wait = await call('GET', '/api/openitems/awaiting-office', { token: S.admin });
  assert.ok(!wait.data.some((x) => String(x._id) === String(item._id)), 'answered: no longer waiting');
  assert.equal(oi.officeReply, 'Supplier truck strike; sand is coming from the second vendor');
  // an engineer cannot send an office reply
  const engToken = await login(S.eng.email, 'Engineer@12345').catch(() => null);
  if (engToken) assert.equal((await call('POST', `/api/openitems/${item._id}/office-reply`, { token: engToken, body: { text: 'x' } })).status, 403);

  // 15 days away, given today: next check-in in 3 days — not asked today
  ({ id } = await startOn(S.plaster._id));
  const asked2 = [];
  for (const a of ['30%', 'no issue', 'not sure', 'no', 'yes']) { const x = await say(id, a); asked2.push(x.message); if (x.done) break; }
  assert.ok(!asked2.some((m) => /Arrange sand/.test(m)), asked2.join('\n'));
});

test('check-in schedule: a date a month away every 6 days, 10–30 days every 3, under 10 days on the date only', () => {
  const today = '2026-12-07';
  const at = (k) => `${P.addDaysKey(today, k)}T06:00:00Z`;
  // given today
  assert.equal(P.checkInDue({ date: at(45), givenAt: at(0), today }), false);
  assert.equal(P.checkInDue({ date: at(20), givenAt: at(0), today }), false);
  assert.equal(P.checkInDue({ date: at(5), givenAt: at(0), today }), false);
  // a month+ away: every 6 days
  assert.equal(P.checkInDue({ date: at(40), givenAt: at(-5), today }), false);
  assert.equal(P.checkInDue({ date: at(40), givenAt: at(-6), today }), true);
  // 10–30 days: every 3 days
  assert.equal(P.checkInDue({ date: at(12), givenAt: at(-2), today }), false);
  assert.equal(P.checkInDue({ date: at(12), givenAt: at(-3), today }), true);
  // a check-in counts from the last time it was asked
  assert.equal(P.checkInDue({ date: at(12), givenAt: at(-6), lastAt: at(-1), today }), false);
  // under 10 days: only on the date, and every time after it
  assert.equal(P.checkInDue({ date: at(3), givenAt: at(-4), today }), false);
  assert.equal(P.checkInDue({ date: at(0), givenAt: at(-4), today }), true);
  assert.equal(P.checkInDue({ date: at(-2), givenAt: at(-9), today }), true);
});

test('with AI: the reason for a moved date is judged with the earlier promise in front of the AI', async () => {
  process.env.GEMINI_API_KEY = 'test-key';
  const realFetch = global.fetch;
  const asked = [];
  global.fetch = async (url, opts) => {
    if (!String(url).includes('generativelanguage.googleapis.com')) return realFetch(url, opts);
    const body = JSON.parse(opts.body);
    if (/thinking step/.test(body.messages[0].content)) {
      asked.push(body.messages[1].content);
      const reply = /Engineer's reply: rain/.test(body.messages[1].content)
        ? { verdict: 'contradiction', understood: 'blames rain for a 20-day delay', issue: 'reason too small', followUp: 'Rain for one day cannot move the date by 20 days. What else is holding up the Brickwork?' }
        : { verdict: 'ok', understood: '', issue: '', followUp: '' };
      return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(reply) } }] }), { status: 200 });
    }
    return new Response(JSON.stringify({ choices: [{ message: { content: '{}' } }] }), { status: 200 });
  };
  try {
    const wi0 = await M.WorkItem.findById(S.brick._id).lean();
    const { id } = await startOn(S.brick._id);
    await say(id, 'abhi 50% ho gaya hai');
    await say(id, 'koi issue nahi hai abhi');
    let r = await say(id, said(new Date(new Date(wi0.forecastDate).getTime() + 20 * 864e5)));
    assert.match(r.message, /What is the reason for this delay\?/);
    r = await say(id, 'rain');
    const facts = asked[asked.length - 1];
    assert.match(facts, /Question asked: .*What is the reason for this delay\?/);
    assert.match(facts, new RegExp(`In an earlier conversation \\(\\d{4}-\\d{2}-\\d{2}\\) the engineer said it would be complete by ${P.dayKey(wi0.forecastDate)}`));
    assert.match(facts, /The question expects: reason/);
    // the AI questions a reason that cannot explain the delay
    assert.equal(r.message, 'Rain for one day cannot move the date by 20 days. What else is holding up the Brickwork?');
  } finally {
    global.fetch = realFetch;
    delete process.env.GEMINI_API_KEY;
  }
});
