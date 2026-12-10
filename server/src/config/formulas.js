/**
 * ============================================================================
 *  ALL DASHBOARD FORMULAS AND DEFAULT ASSUMPTIONS
 * ============================================================================
 *  Everything the dashboards calculate comes from this one module. To use your
 *  own formulas, edit a DEFAULTS value or replace a function body below; the
 *  dashboards, chat and PPT export all call these functions.
 *
 *  Conventions
 *  - Dates are day keys 'YYYY-MM-DD' (site calendar dates).
 *  - A value that was not reported is null. Formulas return null when an input
 *    they need is missing, and the screens show "Not reported" (never 0).
 *  - "Working days elapsed" counts from the start date up to and including the
 *    as-of date. "Working days left" counts from the day after the as-of date
 *    up to and including the planned finish date.
 *  - Worked examples for every formula: docs/FORMULAS.md and test/formulas.test.js.
 * ============================================================================
 */

const DEFAULTS = {
  // ---- Calendar -----------------------------------------------------------
  workingDaysPerMonth: 26, // reference figure (Sundays off); the calendar below is what is counted
  weeklyOff: [0], // 0 = Sunday … 6 = Saturday
  holidays: [], // company holidays 'YYYY-MM-DD'; each building can add its own

  // ---- Baseline program (editable per building) ----------------------------
  programMonths: 24,
  phases: [
    { phase: 1, name: 'Piling / foundation', fromMonth: 1, toMonth: 6, work: 'Piling / foundation' },
    { phase: 2, name: 'Structure', fromMonth: 7, toMonth: 12, work: 'Slabs, columns, other structural work' },
    { phase: 3, name: 'PHE / MEP services', fromMonth: 13, toMonth: 18, work: 'PHE / MEP services' },
    { phase: 4, name: 'Finishing', fromMonth: 19, toMonth: 24, work: 'Tiling, painting, maintenance, handover' },
  ],
  // which program phases each quantity is planned in (spread evenly over their working days)
  metricPhases: { piles: [1], concrete: [1, 2], slab: [2] },
  slabCycleDays: 15, // planned days per slab; slab n completes on calendar day n × 15 of the structure phase

  // ---- Status colours -----------------------------------------------------
  // Asking ≤ Strike → On track (green); up to watchPct % higher → Watch (amber); more → Behind (red)
  status: { watchPct: 10 },
  manpowerRag: { greenPct: 95, amberPct: 80 }, // available % of required
  pmUtilisationRag: { greenPct: 80, amberPct: 60 },
  safetyTargets: { stsApprovalPct: 100, onTimeCompliancePct: 95, amberBandPct: 10 }, // amber = within 10 points below target

  // Overall % complete in the building header (the chat checklist measures piling, concrete and slabs)
  overallWeights: { piles: 20, concrete: 40, slab: 40 },

  // ---- Chart colours (Planned blue/grey, Achieved green, Expected orange dashed, Behind red) ----
  colours: { planned: '#5B7FA6', plannedLight: '#A9B8C9', achieved: '#2E9E5B', expected: '#E8862A', behind: '#D64545', watch: '#E0A800', onTrack: '#2E9E5B', grid: '#E3E7EC', ink: '#1F2A37' },

  // ---- Units shown on every chart -----------------------------------------
  units: { piles: 'nos', concrete: 'm³', slab: 'm²', invoice: '₹', days: 'days', manpower: 'nos', pct: '%' },

  // ---- Trades (labour by trade) and CSR labour norms -----------------------
  trades: [
    { key: 'mason', label: 'Mason', words: ['mason', 'masons', 'mistri', 'raj mistri', 'rajmistri'] },
    { key: 'carpenter', label: 'Carpenter', words: ['carpenter', 'carpenters', 'badhai', 'shuttering'] },
    { key: 'bar_bender', label: 'Bar bender', words: ['bar bender', 'bar benders', 'barbender', 'bar-bender', 'fitter', 'fitters', 'steel fixer', 'steel fixers', 'sariya'] },
    { key: 'helper', label: 'Helper', words: ['helper', 'helpers', 'beldar', 'beldars', 'unskilled', 'majdoor', 'mazdoor'] },
    { key: 'electrician', label: 'Electrician', words: ['electrician', 'electricians', 'wireman', 'wiremen'] },
    { key: 'plumber', label: 'Plumber', words: ['plumber', 'plumbers'] },
    { key: 'welder', label: 'Welder', words: ['welder', 'welders'] },
    { key: 'painter', label: 'Painter', words: ['painter', 'painters'] },
    { key: 'operator', label: 'Operator', words: ['operator', 'operators', 'driver', 'drivers'] },
    // finishing and services trades (asked from engineers of that work)
    { key: 'tile_fixer', label: 'Tile fixer', words: ['tile fixer', 'tile fixers', 'tiler', 'tilers', 'tile mason', 'tile masons', 'tile mistri'] },
    { key: 'pop_worker', label: 'POP / false ceiling worker', words: ['pop worker', 'pop workers', 'pop karigar', 'false ceiling worker', 'false ceiling workers', 'gypsum worker', 'gypsum workers'] },
    { key: 'pipe_fitter', label: 'Pipe fitter', words: ['pipe fitter', 'pipe fitters', 'plumbing fitter', 'plumbing fitters', 'fitter', 'fitters'] },
    { key: 'duct_fitter', label: 'Duct fitter', words: ['duct fitter', 'duct fitters', 'duct man', 'ductman', 'duct fabricator', 'duct fabricators', 'fitter', 'fitters'] },
    { key: 'technician', label: 'Technician', words: ['technician', 'technicians', 'ac mechanic', 'ac mechanics', 'mechanic', 'mechanics'] },
    { key: 'insulator', label: 'Insulator', words: ['insulator', 'insulators', 'insulation worker', 'insulation workers'] },
    { key: 'other', label: 'Other', words: ['other', 'others'] },
  ],
  // man-days needed per unit of planned work (replace with your CSR norms)
  // metric: piles (per pile), concrete (per m³), slab (per m² of slab area)
  csrNorms: [
    { trade: 'helper', metric: 'piles', manDaysPerUnit: 6 },
    { trade: 'bar_bender', metric: 'piles', manDaysPerUnit: 3.5 },
    { trade: 'operator', metric: 'piles', manDaysPerUnit: 2 },
    { trade: 'mason', metric: 'concrete', manDaysPerUnit: 0.3 },
    { trade: 'helper', metric: 'concrete', manDaysPerUnit: 0.6 },
    { trade: 'bar_bender', metric: 'concrete', manDaysPerUnit: 0.1 },
    { trade: 'carpenter', metric: 'concrete', manDaysPerUnit: 0.2 },
    { trade: 'carpenter', metric: 'slab', manDaysPerUnit: 0.35 },
    { trade: 'bar_bender', metric: 'slab', manDaysPerUnit: 0.25 },
    { trade: 'mason', metric: 'slab', manDaysPerUnit: 0.05 },
    { trade: 'helper', metric: 'slab', manDaysPerUnit: 0.3 },
  ],

  // ---- Plant & machinery ----------------------------------------------------
  pmTypes: [
    { type: 'Piling rig', words: ['piling rig', 'rig', 'rigs', 'piling machine'] },
    { type: 'Excavator', words: ['excavator', 'excavators', 'jcb', 'poclain', 'pokelane'] },
    { type: 'Tower crane', words: ['tower crane', 'tc'] },
    { type: 'Hydra crane', words: ['hydra', 'hydra crane'] },
    { type: 'RSP', words: ['rsp', 'rope suspended platform'] },
    { type: 'Concrete pump', words: ['concrete pump', 'pump', 'boom pump', 'line pump'] },
    { type: 'MFP', words: ['mfp', 'multi function platform'] },
    { type: 'Passenger hoist', words: ['passenger hoist', 'passenger lift'] },
    { type: 'Material hoist', words: ['material hoist', 'material lift', 'hoist'] },
    { type: 'DG set', words: ['dg', 'dg set', 'generator', 'genset'] },
    // equipment of finishing and services work (asked only from engineers of that work)
    { type: 'Mixer machine', extra: true, words: ['mixer machine', 'mixer', 'mixture machine'] },
    { type: 'Cutting / grinding machine', extra: true, words: ['grinder', 'grinding machine', 'cutting machine', 'tile cutter'] },
    { type: 'Drill machine', extra: true, words: ['drill machine', 'hammer drill', 'hilti'] },
    { type: 'Pipe threading machine', extra: true, words: ['pipe threading machine', 'threading machine'] },
    { type: 'Pressure test pump', extra: true, words: ['pressure test pump', 'pressure testing pump', 'hydro test pump', 'hydrotest pump', 'test pump', 'testing pump'] },
    { type: 'Core cutting machine', extra: true, words: ['core cutting machine', 'core cutter', 'core cutting', 'core machine'] },
    { type: 'Welding machine', extra: true, words: ['welding machine', 'welding set'] },
    { type: 'Scissor lift', extra: true, words: ['scissor lift', 'scissor', 'boom lift', 'aerial platform'] },
    { type: 'Duct fabrication machine', extra: true, words: ['duct fabrication machine', 'duct machine', 'lock forming machine'] },
    { type: 'Cable pulling winch', extra: true, words: ['cable pulling winch', 'cable winch', 'cable pulling machine'] },
  ],

  // ---- Concrete elements ----------------------------------------------------
  concreteElements: ['pile', 'pile cap', 'raft', 'footing', 'column', 'beam', 'slab', 'wall', 'staircase', 'other'],

  // ---- Critical materials (procurement) -------------------------------------
  // requirement for the next 3 months = forecast concrete (m³) × quantity per m³
  materials: [
    { key: 'cement', label: 'Cement', unit: 'bags', perConcreteM3: 8, leadTimeDays: 7, words: ['cement'] },
    { key: 'steel', label: 'Steel', unit: 'MT', perConcreteM3: 0.11, leadTimeDays: 21, words: ['steel', 'rebar', 'tmt', 'sariya'] },
    { key: 'rmc', label: 'RMC', unit: 'm³', perConcreteM3: 1, leadTimeDays: 2, justInTime: true, words: ['rmc', 'ready mix', 'readymix'] }, // ordered per pour, not stocked
    { key: 'sand', label: 'Sand', unit: 'm³', perConcreteM3: 0.45, leadTimeDays: 5, words: ['sand', 'm sand', 'msand'] },
    { key: 'aggregate', label: 'Aggregate', unit: 'm³', perConcreteM3: 0.9, leadTimeDays: 5, words: ['aggregate', 'gitti', 'stone chips'] },
  ],
  // materials of finishing and services work: asked (shortages, stock) only from engineers of that work
  workMaterials: [
    { key: 'bricks', label: 'Bricks', unit: 'nos', words: ['brick', 'bricks', 'eent', 'eint'] },
    { key: 'blocks', label: 'AAC / CC blocks', unit: 'nos', words: ['aac block', 'aac blocks', 'aac', 'cc block', 'cc blocks', 'concrete block', 'concrete blocks', 'fly ash brick', 'fly ash bricks'] },
    { key: 'tiles', label: 'Tiles', unit: 'm²', words: ['tile', 'tiles', 'vitrified', 'ceramic'] },
    { key: 'paint', label: 'Paint', unit: 'litre', words: ['paint', 'emulsion', 'primer', 'distemper'] },
    { key: 'putty', label: 'Putty', unit: 'bags', words: ['putty', 'wall putty'] },
    { key: 'pop', label: 'POP / gypsum', unit: 'bags', words: ['pop', 'plaster of paris', 'gypsum'] },
    { key: 'cpvc_pipe', label: 'CPVC pipe', unit: 'm', words: ['cpvc', 'cpvc pipe', 'cpvc pipes'] },
    { key: 'upvc_pipe', label: 'UPVC / SWR pipe', unit: 'm', words: ['upvc', 'swr', 'upvc pipe', 'swr pipe', 'pvc pipe', 'pvc pipes'] },
    { key: 'gi_pipe', label: 'GI pipe', unit: 'm', words: ['gi pipe', 'gi pipes'] },
    { key: 'pipe_fittings', label: 'Pipe fittings', unit: 'nos', words: ['pipe fitting', 'pipe fittings', 'plumbing fittings', 'elbow', 'elbows'] },
    { key: 'sanitary_ware', label: 'Sanitary ware', unit: 'nos', words: ['sanitary', 'sanitary ware', 'wash basin', 'wash basins', 'wc'] },
    { key: 'gi_sheet', label: 'GI sheet', unit: 'kg', words: ['gi sheet', 'gi sheets', 'gi coil'] },
    { key: 'duct', label: 'Ducts', unit: 'm²', words: ['duct', 'ducts', 'ducting'] },
    { key: 'insulation', label: 'Insulation', unit: 'm²', words: ['insulation', 'nitrile'] },
    { key: 'copper_pipe', label: 'Copper pipe', unit: 'm', words: ['copper pipe', 'copper pipes', 'copper'] },
    { key: 'ahu_fcu', label: 'AHU / FCU units', unit: 'nos', words: ['ahu', 'ahus', 'fcu', 'fcus'] },
    { key: 'conduit', label: 'Conduit', unit: 'm', words: ['conduit', 'conduits'] },
    { key: 'cable', label: 'Cables', unit: 'm', words: ['cable', 'cables'] },
    { key: 'wire', label: 'Wires', unit: 'coils', words: ['wire', 'wires'] },
    { key: 'db_panel', label: 'DB / panels', unit: 'nos', words: ['distribution board', 'distribution boards', 'db', 'dbs', 'panel', 'panels'] },
    { key: 'light_fittings', label: 'Light fittings', unit: 'nos', words: ['light fitting', 'light fittings', 'light fixtures', 'fixtures'] },
    { key: 'ms_pipe', label: 'MS pipe', unit: 'm', words: ['ms pipe', 'ms pipes'] },
    { key: 'sprinklers', label: 'Sprinklers', unit: 'nos', words: ['sprinkler', 'sprinklers'] },
    { key: 'valves', label: 'Valves', unit: 'nos', words: ['valve', 'valves'] },
    { key: 'hydrant_items', label: 'Hydrant items', unit: 'nos', words: ['hydrant', 'hydrants', 'hose reel', 'hose reels'] },
  ],
  // What the daily site report asks an engineer, by their work. Safety is the same for everyone.
  // structure: piles, concrete and slab are asked; trades / pm / materials: the labour, P&M and procurement questions.
  // words: an assigned work (or activity) with one of these words belongs to this kind of work.
  // mep: MEP work — an engineer whose work is all MEP gives the building's MEP labour, counted apart from the civil labour.
  workProfiles: [
    { key: 'structure', label: 'Civil / structure', structure: true,
      words: ['concret', 'rcc', 'pcc', 'pile', 'piling', 'slab', 'column', 'beam', 'raft', 'footing', 'foundation', 'shuttering', 'formwork', 'reinforcement', 'rebar', 'steel fixing', 'excavat', 'earthwork', 'earth work', 'structur', 'civil', 'retaining wall', 'shear wall', 'lintel', 'staircase'],
      trades: ['mason', 'carpenter', 'bar_bender', 'helper', 'welder', 'operator'],
      pm: ['Piling rig', 'Excavator', 'Tower crane', 'Hydra crane', 'Concrete pump', 'Material hoist', 'DG set'],
      materials: ['cement', 'steel', 'rmc', 'sand', 'aggregate'] },
    { key: 'finishing', label: 'Finishing',
      words: ['brick', 'block work', 'blockwork', 'masonry', 'plaster', 'tile', 'tiling', 'flooring', 'floor finish', 'paint', 'putty', 'pop', 'false ceiling', 'gypsum', 'waterproof', 'granite', 'marble', 'kota', 'door', 'window', 'glazing', 'finishing', 'skirting', 'cladding', 'grouting'],
      trades: ['mason', 'tile_fixer', 'painter', 'pop_worker', 'carpenter', 'helper'],
      pm: ['Mixer machine', 'Material hoist', 'Passenger hoist', 'RSP', 'MFP', 'Cutting / grinding machine', 'Drill machine'],
      materials: ['bricks', 'blocks', 'cement', 'sand', 'tiles', 'paint', 'putty', 'pop'] },
    { key: 'phe', label: 'PHE / plumbing', mep: true,
      words: ['plumb', 'phe', 'sanitary', 'drainage', 'drain', 'water supply', 'sewer', 'sewage', 'soil pipe', 'waste pipe', 'cpvc', 'upvc', 'swr', 'stp', 'wtp', 'manhole', 'rain water', 'rainwater'],
      trades: ['plumber', 'pipe_fitter', 'welder', 'helper'],
      pm: ['Pipe threading machine', 'Pressure test pump', 'Core cutting machine', 'Welding machine', 'Drill machine'],
      materials: ['cpvc_pipe', 'upvc_pipe', 'gi_pipe', 'pipe_fittings', 'sanitary_ware'] },
    { key: 'hvac', label: 'HVAC', mep: true,
      words: ['hvac', 'duct', 'ahu', 'fcu', 'chiller', 'ventilat', 'air condition', 'air-condition', 'vrf', 'vrv', 'insulation', 'cooling tower', 'exhaust'],
      trades: ['duct_fitter', 'technician', 'insulator', 'welder', 'helper'],
      pm: ['Scissor lift', 'Duct fabrication machine', 'Welding machine', 'Hydra crane', 'Drill machine'],
      materials: ['gi_sheet', 'duct', 'insulation', 'copper_pipe', 'ahu_fcu'] },
    { key: 'electrical', label: 'Electrical', mep: true,
      words: ['electric', 'wiring', 'conduit', 'cable', 'distribution board', 'panel', 'lighting', 'light fitting', 'earthing', 'switch', 'transformer', 'busbar', 'bus duct', 'elv', 'cctv', 'lt panel', 'ht panel'],
      trades: ['electrician', 'helper'],
      pm: ['Scissor lift', 'Cable pulling winch', 'Drill machine', 'DG set'],
      materials: ['conduit', 'cable', 'wire', 'db_panel', 'light_fittings'] },
    { key: 'fire', label: 'Fire fighting', mep: true,
      words: ['fire fighting', 'firefighting', 'fire-fighting', 'sprinkler', 'hydrant', 'fire alarm', 'fire pump', 'fire protection'],
      trades: ['pipe_fitter', 'welder', 'helper'],
      pm: ['Welding machine', 'Pipe threading machine', 'Pressure test pump', 'Scissor lift'],
      materials: ['ms_pipe', 'sprinklers', 'valves', 'hydrant_items'] },
  ],

  // ---- Concrete from activity updates ---------------------------------------
  // Activities measured in a volume unit count as the building's concrete (all floors added together),
  // unless the name says it is not concrete work. An activity can also be marked yes / no explicitly.
  concreteActivity: {
    units: ['cum', 'm3', 'm³', 'cu m', 'cu.m', 'cubic meter', 'cubic metre', 'cubic meters', 'cubic metres', 'cmt', 'cbm'],
    notConcrete: /excavat|earth ?work|soil|back ?fill|filling|digging|khudai|mitti|brick|block|masonry|plaster|tile|sand|aggregate|murrum|debris|water/i,
    looksLikeConcrete: /concret|casting|cast\b|pour|rcc|pcc|slab|column|beam|raft|footing|pile cap|foundation|lintel|staircase|shear wall|retaining wall/i,
  },
  // where a building's concrete comes from: 'auto' = activity updates when the building has concrete activities,
  // otherwise the daily checklist
  concreteSourceDefault: 'auto',

  // ---- Constraints dashboard ---------------------------------------------------
  constraintCategories: [
    { key: 'material', label: 'Material' }, { key: 'manpower', label: 'Manpower' }, { key: 'machinery', label: 'Machinery / P&M' },
    { key: 'weather', label: 'Weather' }, { key: 'drawing', label: 'Drawings / design' }, { key: 'approval', label: 'Approvals / client' },
    { key: 'payment', label: 'Payment' }, { key: 'utilities', label: 'Power / water' }, { key: 'site', label: 'Site access / space' },
    { key: 'quality', label: 'Quality / rework' }, { key: 'safety', label: 'Safety' }, { key: 'other', label: 'Other' },
  ],
  // How often a constraint type comes back = median gap (in working days) between the days it was reported
  constraintFrequency: {
    bands: [
      { key: 'daily', label: 'Daily', maxGap: 1.5 },
      { key: 'every_2_3_days', label: 'Every 2–3 days', maxGap: 3.5 },
      { key: 'weekly', label: 'Weekly', maxGap: 9 },
      { key: 'monthly', label: 'Monthly', maxGap: Infinity },
    ],
    once: { key: 'once', label: 'Once' },
    activeDays: 7, // reported within the last 7 days = still active
  },

  // ---- Chat checklist timing --------------------------------------------------
  invoiceAskLastWorkingDays: 2, // ask about invoices on the last N working days of the month
  stockCheckWeekday: 1, // ask for stock of critical materials on Mondays (and whenever a shortage is reported)
  maxFollowUpsPerChat: 4, // open observations / hindrances re-checked per daily chat
};

