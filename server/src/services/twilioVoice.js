/**
 * Real phone calls with Twilio Programmable Voice (no SDK needed).
 *
 * Flow: placeCall() asks Twilio to call the engineer -> Twilio fetches /api/voice/twilio/answer,
 * which speaks the first question and listens (<Gather input="speech">) -> each spoken answer is
 * posted to /api/voice/twilio/gather, processed by the same AI engine as chat, and the next
 * question is spoken back -> status callbacks update the conversation's communication status.
 *
 * Needs in server/.env: TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_FROM_NUMBER (a Twilio
 * voice number in E.164) and PUBLIC_BASE_URL (public https URL of this server).
 */
const crypto = require('node:crypto');

const cfg = () => ({
  sid: process.env.TWILIO_ACCOUNT_SID || '',
  token: process.env.TWILIO_AUTH_TOKEN || '',
  from: process.env.TWILIO_FROM_NUMBER || '',
  base: String(process.env.PUBLIC_BASE_URL || '').replace(/\/+$/, ''),
  voice: process.env.TWILIO_VOICE || 'Polly.Aditi', // speaks Indian English and Hindi
  countryCode: String(process.env.DEFAULT_COUNTRY_CODE || '91').replace(/\D/g, ''),
});

const enabled = () => { const c = cfg(); return Boolean(c.sid && c.token && c.from && c.base); };

function e164(raw, cc = cfg().countryCode) {
  const str = String(raw || '').trim();
  let d = str.replace(/\D/g, '');
  if (!d) return '';
  if (str.startsWith('+')) return `+${d}`;
  if (d.startsWith('00')) return `+${d.slice(2)}`;
  if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
  if (d.length === 10) return `+${cc}${d}`;
  return `+${d}`;
}

function unreachableReason(user) {
  const c = cfg();
  if (!c.sid || !c.token || !c.from) return 'Phone calling is not set up on the server (TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_FROM_NUMBER).';
  if (!c.base) return 'PUBLIC_BASE_URL is not set, so Twilio cannot reach this server.';
  if (!user || !user.phone || !e164(user.phone)) return 'No valid phone number is saved for this engineer.';
  return null;
}

/** Short token tying webhook URLs to one conversation. */
const urlToken = (id) => crypto.createHmac('sha256', process.env.JWT_SECRET || 'dev-only-secret-change-me').update(`voice:${id}`).digest('hex').slice(0, 24);
const checkToken = (id, k) => {
  const a = Buffer.from(urlToken(id));
  const b = Buffer.from(String(k || ''));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};

function hookUrl(path, conv, extra = {}) {
  const q = new URLSearchParams({ conv: String(conv._id || conv), k: urlToken(String(conv._id || conv)), ...extra });
  return `${cfg().base}/api/voice/twilio/${path}?${q.toString()}`;
}

async function placeCall(conv, engineer, fetchImpl = fetch) {
  const reason = unreachableReason(engineer);
  if (reason) throw new Error(reason);
  const c = cfg();
  const body = new URLSearchParams({
    To: e164(engineer.phone), From: c.from, Url: hookUrl('answer', conv), Method: 'POST',
    StatusCallback: hookUrl('status', conv), StatusCallbackMethod: 'POST', Timeout: '30',
  });
  for (const ev of ['initiated', 'ringing', 'answered', 'completed']) body.append('StatusCallbackEvent', ev);
  let res;
  try {
    res = await fetchImpl(`https://api.twilio.com/2010-04-01/Accounts/${c.sid}/Calls.json`, {
      method: 'POST',
      headers: { Authorization: `Basic ${Buffer.from(`${c.sid}:${c.token}`).toString('base64')}`, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
      signal: AbortSignal.timeout(15000),
    });
  } catch (e) {
    throw new Error(`Could not reach Twilio (${e.message})`);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const hint = data.code === 21219 || data.code === 21608 ? ' On a Twilio trial account you can only call verified numbers (Twilio console → Verified Caller IDs).' : '';
    throw new Error(`Twilio rejected the call: ${data.message || res.status}.${hint}`);
  }
  return { sid: data.sid, status: data.status };
}

/** Validates X-Twilio-Signature: base64(HMAC-SHA1(authToken, url + sorted POST params)). */
function verifySignature(url, params, signature, token = cfg().token) {
  if (!token || !signature) return false;
  const data = Object.keys(params || {}).sort().reduce((acc, k) => acc + k + (Array.isArray(params[k]) ? params[k].join('') : params[k]), url);
  const expected = Buffer.from(crypto.createHmac('sha1', token).update(Buffer.from(data, 'utf-8')).digest('base64'));
  const given = Buffer.from(String(signature));
  return expected.length === given.length && crypto.timingSafeEqual(expected, given);
}

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const langOf = (language) => (language === 'hindi' ? 'hi-IN' : 'en-IN');

/** Text written for the screen, made suitable for speech. */
function speakable(text) {
  return String(text)
    .replace(/•/g, '')
    .replace(/reply "yes" to confirm/gi, 'say yes to confirm')
    .replace(/\n+/g, '. ')
    .replace(/\s+/g, ' ')
    .replace(/\.\s*\./g, '.')
    .trim();
}

function say(text, language) {
  return `<Say voice="${esc(cfg().voice)}" language="${langOf(language)}">${esc(speakable(text))}</Say>`;
}

// Words the phone's speech recognition should expect on a construction site (Twilio <Gather hints>)
const SPEECH_HINTS = [
  'slab', 'shuttering', 'deshuttering', 'reinforcement', 'sariya', 'column', 'beam', 'footing', 'raft', 'plinth', 'lintel', 'parapet',
  'PCC', 'RCC', 'brickwork', 'blockwork', 'plaster', 'waterproofing', 'concrete', 'cum', 'cubic metre', 'MT', 'piles', 'rig', 'rigs',
  'mason', 'mistri', 'carpenter', 'bar bender', 'helper', 'fitter', 'welder', 'labour', 'JCB', 'crane', 'mixer', 'vibrator', 'scaffolding',
  'harness', 'helmet', 'near miss', 'incident', 'percent', 'not sure', 'same as yesterday', 'all work complete', 'kal', 'parso',
].join(', ');

/** Speak `text` and listen for the answer. */
function askTwiml(text, conv, { attempt = 0 } = {}) {
  const lang = langOf(conv.language);
  return `<?xml version="1.0" encoding="UTF-8"?><Response>`
    + `<Gather input="speech" language="${lang}" speechTimeout="auto" timeout="7" actionOnEmptyResult="true" hints="${esc(SPEECH_HINTS)}" action="${esc(hookUrl('gather', conv, { attempt: String(attempt) }))}" method="POST">`
    + `${say(text, conv.language)}</Gather>`
    + `<Redirect method="POST">${esc(hookUrl('gather', conv, { attempt: String(attempt), empty: '1' }))}</Redirect>`
    + `</Response>`;
}

function endTwiml(text, language) {
  return `<?xml version="1.0" encoding="UTF-8"?><Response>${say(text, language)}<Hangup/></Response>`;
}

/** Twilio CallStatus -> conversation.communicationStatus */
function mapStatus(callStatus) {
  return {
    queued: 'initiated', initiated: 'initiated', ringing: 'ringing', 'in-progress': 'in_progress', answered: 'in_progress',
    completed: 'completed', busy: 'busy', 'no-answer': 'no_answer', failed: 'failed', canceled: 'failed',
  }[callStatus] || null;
}

module.exports = { cfg, enabled, e164, unreachableReason, placeCall, verifySignature, askTwiml, endTwiml, speakable, mapStatus, urlToken, checkToken, hookUrl };
