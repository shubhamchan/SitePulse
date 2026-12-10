/** Generated PowerPoint reports: list, download, regenerate. Admin only: site engineers never see or download reports. */
const router = require('express').Router();
const { Report, Conversation } = require('../models');
const { generateReport } = require('../services/reportJob');
const storage = require('../services/storage');
const { requireRole } = require('../middleware/auth');
const wrap = require('../utils/wrap');

const PPTX = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';

async function send(res, report) {
  const buf = await storage.read(report.storageKey);
  res.setHeader('Content-Type', PPTX);
  res.setHeader('Content-Disposition', `attachment; filename="${report.fileName}"`);
  res.setHeader('Content-Length', String(buf.length));
  res.send(buf);
}

router.use(requireRole('admin'));

// List reports
router.get('/', wrap(async (req, res) => {
  const q = { status: 'ready' };
  ['project', 'engineer'].forEach((k) => req.query[k] && (q[k] = req.query[k]));
  if (req.query.from || req.query.to) q.reportDate = { ...(req.query.from ? { $gte: req.query.from } : {}), ...(req.query.to ? { $lte: req.query.to } : {}) };
  const list = await Report.find(q).sort({ generatedAt: -1 }).limit(Math.min(+req.query.limit || 200, 1000))
    .populate('project', 'name').populate('engineer', 'name').populate('conversation', 'channel createdAt completedAt')
    .populate('activities', 'activity building floor').lean(); // each activity with its floor (shown floor by floor on hover)
  res.json(list);
}));

router.get('/file/:id', wrap(async (req, res) => {
  const report = await Report.findById(req.params.id).lean();
  if (!report || report.status !== 'ready') return res.status(404).json({ error: 'Report not found' });
  if (!(await storage.exists(report.storageKey))) return res.status(410).json({ error: 'The report file is missing; regenerate it from the conversation page.' });
  await send(res, report);
}));

// Download by conversation id (generates the report once if it does not exist yet)
router.get('/:conversationId', wrap(async (req, res) => {
  const conv = await Conversation.findById(req.params.conversationId).select('engineer status').lean();
  if (!conv) return res.status(404).json({ error: 'Conversation not found' });
  if (conv.status !== 'completed') return res.status(400).json({ error: 'The report is available after the conversation is completed' });
  await send(res, await generateReport(conv._id));
}));

router.post('/:conversationId/regenerate', wrap(async (req, res) => {
  const conv = await Conversation.findById(req.params.conversationId).select('status').lean();
  if (!conv) return res.status(404).json({ error: 'Conversation not found' });
  if (conv.status !== 'completed') return res.status(400).json({ error: 'Only completed conversations have a report' });
  res.json(await generateReport(conv._id, { force: true }));
}));

module.exports = router;
