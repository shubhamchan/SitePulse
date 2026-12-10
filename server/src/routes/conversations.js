const router = require('express').Router();
const { Conversation, Record, ProgressUpdate, Report, WorkItem } = require('../models');
const calls = require('../services/callService');
const rounds = require('../services/roundService');
const { isAdmin } = require('../middleware/auth');
const wrap = require('../utils/wrap');
const checklist = require('../services/checklistEngine');

const canAccess = (req, conv) => isAdmin(req) || String(conv.engineer._id || conv.engineer) === String(req.user._id);
const { progressOf, notify } = calls;

// List site calls (engineers only see their own)
router.get('/', wrap(async (req, res) => {
  const q = {};
  ['project', 'engineer', 'status', 'building', 'floor', 'channel', 'communicationStatus', 'scope'].forEach((k) => req.query[k] && (q[k] = req.query[k]));
  if (!isAdmin(req)) q.engineer = req.user._id;
  if (req.query.from || req.query.to) q.createdAt = { ...(req.query.from ? { $gte: new Date(req.query.from) } : {}), ...(req.query.to ? { $lte: new Date(`${req.query.to}T23:59:59Z`) } : {}) };
  const list = await Conversation.find(q).sort({ createdAt: -1 }).limit(Math.min(+req.query.limit || 100, 500))
    .select(isAdmin(req) ? '-state -messages' : '-state -messages -report -saveErrors').populate('project', 'name').populate('engineer', 'name').populate('activities', 'activity unit building floor').lean();
  const counts = await Record.aggregate([
    { $match: { conversation: { $in: list.map((c) => c._id) } } },
    { $group: { _id: '$conversation', total: { $sum: 1 }, verify: { $sum: { $cond: [{ $eq: ['$confirmation', 'verify'] }, 1, 0] } } } },
  ]);
  const byId = Object.fromEntries(counts.map((c) => [String(c._id), c]));
  res.json(list.map((c) => ({ ...c, recordCount: byId[c._id]?.total || 0, verifyCount: byId[c._id]?.verify || 0 })));
}));

// One call with messages, stored records and progress
router.get('/:id', wrap(async (req, res) => {
  const conv = await Conversation.findById(req.params.id)
    .populate('project', 'name').populate('engineer', 'name language phone').populate('activities', 'activity building floor').lean();
  if (!conv) return res.status(404).json({ error: 'Not found' });
  if (!canAccess(req, conv)) return res.status(403).json({ error: 'Not allowed' });
  const admin = isAdmin(req);
  const [records, progressUpdates, report] = await Promise.all([
    Record.find({ conversation: conv._id }).sort({ createdAt: 1 }).lean(),
    ProgressUpdate.find({ conversation: conv._id }).lean(),
    admin ? Report.findOne({ conversation: conv._id }).select('fileName version generatedAt status sizeBytes').lean() : null,
  ]);
  const { state, report: reportRef, saveErrors, ...rest } = conv;
  // Reports and internal save problems are for the project office (admin) only
  const checklistInfo = conv.scope === 'building' && state?.sections ? {
    sections: state.sections.map((k) => checklist.TITLE[k]), done: (state.done || []).map((k) => checklist.TITLE[k]), notReported: state.notReported || [],
    current: state.cur ? checklist.TITLE[state.cur.key] : null, reportDate: conv.reportDate,
  } : null;
  const ai = require('../services/llm').info();
  const aiInfo = { thinking: !!(ai.enabled && ai.review), provider: ai.label || null };
  // what the conversation remembers: topics the engineer raised, questions waiting to be asked again
  const memory = {
    topics: state?._memory?.topics || [],
    parked: state?._memory?.parked || [],
    now: state?._detour ? { category: state._detour.category, urgent: state._detour.urgent, summary: state._detour.summary } : null,
  };
  res.json({ ...rest, ...(admin ? { report: reportRef, saveErrors, reportInfo: report } : {}), ai: aiInfo, progress: progressOf(state), phase: state?.phase || null, checklist: checklistInfo, memory, records, progressUpdates });
}));

// Start a site call. Admins start it for any engineer; an engineer can start their own daily update.
// channel: "chat" (answer in the app) or "whatsapp" (questions go to the engineer's WhatsApp).
router.post('/', wrap(async (req, res) => {
  const engineer = isAdmin(req) ? req.body.engineer : String(req.user._id);
  const body = { ...req.body };
  if (!isAdmin(req)) {
    body.channel = 'chat'; // engineers start their own update in the app
    if (Array.isArray(body.activities) && body.activities.length) {
      const own = await WorkItem.find({ _id: { $in: body.activities }, project: body.project, responsibleEngineer: req.user._id }).select('_id').lean();
      body.activities = own.map((a) => a._id);
      if (!body.activities.length) return res.status(403).json({ error: 'You can only report on activities assigned to you' });
    }
  } else if (Array.isArray(body.activities) && body.activities.length) {
    const found = await WorkItem.countDocuments({ _id: { $in: body.activities }, project: body.project });
    if (found !== body.activities.length) return res.status(400).json({ error: 'Some activities do not belong to this project' });
  }
  try {
    // Engineer-scope conversation without an explicit list: use this engineer's activities that need an update today
    if (body.scope === 'engineer' && (!Array.isArray(body.activities) || !body.activities.length)) {
      const plan = await rounds.planRound({ project: body.project });
      const g = plan.groups.find((x) => String(x.engineer._id) === String(engineer));
      if (!g) return res.status(400).json({ error: 'No activities of this engineer need an update today' });
      body.activities = g.activities.map((a) => a._id);
    }
    const { conv, message, delivery } = await calls.startCall({ ...body, engineer, startedBy: req.user.name, startedById: req.user._id, trigger: 'manual' });
    res.status(201).json({ conversationId: conv._id, message, delivery: delivery && { status: delivery.status, error: delivery.error } });
  } catch (e) {
    if (e.status) return res.status(e.status).json({ error: e.message, ...(e.data || {}) });
    throw e;
  }
}));

// An answer typed in the app: store it, update the backend, return the next question
router.post('/:id/reply', wrap(async (req, res) => {
  const conv = await Conversation.findById(req.params.id);
  if (!conv) return res.status(404).json({ error: 'Not found' });
  if (!canAccess(req, conv)) return res.status(403).json({ error: 'Not allowed' });
  try {
    // a spoken answer from the browser comes with the recogniser's other transcripts and its confidence
    const spokenAnswer = req.body.via === 'voice';
    const out = await calls.answerCall(conv, req.body.text, {
      by: req.user._id, via: spokenAnswer ? 'voice' : 'app',
      alternatives: spokenAnswer && Array.isArray(req.body.alternatives) ? req.body.alternatives : [],
      confidence: spokenAnswer ? req.body.confidence : null,
    });
    if (!isAdmin(req)) delete out.report; // engineers do not get the PowerPoint
    res.json(out);
  } catch (e) {
    if (e.status) return res.status(e.status).json({ error: e.message });
    throw e;
  }
}));

router.post('/:id/abandon', wrap(async (req, res) => {
  const conv = await Conversation.findById(req.params.id);
  if (!conv) return res.status(404).json({ error: 'Not found' });
  if (!canAccess(req, conv)) return res.status(403).json({ error: 'Not allowed' });
  if (conv.status === 'active') {
    conv.status = 'abandoned';
    conv.communicationStatus = 'abandoned';
    require('../services/importance').compact(conv); // only the important answers given so far are kept
    await conv.save();
    notify(conv, 'call:update', { done: false });
  }
  res.json({ ok: true, status: conv.status });
}));

module.exports = router;
