/**
 * Optional AI integration (server side only — keys never reach the browser).
 * Works with Claude (ANTHROPIC_API_KEY), Gemini (GEMINI_API_KEY), Groq (GROQ_API_KEY) or Perplexity (PERPLEXITY_API_KEY);
 * LLM_PROVIDER picks one when several are set. Without a key everything still works with the rule-based engine.
 *
 *  - extractStructured: reads the engineer's answer and returns STRICT JSON for the one field the
 *    current question expects (quantity, date, yes/no, reason, …). The result is validated in
 *    services/validation.js before the question engine uses it. The LLM never decides what to ask
 *    and never supplies project data.
 *  - normalizeAnswer: rewrites a free-form / Hindi answer as one plain-English sentence.
 *  - phraseQuestion: says a question in Hinglish or Hindi for engineers who prefer it.
 *  - reviewAnswer: reads the engineer's answer against the facts and, when something does not fit (contradiction,
 *    an implausible figure, no real answer), returns ONE follow-up question asking to confirm or explain why.
 *    It never sets a figure; the follow-up may only use numbers that are already in the facts or the answer.
 */
const log = require('../utils/log');

const API_URL = 'https://api.anthropic.com/v1/messages';
const PERPLEXITY_URL = 'https://api.perplexity.ai/chat/completions';
// Gemini through its OpenAI-compatible endpoint (key from Google AI Studio)
const GEMINI_URL = 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions';
// Groq (open models, OpenAI-compatible endpoint; key from console.groq.com)
const GROQ_URL = 'https://api.groq.com/openai/v1/chat/completions';

const PROVIDERS = {
  anthropic: { label: 'Claude (Anthropic)', key: 'ANTHROPIC_API_KEY', model: () => process.env.ANTHROPIC_MODEL || 'claude-sonnet-5-5' },
  gemini: { label: 'Gemini (Google)', key: 'GEMINI_API_KEY', model: () => process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite' },
  groq: { label: 'Groq', key: 'GROQ_API_KEY', model: () => process.env.GROQ_MODEL || 'openai/gpt-oss-120b' },
  perplexity: { label: 'Perplexity', key: 'PERPLEXITY_API_KEY', model: () => process.env.PERPLEXITY_MODEL || 'sonar' },
};

/** Which AI service is used: LLM_PROVIDER if its key is set, otherwise whichever key exists (Claude first). */
function providerName() {
  const forced = String(process.env.LLM_PROVIDER || '').trim().toLowerCase();
  if (PROVIDERS[forced] && process.env[PROVIDERS[forced].key]) return forced;
  if (process.env.ANTHROPIC_API_KEY) return 'anthropic';
  if (process.env.GEMINI_API_KEY) return 'gemini';
  if (process.env.GROQ_API_KEY) return 'groq';
  if (process.env.PERPLEXITY_API_KEY) return 'perplexity';
  return null;
}
const enabled = () => Boolean(providerName());
/** The AI also questions doubtful answers (AI_REVIEW=off turns it off; the rule checks stay). */
const reviewEnabled = () => enabled() && String(process.env.AI_REVIEW || 'on').toLowerCase() !== 'off';

let lastError = null; // shown in Settings so a wrong key or model is easy to spot
function info() {
  const p = providerName();
  if (!p) return { enabled: false, provider: null };
  return {
    enabled: true, provider: p, label: PROVIDERS[p].label, model: PROVIDERS[p].model(),
    endpoint: p === 'perplexity' ? process.env.PERPLEXITY_BASE_URL || PERPLEXITY_URL : p === 'gemini' ? GEMINI_URL : p === 'groq' ? GROQ_URL : API_URL,
    review: reviewEnabled(),
    lastError,
  };
}

/** An error from the AI service, with what to do about it in plain words. */
async function serviceError(name, keyVar, modelVar, res) {
  const body = (await res.text().catch(() => '')).slice(0, 300);
  const hint = /api[_ ]?key[^.]*(not valid|invalid)|API_KEY_INVALID|invalid x-api-key|authentication/i.test(body) || res.status === 401
    ? `the key in ${keyVar} is not valid — copy it again (no quotes or spaces) into server/.env and restart`
    : res.status === 403 ? `the key in ${keyVar} is not allowed to use this service/model`
      : res.status === 404 ? `model not found — check ${modelVar} in server/.env (or remove it to use the default)`
        : res.status === 429 ? 'too many requests or the free quota is used up — wait a minute, or enable billing for the key'
          : res.status >= 500 ? 'the AI service is having a problem — try again in a few minutes' : '';
  return new Error(`${name} API ${res.status}${hint ? ` (${hint})` : ''}: ${body}`);
}

async function callClaude(system, user, maxTokens = 300) {
  const res = await fetch(API_URL, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': process.env.ANTHROPIC_API_KEY,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model: process.env.ANTHROPIC_MODEL || 'claude-sonnet-5-5',
      max_tokens: maxTokens,
      temperature: 0,
      system,
      messages: [{ role: 'user', content: user }],
    }),
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw await serviceError('Claude', 'ANTHROPIC_API_KEY', 'ANTHROPIC_MODEL', res);
  const data = await res.json();
  return (data.content || []).map((b) => b.text || '').join('').trim();
}

