/**
 * Constraints dashboard: every constraint the engineers report, grouped into constraint types
 * ("Cement shortage", "Piling rig breakdown", "Rain", …) with how often each type comes back
 * (Daily / Every 2–3 days / Weekly / Monthly / Once).
 *
 * Sources
 *  - activity conversations: the delay reason the engineer gave for an activity (ProgressUpdate)
 *  - issues raised as action items / hindrances (OpenItem; not routine safety observations of the daily report)
 *  - the daily site report: hindrances, material shortages and P&M breakdowns
 * The same constraint at the same place on the same day is counted once.
 * Admin rules (keyword / rename / merge / move) characterise constraints in the engineers' own words.
 */
const M = require('../models');
const F = require('../config/formulas');
const P = require('./planning');
const X = require('./extractor');
const R = require('./buildingRollup');

const D = F.DEFAULTS;
const CAT_LABEL = Object.fromEntries(D.constraintCategories.map((c) => [c.key, c.label]));
const uniq = (a) => [...new Set(a)];
const cap = (t) => String(t || '').replace(/^./, (c) => c.toUpperCase());
const slug = (t) => F.normName(t).replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'general';
const UTIL_POWER = /\b(power|electricity|electric supply|electrical supply|light|bijli|current|power cut|power failure|no power|dg fuel|diesel)\b/;
// materials the procurement list does not name
const MORE_MATERIALS = [['Shuttering material', /\b(shuttering|formwork|form work)\b/], ['Bricks', /\b(bricks?|eent|int)\b/], ['Blocks', /\b(blocks?|aac)\b/], ['Tiles', /\btiles?\b/],
  ['Pipes', /\bpipes?\b/], ['Cables / wires', /\b(cables?|wires?)\b/], ['Paint', /\bpaint\b/], ['Glass', /\bglass\b/], ['Doors / windows', /\b(doors?|windows?)\b/]];
const UTIL_WATER = /\b(water supply|no water|pani|water tanker|water shortage)\b/;
const SITE = /\b(access|road|space|vacant|work ?front|jagah|jagha|gate|traffic|neighbour|neighbor|police|encroach|site blocked|blocked)\b/;
const DRAWING = /\b(drawing|drawings|design|gfc|architect|naksha|structural consultant|revised detail)\b/;
const PAYMENT = /\b(payment|bill|billing|funds|paisa|paise)\b/;
const SAFETY = /\b(harness|helmet|ppe|edge protection|guard ?rail|accident|injury|injured|unsafe|fall|fell|near miss|fire)\b/;
const NONE_RE = /^\s*(no|none|nothing|nil|na|n\/a|no issues?|no constraints?|no problems?|none reported|koi nahi|kuch nahi|koi (issue|problem|dikkat) nahi( hai)?|sab (theek|thik|badhiya)( hai)?|all (ok|good|fine)|ok)\s*[.!]*\s*$/i;
// "no issue" is not a constraint (short answers only: "no shortage but crane breakdown" still is one)
const NONE = { test: (t) => NONE_RE.test(String(t || '')) || (String(t || '').trim().split(/\s+/).length <= 5 && X.isNothing(String(t || ''))) };
const WEATHER = [['Rain', /\b(rain|raining|baarish|barish|monsoon|waterlogging|water logging)\b/], ['Storm / wind', /\b(storm|wind|cyclone|aandhi)\b/], ['Heat', /\b(heat|heatwave|garmi)\b/], ['Fog / cold', /\b(fog|cold|thand)\b/]];

