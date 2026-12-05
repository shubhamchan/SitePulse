/**
 * `npm run check` — verifies the setup before you start the app:
 * installed packages, .env, and the MongoDB connection.
 */
const env = require('./config/env');
const fs = require('node:fs');
const path = require('node:path');

const ok = (m) => console.log(`  ✔ ${m}`);
const bad = (m) => { console.log(`  ✖ ${m}`); process.exitCode = 1; };

(async () => {
  console.log('\nSite setup check\n');
  const [major] = process.versions.node.split('.').map(Number);
  if (major >= 18) ok(`Node.js ${process.versions.node}`); else bad(`Node.js ${process.versions.node} — version 18 or newer is required`);

  for (const pkg of ['express', 'mongoose', 'bcryptjs', 'jsonwebtoken', 'socket.io', 'helmet', 'express-rate-limit', 'pptxgenjs', 'dotenv', 'cors', 'morgan']) {
    try { require.resolve(pkg); ok(`package ${pkg}`); } catch { bad(`package ${pkg} is missing — run "npm run install:all" in the project folder`); }
  }

  if (fs.existsSync(path.join(__dirname, '..', '.env'))) ok('server/.env found');
  else bad('server/.env not found — copy server/.env.example to server/.env');
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.startsWith('change-me')) console.log('  ! JWT_SECRET is not set to your own value (fine for local testing, required for production)');

  const uri = process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/site';
  try {
    const mongoose = require('mongoose');
    await mongoose.connect(uri, { serverSelectionTimeoutMS: 6000 });
    ok(`MongoDB connected (${mongoose.connection.host}/${mongoose.connection.name})`);
    await mongoose.disconnect();
  } catch (e) {
    bad(`MongoDB not reachable at ${uri.replace(/\/\/([^:]+):[^@]+@/, '//$1:****@')} — ${e.message}`);
    console.log('    Start MongoDB on this computer, or put a MongoDB Atlas connection string in MONGO_URI.');
  }
  // Optional external services (not required to run)
  const info = (on, name, missing) => console.log(`  ${on ? '✔' : '·'} ${name}${on ? '' : ` — optional, not set (${missing})`}`);
  const e = process.env;
  // AI: is a key set, and does it actually work? (one real test request)
  const llm = require('./services/llm');
  const ai = llm.info();
  if (!ai.enabled) {
    console.log(`  · AI thinking — off: ${env.aiProblem()}. The chatbot then uses the rule checks only.`);
  } else {
    const t = await llm.testConnection().catch((err) => ({ ok: false, error: err.message }));
    if (t.ok) ok(`AI thinking — ${ai.label} (${ai.model}) answered the test in ${(t.ms / 1000).toFixed(1)} s${ai.review ? '' : ' · AI_REVIEW=off: answers are not checked'}`);
    else bad(`AI key is set (${ai.label}) but the test failed: ${t.error}`);
  }
  const tw = ['TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'TWILIO_FROM_NUMBER', 'PUBLIC_BASE_URL'].filter((k) => !e[k]);
  info(!tw.length, 'Twilio phone calls', tw.join(', '));
  if (!tw.length && !/^https:\/\//.test(e.PUBLIC_BASE_URL)) console.log('  ! PUBLIC_BASE_URL should be a public https URL so Twilio can reach the webhooks');
  const wa = ['WHATSAPP_TOKEN', 'WHATSAPP_PHONE_NUMBER_ID'].filter((k) => !e[k]);
  info(!wa.length, 'WhatsApp Cloud API', wa.join(', '));
  console.log(process.exitCode ? '\nFix the items marked ✖ and run the check again.\n' : '\nAll good. Run "npm run dev" and open http://localhost:5173\n');
})();
