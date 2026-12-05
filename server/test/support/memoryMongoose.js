/**
 * In-memory stand-in for the parts of Mongoose that Site uses.
 * Lets the real routes and services run in tests (and in the browser demo) without MongoDB.
 * Supports: schemas with defaults / casting / enum, min, max, required validation / unique fields,
 * find / findOne / findById / count / exists / create / insertMany / update* / findOneAndUpdate (upsert) /
 * delete*, query chaining (sort, skip, limit, select incl. "+hidden", populate, lean),
 * filters ($in $nin $ne $exists $gt $gte $lt $lte $or $and, dot paths into arrays, RegExp),
 * updates ($set $push $inc $setOnInsert $unset), aggregate ($match $group $sort $limit).
 */
const crypto = require('node:crypto');

const newId = () => crypto.randomBytes(12).toString('hex');
function ObjectId(v) { return new String(v === undefined || v === null ? newId() : String(v)); } // eslint-disable-line no-new-wrappers
ObjectId.isValid = (v) => /^[a-f0-9]{24}$/i.test(String(v));
const MIXED = Symbol('Mixed');
const isPlain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date) && !(v instanceof String) && !(v instanceof RegExp) && !(typeof Buffer !== 'undefined' && Buffer.isBuffer(v));

/* ---------------- schema compilation ---------------- */
function leafKind(t) {
  if (t === String) return 'string';
  if (t === Number) return 'number';
  if (t === Date) return 'date';
  if (t === Boolean) return 'boolean';
  if (t === ObjectId || t === 'ObjectId') return 'oid';
  if (t === MIXED || t === Object) return 'mixed';
  return 'mixed';
}
function compile(def) {
  if (def instanceof Schema) return def.root;
  if (Array.isArray(def)) return { kind: 'array', of: compile(def[0] === undefined ? MIXED : def[0]) };
  if (typeof def === 'function' || def === MIXED || def === 'ObjectId') return { kind: leafKind(def) };
  if (isPlain(def) && 'type' in def && (typeof def.type === 'function' || Array.isArray(def.type) || def.type === MIXED || def.type === 'ObjectId' || def.type instanceof Schema)) {
    const { type, ...opts } = def;
    if (Array.isArray(type)) return { kind: 'array', of: compile(type[0]), ...opts };
    if (type instanceof Schema) return { ...type.root, ...opts };
    return { kind: leafKind(type), ...opts };
  }
  if (isPlain(def)) {
    const fields = {};
    for (const [k, v] of Object.entries(def)) fields[k] = compile(v);
    return { kind: 'object', fields };
  }
  return { kind: 'mixed' };
}

class Schema {
  constructor(def, opts = {}) {
    this.root = compile(def);
    this.root.fields._id = this.root.fields._id || { kind: 'oid' };
    this.opts = opts;
    this.options = {};
    this.methods = {};
    this.statics = {};
    this.indexes = [];
  }
  index(spec, o) { this.indexes.push([spec, o]); return this; }
  set(k, v) { this.options[k] = v; return this; }
}
Schema.Types = { ObjectId, Mixed: MIXED };

/* ---------------- casting, defaults, validation ---------------- */
class ValidationError extends Error { constructor(msg) { super(msg); this.name = 'ValidationError'; } }

function castLeaf(node, v, path) {
  if (v === undefined || v === null) return v;
  switch (node.kind) {
    case 'string': { let x = typeof v === 'string' ? v : String(v); if (node.trim) x = x.trim(); if (node.lowercase) x = x.toLowerCase(); return x; }
    case 'number': { const x = Number(v); if (Number.isNaN(x)) throw new ValidationError(`${path}: "${v}" is not a number`); return x; }
    case 'date': { const d = v instanceof Date ? new Date(v.getTime()) : new Date(v); if (Number.isNaN(d.getTime())) throw new ValidationError(`${path}: "${v}" is not a date`); return d; }
    case 'boolean': return Boolean(v);
    case 'oid': return String(v._id !== undefined && isPlain(v) ? v._id : v);
    default: return v;
  }
}

