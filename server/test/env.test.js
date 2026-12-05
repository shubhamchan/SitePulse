/** The settings file is found from any folder, and a missing / misplaced key is explained in plain words. */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

test('server/.env is the file that is read; why the AI is off is explained', () => {
  const env = require('../src/config/env');
  assert.equal(env.SERVER_ENV, path.join(__dirname, '..', '.env'));
  const saved = ['GEMINI_API_KEY', 'GROQ_API_KEY', 'ANTHROPIC_API_KEY', 'PERPLEXITY_API_KEY'].map((k) => [k, process.env[k]]);
  saved.forEach(([k]) => delete process.env[k]);
  try {
    assert.match(env.aiProblem(), /GEMINI_API_KEY|settings file|\.env\.example/);
    process.env.GROQ_API_KEY = 'gsk_x';
    assert.equal(env.aiProblem(), null, 'a Groq key alone is enough');
  } finally {
    saved.forEach(([k, v]) => { if (v === undefined) delete process.env[k]; else process.env[k] = v; });
  }
  assert.ok(fs.existsSync(path.join(__dirname, '..', '.env.example')));
});
