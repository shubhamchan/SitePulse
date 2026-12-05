/**
 * Test harness: runs the real Site server code against an in-memory database.
 * - "mongoose" always resolves to the in-memory implementation (no MongoDB needed)
 * - express, cors, helmet, morgan, express-rate-limit, bcryptjs, jsonwebtoken and socket.io resolve to
 *   small stand-ins ONLY when the real package is not installed (in a normal checkout the real ones are used)
 */
const Module = require('node:module');
const path = require('node:path');

const here = (f) => path.join(__dirname, f);
const map = { mongoose: here('memoryMongoose.js') };
const optional = {
  express: here('miniExpress.js'), cors: here('fakes/passthrough.js'), helmet: here('fakes/passthrough.js'),
  morgan: here('fakes/passthrough.js'), 'express-rate-limit': here('fakes/passthrough.js'),
  bcryptjs: here('fakes/bcryptjs.js'), jsonwebtoken: here('fakes/jsonwebtoken.js'), 'socket.io': here('fakes/socketio.js'),
};
const usingStandIns = [];
for (const [name, file] of Object.entries(optional)) {
  try { require.resolve(name, { paths: [path.join(__dirname, '..', '..')] }); } catch { map[name] = file; usingStandIns.push(name); }
}
const original = Module._resolveFilename;
Module._resolveFilename = function resolve(request, parent, ...rest) {
  if (map[request]) return map[request];
  return original.call(this, request, parent, ...rest);
};
module.exports = { usingStandIns };
