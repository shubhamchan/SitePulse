/**
 * The daily site report asks each engineer by their work: a PHE / HVAC / finishing engineer is not asked
 * about piles or concrete; labour, P&M and procurement are about their work; safety is the same for everyone.
 */
const test = require('node:test');
const assert = require('node:assert');
const C = require('../src/services/checklistParse');
const E = require('../src/services/checklistEngine');
const T = require('../src/services/team');
const S = require('./fixtures/buildingSample');

const DAY = '2026-12-02'; // a Wednesday
const sims = S.profiles(DAY).map((p) => ({ p, sim: S.simulate(p, DAY) }));
function ctx(kinds, { own = [] } = {}) {
  const { p, sim } = sims[1];
  return {
    engineer: { name: 'Pankaj Plumber' }, initiator: 'engineer', today: DAY, building: { ...sim.master, _id: 'b1' },
    prevRecords: sim.records.filter((r) => r.date < DAY), ownRecords: own, reportFloors: ['1st Floor', '2nd Floor'],
    profile: T.makeProfile(kinds), openObservations: [], openHindrances: [],
    engineerName: p.engineer.name,
  };
}
function talk(c, answers) {
  let { state, message } = E.start(c);
  const log = [message];
  const save = {};
  let last;
  for (const a of answers) { last = E.reply(state, c, a); state = last.state; log.push(last.message); Object.assign(save, last.save || {}); if (last.done) break; }
  return { log, state, save, last };
}

test('kind of work: from the chosen kind, else from the assigned works; no row or a row for all work = everything', () => {
  assert.deepEqual(T.workKindsOf('Brickwork'), ['finishing']);
  assert.deepEqual(T.workKindsOf('CPVC water supply piping'), ['phe']);
  assert.deepEqual(T.workKindsOf('HVAC ducting'), ['hvac']);
  assert.deepEqual(T.workKindsOf('Column concreting'), ['structure']);
  assert.deepEqual(T.workKindsOf('Sprinkler piping'), ['fire']);
  assert.deepEqual(T.workKindsOf('Conduiting and wiring'), ['electrical']);
  const project = { buildings: [{ name: 'Hospital 1A', floors: ['1st Floor'], assignments: [
    { engineer: 'e1', works: ['Plumbing', 'Drainage'] },
    { engineer: 'e2', works: [], discipline: 'hvac' },
    { engineer: 'e3', works: [] },
    { engineer: 'e4', works: ['Brickwork'], discipline: 'all' },
  ] }] };
  assert.deepEqual(T.profileFor(project, 'Hospital 1A', 'e1').keys, ['phe']);
  assert.deepEqual(T.profileFor(project, 'Hospital 1A', 'e2').keys, ['hvac']);
  assert.equal(T.profileFor(project, 'Hospital 1A', 'e3').all, true, 'a row for all work: everything');
  assert.equal(T.profileFor(project, 'Hospital 1A', 'e4').all, true, 'chosen "all questions"');
  assert.equal(T.profileFor(project, 'Hospital 1A', 'main-engineer').all, true, 'building engineer without a row: everything, as before');
  assert.match(T.profileSummary(T.makeProfile(['phe'])), /labour: plumber, pipe fitter, welder, helpers · P&M: pipe threading machine/);
});

test('parsing by work: "fitter" is a pipe fitter for PHE, a bar bender otherwise; services equipment and materials', () => {
  assert.deepEqual(C.labour('plumber 6, fitter 2, helper 4', { prefer: ['plumber', 'pipe_fitter', 'welder', 'helper'] }).trades, { plumber: 6, pipe_fitter: 2, helper: 4 });
  assert.deepEqual(C.labour('fitter 5, mason 3').trades, { bar_bender: 5, mason: 3 }, 'structure: fitter = bar bender, as before');
  assert.deepEqual(C.labour('tile mason 4, mason 6').trades, { tile_fixer: 4, mason: 6 }, '"tile mason" is a tile fixer');
  assert.deepEqual(C.labour('duct fitter 5 technician 2 helper 3', { prefer: ['duct_fitter', 'technician', 'insulator', 'welder', 'helper'] }).trades, { duct_fitter: 5, technician: 2, helper: 3 });
  const types = T.makeProfile(['phe']).pm;
  assert.deepEqual(C.pm('threading machine 2 on site 2 working, pressure test pump 1 on site 1 working', { types }).items, [
    { type: 'Pipe threading machine', on_site: 2, working: 2, breakdown: 0 }, { type: 'Pressure test pump', on_site: 1, working: 1, breakdown: 0 }]);
  assert.equal(C.pm('transit mixer 3 came, pump 1 working').items.some((x) => x.type === 'Mixer machine'), false, 'structure flow does not look for finishing equipment');
  const phe = T.makeProfile(['phe']).materials;
  assert.deepEqual(C.materialKeys('cpvc pipe and elbows short', { only: phe }), ['cpvc_pipe', 'pipe_fittings']);
  assert.deepEqual(C.materialKeys('light fittings and cables', { only: T.makeProfile(['electrical']).materials }), ['light_fittings', 'cable']);
  assert.deepEqual(C.stock('cpvc 240 m, gi pipe 60 m', { only: phe }), { cpvc_pipe: 240, gi_pipe: 60 });
  assert.deepEqual(C.procurement('1 request, 0 PO, 1 delivery, cement short'), { requests: 1, pos_issued: 0, deliveries: 1, shortages: ['cement'] }, 'unchanged for structure');
});

