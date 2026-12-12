const { Company, LeadList, Lead, Conversation, Activity, Campaign } = require('../models');
const { sanitizeCsvCell } = require('../utils/security');
const { syncRepliesFromImap } = require('../services/imapSyncService');

async function getCompanies(req, res) {
  try {
    const companies = await Company.find({}, { sort: { createdAt: -1 } });
    const leads = await Lead.find({});
    const enriched = companies.map((c) => ({
      ...c,
      contactCount: leads.filter(
        (l) => String(l.companyId) === String(c._id) || (l.companyName && l.companyName === c.name)
      ).length,
    }));
    return res.json({ companies: enriched });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}

async function createCompany(req, res) {
  try {
    const name = sanitizeCsvCell(req.body.name || '');
    if (!name) return res.status(400).json({ error: 'Company name is required' });
    const company = await Company.create({
      name,
      domain: sanitizeCsvCell(req.body.domain || ''),
      website: sanitizeCsvCell(req.body.website || ''),
      country: sanitizeCsvCell(req.body.country || 'USA'),
      industry: sanitizeCsvCell(req.body.industry || ''),
      size: sanitizeCsvCell(req.body.size || ''),
      notes: sanitizeCsvCell(req.body.notes || ''),
    });
    return res.status(201).json({ company });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}

async function resolveLeadsForList(list) {
  const allLeads = await Lead.find({});
  if (list.type === 'static' && Array.isArray(list.leadIds) && list.leadIds.length > 0) {
    const idSet = new Set(list.leadIds.map(String));
    return allLeads.filter((l) => idSet.has(String(l._id)));
  }
  const f = list.filters || {};
  return allLeads.filter((l) => {
    if (f.country && String(l.country || '').toLowerCase() !== String(f.country).toLowerCase()) return false;
    if (f.industry && String(l.industry || '').toLowerCase() !== String(f.industry).toLowerCase()) return false;
    if (f.serviceInterest && String(l.serviceInterest || '').toLowerCase() !== String(f.serviceInterest).toLowerCase()) return false;
    if (f.leadStatus && l.leadStatus !== f.leadStatus) return false;
    if (f.consentStatus && l.consentStatus !== f.consentStatus) return false;
    return true;
  });
}

async function getLists(req, res) {
  try {
    const lists = await LeadList.find({}, { sort: { createdAt: -1 } });
    const withCounts = [];
    for (const list of lists) {
      const matched = await resolveLeadsForList(list);
      withCounts.push({ ...list, memberCount: matched.length });
    }
    return res.json({ lists: withCounts });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}

async function createList(req, res) {
  try {
    const name = sanitizeCsvCell(req.body.name || '');
    if (!name) return res.status(400).json({ error: 'List name is required' });
    const list = await LeadList.create({
      name,
      description: sanitizeCsvCell(req.body.description || ''),
      type: req.body.type === 'static' ? 'static' : 'dynamic',
      filters: req.body.filters || {},
      leadIds: Array.isArray(req.body.leadIds) ? req.body.leadIds : [],
    });
    const matched = await resolveLeadsForList(list);
    return res.status(201).json({ list: { ...list, memberCount: matched.length } });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}

async function deleteList(req, res) {
  try {
    await LeadList.findByIdAndDelete(req.params.id);
    return res.json({ ok: true });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}

async function getPipeline(req, res) {
  try {
    const leads = await Lead.find({}, { sort: { updatedAt: -1 } });
    const stages = ['new', 'contacted', 'interested', 'proposal', 'won', 'lost'];
    const grouped = stages.reduce((acc, s) => {
      acc[s] = leads.filter((l) => (l.leadStatus || 'new') === s);
      return acc;
    }, {});
    return res.json({ stages, pipeline: grouped });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}

async function updatePipelineStage(req, res) {
  try {
    const { stage } = req.body;
    const valid = ['new', 'contacted', 'interested', 'proposal', 'won', 'lost'];
    if (!valid.includes(stage)) {
      return res.status(400).json({ error: 'Invalid pipeline stage' });
    }
    const lead = await Lead.findByIdAndUpdate(req.params.leadId, { leadStatus: stage });
    if (!lead) return res.status(404).json({ error: 'Lead not found' });

    await Activity.create({
      leadId: String(lead._id),
      type: 'stage_change',
      title: `Moved to ${stage.toUpperCase()}`,
      description: `Updated by ${req.user?.name || 'Admin'}`,
      completed: true,
      createdBy: req.user?.name || 'Admin',
    });

    return res.json({ lead });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}

async function getActivities(req, res) {
  try {
    const filter = req.query.leadId ? { leadId: String(req.query.leadId) } : {};
    const activities = await Activity.find(filter, { sort: { createdAt: -1 } });
    return res.json({ activities });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}

async function createActivity(req, res) {
  try {
    const activity = await Activity.create({
      leadId: String(req.body.leadId),
      type: req.body.type || 'note',
      title: sanitizeCsvCell(req.body.title || 'Follow-up'),
      description: sanitizeCsvCell(req.body.description || ''),
      dueAt: req.body.dueAt || null,
      completed: Boolean(req.body.completed),
      createdBy: req.user?.name || 'Admin',
    });
    return res.status(201).json({ activity });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}

async function getConversations(req, res) {
  try {
    const conversations = await Conversation.find({}, { sort: { lastMessageAt: -1 } });
    return res.json({ conversations });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}

async function replyConversation(req, res) {
  try {
    const conv = await Conversation.findById(req.params.id);
    if (!conv) return res.status(404).json({ error: 'Conversation not found' });
    const body = String(req.body.body || '').trim();
    if (!body) return res.status(400).json({ error: 'Reply message is required' });

    const nextMessages = [
      ...(conv.messages || []),
      { direction: 'outbound', body, sentAt: new Date().toISOString() },
    ];
    const updated = await Conversation.findByIdAndUpdate(conv._id, {
      messages: nextMessages,
      lastMessageAt: new Date().toISOString(),
      ...(req.body.status ? { status: req.body.status } : {}),
    });

    return res.json({ conversation: updated });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}

/**
 * Sync or simulate an inbound reply from a foreign lead (auto-stops sequences & updates pipeline).
 */
async function syncInboundReply(req, res) {
  try {
    const email = String(req.body.email || '').trim().toLowerCase();
    const body = String(req.body.body || '').trim();
    const lead = await Lead.findOne({ normalizedEmail: email });
    if (!lead) return res.status(404).json({ error: 'Lead not found for reply email' });

    let conv = await Conversation.findOne({ leadId: String(lead._id) });
    if (!conv) {
      conv = await Conversation.create({
        leadId: String(lead._id),
        leadName: lead.fullName,
        leadEmail: lead.normalizedEmail,
        country: lead.country,
        campaignId: req.body.campaignId || '',
        subject: req.body.subject || `Re: Outreach to ${lead.companyName || lead.fullName}`,
        status: 'open',
        messages: [],
      });
    }

    const nextMessages = [
      ...(conv.messages || []),
      { direction: 'inbound', body, sentAt: new Date().toISOString() },
    ];

    const updated = await Conversation.findByIdAndUpdate(conv._id, {
      messages: nextMessages,
      status: 'qualified',
      lastMessageAt: new Date().toISOString(),
    });

    // Move interested lead into pipeline & increment campaign reply count
    if (['new', 'contacted'].includes(lead.leadStatus)) {
      await Lead.findByIdAndUpdate(lead._id, { leadStatus: 'interested' });
    }
    if (conv.campaignId) {
      const camp = await Campaign.findById(conv.campaignId);
      if (camp) {
        await Campaign.findByIdAndUpdate(camp._id, {
          stats: { ...camp.stats, replied: (camp.stats?.replied || 0) + 1 },
        });
      }
    }

    return res.status(201).json({ conversation: updated });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}

async function triggerImapSync(req, res) {
  try {
    const result = await syncRepliesFromImap();
    return res.json(result);
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}

module.exports = {
  getCompanies,
  createCompany,
  resolveLeadsForList,
  getLists,
  createList,
  deleteList,
  getPipeline,
  updatePipelineStage,
  getActivities,
  createActivity,
  getConversations,
  replyConversation,
  syncInboundReply,
  triggerImapSync,
};