function defaultOf(node) {
  if (node.default === undefined) return node.kind === 'array' ? [] : undefined;
  const d = typeof node.default === 'function' ? node.default() : node.default;
  if (node.kind === 'date' && typeof d === 'number') return new Date(d);
  return Array.isArray(d) ? [...d] : d;
}

/** Casts a value against a node, applying defaults for missing fields. */
function cast(node, value, path = '') {
  if (node.kind === 'object') {
    const src = isPlain(value) ? value : value && typeof value === 'object' ? { ...value } : {};
    const out = {};
    for (const [k, child] of Object.entries(node.fields)) {
      const p = path ? `${path}.${k}` : k;
      let v = src[k];
      if (v === undefined) {
        if (k === '_id' && !path.includes('.') && path === '') { out._id = newId(); continue; }
        v = defaultOf(child);
        if (v === undefined && child.kind === 'object') {
          const sub = cast(child, {}, p);
          if (Object.values(sub).some((x) => x !== undefined)) out[k] = sub;
          continue;
        }
        if (v === undefined) continue;
      }
      out[k] = cast(child, v, p);
    }
    // keep unknown keys only for top-level timestamps
    for (const k of ['createdAt', 'updatedAt']) if (src[k] !== undefined && out[k] === undefined) out[k] = src[k] instanceof Date ? src[k] : new Date(src[k]);
    return out;
  }
  if (node.kind === 'array') {
    if (value === undefined || value === null) return value;
    const arr = Array.isArray(value) ? value : [value];
    return arr.map((x, i) => {
      if (node.of.kind === 'object') {
        const sub = cast(node.of, x, `${path}.${i}`);
        if (node.of.fields._id === undefined) sub._id = x && x._id ? String(x._id) : newId();
        return sub;
      }
      return cast(node.of, x, `${path}.${i}`);
    });
  }
  if (node.kind === 'mixed') return value;
  return castLeaf(node, value, path);
}

function validate(node, value, path = '') {
  if (node.kind === 'object') {
    for (const [k, child] of Object.entries(node.fields)) validate(child, value ? value[k] : undefined, path ? `${path}.${k}` : k);
    return;
  }
  if (node.kind === 'array') {
    if (Array.isArray(value) && node.of.kind !== 'mixed') value.forEach((x, i) => validate(node.of, x, `${path}.${i}`));
    return;
  }
  if (node.required && (value === undefined || value === null || value === '')) throw new ValidationError(`Path \`${path}\` is required.`);
  if (value === undefined || value === null) return;
  if (node.enum && !node.enum.includes(value)) throw new ValidationError(`\`${value}\` is not a valid enum value for path \`${path}\`.`);
  if (node.kind === 'number') {
    if (node.min !== undefined && value < node.min) throw new ValidationError(`Path \`${path}\` (${value}) is less than minimum allowed value (${node.min}).`);
    if (node.max !== undefined && value > node.max) throw new ValidationError(`Path \`${path}\` (${value}) is more than maximum allowed value (${node.max}).`);
  }
  if (node.kind === 'string' && node.maxlength !== undefined && value.length > node.maxlength) throw new ValidationError(`Path \`${path}\` is longer than the maximum allowed length (${node.maxlength}).`);
}

function nodeAt(root, path) {
  let node = root;
  for (const part of path.split('.')) {
    if (!node) return null;
    if (node.kind === 'array') node = node.of;
    if (/^\d+$/.test(part)) continue;
    if (node.kind !== 'object') return node.kind === 'mixed' ? node : null;
    node = node.fields[part];
  }
  return node || null;
}

