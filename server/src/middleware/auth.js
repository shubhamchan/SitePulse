const jwt = require('jsonwebtoken');
const { User } = require('../models');

const secret = () => process.env.JWT_SECRET || 'dev-only-secret-change-me';

function signToken(user) {
  return jwt.sign({ sub: String(user._id), role: user.role }, secret(), { expiresIn: process.env.JWT_EXPIRES_IN || '7d' });
}

/** Verifies a token and returns the (active, not deleted) user, or throws. */
async function userFromToken(token) {
  if (!token) throw new Error('No token');
  const payload = jwt.verify(token, secret());
  const user = await User.findById(payload.sub).lean();
  if (!user || !user.active || user.deletedAt) throw new Error('User not active');
  return user;
}

async function requireAuth(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  try {
    req.user = await userFromToken(token);
    return next();
  } catch {
    return res.status(401).json({ error: 'Please sign in again' });
  }
}

const requireRole = (...roles) => (req, res, next) =>
  roles.includes(req.user?.role) ? next() : res.status(403).json({ error: 'You do not have permission for this action' });

const isAdmin = (req) => req.user?.role === 'admin';

module.exports = { signToken, userFromToken, requireAuth, requireRole, isAdmin };
