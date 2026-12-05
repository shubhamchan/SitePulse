/**
 * Parsing of the daily site checklist answers (English + common Hinglish / Hindi).
 * Pure functions. Every parser returns only what the engineer actually said: a value that was
 * not said is left out (undefined), never guessed.
 */
const X = require('./extractor');
const F = require('../config/formulas');

const D = F.DEFAULTS;
const WORD_NUM = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13,
  fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50,
  zero: 0, ek: 1, teen: 3, char: 4, chaar: 4, paanch: 5, panch: 5, chhe: 6, saat: 7, aath: 8, nau: 9, das: 10, gyarah: 11, barah: 12,
  pandrah: 15, bees: 20, pachees: 25, tees: 30, chalis: 40, pachas: 50,
};
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Normalised text with number words turned into digits (positions are within this string). */
function prep(text) {
  let x = X.normalizeText(text);
  x = x.replace(new RegExp(`\\b(${Object.keys(WORD_NUM).join('|')})\\b`, 'g'), (w) => String(WORD_NUM[w]));
  x = x.replace(/(\d),(?=\d{2,3}\b)/g, '$1'); // 1,20,000 -> 120000
  return x;
}
/** Numbers with their position. Skips dates like 20/11 and numbers glued to letters (e.g. "p5"). */
function numbers(x) {
  const out = [];
  const re = /(?<![a-z\d.])(\d+(?:\.\d+)?)(?![\d])/g;
  let m;
  while ((m = re.exec(x))) {
    const after = x.slice(m.index + m[0].length, m.index + m[0].length + 4);
    const before = x.slice(Math.max(0, m.index - 2), m.index);
    if (/^\s*[/-]\s*\d/.test(after) && !/^\s*\/\s*\d+\s*\//.test(x.slice(m.index + m[0].length))) {
      // "20/11" is a date unless it is an a/b/c triple (handled by callers)
      if (!/\d\s*\/\s*\d+\s*\/\s*\d/.test(x.slice(m.index, m.index + 14))) continue;
    }
    if (/\d\s*[/-]\s*$/.test(before)) continue;
    out.push({ value: Number(m[1]), index: m.index, end: m.index + m[0].length });
  }
  return out;
}
/** "no requests", "zero PO", "koi delivery nahi": a zero at the label. */
function zeros(x, labels) {
  const out = [];
  for (const [key, re] of labels) {
    const g = new RegExp(`\\b(no|zero|nil|koi)\\s+(${re.source})`, 'g');
    let m;
    while ((m = g.exec(x))) out.push({ value: 0, index: m.index, end: m.index + m[1].length, forKey: key });
  }
  return out;
}

/**
 * Pair numbers with labels ("6 raised 5 approved", "raised 6, approved 5"). The text's dominant
 * orientation (number→label or label→number) is used first. Returns { values, rest }.
 */
function labelled(x, labels, { maxGap = 22, keep } = {}) {
  const nums = keep ? numbers(x).filter(keep) : numbers(x);
  const z = zeros(x, labels);
  const hits = [];
  for (const [key, re] of labels) {
    const g = new RegExp(`\\b(?:${re.source})`, 'g');
    let m;
    while ((m = g.exec(x))) hits.push({ key, index: m.index, end: m.index + m[0].length });
  }
  const values = {};
  for (const zz of z) if (values[zz.forKey] === undefined) values[zz.forKey] = 0;
  const gapAfter = (n, h) => (h.index >= n.end ? x.slice(n.end, h.index) : null); // number then label
  const gapBefore = (n, h) => (n.index >= h.end ? x.slice(h.end, n.index) : null); // label then number
  const clean = (g) => g != null && !/\d/.test(g) && g.length <= maxGap;
  let after = 0;
  let before = 0;
  for (const n of nums) {
    if (hits.some((h) => { const g = gapAfter(n, h); return g != null && g.trim().length <= 3 && !/\d/.test(g); })) after += 1;
    if (hits.some((h) => { const g = gapBefore(n, h); return g != null && /^[\s:=\-–]*(of|is|was|were|hai|the)?[\s:=\-–]*$/.test(g); })) before += 1;
  }
  const order = after >= before ? ['after', 'before'] : ['before', 'after'];
  const usedN = new Set();
  const usedK = new Set(Object.keys(values));
  for (const dir of order) {
    const pairs = [];
    for (const n of nums) {
      for (const h of hits) {
        const g = dir === 'after' ? gapAfter(n, h) : gapBefore(n, h);
        if (clean(g)) pairs.push({ n, h, d: g.trim().length });
      }
    }
    pairs.sort((a, b) => a.d - b.d);
    for (const p of pairs) {
      if (usedN.has(p.n) || usedK.has(p.h.key)) continue;
      usedN.add(p.n);
      usedK.add(p.h.key);
      values[p.h.key] = p.n.value;
    }
  }
  return { values, rest: nums.filter((n) => !usedN.has(n)) };
}

