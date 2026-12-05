/**
 * A building is entered once with its floors; engineers are assigned floor-wise and work-wise;
 * several engineers can give the daily site report for their floors; the dashboards add it all up per building.
 */
require('./support/harness');
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-secret';
process.env.REPORT_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'site-team-'));
process.env.SCHEDULER_ENABLED = 'false';
delete process.env.ANTHROPIC_API_KEY;

const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const M = require('../src/models');
const { createApp } = require('../src/app');
const P = require('../src/services/planning');
const F = require('../src/config/formulas');
const T = require('../src/services/team');
const daily = require('../src/services/dailyRecords');
const { planRound } = require('../src/services/roundService');

const TODAY = P.dayKey();
const day = (n) => F.addDays(TODAY, n);
let base;
let server;
const S = {};
async function call(method, url, { token, body } = {}) {
  const res = await fetch(`${base}${url}`, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, data: await res.json().catch(() => null) };
}
const mkEng = async (name, email) => M.User.create({ name, email, role: 'engineer', passwordHash: await bcrypt.hash('Engineer@123', 4), approvedAt: new Date() });

test.before(async () => {
  mongoose._reset();
  await M.User.create({ name: 'Admin', email: 'a@x.com', role: 'admin', passwordHash: await bcrypt.hash('Admin@12345', 4), approvedAt: new Date() });
  S.anil = await mkEng('Anil Civil', 'anil@x.com');
  S.bina = await mkEng('Bina Finishing', 'bina@x.com');
  S.chetan = await mkEng('Chetan HVAC', 'chetan@x.com');
  S.dev = await mkEng('Dev Floor2', 'dev@x.com');
  server = http.createServer(createApp({ serveClient: false }));
  await new Promise((ok) => server.listen(0, ok));
  base = `http://127.0.0.1:${server.address().port}`;
  S.admin = (await call('POST', '/api/auth/login', { body: { email: 'a@x.com', password: 'Admin@12345' } })).data.token;
  S.binaT = (await call('POST', '/api/auth/login', { body: { email: 'bina@x.com', password: 'Engineer@123' } })).data.token;
});
test.after(() => server.close());

test('a building is entered once: floors from basements, ground, upper floors and terrace', async () => {
  assert.deepEqual(T.generateFloors({ basements: 2, ground: true, upperFloors: 3, terrace: true }), ['Basement 2', 'Basement 1', 'Ground Floor', '1st Floor', '2nd Floor', '3rd Floor', 'Terrace']);
  assert.deepEqual(T.generateFloors({ basements: 1, upperFloors: 2 }), ['Basement', 'Ground Floor', '1st Floor', '2nd Floor']);
  assert.equal(T.generateFloors({ upperFloors: 12 })[12], '12th Floor');
  assert.equal(T.generateFloors({ upperFloors: 22 })[22], '22nd Floor');
  const r = await call('GET', '/api/projects/floors?basements=1&upperFloors=5&terrace=true', { token: S.admin });
  assert.deepEqual(r.data.floors, ['Basement', 'Ground Floor', '1st Floor', '2nd Floor', '3rd Floor', '4th Floor', '5th Floor', 'Terrace']);
  const p = await call('POST', '/api/projects', { token: S.admin, body: { name: 'City Hospital', code: 'CH', buildings: [{ name: 'Hospital 1A', basements: 1, ground: true, upperFloors: 5, terrace: true, floors: r.data.floors }] } });
  assert.equal(p.status, 201);
  S.project = p.data;
});

