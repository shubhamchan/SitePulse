/**
 * Builds the report for one completed conversation from database data, stores the .pptx and
 * keeps one Report document per conversation (regenerating increments the version).
 */
const { Conversation, Record, WorkItem, Milestone, OpenItem, ProgressUpdate, Report } = require('../models');
const { buildReport } = require('./reportService');
const storage = require('./storage');
const P = require('./planning');
const realtime = require('../realtime');

const ids = (list) => (list || []).map((x) => String(x._id || x));
const safe = (s) => String(s || '').replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').slice(0, 40);

async function collectReportData(conversationId) {
  const conv = await Conversation.findById(conversationId).populate('project').populate('engineer').lean();
  if (!conv) throw Object.assign(new Error('Conversation not found'), { status: 404 });
  const progressUpdates = await ProgressUpdate.find({ conversation: conv._id }).lean();
  let activityIds = ids(conv.activities);
  if (!activityIds.length) activityIds = ids(progressUpdates.map((u) => u.activity));
  if (!activityIds.length && conv.building) activityIds = ids(await WorkItem.find({ project: conv.project._id, building: conv.building, floor: conv.floor }).select('_id').lean());
  const activities = await WorkItem.find({ _id: { $in: activityIds } }).lean();
  const [records, createdItems, openForActivities, closedItems, milestones, history] = await Promise.all([
    Record.find({ conversation: conv._id }).sort({ createdAt: 1 }).lean(),
    OpenItem.find({ sourceConversation: conv._id }).lean(),
    OpenItem.find({ status: 'open', $or: [{ workItem: { $in: activityIds } }, { engineer: conv.engineer?._id, project: conv.project._id }] }).lean(),
    OpenItem.find({ closedInConversation: conv._id }).lean(),
    Milestone.find({ _id: { $in: activities.map((a) => a.milestone).filter(Boolean) } }).lean(),
    ProgressUpdate.find({ activity: { $in: activityIds }, conversation: { $ne: conv._id } }).sort({ reportedAt: -1 }).limit(30).lean(),
  ]);
  const seen = new Set();
  const actionItems = [...createdItems, ...openForActivities].filter((o) => (seen.has(String(o._id)) ? false : seen.add(String(o._id))));
  const workingDays = conv.project.settings?.workingDays?.length ? conv.project.settings.workingDays : P.DEFAULT_WORKING_DAYS;
  return {
    project: conv.project, engineer: conv.engineer, conversation: conv, records, progressUpdates, activities,
    actionItems, closedItems, milestones, previousUpdates: history, workingDays,
    reportDate: P.dayKey(conv.completedAt || conv.updatedAt || new Date()),
  };
}

async function generateReport(conversationId, { force = false } = {}) {
  const existing = await Report.findOne({ conversation: conversationId });
  if (existing && existing.status === 'ready' && !force && (await storage.exists(existing.storageKey))) return existing;

  const data = await collectReportData(conversationId);
  const conv = data.conversation;
  const version = existing ? (existing.version || 1) + (force ? 1 : 0) : 1;
  const names = [...new Set(data.activities.map((a) => a.activity))]; // one name per activity, not one per floor
  const label = names.length === 1 ? names[0] : names.length ? `${names.length}-activities` : `${conv.building}-${conv.floor}`;
  const fileName = `Site_${safe(data.project.name)}_${safe(label)}_${data.reportDate}_${String(conv._id).slice(-6)}_v${version}.pptx`;

  let saved;
  let summary;
  try {
    const out = await buildReport(data);
    summary = out.summary;
    saved = await storage.save(fileName, out.data);
  } catch (e) {
    await Report.findOneAndUpdate({ conversation: conv._id }, { $set: { status: 'failed', error: e.message, project: data.project._id, engineer: data.engineer?._id } }, { upsert: true });
    throw e;
  }
  if (existing && existing.storageKey && existing.storageKey !== saved.key) await storage.remove(existing.storageKey);

  const report = await Report.findOneAndUpdate(
    { conversation: conv._id },
    {
      $set: {
        project: data.project._id, engineer: data.engineer?._id, activities: data.activities.map((a) => a._id), activityNames: names,
        fileName, storageKey: saved.key, sizeBytes: saved.size, version, status: 'ready', error: null,
        reportDate: data.reportDate, summary, generatedAt: new Date(),
      },
    },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  );
  await Conversation.updateOne({ _id: conv._id }, { $set: { report: { fileName, generatedAt: new Date(), reportId: report._id } } });
  realtime.toAdmins('report:ready', { reportId: report._id, conversationId: conv._id, fileName });
  return report;
}

module.exports = { generateReport, collectReportData };