/* ---------------- matching ---------------- */
const norm = (v) => (v instanceof Date ? v.getTime() : v instanceof String ? v.toString() : v);
const asTime = (v) => (v instanceof Date ? v.getTime() : typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(v) ? new Date(v).getTime() : v);
function values(doc, path) {
  let cur = [doc];
  for (const part of path.split('.')) {
    const next = [];
    for (const c of cur) {
      if (c === undefined || c === null) { next.push(undefined); continue; }
      const v = Array.isArray(c) && !/^\d+$/.test(part) ? c.map((x) => (x == null ? undefined : x[part])) : c[part];
      if (Array.isArray(c) && !/^\d+$/.test(part)) next.push(...v); else next.push(v);
    }
    cur = next;
  }
  const flat = [];
  for (const v of cur) if (Array.isArray(v)) { flat.push(v); flat.push(...v); } else flat.push(v);
  return flat;
}
const eq = (a, b) => {
  if (b instanceof RegExp) return typeof a === 'string' && b.test(a);
  if (b === null) return a === null || a === undefined;
  const x = norm(a); const y = norm(b);
  if (x instanceof Date || y instanceof Date) return asTime(x) === asTime(y);
  if (typeof x === 'string' || typeof y === 'string') return String(x) === String(y);
  return x === y;
};
const cmp = (a, b) => { const x = asTime(norm(a)); const y = asTime(norm(b)); if (x === undefined || x === null) return NaN; return x < y ? -1 : x > y ? 1 : 0; };

function condMatch(vals, cond) {
  if (isPlain(cond) && Object.keys(cond).some((k) => k.startsWith('$'))) {
    return Object.entries(cond).every(([op, arg]) => {
      switch (op) {
        case '$in': return vals.some((v) => arg.some((a) => eq(v, a)));
        case '$nin': return !vals.some((v) => arg.some((a) => eq(v, a)));
        case '$ne': return !vals.some((v) => eq(v, arg));
        case '$exists': return arg ? vals.some((v) => v !== undefined) : vals.every((v) => v === undefined);
        case '$gt': return vals.some((v) => cmp(v, arg) > 0);
        case '$gte': return vals.some((v) => cmp(v, arg) >= 0);
        case '$lt': return vals.some((v) => cmp(v, arg) < 0);
        case '$lte': return vals.some((v) => cmp(v, arg) <= 0);
        case '$regex': return vals.some((v) => new RegExp(arg, cond.$options || '').test(v));
        case '$options': return true;
        default: throw new Error(`memoryMongoose: unsupported operator ${op}`);
      }
    });
  }
  return vals.some((v) => eq(v, cond));
}
function matches(doc, filter = {}) {
  return Object.entries(filter || {}).every(([k, cond]) => {
    if (k === '$or') return cond.some((f) => matches(doc, f));
    if (k === '$and') return cond.every((f) => matches(doc, f));
    return condMatch(values(doc, k), cond);
  });
}

/* ---------------- helpers ---------------- */
const clone = (v) => {
  if (v instanceof Date) return new Date(v.getTime());
  if (v instanceof String) return v.toString();
  if (Array.isArray(v)) return v.map(clone);
  if (typeof Buffer !== 'undefined' && Buffer.isBuffer(v)) return Buffer.from(v);
  if (v && typeof v === 'object') { const o = {}; for (const [k, x] of Object.entries(v)) if (typeof x !== 'function') o[k] = clone(x); return o; }
  return v;
};
const getPath = (o, p) => p.split('.').reduce((a, k) => (a == null ? undefined : a[k]), o);
function setPath(o, p, v) {
  const parts = p.split('.');
  let cur = o;
  for (let i = 0; i < parts.length - 1; i++) { if (cur[parts[i]] == null || typeof cur[parts[i]] !== 'object') cur[parts[i]] = {}; cur = cur[parts[i]]; }
  cur[parts[parts.length - 1]] = v;
}
function unsetPath(o, p) { const parts = p.split('.'); const last = parts.pop(); const parent = parts.reduce((a, k) => (a == null ? undefined : a[k]), o); if (parent) delete parent[last]; }

