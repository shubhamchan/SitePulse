/** Daily automatic AI rounds (in-memory database). */
require('./support/harness');
const test = require('node:test');
const assert = require('node:assert');
process.env.JWT_SECRET = 'x';
process.env.NODE_ENV = 'test';
process.env.APP_TIMEZONE = 'Asia/Kolkata';
process.env.REPORT_DIR = require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'sched-'));
const M = require('../src/models');
const sched = require('../src/services/scheduler');

const at = (day, hhmm) => new Date(`${day}T${hhmm}:00+05:30`);

test('automatic round: runs at the set time, once, re-arms when the time changes, reports what happened', async () => {
  const eng = await M.User.create({ name: 'Amit Kumar', email: 'amit.sched@test.local', role: 'engineer', passwordHash: 'x', approvedAt: new Date() });
  const p = await M.Project.create({ name: 'Shubham', settings: { autoRound: { enabled: true, time: '18:00', channel: 'chat' } } });
  const a = await M.WorkItem.create({ project: p._id, activity: 'pile', measure: 'quantity', quantity: 500, unit: 'piles', completedQuantity: 100, dailyTarget: 20, status: 'in_progress' });
  const day = '2026-11-27'; // Friday

  assert.equal((await sched.tick(at(day, '17:59'))).length, 0, 'not before the time');
  let r = await sched.tick(at(day, '18:00'));
  assert.equal(r[0].started.length, 0);
  assert.match(r[0].message, /no responsible engineer for pile/);
  let proj = await M.Project.findById(p._id).lean();
  assert.match(proj.settings.lastAutoRound.message, /no responsible engineer/);
  assert.equal((await sched.tick(at(day, '18:01'))).length, 0, 'same day and time: not repeated');

  // admin assigns the engineer and sets a new time: it runs again today
  await M.WorkItem.updateOne({ _id: a._id }, { $set: { responsibleEngineer: eng._id } });
  await M.Project.updateOne({ _id: p._id }, { $set: { 'settings.autoRound.time': '21:30' } });
  proj = await M.Project.findById(p._id).lean();
  assert.deepEqual(sched.nextRun(proj, at(day, '21:00')), { date: day, time: '21:30', today: true, dueNow: false, timezone: 'Asia/Kolkata' });
  r = await sched.tick(at(day, '21:45')); // server was busy/asleep at 21:30: catches up
  assert.equal(r[0].started.length, 1);
  assert.match(r[0].message, /1 conversation started \(Amit Kumar\)/);
  assert.equal(await M.Conversation.countDocuments({ project: p._id, trigger: 'schedule' }), 1);
  proj = await M.Project.findById(p._id).lean();
  assert.equal(sched.nextRun(proj, at(day, '22:00')).date, '2026-11-28', 'next run is the next working day');

  // Sunday is not a working day by default
  assert.equal((await sched.tick(at('2026-11-29', '21:45'))).length, 0);
  assert.equal(sched.nextRun(proj, at('2026-11-29', '10:00')).date, '2026-11-30');
});
