/**
 * Daily site checklist for one building (dashboards data capture).
 * Pure and deterministic: (state, context, answer) -> (new state, message, data to save).
 *
 *  - asks only the sections that apply to the building's current stage
 *  - reads every section's numbers back ("4 piles today, cumulative 182. Correct?") before saving it
 *  - never guesses: anything not said is saved as "Not reported"
 *  - a conflict (e.g. the cumulative going down) must be confirmed before it is saved
 */
const C = require('./checklistParse');
const X = require('./extractor');
const F = require('../config/formulas');

const D = F.DEFAULTS;
const TITLE = { piling: 'Piling', concrete: 'Concrete', slab: 'Slab', labour: 'Manpower', pm: 'Plant & machinery', invoice: 'Invoice', safety: 'Safety', procurement: 'Procurement', issues: 'Hindrances and plan' };
const clone = (o) => (o === undefined ? undefined : JSON.parse(JSON.stringify(o)));
const nf = (v) => (v == null ? 'Not reported' : Number(v).toLocaleString('en-IN', { maximumFractionDigits: 2 }));
const inr = (v) => (v == null ? 'Not reported' : `₹${Number(v).toLocaleString('en-IN')}`);
const dl = (key) => (key ? new Date(`${key}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }) : 'Not reported');
const plural = (n, one, many = `${one}s`) => `${nf(n)} ${n === 1 ? one : many}`;
const first = (c) => (c.engineer?.name || '').split(' ')[0] || 'there';
const bare = (t) => /^\s*(yes|yeah|yep|haan|han|ha|ji|ok|okay|no|nahi|nope|done|right|correct|sure|theek|thik|sahi)\s*[.!]?\s*$/i.test(String(t || ''));
const SKIP_RE = /^\s*(skip|pass|later|baad (mein|me)( (batata|bataunga|bata dunga))?( hu| hoon| hun)?|abhi nahi( pata)?)\s*[.!]?\s*$/i;
function unsure(t) {
  const x = String(t || '').trim();
  if (SKIP_RE.test(x)) return 'skip';
  if (/\d/.test(x) || x.split(/\s+/).length > 7) return null;
  if (X.isUnknown(x) || /\b(no idea|can'?t say|cannot say|not confirmed|unsure|idea nahi|confirm nahi|maloom nahi|malum nahi|pakka nahi|sure nahi|pata nahi|not reported|don'?t have)\b/i.test(X.normalizeText(x))) return 'unsure';
  return null;
}
const tradeLabel = (k) => D.trades.find((t) => t.key === k)?.label.toLowerCase() || k.replace(/_/g, ' ');
const labourText = (l) => {
  const e = Object.entries(l || {});
  if (!e.length) return 'no workers';
  return `${e.map(([k, v]) => `${tradeLabel(k)} ${nf(v)}`).join(', ')} (total ${nf(e.reduce((s, [, v]) => s + (Number(v) || 0), 0))})`;
};
const pmText = (items) => (items && items.length ? items.map((p) => `${p.type} ${nf(p.on_site)} on site, ${nf(p.working)} working${p.breakdown ? `, ${nf(p.breakdown)} breakdown` : ''}`).join('; ') : 'no equipment on site');
const elementList = 'pile, pile cap, raft, column, beam, slab or wall';

/* ---------------- by the engineer's work (finishing, PHE, HVAC …); no profile / "all" = everything ---------------- */
const workOf = (c) => (c.profile && !c.profile.all ? c.profile : null);
const allMats = () => C.allMaterials();
const matLabel = (k) => (allMats().find((m) => m.key === k)?.label || k).toLowerCase();
const matUnit = (k) => allMats().find((m) => m.key === k)?.unit || '';
const EX_N = [6, 2, 4, 3];
function tradeAsk(c) {
  const w = workOf(c);
  if (!w) return 'mason, carpenter, bar bender, helper and others';
  return `${w.trades.map(tradeLabel).join(', ')} and others`;
}
function tradeExample(c) {
  const w = workOf(c);
  if (!w) return 'mason 12, carpenter 8, bar bender 10, helper 30';
  const list = [...w.trades.filter((t) => t !== 'helper').slice(0, 2), 'helper'];
  return list.map((t, i) => `${tradeLabel(t)} ${EX_N[i]}`).join(', ');
}
const preferTrades = (c) => workOf(c)?.trades || [];
/** Equipment names to look for: the engineer's work list (+ planned and yesterday's), else the standard site list. */
function pmTypesFor(c) {
  const w = workOf(c);
  if (!w) return null;
  const f = c.ownRecords ? (c.ownRecords.length ? c.ownRecords : []) : [];
  const prev = [...f].reverse().find((r) => Array.isArray(r.pm) && r.pm.length)?.pm || [];
  return [...new Set([...w.pm, ...prev.map((p) => p.type), ...(c.building?.plannedPM || []).filter((p) => w.pm.includes(p.type)).map((p) => p.type)])];
}
function pmExample(c) {
  const w = workOf(c);
  if (!w) return '"piling rig 3 on site, 2 working, 1 breakdown; excavator 2 all working"';
  const [a, b] = w.pm;
  return `"${a.toLowerCase()} 2 on site, 2 working${b ? `; ${b.toLowerCase()} 1 on site, 1 breakdown` : ''}"`;
}
const materialsFor = (c) => workOf(c)?.materials || null;
/** Shortage names to look for: the engineer's work materials and the concrete materials; default: the concrete materials. */
const matKeysFor = (c) => (materialsFor(c) ? [...new Set([...materialsFor(c), ...D.materials.map((m) => m.key)])] : null);
const workLabel = (c) => { const w = workOf(c); return w ? w.label : null; };

/* ---------------- facts derived from earlier records ---------------- */
function facts(c) {
  const b = c.building;
  const prev = c.prevRecords || [];
  const yesterday = F.addDays(c.today, -1);
  const latest = (pred) => [...prev].reverse().find(pred) || null;
  const cycles = b ? F.slabCycles(b, prev) : [];
  const lastSlab = cycles.length ? cycles.reduce((a, z) => ((z.slab ?? 0) >= (a.slab ?? 0) ? z : a)) : null;
  const win = b ? F.metricWindow(b, 'concrete') : null;
  const cal = b ? F.calendar(b) : null;
  const wdWin = win ? F.workingDays(win.start, win.finish, cal) : 0;
  const month = F.monthOf(c.today);
  // an engineer of one kind of work (PHE, HVAC …) is reminded of their own figures, not the building's
  const ownLatest = (pred) => [...(c.ownRecords || [])].reverse().find(pred) || null;
  const pick = workOf(c) ? ownLatest : latest;
  return {
    pilesPrev: b ? F.achievedTillDate(b, prev, 'piles', yesterday) : null,
    pilesTotal: b?.totals?.piles ?? null,
    labourPrev: pick((r) => r.labour && typeof r.labour === 'object' && Object.keys(r.labour).length)?.labour || null,
    pmPrev: pick((r) => Array.isArray(r.pm) && r.pm.length)?.pm || null,
    slabsDone: cycles.length,
    lastSlab,
    nextSlab: lastSlab?.slab ? lastSlab.slab + 1 : cycles.length ? cycles.length + 1 : 1,
    slabArea: b?.totals?.slabAreaM2 ?? null,
    concreteDaily: b?.totals?.concreteM3 && wdWin ? b.totals.concreteM3 / wdWin : null,
    invoiceThisMonth: prev.some((r) => r.date.startsWith(month) && r.invoice_inr != null),
    invoiceTarget: (b?.monthlyTargets || []).find((t) => t.month === month)?.invoiceInr ?? null,
    month,
  };
}

/** Sections that apply to the building today. */
function sectionsFor(c) {
  const b = c.building;
  const f = facts(c);
  const program = F.programOf(b);
  const out = [];
  const w = workOf(c);
  if (w && !w.structure) {
    // finishing / PHE / HVAC / electrical / fire: no piles, concrete or slab; labour, P&M and procurement of their work
    out.push('labour', 'pm', 'safety', 'procurement', 'issues');
    return out;
  }
  // the structure work is tracked by activities (shuttering, reinforcement, concreting …): each activity is asked with
  // its own measure in the work questions, so piles / concrete / slab are not asked here
  if (c.workTracked) {
    if (b.concreteSource === 'checklist') out.push('concrete');
    out.push('labour', 'pm');
    const cal0 = F.calendar(b);
    if (F.workingDays(c.today, F.monthEnd(F.monthOf(c.today)), cal0) <= D.invoiceAskLastWorkingDays && !f.invoiceThisMonth) out.push('invoice');
    out.push('safety', 'procurement', 'issues');
    return out;
  }
  const piles = F.metricSummary(b, c.prevRecords || [], 'piles', F.addDays(c.today, -1));
  if (b.totals?.piles && (piles.achieved == null || piles.achieved < b.totals.piles) && c.today >= program[0].start) out.push('piling');
  const conc = F.metricSummary(b, c.prevRecords || [], 'concrete', F.addDays(c.today, -1));
  const cwin = F.metricWindow(b, 'concrete');
  if ((b.totals?.concreteM3 && (conc.achieved == null || conc.achieved < b.totals.concreteM3) && c.today >= cwin.start) || (!b.totals?.concreteM3 && c.today >= program[0].start && c.today <= program[1].finish)) out.push('concrete');
  const sStart = program[1].start;
  if (b.totals?.slabs && f.slabsDone < b.totals.slabs && (c.today >= F.addDays(sStart, -14) || f.slabsDone > 0)) out.push('slab');
  out.push('labour', 'pm');
  const cal = F.calendar(b);
  const left = F.workingDays(c.today, F.monthEnd(F.monthOf(c.today)), cal);
  if (left <= D.invoiceAskLastWorkingDays && !f.invoiceThisMonth) out.push('invoice');
  out.push('safety', 'procurement', 'issues');
  return out;
}

/* =====================================================================
 * Sections. Each: next() -> what to ask / read back; answer() -> update the draft.
 * =================================================================== */
const S = {};

S.piling = {
  next(d, c) {
    const f = facts(c);
    if (d.piles_today === undefined) return { step: 'today', ask: 'Piling: how many piles were completed today?' };
    if (d.piles_cumulative === undefined) {
      if (f.pilesPrev != null && d.piles_today != null && !d._askCum) { d.piles_cumulative = f.pilesPrev + d.piles_today; d._derived = true; } else return { step: 'cum', ask: 'What is the cumulative number of piles completed so far (till date)?' };
    }
    if (d.rigs_working === undefined) return { step: 'rigs', ask: 'How many piling rigs were working today?' };
    const ok = d._ok || {};
    if (d.piles_cumulative != null && f.pilesPrev != null && d.piles_cumulative < f.pilesPrev && !ok.down) {
      return { conflict: 'down', ask: `Till yesterday the cumulative was ${nf(f.pilesPrev)} piles, but you said ${nf(d.piles_cumulative)}. The cumulative cannot go down. Is ${nf(d.piles_cumulative)} correct?` };
    }
    if (!d._derived && d.piles_cumulative != null && d.piles_today != null && f.pilesPrev != null && d.piles_cumulative >= f.pilesPrev && d.piles_cumulative !== f.pilesPrev + d.piles_today && !ok.sum) {
      return { conflict: 'sum', ask: `${nf(f.pilesPrev)} till yesterday + ${nf(d.piles_today)} today = ${nf(f.pilesPrev + d.piles_today)}, but you said cumulative ${nf(d.piles_cumulative)}. Is the cumulative ${nf(d.piles_cumulative)} correct?` };
    }
    if (d.piles_cumulative != null && f.pilesTotal && d.piles_cumulative > f.pilesTotal && !ok.total) {
      return { conflict: 'total', ask: `That is more than the total of ${nf(f.pilesTotal)} piles in the master data. Is ${nf(d.piles_cumulative)} correct?` };
    }
    return { readback: `${nf(d.piles_today)} piles today, cumulative ${nf(d.piles_cumulative)}. ${d.rigs_working == null ? 'Rigs working: Not reported' : `${plural(d.rigs_working, 'rig')} working`}.` };
  },
  answer(d, c, t, step) {
    const f = facts(c);
    if (step === 'today') {
      const p = C.piles(t);
      if (p.piles_today === undefined && p.piles_cumulative === undefined && (C.isNone(t) || X.isNothing(t) || /\b(koi|ek bhi|kuch)\b.*\b(nahi|nhi|nahin)\b|\b(zero|none|nil)\b/i.test(X.normalizeText(t)))) p.piles_today = 0;
      if (p.piles_today === undefined && p.piles_cumulative === undefined) return { retry: 'Please tell me the number of piles completed today, for example "4".' };
      // a single number at least as big as yesterday's cumulative is the cumulative ("182")
      if (p.piles_today !== undefined && p.piles_cumulative === undefined && f.pilesPrev && p.piles_today >= f.pilesPrev && p.piles_today > 20 && !/\b(today|aaj)\b/i.test(t)) { p.piles_cumulative = p.piles_today; delete p.piles_today; }
      if (p.piles_today === undefined && p.piles_cumulative != null && f.pilesPrev != null) { p.piles_today = p.piles_cumulative - f.pilesPrev; }
      Object.assign(d, p);
      return {};
    }
    if (step === 'cum' || step === 'rigs') {
      const n = X.extractNumber(t);
      if (n == null) return { retry: step === 'cum' ? 'Please give the cumulative number of piles, for example "182".' : 'Please give the number of rigs working, for example "2".' };
      if (step === 'cum') d.piles_cumulative = n; else d.rigs_working = n;
      return {};
    }
    return {};
  },
  onConflictNo(d, which) {
    delete d._derived;
    if (which === 'down' || which === 'total') { delete d.piles_cumulative; d._askCum = true; return 'Okay. What is the correct cumulative number of piles?'; }
    delete d.piles_today; delete d.piles_cumulative;
    return 'Okay. How many piles were completed today, and what is the cumulative now?';
  },
  unsure(d, step) { if (step === 'today') { d.piles_today = null; if (d.piles_cumulative === undefined) d.piles_cumulative = undefined; } if (step === 'cum') d.piles_cumulative = null; if (step === 'rigs') d.rigs_working = null; },
  // "2 rigs working" alone is a correction too (at the read-back)
  free(t) { const p = C.piles(t, { free: true }); return Object.keys(p).length && (p.piles_today !== undefined || p.piles_cumulative !== undefined || p.rigs_working !== undefined) ? p : null; },
  record: (d) => ({ piles_today: d.piles_today ?? null, piles_cumulative: d.piles_cumulative ?? null, rigs_working: d.rigs_working ?? null }),
};

S.concrete = {
  next(d, c) {
    if (d.items === undefined) return { step: 'main', ask: `Concrete: how much concrete was poured today (m³), and for which element — ${elementList}? Say "none" if there was no concrete.` };
    if (d.pending?.length) return { step: 'element', ask: `Which element was the ${nf(d.pending[0])} m³ for — ${elementList}?` };
    const f = facts(c);
    const total = (d.items || []).reduce((s, i) => s + (Number(i.qty_m3) || 0), 0);
    if (d.items && f.concreteDaily && total > Math.max(150, f.concreteDaily * 10) && !d._ok?.high) {
      return { conflict: 'high', ask: `${nf(total)} m³ is much more than the planned ~${nf(Math.round(f.concreteDaily))} m³ per day. Is ${nf(total)} m³ correct?` };
    }
    if (d.items === null) return { readback: 'Concrete: Not reported.' };
    if (!d.items.length) return { readback: 'No concrete poured today.' };
    return { readback: `Concrete today: ${d.items.map((i) => `${nf(i.qty_m3)} m³ ${i.element}`).join(', ')}${d.items.length > 1 ? ` (total ${nf(total)} m³)` : ''}.` };
  },
  answer(d, c, t, step) {
    if (step === 'main') {
      const r = C.concrete(t);
      if (!r) return { retry: 'Please give the quantity in m³ and the element, for example "38 cum pile" — or say "none".' };
      d.items = r.items;
      d.pending = r.pending || [];
      return {};
    }
    if (step === 'element') {
      const x = C.prep(t);
      const hit = C.ELEMENTS.find(([, re]) => new RegExp(`\\b(?:${re.source})\\b`).test(x));
      if (!hit) return { retry: `Please name the element: ${elementList}.` };
      d.items.push({ element: hit[0], qty_m3: d.pending.shift() });
      return {};
    }
    return {};
  },
  onConflictNo(d) { delete d.items; d.pending = []; return 'Okay. How much concrete was poured today, and for which element?'; },
  unsure(d, step) { if (step === 'main') { d.items = null; d.pending = []; } else d.pending.shift(); },
  free(t) { const r = C.concrete(t, { free: true }); return r && r.items.length ? { items: r.items, pending: [] } : r && Array.isArray(r.items) && !r.items.length && !r.pending ? { items: [], pending: [] } : null; },
  record: (d) => ({ concrete: Array.isArray(d.items) ? d.items : null }),
};

S.slab = {
  next(d, c) {
    const f = facts(c);
    if (d.cast === undefined) return { step: 'cast', ask: 'Slab: was any slab cast (concreted) today?' };
    if (d.cast === false || d.cast === null) return { readback: d.cast === false ? 'No slab cast today.' : 'Slab casting: Not reported.' };
    if (d.slab_no === undefined) return f.nextSlab ? { step: 'no_confirm', ask: `Was it slab ${f.nextSlab}?` } : { step: 'no', ask: 'Which slab (floor) number was cast?' };
    if (d.area_m2 === undefined) return f.slabArea ? { step: 'area_confirm', ask: `Was the slab area the planned ${nf(f.slabArea)} m²?` } : { step: 'area', ask: 'What was the slab area in m²?' };
    if (d.start_date === undefined) {
      return f.lastSlab ? { step: 'start_confirm', ask: `When did work on slab ${d.slab_no} start? Was it ${dl(F.addDays(f.lastSlab.completed, 1))}, the day after slab ${f.lastSlab.slab ?? f.slabsDone} was completed?` } : { step: 'start', ask: `When did work on slab ${d.slab_no} start?` };
    }
    const ok = d._ok || {};
    if (d.slab_no != null && f.lastSlab?.slab != null && d.slab_no <= f.lastSlab.slab && !ok.no) return { conflict: 'no', ask: `Slab ${f.lastSlab.slab} was the last slab recorded as completed (${dl(f.lastSlab.completed)}). Is slab ${d.slab_no} correct?` };
    if (d.slab_no != null && d.slab_no > f.nextSlab && !ok.no) return { conflict: 'no', ask: `The last slab recorded is slab ${f.nextSlab - 1}, so I expected slab ${f.nextSlab}. Is slab ${d.slab_no} correct?` };
    if (d.area_m2 != null && f.slabArea && Math.abs(d.area_m2 - f.slabArea) > f.slabArea * 0.25 && !ok.area) return { conflict: 'area', ask: `The planned area per slab is ${nf(f.slabArea)} m². Is ${nf(d.area_m2)} m² correct?` };
    const days = d.start_date ? F.daysBetween(d.start_date, c.today) + 1 : null;
    return { readback: `Slab ${nf(d.slab_no)} cast today: ${d.area_m2 == null ? 'area Not reported' : `${nf(d.area_m2)} m²`}, started ${dl(d.start_date)}, completed ${dl(c.today)}${days ? ` (${days} days)` : ''}.` };
  },
  answer(d, c, t, step) {
    const f = facts(c);
    const yn = X.yesNo(t);
    const n = C.numbers(C.prep(t)).map((m) => m.value);
    if (step === 'cast') {
      const r = C.slab(t);
      if (!r || r.cast === undefined) {
        if (r?.slab_no != null) { Object.assign(d, r, { cast: true }); return {}; }
        return { retry: 'Please answer yes or no: was a slab cast today?' };
      }
      Object.assign(d, r);
      return {};
    }
    if (step === 'no_confirm' || step === 'no') {
      if (n.length) { d.slab_no = n[0]; return {}; }
      if (step === 'no_confirm' && yn === true) { d.slab_no = f.nextSlab; return {}; }
      if (step === 'no_confirm' && yn === false) return { goto: 'no', ask: 'Which slab number was it?' };
      return { retry: 'Please say the slab number, for example "9".' };
    }
    if (step === 'area_confirm' || step === 'area') {
      if (n.length) { d.area_m2 = n[0]; return {}; }
      if (step === 'area_confirm' && yn === true) { d.area_m2 = f.slabArea; return {}; }
      if (step === 'area_confirm' && yn === false) return { goto: 'area', ask: 'What was the slab area in m²?' };
      return { retry: 'Please give the area in m², for example "850".' };
    }
    if (step === 'start_confirm' || step === 'start') {
      if (step === 'start_confirm' && yn === true && !C.dateKey(t, c.today)) { d.start_date = F.addDays(f.lastSlab.completed, 1); return {}; }
      const k = C.dateKey(t, c.today);
      if (k && k <= c.today) { d.start_date = k; return {}; }
      if (k && k > c.today) return { retry: 'The start date cannot be after today. When did work on this slab start?' };
      if (step === 'start_confirm' && yn === false) return { goto: 'start', ask: `On which date did work on slab ${d.slab_no} start?` };
      return { retry: 'Please give the date, for example "17 Nov".' };
    }
    return {};
  },
  onConflictNo(d, which) {
    if (which === 'area') { delete d.area_m2; return 'Okay. What was the slab area in m²?'; }
    delete d.slab_no; return 'Okay. Which slab number was cast today?';
  },
  unsure(d, step) {
    if (step === 'cast') d.cast = null;
    if (step.startsWith('no')) d.slab_no = null;
    if (step.startsWith('area')) d.area_m2 = null;
    if (step.startsWith('start')) d.start_date = null;
  },
  free(t) { const r = C.slab(t, { free: true }); return r && r.cast !== undefined && (r.slab_no != null || r.cast === false) ? r : null; },
  record: (d, c) => ({ slab: d.cast ? { cast: true, slab_no: d.slab_no ?? null, area_m2: d.area_m2 ?? null, start_date: d.start_date ?? null, completed_on: c.today } : d.cast === false ? { cast: false } : null }),
};

S.labour = {
  next(d, c) {
    const f = facts(c);
    if (d.trades === undefined) {
      return f.labourPrev
        ? { step: 'main', ask: `Manpower: how many workers of each trade today? Yesterday it was ${labourText(f.labourPrev)}. Say "same as yesterday" or give today's numbers.` }
        : { step: 'main', ask: `Manpower${workOf(c) ? ' for your work' : ''}: how many workers of each trade are on site today — ${tradeAsk(c)}?` };
    }
    if (d.trades === null) return { readback: 'Manpower: Not reported.' };
    return { readback: `Manpower today: ${labourText(d.trades)}.` };
  },
  answer(d, c, t, step) {
    const f = facts(c);
    if (f.labourPrev && (C.isSame(t) || (bare(t) && X.yesNo(t) === true))) { d.trades = clone(f.labourPrev); return {}; }
    const r = C.labour(t, { prefer: preferTrades(c) });
    if (Object.keys(r.trades).length) { d.trades = r.trades; return {}; }
    if (step === 'split') {
      // no split given: keep the total under "others"
      const tot = r.total ?? X.extractNumber(t) ?? d._total;
      d.trades = tot != null ? { other: tot } : null;
      return {};
    }
    const total = r.total ?? (/^\s*\d+\s*(workers?|labou?rs?|log|aadmi|people|nos)?\s*$/i.test(t) ? X.extractNumber(t) : null);
    if (total != null) { d._total = total; return { goto: 'split', ask: `Got it, ${nf(total)} workers in total. How many of each trade — ${tradeAsk(c).replace(/ and others$/, '')}? If you don't have the split, say "total only".` }; }
    if (C.isNone(t)) { d.trades = {}; return {}; }
    return { retry: r.total != null ? `Please give the ${nf(r.total)} workers by trade, for example "${tradeExample(c)}".` : `Please give the numbers by trade, for example "${tradeExample(c)}".` };
  },
  onConflictNo(d) { delete d.trades; return 'Okay. How many workers of each trade today?'; },
  unsure(d, step) { d.trades = step === 'split' && d._total != null ? { other: d._total } : null; },
  free(t, c) { const r = C.labour(t, { prefer: c ? preferTrades(c) : [] }); return Object.keys(r.trades).length >= 2 ? { trades: r.trades } : null; },
  record: (d) => ({ labour: d.trades ?? null }),
};

