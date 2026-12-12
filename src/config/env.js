const path = require('path');
const dotenv = require('dotenv');

dotenv.config({ path: path.resolve(__dirname, '../../.env') });

const env = {
  port: Number(process.env.PORT) || 5000,
  nodeEnv: process.env.NODE_ENV || 'development',
  mongoUri: (process.env.MONGODB_URI || '').trim(),
  jwtSecret: (process.env.JWT_SECRET || 'dev-local-jwt-secret-change-in-production').trim(),
  redisUrl: (process.env.REDIS_URL || '').trim(),
  awsAccessKeyId: (process.env.AWS_ACCESS_KEY_ID || '').trim(),
  awsSecretAccessKey: (process.env.AWS_SECRET_ACCESS_KEY || '').trim(),
  awsRegion: (process.env.AWS_REGION || 'us-east-1').trim(),
  awsSesFromEmail: (process.env.AWS_SES_FROM_EMAIL || process.env.SMTP_USER || 'aspiremediatechsolution@gmail.com').trim(),
  smtpHost: (process.env.SMTP_HOST || '').trim(),
  smtpPort: Number(process.env.SMTP_PORT) || 587,
  smtpUser: (process.env.SMTP_USER || '').trim(),
  smtpPass: (process.env.SMTP_PASS || '').trim(),
  imapHost: (process.env.IMAP_HOST || '').trim(),
  imapPort: Number(process.env.IMAP_PORT) || 993,
  imapUser: (process.env.IMAP_USER || process.env.SMTP_USER || '').trim(),
  imapPass: (process.env.IMAP_PASS || process.env.SMTP_PASS || '').trim(),
  imapPollSeconds: Number(process.env.IMAP_POLL_SECONDS) || 60,
  companyName: (process.env.COMPANY_NAME || 'Aspire Mediatech Solution').trim(),
  companyAddress: (process.env.COMPANY_ADDRESS || 'Aspire Mediatech Solution, Business Park, India').trim(),
  frontendUrl: (process.env.FRONTEND_URL || 'http://localhost:5173').trim(),
  adminName: (process.env.ADMIN_NAME || 'Aspire Admin').trim(),
  adminEmail: (process.env.ADMIN_EMAIL || '').trim().toLowerCase(),
  adminPassword: (process.env.ADMIN_PASSWORD || '').trim(),
  sesRatePerSecond: Number(process.env.SES_RATE_PER_SECOND) || 5,
};

module.exports = env;
