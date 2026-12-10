/** Monthly plan: the admin's plan per month against the work the chats report (day + night shift, cumulative). */
require('./support/harness');
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-secret';
process.env.REPORT_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'site-mplan-'));
process.env.SCHEDULER_ENABLED = 'false';
process.env.APP_TIMEZONE = 'Asia/Kolkata';
delete process.env.ANTHROPIC_API_KEY;
delete process.env.PERPLEXITY_API_KEY;

const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const M = require('../src/models');
const F = require('../src/config/formulas');
const MP = require('../src/services/monthlyPlan');
const { createApp } = require('../src/app');

let base;
let server;
const S = {};
async function call(method, url, { token, body } = {}) {
  const res = await fetch(`${base}${url}`, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, data: await res.json().catch(() => null) };
}
const login = (email, password) => call('POST', '/api/auth/login', { body: { email, password } });
const user = async (name, email, extra = {}) => M.User.create({ name, email, role: 'engineer', passwordHash: await bcrypt.hash('Engineer@123', 4), approvedAt: new Date(), active: true, ...extra });
// a progress update in a chat: { act, by, at (UTC ISO), from, to (percent) }
const pctUpdate = (act, by, at, from, to, extra = {}) => M.ProgressUpdate.create({
  project: S.project._id, activity: act._id, engineer: by._id, source: 'ai_conversation', date: F.addDays(at.slice(0, 10), 0), reportedAt: new Date(at),
  activityName: act.activity, measure: 'percent', unit: '%', previousPercent: from, currentPercent: to, ...extra,
});
const item = (v, key) => v.items.find((i) => i.key === key);
const monthOf = (i, m) => i.months.find((x) => x.month === m);

test.before(async () => {
  mongoose._reset();
  await M.User.create({ name: 'Admin', email: 'a@x.com', role: 'admin', passwordHash: await bcrypt.hash('Admin@12345', 4), approvedAt: new Date() });
  S.day = await user('Day Engineer', 'day@x.com', { shift: 'day' });
  S.night = await user('Night Engineer', 'night@x.com', { shift: 'night' });
  S.free = await user('No Shift', 'free@x.com');
  S.project = await M.Project.create({ name: 'PMCH' });
  S.building = await M.Building.create({ project: S.project._id, name: 'Tower A', startDate: '2026-01-01', engineer: S.day._id, concreteSource: 'checklist', totals: { piles: 500 } });
  // brickwork in % on two floors (no quantity of their own): 6,000 m² shared = 3,000 m² a floor = 30 m² per 1 %
  S.f1 = await M.WorkItem.create({ project: S.project._id, building: 'Tower A', floor: '1st Floor', activity: 'Brickwork', measure: 'percent', progress: 15, status: 'in_progress' });
  S.f2 = await M.WorkItem.create({ project: S.project._id, building: 'Tower A', floor: '2nd Floor', activity: 'Brickwork', measure: 'percent', progress: 7, status: 'in_progress' });
  await pctUpdate(S.f1, S.day, '2026-11-20T12:00:00Z', 0, 10); // 20 Nov, day: 300 m²
  await pctUpdate(S.f1, S.night, '2026-11-30T23:30:00Z', 10, 12); // 1 Dec 05:00 IST: the night of 30 Nov → November, 60 m²
  await pctUpdate(S.f1, S.day, '2026-12-03T11:00:00Z', 12, 15); // 3 Dec, day: 90 m²
  await pctUpdate(S.f2, S.night, '2026-12-04T03:30:00Z', 0, 5); // 4 Dec 09:00 IST: the night of 3 Dec, 150 m²
  // no shift set, but the end-of-shift question was about the night of 7 Dec
  const conv = new mongoose.Types.ObjectId();
  await M.ProductivityCheck.create({ engineer: S.free._id, engineerName: 'No Shift', project: S.project._id, date: '2026-12-07', labourDate: '2026-12-07', shift: 'night', askAt: new Date('2026-12-08T03:30:00Z'), status: 'asked', conversations: [conv] });
  await pctUpdate(S.f2, S.free, '2026-12-08T04:00:00Z', 5, 7, { conversation: conv }); // 60 m², night of 7 Dec
  // daily site reports: piles and raft concrete from the day and the night engineer
  await M.DailyRecord.create({ building: S.building._id, project: S.project._id, engineer: S.day._id, engineerName: 'Day Engineer', date: '2026-12-01', piles_today: 10, concrete: [{ element: 'Raft', qty_m3: 120 }] });
  await M.DailyRecord.create({ building: S.building._id, project: S.project._id, engineer: S.night._id, engineerName: 'Night Engineer', date: '2026-12-01', piles_today: 6, concrete: [{ element: 'raft', qty_m3: 80 }] });
  await M.DailyRecord.create({ building: S.building._id, project: S.project._id, engineer: S.day._id, engineerName: 'Day Engineer', date: '2026-11-15', concrete: [{ element: 'Column', qty_m3: 30 }] });

  server = http.createServer(createApp({ serveClient: false }));
  await new Promise((ok) => server.listen(0, ok));
  base = `http://127.0.0.1:${server.address().port}`;
  S.admin = (await login('a@x.com', 'Admin@12345')).data.token;
  S.eng = (await login('day@x.com', 'Engineer@123')).data.token;
});
test.after(() => server && server.close());