S.pm = {
  next(d, c) {
    const f = facts(c);
    if (d.items === undefined) {
      if (f.pmPrev) return { step: 'main', ask: `Plant & machinery: yesterday ${pmText(f.pmPrev)}. Same today? Or tell me what changed (on site, working, breakdown).` };
      const types = pmTypesFor(c);
      const planned = (c.building.plannedPM || []).filter((p) => p.planned && (!types || types.includes(p.type))).map((p) => `${p.type} ${p.planned}`).join(', ');
      if (workOf(c)) return { step: 'main', ask: `Plant & machinery for your work (${workOf(c).pm.map((x) => x.toLowerCase()).join(', ')}): for each equipment, how many are on site, working and under breakdown?${planned ? ` Planned: ${planned}.` : ''} For example ${pmExample(c)}. Say "none" if you have no equipment today.` };
      return { step: 'main', ask: `Plant & machinery: for each equipment, how many are on site, working and under breakdown?${planned ? ` Planned: ${planned}.` : ''} For example "piling rig 3 on site, 2 working, 1 breakdown; excavator 2 all working".` };
    }
    if (d.items === null) return { readback: 'Plant & machinery: Not reported.' };
    const bad = d.items.find((p) => !p._unknown && p.on_site != null && p.working != null && p.breakdown != null && p.working + p.breakdown > p.on_site);
    if (bad) return { step: `fix:${bad.type}`, ask: `${bad.type}: ${nf(bad.working)} working + ${nf(bad.breakdown)} breakdown is more than ${nf(bad.on_site)} on site. How many are on site, working and under breakdown?` };
    const open = d.items.find((p) => !p._unknown && (p.on_site == null || p.working == null));
    if (open) return { step: `fix:${open.type}`, ask: `${open.type}: how many are on site, and how many of them are working?` };
    const rig = d.items.find((p) => p.type === 'Piling rig');
    if (rig && c._pilingRigs != null && rig.working != null && rig.working !== c._pilingRigs && !d._ok?.rigs) {
      return { conflict: 'rigs', ask: `Earlier you said ${plural(c._pilingRigs, 'rig')} working; here it is ${nf(rig.working)}. Is ${nf(rig.working)} working correct?` };
    }
    return { readback: `Plant & machinery: ${pmText(d.items)}.` };
  },
  answer(d, c, t, step) {
    const f = facts(c);
    if (step === 'main') {
      if (f.pmPrev && (C.isSame(t) || (bare(t) && X.yesNo(t) === true))) { d.items = clone(f.pmPrev); return {}; }
      if (C.isNone(t) && !C.hasNumber(t)) { d.items = []; return {}; }
      const r = C.pm(t, { types: pmTypesFor(c) });
      if (!r) return { retry: `Please name the equipment with numbers, for example ${workOf(c) ? pmExample(c) : '"piling rig 3 on site, 2 working, 1 breakdown"'}.` };
      // with yesterday's list, the answer gives only what changed
      const base = f.pmPrev ? clone(f.pmPrev) : [];
      for (const it of r.items) {
        const i = base.findIndex((p) => p.type === it.type);
        const merged = i >= 0 && f.pmPrev ? mergePm(base[i], it) : it;
        if (i >= 0) base[i] = merged; else base.push(merged);
      }
      d.items = base;
      return {};
    }
    if (step.startsWith('fix:')) {
      const type = step.slice(4);
      const r = C.pm(`${type} ${t}`, { types: pmTypesFor(c) ? [...pmTypesFor(c), type] : null, known: [type] });
      const it = r?.items.find((p) => p.type === type);
      if (!it) return { retry: `Please give the numbers for ${type}, for example "2 on site, 2 working".` };
      const i = d.items.findIndex((p) => p.type === type);
      d.items[i] = { type, ...it };
      return {};
    }
    return {};
  },
  onConflictNo(d) { const rig = d.items.find((p) => p.type === 'Piling rig'); if (rig) { delete rig.working; delete rig.breakdown; } return 'Okay. Piling rigs: how many on site, and how many working?'; },
  unsure(d, step) { if (step === 'main') d.items = null; else { const type = step.slice(4); const it = d.items.find((p) => p.type === type); if (it) { if (it.on_site == null) it.on_site = null; if (it.working == null) it.working = null; it._unknown = true; } } },
  free(t, c) { const r = C.pm(t, { free: true, types: c ? pmTypesFor(c) : null }); return r ? { items: r.items } : null; },
  record: (d) => ({ pm: Array.isArray(d.items) ? d.items.map(({ type, on_site, working, breakdown }) => ({ type, on_site: on_site ?? null, working: working ?? null, breakdown: breakdown ?? (on_site != null && working != null ? on_site - working : null) })) : null }),
};
function mergePm(prev, it) {
  const m = { ...prev };
  for (const k of ['on_site', 'working', 'breakdown']) if (it[k] !== undefined) m[k] = it[k];
  if (it.on_site === undefined && it.working !== undefined && it.breakdown !== undefined) m.on_site = it.working + it.breakdown;
  if (it.breakdown === undefined && it.working !== undefined && m.on_site != null) m.breakdown = Math.max(0, m.on_site - it.working);
  if (it.working === undefined && it.breakdown !== undefined && m.on_site != null) m.working = Math.max(0, m.on_site - it.breakdown);
  return m;
}

