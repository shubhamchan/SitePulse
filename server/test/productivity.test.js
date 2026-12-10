/** Productivity follow-up after the labour report, and labour against the work done (in-memory database). */
require('./support/harness');
const test = require('node:test');
const assert = require('node:assert');
process.env.JWT_SECRET = 'x';
process.env.NODE_ENV = 'test';
process.env.APP_TIMEZONE = 'Asia/Kolkata';
process.env.REPORT_DIR = require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'prod-'));
const M = require('../src/models');
const prod = require('../src/services/productivity');

const at = (day, hhmm) => new Date(`${day}T${hhmm}:00+05:30`);
const DAY = '2026-12-09';
let n = 0;

async function site(name) {
  n += 1;
  const eng = await M.User.create({ name, email: `prod${n}@test.local`, role: 'engineer', passwordHash: 'x', approvedAt: new Date(), active: true });
  const p = await M.Project.create({ name: `Project ${n}` });
  const b = await M.Building.create({ project: p._id, name: `Hospital-${n}`, startDate: '2026-01-01' });
  const brick = await M.WorkItem.create({ project: p._id, building: b.name, floor: '1st Floor', activity: 'Brickwork', measure: 'quantity', quantity: 2000, unit: 'm²', completedQuantity: 500, status: 'in_progress', responsibleEngineer: eng._id });
  const plaster = await M.WorkItem.create({ project: p._id, building: b.name, floor: '2nd Floor', activity: 'Internal plastering', measure: 'quantity', quantity: 3000, unit: 'm²', completedQuantity: 100, status: 'in_progress', responsibleEngineer: eng._id });
  const labour = async (date, time, workers) => {
    await M.DailyRecord.findOneAndUpdate({ building: b._id, date, engineer: eng._id },
      { $set: { project: p._id, buildingName: b.name, engineerName: name, labour: workers, labourAt: at(date, time), labourByOffice: false } }, { upsert: true, new: true });
    return prod.onLabour({ engineer: eng._id, date, at: at(date, time) });
  };
  return { eng, p, b, brick, plaster, labour };
}

test('when the follow-up goes out: day shift in the evening, night shift the next morning', () => {
  const plan = (d, t) => { const r = prod.planAsk(at(d, t)); return { shift: r.shift, askAt: r.askAt.toISOString() }; };
  assert.deepEqual(plan(DAY, '09:10'), { shift: 'day', askAt: at(DAY, '18:00').toISOString() }, 'morning labour: asked at 6 pm');
  assert.deepEqual(plan(DAY, '17:30'), { shift: 'day', askAt: at(DAY, '18:30').toISOString() }, 'late afternoon: one hour later');
  assert.deepEqual(plan(DAY, '19:15'), { shift: 'day', askAt: at(DAY, '20:15').toISOString() });
  assert.deepEqual(plan(DAY, '20:00'), { shift: 'night', askAt: at('2026-12-10', '09:00').toISOString() }, 'from 8 pm: night shift, next morning');
  assert.deepEqual(plan(DAY, '23:40'), { shift: 'night', askAt: at('2026-12-10', '09:00').toISOString() });
  assert.deepEqual(plan(DAY, '02:00'), { shift: 'night', askAt: at(DAY, '09:00').toISOString() }, 'after midnight: the same morning');
  // the project's own times
  const own = prod.planAsk(at(DAY, '19:30'), { eveningAt: '17:00', nightFrom: '19:00', morningAt: '08:00' });
  assert.equal(own.shift, 'night');
  assert.equal(own.askAt.toISOString(), at('2026-12-10', '08:00').toISOString());
});

