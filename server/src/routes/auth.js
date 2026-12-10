const router = require('express').Router();
const bcrypt = require('bcryptjs');
const { User } = require('../models');
const { signToken, requireAuth } = require('../middleware/auth');
const realtime = require('../realtime');
const wrap = require('../utils/wrap');

const EMAIL_RX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const signupAllowed = () => process.env.ALLOW_SIGNUP !== 'false';

// Public: tells the sign-in page whether this is a fresh install (no accounts yet)
router.get('/setup', wrap(async (req, res) => {
  const admins = await User.countDocuments({ role: 'admin', deletedAt: null });
  res.json({ hasAdmin: admins > 0, allowSignup: signupAllowed() || admins === 0 });
}));

/**
 * Public sign-up.
 * - The very first account becomes the admin and can sign in straight away.
 * - Later accounts are engineers that wait for an admin to approve them.
 */
router.post('/register', wrap(async (req, res) => {
  const name = String(req.body.name || '').trim();
  const email = String(req.body.email || '').trim().toLowerCase();
  const phone = String(req.body.phone || '').trim();
  const password = String(req.body.password || '');

  if (name.length < 2) return res.status(400).json({ error: 'Please enter your full name' });
  if (!EMAIL_RX.test(email)) return res.status(400).json({ error: 'Please enter a valid email address' });
  if (password.length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters' });

  const isFirstAdmin = (await User.countDocuments({ role: 'admin', deletedAt: null })) === 0;
  if (!isFirstAdmin && !signupAllowed()) return res.status(403).json({ error: 'Sign-up is closed. Ask your admin to create an account for you.' });
  if (await User.exists({ email })) return res.status(409).json({ error: 'An account with this email already exists. Please sign in.' });

  try {
    const user = await User.create({
      name, email, phone: phone || undefined,
      role: isFirstAdmin ? 'admin' : 'engineer',
      designation: isFirstAdmin ? 'Project Manager' : 'Site Engineer',
      active: isFirstAdmin,
      pendingApproval: !isFirstAdmin,
      approvedAt: isFirstAdmin ? new Date() : undefined,
      passwordHash: await bcrypt.hash(password, 10),
    });
    if (!isFirstAdmin) realtime.toAdmins('user:pending', { _id: user._id, name: user.name, email: user.email });
    res.status(201).json({
      status: isFirstAdmin ? 'active' : 'pending',
      role: user.role,
      message: isFirstAdmin
        ? 'Admin account created. You can sign in now.'
        : 'Account created. An admin needs to approve it before you can sign in.',
    });
  } catch (e) {
    if (e && e.code === 11000) return res.status(409).json({ error: 'An account with this email already exists. Please sign in.' });
    throw e;
  }
}));

router.post('/login', wrap(async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const password = String(req.body.password || '');
  if (!email || !password) return res.status(400).json({ error: 'Email and password are required' });

  const user = await User.findOne({ email, deletedAt: null }).select('+passwordHash');
  const ok = user && user.passwordHash && (await bcrypt.compare(password, user.passwordHash));
  if (!ok) return res.status(401).json({ error: 'Incorrect email or password' });
  if (user.pendingApproval) return res.status(403).json({ error: 'Your account is waiting for approval from the admin.' });
  if (!user.active) return res.status(403).json({ error: 'Your account is inactive. Please contact the project office.' });

  user.lastLoginAt = new Date();
  await user.save();
  res.json({ token: signToken(user), user: user.toJSON() });
}));

router.get('/me', requireAuth, (req, res) => {
  const { passwordHash, resetCodeHash, ...user } = req.user; // eslint-disable-line no-unused-vars
  res.json(user);
});

/**
 * Update your own profile: name, phone and language. The email (used to sign in), the role and the
 * projects are changed by an admin.
 */
