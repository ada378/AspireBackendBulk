const crypto = require('crypto');

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/**
 * Normalize email for consistent deduplication and suppression lookups.
 */
function normalizeEmail(email) {
  if (typeof email !== 'string') return '';
  return email.trim().toLowerCase();
}

function isValidEmail(email) {
  const normalized = normalizeEmail(email);
  return EMAIL_REGEX.test(normalized);
}

/**
 * Prevent CSV formula injection (=, +, -, @, tab, CR) when exporting or storing raw spreadsheet values.
 */
function sanitizeCsvCell(value) {
  if (value === null || value === undefined) return '';
  const str = String(value).trim();
  if (/^[=+\-@\t\r]/.test(str)) {
    return str.replace(/^[=+\-@\t\r]+/, '').trim();
  }
  return str;
}

/**
 * Escape HTML special characters for safe template variable interpolation.
 */
function escapeHtml(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function createUnsubscribeToken(leadId, email, secret) {
  const payload = Buffer.from(JSON.stringify({ leadId: String(leadId), email: normalizeEmail(email) })).toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function verifyUnsubscribeToken(token, secret) {
  if (!token || !token.includes('.')) return null;
  const [payload, sig] = token.split('.');
  const expected = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
  if (sig.length !== expected.length) return null;
  if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
  try {
    return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
}

module.exports = {
  normalizeEmail,
  isValidEmail,
  sanitizeCsvCell,
  escapeHtml,
  createUnsubscribeToken,
  verifyUnsubscribeToken,
};
