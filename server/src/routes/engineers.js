/**
 * Engineer management (admin only): list, add, edit, reset password, delete.
 * Delete is a soft delete: the engineer can no longer sign in or be called,
 * but their past site calls, records and reports stay in the history.
 */
const router = require('express').Router();
const crypto = require('node:crypto');
const bcrypt = require('bcryptjs');
const { User, Conversation, Message } = require('../models');
const realtime = require('../realtime');
const wrap = require('../utils/wrap');

const EDITABLE = ['name', 'email', 'phone', 'designation', 'language', 'projects', 'active'];
const pick = (body) => Object.fromEntries(EDITABLE.filter((k) => body[k] !== undefined).map((k) => [k, body[k]]));
const tempPassword = () => `${crypto.randomBytes(4).toString('hex')}-${crypto.randomInt(100, 999)}`;
const duplicate = (e) => e && e.code === 11000;

router.get('/', wrap(async (req, res) => {
  const where = { role: 'engineer', deletedAt: null };
  if (req.query.status === 'active') where.active = true;
  if (req.query.status === 'inactive') Object.assign(where, { active: false, pendingApproval: { $ne: true } });
  if (req.query.status === 'pending') where.pendingApproval = true;
  if (req.query.q) {
    const rx = new RegExp(String(req.query.q).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    where.$or = [{ name: rx }, { email: rx }, { phone: rx }];
  }
  const engineers = await User.find(where).sort({ name: 1 }).populate('projects', 'name').lean();
  const ids = engineers.map((e) => e._id);
  const calls = await Conversation.aggregate([
    { $match: { engineer: { $in: ids } } },
    { $group: { _id: '$engineer', lastCallAt: { $max: '$createdAt' }, total: { $sum: 1 }, active: { $sum: { $cond: [{ $eq: ['$status', 'active'] }, 1, 0] } } } },
  ]);
  const byId = Object.fromEntries(calls.map((c) => [String(c._id), c]));
  res.json(engineers.map((e) => ({
    ...e,
    online: realtime.isOnline(e._id),
    stats: { lastCallAt: byId[e._id]?.lastCallAt || null, totalCalls: byId[e._id]?.total || 0, activeCalls: byId[e._id]?.active || 0 },
  })));
}));

router.get('/pending-count', wrap(async (req, res) => {
  res.json({ count: await User.countDocuments({ role: 'engineer', deletedAt: null, pendingApproval: true }) });
}));

router.post('/', wrap(async (req, res) => {
  const data = pick(req.body);
  if (!data.name || !data.email) return res.status(400).json({ error: 'Name and email are required' });
  const password = req.body.password && String(req.body.password).length >= 8 ? String(req.body.password) : tempPassword();
  try {
    const user = await User.create({ ...data, role: 'engineer', active: data.active !== false, approvedAt: new Date(), approvedBy: req.user._id, passwordHash: await bcrypt.hash(password, 10) });
    res.status(201).json({ engineer: user.toJSON(), tempPassword: req.body.password ? null : password });
  } catch (e) {
    if (duplicate(e)) return res.status(409).json({ error: 'An account with this email already exists' });
    throw e;
  }
}));

router.patch('/:id', wrap(async (req, res) => {
  try {
    const user = await User.findOneAndUpdate({ _id: req.params.id, role: 'engineer', deletedAt: null }, { $set: pick(req.body) }, { new: true, runValidators: true });
    if (!user) return res.status(404).json({ error: 'Engineer not found' });
    res.json(user.toJSON());
  } catch (e) {
    if (duplicate(e)) return res.status(409).json({ error: 'An account with this email already exists' });
    throw e;
  }
}));

// Approve a self-registered engineer
router.post('/:id/approve', wrap(async (req, res) => {
  const user = await User.findOneAndUpdate(
    { _id: req.params.id, role: 'engineer', deletedAt: null },
    { $set: { active: true, pendingApproval: false, approvedAt: new Date(), approvedBy: req.user._id, ...(req.body.projects ? { projects: req.body.projects } : {}) } },
    { new: true }
  );
  if (!user) return res.status(404).json({ error: 'Engineer not found' });
  realtime.toAdmins('user:approved', { _id: user._id });
  res.json(user.toJSON());
}));

router.post('/:id/reset-password', wrap(async (req, res) => {
  const password = tempPassword();
  const user = await User.findOneAndUpdate({ _id: req.params.id, role: 'engineer', deletedAt: null }, { $set: { passwordHash: await bcrypt.hash(password, 10) } }, { new: true });
  if (!user) return res.status(404).json({ error: 'Engineer not found' });
  res.json({ tempPassword: password });
}));

router.delete('/:id', wrap(async (req, res) => {
  const user = await User.findOne({ _id: req.params.id, role: 'engineer', deletedAt: null });
  if (!user) return res.status(404).json({ error: 'Engineer not found' });
  const wasPending = user.pendingApproval;
  // Free the email so it can be used again, keep the original for the audit trail
  Object.assign(user, { deletedAt: new Date(), active: false, pendingApproval: false, deletedEmail: user.email, email: `deleted.${user._id}.${user.email}` });
  await user.save();
  realtime.toAdmins('user:approved', { _id: user._id });
  if (wasPending) return res.status(204).end(); // rejected sign-up: nothing else to clean up
  await Conversation.updateMany({ engineer: user._id, status: 'active' }, { $set: { status: 'abandoned' } });
  await Message.create({ engineer: user._id, sender: req.user._id, senderRole: 'system', text: `${user.name} was removed by ${req.user.name}.` });
  realtime.toUser(user._id, 'session:revoked', {});
  res.status(204).end();
}));

module.exports = router;
