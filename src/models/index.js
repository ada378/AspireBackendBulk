const mongoose = require('mongoose');
const { createModel } = require('./store');

const { Schema } = mongoose;

const userSchema = new Schema(
  {
    name: { type: String, required: true },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    passwordHash: { type: String, required: true },
    role: { type: String, enum: ['admin', 'marketing', 'sales'], default: 'sales' },
    active: { type: Boolean, default: true },
  },
  { timestamps: true }
);

const leadSchema = new Schema(
  {
    fullName: { type: String, required: true, trim: true },
    normalizedEmail: { type: String, required: true, unique: true, lowercase: true, trim: true },
    phone: { type: String, default: '' },
    country: { type: String, default: 'USA', index: true },
    city: { type: String, default: '' },
    timezone: { type: String, default: 'America/New_York' },
    companyId: { type: String, default: null, index: true },
    companyName: { type: String, default: '' },
    website: { type: String, default: '' },
    industry: { type: String, default: '', index: true },
    serviceInterest: { type: String, default: 'Web & App Development' },
    designation: { type: String, default: '' },
    source: { type: String, default: 'manual' },
    consentStatus: {
      type: String,
      enum: ['unknown', 'granted', 'legitimate_interest', 'withdrawn'],
      default: 'unknown',
    },
    leadStatus: {
      type: String,
      enum: ['new', 'contacted', 'interested', 'proposal', 'won', 'lost'],
      default: 'new',
      index: true,
    },
    assignedTo: { type: String, default: '' },
    tags: { type: [String], default: [] },
    dealValue: { type: Number, default: 0 },
    lastContactedAt: { type: Date, default: null },
  },
  { timestamps: true }
);
leadSchema.index({ createdAt: -1 });

const companySchema = new Schema(
  {
    name: { type: String, required: true, trim: true },
    domain: { type: String, default: '', trim: true, lowercase: true },
    website: { type: String, default: '' },
    country: { type: String, default: 'USA', index: true },
    industry: { type: String, default: '' },
    size: { type: String, default: '' },
    notes: { type: String, default: '' },
  },
  { timestamps: true }
);

const leadListSchema = new Schema(
  {
    name: { type: String, required: true, trim: true },
    description: { type: String, default: '' },
    type: { type: String, enum: ['static', 'dynamic'], default: 'dynamic' },
    filters: {
      country: { type: String, default: '' },
      industry: { type: String, default: '' },
      serviceInterest: { type: String, default: '' },
      leadStatus: { type: String, default: '' },
      consentStatus: { type: String, default: '' },
    },
    leadIds: { type: [String], default: [] },
  },
  { timestamps: true }
);

const importSchema = new Schema(
  {
    fileName: { type: String, required: true },
    uploadedBy: { type: String, default: '' },
    totalRows: { type: Number, default: 0 },
    importedCount: { type: Number, default: 0 },
    duplicateCount: { type: Number, default: 0 },
    invalidCount: { type: Number, default: 0 },
    errors: { type: [Schema.Types.Mixed], default: [] },
    listId: { type: String, default: null },
  },
  { timestamps: true, suppressReservedKeysWarning: true }
);

// Append-only consent evidence record (never overwrite prior evidence on re-import)
const consentRecordSchema = new Schema(
  {
    leadId: { type: String, required: true, index: true },
    normalizedEmail: { type: String, required: true, index: true },
    source: { type: String, required: true },
    capturedAt: { type: Date, default: Date.now },
    purpose: { type: String, default: 'B2B Outreach' },
    jurisdiction: { type: String, default: 'International' },
    evidenceReference: { type: String, default: '' },
    status: { type: String, enum: ['granted', 'legitimate_interest', 'withdrawn'], required: true },
    withdrawalAt: { type: Date, default: null },
  },
  { timestamps: true }
);

