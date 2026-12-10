/** Routes: labour from the home page plans the productivity follow-up; action items carry their building and reporter. */
require('./support/harness');
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-secret';
process.env.REPORT_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'site-prodr-'));
process.env.SCHEDULER_ENABLED = 'false';
process.env.APP_TIMEZONE = 'Asia/Kolkata';
delete process.env.ANTHROPIC_API_KEY;
delete process.env.PERPLEXITY_API_KEY;

const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const M = require('../src/models');
const P = require('../src/services/planning');
const { createApp } = require('../src/app');

let base;
let server;
const S = {};
async function call(method, url, { token, body } = {}) {
  const res = await fetch(`${base}${url}`, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, data: await res.json().catch(() => null) };
}
const login = (email, password) => call('POST', '/api/auth/login', { body: { email, password } });

test.before(async () => {
  mongoose._reset();
  await M.User.create({ name: 'Admin', email: 'a@x.com', role: 'admin', passwordHash: await bcrypt.hash('Admin@12345', 4), approvedAt: new Date() });
  S.eng = await M.User.create({ name: 'Ravi Kumar', email: 'ravi@x.com', role: 'engineer', passwordHash: await bcrypt.hash('Engineer@123', 4), approvedAt: new Date(), active: true });
  S.other = await M.User.create({ name: 'Amit', email: 'amit@x.com', role: 'engineer', passwordHash: await bcrypt.hash('Engineer@123', 4), approvedAt: new Date(), active: true });
  S.project = await M.Project.create({ name: 'PMCH' });
  S.building = await M.Building.create({ project: S.project._id, name: 'Hospital-2', startDate: '2026-01-01', engineer: S.eng._id });
  S.act = await M.WorkItem.create({ project: S.project._id, building: 'Hospital-2', floor: '1st Floor', activity: 'Brickwork', measure: 'quantity', quantity: 1000, unit: 'm²', status: 'in_progress', responsibleEngineer: S.eng._id });
  await M.OpenItem.create({ project: S.project._id, workItem: S.act._id, engineer: S.eng._id, category: 'material', description: 'Sand required (50 cum)', responsible: 'Store' });
  await M.OpenItem.create({ project: S.project._id, building: 'Hospital-1B', floor: 'Ground Floor', category: 'safety', description: 'Edge protection missing' });
  server = http.createServer(createApp({ serveClient: false }));
  await new Promise((ok) => server.listen(0, ok));
  base = `http://127.0.0.1:${server.address().port}`;
  S.admin = (await login('a@x.com', 'Admin@12345')).data.token;
  S.token = (await login('ravi@x.com', 'Engineer@123')).data.token;
  S.otherToken = (await login('amit@x.com', 'Engineer@123')).data.token;
});
test.after(() => server && server.close());

test('action items show the building, floor and the engineer who reported them', async () => {
  const r = await call('GET', '/api/analytics/actions?status=open', { token: S.admin });
  assert.equal(r.status, 200);
  const sand = r.data.find((o) => o.description.startsWith('Sand'));
  assert.deepEqual(sand.place, { building: 'Hospital-2', floor: '1st Floor' }, 'from its activity');
  assert.equal(sand.engineer.name, 'Ravi Kumar');
  const edge = r.data.find((o) => o.description.startsWith('Edge'));
  assert.deepEqual(edge.place, { building: 'Hospital-1B', floor: 'Ground Floor' }, 'its own building');
  assert.equal(edge.engineer, undefined);

  const home = await call('GET', '/api/dashboard', { token: S.admin });
  assert.equal(home.data.openItems.find((o) => o.description.startsWith('Sand')).place.building, 'Hospital-2');
  assert.equal(home.data.openItems.find((o) => o.description.startsWith('Sand')).engineer.name, 'Ravi Kumar');
  const mine = await call('GET', '/api/me/home', { token: S.token });
  assert.equal(mine.data.openItems[0].place.floor, '1st Floor');
});

