/**
 * Minimal Express-compatible router used only when the real "express" package is not installed
 * (this sandbox and the browser demo). Supports app/Router use/get/post/put/patch/delete, path
 * params, mounted routers, async-safe next(err), error middleware, json/urlencoded body parsing,
 * and the response helpers Site uses.
 */
const { URLSearchParams } = require('node:url');

function compilePath(path, end) {
  if (path instanceof RegExp) return { re: path, keys: [] };
  const keys = [];
  const src = String(path).replace(/\/+$/, '').replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; });
  return { re: new RegExp(`^${src || ''}${end ? '/?$' : '(?=/|$)'}`, 'i'), keys };
}

function enhanceRes(res) {
  if (res.__enhanced) return res;
  res.__enhanced = true;
  res.status = (code) => { res.statusCode = code; return res; };
  res.set = (k, v) => { res.setHeader(k, v); return res; };
  res.type = (t) => { res.setHeader('Content-Type', t.includes('/') ? t : t === 'json' ? 'application/json' : `text/${t}`); return res; };
  res.json = (obj) => { if (!res.getHeader('Content-Type')) res.setHeader('Content-Type', 'application/json; charset=utf-8'); res.end(JSON.stringify(obj)); return res; };
  res.send = (body) => {
    if (body === undefined || body === null) { res.end(); return res; }
    if (typeof body === 'object' && !(typeof Buffer !== 'undefined' && Buffer.isBuffer(body)) && !(body instanceof Uint8Array)) return res.json(body);
    if (typeof body === 'string' && !res.getHeader('Content-Type')) res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end(body);
    return res;
  };
  res.sendStatus = (code) => { res.statusCode = code; res.end(String(code)); return res; };
  res.sendFile = (p, cb) => { if (cb) cb(new Error('sendFile not supported')); else res.sendStatus(404); };
  return res;
}

function readBody(req) {
  if (req.rawBody !== undefined || typeof req.on !== 'function') return Promise.resolve(req.rawBody);
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function bodyParser(kind, opts = {}) {
  return async (req, res, next) => {
    if (req.body !== undefined && req.__parsed) return next();
    const type = String((req.headers && req.headers['content-type']) || '');
    const wants = kind === 'json' ? type.includes('application/json') : type.includes('application/x-www-form-urlencoded');
    if (!wants) { if (req.body === undefined) req.body = {}; return next(); }
    try {
      const buf = await readBody(req);
      if (opts.verify && buf !== undefined) opts.verify(req, res, buf);
      const text = buf === undefined ? '' : typeof buf === 'string' ? buf : buf.toString('utf8');
      req.body = kind === 'json' ? (text ? JSON.parse(text) : {}) : Object.fromEntries(new URLSearchParams(text));
      req.__parsed = true;
      next();
    } catch (e) {
      e.status = 400;
      next(e);
    }
  };
}

function Router() {
  const stack = [];
  const router = (req, res, next) => router.handle(req, res, next);
  const add = (method, path, fns) => {
    if (typeof path === 'function' || Array.isArray(path)) { fns = [path, ...fns]; path = '/'; }
    for (const fn of fns.flat()) stack.push({ method, ...compilePath(path, method !== null), fn, mount: method === null });
    return router;
  };
  router.use = (path, ...fns) => add(null, path, fns);
  for (const m of ['get', 'post', 'put', 'patch', 'delete']) router[m] = (path, ...fns) => add(m.toUpperCase(), path, fns);
  router.handle = (req, res, done) => {
    let i = 0;
    const baseUrl = req.baseUrl || '';
    const fullPath = req.__path !== undefined ? req.__path : (req.url || '/').split('?')[0];
    const next = (err) => {
      req.baseUrl = baseUrl;
      req.__path = fullPath;
      const layer = stack[i++];
      if (!layer) return done ? done(err) : finalHandler(req, res, err);
      if (layer.method && layer.method !== req.method) return next(err);
      const m = fullPath.match(layer.re);
      if (!m) return next(err);
      const isErr = layer.fn.length === 4;
      if (err && !isErr) return next(err);
      if (!err && isErr) return next();
      req.params = { ...(req.params || {}) };
      layer.keys.forEach((k, j) => { req.params[k] = decodeURIComponent(m[j + 1]); });
      if (layer.mount) {
        req.baseUrl = baseUrl + m[0];
        req.__path = fullPath.slice(m[0].length) || '/';
        if (!req.__path.startsWith('/')) req.__path = `/${req.__path}`;
      }
      try {
        const r = isErr ? layer.fn(err, req, res, next) : layer.fn(req, res, next);
        if (r && typeof r.catch === 'function') r.catch(next);
      } catch (e) { next(e); }
      return undefined;
    };
    next();
  };
  return router;
}

function finalHandler(req, res, err) {
  if (res.headersSent || res.writableEnded) return;
  res.statusCode = err ? err.status || 500 : 404;
  res.end(err ? 'Internal Server Error' : 'Not Found');
}

function express() {
  const router = Router();
  const settings = {};
  const app = (req, res) => app.handle(req, res);
  app.handle = (req, res) => {
    enhanceRes(res);
    req.originalUrl = req.url;
    const [, qs = ''] = (req.url || '').split('?');
    req.query = Object.fromEntries(new URLSearchParams(qs));
    req.get = (h) => req.headers[String(h).toLowerCase()];
    req.__path = undefined;
    router.handle(req, res);
  };
  app.use = (...a) => { router.use(...a); return app; };
  for (const m of ['get', 'post', 'put', 'patch', 'delete']) app[m] = (...a) => { if (m === 'get' && a.length === 1 && typeof a[0] === 'string') return settings[a[0]]; router[m](...a); return app; };
  app.set = (k, v) => { settings[k] = v; return app; };
  return app;
}
express.Router = Router;
express.json = (opts) => bodyParser('json', opts);
express.urlencoded = (opts) => bodyParser('urlencoded', opts);
express.static = () => (req, res, next) => next();
module.exports = express;