S.invoice = {
  next(d, c) {
    const f = facts(c);
    const month = new Date(`${f.month}-01T00:00:00Z`).toLocaleDateString('en-GB', { month: 'long', timeZone: 'UTC' });
    if (d.invoice_inr === undefined) return { step: 'main', ask: `Invoice: has the invoice for ${month} been raised? If yes, what is the amount in ₹?` };
    if (d.invoice_inr === 'ask') return { step: 'amount', ask: 'What is the invoice amount in ₹?' };
    if (d.invoice_inr != null && f.invoiceTarget && d.invoice_inr > f.invoiceTarget * 3 && !d._ok?.high) return { conflict: 'high', ask: `The invoice target for ${month} is ${inr(f.invoiceTarget)}. Is ${inr(d.invoice_inr)} correct?` };
    if (d._none) return { readback: `No invoice raised yet for ${month}.` };
    return { readback: `Invoice raised for ${month}: ${inr(d.invoice_inr)}.` };
  },
  answer(d, c, t, step) {
    const a = C.amount(t);
    if (a != null && a > 0) { d.invoice_inr = a; return {}; }
    if (step === 'main' && (X.yesNo(t) === false || C.isNone(t))) { d.invoice_inr = null; d._none = true; return {}; }
    if (step === 'main' && X.yesNo(t) === true) { d.invoice_inr = 'ask'; return {}; }
    return { retry: 'Please give the amount, for example "1.2 crore" or "45 lakh" — or say "not yet".' };
  },
  onConflictNo(d) { d.invoice_inr = 'ask'; return 'Okay. What is the invoice amount in ₹?'; },
  unsure(d) { d.invoice_inr = null; },
  free(t) {
    const x = C.prep(t);
    const m = x.match(/\b(invoice|bill|ra bill|billing)\b[^.;]*?(\d[\d.,]*\s*(crores?|cr|lakhs?|lacs?|lac|l)?)/);
    const a = m ? C.amount(m[2]) : null;
    return a ? { invoice_inr: a } : null;
  },
  record: (d) => ({ invoice_inr: typeof d.invoice_inr === 'number' ? d.invoice_inr : null }),
};

