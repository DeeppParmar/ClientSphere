import { config } from './config.js';
import { createApp } from './app.js';
import { runMigrations } from './db/migrate.js';
import { seedDatabase } from './db/seed.js';
import { closePool } from './db/pool.js';
import { logger } from './lib/logger.js';
import { closeQueue, initQueue } from './services/queue.js';
import { processOutboxBatch } from './services/automationEngine.js';

async function main() {
  await runMigrations();
  await seedDatabase();
  await initQueue();

  const app = createApp();
  const server = app.listen(config.port, '0.0.0.0', () => {
    logger.info({ port: config.port }, 'ClientSphere API listening');
  });

  // Periodic background outbox sweep (for local mode without separate worker process)
  const sweepTimer = setInterval(() => {
    processOutboxBatch(25).catch((err) => logger.error({ err }, 'Outbox sweep error'));
  }, 5000);

  const shutdown = async (signal: string) => {
    logger.info({ signal }, 'Shutting down ClientSphere API gracefully');
    clearInterval(sweepTimer);
    server.close(async () => {
      await closeQueue();
      await closePool();
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 10000).unref();
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch((err) => {
  logger.error({ err }, 'Fatal API startup error');
  process.exit(1);
});
