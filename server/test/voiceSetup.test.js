/**
 * Settings → "Check phone call setup": every requirement of a real Twilio call is checked and explained
 * (Twilio's API is faked; the public-address check goes through the real webhook and its signature check),
 * and a call Twilio refuses says what to do.
 */
require('./support/harness');
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-secret';
process.env.SCHEDULER_ENABLED = 'false';
delete process.env.ANTHROPIC_API_KEY;
delete process.env.PERPLEXITY_API_KEY;

const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const M = require('../src/models');
const { createApp } = require('../src/app');
const { seedSample } = require('./fixtures/sampleData');
const voice = require('../src/services/twilioVoice');

const PUBLIC = 'https://site-test.ngrok-free.app';
const SID = `AC${'a1'.repeat(16)}`;
const realFetch = global.fetch;
let base;
let server;
let admin;

const TWILIO_KEYS = ['TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'TWILIO_FROM_NUMBER', 'PUBLIC_BASE_URL', 'TWILIO_SKIP_SIGNATURE'];
const setTwilio = () => Object.assign(process.env, { TWILIO_ACCOUNT_SID: SID, TWILIO_AUTH_TOKEN: 'f'.repeat(32), TWILIO_FROM_NUMBER: '+15005550006', PUBLIC_BASE_URL: PUBLIC, DEFAULT_COUNTRY_CODE: '91', TWILIO_SKIP_SIGNATURE: 'false' });
const clearTwilio = () => { for (const k of TWILIO_KEYS) delete process.env[k]; };
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** Twilio's API, faked; the public address (ngrok) leads to the test server. */
function fakeTwilio({ account = { status: 'active', type: 'Trial' }, accountStatus = 200, india = true, verified = [], probe } = {}) {
  return async (url, opts = {}) => {
    const u = String(url);
    if (u.startsWith(PUBLIC)) return probe ? probe(u, opts) : realFetch(base + u.slice(PUBLIC.length), opts);
    if (u.startsWith(`https://api.twilio.com/2010-04-01/Accounts/${SID}.json`)) return json(accountStatus === 200 ? account : { code: 20003, message: 'Authenticate' }, accountStatus);
    if (u.includes('/IncomingPhoneNumbers.json')) return json({ incoming_phone_numbers: [{ phone_number: '+15005550006', capabilities: { voice: true } }] });
    if (u.includes('/OutgoingCallerIds.json')) return json({ outgoing_caller_ids: verified.map((phone_number) => ({ phone_number })) });
    if (u.startsWith('https://voice.twilio.com/v1/DialingPermissions/Countries/IN')) return json({ iso_code: 'IN', name: 'India', low_risk_numbers_enabled: india });
    if (u.startsWith('https://api.twilio.com/')) return json({ message: 'not faked' }, 404);
    return realFetch(url, opts);
  };
}
const byTitle = (checks, re) => checks.find((c) => re.test(c.title));

test.before(async () => {
  mongoose._reset();
  await seedSample(M, { hash: (p) => bcrypt.hash(p, 4) });
  server = http.createServer(createApp({ serveClient: false }));
  await new Promise((ok) => server.listen(0, ok));
  base = `http://127.0.0.1:${server.address().port}`;
  const r = await realFetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'admin@site.local', password: 'Admin@12345' }) });
  admin = (await r.json()).token;
});
test.after(() => { clearTwilio(); global.fetch = realFetch; server.close(); });

test('nothing set up: the check says which settings are empty, and stops there', async () => {
  clearTwilio();
  const checks = await voice.checkSetup({ engineers: [], fetchImpl: fakeTwilio() });
  assert.equal(checks.length, 1);
  assert.equal(checks[0].status, 'fail');
  assert.match(checks[0].detail, /TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_FROM_NUMBER, PUBLIC_BASE_URL/);
  assert.match(checks[0].fix, /server\/\.env.*restart/);
});

