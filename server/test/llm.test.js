/** AI provider selection and the Perplexity request format (network mocked). */
const test = require('node:test');
const assert = require('node:assert');

const llm = require('../src/services/llm');
const KEYS = ['ANTHROPIC_API_KEY', 'PERPLEXITY_API_KEY', 'GEMINI_API_KEY', 'GEMINI_MODEL', 'GROQ_API_KEY', 'GROQ_MODEL', 'GROQ_REASONING', 'LLM_PROVIDER', 'PERPLEXITY_MODEL', 'PERPLEXITY_BASE_URL'];
const realFetch = global.fetch;
let sent = [];
function mockFetch(reply) {
  sent = [];
  global.fetch = async (url, opts) => {
    sent.push({ url: String(url), headers: opts.headers, body: JSON.parse(opts.body) });
    return reply(String(url), opts);
  };
}
const ok = (content) => ({ ok: true, json: async () => ({ choices: [{ message: { content } }] }) });
test.afterEach(() => { global.fetch = realFetch; KEYS.forEach((k) => delete process.env[k]); });

test('Perplexity key alone: answers are read with Perplexity (no web search, OpenAI-style request)', async () => {
  process.env.PERPLEXITY_API_KEY = 'pplx-test';
  mockFetch(() => ok('Here you go: {"quantity": 15, "quantityKind": "daily", "dailyQuantity": 15, "cumulativeQuantity": null} [1]'));
  assert.equal(llm.providerName(), 'perplexity');
  const raw = await llm.extractStructured({ type: 'quantity', unit: 'piles', question: 'How many piles today?' }, 'aaj 15 piles hue');
  assert.deepEqual(raw, { quantity: 15, quantityKind: 'daily', dailyQuantity: 15, cumulativeQuantity: null });
  const req = sent[0];
  assert.equal(req.url, 'https://api.perplexity.ai/chat/completions');
  assert.equal(req.headers.authorization, 'Bearer pplx-test');
  assert.equal(req.body.model, 'sonar');
  assert.equal(req.body.messages[0].role, 'system');
  assert.equal(req.body.temperature, 0);
  assert.equal(req.body.disable_search, true);
  assert.equal(llm.info().label, 'Perplexity');
});

test('newer Perplexity endpoint: no unknown fields are sent', async () => {
  process.env.PERPLEXITY_API_KEY = 'pplx-test';
  process.env.PERPLEXITY_BASE_URL = 'https://api.perplexity.ai/orchestrator/v1/chat/completions';
  process.env.PERPLEXITY_MODEL = 'perplexity/auto';
  mockFetch(() => ok('{"yesNo": true}'));
  assert.deepEqual(await llm.extractStructured({ type: 'yes_no', question: 'Is the rig working?' }, 'haan chal raha hai'), { yesNo: true });
  assert.equal(sent[0].body.model, 'perplexity/auto');
  assert.equal(sent[0].body.disable_search, undefined);
  assert.equal(sent[0].body.max_tokens, undefined);
  assert.equal(sent[0].body.max_completion_tokens, 200);
});

test('both keys: Claude by default, LLM_PROVIDER=perplexity switches', () => {
  process.env.ANTHROPIC_API_KEY = 'sk-ant';
  process.env.PERPLEXITY_API_KEY = 'pplx';
  assert.equal(llm.providerName(), 'anthropic');
  process.env.LLM_PROVIDER = 'perplexity';
  assert.equal(llm.providerName(), 'perplexity');
});

test('a failing key falls back to the built-in rules and the error is shown in Settings', async () => {
  process.env.PERPLEXITY_API_KEY = 'pplx-wrong';
  mockFetch(() => ({ ok: false, status: 401, text: async () => '{"error":"invalid api key"}' }));
  assert.equal(await llm.extractStructured({ type: 'quantity', question: 'q' }, '15 piles'), null);
  assert.match(llm.info().lastError.message, /Perplexity API 401/);
  const t = await llm.testConnection();
  assert.equal(t.ok, false);
  assert.match(t.error, /401/);
});

test('connection test succeeds with a working service — it understands a figure and refuses a nonsense answer', async () => {
  process.env.PERPLEXITY_API_KEY = 'pplx-test';
  let verdict = 'unclear';
  mockFetch((url, opts) => (/thinking step/.test(opts.body)
    ? ok(JSON.stringify({ verdict, understood: 'a greeting, no number', issue: 'no figure', followUp: 'How many piles were completed today?' }))
    : ok('{"quantity": 15, "quantityKind": "daily", "dailyQuantity": 15, "cumulativeQuantity": null}')));
  let t = await llm.testConnection();
  assert.equal(t.ok, true);
  assert.equal(t.thinking, true);
  assert.equal(t.provider, 'Perplexity');
  verdict = 'ok';
  t = await llm.testConnection();
  assert.equal(t.ok, false);
  assert.match(t.error, /accepted a nonsense test answer/);
});

