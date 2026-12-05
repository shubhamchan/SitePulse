/**
 * One worked example per formula (expected values computed by hand / independently, see docs/FORMULAS.md).
 * Example building: starts 1 Jan 2026, default 24-month program, Sundays off, no holidays.
 */
const test = require('node:test');
const assert = require('node:assert');
const F = require('../src/config/formulas');

const building = {
  startDate: '2026-01-01',
  totals: { piles: 600, concreteM3: 20000, slabs: 12, slabAreaM2: 1000 },
  baseline: { concreteM3: 1000 },
};
const cal = F.calendar(building);
const records = [
  { date: '2026-03-30', piles_today: 3, piles_cumulative: 178, concrete: [{ element: 'pile', qty_m3: 38 }] },
  { date: '2026-03-31', piles_today: 4, piles_cumulative: null, concrete: [{ element: 'pile', qty_m3: 20 }] },
  { date: '2026-07-16', slab: { slab_no: 1, area_m2: 1000, completed_on: '2026-07-16' } },
  { date: '2026-08-02', slab: { slab_no: 2, area_m2: 1000, completed_on: '2026-08-02' } },
  { date: '2026-08-16', slab: { slab_no: 3, area_m2: 1000, completed_on: '2026-08-16' } },
];

test('working days: January 2026 has 27 (31 days − 4 Sundays); 1 working day after Sat 3 Jan is Mon 5 Jan', () => {
  assert.equal(F.workingDays('2026-01-01', '2026-01-31', cal), 27);
  assert.equal(F.addWorkingDays('2026-01-03', 1, cal), '2026-01-05');
});

test('program: phase 2 (structure) runs 1 Jul 2026 – 31 Dec 2026', () => {
  const p = F.programOf(building);
  assert.deepEqual([p[0].start, p[0].finish, p[1].start, p[1].finish, p[3].finish], ['2026-01-01', '2026-06-30', '2026-07-01', '2026-12-31', '2027-12-31']);
});

test('planned till date (even spread): 600 piles × 77 of 155 working days = 298.06', () => {
  assert.equal(F.plannedTillDate(building, 'piles', '2026-03-31'), 298.06);
});

test('planned till date (monthly targets): 100 + 120 + 150 × 12/26 = 289.23 on 14 Mar', () => {
  const b = { ...building, monthlyTargets: [{ month: '2026-01', piles: 100 }, { month: '2026-02', piles: 120 }, { month: '2026-03', piles: 150 }] };
  assert.equal(F.plannedTillDate(b, 'piles', '2026-03-14'), 289.23);
});

test('achieved till date: latest cumulative 178 + 4 piles reported after it = 182; concrete 1000 baseline + 38 + 20 = 1058', () => {
  assert.equal(F.achievedTillDate(building, records, 'piles', '2026-03-31'), 182);
  assert.equal(F.achievedTillDate(building, records, 'concrete', '2026-03-31'), 1058);
  assert.equal(F.achievedTillDate({ startDate: '2026-01-01' }, [], 'piles', '2026-03-31'), null, 'nothing reported = Not reported, not 0');
});

test('balance, strike rate, asking rate, status, expected finish, expected at planned finish', () => {
  const s = F.metricSummary(building, records, 'piles', '2026-03-31');
  assert.equal(s.balance, 418); // 600 − 182
  assert.equal(s.wdElapsed, 77);
  assert.equal(s.strike, 2.36); // 182 ÷ 77
  assert.equal(s.wdLeft, 78);
  assert.equal(s.asking, 5.36); // 418 ÷ 78
  assert.equal(s.status, 'behind'); // 5.36 is 127% higher than 2.36 (> 10%)
  assert.equal(s.expectedFinish, '2026-10-24'); // 31 Mar + ceil(418 ÷ 2.36) = 178 working days
  assert.equal(s.expectedAtPlannedFinish, 366.08); // 182 + 2.36 × 78
});

test('status bands: asking ≤ strike on track; ≤ 10 % higher watch; more behind', () => {
  assert.equal(F.rateStatus(2.0, 2.0, 10), 'on_track');
  assert.equal(F.rateStatus(2.2, 2.0, 10), 'watch');
  assert.equal(F.rateStatus(2.21, 2.0, 10), 'behind');
  assert.equal(F.rateStatus(0, 2, 0), 'completed');
});

test('slab cycle: 16, 17, 14 days → average 15.7, variance +0.7, structure expected 4 Jan 2027', () => {
  const cycles = F.slabCycles(building, records);
  assert.deepEqual(cycles.map((c) => c.days), [16, 17, 14]);
  const avg = F.averageCycle(cycles);
  assert.equal(avg, 15.7);
  assert.equal(F.cycleVariance(avg), 0.7);
  assert.equal(F.expectedStructureCompletion(cycles, 12, avg), '2027-01-04'); // 16 Aug + round(9 × 15.7) = 141 days
});