test('work quantities are master data of the building (linked to an activity or a concrete element)', async () => {
  const names = await call('GET', `/api/buildings/${S.building._id}/activity-names`, { token: S.admin });
  assert.equal(names.status, 200);
  assert.deepEqual(names.data.activities.map((a) => [a.name, a.floors, a.measure]), [['Brickwork', 2, 'percent']]);
  assert.ok(names.data.elements.includes('raft'));
  const bad = await call('PATCH', `/api/buildings/${S.building._id}`, { token: S.admin, body: { scopeItems: [{ name: 'Brickwork', unit: 'm²', total: -1, activity: 'Brickwork' }] } });
  assert.equal(bad.status, 400);
  const twice = await call('PATCH', `/api/buildings/${S.building._id}`, { token: S.admin, body: { scopeItems: [{ name: 'Raft', unit: 'm³' }, { name: 'raft ', unit: 'm³' }] } });
  assert.equal(twice.status, 400);
  assert.match(twice.data.error, /twice/);
  const r = await call('PATCH', `/api/buildings/${S.building._id}`, { token: S.admin, body: { scopeItems: [
    { name: 'Raft concrete', unit: 'm³', total: 1200, element: 'raft' },
    { name: 'Brickwork', unit: 'm²', total: 6000, activity: 'Brickwork' },
    { name: 'Piles', unit: 'nos' }, // the built-in name is fine: it gets its own key
  ] } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(r.data.scopeItems.map((s) => s.key), ['raft_concrete', 'brickwork', 'piles_2']);
  // keys are kept when an item is renamed
  const again = await call('PATCH', `/api/buildings/${S.building._id}`, { token: S.admin, body: { scopeItems: [{ key: 'raft_concrete', name: 'Raft (concrete)', unit: 'm³', total: 1200, element: 'raft' }, { key: 'brickwork', name: 'Brickwork', unit: 'm²', total: 6000, activity: 'Brickwork' }] } });
  assert.deepEqual(again.data.scopeItems.map((s) => [s.key, s.name]), [['raft_concrete', 'Raft (concrete)'], ['brickwork', 'Brickwork']]);
});

test('the admin enters the month plan; only the admin, only known work, numbers ≥ 0', async () => {
  const url = `/api/monthly-plan/${S.building._id}/2026-12`;
  assert.equal((await call('PUT', url, { token: S.eng, body: { values: { piles: 100 } } })).status, 403);
  assert.equal((await call('PUT', url, { token: S.admin, body: { values: { piles: -5 } } })).status, 400);
  assert.equal((await call('PUT', url, { token: S.admin, body: { values: { plaster: 5 } } })).status, 400);
  assert.equal((await call('PUT', `/api/monthly-plan/${S.building._id}/Dec`, { token: S.admin, body: { values: { piles: 5 } } })).status, 400);
  const r = await call('PUT', url, { token: S.admin, body: { values: { piles: 100, brickwork: 1000, raft_concrete: 400, concrete: '' }, note: 'Raft pour in two parts' } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.plan.piles, 100);
  assert.deepEqual(r.data.plan.items, [{ key: 'brickwork', qty: 1000 }, { key: 'raft_concrete', qty: 400 }]);
  assert.equal((await call('PUT', `/api/monthly-plan/${S.building._id}/2026-11`, { token: S.admin, body: { values: { brickwork: 500 } } })).status, 200);
  // the Buildings page saves the targets as it got them: the items and who entered them are kept
  const b = (await call('GET', `/api/buildings/${S.building._id}`, { token: S.admin })).data;
  const saved = await call('PATCH', `/api/buildings/${S.building._id}`, { token: S.admin, body: { monthlyTargets: b.monthlyTargets.map((t) => (t.month === '2026-12' ? { ...t, invoiceInr: 5e6 } : t)) } });
  assert.equal(saved.status, 200);
  const dec = saved.data.monthlyTargets.find((t) => t.month === '2026-12');
  assert.deepEqual([dec.piles, dec.invoiceInr, dec.items.length, dec.note, Boolean(dec.setBy)], [100, 5e6, 2, 'Raft pour in two parts', true]);
});

test('day and night shifts are added up (a night counts on the day it began), month by month and till date', async () => {
  const r = await call('GET', `/api/monthly-plan?building=${S.building._id}&to=2026-12-09`, { token: S.admin });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const v = r.data;
  assert.equal(v.month, '2026-12');
  assert.equal(v.plan.entered, true);
  assert.equal(v.plan.setBy, 'Admin');
  assert.deepEqual(v.items.map((i) => i.key), ['piles', 'concrete', 'raft_concrete', 'brickwork'], 'slab has nothing: not shown');

  const bw = item(v, 'brickwork');
  assert.equal(bw.total, 6000);
  // November: 300 (day) + 60 (night of 30 Nov, told on 1 Dec morning)
  assert.deepEqual(monthOf(bw, '2026-11'), { month: '2026-11', plan: 500, achieved: 360, day: 300, night: 60, other: 0, pct: 72, future: false, cumPlan: 500, cumAchieved: 360 });
  // December: 90 (day 3 Dec) + 150 (night of 3 Dec) + 60 (night of 7 Dec, asked at the end of the shift)
  assert.deepEqual([bw.month.plan, bw.month.achieved, bw.month.day, bw.month.night], [1000, 300, 90, 210]);
  const d3 = bw.month.days.find((d) => d.date === '2026-12-03');
  assert.deepEqual([d3.day, d3.night, d3.cum], [90, 150, 240]);
  assert.equal(bw.month.days.find((d) => d.date === '2026-12-07').night, 60);
  assert.equal(bw.month.days.find((d) => d.date === '2026-12-10').cum, null, 'after the as-of date');
  const cal = F.calendar({});
  const toDate = (1000 * F.workingDays('2026-12-01', '2026-12-09', cal)) / F.workingDays('2026-12-01', '2026-12-31', cal);
  assert.equal(bw.month.planToDate, F.round(toDate, 2));
  assert.equal(bw.month.pct, 30);
  assert.equal(bw.month.perDayNeeded, F.round(700 / F.workingDays('2026-12-10', '2026-12-31', cal), 2));
  // till date: all the work added up, against the plans so far
  assert.deepEqual([bw.tillDate.achieved, bw.tillDate.pct, bw.tillDate.balance, bw.tillDate.planned], [660, 11, 5340, F.round(500 + toDate, 2)]);

  const piles = item(v, 'piles');
  assert.deepEqual([piles.total, piles.month.plan, piles.month.achieved, piles.month.day, piles.month.night], [500, 100, 16, 10, 6]);
  const raft = item(v, 'raft_concrete');
  assert.deepEqual([raft.month.plan, raft.month.achieved, raft.month.day, raft.month.night, raft.tillDate.achieved], [400, 200, 120, 80, 200]);
  const concrete = item(v, 'concrete');
  assert.deepEqual([concrete.month.plan, concrete.tillDate.achieved, monthOf(concrete, '2026-11').achieved], [null, 230, 30]);
});

test('every month until the handover; any month can be shown day by day', async () => {
  const r = await call('GET', `/api/monthly-plan?building=${S.building._id}&to=2026-12-09&month=2026-11`, { token: S.admin });
  assert.equal(r.status, 200);
  const v = r.data;
  assert.deepEqual([v.month, v.currentMonth, v.monthOptions], ['2026-11', '2026-12', ['2026-11', '2026-12']]);
  assert.equal(v.handover, '2027-12-31', 'the default 24-month program from 1 Jan 2026');
  const bw = item(v, 'brickwork');
  // November shown whole: its plan, the work of every day, nothing left to do in it
  assert.deepEqual([bw.month.month, bw.month.whole, bw.month.plan, bw.month.planToDate, bw.month.achieved, bw.month.day, bw.month.night, bw.month.wdLeft, bw.month.perDayNeeded], ['2026-11', true, 500, 500, 360, 300, 60, 0, null]);
  assert.deepEqual(bw.month.days.filter((d) => d.day || d.night).map((d) => [d.date, d.day, d.night, d.cum]), [['2026-11-20', 300, 0, 300], ['2026-11-30', 0, 60, 360]]);
  assert.equal(bw.month.days.at(-1).plan, 500);
  // the till-date figures stay as of today
  assert.equal(bw.tillDate.achieved, 660);
  // the months run until the handover: the ones to come have no work yet, their plan when it is entered
  assert.deepEqual([bw.months[0].month, bw.months.at(-1).month, bw.months.length], ['2026-11', '2027-12', 14]);
  const jan = monthOf(bw, '2027-01');
  assert.deepEqual([jan.plan, jan.achieved, jan.future, jan.cumPlan, jan.cumAchieved], [null, null, true, 1500, null]);
  // a month after today cannot be shown day by day (this month is shown)
  assert.equal((await call('GET', `/api/monthly-plan?building=${S.building._id}&to=2026-12-09&month=2027-02`, { token: S.admin })).data.month, '2026-12');
});

test('a new work can be added from the plan form, then planned', async () => {
  const url = `/api/monthly-plan/${S.building._id}/items`;
  assert.equal((await call('POST', url, { token: S.eng, body: { name: 'Plaster', unit: 'm²' } })).status, 403);
  assert.equal((await call('POST', url, { token: S.admin, body: { unit: 'm²' } })).status, 400);
  assert.match((await call('POST', url, { token: S.admin, body: { name: 'brickwork', unit: 'm²' } })).data.error, /already in the plan/);
  assert.match((await call('POST', url, { token: S.admin, body: { name: 'Piles', unit: 'nos' } })).data.error, /already in the plan/);
  const r = await call('POST', url, { token: S.admin, body: { name: 'Raft area', unit: 'm²', total: 3000, activity: 'Brickwork' } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.deepEqual([r.data.key, r.data.total, r.data.activity], ['raft_area', 3000, 'Brickwork']);
  const keys = (await M.Building.findById(S.building._id).lean()).scopeItems.map((x) => x.key);
  assert.deepEqual(keys, ['raft_concrete', 'brickwork', 'raft_area'], 'kept with the others');
  assert.equal((await call('PUT', `/api/monthly-plan/${S.building._id}/2026-12`, { token: S.admin, body: { values: { raft_area: 250 } } })).status, 200);
  const v = (await call('GET', `/api/monthly-plan?building=${S.building._id}&to=2026-12-09`, { token: S.admin })).data;
  assert.equal(item(v, 'raft_area').month.plan, 250);
  assert.equal(item(v, 'brickwork').month.plan, 1000, 'the other plans are kept');
});

test('an engineer cannot open the monthly plan; buildings without this month\'s plan are listed', async () => {
  assert.equal((await call('GET', `/api/monthly-plan?building=${S.building._id}`, { token: S.eng })).status, 403);
  const other = await M.Building.create({ project: S.project._id, name: 'Tower B', startDate: '2026-01-01' });
  const missing = await MP.missingPlans('2026-12');
  assert.deepEqual(missing.map((b) => String(b.id)), [String(other._id)]);
  assert.deepEqual((await MP.missingPlans('2027-01')).map((b) => b.name).sort(), ['Tower A', 'Tower B']);
});