test('trial account: India blocked, unverified numbers and "press any key" are explained; ngrok reaches the server', async () => {
  setTwilio();
  const engineers = [{ name: 'Ravi', phone: '+91 98000 00011' }, { name: 'Sanjay', phone: '9800000012' }, { name: 'Kiran', phone: '' }];
  const checks = await voice.checkSetup({ engineers, fetchImpl: fakeTwilio({ india: false, verified: ['+919800000011'] }) });
  const status = (re) => byTitle(checks, re)?.status;
  assert.equal(status(/^Settings/), 'ok');
  assert.equal(byTitle(checks, /Format/), undefined, 'the formats are right');
  assert.equal(status(/^Twilio account/), 'ok');
  assert.match(byTitle(checks, /^Twilio account/).detail, /trial/);
  assert.equal(status(/Calling number/), 'ok');
  const geo = byTitle(checks, /Geo permissions/);
  assert.equal(geo.status, 'fail');
  assert.match(geo.fix, /Geo permissions → tick India/);
  const phones = byTitle(checks, /phone numbers/);
  assert.equal(phones.status, 'warn');
  assert.match(phones.detail, /2 of 3 .* missing: Kiran/);
  const ver = byTitle(checks, /verified numbers/);
  assert.equal(ver.status, 'fail');
  assert.match(ver.detail, /Sanjay/);
  assert.doesNotMatch(ver.detail, /Ravi/, 'his number is verified');
  assert.equal(status(/press any key/), 'warn');
  const reach = byTitle(checks, /reach this server/);
  assert.equal(reach.status, 'ok', JSON.stringify(reach));
});

test('the public address: offline, or not accepting the signature, is caught before a call', async () => {
  setTwilio();
  let checks = await voice.checkSetup({ fetchImpl: fakeTwilio({ probe: async () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } }); } }) });
  let reach = byTitle(checks, /reach this server/);
  assert.equal(reach.status, 'fail');
  assert.match(reach.detail, /could not be reached \(ENOTFOUND\)/);
  assert.match(reach.fix, /ngrok http 5000/);
  checks = await voice.checkSetup({ fetchImpl: fakeTwilio({ probe: async () => new Response('', { status: 404, headers: { 'ngrok-error-code': 'ERR_NGROK_3200' } }) }) });
  reach = byTitle(checks, /reach this server/);
  assert.match(reach.detail, /does not lead to this server \(HTTP 404, ngrok ERR_NGROK_3200\)/);
  // the address leads to a server that does not accept the signature (another auth token / another server)
  checks = await voice.checkSetup({ fetchImpl: fakeTwilio({ probe: (u, opts) => realFetch(base + u.slice(PUBLIC.length), { ...opts, headers: { ...opts.headers, 'X-Twilio-Signature': 'wrong' } }) }) });
  reach = byTitle(checks, /reach this server/);
  assert.equal(reach.status, 'fail');
  assert.match(reach.detail, /did not accept Twilio's signature/);
  setTwilio();
});

test('wrong Account SID / Auth Token: said plainly, nothing else is checked', async () => {
  setTwilio();
  const checks = await voice.checkSetup({ fetchImpl: fakeTwilio({ accountStatus: 401 }) });
  const acc = byTitle(checks, /^Twilio account/);
  assert.equal(acc.status, 'fail');
  assert.match(acc.fix, /Account SID and Auth Token again/);
  assert.equal(checks[checks.length - 1], acc);
});

test('a call Twilio refuses says what to do (India not allowed, number not verified)', async () => {
  setTwilio();
  const refuse = (code, message) => async () => json({ code, message, status: 400 }, 400);
  await assert.rejects(voice.placeCall('0'.repeat(24), { phone: '+91 98000 00011' }, refuse(21215, 'Account not authorized to call +919800000011. Perhaps you need to enable some international permissions.')),
    (e) => /error 21215/.test(e.message) && /Geo permissions → tick India/.test(e.message));
  await assert.rejects(voice.placeCall('0'.repeat(24), { phone: '+91 98000 00011' }, refuse(21219, 'The number +919800000011 is unverified.')),
    (e) => /error 21219/.test(e.message) && /Verified Caller IDs/.test(e.message));
});

test('Settings → "Check phone call setup" (admin only)', async () => {
  setTwilio();
  global.fetch = fakeTwilio();
  try {
    let r = await realFetch(`${base}/api/settings/voice-check`, { method: 'POST', headers: { Authorization: `Bearer ${admin}` } });
    assert.equal(r.status, 200);
    const { checks } = await r.json();
    assert.ok(checks.length >= 6, JSON.stringify(checks));
    assert.equal(byTitle(checks, /reach this server/).status, 'ok');
    r = await realFetch(`${base}/api/settings/voice-check`, { method: 'POST' });
    assert.equal(r.status, 401);
  } finally { global.fetch = realFetch; }
});