test('morning labour: asked at 6 pm with the number of workers; the work done is set against the workers', async () => {
  const s = await site('Vaibhav Singh');
  const f = await s.labour(DAY, '09:10', { mason: 10, helper: 15 });
  assert.equal(f.shift, 'day');
  assert.equal(f.status, 'waiting');
  assert.equal(new Date(f.askAt).toISOString(), at(DAY, '18:00').toISOString());

  assert.equal((await prod.tick(at(DAY, '17:59'))).length, 0, 'not before 6 pm');
  const done = await prod.tick(at(DAY, '18:00'));
  assert.equal(done.length, 1);
  assert.equal(done[0].status, 'asked');
  const conv = await M.Conversation.findOne({ engineer: s.eng._id, purpose: 'productivity' }).lean();
  assert.ok(conv, 'a conversation was started');
  assert.equal(conv.trigger, 'schedule');
  assert.match(conv.messages[0].text, /Today you had 25 workers on Hospital-\d+ \(labour given at 9:10 am\)/);
  assert.match(conv.messages[0].text, /productivity/);
  assert.equal(conv.activities.length, 2, 'both open activities are asked');
  assert.equal((await prod.tick(at(DAY, '18:01'))).length, 0, 'asked once');

  // the engineer answers: 100 m² of brickwork
  await M.ProgressUpdate.create({ project: s.p._id, activity: s.brick._id, engineer: s.eng._id, conversation: conv._id, date: DAY, reportedAt: at(DAY, '18:10'), activityName: 'Brickwork', measure: 'quantity', unit: 'm²', todayQuantity: 100 });
  let r = await prod.rows({ from: DAY, to: DAY, engineer: String(s.eng._id) });
  assert.equal(r.rows.length, 1);
  const row = r.rows[0];
  assert.equal(row.workers, 25);
  assert.deepEqual(row.trades, { mason: 10, helper: 15 });
  assert.equal(row.shift, 'day');
  assert.equal(row.work[0].activity, 'Brickwork');
  assert.equal(row.work[0].qty, 100);
  assert.equal(row.work[0].floor, '1st Floor');
  assert.deepEqual(row.output, [{ unit: 'm²', qty: 100, perWorker: 4 }]);
  assert.equal(row.followUp.status, 'asked', 'conversation still going on');

  await M.Conversation.updateOne({ _id: conv._id }, { $set: { status: 'completed' } });
  r = await prod.rows({ from: DAY, to: DAY, engineer: String(s.eng._id) });
  assert.equal(r.rows[0].followUp.status, 'answered');
  assert.deepEqual(r.engineers[0].output, [{ unit: 'm²', qty: 100, perManDay: 4 }]);
  assert.equal(r.engineers[0].manDays, 25);
  assert.deepEqual(r.engineers[0].followUps, { asked: 1, answered: 1 });
});

test('work already updated in the shift is not asked again; no open work = nothing sent', async () => {
  const s = await site('Ravi Kumar');
  await s.labour(DAY, '08:30', { mason: 6 });
  await M.ProgressUpdate.create({ project: s.p._id, activity: s.brick._id, engineer: s.eng._id, date: DAY, reportedAt: at(DAY, '17:00'), activityName: 'Brickwork', measure: 'quantity', unit: 'm²', todayQuantity: 30 });
  await M.ProgressUpdate.create({ project: s.p._id, activity: s.plaster._id, engineer: s.eng._id, date: DAY, reportedAt: at(DAY, '17:05'), activityName: 'Internal plastering', measure: 'quantity', unit: 'm²', todayQuantity: 60 });
  const [c] = await prod.tick(at(DAY, '18:00'));
  assert.equal(c.status, 'already_reported');
  assert.equal(await M.Conversation.countDocuments({ engineer: s.eng._id }), 0, 'nothing sent');
  const r = await prod.rows({ from: DAY, to: DAY, engineer: String(s.eng._id) });
  assert.deepEqual(r.rows[0].output, [{ unit: 'm²', qty: 90, perWorker: 15 }], 'the updates of the day count as the shift\'s work');
});

