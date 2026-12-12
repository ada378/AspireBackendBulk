const { ImapFlow } = require('imapflow');
const { simpleParser } = require('mailparser');
const env = require('../config/env');
const { Lead, Conversation, EmailEvent, Campaign, EmailJob } = require('../models');
const { normalizeEmail } = require('../utils/security');

let syncTimer = null;
let syncRunning = false;

function resolveImapHost() {
  if (env.imapHost) return env.imapHost;
  const smtp = String(env.smtpHost || '').toLowerCase();
  if (smtp.includes('gmail')) return 'imap.gmail.com';
  if (smtp.includes('hostinger')) return 'imap.hostinger.com';
  if (smtp.includes('zoho')) return 'imap.zoho.com';
  if (smtp.includes('brevo') || smtp.includes('sendinblue')) return '';
  if (smtp.startsWith('smtp.')) return smtp.replace(/^smtp\./, 'imap.');
  return '';
}

function isImapConfigured() {
  return Boolean(resolveImapHost() && env.imapUser && env.imapPass);
}

/**
 * Extract the top reply text without quoted history lines.
 */
function cleanReplyText(rawText) {
  if (!rawText) return '';
  const lines = String(rawText).split(/\r?\n/);
  const kept = [];
  for (const line of lines) {
    if (/^On .+ wrote:$/i.test(line.trim())) break;
    if (/^From:\s/i.test(line.trim()) && kept.length > 0) break;
    if (line.trim().startsWith('>')) continue;
    kept.push(line);
  }
  return kept.join('\n').trim() || String(rawText).trim().slice(0, 1500);
}

/**
 * Pull recent replies from IMAP inbox and match against existing CRM leads.
 */
async function syncRepliesFromImap() {
  if (!isImapConfigured()) {
    return { configured: false, synced: 0, checked: 0, message: 'IMAP not configured' };
  }
  if (syncRunning) {
    return { configured: true, synced: 0, checked: 0, message: 'Sync already in progress' };
  }

  syncRunning = true;
  const host = resolveImapHost();
  const client = new ImapFlow({
    host,
    port: env.imapPort,
    secure: true,
    auth: { user: env.imapUser, pass: env.imapPass },
    logger: false,
  });

  let checked = 0;
  let synced = 0;

  try {
    await client.connect();
    const lock = await client.getMailboxLock('INBOX');
    try {
      const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
      const uids = await client.search({ since });
      const recentUids = uids.slice(-50);

      for (const uid of recentUids) {
        checked += 1;
        const msg = await client.fetchOne(uid, { source: true, uid: true, envelope: true });
        if (!msg || !msg.source) continue;

        const parsed = await simpleParser(msg.source);
        const fromAddress = normalizeEmail(parsed.from?.value?.[0]?.address || '');
        if (!fromAddress || fromAddress === normalizeEmail(env.imapUser)) continue;

        let lead = await Lead.findOne({ normalizedEmail: fromAddress });
        if (!lead) {
          const subjectLower = String(parsed.subject || '').toLowerCase();
          const isOutreachReply =
            (Boolean(parsed.inReplyTo) && subjectLower.startsWith('re:')) ||
            subjectLower.includes('[test]') ||
            subjectLower.includes('website & digital marketing');
          if (!isOutreachReply) continue;

          const senderName = parsed.from?.value?.[0]?.name || fromAddress.split('@')[0];
          lead = await Lead.create({
            fullName: senderName,
            normalizedEmail: fromAddress,
            country: 'Unknown',
            companyName: '',
            source: 'inbound_email_reply',
            consentStatus: 'granted',
            leadStatus: 'interested',
            tags: ['Auto-Created', 'Inbound-Reply'],
          });
        }

        const eventId = `imap:${parsed.messageId || `uid_${uid}`}`;
        const existingEvent = await EmailEvent.findOne({ providerEventId: eventId });
        if (existingEvent) continue;

        const bodyText = cleanReplyText(parsed.text || '');
        if (!bodyText) continue;

        const sentAt = (parsed.date ? new Date(parsed.date) : new Date()).toISOString();
        const subject = parsed.subject || `Re: Outreach to ${lead.companyName || lead.fullName}`;

        const lastJob = await EmailJob.findOne({ leadId: String(lead._id) });
        const campaignId = lastJob?.campaignId || '';

        let conv = await Conversation.findOne({ leadId: String(lead._id) });
        if (!conv) {
          conv = await Conversation.create({
            leadId: String(lead._id),
            leadName: lead.fullName,
            leadEmail: lead.normalizedEmail,
            country: lead.country,
            campaignId,
            subject,
            status: 'qualified',
            messages: [{ direction: 'inbound', body: bodyText, sentAt }],
            lastMessageAt: sentAt,
          });
        } else {
          await Conversation.findByIdAndUpdate(conv._id, {
            messages: [...(conv.messages || []), { direction: 'inbound', body: bodyText, sentAt }],
            status: 'qualified',
            lastMessageAt: sentAt,
          });
        }

        await EmailEvent.create({
          providerEventId: eventId,
          campaignId,
          leadId: String(lead._id),
          email: fromAddress,
          eventType: 'reply',
          rawPayload: { subject, imapUid: uid },
        });

        if (['new', 'contacted'].includes(lead.leadStatus)) {
          await Lead.findByIdAndUpdate(lead._id, { leadStatus: 'interested' });
        }

        if (campaignId) {
          const camp = await Campaign.findById(campaignId);
          if (camp) {
            await Campaign.findByIdAndUpdate(camp._id, {
              stats: { ...camp.stats, replied: (camp.stats?.replied || 0) + 1 },
            });
          }
        }

        synced += 1;
      }
    } finally {
      lock.release();
    }

    await client.logout();
    return { configured: true, synced, checked, host };
  } catch (err) {
    console.error('IMAP sync error:', err.message);
    try {
      await client.logout();
    } catch {
      // ignore logout error
    }
    return { configured: true, synced, checked, error: err.message };
  } finally {
    syncRunning = false;
  }
}

function startImapReplyPolling() {
  if (!isImapConfigured()) {
    console.log('IMAP reply sync disabled (configure SMTP_HOST/IMAP_HOST to enable)');
    return;
  }
  const host = resolveImapHost();
  const intervalMs = Math.max(30, env.imapPollSeconds) * 1000;
  console.log(`IMAP reply auto-sync enabled (${host}, every ${intervalMs / 1000}s)`);

  // Run first check shortly after boot, then periodically
  setTimeout(() => {
    syncRepliesFromImap().catch(() => {});
  }, 5000);

  if (syncTimer) clearInterval(syncTimer);
  syncTimer = setInterval(() => {
    syncRepliesFromImap().catch(() => {});
  }, intervalMs);
}

module.exports = {
  isImapConfigured,
  syncRepliesFromImap,
  startImapReplyPolling,
};
