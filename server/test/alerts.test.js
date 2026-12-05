/**
 * Message alerts: every message reaches the other side in real time with who sent it and where it came from.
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
process.env.REPORT_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'site-alerts-'));
process.env.SCHEDULER_ENABLED = 'false';
delete process.env.ANTHROPIC_API_KEY;
delete process.env.WHATSAPP_TOKEN;

const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const M = require('../src/models');
const realtime = require('../src/realtime');
const { createApp } = require('../src/app');

const sent = [];
realtime.toAdmins = (event, payload) => sent.push({ to: 'admins', event, payload });
realtime.toUser = (user, event, payload) => sent.push({ to: String(user), event, payload });

let base;
let server;
const S = {};
async function call(method, url, { token, body } = {}) {
  const res = await fetch(`${base}${url}`, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, data: await res.json().catch(() => null) };
}

test.before(async () => {
  mongoose._reset();
  S.admin = await M.User.create({ name: 'Anil Mehta', email: 'a@x.com', role: 'admin', passwordHash: await bcrypt.hash('Admin@12345', 4), approvedAt: new Date() });
  S.eng = await M.User.create({ name: 'Ravi Kumar', email: 'r@x.com', role: 'engineer', passwordHash: await bcrypt.hash('Engineer@123', 4), approvedAt: new Date() });
  S.project = await M.Project.create({ name: 'Green Heights', status: 'active', buildings: [{ name: 'Tower 1', floors: ['3rd Floor'] }] });
  S.eng.projects = [S.project._id];
  await S.eng.save();
  S.wi = await M.WorkItem.create({ project: S.project._id, building: 'Tower 1', floor: '3rd Floor', activity: 'Brickwork', measure: 'percent', progress: 20, status: 'in_progress', responsibleEngineer: S.eng._id });
  server = http.createServer(createApp({ serveClient: false }));
  await new Promise((ok) => server.listen(0, ok));
  base = `http://127.0.0.1:${server.address().port}`;
  S.at = (await call('POST', '/api/auth/login', { body: { email: 'a@x.com', password: 'Admin@12345' } })).data.token;
  S.et = (await call('POST', '/api/auth/login', { body: { email: 'r@x.com', password: 'Engineer@123' } })).data.token;
});
test.after(() => server.close());

test('an engineer answering in a site conversation alerts the admins: who, what, and where from', async () => {
  const r = await call('POST', '/api/conversations', { token: S.et, body: { project: String(S.project._id), scope: 'engineer', activities: [String(S.wi._id)] } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  sent.length = 0;
  await call('POST', `/api/conversations/${r.data.conversationId}/reply`, { token: S.et, body: { text: 'Brickwork 34% ho gaya' } });
  await new Promise((ok) => setTimeout(ok, 30));
  const a = sent.find((x) => x.event === 'conv:message');
  assert.ok(a, JSON.stringify(sent.map((x) => x.event)));
  assert.equal(a.to, 'admins');
  assert.deepEqual([a.payload.from.name, a.payload.from.role, a.payload.via, a.payload.project, a.payload.text], ['Ravi Kumar', 'engineer', 'app', 'Green Heights', 'Brickwork 34% ho gaya']);
  assert.equal(String(a.payload.conversationId), String(r.data.conversationId));
});

test('Messages: engineer → admins and admin → engineer, each with the sender, role and channel', async () => {
  sent.length = 0;
  await call('POST', `/api/chats/${S.eng._id}/messages`, { token: S.et, body: { text: 'Sir cement nahi aaya' } });
  const toAdmins = sent.find((x) => x.event === 'chat:message' && x.to === 'admins');
  assert.deepEqual([toAdmins.payload.sender.name, toAdmins.payload.sender.role, toAdmins.payload.via], ['Ravi Kumar', 'engineer', 'app']);
  sent.length = 0;
  await call('POST', `/api/chats/${S.eng._id}/messages`, { token: S.at, body: { text: 'Kal tak aa jayega' } });
  const toEng = sent.find((x) => x.event === 'chat:message' && x.to === String(S.eng._id));
  assert.deepEqual([toEng.payload.sender.name, toEng.payload.sender.role], ['Anil Mehta', 'admin']);
});

test('the building dashboard is for the admin only', async () => {
  assert.equal((await call('GET', '/api/dashboards/building', { token: S.et })).status, 403);
  assert.equal((await call('GET', '/api/dashboards/building', { token: S.at })).status, 200);
});