const hasNumber = (t) => numbers(prep(t)).length > 0;
const NOTHING_RE = /^\s*(no|nope|nahi|nahin|none|nil|nothing|zero|0|koi nahi|kuch nahi|na)\b/;
const isNone = (t) => NOTHING_RE.test(prep(t)) && !hasNumber(t.replace(/^\s*0\b/, ''));
const SAME_RE = /\b(same( as)? (yesterday|kal|before|previous|last time)|same|wahi|vahi|waise hi|jaise kal|kal jaisa|kal jaise|no change)\b/;
const isSame = (t) => SAME_RE.test(prep(t));
const ALL_WORKING_RE = /\b(all (are )?(working|running|operational|ok|fine)|sab (chalu|chal rahe|chal rahi|working|theek|thik)|no breakdowns?|koi breakdown nahi)\b/;

/* ---------------- piling ---------------- */
function piles(text, { free = false } = {}) {
  const x = prep(text);
  const out = {};
  const pilesWord = '(?:nos?\\.? )?(?:piles?|pile nos|pilings?)';
  const cum = x.match(new RegExp(`\\b(?:total|cumulative|cuml\\.?|till date|to date|so far|ab tak|abhi tak|overall)\\D{0,14}?(\\d+)`)) ||
    x.match(new RegExp(`(\\d+)\\s*(?:${pilesWord}\\s*)?(?:in total|total|so far|till date|to date|cumulative|ab tak)`));
  if (cum) out.piles_cumulative = Number(cum[1]);
  const rig = x.match(/(\d+)\s*(?:piling )?rigs?\b(?! nos)/) || x.match(/\brigs?\s*(?:working|chalu)?\s*[:=-]?\s*(\d+)/);
  const rigWorking = x.match(/(\d+)\s*(?:piling )?rigs?\s*(?:were |are )?(?:working|running|chalu|operational)/);
  if (rigWorking) out.rigs_working = Number(rigWorking[1]);
  else if (rig && !/breakdown|kharab|down/.test(x.slice(x.indexOf(rig[0]), x.indexOf(rig[0]) + rig[0].length + 12))) out.rigs_working = Number(rig[1]);
  const today = x.match(new RegExp(`(\\d+)\\s*${pilesWord}\\s*(?:today|aaj|done|completed|ho gaye|ho gayi|bane|cast|bored)?`)) ;
  if (today && (!cum || Number(today[1]) !== out.piles_cumulative || /today|aaj/.test(x))) {
    const before = x.slice(Math.max(0, today.index - 14), today.index);
    if (!/total|cumulative|ab tak|so far/.test(before)) out.piles_today = Number(today[1]);
  }
  if (!free && out.piles_today === undefined) {
    // a direct answer to "how many piles today?": "4", "4 today, total 182"
    const q = X.extractQuantity(text);
    if (q) {
      if (q.daily != null) out.piles_today = q.daily;
      else if (q.kind !== 'cumulative' && !(cum && q.value === out.piles_cumulative) && !(out.rigs_working != null && q.value === out.rigs_working && numbers(x).length === 1)) out.piles_today = q.value;
    }
    if (/^\s*(no|none|nil|zero|0|koi nahi)\b.*\b(piles?|today|aaj)?/.test(x) && out.piles_today === undefined && !numbers(x).length) out.piles_today = 0;
  }
  return out;
}

