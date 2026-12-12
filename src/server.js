const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const env = require('./config/env');
const { connectDatabase } = require('./config/db');
const { initEmailQueue } = require('./queues/emailQueue');
const { seedDatabaseIfEmpty } = require('./utils/seed');
const { startImapReplyPolling } = require('./services/imapSyncService');
const apiRoutes = require('./routes/api');

async function createApp() {
  await connectDatabase();
  await seedDatabaseIfEmpty();
  initEmailQueue();

  const app = express();
  app.use(helmet());
  const allowedOrigins = (env.frontendUrl || '')
    .split(',')
    .map((o) => o.trim().replace(/\/$/, ''))
    .filter(Boolean);

  app.use(
    cors({
      origin: (origin, callback) => {
        if (!origin) return callback(null, true);
        const normalized = origin.replace(/\/$/, '');
        if (
          allowedOrigins.includes(normalized) ||
          normalized === 'http://localhost:5173' ||
          /^https:\/\/[a-z0-9-]+\.vercel\.app$/i.test(normalized)
        ) {
          return callback(null, true);
        }
        return callback(new Error(`CORS blocked for origin: ${origin}`));
      },
      credentials: true,
    })
  );
  app.use(express.json({ limit: '5mb' }));
  app.use(
    '/api',
    rateLimit({
      windowMs: 60 * 1000,
      max: 300,
      standardHeaders: true,
      legacyHeaders: false,
    })
  );

  app.use('/api', apiRoutes);

  app.use((err, req, res, next) => {
    console.error(err);
    res.status(err.status || 500).json({ error: err.message || 'Internal server error' });
  });

  return app;
}

if (require.main === module) {
  createApp()
    .then((app) => {
      app.listen(env.port, () => {
        console.log(`Aspire LeadFlow CRM Backend running on http://localhost:${env.port}`);
        startImapReplyPolling();
      });
    })
    .catch((err) => {
      console.error('Fatal startup error:', err);
      process.exit(1);
    });
}

module.exports = { createApp };