test('engineers assigned floor-wise and work-wise; new activities get the right engineer', async () => {
  const id = S.project._id;
  let r = await call('PUT', `/api/projects/${id}/buildings/${encodeURIComponent('Hospital 1A')}/assignments`, { token: S.admin, body: { assignments: [{ engineer: S.anil._id, floors: [], works: [] }, { engineer: 'nope' }] } });
  assert.equal(r.status, 400);
  r = await call('PUT', `/api/projects/${id}/buildings/Hospital 1A/assignments`, { token: S.admin, body: { assignments: [{ engineer: S.anil._id, floors: ['7th Floor'] }] } });
  assert.match(r.data.error, /"7th Floor" is not a floor of Hospital 1A/);
  r = await call('PUT', `/api/projects/${id}/buildings/Hospital 1A/assignments`, { token: S.admin, body: { assignments: [
    { engineer: S.anil._id, floors: [], works: [] }, // everything else
    { engineer: S.bina._id, floors: ['1st Floor', '2nd Floor'], works: ['Brickwork', 'Plastering'], dailyReport: true },
    { engineer: S.chetan._id, floors: [], works: ['HVAC'] },
  ] } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.ok((await M.User.findById(S.bina._id)).projects.map(String).includes(String(id)), 'assigned engineers can open the project');
  const team = (await call('GET', `/api/projects/${id}/team`, { token: S.admin })).data;
  assert.equal(team.buildings[0].assignments[1].floorsLabel, '1st Floor, 2nd Floor');
  assert.equal(team.buildings[0].assignments[1].engineer.name, 'Bina Finishing');
  // the project form saves its buildings without assignments: they are kept
  await call('PATCH', `/api/projects/${id}`, { token: S.admin, body: { name: 'City Hospital', buildings: [{ name: 'Hospital 1A', floors: team.buildings[0].floors }] } });
  assert.equal((await M.Project.findById(id)).buildings[0].assignments.length, 3);
  // activities
  const add = async (floor, activity, extra = {}) => (await call('POST', '/api/activities', { token: S.admin, body: { project: id, building: 'Hospital 1A', floor, activity, measure: 'percent', progress: 0, ...extra } })).data;
  assert.equal(String((await add('1st Floor', 'Brickwork')).responsibleEngineer), String(S.bina._id));
  assert.equal(String((await add('3rd Floor', 'Brickwork')).responsibleEngineer), String(S.anil._id));
  assert.equal(String((await add('2nd Floor', 'HVAC ducting')).responsibleEngineer), String(S.chetan._id));
  assert.equal(String((await add('Basement', 'Column concreting', { measure: 'quantity', quantity: 40, unit: 'cum' })).responsibleEngineer), String(S.anil._id));
  // add several floors at once: each floor gets its engineer
  const bulk = await call('POST', '/api/activities/bulk', { token: S.admin, body: { project: id, building: 'Hospital 1A', floors: ['Ground Floor', '1st Floor', '2nd Floor'], items: [{ activity: 'Internal plastering', measure: 'percent', progress: 0 }] } });
  assert.equal(bulk.status, 201, JSON.stringify(bulk.data));
  const plaster = await M.WorkItem.find({ activity: 'Internal plastering' }).lean();
  const by = Object.fromEntries(plaster.map((a) => [a.floor, String(a.responsibleEngineer)]));
  assert.deepEqual(by, { 'Ground Floor': String(S.anil._id), '1st Floor': String(S.bina._id), '2nd Floor': String(S.bina._id) });
  // prefill for the activity form
  const who = (await call('GET', `/api/projects/${id}/assignee?building=Hospital 1A&floor=2nd Floor&activity=Brickwork`, { token: S.admin })).data;
  assert.equal(who.engineer.name, 'Bina Finishing');
  // apply to activities made before the assignment
  await M.WorkItem.create({ project: id, building: 'Hospital 1A', floor: '2nd Floor', activity: 'Brickwork', measure: 'percent' });
  const ap = (await call('POST', `/api/projects/${id}/buildings/Hospital 1A/apply-assignments`, { token: S.admin, body: { mode: 'empty' } })).data;
  assert.equal(ap.changed, 1);
});

test('floor engineers give the daily site report for their floors; the building adds them up', async () => {
  const id = S.project._id;
  S.building = await M.Building.create({ project: id, name: 'Hospital 1A', projectBuilding: 'Hospital 1A', engineer: S.anil._id, startDate: day(-200), totals: { piles: 100, concreteM3: 3000, slabs: 7, slabAreaM2: 900 }, baseline: { asOf: day(-30), piles: 100, concreteM3: 500 } });
  const mine = (await call('GET', '/api/buildings', { token: S.binaT })).data;
  assert.equal(mine.length, 1);
  assert.deepEqual(mine[0].reportFloors, ['1st Floor', '2nd Floor']);
  const conv = await call('POST', '/api/conversations', { token: S.binaT, body: { project: String(id), scope: 'building' } });
  assert.equal(conv.status, 201, JSON.stringify(conv.data));
  // her work first (Brickwork / Plastering on her floors), then the site report for her work
  // a short thanks, then her work one by one (no list); the site report follows
  assert.match(conv.data.message, /^Thanks Bina for updating\. Let's start today's report one by one\.\n\n.*Brickwork on the Hospital 1A, 1st Floor/);
  const work = await M.Conversation.findById(conv.data.conversationId);
  assert.equal(work.scope, 'engineer');
  assert.equal(work.next.scope, 'building');
  const again = await call('POST', '/api/conversations', { token: S.binaT, body: { project: String(id), scope: 'building' } });
  assert.equal(again.status, 409, 'the report follows the running work update');
  assert.equal(String(again.data.conversationId), String(work._id));
  work.status = 'completed';
  await work.save();
  const nx = await require('../src/services/callService').startNext(work);
  assert.match(nx.message, /^Thanks\. Now today's site report for Hospital 1A, one by one\.\n\nManpower for your work: .*tile fixer/);
  assert.doesNotMatch(nx.message, /piles|concrete/i);
  const c = await M.Conversation.findById(nx.conv._id);
  assert.equal(c.floor, '1st Floor, 2nd Floor');
  assert.equal(String((await M.Conversation.findById(work._id)).nextConversation), String(c._id));
  c.status = 'completed';
  await c.save();
  // two reports for the same day: Anil (whole building) and Bina (her floors)
  await daily.saveFields({ reportDate: TODAY, engineer: S.anil._id, messages: [] }, { safety: { sts_raised: 6, sts_approved: 5, incidents: 0 }, labour: { mason: 10 } }, { building: S.building, engineer: S.anil });
  await daily.saveFields({ reportDate: TODAY, engineer: S.bina._id, messages: [] }, { safety: { sts_raised: 4, sts_approved: 2, incidents: 0 }, labour: { mason: 6, helper: 4 } }, { building: S.building, engineer: S.bina });
  const recs = await M.DailyRecord.find({ building: S.building._id, date: TODAY }).lean();
  assert.equal(recs.length, 2);
  assert.deepEqual(recs.find((r) => String(r.engineer) === String(S.bina._id)).floors, ['1st Floor', '2nd Floor']);
  const day0 = (await call('GET', `/api/buildings/${S.building._id}/records?date=${TODAY}`, { token: S.admin })).data;
  assert.equal(day0.length, 1, 'one combined record per day');
  assert.deepEqual([day0[0].safety.sts_raised, day0[0].safety.sts_approved, day0[0].labour.mason, day0[0].labour.helper], [10, 7, 16, 4]);
  // the AI round plans a daily report for Anil (whole building) and for Bina (her floors)
  const plan = await planRound({ project: id });
  const reps = plan.buildings.filter((b) => b.name === 'Hospital 1A').map((b) => [b.engineer?.name, b.floorsLabel, b.reportedToday]);
  assert.deepEqual(reps, [['Anil Civil', null, true], ['Bina Finishing', '1st Floor, 2nd Floor', true]]);
});

test('buildings entered once per floor can be combined into one', async () => {
  const p = await M.Project.create({ name: 'Old Way', status: 'active', buildings: [{ name: 'Hospital 2B - 1st Floor', floors: [] }, { name: 'Hospital 2B - 2nd Floor', floors: [] }] });
  const f1 = await M.Building.create({ project: p._id, name: 'Hospital 2B - 1st Floor', engineer: S.chetan._id, startDate: day(-100), totals: { concreteM3: 400, slabs: 1 } });
  const f2 = await M.Building.create({ project: p._id, name: 'Hospital 2B - 2nd Floor', engineer: S.dev._id, startDate: day(-90), totals: { concreteM3: 300, slabs: 1 } });
  await M.DailyRecord.create({ project: p._id, building: f1._id, engineer: S.chetan._id, date: day(-1), safety: { sts_raised: 3, sts_approved: 3 } });
  await M.DailyRecord.create({ project: p._id, building: f2._id, engineer: S.dev._id, date: day(-1), safety: { sts_raised: 5, sts_approved: 4 } });
  const sug = (await call('GET', '/api/buildings/tools/combine-suggestions', { token: S.admin })).data;
  const g = sug.find((x) => x.name === 'Hospital 2B');
  assert.deepEqual(g.buildings.map((b) => b.floor), ['1st Floor', '2nd Floor']);
  const r = await call('POST', '/api/buildings/combine', { token: S.admin, body: { ids: g.buildings.map((b) => b._id) } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.building.name, 'Hospital 2B');
  assert.equal(r.data.building.totals.concreteM3, 700);
  const active = await M.Building.find({ project: p._id, active: { $ne: false } }).lean();
  assert.equal(active.length, 1);
  const recs = await M.DailyRecord.find({ building: active[0]._id }).lean();
  assert.equal(recs.length, 2);
  const proj = await M.Project.findById(p._id).lean();
  assert.deepEqual(proj.buildings.map((b) => [b.name, b.floors]), [['Hospital 2B', ['1st Floor', '2nd Floor']]]);
  const other = active[0].engineer && String(active[0].engineer) === String(S.chetan._id) ? S.dev : S.chetan;
  assert.ok(proj.buildings[0].assignments.some((a) => String(a.engineer) === String(other._id) && a.dailyReport), 'the other floor engineer still gives the daily report for their floor');
  const both = (await call('GET', `/api/buildings/${active[0]._id}/records?date=${day(-1)}`, { token: S.admin })).data;
  assert.deepEqual([both.length, both[0].safety.sts_raised, both[0].safety.sts_approved], [1, 8, 7], 'both floors\' reports add up in the one building');
});

test('a building entered once per floor in the project becomes one building with those floors', async () => {
  const p = await M.Project.create({ name: 'Legacy', status: 'active', buildings: [{ name: 'Block C - Ground Floor', floors: [] }, { name: 'Block C - 1st Floor', floors: [], assignments: [{ engineer: S.dev._id }] }, { name: 'Block D', floors: ['Ground Floor'] }] });
  await M.WorkItem.create({ project: p._id, building: 'Block C - 1st Floor', floor: '', activity: 'Brickwork', measure: 'percent' });
  await M.OpenItem.create({ project: p._id, building: 'Block C - Ground Floor', floor: '', type: 'issue', description: 'Shuttering short', status: 'open' });
  const r = await call('POST', `/api/projects/${p._id}/buildings/${encodeURIComponent('Block C - 1st Floor')}/merge-floors`, { token: S.admin });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const proj = await M.Project.findById(p._id).lean();
  assert.deepEqual(proj.buildings.map((b) => [b.name, b.floors]), [['Block C', ['Ground Floor', '1st Floor']], ['Block D', ['Ground Floor']]]);
  assert.deepEqual(proj.buildings[0].assignments.map((a) => a.floors), [['1st Floor']], 'the engineer of the old 1st-floor entry keeps the 1st floor');
  const w = await M.WorkItem.findOne({ project: p._id }).lean();
  assert.deepEqual([w.building, w.floor], ['Block C', '1st Floor']);
  const o = await M.OpenItem.findOne({ project: p._id }).lean();
  assert.deepEqual([o.building, o.floor], ['Block C', 'Ground Floor']);
});

test('a round can start chosen daily site reports one by one', async () => {
  const { startRound } = require('../src/services/roundService');
  await M.DailyRecord.deleteMany({ building: S.building._id, engineer: S.bina._id });
  await M.Conversation.updateMany({ engineer: S.bina._id, status: 'active' }, { $set: { status: 'completed' } });
  const none = await startRound({ project: S.project._id, channel: 'chat', engineers: [], reports: [] });
  assert.equal(none.started.length, 0, 'nothing chosen → nothing started');
  const r = await startRound({ project: S.project._id, channel: 'chat', engineers: [], reports: [`${S.building._id}|${S.bina._id}`] });
  assert.deepEqual(r.started.map((x) => [x.engineer, ...x.activities]), [['Bina Finishing', 'Progress of their work first', 'then daily report: Hospital 1A (1st Floor, 2nd Floor)']], 'Bina has activities to update: her work first');
  await M.Conversation.updateMany({ engineer: S.bina._id, status: 'active' }, { $set: { status: 'completed' } });
  // with both chosen, one conversation: activities, then the report
  const both = await startRound({ project: S.project._id, channel: 'chat', engineers: [String(S.bina._id)], reports: [`${S.building._id}|${S.bina._id}`] });
  assert.equal(both.started.length, 1, 'one conversation, not two');
  assert.match(both.started[0].activities.at(-1), /^then daily report: Hospital 1A \(1st Floor, 2nd Floor\)$/);
  const conv = await M.Conversation.findById(both.started[0].conversationId).lean();
  assert.deepEqual([conv.scope, conv.next.scope, String(conv.next.buildingId)], ['engineer', 'building', String(S.building._id)]);
  assert.match(conv.messages[0].text, /^Good \w+ Bina ji\. This is Site for City Hospital\. Let's do today's report one by one\./);
  assert.equal(await M.Conversation.countDocuments({ engineer: S.bina._id, status: 'active' }), 1);
});

test('when the work conversation is finished, the site report for that work starts by itself', async () => {
  const conv = await M.Conversation.findOne({ engineer: S.bina._id, status: 'active', scope: 'engineer' }).lean();
  let r = null;
  const said = [];
  for (let i = 0; i < 40; i++) {
    const q = said.length ? said.at(-1) : conv.messages.at(-1).text;
    const a = /correct\?|confirm|is that right|right\?/i.test(q) ? 'yes' : /%|progress|complete|how much/i.test(q) ? '60%' : /why|reason|delay|issue|hindrance|problem/i.test(q) ? 'no issue' : /tomorrow/i.test(q) ? '70%' : 'no';
    r = await call('POST', `/api/conversations/${conv._id}/reply`, { token: S.binaT, body: { text: a } });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    said.push(r.data.message);
    if (r.data.done) break;
  }
  assert.equal(r.data.done, true, said.join('\n'));
  assert.ok(r.data.next?.conversationId, 'the report started');
  assert.match(r.data.message, /Now today's site report for your work\.$/);
  const rep = (await call('GET', `/api/conversations/${r.data.next.conversationId}`, { token: S.binaT })).data;
  assert.equal(rep.scope, 'building');
  assert.match(rep.messages[0].text, /^Thanks\. Now today's site report for Hospital 1A, one by one\./);
  assert.match(rep.messages[0].text, /mason, tile fixer, painter, pop \/ false ceiling worker, carpenter, helper/);
  assert.equal(String((await M.Conversation.findById(conv._id)).nextConversation), String(rep._id));
});

test('one engineer for the whole building: all the work going on is asked first, floor by floor; the report skips piles / concrete / slab', async () => {
  await M.Conversation.updateMany({ status: 'active' }, { $set: { status: 'completed' } });
  const r = await call('POST', '/api/conversations', { token: S.admin, body: { project: String(S.project._id), engineer: String(S.anil._id), scope: 'building' } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const work = await M.Conversation.findById(r.data.conversationId).populate('activities', 'activity floor').lean();
  assert.equal(work.scope, 'engineer');
  // all the work going on, structure included: each activity is asked with its own measure
  assert.deepEqual(work.activities.map((a) => `${a.activity} · ${a.floor}`).sort(), ['Brickwork · 3rd Floor', 'Column concreting · Basement', 'Internal plastering · Ground Floor']);
  assert.match(work.messages[0].text, /^Good \w+ Anil ji\. This is Site for City Hospital\. Let's do today's report one by one\.\n\n.*Column concreting \(Hospital 1A, Basement\)/);
  await M.Conversation.updateOne({ _id: work._id }, { $set: { status: 'completed' } });
  const nx = await require('../src/services/callService').startNext(await M.Conversation.findById(work._id));
  // the structure work is entered as activities (column concreting): the report does not ask piles / concrete / slab
  assert.match(nx.message, /Manpower: how many workers of each trade are on site today — mason, carpenter, bar bender, helper and others\?/, 'the report asks for the building as before');
  assert.doesNotMatch(nx.message, /piles|Piling|Concrete|Slab/);
  assert.doesNotMatch(nx.message, /floor by floor/);
  const team = (await call('GET', `/api/projects/${S.project._id}/team`, { token: S.admin })).data;
  const anil = team.buildings[0].floorWork.find((x) => x.engineer.name === 'Anil Civil');
  assert.equal(anil.main, true);
  assert.deepEqual(anil.open.map((f) => [f.floor, f.activities]), [['Basement', ['Column concreting']], ['Ground Floor', ['Internal plastering']], ['3rd Floor', ['Brickwork']]]);
});

test('a floor whose work is complete is not asked about any more', async () => {
  await M.Conversation.updateMany({ status: 'active' }, { $set: { status: 'completed' } });
  // all of Bina's work on the 1st floor is complete
  await M.WorkItem.updateMany({ responsibleEngineer: S.bina._id, floor: '1st Floor' }, { $set: { status: 'completed', progress: 100 } });
  // a new day: nothing of hers updated yet today
  const hers = await M.WorkItem.find({ responsibleEngineer: S.bina._id }).select('_id').lean();
  await M.ProgressUpdate.deleteMany({ activity: { $in: hers.map((a) => a._id) } });
  const r = await call('POST', '/api/conversations', { token: S.binaT, body: { project: String(S.project._id), scope: 'building' } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const work = await M.Conversation.findById(r.data.conversationId).populate('activities', 'activity floor').lean();
  assert.ok(work.activities.length > 0);
  assert.ok(work.activities.every((a) => a.floor === '2nd Floor'), 'only the 2nd floor is asked');
  assert.match(work.messages[0].text, /2nd Floor/);
  assert.doesNotMatch(work.messages[0].text, /1st Floor/);
  await M.Conversation.updateOne({ _id: work._id }, { $set: { status: 'completed' } });
  const nx = await require('../src/services/callService').startNext(await M.Conversation.findById(work._id));
  assert.match(nx.message, /^Thanks\. Now today's site report for Hospital 1A, one by one\./);
  const plan = await planRound({ project: S.project._id });
  const bina = plan.groups.find((g) => g.engineer.name === 'Bina Finishing');
  assert.ok(!bina || bina.activities.every((a) => a.floor !== '1st Floor'), 'the round does not ask about the complete floor');
  const team = (await call('GET', `/api/projects/${S.project._id}/team`, { token: S.admin })).data;
  assert.deepEqual(team.buildings[0].floorWork.find((x) => x.engineer.name === 'Bina Finishing').complete, ['1st Floor']);
});