/** Category, subject and label of a constraint from the engineer's words (and a category hint). */
function classify(text, hint, rules = []) {
  const raw = String(text || '').trim();
  const x = ` ${X.normalizeText(raw)} `;
  for (const r of rules) {
    const words = String(r.pattern || '').split(',').map((w) => F.normName(w)).filter(Boolean);
    if (words.some((w) => x.includes(` ${w} `) || x.includes(w))) return { category: r.category || 'other', subject: r.label, label: r.label, rule: String(r._id) };
  }
  let category = hint && hint !== 'delay' && hint !== 'hindrance' && hint !== 'action' && CAT_LABEL[hint] ? hint : null;
  const pmOf = () => [...D.pmTypes].sort((a, z) => z.type.length - a.type.length).find((tp) => [tp.type.toLowerCase(), ...tp.words].some((w) => new RegExp(`\\b${w}s?\\b`).test(x)));
  const tradeOf = () => D.trades.find((tr) => tr.key !== 'other' && tr.words.some((w) => new RegExp(`\\b${w}s?\\b`).test(x)));
  if (!category) {
    // the cause the engineer names comes first ("drawing nahi aaya" is a drawing constraint, not a material one)
    if (SAFETY.test(x)) category = 'safety';
    else if (DRAWING.test(x)) category = 'drawing';
    else if (UTIL_POWER.test(x) && !/\bpower (trowel|tool)/.test(x)) category = 'utilities';
    else if (UTIL_WATER.test(x)) category = 'utilities';
    else if (PAYMENT.test(x)) category = 'payment';
    else {
      const cats = X.classifyReason(raw);
      category = cats.find((c) => CAT_LABEL[c])
        || (tradeOf() ? 'manpower' : pmOf() ? 'machinery' : D.materials.some((m) => m.words.some((w) => new RegExp(`\\b${w}\\b`).test(x))) || MORE_MATERIALS.some(([, re]) => re.test(x)) ? 'material' : SITE.test(x) ? 'site' : 'other');
    }
  }
  if (category === 'material') {
    const own = D.materials.find((m) => m.words.some((w) => new RegExp(`\\b${w}\\b`).test(x)));
    const named = X.findMaterials(raw)[0];
    const more = MORE_MATERIALS.find(([, re]) => re.test(x));
    const subject = own?.label || (more ? more[0] : null) || (named ? cap(named) : null);
    if (subject) return { category, subject, label: own?.justInTime ? `${subject} delay` : `${subject} shortage` };
    if (pmOf()) category = 'machinery'; // "concrete pump not available"
    else return { category, subject: 'material', label: 'Material shortage' };
  }
  if (category === 'manpower') {
    const t = tradeOf();
    return { category, subject: t?.key || 'labour', label: t ? `${t.label}s short` : 'Labour shortage' };
  }
  if (category === 'machinery') {
    const pm = pmOf();
    return { category, subject: pm?.type || 'equipment', label: `${pm?.type || 'Equipment'} breakdown / repair` };
  }
  if (category === 'weather') {
    const w = WEATHER.find(([, re]) => re.test(x));
    return { category, subject: w ? w[0] : 'weather', label: w ? w[0] : 'Weather' };
  }
  if (category === 'utilities') return UTIL_POWER.test(x) ? { category, subject: 'power', label: 'Power cut' } : { category, subject: 'water', label: 'Water supply' };
  const fixed = { drawing: 'Drawing / design pending', approval: 'Approval pending', payment: 'Payment pending', site: 'Site access / space', quality: 'Quality issue / rework', safety: 'Safety issue' };
  if (fixed[category]) return { category, subject: category, label: fixed[category] };
  const words = raw.replace(/[^\w\s/&-]/g, ' ').split(/\s+/).filter(Boolean).slice(0, 5).join(' ');
  return { category: 'other', subject: slug(words), label: cap(words) || 'Other' };
}
const keyOf = (c) => `${c.category}:${slug(c.subject)}`;

