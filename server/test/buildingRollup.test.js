/**
 * One building = all its floors: the project page, the dashboards, the admin overview and the activity page
 * show a building with every floor counted together, never one graph per floor.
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
process.env.REPORT_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'site-rollup-'));
process.env.SCHEDULER_ENABLED = 'false';
delete process.env.ANTHROPIC_API_KEY;

const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const M = require('../src/models');
const { createApp } = require('../src/app');
const P = require('../src/services/planning');
const F = require('../src/config/formulas');
const R = require('../src/services/buildingRollup');
const { buildDashboardPpt } = require('../src/services/dashboardPpt');

const TODAY = P.dayKey();
const day = (n) => F.addDays(TODAY, n);
let base;
let server;
const S = {};
async function call(method, url, { token, body } = {}) {
  const res = await fetch(`${base}${url}`, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, data: await res.json().catch(() => null) };
}

test.before(async () => {
  mongoose._reset();
  await M.User.create({ name: 'Admin', email: 'a@x.com', role: 'admin', passwordHash: await bcrypt.hash('Admin@12345', 4), approvedAt: new Date() });
  S.eng = await M.User.create({ name: 'Chi', email: 'chi@x.com', role: 'engineer', passwordHash: await bcrypt.hash('Engineer@123', 4), approvedAt: new Date() });
  S.project = await M.Project.create({
    name: 'Shubham Hospital', status: 'active',
    // floors 1–3 entered as floors; the 4th floor entered as its own "building" with the floor in its name
    buildings: [{ name: 'Hospital 1B', floors: ['1st Floor', '2nd Floor', '3rd Floor'] }, { name: 'Hospital 1B - 4th Floor', floors: [] }, { name: 'Tower P', floors: ['1st Floor', '2nd Floor'] }],
  });
  const wi = (building, floor, activity, extra) => M.WorkItem.create({ project: S.project._id, building, floor, activity, responsibleEngineer: S.eng._id, plannedStart: new Date(`${day(-30)}T00:00:00Z`), plannedDate: new Date(`${day(30)}T00:00:00Z`), ...extra });
  // Column concreting 40 m³ on each of 4 floors: 40 + 20 + 0 + 10 done = 70 of 160 m³
  S.c1 = await wi('Hospital 1B', '1st Floor', 'Column concreting', { measure: 'quantity', quantity: 40, unit: 'cum', completedQuantity: 40, progress: 100, status: 'completed' });
  S.c2 = await wi('Hospital 1B', '2nd Floor', 'Column concreting', { measure: 'quantity', quantity: 40, unit: 'cum', completedQuantity: 20, progress: 50, status: 'in_progress' });
  S.c3 = await wi('Hospital 1B', '3rd Floor', 'Column concreting', { measure: 'quantity', quantity: 40, unit: 'cum', completedQuantity: 0, progress: 0, status: 'not_started' });
  S.c4 = await wi('Hospital 1B - 4th Floor', '', 'Column concreting', { measure: 'quantity', quantity: 40, unit: 'cum', completedQuantity: 10, progress: 25, status: 'in_progress' });
  // HVAC ducting in % on two floors: 30 % and 60 % → 45 %
  S.h1 = await wi('Hospital 1B', '1st Floor', 'HVAC ducting', { measure: 'percent', progress: 30, status: 'in_progress', lastDelayReason: 'duct material nahi aaya', progressUpdatedAt: new Date(`${day(-1)}T10:00:00Z`) });
  S.h2 = await wi('Hospital 1B', '2nd Floor', 'HVAC ducting', { measure: 'percent', progress: 60, status: 'in_progress' });
  // a building with % activities only
  await wi('Tower P', '1st Floor', 'Brickwork', { measure: 'percent', progress: 20, status: 'in_progress' });
  await wi('Tower P', '2nd Floor', 'Brickwork', { measure: 'percent', progress: 40, status: 'in_progress' });
  // daily concrete history on two floors
  const pu = (a, date, today, cum, reason) => M.ProgressUpdate.create({ project: S.project._id, activity: a._id, source: 'ai_conversation', date, measure: 'quantity', unit: 'cum', todayQuantity: today, cumulativeQuantity: cum, previousQuantity: cum - today, plannedTarget: 5, delayReason: reason });
  await pu(S.c2, day(-3), 10, 10);
  await pu(S.c2, day(-1), 10, 20, 'labour kam hai');
  await pu(S.c4, day(-1), 10, 10, 'rmc late aaya');
  server = http.createServer(createApp({ serveClient: false }));
  await new Promise((ok) => server.listen(0, ok));
  base = `http://127.0.0.1:${server.address().port}`;
  S.admin = (await call('POST', '/api/auth/login', { body: { email: 'a@x.com', password: 'Admin@12345' } })).data.token;
});
test.after(() => server.close());

test('a building written with its floor belongs to the building', () => {
  assert.deepEqual(R.splitBuilding('Hospital 1B - 4th Floor'), { base: 'Hospital 1B', floor: '4th Floor' });
  assert.deepEqual(R.splitBuilding('Tower A Floor 3'), { base: 'Tower A', floor: 'Floor 3' });
  assert.deepEqual(R.splitBuilding('Block C (GF)'), { base: 'Block C', floor: 'GF' });
  assert.deepEqual(R.splitBuilding('Hospital 1B Floor (1-9)'), { base: 'Hospital 1B', floor: 'Floor (1-9)' });
  assert.deepEqual(R.splitBuilding('Wing B Terrace'), { base: 'Wing B', floor: 'Terrace' });
  for (const name of ['Hospital 2-B-1', 'Tower 1', 'Block F1', 'Ground Floor', 'Tower A podium']) assert.equal(R.splitBuilding(name).base, name, name);
  assert.equal(R.sameBuilding('Hospital 1B', 'hospital  1b - 2nd floor'), true);
  assert.equal(R.floorOf({ building: 'Hospital 1B - 4th Floor', floor: '' }), '4th Floor');
});

test('rollup: quantities added up across floors, % averaged, building = average of all activities', async () => {
  const items = await M.WorkItem.find({ project: S.project._id }).lean();
  const r = R.rollup(items.filter((a) => R.sameBuilding(a.building, 'Hospital 1B')), { asOf: TODAY });
  const col = r.byType.find((t) => t.activity === 'Column concreting');
  assert.equal(col.floors, 4);
  assert.equal(col.total, 160);
  assert.equal(col.done, 70);
  assert.equal(col.actualPct, 43.8);
  assert.deepEqual(col.floorNames, ['1st Floor', '2nd Floor', '3rd Floor', '4th Floor']);
  const hvac = r.byType.find((t) => t.activity === 'HVAC ducting');
  assert.equal(hvac.actualPct, 45);
  assert.equal(hvac.floors, 2);
  assert.equal(hvac.lastReason.text, 'duct material nahi aaya');
  // (100 + 50 + 0 + 25 + 30 + 60) / 6 = 44.2
  assert.equal(r.overall.actualPct, 44.2);
  assert.equal(r.overall.floorCount, 4);
  assert.equal(r.overall.activities, 6);
  assert.ok(r.overall.plannedPct > 40 && r.overall.plannedPct < 60, String(r.overall.plannedPct));
});

test('project page: one tab per building with all its floors, and its combined graphs', async () => {
  const o = (await call('GET', `/api/projects/${S.project._id}/overview`, { token: S.admin })).data;
  assert.deepEqual(o.buildingGroups.map((g) => g.name), ['Hospital 1B', 'Tower P']);
  const h = o.buildingGroups[0];
  assert.deepEqual(h.sources, ['Hospital 1B', 'Hospital 1B - 4th Floor']);
  assert.deepEqual(h.locations.map((l) => l.label), ['1st Floor', '2nd Floor', '3rd Floor', '4th Floor']);
  assert.equal(h.rollup.overall.actualPct, 44.2);
  assert.ok(h.rollup.timeline.length >= 5);
  assert.equal(h.rollup.timeline.find((p) => p.date === TODAY).actualPct, 44.2);
  assert.equal(o.buildingGroups[1].rollup.overall.actualPct, 30);
});

test('dashboards: Hospital 1B is ONE building (all floors), with all its activities; % only buildings are shown too', async () => {
  const meta = (await call('GET', '/api/dashboards/meta', { token: S.admin })).data;
  const names = meta.buildings.map((b) => b.name);
  assert.deepEqual(names.filter((n) => /Hospital/.test(n)), ['Hospital 1B'], names.join(','));
  assert.ok(names.includes('Tower P'));
  const hb = meta.buildings.find((b) => b.name === 'Hospital 1B');
  const b = (await call('GET', `/api/dashboards/building/${hb.id}`, { token: S.admin })).data;
  assert.equal(b.metrics.concrete.summary.total, 160, 'concrete: the 4th floor (written in the building name) is part of the building');
  assert.equal(b.activities.overall.actualPct, 44.2);
  assert.equal(b.header.overallPct, 44.2, 'building % = all activities, all floors');
  assert.equal(b.header.overallBasis, 'activities');
  assert.ok(b.activities.byType.length === 2 && b.activities.timeline.length > 1);
  assert.ok(b.building.plannedFinish, 'planned finish from the activities');
  const tp = meta.buildings.find((x) => x.name === 'Tower P');
  const t = (await call('GET', `/api/dashboards/building/${tp.id}`, { token: S.admin })).data;
  assert.equal(t.activities.overall.actualPct, 30);
  assert.equal(t.header.overallPct, 30);
  const pf = (await call('GET', '/api/dashboards/portfolio', { token: S.admin })).data;
  assert.deepEqual(pf.activityProgress.map((x) => [x.building, x.actualPct, x.floorCount]), [['Hospital 1B', 44.2, 4], ['Tower P', 30, 2]]);
  const { buffer } = await buildDashboardPpt('building', b);
  assert.ok(buffer.length > 20000);
  assert.ok((await buildDashboardPpt('portfolio', pf)).buffer.length > 20000);
});

test('admin overview: one row per building and activity, floors counted together', async () => {
  const o = (await call('GET', '/api/analytics/overview', { token: S.admin })).data;
  const h = o.byBuilding.find((x) => x.building === 'Hospital 1B');
  const col = h.types.find((t) => t.activity === 'Column concreting');
  assert.equal(col.floors, 4);
  assert.equal(col.done, 70);
  assert.ok(['labour kam hai', 'rmc late aaya'].includes(col.lastReason.text), 'latest reason from any floor');
  assert.equal(col.lastReason.date, day(-1));
  assert.equal(col.updatedFloors, 0);
  assert.equal(h.overall.actualPct, 44.2);
  assert.equal(o.byBuilding.length, 2);
});

test('activity page: the same activity on all floors of the building, as one graph', async () => {
  const a = (await call('GET', `/api/activities/${S.c2._id}`, { token: S.admin })).data;
  assert.equal(a.combined.building, 'Hospital 1B');
  assert.equal(a.combined.floors, 4);
  assert.equal(a.combined.total, 160);
  assert.equal(a.combined.done, 70);
  const now = a.combined.curve.find((p) => p.date === TODAY) || a.combined.curve.filter((p) => p.actual != null).pop();
  assert.equal(now.actual, 70);
  assert.ok(now.planned > 0);
  const lastDay = a.combined.daily.find((d) => d.date === day(-1));
  assert.deepEqual([lastDay.quantity, lastDay.target], [20, 10], 'daily output: both floors added');
  const solo = (await call('GET', `/api/activities/${(await M.WorkItem.findOne({ activity: 'Brickwork', floor: '1st Floor' }))._id}`, { token: S.admin })).data;
  assert.equal(solo.combined.floors, 2);
});

test('constraints: a reason given on "Hospital 1B - 4th Floor" counts for Hospital 1B, 4th Floor', async () => {
  const d = (await call('GET', `/api/constraints?project=${S.project._id}`, { token: S.admin })).data;
  const rmc = d.types.find((t) => t.label === 'RMC delay');
  assert.deepEqual(rmc.buildings, ['Hospital 1B']);
  assert.deepEqual(rmc.floors, ['4th Floor']);
});
