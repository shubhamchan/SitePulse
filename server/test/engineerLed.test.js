/** Engineer-led updates: the engineer reports in their own words, the AI answers like the project office. */
require('./support/harness');
const test = require('node:test');
const assert = require('node:assert');
process.env.JWT_SECRET = 'x';
process.env.NODE_ENV = 'test';
process.env.REPORT_DIR = require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'eng-'));
const mongoose = require('mongoose');
const M = require('../src/models');
const { seedSample } = require('./fixtures/sampleData');
const engine = require('../src/services/questionEngine');
const { loadContext } = require('../src/services/context');

async function ctxFor(initiator) {
  mongoose._reset();
  const r = await seedSample(M, { hash: async (p) => p });
  await M.OpenItem.updateMany({}, { $set: { status: 'closed' } });
  const acts = (await M.WorkItem.find({ responsibleEngineer: r.engineers[0]._id, project: r.projects[0]._id }).lean()).map((a) => a._id);
  return loadContext({ project: r.projects[0]._id, engineer: r.engineers[0]._id, activities: acts, scope: 'engineer', initiator });
}
function talk(c, answers) {
  let { state, message } = engine.start(c);
  const log = [message];
  let last;
  for (const a of answers) { last = engine.reply(state, c, a); state = last.state; log.push(a, last.message); if (last.done) break; }
  return { log, state, last };
}

test('opens with a short thanks, then the first question — no list of activities', async () => {
  const c = await ctxFor('engineer');
  const { log } = talk(c, []);
  assert.equal(log[0], "Thanks Amit for updating. Let's start today's report one by one.\n\nPile Installation (Tower A, Foundation): yesterday it was at 450 of 1,216 piles. How many piles were completed today?");
  assert.doesNotMatch(log[0], /•|I am calling|Pile Cap Excavation/);
});

test('one answer covering two activities: the figures are kept and only the missing details are asked', async () => {
  const c = await ctxFor('engineer');
  const { log, state } = talk(c, ['Pile installation 15 piles today, rig machine was under maintenance. Excavation 25 cum done', 'yes it is working now', 'by Saturday', '20 piles']);
  assert.match(log[2], /^Noted from your update: Pile Installation: 15 piles today against the target of 20 \(5 short\); reason noted: rig machine was under maintenance\. Is the piling rig operational now\?/);
  assert.match(log[8], /^Noted from your update: Pile Cap Excavation: 25 cum today against the target of 30 \(5 short\)\. Why were only 25 cum completed today\?/);
  const pile = Object.values(state.pu).find((u) => u.activityName === 'Pile Installation');
  assert.equal(pile.todayQuantity, 15);
  assert.equal(pile.delayReason, 'rig machine was under maintenance');
});

test('Hinglish answer with a worker count: count and reason are picked up', async () => {
  const c = await ctxFor('engineer');
  const { log, state } = talk(c, ['aaj 18 piles hue kyunki labour kam tha, 4 log chahiye']);
  assert.match(log[2], /Noted from your update: Pile Installation: 18 piles today against the target of 20 \(2 short\); reason noted: labour kam tha, 4 log chahiye\. When will the 4 additional workers be available\?/);
  assert.equal(Object.values(state.pu)[0].manpower.additionalRequired, 4);
});

test('"all work complete": every activity is recorded complete and none is asked again', async () => {
  const c = await ctxFor('engineer');
  const { log, state } = talk(c, ['sab kaam complete ho gaya']);
  assert.match(log[2], /^Noted: all your work is complete \(2 activities\)\. Apart from this, is there any other issue at site/);
  assert.deepEqual(Object.values(state.pu).map((u) => [u.activityName, u.cumulativeQuantity, u.totalQuantity]), [['Pile Installation', 1216, 1216], ['Pile Cap Excavation', 900, 900]]);
});

test('when the project office starts the conversation: a short greeting, then one by one', async () => {
  const c = await ctxFor('admin');
  const { log } = talk(c, []);
  assert.match(log[0], /This is Site for Building Construction Project\. Let's do today's report one by one\.\n\nYesterday, the completed progress for Pile Installation/);
});
