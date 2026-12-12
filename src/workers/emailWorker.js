const { EmailJob, Campaign, Lead, EmailEvent, Suppression, Activity } = require('../models');
const { sendEmail } = require('../integrations/emailProvider');
const { checkLeadEligibility, buildUnsubscribeUrl } = require('../services/complianceService');

/**
 * Process a single EmailJob with immediately-before-send suppression & consent check.
 */
async function processEmailJob(jobId) {
  const job = await EmailJob.findById(jobId);
  if (!job || ['sent', 'delivered', 'skipped_suppressed'].includes(job.status)) {
    return { skipped: true };
  }

  const campaign = await Campaign.findById(job.campaignId);
  if (campaign && campaign.status === 'paused') {
    await EmailJob.findByIdAndUpdate(jobId, { status: 'deferred', lastError: 'Campaign paused' });
    return { deferred: true };
  }

  const lead = await Lead.findById(job.leadId);
  if (!lead) {
    await EmailJob.findByIdAndUpdate(jobId, { status: 'failed', lastError: 'Lead not found' });
    return { failed: true };
  }

  // Mandatory: run suppression & eligibility check immediately before sending
  const eligibility = await checkLeadEligibility(lead, campaign || {});
  if (!eligibility.eligible) {
    await EmailJob.findByIdAndUpdate(jobId, {
      status: 'skipped_suppressed',
      lastError: eligibility.reason,
    });
    return { suppressed: true, reason: eligibility.reason };
  }

  await EmailJob.findByIdAndUpdate(jobId, {
    status: 'processing',
    attempts: (job.attempts || 0) + 1,
  });

  try {
    const unsubscribeUrl = buildUnsubscribeUrl(lead);
    const result = await sendEmail({
      to: job.toEmail,
      from: campaign?.senderEmail,
      replyTo: campaign?.replyTo || campaign?.senderEmail,
      subject: job.subject,
      html: job.htmlBody,
      unsubscribeUrl,
    });

    const now = new Date().toISOString();
    await EmailJob.findByIdAndUpdate(jobId, {
      status: result.simulated ? 'delivered' : 'sent',
      providerMessageId: result.messageId,
      sentAt: now,
      lastError: '',
    });

    await EmailEvent.create({
      providerEventId: `evt_${result.messageId}_${Date.now()}`,
      jobId: String(jobId),
      campaignId: String(job.campaignId),
      leadId: String(job.leadId),
      email: job.toEmail,
      eventType: result.simulated ? 'delivered' : 'sent',
      rawPayload: { provider: result.provider, simulated: result.simulated },
    });

    if (lead.leadStatus === 'new') {
      await Lead.findByIdAndUpdate(lead._id, { leadStatus: 'contacted', lastContactedAt: now });
    } else {
      await Lead.findByIdAndUpdate(lead._id, { lastContactedAt: now });
    }

    if (campaign) {
      const nextStats = {
        ...campaign.stats,
        sent: (campaign.stats?.sent || 0) + 1,
        delivered: result.simulated
          ? (campaign.stats?.delivered || 0) + 1
          : campaign.stats?.delivered || 0,
      };
      await Campaign.findByIdAndUpdate(campaign._id, { stats: nextStats });
    }

    await Activity.create({
      leadId: String(lead._id),
      type: 'email',
      title: `Campaign email sent: ${job.subject}`,
      description: `Provider: ${result.provider} (${result.messageId})`,
      completed: true,
    });

    return { ok: true, messageId: result.messageId };
  } catch (err) {
    const attempts = (job.attempts || 0) + 1;
    const isFinal = attempts >= (job.maxAttempts || 3);
    await EmailJob.findByIdAndUpdate(jobId, {
      status: isFinal ? 'failed' : 'deferred',
      lastError: err.message,
    });

    if (isFinal && campaign) {
      await Campaign.findByIdAndUpdate(campaign._id, {
        stats: {
          ...campaign.stats,
          failed: (campaign.stats?.failed || 0) + 1,
        },
      });
    }
    throw err;
  }
}

/**
 * Apply provider webhook event idempotently (delivered, bounced, complaint, rejected, unsubscribe).
 */
async function applyWebhookEvent({ providerEventId, email, eventType, campaignId, jobId, rawPayload = {} }) {
  const existing = await EmailEvent.findOne({ providerEventId });
  if (existing) {
    return { duplicate: true, event: existing };
  }

  const normalized = String(email || '').trim().toLowerCase();
  const lead = normalized ? await Lead.findOne({ normalizedEmail: normalized }) : null;

  const event = await EmailEvent.create({
    providerEventId,
    jobId: jobId ? String(jobId) : '',
    campaignId: campaignId ? String(campaignId) : '',
    leadId: lead ? String(lead._id) : '',
    email: normalized,
    eventType,
    rawPayload,
  });

  if (jobId) {
    const statusMap = {
      delivered: 'delivered',
      deferred: 'deferred',
      bounced: 'bounced',
      hard_bounce: 'bounced',
      complaint: 'complained',
      rejected: 'failed',
    };
    if (statusMap[eventType]) {
      await EmailJob.findByIdAndUpdate(jobId, { status: statusMap[eventType] });
    }
  }

  if (['hard_bounce', 'bounced', 'complaint', 'unsubscribe'].includes(eventType) && normalized) {
    const reasonMap = {
      hard_bounce: 'hard_bounce',
      bounced: 'hard_bounce',
      complaint: 'complaint',
      unsubscribe: 'unsubscribe',
    };
    const alreadySuppressed = await Suppression.findOne({ normalizedEmail: normalized });
    if (!alreadySuppressed) {
      await Suppression.create({
        normalizedEmail: normalized,
        reason: reasonMap[eventType],
        source: 'webhook',
        notes: `Event ${providerEventId}`,
      });
    }
  }

  if (campaignId) {
    const campaign = await Campaign.findById(campaignId);
    if (campaign) {
      const stats = { ...(campaign.stats || {}) };
      if (eventType === 'delivered') stats.delivered = (stats.delivered || 0) + 1;
      if (eventType === 'bounced' || eventType === 'hard_bounce') stats.bounced = (stats.bounced || 0) + 1;
      if (eventType === 'complaint') stats.complained = (stats.complained || 0) + 1;
      if (eventType === 'unsubscribe') stats.unsubscribed = (stats.unsubscribed || 0) + 1;
      await Campaign.findByIdAndUpdate(campaignId, { stats });
    }
  }

  return { duplicate: false, event };
}

module.exports = {
  processEmailJob,
  applyWebhookEvent,
};