test('labour after 8 pm: asked the next morning about the night, and the night\'s work stays on the labour day', async () => {
  const s = await site('Night Engineer');
  const f = await s.labour(DAY, '21:00', { carpenter: 8, helper: 12 });
  assert.equal(f.shift, 'night');
  assert.equal(new Date(f.askAt).toISOString(), at('2026-12-10', '09:00').toISOString());
  assert.equal((await prod.tick(at(DAY, '23:00'))).filter((x) => String(x.engineer) === String(s.eng._id)).length, 0);
  const done = (await prod.tick(at('2026-12-10', '09:00'))).filter((x) => String(x.engineer) === String(s.eng._id));
  assert.equal(done[0].status, 'asked');
  const conv = await M.Conversation.findOne({ engineer: s.eng._id, purpose: 'productivity' }).lean();
  assert.match(conv.messages[0].text, /^Good \w+ Night ji\. Last night you had 20 workers on Hospital-\d+ \(labour given at 9:00 pm\)/);

  await M.ProgressUpdate.create({ project: s.p._id, activity: s.plaster._id, engineer: s.eng._id, conversation: conv._id, date: '2026-12-10', reportedAt: at('2026-12-10', '09:20'), activityName: 'Internal plastering', measure: 'quantity', unit: 'm²', todayQuantity: 50 });
  const r = await prod.rows({ from: DAY, to: '2026-12-10', engineer: String(s.eng._id) });
  assert.equal(r.rows.length, 1, 'one working period, not two days');
  assert.equal(r.rows[0].date, DAY);
  assert.equal(r.rows[0].shift, 'night');
  assert.deepEqual(r.rows[0].output, [{ unit: 'm²', qty: 50, perWorker: 2.5 }]);
  assert.equal(r.engineers[0].nights, 1);
});

test('an engineer busy in another conversation is asked again 30 minutes later', async () => {
  const s = await site('Busy Engineer');
  await s.labour(DAY, '10:00', { mason: 4 });
  const other = await M.Conversation.create({ project: s.p._id, engineer: s.eng._id, scope: 'engineer', status: 'active', activities: [s.brick._id] });
  const [c] = (await prod.tick(at(DAY, '18:00'))).filter((x) => String(x.engineer) === String(s.eng._id));
  assert.equal(c.status, 'waiting');
  assert.equal(c.tries, 1);
  assert.equal(new Date(c.askAt).toISOString(), at(DAY, '18:30').toISOString());
  await M.Conversation.updateOne({ _id: other._id }, { $set: { status: 'completed' } });
  const [again] = (await prod.tick(at(DAY, '18:30'))).filter((x) => String(x.engineer) === String(s.eng._id));
  assert.equal(again.status, 'asked');
});

test('labour given again the same day only updates the count; the shift and time stay', async () => {
  const s = await site('Twice Engineer');
  const first = await s.labour(DAY, '09:00', { mason: 5 });
  const second = await s.labour(DAY, '21:30', { mason: 9 });
  assert.equal(second.shift, 'day');
  assert.equal(new Date(second.askAt).toISOString(), new Date(first.askAt).toISOString());
  const c = await M.ProductivityCheck.findOne({ engineer: s.eng._id, date: DAY }).lean();
  assert.equal(c.labourTotal, 9);
  // switched off for a project: nothing is planned
  const t = await site('Off Engineer');
  await M.Project.updateOne({ _id: t.p._id }, { $set: { 'settings.productivityAsk.enabled': false } });
  assert.equal((await t.labour(DAY, '09:00', { mason: 3 })).status, 'off');
});

test('labour given before the follow-up existed is planned when the server starts, if it can still go out in time', async () => {
  const s = await site('Early Engineer');
  const t = await site('Night Before');
  const u = await site('Yesterday Day');
  const put = (x, date, time, workers) => M.DailyRecord.findOneAndUpdate({ building: x.b._id, date, engineer: x.eng._id },
    { $set: { project: x.p._id, buildingName: x.b.name, labour: workers, labourAt: at(date, time), labourByOffice: false } }, { upsert: true, new: true });
  const D = '2026-12-15';
  await put(s, D, '09:00', { mason: 7 }); // today's morning labour: ask at 6 pm
  await put(t, '2026-12-14', '21:30', { helper: 9 }); // last night: ask this morning (2 hours late is still fine)
  await put(u, '2026-12-14', '09:00', { mason: 3 }); // yesterday's day shift: too late now
  const planned = await prod.catchUp(at(D, '11:00'));
  const by = (x) => planned.find((c) => c.engineer === String(x.eng._id));
  assert.equal(by(s).status, 'waiting');
  assert.equal(new Date(by(s).askAt).toISOString(), at(D, '18:00').toISOString());
  assert.equal(by(t).shift, 'night');
  assert.equal(new Date(by(t).askAt).toISOString(), at(D, '09:00').toISOString());
  assert.equal(by(u), undefined, 'yesterday evening has passed');
  assert.equal((await prod.catchUp(at(D, '11:01'))).length, 0, 'planned once');
});

