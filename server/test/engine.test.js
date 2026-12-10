/**
 * Simulates two consecutive site calls without a database:
 * day 1 answers are stored, and day 2 questions must come from that stored data.
 * Run: node --test test/
 */
const test = require('node:test');
const assert = require('node:assert');
const engine = require('../src/services/questionEngine');
const X = require('../src/services/extractor');

let SEQ = 0;
function applyOps(db, ops, now) {
  let n = 0;
  for (const op of ops) {
    if (op.op === 'updateWorkItem') Object.assign(db.workItems.find((w) => w._id === op.id), op.set);
    if (op.op === 'updateMilestone') Object.assign(db.milestones.find((m) => m._id === op.id), op.set);
    if (op.op === 'createOpenItem') db.openItems.push({ _id: `oi${++SEQ}`, status: 'open', createdAt: now, ...op.data });
    if (op.op === 'updateOpenItem') {
      const o = db.openItems.find((x) => x._id === op.id);
      Object.assign(o, op.set);
      if (op.inc) o.postponeCount = (o.postponeCount || 0) + 1;
    }
  }
}

function runCall(db, now, answers, log = false) {
  const ctx = () => ({ ...db, openItems: db.openItems.filter((o) => o.status === 'open'), now });
  let { state, message } = engine.start(ctx());
  const transcript = [['AI', message]];
  const records = [];
  let done = false;
  for (const a of answers) {
    transcript.push(['ENG', a]);
    const out = engine.reply(state, ctx(), a);
    records.push(...out.records);
    applyOps(db, out.ops, now);
    state = out.state;
    transcript.push(['AI', out.message]);
    if (out.done) { done = true; break; }
  }
  if (log) transcript.forEach(([who, t]) => console.log(`${who.padEnd(3)}: ${t}`));
  return { transcript, records, done, state };
}

const baseDb = () => ({
  project: { _id: 'p1', name: 'Medical College' },
  engineer: { _id: 'e1', name: 'Rahul' },
  building: 'Hospital Building',
  floor: 'First Floor',
  milestones: [{ _id: 'm1', name: 'Slab casting', plannedDate: new Date(2026, 10, 20), status: 'planned' }],
  workItems: [
    { _id: 'w1', activity: 'Shuttering', progress: 70, status: 'in_progress', progressUpdatedAt: new Date(2026, 10, 17), milestone: 'm1' },
    { _id: 'w2', activity: 'Reinforcement', progress: 50, status: 'in_progress', progressUpdatedAt: new Date(2026, 10, 17), milestone: 'm1' },
  ],
  openItems: [],
});

test('extractor basics', () => {
  const now = new Date(2026, 10, 18, 10);
  assert.equal(X.extractPercent('Shuttering is approximately 85% completed'), 85);
  assert.equal(X.extractPercent('ho gaya pura'), 100);
  assert.equal(X.extractPercent('almost complete'), null);
  assert.equal(X.extractPercent('around 60', { bareNumber: true }), 60);
  assert.equal(X.extractDate('Within two days', now).date.getDate(), 20);
  assert.equal(X.extractDate('20 Nov', now).date.getMonth(), 10);
  assert.equal(X.extractDate('kal tak aa jayega', now).date.getDate(), 19);
  assert.equal(X.extractDays('casting may be delayed by two days'), 2);
  assert.deepEqual(X.findMaterials('Plywood and props'), ['plywood', 'props']);
  assert.equal(X.classifyReason('Material is not available')[0], 'material');
  assert.equal(X.classifyReason('labour kam hai')[0], 'manpower');
  assert.equal(X.yesNo('ji nahi'), false);
  assert.equal(X.yesNo('haan aa gaya'), true);
  assert.equal(X.isNothing('No'), true);
  assert.equal(X.isNothing('No, but cement is short'), false);
  assert.equal(X.extractResponsible('Ramesh will arrange'), 'Ramesh');
  assert.equal(X.extractResponsible('main khud', 'Rahul'), 'Rahul');
});

