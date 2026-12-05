/**
 * Sends messages to an engineer's WhatsApp and keeps a delivery log (Notification).
 *
 * WhatsApp rule: a business may send free text only within 24 h of the person's last
 * message. Outside that window only an approved template can be sent. So:
 *   - inside the window  -> send the text
 *   - outside the window -> send the template; if the template does not carry the text
 *                           (e.g. Meta's "hello_world"), the text waits and is sent as soon
 *                           as the engineer replies (status "waiting_reply").
 */
const { Notification, Message, User } = require('../models');
const wa = require('./whatsapp');
const realtime = require('../realtime');

const inWindow = (user) => user.whatsappLastInboundAt && Date.now() - new Date(user.whatsappLastInboundAt).getTime() < wa.SESSION_MS;

async function syncMessage(n) {
  if (!n.ref?.message) return;
  const whatsapp = { status: n.status, error: n.error || null, at: new Date() };
  const msg = await Message.findByIdAndUpdate(n.ref.message, { $set: { whatsapp } }, { new: true }).lean();
  if (msg) {
    const payload = { messageId: msg._id, engineerId: msg.engineer, whatsapp };
    realtime.toAdmins('chat:delivery', payload);
  }
}

/** Why a user cannot be reached on WhatsApp, or null if they can. */
function unreachableReason(user) {
  if (!wa.enabled()) return 'WhatsApp is not set up on the server yet (Settings → WhatsApp).';
  if (!user || !user.phone) return 'No phone number is saved for this engineer.';
  if (user.whatsappOptIn === false) return 'This engineer has WhatsApp messages switched off.';
  if (!wa.normalizePhone(user.phone)) return 'The saved phone number is not valid.';
  return null;
}

async function deliver(user, { kind, text, values = {}, ref = {} }) {
  const reason = unreachableReason(user);
  if (reason) return { status: 'skipped', error: reason, notification: null };

  const to = wa.normalizePhone(user.phone);
  const session = inWindow(user);
  const n = await Notification.create({ user: user._id, kind, to, text, mode: session ? 'text' : 'template', ref });
  try {
    if (session) {
      n.providerId = await wa.sendText(to, text);
      n.status = 'sent';
    } else {
      n.providerId = await wa.sendTemplate(to, { name: (user.name || '').split(' ')[0], text, sender: 'Site', ...values });
      n.status = wa.cfg().templateParams.includes('text') ? 'sent' : 'waiting_reply';
    }
  } catch (e) {
    n.status = 'failed';
    n.error = e.message;
  }
  await n.save();
  await syncMessage(n);
  return { status: n.status, error: n.error || null, notification: n };
}

/** After the engineer replies on WhatsApp: send the texts that were waiting for the 24 h window. */
async function flushWaiting(user) {
  const waiting = await Notification.find({ user: user._id, status: 'waiting_reply' }).sort({ createdAt: 1 });
  for (const n of waiting) {
    try {
      n.providerId = await wa.sendText(n.to, n.text);
      n.status = 'sent';
      n.mode = 'text';
    } catch (e) {
      n.status = 'failed';
      n.error = e.message;
    }
    await n.save();
    await syncMessage(n);
  }
  return waiting;
}

/** Delivery receipts from the webhook. */
async function applyStatus({ id, status, error }) {
  const n = await Notification.findOne({ providerId: id });
  if (!n) return;
  if (n.status === 'waiting_reply' && status !== 'failed') return; // the template arrived; the real text is still waiting
  const order = ['queued', 'sent', 'delivered', 'read'];
  if (status !== 'failed' && order.indexOf(status) <= order.indexOf(n.status)) return; // ignore out-of-order receipts
  n.status = status;
  if (error) n.error = error;
  await n.save();
  await syncMessage(n);
}

async function markInbound(user) {
  await User.updateOne({ _id: user._id }, { $set: { whatsappLastInboundAt: new Date() } });
  user.whatsappLastInboundAt = new Date();
}

module.exports = { deliver, flushWaiting, applyStatus, markInbound, unreachableReason };
