const bcrypt = require('bcryptjs');
const env = require('../config/env');
const { User } = require('../models');

/**
 * Ensure the configured Admin account from backend/.env exists.
 * Mock CRM data (leads, companies, campaigns, etc.) is intentionally disabled.
 */
async function seedDatabaseIfEmpty() {
  if (!env.adminEmail || !env.adminPassword) return;

  const existingAdmin = await User.findOne({ email: env.adminEmail });
  if (existingAdmin) return;

  const passwordHash = await bcrypt.hash(env.adminPassword, 10);
  await User.create({
    name: env.adminName,
    email: env.adminEmail,
    passwordHash,
    role: 'admin',
    active: true,
  });

  console.log(`Seeded Admin user from .env: ${env.adminEmail}`);
}

module.exports = { seedDatabaseIfEmpty };
