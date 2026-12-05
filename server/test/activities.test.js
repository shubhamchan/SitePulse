/** Activities that are not measured in quantities: presets, adding several at once, and the % conversation. */
require('./support/harness');
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-secret';
process.env.REPORT_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'site-act-'));
process.env.SCHEDULER_ENABLED = 'false';
delete process.env.ANTHROPIC_API_KEY;
delete process.env.PERPLEXITY_API_KEY;

const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const M = require('../src/models');
const { createApp } = require('../src/app');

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
  S.project = await M.Project.create({ name: 'Shubham', buildings: [{ name: 'Hospital  2-B-1', floors: ['Floor 1', 'Floor 2', 'Floor 3'] }] });
  S.chi = await M.User.create({ name: 'Chi', email: 'chi@x.com', role: 'engineer', passwordHash: await bcrypt.hash('Engineer@123', 4), approvedAt: new Date(), projects: [S.project._id] });
  server = http.createServer(createApp({ serveClient: false }));
  await new Promise((ok) => server.listen(0, ok));
  base = `http://127.0.0.1:${server.address().port}`;
  S.admin = (await call('POST', '/api/auth/login', { body: { email: 'a@x.com', password: 'Admin@12345' } })).data.token;
});
test.after(() => server.close());

test('common activities: MEP and finishing default to % complete, piling to quantity', async () => {
  const r = await call('GET', '/api/activities/types', { token: S.admin });
  const all = r.data.flatMap((g) => g.items);
  for (const name of ['HVAC ducting', 'Plumbing', 'Electrical wiring', 'Slab reinforcement', 'Brickwork', 'Internal plastering']) assert.equal(all.find((x) => x.name === name)?.measure, 'percent', name);
  assert.equal(all.find((x) => x.name === 'Pile installation').measure, 'quantity');
});

test('add several activities across floors at once; duplicates and incomplete quantity rows are skipped, not fatal', async () => {
  const r = await call('POST', '/api/activities/bulk', { token: S.admin, body: {
    project: String(S.project._id), building: 'Hospital  2-B-1', floors: ['Floor 1', 'Floor 2'],
    items: [{ activity: 'HVAC ducting', measure: 'percent', progress: 20 }, { activity: 'Plumbing', measure: 'percent', progress: 0 }, { activity: 'Brickwork', measure: 'quantity', quantity: '', unit: '' }],
    plannedStart: '2026-11-01', plannedDate: '2027-01-31', responsibleEngineer: String(S.chi._id), progressAsOf: '2026-12-01',
  } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal(r.data.created.length, 4);
  assert.equal(r.data.skipped.length, 2);
  assert.match(r.data.skipped[0].reason, /Total quantity is required/);
  const hvac = await M.WorkItem.findOne({ activity: 'HVAC ducting', floor: 'Floor 2' }).lean();
  assert.equal(hvac.measure, 'percent');
  assert.equal(hvac.progress, 20);
  assert.equal(String(hvac.responsibleEngineer), String(S.chi._id));
  assert.equal(hvac.quantity ?? null, null, 'no quantity needed');
  const again = await call('POST', '/api/activities/bulk', { token: S.admin, body: { project: String(S.project._id), building: 'Hospital  2-B-1', floors: ['Floor 1'], items: [{ activity: 'HVAC ducting', measure: 'percent' }] } });
  assert.equal(again.status, 400);
  assert.match(again.data.skipped[0].reason, /already exists/);
});

test('% activity conversation on real-MongoDB-like storage: "34%", a repeated status, and "half done"', async () => {
  const wi = await M.WorkItem.create({ project: S.project._id, building: 'Hospital  2-B-1', floor: 'Floor 3', activity: 'Column', measure: 'percent', progress: 30, status: 'in_progress', responsibleEngineer: S.chi._id, progressUpdatedAt: new Date('2026-12-01T10:00:00Z') });
  const st = await call('POST', '/api/conversations', { token: S.admin, body: { project: String(S.project._id), engineer: String(S.chi._id), scope: 'engineer', activities: [String(wi._id)], channel: 'chat' } });
  assert.equal(st.status, 201, JSON.stringify(st.data));
  assert.match(st.data.message, /Column on the Hospital {2}2-B-1, Floor 3 was 30% completed\. What is the current status\?/);
  const say = async (text) => (await call('POST', `/api/conversations/${st.data.conversationId}/reply`, { token: S.admin, body: { text } })).data;
  let r = await say('34%');
  assert.doesNotMatch(r.message, /could not process/);
  assert.match(r.message, /remaining 66% of Column/);
  r = await say('current status is basically 34%');
  assert.match(r.message, /Noted, Column is at 34%\. Is anything holding up the remaining work\?/);
  r = await say('no issue');
  assert.doesNotMatch(r.message, /could not process/);
  const saved = await M.WorkItem.findById(wi._id).lean();
  assert.equal(saved.progress, 34);
  const conv = await M.Conversation.findById(st.data.conversationId).lean();
  assert.deepEqual(conv.saveErrors || [], []);
});

test('"half done" and "34 pratishat" are read as percentages', () => {
  const X = require('../src/services/extractor');
  assert.equal(X.extractPercent('HVAC ducting half done'), 50);
  assert.equal(X.extractPercent('34 pratishat ho gaya'), 34);
  assert.equal(X.extractPercent('more than half'), null);
});
