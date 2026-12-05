/**
 * Browser voice for AI conversations: text-to-speech for the AI's questions and speech-to-text
 * for the engineer's answers (Chrome / Edge). English (en-IN) and Hindi (hi-IN).
 * This is voice inside the web app — a real phone call goes through Twilio on the server.
 */
const SR = typeof window !== 'undefined' ? window.SpeechRecognition || window.webkitSpeechRecognition : null;

export const voiceSupport = () => ({
  listen: Boolean(SR),
  speak: typeof window !== 'undefined' && 'speechSynthesis' in window,
  mic: typeof navigator !== 'undefined' && Boolean(navigator.mediaDevices?.getUserMedia),
});

const MESSAGES = {
  'not-allowed': 'The microphone is blocked. Click the lock icon in the address bar → Microphone → Allow, then try again. If you opened Site inside another page (for example a preview), open it directly in its own Chrome tab.',
  'service-not-allowed': 'This browser does not allow speech recognition here. Use Google Chrome or Microsoft Edge, opened directly in its own tab.',
  'audio-capture': 'No microphone was found. Connect a microphone (or use a phone) and try again.',
  network: 'Speech recognition needs an internet connection (Chrome converts speech to text online). Check the connection and try again.',
  'language-not-supported': 'This browser cannot recognise speech in the selected language. Switch the language or type the answer.',
  unsupported: 'Voice input works in Google Chrome and Microsoft Edge. In this browser, please type your answers.',
  insecure: 'The microphone only works on a secure (https) address or on localhost.',
  'frame-blocked': 'This page is shown inside another page that does not allow the microphone (for example a chat preview). Open Site directly in Chrome — on your own computer that is http://localhost:5173 — and voice will work. You can type your answers here meanwhile.',
};
export const voiceError = (code) => MESSAGES[code] || `Voice input stopped (${code}). You can try again or type your answer.`;

/** Ask for microphone permission up front so a blocked microphone is reported clearly. */
export async function ensureMic() {
  if (!SR) return { ok: false, code: 'unsupported' };
  if (typeof window !== 'undefined' && window.isSecureContext === false) return { ok: false, code: 'insecure' };
  // Inside an iframe without allow="microphone" the browser refuses the microphone outright
  try { if (document.featurePolicy && !document.featurePolicy.allowsFeature('microphone')) return { ok: false, code: 'frame-blocked' }; } catch { /* not supported */ }
  if (!navigator.mediaDevices?.getUserMedia) return { ok: true }; // recognition will ask for itself
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    stream.getTracks().forEach((t) => t.stop());
    return { ok: true };
  } catch (e) {
    const framed = (() => { try { return window.self !== window.top; } catch { return true; } })();
    const code = e && e.name === 'NotFoundError' ? 'audio-capture' : framed ? 'frame-blocked' : 'not-allowed';
    return { ok: false, code };
  }
}

let voicesReady = null;
function loadVoices() {
  if (!voiceSupport().speak) return Promise.resolve([]);
  const now = window.speechSynthesis.getVoices();
  if (now.length) return Promise.resolve(now);
  if (!voicesReady) {
    voicesReady = new Promise((resolve) => {
      const done = () => resolve(window.speechSynthesis.getVoices());
      window.speechSynthesis.addEventListener?.('voiceschanged', done, { once: true });
      setTimeout(done, 1500);
    });
  }
  return voicesReady;
}

/** Text written for the screen, made easier to listen to. */
export const speakable = (t) => String(t || '').replace(/•/g, '').replace(/\n+/g, '. ').replace(/\s+/g, ' ').replace(/\.\s*\./g, '.').trim();

let speakingToken = 0;
/** Speaks the text; resolves when finished (or cancelled). Long text is split, which avoids Chrome cutting it off. */
export async function speak(text, lang = 'en-IN') {
  if (!voiceSupport().speak) return;
  const token = ++speakingToken;
  window.speechSynthesis.cancel();
  const voices = await loadVoices();
  const voice = voices.find((v) => v.lang === lang) || voices.find((v) => v.lang?.replace('_', '-').startsWith(lang.slice(0, 2)));
  const parts = speakable(text).match(/[^.?!।]+[.?!।]?/g) || [];
  for (const part of parts) {
    if (token !== speakingToken) return;
    const p = part.trim();
    if (!p) continue;
    // eslint-disable-next-line no-await-in-loop
    await new Promise((resolve) => {
      const u = new SpeechSynthesisUtterance(p);
      u.lang = lang;
      try { if (voice) u.voice = voice; } catch { /* keep the default voice */ }
      const end = () => { clearTimeout(timer); resolve(); };
      const timer = setTimeout(end, 2500 + p.length * 90); // some browsers never fire onend
      u.onend = end;
      u.onerror = end;
      window.speechSynthesis.speak(u);
    });
  }
}
export function stopSpeaking() {
  speakingToken += 1;
  if (voiceSupport().speak) window.speechSynthesis.cancel();
}