test('day 1 call stores data, day 2 call asks from stored data', () => {
  const db = baseDb();
  const day1 = new Date(2026, 10, 18, 9, 30);
  const r1 = runCall(db, day1, [
    'Shuttering is approximately 85% completed.',
    'Material is not available.',
    'Plywood and props.',
    '200 sheets plywood and 150 props',
    'Within two days.',
    'Ramesh (store incharge) will arrange',
    'Yes, casting may be delayed by two days.',
    'Trying to get props on rent from the nearby site',
    '60%',
    'No issue, going as per plan',
    '21 Nov',
    'No',
    'Need 5 more carpenters',
    'kal',
    'Contractor Sharma ji',
    'nahi',
    'no',
    'One worker was without helmet, warned him',
    'today',
    'Safety officer',
    'Complete shuttering and start slab reinforcement checking',
    'yes',
  ], !!process.env.SHOW);

  assert.ok(r1.done, 'day 1 should complete');
  assert.match(r1.transcript[0][1], /Shuttering on the First Floor of Hospital Building was 70% completed/);
  assert.equal(db.workItems[0].progress, 85);
  assert.equal(db.workItems[1].progress, 60);
  assert.equal(db.milestones[0].status, 'at_risk');
  assert.equal(new Date(db.milestones[0].revisedDate).getDate(), 22);
  const open = db.openItems.filter((o) => o.status === 'open');
  assert.equal(open.length, 3, 'material, manpower and safety open items');
  assert.match(open[0].description, /Plywood and props required \(200 sheets plywood and 150 props\) for Shuttering/);
  assert.equal(open[0].responsible, 'Ramesh (store incharge)');
  assert.ok(r1.records.length >= 20, 'every answer stored');

  // ---- Day 2: questions must come from what day 1 stored ----
  const day2 = new Date(2026, 10, 19, 9, 30);
  const r2 = runCall(db, day2, [
    'yes resolved, helmets issued',
    'ji nahi, only 2 carpenters came',
    '95%',
  ], !!process.env.SHOW);
  const ai = r2.transcript.filter(([w]) => w === 'AI').map(([, t]) => t).join('\n');
  // the plywood is due on a later day: not asked about today
  assert.doesNotMatch(ai, /Plywood and props required/);
  assert.match(ai, /Manpower shortage/);
  // not resolved by its date: escalated to the office, no new date asked
  assert.match(ai, /Sorry that "Manpower shortage: Need 5 more carpenters" is still not resolved\. I have informed the project office/);
  assert.doesNotMatch(ai, /new expected date/);
  assert.match(ai, /was 85% completed/);
  assert.equal(db.openItems[0].status, 'open', 'plywood: still open, asked on its date');
  assert.equal(db.openItems[2].status, 'closed');
  assert.equal(db.openItems[1].awaitingOffice, true);
  assert.equal(db.openItems[1].escalate, true);
  assert.equal(db.openItems[1].postponeCount || 0, 0);
});

test('conflict with backend record is flagged', () => {
  const db = baseDb();
  const r = runCall(db, new Date(2026, 10, 18, 9), ['60%', 'Sorry, 80% is correct', 'no']);
  assert.match(r.transcript[2][1], /last record shows Shuttering at 70%, but you mentioned 60%/);
  assert.equal(db.workItems[0].progress, 80);
});

test('milestone date conflict asks for confirmation', () => {
  const db = baseDb();
  db.workItems = [];
  const r = runCall(db, new Date(2026, 10, 15, 9), ['Casting will be done on 18 Nov', '18 Nov confirmed, client asked to advance']);
  assert.match(r.transcript[2][1], /planned for 20 Nov. You mentioned 18 Nov/);
  assert.equal(new Date(db.milestones[0].revisedDate).getDate(), 18);
});

