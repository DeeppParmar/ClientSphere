import { Worker } from 'bullmq';
import { config } from './config.js';
import { closePool } from './db/pool.js';
import { logger } from './lib/logger.js';
import { processImportCommit } from './services/importProcessor.js';
import { processOutboxBatch } from './services/automationEngine.js';

async function main() {
  if (!config.redisUrl) {
    logger.error('REDIS_URL is required for worker');
    process.exit(1);
  }

  const worker = new Worker(
    'clientsphere-jobs',
    async (job) => {
      if (job.name === 'import_commit') {
        const { orgId, importId, actorId } = job.data;
        await processImportCommit(orgId, importId, actorId);
      } else if (job.name === 'outbox_sweep') {
        await processOutboxBatch(50);
      }
    },
    { connection: { url: config.redisUrl } }
  );

  const pollTimer = setInterval(() => {
    processOutboxBatch(50).catch((err) => logger.error({ err }, 'Worker outbox sweep failed'));
  }, 3000);

  logger.info('ClientSphere BullMQ worker started');

  const shutdown = async (signal: string) => {
    logger.info({ signal }, 'Shutting down worker');
    clearInterval(pollTimer);
    await worker.close();
    await closePool();
    process.exit(0);
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch((err) => {
  logger.error({ err }, 'Worker crashed');
  process.exit(1);
});