/* ============================================================================
 * Calendar
 * ========================================================================== */
const toDate = (key) => new Date(`${key}T00:00:00Z`);
const keyOf = (d) => d.toISOString().slice(0, 10);
const addDays = (key, n) => keyOf(new Date(toDate(key).getTime() + n * 864e5));
const daysBetween = (a, b) => Math.round((toDate(b) - toDate(a)) / 864e5); // calendar days from a to b
const monthOf = (key) => key.slice(0, 7);
const monthStart = (month) => `${month}-01`;
const monthEnd = (month) => { const [y, m] = month.split('-').map(Number); return keyOf(new Date(Date.UTC(y, m, 0))); };
const addMonths = (key, n) => {
  const [y, m, d] = key.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1 + n, 1));
  const last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
  return keyOf(new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), Math.min(d, last))));
};
const nextMonth = (month) => addMonths(`${month}-01`, 1).slice(0, 7);

/** Calendar of a building: weekly off days and holidays (defaults + the building's own). */
function calendar(building = {}) {
  return {
    weeklyOff: building.weeklyOff?.length ? building.weeklyOff : DEFAULTS.weeklyOff,
    holidays: new Set([...(DEFAULTS.holidays || []), ...(building.holidays || [])]),
  };
}
const isWorkingDay = (key, cal) => !cal.weeklyOff.includes(toDate(key).getUTCDay()) && !cal.holidays.has(key);

