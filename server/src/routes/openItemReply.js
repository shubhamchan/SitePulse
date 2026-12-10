/**
 * The project office replies to an issue that was not resolved by its date (escalated by the chatbot).
 *
 * POST /api/openitems/:id/office-reply  { text, dueDate? }   (admin)
 *  - the reply (the reason it is not solved yet, or the plan) is saved on the item and sent to the engineer at once,
 *    as a chat message (and on WhatsApp when it is set up) — the engineer is not asked for a new date;
 *  - with a new date the item goes back on the check-in schedule from that date; without one it stays with the office.
 *
 * GET /api/openitems/awaiting-office   (admin)
 *  - the issues the office has not answered yet (escalated and no reply since), oldest first, with the engineer
 *    to reply to: they stay here until someone replies, so an alert that was missed can be answered later.
 */
const router = require('express').Router();
const { OpenItem, WorkItem, User, Message, Project } = require('../models');
const realtime = require('../realtime');
const notifier = require('../services/notifier');
const P = require('../services/planning');
const wrap = require('../utils/wrap');
const { requireRole } = require('../middleware/auth');

const fmt = (d) => new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: process.env.APP_TIMEZONE || 'Asia/Kolkata' });

/** The engineer an item belongs to: its own, else the engineer responsible for its activity. */
async function engineerOf(item) {
  let id = item.engineer;
  if (!id && item.workItem) id = (await WorkItem.findById(item.workItem).select('responsibleEngineer').lean())?.responsibleEngineer;
  return id ? User.findOne({ _id: id, role: 'engineer', deletedAt: null }).lean() : null;
}

/** Escalated and not answered by the office since. */
const waiting = (o) => o.awaitingOffice && o.status === 'open' && (!o.officeReplyAt || (o.escalatedAt && new Date(o.officeReplyAt) < new Date(o.escalatedAt)));

router.get('/awaiting-office', requireRole('admin'), wrap(async (req, res) => {
  const items = (await OpenItem.find({ awaitingOffice: true, status: 'open' }).sort({ escalatedAt: 1, updatedAt: 1 }).lean()).filter(waiting);
  const projects = new Map((await Project.find({ _id: { $in: items.map((o) => o.project) } }).select('name').lean()).map((p) => [String(p._id), p.name]));
  const out = [];
  for (const o of items) {
    const eng = await engineerOf(o);
    const last = (o.updates || [])[o.updates.length - 1];
    out.push({
      _id: o._id, description: o.description, category: o.category, dueDate: o.dueDate || null, escalatedAt: o.escalatedAt || o.updatedAt,
      said: last ? last.text : null, project: { _id: o.project, name: projects.get(String(o.project)) || null },
      engineer: eng ? { _id: eng._id, name: eng.name } : null,
    });
  }
  res.json(out);
}));

router.post('/:id/office-reply', requireRole('admin'), wrap(async (req, res) => {
  const text = String(req.body.text || '').trim();
  if (!text) return res.status(400).json({ error: 'Please write the reason or the plan for the engineer.' });
  const item = await OpenItem.findById(req.params.id);
  if (!item) return res.status(404).json({ error: 'Item not found' });
  const due = req.body.dueDate ? new Date(req.body.dueDate) : null;
  if (due && Number.isNaN(due.getTime())) return res.status(400).json({ error: 'The new date is not valid.' });

  const now = new Date();
  item.officeReply = text;
  item.officeReplyAt = now;
  item.officeReplyBy = req.user.name;
  item.updates.push({ at: now, text: `Project office (${req.user.name}): ${text}${due ? ` — new date ${fmt(due)}` : ''}` });
  if (due) {
    // back on the check-in schedule, counted from today
    item.dueDate = due;
    item.awaitingOffice = false;
    item.lastAskedAt = now;
    item.postponeCount = (item.postponeCount || 0) + 1;
  }
  await item.save();

  // the engineer hears it straight away
  const engineer = await engineerOf(item);
  let message = null;
  if (engineer) {
    const body = `Update from the project office on "${item.description}": ${text}${due ? ` New expected date: ${fmt(due)}.` : ''}`;
    const viaWhatsApp = !notifier.unreachableReason(engineer);
    const msg = await Message.create({
      engineer: engineer._id, sender: req.user._id, senderRole: req.user.role, text: body, readByAdminAt: now,
      ...(viaWhatsApp ? { whatsapp: { status: 'queued', at: now } } : {}),
    });
    message = { ...msg.toObject(), sender: { _id: req.user._id, name: req.user.name, role: req.user.role } };
    realtime.toUser(String(engineer._id), 'chat:message', message);
    realtime.toAdmins('chat:message', message);
    if (viaWhatsApp) {
      notifier.deliver(engineer, { kind: 'chat', text: `${req.user.name} (Site): ${body}`, values: { sender: req.user.name }, ref: { message: msg._id } })
        .catch((e) => console.error('[whatsapp] office reply delivery', e.message));
    }
  }
  // every admin: this issue is answered (it leaves the "waiting for your reply" list and its alert closes)
  realtime.toAdmins('issue:replied', { id: String(item._id), by: req.user.name });
  res.json({ item: item.toObject(), message, sentTo: engineer ? engineer.name : null, nextCheck: due ? P.dayKey(due) : null });
}));

module.exports = router;
