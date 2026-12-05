/**
 * Handles one incoming WhatsApp message:
 *  - from an engineer with a site call running on WhatsApp -> it is their answer
 *  - otherwise -> it goes into their chat with the project office
 */
const { User, Conversation, Message } = require('../models');
const wa = require('./whatsapp');
const notifier = require('./notifier');
const calls = require('./callService');
const realtime = require('../realtime');

const seen = new Set(); // Meta may deliver the same event more than once
const remember = (id) => { seen.add(id); if (seen.size > 2000) seen.delete(seen.values().next().value); };

async function findUserByPhone(waId) {
  const users = await User.find({ deletedAt: null, phone: { $exists: true, $nin: [null, ''] } }).lean();
  return users.find((u) => wa.normalizePhone(u.phone) === waId) || null;
}

async function handleMessage(m) {
  if (seen.has(m.id)) return;
  remember(m.id);
  const user = await findUserByPhone(m.from);
  if (!user) {
    await wa.sendText(m.from, 'This number is not registered on Site. Please ask your project office to add your phone number to your account.').catch(() => {});
    return;
  }
  await notifier.markInbound(user);
  const flushed = await notifier.flushWaiting(user);
  if (!user.active) {
    await wa.sendText(m.from, 'Your Site account is not active. Please contact the project office.').catch(() => {});
    return;
  }

  const conv = user.role === 'engineer'
    ? await Conversation.findOne({ engineer: user._id, status: 'active', channel: 'whatsapp' }).sort({ createdAt: -1 })
    : null;
  if (conv) {
    // If the call's first question was only just released by this reply, wait for the real answer
    if (flushed.some((n) => n.kind === 'call' || n.kind === 'call_question')) {
      if (['pending', 'initiated'].includes(conv.communicationStatus)) {
        conv.communicationStatus = 'in_progress';
        conv.lastActivityAt = new Date();
        await conv.save();
        calls.notify(conv, 'call:update', { done: false });
      }
      return;
    }
    try {
      await calls.answerCall(conv, m.text, { by: user._id, via: 'whatsapp' });
    } catch (e) {
      await wa.sendText(m.from, `Sorry, that answer could not be saved (${e.message}). Please try again.`).catch(() => {});
    }
    return;
  }

  if (user.role !== 'engineer') return;
  const msg = await Message.create({ engineer: user._id, sender: user._id, senderRole: 'engineer', text: m.text, via: 'whatsapp', readByEngineerAt: new Date() });
  const payload = { ...msg.toObject(), sender: { _id: user._id, name: user.name, role: user.role } };
  realtime.toUser(user._id, 'chat:message', payload);
  realtime.toAdmins('chat:message', payload);
}

module.exports = { handleMessage };