/* ---------------- concrete ---------------- */
const ELEMENTS = [
  ['pile cap', /pile ?caps?/], ['pile', /piles?|piling/], ['raft', /raft|mat foundation/], ['footing', /footings?|foundations?/],
  ['column', /columns?|cols?|coloumns?/], ['beam', /beams?/], ['slab', /slabs?|roof/], ['wall', /(?:shear |retaining |lift )?walls?/],
  ['staircase', /stair ?cases?|stairs?|seedhi/], ['other', /pcc|plinth|misc|others?/],
];
const VOL = '(?:cum|cu\\.? ?m|m3|m³|cubic(?: met(?:er|re)s?)?|cmt|cbm)';
const blank = (re) => (t) => t.replace(re, (m) => ' '.repeat(m.length));
function concrete(text, { free = false } = {}) {
  const x = prep(text);
  if (/\b(no|nil|zero|koi) (concrete|concreting|pour(ing)?|casting)\b|\bconcrete (nahi|nil|none)\b/.test(x) && !new RegExp(`\\d+\\s*${VOL}`).test(x)) return { items: [] };
  if (!free && isNone(text)) return { items: [] };
  // numbers that carry a volume unit (in a free-text update only those count as concrete)
  const unitRe = new RegExp(`(\\d+(?:\\.\\d+)?)\\s*${VOL}`, 'g');
  const withUnit = new Set();
  let m;
  while ((m = unitRe.exec(x))) withUnit.add(m.index);
  if (free && !withUnit.size) return null;
  // "slab 7" / "floor 9" name a slab, they are not volumes (when a casting word or another volume is present)
  const ids = new RegExp(`\\b(slab|floor|level)\\s*(no\\.?|number|#)?\\s*\\d+(?!\\s*(\\.\\d+)?\\s*${VOL})`, 'g');
  const namesSlab = /\b(cast|casting|casted|poured|completed|done|ho gaya|ho gayi|dhal)\b/.test(x) || withUnit.size > 0;
  const x0 = x;
  // units and filler words are transparent when pairing numbers with elements ("pile concrete 38 cum")
  const y = [ids, new RegExp(`\\b${VOL}`, 'g'), /\b(concrete|concreting|poured|pour|pouring|casting|cast|of|for|in|ka|ki|ke|today|aaj|done|hua|hui)\b/g]
    .reduce((t, re) => (re === ids ? (namesSlab ? t.replace(ids, (m) => m.replace(/\d/g, ' ')) : t) : blank(re)(t)), x0);
  const isCount = (n) => /^\s*(piles?|nos|rigs?|workers|labou?rs?|days?|hours?|hrs?)\b/.test(x.slice(n.end)) || /\b(total|cumulative|ab tak)\s*$/.test(x.slice(0, n.index));
  const keep = free ? (n) => withUnit.has(n.index) : (n) => withUnit.has(n.index) || !isCount(n);
  const labels = ELEMENTS.map(([name, re]) => [name, re]);
  const { values, rest } = labelled(y, labels, { maxGap: 26, keep });
  const items = Object.entries(values).map(([element, qty]) => ({ element, qty_m3: qty }));
  const pending = rest.map((n) => n.value);
  if (free && !items.length) return null;
  if (!items.length && !pending.length) return null;
  return { items, pending };
}

