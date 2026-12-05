const mongoose = require('mongoose');

let lastError = null;

/**
 * Connects to MongoDB without crashing the server: if the database is not
 * reachable the API still starts, answers 503 with a clear message, and keeps retrying.
 */
function connectDB(uri) {
  mongoose.set('strictQuery', true);
  const attempt = async () => {
    try {
      await mongoose.connect(uri, { serverSelectionTimeoutMS: 8000 });
      lastError = null;
      console.log(`MongoDB connected: ${mongoose.connection.host}/${mongoose.connection.name}`);
      // an index whose definition changed in an update is rebuilt (activity updates: one per conversation)
      for (const m of ['ProgressUpdate', 'DailyRecord']) {
        try { await require('../models')[m].syncIndexes(); } catch (e) { console.warn(`Index check skipped (${m}): ${e.message}`); }
      }
    } catch (e) {
      lastError = e.message;
      console.error(`MongoDB connection failed (${e.message}). Check MONGO_URI in server/.env. Retrying in 10 seconds…`);
      setTimeout(attempt, 10000);
    }
  };
  mongoose.connection.on('disconnected', () => console.warn('MongoDB disconnected'));
  return attempt();
}

const dbStatus = () => ({ connected: mongoose.connection.readyState === 1, error: lastError });

module.exports = { connectDB, dbStatus };
