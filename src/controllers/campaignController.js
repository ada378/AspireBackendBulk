const env = require('../config/env');
const {
  EmailTemplate,
  Campaign,
  LeadList,
  Lead,
  EmailJob,
  AutomationFlow,
  Suppression,
} = require('../models');
const { resolveLeadsForList } = require('./crmController');
const {
  checkLeadEligibility,
  renderTemplateHtml,
  isWithinLocalBusinessHours,
  recordConsentEvidence,
} = require('../services/complianceService');
const { enqueueEmailJob } = require('../queues/emailQueue');
const { sendEmail } = require('../integrations/emailProvider');
const { applyWebhookEvent } = require('../workers/emailWorker');
const { verifyUnsubscribeToken } = require('../utils/security');
const { recordAudit } = require('../middleware/auth');

async function getTemplates(req, res) {
  try {
    const templates = await EmailTemplate.find({}, { sort: { createdAt: -1 } });
    return res.json({ templates });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}

async function createTemplate(req, res) {
  try {
    const { name, subject, preheader = '', htmlBody, category = 'B2B Outreach' } = req.body;
    if (!name || !subject || !htmlBody) {
      return res.status(400).json({ error: 'Name, subject, and htmlBody are required' });
    }
    const template = await EmailTemplate.create({ name, subject, preheader, htmlBody, category });
    return res.status(201).json({ template });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}

async function updateTemplate(req, res) {
  try {
    const template = await EmailTemplate.findByIdAndUpdate(req.params.id, req.body);
    if (!template) return res.status(404).json({ error: 'Template not found' });
    return res.json({ template });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}

async function deleteTemplate(req, res) {
  try {
    await EmailTemplate.findByIdAndDelete(req.params.id);
    return res.json({ ok: true });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}

async function getCampaigns(req, res) {
  try {
    const campaigns = await Campaign.find({}, { sort: { createdAt: -1 } });
    return res.json({ campaigns });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}

async function createCampaign(req, res) {
  try {
    const {
      name,
      templateId,
      listId = '',
      subjectOverride = '',
      senderName = env.companyName,
      senderEmail = env.awsSesFromEmail,
      replyTo = env.awsSesFromEmail,
      physicalAddress = env.companyAddress,
      rateLimitPerMinute = 30,
      respectLocalWindow = true,
      allowLegitimateInterest = true,
      scheduledAt = null,
    } = req.body;

    if (!name || !templateId) {
      return res.status(400).json({ error: 'Campaign name and template are required' });
    }

    const campaign = await Campaign.create({
      name,
      templateId,
      listId,
      subjectOverride,
      senderName,
      senderEmail,
      replyTo,
      physicalAddress,
      rateLimitPerMinute: Number(rateLimitPerMinute) || 30,
      respectLocalWindow: Boolean(respectLocalWindow),
      allowLegitimateInterest: Boolean(allowLegitimateInterest),
      scheduledAt,
      status: scheduledAt ? 'scheduled' : 'draft',
    });

    await recordAudit(req, 'campaign.created', 'campaign', campaign._id, { name });
    return res.status(201).json({ campaign });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}

async function activateCampaign(req, res) {
  try {
    const campaign = await Campaign.findById(req.params.id);
    if (!campaign) return res.status(404).json({ error: 'Campaign not found' });

    const template = await EmailTemplate.findById(campaign.templateId);
    if (!template) return res.status(404).json({ error: 'Campaign template not found' });

    let audienceLeads = [];
    if (campaign.listId) {
      const list = await LeadList.findById(campaign.listId);
      if (list) audienceLeads = await resolveLeadsForList(list);
    } else {
      audienceLeads = await Lead.find({});
    }

    let queued = 0;
    let skippedIneligible = 0;
    const skippedReasons = [];

    for (const lead of audienceLeads) {
      const eligibility = await checkLeadEligibility(lead, campaign);
      if (!eligibility.eligible) {
        skippedIneligible += 1;
        skippedReasons.push({ email: lead.normalizedEmail, reason: eligibility.reason });
        continue;
      }

      if (campaign.respectLocalWindow && !isWithinLocalBusinessHours(lead.timezone, 6, 22)) {
        // Still allow queueing in MVP, or track window note
      }

      const idempotencyKey = `${campaign._id}:${lead._id}`;
      const existingJob = await EmailJob.findOne({ idempotencyKey });
      if (existingJob) continue;

      const { subject, html } = renderTemplateHtml(
        template.htmlBody,
        campaign.subjectOverride || template.subject,
        lead,
        campaign
      );

      const job = await EmailJob.create({
        idempotencyKey,
        campaignId: String(campaign._id),
        leadId: String(lead._id),
        toEmail: lead.normalizedEmail,
        subject,
        htmlBody: html,
        status: 'queued',
      });

      await enqueueEmailJob(job);
      queued += 1;
    }

    const updated = await Campaign.findByIdAndUpdate(campaign._id, {
      status: queued > 0 ? 'running' : 'completed',
      stats: {
        ...(campaign.stats || {}),
        totalEligible: queued,
        skippedIneligible,
        queued: (campaign.stats?.queued || 0) + queued,
      },
    });

    await recordAudit(req, 'campaign.activated', 'campaign', campaign._id, { queued, skippedIneligible });
    return res.json({ campaign: updated, queued, skippedIneligible, skippedReasons });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}

async function pauseCampaign(req, res) {
  try {
    const campaign = await Campaign.findByIdAndUpdate(req.params.id, { status: 'paused' });
    if (!campaign) return res.status(404).json({ error: 'Campaign not found' });
    await recordAudit(req, 'campaign.paused', 'campaign', campaign._id);
    return res.json({ campaign });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}

async function getCampaignReport(req, res) {
  try {
    const campaign = await Campaign.findById(req.params.id);
    if (!campaign) return res.status(404).json({ error: 'Campaign not found' });
    const jobs = await EmailJob.find({ campaignId: String(campaign._id) }, { sort: { createdAt: -1 } });
    return res.json({ campaign, jobs });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}

async function testSendCampaign(req, res) {
  try {
    const campaign = await Campaign.findById(req.params.id);
    if (!campaign) return res.status(404).json({ error: 'Campaign not found' });
    const template = await EmailTemplate.findById(campaign.templateId);
    if (!template) return res.status(404).json({ error: 'Template not found' });

    const toEmail = String(req.body.toEmail || req.user?.email || '').trim();
    if (!toEmail) return res.status(400).json({ error: 'Test recipient email is required' });

    const sampleLead = {
      _id: 'test_lead',
      fullName: 'Test Recipient',
      normalizedEmail: toEmail,
      companyName: 'Global Test Corp',
      country: 'USA',
      industry: 'SaaS',
      serviceInterest: 'Custom Web Platform',
    };

    const { subject, html, unsubscribeUrl } = renderTemplateHtml(
      template.htmlBody,
      `[TEST] ${campaign.subjectOverride || template.subject}`,
      sampleLead,
      campaign
    );

    const result = await sendEmail({
      to: toEmail,
      from: campaign.senderEmail,
      replyTo: campaign.replyTo,
      subject,
      html,
      unsubscribeUrl,
    });

    return res.json({ ok: true, result });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}

async function getAutomations(req, res) {
  try {
    const automations = await AutomationFlow.find({}, { sort: { createdAt: -1 } });
    return res.json({ automations });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}

async function createAutomation(req, res) {
  try {
    const flow = await AutomationFlow.create({
      name: req.body.name,
      listId: req.body.listId || '',
      status: req.body.status || 'draft',
      stopOnReply: req.body.stopOnReply !== false,
      stopOnUnsubscribe: req.body.stopOnUnsubscribe !== false,
      stopOnBounce: req.body.stopOnBounce !== false,
      steps: Array.isArray(req.body.steps) ? req.body.steps : [],
    });
    return res.status(201).json({ automation: flow });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}

async function toggleAutomation(req, res) {
  try {
    const flow = await AutomationFlow.findById(req.params.id);
    if (!flow) return res.status(404).json({ error: 'Automation not found' });
    const nextStatus = flow.status === 'active' ? 'paused' : 'active';
    const updated = await AutomationFlow.findByIdAndUpdate(flow._id, { status: nextStatus });
    return res.json({ automation: updated });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}

async function getEmailLogs(req, res) {
  try {
    const status = req.query.status || '';
    const filter = status ? { status } : {};
    const jobs = await EmailJob.find(filter, { sort: { createdAt: -1 } });
    return res.json({ logs: jobs });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}

async function retryEmailJob(req, res) {
  try {
    const job = await EmailJob.findById(req.params.id);
    if (!job) return res.status(404).json({ error: 'Email job not found' });
    const updated = await EmailJob.findByIdAndUpdate(job._id, {
      status: 'queued',
      lastError: '',
    });
    await enqueueEmailJob(updated);
    return res.json({ job: updated });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}

async function handleEmailWebhook(req, res) {
  try {
    const { providerEventId, email, eventType, campaignId, jobId } = req.body;
    if (!providerEventId || !eventType) {
      return res.status(400).json({ error: 'providerEventId and eventType are required' });
    }
    const result = await applyWebhookEvent({
      providerEventId,
      email,
      eventType,
      campaignId,
      jobId,
      rawPayload: req.body,
    });
    return res.json({ ok: true, ...result });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}

async function unsubscribeByToken(req, res) {
  try {
    const token = req.params.token || req.query.token;
    const payload = verifyUnsubscribeToken(token, env.jwtSecret);
    if (!payload || !payload.email) {
      return res.status(400).json({ error: 'Invalid or expired unsubscribe token' });
    }

    const existing = await Suppression.findOne({ normalizedEmail: payload.email });
    if (!existing) {
      await Suppression.create({
        normalizedEmail: payload.email,
        reason: 'unsubscribe',
        source: 'one_click_link',
        notes: `Lead ${payload.leadId}`,
      });
    }

    if (payload.leadId && payload.leadId !== 'test_lead') {
      await Lead.findByIdAndUpdate(payload.leadId, { consentStatus: 'withdrawn' });
      await recordConsentEvidence({
        leadId: payload.leadId,
        normalizedEmail: payload.email,
        source: 'one_click_unsubscribe',
        evidenceReference: 'unsubscribe_link',
        status: 'withdrawn',
        withdrawalAt: new Date().toISOString(),
      });
    }

    return res.json({ ok: true, email: payload.email, message: 'You have been unsubscribed.' });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}

module.exports = {
  getTemplates,
  createTemplate,
  updateTemplate,
  deleteTemplate,
  getCampaigns,
  createCampaign,
  activateCampaign,
  pauseCampaign,
  getCampaignReport,
  testSendCampaign,
  getAutomations,
  createAutomation,
  toggleAutomation,
  getEmailLogs,
  retryEmailJob,
  handleEmailWebhook,
  unsubscribeByToken,
};