/* ---------------- slab ---------------- */
function slab(text, { free = false } = {}) {
  const x = prep(text);
  const out = {};
  const no = x.match(/\bslab\s*(?:no\.?|number|#)?\s*(\d+)\b/) || x.match(/\b(\d+)(?:st|nd|rd|th)?\s*(?:floor\s*)?slab\b/) || (free ? null : x.match(/\b(?:floor|level)\s*(\d+)\b/));
  if (no) out.slab_no = Number(no[1]);
  const area = x.match(/(\d+(?:\.\d+)?)\s*(?:sq\.? ?m(?:tr|eters?|etres?)?|sqm|m2|m²|square met(?:er|re)s?)/);
  if (area) out.area_m2 = Number(area[1]);
  const castWords = /\b(cast|casted|casting (done|completed|finished|ho gaya|ho gayi)|poured|concreting (done|completed|ho gaya|ho gayi)|completed|done|ho gaya|ho gayi|dal gaya|dal gayi|dhal gaya|dhala)\b/;
  if (out.slab_no != null && castWords.test(x) && !/\b(not|nahi|na)\b/.test(x)) out.cast = true;
  if (/\bno slab\b|\bslab (not|nahi|na)\b|\bno casting\b|\bslab cast(ing)? nahi\b/.test(x)) out.cast = false;
  if (!free && out.cast === undefined) {
    const yn = X.yesNo(text);
    if (yn !== null) out.cast = yn;
  }
  return Object.keys(out).length ? out : null;
}

/* ---------------- labour by trade ---------------- */
/*
 * Trade names are replaced by one token per trade first (longest names first), so "tile mason" is a tile fixer
 * and not a mason. A name two trades share ("fitter") goes to the trade of the engineer's work (prefer), else
 * to the first trade in the list (bar bender).
 */
const tradeToken = (i) => `zq${String.fromCharCode(97 + Math.floor(i / 26))}${String.fromCharCode(97 + (i % 26))}q`;
function tradeText(x, prefer = []) {
  const rank = (k) => { const i = prefer.indexOf(k); return i < 0 ? prefer.length + D.trades.findIndex((t) => t.key === k) : i; };
  const words = D.trades.flatMap((t, i) => t.words.map((w) => ({ w, i, key: t.key })))
    .sort((a, b) => b.w.length - a.w.length || rank(a.key) - rank(b.key));
  let out = x;
  const seen = new Set();
  for (const { w, i } of words) {
    if (seen.has(w)) continue;
    seen.add(w);
    out = out.replace(new RegExp(`\\b${esc(w)}(?:s|es)?\\b`, 'g'), ` ${tradeToken(i)} `);
  }
  return out.replace(/ {2,}/g, ' ');
}
const tradeLabels = () => D.trades.map((t, i) => [t.key, new RegExp(tradeToken(i))]);
function labour(text, { prefer = [] } = {}) {
  const x = tradeText(prep(text), prefer);
  const { values, rest } = labelled(x, tradeLabels());
  const total = x.match(/\b(?:total|kul)\D{0,10}(\d+)|(\d+)\s*(?:total|in total)\b/);
  return { trades: values, unassigned: rest.map((n) => n.value), total: total ? Number(total[1] || total[2]) : null };
}

/* ---------------- plant & machinery ---------------- */
/** types: the equipment names to look for (default: the standard site equipment, not the finishing / services list). */
const pmPatterns = (types) => D.pmTypes
  .filter((t) => (types ? types.includes(t.type) : !t.extra))
  .flatMap((t) => [t.type.toLowerCase(), ...t.words].map((w) => ({ type: t.type, w })))
  .sort((a, b) => b.w.length - a.w.length);
const STATUS_LABELS = [
  ['breakdown', /breakdown|break ?down|broken|kharab|under repair|under maintenance|not working|down|idle|band/],
  ['working', /working|running|operational|chalu|in use|chal rahe|chal rahi/],
  ['on_site', /on ?site|at site|available|site (?:par|pe)|mobili[sz]ed|deployed|present|total/],
];
function pm(text, { known = [], free = false, types = null } = {}) {
  const x = prep(text).replace(/\bnot working\b/g, 'breakdown');
  // equipment mentions (longest names first, no overlaps)
  const mentions = [];
  for (const p of [...pmPatterns(types), ...known.map((k) => ({ type: k, w: k.toLowerCase() }))]) {
    const g = new RegExp(`\\b${esc(p.w)}(?:s|es)?\\b`, 'g');
    let m;
    while ((m = g.exec(x))) if (!mentions.some((e) => m.index < e.end && m.index + m[0].length > e.index)) mentions.push({ type: p.type, index: m.index, end: m.index + m[0].length });
  }
  mentions.sort((a, b) => a.index - b.index);
  if (!mentions.length) return null;
  // clauses: split on ; and newlines, and on commas / "and" when the next part names another equipment
  const parts = x.split(/[;\n]|,|\.\s|\band\b|\baur\b/).map((s) => s.trim()).filter(Boolean);
  const groups = [];
  let cur = null;
  let offset = 0;
  for (const part of parts) {
    const at = x.indexOf(part, offset);
    offset = at + part.length;
    const ms = mentions.filter((mm) => mm.index >= at && mm.index < at + part.length);
    if (ms.length) {
      // words before the first name belong to the previous equipment ("…, 1 breakdown. excavator 2"),
      // except a bare count right before the name ("2 rigs working")
      const pre = x.slice(at, ms[0].index);
      const countFirst = /^\s*\d+\s*$/.test(pre);
      if (cur && ms[0].index > at && !countFirst) cur.text += ` , ${pre}`;
      for (let i = 0; i < ms.length; i++) {
        const segEnd = i + 1 < ms.length ? ms[i + 1].index : at + part.length;
        const segStart = i === 0 && (!cur || countFirst) ? at : ms[i].index;
        cur = { type: ms[i].type, text: x.slice(segStart, segEnd) };
        groups.push(cur);
      }
    } else if (cur) cur.text += ` , ${part}`;
  }
  const allWorking = ALL_WORKING_RE.test(x);
  const valuesOf = (text, type) => {
    const t = ` ${text} `;
    const v = {};
    const triple = t.match(/(\d+)\s*\/\s*(\d+)\s*\/\s*(\d+)/);
    const names = pmPatterns().filter((p) => p.type === type).map((p) => esc(p.w)).join('|');
    if (triple) { v.on_site = +triple[1]; v.working = +triple[2]; v.breakdown = +triple[3]; } else {
      const { values, rest } = labelled(t.replace(new RegExp(`\\b(${names})(s|es)?\\b`, 'g'), (m) => ' '.repeat(m.length)), STATUS_LABELS);
      Object.assign(v, values);
      // a lone number is the count on site ("excavator 2", "3 rigs"); in a free-text update only "3 rigs",
      // because "rig 3" names a machine rather than counting them
      if (v.on_site === undefined && rest.length && (!free || new RegExp(`(^|\\s)${rest[0].value}\\s+(${names})`).test(t))) v.on_site = rest[0].value;
      if (free && v.breakdown !== undefined && new RegExp(`\\b(${names})\\s+${v.breakdown}\\s+(breakdown|kharab|down)`).test(t)) delete v.breakdown; // "rig 3 breakdown" = machine no. 3
      if (/\b(none|nil|no|not on site|nahi hai)\b/.test(t) && v.on_site === undefined && !numbers(t).length) v.on_site = 0;
    }
    return { v, t };
  };
  // per equipment, the mention that says the most (several mentions of one machine are common in free text)
  const best = new Map();
  for (const g of groups) {
    const r = valuesOf(g.text, g.type);
    const n = Object.keys(r.v).length;
    const prev = best.get(g.type);
    if (!prev || n >= Object.keys(prev.v).length) best.set(g.type, { ...r, order: prev ? prev.order : best.size });
  }
  const items = [];
  for (const [type, { v, t }] of [...best.entries()].sort((a, z) => a[1].order - z[1].order)) {
    if (v.on_site === 0) { v.working = 0; v.breakdown = 0; }
    if ((allWorking || ALL_WORKING_RE.test(t)) && v.on_site != null && v.working === undefined && v.breakdown === undefined) { v.working = v.on_site; v.breakdown = 0; }
    if (v.on_site === undefined && v.working != null && v.breakdown != null) v.on_site = v.working + v.breakdown;
    if (v.on_site != null && v.working != null && v.breakdown === undefined && v.working <= v.on_site) v.breakdown = v.on_site - v.working;
    if (v.on_site != null && v.breakdown != null && v.working === undefined && v.breakdown <= v.on_site) v.working = v.on_site - v.breakdown;
    if (v.on_site === undefined && v.working != null && v.breakdown === undefined && /\ball\b|\bsab\b/.test(t)) { v.on_site = v.working; v.breakdown = 0; }
    if (Object.keys(v).length) items.push({ type, ...v });
  }
  return items.length ? { items } : null;
}

/* ---------------- invoice (₹) ---------------- */
function amount(text) {
  const x = prep(text).replace(/₹|\brs\.?|\binr\b|\brupees?\b/g, ' ');
  let total = 0;
  let found = false;
  const re = /(\d+(?:\.\d+)?)\s*(crores?|cr\b|lakhs?|lacs?|lac\b|l\b|thousand|k\b)?/g;
  let m;
  while ((m = re.exec(x))) {
    const n = Number(m[1]);
    const u = m[2] || '';
    if (/^cr/.test(u)) total += n * 1e7;
    else if (/^(lakh|lac|l$)/.test(u)) total += n * 1e5;
    else if (/^(thousand|k)/.test(u)) total += n * 1e3;
    else total += n;
    found = true;
  }
  return found ? Math.round(total) : null;
}

/* ---------------- safety ---------------- */
function sts(text) {
  const x = prep(text);
  const allOk = /\b(all|sab|sabhi) (approved|approve|signed|ho gaye)\b/.test(x);
  if (allOk && numbers(x).length === 1) { const n = numbers(x)[0].value; return { sts_raised: n, sts_approved: n }; }
  const triple = x.match(/(\d+)\s*\/\s*(\d+)/);
  if (triple) return { sts_raised: +triple[1], sts_approved: +triple[2] };
  const { values, rest } = labelled(x, [['sts_raised', /raised|submitted|issued|prepared|made|bane|banaye|bhare/], ['sts_approved', /approved|signed|cleared|approve|pass/]]);
  if (values.sts_raised === undefined && values.sts_approved === undefined && rest.length >= 2) return { sts_raised: rest[0].value, sts_approved: rest[1].value };
  if (values.sts_raised === undefined && rest.length && values.sts_approved !== undefined) values.sts_raised = rest[0].value;
  if (values.sts_raised === undefined && values.sts_approved === undefined && rest.length === 1) values.sts_raised = rest[0].value;
  if (/\b(all|sab|sabhi) (approved|approve|signed)\b/.test(x) && values.sts_raised != null && values.sts_approved === undefined) values.sts_approved = values.sts_raised;
  if (isNone(text) && values.sts_raised === undefined) return { sts_raised: 0, sts_approved: 0 };
  return values;
}
/** One observation: "barricade missing at lift pit - safety officer - by Friday". */
const ROLE_RE = /\b(officer|foreman|supervisor|engineer|team|incharge|in-charge|in charge|contractor|manager|sir|ji|mr|ms|mistri|electrician|fitter|operator|myself|me|i)\b/i;
function observation(text, todayKey) {
  const raw = String(text || '').replace(/^\s*(\d+[.)]|[-*•])\s*/, '').trim();
  let parts = raw.split(/\s+[-–—|]\s+|\s*;\s*/).map((p) => p.trim()).filter(Boolean);
  if (parts.length < 2) parts = raw.split(/\s*,\s*/).map((p) => p.trim()).filter(Boolean);
  const o = { description: null, responsible: undefined, due: undefined };
  const rest = [];
  for (const p of parts) {
    const dk = /\b(by|till|before|tak|due|target|on|kal|tomorrow|today|aaj|mon|tue|wed|thu|fri|sat|sun|\d{1,2}\s*[a-z]{3})/i.test(p) ? dateKey(p, todayKey) : null;
    if (dk && o.due === undefined && parts.length > 1) {
      o.due = dk;
      const left = p.replace(/\b(by|till|before|due|target(?: date)?)\b.*$/i, '').trim();
      if (left && left !== p) rest.push(left);
      continue;
    }
    const who = p.match(/^(?:owner|responsible|resp\.?|assigned to|by)\s*[:-]?\s*(.+)$/i);
    if (who && o.responsible === undefined) { o.responsible = who[1].trim(); continue; }
    rest.push(p);
  }
  if (rest.length > 1 && o.responsible === undefined && (ROLE_RE.test(rest[rest.length - 1]) || rest[rest.length - 1].split(/\s+/).length <= 3)) o.responsible = rest.pop();
  if (o.responsible && /^(i|me|myself|main|mai)$/i.test(o.responsible)) o.responsible = 'Site engineer';
  o.description = rest.join(', ') || null;
  return o;
}
/** "1 and 3", "1,3", "all", "none". */
function picks(text, n) {
  const x = prep(text);
  if (/\b(all|sab|sabhi|saare|sare)\b/.test(x) && !/\bnot all\b/.test(x)) return Array.from({ length: n }, (_, i) => i + 1);
  if (isNone(text) || /\b(none|koi nahi|kuch nahi)\b/.test(x)) return [];
  const nums = numbers(x).map((m) => m.value).filter((v) => Number.isInteger(v) && v >= 1 && v <= n);
  return nums.length ? [...new Set(nums)] : null;
}
function incidents(text) {
  const x = prep(text);
  if (isNone(text) && !/near ?miss|incident|accident/.test(x.replace(/^\s*(no|none|nil|nahi)\b.*$/, ''))) return { incidents: 0, near_misses: 0 };
  const { values, rest } = labelled(x, [['incidents', /incidents?|accidents?|injur(?:y|ies)|lti/], ['near_misses', /near ?miss(?:es)?/]]);
  if (/\bno (incidents?|accidents?)\b/.test(x)) values.incidents = 0;
  if (/\bno near ?miss(es)?\b/.test(x)) values.near_misses = 0;
  if (/\b(an?|ek) (incident|accident)\b/.test(x) && values.incidents === undefined) values.incidents = 1;
  if (/\b(an?|ek) near ?miss\b/.test(x) && values.near_misses === undefined) values.near_misses = 1;
  if (!Object.keys(values).length) return rest.length ? { ambiguous: true } : null;
  // naming only one of the two answers the other as none
  if (values.incidents !== undefined && values.near_misses === undefined && !/near ?miss/.test(x)) values.near_misses = 0;
  if (values.near_misses !== undefined && values.incidents === undefined && !/incident|accident|injur/.test(x)) values.incidents = 0;
  return values;
}

/* ---------------- procurement ---------------- */
const PROC_LABELS = [
  ['pos_issued', /pos|p\.?o\.?s?|purchase orders?/],
  ['requests', /material requests?|requests?|requisitions?|indents?|mrs?|demands?/],
  ['deliveries', /deliver(?:y|ies)|received|receipts?|trucks?|consignments?|material (?:came|aaya|aayi)/],
];
/** A free material name already covered by a known material ("pipes" after "cpvc pipe", "Cement"). */
function coveredMaterial(name, keys = []) {
  const m = String(name || '').toLowerCase().trim();
  const stem = m.replace(/(?:es|s)$/, '');
  return allMaterials().some((mt) => mt.key === m || mt.label.toLowerCase() === m || mt.words.includes(m))
    || keys.some((k) => { const mt = allMaterials().find((x) => x.key === k); return mt && [mt.label.toLowerCase(), ...mt.words].some((w) => w.includes(stem)); });
}
/** All materials: the concrete-linked ones (cement, steel …) and those of finishing and services work. */
const allMaterials = () => [...D.materials, ...(D.workMaterials || [])];
function materialKeys(text, { only = null } = {}) {
  const x = prep(text);
  const list = only ? allMaterials().filter((m) => only.includes(m.key)) : D.materials;
  // longest names first, so "light fittings" is not also "pipe fittings"
  const hits = [];
  for (const mt of list) for (const w of mt.words) { const g = new RegExp(`\\b${esc(w)}(?:s|es)?\\b`, 'g'); let m; while ((m = g.exec(x))) hits.push({ key: mt.key, i: m.index, end: m.index + m[0].length }); }
  hits.sort((a, b) => (b.end - b.i) - (a.end - a.i));
  const kept = [];
  for (const h of hits) if (!kept.some((k) => h.i < k.end && h.end > k.i)) kept.push(h);
  return [...new Set(kept.sort((a, b) => a.i - b.i).map((h) => h.key))];
}
function procurement(text, { free = false, only = null } = {}) {
  const x = prep(text);
  const out = {};
  const { values } = labelled(x, PROC_LABELS);
  Object.assign(out, values);
  if (!free && isNone(text) && !Object.keys(values).length && !/short|shortage|khatam|kam hai|not available/.test(x)) return { requests: 0, pos_issued: 0, deliveries: 0, shortages: [] };
  if (/\bno shortages?\b|\bshortage nahi\b|\bkoi shortage nahi\b|\bno short\b/.test(x)) out.shortages = [];
  else if (/\b(short|shortage|khatam|kam hai|out of stock|not available|nahi hai|finished)\b/.test(x)) {
    const shortTail = x.slice(Math.max(0, x.search(/\b(short|shortage|khatam|kam hai|out of stock|not available|nahi hai|finished)\b/) - 40));
    const keys = materialKeys(shortTail, { only });
    const other = X.findMaterials(shortTail).filter((m) => !coveredMaterial(m, keys));
    if (keys.length || other.length) out.shortages = [...keys, ...other.map((m) => m.toLowerCase())];
  }
  if (/\b(all|sab) (on time|in time|time par|time pe)\b|\bon time\b/.test(x) && !/\b(not|late|delayed|der)\b/.test(x) && out.deliveries != null) out.deliveries_on_time = out.deliveries;
  const late = x.match(/(\d+)\s*(?:were |was )?(?:late|delayed)/);
  if (late && out.deliveries != null) out.deliveries_on_time = Math.max(0, out.deliveries - Number(late[1]));
  return Object.keys(out).length ? out : null;
}
function stock(text, { only = null } = {}) {
  const x = prep(text);
  const list = only ? allMaterials().filter((m) => only.includes(m.key)) : D.materials;
  const labels = list.map((mt) => [mt.key, new RegExp([...mt.words].sort((a, b) => b.length - a.length).map(esc).join('|'))]);
  const { values } = labelled(x, labels, { maxGap: 26 });
  // "steel 4500 kg" -> MT
  const kg = x.match(/(?:steel|tmt|rebar|sariya)\D{0,10}(\d+(?:\.\d+)?)\s*kg|(\d+(?:\.\d+)?)\s*kg\s*(?:of\s*)?(?:steel|tmt|rebar|sariya)/);
  if (kg && values.steel != null) values.steel = Number(kg[1] || kg[2]) / 1000;
  return values;
}

/* ---------------- dates ---------------- */
function localNoon(key) { const [y, m, d] = key.split('-').map(Number); return new Date(y, m - 1, d, 12); }
const keyOfLocal = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
/** A site date key from words like "Friday", "5 Dec", "kal", "in 2 days". */
function dateKey(text, todayKey) {
  const x = X.normalizeText(text);
  if (/\byesterday\b/.test(x)) return F.addDays(todayKey, -1);
  const r = X.extractDate(text, localNoon(todayKey));
  return r ? keyOfLocal(r.date) : null;
}

module.exports = {
  prep, numbers, labelled, hasNumber, isNone, isSame, piles, concrete, slab, labour, pm, amount, sts, observation, picks, incidents,
  procurement, stock, materialKeys, allMaterials, coveredMaterial, dateKey, ELEMENTS, ALL_WORKING_RE,
};