/** Working days from `from` to `to`, both included (0 when to < from). */
function workingDays(from, to, cal) {
  if (!from || !to || to < from) return 0;
  let n = 0;
  for (let k = from; k <= to; k = addDays(k, 1)) if (isWorkingDay(k, cal)) n += 1;
  return n;
}
/** The date reached after `n` more working days counted from the day after `from`. */
function addWorkingDays(from, n, cal) {
  let k = from;
  let left = Math.max(0, Math.ceil(n));
  while (left > 0) { k = addDays(k, 1); if (isWorkingDay(k, cal)) left -= 1; }
  return k;
}

/* ============================================================================
 * Baseline program
 * ========================================================================== */
/** Phase dates from the building start: phase from month a to b runs start+(a−1) months … start+b months − 1 day. */
function buildProgram(startKey, phases = DEFAULTS.phases) {
  return phases.map((p) => ({
    phase: p.phase, name: p.name, work: p.work,
    start: addMonths(startKey, p.fromMonth - 1),
    finish: addDays(addMonths(startKey, p.toMonth), -1),
  }));
}
/** The building's program: its own phase dates where entered, otherwise the default 24-month program. */
function programOf(building) {
  if (building.noProgram || !building.startDate) return []; // building known only from project activities
  const base = buildProgram(building.startDate, DEFAULTS.phases);
  const own = building.phases || [];
  return base.map((p) => {
    const o = own.find((x) => Number(x.phase) === p.phase);
    const finishedOn = o?.finishedOn || null; // the phase's actual finish, entered by the admin
    return o && o.start && o.finish ? { ...p, name: o.name || p.name, work: o.work || p.work, start: o.start, finish: o.finish, finishedOn } : { ...p, finishedOn };
  });
}
const currentPhase = (program, key) => (!program.length ? null : program.find((p) => key >= p.start && key <= p.finish) || (key < program[0].start ? null : program[program.length - 1]));