/* ---------------- collect ---------------- */
async function collect({ from, to, project, buildings } = {}) {
  const pq = project ? { project } : {};
  const rules = await M.ConstraintRule.find({}).lean();
  const keywordRules = rules.filter((r) => r.kind === 'keyword');
  const [projects, masters] = await Promise.all([M.Project.find(project ? { _id: project } : {}).select('name').lean(), M.Building.find({ ...pq }).select('name project projectBuilding').lean()]);
  const projName = new Map(projects.map((p) => [String(p._id), p.name]));
  const masterById = new Map(masters.map((b) => [String(b._id), b]));
  // activity building name -> dashboard building name (Buildings page name when linked)
  const nameOf = (projectId, building) => {
    // one building = all its floors ("Hospital 1B - 1st Floor" is Hospital 1B)
    const m = masters.find((b) => String(b.project) === String(projectId) && R.sameBuilding(b.projectBuilding || b.name, building));
    return m ? m.name : R.baseBuilding(building) || '';
  };
  const occ = [];
  const push = (o) => {
    if (!o.date || o.date < from || o.date > to) return;
    if (!String(o.text || '').trim() || NONE.test(o.text)) return;
    if (!projName.has(String(o.project))) return;
    const c = classify(o.text, o.hint, keywordRules);
    occ.push({ ...o, ...c, key: keyOf(c), projectName: projName.get(String(o.project)) });
  };

  // 1. delay reasons from activity conversations
  const pus = await M.ProgressUpdate.find({ ...pq, date: { $gte: from, $lte: to } }).lean();
  const withReason = pus.filter((u) => u.delayReason || u.delayCategory || u.equipment?.operational === false || u.manpower?.additionalRequired || u.material?.items);
  const actIds = uniq(withReason.map((u) => String(u.activity)));
  const acts = actIds.length ? await M.WorkItem.find({ _id: { $in: actIds } }).select('activity building floor project').lean() : [];
  const actById = new Map(acts.map((a) => [String(a._id), a]));
  for (const u of withReason) {
    const a = actById.get(String(u.activity)) || {};
    const text = u.delayReason || [u.equipment?.operational === false ? `${u.equipment.name || 'equipment'} breakdown` : '', u.manpower?.additionalRequired ? `${u.manpower.trade || 'labour'} short` : '', u.material?.items ? `${u.material.items} shortage` : ''].filter(Boolean).join(', ');
    push({ id: `pu:${u._id}`, date: u.date, project: u.project, building: nameOf(u.project, a.building), floor: R.floorOf(a), activity: a.activity || u.activityName || '', text, hint: u.delayCategory, source: 'Activity update', conversation: u.conversation || null });
  }

  // 2. issues raised as open items (action items) and hindrances
  const fromDate = new Date(`${from}T00:00:00Z`);
  fromDate.setUTCDate(fromDate.getUTCDate() - 1);
  const items = (await M.OpenItem.find({ ...pq, category: { $nin: ['action'] } }).lean()).filter((o) => !(o.category === 'safety' && o.buildingId)); // routine safety observations of the daily report: Safety dashboard
  // where an item raised in a conversation belongs: its activity, or the activity the conversation was about
  const convIds = uniq(items.filter((o) => !o.workItem && o.sourceConversation).map((o) => String(o.sourceConversation)));
  const convPus = convIds.length ? await M.ProgressUpdate.find({ conversation: { $in: convIds } }).select('conversation activity').lean() : [];
  const moreActs = uniq([...items.filter((o) => o.workItem).map((o) => String(o.workItem)), ...convPus.map((u) => String(u.activity))]).filter((id) => !actById.has(id));
  for (const a of moreActs.length ? await M.WorkItem.find({ _id: { $in: moreActs } }).select('activity building floor project').lean() : []) actById.set(String(a._id), a);
  const actsOfConv = new Map();
  for (const u of convPus) { const k = String(u.conversation); if (!actsOfConv.has(k)) actsOfConv.set(k, []); if (actById.has(String(u.activity))) actsOfConv.get(k).push(actById.get(String(u.activity))); }
  for (const o of items) {
    const date = o.raisedOn || P.dayKey(o.createdAt);
    const b = o.buildingId ? masterById.get(String(o.buildingId)) : null;
    let act = o.workItem ? actById.get(String(o.workItem)) : null;
    if (!act && !b && !o.building && o.sourceConversation) {
      const list = actsOfConv.get(String(o.sourceConversation)) || [];
      act = list.length === 1 ? list[0] : list.find((a) => F.normName(o.description).includes(F.normName(a.activity))) || null;
    }
    // an item raised in a conversation is the follow-up ("Make the rig operational"); the engineer's own words are in the activity update
    push({
      id: `oi:${o._id}`, date, project: o.project, building: b ? b.name : act ? nameOf(o.project, act.building) : nameOf(o.project, o.building), floor: o.floor || (act ? R.floorOf(act) : R.splitBuilding(o.building).floor), activity: act?.activity || '',
      text: o.description, hint: o.category, source: o.buildingId ? 'Daily report' : 'Action item', followUp: Boolean(o.workItem || o.sourceConversation), open: o.status === 'open', conversation: o.sourceConversation || null,
    });
  }

  // 3. daily site report: hindrances, shortages, P&M breakdowns
  const recs = await M.DailyRecord.find({ ...pq, date: { $gte: from, $lte: to } }).lean();
  for (const r of recs) {
    const b = masterById.get(String(r.building));
    const base = { date: r.date, project: r.project, building: b?.name || r.buildingName || '', floor: '', activity: '', source: 'Daily report' };
    // report fields first, the engineer's own words last (the table quotes the latest words)
    for (const m of Array.isArray(r.procurement?.shortages) ? r.procurement.shortages : []) push({ ...base, id: `dr:${r._id}:s:${m}`, text: `${m} shortage`, hint: 'material' });
    for (const p of Array.isArray(r.pm) ? r.pm : []) if (p.breakdown > 0) push({ ...base, id: `dr:${r._id}:pm:${p.type}`, text: `${p.type} breakdown (${p.breakdown} of ${p.on_site})`, hint: 'machinery' });
    String(r.issues || '').split(/\s*[;\n]\s*/).filter(Boolean).forEach((t, i) => push({ ...base, id: `dr:${r._id}:i${i}`, text: t }));
  }

  // admin rules: move an occurrence, rename / re-categorise / merge a type
  const occRule = new Map(rules.filter((r) => r.kind === 'occurrence').map((r) => [r.occurrenceId, r]));
  const typeRule = new Map(rules.filter((r) => r.kind === 'type').map((r) => [r.key, r]));
  for (const o of occ) {
    const mv = occRule.get(o.id);
    if (mv?.key) { o.movedFrom = o.key; o.key = mv.key; }
    let guard = 0;
    while (typeRule.get(o.key)?.mergeInto && guard++ < 5) { o.mergedFrom = o.mergedFrom || o.key; o.key = typeRule.get(o.key).mergeInto; }
    const tr = typeRule.get(o.key);
    if (tr?.label) o.label = tr.label;
    if (tr?.category) o.category = tr.category;
    if (mv?.key && !tr?.label) {
      const [cat, sub] = mv.key.split(':');
      o.category = cat; o.label = mv.label || cap(sub.replace(/-/g, ' '));
    }
  }

  // one per constraint type, place and day
  const seen = new Map();
  for (const o of occ) {
    const k = `${o.key}|${o.date}|${F.normName(o.building)}|${F.normName(o.floor)}`;
    const prev = seen.get(k);
    if (!prev) seen.set(k, { ...o, ids: [o.id], texts: o.followUp ? [] : [o.text], followUps: o.followUp ? [o.text] : [], sources: [o.source] });
    else {
      prev.ids.push(o.id);
      const bucket = o.followUp ? prev.followUps : prev.texts;
      if (!bucket.includes(o.text)) bucket.push(o.text);
      if (!prev.sources.includes(o.source)) prev.sources.push(o.source);
      prev.open = prev.open || o.open;
      if (!prev.activity && o.activity) prev.activity = o.activity;
    }
  }
  let list = [...seen.values()];
  const wanted = (Array.isArray(buildings) ? buildings : String(buildings || '').split(',')).map((b) => F.normName(b)).filter(Boolean);
  if (wanted.length) list = list.filter((o) => wanted.includes(F.normName(o.building)));
  return { occurrences: list.sort((a, z) => (a.date < z.date ? -1 : 1)), rules };
}

