import { Queue } from 'bullmq';
import { config } from '../config.js';
import { logger } from '../lib/logger.js';
import { processImportCommit } from './importProcessor.js';
import { processOutboxBatch } from './automationEngine.js';

let bullQueue: Queue | null = null;
let useRedisQueue = false;

export async function initQueue(): Promise<void> {
  if (!config.redisUrl || process.env.NODE_ENV === 'test') {
    useRedisQueue = false;
    return;
  }
  try {
    const q = new Queue('clientsphere-jobs', {
      connection: { url: config.redisUrl, maxRetriesPerRequest: 1, enableOfflineQueue: false },
    });
    await Promise.race([
      q.waitUntilReady(),
      new Promise((_, rej) => setTimeout(() => rej(new Error('Redis timeout')), 1200)),
    ]);
    bullQueue = q;
    useRedisQueue = true;
    logger.info('Connected BullMQ job queue to Redis');
  } catch {
    useRedisQueue = false;
    logger.warn('Redis unavailable; using in-process background job fallback');
  }
}

export async function enqueueImportCommitJob(orgId: string, importId: string, actorId: string): Promise<void> {
  if (useRedisQueue && bullQueue) {
    await bullQueue.add(
      'import_commit',
      { orgId, importId, actorId },
      { jobId: `import-${importId}`, attempts: 3, backoff: { type: 'exponential', delay: 1000 } }
    );
    return;
  }
  // Synchronous/in-process fallback for zero-Docker local runs & integration tests
  await processImportCommit(orgId, importId, actorId);
}

export async function enqueueOutboxSweep(): Promise<void> {
  if (useRedisQueue && bullQueue) {
    await bullQueue.add('outbox_sweep', {}, { removeOnComplete: true });
    return;
  }
  await processOutboxBatch(25);
}

export async function isRedisReady(): Promise<'ok' | 'disabled' | 'error'> {
  if (!config.redisUrl) return 'disabled';
  if (!useRedisQueue || !bullQueue) return 'error';
  try {
    const client = (await bullQueue.client) as unknown as { ping: () => Promise<string> };
    const pong = await Promise.race([
      client.ping(),
      new Promise<string>((_, rej) => setTimeout(() => rej(new Error('timeout')), 1000)),
    ]);
    return pong === 'PONG' ? 'ok' : 'error';
  } catch {
    return 'error';
  }
}

export async function closeQueue(): Promise<void> {
  if (bullQueue) {
    await bullQueue.close();
    bullQueue = null;
  }
}
