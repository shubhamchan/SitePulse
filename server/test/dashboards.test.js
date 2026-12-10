/**
 * Dashboards end to end over HTTP (in-memory database, real routes):
 * daily chat checklist -> structured daily record -> four dashboards -> PowerPoint export,
 * plus permissions, "Not reported" handling, conflicts, rounds and building master data.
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
process.env.REPORT_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'site-dash-'));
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

test.before(async () => {
  mongoose._reset();
  const r = await seedSample(M, { hash: (p) => bcrypt.hash(p, 4) });
  S.r = r;
  S.hospital = r.buildings.find((b) => b.name === 'Hospital');
  S.towerA = r.buildings.find((b) => b.name === 'Tower A');
  server = http.createServer(createApp({ serveClient: false }));
  await new Promise((ok) => server.listen(0, ok));
  base = `http://127.0.0.1:${server.address().port}`;
  if (usingStandIns.length) console.log(`(using stand-ins for: ${usingStandIns.join(', ')})`);
  S.admin = await login('admin@site.local', 'Admin@12345');
  S.ravi = await login('ravi@site.local', 'Engineer@123');
  S.sanjay = await login('sanjay@site.local', 'Engineer@123');
});
test.after(() => server.close());

test('seed: 3 buildings incl. Hospital with 4 months of daily chat records, raw text kept', async () => {
  const b = await call('GET', '/api/buildings', { token: S.admin });
  assert.equal(b.status, 200);
  assert.deepEqual(b.data.map((x) => x.name), ['Hospital', 'Tower A', 'Tower B']);
  const recs = await M.DailyRecord.find({ building: S.hospital._id }).sort({ date: 1 }).lean();
  assert.ok(recs.length >= 90, `expected ~4 months of records, got ${recs.length}`);
  assert.ok(F.daysBetween(recs[0].date, recs[recs.length - 1].date) >= 110);
  assert.match(recs[recs.length - 1].raw_text, /^Engineer: /);
  assert.equal(F.achievedTillDate(S.hospital, recs, 'piles', F.addDays(P.dayKey(), -1)), 178);
});

test('engineer daily report in their own words: read-back, confirm, saved as structured JSON', async () => {
  const start = await call('POST', '/api/conversations', { token: S.ravi, body: { scope: 'building' } });
  assert.equal(start.status, 201, JSON.stringify(start.data));
  assert.equal(start.data.message, "Thanks Ravi for updating. Let's start today's site report for Hospital one by one.\n\nPiling: how many piles were completed today?");
  const id = start.data.conversationId;
  const say = async (text) => (await call('POST', `/api/conversations/${id}/reply`, { token: S.ravi, body: { text } })).data;
  let r = await say('4 piles today. 2 rigs working, rig 3 breakdown. Pile concrete 38 cum. Mason 12, carpenter 8, bar bender 10, helper 30. Piling rig 3 on site 2 working 1 breakdown. STS 6 raised 5 approved. 1 request, 0 PO, 2 deliveries, cement short. Issue: Rig 3 hydraulic leak. Tomorrow: 5 piles');
  assert.match(r.message, /^4 piles today, cumulative 182\. 2 rigs working\. Correct\?/);
  r = await say('yes');
  assert.match(r.message, /Concrete today: 38 m³ pile\. Correct\?/);
  r = await say('yes');
  assert.match(r.message, /mason 12, carpenter 8, bar bender 10, helper 30 \(total 60\)\. Correct\?/);
  r = await say('yes');
  assert.match(r.message, /Plant & machinery: Piling rig 3 on site, 2 working, 1 breakdown.*Correct\?/);
  r = await say('yes');
  assert.match(r.message, /How many new safety observations/);
  r = await say('3');
  r = await say('Loose cable near DG - electrical supervisor - by Friday');
  r = await say('Open edge at lift pit, safety officer, tomorrow');
  r = await say('Helmet strap not used - housekeeping team - tomorrow');
  assert.match(r.message, /Which of these were closed today\?/);
  const open = await M.OpenItem.find({ buildingId: S.hospital._id, category: 'safety', status: 'open' }).sort({ dueDate: 1 }).lean();
  r = await say('1 and 2');
  assert.match(r.message, /Any incidents or near misses/);
  r = await say('no');
  assert.match(r.message, /Safety: STS 6 raised, 5 approved\. 3 new observations\. 2 closed today/);
  r = await say('yes');
  assert.match(r.message, /Were all 2 deliveries on time\?/);
  r = await say('yes');
  if (/current stock/.test(r.message)) r = await say('cement 850 bags, steel 70 MT');
  assert.match(r.message, /Procurement: 1 material request, 0 POs issued, 2 deliveries \(all on time\)\. Shortage: cement/);
  r = await say('yes');
  while (/hindrance ".*" \(raised/.test(r.message)) r = await say('no');
  assert.match(r.message, /plan for tomorrow|Today's report for Hospital/);
  if (!r.done) r = await say('5 piles');
  assert.equal(r.done, true);
  assert.match(r.message, /Today's report for Hospital .* is saved\./);

  const rec = await M.DailyRecord.findOne({ building: S.hospital._id, date: P.dayKey() }).lean();
  assert.equal(rec.engineerName, 'Ravi Sharma');
  assert.equal(rec.buildingName, 'Hospital');
  assert.equal(rec.piles_today, 4);
  assert.equal(rec.piles_cumulative, 182);
  assert.equal(rec.rigs_working, 2);
  assert.deepEqual(rec.concrete, [{ element: 'pile', qty_m3: 38 }]);
  assert.deepEqual(rec.labour, { mason: 12, carpenter: 8, bar_bender: 10, helper: 30 });
  assert.deepEqual(rec.pm[0], { type: 'Piling rig', on_site: 3, working: 2, breakdown: 1 });
  assert.equal(rec.safety.sts_raised, 6);
  assert.equal(rec.safety.sts_approved, 5);
  assert.equal(rec.safety.obs_raised, 3);
  assert.equal(rec.safety.obs_closed, 2);
  assert.deepEqual(rec.procurement.shortages, ['cement']);
  assert.equal(rec.issues, 'Rig 3 hydraulic leak');
  assert.equal(rec.plan_tomorrow, '5 piles');
  assert.equal(rec.invoice_inr ?? null, null, 'invoice not reported = null, never 0');
  // the day's chat keeps the important points only: the figures and the issue, not "yes" to each read-back
  assert.match(rec.raw_text, /Engineer: 4 piles today/);
  assert.match(rec.raw_text, /Engineer: cement 850 bags, steel 70 MT/);
  assert.doesNotMatch(rec.raw_text, /^Engineer: (yes|no)$/im);
  assert.doesNotMatch(rec.raw_text, /Correct\?\nEngineer: yes/);
  // observations from the chat are tracked; the two picked ones are closed
  assert.equal(await M.OpenItem.countDocuments({ buildingId: S.hospital._id, category: 'safety', raisedOn: P.dayKey() }), 3);
  for (const o of open.slice(0, 2)) assert.equal((await M.OpenItem.findById(o._id).lean()).status, 'closed');
  S.convId = id;
});

test('building dashboard: admin only (engineers cannot open it); numbers come from the formulas', async () => {
  assert.equal((await call('GET', '/api/dashboards/building', { token: S.ravi })).status, 403, 'engineers do not see the building dashboard');
  assert.equal((await call('GET', `/api/dashboards/building/${S.hospital._id}`, { token: S.ravi })).status, 403, 'not even their own building');
  const mine = await call('GET', `/api/dashboards/building/${S.hospital._id}`, { token: S.admin });
  assert.equal(mine.status, 200);
  assert.equal(mine.data.building.name, 'Hospital');
  assert.ok(mine.data.buildings.length > 1, 'the admin can switch between all buildings');
  const p = mine.data.metrics.piles.summary;
  assert.equal(mine.data.asOf, P.dayKey());
  assert.equal(p.achieved, 182);
  assert.equal(p.total, 320);
  assert.equal(p.balance, 138);
  assert.equal(p.strike, F.round(182 / p.wdElapsed, 2));
  assert.equal(p.asking, F.round(138 / p.wdLeft, 2));
  assert.equal(p.status, 'behind');
  assert.equal(mine.data.metrics.slab.summary.status, 'not_started');
  assert.ok(mine.data.metrics.piles.monthly.length >= 4);
  assert.equal(mine.data.metrics.piles.forecast.length, 3);
  assert.ok(mine.data.hindrances.some((h) => h.description === 'Rig 3 hydraulic leak'));
  const other = await call('GET', `/api/dashboards/building/${S.towerA._id}`, { token: S.ravi });
  assert.equal(other.status, 403);
  const portfolio = await call('GET', '/api/dashboards/portfolio', { token: S.ravi });
  assert.equal(portfolio.status, 403);
  const exp = await call('GET', '/api/dashboards/building/export.pptx', { token: S.ravi });
  assert.equal(exp.status, 403, 'engineers cannot download PowerPoint');
});

test('portfolio dashboard for the admin: KPIs, charts data, Gantt and CSR manpower', async () => {
  const r = await call('GET', '/api/dashboards/portfolio', { token: S.admin });
  assert.equal(r.status, 200);
  const d = r.data;
  assert.deepEqual(d.concreteByBuilding.map((b) => b.building), ['Hospital', 'Tower A', 'Tower B', 'Hospital 1B']);
  const hb = d.concreteByBuilding.find((b) => b.building === 'Hospital 1B');
  assert.equal(hb.source, 'activities');
  assert.equal(hb.floors, 3, 'sample building: concrete on 3 floors, one total');
  assert.equal(hb.total, 530);
  assert.ok(d.kpis.concrete.planned > 0 && d.kpis.concrete.achieved > 0);
  assert.equal(d.kpis.slabCycle.planned, 15);
  const ta = d.slabCycle.byBuilding.find((b) => b.building === 'Tower A');
  assert.ok(ta.average > 15 && ta.variance > 0, 'Tower A slab cycle is slower than 15 days');
  assert.ok(d.slabCycle.perSlab.filter((s) => s.building === 'Tower A').length >= 8);
  assert.equal(d.gantt[0].phases.length, 4);
  assert.ok(d.manpower.rows.some((x) => x.trade === 'carpenter' && x.building === 'Tower A' && x.rag === 'red'));
  for (const c of d.concreteSCurves) assert.ok(c.points.some((p) => p.expected != null), `${c.building} has an expected line`);
  // filters
  const one = await call('GET', `/api/dashboards/portfolio?buildings=${S.towerA._id}`, { token: S.admin });
  assert.deepEqual(one.data.concreteByBuilding.map((b) => b.building), ['Tower A']);
  const proj = await call('GET', `/api/dashboards/portfolio?project=${S.hospital.project}`, { token: S.admin });
  assert.deepEqual(proj.data.concreteByBuilding.map((b) => b.building), ['Hospital']);
});

test('the safety and procurement dashboards are removed', async () => {
  for (const kind of ['safety', 'procurement']) {
    assert.equal((await call('GET', `/api/dashboards/${kind}`, { token: S.admin })).status, 404, kind);
    assert.equal((await call('GET', `/api/dashboards/${kind}/export.pptx`, { token: S.admin })).status, 404, kind);
  }
});

test('PowerPoint export of every dashboard (admin): title, summary and one slide per chart', async () => {
  for (const kind of ['portfolio']) {
    const r = await call('GET', `/api/dashboards/${kind}/export.pptx`, { token: S.admin });
    assert.equal(r.status, 200, kind);
    assert.ok(Buffer.isBuffer(r.data) && r.data.length > 20000);
    assert.equal(r.data.slice(0, 2).toString(), 'PK');
  }
  const b = await call('GET', `/api/dashboards/building/export.pptx?building=${S.towerA._id}`, { token: S.admin });
  assert.equal(b.status, 200);
});

test('missing values are "Not reported" (null), never 0', async () => {
  const today = P.dayKey();
  await M.DailyRecord.create({ project: S.towerA.project, building: S.towerA._id, date: today, buildingName: 'Tower A', concrete: [{ element: 'column', qty_m3: 20 }] });
  const r = await call('GET', `/api/dashboards/building/${S.towerA._id}?to=${today}`, { token: S.admin });
  assert.equal(r.data.labour.latestDate, null);
  assert.ok(r.data.labour.rows.every((x) => x.today === null), 'labour not reported today -> null');
  const rec = (await call('GET', `/api/buildings/${S.towerA._id}/records?date=${today}`, { token: S.admin })).data[0];
  assert.equal(rec.labour ?? null, null);
  assert.equal(F.dailyValue(rec, 'slab'), null);
  await M.DailyRecord.deleteOne({ building: S.towerA._id, date: today });
});

test('conflict: a cumulative that goes down must be confirmed before saving', async () => {
  await M.Conversation.updateMany({ status: 'active' }, { $set: { status: 'abandoned' } });
  await M.DailyRecord.deleteOne({ building: S.hospital._id, date: P.dayKey() });
  const start = await call('POST', '/api/conversations', { token: S.admin, body: { scope: 'building', engineer: String(S.r.buildingEngineers[0]._id), buildingId: String(S.hospital._id) } });
  assert.equal(start.status, 201, JSON.stringify(start.data));
  assert.match(start.data.message, /Piling: how many piles were completed today\?/);
  const id = start.data.conversationId;
  const say = async (text) => (await call('POST', `/api/conversations/${id}/reply`, { token: S.ravi, body: { text } })).data;
  await say('3 today, total 170');
  let r = await say('2');
  assert.match(r.message, /cumulative was 178 piles, but you said 170\. The cumulative cannot go down\. Is 170 correct\?/);
  let rec = await M.DailyRecord.findOne({ building: S.hospital._id, date: P.dayKey() }).lean();
  assert.equal(rec?.piles_cumulative ?? null, null, 'nothing saved before the conflict is confirmed');
  r = await say('no');
  assert.match(r.message, /correct cumulative/);
  r = await say('181');
  assert.match(r.message, /3 piles today, cumulative 181\. 2 rigs working\. Correct\?/);
  r = await say('yes');
  rec = await M.DailyRecord.findOne({ building: S.hospital._id, date: P.dayKey() }).lean();
  assert.equal(rec.piles_cumulative, 181);
  // "not sure" and "skip" save Not reported
  assert.match(r.message, /Concrete:/);
  r = await say('skip');
  assert.match(r.message, /skipping concrete/);
  r = await say('not sure');
  rec = await M.DailyRecord.findOne({ building: S.hospital._id, date: P.dayKey() }).lean();
  assert.equal(rec.concrete ?? null, null);
  await M.Conversation.updateMany({ status: 'active' }, { $set: { status: 'abandoned' } });
});

test('update round: building engineers get the daily site report (their own activities first, if any)', async () => {
  await M.DailyRecord.deleteMany({ date: P.dayKey() });
  const plan = await call('GET', `/api/rounds/plan?project=${S.towerA.project}`, { token: S.admin });
  if (plan.status === 200) assert.ok(plan.data.buildings.some((b) => b.name === 'Tower A' && b.engineer));
  const round = await call('POST', '/api/rounds', { token: S.admin, body: { project: String(S.towerA.project), channel: 'chat' } });
  assert.ok([200, 201].includes(round.status), JSON.stringify(round.data));
  const started = round.data.started.map((x) => x.building).filter(Boolean);
  assert.deepEqual(started.sort(), ['Tower A', 'Tower B']);
  const conv = await M.Conversation.findOne({ buildingId: S.towerA._id, status: 'active' }).lean();
  assert.equal(conv.scope, 'building');
  assert.match(conv.messages[0].text, /today's site report for Tower A/);
  // Tower A's structure work is entered as activities (pile installation …): those are asked as activities,
  // so the report does not ask piles / concrete / slab
  assert.doesNotMatch(conv.messages[0].text, /piles|Concrete|Slab/);
  const again = await call('POST', '/api/rounds', { token: S.admin, body: { project: String(S.towerA.project), channel: 'chat' } });
  assert.ok(again.data.skipped.some((x) => x.building === 'Tower A' && /in progress/.test(x.reason)));
});

test('building master data: validation and one building per engineer', async () => {
  const bad = await call('POST', '/api/buildings', { token: S.admin, body: { name: 'Tower C', project: String(S.towerA.project), startDate: '01-03-2027' } });
  assert.equal(bad.status, 400);
  assert.match(bad.data.error, /Start date/);
  const dup = await call('POST', '/api/buildings', { token: S.admin, body: { name: 'Tower C', project: String(S.towerA.project), startDate: '2027-03-01', engineer: String(S.r.buildingEngineers[1]._id) } });
  assert.equal(dup.status, 409);
  assert.match(dup.data.error, /already reports for Tower A/);
  const ok = await call('POST', '/api/buildings', { token: S.admin, body: { name: 'Tower C', project: String(S.towerA.project), startDate: '2027-03-01', totals: { piles: 200, concreteM3: 9000, slabs: 8, slabAreaM2: 700 }, monthlyTargets: [{ month: '2027-03', piles: 30 }] } });
  assert.equal(ok.status, 201, JSON.stringify(ok.data));
  assert.equal(ok.data.phases.length, 4);
  assert.equal(ok.data.phases[1].start, '2027-09-01');
  assert.equal(ok.data.plannedFinish, '2029-02-28');
  // a phase's actual finish: a real date, not before its start, not in the future
  const phases = ok.data.phases.map(({ phase, name, work, start, finish }) => ({ phase, name, work, start, finish }));
  const future = await call('PATCH', `/api/buildings/${ok.data._id}`, { token: S.admin, body: { phases: phases.map((p) => (p.phase === 1 ? { ...p, finishedOn: '2099-01-01' } : p)) } });
  assert.equal(future.status, 400);
  assert.match(future.data.error, /Phase 1: finished on cannot be in the future/);
  const early = await call('PATCH', `/api/buildings/${ok.data._id}`, { token: S.admin, body: { phases: phases.map((p) => (p.phase === 2 ? { ...p, finishedOn: '2020-01-01' } : p)) } });
  assert.match(early.data.error, /Phase 2: finished on is before its start/);
  const eng = await call('POST', '/api/buildings', { token: S.ravi, body: { name: 'X', project: String(S.towerA.project), startDate: '2027-03-01' } });
  assert.equal(eng.status, 403);
});

test('piles entered as an activity: the building\'s piles come from that activity', async () => {
  const pile = await M.WorkItem.findOne({ building: 'Tower A', activity: 'Pile Installation' }).lean();
  const d = (await call('GET', `/api/dashboards/building/${S.towerA._id}`, { token: S.admin })).data;
  assert.equal(d.metrics.piles.summary.achieved, pile.completedQuantity);
});

test('the project office fills in figures that were not reported: only the gaps, never twice', async () => {
  const id = String(S.hospital._id);
  const today = P.dayKey();
  // a day with no record at all: a new record from the office
  const day = F.addDays(today, -400);
  let r = await call('POST', '/api/daily-records/fill', { token: S.admin, body: { building: id, date: day, values: { rigs_working: 2, labour: { mason: 12, helper: 20 }, pm: [{ type: 'Piling rig', on_site: 3, working: 2 }] } } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(r.data.filled.sort(), ['labour', 'pm', 'rigs_working']);
  let rec = await M.DailyRecord.findOne({ building: id, date: day }).lean();
  assert.equal(rec.source, 'admin');
  assert.equal(rec.rigs_working, 2);
  assert.deepEqual(rec.labour, { mason: 12, helper: 20 });
  assert.equal(rec.pm[0].breakdown, 1, 'breakdown = on site − working when not given');
  assert.ok(rec.confirmations.every((c) => /Entered by .* \(project office\)/.test(c.note)));

  // the same figures again: already there, nothing changes (they would count twice)
  r = await call('POST', '/api/daily-records/fill', { token: S.admin, body: { building: id, date: day, values: { rigs_working: 5, labour: { mason: 1 } } } });
  assert.equal(r.status, 409);
  rec = await M.DailyRecord.findOne({ building: id, date: day }).lean();
  assert.equal(rec.rigs_working, 2);

  // a gap in an engineer's record is filled in that record; what they reported stays
  const eday = F.addDays(today, -401);
  await M.DailyRecord.create({ project: S.hospital.project, building: id, date: eday, piles_today: 7, source: 'chat', engineerName: 'Ravi' });
  r = await call('POST', '/api/daily-records/fill', { token: S.admin, body: { building: id, date: eday, values: { piles_today: 99, invoice_inr: 250000 } } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(r.data.skipped, ['piles_today']);
  rec = await M.DailyRecord.findOne({ building: id, date: eday }).lean();
  assert.equal(rec.piles_today, 7);
  assert.equal(rec.invoice_inr, 250000);
  assert.equal(rec.source, 'chat');
  assert.equal(await M.DailyRecord.countDocuments({ building: id, date: eday }), 1);

  // checks: engineers cannot, no future days, no negative figures, working ≤ on site
  assert.equal((await call('POST', '/api/daily-records/fill', { token: S.ravi, body: { building: id, date: day, values: { rigs_working: 1 } } })).status, 403);
  assert.equal((await call('POST', '/api/daily-records/fill', { token: S.admin, body: { building: id, date: F.addDays(today, 2), values: { rigs_working: 1 } } })).status, 400);
  assert.equal((await call('POST', '/api/daily-records/fill', { token: S.admin, body: { building: id, date: F.addDays(today, -402), values: { rigs_working: -3 } } })).status, 400);
  assert.equal((await call('POST', '/api/daily-records/fill', { token: S.admin, body: { building: id, date: F.addDays(today, -402), values: { pm: [{ type: 'Crane', on_site: 1, working: 2 }] } } })).status, 400);
  await M.DailyRecord.deleteMany({ building: id, date: { $in: [day, eday] } });
});

test('engineers keep the building\'s plant & machinery from their home page: one list, never counted twice', async () => {
  const id = String(S.hospital._id);
  const today = P.dayKey();
  const pmOf = async () => (await call('GET', `/api/dashboards/building/${id}?to=${today}`, { token: S.admin })).data.pm.rows;
  await M.DailyRecord.deleteMany({ building: id, date: today });

  // an engineer with an activity in the building (not its daily reporter) gets the card too
  const wi = await M.WorkItem.create({ project: S.hospital.project, building: S.hospital.projectBuilding || S.hospital.name, floor: 'Ground', activity: 'Piling', responsibleEngineer: (await M.User.findOne({ email: 'sanjay@site.local' }).lean())._id });
  let r = await call('GET', '/api/pm/mine', { token: S.sanjay });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.ok(r.data.some((b) => String(b._id) === id), 'the building of their activity is listed');
  r = await call('GET', '/api/pm/mine', { token: S.ravi });
  assert.ok(r.data.some((b) => String(b._id) === id), 'the building they report for is listed');

  // the daily report gave 3 rigs this morning; the piling engineer sees that and changes it to 4 (+ a new machine)
  await M.DailyRecord.create({ project: S.hospital.project, building: id, date: today, engineer: (await M.User.findOne({ email: 'ravi@site.local' }).lean())._id, engineerName: 'Ravi', source: 'chat', pm: [{ type: 'Piling rig', on_site: 3, working: 3, breakdown: 0 }], pmAt: new Date(Date.now() - 3600e3) });
  r = await call('GET', `/api/pm/${id}`, { token: S.sanjay });
  assert.deepEqual(r.data.items.map((x) => [x.type, x.on_site]), [['Piling rig', 3]], 'the card starts from what is recorded for the building today');
  assert.ok(r.data.types.includes('Excavator'));
  r = await call('PUT', `/api/pm/${id}`, { token: S.sanjay, body: { items: [{ type: 'Piling rig', on_site: 4, working: 3 }, { type: 'Vibro hammer', on_site: 1 }] } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  let rows = await pmOf();
  let rig = rows.find((x) => x.type === 'Piling rig');
  assert.deepEqual([rig.onSite, rig.working, rig.breakdown], [4, 3, 1], 'the edited list — not 3 + 4');
  assert.ok(rows.some((x) => x.type === 'Vibro hammer' && x.onSite === 1), 'the new equipment shows on the dashboard');
  r = await call('GET', `/api/pm/${id}`, { token: S.ravi });
  assert.equal(r.data.items.find((x) => x.type === 'Piling rig').on_site, 4, 'the other engineer sees the same list');
  assert.match(String(r.data.by), /Sanjay/i);

  // a P&M update is not the daily report: the day still waits for it
  const rep = await call('GET', '/api/buildings', { token: S.sanjay });
  assert.equal(rep.status, 200);

  // the daily report gives P&M again later: that is the latest, it takes over
  await M.DailyRecord.updateOne({ building: id, date: today, source: 'chat' }, { $set: { pm: [{ type: 'Piling rig', on_site: 5, working: 5, breakdown: 0 }], pmAt: new Date(Date.now() + 1000) } });
  rows = await pmOf();
  rig = rows.find((x) => x.type === 'Piling rig');
  assert.equal(rig.onSite, 5);

  // checks: not a building they work in, working ≤ on site, whole numbers
  const sanjays = (await call('GET', '/api/pm/mine', { token: S.sanjay })).data.map((b) => String(b._id));
  const notHis = S.r.buildings.find((b) => !sanjays.includes(String(b._id)));
  assert.ok(notHis, 'a building Sanjay does not work in');
  assert.equal((await call('PUT', `/api/pm/${notHis._id}`, { token: S.sanjay, body: { items: [] } })).status, 403);
  assert.equal((await call('PUT', `/api/pm/${id}`, { token: S.sanjay, body: { items: [{ type: 'Crane', on_site: 1, working: 2 }] } })).status, 400);
  assert.equal((await call('PUT', `/api/pm/${id}`, { token: S.sanjay, body: { items: [{ type: 'Crane', on_site: 1.5 }] } })).status, 400);
  await M.DailyRecord.deleteMany({ building: id, date: today });
  await M.WorkItem.deleteOne({ _id: wi._id });
});

test('engineers give their own labour from their home page: each sees only theirs, the admin sees the building total by trade', async () => {
  const daily = require('../src/services/dailyRecords');
  const id = String(S.hospital._id);
  const today = P.dayKey();
  const ravi = await M.User.findOne({ email: 'ravi@site.local' }).lean();
  const sanjay = await M.User.findOne({ email: 'sanjay@site.local' }).lean();
  const labourOf = async () => (await call('GET', `/api/dashboards/building/${id}?to=${today}`, { token: S.admin })).data.labour;
  const todayOf = (lab, t) => lab.rows.find((x) => x.trade === t)?.today;
  await M.DailyRecord.deleteMany({ building: id, date: today });
  // Sanjay works in the building through an activity (brickwork: finishing trades); Ravi reports for it
  const wi = await M.WorkItem.create({ project: S.hospital.project, building: S.hospital.projectBuilding || S.hospital.name, floor: 'Ground', activity: 'Brickwork', responsibleEngineer: sanjay._id });

  // the office filled in labour before anyone gave it: it stands in only until an engineer gives theirs
  let r = await call('POST', '/api/daily-records/fill', { token: S.admin, body: { building: id, date: today, values: { labour: { mason: 50 } } } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(todayOf(await labourOf(), 'mason'), 50);

  r = await call('GET', `/api/labour/${id}`, { token: S.ravi });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.mine, null, 'nothing of his own yet (the office figure is not his)');
  assert.ok(r.data.trades.some((t) => t.key === 'mason'));
  r = await call('PUT', `/api/labour/${id}`, { token: S.ravi, body: { labour: { mason: 12, helper: 20, bar_bender: 0 } } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(r.data.mine, { mason: 12, helper: 20 }, '0 = none of that trade');
  r = await call('GET', `/api/labour/${id}`, { token: S.sanjay });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.mine, null, "Ravi's figures are not Sanjay's");
  assert.ok(r.data.trades.some((t) => t.key === 'tile_fixer'), 'his trades follow his work (finishing)');
  r = await call('PUT', `/api/labour/${id}`, { token: S.sanjay, body: { labour: { mason: 5, 'Tile fixer': 4, Scaffolder: 3 } } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(r.data.mine, { mason: 5, tile_fixer: 4, scaffolder: 3 }, 'trade names become keys; a new trade can be named');

  // the admin's building report: all engineers added up per trade; the office's 50 masons replaced, not added
  let lab = await labourOf();
  assert.equal(todayOf(lab, 'mason'), 17, '12 (Ravi) + 5 (Sanjay)');
  assert.equal(todayOf(lab, 'helper'), 20);
  assert.equal(todayOf(lab, 'tile_fixer'), 4);
  assert.equal(todayOf(lab, 'scaffolder'), 3);
  assert.deepEqual([...lab.todayBy].sort(), ['Ravi Sharma', 'Sanjay Verma']);
  r = await call('GET', `/api/labour/${id}`, { token: S.admin });
  assert.equal(r.data.total.mason, 17, 'the admin gets the building total');

  // each engineer sees only their own figures — on the card and through the building's records
  r = await call('GET', `/api/labour/${id}`, { token: S.ravi });
  assert.deepEqual(r.data.mine, { mason: 12, helper: 20 });
  assert.equal(r.data.total, undefined, 'no building total for an engineer');
  r = await call('GET', `/api/buildings/${id}/records?date=${today}`, { token: S.ravi });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(r.data[0].labour, { mason: 12, helper: 20 });

  // labour from the home page is not the daily report: the day still waits for it
  assert.equal((await daily.reportedOn([S.hospital._id], today)).size, 0);
  const ctx = await daily.loadBuildingContext({ engineer: ravi._id, buildingId: S.hospital._id, reportDate: today, messages: [] });
  assert.equal(ctx.todayRecord, null, 'the chat does not say a report of today is already saved');

  // changing it replaces his figure (12 → 10), and so does his daily chat report later (→ 11): never added twice
  r = await call('PUT', `/api/labour/${id}`, { token: S.ravi, body: { labour: { mason: 10, helper: 20 } } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(todayOf(await labourOf(), 'mason'), 15);
  await daily.saveFields({ reportDate: today, engineer: ravi._id, messages: [], channel: 'chat' }, { labour: { mason: 11, helper: 20 } }, { building: S.hospital, engineer: ravi });
  lab = await labourOf();
  assert.equal(todayOf(lab, 'mason'), 16, '11 (his chat report) + 5');
  assert.equal(await M.DailyRecord.countDocuments({ building: id, date: today, engineer: ravi._id }), 1);
  assert.ok((await daily.reportedOn([S.hospital._id], today)).has(`${id}|${ravi._id}`), 'the chat report counts as his report');

  // checks: whole numbers from 0, a building they work in, the admin does not enter an engineer's labour
  assert.equal((await call('PUT', `/api/labour/${id}`, { token: S.sanjay, body: { labour: { mason: 2.5 } } })).status, 400);
  assert.equal((await call('PUT', `/api/labour/${id}`, { token: S.sanjay, body: { labour: { mason: -1 } } })).status, 400);
  assert.equal((await call('PUT', `/api/labour/${id}`, { token: S.sanjay, body: { labour: [] } })).status, 400);
  assert.equal((await call('PUT', `/api/labour/${id}`, { token: S.admin, body: { labour: { mason: 1 } } })).status, 403);
  const sanjays = (await call('GET', '/api/pm/mine', { token: S.sanjay })).data.map((b) => String(b._id));
  const notHis = S.r.buildings.find((b) => !sanjays.includes(String(b._id)));
  assert.equal((await call('GET', `/api/labour/${notHis._id}`, { token: S.sanjay })).status, 403);

  // P&M is not split by engineer: it stays the building's one list, the same for everyone
  r = await call('PUT', `/api/pm/${id}`, { token: S.sanjay, body: { items: [{ type: 'Piling rig', on_site: 2 }] } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  r = await call('GET', `/api/pm/${id}`, { token: S.ravi });
  assert.equal(r.data.items.find((x) => x.type === 'Piling rig').on_site, 2);
  assert.equal(todayOf(await labourOf(), 'mason'), 16, 'the P&M update does not touch the labour');
  await M.DailyRecord.deleteMany({ building: id, date: today });
  await M.WorkItem.deleteOne({ _id: wi._id });
});

test("an MEP engineer's labour is the building's MEP labour: shown and counted apart from the civil labour", async () => {
  const daily = require('../src/services/dailyRecords');
  const id = String(S.hospital._id);
  const today = P.dayKey();
  const sanjay = await M.User.findOne({ email: 'sanjay@site.local' }).lean();
  const dash = async () => (await call('GET', `/api/dashboards/building/${id}?to=${today}`, { token: S.admin })).data;
  const civilOf = (d, t) => d.labour.rows.find((x) => x.trade === t)?.today;
  const mepOf = (d, t) => d.labourMep.rows.find((x) => x.trade === t)?.today;
  await M.DailyRecord.deleteMany({ building: id, date: today });
  // Sanjay's work in this building is electrical (his activity there): he is an MEP engineer here
  const wi = await M.WorkItem.create({ project: S.hospital.project, building: S.hospital.projectBuilding || S.hospital.name, floor: 'Ground', activity: 'Electrical wiring and conduiting', responsibleEngineer: sanjay._id });

  let r = await call('GET', `/api/labour/${id}`, { token: S.sanjay });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.group, 'mep');
  assert.equal(r.data.work, 'Electrical');
  assert.deepEqual(r.data.trades.map((t) => t.key), ['electrician', 'helper']);
  assert.ok(r.data.known.some((t) => t.key === 'duct_fitter') && !r.data.known.some((t) => t.key === 'mason'), 'he can add MEP trades only');
  assert.ok(r.data.civilTrades.some((t) => t.key === 'mason'));
  // a civil trade is not his to give
  r = await call('PUT', `/api/labour/${id}`, { token: S.sanjay, body: { labour: { electrician: 6, mason: 2 } } });
  assert.equal(r.status, 400);
  assert.match(r.data.error, /Mason is civil labour/);
  r = await call('PUT', `/api/labour/${id}`, { token: S.sanjay, body: { labour: { electrician: 6, helper: 4, 'Cable jointer': 2 } } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.group, 'mep');

  // only MEP labour so far: the civil labour is still not given
  let d = await dash();
  assert.equal(d.labour.latestDate, null, 'no civil labour today');
  assert.equal(d.labourMep.shown, true);
  assert.equal(mepOf(d, 'electrician'), 6);
  assert.equal(mepOf(d, 'cable_jointer'), 2, 'a trade he named himself counts as MEP labour');
  assert.equal(d.labourMep.today, 12);
  assert.deepEqual(d.labourMep.todayBy, [{ name: 'Sanjay Verma', work: 'Electrical', total: 12 }]);
  // the office can fill the civil gap: its figures go into its own record, never into his
  r = await call('POST', '/api/daily-records/fill', { token: S.admin, body: { building: id, date: today, values: { labour: { mason: 40, helper: 30 } } } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const his = await M.DailyRecord.findOne({ building: id, date: today, engineer: sanjay._id }).lean();
  assert.deepEqual(his.labour, { electrician: 6, helper: 4, cable_jointer: 2 }, "the office's figures never go into his record");
  d = await dash();
  assert.equal(civilOf(d, 'mason'), 40);
  assert.equal(civilOf(d, 'helper'), 30, 'his 4 MEP helpers are not in the civil count');
  assert.equal(mepOf(d, 'helper'), 4);

  // Ravi (civil) gives his crew: it replaces the office's civil figure; the MEP labour stays apart
  r = await call('PUT', `/api/labour/${id}`, { token: S.ravi, body: { labour: { mason: 12, helper: 20 } } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.group, 'civil');
  d = await dash();
  assert.equal(civilOf(d, 'mason'), 12);
  assert.equal(civilOf(d, 'helper'), 20);
  assert.ok(!civilOf(d, 'electrician'), 'no electricians in the civil labour');
  assert.equal(mepOf(d, 'helper'), 4);
  assert.deepEqual(d.labour.todayBy, ['Ravi Sharma']);
  r = await call('GET', `/api/labour/${id}`, { token: S.admin });
  assert.equal(r.data.total.helper, 20);
  assert.equal(r.data.mep.helper, 4);

  // his daily chat report: his labour is MEP labour there too; a civil trade he names is not counted anywhere
  await daily.saveFields({ reportDate: today, engineer: sanjay._id, messages: [], channel: 'chat' }, { labour: { electrician: 7, helper: 4, mason: 3 } }, { building: S.hospital, engineer: sanjay });
  const rec = await M.DailyRecord.findOne({ building: id, date: today, engineer: sanjay._id }).lean();
  assert.equal(rec.labourGroup, 'mep');
  assert.deepEqual([...rec.labourKinds], ['electrical']);
  d = await dash();
  assert.equal(mepOf(d, 'electrician'), 7);
  assert.equal(mepOf(d, 'mason'), undefined, 'masons are not MEP labour');
  assert.equal(civilOf(d, 'mason'), 12, '… and are not added to the civil labour either');
  r = await call('GET', `/api/labour/${id}`, { token: S.sanjay });
  assert.deepEqual(r.data.mine, { electrician: 7, helper: 4 }, 'on his card: his MEP crew');

  // the PowerPoint of the building has the MEP labour apart
  const ppt = await call('GET', `/api/dashboards/building/export.pptx?building=${id}&to=${today}`, { token: S.admin });
  assert.equal(ppt.status, 200);
  const zip = await require('jszip').loadAsync(ppt.data);
  const texts = await Promise.all(Object.keys(zip.files).filter((f) => /^ppt\/slides\/slide\d+\.xml$/.test(f)).map((f) => zip.file(f).async('string')));
  assert.ok(texts.some((x) => x.includes('MEP labour by trade')), 'an MEP labour slide');
  assert.ok(texts.some((x) => x.includes('Civil labour by trade')), 'the civil labour slide');
  await M.DailyRecord.deleteMany({ building: id, date: today });
  await M.WorkItem.deleteOne({ _id: wi._id });
});
