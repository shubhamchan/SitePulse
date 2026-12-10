/**
 * AI update rounds: find the activities that need a progress update, group them by the
 * responsible site engineer, and start one AI conversation per engineer.
 */
const { Project, WorkItem, ProgressUpdate, Conversation, User, Building } = require('../models');
const daily = require('./dailyRecords');
const T = require('./team');
const P = require('./planning');
const calls = require('./callService');
const notifier = require('./notifier');
const log = require('../utils/log');

const httpError = (status, message) => Object.assign(new Error(message), { status });


async function planRound({ project, date = new Date() }) {
  const proj = await Project.findById(project).lean();
  if (!proj) throw httpError(404, 'Project not found');
  const key = P.dayKey(date);
  const wd = proj.settings?.workingDays?.length ? proj.settings.workingDays : P.DEFAULT_WORKING_DAYS;
  const [acts, updatedToday, active, engineers, buildings, activeChecklists] = await Promise.all([
    WorkItem.find({ project, status: { $nin: ['completed', 'on_hold'] } }).lean(),
    ProgressUpdate.find({ project, date: key }).select('activity').lean(),
    Conversation.find({ project, status: 'active', scope: 'engineer' }).select('engineer createdAt channel communicationStatus').lean(),
    User.find({ role: 'engineer', deletedAt: null }).select('name phone active language').lean(),
    Building.find({ project, active: { $ne: false } }).sort({ name: 1 }).lean(),
    Conversation.find({ status: 'active', scope: 'building' }).select('engineer buildingId createdAt channel').lean(),
  ]);
  // engineers who report for a building also answer the daily site report (after their activities)
  const reported = await daily.reportedOn(buildings.map((b) => b._id), key);
  const done = new Set(updatedToday.map((u) => String(u.activity)));
  const engById = Object.fromEntries(engineers.map((e) => [String(e._id), e]));
  const activeBy = Object.fromEntries(active.map((c) => [String(c.engineer), c]));
  const started = (a) => !a.plannedStart || P.dayKey(a.plannedStart) <= key || a.status === 'in_progress';

  // activities with a completion date given earlier are left out until their check-in day (not asked every day)
  const promises = await require('./context').promisesFor(acts);
  const resting = [];
  const groups = {};
  const unassigned = [];
  const upToDate = [];
  const notStarted = [];
  for (const a of acts) {
    const summary = { _id: a._id, activity: a.activity, measure: a.measure, unit: a.unit, quantity: a.quantity, completedQuantity: a.completedQuantity, progress: a.progress, dailyTarget: a.dailyTarget, ...P.scheduleStatus(a, key, wd) };
    if (!started(a)) { notStarted.push(summary); continue; }
    if (done.has(String(a._id))) { upToDate.push(summary); continue; }
    if (require('./questionEngine').restingUntilDate(a, { promises, now: date })) { resting.push({ ...summary, promisedDate: promises[String(a._id)]?.finish?.date || null }); continue; }
    const eid = a.responsibleEngineer && String(a.responsibleEngineer);
    // every engineer is asked about the activities going on (shuttering, reinforcement, concreting, brickwork …);
    // the daily site report then asks manpower, P&M, safety, procurement and issues for the building
    if (!eid || !engById[eid]) { unassigned.push(summary); continue; }
    (groups[eid] = groups[eid] || { engineer: engById[eid], activities: [] }).activities.push(summary);
  }
  const voice = require('./twilioVoice');
  return {
    date: key,
    workingDay: P.isWorkingDay(key, wd),
    groups: Object.values(groups).map((g) => ({
      ...g,
      activeConversation: activeBy[String(g.engineer._id)] || null,
      reachable: { chat: true, whatsapp: !notifier.unreachableReason(g.engineer), voice: !voice.unreachableReason(g.engineer) },
    })),
    unassigned, upToDate, notStarted, resting,
    // daily site reports: the building's engineer, plus engineers assigned to some floors with "gives the daily site report"
    buildings: buildings.flatMap((b) => {
      const reporters = [{ engineer: b.engineer, floors: [] }, ...T.reportersOf(proj, b.projectBuilding || b.name).filter((r) => String(r.engineer) !== String(b.engineer || ''))];
      const floorsAll = T.floorsOf(proj, b.projectBuilding || b.name);
      return reporters.filter((r, i) => i === 0 || r.engineer).map((r) => {
        const eng = r.engineer ? engById[String(r.engineer)] : null;
        return {
          _id: b._id, name: b.name, floors: r.floors, floorsLabel: r.floors.length ? T.floorsLabel(r.floors, floorsAll) : null,
          engineer: eng || null, reportedToday: eng ? reported.has(`${b._id}|${eng._id}`) : reported.has(String(b._id)),
          activeConversation: activeChecklists.find((c) => eng && String(c.engineer) === String(eng._id)) || null,
          reachable: eng ? { chat: true, whatsapp: !notifier.unreachableReason(eng), voice: !voice.unreachableReason(eng) } : null,
        };
      });
    }),
  };
}