S.safety = {
  next(d, c) {
    if (d.sts_raised === undefined && d.sts_approved === undefined) return { step: 'sts', ask: 'Safety: how many STS were raised today, and how many were approved by the section in-charge?' };
    if (d.sts_raised === undefined) return { step: 'sts_raised', ask: 'And how many STS were raised today?' };
    if (d.sts_approved === undefined) return { step: 'sts_approved', ask: `And how many of the ${nf(d.sts_raised)} STS were approved by the section in-charge?` };
    if (d.obs_raised === undefined) return { step: 'obs', ask: 'How many new safety observations were raised today? If any, tell me each one with who will close it and by when — for example "barricade missing at lift pit – safety officer – by Friday".' };
    if (d.obs_raised !== undefined && !d.observations) d.observations = [];
    const obs = d.observations || [];
    if (d.obs_raised && !d._noMore && obs.length < Math.min(d.obs_raised, 8)) return { step: 'obs_detail', ask: `Observation ${obs.length + 1} of ${d.obs_raised}: what is it, who will close it, and by when?` };
    const noDue = obs.findIndex((o) => o.due === undefined);
    if (noDue >= 0) return { step: `obs_due:${noDue}`, ask: `By when should "${obs[noDue].description}" be closed?` };
    const noOwner = obs.findIndex((o) => o.responsible === undefined);
    if (noOwner >= 0) return { step: `obs_owner:${noOwner}`, ask: `Who will close "${obs[noOwner].description}"?` };
    const open = (c.openObservations || []).slice(0, 8);
    if (open.length && d.closed === undefined) {
      const list = open.map((o, i) => `${i + 1}. ${o.description}${o.responsible ? ` — ${o.responsible}` : ''}${o.due ? `, due ${dl(o.due)}` : ''}`).join('\n');
      return { step: 'closed', ask: `Open safety observations:\n${list}\nWhich of these were closed today? Reply with the numbers, "all" or "none".` };
    }
    if (d.incidents === undefined) return { step: 'incidents', ask: 'Any incidents or near misses today?' };
    const closedN = d.closed ? d.closed.length : 0;
    const onTime = d.closed ? d.closed.filter((id) => { const o = (c.openObservations || []).find((x) => x.id === id); return o?.due && c.today <= o.due; }).length : 0;
    const inc = d.incidents == null && d.near_misses == null ? 'Incidents and near misses: Not reported' : `${d.incidents ? plural(d.incidents, 'incident') : 'No incidents'}, ${d.near_misses ? plural(d.near_misses, 'near miss', 'near misses') : 'no near misses'}`;
    return { readback: `Safety: STS ${nf(d.sts_raised)} raised, ${nf(d.sts_approved)} approved. ${d.obs_raised == null ? 'New observations: Not reported' : `${plural(d.obs_raised, 'new observation')}`}. ${open.length ? `${nf(closedN)} closed today (${nf(onTime)} on time)` : 'No open observations to close'}. ${inc}.` };
  },
  answer(d, c, t, step) {
    if (step === 'sts' || step === 'sts_raised' || step === 'sts_approved') {
      const n = C.numbers(C.prep(t)).map((m) => m.value);
      if (step === 'sts') {
        const r = C.sts(t);
        if (r.sts_raised === undefined && r.sts_approved === undefined) return { retry: 'Please give two numbers: STS raised and STS approved, for example "6 raised, 5 approved".' };
        Object.assign(d, r);
      } else if (n.length >= 2 && (() => { const r = C.sts(t); return r.sts_raised !== undefined && r.sts_approved !== undefined; })()) {
        Object.assign(d, C.sts(t)); // both numbers given again ("5 raised 5 approved")
      } else if (n.length || /\b(all|sab)\b/i.test(t)) {
        d[step] = n.length ? n[0] : d.sts_raised;
      } else return { retry: 'Please give a number.' };
      if (d.sts_raised != null && d.sts_approved != null && d.sts_approved > d.sts_raised) { delete d.sts_raised; delete d.sts_approved; return { retry: 'Approved STS cannot be more than raised. How many STS were raised today, and how many approved?' }; }
      return {};
    }
    if (step === 'obs') {
      if (C.isNone(t)) { d.obs_raised = 0; d.observations = []; return {}; }
      const lines = String(t).split(/\n|(?:^|\s)\d+[.)]\s+|;\s*/).map((s) => s.trim()).filter((s) => s && /[a-z]{3}/i.test(s));
      const count = (C.prep(t).match(/^\s*(\d+)\b/) || C.prep(t).match(/(\d+)\s*(?:new\s*)?(?:observations?|obs)\b/) || [])[1];
      const details = lines.filter((l) => !/^\s*\d+\s*(new\s*)?(observations?|obs)?\s*(raised|today)?\s*[.:,-]?\s*$/i.test(l)).map((l) => C.observation(l.replace(/^\s*\d+\s*(new\s*)?(observations?|obs)\s*(raised)?\s*[:,-]?\s*/i, ''), c.today)).filter((o) => o.description);
      if (count == null && !details.length) return { retry: 'Please give the number of new observations (or "none"), and describe each one.' };
      d.obs_raised = count != null ? Number(count) : details.length;
      d.observations = details.slice(0, Math.max(d.obs_raised, details.length));
      if (details.length > d.obs_raised) d.obs_raised = details.length;
      return {};
    }
    if (step === 'obs_detail') {
      if (C.isNone(t) && !/[a-z]{4,}/i.test(t.replace(/\b(none|nothing|no|nahi|nil)\b/gi, ''))) { d._noMore = true; return {}; }
      const o = C.observation(t, c.today);
      if (!o.description) return { retry: 'Please describe the observation, for example "open edge at lift pit – safety officer – by Friday".' };
      d.observations.push(o);
      return {};
    }
    if (step.startsWith('obs_due:')) {
      const i = Number(step.split(':')[1]);
      const k = C.dateKey(t, c.today);
      if (!k) return { retry: 'Please give a date, for example "Friday" or "5 Dec".' };
      d.observations[i].due = k;
      return {};
    }
    if (step.startsWith('obs_owner:')) {
      const i = Number(step.split(':')[1]);
      const who = X.extractResponsible(t, c.engineer?.name);
      if (!who || bare(t)) return { retry: 'Please name the person or team who will close it.' };
      d.observations[i].responsible = who;
      return {};
    }
    if (step === 'closed') {
      const open = (c.openObservations || []).slice(0, 8);
      const p = C.picks(t, open.length);
      if (p == null) return { retry: 'Please reply with the numbers of the observations closed today (for example "1 and 3"), "all" or "none".' };
      d.closed = p.map((i) => open[i - 1].id);
      return {};
    }
    if (step === 'incidents') {
      const r = C.incidents(t);
      if (!r || r.ambiguous) return { retry: 'Was that an incident or a near miss? For example "1 near miss" or "no incidents, no near misses".' };
      d.incidents = r.incidents ?? null;
      d.near_misses = r.near_misses ?? null;
      return {};
    }
    return {};
  },
  onConflictNo(d) { return ''; },
  unsure(d, step) {
    if (step === 'sts') { d.sts_raised = null; d.sts_approved = null; }
    if (step === 'sts_raised') d.sts_raised = null;
    if (step === 'sts_approved') d.sts_approved = null;
    if (step === 'obs') { d.obs_raised = null; d.observations = []; }
    if (step === 'obs_detail') d._noMore = true;
    if (step.startsWith('obs_due:')) d.observations[Number(step.split(':')[1])].due = null;
    if (step.startsWith('obs_owner:')) d.observations[Number(step.split(':')[1])].responsible = null;
    if (step === 'closed') d.closed = [];
    if (step === 'incidents') { d.incidents = null; d.near_misses = null; }
  },
  free(t) {
    const x = C.prep(t);
    const out = {};
    const s = x.match(/\bsts\b[^.;]*/);
    if (s) Object.assign(out, C.sts(s[0]));
    const ob = x.match(/(\d+)\s*(?:new\s*)?(?:safety\s*)?observations?\s*(?:raised)?/);
    if (ob) out.obs_raised = Number(ob[1]);
    if (/near ?miss|incident|accident/.test(x)) Object.assign(out, C.incidents(x.match(/[^.;]*(near ?miss|incident|accident)[^.;]*/)[0]) || {});
    if (/\bno (incidents?|accidents?)( or near ?miss(es)?)?\b/.test(x)) { out.incidents = 0; if (/near ?miss/.test(x) === false || /no (incidents?|accidents?) or near ?miss/.test(x)) out.near_misses = out.near_misses ?? 0; }
    delete out.ambiguous;
    return Object.keys(out).length ? out : null;
  },
  record(d, c) {
    const open = c.openObservations || [];
    const closed = d.closed || [];
    return {
      safety: {
        sts_raised: d.sts_raised ?? null, sts_approved: d.sts_approved ?? null, obs_raised: d.obs_raised ?? null,
        obs_closed: open.length ? closed.length : 0,
        obs_closed_on_time: open.length ? closed.filter((id) => { const o = open.find((x) => x.id === id); return o?.due && c.today <= o.due; }).length : 0,
        incidents: d.incidents ?? null, near_misses: d.near_misses ?? null,
      },
    };
  },
  items(d) {
    return [
      ...(d.observations || []).map((o) => ({ op: 'createObservation', description: o.description, responsible: o.responsible || null, due: o.due || null })),
      ...(d.closed || []).map((id) => ({ op: 'closeItem', id })),
    ];
  },
};

