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
    const fix = CALL_FIXES[data.code] ? ` ${CALL_FIXES[data.code]}` : '';
    throw new Error(`Twilio rejected the call${data.code ? ` (error ${data.code})` : ''}: ${String(data.message || res.status).replace(/\.+$/, '')}.${fix}`);
  }
  return { sid: data.sid, status: data.status };
}

// What to do when Twilio refuses a call (Twilio error codes)
const NOT_YOUR_NUMBER = 'TWILIO_FROM_NUMBER must be your Twilio number (Twilio console → Phone Numbers → Active numbers), with + and the country code.';
const CALL_FIXES = {
  20003: 'Twilio did not accept the Account SID / Auth Token: copy them again from console.twilio.com (a regenerated token replaces the old one).',
  20404: 'The Account SID was not found: copy it again from console.twilio.com.',
  20008: 'These are Twilio TEST credentials, which cannot make real calls: use the live Account SID and Auth Token.',
  21210: NOT_YOUR_NUMBER, 21212: NOT_YOUR_NUMBER, 21606: NOT_YOUR_NUMBER,
  21211: "The engineer's phone number is not valid: save it as +91 followed by the 10-digit mobile number.",
  21214: "The engineer's phone number cannot be reached: check the number saved for them.",
  21215: 'Your Twilio account may not call this country yet: Twilio console → Voice → Settings → Geo permissions → tick India → Save.',
  21219: 'On a Twilio trial account you can only call verified numbers: Twilio console → Phone Numbers → Verified Caller IDs → add the engineer\'s number.',
  21608: 'On a Twilio trial account you can only call verified numbers: Twilio console → Phone Numbers → Verified Caller IDs → add the engineer\'s number.',
};

/** X-Twilio-Signature of a request: base64(HMAC-SHA1(authToken, url + sorted POST params)). */
function sign(url, params, token = cfg().token) {
  const data = Object.keys(params || {}).sort().reduce((acc, k) => acc + k + (Array.isArray(params[k]) ? params[k].join('') : params[k]), url);
  return crypto.createHmac('sha1', token).update(Buffer.from(data, 'utf-8')).digest('base64');
}

/** Validates X-Twilio-Signature. */
function verifySignature(url, params, signature, token = cfg().token) {
  if (!token || !signature) return false;
  const expected = Buffer.from(sign(url, params, token));
  const given = Buffer.from(String(signature));
  return expected.length === given.length && crypto.timingSafeEqual(expected, given);
}

/* ---------- Settings → "Check phone call setup" ----------
 * Every requirement of a real call, checked one by one, each with what to do when it fails. Read-only on Twilio:
 * no call is placed. The last check signs a request the way Twilio does and sends it to this server's public
 * address — so a stopped ngrok, a changed ngrok address or a wrong PUBLIC_BASE_URL shows here, not as a call
 * that Twilio cuts with "an application error has occurred".
 */
const ISO = { 91: 'IN', 1: 'US', 44: 'GB', 971: 'AE', 61: 'AU', 65: 'SG', 977: 'NP' };
const maskNo = (n) => (n ? `${String(n).slice(0, 3)}…${String(n).slice(-3)}` : '');

