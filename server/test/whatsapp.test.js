const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');

process.env.WHATSAPP_TOKEN = 'TOKEN';
process.env.WHATSAPP_PHONE_NUMBER_ID = '123456789';
const wa = require('../src/services/whatsapp');

test('phone numbers are normalised to WhatsApp ids', () => {
  assert.equal(wa.normalizePhone('+91 98000 00001'), '919800000001');
  assert.equal(wa.normalizePhone('98000 00001'), '919800000001');
  assert.equal(wa.normalizePhone('098000-00001'), '919800000001');
  assert.equal(wa.normalizePhone('0044 7700 900123'), '447700900123');
  assert.equal(wa.normalizePhone(''), '');
});

test('sendText posts the right payload and returns the message id', async () => {
  let call;
  const fake = async (url, opts) => { call = { url, opts }; return { ok: true, json: async () => ({ messages: [{ id: 'wamid.X' }] }) }; };
  const id = await wa.sendText('919800000001', 'Hello', fake);
  assert.equal(id, 'wamid.X');
  assert.match(call.url, /graph\.facebook\.com\/v\d+\.\d+\/123456789\/messages/);
  assert.equal(call.opts.headers.Authorization, 'Bearer TOKEN');
  const body = JSON.parse(call.opts.body);
  assert.deepEqual([body.messaging_product, body.to, body.type, body.text.body], ['whatsapp', '919800000001', 'text', 'Hello']);
});

test('API errors become clear messages', async () => {
  const fake = async () => ({ ok: false, json: async () => ({ error: { code: 131030, message: 'Recipient phone number not in allowed list' } }) });
  await assert.rejects(() => wa.sendText('919800000001', 'Hi', fake), /allowed recipient list/);
});

test('templates: hello_world has no variables; custom template gets name + text', () => {
  assert.deepEqual(wa.buildTemplate({}), { name: 'hello_world', language: { code: 'en_US' } });
  process.env.WHATSAPP_TEMPLATE = 'site_update';
  process.env.WHATSAPP_TEMPLATE_LANG = 'en';
  process.env.WHATSAPP_TEMPLATE_PARAMS = 'name,text';
  const t = wa.buildTemplate({ name: 'Rahul', text: 'Line 1\nLine 2' });
  assert.equal(t.name, 'site_update');
  assert.deepEqual(t.components[0].parameters.map((p) => p.text), ['Rahul', 'Line 1 Line 2']);
  delete process.env.WHATSAPP_TEMPLATE; delete process.env.WHATSAPP_TEMPLATE_LANG; delete process.env.WHATSAPP_TEMPLATE_PARAMS;
});

test('webhook signature is verified with the app secret', () => {
  const raw = Buffer.from('{"a":1}');
  const sig = `sha256=${crypto.createHmac('sha256', 'SECRET').update(raw).digest('hex')}`;
  assert.equal(wa.verifySignature(raw, sig, 'SECRET'), true);
  assert.equal(wa.verifySignature(raw, 'sha256=00', 'SECRET'), false);
  assert.equal(wa.verifySignature(raw, undefined, 'SECRET'), false);
});

test('webhook payload is parsed into messages and statuses', () => {
  const body = { entry: [{ changes: [{ value: {
    contacts: [{ wa_id: '919800000001', profile: { name: 'Rahul' } }],
    messages: [{ id: 'm1', from: '919800000001', timestamp: '1764000000', type: 'text', text: { body: '85% done' } }],
    statuses: [{ id: 'wamid.X', status: 'delivered', recipient_id: '919800000001' }],
  } }] }] };
  const { messages, statuses } = wa.parseWebhook(body);
  assert.equal(messages[0].text, '85% done');
  assert.equal(messages[0].name, 'Rahul');
  assert.equal(statuses[0].status, 'delivered');
});