S.procurement = {
  next(d, c) {
    if (d.requests === undefined && d.pos_issued === undefined && d.deliveries === undefined) {
      const mine = materialsFor(c);
      return { step: 'main', ask: mine ? `Procurement for your work (${mine.slice(0, 5).map(matLabel).join(', ')}): how many material requests were raised today, how many POs were issued, and how many deliveries were received? Any shortages?` : 'Procurement: how many material requests were raised today, how many POs were issued, and how many deliveries were received? Any shortages?' };
    }
    for (const [k, q] of [['requests', 'How many material requests were raised today?'], ['pos_issued', 'How many POs were issued today?'], ['deliveries', 'How many deliveries were received today?']]) {
      if (d[k] === undefined) return { step: k, ask: q };
    }
    if (d.deliveries && d.deliveries_on_time === undefined) return { step: 'on_time', ask: `Were all ${plural(d.deliveries, 'delivery', 'deliveries')} on time?` };
    if (d.deliveries_on_time === 'late') return { step: 'late', ask: 'How many deliveries were late?' };
    if (d.shortages === undefined) return { step: 'shortages', ask: materialsFor(c) ? `Any shortage of materials for your work today (${materialsFor(c).slice(0, 4).map(matLabel).join(', ')} …)? Name them, or say "none".` : 'Any material shortages today? Name the materials, or say "none".' };
    const weekday = new Date(`${c.today}T00:00:00Z`).getUTCDay();
    if (d.stock === undefined && (weekday === D.stockCheckWeekday || (d.shortages && d.shortages.length))) {
      const mine = materialsFor(c);
      const mats = mine
        ? mine.filter((k) => !allMats().find((x) => x.key === k)?.justInTime).map((k) => `${matLabel(k)} (${matUnit(k)})`).join(', ')
        : (c.building.procurementPlan?.length ? c.building.procurementPlan : D.materials.map((m) => ({ material: m.key, label: m.label, unit: m.unit })))
          .filter((m) => !D.materials.find((x) => x.key === m.material)?.justInTime).map((m) => `${(m.label || m.material).toLowerCase()} (${m.unit})`).join(', ');
      return { step: 'stock', ask: `Please give the current stock: ${mats}. Say "skip" if you don't have it.` };
    }
    const del = d.deliveries ? ` (${d.deliveries_on_time === d.deliveries ? 'all on time' : `${nf(d.deliveries_on_time)} on time`})` : '';
    const stock = d.stock && Object.keys(d.stock).length ? ` Stock: ${Object.entries(d.stock).map(([k, v]) => `${materialsFor(c) ? matLabel(k) : k} ${nf(v)} ${matUnit(k)}`.trim()).join(', ')}.` : '';
    return { readback: `Procurement: ${plural(d.requests, 'material request')}, ${plural(d.pos_issued, 'PO')} issued, ${plural(d.deliveries, 'delivery', 'deliveries')}${del}. ${d.shortages == null ? 'Shortages: Not reported' : d.shortages.length ? `Shortage: ${d.shortages.map((k) => (materialsFor(c) ? matLabel(k) : k)).join(', ')}` : 'No shortages'}.${stock}` };
  },
  answer(d, c, t, step) {
    const n = C.numbers(C.prep(t)).map((m) => m.value);
    if (step === 'main') {
      const r = C.procurement(t, { only: matKeysFor(c) });
      if (!r) return { retry: `Please give the numbers, for example "1 request, 0 PO, 2 deliveries, ${materialsFor(c) ? matLabel(materialsFor(c)[0]) : 'cement'} short" — or say "none".` };
      const { values, rest } = C.labelled(C.prep(t), [['requests', /requests?|indents?/], ['pos_issued', /pos?|purchase orders?/], ['deliveries', /deliver(?:y|ies)/]]);
      Object.assign(d, r);
      // three bare numbers answer the three questions in order
      if (!Object.keys(values).length && rest.length >= 3) { d.requests = rest[0].value; d.pos_issued = rest[1].value; d.deliveries = rest[2].value; }
      return {};
    }
    if (['requests', 'pos_issued', 'deliveries'].includes(step)) {
      if (n.length) { d[step] = n[0]; return {}; }
      if (C.isNone(t)) { d[step] = 0; return {}; }
      return { retry: 'Please give a number (or "none").' };
    }
    if (step === 'on_time') {
      const late = C.prep(t).match(/(\d+)\s*(?:were |was )?(?:late|delayed)/);
      if (late) { d.deliveries_on_time = Math.max(0, d.deliveries - Number(late[1])); return {}; }
      const yn = X.yesNo(t);
      if (yn === true) { d.deliveries_on_time = d.deliveries; return {}; }
      if (yn === false) { d.deliveries_on_time = 'late'; return {}; }
      return { retry: 'Please answer yes or no: were all deliveries on time?' };
    }
    if (step === 'late') {
      if (!n.length) return { retry: 'Please give the number of late deliveries.' };
      d.deliveries_on_time = Math.max(0, d.deliveries - n[0]);
      return {};
    }
    if (step === 'shortages') {
      if (C.isNone(t)) { d.shortages = []; return {}; }
      const keys = C.materialKeys(t, { only: matKeysFor(c) });
      const other = X.findMaterials(t).map((m) => m.toLowerCase()).filter((m) => !keys.includes(m) && !C.coveredMaterial(m, keys));
      if (!keys.length && !other.length) return { retry: `Please name the material that is short (for example ${materialsFor(c) ? materialsFor(c).slice(0, 3).map(matLabel).join(', ') : 'cement, steel or sand'}), or say "none".` };
      d.shortages = [...keys, ...other];
      return {};
    }
    if (step === 'stock') {
      if (X.yesNo(t) === false && !C.hasNumber(t)) { d.stock = null; return {}; }
      const s = C.stock(t, { only: materialsFor(c) });
      if (!Object.keys(s).length) return { retry: `Please give the stock with the material names, for example ${materialsFor(c) ? `"${materialsFor(c).slice(0, 2).map((k, i) => `${matLabel(k)} ${[120, 40][i]} ${matUnit(k)}`).join(', ')}"` : '"cement 850 bags, steel 70 MT"'} — or say "skip".` };
      d.stock = s;
      return {};
    }
    return {};
  },
  onConflictNo() { return ''; },
  unsure(d, step) {
    if (step === 'main') { d.requests = null; d.pos_issued = null; d.deliveries = null; }
    else if (['requests', 'pos_issued', 'deliveries'].includes(step)) d[step] = null;
    else if (step === 'on_time' || step === 'late') d.deliveries_on_time = null;
    else if (step === 'shortages') d.shortages = null;
    else if (step === 'stock') d.stock = null;
  },
  free(t, c) { const r = C.procurement(t, { free: true, only: c ? matKeysFor(c) : null }); return r && (r.requests !== undefined || r.pos_issued !== undefined || r.deliveries !== undefined || r.shortages) ? r : null; },
  record: (d) => ({
    procurement: {
      requests: d.requests ?? null, pos_issued: d.pos_issued ?? null, deliveries: d.deliveries ?? null,
      deliveries_on_time: typeof d.deliveries_on_time === 'number' ? d.deliveries_on_time : null,
      shortages: d.shortages ?? null, ...(d.stock && Object.keys(d.stock).length ? { stock: d.stock } : {}),
    },
  }),
};

