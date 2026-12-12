const jwt = require('jsonwebtoken');
const env = require('../config/env');
const { AuditLog } = require('../models');

function authenticate(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) {
    return res.status(401).json({ error: 'Authentication required' });
  }
  try {
    const decoded = jwt.verify(token, env.jwtSecret);
    req.user = decoded;
    return next();
  } catch {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
}

function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user || !roles.includes(req.user.role)) {
      return res.status(403).json({ error: 'Insufficient permissions' });
    }
    return next();
  };
}

async function recordAudit(req, action, targetType, targetId, details = {}) {
  try {
    await AuditLog.create({
      actorId: req.user?.id || 'system',
      actorEmail: req.user?.email || 'system',
      action,
      targetType,
      targetId: String(targetId || ''),
      details,
    });
  } catch (err) {
    console.error('Audit log write failed:', err.message);
  }
}

module.exports = { authenticate, requireRole, recordAudit };
