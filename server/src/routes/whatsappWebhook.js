/**
 * WhatsApp Cloud API webhook (public URL: /api/webhooks/whatsapp).
 *  GET  — Meta's verification handshake (WHATSAPP_VERIFY_TOKEN)
 *  POST — incoming messages and delivery receipts
 *
 * Incoming message from an engineer's number:
 *  - if they have a site call running on WhatsApp -> it is their answer
 *  - otherwise -> it goes into their chat with the project office
 */
const router = require('express').Router();
const wa = require('../services/whatsapp');
const notifier = require('../services/notifier');
const { handleMessage } = require('../services/whatsappInbound');

router.get('/', (req, res) => {
  const { 'hub.mode': mode, 'hub.verify_token': token, 'hub.challenge': challenge } = req.query;
  const expected = wa.cfg().verifyToken;
  if (mode === 'subscribe' && expected && token === expected) return res.status(200).send(String(challenge));
  return res.sendStatus(403);
});

router.post('/', (req, res) => {
  if (!wa.verifySignature(req.rawBody, req.get('x-hub-signature-256'))) return res.sendStatus(401);
  res.sendStatus(200); // acknowledge fast; Meta retries slow or failed webhooks
  const { messages, statuses } = wa.parseWebhook(req.body);
  setImmediate(async () => {
    for (const s of statuses) await notifier.applyStatus(s).catch((e) => console.error('[whatsapp] status', e.message));
    for (const m of messages) await handleMessage(m).catch((e) => console.error('[whatsapp] message', e));
  });
});

module.exports = router;
