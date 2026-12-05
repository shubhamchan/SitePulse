/**
 * Admin <-> engineer chat. One thread per engineer (keyed by the engineer's id).
 * Admins can open any thread; an engineer can only open their own.
 */
const router = require('express').Router();
const mongoose = require('mongoose');
const { Message, User } = require('../models');
const realtime = require('../realtime');
const notifier = require('../services/notifier');
const { isAdmin } = require('../middleware/auth');
const wrap = require('../utils/wrap');

const canAccess = (req, engineerId) => isAdmin(req) || String(req.user._id) === String(engineerId);
const unreadFilter = (req) => (isAdmin(req) ? { senderRole: 'engineer', readByAdminAt: null } : { senderRole: { $ne: 'engineer' }, readByEngineerAt: null });

// Thread list: admins get every engineer; an engineer gets their own thread
router.get('/', wrap(async (req, res) => {
  const engineers = isAdmin(req)
    ? await User.find({ role: 'engineer', deletedAt: null }).sort({ name: 1 }).select('name email phone designation active whatsappOptIn').lean()
    : [{ _id: req.user._id, name: 'Project office', designation: 'Admins', self: true }];
  const ids = engineers.map((e) => new mongoose.Types.ObjectId(String(e._id)));
  const [last, unread] = await Promise.all([
    Message.aggregate([{ $match: { engineer: { $in: ids } } }, { $sort: { createdAt: -1 } }, { $group: { _id: '$engineer', message: { $first: '$$ROOT' } } }]),
    Message.aggregate([{ $match: { engineer: { $in: ids }, ...unreadFilter(req) } }, { $group: { _id: '$engineer', count: { $sum: 1 } } }]),
  ]);
  const lastBy = Object.fromEntries(last.map((l) => [String(l._id), l.message]));
  const unreadBy = Object.fromEntries(unread.map((u) => [String(u._id), u.count]));
  const threads = engineers.map((e) => ({
    engineer: e,
    lastMessage: lastBy[String(e._id)] || null,
    unread: unreadBy[String(e._id)] || 0,
    online: isAdmin(req) ? realtime.isOnline(e._id) : null,
    whatsapp: isAdmin(req) ? !notifier.unreachableReason(e) : null,
  }));
  threads.sort((a, b) => new Date(b.lastMessage?.createdAt || 0) - new Date(a.lastMessage?.createdAt || 0));
  res.json(threads);
}));

router.get('/unread', wrap(async (req, res) => {
  const where = isAdmin(req) ? unreadFilter(req) : { engineer: req.user._id, ...unreadFilter(req) };
  res.json({ count: await Message.countDocuments(where) });
}));

router.get('/:engineerId/messages', wrap(async (req, res) => {
  if (!canAccess(req, req.params.engineerId)) return res.status(403).json({ error: 'Not allowed' });
  const where = { engineer: req.params.engineerId };
  if (req.query.before) where.createdAt = { $lt: new Date(req.query.before) };
  const limit = Math.min(+req.query.limit || 50, 200);
  const messages = await Message.find(where).sort({ createdAt: -1 }).limit(limit).populate('sender', 'name role').lean();
  res.json(messages.reverse());
}));

router.post('/:engineerId/messages', wrap(async (req, res) => {
  const { engineerId } = req.params;
  if (!canAccess(req, engineerId)) return res.status(403).json({ error: 'Not allowed' });
  const text = String(req.body.text || '').trim();
  if (!text) return res.status(400).json({ error: 'Message is empty' });
  const engineer = await User.findOne({ _id: engineerId, role: 'engineer', deletedAt: null }).lean();
  if (!engineer) return res.status(404).json({ error: 'Engineer not found' });

  const now = new Date();
  // Admin messages are also sent to the engineer's WhatsApp when it is set up
  const viaWhatsApp = isAdmin(req) && !notifier.unreachableReason(engineer);
  const msg = await Message.create({
    engineer: engineerId, sender: req.user._id, senderRole: req.user.role, text,
    ...(isAdmin(req) ? { readByAdminAt: now } : { readByEngineerAt: now }),
    ...(viaWhatsApp ? { whatsapp: { status: 'queued', at: now } } : {}),
  });
  const payload = { ...msg.toObject(), sender: { _id: req.user._id, name: req.user.name, role: req.user.role } };
  realtime.toUser(engineerId, 'chat:message', payload);
  realtime.toAdmins('chat:message', payload);
  res.status(201).json(payload);

  if (viaWhatsApp) {
    notifier.deliver(engineer, { kind: 'chat', text: `${req.user.name} (Site): ${text}`, values: { sender: req.user.name }, ref: { message: msg._id } })
      .catch((e) => console.error('[whatsapp] chat delivery', e.message));
  }
}));

router.post('/:engineerId/read', wrap(async (req, res) => {
  const { engineerId } = req.params;
  if (!canAccess(req, engineerId)) return res.status(403).json({ error: 'Not allowed' });
  const field = isAdmin(req) ? 'readByAdminAt' : 'readByEngineerAt';
  const at = new Date();
  const r = await Message.updateMany({ engineer: engineerId, ...unreadFilter(req) }, { $set: { [field]: at } });
  const payload = { engineerId, side: isAdmin(req) ? 'admin' : 'engineer', at };
  realtime.toUser(engineerId, 'chat:read', payload);
  realtime.toAdmins('chat:read', payload);
  res.json({ updated: r.modifiedCount });
}));

module.exports = router;
