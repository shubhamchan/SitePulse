/**
 * Quantity activities (the pile-installation scenario): questions come from stored data,
 * answers are compared with targets, and a ProgressUpdate record is built.
 */
const test = require('node:test');
const assert = require('node:assert');
const engine = require('../src/services/questionEngine');

const NOW = new Date('2026-11-24T13:00:00.000Z'); // Tue 24 Nov 2026, 18:30 IST
const YESTERDAY = new Date('2026-11-23T12:30:00.000Z');

function ctx(over = {}) {
  return {
    scope: 'engineer', now: NOW, workingDays: [1, 2, 3, 4, 5, 6], checksMode: 'combined',
    project: { _id: 'p1', name: 'Building Construction Project' },
    engineer: { _id: 'e1', name: 'Amit Kumar' },
    workItems: [{
      _id: 'w1', activity: 'Pile Installation', measure: 'quantity', quantity: 1216, unit: 'piles', completedQuantity: 450,
      dailyTarget: 20, status: 'in_progress', lastUpdateAt: YESTERDAY, responsibleEngineer: 'e1', ...over,
    }],
    milestones: [], openItems: [], lastUpdates: {},
  };
}

function run(c, answers) {
  let { state, message } = engine.start(c);
  const log = [message];
  const ops = [];
  const records = [];
  for (const a of answers) {
    const out = engine.reply(state, c, a);
    ops.push(...out.ops);
    records.push(...out.records);
    state = out.state;
    log.push(`> ${a}`, out.message);
    if (out.done) break;
  }
  if (process.env.SHOW) console.log(log.join('\n'));
  const pu = ops.filter((o) => o.op === 'upsertProgressUpdate').pop();
  return { log, ops, records, state, pu: pu && pu.data };
}

test('pile installation scenario from the brief', () => {
  const r = run(ctx(), [
    'Today, we completed 15 piles.',
    'One rig machine was under maintenance.',
    'Yes, it is operational.',
    '20 piles.',
    'No',
    'yes',
  ]);
  assert.match(r.log[0], /Let's do today's report one by one\./);
  assert.match(r.log[0], /Yesterday, the completed progress for Pile Installation was 450 of 1,216 piles\. What is the current progress\?/);
  assert.match(r.log[2], /Your planned daily target was 20 piles\. Why were only 15 piles completed today\?/);
  assert.match(r.log[4], /Is the piling rig operational now\?/);
  assert.match(r.log[6], /expected production of pile installation tomorrow/);
  assert.equal(r.state.mode, 'done');
  const pu = r.pu;
  assert.equal(pu.previousQuantity, 450);
  assert.equal(pu.todayQuantity, 15);
  assert.equal(pu.cumulativeQuantity, 465);
  assert.equal(pu.plannedTarget, 20);
  assert.equal(pu.shortfall, 5);
  assert.equal(pu.delayReason, 'One rig machine was under maintenance.');
  assert.equal(pu.delayCategory, 'machinery');
  assert.deepEqual([pu.equipment.name, pu.equipment.operational], ['piling rig', true]);
  assert.equal(pu.tomorrowTarget, 20);
  assert.equal(pu.remainingQuantity, 751);
  const upd = r.ops.filter((o) => o.op === 'updateWorkItem').reduce((a, o) => ({ ...a, ...o.set }), {});
  assert.equal(upd.completedQuantity, 465);
  assert.equal(upd.lastDailyQuantity, 15);
  assert.equal(upd.tomorrowTarget, 20);
});

test('behind plan: asks recovery date; machine still down creates an action item', () => {
  // plan started 30 working days ago at 20/day -> 600 planned vs 465 actual
  const r = run(ctx({ plannedStart: new Date('2026-10-21T00:00:00Z') }), [
    '15 piles today',
    'rig breakdown',
    'no, still not working',
    'day after tomorrow',
    'Mechanic from Sharma Equipments',
    '30 Nov',
    '18',
    'no issue',
    'yes',
  ]);
  assert.match(r.log.join('\n'), /Is the piling rig operational now\?/);
  assert.match(r.log.join('\n'), /When will the piling rig be operational\?/);
  assert.match(r.log.join('\n'), /should have been completed by today; the actual is 465, which is \d+ piles behind\. By when do you expect to recover/);
  const item = r.ops.find((o) => o.op === 'createOpenItem');
  assert.equal(item.data.category, 'machinery');
  assert.equal(item.data.responsible, 'Mechanic from Sharma Equipments');
  assert.equal(require('../src/services/planning').dayKey(r.pu.expectedRecoveryDate), '2026-11-30');
  assert.equal(r.pu.tomorrowTarget, 18);
  assert.ok(r.pu.flags.includes('below_target'));
  assert.equal(r.pu.delayed, true);
});

test('manpower shortfall asks for the number of workers and their date', () => {
  const r = run(ctx(), ['12', 'labour shortage', '6', 'tomorrow', '20', 'no', 'yes']);
  assert.match(r.log[2], /Why were only 12 piles completed today/);
  assert.match(r.log[4], /How many additional workers are required\?/);
  assert.equal(r.pu.manpower.additionalRequired, 6);
  assert.equal(r.ops.find((o) => o.op === 'createOpenItem').data.category, 'manpower');
});

test('ambiguous number is clarified; totals cannot go down', () => {
  const r1 = run(ctx({ completedQuantity: 10, dailyTarget: 20 }), ['15', 'today', 'no reason', 'site was flooded after rain', '20', 'no', 'yes']);
  assert.match(r1.log[2], /Is 15 piles the quantity completed today, or the total completed so far\?/);
  assert.equal(r1.pu.cumulativeQuantity, 25);
  const r2 = run(ctx(), ['total is 440', '440 is correct, 10 piles were rejected', '20', 'no', 'yes']);
  assert.match(r2.log[2], /last record shows 450 piles completed, but the total you mentioned is 440/);
  assert.ok(r2.pu.flags.includes('conflict'));
});