test('PHE engineer: no piles / concrete / slab; labour, P&M and procurement of plumbing; safety as for everyone', () => {
  const c = ctx(['phe']);
  assert.deepEqual(E.sectionsFor(c), ['labour', 'pm', 'safety', 'procurement', 'issues']);
  const all = { ...ctx(null) };
  assert.ok(E.sectionsFor(all).includes('concrete'), 'building engineer: as before');
  const { log, save } = talk(c, ['plumber 6, fitter 2, helper 4', 'yes',
    'threading machine 2 on site 2 working, pressure test pump 1 on site 1 working', 'yes']);
  // a short thanks, then the first question — no list of what is coming
  assert.match(log[0], /^Thanks Pankaj for updating\. Let's start today's site report for Tower A one by one\.\n\nManpower for your work: how many workers of each trade are on site today — plumber, pipe fitter, welder, helper and others\?$/);
  assert.doesNotMatch(log[0], /piles|concrete/i);
  assert.match(log[1], /Manpower today: plumber 6, pipe fitter 2, helper 4 \(total 12\)\. Correct\?/);
  assert.match(log[2], /Plant & machinery for your work \(pipe threading machine, pressure test pump, core cutting machine, welding machine, drill machine\)/);
  assert.doesNotMatch(log[2], /piling rig/i, 'no piling rigs for a plumber, not even the building plan');
  assert.match(log[3], /Pipe threading machine 2 on site, 2 working; Pressure test pump 1 on site, 1 working\. Correct\?/);
  assert.deepEqual(save.labour, { plumber: 6, pipe_fitter: 2, helper: 4 });
  assert.equal(save.pm.length, 2);
  // safety: the same question as for everyone
  assert.equal(log[4], 'Saved. Safety: how many STS were raised today, and how many were approved by the section in-charge?');
  assert.ok(E._sections.safety.next({}, ctx(null)).ask === E._sections.safety.next({}, c).ask, 'same safety question for the structure engineer');
});

test('PHE procurement: asks about plumbing materials, shortages and stock by their names', () => {
  const c = ctx(['phe']);
  const { log, save } = talk(c, ['plumber 4', 'yes', 'none', 'yes',
    'raised 3 approved 3', 'none', 'none', 'yes',
    '1 request, 1 PO, 0 deliveries', 'cpvc pipe short', 'cpvc 120 m, gi pipe 40 m', 'yes']);
  const proc = log.find((m) => /Procurement for your work/.test(m));
  assert.match(proc, /Procurement for your work \(cpvc pipe, upvc \/ swr pipe, gi pipe, pipe fittings, sanitary ware\)/);
  assert.ok(log.some((m) => /Any shortage of materials for your work today \(cpvc pipe, upvc \/ swr pipe, gi pipe, pipe fittings …\)/.test(m)));
  assert.ok(log.some((m) => /current stock: cpvc pipe \(m\), upvc \/ swr pipe \(m\), gi pipe \(m\), pipe fittings \(nos\), sanitary ware \(nos\)/.test(m)));
  assert.ok(log.some((m) => /Shortage: cpvc pipe\. Stock: cpvc pipe 120 m, gi pipe 40 m\. Correct\?/.test(m)), log.join('\n---\n'));
  assert.deepEqual(save.procurement.shortages, ['cpvc_pipe']);
  assert.deepEqual(save.procurement.stock, { cpvc_pipe: 120, gi_pipe: 40 });
});

test('yesterday\'s labour and P&M come from the engineer\'s own report, not the structure engineer\'s', () => {
  const c = ctx(['hvac'], { own: [{ date: '2026-12-01', labour: { duct_fitter: 5, helper: 3 }, pm: [{ type: 'Scissor lift', on_site: 2, working: 2, breakdown: 0 }] }] });
  const { log } = talk(c, ['same as yesterday', 'yes']);
  assert.match(log[0], /Yesterday it was duct fitter 5, helper 3 \(total 8\)/);
  assert.match(log[2], /Plant & machinery: yesterday Scissor lift 2 on site, 2 working\. Same today\?/);
  const fresh = talk(ctx(['hvac']), []).log[0];
  assert.doesNotMatch(fresh, /mason|bar bender/, 'a new HVAC engineer is not shown the civil gang');
});
