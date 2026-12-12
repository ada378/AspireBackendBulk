const express = require('express');
const multer = require('multer');
const { authenticate, requireRole } = require('../middleware/auth');
const authCtrl = require('../controllers/authController');
const leadCtrl = require('../controllers/leadController');
const crmCtrl = require('../controllers/crmController');
const campCtrl = require('../controllers/campaignController');
const dashCtrl = require('../controllers/dashboardController');

const router = express.Router();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const ok = /\.(csv|xlsx|xls)$/i.test(file.originalname || '');
    cb(ok ? null : new Error('Only CSV and XLSX files are allowed'), ok);
  },
});

// Public routes
router.get('/health', (req, res) => res.json({ ok: true, service: 'aspire-leadflow-crm' }));
router.post('/auth/login', authCtrl.login);
router.post('/webhooks/email', campCtrl.handleEmailWebhook);
router.get('/unsubscribe/:token', campCtrl.unsubscribeByToken);
router.post('/unsubscribe/:token', campCtrl.unsubscribeByToken);

// Protected routes
router.use(authenticate);

router.get('/auth/me', authCtrl.me);
router.get('/users', requireRole('admin'), authCtrl.listUsers);
router.post('/users', requireRole('admin'), authCtrl.register);

router.get('/dashboard', dashCtrl.getDashboard);
router.get('/analytics', dashCtrl.getAnalytics);

// Leads & Import
router.get('/leads', leadCtrl.getLeads);
router.post('/leads', leadCtrl.createLead);
router.put('/leads/:id', leadCtrl.updateLead);
router.delete('/leads/:id', requireRole('admin', 'marketing'), leadCtrl.deleteLead);
router.get('/leads/:id/consent', leadCtrl.getLeadConsent);
router.post('/leads/import', upload.single('file'), leadCtrl.importLeads);

// Lists & Companies
router.get('/lists', crmCtrl.getLists);
router.post('/lists', crmCtrl.createList);
router.delete('/lists/:id', crmCtrl.deleteList);
router.get('/companies', crmCtrl.getCompanies);
router.post('/companies', crmCtrl.createCompany);

// Templates, Campaigns, Automations & Email Logs
router.get('/templates', campCtrl.getTemplates);
router.post('/templates', campCtrl.createTemplate);
router.put('/templates/:id', campCtrl.updateTemplate);
router.delete('/templates/:id', campCtrl.deleteTemplate);

router.get('/campaigns', campCtrl.getCampaigns);
router.post('/campaigns', campCtrl.createCampaign);
router.post('/campaigns/:id/activate', campCtrl.activateCampaign);
router.post('/campaigns/:id/pause', campCtrl.pauseCampaign);
router.get('/campaigns/:id/report', campCtrl.getCampaignReport);
router.post('/campaigns/:id/test-send', campCtrl.testSendCampaign);

router.get('/automations', campCtrl.getAutomations);
router.post('/automations', campCtrl.createAutomation);
router.post('/automations/:id/toggle', campCtrl.toggleAutomation);

router.get('/email-logs', campCtrl.getEmailLogs);
router.post('/email-logs/:id/retry', campCtrl.retryEmailJob);

// Inbox, Pipeline & Activities
router.get('/conversations', crmCtrl.getConversations);
router.post('/conversations/:id/reply', crmCtrl.replyConversation);
router.post('/conversations/sync', crmCtrl.syncInboundReply);
router.post('/conversations/imap-sync', crmCtrl.triggerImapSync);

router.get('/pipeline', crmCtrl.getPipeline);
router.put('/pipeline/:leadId/stage', crmCtrl.updatePipelineStage);

router.get('/activities', crmCtrl.getActivities);
router.post('/activities', crmCtrl.createActivity);

// Suppression, Settings & Audit
router.get('/suppression', dashCtrl.getSuppressionList);
router.post('/suppression', dashCtrl.addSuppression);
router.delete('/suppression/:id', dashCtrl.removeSuppression);
router.get('/settings', dashCtrl.getSettings);
router.get('/audit-logs', requireRole('admin'), dashCtrl.getAuditLogs);

module.exports = router;
