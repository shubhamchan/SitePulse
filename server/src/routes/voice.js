/**
 * Twilio voice webhooks (public; verified with X-Twilio-Signature and a per-conversation token).
 *   POST /api/voice/twilio/answer  – call connected: speak the first question
 *   POST /api/voice/twilio/gather  – engineer's spoken answer -> AI engine -> next question
 *   POST /api/voice/twilio/status  – call status (ringing, completed, busy, no-answer, failed)
 */
const router = require('express').Router();
const { Conversation } = require('../models');
const voice = require('../services/twilioVoice');
const calls = require('../services/callService');
const log = require('../utils/log');

const MAX_SILENT = 2;

function guard(req, res, next) {
  const id = req.query.conv;
  if (!id || !voice.checkToken(id, req.query.k)) return res.sendStatus(403);
  const url = `${voice.cfg().base}${req.originalUrl}`;
  if (process.env.TWILIO_SKIP_SIGNATURE !== 'true' && !voice.verifySignature(url, req.body || {}, req.get('x-twilio-signature'))) {
    log.warn('voice.bad_signature', { url });
    return res.sendStatus(403);
  }
  return next();
}

const twiml = (res, xml) => res.type('text/xml').send(xml);
const lastAi = (conv) => [...conv.messages].reverse().find((m) => m.role === 'ai')?.text || '';

router.post('/answer', guard, async (req, res) => {
  try {
    const conv = await Conversation.findById(req.query.conv);
    if (!conv || conv.status !== 'active') return twiml(res, voice.endTwiml('This update is no longer open. Thank you.', conv?.language));
    conv.communicationStatus = 'in_progress';
    if (req.body.CallSid) conv.voice = { ...(conv.voice || {}), callSid: req.body.CallSid, status: 'in-progress' };
    await conv.save();
    calls.notify(conv, 'call:update', { done: false });
    return twiml(res, voice.askTwiml(lastAi(conv), conv));
  } catch (e) {
    log.error('voice.answer_failed', { error: e.message });
    return twiml(res, voice.endTwiml('Sorry, there was a technical problem. We will call again later.'));
  }
});

router.post('/gather', guard, async (req, res) => {
  const conv = await Conversation.findById(req.query.conv).catch(() => null);
  if (!conv || conv.status !== 'active') return twiml(res, voice.endTwiml('Thank you. Goodbye.', conv?.language));
  const speech = String(req.body.SpeechResult || '').trim();
  const attempt = Number(req.query.attempt || 0);
  if (!speech) {
    if (attempt + 1 > MAX_SILENT) {
      conv.communicationStatus = 'interrupted';
      conv.communicationError = 'No answer heard on the call';
      await conv.save();
      calls.notify(conv, 'call:update', { done: false });
      return twiml(res, voice.endTwiml('I could not hear a response. The project office will follow up with you. Goodbye.', conv.language));
    }
    return twiml(res, voice.askTwiml(`Sorry, I did not hear you. ${conv.state?.lastQuestion || lastAi(conv)}`, conv, { attempt: attempt + 1 }));
  }
  try {
    const out = await calls.answerCall(conv, speech, { via: 'voice', by: conv.engineer, confidence: req.body.Confidence != null ? Number(req.body.Confidence) : null });
    // the reply itself: once the call is finished the stored chat keeps only the important points, not the goodbye
    if (out.done) return twiml(res, voice.endTwiml(out.spoken || out.message, conv.language));
    return twiml(res, voice.askTwiml(out.message, conv));
  } catch (e) {
    log.error('voice.gather_failed', { conversation: String(conv._id), error: e.message });
    return twiml(res, voice.askTwiml(`Sorry, I could not save that. ${conv.state?.lastQuestion || ''}`, conv, { attempt }));
  }
});

router.post('/status', guard, async (req, res) => {
  try {
    const conv = await Conversation.findById(req.query.conv);
    if (conv) {
      const status = voice.mapStatus(req.body.CallStatus);
      conv.voice = { ...(conv.voice || {}), callSid: req.body.CallSid || conv.voice?.callSid, status: req.body.CallStatus, durationSec: Number(req.body.CallDuration) || conv.voice?.durationSec };
      if (status === 'completed' && conv.status === 'active') conv.communicationStatus = 'interrupted'; // engineer hung up before finishing
      else if (status && conv.status === 'active') conv.communicationStatus = status;
      if (['busy', 'no_answer', 'failed'].includes(status)) conv.communicationError = `Phone call: ${req.body.CallStatus}`;
      await conv.save();
      calls.notify(conv, 'call:update', { done: conv.status === 'completed' });
    }
  } catch (e) {
    log.error('voice.status_failed', { error: e.message });
  }
  res.sendStatus(204);
});

module.exports = router;