const hNorm = (v) => String(v || '').trim().toLowerCase().replace(/\s+/g, ' ');
/** One follow-up per hindrance text: the same hindrance raised on two days is asked about once. */
const openHindrancesOnce = (c) => { const seen = new Set(); return (c.openHindrances || []).filter((h) => { const k = hNorm(h.description); if (seen.has(k)) return false; seen.add(k); return true; }); };
S.issues = {
  next(d, c) {
    const open = openHindrancesOnce(c).slice(0, 3);
    d.followed = d.followed || [];
    const nextOpen = open.find((h) => !d.followed.includes(h.id));
    if (nextOpen) return { step: `h:${nextOpen.id}`, ask: `Is the hindrance "${nextOpen.description}" (raised ${dl(nextOpen.raisedOn)}) resolved now?` };
    if (d.issues === undefined) return { step: 'issues', ask: 'Any new hindrances or issues on site today? Say "none" if not.' };
    if (d.plan_tomorrow === undefined) return { step: 'plan', ask: 'What is the plan for tomorrow?' };
    return { commit: true };
  },
  answer(d, c, t, step) {
    if (step.startsWith('h:')) {
      const id = step.slice(2);
      const yn = X.yesNo(t);
      const resolvedWords = /\b(resolved|fixed|solved|ho gaya|theek|thik|clear|closed)\b/i.test(t) && !/\b(not|nahi|na)\b/i.test(t);
      if (yn === null && !resolvedWords && !C.isNone(t)) {
        const h = (c.openHindrances || []).find((x) => x.id === id);
        return { retry: h ? `Please answer yes or no: is "${h.description}" resolved?` : 'Please answer yes or no: is it resolved?' };
      }
      d.followed.push(id);
      if (yn === true || (yn === null && resolvedWords)) (d.resolved = d.resolved || []).push(id);
      return {};
    }
    if (step === 'issues') { d.issues = C.isNone(t) || X.isNothing(t) ? '' : String(t).trim(); return {}; }
    if (step === 'plan') { d.plan_tomorrow = String(t).trim(); return {}; }
    return {};
  },
  onConflictNo() { return ''; },
  unsure(d, step) {
    if (step.startsWith('h:')) d.followed.push(step.slice(2));
    if (step === 'issues') d.issues = null;
    if (step === 'plan') d.plan_tomorrow = null;
  },
  free(t) {
    const raw = String(t);
    const out = {};
    const iss = raw.match(/\b(?:issues?|hindrances?|problems?|dikkat)\s*[:-]\s*([^.\n]+)/i);
    if (iss) out.issues = iss[1].trim();
    const plan = raw.match(/\b(?:plan (?:for )?tomorrow|tomorrow(?:'s)? plan|tomorrow|kal ka plan|kal)\s*[:-]\s*([^.\n]+)/i) || raw.match(/\bplan(?:ned)? (?:for )?tomorrow\s+(?:is\s+)?([^.\n]+)/i);
    if (plan) out.plan_tomorrow = plan[1].trim();
    return Object.keys(out).length ? out : null;
  },
  record: (d) => ({ issues: d.issues ?? null, plan_tomorrow: d.plan_tomorrow ?? null }),
  items(d, c) {
    // resolved: close it, and the same hindrance raised on other days
    const ids = new Set();
    for (const id of d.resolved || []) {
      ids.add(id);
      const h = (c?.openHindrances || []).find((x) => x.id === id);
      if (h) for (const x of c.openHindrances) if (hNorm(x.description) === hNorm(h.description)) ids.add(x.id);
    }
    const ops = [...ids].map((id) => ({ op: 'closeItem', id }));
    if (d.issues) for (const part of d.issues.split(/\s*[;\n]\s*/).filter(Boolean)) ops.push({ op: 'createHindrance', description: part });
    return ops;
  },
};

/* =====================================================================
 * Driver
 * =================================================================== */
function greeting(c) {
  const fl = (c.reportFloors || []).length ? ` — your floors: ${c.reportFloors.length > 3 ? `${c.reportFloors[0]} to ${c.reportFloors[c.reportFloors.length - 1]}` : c.reportFloors.join(', ')}` : '';
  const wk = workLabel(c) ? `${fl ? ',' : ' —'} your work: ${workLabel(c)}` : '';
  const b = c.building ? `${c.building.name}${fl}${wk}` : 'your building';
  // short: no list of what is coming — the questions follow one by one
  if (c.chained) return `Thanks. Now today's site report for ${c.building ? c.building.name : 'your building'}, one by one.`;
  if (c.initiator === 'engineer') return `Thanks ${first(c)} for updating. Let's start today's site report for ${c.building ? c.building.name : 'your building'} one by one.`;
  return `Hi ${first(c)}, today's site report for ${c.building ? c.building.name : 'your building'} (${dl(c.today)}) — one by one. You can say "not sure" or "skip" for anything you don't know.`;
}
const openPrompt = (c) => (workOf(c) && !workOf(c).structure
  ? `Send today's update for your work in your own words — labour by trade (${tradeAsk(c).replace(/ and others$/, '')}), your P&M, safety (STS, observations), procurement for your work, issues and tomorrow's plan. Or say "start" and I'll ask item by item.`
  : `Send today's update in your own words — piles, concrete, labour by trade, P&M, safety (STS, observations), procurement, issues and tomorrow's plan. Or say "start" and I'll ask item by item.`);

function newState(c) {
  return { v: 1, mode: 'checklist', sections: [], idx: 0, cur: null, prefill: {}, record: {}, done: [], notReported: [], corrections: 0, confirmations: [], lastQuestion: '' };
}

function begin(s, c) {
  s.sections = sectionsFor(c);
  s.idx = 0;
  s.cur = null;
  s.mode = 'checklist';
  return nextQuestion(s, c, {});
}

function start(c) {
  const s = newState(c);
  if (!c.building) {
    if (!(c.buildingOptions || []).length) {
      s.mode = 'done';
      return { state: s, message: `Hi ${first(c)}, no building is set up for you yet. Please ask the project office to assign your building.`, done: true };
    }
    s.mode = 'pick';
    s.phase = 'pick';
    s.lastQuestion = `Which building are you reporting for? ${c.buildingOptions.map((o, i) => `${i + 1}. ${o.name}`).join('  ')}`;
    return { state: s, message: `Hi ${first(c)}. ${s.lastQuestion}` };
  }
  const q = begin(s, c);
  s.lastQuestion = q;
  const update = c.todayRecord ? ' A report for today is already saved; your answers will update it.' : '';
  return { state: s, message: `${greeting(c)}${update}\n\n${q}` };
}

/** Moves through the sections: commits finished ones (via out), returns the next question or read-back. */
function nextQuestion(s, c, out) {
  const ctx = { ...c, _pilingRigs: s.record.rigs_working };
  while (s.idx < s.sections.length) {
    const key = s.sections[s.idx];
    const sec = S[key];
    if (!s.cur) s.cur = { key, draft: clone(s.prefill[key]) || {}, step: null, retries: 0, prefilled: Boolean(s.prefill[key]) };
    const r = sec.next(s.cur.draft, ctx);
    if (r.conflict) { s.cur.step = 'conflict'; s.cur.conflict = r.conflict; s.phase = `${key}:conflict`; return r.ask; }
    if (r.ask) {
      if ((s.cur.gaveUp || []).includes(r.step)) { commit(s, ctx, out); continue; }
      s.cur.step = r.step; s.phase = `${key}:${r.step}`; return r.ask;
    }
    if (r.readback) {
      s.cur.step = 'confirm';
      s.phase = `${key}:confirm`;
      const from = s.cur.prefilled && !s.cur.readOnce ? 'From your update: ' : '';
      s.cur.readOnce = true;
      return `${from}${r.readback} Correct?`;
    }
    if (r.commit) commit(s, ctx, out);
  }
  return null;
}

function commit(s, c, out) {
  const key = s.cur.key;
  const sec = S[key];
  const fields = sec.record(s.cur.draft, c);
  out.save = { ...(out.save || {}), ...fields };
  if (sec.items) out.itemOps = [...(out.itemOps || []), ...sec.items(s.cur.draft, c)];
  Object.assign(s.record, fields);
  if (s.cur.draft._ok) for (const k of Object.keys(s.cur.draft._ok)) s.confirmations.push({ section: key, check: k });
  const missing = Object.values(fields).every((v) => v == null || (typeof v === 'object' && !Array.isArray(v) && Object.values(v).every((x) => x == null)));
  if (missing) s.notReported.push(TITLE[key]);
  s.done.push(key);
  s.cur = null;
  s.idx += 1;
}

/** Fill later sections from anything the engineer already said. */
function prefillLater(s, t, c) {
  for (let i = s.idx + 1; i < s.sections.length; i++) {
    const key = s.sections[i];
    if (s.prefill[key]) continue;
    const v = S[key].free(t, c);
    if (v) s.prefill[key] = v;
  }
}

function finish(s, c, out, lead = '') {
  s.mode = 'done';
  s.phase = 'done';
  const nr = s.notReported.length ? ` Not reported: ${s.notReported.join(', ')}.` : '';
  out.done = true;
  out.message = `${lead}Thank you, ${first(c)}. Today's report for ${c.building.name} (${dl(c.today)}) is saved.${nr}`;
  return out;
}

/** Restores parts of a saved state that MongoDB may have dropped because they were empty objects. */
function repairState(s) {
  if (!s || typeof s !== 'object') return s;
  for (const k of ['prefill', 'record']) if (!s[k] || typeof s[k] !== 'object' || Array.isArray(s[k])) s[k] = {};
  for (const k of ['sections', 'done', 'notReported', 'confirmations']) if (!Array.isArray(s[k])) s[k] = [];
  if (typeof s.idx !== 'number') s.idx = 0;
  if (typeof s.corrections !== 'number') s.corrections = 0;
  if (s.cur) {
    if (!s.cur.draft || typeof s.cur.draft !== 'object') s.cur.draft = {};
    if (typeof s.cur.retries !== 'number') s.cur.retries = 0;
  }
  return s;
}

function reply(state, c, answer) {
  return require('./repeatGuard').guard(state, replyGuarded(state, c, answer), (st) => replyGuarded(st, c, 'skip'));
}

function replyGuarded(state, c, answer) {
  const s = repairState(clone(state));
  const t = String(answer || '').trim();
  const out = { state: s, message: '', done: false, save: null, itemOps: [], records: [] };
  out.records.push({ question: s.lastQuestion, category: 'checklist', field: s.cur?.key || s.mode, value: t, kind: 'note' });
  if (s.mode === 'done') throw new Error('Conversation already completed');

  if (s.mode === 'pick') {
    const opts = c.buildingOptions || [];
    const n = C.numbers(C.prep(t)).map((m) => m.value)[0];
    const hit = (n && opts[n - 1]) || opts.find((o) => C.prep(t).includes(o.name.toLowerCase())) || opts.find((o) => o.name.toLowerCase().includes(t.toLowerCase()) && t.length >= 3);
    if (!hit) { out.message = `Sorry, I didn't catch the building. ${s.lastQuestion}`; return out; }
    out.setBuilding = hit.id;
    s.mode = 'checklist';
    out.message = `Okay, ${hit.name}.`;
    return out; // the service loads the building and calls resume()
  }

  if (s.mode === 'open') {
    s.mode = 'checklist';
    const wantsSteps = /^\s*(start|ok|okay|yes|haan|ha|ji|begin|shuru|ask|item by item)\b/i.test(t) && t.split(/\s+/).length <= 4;
    if (!wantsSteps) {
      for (const key of s.sections) { const v = S[key].free(t, c); if (v) s.prefill[key] = v; }
    }
    const got = Object.keys(s.prefill).map((k) => TITLE[k].toLowerCase());
    const lead = wantsSteps ? "Okay, let's go item by item. " : got.length ? `Thanks. I noted: ${got.join(', ')}. I'll read each one back for you to confirm and ask only what is missing.\n\n` : "Thanks. Let's go through today's checklist item by item.\n\n";
    const q = nextQuestion(s, c, out);
    if (!q) return finish(s, c, out, lead);
    s.lastQuestion = q;
    out.message = `${lead}${q}`;
    return out;
  }

  const cur = s.cur;
  const sec = S[cur.key];
  let lead = '';
  const u = unsure(t);

  if (u === 'skip' && cur.step !== 'conflict') {
    s.cur.draft = Object.fromEntries(Object.keys(sec.record({}, c)).map((k) => [k, null]));
    out.save = { ...(out.save || {}) };
    s.notReported.push(TITLE[cur.key]);
    s.done.push(cur.key);
    s.cur = null;
    s.idx += 1;
    lead = `Okay, skipping ${TITLE[cur.key].toLowerCase()} — it is saved as Not reported. `;
  } else if (cur.step === 'confirm') {
    const yn = X.confirmYes(t);
    const numbersSaid = C.hasNumber(t);
    const fresh0 = numbersSaid ? sec.free(t, c) || tryAnswer(sec, c, t) : null;
    const sameFigures = fresh0 && Object.entries(fresh0).every(([k, v]) => JSON.stringify(v) === JSON.stringify(cur.draft[k]));
    if (yn === true && (!numbersSaid || !fresh0 || sameFigures)) {
      // "haan", "bilkul", "sab sahi hai", "haan 12 sahi hai" (the same figures repeated)
      commit(s, c, out);
      lead = 'Saved. ';
    } else if ((cur.fixes || 0) >= 2 && yn !== false) {
      // already corrected twice: save the latest figures instead of asking again
      commit(s, c, out);
      lead = 'Saved with your latest figures. ';
    } else if (u === 'unsure') {
      if (!cur.unsureOnce) { cur.unsureOnce = true; out.message = `Please say "yes" if these figures are right, or tell me the correct figures. If you don't have them, say "skip".`; s.lastQuestion = out.message; return out; }
      s.cur.draft = Object.fromEntries(Object.keys(sec.record({}, c)).map((k) => [k, null]));
      s.notReported.push(TITLE[cur.key]);
      s.done.push(cur.key);
      s.cur = null;
      s.idx += 1;
      lead = `Okay, ${TITLE[cur.key].toLowerCase()} is saved as Not reported. `;
    } else {
      // a correction: try to read the new figures from this answer, else ask the section again
      s.corrections += 1;
      cur.fixes = (cur.fixes || 0) + 1;
      const fresh = fresh0 || sec.free(t, c);
      if (fresh) {
        cur.draft = { ...stripMeta(cur.draft), ...fresh, _ok: {} };
        if (cur.key === 'piling') delete cur.draft._derived;
        if (cur.key === 'piling' && fresh.piles_today !== undefined && fresh.piles_cumulative === undefined) delete cur.draft.piles_cumulative;
        lead = 'Updated. ';
      } else if (yn === null && cur.fixes <= 1) {
        // not understood: ask once more instead of starting the section again
        out.message = `Sorry, I didn't catch that. Please say "yes" if it is right, or tell me the correct figures.`;
        s.lastQuestion = out.message;
        return out;
      } else {
        cur.draft = {};
        cur.prefilled = false;
        lead = `Okay, let's correct ${TITLE[cur.key].toLowerCase()}. `;
      }
    }
  } else if (cur.step === 'conflict') {
    const yn = u ? true : X.confirmYes(t);
    if (yn === true) {
      cur.draft._ok = { ...(cur.draft._ok || {}), [cur.conflict]: true };
      lead = 'Noted, I will keep that figure. ';
    } else if (yn === false || C.hasNumber(t)) {
      s.corrections += 1;
      const msg = sec.onConflictNo(cur.draft, cur.conflict);
      if (C.hasNumber(t)) {
        const fresh = sec.free(t, c) || tryAnswer(sec, c, t);
        if (fresh) Object.assign(cur.draft, fresh);
      }
      const q = nextQuestion(s, c, out);
      if (msg && s.cur && s.cur.key === cur.key && s.cur.step !== 'confirm' && s.cur.step !== 'conflict') { s.lastQuestion = msg; out.message = msg; return out; }
      if (!q) return finish(s, c, out);
      s.lastQuestion = q;
      out.message = q;
      return out;
    } else if (!cur.conflictAsked) {
      cur.conflictAsked = true;
      out.message = `Please answer yes or no. ${s.lastQuestion}`;
      return out;
    } else {
      cur.draft._ok = { ...(cur.draft._ok || {}), [cur.conflict]: true };
      lead = 'I will keep that figure and mark it for checking. ';
    }
  } else if (u === 'unsure') {
    sec.unsure(cur.draft, cur.step);
    cur.gaveUp = [...(cur.gaveUp || []), cur.step];
    lead = 'No problem, I will mark that as Not reported. ';
  } else {
    const r = sec.answer(cur.draft, { ...c, _pilingRigs: s.record.rigs_working }, t, cur.step);
    if (r.retry) {
      cur.retries += 1;
      if (cur.retries > 2) {
        sec.unsure(cur.draft, cur.step);
        cur.gaveUp = [...(cur.gaveUp || []), cur.step];
        cur.retries = 0;
        lead = 'I will mark that as Not reported for now. ';
      } else {
        out.message = `Sorry, I didn't catch that. ${r.retry} You can also say "not sure".`;
        s.lastQuestion = out.message;
        return out;
      }
    } else {
      cur.retries = 0;
      prefillLater(s, t, c);
      if (r.goto) { cur.step = r.goto; s.phase = `${cur.key}:${r.goto}`; s.lastQuestion = r.ask; out.message = r.ask; return out; }
    }
  }

  const q = nextQuestion(s, c, out);
  if (!q) return finish(s, c, out, lead);
  s.lastQuestion = q;
  out.message = `${lead}${q}`;
  return out;
}

/** After the building was chosen (pick step): start the checklist. */
function resume(state, c) {
  const s = repairState(clone(state));
  const q = begin(s, c);
  s.lastQuestion = q;
  return { state: s, message: `${greeting(c)}\n\n${q}` };
}

const stripMeta = (d) => Object.fromEntries(Object.entries(d).filter(([k]) => !k.startsWith('_')));
function tryAnswer(sec, c, t) {
  const probe = {};
  const step = { piling: 'today', concrete: 'main', slab: 'cast', labour: 'main', pm: 'main', invoice: 'main', safety: 'sts', procurement: 'main' }[Object.keys(S).find((k) => S[k] === sec)];
  if (!step) return null;
  const r = sec.answer(probe, c, t, step);
  return r.retry || !Object.keys(probe).length ? null : probe;
}

const progress = (state) => (state && Array.isArray(state.sections) ? { step: Math.min(state.idx + 1, state.sections.length || 1), total: state.sections.length || 1, mode: state.mode, section: state.cur ? TITLE[state.cur.key] : null } : null);

module.exports = { start, reply, resume, sectionsFor, facts, progress, TITLE, unsure, _sections: S };