test('target met: no reason asked; Hindi answer understood', () => {
  const r = run(ctx(), ['आज २२ पाइल्स हुए', '20', 'nahi', 'haan']);
  assert.match(r.log[2], /Good, that is 2 piles above the planned target of 20/);
  assert.equal(r.pu.todayQuantity, 22);
  assert.equal(r.state.mode, 'done');
});

test('structured hints from the LLM are used when the rules cannot read the answer', () => {
  let { state } = engine.start(ctx());
  const c = ctx();
  assert.equal(engine.expectation(state, c).type, 'quantity');
  const out = engine.reply(state, c, 'pandrah ke aas paas ho gaye aaj', { hints: { quantity: 15, quantityKind: 'daily' } });
  assert.match(out.message, /Why were only 15 piles completed today/);
  assert.deepEqual(out.records[0].extracted, { quantity: 15, quantityKind: 'daily' });
});

test('answer in a different unit is questioned before it is saved', () => {
  const r = run(ctx({ activity: 'Raft Reinforcement', quantity: 180, unit: 'MT', completedQuantity: 40, dailyTarget: 6 }), ['Today 24 cum done', '5 MT today']);
  assert.match(r.log[2], /Raft Reinforcement is measured in MT, but you mentioned "cum"\. How many MT were completed today\?/);
  assert.match(r.log[4], /Why were only 5 MT completed today\?/);
  assert.equal(r.pu.todayQuantity, 5);
  assert.equal(r.pu.cumulativeQuantity, 45);
});

test('an implausibly high daily figure must be confirmed', () => {
  const r = run(ctx(), ['Today 95 piles completed', 'sorry, 25 piles']);
  assert.match(r.log[2], /95 piles in one day is more than three times the daily target of 20 piles\. Please confirm/);
  assert.match(r.log[4], /Good, that is 5 piles above the planned target of 20/);
  assert.equal(r.pu.todayQuantity, 25);
  const kept = run(ctx(), ['Today 70 piles completed', 'yes, two extra rigs worked']);
  assert.equal(kept.pu.todayQuantity, 70);
});

test('a shortage of a trade is manpower, and bare "yes" answers are questioned', () => {
  const r = run(ctx({ activity: 'Raft Reinforcement', quantity: 180, unit: 'MT', completedQuantity: 40, dailyTarget: 6 }), ['5 MT today', 'Shortage of bar benders, 4 more needed', 'day after tomorrow', '6 MT', 'No', 'yes']);
  assert.match(r.log[4], /When will the 4 additional workers be available\?/);
  assert.equal(r.pu.manpower.additionalRequired, 4);
  assert.equal(r.pu.delayCategory, 'manpower');

  const m = run(ctx(), ['15 piles today', 'Material shortage at site', 'yes', 'cement', 'yes', '50 bags', 'tomorrow', 'yes', 'Store incharge Ramesh']);
  assert.match(m.log[4], /Which material is short/);
  assert.match(m.log[6], /Please name the material that is short/);
  assert.match(m.log[8], /What quantity of cement is required\?/);
  assert.match(m.log[10], /Please give the quantity of cement required/);
  assert.match(m.log[14], /Who is responsible for arranging the cement\?/);
  assert.match(m.log[16], /Sorry, I didn.t catch a name\. Who is responsible\?/);
  assert.equal(m.pu.material.items, 'cement');
  assert.equal(m.pu.material.quantity, '50 bags');
});

test('weekday answers are understood as dates ("by Saturday", "shanivar tak")', () => {
  const X = require('../src/services/extractor');
  const P = require('../src/services/planning');
  const now = new Date('2026-11-24T13:00:00.000Z'); // Tuesday
  assert.equal(P.dayKey(X.extractDate('by Saturday', now).date), '2026-11-28');
  assert.equal(P.dayKey(X.extractDate('shanivar tak ho jayega', now).date), '2026-11-28');
  assert.equal(P.dayKey(X.extractDate('Monday', now).date), '2026-11-30');
  assert.equal(P.dayKey(X.extractDate('tuesday', now).date), '2026-12-01');
});

test('"Not sure" is answered helpfully at every kind of question, never like an error', () => {
  const r = run(ctx(), ['15 piles today', 'not sure', 'pata nahi', 'not sure']);
  assert.match(r.log[4], /^Okay\. Was it mainly due to machinery, manpower, material, weather, drawings, or something else\?/);
  assert.match(r.log[6], /^Okay, I've noted that the reason isn't known yet\./);
  assert.match(r.log[8], /^Okay, tomorrow's figure isn't confirmed/);
  assert.equal(r.pu.delayReason, 'Reason not known yet (engineer not sure)');
  assert.equal(r.pu.todayQuantity, 15);

  const m = run(ctx(), ['15 piles today', 'rig breakdown', 'पता नहीं', '20 piles']);
  assert.match(m.log[6], /^Okay, I'll note the piling rig status as not confirmed\./);

  const e = run(ctx(), ['15 piles today', 'rig breakdown', 'no', 'not sure', "don't know"]);
  assert.match(e.log[8], /^Okay, I'll note that the date isn't confirmed yet\. Who is responsible for getting the piling rig repaired\?/);
  assert.match(e.log[10], /^Okay, I'll mark the responsible person as to be decided\./);

  const sk = run(ctx(), ['skip']);
  assert.match(sk.log[2], /^Okay, I've marked today's progress for Pile Installation as pending/);
  for (const line of [...r.log, ...m.log, ...e.log, ...sk.log]) assert.doesNotMatch(line, /^Please (tell|give|confirm|share)/);
});
