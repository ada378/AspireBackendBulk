const env = require('../config/env');
const {
  Lead,
  Campaign,
  EmailJob,
  Conversation,
  Suppression,
  AuditLog,
  ImportLog,
} = require('../models');
const { getActiveProvider } = require('../integrations/emailProvider');
const { isUsingMongo } = require('../models/store');
const { normalizeEmail, isValidEmail } = require('../utils/security');
const { recordAudit } = require('../middleware/auth');

async function getDashboard(req, res) {
  try {
    const [leads, campaigns, jobs, conversations, suppressions] = await Promise.all([
      Lead.find({}),
      Campaign.find({}, { sort: { createdAt: -1 } }),
      EmailJob.find({}),
      Conversation.find({}),
      Suppression.find({}),
    ]);

    const jobsSentCount = jobs.filter((j) => ['sent', 'delivered'].includes(j.status)).length;
    const campaignSentCount = campaigns.reduce((s, c) => s + (c.stats?.sent || 0), 0);
    const sentOrDelivered = Math.max(jobsSentCount, campaignSentCount);

    const wonLeads = leads.filter((l) => l.leadStatus === 'won');
    const pipelineValue = leads
      .filter((l) => !['lost'].includes(l.leadStatus))
      .reduce((sum, l) => sum + (Number(l.dealValue) || 0), 0);

    const byCountry = {};
    leads.forEach((l) => {
      const c = l.country || 'Unknown';
      byCountry[c] = (byCountry[c] || 0) + 1;
    });

    return res.json({
      kpis: {
        totalLeads: leads.length,
        eligibleLeads: leads.filter((l) => ['granted', 'legitimate_interest'].includes(l.consentStatus)).length,
        activeCampaigns: campaigns.filter((c) => ['running', 'scheduled'].includes(c.status)).length,
        totalCampaigns: campaigns.length,
        emailsSent: sentOrDelivered,
        repliesCount: conversations.length,
        wonDeals: wonLeads.length,
        pipelineValue,
        suppressedCount: suppressions.length,
      },
      recentCampaigns: campaigns.slice(0, 5),
      countryBreakdown: Object.entries(byCountry).map(([country, count]) => ({ country, count })),
      provider: getActiveProvider(),
      databaseMode: isUsingMongo() ? 'mongodb' : 'local-dev',
    });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}

async function getAnalytics(req, res) {
  try {
    const [leads, campaigns, imports] = await Promise.all([
      Lead.find({}),
      Campaign.find({}),
      ImportLog.find({}, { sort: { createdAt: -1 } }),
    ]);

    const countryMap = {};
    const serviceMap = {};

    leads.forEach((l) => {
      const c = l.country || 'Other';
      if (!countryMap[c]) {
        countryMap[c] = { country: c, total: 0, eligible: 0, interested: 0, won: 0, pipelineValue: 0 };
      }
      countryMap[c].total += 1;
      if (['granted', 'legitimate_interest'].includes(l.consentStatus)) countryMap[c].eligible += 1;
      if (['interested', 'proposal', 'won'].includes(l.leadStatus)) countryMap[c].interested += 1;
      if (l.leadStatus === 'won') countryMap[c].won += 1;
      countryMap[c].pipelineValue += Number(l.dealValue) || 0;

      const s = l.serviceInterest || 'General B2B';
      if (!serviceMap[s]) serviceMap[s] = { service: s, leads: 0, won: 0, value: 0 };
      serviceMap[s].leads += 1;
      if (l.leadStatus === 'won') serviceMap[s].won += 1;
      serviceMap[s].value += Number(l.dealValue) || 0;
    });

    return res.json({
      byCountry: Object.values(countryMap),
      byService: Object.values(serviceMap),
      campaignPerformance: campaigns.map((c) => ({
        _id: c._id,
        name: c.name,
        status: c.status,
        stats: c.stats || {},
      })),
      recentImports: imports.slice(0, 10),
    });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}

async function getSuppressionList(req, res) {
  try {
    const list = await Suppression.find({}, { sort: { createdAt: -1 } });
    return res.json({ suppressionList: list });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}

async function addSuppression(req, res) {
  try {
    const email = normalizeEmail(req.body.email);
    if (!isValidEmail(email)) return res.status(400).json({ error: 'Valid email is required' });
    const existing = await Suppression.findOne({ normalizedEmail: email });
    if (existing) return res.status(409).json({ error: 'Email already in suppression list' });

    const entry = await Suppression.create({
      normalizedEmail: email,
      reason: req.body.reason || 'manual_block',
      source: 'admin_manual',
      notes: req.body.notes || '',
    });
    await recordAudit(req, 'suppression.added', 'suppression', entry._id, { email });
    return res.status(201).json({ entry });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}

async function removeSuppression(req, res) {
  try {
    await Suppression.findByIdAndDelete(req.params.id);
    await recordAudit(req, 'suppression.removed', 'suppression', req.params.id);
    return res.json({ ok: true });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}

async function getSettings(req, res) {
  return res.json({
    provider: getActiveProvider(),
    databaseMode: isUsingMongo() ? 'mongodb' : 'local-dev',
    queueMode: env.redisUrl ? 'bullmq_redis' : 'in_process_dev',
    companyName: env.companyName,
    companyAddress: env.companyAddress,
    fromEmail: env.awsSesFromEmail,
    awsRegion: env.awsRegion,
    dnsChecklist: [
      { record: 'SPF', status: 'required', hint: 'v=spf1 include:amazonses.com ~all' },
      { record: 'DKIM', status: 'required', hint: 'Add 3 CNAME records from Amazon SES console' },
      { record: 'DMARC', status: 'recommended', hint: 'v=DMARC1; p=quarantine; rua=mailto:dmarc@aspiremediatechsolution.in' },
    ],
  });
}

async function getAuditLogs(req, res) {
  try {
    const logs = await AuditLog.find({}, { sort: { createdAt: -1 }, limit: 100 });
    return res.json({ logs });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}

module.exports = {
  getDashboard,
  getAnalytics,
  getSuppressionList,
  addSuppression,
  removeSuppression,
  getSettings,
  getAuditLogs,
};
