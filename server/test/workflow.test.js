/**
 * Complete workflow over HTTP against the real Express app and routes (in-memory database):
 * admin data entry -> AI round -> engineer conversation -> validated storage ->
 * progress history -> analytics -> PowerPoint report -> download, plus permissions,
 * duplicate protection and the Twilio voice webhooks.
 */
const { usingStandIns } = require('./support/harness');
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-secret';
process.env.REPORT_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'site-reports-'));
process.env.SCHEDULER_ENABLED = 'false';
delete process.env.ANTHROPIC_API_KEY;

const { createApp } = require('../src/app');
const P = require('../src/services/planning');

let base;
let server;
const realFetch = global.fetch;
const twilioCalls = [];
global.fetch = async (url, opts) => {
  if (String(url).startsWith('https://api.twilio.com')) {
    twilioCalls.push({ url, body: opts.body });
    return { ok: true, json: async () => ({ sid: 'CA_TEST_1', status: 'queued' }) };
  }
  return realFetch(url, opts);
};

async function call(method, url, { token, body, form, headers = {} } = {}) {
  const h = { ...headers };
  if (token) h.Authorization = `Bearer ${token}`;
  let payload;
  if (body !== undefined) { h['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
  if (form !== undefined) { h['Content-Type'] = 'application/x-www-form-urlencoded'; payload = new URLSearchParams(form).toString(); }
  const res = await realFetch(`${base}${url}`, { method, headers: h, body: payload });
  const type = res.headers.get('content-type') || '';
  const binary = type.includes('presentationml') || type.includes('octet-stream');
  const data = binary ? Buffer.from(await res.arrayBuffer()) : type.includes('json') ? await res.json() : await res.text();
  return { status: res.status, data, headers: res.headers };
}

test.before(async () => {
  server = http.createServer(createApp({ serveClient: false }));
  await new Promise((r) => server.listen(0, r));
  base = `http://127.0.0.1:${server.address().port}`;
  if (usingStandIns.length) console.log(`(using stand-ins for: ${usingStandIns.join(', ')})`);
});
test.after(() => server.close());

const S = {};

test('1. admin signs up, creates project, engineer and the pile activity', async () => {
  const health = await call('GET', '/api/health');
  assert.equal(health.data.db, true);

  let r = await call('POST', '/api/auth/register', { body: { name: 'Neha Admin', email: 'admin@test.local', password: 'Admin@12345' } });
  assert.equal(r.status, 201);
  assert.equal(r.data.status, 'active');
  r = await call('POST', '/api/auth/login', { body: { email: 'admin@test.local', password: 'Admin@12345' } });
  assert.equal(r.status, 200);
  S.admin = r.data.token;

  r = await call('POST', '/api/projects', { token: S.admin, body: { name: 'Building Construction Project', code: 'BCP-1', location: 'Pune', buildings: [{ name: 'Tower A', floors: ['Foundation'] }] } });
  assert.equal(r.status, 201);
  S.project = r.data._id;
  // every day a working day, so the test does not depend on the weekday it runs on
  r = await call('PATCH', `/api/rounds/settings/${S.project}`, { token: S.admin, body: { workingDays: [0, 1, 2, 3, 4, 5, 6], checks: 'combined' } });
  assert.equal(r.status, 200);

  r = await call('POST', '/api/engineers', { token: S.admin, body: { name: 'Amit Kumar', email: 'amit@test.local', phone: '+91 98000 11111', projects: [S.project] } });
  assert.equal(r.status, 201);
  S.engineer = r.data.engineer._id;
  S.engineerPassword = r.data.tempPassword;

  // validation: completed > total is rejected
  r = await call('POST', '/api/activities', { token: S.admin, body: { project: S.project, activity: 'Bad', measure: 'quantity', quantity: 10, unit: 'piles', completedQuantity: 20 } });
  assert.equal(r.status, 400);
  assert.match(r.data.error, /cannot be more than the total/);

  const yesterday = P.addDaysKey(P.dayKey(), -1);
  r = await call('POST', '/api/activities', {
    token: S.admin,
    body: { project: S.project, activity: 'Pile Installation', building: 'Tower A', floor: 'Foundation', measure: 'quantity', quantity: 1216, unit: 'piles', completedQuantity: 450, dailyTarget: 20, responsibleEngineer: S.engineer, progressAsOf: yesterday },
  });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  S.activity = r.data._id;
  assert.equal(r.data.progress, 37);
  assert.equal(r.data.status, 'in_progress');

  r = await call('POST', '/api/activities', { token: S.admin, body: { project: S.project, activity: 'Pile Installation', building: 'Tower A', floor: 'Foundation', measure: 'quantity', quantity: 5, unit: 'piles' } });
  assert.equal(r.status, 409, 'duplicate activity is refused');
});

test('2. AI round finds the responsible engineer and starts one conversation (no duplicates)', async () => {
  let r = await call('GET', `/api/rounds/plan?project=${S.project}`, { token: S.admin });
  assert.equal(r.status, 200);
  assert.equal(r.data.groups.length, 1);
  assert.equal(r.data.groups[0].engineer.name, 'Amit Kumar');
  assert.deepEqual(r.data.groups[0].activities.map((a) => a.activity), ['Pile Installation']);

  r = await call('POST', '/api/rounds', { token: S.admin, body: { project: S.project, channel: 'chat' } });
  assert.equal(r.status, 201);
  assert.equal(r.data.started.length, 1);
  S.conversation = r.data.started[0].conversationId;

  r = await call('POST', '/api/rounds', { token: S.admin, body: { project: S.project, channel: 'chat' } });
  assert.equal(r.data.started.length, 0);
  assert.match(r.data.skipped[0].reason, /already in progress/);
});

test('3. engineer answers; AI follows up from stored data and targets', async () => {
  let r = await call('POST', '/api/auth/login', { body: { email: 'amit@test.local', password: S.engineerPassword } });
  S.eng = r.data.token;
  r = await call('GET', '/api/me/home', { token: S.eng });
  assert.equal(r.data.activeCalls.length, 1);

  r = await call('GET', `/api/conversations/${S.conversation}`, { token: S.eng });
  const first = r.data.messages[0].text;
  assert.match(first, /This is Site for Building Construction Project\. Let's do today's report one by one\./);
  assert.match(first, /Yesterday, the completed progress for Pile Installation \(Tower A, Foundation\) was 450 of 1,216 piles\. What is the current progress\?/);

  const said = [];
  for (const a of ['Today, we completed 15 piles.', 'One rig machine was under maintenance.', 'Yes, it is operational.', '20 piles.', 'No', 'yes']) {
    r = await call('POST', `/api/conversations/${S.conversation}/reply`, { token: S.eng, body: { text: a } });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    said.push(r.data.message);
  }
  assert.match(said[0], /Your planned daily target was 20 piles\. Why were only 15 piles completed today\?/);
  assert.match(said[1], /Is the piling rig operational now\?/);
  assert.match(said[2], /expected production of pile installation tomorrow/);
  assert.equal(r.data.done, true);
  assert.equal(r.data.report, undefined, 'engineers do not receive the PowerPoint');
  assert.doesNotMatch(r.data.message, /PowerPoint/);

  r = await call('POST', `/api/conversations/${S.conversation}/reply`, { token: S.eng, body: { text: 'hello' } });
  assert.equal(r.status, 400, 'a completed conversation cannot be answered again');
});

test('4. extracted data, history and the important points of the chat are stored', async () => {
  let r = await call('GET', `/api/conversations/${S.conversation}`, { token: S.admin });
  const conv = r.data;
  assert.equal(conv.status, 'completed');
  assert.equal(conv.communicationStatus, 'completed');
  // only the important exchanges are kept: the figures, the reason, the rig and tomorrow's plan, each with its
  // question — "No" (no other issue), the read-back, "yes" and the closing message are left out
  assert.ok(conv.compactedAt);
  assert.deepEqual(conv.messages.filter((m) => m.role === 'engineer').map((m) => m.text), ['Today, we completed 15 piles.', 'One rig machine was under maintenance.', 'Yes, it is operational.', '20 piles.']);
  assert.equal(conv.messages.length, 8);
  assert.equal(conv.routineRemoved, 5);
  assert.ok(conv.messages.filter((m) => m.role === 'engineer').every((m) => m.important === true && m.note));
  assert.match(conv.messages[2].text, /Why were only 15 piles completed today\?/);
  assert.ok(conv.messages.every((m) => m.at));
  const pu = conv.progressUpdates[0];
  assert.equal(pu.previousQuantity, 450);
  assert.equal(pu.todayQuantity, 15);
  assert.equal(pu.cumulativeQuantity, 465);
  assert.equal(pu.plannedTarget, 20);
  assert.equal(pu.shortfall, 5);
  assert.equal(pu.delayReason, 'One rig machine was under maintenance.');
  assert.equal(pu.equipment.operational, true);
  assert.equal(pu.tomorrowTarget, 20);
  assert.equal(pu.confirmation, 'confirmed');
  assert.ok(conv.records.length >= 7);
  assert.ok(conv.records.some((x) => x.field === 'daily_quantity' && x.value === 15 && x.activityId === S.activity));

  r = await call('GET', `/api/activities/${S.activity}`, { token: S.admin });
  assert.equal(r.data.completedQuantity, 465);
  assert.equal(r.data.lastDailyQuantity, 15);
  assert.equal(r.data.tomorrowTarget, 20);
  assert.equal(r.data.history.length, 2, 'admin baseline + AI update, nothing overwritten');
  assert.deepEqual(r.data.history.map((h) => h.source), ['admin', 'ai_conversation']);
  assert.ok(r.data.curve.length >= 1);

  r = await call('GET', `/api/analytics/overview?project=${S.project}`, { token: S.admin });
  assert.equal(r.data.stats.updatedToday, 1);
  assert.equal(r.data.delayed.length, 1);
  assert.equal(r.data.reasons[0].category, 'machinery');
});

test('5. report is saved once, listed and downloadable as a real .pptx', async () => {
  let r = await call('GET', '/api/reports', { token: S.admin });
  assert.equal(r.data.length, 1);
  const rep = r.data[0];
  assert.equal(rep.summary.shortfall, 5);
  // each activity comes with its building and floor (the Reports page lists them floor by floor on hover)
  assert.deepEqual(rep.activities.map((a) => [a.activity, a.building, a.floor]), [['Pile Installation', 'Tower A', 'Foundation']]);
  r = await call('GET', `/api/reports/file/${rep._id}`, { token: S.admin });
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /presentationml/);
  assert.equal(r.data.slice(0, 2).toString(), 'PK');
  assert.equal(r.data.length, rep.sizeBytes, 'downloaded file is byte-identical in size to the stored report');
  fs.writeFileSync(path.join(process.env.REPORT_DIR, 'downloaded.pptx'), r.data);
  S.reportFile = path.join(process.env.REPORT_DIR, 'downloaded.pptx');

  r = await call('POST', `/api/reports/${S.conversation}/regenerate`, { token: S.admin });
  assert.equal(r.data.version, 2);
  r = await call('GET', '/api/reports', { token: S.admin });
  assert.equal(r.data.length, 1, 'regenerating does not duplicate the report');
  for (const url of [`/api/reports/${S.conversation}`, '/api/reports', `/api/reports/file/${rep._id}`]) {
    r = await call('GET', url, { token: S.eng });
    assert.equal(r.status, 403, `engineer cannot open ${url}`);
  }
  r = await call('GET', `/api/conversations/${S.conversation}`, { token: S.eng });
  assert.equal(r.data.reportInfo, undefined, 'engineer sees no report information');
  assert.equal(r.data.report, undefined);
});

test('5b. engineer starts their own update: the AI receives it like the project office', async () => {
  let r = await call('POST', '/api/conversations', { token: S.eng, body: { project: S.project, scope: 'engineer', activities: [S.activity] } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const id = r.data.conversationId;
  r = await call('GET', `/api/conversations/${id}`, { token: S.eng });
  assert.equal(r.data.initiator, 'engineer');
  assert.match(r.data.messages[0].text, /^Thanks Amit for updating\. Let's start today's report one by one\.\n\n.*Pile Installation \(Tower A, Foundation\)/);
  assert.doesNotMatch(r.data.messages[0].text, /in your own words|•/);
  r = await call('POST', `/api/conversations/${id}/reply`, { token: S.eng, body: { text: 'Pile installation 12 piles today, rig machine was under maintenance' } });
  assert.match(r.data.message, /^Noted from your update: Pile Installation: 12 piles today against the target of 20 \(8 short\); reason noted: rig machine was under maintenance\. Is the piling rig operational now\?/);
  await call('POST', `/api/conversations/${id}/abandon`, { token: S.eng });
});

test('6. permissions', async () => {
  assert.equal((await call('GET', '/api/analytics/overview', { token: S.eng })).status, 403);
  assert.equal((await call('POST', '/api/rounds', { token: S.eng, body: { project: S.project } })).status, 403);
  assert.equal((await call('POST', '/api/activities', { token: S.eng, body: { project: S.project, activity: 'X' } })).status, 403);
  assert.equal((await call('GET', '/api/activities')).status, 401);
});

test('7. real phone call flow via Twilio webhooks (Twilio API mocked)', async () => {
  Object.assign(process.env, { TWILIO_ACCOUNT_SID: 'AC_TEST', TWILIO_AUTH_TOKEN: 'twilio-token', TWILIO_FROM_NUMBER: '+15550001111', PUBLIC_BASE_URL: base });
  const voice = require('../src/services/twilioVoice');
  let r = await call('POST', '/api/conversations', { token: S.admin, body: { project: S.project, engineer: S.engineer, scope: 'engineer', activities: [S.activity], channel: 'voice' } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal(r.data.delivery.status, 'initiated');
  const convId = r.data.conversationId;
  assert.equal(twilioCalls.length, 1);
  assert.match(twilioCalls[0].body, /To=%2B919800011111/);

  const signed = async (pathAndQuery, params) => {
    const url = `${base}${pathAndQuery}`;
    const data = Object.keys(params).sort().reduce((acc, k) => acc + k + params[k], url);
    const sig = crypto.createHmac('sha1', 'twilio-token').update(data).digest('base64');
    return call('POST', pathAndQuery, { form: params, headers: { 'X-Twilio-Signature': sig } });
  };
  const k = voice.urlToken(convId);
  r = await signed(`/api/voice/twilio/answer?conv=${convId}&k=${k}`, { CallSid: 'CA_TEST_1' });
  assert.match(r.data, /<Gather input="speech" language="en-IN"/);
  assert.match(r.data, /Earlier today, the recorded progress for Pile Installation/);
  r = await signed(`/api/voice/twilio/gather?conv=${convId}&k=${k}&attempt=0`, { SpeechResult: 'four hundred eighty total', CallSid: 'CA_TEST_1' });
  assert.match(r.data, /<Say/);
  r = await call('POST', `/api/voice/twilio/gather?conv=${convId}&k=${k}`, { form: { SpeechResult: 'x' }, headers: { 'X-Twilio-Signature': 'bad' } });
  assert.equal(r.status, 403, 'unsigned webhook is refused');
  r = await signed(`/api/voice/twilio/status?conv=${convId}&k=${k}`, { CallSid: 'CA_TEST_1', CallStatus: 'completed', CallDuration: '42' });
  assert.equal(r.status, 204);
  r = await call('GET', `/api/conversations/${convId}`, { token: S.admin });
  assert.equal(r.data.communicationStatus, 'interrupted', 'hang-up before the end is recorded');
  assert.equal(r.data.voice.durationSec, 42);
  assert.ok(r.data.messages.some((m) => m.via === 'voice' && m.role === 'engineer'));
});
