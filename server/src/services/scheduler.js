/**
 * Daily automatic AI rounds. For every active project with settings.autoRound.enabled,
 * starts the round once per working day at settings.autoRound.time (APP_TIMEZONE).
 * - If the server was asleep at that minute, the round still runs later the same day (catch-up).
 * - Changing the time re-arms the round for today, so a new time works the same day.
 * - Safe with several server instances: each day+time is claimed atomically before starting.
 * - The outcome (started / nothing to ask / why) is stored on the project and sent to admins.
 */
const { Project } = require('../models');
const { dbStatus } = require('../config/db');
const P = require('./planning');
const rounds = require('./roundService');
const realtime = require('../realtime');
const log = require('../utils/log');

const TZ = () => process.env.APP_TIMEZONE || 'Asia/Kolkata';
const hhmm = (d = new Date()) => new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: TZ() }).format(d);

function describe(r) {
  if (r.error) return `The round could not start: ${r.error}`;
  const parts = [];
  if (r.started.length) parts.push(`${r.started.length} conversation${r.started.length === 1 ? '' : 's'} started (${r.started.map((x) => x.engineer).join(', ')})`);
  if (r.skipped.length) parts.push(`${r.skipped.length} skipped (${r.skipped.map((x) => `${x.engineer}: ${x.reason}`).join('; ')})`);
  if (r.failed.length) parts.push(`${r.failed.length} failed (${r.failed.map((x) => `${x.engineer}: ${x.error}`).join('; ')})`);
  if (r.unassigned.length) parts.push(`no responsible engineer for ${r.unassigned.map((a) => a.activity).join(', ')}`);
  if (!parts.length) parts.push('nothing to ask: every activity is already updated today, not started yet, or completed');
  return parts.join('; ');
}

async function tick(now = new Date()) {
  if (!dbStatus().connected) return [];
  const day = P.dayKey(now);
  const time = hhmm(now);
  const projects = await Project.find({ status: 'active', 'settings.autoRound.enabled': true }).lean();
  const ran = [];
  for (const p of projects) {
    const s = p.settings || {};
    const at = s.autoRound?.time || '18:00';
    const key = `${day}@${at}`;
    if (s.lastAutoRoundKey === key) continue;
    if (!P.isWorkingDay(day, s.workingDays)) continue;
    if (time < at) continue;
    const claim = await Project.updateOne({ _id: p._id, 'settings.lastAutoRoundKey': { $ne: key } }, { $set: { 'settings.lastAutoRoundKey': key, 'settings.lastAutoRoundDate': day } });
    if (!claim.modifiedCount) continue;
    let r;
    try {
      r = await rounds.startRound({ project: p._id, channel: s.autoRound?.channel || 'chat', trigger: 'schedule', startedBy: 'Daily schedule' });
    } catch (e) {
      log.error('scheduler.round_failed', { project: String(p._id), error: e.message });
      r = { started: [], skipped: [], failed: [], unassigned: [], error: e.message };
    }
    const message = describe(r);
    const last = { at: new Date(), date: day, time: at, started: r.started.length, skipped: r.skipped.length, failed: r.failed.length, message };
    await Project.updateOne({ _id: p._id }, { $set: { 'settings.lastAutoRound': last } });
    realtime.toAdmins('round:auto', { project: { _id: p._id, name: p.name }, ...last, conversations: r.started.map((x) => x.conversationId) });
    log.info('scheduler.round', { project: String(p._id), time: at, message });
    ran.push({ project: p.name, ...r, message });
  }
  return ran;
}

/** When the next automatic round will run (for the admin screen). */
function nextRun(project, now = new Date()) {
  const s = project.settings || {};
  if (!s.autoRound?.enabled) return null;
  const at = s.autoRound.time || '18:00';
  let day = P.dayKey(now);
  const doneToday = s.lastAutoRoundKey === `${day}@${at}`;
  if (!P.isWorkingDay(day, s.workingDays) || doneToday) day = P.nextWorkingDay(day, s.workingDays);
  const today = day === P.dayKey(now);
  return { date: day, time: at, today, dueNow: today && hhmm(now) >= at, timezone: TZ() };
}

function startScheduler() {
  if (process.env.SCHEDULER_ENABLED === 'false') return null;
  const run = () => tick()
    .then(() => (dbStatus().connected ? require('./productivity').tick() : null)) // follow-ups after the labour report
    .catch((e) => log.error('scheduler.tick_failed', { error: e.message }));
  // labour given while the server was off: its productivity follow-up is planned once, at start
  setTimeout(() => { if (dbStatus().connected) require('./productivity').catchUp().catch((e) => log.error('productivity.catch_up_failed', { error: e.message })); }, 12000);
  setTimeout(run, 15000);
  return setInterval(run, 30000);
}

module.exports = { tick, nextRun, startScheduler, describe };
