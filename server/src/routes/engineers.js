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

const EDITABLE = ['name', 'email', 'phone', 'designation', 'language', 'projects', 'active', 'shift'];
const pick = (body) => Object.fromEntries(EDITABLE.filter((k) => body[k] !== undefined).map((k) => [k, body[k]]));
const tempPassword = () => `${crypto.randomBytes(4).toString('hex')}-${crypto.randomInt(100, 999)}`;
const duplicate = (e) => e && e.code === 11000;
const bad = (message) => Object.assign(new Error(message), { status: 400 });
const SHIFT_NAME = { day: 'day', night: 'night' };

/** A shift as sent ('day' | 'night' | '' = not set). */
function shiftOf(v) {
  if (v === undefined) return undefined;
  if (v === '' || v === null) return null;
  if (!SHIFT_NAME[v]) throw bad('Shift must be day or night');
  return v;
}

/**
 * The engineers of the other shift on the same building and work. Kept on both sides: choosing Ravi for Amit also
 * gives Amit to Ravi (an engineer with no shift yet gets the other one). Throws 400 when one is on the same shift.
 */
async function setPartners(user, partnerIds) {
  const ids = [...new Set((partnerIds || []).map(String))].filter((id) => id !== String(user._id));
  if (ids.length && !user.shift) throw bad('Choose the shift of this engineer first.');
  const partners = await User.find({ _id: { $in: ids }, role: 'engineer', deletedAt: null });
  if (partners.length !== ids.length) throw bad('One of the chosen engineers was not found.');
  const other = user.shift === 'day' ? 'night' : 'day';
  for (const p of partners) if (p.shift && p.shift === user.shift) throw bad(`${p.name} is also on the ${user.shift} shift. Choose an engineer of the ${other} shift.`);
  // no longer partners: taken off the other side too
  for (const p of await User.find({ shiftPartners: user._id, deletedAt: null })) {
    if (ids.includes(String(p._id))) continue;
    p.shiftPartners = (p.shiftPartners || []).filter((x) => String(x) !== String(user._id));
    await p.save();
  }
  for (const p of partners) {
    if (!p.shift) p.shift = other;
    if (!(p.shiftPartners || []).some((x) => String(x) === String(user._id))) p.shiftPartners = [...(p.shiftPartners || []), user._id];
    await p.save();
  }
  user.shiftPartners = ids;
  await user.save();
}