test('no repeated questions: the same cement shortage for a second activity is not asked again; "koi change nahi" confirms', () => {
  const db = baseDb();
  db.milestones = [];
  db.workItems.forEach((w) => { delete w.milestone; });
  const r = runCall(db, new Date(2026, 10, 18, 9, 30), [
    '75%', 'cement nahi aaya', '50 bags', 'kal', 'store incharge Ramesh', 'next week',
    '55', 'cement nahi aaya', 'next week',
    'no', 'no', 'no', 'no', 'no', 'slab reinforcement', 'sab sahi hai koi change nahi',
  ]);
  const ai = r.transcript.filter(([who]) => who === 'AI').map(([, t]) => t);
  assert.equal(ai.filter((t) => /What quantity of cement is required/.test(t)).length, 1, 'quantity asked once');
  assert.equal(ai.filter((t) => /When do you expect the cement/.test(t)).length, 1, 'arrival asked once');
  assert.equal(ai.filter((t) => /Who is responsible for arranging the cement/.test(t)).length, 1, 'responsible asked once');
  assert.ok(ai.some((t) => /same cement shortage as reported for Shuttering, expected by 19 Nov \(store incharge Ramesh\)/.test(t)));
  assert.ok(r.done);
  assert.ok(r.records.some((x) => x.field === 'engineer_confirmation' && x.value === 'confirmed'), '"sab sahi hai koi change nahi" = confirmed, not a correction');
  assert.ok(!r.records.some((x) => x.field === 'correction'));
});

test('follow-ups: items raised today are not asked again the same day; at most 3 per call', () => {
  const db = baseDb();
  const day = new Date(2026, 10, 19, 9, 30);
  for (let i = 0; i < 5; i += 1) db.openItems.push({ _id: `old${i}`, status: 'open', category: 'material', description: `Old item ${i}`, createdAt: new Date(2026, 10, 15), dueDate: new Date(2026, 10, 16 + i) });
  db.openItems.push({ _id: 'today1', status: 'open', category: 'material', description: 'Raised this morning', createdAt: new Date(2026, 10, 19, 8, 0) });
  const r = runCall(db, day, []);
  const first = r.transcript[0][1];
  assert.match(first, /Old item 0/);
  const s = r.state;
  const asked = s.agenda.filter((x) => x.type === 'openItem').map((x) => x.ref);
  assert.deepEqual(asked, ['old0', 'old1', 'old2']);
});

test('a completion date that has already passed is not taken: next year? and the reason when it is far off', () => {
  const now = new Date(2026, 11, 7, 10);
  const mk = () => {
    const db = baseDb();
    db.milestones = [];
    db.workItems = [{ _id: 'w1', activity: 'Plaster', progress: 40, status: 'in_progress', progressUpdatedAt: new Date(2026, 11, 6) }];
    return db;
  };
  const ai = (r) => r.transcript.filter(([w]) => w === 'AI').map(([, t]) => t);

  // more than a week back: "do you mean next year?" — then the reason is asked
  let r = runCall(mk(), now, ['45%', 'no', '20 sep', 'yes', 'plaster material from the vendor is late']);
  let msgs = ai(r);
  assert.match(msgs[3], /20 Sept? has already passed — today is 7 Dec\. Do you mean 20 Sept? 2027 \(next year\)\?/);
  assert.match(msgs[4], /What is the reason it will take until then\?/);
  assert.doesNotMatch(msgs[5], /already passed|reason/);
  const f = r.records.find((x) => x.field === 'forecast_date');
  assert.equal(new Date(f.value).getFullYear(), 2027);
  assert.equal(r.records.find((x) => x.field === 'date_reason').value, 'plaster material from the vendor is late');

  // the reason in the same reply: not asked again
  r = runCall(mk(), now, ['45%', 'no', '20 sep', 'haan 20 sep 2027 kyunki client ne floor hand over nahi kiya']);
  msgs = ai(r);
  assert.doesNotMatch(msgs[4], /reason|already passed/);
  assert.ok(r.records.some((x) => x.field === 'date_reason'));

  // within a week back: only the new date, no reason
  r = runCall(mk(), now, ['45%', 'no', '3 dec', '15 dec']);
  msgs = ai(r);
  assert.match(msgs[3], /3 Dec has already passed — today is 7 Dec\. What is the new expected date\?/);
  assert.doesNotMatch(msgs[4], /reason|already passed/);
  assert.ok(!r.records.some((x) => x.field === 'date_reason'));
  assert.equal(new Date(r.records.find((x) => x.field === 'forecast_date').value).getDate(), 15);
});