/** The planned window of a quantity: from the start of its first phase to the finish of its last phase. */
function metricWindow(building, metric) {
  if (building.windows?.[metric]?.start) return building.windows[metric]; // e.g. concrete planned by activities
  const program = programOf(building);
  const phases = (DEFAULTS.metricPhases[metric] || []).map((n) => program.find((p) => p.phase === n)).filter(Boolean);
  if (!phases.length) return null;
  let finish = phases[phases.length - 1].finish;
  if (metric === 'slab' && building.totals?.slabs) {
    // last planned slab completion: structure start + slabs × cycle − 1
    finish = addDays(phases[0].start, building.totals.slabs * DEFAULTS.slabCycleDays - 1);
  }
  return { start: phases[0].start, finish };
}

/** Total scope of a quantity from master data (null when not entered). */
function totalScope(building, metric) {
  const t = building.totals || {};
  if (metric === 'piles') return t.piles ?? null;
  if (metric === 'concrete') return t.concreteM3 ?? null;
  if (metric === 'slab') return t.slabs && t.slabAreaM2 ? t.slabs * t.slabAreaM2 : null;
  if (metric === 'invoice') return t.invoiceInr ?? null;
  return null;
}

/* ============================================================================
 * Planned till date
 * ========================================================================== */
/**
 * PLANNED TILL DATE = planned quantity as per program up to `key`.
 *  - With monthly targets: full months before the date + the current month's target in proportion to
 *    working days elapsed in that month.
 *  - Slab area: slabs whose planned completion (structure start + n × 15 days − 1) is on or before the date × area per slab.
 *  - Otherwise: total scope spread evenly over the working days of the quantity's phases.
 */
