/** A failing database write or an unexpected engine error must never break the conversation. */
require('./support/harness');
const test = require('node:test');
const assert = require('node:assert');
process.env.JWT_SECRET = 'x';
process.env.NODE_ENV = 'test';
process.env.REPORT_DIR = require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'res-'));
const M = require('../src/models');
const { seedSample } = require('./fixtures/sampleData');
const calls = require('../src/services/callService');
const engine = require('../src/services/questionEngine');

const mongoose = require('mongoose');

async function setup() {
  mongoose._reset();
  const r = await seedSample(M, { hash: async (p) => p });
  const amit = r.engineers[0];
  const pile = await M.WorkItem.findOne({ activity: 'Pile Installation' }).lean();
  await M.Conversation.updateMany({}, { $set: { status: 'abandoned' } });
  await M.OpenItem.updateMany({}, { $set: { status: 'closed' } });
  const { conv } = await calls.startCall({ project: r.projects[0]._id, engineer: amit._id, channel: 'chat', scope: 'engineer', activities: [pile._id], startedBy: 't' });
  const say = async (t) => calls.answerCall(await M.Conversation.findById(conv._id), t, { by: String(amit._id) });
  return { conv, pile, say };
}

test('action item links to the progress update created in the same answer', async () => {
  const { conv, pile, say } = await setup();
  await say('15 piles today');
  await say('Cement not available');
  await say('100 bags');
  await say('tomorrow');
  await say('store incharge Ramesh');
  const pu = await M.ProgressUpdate.findOne({ conversation: conv._id, activity: pile._id }).lean();
  const item = await M.OpenItem.findOne({ sourceConversation: conv._id }).lean();
  assert.ok(item, 'action item created');
  assert.deepEqual(pu.actionItems.map(String), [String(item._id)]);
});

test('a failing write while describing a problem: conversation continues, failure is recorded', async () => {
  const { conv, say } = await setup();
  await say('15 piles today');
  const original = M.OpenItem.create;
  M.OpenItem.create = async () => { throw Object.assign(new Error('Simulated MongoDB failure'), { name: 'MongoServerError', code: 2 }); };
  try {
    await say('rig machine was under maintenance');
    await say('no');
    await say('tomorrow');
    const r = await say('plant team');
    assert.equal(typeof r.message, 'string');
    assert.doesNotMatch(r.message, /went wrong/i);
  } finally { M.OpenItem.create = original; }
  const c = await M.Conversation.findById(conv._id).lean();
  assert.equal(c.status, 'active');
  assert.equal(c.saveErrors.length, 1);
  assert.equal(c.saveErrors[0].step, 'creating the action item');
  assert.match(c.saveErrors[0].error, /Simulated MongoDB failure/);
});

test('an unexpected engine error: polite re-ask, answer kept, conversation continues', async () => {
  const { conv, say } = await setup();
  const original = engine.reply;
  engine.reply = () => { throw new TypeError("Cannot read properties of undefined (reading 'x')"); };
  let r;
  try { r = await say('15 piles today'); } finally { engine.reply = original; }
  assert.equal(r.recovered, true);
  assert.match(r.message, /^Sorry, I could not process that answer\. Please say it again in a different way\. (Yesterday|On \d+ \w+|Earlier today), the (completed|recorded) progress/);
  const after = await say('15 piles today');
  assert.match(after.message, /Why were only 15 piles completed today\?/);
  const c = await M.Conversation.findById(conv._id).lean();
  assert.equal(c.saveErrors[0].step, 'understanding the answer');
});

/* ---- MongoDB drops empty objects ({}) when saving (Mongoose "minimize"). A conversation state saved that way
 * (before models set minimize: false) must still accept the next answer. ---- */
const stripEmpty = (o) => { for (const k of Object.keys(o)) { const v = o[k]; if (v && typeof v === 'object' && !Array.isArray(v)) { stripEmpty(v); if (!Object.keys(v).length) delete o[k]; } } return o; };

test('% activity: "34%" works on a state saved without its empty parts (the "could not process" error)', async () => {
  const mongoose = require('mongoose');
  const M = require('../src/models');
  const engine = require('../src/services/questionEngine');
  const { loadContext } = require('../src/services/context');
  mongoose._reset();
  const proj = await M.Project.create({ name: 'Shubham', buildings: [{ name: 'Hospital  2-B-1', floors: ['Floor (1-9)'] }] });
  const eng = await M.User.create({ name: 'Chi', email: 'chi@x.com', role: 'engineer', projects: [proj._id] });
  const wi = await M.WorkItem.create({ project: proj._id, building: 'Hospital  2-B-1', floor: 'Floor (1-9)', activity: 'Column', measure: 'percent', progress: 30, status: 'in_progress', responsibleEngineer: eng._id, progressUpdatedAt: new Date('2026-12-01T10:00:00Z') });
  const c = await loadContext({ project: proj._id, engineer: eng._id, activities: [wi._id], scope: 'engineer', initiator: 'admin' });
  const { state, message } = engine.start(c);
  assert.match(message, /Column on the Hospital {2}2-B-1, Floor \(1-9\) was 30% completed/);
  const saved = stripEmpty(JSON.parse(JSON.stringify(state)));
  assert.equal(saved.ctx, undefined, 'the empty part is gone, as in MongoDB');
  const r = engine.reply(saved, c, 'current status is basically 34%');
  assert.match(r.message, /remaining 66% of Column/);
  assert.equal(r.ops.find((o) => o.op === 'updateWorkItem').set.progress, 34);
});

test('daily checklist: works on a state saved without its empty parts', () => {
  const E = require('../src/services/checklistEngine');
  const S = require('./fixtures/buildingSample');
  const T = '2026-12-02';
  const p = S.profiles(T)[0];
  const sim = S.simulate(p, T);
  const c = { engineer: { name: p.engineer.name }, initiator: 'engineer', today: T, building: { ...sim.master, _id: 'b0' }, prevRecords: sim.records, openObservations: [], openHindrances: [] };
  const { state } = E.start(c);
  const saved = stripEmpty(JSON.parse(JSON.stringify(state)));
  assert.equal(saved.prefill, undefined);
  const r = E.reply(saved, c, '4 piles today, 2 rigs working, pile concrete 38 cum');
  assert.match(r.message, /4 piles today, cumulative 182\. 2 rigs working\. Correct\?/);
  const r2 = E.reply(stripEmpty(JSON.parse(JSON.stringify(r.state))), c, 'yes');
  assert.match(r2.message, /Concrete today: 38 m³ pile\. Correct\?/);
});
