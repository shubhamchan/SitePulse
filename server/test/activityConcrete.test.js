/**
 * Construction dashboards from activity updates: concrete activities (m³) on different floors of one building
 * add up to one building total; safety issues from activity conversations reach the Safety dashboard.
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
process.env.REPORT_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'site-ac-'));
process.env.SCHEDULER_ENABLED = 'false';
delete process.env.ANTHROPIC_API_KEY;
delete process.env.PERPLEXITY_API_KEY;

const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const M = require('../src/models');
const { createApp } = require('../src/app');
const P = require('../src/services/planning');
const F = require('../src/config/formulas');

// dates relative to the day the tests run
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
  S.chi = await M.User.create({ name: 'Chi', email: 'chi@x.com', role: 'engineer', passwordHash: await bcrypt.hash('Engineer@123', 4), approvedAt: new Date() });
  S.project = await M.Project.create({ name: 'Shubham', buildings: [{ name: 'Hospital 1B', floors: ['1st Floor', '2nd Floor', '3rd Floor'] }] });
  server = http.createServer(createApp({ serveClient: false }));
  await new Promise((ok) => server.listen(0, ok));
  base = `http://127.0.0.1:${server.address().port}`;
  S.admin = (await call('POST', '/api/auth/login', { body: { email: 'a@x.com', password: 'Admin@12345' } })).data.token;
  const add = async (floor, activity, quantity, unit, done, extra = {}) => (await call('POST', '/api/activities', { token: S.admin, body: {
    project: String(S.project._id), building: 'Hospital 1B', floor, activity, measure: 'quantity', quantity, unit, completedQuantity: done, progressAsOf: day(-13),
    plannedStart: day(-63), plannedDate: day(28), responsibleEngineer: String(S.chi._id), ...extra } })).data;
  S.slab1 = await add('1st Floor', 'Slab casting', 220, 'cum', 220);
  S.col3 = await add('3rd Floor', 'Column concreting', 90, 'cum', 45);
  await add('2nd Floor', 'Excavation', 500, 'cum', 100); // m³ but not concrete
  await add('2nd Floor', 'Lift wall', 40, 'cum', 10, { countsAsConcrete: false }); // marked "not concrete"
  await call('POST', '/api/activities', { token: S.admin, body: { project: String(S.project._id), building: 'Hospital 1B', floor: '2nd Floor', activity: 'Beam & slab casting', measure: 'percent', progress: 40 } });
  await M.OpenItem.create({ project: S.project._id, building: 'Hospital 1B', floor: '3rd Floor', category: 'safety', description: 'No railing at slab edge', responsible: 'Safety officer', raisedOn: day(-13), createdAt: new Date(`${day(-13)}T10:00:00Z`), dueDate: new Date(`${day(-8)}T12:00:00Z`), status: 'open' });
});
test.after(() => server.close());

test('one concrete total for the building: all floors added, excavation and "not concrete" left out', async () => {
  const meta = (await call('GET', '/api/dashboards/meta', { token: S.admin })).data;
  const hb = meta.buildings.find((b) => b.name === 'Hospital 1B');
  assert.ok(hb && hb.auto, 'project building shown even without Buildings-page setup');
  assert.match(String(hb.id), /^[\w-]+$/, 'URL-safe id');
  assert.equal(hb.concreteFrom, 'activities');
  const pf = (await call('GET', '/api/dashboards/portfolio', { token: S.admin })).data;
  const row = pf.concreteByBuilding.find((b) => b.building === 'Hospital 1B');
  assert.equal(row.total, 310); // 220 + 90
  assert.equal(row.achieved, 265); // 220 + 45
  assert.equal(row.floors, 2);
  const src = pf.sources.find((x) => x.building === 'Hospital 1B');
  assert.deepEqual(src.concreteFloors, ['1st Floor', '3rd Floor']);
  assert.deepEqual(src.concreteByPercent, ['Beam & slab casting (2nd Floor)'], 'concrete tracked only in % is pointed out');
  const bp = (await call('GET', `/api/dashboards/building/${hb.id}`, { token: S.admin })).data;
  assert.equal(bp.metrics.concrete.summary.achieved, 265);
  assert.equal(bp.metrics.concrete.summary.total, 310);
  assert.deepEqual(bp.concreteByFloor.map((f) => [f.floor, f.total, f.achieved]), [['1st Floor', 220, 220], ['3rd Floor', 90, 45]]);
  assert.ok(bp.metrics.concrete.sCurve.length >= 2);
});

test('a building set up on the Buildings page picks up its activities on every floor', async () => {
  const created = await call('POST', '/api/buildings', { token: S.admin, body: { name: 'Hospital Block 1B', projectBuilding: 'Hospital 1B', project: String(S.project._id), startDate: day(-63) } });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const bp = (await call('GET', `/api/dashboards/building/${created.data._id}`, { token: S.admin })).data;
  assert.equal(bp.building.concreteFrom, 'activities');
  assert.equal(bp.metrics.concrete.summary.achieved, 265);
  assert.equal(bp.metrics.concrete.summary.total, 310);
  const meta = (await call('GET', '/api/dashboards/meta', { token: S.admin })).data;
  assert.ok(!meta.buildings.some((b) => b.name === 'Hospital 1B' && b.auto), 'no duplicate once linked');
  // switching the source to the daily report stops using the activities
  await call('PATCH', `/api/buildings/${created.data._id}`, { token: S.admin, body: { concreteSource: 'checklist' } });
  const bp2 = (await call('GET', `/api/dashboards/building/${created.data._id}`, { token: S.admin })).data;
  assert.equal(bp2.building.concreteFrom, 'checklist');
  await call('PATCH', `/api/buildings/${created.data._id}`, { token: S.admin, body: { concreteSource: 'auto' } });
});