router.get('/', wrap(async (req, res) => {
  const where = { role: 'engineer', deletedAt: null };
  if (req.query.status === 'active') where.active = true;
  if (req.query.status === 'inactive') Object.assign(where, { active: false, pendingApproval: { $ne: true } });
  if (req.query.status === 'pending') where.pendingApproval = true;
  if (req.query.q) {
    const rx = new RegExp(String(req.query.q).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    where.$or = [{ name: rx }, { email: rx }, { phone: rx }];
  }
  const engineers = await User.find(where).sort({ name: 1 }).populate('projects', 'name').populate('shiftPartners', 'name shift').lean();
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
  const [count, resets] = await Promise.all([
    User.countDocuments({ role: 'engineer', deletedAt: null, pendingApproval: true }),
    User.countDocuments({ deletedAt: null, resetRequestedAt: { $ne: null } }),
  ]);
  res.json({ count, resets });
}));

router.post('/', wrap(async (req, res) => {
  const data = pick(req.body);
  if (!data.name || !data.email) return res.status(400).json({ error: 'Name and email are required' });
  try {
    const shift = shiftOf(data.shift);
    if (shift === null) delete data.shift;
  } catch (e) { return res.status(400).json({ error: e.message }); }
  const password = req.body.password && String(req.body.password).length >= 8 ? String(req.body.password) : tempPassword();
  try {
    const user = await User.create({ ...data, role: 'engineer', active: data.active !== false, approvedAt: new Date(), approvedBy: req.user._id, passwordHash: await bcrypt.hash(password, 10) });
    if (Array.isArray(req.body.shiftPartners) && req.body.shiftPartners.length) {
      try { await setPartners(user, req.body.shiftPartners); } catch (e) {
        if (e.status === 400) return res.status(201).json({ engineer: user.toJSON(), tempPassword: req.body.password ? null : password, warning: e.message });
        throw e;
      }
    }
    res.status(201).json({ engineer: user.toJSON(), tempPassword: req.body.password ? null : password });
  } catch (e) {
    if (duplicate(e)) return res.status(409).json({ error: 'An account with this email already exists' });
    throw e;
  }
}));

router.patch('/:id', wrap(async (req, res) => {
  try {
    const data = pick(req.body);
    const shift = shiftOf(data.shift);
    delete data.shift;
    const user = await User.findOne({ _id: req.params.id, role: 'engineer', deletedAt: null });
    if (!user) return res.status(404).json({ error: 'Engineer not found' });
    Object.assign(user, data);
    if (shift !== undefined) {
      const changed = (user.shift || null) !== shift;
      user.shift = shift || undefined;
      // the shift changed: partners now on the same shift are no longer "the other shift"
      if (changed && shift && !Array.isArray(req.body.shiftPartners) && (user.shiftPartners || []).length) {
        const same = await User.find({ _id: { $in: user.shiftPartners }, shift }).select('_id').lean();
        if (same.length) req.body.shiftPartners = user.shiftPartners.filter((x) => !same.some((s) => String(s._id) === String(x)));
      }
    }
    await user.save();
    if (Array.isArray(req.body.shiftPartners)) await setPartners(user, req.body.shiftPartners);
    else if (shift === null && (user.shiftPartners || []).length) await setPartners(user, []);
    res.json(user.toJSON());
  } catch (e) {
    if (e.status === 400) return res.status(400).json({ error: e.message });
    if (duplicate(e)) return res.status(409).json({ error: 'An account with this email already exists' });
    if (e.name === 'ValidationError') return res.status(400).json({ error: e.message });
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

/**
 * Forgot password: a one-time 6-digit code for the engineer, valid for 30 minutes. The admin passes it on
 * (call / message); the engineer enters it on the sign-in page with a new password. Shown to the admin once.
 */
const RESET_CODE_MINUTES = 30;
router.post('/:id/reset-code', wrap(async (req, res) => {
  const user = await User.findOne({ _id: req.params.id, role: 'engineer', deletedAt: null });
  if (!user) return res.status(404).json({ error: 'Engineer not found' });
  const code = String(crypto.randomInt(0, 1e6)).padStart(6, '0');
  user.resetCodeHash = await bcrypt.hash(code, 10);
  user.resetCodeExpires = new Date(Date.now() + RESET_CODE_MINUTES * 60 * 1000);
  user.resetAttempts = 0;
  user.resetRequestedAt = undefined;
  await user.save();
  realtime.toAdmins('user:reset-done', { _id: user._id });
  res.json({ code, expiresAt: user.resetCodeExpires, minutes: RESET_CODE_MINUTES });
}));

router.delete('/:id', wrap(async (req, res) => {
  const user = await User.findOne({ _id: req.params.id, role: 'engineer', deletedAt: null });
  if (!user) return res.status(404).json({ error: 'Engineer not found' });
  const wasPending = user.pendingApproval;
  // Free the email so it can be used again, keep the original for the audit trail
  Object.assign(user, { deletedAt: new Date(), active: false, pendingApproval: false, deletedEmail: user.email, email: `deleted.${user._id}.${user.email}` });
  await user.save();
  // no longer anyone's other-shift engineer
  for (const p of await User.find({ shiftPartners: user._id })) {
    p.shiftPartners = (p.shiftPartners || []).filter((x) => String(x) !== String(user._id));
    await p.save();
  }
  realtime.toAdmins('user:approved', { _id: user._id });
  if (wasPending) return res.status(204).end(); // rejected sign-up: nothing else to clean up
  await Conversation.updateMany({ engineer: user._id, status: 'active' }, { $set: { status: 'abandoned' } });
  await Message.create({ engineer: user._id, sender: req.user._id, senderRole: 'system', text: `${user.name} was removed by ${req.user.name}.` });
  realtime.toUser(user._id, 'session:revoked', {});
  res.status(204).end();
}));

module.exports = router;