function project(doc, select, root) {
  const hidden = Object.entries(root.fields).filter(([, n]) => n.select === false).map(([k]) => k);
  const out = clone(doc);
  const tokens = (select || '').split(/\s+/).filter(Boolean);
  const plus = tokens.filter((t) => t.startsWith('+')).map((t) => t.slice(1));
  const minus = tokens.filter((t) => t.startsWith('-')).map((t) => t.slice(1));
  const only = tokens.filter((t) => !/^[+-]/.test(t));
  for (const h of hidden) if (!plus.includes(h)) delete out[h];
  for (const m of minus) unsetPath(out, m);
  if (only.length) {
    const kept = { _id: out._id };
    for (const k of only) { const v = getPath(out, k); if (v !== undefined) setPath(kept, k, v); }
    return kept;
  }
  return out;
}
function sortDocs(list, spec) {
  if (!spec) return list;
  const keys = typeof spec === 'string' ? spec.split(/\s+/).filter(Boolean).map((k) => (k.startsWith('-') ? [k.slice(1), -1] : [k, 1])) : Object.entries(spec);
  return [...list].sort((a, b) => {
    for (const [k, dir] of keys) {
      const x = asTime(norm(getPath(a, k))); const y = asTime(norm(getPath(b, k)));
      if (x === y) continue;
      if (x === undefined || x === null) return 1 * dir;
      if (y === undefined || y === null) return -1 * dir;
      return (x < y ? -1 : 1) * dir;
    }
    return 0;
  });
}

/* ---------------- models ---------------- */
const models = {};
const stores = {};

// MongoDB refuses an update in which two operators touch the same field (or a field and its parent):
// "Updating the path 'x' would create a conflict at 'x'". Enforced here so tests catch it.
function checkConflicts(ops, insert) {
  const seen = [];
  for (const [op, body] of Object.entries(ops)) {
    if (!op.startsWith('$') || !body || typeof body !== 'object') continue;
    if (op === '$setOnInsert' && !insert) continue;
    for (const path of Object.keys(body)) {
      const clash = seen.find((x) => x.op !== op && (x.path === path || x.path.startsWith(`${path}.`) || path.startsWith(`${x.path}.`)));
      if (clash) throw Object.assign(new Error(`Updating the path '${path}' would create a conflict at '${clash.path}'`), { code: 40, codeName: 'ConflictingUpdateOperators' });
      seen.push({ op, path });
    }
  }
}

function applyUpdate(doc, update, { insert = false } = {}) {
  const hasOps = Object.keys(update).some((k) => k.startsWith('$'));
  const ops = hasOps ? update : { $set: update };
  checkConflicts(ops, insert);
  if (ops.$set) for (const [k, v] of Object.entries(ops.$set)) setPath(doc, k, clone(v));
  if (insert && ops.$setOnInsert) for (const [k, v] of Object.entries(ops.$setOnInsert)) setPath(doc, k, clone(v));
  if (ops.$unset) for (const k of Object.keys(ops.$unset)) unsetPath(doc, k);
  if (ops.$inc) for (const [k, v] of Object.entries(ops.$inc)) setPath(doc, k, (Number(getPath(doc, k)) || 0) + v);
  if (ops.$push) {
    for (const [k, v] of Object.entries(ops.$push)) {
      const arr = Array.isArray(getPath(doc, k)) ? getPath(doc, k) : [];
      if (isPlain(v) && v.$each) arr.push(...clone(v.$each)); else arr.push(clone(v));
      setPath(doc, k, arr);
    }
  }
}

