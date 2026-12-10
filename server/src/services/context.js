const { Project, User, WorkItem, Milestone, OpenItem, Conversation, ProgressUpdate } = require('../models');
const log = require('../utils/log');
const { sanitizeProgressUpdate } = require('./validation');
const P = require('./planning');

const ids = (list) => (list || []).map((x) => String(x._id || x));

/**
 * Load everything the question engine needs, straight from the database.
 *  - location scope: activities, milestones and open items of one building/floor
 *  - engineer scope: the activities in `activities` (those this engineer is responsible for),
 *    their milestones, open items about them or raised by this engineer, and their last updates
 */
/**
 * What the engineer said in EARLIER conversations, per activity, so a later answer can be held against it:
 *  - finish:   the last completion date given (and how often it was pushed later before)
 *  - recovery: the last date given for recovering a backlog
 *  - tomorrow: the production promised for the next working day ("tomorrow 20 cum")
 * The current conversation is left out, so an answer is never compared with itself.
 */
async function promisesFor(workItems, conversation) {
  const cur = conversation ? String(conversation) : null;
  const earlier = (id) => !cur || !id || String(id) !== cur;
  const actIds = ids(workItems);
  if (!actIds.length) return {};
  const updates = await ProgressUpdate.find({ activity: { $in: actIds } }).sort({ reportedAt: -1 }).limit(actIds.length * 10 + 20).lean();
  const out = {};
  for (const w of workItems) {
    const id = String(w._id);
    const p = {};
    const dates = (w.history || []).filter((h) => h.forecastDate && h.source === 'engineer' && earlier(h.conversation))
      .sort((a, b) => new Date(a.at) - new Date(b.at));
    if (dates.length) {
      const last = dates[dates.length - 1];
      let moves = 0;
      for (let i = 1; i < dates.length; i++) if (P.dayKey(dates[i].forecastDate) > P.dayKey(dates[i - 1].forecastDate)) moves += 1;
      p.finish = { date: last.forecastDate, saidAt: last.at, first: dates[0].forecastDate, moves };
    }
    const mine = updates.filter((u) => String(u.activity) === id && earlier(u.conversation));
    const rec = mine.find((u) => u.expectedRecoveryDate);
    if (rec) p.recovery = { date: rec.expectedRecoveryDate, saidAt: rec.reportedAt };
    const tom = mine.find((u) => u.tomorrowTarget != null);
    if (tom) p.tomorrow = { value: tom.tomorrowTarget, saidAt: tom.reportedAt, saidDay: tom.date || P.dayKey(tom.reportedAt) };
    if (Object.keys(p).length) out[id] = p;
  }
  return out;
}

async function loadContext({ project, building, floor, engineer, activities, scope, initiator, conversation, purpose }) {
  const [proj, eng] = await Promise.all([Project.findById(project).lean(), User.findById(engineer).lean()]);
  if (!proj) throw Object.assign(new Error('Project not found'), { status: 404 });
  if (!eng) throw Object.assign(new Error('Engineer not found'), { status: 404 });
  const base = {
    project: proj, engineer: eng, now: new Date(), scope: scope || 'location', initiator: initiator || 'admin',
    workingDays: proj.settings?.workingDays?.length ? proj.settings.workingDays : P.DEFAULT_WORKING_DAYS,
    checksMode: proj.settings?.checks || undefined,
    // end-of-shift report: today's figure is this shift's own work (the other shift reports its own)
    shiftReport: purpose === 'productivity',
  };

  if (scope === 'engineer') {
    const workItems = await WorkItem.find({ _id: { $in: ids(activities) }, project }).lean();
    const actIds = ids(workItems);
    const [milestones, openItems, lastUpdatesList] = await Promise.all([
      Milestone.find({ _id: { $in: workItems.map((w) => w.milestone).filter(Boolean) } }).lean(),
      OpenItem.find({ project, status: 'open', $or: [{ workItem: { $in: actIds } }, { engineer }] }).lean(),
      ProgressUpdate.find({ activity: { $in: actIds } }).sort({ reportedAt: -1 }).limit(actIds.length * 3 + 5).lean(),
    ]);
    const lastUpdates = {};
    for (const u of lastUpdatesList) if (!lastUpdates[String(u.activity)]) lastUpdates[String(u.activity)] = u;
    // keep the order the round asked for
    const order = ids(activities);
    workItems.sort((a, b) => order.indexOf(String(a._id)) - order.indexOf(String(b._id)));
    const promises = await promisesFor(workItems, conversation);
    return { ...base, building: '', floor: '', workItems, milestones, openItems, lastUpdates, promises };
  }

  const where = { project, building, floor };
  const [workItems, milestones, openItems, lastConversation] = await Promise.all([
    WorkItem.find(where).lean(),
    Milestone.find(where).lean(),
    OpenItem.find({ ...where, status: 'open' }).lean(),
    Conversation.findOne({ ...where, status: 'completed' }).sort({ completedAt: -1 }).select('completedAt').lean(),
  ]);
  const promises = await promisesFor(workItems, conversation);
  return { ...base, building, floor, workItems, milestones, openItems, lastConversation, lastUpdates: {}, promises };
}

