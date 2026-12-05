/**
 * Loads the settings file. The right place is server/.env (next to server/package.json); a .env in the project
 * root is read too, so a key put there by mistake still works. server/.env wins where both set the same value.
 */
const fs = require('node:fs');
const path = require('node:path');

const SERVER_ENV = path.join(__dirname, '..', '..', '.env');
const ROOT_ENV = path.join(__dirname, '..', '..', '..', '.env');
const loaded = [];
for (const file of [SERVER_ENV, ROOT_ENV]) {
  if (fs.existsSync(file)) { require('dotenv').config({ path: file }); loaded.push(file); }
}

const AI_KEYS = ['GEMINI_API_KEY', 'GROQ_API_KEY', 'ANTHROPIC_API_KEY', 'PERPLEXITY_API_KEY'];
/** Why the AI is off, in plain words (or null when a key is set). */
function aiProblem() {
  if (AI_KEYS.some((k) => String(process.env[k] || '').trim())) return null;
  if (!loaded.length) return `no settings file found — create ${SERVER_ENV} (copy server/.env.example) and put GEMINI_API_KEY=… in it`;
  const example = path.join(path.dirname(SERVER_ENV), '.env.example');
  if (fs.existsSync(example) && /^\s*(GEMINI|GROQ|ANTHROPIC|PERPLEXITY)_API_KEY\s*=\s*\S+/m.test(fs.readFileSync(example, 'utf8'))) {
    return 'the key is in server/.env.example — that file is only an example; put it in server/.env';
  }
  return `no GEMINI_API_KEY / GROQ_API_KEY / ANTHROPIC_API_KEY / PERPLEXITY_API_KEY in ${loaded.map((f) => path.relative(process.cwd(), f) || f).join(', ')}`;
}

module.exports = { loaded, aiProblem, SERVER_ENV };
