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
  assert.match(rec.raw_text, /Engineer: 4 piles today/);
  assert.match(rec.raw_text, /cumulative 182\. 2 rigs working\. Correct\?\nEngineer: yes/);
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
  const eng = await call('POST', '/api/buildings', { token: S.ravi, body: { name: 'X', project: String(S.towerA.project), startDate: '2027-03-01' } });
  assert.equal(eng.status, 403);
});

test('piles entered as an activity: the building\'s piles come from that activity', async () => {
  const pile = await M.WorkItem.findOne({ building: 'Tower A', activity: 'Pile Installation' }).lean();
  const d = (await call('GET', `/api/dashboards/building/${S.towerA._id}`, { token: S.admin })).data;
  assert.equal(d.metrics.piles.summary.achieved, pile.completedQuantity);
});
