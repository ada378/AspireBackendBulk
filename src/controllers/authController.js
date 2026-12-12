const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const env = require('../config/env');
const { User } = require('../models');
const { normalizeEmail } = require('../utils/security');
const { recordAudit } = require('../middleware/auth');

async function login(req, res) {
  try {
    const email = normalizeEmail(req.body.email);
    const password = String(req.body.password || '');
    if (!email || !password) {
      return res.status(400).json({ error: 'Email and password are required' });
    }

    const user = await User.findOne({ email });
    if (!user || !user.active) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    const valid = await bcrypt.compare(password, user.passwordHash);
    if (!valid) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    const token = jwt.sign(
      { id: String(user._id), email: user.email, name: user.name, role: user.role },
      env.jwtSecret,
      { expiresIn: '7d' }
    );

    return res.json({
      token,
      user: { id: user._id, name: user.name, email: user.email, role: user.role },
    });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}

async function register(req, res) {
  try {
    const name = String(req.body.name || '').trim();
    const email = normalizeEmail(req.body.email);
    const password = String(req.body.password || '');
    const role = ['admin', 'marketing', 'sales'].includes(req.body.role) ? req.body.role : 'sales';

    if (!name || !email || password.length < 6) {
      return res.status(400).json({ error: 'Name, valid email, and password (6+ chars) are required' });
    }

    const existing = await User.findOne({ email });
    if (existing) {
      return res.status(409).json({ error: 'Email already registered' });
    }

    const passwordHash = await bcrypt.hash(password, 10);
    const created = await User.create({ name, email, passwordHash, role, active: true });
    await recordAudit(req, 'user.created', 'user', created._id, { email, role });

    return res.status(201).json({
      user: { id: created._id, name: created.name, email: created.email, role: created.role },
    });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}

async function me(req, res) {
  return res.json({ user: req.user });
}

async function listUsers(req, res) {
  try {
    const users = await User.find({}, { sort: { createdAt: -1 } });
    return res.json({
      users: users.map((u) => ({
        _id: u._id,
        name: u.name,
        email: u.email,
        role: u.role,
        active: u.active,
        createdAt: u.createdAt,
      })),
    });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}

module.exports = { login, register, me, listUsers };