test("an engineer's set shift decides: a day engineer late is still the day; a night engineer's morning labour is the night before", () => {
  const iso = (r) => ({ shift: r.shift, date: r.date, askAt: r.askAt.toISOString() });
  assert.deepEqual(iso(prod.planAsk(at(DAY, '21:00'), {}, 'day')), { shift: 'day', date: DAY, askAt: at(DAY, '22:00').toISOString() });
  assert.deepEqual(iso(prod.planAsk(at(DAY, '19:30'), {}, 'night')), { shift: 'night', date: DAY, askAt: at('2026-12-10', '09:00').toISOString() }, 'night crew starting: asked tomorrow');
  assert.deepEqual(iso(prod.planAsk(at('2026-12-10', '07:00'), {}, 'night')), { shift: 'night', date: DAY, askAt: at('2026-12-10', '09:00').toISOString() }, 'given at the end of the night');
});

test('two engineers, same building and work, day and night: each is asked at the end of their shift, and the 24 hours add up', async () => {
  const s = await site('Day Dinesh');
  const night = await M.User.create({ name: 'Night Naveen', email: 'naveen.night@test.local', role: 'engineer', passwordHash: 'x', approvedAt: new Date(), active: true, shift: 'night', shiftPartners: [s.eng._id] });
  await M.User.updateOne({ _id: s.eng._id }, { $set: { shift: 'day', shiftPartners: [night._id] } });
  const D = '2026-12-16'; // Wednesday
  const N = '2026-12-17';
  await s.labour(D, '09:00', { mason: 12, helper: 8 }); // day crew: 20
  await M.DailyRecord.create({ project: s.p._id, building: s.b._id, buildingName: s.b.name, engineer: night._id, engineerName: night.name, date: D, labour: { mason: 6, helper: 4 }, labourAt: at(D, '20:30'), labourByOffice: false });
  const nf = await prod.onLabour({ engineer: night._id, date: D, at: at(D, '20:30') });
  assert.equal(nf.shift, 'night');
  assert.equal(new Date(nf.askAt).toISOString(), at(N, '09:00').toISOString());

  // 6 pm: the day engineer; the night engineer is not asked about the day
  const eve = (await prod.tick(at(D, '18:00'))).filter((c) => [String(s.eng._id), String(night._id)].includes(String(c.engineer)));
  assert.deepEqual(eve.map((c) => [c.engineerName, c.status]), [['Day Dinesh', 'asked']]);
  const dayConv = await M.Conversation.findOne({ engineer: s.eng._id, purpose: 'productivity' }).lean();
  await M.ProgressUpdate.create({ project: s.p._id, activity: s.brick._id, engineer: s.eng._id, conversation: dayConv._id, date: D, reportedAt: at(D, '18:10'), activityName: 'Brickwork', measure: 'quantity', unit: 'm²', todayQuantity: 50 });
  await M.Conversation.updateOne({ _id: dayConv._id }, { $set: { status: 'completed' } });

  // next morning: the night engineer, about the same (the day engineer's) activities — the day's update does not count for the night
  const morning = (await prod.tick(at(N, '09:00'))).filter((c) => String(c.engineer) === String(night._id));
  assert.equal(morning[0].status, 'asked');
  const nightConv = await M.Conversation.findOne({ engineer: night._id, purpose: 'productivity' }).lean();
  assert.equal(nightConv.activities.length, 2, "the day engineer's activities are asked to the night engineer");
  assert.match(nightConv.messages[0].text, /Last night you had 10 workers/);
  await M.ProgressUpdate.create({ project: s.p._id, activity: s.brick._id, engineer: night._id, conversation: nightConv._id, date: N, reportedAt: at(N, '09:15'), activityName: 'Brickwork', measure: 'quantity', unit: 'm²', todayQuantity: 30 });

  const r = await prod.rows({ from: D, to: D, project: String(s.p._id) });
  const dayRow = r.rows.find((x) => x.engineer === 'Day Dinesh');
  const nightRow = r.rows.find((x) => x.engineer === 'Night Naveen');
  assert.deepEqual([dayRow.shift, dayRow.workers, dayRow.output[0].qty], ['day', 20, 50]);
  assert.deepEqual([nightRow.shift, nightRow.workers, nightRow.output[0].qty, nightRow.date], ['night', 10, 30, D]);
  assert.equal(r.combined.length, 1, 'one building, one day');
  const c = r.combined[0];
  assert.equal(c.building, s.b.name);
  assert.equal(c.workers, 30);
  assert.deepEqual(c.day.engineers, ['Day Dinesh']);
  assert.deepEqual(c.night.engineers, ['Night Naveen']);
  assert.ok(c.bothShifts);
  assert.deepEqual(c.work[0], { activity: 'Brickwork', floor: '1st Floor', measure: 'quantity', unit: 'm²', day: 50, night: 30, total: 80, dayPct: 0, nightPct: 0, totalPct: 0 });
  assert.deepEqual(c.output[0], { unit: 'm²', day: 50, night: 30, total: 80, perWorker: 2.67, dayPerWorker: 2.5, nightPerWorker: 3 });
});

