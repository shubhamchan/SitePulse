/** Constraints dashboard (admin): recurring constraints from the engineers' conversations, and how to characterise them. */
const router = require('express').Router();
const { ConstraintRule } = require('../models');
const { requireRole } = require('../middleware/auth');
const wrap = require('../utils/wrap');
const C = require('../services/constraints');
const F = require('../config/formulas');

router.use(requireRole('admin'));
const CATS = F.DEFAULTS.constraintCategories.map((c) => c.key);

router.get('/', wrap(async (req, res) => res.json(await C.dashboard(req.query))));
router.get('/occurrences', wrap(async (req, res) => {
  if (!req.query.key) return res.status(400).json({ error: 'key is required' });
  res.json(await C.occurrencesOf(req.query.key, req.query));
}));

router.get('/rules', wrap(async (req, res) => res.json(await ConstraintRule.find({}).sort({ createdAt: -1 }).lean())));

/**
 * Characterise constraints:
 *  { kind: 'keyword', pattern: 'shuttering, formwork', label: 'Shuttering material shortage', category: 'material' }
 *  { kind: 'type', key, label?, category?, mergeInto?, note? }      (one rule per type; empty values clear it)
 *  { kind: 'occurrence', occurrenceId, key, label? }                 (move one report to another type)
 */
router.post('/rules', wrap(async (req, res) => {
  const b = req.body || {};
  const by = req.user.name;
  if (b.category && !CATS.includes(b.category)) return res.status(400).json({ error: `Category must be one of: ${CATS.join(', ')}` });
  if (b.kind === 'keyword') {
    const pattern = String(b.pattern || '').split(',').map((w) => w.trim()).filter(Boolean).join(', ');
    if (!pattern) return res.status(400).json({ error: 'Enter the words the engineers use, separated by commas' });
    if (!String(b.label || '').trim()) return res.status(400).json({ error: 'Enter the constraint name' });
    if (!b.category) return res.status(400).json({ error: 'Choose a category' });
    const r = await ConstraintRule.create({ kind: 'keyword', pattern, label: String(b.label).trim(), category: b.category, createdBy: by });
    return res.status(201).json(r);
  }
  if (b.kind === 'type') {
    if (!b.key) return res.status(400).json({ error: 'key is required' });
    if (b.mergeInto && b.mergeInto === b.key) return res.status(400).json({ error: 'A constraint cannot be merged into itself' });
    const set = { label: String(b.label || '').trim() || undefined, category: b.category || undefined, mergeInto: b.mergeInto || undefined, note: String(b.note || '').trim() || undefined, createdBy: by };
    const r = await ConstraintRule.findOneAndUpdate({ kind: 'type', key: b.key }, { $set: set, $setOnInsert: { kind: 'type', key: b.key } }, { upsert: true, new: true });
    return res.json(r);
  }
  if (b.kind === 'occurrence') {
    if (!b.occurrenceId || !b.key) return res.status(400).json({ error: 'occurrenceId and key are required' });
    const r = await ConstraintRule.findOneAndUpdate({ kind: 'occurrence', occurrenceId: b.occurrenceId }, { $set: { key: b.key, label: b.label || undefined, createdBy: by }, $setOnInsert: { kind: 'occurrence', occurrenceId: b.occurrenceId } }, { upsert: true, new: true });
    return res.json(r);
  }
  return res.status(400).json({ error: 'kind must be keyword, type or occurrence' });
}));
router.delete('/rules/:id', wrap(async (req, res) => {
  await ConstraintRule.deleteOne({ _id: req.params.id });
  res.status(204).end();
}));

router.get('/export.pptx', wrap(async (req, res) => {
  const { buildDashboardPpt } = require('../services/dashboardPpt');
  const data = await C.dashboard(req.query);
  const { buffer, fileName } = await buildDashboardPpt('constraints', data);
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.presentationml.presentation');
  res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
  res.send(buffer);
}));

module.exports = router;