/**
 * Perplexity, OpenAI-style chat completions. PERPLEXITY_BASE_URL can point to another Perplexity
 * chat-completions endpoint (for example .../orchestrator/v1/chat/completions with PERPLEXITY_MODEL=perplexity/auto).
 */
async function callPerplexity(system, user, maxTokens) {
  const url = process.env.PERPLEXITY_BASE_URL || PERPLEXITY_URL;
  const legacy = !/\/(orchestrator|router)\//.test(url);
  const body = {
    model: PROVIDERS.perplexity.model(),
    messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
    temperature: 0,
  };
  if (legacy) {
    body.max_tokens = maxTokens;
    body.disable_search = true; // reading an engineer's answer needs no web search
  } else body.max_completion_tokens = maxTokens; // the newer endpoint rejects unknown fields
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${process.env.PERPLEXITY_API_KEY}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw await serviceError('Perplexity', 'PERPLEXITY_API_KEY', 'PERPLEXITY_MODEL', res);
  const data = await res.json();
  const text = data.choices?.[0]?.message?.content || '';
  // drop citation markers [1] and any reasoning block the model may add
  return String(text).replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/\[\d+\]/g, '').trim();
}

/** Gemini (OpenAI-compatible chat completions). Gemini 3 models always think first: leave room for the answer. */
async function callGemini(system, user, maxTokens) {
  const res = await fetch(GEMINI_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${process.env.GEMINI_API_KEY}` },
    body: JSON.stringify({
      model: PROVIDERS.gemini.model(),
      messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
      temperature: 0,
      max_tokens: Math.max(maxTokens, 1024),
      reasoning_effort: process.env.GEMINI_REASONING || 'low',
    }),
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw await serviceError('Gemini', 'GEMINI_API_KEY', 'GEMINI_MODEL', res);
  const data = await res.json();
  return String(data.choices?.[0]?.message?.content || '').replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
}

/**
 * Groq (OpenAI-compatible chat completions). Only parameters the chosen model supports are sent: GPT-OSS models
 * think first (reasoning kept short and not returned), Qwen 3 thinking is switched off, other models get none.
 * The free plan has a small tokens-per-minute limit: on a 429 with a short "retry-after" it waits once and retries.
 */
async function callGroq(system, user, maxTokens) {
  const model = PROVIDERS.groq.model();
  const body = {
    model,
    messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
    temperature: 0,
    max_completion_tokens: Math.max(maxTokens, 1024),
  };
  if (/gpt-oss-(20b|120b)$/i.test(model)) {
    body.reasoning_effort = process.env.GROQ_REASONING || 'low';
    body.include_reasoning = false;
  } else if (/qwen3/i.test(model)) body.reasoning_effort = 'none';
  const send = () => fetch(GROQ_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${process.env.GROQ_API_KEY}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20000),
  });
  let res = await send();
  if (res.status === 429) {
    const wait = Number(res.headers?.get?.('retry-after'));
    if (Number.isFinite(wait) && wait > 0 && wait <= 6) {
      await new Promise((r) => setTimeout(r, wait * 1000));
      res = await send();
    }
  }
  if (!res.ok) throw await serviceError('Groq', 'GROQ_API_KEY', 'GROQ_MODEL', res);
  const data = await res.json();
  return String(data.choices?.[0]?.message?.content || '').replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
}

/** Calls the configured AI service. */
async function callLLM(system, user, maxTokens = 300) {
  const p = providerName();
  try {
    const out = p === 'perplexity' ? await callPerplexity(system, user, maxTokens)
      : p === 'gemini' ? await callGemini(system, user, maxTokens)
        : p === 'groq' ? await callGroq(system, user, maxTokens)
        : await callClaude(system, user, maxTokens);
    lastError = null;
    return out;
  } catch (e) {
    lastError = { at: new Date(), message: e.message };
    throw e;
  }
}

const SCHEMAS = {
  quantity: '{"quantity": number|null, "quantityKind": "daily"|"cumulative"|null, "dailyQuantity": number|null, "cumulativeQuantity": number|null}',
  percent: '{"percent": number|null}',
  count: '{"count": integer|null}',
  date: '{"date": "YYYY-MM-DD"|null}',
  yes_no: '{"yesNo": true|false|null}',
  reason: '{"reasonCategory": "machinery"|"manpower"|"material"|"weather"|"drawing"|"approval"|"payment"|"safety"|"quality"|"other"|null}',
};

function parseJson(text) {
  const body = String(text).replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  const start = body.indexOf('{');
  const end = body.lastIndexOf('}');
  if (start < 0 || end < start) return null;
  try { return JSON.parse(body.slice(start, end + 1)); } catch { return null; }
}

/** Returns raw JSON (to be validated by the caller) or null. */
async function extractStructured(expectation, answer, today = new Date()) {
  if (!enabled() || !answer || !SCHEMAS[expectation.type]) return null;
  const ctx = [];
  if (expectation.unit) ctx.push(`Unit: ${expectation.unit}.`);
  if (expectation.previousQuantity !== undefined && expectation.previousQuantity !== null) ctx.push(`Previously recorded total: ${expectation.previousQuantity}.`);
  if (expectation.totalQuantity) ctx.push(`Total scope: ${expectation.totalQuantity}.`);
  const system = [
    'You extract data from a construction site engineer\'s reply (English, Hindi or Hinglish) for a project-monitoring system.',
    'Reply with ONLY a JSON object matching this schema, no prose:',
    SCHEMAS[expectation.type],
    'Rules: use null when the reply does not clearly state the value. Never guess or calculate values that are not stated.',
    'quantityKind is "daily" when the number is what was done today/in the day, "cumulative" when it is the total so far.',
    `Dates: resolve relative words (today, tomorrow, kal, parso, in 3 days) using today = ${today.toISOString().slice(0, 10)}.`,
  ].join(' ');
  const user = `Question asked: ${expectation.question || ''}\n${ctx.join(' ')}\nEngineer's reply: ${answer}`;
  try {
    return parseJson(await callLLM(system, user, 200));
  } catch (e) {
    log.warn('llm.extract_failed', { provider: providerName(), error: e.message });
    return null;
  }
}

async function normalizeAnswer(question, answer, today = new Date()) {
  if (!enabled() || !answer) return null;
  const system =
    'You convert a construction site engineer\'s reply (English, Hindi or Hinglish) into ONE short plain-English sentence. ' +
    'Keep every fact and do not add any. Write percentages as N%, calendar dates as YYYY-MM-DD, durations as "N days". ' +
    'A date said without a year is in the current year, even if it has already passed: never move it to next year. ' +
    'If the reply means yes or no, start with "Yes," or "No,". If nothing is reported, say "No issue." ' +
    `Today is ${today.toISOString().slice(0, 10)}. Return only the sentence.`;
  try {
    return await callLLM(system, `Question: ${question}\nReply: ${answer}`);
  } catch (e) {
    log.warn('llm.normalize_failed', { provider: providerName(), error: e.message });
    return null;
  }
}

async function phraseQuestion(text, language) {
  if (!enabled() || !['hinglish', 'hindi'].includes(language)) return text;
  const style = language === 'hindi'
    ? 'Rewrite the message in polite, simple spoken Hindi in Devanagari script, keeping common English site terms (piles, shuttering, rig) where engineers use them.'
    : 'Rewrite the message in polite, simple Hinglish (Hindi in Roman script mixed with common English site terms).';
  const system = `${style} Speak as an experienced Indian project manager. Keep all names, numbers, units, dates, bullet points and meaning exactly; add nothing. Return only the rewritten message.`;
  try {
    return await callLLM(system, text, 900);
  } catch (e) {
    log.warn('llm.phrase_failed', { provider: providerName(), error: e.message });
    return text;
  }
}

const VERDICTS = ['ok', 'unclear', 'not_answered', 'contradiction', 'implausible'];
const numbersIn = (t) => (String(t || '').replace(/(\d),(\d)/g, '$1$2').match(/\d+(?:\.\d+)?/g) || []).map(Number);

/**
 * The AI's thinking on one reply, like an experienced project manager: what did the engineer actually say, does it
 * answer the question, and does it make sense against the facts? Returns { verdict, understood, issue, followUp }
 * ('ok' with what was understood, or a follow-up question to ask), or null when the AI is off / failed.
 * The AI never decides or changes a figure; its follow-up may only use numbers already in the question, the reply
 * or the facts.
 */
async function reviewAnswer({ question, answer, facts = [], understood = '', expected = '' }) {
  if (!reviewEnabled() || !answer) return null;
  const system = [
    'You are the thinking step of a site-progress chatbot. A construction site engineer (English, Hindi or Hinglish) replied to the question below.',
    'Think like an experienced Indian project manager, but you never decide or change any figure. Judge the reply:',
    '"unclear" = gibberish, random words, a greeting, or too vague to record (e.g. "hmm", "kuch bhi", "abc", "theek hai" to a question that needs a number or a reason);',
    '"not_answered" = the reply talks about something else and does not answer the question asked;',
    '"contradiction" = the reply contradicts itself or the facts (e.g. work done but no workers or machines, a reason that cannot explain the result, "no progress" but a figure);',
    '"implausible" = a figure far outside what a site can normally do given the facts (e.g. many days of work in one day) — normal day-to-day variation is fine;',
    '"ok" = a real answer to the question. Short but real answers ("20%", "rain", "kal tak", "Ramesh", "not sure", "none") are ok, and so is a reply that answers the question and also gives other site news. When in doubt between ok and a problem, answer "ok".',
    'Engineers often answer in their own way: indirectly, in Hinglish, with a story around it, or with the cause instead of the plain figure. If the reply contains what was asked, or says why it cannot be given, it is "ok" — "unclear" / "not_answered" are only for replies with nothing usable for this question.',
    'A reason why the work could not be done or cannot be done (no area / space / work front available, waiting for material or another trade, "how can we do it when …") IS an answer to a question about quantity, progress or the plan: it means no work, and why. That is "ok" — never ask the same question again.',
    'Likewise, to a "by when?" / date question, a reply that says the date cannot be given yet and what it depends on (e.g. "when we get the area, piling first, then excavation, then PCC", "jab drawing aayegi tab") IS an answer: "ok".',
    'Also write "understood": one short line in English of what the engineer actually said (only their own facts, nothing added).',
    'If not "ok", write "followUp": ONE short, polite question in English that brings the engineer back to the question — ask for the missing answer, or ask them to confirm the figure / explain why it happened. Use only numbers that appear in the facts, the question or the reply. Never invent figures, names or dates.',
    'Reply with ONLY a JSON object: {"verdict": "ok"|"unclear"|"not_answered"|"contradiction"|"implausible", "understood": "<line>", "issue": "<a few words>", "followUp": "<question or empty>"}',
  ].join(' ');
  const user = `Facts:\n${facts.filter(Boolean).join('\n') || '(none)'}\n\nQuestion asked: ${question || ''}${expected ? `\nThe question expects: ${expected}` : ''}\nEngineer's reply: ${answer}${understood ? `\nWhat the system's rules understood: ${understood}` : ''}`;
  try {
    const raw = parseJson(await callLLM(system, user, 300));
    if (!raw || !VERDICTS.includes(raw.verdict)) return null;
    const said = String(raw.understood || '').replace(/\s+/g, ' ').trim().slice(0, 240);
    if (raw.verdict === 'ok') return { verdict: 'ok', understood: said, issue: '', followUp: '' };
    const followUp = String(raw.followUp || '').replace(/\s+/g, ' ').trim();
    // no new numbers: every number in the follow-up must already be in the question, the answer or the facts
    const allowed = new Set(numbersIn(`${question} ${answer} ${facts.join(' ')} ${understood}`));
    const badNumber = numbersIn(followUp).some((x) => !allowed.has(x));
    if (badNumber) log.warn('llm.review_rejected', { reason: 'new number in follow-up', followUp });
    if (badNumber || followUp.length < 10 || followUp.length > 320 || !/\?\s*$/.test(followUp)) {
      // "unclear" / "not answered" still count: the question itself is asked again
      return ['unclear', 'not_answered'].includes(raw.verdict) ? { verdict: raw.verdict, understood: said, issue: String(raw.issue || raw.verdict).slice(0, 120), followUp: '' } : null;
    }
    return { verdict: raw.verdict, understood: said, issue: String(raw.issue || raw.verdict).slice(0, 120), followUp };
  } catch (e) {
    log.warn('llm.review_failed', { provider: providerName(), error: e.message });
    return null;
  }
}

/** Settings → "Test AI connection": one real extraction with a known answer. */
async function testConnection() {
  const p = providerName();
  if (!p) return { ok: false, error: 'No AI key is set. Add GEMINI_API_KEY, GROQ_API_KEY, ANTHROPIC_API_KEY or PERPLEXITY_API_KEY to server/.env and restart the server.' };
  const started = Date.now();
  try {
    const raw = parseJson(await callLLM(
      `Reply with ONLY a JSON object matching this schema, no prose: ${SCHEMAS.quantity}`,
      'Question asked: How many piles were completed today?\nUnit: piles.\nEngineer\'s reply: Aaj humne 15 piles complete kiye',
      200,
    ));
    const ok = Boolean(raw) && Number(raw.quantity ?? raw.dailyQuantity) === 15;
    const base = { provider: PROVIDERS[p].label, model: PROVIDERS[p].model(), result: raw };
    if (!ok) return { ok, ...base, ms: Date.now() - started, error: raw ? 'The service answered, but not with the expected figure (15 piles). Try another model.' : 'The service did not return valid JSON. Try another model.' };
    // the thinking step: a nonsense reply must not be accepted
    let thinking = null;
    if (reviewEnabled()) {
      const r = await reviewAnswer({ question: 'How many piles were completed today?', answer: 'hello ji kuch bhi likh do', facts: ['Activity: Pile installation. Daily target 20 piles.'], expected: 'quantity' });
      thinking = Boolean(r && r.verdict !== 'ok');
      if (!thinking) return { ok: false, ...base, ms: Date.now() - started, error: 'The AI connected, but it accepted a nonsense test answer — try another model (for example a bigger Flash model).' };
    }
    return { ok: true, ...base, thinking, ms: Date.now() - started };
  } catch (e) {
    return { ok: false, provider: PROVIDERS[p].label, model: PROVIDERS[p].model(), ms: Date.now() - started, error: e.message };
  }
}

const KINDS = ['answer', 'partial', 'related', 'unclear', 'unrelated', 'new_topic'];
const TOPICS = ['safety', 'manpower', 'material', 'machinery', 'quality', 'drawing', 'approval', 'payment', 'weather', 'other'];
const MONTH_WORD = /\b(jan(uary)?|feb(ruary)?|mar(ch)?|apr(il)?|may|june?|july?|aug(ust)?|sept?(ember)?|oct(ober)?|nov(ember)?|dec(ember)?)\b/gi;
const monthsIn = (t) => (String(t || '').match(MONTH_WORD) || []).map((m) => m.slice(0, 3).toLowerCase());

/**
 * Understands one reply in the context of the conversation, before the question engine reads it. The reply may come
 * from speech recognition (Indian English, Hindi, Hinglish; accents, noise, broken grammar). Returns
 * { meaning, kind, topic, clarify, fixes } or null (AI off, failed, or its answer did not pass the checks).
 *  - meaning: the reply as clear, simple English with obviously misheard words fixed from the context
 *    ("slap" → "slab"); only the engineer's own facts. It may not contain a number or a month that is not in the
 *    reply, its alternatives or the question — otherwise it is thrown away and the reply is used as said.
 *  - kind: answer | partial (answers part of it) | unclear | unrelated | new_topic (raises something else)
 *  - topic: for new_topic, { category, urgent, summary }
 *  - clarify: one short polite question when the reply is unclear or partial
 */
async function interpretAnswer({ question, answer, alternatives = [], history = [], facts = [], expected = '', via = 'app', language = 'english' }) {
  if (!enabled() || !answer) return null;
  const system = [
    'You are the listening part of a site-progress chatbot that talks with construction site engineers in India like an experienced project manager.',
    via === 'voice' ? 'The reply below came from SPEECH RECOGNITION: words may be misheard (e.g. "slap" for slab, "shattering" for shuttering, "now" for nau = 9, "to" for two), cut off or repeated.' : 'The reply below was typed or spoken; it may have spelling mistakes or broken grammar.',
    'Engineers speak Indian English, Hindi or Hinglish and use site terms (shuttering, reinforcement, sariya, PCC, RCC, slab, column, mistri, helper, bar bender, rig, piles, cum, MT, P&M, STS).',
    'Use the conversation so far to understand what the engineer means. Never invent anything: no number, date, quantity, name or detail that the engineer did not say.',
    'Return ONLY a JSON object with these fields:',
    '"meaning": the reply rewritten as clear, simple English, keeping the engineer\'s own facts and words for figures; fix only words that were obviously misheard given the context; keep dates as said ("tomorrow morning", "next Monday", "12 Dec") without calculating them; keep phrases like "same as yesterday", "not sure", "skip", "all work complete" as they are. Never add a cause, person or condition the reply does not state — do not carry a reason over from earlier in the conversation (if the reply says the area is not vacant, the meaning is about the area, never about labour).',
    '"kind": "answer" (answers the question), "partial" (answers only part of it), "answer" also when the reply says the work CANNOT be done at all and why — e.g. "no area is vacant, how can we do PCC?" or "piling is not finished so excavation cannot start" to "how much PCC / excavation?": that means none, with that reason (meaning: "No <work> possible: <the reason in the reply>."); and to a "by when?" question, a reply that says what the date depends on ("when we get the area, then piling, then PCC") is "answer" too, "related" (does not give the figure / date / yes-no asked for, but says something connected to the question that still leaves it open: a reason for less work, a condition, a problem behind it — e.g. "labour kam aaye" to "how much was done today?"), "unclear" (cannot be understood at all — gibberish or filler; an indirect or roundabout reply in the own words of the engineer is NOT unclear), "unrelated" (small talk, nothing to do with the question or the site), "new_topic" (ONLY when the engineer clearly leaves the question\'s subject for a different site matter, e.g. a safety incident; information connected to the question is "related", not new_topic).',
    '"topic": only for new_topic: {"category": one of ' + TOPICS.map((x) => `"${x}"`).join('|') + ', "urgent": true if a person may be hurt or there is a fire, collapse, electric shock or similar emergency, "summary": a few words}.',
    '"clarify": for unclear, partial or related: ONE short, natural reply in English like a project manager — first a few words showing you understood what they said, then a question that follows on from it and asks only for what is still missing (e.g. "Understood — fewer workers came. Roughly how many cum were done today?"); never ask again for a figure when the reply says the work cannot be done; otherwise "".',
    '"fixes": list of {"heard": "...", "meant": "..."} for misheard words you corrected (may be empty).',
    '"important": true when the reply tells the project office something it needs to know — a figure, quantity, date, progress, a reason or hold-up, a problem, an issue, a shortage, a request, a correction, a safety matter; false when it only greets, thanks, acknowledges ("ok", "haan", "theek hai"), confirms a read-back with yes / no, says "nothing" / "no issue", or is small talk or filler. Only the important replies are kept in the report.',
    '"note": when important, the point as ONE short line of plain English for the report (e.g. "Excavation: fewer workers came today"), using only what the reply says; otherwise "".',
  ].join(' ');
  const convo = history.slice(-10).map((m) => `${m.role === 'ai' ? 'Chatbot' : 'Engineer'}: ${String(m.text || '').replace(/\s+/g, ' ').slice(0, 300)}`).join('\n');
  const user = [
    convo ? `Conversation so far:\n${convo}` : '',
    facts.length ? `Already recorded in this conversation:\n${facts.slice(-12).join('\n')}` : '',
    `Current question: ${question || ''}`,
    expected ? `The question expects: ${expected}` : '',
    `Engineer's reply: ${answer}`,
    alternatives.length ? `Other possible transcripts of the same speech: ${alternatives.slice(0, 3).map((a) => `"${a}"`).join(', ')}` : '',
    `Engineer's usual language: ${language}`,
  ].filter(Boolean).join('\n\n');
  try {
    const raw = parseJson(await callLLM(system, user, 500));
    if (!raw || !KINDS.includes(raw.kind)) return null;
    let meaning = String(raw.meaning || '').replace(/\s+/g, ' ').trim().slice(0, 600);
    // never a new number or month: only what the engineer said (or the question already had)
    const said = `${answer} ${alternatives.join(' ')} ${question || ''}`;
    const spokenNums = numbersIn(require('./spoken').normalize(said, { via }).text);
    const allowed = new Set([...numbersIn(said), ...spokenNums]);
    const allowedMonths = new Set(monthsIn(said));
    const badNumber = numbersIn(meaning).some((x) => !allowed.has(x));
    const badMonth = monthsIn(meaning).some((m) => !allowedMonths.has(m));
    if (badNumber || badMonth) {
      log.warn('llm.interpret_rejected', { reason: badNumber ? 'new number' : 'new month', answer, meaning });
      meaning = '';
    }
    let clarify = String(raw.clarify || '').replace(/\s+/g, ' ').trim();
    if (clarify && (!/\?\s*$/.test(clarify) || clarify.length > 300 || numbersIn(clarify).some((x) => !allowed.has(x)))) clarify = '';
    let topic = null;
    if (raw.kind === 'new_topic' && raw.topic && typeof raw.topic === 'object') {
      const cat = TOPICS.includes(raw.topic.category) ? raw.topic.category : 'other';
      topic = { category: cat, urgent: Boolean(raw.topic.urgent) && cat === 'safety', summary: String(raw.topic.summary || '').slice(0, 160) };
    }
    const fixes = Array.isArray(raw.fixes) ? raw.fixes.filter((f) => f && f.heard && f.meant).slice(0, 8).map((f) => ({ heard: String(f.heard).slice(0, 60), meant: String(f.meant).slice(0, 60) })) : [];
    // the point worth keeping: never with a figure or a month the engineer did not say
    let note = String(raw.note || '').replace(/\s+/g, ' ').trim().slice(0, 200);
    if (note && (numbersIn(note).some((x) => !allowed.has(x)) || monthsIn(note).some((m) => !allowedMonths.has(m)))) note = '';
    const important = typeof raw.important === 'boolean' ? raw.important : null;
    return { meaning: meaning || null, kind: raw.kind, topic, clarify: clarify || null, fixes, important, note: important ? note || null : null };
  } catch (e) {
    log.warn('llm.interpret_failed', { provider: providerName(), error: e.message });
    return null;
  }
}

module.exports = { enabled, reviewEnabled, info, providerName, testConnection, extractStructured, normalizeAnswer, phraseQuestion, reviewAnswer, interpretAnswer, parseJson };
