/**
 * Program baseline vs expected: a delay is never hidden. A phase past its baseline finish that is not finished is
 * late by one more day every day; a finished phase stops the count at its actual finish; the phases after a late
 * one move with it; and the delay is followed day by day.
 */
const test = require('node:test');
const assert = require('node:assert');
const { gantt, delayHistory, programDelay, phaseStatus } = require('../src/services/dashboards');
const F = require('../src/config/formulas');

// default 24-month program from 1 Jan 2025: P1 to 30 Jun 2025, P2 to 31 Dec 2025, P3 to 30 Jun 2026, P4 to 31 Dec 2026
const building = (extra = {}) => ({ name: 'Tower A', startDate: '2025-01-01', totals: {}, phases: [], ...extra });

test('a phase past its baseline finish and not finished is late, one more day every day', () => {
  const g = gantt(building(), [], '2025-07-10'); // P1 should have finished on 30 Jun
  assert.equal(g[0].basis, 'open');
  assert.equal(g[0].expectedFinish, '2025-07-10');
  assert.equal(g[0].delayDays, 10);
  // the phases after it move with it
  assert.deepEqual(g.slice(1).map((p) => [p.basis, p.delayDays]), [['after_previous', 10], ['after_previous', 10], ['after_previous', 10]]);
  assert.equal(gantt(building(), [], '2025-07-11')[0].delayDays, 11, 'a day later: a day more');
  // before the baseline finish nothing is late
  assert.ok(gantt(building(), [], '2025-06-20').every((p) => p.delayDays === 0 && p.basis === 'plan'));
});

test('"finished on" stops the count; a later phase finished means the earlier ones are too', () => {
  const phases = F.buildProgram('2025-01-01').map((p) => (p.phase === 1 ? { ...p, finishedOn: '2025-07-05' } : p));
  let g = gantt(building({ phases }), [], '2025-08-01');
  assert.deepEqual([g[0].basis, g[0].finished, g[0].finishedOn, g[0].delayDays], ['finished', true, '2025-07-05', 5]);
  assert.equal(g[1].delayDays, 5, 'structure starts 5 days late');
  assert.equal(gantt(building({ phases }), [], '2025-09-01')[0].delayDays, 5, 'finished: no longer grows');
  // structure marked finished: piling (not marked) is finished too, by its baseline finish
  const p2 = F.buildProgram('2025-01-01').map((p) => (p.phase === 2 ? { ...p, finishedOn: '2025-12-20' } : p));
  g = gantt(building({ phases: p2 }), [], '2026-01-10');
  assert.deepEqual(g.slice(0, 2).map((p) => [p.basis, p.delayDays]), [['finished', 0], ['finished', 0]]);
  // a "finished on" date after the day looked at does not count yet
  assert.equal(gantt(building({ phases }), [], '2025-07-03')[0].basis, 'open');
});

test('piling: late at its current rate, finished on the day the last pile is reported', () => {
  const b = building({ totals: { piles: 100 } });
  const recs = [{ date: '2025-01-10', piles_today: 10 }, { date: '2025-02-10', piles_today: 10 }];
  let g = gantt(b, recs, '2025-03-01');
  assert.equal(g[0].basis, 'piling_rate');
  assert.ok(g[0].delayDays > 0, '20 piles in two months: far behind the 6-month plan');
  g = gantt(b, [...recs, { date: '2025-07-20', piles_today: 80 }], '2025-08-01');
  assert.deepEqual([g[0].basis, g[0].finishedOn, g[0].delayDays], ['finished', '2025-07-20', 20]);
});

test('the delay day by day, and how much it grew', () => {
  const hist = delayHistory(building(), [], '2025-07-10', 15);
  assert.equal(hist.dates[0], '2025-06-26');
  assert.deepEqual(hist.dates.slice(-3), ['2025-07-08', '2025-07-09', '2025-07-10']);
  assert.deepEqual(hist.handover.slice(-3), [8, 9, 10]);
  assert.ok(hist.handover.slice(0, 5).every((v) => v === 0), 'on plan before 30 Jun');
  const d = programDelay(gantt(building(), [], '2025-07-10'), hist);
  assert.deepEqual([d.plannedHandover, d.expectedHandover, d.days], ['2026-12-31', '2027-01-10', 10]);
  assert.deepEqual(d.change, { day: 1, week: 7, month: null });
  assert.deepEqual(d.cause, { phase: 1, name: 'Piling / foundation', basis: 'open', days: 10 });
});

test('the current phase comes from the progress, not from the calendar', () => {
  // 1 Dec 2025: the calendar says structure (phase 2); only 50 of 100 piles are done
  const b = building({ totals: { piles: 100 } });
  const recs = [{ date: '2025-02-01', piles_today: 30 }, { date: '2025-05-01', piles_today: 20 }];
  const st = phaseStatus(b, recs, gantt(b, recs, '2025-12-01'), '2025-12-01');
  assert.deepEqual([st.now.phase, st.planned.phase, st.behindBy], [1, 2, 1]);
  assert.deepEqual(st.now.progress, { done: 50, total: 100, unit: 'piles', pct: 50 });
  assert.equal(st.now.since, '2025-01-01');
  assert.equal(st.now.plannedDays, 181);
  // piling marked finished: the work is in phase 2 from the next day
  const phases = F.buildProgram('2025-01-01').map((p) => (p.phase === 1 ? { ...p, finishedOn: '2025-07-05' } : p));
  const b2 = building({ phases });
  const st2 = phaseStatus(b2, [], gantt(b2, [], '2025-08-01'), '2025-08-01');
  assert.deepEqual([st2.now.phase, st2.now.since, st2.now.daysIn, st2.behindBy], [2, '2025-07-06', 27, 0]);
  // every phase finished
  const all = F.buildProgram('2025-01-01').map((p) => (p.phase === 4 ? { ...p, finishedOn: '2026-12-20' } : p));
  const b3 = building({ phases: all });
  assert.equal(phaseStatus(b3, [], gantt(b3, [], '2027-01-05'), '2027-01-05').completed, true);
});

test('the day count is live: planned days left go down every day, expected days left stay while it slips', () => {
  const b = building();
  const at = (day) => phaseStatus(b, [], gantt(b, [], day), day);
  const a = at('2025-07-10');
  const z = at('2025-07-11');
  assert.deepEqual([a.dayOfProject, z.dayOfProject], [191, 192]);
  assert.equal(a.plannedDays, 730);
  assert.equal(z.daysLeftPlanned, a.daysLeftPlanned - 1, 'one day less to the planned handover');
  assert.equal(z.daysLeftExpected, a.daysLeftExpected, 'phase 1 still open: the handover moves a day too');
  assert.equal(z.delayDays, a.delayDays + 1);
  // after the planned handover the planned days left are below 0
  assert.equal(at('2027-01-05').daysLeftPlanned, -5);
  // the same, day by day
  const hist = delayHistory(b, [], '2025-07-10', 3);
  assert.deepEqual(hist.leftPlanned, [541, 540, 539]);
  assert.deepEqual(hist.leftExpected, [549, 549, 549]);
});