function plannedTillDate(building, metric, key, { raw = false } = {}) {
  const r2 = (v) => (raw ? v : round(v, 2));
  const cal = calendar(building);
  const targets = (building.monthlyTargets || []).filter((t) => t[targetField(metric)] != null);
  if (targets.length) {
    let sum = 0;
    for (const t of targets) {
      const v = Number(t[targetField(metric)]) || 0;
      if (monthEnd(t.month) <= key) sum += v;
      else if (monthStart(t.month) <= key) {
        const wdMonth = workingDays(monthStart(t.month), monthEnd(t.month), cal);
        sum += wdMonth ? (v * workingDays(monthStart(t.month), key, cal)) / wdMonth : 0;
      }
    }
    return r2(sum);
  }
  if (metric === 'invoice') return null; // invoice is planned only through monthly targets
  const total = totalScope(building, metric);
  const win = metricWindow(building, metric);
  if (total == null || !win) return null;
  if (metric === 'slab') {
    const done = Math.min(building.totals.slabs, Math.max(0, Math.floor((daysBetween(win.start, key) + 1) / DEFAULTS.slabCycleDays)));
    return done * building.totals.slabAreaM2;
  }
  const all = workingDays(win.start, win.finish, cal);
  const elapsed = workingDays(win.start, key < win.finish ? key : win.finish, cal);
  return all ? r2((total * elapsed) / all) : null;
}
const targetField = (metric) => ({ piles: 'piles', concrete: 'concreteM3', slab: 'slabAreaM2', invoice: 'invoiceInr' }[metric]);

/** Planned slab completion dates (slab n on calendar day n × 15 of the structure phase). */
function plannedSlabDates(building) {
  const win = metricWindow(building, 'slab');
  const n = building.totals?.slabs || 0;
  return win ? Array.from({ length: n }, (_, i) => ({ slab: i + 1, planned: addDays(win.start, (i + 1) * DEFAULTS.slabCycleDays - 1) })) : [];
}