test('planned slab area: 41 days into the structure phase → 2 slabs (15-day cycle) × 1000 m² = 2000', () => {
  assert.equal(F.plannedTillDate(building, 'slab', '2026-08-10'), 2000);
  assert.deepEqual(F.plannedSlabDates(building).slice(0, 2), [{ slab: 1, planned: '2026-07-15' }, { slab: 2, planned: '2026-07-30' }]);
});

test('CSR manpower: 104 piles × 4 man-days ÷ 26 days = 16 helpers; available 12 → gap 4, 75 % (red)', () => {
  const req = F.csrRequired(104, 4, 26);
  assert.equal(req, 16);
  assert.equal(F.manpowerGap(req, 12), 4);
  assert.equal(F.availablePct(12, req), 75);
  assert.equal(F.manpowerRag(75), 'red');
});

test('P&M utilisation: 2 working of 3 on site = 66.7 % (amber)', () => {
  assert.equal(F.pmUtilisation(2, 3), 66.7);
  assert.equal(F.pmRag(66.7), 'amber');
});

test('safety: STS 5 of 6 approved = 83.3 % (red vs 100 % target); 19 of 20 closed on time = 95 % (green)', () => {
  assert.equal(F.stsApprovalPct(5, 6), 83.3);
  assert.equal(F.safetyRag(83.3, 100), 'red');
  assert.equal(F.onTimeCompliancePct(19, 20), 95);
  assert.equal(F.safetyRag(95, 95), 'green');
});

test('procurement: 9 of 10 deliveries on time = 90 %; 12 requests − 9 POs = 3 pending; 1,200 m³ × 8 bags = 9,600 bags cement', () => {
  assert.equal(F.onTimeDeliveryPct(9, 10), 90);
  assert.equal(F.posPending(12, 9), 3);
  assert.equal(F.materialRequirement(1200, 8), 9600);
});

test('material cover: 2,400 bags ÷ (9,600 bags ÷ 78 working days) = 19.5 days; runs out 22 Apr, 7-day lead time → order by 15 Apr (green); 9 days cover → order by 3 Apr (amber); 5 days → 30 Mar (red, late)', () => {
  const cover = F.daysOfCover(2400, 9600, 78);
  assert.equal(cover, 19.5);
  assert.deepEqual(F.materialOrderBy('2026-03-31', cover, 7, cal), { runsOut: '2026-04-22', orderBy: '2026-04-15', status: 'green' });
  assert.deepEqual(F.materialOrderBy('2026-03-31', 9, 7, cal), { runsOut: '2026-04-10', orderBy: '2026-04-03', status: 'amber' });
  assert.deepEqual(F.materialOrderBy('2026-03-31', 5, 7, cal), { runsOut: '2026-04-06', orderBy: '2026-03-30', status: 'red' });
});

test('3-month forecast from 31 Mar: planned 100.6 / forecast 61.4 / required 139.4 per 26-day month', () => {
  const f = F.forecast3Months(building, records, 'piles', '2026-03-31');
  assert.deepEqual(f.map((m) => m.month), ['2026-04', '2026-05', '2026-06']);
  assert.deepEqual(f.map((m) => m.planned), [100.6, 100.6, 100.6]); // 600 × 26 ÷ 155
  assert.deepEqual(f.map((m) => m.forecast), [61.4, 61.4, 61.4]); // 2.36 × 26
  assert.deepEqual(f.map((m) => m.required), [139.4, 139.4, 139.3]); // 5.36 × 26, last month capped at the 418 balance
});

test('constraint frequency: median gap in working days → Daily / Every 2–3 days / Weekly / Monthly / Once', () => {
  // Mon 2 Mar … Sat 7 Mar 2026 every day, then Mon 9 Mar (Sunday off = still daily)
  assert.equal(F.constraintFrequency(['2026-03-02', '2026-03-03', '2026-03-04', '2026-03-05', '2026-03-06', '2026-03-07', '2026-03-09']).label, 'Daily');
  assert.equal(F.constraintFrequency(['2026-03-02', '2026-03-04', '2026-03-07', '2026-03-10']).label, 'Every 2–3 days'); // gaps 2, 3, 2
  assert.equal(F.constraintFrequency(['2026-03-02', '2026-03-09', '2026-03-16']).label, 'Weekly'); // gaps 6, 6
  assert.equal(F.constraintFrequency(['2026-01-05', '2026-02-05', '2026-03-05']).label, 'Monthly');
  assert.equal(F.constraintFrequency(['2026-03-02']).label, 'Once');
  assert.equal(F.constraintFrequency(['2026-03-02', '2026-03-04', '2026-03-07', '2026-03-10']).medianGap, 2);
});
