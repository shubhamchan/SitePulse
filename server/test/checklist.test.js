/** Daily checklist: answer parsing and conversation rules (no guessing, read-back, conflicts). */
const test = require('node:test');
const assert = require('node:assert');
const C = require('../src/services/checklistParse');
const E = require('../src/services/checklistEngine');
const S = require('./fixtures/buildingSample');

test('parsing: piles, concrete, labour, P&M, STS, procurement, ₹ amounts, observations', () => {
  assert.deepEqual(C.piles('4 piles today, cumulative 182'), { piles_cumulative: 182, piles_today: 4 });
  assert.deepEqual(C.piles('aaj 4 pile hue, ab tak 182'), { piles_cumulative: 182, piles_today: 4 });
  assert.deepEqual(C.concrete('pile 38, column 12.5 m3').items, [{ element: 'pile', qty_m3: 38 }, { element: 'column', qty_m3: 12.5 }]);
  assert.deepEqual(C.concrete('38'), { items: [], pending: [38] }, 'element is asked, never assumed');
  assert.equal(C.concrete('slab 7 cast today'), null, '"slab 7" is a slab number, not 7 m³');
  assert.deepEqual(C.concrete('no concrete today'), { items: [] });
  assert.deepEqual(C.labour('12 masons 8 carpenters 10 bar benders 30 helpers').trades, { mason: 12, carpenter: 8, bar_bender: 10, helper: 30 });
  assert.deepEqual(C.labour('total 60').trades, {}, 'a total is not split into trades');
  assert.deepEqual(C.pm('3 rigs on site, 2 working, 1 breakdown. Excavator 2, DG 2, all working').items, [
    { type: 'Piling rig', on_site: 3, working: 2, breakdown: 1 }, { type: 'Excavator', on_site: 2, working: 2, breakdown: 0 }, { type: 'DG set', working: 2, on_site: 2, breakdown: 0 }]);
  assert.deepEqual(C.pm('Rig 3 hydraulic leak, 2 rigs working', { free: true }).items, [{ type: 'Piling rig', working: 2 }], '"rig 3" names a machine');
  assert.deepEqual(C.sts('raised 6, approved 5'), { sts_raised: 6, sts_approved: 5 });
  assert.deepEqual(C.sts('STS 6/5'), { sts_raised: 6, sts_approved: 5 });
  assert.deepEqual(C.procurement('1 request, 0 PO, 2 deliveries, cement short'), { requests: 1, pos_issued: 0, deliveries: 2, shortages: ['cement'] });
  assert.equal(C.amount('1.2 crore'), 12000000);
  assert.equal(C.amount('₹ 1,20,00,000'), 12000000);
  assert.equal(C.amount('45 lakh'), 4500000);
  assert.deepEqual(C.observation('barricade missing at lift pit - safety officer - by Friday', '2026-12-02'), { description: 'barricade missing at lift pit', responsible: 'safety officer', due: '2026-12-04' });
  assert.deepEqual(C.incidents('1 near miss'), { near_misses: 1, incidents: 0 });
  assert.deepEqual(C.incidents('1'), { ambiguous: true });
});