/* ============================================================================
 * Achieved, balance, strike rate, asking rate, status, expected
 * ========================================================================== */
/**
 * ACHIEVED TILL DATE = latest cumulative reported (piles), otherwise baseline + sum of the daily values.
 * Returns null when nothing at all was reported for that quantity.
 */
function achievedTillDate(building, records, metric, key) {
  const rs = records.filter((r) => r.date <= key).sort((a, b) => (a.date < b.date ? -1 : 1));
  const base = Number(building.baseline?.[baselineField(metric)]) || 0;
  if (metric === 'piles') {
    const withCum = rs.filter((r) => r.piles_cumulative != null);
    const last = withCum[withCum.length - 1];
    const after = rs.filter((r) => !last || r.date > last.date);
    const daily = after.reduce((s, r) => s + (Number(r.piles_today) || 0), 0);
    if (last) return last.piles_cumulative + daily;
    const anyDaily = rs.some((r) => r.piles_today != null);
    return anyDaily || base ? base + daily : null;
  }
  const vals = rs.map((r) => dailyValue(r, metric)).filter((v) => v != null);
  if (!vals.length && !base) return null;
  return round(base + vals.reduce((s, v) => s + v, 0), 2);
}
const baselineField = (metric) => ({ piles: 'piles', concrete: 'concreteM3', slab: 'slabAreaM2', invoice: 'invoiceInr' }[metric]);

/** The day's value of a quantity from a daily record (null = not reported). */
function dailyValue(r, metric) {
  if (metric === 'piles') return r.piles_today ?? null;
  // concrete: [] means "no concrete today" (0); null means not reported
  if (metric === 'concrete') return Array.isArray(r.concrete) ? r.concrete.reduce((s, c) => s + (Number(c.qty_m3) || 0), 0) : null;
  if (metric === 'slab') return r.slab?.completed_on ? Number(r.slab.area_m2) || 0 : (r.slab?.cast === false ? 0 : null);
  if (metric === 'invoice') return r.invoice_inr ?? null;
  return null;
}

/** BALANCE = Total scope − Achieved till date. */
const balance = (total, achieved) => (total == null || achieved == null ? null : round(Math.max(0, total - achieved), 2));

/** STRIKE RATE (actual rate) = Achieved till date ÷ working days elapsed since activity start [units/day]. */
const strikeRate = (achieved, wdElapsed) => (achieved == null || !wdElapsed ? null : round(achieved / wdElapsed, 2));

/** ASKING RATE (required rate) = Balance ÷ working days left until planned finish [units/day]. Infinity if no days are left. */
const askingRate = (bal, wdLeft) => (bal == null ? null : bal === 0 ? 0 : wdLeft > 0 ? round(bal / wdLeft, 2) : Infinity);

/** STATUS: Asking ≤ Strike → on_track; up to watchPct % higher → watch; more → behind. */
function rateStatus(asking, strike, bal) {
  if (bal === 0) return 'completed';
  if (asking == null) return null;
  if (!strike) return 'behind';
  if (asking <= strike) return 'on_track';
  if (asking <= strike * (1 + DEFAULTS.status.watchPct / 100)) return 'watch';
  return 'behind';
}

/** EXPECTED FINISH = as-of date + (Balance ÷ Strike rate) working days. */
const expectedFinish = (asOf, bal, strike, cal) => (bal == null || !strike ? null : bal === 0 ? asOf : addWorkingDays(asOf, bal / strike, cal));

/** EXPECTED QUANTITY AT A DATE = Achieved + Strike × working days until that date (max = total scope). */
function expectedAt(achieved, strike, asOf, date, total, cal) {
  if (achieved == null || strike == null) return null;
  const v = achieved + strike * workingDays(addDays(asOf, 1), date, cal);
  return round(total != null ? Math.min(total, v) : v, 2);
}

/** Everything about one quantity for one building on one date (used by every dashboard). */
function metricSummary(building, records, metric, asOf) {
  const cal = calendar(building);
  const win = metricWindow(building, metric);
  const total = totalScope(building, metric);
  let achieved = achievedTillDate(building, records, metric, asOf);
  const planned = plannedTillDate(building, metric, asOf);
  const start = building.actualStart?.[metric] || win?.start || building.startDate;
  const finish = win?.finish || building.plannedFinish || null;
  const wdElapsed = workingDays(start, asOf, cal);
  const wdLeft = finish ? workingDays(addDays(asOf, 1), finish, cal) : null;
  // before the program start of a quantity, with nothing reported, it has simply not started (0 achieved)
  const notStarted = Boolean(win && asOf < start && achieved == null);
  if (notStarted) achieved = 0;
  const bal = balance(total, achieved);
  const strike = notStarted ? null : strikeRate(achieved, wdElapsed);
  const asking = notStarted || !finish ? null : askingRate(bal, wdLeft); // no planned finish = no asking rate
  return {
    metric, unit: DEFAULTS.units[metric], total, achieved, planned, balance: bal, notStarted,
    pctComplete: total && achieved != null ? round((achieved / total) * 100, 1) : null,
    start, plannedFinish: finish, wdElapsed, wdLeft, strike, asking,
    status: notStarted ? 'not_started' : rateStatus(asking, strike, bal),
    expectedFinish: expectedFinish(asOf, bal, strike, cal),
    expectedAtPlannedFinish: finish ? expectedAt(achieved, strike, asOf, finish, total, cal) : null,
  };
}

/* ============================================================================
 * Slab cycle
 * ========================================================================== */
/**
 * ACTUAL SLAB CYCLE (per slab) = days between completion of slab n−1 and slab n.
 * Slab 1 is measured from the start of the structure phase (actual start if entered).
 */