const suppressionSchema = new Schema(
  {
    normalizedEmail: { type: String, required: true, unique: true, lowercase: true, trim: true },
    reason: { type: String, enum: ['unsubscribe', 'complaint', 'hard_bounce', 'manual_block'], required: true },
    source: { type: String, default: 'system' },
    notes: { type: String, default: '' },
  },
  { timestamps: true }
);

const emailTemplateSchema = new Schema(
  {
    name: { type: String, required: true, trim: true },
    subject: { type: String, required: true },
    preheader: { type: String, default: '' },
    htmlBody: { type: String, required: true },
    category: { type: String, default: 'B2B Outreach' },
  },
  { timestamps: true }
);

const campaignSchema = new Schema(
  {
    name: { type: String, required: true, trim: true },
    templateId: { type: String, required: true },
    listId: { type: String, default: '' },
    subjectOverride: { type: String, default: '' },
    senderName: { type: String, default: 'Aspire Mediatech Solution' },
    senderEmail: { type: String, default: 'aspiremediatechsolution@gmail.com' },
    replyTo: { type: String, default: 'aspiremediatechsolution@gmail.com' },
    physicalAddress: { type: String, default: 'Aspire Mediatech Solution, Business Park, India' },
    status: {
      type: String,
      enum: ['draft', 'scheduled', 'running', 'paused', 'completed'],
      default: 'draft',
    },
    scheduledAt: { type: Date, default: null },
    rateLimitPerMinute: { type: Number, default: 30 },
    respectLocalWindow: { type: Boolean, default: true },
    allowLegitimateInterest: { type: Boolean, default: true },
    stats: {
      totalEligible: { type: Number, default: 0 },
      skippedIneligible: { type: Number, default: 0 },
      queued: { type: Number, default: 0 },
      sent: { type: Number, default: 0 },
      delivered: { type: Number, default: 0 },
      bounced: { type: Number, default: 0 },
      complained: { type: Number, default: 0 },
      failed: { type: Number, default: 0 },
      unsubscribed: { type: Number, default: 0 },
      replied: { type: Number, default: 0 },
    },
  },
  { timestamps: true }
);

const automationFlowSchema = new Schema(
  {
    name: { type: String, required: true },
    listId: { type: String, default: '' },
    status: { type: String, enum: ['active', 'paused', 'draft'], default: 'draft' },
    stopOnReply: { type: Boolean, default: true },
    stopOnUnsubscribe: { type: Boolean, default: true },
    stopOnBounce: { type: Boolean, default: true },
    steps: {
      type: [
        {
          stepOrder: Number,
          delayDays: Number,
          templateId: String,
          subject: String,
        },
      ],
      default: [],
    },
    enrolledCount: { type: Number, default: 0 },
    stoppedCount: { type: Number, default: 0 },
  },
  { timestamps: true }
);

const emailJobSchema = new Schema(
  {
    idempotencyKey: { type: String, required: true, unique: true },
    campaignId: { type: String, required: true, index: true },
    leadId: { type: String, required: true, index: true },
    toEmail: { type: String, required: true },
    subject: { type: String, required: true },
    htmlBody: { type: String, required: true },
    status: {
      type: String,
      enum: ['queued', 'processing', 'sent', 'delivered', 'deferred', 'bounced', 'complained', 'failed', 'skipped_suppressed'],
      default: 'queued',
      index: true,
    },
    attempts: { type: Number, default: 0 },
    maxAttempts: { type: Number, default: 3 },
    providerMessageId: { type: String, default: '' },
    lastError: { type: String, default: '' },
    sentAt: { type: Date, default: null },
  },
  { timestamps: true }
);

const emailEventSchema = new Schema(
  {
    providerEventId: { type: String, required: true, unique: true },
    jobId: { type: String, default: '' },
    campaignId: { type: String, default: '' },
    leadId: { type: String, default: '' },
    email: { type: String, required: true },
    eventType: {
      type: String,
      enum: ['sent', 'delivered', 'deferred', 'bounced', 'hard_bounce', 'complaint', 'rejected', 'unsubscribe', 'reply'],
      required: true,
    },
    rawPayload: { type: Schema.Types.Mixed, default: {} },
  },
  { timestamps: true }
);

