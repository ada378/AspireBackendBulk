const env = require('../config/env');
const { Suppression, ConsentRecord } = require('../models');
const { normalizeEmail, escapeHtml, createUnsubscribeToken } = require('../utils/security');

const COUNTRY_TIMEZONES = {
  USA: 'America/New_York',
  'United States': 'America/New_York',
  Canada: 'America/Toronto',
  UK: 'Europe/London',
  'United Kingdom': 'Europe/London',
  Germany: 'Europe/Berlin',
  France: 'Europe/Paris',
  Netherlands: 'Europe/Amsterdam',
  Spain: 'Europe/Madrid',
  Italy: 'Europe/Rome',
  UAE: 'Asia/Dubai',
  'Saudi Arabia': 'Asia/Riyadh',
  Singapore: 'Asia/Singapore',
  Australia: 'Australia/Sydney',
  Japan: 'Asia/Tokyo',
  India: 'Asia/Kolkata',
};

function inferTimezone(country) {
  if (!country) return 'UTC';
  const match = Object.keys(COUNTRY_TIMEZONES).find(
    (k) => k.toLowerCase() === String(country).trim().toLowerCase()
  );
  return match ? COUNTRY_TIMEZONES[match] : 'UTC';
}

function isWithinLocalBusinessHours(timezone, startHour = 8, endHour = 20) {
  try {
    const now = new Date();
    const hourStr = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone || 'UTC',
      hour: 'numeric',
      hour12: false,
    }).format(now);
    const hour = Number(hourStr);
    return hour >= startHour && hour < endHour;
  } catch {
    return true;
  }
}

/**
 * Check whether a lead is eligible to receive a campaign email.
 * Runs suppression lookup + consent/legal basis verification.
 */
async function checkLeadEligibility(lead, campaign = {}) {
  const email = normalizeEmail(lead.normalizedEmail || lead.email);
  if (!email) {
    return { eligible: false, reason: 'invalid_email' };
  }

  const suppressed = await Suppression.findOne({ normalizedEmail: email });
  if (suppressed) {
    return { eligible: false, reason: `suppressed:${suppressed.reason}` };
  }

  if (lead.consentStatus === 'withdrawn') {
    return { eligible: false, reason: 'consent_withdrawn' };
  }

  const allowedConsent = ['granted'];
  if (campaign.allowLegitimateInterest !== false) {
    allowedConsent.push('legitimate_interest');
  }

  if (!allowedConsent.includes(lead.consentStatus)) {
    return { eligible: false, reason: `ineligible_consent:${lead.consentStatus || 'unknown'}` };
  }

  return { eligible: true, reason: 'ok' };
}

/**
 * Append-only consent evidence logger. Never overwrites prior consent records.
 */
async function recordConsentEvidence({
  leadId,
  normalizedEmail,
  source,
  purpose = 'International B2B Outreach',
  jurisdiction = 'International',
  evidenceReference = '',
  status,
  withdrawalAt = null,
}) {
  if (!['granted', 'legitimate_interest', 'withdrawn'].includes(status)) {
    return null;
  }
  return ConsentRecord.create({
    leadId: String(leadId),
    normalizedEmail: normalizeEmail(normalizedEmail),
    source: source || 'crm_import',
    capturedAt: new Date().toISOString(),
    purpose,
    jurisdiction,
    evidenceReference,
    status,
    withdrawalAt,
  });
}

function buildUnsubscribeUrl(lead) {
  const token = createUnsubscribeToken(lead._id, lead.normalizedEmail, env.jwtSecret);
  return `${env.frontendUrl.replace(/\/$/, '')}/unsubscribe?token=${encodeURIComponent(token)}`;
}

function renderTemplateHtml(templateHtml, subjectTemplate, lead, campaign = {}) {
  const unsubscribeUrl = buildUnsubscribeUrl(lead);
  const fullName = lead.fullName || 'there';
  const firstName = fullName.split(' ')[0] || 'there';

  const vars = {
    fullName: escapeHtml(fullName),
    firstName: escapeHtml(firstName),
    email: escapeHtml(lead.normalizedEmail || ''),
    companyName: escapeHtml(lead.companyName || 'your company'),
    country: escapeHtml(lead.country || ''),
    industry: escapeHtml(lead.industry || ''),
    serviceInterest: escapeHtml(lead.serviceInterest || 'digital solutions'),
    designation: escapeHtml(lead.designation || ''),
    senderName: escapeHtml(campaign.senderName || env.companyName),
    physicalAddress: escapeHtml(campaign.physicalAddress || env.companyAddress),
    unsubscribeUrl,
  };

  let html = String(templateHtml || '');
  let subject = String(subjectTemplate || '');

  Object.entries(vars).forEach(([key, val]) => {
    const pattern = new RegExp(`{{\\s*${key}\\s*}}`, 'g');
    html = html.replace(pattern, val);
    subject = subject.replace(pattern, key === 'unsubscribeUrl' ? val : String(val).replace(/&amp;/g, '&'));
  });

  if (!html.includes(unsubscribeUrl)) {
    html += `
      <hr style="border:none;border-top:1px solid #e2e8f0;margin:28px 0 16px;" />
      <p style="font-family:Inter,Arial,sans-serif;font-size:12px;color:#64748b;line-height:1.5;">
        Sent by ${vars.senderName} • ${vars.physicalAddress}<br/>
        Don't want to receive these emails? <a href="${unsubscribeUrl}" style="color:#2563eb;">Unsubscribe</a>.
      </p>
    `;
  }

  return { subject, html, unsubscribeUrl };
}

module.exports = {
  inferTimezone,
  isWithinLocalBusinessHours,
  checkLeadEligibility,
  recordConsentEvidence,
  buildUnsubscribeUrl,
  renderTemplateHtml,
};
