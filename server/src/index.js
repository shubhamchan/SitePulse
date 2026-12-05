const env = require('./config/env');
const http = require('node:http');
const { connectDB } = require('./config/db');
const { createApp } = require('./app');
const realtime = require('./realtime');
const { startScheduler } = require('./services/scheduler');
const llm = require('./services/llm');

if (process.env.NODE_ENV === 'production' && !process.env.JWT_SECRET) {
  console.error('JWT_SECRET must be set in production');
  process.exit(1);
}

const PORT = process.env.PORT || 5000;
const server = http.createServer(createApp());
realtime.init(server, process.env.CLIENT_URL);

server.listen(PORT, () => {
  console.log(`Site API on http://localhost:${PORT}`);
  const ai = llm.info();
  if (ai.enabled) console.log(`AI thinking: ${ai.review ? 'ON' : 'OFF (AI_REVIEW=off)'} — ${ai.label}, model ${ai.model}. Every answer is checked before it is noted down.`);
  else console.log(`AI thinking: OFF — ${env.aiProblem()}. Rule checks only. Add the key and restart the server.`);
});
connectDB(process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/site');
startScheduler();
