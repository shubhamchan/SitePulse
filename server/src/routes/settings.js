/** Admin: WhatsApp setup status, delivery log and test message. */
const router = require('express').Router();
const { User, Notification } = require('../models');
const wa = require('../services/whatsapp');
const notifier = require('../services/notifier');
const wrap = require('../utils/wrap');

router.get('/whatsapp', wrap(async (req, res) => {
  const c = wa.cfg();
  const recent = await Notification.find().sort({ createdAt: -1 }).limit(20).populate('user', 'name phone').lean();
  const lastInbound = await User.findOne({ whatsappLastInboundAt: { $ne: null } }).sort({ whatsappLastInboundAt: -1 }).select('name whatsappLastInboundAt').lean();
  res.json({
    enabled: wa.enabled(),
    configured: { token: !!c.token, phoneNumberId: !!c.phoneId, verifyToken: !!c.verifyToken, appSecret: !!c.appSecret },
    phoneNumberId: c.phoneId ? `…${c.phoneId.slice(-4)}` : null,
    template: c.template, templateLang: c.templateLang, templateParams: c.templateParams, countryCode: c.countryCode,
    webhookPath: '/api/webhooks/whatsapp',
    simulated: process.env.SITE_DEMO === 'true', // browser demo only
    lastInbound,
    recent,
  });
}));

router.post('/whatsapp/test', wrap(async (req, res) => {
  const user = await User.findOne({ _id: req.body.engineerId, deletedAt: null }).lean();
  if (!user) return res.status(404).json({ error: 'Engineer not found' });
  const result = await notifier.deliver(user, {
    kind: 'test',
    text: `Hello ${user.name.split(' ')[0]}, this is a test message from Site. Reply "OK" to confirm WhatsApp works.`,
  });
  res.json({ status: result.status, error: result.error, to: user.phone });
}));

// Settings → "Test AI connection" (admin): one real request to the configured AI service
router.post('/llm-test', wrap(async (req, res) => {
  res.json(await require('../services/llm').testConnection());
}));

// Settings → "Check phone call setup" (admin): every requirement of a real Twilio call, with what to fix. No call is placed.
router.post('/voice-check', wrap(async (req, res) => {
  const engineers = await User.find({ role: 'engineer', deletedAt: null, active: { $ne: false } }).select('name phone').lean();
  res.json({ checks: await require('../services/twilioVoice').checkSetup({ engineers }) });
}));

// Status of every external service (no secrets returned)
router.get('/integrations', (req, res) => {
  const voice = require('../services/twilioVoice').cfg();
  res.json({
    llm: require('../services/llm').info(),
    whatsapp: { enabled: wa.enabled() },
    voice: {
      enabled: require('../services/twilioVoice').enabled(),
      configured: { accountSid: Boolean(voice.sid), authToken: Boolean(voice.token), fromNumber: Boolean(voice.from), publicBaseUrl: Boolean(voice.base) },
      fromNumber: voice.from ? `${voice.from.slice(0, 4)}…${voice.from.slice(-3)}` : null,
      webhookBase: voice.base ? `${voice.base}/api/voice/twilio` : null,
      voiceName: voice.voice,
    },
    scheduler: { enabled: process.env.SCHEDULER_ENABLED !== 'false', timezone: process.env.APP_TIMEZONE || 'Asia/Kolkata' },
    demo: process.env.SITE_DEMO === 'true',
  });
});

module.exports = router;