test('labour saved on the home page plans the productivity follow-up, shown to the engineer', async () => {
  const put = await call('PUT', `/api/labour/${S.building._id}`, { token: S.token, body: { labour: { mason: 8, helper: 12 } } });
  assert.equal(put.status, 200, JSON.stringify(put.data));
  assert.equal(put.data.followUp.status, 'waiting');
  assert.ok(['day', 'night'].includes(put.data.followUp.shift));
  assert.ok(new Date(put.data.followUp.askAt) > new Date(), 'asked later');
  const get = await call('GET', `/api/labour/${S.building._id}`, { token: S.token });
  assert.equal(get.data.followUp.status, 'waiting');
  const check = await M.ProductivityCheck.findOne({ engineer: S.eng._id, date: P.dayKey() }).lean();
  assert.equal(check.labourTotal, 20);

  // the admin sees the engineer's day; an engineer only their own days
  const all = await call('GET', '/api/productivity', { token: S.admin });
  assert.equal(all.status, 200);
  const row = all.data.rows.find((r) => r.engineer === 'Ravi Kumar');
  assert.equal(row.workers, 20);
  assert.equal(row.followUp.status, 'waiting');
  const other = await call('GET', `/api/productivity?engineer=${S.eng._id}`, { token: S.otherToken });
  assert.equal(other.data.rows.length, 0, "another engineer cannot see Ravi's days");
  assert.equal((await call('GET', '/api/productivity?from=2026-12-10&to=2026-12-01', { token: S.admin })).status, 400);
});

test('the follow-up times are checked when saved', async () => {
  const url = `/api/rounds/settings/${S.project._id}`;
  assert.equal((await call('PATCH', url, { token: S.admin, body: { productivityAsk: { eveningAt: '18:00', nightFrom: '17:00' } } })).status, 400, 'night before evening');
  assert.equal((await call('PATCH', url, { token: S.admin, body: { productivityAsk: { morningAt: '25:00' } } })).status, 400);
  const ok = await call('PATCH', url, { token: S.admin, body: { productivityAsk: { enabled: true, eveningAt: '17:30', nightFrom: '21:00', morningAt: '08:30', channel: 'chat' } } });
  assert.equal(ok.status, 200);
  assert.deepEqual({ ...ok.data.settings.productivityAsk }, { enabled: true, eveningAt: '17:30', nightFrom: '21:00', morningAt: '08:30', channel: 'chat' });
});

test('an engineer is added with a shift and the engineer of the other shift on the same work; kept on both sides', async () => {
  const add = await call('POST', '/api/engineers', { token: S.admin, body: { name: 'Night Naveen', email: 'naveen@x.com', shift: 'night', shiftPartners: [String(S.eng._id)] } });
  assert.equal(add.status, 201, JSON.stringify(add.data));
  const id = add.data.engineer._id;
  let ravi = await M.User.findById(S.eng._id).lean();
  assert.equal(ravi.shift, 'day', 'no shift yet: gets the other one');
  assert.deepEqual(ravi.shiftPartners.map(String), [id]);
  const list = await call('GET', '/api/engineers', { token: S.admin });
  const naveen = list.data.find((e) => e.name === 'Night Naveen');
  assert.equal(naveen.shift, 'night');
  assert.equal(naveen.shiftPartners[0].name, 'Ravi Kumar');

  // the same shift is refused
  const amit = await call('PATCH', `/api/engineers/${S.other._id}`, { token: S.admin, body: { shift: 'day', shiftPartners: [String(S.eng._id)] } });
  assert.equal(amit.status, 400);
  assert.match(amit.data.error, /Ravi Kumar is also on the day shift/);
  assert.equal((await call('PATCH', `/api/engineers/${id}`, { token: S.admin, body: { shift: 'evening' } })).status, 400);

  // taken off: removed on the other side too
  const off = await call('PATCH', `/api/engineers/${id}`, { token: S.admin, body: { shift: 'night', shiftPartners: [] } });
  assert.equal(off.status, 200);
  ravi = await M.User.findById(S.eng._id).lean();
  assert.deepEqual(ravi.shiftPartners.map(String), []);
});