test('an engineer with a set shift is asked at the end of the shift even without a labour report', async () => {
  const s = await site('Shift Only');
  await M.User.updateOne({ _id: s.eng._id }, { $set: { shift: 'day' } });
  const D = '2026-12-18'; // Friday
  assert.equal((await prod.tick(at(D, '17:59'))).filter((c) => String(c.engineer) === String(s.eng._id)).length, 0);
  const [c] = (await prod.tick(at(D, '18:00'))).filter((x) => String(x.engineer) === String(s.eng._id));
  assert.equal(c.status, 'asked');
  assert.equal(c.labourTotal, null);
  const conv = await M.Conversation.findOne({ engineer: s.eng._id, purpose: 'productivity' }).lean();
  assert.match(conv.messages[0].text, /Your day shift is ending\. Let's note what your crew got done today/);
  // labour given afterwards joins the same shift
  await s.labour(D, '18:30', { mason: 5 });
  const check = await M.ProductivityCheck.findOne({ engineer: s.eng._id, date: D }).lean();
  assert.equal(check.labourTotal, 5);
  assert.equal(check.status, 'asked');
  assert.equal(await M.ProductivityCheck.countDocuments({ engineer: s.eng._id }), 1);
  // Sunday is not a working day
  assert.equal((await prod.tick(at('2026-12-20', '18:00'))).filter((x) => String(x.engineer) === String(s.eng._id)).length, 0);
});

test("in a shift report, an activity already updated today counts only this shift's work", async () => {
  const calls = require('../src/services/callService');
  const s = await site('Second Shift');
  // the other shift updated brickwork earlier today: 550 done, 50 of it today
  await M.WorkItem.updateOne({ _id: s.brick._id }, { $set: { completedQuantity: 550, lastDailyQuantity: 50, lastUpdateAt: new Date() } });
  const { conv } = await calls.startCall({ project: String(s.p._id), engineer: String(s.eng._id), channel: 'chat', scope: 'engineer', activities: [s.brick._id], trigger: 'schedule', startedBy: 'test', purpose: 'productivity', lead: 'Last night you had 10 workers on site.' });
  assert.match(conv.messages[0].text, /Earlier today/);
  await calls.answerCall(await M.Conversation.findById(conv._id), '580');
  const pu = await M.ProgressUpdate.findOne({ conversation: conv._id, activity: s.brick._id }).lean();
  assert.equal(pu.cumulativeQuantity, 580);
  assert.equal(pu.todayQuantity, 30, 'not 80: the other shift reported its 50 itself');
});