async function checkSetup({ engineers = [], fetchImpl = fetch } = {}) {
  const c = cfg();
  const out = [];
  const add = (status, title, detail, fix) => out.push({ status, title, detail: detail || null, fix: status === 'ok' ? null : fix || null });

  // 1. the settings
  const missing = [['TWILIO_ACCOUNT_SID', c.sid], ['TWILIO_AUTH_TOKEN', c.token], ['TWILIO_FROM_NUMBER', c.from], ['PUBLIC_BASE_URL', c.base]].filter(([, v]) => !v).map(([k]) => k);
  add(missing.length ? 'fail' : 'ok', 'Settings in server/.env', missing.length ? `Empty: ${missing.join(', ')}` : 'All four are filled in',
    'Fill them in in server/.env (the folder with server/package.json), save the file and restart the server — it reads them only at start.');
  if (missing.length) return out;
  const wrong = [];
  if (!/^AC[0-9a-f]{32}$/i.test(c.sid)) wrong.push('TWILIO_ACCOUNT_SID starts with AC and has 34 characters');
  if (!/^\+\d{8,15}$/.test(c.from)) wrong.push('TWILIO_FROM_NUMBER is written like +1XXXXXXXXXX (with +, no spaces)');
  if (!/^https:\/\//.test(c.base)) wrong.push('PUBLIC_BASE_URL starts with https://');
  if (/localhost|127\.0\.0\.1|192\.168\./.test(c.base)) wrong.push('PUBLIC_BASE_URL is an internet address (ngrok), not this computer\'s address');
  if (wrong.length) add('fail', 'Format of the settings', `Check that ${wrong.join('; ')}.`, 'Correct server/.env and restart the server.');

  // 2. the Twilio account
  const auth = { Authorization: `Basic ${Buffer.from(`${c.sid}:${c.token}`).toString('base64')}` };
  const get = async (url) => {
    try {
      const r = await fetchImpl(url, { headers: auth, signal: AbortSignal.timeout(10000) });
      return { status: r.status, body: await r.json().catch(() => ({})) };
    } catch (e) { return { status: 0, error: e.message }; }
  };
  const api = `https://api.twilio.com/2010-04-01/Accounts/${c.sid}`;
  const acc = await get(`${api}.json`);
  if (acc.status !== 200) {
    const denied = acc.status === 401 || acc.status === 404;
    add('fail', 'Twilio account', denied ? 'Twilio did not accept the Account SID / Auth Token' : `Twilio could not be reached (${acc.error || `HTTP ${acc.status}`})`,
      denied ? 'Copy the Account SID and Auth Token again from console.twilio.com (Account Info). If the token was regenerated, the old one no longer works.' : 'Check that this computer is connected to the internet.');
    return out;
  }
  const trial = acc.body.type === 'Trial';
  add(acc.body.status === 'active' ? 'ok' : 'fail', 'Twilio account', `${acc.body.status === 'active' ? 'Active' : `Status "${acc.body.status}"`} · ${trial ? 'trial account' : 'paid account'}`,
    'The account is suspended or closed: open console.twilio.com to see why.');

  // 3. the calling number
  const own = await get(`${api}/IncomingPhoneNumbers.json?PhoneNumber=${encodeURIComponent(c.from)}`);
  const num = own.body?.incoming_phone_numbers?.[0];
  let fromOk = Boolean(num) && num.capabilities?.voice !== false;
  let fromDetail = num ? `${maskNo(c.from)} is a Twilio number of this account${num.capabilities?.voice === false ? ', but it cannot make voice calls' : ''}` : `${maskNo(c.from)} is not a number of this Twilio account`;
  if (!num) {
    const ids = await get(`${api}/OutgoingCallerIds.json?PhoneNumber=${encodeURIComponent(c.from)}`);
    if (ids.body?.outgoing_caller_ids?.length) { fromOk = true; fromDetail = `${maskNo(c.from)} is a verified caller ID of this account`; }
  }
  add(fromOk ? 'ok' : 'fail', 'Calling number (TWILIO_FROM_NUMBER)', fromDetail, NOT_YOUR_NUMBER);

  // 4. calls to the engineers' country (Geo permissions)
  const iso = ISO[c.countryCode];
  if (iso) {
    const geo = await get(`https://voice.twilio.com/v1/DialingPermissions/Countries/${iso}`);
    if (geo.status === 200) {
      const name = geo.body.name || iso;
      add(geo.body.low_risk_numbers_enabled ? 'ok' : 'fail', `Calls to ${name} (Geo permissions)`, geo.body.low_risk_numbers_enabled ? 'Allowed' : `Not allowed: Twilio refuses every call to ${name}`,
        `Twilio console → Voice → Settings → Geo permissions → tick ${name} → Save.`);
    }
  }

  // 5. the engineers' phone numbers (a trial account calls verified numbers only)
  const noPhone = engineers.filter((e) => !e164(e.phone)).map((e) => e.name);
  const withPhone = engineers.filter((e) => e164(e.phone));
  add(withPhone.length ? (noPhone.length ? 'warn' : 'ok') : 'fail', "Engineers' phone numbers",
    `${withPhone.length} of ${engineers.length} active engineers have a phone number${noPhone.length ? `; missing: ${noPhone.slice(0, 8).join(', ')}${noPhone.length > 8 ? ` and ${noPhone.length - 8} more` : ''}` : ''}`,
    'Add each engineer\'s mobile number (+91 and 10 digits) on the Engineers page.');
  if (trial) {
    const ids = await get(`${api}/OutgoingCallerIds.json?PageSize=100`);
    const verified = new Set((ids.body?.outgoing_caller_ids || []).map((x) => x.phone_number));
    const notVerified = withPhone.filter((e) => !verified.has(e164(e.phone))).map((e) => e.name);
    if (withPhone.length) {
      add(notVerified.length ? 'fail' : 'ok', 'Trial account: verified numbers', notVerified.length ? `Not verified (Twilio refuses calls to them): ${notVerified.slice(0, 8).join(', ')}${notVerified.length > 8 ? ` and ${notVerified.length - 8} more` : ''}` : 'Every engineer\'s number is verified',
        'Twilio console → Phone Numbers → Verified Caller IDs → add each number (Twilio calls or texts it a code). Or upgrade the account to call any number.');
    }
    add('warn', 'Trial account: "press any key"', 'Every call first plays a short Twilio trial message: the engineer must press any key on the phone, or Twilio ends the call.',
      'Tell the engineers to press a key when they hear the trial message — or upgrade the Twilio account to remove it.');
  }

  // 6. Twilio can reach this server (ngrok running, PUBLIC_BASE_URL current) and the webhook signature is accepted
  const probe = `${c.base}/api/voice/twilio/status?${new URLSearchParams({ conv: '0'.repeat(24), k: urlToken('0'.repeat(24)) })}`;
  const params = { CallSid: 'CAsetupcheck', CallStatus: 'setup-check' };
  let reach;
  try {
    const r = await fetchImpl(probe, {
      method: 'POST', body: new URLSearchParams(params).toString(), signal: AbortSignal.timeout(10000),
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Twilio-Signature': sign(probe, params, c.token) },
    });
    const ngrokError = r.headers?.get?.('ngrok-error-code');
    if (r.status === 204) reach = ['ok', `Twilio can reach this server at ${c.base}`];
    else if (r.status === 403) reach = ['fail', 'This address reached a server, but it did not accept Twilio\'s signature', 'PUBLIC_BASE_URL must be exactly the https address in front of this server (no extra path or slash), and TWILIO_AUTH_TOKEN the same token as in the Twilio console.'];
    else reach = ['fail', `${c.base} does not lead to this server (HTTP ${r.status}${ngrokError ? `, ngrok ${ngrokError}` : ''})`, null];
  } catch (e) {
    reach = ['fail', `${c.base} could not be reached (${e.cause?.code || e.message})`, null];
  }
  add(reach[0], 'Twilio can reach this server (PUBLIC_BASE_URL)', reach[1], reach[2] || 'Start ngrok with "ngrok http 5000", put the https address it shows into PUBLIC_BASE_URL and restart the server. A free ngrok address changes every time ngrok starts.');
  return out;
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

module.exports = { cfg, enabled, e164, unreachableReason, placeCall, sign, verifySignature, checkSetup, askTwiml, endTwiml, speakable, mapStatus, urlToken, checkToken, hookUrl };