/** Apply the engine's DB operations. Every progress change also leaves a history entry. */
const STEP = {
  updateWorkItem: 'updating the activity progress',
  updateMilestone: 'updating the milestone',
  createOpenItem: 'creating the action item',
  updateOpenItem: 'updating the action item',
  upsertProgressUpdate: 'saving the progress update',
};

/**
 * Apply the engine's DB operations. Every progress change also leaves a history entry.
 * Each operation runs on its own: one failing write is logged and reported, the rest still run.
 * Progress updates are written first so that action items created in the same answer can link to them.
 */
async function applyOps(ops, conv) {
  const at = new Date();
  const createdItems = [];
  const failed = [];
  const ordered = [...ops.filter((o) => o.op === 'upsertProgressUpdate'), ...ops.filter((o) => o.op !== 'upsertProgressUpdate')];
  for (const op of ordered) {
    try {
      await applyOne(op, conv, at, createdItems);
    } catch (e) {
      log.error('op.failed', { conversation: String(conv._id), op: op.op, id: op.id || op.activity, error: e.message, stack: e.stack });
      failed.push({ op: op.op, step: STEP[op.op] || op.op, error: e.message });
    }
  }
  return { applied: ordered.length - failed.length, failed, createdItems };
}

async function applyOne(op, conv, at, createdItems) {
  {
    switch (op.op) {
      case 'updateWorkItem': {
        const update = { $set: op.set };
        if (op.history) update.$push = { history: { ...op.history, at, conversation: conv._id } };
        await WorkItem.findByIdAndUpdate(op.id, update, { runValidators: true });
        break;
      }
      case 'updateMilestone':
        await Milestone.findByIdAndUpdate(op.id, {
          $set: op.set,
          $push: { history: { ...op.history, at, conversation: conv._id } },
        }, { runValidators: true });
        break;
      case 'createOpenItem': {
        const item = await OpenItem.create({
          ...op.data,
          project: conv.project,
          building: conv.building || undefined,
          floor: conv.floor || undefined,
          engineer: conv.engineer,
          sourceConversation: conv._id,
          updates: [{ at, text: 'Created from site call', conversation: conv._id }],
        });
        createdItems.push(item);
        if (op.data.workItem) {
          await ProgressUpdate.updateOne({ conversation: conv._id, activity: op.data.workItem }, { $push: { actionItems: item._id } });
        }
        break;
      }
      case 'updateOpenItem': {
        const update = { $set: { ...op.set } };
        if (op.close) update.$set.closedInConversation = conv._id;
        if (op.inc) update.$inc = op.inc;
        if (op.push) update.$push = { updates: { at, text: op.push.text, conversation: conv._id } };
        await OpenItem.findByIdAndUpdate(op.id, update, { runValidators: true });
        break;
      }
      case 'upsertProgressUpdate': {
        // One record per activity per conversation: updated as the conversation goes on, never overwriting older days
        const data = sanitizeProgressUpdate(op.data);
        await ProgressUpdate.findOneAndUpdate(
          { conversation: conv._id, activity: op.activity },
          {
            $set: { ...data, date: data.date || P.dayKey(at), reportedAt: at }, // the reporting day (percent updates included)
            $setOnInsert: { project: conv.project, engineer: conv.engineer, conversation: conv._id, activity: op.activity, source: 'ai_conversation' },
          },
          { upsert: true, new: true, setDefaultsOnInsert: true, runValidators: true }
        );
        break;
      }
      default:
        log.warn('op.unknown', { op: op.op });
    }
  }
}

module.exports = { loadContext, applyOps, promisesFor };
