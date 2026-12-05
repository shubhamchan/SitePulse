/**
 * Notifier + WhatsApp webhook flow with an in-memory stand-in for the models
 * and a fake WhatsApp API: template -> waiting_reply -> engineer replies -> text released.
 */
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

process.env.WHATSAPP_TOKEN = 'T';
process.env.WHATSAPP_PHONE_NUMBER_ID = '1';

// ---- in-memory models ----
const store = { User: [], Notification: [], Message: [], Conversation: [] };
let seq = 0;
const matches = (doc, where) => Object.entries(where || {}).every(([k, v]) => {
  const val = k.split('.').reduce((o, p) => (o == null ? o : o[p]), doc);
  if (v && typeof v === 'object' && !(v instanceof Date) && !Array.isArray(v)) {
    if ('$exists' in v) return (val !== undefined) === v.$exists && (!v.$nin || !v.$nin.includes(val));
    if ('$ne' in v) return val !== v.$ne && !(v.$ne === null && val == null);
    if ('$nin' in v) return !v.$nin.includes(val);
    return String(val) === String(v);
  }
  if (v === null) return val == null;
  return String(val) === String(v);
});
const query = (fn) => { const q = { sort: () => q, lean: () => q, select: () => q, populate: () => q, limit: () => q, then: (a, b) => Promise.resolve(fn()).then(a, b) }; return q; };
function model(name) {
  const wrapDoc = (d) => Object.assign(d, { save: async () => d, toObject: () => ({ ...d }) });
  return {
    find: (w) => query(() => store[name].filter((d) => matches(d, w))),
    findOne: (w) => query(() => store[name].filter((d) => matches(d, w)).slice(-1)[0] || null),
    findById: (id) => query(() => store[name].find((d) => String(d._id) === String(id)) || null),
    create: async (data) => { const d = wrapDoc({ _id: `${name}${++seq}`, createdAt: new Date(), status: name === 'Notification' ? 'queued' : undefined, ...data }); store[name].push(d); return d; },
    updateOne: async (w, u) => { const d = store[name].find((x) => matches(x, w)); if (d) Object.assign(d, u.$set); },
    findByIdAndUpdate: (id, u) => query(() => { const d = store[name].find((x) => String(x._id) === String(id)); if (d) Object.assign(d, u.$set); return d; }),
  };
}
const modelsPath = path.join(__dirname, '..', 'src', 'models', 'index.js');
require.cache[modelsPath] = { id: modelsPath, filename: modelsPath, loaded: true, exports: { User: model('User'), Notification: model('Notification'), Message: model('Message'), Conversation: model('Conversation') } };
const realtimePath = path.join(__dirname, '..', 'src', 'realtime.js');
const events = [];
require.cache[realtimePath] = { id: realtimePath, filename: realtimePath, loaded: true, exports: { toUser: (id, e, p) => events.push([e, p]), toAdmins: (e, p) => events.push([e, p]), isOnline: () => false } };

// ---- fake WhatsApp API ----
const sent = [];
global.fetch = async (url, opts) => {
  const body = JSON.parse(opts.body);
  sent.push(body);
  return { ok: true, json: async () => ({ messages: [{ id: `wamid.${sent.length}` }] }) };
};

const notifier = require('../src/services/notifier');
const webhook = require('../src/services/whatsappInbound');

test('first message uses the template, text waits; reply releases it and lands in chat', async () => {
  const rahul = await require.cache[modelsPath].exports.User.create({ name: 'Rahul Sharma', phone: '+91 98000 00001', role: 'engineer', active: true, deletedAt: null });
  const msg = await require.cache[modelsPath].exports.Message.create({ engineer: rahul._id, text: 'Please send casting plan' });

  const r = await notifier.deliver(rahul, { kind: 'chat', text: 'Anil (Site): Please send casting plan', ref: { message: msg._id } });
  assert.equal(r.status, 'waiting_reply');
  assert.equal(sent[0].type, 'template');
  assert.equal(sent[0].template.name, 'hello_world');
  assert.equal(sent[0].to, '919800000001');
  assert.equal(msg.whatsapp.status, 'waiting_reply');

  // delivery receipt for the template must not hide that the text is still waiting
  await notifier.applyStatus({ id: 'wamid.1', status: 'delivered' });
  assert.equal(store.Notification[0].status, 'waiting_reply');

  // engineer replies on WhatsApp
  await webhook.handleMessage({ id: 'in1', from: '919800000001', text: 'OK sir, sending today', timestamp: new Date() });
  assert.equal(sent[1].type, 'text');
  assert.equal(sent[1].text.body, 'Anil (Site): Please send casting plan');
  assert.equal(store.Notification[0].status, 'sent');
  const inbound = store.Message.find((m) => m.via === 'whatsapp');
  assert.equal(inbound.text, 'OK sir, sending today');
  assert.ok(events.some(([e]) => e === 'chat:message'));

  // now inside the 24 h window: plain text straight away
  const r2 = await notifier.deliver(rahul, { kind: 'chat', text: 'Thanks' });
  assert.equal(r2.status, 'sent');
  assert.equal(sent[2].type, 'text');

  // duplicate webhook delivery is ignored
  const before = store.Message.length;
  await webhook.handleMessage({ id: 'in1', from: '919800000001', text: 'OK sir, sending today', timestamp: new Date() });
  assert.equal(store.Message.length, before);
});

test('unknown numbers get a polite reply; missing phone is reported', async () => {
  await webhook.handleMessage({ id: 'in2', from: '919999999999', text: 'hello', timestamp: new Date() });
  assert.match(sent[sent.length - 1].text.body, /not registered on Site/);
  const r = await notifier.deliver({ _id: 'x', name: 'No Phone' }, { kind: 'chat', text: 'hi' });
  assert.equal(r.status, 'skipped');
  assert.match(r.error, /No phone number/);
});