const conversationSchema = new Schema(
  {
    leadId: { type: String, required: true, index: true },
    leadName: { type: String, default: '' },
    leadEmail: { type: String, required: true },
    country: { type: String, default: '' },
    campaignId: { type: String, default: '' },
    subject: { type: String, required: true },
    status: { type: String, enum: ['open', 'qualified', 'closed'], default: 'open' },
    messages: {
      type: [
        {
          direction: { type: String, enum: ['inbound', 'outbound'], required: true },
          body: { type: String, required: true },
          sentAt: { type: Date, default: Date.now },
        },
      ],
      default: [],
    },
    lastMessageAt: { type: Date, default: Date.now },
  },
  { timestamps: true }
);

const activitySchema = new Schema(
  {
    leadId: { type: String, required: true, index: true },
    type: { type: String, enum: ['note', 'call', 'email', 'meeting', 'stage_change'], default: 'note' },
    title: { type: String, required: true },
    description: { type: String, default: '' },
    dueAt: { type: Date, default: null },
    completed: { type: Boolean, default: false },
    createdBy: { type: String, default: 'Admin' },
  },
  { timestamps: true }
);

const auditLogSchema = new Schema(
  {
    actorId: { type: String, default: '' },
    actorEmail: { type: String, default: '' },
    action: { type: String, required: true },
    targetType: { type: String, default: '' },
    targetId: { type: String, default: '' },
    details: { type: Schema.Types.Mixed, default: {} },
  },
  { timestamps: true }
);

module.exports = {
  User: createModel('User', 'users', userSchema, { role: 'sales', active: true }),
  Lead: createModel('Lead', 'leads', leadSchema, { consentStatus: 'unknown', leadStatus: 'new', tags: [], dealValue: 0 }),
  Company: createModel('Company', 'companies', companySchema),
  LeadList: createModel('LeadList', 'lead_lists', leadListSchema, { type: 'dynamic', filters: {}, leadIds: [] }),
  ImportLog: createModel('ImportLog', 'imports', importSchema, { errors: [] }),
  ConsentRecord: createModel('ConsentRecord', 'consent_records', consentRecordSchema),
  Suppression: createModel('Suppression', 'suppression_list', suppressionSchema),
  EmailTemplate: createModel('EmailTemplate', 'email_templates', emailTemplateSchema),
  Campaign: createModel('Campaign', 'campaigns', campaignSchema, {
    status: 'draft',
    rateLimitPerMinute: 30,
    respectLocalWindow: true,
    allowLegitimateInterest: true,
    stats: {
      totalEligible: 0,
      skippedIneligible: 0,
      queued: 0,
      sent: 0,
      delivered: 0,
      bounced: 0,
      complained: 0,
      failed: 0,
      unsubscribed: 0,
      replied: 0,
    },
  }),
  AutomationFlow: createModel('AutomationFlow', 'automation_flows', automationFlowSchema, {
    status: 'draft',
    stopOnReply: true,
    stopOnUnsubscribe: true,
    stopOnBounce: true,
    steps: [],
    enrolledCount: 0,
    stoppedCount: 0,
  }),
  EmailJob: createModel('EmailJob', 'email_jobs', emailJobSchema, { attempts: 0, maxAttempts: 3 }),
  EmailEvent: createModel('EmailEvent', 'email_events', emailEventSchema),
  Conversation: createModel('Conversation', 'conversations', conversationSchema, { status: 'open', messages: [] }),
  Activity: createModel('Activity', 'activities', activitySchema, { completed: false }),
  AuditLog: createModel('AuditLog', 'audit_logs', auditLogSchema),
};