/* ---------------- dashboard ---------------- */
async function dashboard(q = {}) {
  const today = P.dayKey();
  const to = /^\d{4}-\d{2}-\d{2}$/.test(q.to || '') ? q.to : today;
  const from = /^\d{4}-\d{2}-\d{2}$/.test(q.from || '') && q.from <= to ? q.from : F.addDays(to, -89);
  const groupBy = q.groupBy === 'building' ? 'building' : 'type';
  const { occurrences, rules } = await collect({ from, to, project: q.project || undefined, buildings: q.buildings });
  const cal = F.calendar({});
  const activeFrom = F.addDays(to, -(D.constraintFrequency.activeDays - 1));

  const groups = new Map();
  for (const o of occurrences) {
    const gk = groupBy === 'building' ? `${o.key}@@${o.building}` : o.key;
    if (!groups.has(gk)) groups.set(gk, []);
    groups.get(gk).push(o);
  }
  const types = [...groups.entries()].map(([gk, list]) => {
    const dates = list.map((o) => o.date);
    const fq = F.constraintFrequency(dates, cal);
    const last = dates[dates.length - 1];
    const rule = rules.find((r) => r.kind === 'type' && r.key === list[0].key);
    return {
      id: gk, key: list[0].key, label: list[0].label, category: list[0].category, categoryLabel: CAT_LABEL[list[0].category] || cap(list[0].category),
      building: groupBy === 'building' ? list[0].building : undefined,
      frequency: fq.band, frequencyLabel: fq.label, medianGap: fq.medianGap, reports: list.length, days: fq.days,
      firstSeen: dates[0], lastSeen: last, active: last >= activeFrom && fq.band !== 'once',
      buildings: uniq(list.map((o) => o.building).filter(Boolean)), floors: uniq(list.map((o) => o.floor).filter(Boolean)), activities: uniq(list.map((o) => o.activity).filter(Boolean)).slice(0, 6),
      sources: uniq(list.flatMap((o) => o.sources)), open: list.filter((o) => o.open).length,
      examples: (uniq(list.flatMap((o) => o.texts)).length ? uniq(list.flatMap((o) => o.texts)) : uniq(list.flatMap((o) => o.followUps))).slice(-3),
      dates: uniq(dates),
      note: rule?.note || null, characterised: Boolean(rule || list.some((o) => o.rule)),
    };
  });
  const bandOrder = [...D.constraintFrequency.bands.map((b) => b.key), 'once'];
  types.sort((a, z) => bandOrder.indexOf(a.frequency) - bandOrder.indexOf(z.frequency) || z.days - a.days || z.reports - a.reports);

  const wdPeriod = F.workingDays(from, to, cal);
  const daysWith = uniq(occurrences.map((o) => o.date)).length;
  const byCategory = D.constraintCategories.map((c) => ({
    key: c.key, label: c.label,
    reports: occurrences.filter((o) => o.category === c.key).length,
    types: uniq(occurrences.filter((o) => o.category === c.key).map((o) => o.key)).length,
  })).filter((c) => c.reports);
  const typeLevel = groupBy === 'type' ? types : [...new Map(types.map((t) => [t.key, t])).values()];
  const byFrequency = [...D.constraintFrequency.bands, D.constraintFrequency.once].map((b) => ({ key: b.key, label: b.label, types: types.filter((t) => t.frequency === b.key).length, reports: types.filter((t) => t.frequency === b.key).reduce((n, t) => n + t.reports, 0) }));
  // weekly trend (weeks starting Monday), top categories
  const weekOf = (k) => { const d = new Date(`${k}T00:00:00Z`); const wd = (d.getUTCDay() + 6) % 7; return F.addDays(k, -wd); };
  const weeks = [];
  for (let w = weekOf(from); w <= to; w = F.addDays(w, 7)) weeks.push(w);
  const topCats = [...byCategory].sort((a, z) => z.reports - a.reports).slice(0, 5).map((c) => c.key);
  const trend = { weeks, series: topCats.map((c) => ({ key: c, label: CAT_LABEL[c], values: weeks.map((w) => occurrences.filter((o) => o.category === c && weekOf(o.date) === w).length) })) };
  const top = [...byCategory].sort((a, z) => z.reports - a.reports)[0] || null;

  return {
    kind: 'constraints', today, from, to, asOf: to, groupBy,
    categories: D.constraintCategories, bands: [...D.constraintFrequency.bands.map(({ key, label }) => ({ key, label })), D.constraintFrequency.once],
    kpis: {
      reports: occurrences.length, types: typeLevel.length,
      daily: types.filter((t) => t.frequency === 'daily').length, every23: types.filter((t) => t.frequency === 'every_2_3_days').length,
      weekly: types.filter((t) => t.frequency === 'weekly').length, monthly: types.filter((t) => t.frequency === 'monthly').length,
      active: types.filter((t) => t.active).length,
      topCategory: top ? { key: top.key, label: top.label, reports: top.reports } : null,
      daysWithConstraints: daysWith, workingDays: wdPeriod,
    },
    byCategory, byFrequency, trend, types,
    filters: { buildings: uniq(occurrences.map((o) => o.building).filter(Boolean)).sort(), projects: uniq(occurrences.map((o) => `${o.project}|${o.projectName}`)).map((x) => ({ id: x.split('|')[0], name: x.split('|')[1] })) },
    rules: rules.filter((r) => r.kind === 'keyword').map((r) => ({ id: r._id, pattern: r.pattern, label: r.label, category: r.category, categoryLabel: CAT_LABEL[r.category] || r.category })),
  };
}

/** Every report of one constraint type (drill-down), newest first. */
async function occurrencesOf(key, q = {}) {
  const today = P.dayKey();
  const to = /^\d{4}-\d{2}-\d{2}$/.test(q.to || '') ? q.to : today;
  const from = /^\d{4}-\d{2}-\d{2}$/.test(q.from || '') ? q.from : F.addDays(to, -89);
  const { occurrences } = await collect({ from, to, project: q.project || undefined, buildings: q.buildings });
  return occurrences.filter((o) => o.key === key && (!q.building || o.building === q.building)).reverse()
    .map((o) => ({ id: o.ids[0], ids: o.ids, date: o.date, building: o.building, floor: o.floor, activity: o.activity, texts: o.texts.length ? o.texts : o.followUps, followUps: o.texts.length ? o.followUps : [], sources: o.sources, open: Boolean(o.open), conversation: o.conversation, movedFrom: o.movedFrom || null }));
}

module.exports = { dashboard, occurrencesOf, classify, keyOf, collect, CAT_LABEL, NONE };
