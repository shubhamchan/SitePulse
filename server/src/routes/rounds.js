/** AI update rounds (admin): preview who will be contacted, start the round, project automation settings. */
const router = require('express').Router();
const { Project } = require('../models');
const rounds = require('../services/roundService');
const wrap = require('../utils/wrap');

const fail = (res, e) => res.status(e.status || 500).json({ error: e.message });

router.get('/plan', wrap(async (req, res) => {
  if (!req.query.project) return res.status(400).json({ error: 'project is required' });
  try { res.json(await rounds.planRound({ project: req.query.project })); } catch (e) { if (e.status) return fail(res, e); throw e; }
}));

router.post('/', wrap(async (req, res) => {
  const { project, channel = 'chat', engineers } = req.body;
  if (!project) return res.status(400).json({ error: 'project is required' });
  if (!['chat', 'whatsapp', 'voice'].includes(channel)) return res.status(400).json({ error: 'channel must be chat, whatsapp or voice' });
  try {
    res.status(201).json(await rounds.startRound({ project, channel, engineers, reports: req.body?.reports, startedBy: req.user.name, startedById: req.user._id, trigger: 'round' }));
  } catch (e) { if (e.status) return fail(res, e); throw e; }
}));

// Daily automation + question settings for a project
router.patch('/settings/:projectId', wrap(async (req, res) => {
  const b = req.body || {};
  const set = {};
  if (b.autoRound) {
    if (b.autoRound.time !== undefined && !/^([01]\d|2[0-3]):[0-5]\d$/.test(b.autoRound.time)) return res.status(400).json({ error: 'Time must be HH:mm (24-hour)' });
    if (b.autoRound.channel !== undefined && !['chat', 'whatsapp', 'voice'].includes(b.autoRound.channel)) return res.status(400).json({ error: 'Invalid channel' });
    for (const k of ['enabled', 'time', 'channel']) if (b.autoRound[k] !== undefined) set[`settings.autoRound.${k}`] = k === 'enabled' ? Boolean(b.autoRound[k]) : b.autoRound[k];
  }
  if (b.productivityAsk) {
    const pa = b.productivityAsk;
    const HM = /^([01]\d|2[0-3]):[0-5]\d$/;
    for (const k of ['eveningAt', 'nightFrom', 'morningAt']) if (pa[k] !== undefined && !HM.test(pa[k])) return res.status(400).json({ error: 'Times must be HH:mm (24-hour)' });
    if (pa.channel !== undefined && !['chat', 'whatsapp', 'voice'].includes(pa.channel)) return res.status(400).json({ error: 'Invalid channel' });
    const cur = (await Project.findById(req.params.projectId).select('settings.productivityAsk').lean())?.settings?.productivityAsk || {};
    const evening = pa.eveningAt ?? cur.eveningAt ?? '18:00';
    const night = pa.nightFrom ?? cur.nightFrom ?? '20:00';
    const morning = pa.morningAt ?? cur.morningAt ?? '09:00';
    if (night <= evening) return res.status(400).json({ error: 'The night shift must start after the evening follow-up time.' });
    if (morning < '05:00' || morning >= evening) return res.status(400).json({ error: 'The morning follow-up must be between 05:00 and the evening time.' });
    for (const k of ['enabled', 'eveningAt', 'nightFrom', 'morningAt', 'channel']) if (pa[k] !== undefined) set[`settings.productivityAsk.${k}`] = k === 'enabled' ? Boolean(pa[k]) : pa[k];
  }
  if (b.checks !== undefined) {
    if (!['combined', 'detailed', 'none'].includes(b.checks)) return res.status(400).json({ error: 'checks must be combined, detailed or none' });
    set['settings.checks'] = b.checks;
  }
  if (b.workingDays !== undefined) {
    const days = [...new Set((b.workingDays || []).map(Number))].filter((d) => d >= 0 && d <= 6);
    if (!days.length) return res.status(400).json({ error: 'Select at least one working day' });
    set['settings.workingDays'] = days.sort();
  }
  const p = await Project.findByIdAndUpdate(req.params.projectId, { $set: set }, { new: true }).lean();
  if (!p) return res.status(404).json({ error: 'Project not found' });
  res.json({ ...p, schedule: require('../services/scheduler').nextRun(p) });
}));

// Automatic round status: next run and what happened last time
router.get('/schedule/:projectId', wrap(async (req, res) => {
  const p = await Project.findById(req.params.projectId).select('name settings').lean();
  if (!p) return res.status(404).json({ error: 'Project not found' });
  res.json({ enabled: Boolean(p.settings?.autoRound?.enabled), next: require('../services/scheduler').nextRun(p), last: p.settings?.lastAutoRound || null, schedulerOn: process.env.SCHEDULER_ENABLED !== 'false' });
}));

module.exports = router;