test('"no its 678" right after a total corrects that total — it is not the answer to the next question', () => {
  const now = new Date(2026, 11, 7, 11, 27);
  const mk = (sameDay = true) => {
    const db = baseDb();
    db.milestones = [];
    db.workItems = [{ _id: 'w1', activity: 'Pile installation', measure: 'quantity', unit: 'piles', quantity: 1308, completedQuantity: 674, dailyTarget: 5, lastDailyQuantity: 14,
      lastUpdateAt: sameDay ? new Date(2026, 11, 7, 11, 0) : new Date(2026, 11, 5, 17), progressUpdatedAt: new Date(2026, 11, 7, 11, 0), status: 'in_progress' }];
    return db;
  };
  const ai = (r) => r.transcript.filter(([w]) => w === 'AI').map(([, t]) => t);

  // the pasted chat: "0" for the latest total means nothing more since the last update; today's figure is said
  let db = mk();
  let r = runCall(db, now, ['0']);
  assert.match(ai(r)[1], /^Good, 14 piles today \(total 674\) — that is 9 piles above the planned target of 5\./);

  // a total, then "no its 678": the total is corrected, nothing is taken as tomorrow's production
  db = mk(false);
  r = runCall(db, now, ['680', 'no its 678']);
  let msgs = ai(r);
  assert.match(msgs[2], /^Corrected — 678 piles in total \(earlier noted 680\)\./);
  assert.equal(db.workItems[0].completedQuantity, 678);
  assert.ok(!r.records.some((x) => x.field === 'tomorrow_target' && x.value === 678));
  assert.ok(r.records.some((x) => x.field === 'quantity_correction' && x.value === 678 && x.previousValue === 680));

  // a real answer that starts with "no" is an answer, not a correction
  db = mk(false);
  r = runCall(db, now, ['676', 'no labour, only 2 came']);
  assert.ok(!r.records.some((x) => x.field === 'quantity_correction'));
  assert.equal(db.workItems[0].completedQuantity, 676);
});

test('the pasted chat: "sorry i want to say 678" corrects the total; tomorrow must be achievable', () => {
  const now = new Date(2026, 11, 7, 11, 44);
  const mk = () => {
    const db = baseDb();
    db.milestones = [];
    db.workItems = [{ _id: 'w1', activity: 'Pile installation', measure: 'quantity', unit: 'piles', quantity: 1308, completedQuantity: 674, dailyTarget: 5, lastDailyQuantity: 14,
      lastUpdateAt: new Date(2026, 11, 7, 11, 0), progressUpdatedAt: new Date(2026, 11, 7, 11, 0), status: 'in_progress' }];
    return db;
  };
  const ai = (r) => r.transcript.filter(([w]) => w === 'AI').map(([, t]) => t);

  let db = mk();
  let r = runCall(db, now, ['0', 'sorry i want to say 678', 'yes', '6']);
  let msgs = ai(r);
  assert.match(msgs[2], /^Corrected — 678 piles in total \(earlier noted 674\)\./);
  assert.match(msgs[3], /^Good, 18 piles today \(total 678\)/);
  assert.equal(db.workItems[0].completedQuantity, 678, 'the confirmed total is not added again');
  assert.ok(!r.records.some((x) => x.field === 'tomorrow_target' && x.value === 678), '678 is not tomorrow\'s production');
  assert.equal(db.workItems[0].tomorrowTarget, 6);

  // tomorrow more than what is left: not possible, asked again
  db = mk();
  r = runCall(db, now, ['674', '678', '6']);
  msgs = ai(r);
  assert.match(msgs[2], /Only 634 piles of pile installation are left in the total scope, so 678 piles tomorrow is not possible/);
  assert.equal(db.workItems[0].tomorrowTarget, 6);

  // more than double the plan: "how will you achieve it?" — the answer is noted with the figure
  db = mk();
  r = runCall(db, now, ['674', '15', 'two more rigs are coming from the other site']);
  msgs = ai(r);
  assert.match(msgs[2], /The planned target for tomorrow is 5 piles, and 15 piles is more than double that\. How will you achieve it/);
  assert.equal(db.workItems[0].tomorrowTarget, 15);
  assert.ok(r.records.some((x) => x.field === 'tomorrow_plan_basis' && /two more rigs/.test(x.value)));

  // the explanation in the same reply: noted, not asked
  db = mk();
  r = runCall(db, now, ['674', 'two more rigs are coming from the other site so we will do 15']);
  msgs = ai(r);
  assert.doesNotMatch(msgs[2], /How will you achieve/);
  assert.equal(db.workItems[0].tomorrowTarget, 15);
});