test('a wrong key or model is explained in plain words', async () => {
  process.env.GEMINI_API_KEY = 'bad';
  mockFetch(() => ({ ok: false, status: 400, text: async () => '{"error":{"message":"API key not valid. Please pass a valid API key.","status":"INVALID_ARGUMENT"}}' }));
  let t = await llm.testConnection();
  assert.match(t.error, /Gemini API 400 \(the key in GEMINI_API_KEY is not valid — copy it again/);
  mockFetch(() => ({ ok: false, status: 404, text: async () => '{"error":{"message":"models/gemini-x is not found"}}' }));
  t = await llm.testConnection();
  assert.match(t.error, /model not found — check GEMINI_MODEL/);
  mockFetch(() => ({ ok: false, status: 429, text: async () => '{"error":{"message":"quota"}}' }));
  t = await llm.testConnection();
  assert.match(t.error, /free quota is used up/);
  delete process.env.GEMINI_API_KEY;
});

test('no key: rules only, and the test explains what to set', async () => {
  assert.equal(llm.enabled(), false);
  assert.match((await llm.testConnection()).error, /PERPLEXITY_API_KEY/);
});

test('Groq key alone: answers are read with Groq (gpt-oss-120b, short hidden reasoning, OpenAI-style request)', async () => {
  process.env.GROQ_API_KEY = 'gsk_test';
  mockFetch(() => ok('{"quantity": 15, "quantityKind": "daily", "dailyQuantity": 15, "cumulativeQuantity": null}'));
  assert.equal(llm.providerName(), 'groq');
  assert.equal(llm.info().label, 'Groq');
  assert.equal(llm.info().model, 'openai/gpt-oss-120b');
  assert.equal(llm.info().endpoint, 'https://api.groq.com/openai/v1/chat/completions');
  const raw = await llm.extractStructured({ type: 'quantity', unit: 'piles', question: 'How many piles today?' }, 'aaj 15 piles hue');
  assert.equal(raw.quantity, 15);
  const req = sent[0];
  assert.equal(req.url, 'https://api.groq.com/openai/v1/chat/completions');
  assert.equal(req.headers.authorization, 'Bearer gsk_test');
  assert.equal(req.body.model, 'openai/gpt-oss-120b');
  assert.equal(req.body.temperature, 0);
  assert.equal(req.body.reasoning_effort, 'low');
  assert.equal(req.body.include_reasoning, false);
  assert.ok(req.body.max_completion_tokens >= 1024);
  assert.equal(req.body.reasoning_format, undefined, 'not supported by GPT-OSS models');
  assert.equal(req.body.max_tokens, undefined);
});

test('Groq with another model: only parameters that model supports are sent', async () => {
  process.env.GROQ_API_KEY = 'gsk_test';
  process.env.GROQ_MODEL = 'llama-3.3-70b-versatile';
  mockFetch(() => ok('{"yesNo": true}'));
  assert.deepEqual(await llm.extractStructured({ type: 'yes_no', question: 'Is the rig working?' }, 'haan'), { yesNo: true });
  assert.equal(sent[0].body.model, 'llama-3.3-70b-versatile');
  assert.equal(sent[0].body.reasoning_effort, undefined);
  assert.equal(sent[0].body.include_reasoning, undefined);
  process.env.GROQ_MODEL = 'qwen/qwen3.8-27b';
  mockFetch(() => ok('<think>hmm</think>{"yesNo": false}'));
  assert.deepEqual(await llm.extractStructured({ type: 'yes_no', question: 'Is the rig working?' }, 'nahi'), { yesNo: false });
  assert.equal(sent[0].body.reasoning_effort, 'none');
});

test('Gemini and Groq keys both set: Gemini is used, LLM_PROVIDER=groq switches to Groq', () => {
  process.env.GEMINI_API_KEY = 'AIza-test';
  process.env.GROQ_API_KEY = 'gsk_test';
  assert.equal(llm.providerName(), 'gemini');
  process.env.LLM_PROVIDER = 'groq';
  assert.equal(llm.providerName(), 'groq');
  process.env.LLM_PROVIDER = 'gemini';
  assert.equal(llm.providerName(), 'gemini');
  delete process.env.GROQ_API_KEY;
  process.env.LLM_PROVIDER = 'groq'; // no Groq key: falls back to the key that exists
  assert.equal(llm.providerName(), 'gemini');
});

test('Groq free-plan limit: a short "retry-after" is waited once; a wrong key is explained', async () => {
  process.env.GROQ_API_KEY = 'gsk_test';
  let calls = 0;
  mockFetch(() => {
    calls += 1;
    return calls === 1
      ? { ok: false, status: 429, headers: new Headers({ 'retry-after': '1' }), text: async () => '{"error":{"message":"Rate limit reached for model in organization on tokens per minute (TPM)"}}' }
      : ok('{"yesNo": true}');
  });
  const t0 = Date.now();
  assert.deepEqual(await llm.extractStructured({ type: 'yes_no', question: 'Is the rig working?' }, 'haan'), { yesNo: true });
  assert.equal(calls, 2);
  assert.ok(Date.now() - t0 >= 900);
  mockFetch(() => ({ ok: false, status: 401, headers: new Headers(), text: async () => '{"error":{"message":"Invalid API Key","type":"invalid_request_error","code":"invalid_api_key"}}' }));
  const t = await llm.testConnection();
  assert.equal(t.ok, false);
  assert.match(t.error, /Groq API 401 \(the key in GROQ_API_KEY is not valid — copy it again/);
});