function slabCycles(building, records) {
  const before = (building.baseline?.slabsCompleted || []).map((s) => ({ slab: s.slab_no, completed: s.completed_on, area: s.area_m2 }));
  const done = [...before, ...records.filter((r) => r.slab?.completed_on).map((r) => ({ slab: r.slab.slab_no, completed: r.slab.completed_on, area: r.slab.area_m2 }))]
    .sort((a, b) => (a.completed < b.completed ? -1 : 1));
  const structureStart = building.actualStart?.slab || metricWindow(building, 'slab')?.start;
  return done.map((s, i) => ({ ...s, days: daysBetween(i ? done[i - 1].completed : addDays(structureStart, -1), s.completed) }));
}
/** AVERAGE ACTUAL SLAB CYCLE = average of all actual slab cycles. */
const averageCycle = (cycles) => (cycles.length ? round(cycles.reduce((s, c) => s + c.days, 0) / cycles.length, 1) : null);
/** SLAB CYCLE VARIANCE = Average actual cycle − 15 days. */
const cycleVariance = (avg) => (avg == null ? null : round(avg - DEFAULTS.slabCycleDays, 1));
/** EXPECTED STRUCTURE COMPLETION = last slab completion + remaining slabs × average actual cycle (calendar days). */
function expectedStructureCompletion(cycles, totalSlabs, avg) {
  if (!cycles.length || avg == null || !totalSlabs) return null;
  const remaining = Math.max(0, totalSlabs - cycles.length);
  return addDays(cycles[cycles.length - 1].completed, Math.round(remaining * avg));
}

/* ============================================================================
 * Manpower (CSR), P&M, safety, procurement
 * ========================================================================== */
/** CSR REQUIRED MANPOWER (per trade) = planned work qty for the period × CSR norm (man-days/unit) ÷ working days in the period. */
const csrRequired = (plannedQty, norm, wdPeriod) => (plannedQty == null || norm == null || !wdPeriod ? null : round((plannedQty * norm) / wdPeriod, 1));
/** MANPOWER GAP = Required − Available. */
const manpowerGap = (required, available) => (required == null || available == null ? null : round(required - available, 1));
/** AVAILABLE % = Available ÷ Required × 100. */
const availablePct = (available, required) => (available == null || !required ? null : round((available / required) * 100, 1));
const manpowerRag = (pct) => (pct == null ? null : pct >= DEFAULTS.manpowerRag.greenPct ? 'green' : pct >= DEFAULTS.manpowerRag.amberPct ? 'amber' : 'red');

/** P&M UTILISATION % = Working ÷ On site × 100. */
const pmUtilisation = (working, onSite) => (working == null || !onSite ? null : round((working / onSite) * 100, 1));
const pmRag = (pct) => (pct == null ? null : pct >= DEFAULTS.pmUtilisationRag.greenPct ? 'green' : pct >= DEFAULTS.pmUtilisationRag.amberPct ? 'amber' : 'red');

/** STS APPROVAL % = STS approved by section in-charge ÷ STS raised × 100. */
const stsApprovalPct = (approved, raised) => (approved == null || !raised ? null : round((approved / raised) * 100, 1));
/** ON-TIME OBSERVATION COMPLIANCE % = observations closed by target date ÷ observations due × 100. */
const onTimeCompliancePct = (closedOnTime, due) => (closedOnTime == null || !due ? null : round((closedOnTime / due) * 100, 1));
const safetyRag = (pct, target) => (pct == null ? null : pct >= target ? 'green' : pct >= target - DEFAULTS.safetyTargets.amberBandPct ? 'amber' : 'red');

/** ON-TIME DELIVERY % = deliveries received on time ÷ deliveries received × 100. */
const onTimeDeliveryPct = (onTime, total) => (onTime == null || !total ? null : round((onTime / total) * 100, 1));
/** MATERIAL REQUIREMENT (next 3 months) = forecast concrete (m³) × material quantity per m³. */
const materialRequirement = (forecastConcrete, perM3) => (forecastConcrete == null ? null : round(forecastConcrete * perM3, 1));
/** POs PENDING = material requests raised − POs issued (never below 0). */
const posPending = (requests, pos) => (requests == null || pos == null ? null : Math.max(0, requests - pos));
/** DAYS OF COVER (working days) = Stock ÷ (Requirement for the next 3 months ÷ working days in those 3 months). */
const daysOfCover = (stock, requirement, wd3) => (stock == null || requirement == null || !wd3 ? null : requirement === 0 ? Infinity : round(stock / (requirement / wd3), 1));
/**
 * ORDER BY = date the stock runs out (as-of + days of cover, in working days) − lead time (calendar days).
 * Status: order-by date already passed → red; within the next 7 days → amber; later → green.
 */
function materialOrderBy(asOf, cover, leadTimeDays, cal) {
  if (cover == null) return { runsOut: null, orderBy: null, status: null };
  if (cover === Infinity) return { runsOut: null, orderBy: null, status: 'green' };
  const runsOut = addWorkingDays(asOf, Math.floor(cover), cal);
  const orderBy = addDays(runsOut, -(leadTimeDays || 0));
  const status = orderBy < asOf ? 'red' : orderBy <= addDays(asOf, 7) ? 'amber' : 'green';
  return { runsOut, orderBy, status };
}

/* ============================================================================
 * Rolling 3-month forecast
 * ========================================================================== */
/**
 * For each of the next 3 calendar months:
 *  Planned  = planned till end of month − planned till end of previous month (program / monthly targets)
 *  Forecast = Strike rate × working days in the month (never more than the balance still open)
 *  Required = Asking rate × working days in the month (never more than the balance still open)
 */
