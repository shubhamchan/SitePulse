/**
 * Constraints dashboard: constraints from the engineers' conversations and daily reports,
 * grouped into constraint types with how often they recur, and characterised by the admin.
 */
const { usingStandIns } = require('./support/harness');
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-secret';
process.env.REPORT_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'site-cons-'));
process.env.SCHEDULER_ENABLED = 'false';
delete process.env.ANTHROPIC_API_KEY;
delete process.env.PERPLEXITY_API_KEY;

const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const M = require('../src/models');
const { createApp } = require('../src/app');
const { seedSample } = require('./fixtures/sampleData');
const P = require('../src/services/planning');
const F = require('../src/config/formulas');
const C = require('../src/services/constraints');

let base;
let server;
const S = {};
async function call(method, url, { token, body } = {}) {
  const h = {};
  if (token) h.Authorization = `Bearer ${token}`;
  if (body !== undefined) h['Content-Type'] = 'application/json';
  const res = await fetch(`${base}${url}`, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  const type = res.headers.get('content-type') || '';
  const data = type.includes('presentationml') ? Buffer.from(await res.arrayBuffer()) : type.includes('json') ? await res.json() : await res.text();
  return { status: res.status, data };
}
const login = async (email, password) => (await call('POST', '/api/auth/login', { body: { email, password } })).data.token;
const typeOf = (d, label) => d.types.find((t) => t.label === label);

// working days going back from yesterday, every `step` working days
function backDays(count, step) {
  const cal = F.calendar({});
  const out = [];
  let d = F.addDays(P.dayKey(), -1);
  while (!F.isWorkingDay(d, cal)) d = F.addDays(d, -1);
  for (let i = 0; i < count; i += 1) {
    out.unshift(d);
    for (let k = 0; k < step; k += 1) { d = F.addDays(d, -1); while (!F.isWorkingDay(d, cal)) d = F.addDays(d, -1); }
  }
  return out;
}

test.before(async () => {
  mongoose._reset();
  S.r = await seedSample(M, { hash: (p) => bcrypt.hash(p, 4) });
  server = http.createServer(createApp({ serveClient: false }));
  await new Promise((ok) => server.listen(0, ok));
  base = `http://127.0.0.1:${server.address().port}`;
  if (usingStandIns.length) console.log(`(using stand-ins for: ${usingStandIns.join(', ')})`);
  S.admin = await login('admin@site.local', 'Admin@12345');
  S.ravi = await login('ravi@site.local', 'Engineer@123');

  // a separate project whose engineers report constraints in activity conversations, in their own words
  const admin = await M.User.findOne({ role: 'admin' });
  const project = await M.Project.create({ name: 'Constraint Test Block', code: 'CT-01', status: 'active', createdBy: admin._id });
  S.project = String(project._id);
  const wi = await M.WorkItem.create({ project: project._id, building: 'Block C', floor: '2nd Floor', activity: 'Brickwork', measure: 'percent', progress: 20, status: 'in_progress' });
  const pu = (date, delayReason, delayCategory) => M.ProgressUpdate.create({ project: project._id, activity: wi._id, date, source: 'admin', delayReason, delayCategory, delayed: true });
  S.daily = backDays(10, 1); // every working day
  S.every2 = backDays(8, 2); // every second working day
  S.weekly = backDays(6, 6); // once a week
  S.monthly = backDays(3, 22); // about once a month
  for (const d of S.daily) await pu(d, 'labour kam hai, mistri nahi aaye', 'manpower');
  for (const d of S.every2) await pu(d, 'cement nahi aaya');
  for (const d of S.weekly) await pu(d, 'bijli nahi thi 3 ghante');
  for (const d of S.monthly) await pu(d, 'drawing abhi tak nahi mila');
  await pu(S.daily[3], 'shuttering plate kam hai, props bhi nahi');
  await pu(S.daily[4], 'no issue');
});
test.after(() => server.close());

test('the engineers\' words are put into constraint types', () => {
  const k = (t) => C.classify(t).label;
  assert.equal(k('cement nahi aaya'), 'Cement shortage');
  assert.equal(k('sariya short hai'), 'Steel shortage');
  assert.equal(k('RMC late aaya'), 'RMC delay');
  assert.equal(k('aaj baarish ki wajah se kaam band tha'), 'Rain');
  assert.equal(k('bijli nahi thi 4 ghante'), 'Power cut');
  assert.equal(k('water tanker nahi aaya'), 'Water supply');
  assert.equal(k('drawing abhi tak nahi mila'), 'Drawing / design pending');
  assert.equal(k('client approval pending for slab'), 'Approval pending');
  assert.equal(k('payment nahi hua contractor ka'), 'Payment pending');
  assert.equal(k('Rig 3 hydraulic leak'), 'Piling rig breakdown / repair');
  assert.equal(k('concrete pump not available'), 'Concrete pump breakdown / repair');
  assert.equal(k('Carpenters short by about 8'), 'Carpenters short');
  assert.equal(k('labour kam hai'), 'Labour shortage');
  assert.equal(k('no harness for workers'), 'Safety issue');
  assert.equal(k('road blocked by police'), 'Site access / space');
  assert.equal(k('honeycombing in column, rework'), 'Quality issue / rework');
  assert.equal(C.classify('cement nahi aaya').category, 'material');
  assert.equal(C.keyOf(C.classify('cement nahi aaya')), 'material:cement');
  assert.ok(C.NONE.test('no issue') && C.NONE.test('Nothing.') && !C.NONE.test('no cement'));
});

test('how often each constraint comes back: daily, every 2–3 days, weekly, monthly', async () => {
  const r = await call('GET', `/api/constraints?project=${S.project}&from=${F.addDays(P.dayKey(), -89)}`, { token: S.admin });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const d = r.data;
  const lab = typeOf(d, 'Masons short');
  assert.equal(lab.frequency, 'daily');
  assert.equal(lab.days, 10);
  assert.equal(lab.medianGap, 1);
  assert.equal(lab.category, 'manpower');
  assert.deepEqual(lab.buildings, ['Block C']);
  assert.deepEqual(lab.floors, ['2nd Floor']);
  assert.deepEqual(lab.activities, ['Brickwork']);
  assert.equal(lab.active, true);
  assert.equal(lab.examples.at(-1), 'labour kam hai, mistri nahi aaye');
  assert.equal(typeOf(d, 'Cement shortage').frequency, 'every_2_3_days');
  assert.equal(typeOf(d, 'Cement shortage').medianGap, 2);
  assert.equal(typeOf(d, 'Power cut').frequency, 'weekly');
  assert.equal(typeOf(d, 'Power cut').category, 'utilities');
  assert.equal(typeOf(d, 'Drawing / design pending').frequency, 'monthly');
  assert.equal(typeOf(d, 'Shuttering material shortage').frequency, 'once');
  assert.ok(!d.types.some((t) => /no issue/i.test(t.label)), '"no issue" is not a constraint');
  // order: daily first
  assert.deepEqual(d.types.map((t) => t.frequency), ['daily', 'every_2_3_days', 'weekly', 'monthly', 'once']);
  assert.equal(d.kpis.reports, 10 + 8 + 6 + 3 + 1);
  assert.equal(d.kpis.daily, 1);
  assert.equal(d.kpis.every23, 1);
  assert.deepEqual(d.byFrequency.map((b) => [b.key, b.types]), [['daily', 1], ['every_2_3_days', 1], ['weekly', 1], ['monthly', 1], ['once', 1]]);
  assert.equal(d.byCategory.find((c) => c.key === 'manpower').reports, 10);
  assert.equal(d.trend.series[0].key, 'manpower');
  assert.equal(d.trend.series[0].values.reduce((a, b) => a + b, 0), 10);

  const occ = await call('GET', `/api/constraints/occurrences?project=${S.project}&key=${encodeURIComponent(typeOf(d, 'Cement shortage').key)}`, { token: S.admin });
  assert.equal(occ.status, 200);
  assert.equal(occ.data.length, 8);
  assert.equal(occ.data[0].date, S.every2.at(-1), 'newest first');
  assert.deepEqual(occ.data[0].texts, ['cement nahi aaya']);
  assert.equal(occ.data[0].floor, '2nd Floor');
  assert.deepEqual(occ.data[0].sources, ['Activity update']);
});

test('sample data: daily reports and activity calls feed the dashboard; one count per place and day', async () => {
  const d = (await call('GET', '/api/constraints', { token: S.admin })).data;
  const rig = typeOf(d, 'Piling rig breakdown / repair');
  assert.equal(rig.frequency, 'daily');
  assert.ok(rig.buildings.includes('Hospital'));
  assert.ok(rig.sources.includes('Daily report'));
  assert.ok(d.types.some((t) => t.category === 'material' && /shortage/.test(t.label) && t.sources.includes('Daily report')));
  assert.ok(d.types.some((t) => t.label === 'Safety issue' && t.buildings.includes('Hospital 1B')), 'safety issue raised in an activity call');
  // the same constraint at the same place on the same day is counted once
  const { occurrences } = await C.collect({ from: d.from, to: d.to });
  const keys = occurrences.map((o) => `${o.key}|${o.date}|${o.building}|${o.floor}`);
  assert.equal(new Set(keys).size, keys.length);
  // grouped by constraint + building
  const b = (await call('GET', '/api/constraints?groupBy=building', { token: S.admin })).data;
  assert.ok(b.types.some((t) => t.label === 'Piling rig breakdown / repair' && t.building === 'Hospital'));
  assert.ok(b.types.length > d.types.length);
});

test('characterise: keyword rule, rename / re-categorise, merge, move one report, undo', async () => {
  const q = `project=${S.project}&from=${F.addDays(P.dayKey(), -89)}`;
  const get = async () => (await call('GET', `/api/constraints?${q}`, { token: S.admin })).data;

  // the engineers' own words always land in the constraint the admin chose
  let r = await call('POST', '/api/constraints/rules', { token: S.admin, body: { kind: 'keyword', pattern: 'mistri, labour', label: 'Labour contractor short of men', category: 'manpower' } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const kw = r.data._id;
  let d = await get();
  assert.equal(typeOf(d, 'Labour contractor short of men').frequency, 'daily');
  assert.equal(typeOf(d, 'Labour contractor short of men').characterised, true);
  assert.equal(typeOf(d, 'Masons short'), undefined);
  assert.equal(d.rules.length, 1);

  // rename + re-categorise a type, with a note
  const cement = typeOf(d, 'Cement shortage');
  r = await call('POST', '/api/constraints/rules', { token: S.admin, body: { kind: 'type', key: cement.key, label: 'Cement supplier late', category: 'payment', note: 'Supplier on credit hold' } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  d = await get();
  assert.equal(typeOf(d, 'Cement supplier late').category, 'payment');
  assert.equal(typeOf(d, 'Cement supplier late').note, 'Supplier on credit hold');
  assert.equal(typeOf(d, 'Cement supplier late').frequency, 'every_2_3_days');

  // merge "Shuttering material shortage" into the cement type: its report counts there
  const shut = typeOf(d, 'Shuttering material shortage');
  r = await call('POST', '/api/constraints/rules', { token: S.admin, body: { kind: 'type', key: shut.key, mergeInto: cement.key } });
  assert.equal(r.status, 200);
  d = await get();
  assert.equal(typeOf(d, 'Shuttering material shortage'), undefined);
  // merged reports count once on a day the cement constraint was also reported at the same place
  assert.equal(typeOf(d, 'Cement supplier late').reports, S.every2.includes(S.daily[3]) ? 8 : 9);
  assert.equal(typeOf(d, 'Cement supplier late').examples.includes('shuttering plate kam hai, props bhi nahi'), true);

  // move one power-cut report to the drawing constraint
  const power = typeOf(d, 'Power cut');
  const occ = (await call('GET', `/api/constraints/occurrences?${q}&key=${encodeURIComponent(power.key)}`, { token: S.admin })).data;
  const drawing = typeOf(d, 'Drawing / design pending');
  // (the newest power cut was on the same day as a drawing report at the same place; move the one before it)
  r = await call('POST', '/api/constraints/rules', { token: S.admin, body: { kind: 'occurrence', occurrenceId: occ[1].id, key: drawing.key } });
  assert.equal(r.status, 200);
  d = await get();
  assert.equal(typeOf(d, 'Power cut').reports, 5);
  assert.equal(typeOf(d, 'Drawing / design pending').reports, 4);

  // validation
  assert.equal((await call('POST', '/api/constraints/rules', { token: S.admin, body: { kind: 'keyword', pattern: '', label: 'x', category: 'material' } })).status, 400);
  assert.equal((await call('POST', '/api/constraints/rules', { token: S.admin, body: { kind: 'type', key: 'a:b', category: 'nonsense' } })).status, 400);
  assert.equal((await call('POST', '/api/constraints/rules', { token: S.admin, body: { kind: 'type', key: 'a:b', mergeInto: 'a:b' } })).status, 400);

  // undo the keyword rule: back to the automatic type
  assert.equal((await call('DELETE', `/api/constraints/rules/${kw}`, { token: S.admin })).status, 204);
  d = await get();
  assert.equal(typeOf(d, 'Masons short').frequency, 'daily');
  assert.equal((await call('GET', '/api/constraints/rules', { token: S.admin })).data.length, 3);
});

test('admin only: engineers cannot see the constraints dashboard or download it', async () => {
  assert.equal((await call('GET', '/api/constraints', { token: S.ravi })).status, 403);
  assert.equal((await call('GET', '/api/constraints/export.pptx', { token: S.ravi })).status, 403);
  assert.equal((await call('POST', '/api/constraints/rules', { token: S.ravi, body: { kind: 'keyword', pattern: 'x', label: 'x', category: 'other' } })).status, 403);
  const r = await call('GET', '/api/constraints/export.pptx', { token: S.admin });
  assert.equal(r.status, 200);
  assert.ok(Buffer.isBuffer(r.data) && r.data.length > 20000);
  assert.equal(r.data.slice(0, 2).toString(), 'PK');
});

test('live chat: an engineer\'s % update with a reason lands on the Constraints dashboard the same day, at its activity', async () => {
  const ravi = await M.User.findOne({ email: 'ravi@site.local' });
  ravi.projects = [...(ravi.projects || []), S.project];
  await ravi.save();
  const wi = await M.WorkItem.create({ project: S.project, building: 'Block D', floor: '1st Floor', activity: 'Internal plastering', measure: 'percent', progress: 20, status: 'in_progress', responsibleEngineer: ravi._id, plannedStart: new Date(Date.now() - 20 * 864e5) });
  let r = await call('POST', '/api/conversations', { token: S.ravi, body: { project: S.project, scope: 'engineer', activities: [String(wi._id)] } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const id = r.data.conversationId;
  let say = 'Plastering 40% ho gaya, mistri kam aaye aaj, sirf 4 aaye';
  for (let i = 0; i < 14; i += 1) {
    r = await call('POST', `/api/conversations/${id}/reply`, { token: S.ravi, body: { text: say } });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    if (r.data.done) break;
    const q = String(r.data.message || '');
    say = /which trade|how many workers/i.test(q) ? 'mason, 3 aur chahiye' : /reply "yes" to confirm/i.test(q) ? 'yes' : /when|by when|date/i.test(q) ? 'kal' : /responsible/i.test(q) ? 'contractor Ramesh' : /plan for tomorrow/i.test(q) ? 'plaster 1st floor' : 'no';
  }
  assert.equal(r.data.done, true);
  const today = P.dayKey();
  const pu = await M.ProgressUpdate.findOne({ conversation: id, activity: wi._id }).lean();
  assert.equal(pu.date, today, 'percent updates carry the reporting day');
  assert.equal(pu.currentPercent, 40);
  const d = (await call('GET', `/api/constraints?project=${S.project}`, { token: S.admin })).data;
  const masons = d.types.find((t) => t.label === 'Masons short');
  assert.equal(masons.lastSeen, today);
  const occ = (await call('GET', `/api/constraints/occurrences?project=${S.project}&key=${encodeURIComponent(masons.key)}`, { token: S.admin })).data;
  const live = occ.find((o) => o.building === 'Block D');
  assert.equal(live.date, today);
  assert.equal(live.floor, '1st Floor');
  assert.equal(live.activity, 'Internal plastering');
  assert.deepEqual(live.texts, ['mistri kam aaye aaj']);
  assert.ok(live.ids.length >= 2, 'the action item raised in the same chat is the same constraint, counted once');
  assert.equal(occ.filter((o) => o.date === today && !o.building).length, 0, 'no second, place-less count');
});