const T = '2026-12-02';
const sims = S.profiles(T).map((p) => ({ p, sim: S.simulate(p, T) }));
function ctx(i, initiator = 'admin', today = T) {
  const { p, sim } = sims[i];
  return {
    engineer: { name: p.engineer.name }, initiator, today, building: { ...sim.master, _id: `b${i}` },
    prevRecords: sim.records.filter((r) => r.date < today),
    openObservations: sim.items.filter((x) => x.category === 'safety' && !x.closedOn).map((x, j) => ({ id: `o${j}`, description: x.description, responsible: x.responsible, due: x.due })),
    openHindrances: sim.items.filter((x) => x.category === 'hindrance' && !x.closedOn).map((x, j) => ({ id: `h${j}`, description: x.description, raisedOn: x.raisedOn })),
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

test('stage-aware: piling building gets piling questions, structure building gets slab questions', () => {
  assert.deepEqual(E.sectionsFor(ctx(0)), ['piling', 'concrete', 'labour', 'pm', 'safety', 'procurement', 'issues']);
  assert.deepEqual(E.sectionsFor(ctx(1)), ['concrete', 'slab', 'labour', 'pm', 'safety', 'procurement', 'issues']);
  assert.ok(E.sectionsFor(ctx(0, 'admin', '2026-11-30')).includes('invoice'), 'invoice asked at month end');
});

test('read-back before saving: "4 piles today, cumulative 182. Correct?"; nothing saved until yes', () => {
  const { log, save } = talk(ctx(0), ['4', '2']);
  assert.match(log[2], /^4 piles today, cumulative 182\. 2 rigs working\. Correct\?$/);
  assert.deepEqual(save, {});
  const r = talk(ctx(0), ['4', '2', 'yes']);
  assert.deepEqual(r.save, { piles_today: 4, piles_cumulative: 182, rigs_working: 2 });
});

test('a sum that does not add up must be confirmed; "same as yesterday" for labour and P&M', () => {
  const { log, save } = talk(ctx(0), ['4 today total 185', '2', 'yes', 'yes', 'none', 'yes', 'same as yesterday', 'yes', 'same', 'yes']);
  assert.match(log[2], /178 till yesterday \+ 4 today = 182, but you said cumulative 185\. Is the cumulative 185 correct\?/);
  assert.equal(save.piles_cumulative, 185);
  assert.deepEqual(save.concrete, []);
  assert.ok(save.labour && Object.keys(save.labour).length >= 4);
  assert.ok(Array.isArray(save.pm) && save.pm.length >= 1);
});

test('slab: next slab number and planned area are confirmed by the engineer, then read back', () => {
  const { log, save } = talk(ctx(1), ['230 cum slab', 'yes', 'yes', 'yes', 'yes', 'yes']);
  assert.match(log[1], /Concrete today: 230 m³ slab\. Correct\?/);
  assert.match(log[2], /Slab: was any slab cast/);
  assert.match(log[3], /^Was it slab 9\?$/);
  assert.match(log[4], /planned 850 m²/);
  assert.match(log[5], /Was it .*, the day after slab 8 was completed\?/);
  assert.match(log[6], /^Slab 9 cast today: 850 m², started .*, completed Wed 2 Dec \(\d+ days\)\. Correct\?$/);
  assert.equal(save.concrete[0].qty_m3, 230);
});

test('"not sure" and "skip" are saved as Not reported, never as 0', () => {
  const { save, state } = talk(ctx(0), ['not sure', 'not sure', 'not sure', 'yes', 'skip']);
  assert.deepEqual(state.notReported.slice(0, 2), ['Piling', 'Concrete']);
  assert.equal(save.piles_today ?? null, null);
  assert.equal(save.concrete ?? null, null);
});

test('no building assigned: the chat asks which building', () => {
  const { state, message } = E.start({ engineer: { name: 'New Engineer' }, today: T, building: null, buildingOptions: [{ id: 'x1', name: 'Hospital' }, { id: 'x2', name: 'Tower A' }] });
  assert.match(message, /Which building are you reporting for\? 1\. Hospital {2}2\. Tower A/);
  const r = E.reply(state, { building: null, buildingOptions: [{ id: 'x1', name: 'Hospital' }, { id: 'x2', name: 'Tower A' }] }, 'tower a');
  assert.equal(r.setBuilding, 'x2');
});

/* ---------------- the same question is not asked again and again ---------------- */
test('read-back confirmed in Hinglish ("bilkul", "sab sahi hai koi change nahi", "haan 12 sahi hai") is saved, not asked again', () => {
  for (const ok of ['bilkul', 'sab sahi hai koi change nahi', 'haan sahi hai, koi galti nahi', 'haan 12 sahi hai', 'yes no change', 'sahi h']) {
    const r = talk(ctx(0), ['12 piles', '3', ok]);
    assert.match(r.log[r.log.length - 1], /^Saved\. /, `"${ok}" → ${r.log[r.log.length - 1]}`);
    assert.equal(r.state.record.piles_today, 12, ok);
    assert.equal(r.log.filter((m) => /how many piles were completed today/.test(m)).length, 1, `piles asked once for "${ok}"`);
  }
  // "galat hai" is a correction: the piles are asked again
  const w = talk(ctx(0), ['12 piles', '3', 'galat hai']);
  assert.match(w.log[w.log.length - 1], /let's correct piling/);
});

test('no piles today, a manpower total without the split, both STS numbers again: understood without loops', () => {
  const z = talk(ctx(0), ['koi pile nahi hua', '0']);
  assert.ok(!z.log.some((m) => /didn't catch/.test(m)), z.log.join('\n'));
  assert.match(z.log[z.log.length - 1], /^0 piles today/);
  const l = talk(ctx(0), ['12', '3', 'yes', 'none', 'yes', '40', 'total only']);
  assert.ok(l.log.some((m) => /40 workers in total/.test(m)), l.log.join('\n'));
  assert.match(l.log[l.log.length - 1], /Manpower today: other 40/);
  // both STS numbers given at the "approved" question
  const SAFE = require('../src/services/checklistEngine');
  const d = { sts_raised: 4 };
  const sec = SAFE._sections ? SAFE._sections.safety : null;
  if (sec) { sec.answer(d, ctx(0), '5 raised 5 approved', 'sts_approved'); assert.deepEqual([d.sts_raised, d.sts_approved], [5, 5]); }
});

test('repeat guard: a question that would be sent a third time in a row is skipped', () => {
  const G = require('../src/services/repeatGuard');
  const q = 'Piling rig: how many are on site, and how many of them are working?';
  let st = {};
  const same = (state) => ({ state: { ...state }, message: `Sorry, I didn't catch that. ${q}`, done: false });
  const r1 = G.guard(st, same(st), null); st = r1.state;
  const r2 = G.guard(st, same(st), null); st = r2.state;
  const r3 = G.guard(st, same(st), (s2) => ({ state: { ...s2 }, message: 'Safety: how many STS were raised today?', done: false }));
  assert.equal(r3.skippedRepeat, true);
  assert.match(r3.message, /^Let me note that as not reported and move on\. Safety/);
});