function forecast3Months(building, records, metric, asOf) {
  const cal = calendar(building);
  const s = metricSummary(building, records, metric, asOf);
  const out = [];
  let month = nextMonth(monthOf(asOf));
  let openForecast = s.balance;
  let openRequired = s.balance;
  // the rest of the current month counts toward the first forecast month's starting point
  const restOfMonth = workingDays(addDays(asOf, 1), monthEnd(monthOf(asOf)), cal);
  if (openForecast != null && s.strike != null) openForecast = Math.max(0, openForecast - s.strike * restOfMonth);
  if (openRequired != null && Number.isFinite(s.asking)) openRequired = Math.max(0, openRequired - s.asking * restOfMonth);
  for (let i = 0; i < 3; i++) {
    const wd = workingDays(monthStart(month), monthEnd(month), cal);
    const pEnd = plannedTillDate(building, metric, monthEnd(month), { raw: true });
    const pPrev = plannedTillDate(building, metric, addDays(monthStart(month), -1), { raw: true });
    const planned = pEnd == null || pPrev == null ? null : round(pEnd - pPrev, 1);
    let forecast = s.strike == null ? null : s.strike * wd;
    if (forecast != null && openForecast != null) { forecast = Math.min(forecast, openForecast); openForecast -= forecast; }
    let required = s.asking == null ? null : Number.isFinite(s.asking) ? s.asking * wd : openRequired;
    if (required != null && openRequired != null) { required = Math.min(required, openRequired); openRequired -= required; }
    out.push({ month, workingDays: wd, planned, forecast: forecast == null ? null : round(forecast, 1), required: required == null ? null : round(required, 1) });
    month = nextMonth(month);
  }
  return out;
}

/* ============================================================================
 * Concrete from activity updates
 * ========================================================================== */
const normName = (v) => String(v || '').trim().replace(/\s+/g, ' ').toLowerCase();
/** Does this activity count as concrete (m³) for the building? */
function isConcreteActivity(a) {
  if (a.countsAsConcrete === true) return a.measure === 'quantity';
  if (a.countsAsConcrete === false || a.measure !== 'quantity') return false;
  const unit = normName(a.unit).replace(/\.$/, '');
  if (!DEFAULTS.concreteActivity.units.includes(unit)) return false;
  return !DEFAULTS.concreteActivity.notConcrete.test(a.activity || '');
}
/** Concrete work tracked only in % (no m³ possible) — reported so the admin can switch it to quantity. */
const isConcreteByPercent = (a) => a.measure !== 'quantity' && a.countsAsConcrete !== false && DEFAULTS.concreteActivity.looksLikeConcrete.test(a.activity || '') && !DEFAULTS.concreteActivity.notConcrete.test(a.activity || '');
/** Element of a concrete activity from its name (pile, raft, column, slab, …). */
function concreteElementOf(name) {
  const x = normName(name);
  const hit = [['pile cap', /pile ?cap/], ['pile', /pile/], ['raft', /raft|mat foundation/], ['footing', /footing|foundation/], ['column', /column/], ['beam', /beam/],
    ['slab', /slab|roof/], ['wall', /wall/], ['staircase', /stair/], ['lintel', /lintel/]].find(([, re]) => re.test(x));
  return hit ? hit[0] : 'other';
}

/* ============================================================================
 * Constraint frequency
 * ========================================================================== */
/**
 * FREQUENCY of a constraint type from the days it was reported:
 *  gap = working days from one report day to the next (Sat → Mon = 1); median of the gaps decides the band:
 *  ≤ 1.5 Daily · ≤ 3.5 Every 2–3 days · ≤ 9 Weekly · more Monthly · a single day = Once.
 */
function constraintFrequency(dates, cal = calendar({})) {
  const days = [...new Set(dates)].sort();
  if (!days.length) return null;
  const gaps = [];
  for (let i = 1; i < days.length; i++) gaps.push(Math.max(1, workingDays(addDays(days[i - 1], 1), days[i], cal)));
  const sorted = [...gaps].sort((a, z) => a - z);
  const median = !sorted.length ? null : sorted.length % 2 ? sorted[(sorted.length - 1) / 2] : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2;
  const F = DEFAULTS.constraintFrequency;
  const band = days.length === 1 ? F.once : F.bands.find((b) => median <= b.maxGap);
  return { band: band.key, label: band.label, days: days.length, medianGap: median, gaps };
}

/* ============================================================================
 * Helpers
 * ========================================================================== */
function round(v, d = 2) {
  if (v == null || !Number.isFinite(v)) return v;
  const f = 10 ** d;
  return Math.round(v * f) / f;
}

module.exports = {
  DEFAULTS,
  // calendar
  calendar, isWorkingDay, workingDays, addWorkingDays, addDays, daysBetween, monthOf, monthStart, monthEnd, nextMonth, addMonths,
  // program & plan
  buildProgram, programOf, currentPhase, metricWindow, totalScope, plannedTillDate, plannedSlabDates,
  // progress
  achievedTillDate, dailyValue, balance, strikeRate, askingRate, rateStatus, expectedFinish, expectedAt, metricSummary,
  // slab cycle
  slabCycles, averageCycle, cycleVariance, expectedStructureCompletion,
  // manpower, P&M, safety, procurement
  csrRequired, manpowerGap, availablePct, manpowerRag, pmUtilisation, pmRag, stsApprovalPct, onTimeCompliancePct, safetyRag,
  onTimeDeliveryPct, materialRequirement, posPending, daysOfCover, materialOrderBy,
  // forecast
  forecast3Months,
  // concrete from activity updates
  normName, isConcreteActivity, isConcreteByPercent, concreteElementOf,
  // constraints
  constraintFrequency,
  round,
};
