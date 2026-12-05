/* Test fixture only: sample projects and records used by the automated tests. The app itself never adds this data. */
/**
 * Sample buildings for the dashboards: Hospital, Tower A and Tower B, with four months of daily
 * chat records ending yesterday. Used by `npm run seed`, the tests and the browser demo.
 * This is clearly labelled example data; the app itself never invents site data.
 */
const F = require('../../src/config/formulas');

// deterministic random numbers, so the sample is the same on every run
function rng(seedText) {
  let a = [...seedText].reduce((h, c) => (Math.imul(h, 31) + c.charCodeAt(0)) | 0, 7);
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const dayAt = (key, hourUtc = 12) => new Date(`${key}T${String(hourUtc).padStart(2, '0')}:00:00.000Z`);

// example holiday list (replace with your company calendar in building master data)
const HOLIDAYS = ['2026-01-26', '2026-03-04', '2026-08-15', '2026-10-02', '2026-10-20', '2026-11-09', '2026-12-25', '2027-01-26', '2027-03-22', '2027-08-15', '2027-10-02'];

const OBSERVATIONS = [
  'Worker without safety harness at height', 'Open excavation edge without barricade', 'Loose electrical cable near work area',
  'Missing toe board on scaffold', 'Rebar offcuts lying in walkway', 'No fire extinguisher near DG set', 'Unguarded rebar ends (no caps)',
  'Helmet chin strap not used', 'Ladder not tied at top', 'Welding without fire watch',
];

function profiles(T) {
  const ms = (n) => F.monthStart(F.monthOf(F.addMonths(T, n)));
  return [
    {
      key: 'hospital', name: 'Hospital', project: 'mc',
      engineer: { name: 'Ravi Sharma', email: 'ravi@site.local', phone: '+91 98000 00011' },
      startDate: ms(-4),
      totals: { piles: 320, concreteM3: 9500, slabs: 6, slabAreaM2: 1800 },
      baseline: {},
      pileTarget: 178, // cumulative piles reported up to yesterday
      pileRate: [1.0, 1.7, 2.0, 2.3], rigs: [1, 2, 2, 3],
      pileTargets: [45, 55, 60, 60, 55, 45], // Aug … Jan (monthly targets entered by the admin)
      invoiceTarget: [8000000, 15000000, 15000000, 15000000, 15000000, 15000000, 15000000, 15000000, 15000000, 15000000], invoiceFactor: 0.74,
      labour: { mason: 11, carpenter: 7, bar_bender: 10, helper: 30, operator: 5 },
      plannedPM: [['Piling rig', 3], ['Excavator', 2], ['Hydra crane', 1], ['Concrete pump', 1], ['DG set', 2]],
      owners: ['Safety officer', 'Piling foreman', 'Electrical supervisor', 'Housekeeping team'],
      stsMiss: 0.16, obsPerDay: 1.1,
      hindrances: ['Rain stopped piling after 2 pm', 'Cement shortage, pile concreting delayed', 'Electric supply off for 3 hours', 'Rebar cage for pile short, fabrication redone', 'Boulder strata at pile group P5 slowing boring', 'Rig 2 winch rope replaced'],
      stock: { cement: 900, steel: 75, rmc: 0, sand: 140, aggregate: 260 },
    },
    {
      key: 'towerA', name: 'Tower A', project: 'bcp',
      engineer: { name: 'Sanjay Verma', email: 'sanjay@site.local', phone: '+91 98000 00012' },
      startDate: ms(-11),
      totals: { piles: 240, concreteM3: 14000, slabs: 12, slabAreaM2: 850 },
      baseline: { piles: 240, concreteM3: 6800 },
      cycles: [17, 18, 19, 16, 20, 18, 17, 19, 18, 17, 18, 18],
      columnConcrete: [10, 28, 0.6],
      invoiceTarget: Array(24).fill(22000000), invoiceFactor: 0.9,
      labour: { mason: 14, carpenter: 18, bar_bender: 15, helper: 40, electrician: 3, plumber: 2, operator: 4 },
      plannedPM: [['Tower crane', 1], ['Hydra crane', 1], ['Concrete pump', 1], ['Passenger hoist', 1], ['Material hoist', 1], ['DG set', 2]],
      owners: ['Safety officer', 'Shuttering foreman', 'Electrical supervisor', 'Housekeeping team'],
      stsMiss: 0.05, obsPerDay: 1.4,
      hindrances: ['Shuttering material short for slab', 'Carpenters short by about 8', 'Concrete pump breakdown, pour delayed', 'Tower crane down for maintenance', 'Revised beam drawing awaited', 'RMC truck delayed 3 hours'],
      stock: { cement: 2600, steel: 95, rmc: 0, sand: 150, aggregate: 420 },
    },
    {
      key: 'towerB', name: 'Tower B', project: 'bcp',
      engineer: { name: 'Kiran Iyer', email: 'kiran@site.local', phone: '+91 98000 00013' },
      startDate: ms(-9),
      totals: { piles: 180, concreteM3: 12500, slabs: 10, slabAreaM2: 900 },
      baseline: { piles: 162, concreteM3: 6200 },
      pileRest: 18, // remaining piles finished in the first weeks of the records
      cycles: [15, 14, 16, 14, 15, 14, 15, 15, 14, 15],
      columnConcrete: [12, 30, 0.65],
      raftPours: 3,
      invoiceTarget: Array(24).fill(18000000), invoiceFactor: 1.02,
      labour: { mason: 13, carpenter: 22, bar_bender: 16, helper: 38, electrician: 2, operator: 4 },
      plannedPM: [['Tower crane', 1], ['Hydra crane', 1], ['Concrete pump', 1], ['Material hoist', 1], ['DG set', 2], ['Excavator', 1]],
      owners: ['Safety officer', 'Shuttering foreman', 'Housekeeping team'],
      stsMiss: 0.02, obsPerDay: 0.9,
      hindrances: ['Water seepage in lift pit', 'Steel delivery late by one day', 'Labour absent after festival'],
      stock: { cement: 3100, steel: 64, rmc: 0, sand: 210, aggregate: 330 },
    },
  ];
}

/** Engineer-style free text for a day's record (stored as the raw chat). */
function describe(r) {
  const parts = [];
  if (r.piles_today != null) parts.push(`${r.piles_today} piles today${r.piles_cumulative != null ? `, total ${r.piles_cumulative}` : ''}${r.rigs_working != null ? `. ${r.rigs_working} rig${r.rigs_working === 1 ? '' : 's'} working` : ''}`);
  if (Array.isArray(r.concrete)) parts.push(r.concrete.length ? r.concrete.map((c) => `${c.element} concrete ${c.qty_m3} cum`).join(', ') : 'no concrete today');
  if (r.slab?.completed_on) parts.push(`slab ${r.slab.slab_no} casting completed, ${r.slab.area_m2} sqm`);
  if (r.labour) parts.push(Object.entries(r.labour).map(([k, v]) => `${k.replace('_', ' ')} ${v}`).join(', '));
  if (r.pm) parts.push(r.pm.map((p) => `${p.type} ${p.on_site} on site ${p.working} working${p.breakdown ? ` ${p.breakdown} breakdown` : ''}`).join('; '));
  if (r.safety?.sts_raised != null) parts.push(`STS ${r.safety.sts_raised} raised ${r.safety.sts_approved} approved, observations ${r.safety.obs_raised} raised ${r.safety.obs_closed} closed${r.safety.near_misses ? `, ${r.safety.near_misses} near miss` : ''}${r.safety.incidents ? `, ${r.safety.incidents} incident` : ''}`);
  if (r.procurement?.requests != null) parts.push(`${r.procurement.requests} material request, ${r.procurement.pos_issued} PO, ${r.procurement.deliveries} deliveries${r.procurement.shortages?.length ? `, short of ${r.procurement.shortages.join(', ')}` : ''}`);
  if (r.invoice_inr != null) parts.push(`invoice raised ₹${r.invoice_inr.toLocaleString('en-IN')}`);
  if (r.issues) parts.push(`issue: ${r.issues}`);
  if (r.plan_tomorrow) parts.push(`tomorrow: ${r.plan_tomorrow}`);
  return `Engineer: ${parts.join('. ')}.\nAssistant: Read back the figures. Correct?\nEngineer: Yes`;
}

function simulate(p, T) {
  const rand = rng(p.key);
  const pick = (arr) => arr[Math.floor(rand() * arr.length)];
  const between = (a, b) => a + Math.floor(rand() * (b - a + 1));
  const building = { startDate: p.startDate, holidays: HOLIDAYS, totals: p.totals };
  const cal = F.calendar(building);
  const program = F.programOf(building);
  const structureStart = program[1].start;
  const dataFrom = F.addMonths(T, -4) > p.startDate ? F.addMonths(T, -4) : p.startDate;
  const yesterday = F.addDays(T, -1);
  const days = [];
  for (let k = dataFrom; k <= yesterday; k = F.addDays(k, 1)) if (F.isWorkingDay(k, cal)) days.push(k);
  const monthIdx = (k) => Math.max(0, Math.round(F.daysBetween(F.monthStart(F.monthOf(dataFrom)), F.monthStart(F.monthOf(k))) / 30.4));
  const skip = new Set([pick(days.slice(5, 40)), pick(days.slice(50, 90))]); // two days with no report (engineer on leave)

  // ---- slab completions (structure buildings) ----
  const slabDone = []; // { slab_no, start, completed_on }
  if (p.cycles) {
    let prev = F.addDays(structureStart, -1);
    for (let i = 0; i < p.cycles.length; i++) {
      let c = F.addDays(prev, p.cycles[i]);
      while (!F.isWorkingDay(c, cal)) c = F.addDays(c, 1);
      if (c > yesterday) break;
      slabDone.push({ slab_no: i + 1, start_date: F.addDays(prev, 1), completed_on: c, area_m2: p.totals.slabAreaM2 });
      prev = c;
    }
  }
  const baselineSlabs = slabDone.filter((s) => s.completed_on < dataFrom);

  // ---- piles per day ----
  const piles = new Map();
  if (p.pileTarget != null) {
    for (const k of days) piles.set(k, Math.max(0, Math.round(p.pileRate[Math.min(3, monthIdx(k))] + (rand() * 2 - 1))));
    const want = p.pileTarget - (p.baseline.piles || 0);
    const ks = days.filter((k) => !skip.has(k));
    for (const k of skip) piles.set(k, 0);
    let sum = ks.reduce((s, k) => s + piles.get(k), 0);
    while (sum !== want) {
      const k = pick(ks);
      if (sum > want && piles.get(k) > 0) { piles.set(k, piles.get(k) - 1); sum -= 1; }
      else if (sum < want && piles.get(k) < 5) { piles.set(k, piles.get(k) + 1); sum += 1; }
    }
  } else if (p.pileRest) {
    let left = p.pileRest;
    for (const k of days) { if (!left) break; if (skip.has(k)) continue; const n = Math.min(left, between(0, 2) || 1); piles.set(k, n); left -= n; }
  }

  // ---- invoices: last working day of each month ----
  const lastWd = new Set();
  for (const k of days) {
    let next = F.addDays(k, 1);
    while (!F.isWorkingDay(next, cal)) next = F.addDays(next, 1);
    if (F.monthOf(next) !== F.monthOf(k)) lastWd.add(k);
  }
  const startMonth = F.monthOf(p.startDate);
  const invoiceTargetFor = (month) => p.invoiceTarget[Math.round(F.daysBetween(`${startMonth}-01`, `${month}-01`) / 30.4)] ?? null;

  // ---- records ----
  const records = [];
  const items = []; // safety observations and hindrances
  let cum = p.baseline.piles || 0;
  let raftLeft = p.raftPours || 0;
  let openHindrance = null;
  const prQueue = [];
  const hindranceQueue = [...p.hindrances];
  for (const k of days) {
    if (skip.has(k)) continue;
    const m = monthIdx(k);
    const r = { date: k };
    const phase1 = k <= program[0].finish || cum < (p.totals.piles || 0);

    // piling
    if (phase1 && (p.pileTarget != null || (p.pileRest && cum < p.totals.piles))) {
      const n = piles.get(k) || 0;
      cum += n;
      r.piles_today = n;
      r.piles_cumulative = rand() < 0.85 ? cum : null; // some days only "today" is reported
      r.rigs_working = p.rigs ? Math.min(p.rigs[Math.min(3, m)], Math.max(n ? 1 : 0, Math.ceil(n / 1.5))) : (n ? 1 : 0);
    }

    // concrete
    const conc = [];
    if (r.piles_today) conc.push({ element: 'pile', qty_m3: Math.round(r.piles_today * (9 + rand())) });
    if (p.key === 'hospital' && m >= 2 && rand() < 0.3) conc.push({ element: 'pile cap', qty_m3: between(18, 45) });
    if (raftLeft && k < structureStart && cum >= (p.totals.piles || 0) && rand() < 0.35) { conc.push({ element: 'raft', qty_m3: between(280, 330) }); raftLeft -= 1; }
    const slab = slabDone.find((s) => s.completed_on === k);
    if (k >= structureStart && p.cycles) {
      if (slab) conc.push({ element: 'slab', qty_m3: Math.round(slab.area_m2 * (0.25 + rand() * 0.04)) });
      else if (rand() < p.columnConcrete[2]) conc.push({ element: pick(['column', 'column', 'beam', 'wall', 'staircase']), qty_m3: between(p.columnConcrete[0], p.columnConcrete[1]) });
      r.slab = slab ? { cast: true, slab_no: slab.slab_no, area_m2: slab.area_m2, start_date: slab.start_date, completed_on: k } : { cast: false };
    }
    r.concrete = rand() < 0.03 ? null : conc; // "not reported" on a few days

    // labour by trade
    if (rand() > 0.05) {
      const grow = 1 + m * 0.04;
      r.labour = Object.fromEntries(Object.entries(p.labour).map(([t, v]) => [t, Math.max(0, Math.round(v * grow * (0.85 + rand() * 0.3)))]));
    }

    // plant & machinery
    if (rand() > 0.06) {
      r.pm = p.plannedPM.map(([type, planned]) => {
        let onSite = planned;
        if (type === 'Piling rig') onSite = p.rigs ? p.rigs[Math.min(3, m)] : 0;
        if (type === 'Concrete pump' && p.key === 'hospital') onSite = 0;
        if (type === 'Excavator' && p.key === 'towerB' && k >= structureStart) onSite = 0;
        let working = onSite;
        if (type === 'Piling rig') working = Math.min(onSite, r.rigs_working ?? onSite);
        else if (onSite && rand() < 0.08) working = onSite - 1;
        return { type, on_site: onSite, working, breakdown: onSite - working };
      }).filter((x) => x.on_site > 0 || x.type === 'Piling rig');
    }

    // safety: STS, observations
    if (rand() > 0.04) {
      const raised = between(4, 8);
      const approved = Math.max(0, raised - (rand() < p.stsMiss * 3 ? between(1, 2) : 0));
      const obsRaised = Math.max(0, Math.round(p.obsPerDay + (rand() * 2 - 1) * 1.2));
      for (let i = 0; i < obsRaised; i++) {
        const due = F.addWorkingDays(k, between(2, 4), cal);
        const roll = rand();
        const recent = F.daysBetween(k, yesterday) <= 25;
        let closedOn = roll < 0.82 ? F.addDays(due, -between(0, 2)) : roll < 0.95 || !recent ? F.addDays(due, between(1, 4)) : null;
        if (closedOn && closedOn < k) closedOn = k;
        if (closedOn && !F.isWorkingDay(closedOn, cal)) closedOn = F.addWorkingDays(closedOn, 1, cal);
        if (closedOn && closedOn > yesterday) closedOn = null;
        items.push({ category: 'safety', description: pick(OBSERVATIONS), responsible: pick(p.owners), raisedOn: k, due, closedOn });
      }
      r.safety = { sts_raised: raised, sts_approved: approved, obs_raised: obsRaised, incidents: 0, near_misses: rand() < 0.04 ? 1 : 0 };
      if (p.key === 'hospital' && m === 1 && !records.some((x) => x.safety?.incidents)) r.safety.incidents = rand() < 0.15 ? 1 : 0;
    }

    // procurement: purchase orders follow material requests after a few days
    const requests = rand() < 0.45 ? between(1, 2) : 0;
    const deliveries = rand() < 0.55 ? between(1, 3) : 0;
    let pos = 0;
    while (prQueue.length && F.daysBetween(prQueue[0], k) >= 2 + Math.floor(rand() * 4) && pos < 3) { prQueue.shift(); pos += 1; }
    for (let i = 0; i < requests; i++) prQueue.push(k);
    r.procurement = {
      requests, pos_issued: pos, deliveries,
      deliveries_on_time: deliveries ? deliveries - (rand() < 0.15 ? 1 : 0) : 0,
      shortages: rand() < (p.key === 'hospital' ? 0.12 : 0.05) ? [pick(['cement', 'steel', 'sand'])] : [],
    };
    if (new Date(`${k}T00:00:00Z`).getUTCDay() === 1) { // weekly stock check on Mondays
      const factor = 1 + (F.daysBetween(k, yesterday) / 120) * 0.6; // stock drifts down to the latest figures
      r.procurement.stock = Object.fromEntries(Object.entries(p.stock).filter(([, v]) => v > 0).map(([mat, v]) => [mat, Math.round(v * factor * (0.9 + rand() * 0.2))]));
    }

    // invoice at month end
    if (lastWd.has(k)) {
      const t = invoiceTargetFor(F.monthOf(k));
      if (t) r.invoice_inr = Math.round((t * p.invoiceFactor * (0.92 + rand() * 0.16)) / 10000) * 10000;
    }

    // hindrances
    if (openHindrance && rand() < 0.3) { openHindrance.closedOn = k; openHindrance = null; }
    if (!openHindrance && hindranceQueue.length && rand() < 0.07) {
      openHindrance = { category: 'hindrance', description: hindranceQueue.shift(), raisedOn: k, closedOn: null };
      items.push(openHindrance);
      r.issues = openHindrance.description;
      if (/shortage|short/i.test(r.issues) && /cement|steel|sand/i.test(r.issues)) r.procurement.shortages = [r.issues.match(/cement|steel|sand/i)[0].toLowerCase()];
    }

    // plan for tomorrow
    if (r.piles_today != null) r.plan_tomorrow = `${Math.max(1, Math.round((r.rigs_working || 1) * 1.6))} piles`;
    else if (p.cycles && k >= structureStart) {
      const next = slabDone.find((s) => s.completed_on > k);
      r.plan_tomorrow = next && F.daysBetween(k, next.completed_on) <= 2 ? `Slab ${next.slab_no} casting` : `Slab ${(slabDone.filter((s) => s.completed_on <= k).length || 0) + 1} shuttering and reinforcement`;
    }
    records.push(r);
  }

  // safety counts per day from the observation items
  for (const r of records) {
    if (!r.safety) continue;
    const closed = items.filter((i) => i.category === 'safety' && i.closedOn === r.date);
    r.safety.obs_closed = closed.length;
    r.safety.obs_closed_on_time = closed.filter((i) => i.closedOn <= i.due).length;
  }
  // most recent hindrance stays open as in the spec example
  if (p.key === 'hospital') {
    const last = records[records.length - 1];
    last.issues = 'Rig 3 hydraulic leak';
    items.push({ category: 'hindrance', description: 'Rig 3 hydraulic leak', raisedOn: last.date, closedOn: null, responsible: 'P&M team' });
  }
  for (const r of records) r.raw_text = describe(r);

  const months = Array.from({ length: 30 }, (_, i) => F.monthOf(F.addMonths(`${startMonth}-01`, i)));
  const monthlyTargets = months.map((month, i) => ({
    month,
    ...(p.pileTargets && p.pileTargets[i] != null ? { piles: p.pileTargets[i] } : {}),
    ...(p.invoiceTarget[i] != null ? { invoiceInr: p.invoiceTarget[i] } : {}),
  })).filter((t) => Object.keys(t).length > 1);
  const invoiceBefore = months.filter((mo) => `${mo}-01` < F.monthStart(F.monthOf(dataFrom))).reduce((s, mo) => s + Math.round((invoiceTargetFor(mo) || 0) * p.invoiceFactor), 0);

  return {
    master: {
      name: p.name, startDate: p.startDate, plannedFinish: program[3].finish,
      phases: program.map(({ phase, name, work, start, finish }) => ({ phase, name, work, start, finish })),
      totals: p.totals,
      baseline: { asOf: dataFrom, piles: p.baseline.piles || 0, concreteM3: p.baseline.concreteM3 || 0, slabAreaM2: baselineSlabs.length * p.totals.slabAreaM2, invoiceInr: invoiceBefore, slabsCompleted: baselineSlabs.map(({ slab_no, completed_on, area_m2 }) => ({ slab_no, completed_on, area_m2 })) },
      monthlyTargets,
      csrNorms: [],
      plannedPM: p.plannedPM.map(([type, planned]) => ({ type, planned })),
      procurementPlan: F.DEFAULTS.materials.map((x) => ({ material: x.key, label: x.label, unit: x.unit, perConcreteM3: x.perConcreteM3, leadTimeDays: x.leadTimeDays, openingStock: p.stock[x.key] || 0 })),
      holidays: HOLIDAYS,
    },
    records: records.filter((r) => r.date >= dataFrom),
    items,
  };
}

/**
 * Creates the three sample buildings, their engineers, daily records, safety observations and hindrances.
 * `projects` = { bcp, mc } project documents.
 */
async function seedBuildings(M, { hash, engineerPassword = 'Engineer@123', projects, today }) {
  const out = [];
  for (const p of profiles(today)) {
    const project = projects[p.project];
    const sim = simulate(p, today);
    const engineer = await M.User.create({
      ...p.engineer, role: 'engineer', designation: `Site Engineer (${p.name})`, language: 'english', projects: [project._id],
      passwordHash: await hash(engineerPassword), approvedAt: new Date(),
    });
    const building = await M.Building.create({ ...sim.master, project: project._id, engineer: engineer._id });
    await M.DailyRecord.insertMany(sim.records.map((r) => ({
      ...r, project: project._id, building: building._id, buildingName: p.name, engineer: engineer._id, engineerName: engineer.name, source: 'seed',
    })));
    if (sim.items.length) {
      await M.OpenItem.insertMany(sim.items.map((i) => ({
        project: project._id, building: p.name, buildingId: building._id, engineer: engineer._id, category: i.category,
        description: i.description, responsible: i.responsible, dueDate: i.due ? dayAt(i.due) : undefined,
        raisedOn: i.raisedOn, status: i.closedOn ? 'closed' : 'open', closedOn: i.closedOn || undefined, closedAt: i.closedOn ? dayAt(i.closedOn, 11) : undefined,
        confirmation: 'confirmed', createdAt: dayAt(i.raisedOn, 10),
      })));
    }
    out.push({ building, engineer, records: sim.records.length });
  }
  return out;
}

module.exports = { seedBuildings, simulate, profiles, HOLIDAYS };
