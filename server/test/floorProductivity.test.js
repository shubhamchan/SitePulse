/**
 * Productivity floor by floor: the engineer's work is asked floor by floor; "<floor> complete" finishes all the work on
 * that floor, and a complete floor is not asked about again. Manpower, P&M, quality and safety stay for the building.
 */
const test = require('node:test');
const assert = require('node:assert');
const engine = require('../src/services/questionEngine');
const X = require('../src/services/extractor');

function applyOps(db, ops) {
  for (const op of ops) if (op.op === 'updateWorkItem') Object.assign(db.workItems.find((w) => w._id === op.id), op.set);
}
const NOW = new Date(2026, 11, 3, 18);
const db0 = () => ({
  project: { _id: 'p1', name: 'City Hospital' },
  engineer: { _id: 'e1', name: 'Sanjay Verma' },
  scope: 'engineer',
  initiator: 'engineer',
  milestones: [],
  openItems: [],
  checksMode: 'none',
  workItems: [
    { _id: 'w1', activity: 'Brickwork', building: 'Tower A', floor: 'Ground Floor', measure: 'percent', progress: 10, status: 'in_progress', progressUpdatedAt: new Date(2026, 11, 2) },
    { _id: 'w2', activity: 'Brickwork', building: 'Tower A', floor: '1st Floor', measure: 'percent', progress: 10, status: 'in_progress', progressUpdatedAt: new Date(2026, 11, 2) },
    { _id: 'w3', activity: 'Internal plastering', building: 'Tower A', floor: 'Ground Floor', measure: 'percent', progress: 0, status: 'in_progress' },
    { _id: 'w4', activity: 'Wall putty', building: 'Tower A', floor: 'Basement', measure: 'percent', progress: 80, status: 'in_progress', progressUpdatedAt: new Date(2026, 11, 2) },
  ],
});
function talk(db, answers, extra = {}) {
  const ctx = () => ({ ...db, ...extra, now: NOW });
  let { state, message } = engine.start(ctx());
  const log = [message];
  for (const a of answers) {
    const out = engine.reply(state, ctx(), a);
    applyOps(db, out.ops);
    state = out.state;
    log.push(`>> ${a}`, out.message);
    if (out.done) break;
  }
  return log;
}

test('"complete" is understood, numbers are not mistaken for it', () => {
  assert.equal(X.isComplete('ground floor complete'), true);
  assert.equal(X.isComplete('1st floor ka sab kaam ho gaya'), true);
  assert.equal(X.isComplete('pura ho gaya'), true);
  assert.equal(X.isComplete('almost complete'), false);
  assert.equal(X.isComplete('ground floor 20 cum ho gaya'), false);
  assert.equal(X.isComplete('not complete yet'), false);
  assert.equal(X.isComplete('60% done'), false);
});

test('the engineer\'s work is asked floor by floor, one by one, after a short thanks', () => {
  const log = talk(db0(), ['85%', 'no', 'next week']);
  assert.equal(log[0], "Thanks Sanjay for updating. Let's start today's report one by one.\n\nAs per the latest record (2 Dec), Wall putty on the Tower A, Basement was 80% completed. What is the current status?");
  assert.match(log[6], /^Noted\. Now Tower A, Ground Floor\. .*Brickwork on the Tower A, Ground Floor was 10% completed/);
  // asked by the office: the same order
  const one = talk(db0(), [], { initiator: 'admin' });
  assert.match(one[0], /Let's do today's report one by one\.\n\n.*Wall putty on the Tower A, Basement/);
});

test('one message, floor by floor: the floor named decides which activity; "<floor> complete" finishes that floor', () => {
  const db = db0();
  const log = talk(db, ['basement complete; ground floor brickwork 30%, plastering 10%; 1st floor brickwork 25%', 'no', 'next week', 'no', 'next week', 'no', 'next week', 'no', 'no', 'yes']);
  assert.match(log[2], /^Noted from your update: Brickwork \(Ground Floor\) is now 30% complete\./, log.join('\n'));
  assert.ok(log.some((m) => /• Wall putty \(Basement\): 80% → 100%/.test(m)), 'the basement is recorded complete');
  assert.ok(log.some((m) => /• Brickwork \(1st Floor\): 10% → 25%/.test(m)), 'the summary names the floor');
  const by = Object.fromEntries(db.workItems.map((w) => [`${w.activity} · ${w.floor}`, [w.progress, w.status]]));
  assert.deepEqual(by['Wall putty · Basement'], [100, 'completed']);
  assert.deepEqual(by['Brickwork · Ground Floor'][0], 30);
  assert.deepEqual(by['Internal plastering · Ground Floor'][0], 10);
  assert.deepEqual(by['Brickwork · 1st Floor'][0], 25);
  // next day: the complete floor is not asked about any more
  const next = talk(db, []);
  assert.doesNotMatch(next[0], /Basement|Wall putty/);
  assert.match(next[0], /Brickwork on the Tower A, Ground Floor was 30% completed/);
});

test('one by one: "this floor complete" also completes the other work on that floor', () => {
  const db = db0();
  const log = talk(db, ['85%', 'no', 'next week', 'ground floor ka sab kaam pura ho gaya', 'no', 'no', 'no', 'no', 'yes'], { initiator: 'admin' });
  const by = Object.fromEntries(db.workItems.map((w) => [`${w.activity} · ${w.floor}`, w.status]));
  assert.equal(by['Brickwork · Ground Floor'], 'completed', log.join('\n'));
  assert.equal(by['Internal plastering · Ground Floor'], 'completed', log.join('\n'));
  assert.notEqual(by['Brickwork · 1st Floor'], 'completed');
  assert.ok(log.some((m) => /^Noted: all work on Ground Floor is complete \(Brickwork, Internal plastering\)\. Now Tower A, 1st Floor\./.test(m)), log.join('\n'));
});

test('"ground floor complete" said while on another floor: recorded for that floor, the question asked stays', () => {
  const db = db0();
  const log = talk(db, ['85%', 'no', 'next week', '30%', 'no', 'next week', '10%', 'no', 'next week', 'ground floor complete', '40%', 'no', 'next week', 'no', 'no', 'yes'], { initiator: 'admin' });
  const i = log.indexOf('>> ground floor complete');
  assert.match(log[i + 1], /^Noted: all work on Ground Floor is complete \(Brickwork, Internal plastering\)\. Now Tower A, 1st Floor\. .*Brickwork on the Tower A, 1st Floor was 10% completed/);
  const by = Object.fromEntries(db.workItems.map((w) => [`${w.activity} · ${w.floor}`, [w.progress, w.status]]));
  assert.deepEqual(by['Brickwork · Ground Floor'], [100, 'completed']);
  assert.deepEqual(by['Internal plastering · Ground Floor'], [100, 'completed']);
  assert.equal(by['Brickwork · 1st Floor'][0], 40, 'the 1st floor keeps its own answer');
});