const ANDROID = typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent || '');
const FATAL = ['not-allowed', 'service-not-allowed', 'audio-capture', 'language-not-supported'];

/**
 * Listens for one answer. Keeps listening through short pauses and finishes about 1.8 s after the
 * engineer stops talking. Browsers end speech recognition on their own after a few seconds of
 * silence or on a network blip; that is restarted quietly for up to `maxWaitMs` without speech.
 * Resolves { text, alternatives, confidence } or { error } (no-speech after maxWaitMs, aborted when stopped
 * without speech, not-allowed, audio-capture, network after repeated failures, …). `alternatives` are the
 * recogniser's other guesses for the same speech; the server uses them when the first guess misses a number.
 */
export function listen({ lang = 'en-IN', onInterim, maxWaitMs = ANDROID ? 20000 : 40000, endSilenceMs = 1800 } = {}) {
  if (!SR) return { promise: Promise.resolve({ error: 'unsupported' }), stop() {} };
  let rec = null;
  let stopped = false;
  let finished = false;
  let committed = ''; // text from earlier recognition sessions (after a restart)
  let current = ''; // text of the running session
  let currentAlts = []; // the running session's text with the last part's other guesses
  let confs = [];
  let silenceTimer = null;
  let netErrors = 0;
  const startedAt = Date.now();
  let resolveFn;
  const promise = new Promise((r) => { resolveFn = r; });
  const text = () => `${committed} ${current}`.replace(/\s+/g, ' ').trim();
  const extras = () => {
    const alternatives = currentAlts.map((a) => `${committed} ${a}`.replace(/\s+/g, ' ').trim()).filter((a) => a && a !== text());
    const c = confs.filter((x) => x > 0);
    return { alternatives: [...new Set(alternatives)].slice(0, 3), confidence: c.length ? Math.round((c.reduce((a, b) => a + b, 0) / c.length) * 100) / 100 : null };
  };
  const finish = (result) => {
    if (finished) return;
    finished = true;
    clearTimeout(silenceTimer);
    try { rec?.abort(); } catch { /* already ended */ }
    resolveFn(result.text ? { ...result, ...extras() } : result);
  };
  const session = () => {
    if (finished) return;
    let err = null;
    rec = new SR();
    rec.lang = lang;
    rec.interimResults = true;
    rec.continuous = !ANDROID; // Android repeats words in continuous mode
    rec.maxAlternatives = 3;
    rec.onresult = (ev) => {
      let t = '';
      for (let i = 0; i < ev.results.length; i++) t += `${ev.results[i][0].transcript} `;
      current = t.trim();
      // the same speech with the last part's other guesses ("need to workers" / "need two workers")
      const n = ev.results.length;
      const head = Array.from({ length: Math.max(0, n - 1) }, (_, i) => ev.results[i][0].transcript).join(' ');
      const last = ev.results[n - 1];
      currentAlts = [];
      for (let k = 1; last && k < last.length; k++) currentAlts.push(`${head} ${last[k].transcript}`.trim());
      confs = Array.from({ length: n }, (_, i) => Number(ev.results[i][0].confidence) || 0);
      onInterim?.(text());
      clearTimeout(silenceTimer);
      silenceTimer = setTimeout(() => finish({ text: text() }), endSilenceMs);
    };
    rec.onerror = (ev) => { err = ev.error || 'unknown'; };
    rec.onend = () => {
      if (finished) return;
      committed = text();
      current = '';
      if (stopped) { finish(committed ? { text: committed } : { error: 'aborted' }); return; }
      if (committed) { finish({ text: committed }); return; } // recognition ended after speech: that is the answer
      if (FATAL.includes(err)) { finish({ error: err }); return; }
      if (err === 'network' && ++netErrors > 3) { finish({ error: 'network' }); return; }
      if (Date.now() - startedAt > maxWaitMs) { finish({ error: 'no-speech' }); return; }
      setTimeout(session, err === 'network' ? 800 : 200); // silence or a blip: keep listening
    };
    try { rec.start(); } catch { setTimeout(() => finish({ error: 'not-allowed' }), 0); }
  };
  session();
  return {
    promise,
    stop: () => {
      stopped = true;
      if (text()) finish({ text: text() });
      else { try { rec?.stop(); } catch { finish({ error: 'aborted' }); } }
    },
  };
}