const LANGUAGES = ['english', 'hinglish', 'hindi'];
router.patch('/me', requireAuth, wrap(async (req, res) => {
  const set = {};
  if (req.body.name !== undefined) {
    const name = String(req.body.name).trim();
    if (name.length < 2 || name.length > 80) return res.status(400).json({ error: 'Please enter your full name' });
    set.name = name;
  }
  if (req.body.phone !== undefined) {
    const phone = String(req.body.phone).trim();
    const digits = phone.replace(/\D/g, '');
    if (phone && (!/^\+?[\d\s()-]+$/.test(phone) || digits.length < 7 || digits.length > 15)) return res.status(400).json({ error: 'Please enter a valid phone number' });
    set.phone = phone || undefined;
  }
  if (req.body.language !== undefined) {
    if (!LANGUAGES.includes(req.body.language)) return res.status(400).json({ error: 'Choose English, Hinglish or Hindi' });
    set.language = req.body.language;
  }
  if (!Object.keys(set).length) return res.status(400).json({ error: 'Nothing to update' });
  const unset = set.phone === undefined && 'phone' in set ? { phone: 1 } : null;
  if (unset) delete set.phone;
  const user = await User.findByIdAndUpdate(req.user._id, { $set: set, ...(unset ? { $unset: unset } : {}) }, { new: true, runValidators: true });
  res.json(user.toJSON());
}));

/**
 * Forgot password, step 1 (public): the user asks for a reset. The admins are told at once (and see it on
 * the Engineers page); an admin gives the user a one-time code. The answer is the same whether or not the
 * email has an account, so this cannot be used to find out who has one.
 */
const RESET_COOLDOWN_MS = 2 * 60 * 1000;
router.post('/forgot', wrap(async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  if (!EMAIL_RX.test(email)) return res.status(400).json({ error: 'Please enter a valid email address' });
  const user = await User.findOne({ email, deletedAt: null });
  if (user && !user.pendingApproval && !(user.resetRequestedAt && Date.now() - user.resetRequestedAt.getTime() < RESET_COOLDOWN_MS)) {
    user.resetRequestedAt = new Date();
    await user.save();
    realtime.toAdmins('user:reset', { _id: user._id, name: user.name, email: user.email });
  }
  res.json({ ok: true, message: 'Your admin has been asked for a reset code. When they give it to you, enter it below with your new password.' });
}));

/** Forgot password, step 2 (public): the one-time code from the admin and the new password. */
const RESET_MAX_ATTEMPTS = 5;
router.post('/reset', wrap(async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const code = String(req.body.code || '').replace(/\s/g, '');
  const password = String(req.body.newPassword || '');
  if (!EMAIL_RX.test(email) || !/^\d{6}$/.test(code)) return res.status(400).json({ error: 'Enter your email and the 6-digit code from your admin' });
  if (password.length < 8) return res.status(400).json({ error: 'New password must be at least 8 characters' });
  const user = await User.findOne({ email, deletedAt: null }).select('+resetCodeHash');
  const wrong = () => res.status(400).json({ error: 'This code is wrong or has expired. Ask your admin for a new one.' });
  if (!user || !user.resetCodeHash || !user.resetCodeExpires || user.resetCodeExpires < new Date() || user.resetAttempts >= RESET_MAX_ATTEMPTS) return wrong();
  if (!(await bcrypt.compare(code, user.resetCodeHash))) {
    user.resetAttempts = (user.resetAttempts || 0) + 1;
    await user.save();
    return wrong();
  }
  user.passwordHash = await bcrypt.hash(password, 10);
  user.resetCodeHash = undefined;
  user.resetCodeExpires = undefined;
  user.resetRequestedAt = undefined;
  user.resetAttempts = 0;
  await user.save();
  realtime.toAdmins('user:reset-done', { _id: user._id });
  res.json({ ok: true, message: 'Your password has been changed. Sign in with the new password.' });
}));

router.post('/change-password', requireAuth, wrap(async (req, res) => {
  const { currentPassword, newPassword } = req.body;
  if (!newPassword || String(newPassword).length < 8) return res.status(400).json({ error: 'New password must be at least 8 characters' });
  const user = await User.findById(req.user._id).select('+passwordHash');
  if (!(await bcrypt.compare(String(currentPassword || ''), user.passwordHash))) return res.status(400).json({ error: 'Current password is incorrect' });
  user.passwordHash = await bcrypt.hash(String(newPassword), 10);
  await user.save();
  res.json({ ok: true });
}));

module.exports = router;