function model(name, schema) {
  if (models[name]) return models[name];
  const root = schema.root;
  const store = (stores[name] = []);
  const uniques = Object.entries(root.fields).filter(([, n]) => n.unique).map(([k]) => k);
  // compound unique indexes, as MongoDB does them: a missing key counts as null (two nulls collide);
  // a partial index only covers documents matching its filter (equality and $exists supported)
  const compound = schema.indexes.filter(([spec, o]) => o && o.unique && Object.keys(spec).length > 1).map(([spec, o]) => ({ keys: Object.keys(spec), partial: o.partialFilterExpression || null }));
  const inPartial = (doc, f) => !f || Object.entries(f).every(([k, v]) => {
    const val = getPath(doc, k);
    if (isPlain(v) && '$exists' in v) return v.$exists ? val !== undefined : val === undefined;
    return eq(val, v);
  });
  const keyVal = (doc, k) => (getPath(doc, k) == null ? null : getPath(doc, k));
  const timestamps = Boolean(schema.opts.timestamps);

  // like Mongoose's default `minimize: true`: empty objects are not stored (also inside Mixed paths)
  const minimizeOn = schema.opts.minimize !== false;
  const minimize = (o) => {
    for (const k of Object.keys(o)) {
      const v = o[k];
      if (isPlain(v)) { minimize(v); if (!Object.keys(v).length) delete o[k]; }
    }
    return o;
  };
  const finalize = (raw, isNew) => {
    const doc = cast(root, raw);
    if (minimizeOn) minimize(doc);
    if (timestamps) {
      const now = new Date();
      if (isNew && !doc.createdAt) doc.createdAt = now;
      doc.updatedAt = isNew && raw.updatedAt ? new Date(raw.updatedAt) : now;
    }
    validate(root, doc);
    for (const u of uniques) {
      if (doc[u] === undefined || doc[u] === null) continue;
      if (store.some((d) => d._id !== doc._id && eq(d[u], doc[u]))) {
        throw Object.assign(new Error(`E11000 duplicate key error collection: ${name} index: ${u}_1`), { code: 11000, keyValue: { [u]: doc[u] } });
      }
    }
    for (const { keys, partial } of compound) {
      if (!inPartial(doc, partial)) continue;
      if (store.some((d) => d._id !== doc._id && inPartial(d, partial) && keys.every((k) => eq(keyVal(d, k), keyVal(doc, k))))) {
        throw Object.assign(new Error(`E11000 duplicate key error collection: ${name} index: ${keys.join('_1_')}_1`), { code: 11000 });
      }
    }
    return doc;
  };
  const write = (doc) => {
    const i = store.findIndex((d) => d._id === doc._id);
    if (i >= 0) store[i] = doc; else store.push(doc);
  };

  class Doc {
    constructor(data) { Object.assign(this, data); }
    async save() {
      const doc = finalize(clone({ ...this }), !store.some((d) => d._id === this._id));
      write(doc);
      Object.assign(this, clone(doc));
      return this;
    }
    toObject() { return clone({ ...this }); }
    toJSON() {
      const ret = clone({ ...this });
      const t = schema.options.toJSON && schema.options.toJSON.transform;
      return t ? t(this, ret) || ret : ret;
    }
    markModified() {}
    get id() { return String(this._id); }
  }

  async function populateDocs(docs, pops) {
    for (const [path, sel] of pops) {
      const node = nodeAt(root, path);
      const ref = node && (node.ref || (node.of && node.of.ref));
      const M = ref && models[ref];
      if (!M) continue;
      for (const d of docs) {
        const v = getPath(d, path);
        if (v === undefined || v === null) continue;
        const fetchOne = (id) => { const found = stores[ref].find((x) => x._id === String(id)); return found ? project(found, sel, models[ref].schema.root) : null; };
        setPath(d, path, Array.isArray(v) ? v.map(fetchOne).filter(Boolean) : fetchOne(v));
      }
    }
  }

  class Query {
    constructor(exec) { this._exec = exec; this._sort = null; this._limit = null; this._skip = 0; this._select = ''; this._pop = []; this._lean = false; }
    sort(s) { this._sort = s; return this; }
    limit(n) { this._limit = n; return this; }
    skip(n) { this._skip = n; return this; }
    select(s) { this._select = `${this._select} ${typeof s === 'string' ? s : Object.entries(s).map(([k, v]) => (v ? k : `-${k}`)).join(' ')}`; return this; }
    populate(path, sel) { if (Array.isArray(path)) path.forEach((p) => this._pop.push([p, sel])); else this._pop.push([typeof path === 'object' ? path.path : path, typeof path === 'object' ? path.select : sel]); return this; }
    lean() { this._lean = true; return this; }
    exec() { return this.then((x) => x); }
    then(res, rej) { return this._run().then(res, rej); }
    catch(rej) { return this._run().catch(rej); }
    async _run() {
      const r = await this._exec(this);
      if (r === null || r === undefined || typeof r !== 'object' || r.__raw) return r && r.__raw ? r.value : r;
      const many = Array.isArray(r);
      let list = many ? r : [r];
      if (many) {
        list = sortDocs(list, this._sort);
        if (this._skip) list = list.slice(this._skip);
        if (this._limit) list = list.slice(0, this._limit);
      }
      list = list.map((d) => project(d, this._select, root));
      await populateDocs(list, this._pop);
      const outList = this._lean ? list : list.map((d) => new Doc(d));
      return many ? outList : outList[0];
    }
  }
  const raw = (value) => ({ __raw: true, value });
  const find = (filter) => store.filter((d) => matches(d, filter));

  const M = {
    modelName: name,
    schema,
    find: (filter = {}) => new Query(() => find(filter)),
    findOne: (filter = {}) => new Query((q) => { const l = sortDocs(find(filter), q._sort); return l[0] || null; }),
    findById: (id) => new Query(() => store.find((d) => d._id === String(id)) || null),
    countDocuments: (filter = {}) => new Query(() => raw(find(filter).length)),
    exists: (filter = {}) => new Query(() => { const d = find(filter)[0]; return raw(d ? { _id: d._id } : null); }),
    async create(data) {
      if (Array.isArray(data)) return Promise.all(data.map((d) => M.create(d)));
      const doc = finalize(clone(data), true);
      write(doc);
      return new Doc(clone(doc));
    },
    async insertMany(list) { return Promise.all(list.map((d) => M.create(d))); },
    findOneAndUpdate: (filter, update, opts = {}) => new Query(() => {
      let doc = find(filter)[0];
      let isNew = false;
      if (!doc) {
        if (!opts.upsert) return null;
        isNew = true;
        doc = {};
        for (const [k, v] of Object.entries(filter)) if (!k.startsWith('$') && !isPlain(v)) setPath(doc, k, v);
      }
      const before = clone(doc);
      const work = clone(doc);
      applyUpdate(work, update, { insert: isNew });
      const saved = finalize(work, isNew);
      write(saved);
      return opts.new || opts.returnDocument === 'after' ? saved : isNew ? null : before;
    }),
    findByIdAndUpdate: (id, update, opts) => M.findOneAndUpdate({ _id: String(id) }, update, opts),
    async updateOne(filter, update, opts = {}) {
      const doc = find(filter)[0];
      if (!doc) {
        if (!opts.upsert) return { matchedCount: 0, modifiedCount: 0 };
        await M.findOneAndUpdate(filter, update, { upsert: true });
        return { matchedCount: 0, modifiedCount: 0, upsertedCount: 1 };
      }
      const work = clone(doc);
      applyUpdate(work, update);
      write(finalize(work, false));
      return { matchedCount: 1, modifiedCount: 1 };
    },
    async updateMany(filter, update) {
      const docs = find(filter);
      for (const d of docs) { const w = clone(d); applyUpdate(w, update); write(finalize(w, false)); }
      return { matchedCount: docs.length, modifiedCount: docs.length };
    },
    async deleteMany(filter = {}) { const keep = store.filter((d) => !matches(d, filter)); const n = store.length - keep.length; store.splice(0, store.length, ...keep); return { deletedCount: n }; },
    async deleteOne(filter = {}) { const i = store.findIndex((d) => matches(d, filter)); if (i >= 0) store.splice(i, 1); return { deletedCount: i >= 0 ? 1 : 0 }; },
    findByIdAndDelete: (id) => new Query(() => { const i = store.findIndex((d) => d._id === String(id)); return i >= 0 ? store.splice(i, 1)[0] : null; }),
    async aggregate(pipeline) { return aggregate(store, pipeline); },
    async syncIndexes() {},
    _store: store,
  };
  models[name] = M;
  return M;
}