async function startRound({ project, channel = 'chat', engineers, reports, startedBy, startedById, trigger = 'round', date }) {
  const plan = await planRound({ project, date });
  const only = Array.isArray(engineers) && (engineers.length || Array.isArray(reports)) ? engineers.map(String) : null;
  // daily site reports chosen one by one ("<buildingId>|<engineerId>"); without a list they follow the chosen engineers
  const onlyReports = Array.isArray(reports) ? reports.map(String) : null;
  const result = { date: plan.date, started: [], skipped: [], failed: [], unassigned: plan.unassigned };
  const chosenReport = (b) => b.engineer && !b.reportedToday && !b.activeConversation && b.engineer.active
    && (onlyReports ? onlyReports.includes(`${b._id}|${b.engineer._id}`) : !only || only.includes(String(b.engineer._id)));
  const chained = new Set();
  for (const g of plan.groups) {
    const eid = String(g.engineer._id);
    if (only && !only.includes(eid)) continue;
    if (!g.engineer.active) { result.skipped.push({ engineer: g.engineer.name, reason: 'Engineer is inactive' }); continue; }
    if (g.activeConversation) { result.skipped.push({ engineer: g.engineer.name, reason: 'A conversation is already in progress', conversationId: g.activeConversation._id }); continue; }
    // the same engineer also gives a daily site report: one conversation — their work first, then the report
    const report = (plan.buildings || []).find((b) => String(b.engineer?._id) === eid && chosenReport(b));
    try {
      const { conv, delivery } = await calls.startCall({
        project, engineer: eid, channel, scope: 'engineer', activities: g.activities.map((a) => a._id), startedBy, startedById, trigger,
        ...(report ? { next: { scope: 'building', buildingId: String(report._id), startedBy } } : {}),
      });
      if (report) chained.add(`${report._id}|${eid}`);
      result.started.push({ engineer: g.engineer.name, conversationId: conv._id, activities: [...g.activities.map((a) => a.activity), ...(report ? [`then daily report: ${report.name}${report.floorsLabel ? ` (${report.floorsLabel})` : ''}`] : [])], delivery });
    } catch (e) {
      result.failed.push({ engineer: g.engineer.name, error: e.message });
    }
  }
  // daily checklists for buildings not reported yet today
  for (const b of plan.buildings || []) {
    if (!b.engineer) { result.skipped.push({ engineer: '—', building: b.name, reason: 'No engineer assigned to this building' }); continue; }
    const eid = String(b.engineer._id);
    if (onlyReports ? !onlyReports.includes(`${b._id}|${eid}`) : only && !only.includes(eid)) continue;
    if (chained.has(`${b._id}|${eid}`)) continue; // asked after the engineer's work conversation
    if (b.reportedToday) { result.skipped.push({ engineer: b.engineer.name, building: b.name, reason: "Today's report is already saved" }); continue; }
    if (!b.engineer.active) { result.skipped.push({ engineer: b.engineer.name, building: b.name, reason: 'Engineer is inactive' }); continue; }
    if (b.activeConversation) { result.skipped.push({ engineer: b.engineer.name, building: b.name, reason: 'A conversation is already in progress', conversationId: b.activeConversation._id }); continue; }
    try {
      const { conv, delivery } = await calls.startCall({ scope: 'building', project, buildingId: b._id, engineer: eid, channel, startedBy, startedById, trigger });
      const label = `${b.name}${b.floorsLabel ? ` (${b.floorsLabel})` : ''}`;
      result.started.push({ engineer: b.engineer.name, building: b.name, conversationId: conv._id, activities: conv.scope === 'engineer' ? ['Progress of their work first', `then daily report: ${label}`] : [`Daily report: ${label}`], delivery });
    } catch (e) {
      result.failed.push({ engineer: b.engineer.name, building: b.name, error: e.message });
    }
  }
  log.info('round.started', { project: String(project), channel, trigger, started: result.started.length, skipped: result.skipped.length, failed: result.failed.length });
  return result;
}

module.exports = { planRound, startRound };
