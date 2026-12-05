/**
 * WhatsApp Cloud API (Meta) client.
 * Docs: https://developers.facebook.com/docs/whatsapp/cloud-api
 *
 * Needs in server/.env:
 *   WHATSAPP_TOKEN, WHATSAPP_PHONE_NUMBER_ID            (send messages)
 *   WHATSAPP_VERIFY_TOKEN, WHATSAPP_APP_SECRET          (receive replies via webhook)
 *   WHATSAPP_TEMPLATE, WHATSAPP_TEMPLATE_LANG,          (first message to an engineer:
 *   WHATSAPP_TEMPLATE_PARAMS                             WhatsApp only allows approved templates
 *                                                        until the engineer has replied in the last 24 h)
 */
const crypto = require('node:crypto');

const cfg = () => ({
  token: process.env.WHATSAPP_TOKEN || '',
  phoneId: process.env.WHATSAPP_PHONE_NUMBER_ID || '',
  version: process.env.WHATSAPP_API_VERSION || 'v21.0',
  verifyToken: process.env.WHATSAPP_VERIFY_TOKEN || '',
  appSecret: process.env.WHATSAPP_APP_SECRET || '',
  template: process.env.WHATSAPP_TEMPLATE || 'hello_world',
  templateLang: process.env.WHATSAPP_TEMPLATE_LANG || 'en_US',
  // Ordered template variables. Supported: name, text, sender. Empty for templates without variables (hello_world).
  templateParams: (process.env.WHATSAPP_TEMPLATE_PARAMS ?? '').split(',').map((s) => s.trim()).filter(Boolean),
  countryCode: String(process.env.DEFAULT_COUNTRY_CODE || '91').replace(/\D/g, ''),
});

const enabled = () => Boolean(cfg().token && cfg().phoneId);
const SESSION_MS = 24 * 3600 * 1000 - 5 * 60 * 1000; // customer-service window (minus a safety margin)

/** "+91 98000 00001", "098000 00001", "9800000001" -> "919800000001" (E.164 digits, no +). */
function normalizePhone(raw, countryCode = cfg().countryCode) {
  const str = String(raw || '').trim();
  let digits = str.replace(/\D/g, '');
  if (!digits) return '';
  if (str.startsWith('+')) return digits;
  if (digits.startsWith('00')) return digits.slice(2);
  if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1);
  if (digits.length === 10) return `${countryCode}${digits}`;
  return digits;
}

class WhatsAppError extends Error {
  constructor(message, code, details) {
    super(message);
    this.code = code;
    this.details = details;
  }
}

const FRIENDLY = {
  190: 'The WhatsApp access token has expired or is invalid. Create a new token in Meta → WhatsApp → API Setup and update WHATSAPP_TOKEN.',
  131030: 'This phone number is not in the allowed recipient list of your Meta test number. Add it in Meta → WhatsApp → API Setup → "To" (and verify the code sent to that phone).',
  131047: 'More than 24 hours have passed since this engineer last replied, so WhatsApp only accepts an approved template message.',
  131026: 'The message could not be delivered. The number may not be on WhatsApp, or the engineer has not accepted the latest WhatsApp terms.',
  132000: 'The template variables do not match the approved template. Check WHATSAPP_TEMPLATE_PARAMS.',
  132001: 'The WhatsApp template does not exist (or is not approved) in this language. Check WHATSAPP_TEMPLATE and WHATSAPP_TEMPLATE_LANG.',
  131056: 'Too many messages were sent to this number in a short time. Try again in a few minutes.',
  100: 'WhatsApp rejected the request (invalid parameter). Check WHATSAPP_PHONE_NUMBER_ID and the phone number.',
};
function friendlyError(err = {}) {
  return FRIENDLY[err.code] || err.error_data?.details || err.message || 'WhatsApp could not send the message.';
}

async function post(payload, fetchImpl = fetch) {
  const { token, phoneId, version } = cfg();
  if (!token || !phoneId) throw new WhatsAppError('WhatsApp is not configured on the server (WHATSAPP_TOKEN / WHATSAPP_PHONE_NUMBER_ID).', 'NOT_CONFIGURED');
  let res;
  try {
    res = await fetchImpl(`https://graph.facebook.com/${version}/${phoneId}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ messaging_product: 'whatsapp', recipient_type: 'individual', ...payload }),
      signal: AbortSignal.timeout(15000),
    });
  } catch (e) {
    throw new WhatsAppError(`Could not reach WhatsApp (${e.message}).`, 'NETWORK');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.error) throw new WhatsAppError(friendlyError(data.error), data.error?.code, data.error);
  return data.messages?.[0]?.id || null;
}

const sendText = (to, body, fetchImpl) => post({ to, type: 'text', text: { body: String(body).slice(0, 4096), preview_url: false } }, fetchImpl);

function buildTemplate(values = {}) {
  const { template, templateLang, templateParams } = cfg();
  const tpl = { name: template, language: { code: templateLang } };
  if (templateParams.length) {
    tpl.components = [{
      type: 'body',
      // Template variables cannot contain new lines, tabs or more than 4 spaces in a row
      parameters: templateParams.map((k) => ({ type: 'text', text: String(values[k] ?? '').replace(/[\n\t]+/g, ' ').replace(/ {4,}/g, '   ').slice(0, 900) || '-' })),
    }];
  }
  return tpl;
}
const sendTemplate = (to, values, fetchImpl) => post({ to, type: 'template', template: buildTemplate(values) }, fetchImpl);

/** Validates Meta's X-Hub-Signature-256 header against the raw request body. */
function verifySignature(rawBody, header, appSecret = cfg().appSecret) {
  if (!appSecret) return true; // not configured: accept (set WHATSAPP_APP_SECRET in production)
  if (!rawBody || !header || !header.startsWith('sha256=')) return false;
  const expected = Buffer.from(`sha256=${crypto.createHmac('sha256', appSecret).update(rawBody).digest('hex')}`);
  const given = Buffer.from(header);
  return expected.length === given.length && crypto.timingSafeEqual(expected, given);
}

/** Flattens a webhook payload into incoming messages and delivery statuses. */
function parseWebhook(body) {
  const messages = [];
  const statuses = [];
  for (const entry of body?.entry || []) {
    for (const change of entry.changes || []) {
      const v = change.value || {};
      const names = Object.fromEntries((v.contacts || []).map((c) => [c.wa_id, c.profile?.name]));
      for (const m of v.messages || []) {
        let text = '';
        if (m.type === 'text') text = m.text?.body || '';
        else if (m.type === 'button') text = m.button?.text || '';
        else if (m.type === 'interactive') text = m.interactive?.button_reply?.title || m.interactive?.list_reply?.title || '';
        else text = `[${m.type} message — please reply with text]`;
        messages.push({ id: m.id, from: m.from, name: names[m.from] || null, text, type: m.type, timestamp: new Date(Number(m.timestamp) * 1000) });
      }
      for (const s of v.statuses || []) {
        statuses.push({ id: s.id, status: s.status, recipient: s.recipient_id, error: s.errors?.[0] ? friendlyError(s.errors[0]) : null });
      }
    }
  }
  return { messages, statuses };
}

module.exports = { cfg, enabled, normalizePhone, sendText, sendTemplate, buildTemplate, verifySignature, parseWebhook, friendlyError, WhatsAppError, SESSION_MS };
