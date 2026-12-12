const env = require('../config/env');
const { processEmailJob } = require('../workers/emailWorker');
const { Campaign, EmailJob } = require('../models');

let bullQueue = null;
let bullWorker = null;
const localPending = [];
let localRunning = false;

function initEmailQueue() {
  if (env.redisUrl) {
    try {
      const IORedis = require('ioredis');
      const { Queue, Worker } = require('bullmq');
      const connection = new IORedis(env.redisUrl, { maxRetriesPerRequest: null });

      bullQueue = new Queue('aspire-email-queue', {
        connection,
        defaultJobOptions: {
          attempts: 3,
          backoff: { type: 'exponential', delay: 5000 },
          removeOnComplete: 500,
          removeOnFail: 500,
        },
      });

      bullWorker = new Worker(
        'aspire-email-queue',
        async (job) => {
          return processEmailJob(job.data.emailJobId);
        },
        {
          connection,
          limiter: {
            max: env.sesRatePerSecond,
            duration: 1000,
          },
        }
      );

      bullWorker.on('failed', (job, err) => {
        console.error(`BullMQ job ${job?.id} failed:`, err.message);
      });

      console.log('BullMQ + Redis email worker initialized');
      return { mode: 'bullmq' };
    } catch (err) {
      console.warn('Redis/BullMQ init failed, falling back to in-process queue:', err.message);
    }
  }

  console.log('Using in-process rate-limited email queue worker (set REDIS_URL in backend/.env for BullMQ)');
  return { mode: 'in-process' };
}

async function runLocalLoop() {
  if (localRunning) return;
  localRunning = true;
  try {
    while (localPending.length > 0) {
      const { emailJobId, campaignId } = localPending.shift();
      try {
        await processEmailJob(emailJobId);
      } catch (err) {
        console.error('In-process email job error:', err.message);
      }
      if (campaignId) {
        const remaining = await EmailJob.countDocuments({
          campaignId: String(campaignId),
          status: 'queued',
        });
        if (remaining === 0) {
          const camp = await Campaign.findById(campaignId);
          if (camp && camp.status === 'running') {
            await Campaign.findByIdAndUpdate(campaignId, { status: 'completed' });
          }
        }
      }
      // Gentle rate-limit pacing in local mode
      await new Promise((r) => setTimeout(r, 120));
    }
  } finally {
    localRunning = false;
  }
}

async function enqueueEmailJob(emailJob) {
  if (bullQueue) {
    await bullQueue.add(
      'send-email',
      { emailJobId: String(emailJob._id), campaignId: String(emailJob.campaignId) },
      { jobId: emailJob.idempotencyKey }
    );
    return;
  }

  localPending.push({
    emailJobId: String(emailJob._id),
    campaignId: String(emailJob.campaignId),
  });
  setImmediate(runLocalLoop);
}

module.exports = {
  initEmailQueue,
  enqueueEmailJob,
};