/* ---------------- aggregation ---------------- */
function evalExpr(doc, e) {
  if (typeof e === 'string' && e === '$$ROOT') return clone(doc);
  if (typeof e === 'string' && e.startsWith('$')) return getPath(doc, e.slice(1));
  if (isPlain(e)) {
    if (e.$cond) { const [c, a, b] = e.$cond; return evalExpr(doc, c) ? evalExpr(doc, a) : evalExpr(doc, b); }
    if (e.$eq) { const [a, b] = e.$eq; return eq(evalExpr(doc, a), evalExpr(doc, b)); }
    if (e.$ne) { const [a, b] = e.$ne; return !eq(evalExpr(doc, a), evalExpr(doc, b)); }
  }
  return e;
}
function aggregate(store, pipeline) {
  let list = store.map(clone);
  for (const stage of pipeline) {
    const [op, arg] = Object.entries(stage)[0];
    if (op === '$match') list = list.filter((d) => matches(d, arg));
    else if (op === '$sort') list = sortDocs(list, arg);
    else if (op === '$limit') list = list.slice(0, arg);
    else if (op === '$group') {
      const groups = new Map();
      for (const d of list) {
        const key = arg._id === null ? null : evalExpr(d, arg._id);
        const k = JSON.stringify(norm(key) ?? null);
        if (!groups.has(k)) groups.set(k, { _id: key, __docs: [] });
        groups.get(k).__docs.push(d);
      }
      list = [...groups.values()].map((g) => {
        const out = { _id: g._id };
        for (const [field, acc] of Object.entries(arg)) {
          if (field === '_id') continue;
          const [aop, aexpr] = Object.entries(acc)[0];
          const vals = g.__docs.map((d) => evalExpr(d, aexpr));
          const nums = vals.filter((v) => typeof v === 'number');
          if (aop === '$sum') out[field] = vals.reduce((s, v) => s + (typeof v === 'number' ? v : 0), 0);
          else if (aop === '$avg') out[field] = nums.length ? nums.reduce((s, v) => s + v, 0) / nums.length : null;
          else if (aop === '$max') out[field] = vals.filter((v) => v != null).reduce((m, v) => (m === undefined || cmp(v, m) > 0 ? v : m), undefined) ?? null;
          else if (aop === '$min') out[field] = vals.filter((v) => v != null).reduce((m, v) => (m === undefined || cmp(v, m) < 0 ? v : m), undefined) ?? null;
          else if (aop === '$first') out[field] = vals[0];
          else if (aop === '$last') out[field] = vals[vals.length - 1];
          else throw new Error(`memoryMongoose: unsupported accumulator ${aop}`);
        }
        return out;
      });
    } else throw new Error(`memoryMongoose: unsupported stage ${op}`);
  }
  return list;
}

const connection = { readyState: 1, host: 'memory', name: 'site', on() {}, once() {} };
const mongoose = {
  Schema, Types: { ObjectId }, model, models, connection,
  set() {}, async connect() { connection.readyState = 1; return mongoose; }, async disconnect() {},
  /** test helper: empty every collection */
  _reset() { for (const s of Object.values(stores)) s.splice(0, s.length); },
  _stores: stores,
};
module.exports = mongoose;
