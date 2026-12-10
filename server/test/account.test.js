/** Your own account: update your profile, and forgot password (the admin gives a one-time code). */
require('./support/harness');
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-secret';
process.env.REPORT_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'site-acc-'));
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
const login = (email, password) => call('POST', '/api/auth/login', { body: { email, password } });

test.before(async () => {
  mongoose._reset();
  await M.User.create({ name: 'Admin', email: 'a@x.com', role: 'admin', passwordHash: await bcrypt.hash('Admin@12345', 4), approvedAt: new Date() });
  S.eng = await M.User.create({ name: 'Ravi', email: 'ravi@x.com', phone: '+91 98000 00001', role: 'engineer', passwordHash: await bcrypt.hash('Engineer@123', 4), approvedAt: new Date() });
  server = http.createServer(createApp({ serveClient: false }));
  await new Promise((ok) => server.listen(0, ok));
  base = `http://127.0.0.1:${server.address().port}`;
  S.admin = (await login('a@x.com', 'Admin@12345')).data.token;
  S.token = (await login('ravi@x.com', 'Engineer@123')).data.token;
});
test.after(() => server.close());

test('an engineer updates their own name, phone and language (not the email)', async () => {
  const r = await call('PATCH', '/api/auth/me', { token: S.token, body: { name: 'Ravi Kumar', phone: '+91 98000 00002', language: 'hinglish', email: 'other@x.com', role: 'admin' } });
  assert.equal(r.status, 200);
  assert.deepEqual([r.data.name, r.data.phone, r.data.language, r.data.email, r.data.role], ['Ravi Kumar', '+91 98000 00002', 'hinglish', 'ravi@x.com', 'engineer']);
  assert.equal((await call('PATCH', '/api/auth/me', { token: S.token, body: { phone: 'call me' } })).status, 400);
  assert.equal((await call('PATCH', '/api/auth/me', { token: S.token, body: { language: 'french' } })).status, 400);
  assert.equal((await call('PATCH', '/api/auth/me', { body: { name: 'X Y' } })).status, 401, 'signed in only');
});

test('forgot password: the admin gives a one-time code, the engineer sets a new password with it', async () => {
  // asking says the same for an unknown email
  const unknown = await call('POST', '/api/auth/forgot', { body: { email: 'nobody@x.com' } });
  const asked = await call('POST', '/api/auth/forgot', { body: { email: 'ravi@x.com' } });
  assert.equal(asked.status, 200);
  assert.equal(unknown.data.message, asked.data.message);
  // the admin sees the request
  const list = (await call('GET', '/api/engineers', { token: S.admin })).data;
  assert.ok(list.find((e) => e.email === 'ravi@x.com').resetRequestedAt);
  assert.equal((await call('GET', '/api/engineers/pending-count', { token: S.admin })).data.resets, 1);
  // only an admin can give a code
  assert.equal((await call('POST', `/api/engineers/${S.eng._id}/reset-code`, { token: S.token })).status, 403);
  const { code } = (await call('POST', `/api/engineers/${S.eng._id}/reset-code`, { token: S.admin })).data;
  assert.match(code, /^\d{6}$/);
  assert.equal((await call('GET', '/api/engineers/pending-count', { token: S.admin })).data.resets, 0);
  // a wrong code does nothing
  const wrong = code === '000000' ? '111111' : '000000';
  assert.equal((await call('POST', '/api/auth/reset', { body: { email: 'ravi@x.com', code: wrong, newPassword: 'NewPass@123' } })).status, 400);
  assert.equal((await call('POST', '/api/auth/reset', { body: { email: 'ravi@x.com', code, newPassword: 'short' } })).status, 400);
  // the right code sets the new password, once
  assert.equal((await call('POST', '/api/auth/reset', { body: { email: 'ravi@x.com', code, newPassword: 'NewPass@123' } })).status, 200);
  assert.equal((await login('ravi@x.com', 'Engineer@123')).status, 401, 'old password no longer works');
  assert.equal((await login('ravi@x.com', 'NewPass@123')).status, 200);
  assert.equal((await call('POST', '/api/auth/reset', { body: { email: 'ravi@x.com', code, newPassword: 'Again@12345' } })).status, 400, 'a code works once');
  // the code hash never leaves the server
  const me = (await call('GET', '/api/auth/me', { token: S.token })).data;
  assert.equal(me.resetCodeHash, undefined);
});

test('a reset code stops working after five wrong tries', async () => {
  const { code } = (await call('POST', `/api/engineers/${S.eng._id}/reset-code`, { token: S.admin })).data;
  const wrong = code === '000000' ? '111111' : '000000';
  for (let i = 0; i < 5; i += 1) await call('POST', '/api/auth/reset', { body: { email: 'ravi@x.com', code: wrong, newPassword: 'NewPass@123' } });
  assert.equal((await call('POST', '/api/auth/reset', { body: { email: 'ravi@x.com', code, newPassword: 'NewPass@123' } })).status, 400);
});
