import { createDocumentAcquisitionService } from '@intellidocqe/application';
import { createLocalArtifactStorage } from '@intellidocqe/artifact-storage';
import type { WorkerConfig } from '@intellidocqe/config';
import { createComparisonWorker } from '@intellidocqe/jobs';
import type { Logger } from '@intellidocqe/observability';
import { createDeterministicPdfComparator } from '@intellidocqe/pdf-engine';
import {
  createComparisonJobStore,
  openDatabase,
} from '@intellidocqe/persistence';
import { createLocalFolderSource } from '@intellidocqe/source-connectors';
import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';

export function startWorker(config: WorkerConfig, logger: Logger) {
  const hasDb = Boolean(config.DATABASE_URL);
  const hasDocDir = Boolean(config.LOCAL_DOCUMENT_DIR);
  const hasStorageDir = Boolean(config.ARTIFACT_STORAGE_DIR);
  const configured = hasDb && hasDocDir && hasStorageDir;

  if (!configured) {
    if (hasDb || hasDocDir || hasStorageDir) {
      logger.warn(
        { hasDb, hasDocDir, hasStorageDir },
        'worker starting idle because DATABASE_URL, LOCAL_DOCUMENT_DIR, and ARTIFACT_STORAGE_DIR must all be set',
      );
    }
    // Keep the idle process alive until shutdown (used by container smoke tests).
    const keepAlive = setInterval(() => {}, 60000);
    let stopped = false;
    logger.info({ environment: config.NODE_ENV, mode: 'idle' }, 'worker ready');
    return {
      stop(): Promise<void> {
        if (stopped) return Promise.resolve();
        stopped = true;
        clearInterval(keepAlive);
        logger.info('worker stopped');
        return Promise.resolve();
      },
    };
  }

  const workerId = config.WORKER_ID ?? `${hostname()}-${process.pid}`;
  const db = openDatabase(config.DATABASE_URL!);
  const documents = createDocumentAcquisitionService(
    createLocalFolderSource(
      config.LOCAL_DOCUMENT_DIR!,
      config.MAX_DOCUMENT_SIZE_MB * 1024 * 1024,
    ),
  );
  const storage = createLocalArtifactStorage(
    config.ARTIFACT_STORAGE_DIR!,
    Math.max(50, config.MAX_DOCUMENT_SIZE_MB) * 1024 * 1024,
  );
  const comparator = createDeterministicPdfComparator();
  const runner = createComparisonWorker({
    jobStore: createComparisonJobStore(db.database),
    documents,
    storage,
    comparator,
    logger,
    newId: randomUUID,
    options: {
      workerId,
      leaseSeconds: config.WORKER_LEASE_SECONDS,
      pollIntervalMs: config.WORKER_POLL_INTERVAL_MS,
      maxPollBackoffMs: config.WORKER_MAX_POLL_BACKOFF_MS,
      maxCrashAttempts: config.WORKER_MAX_CRASH_ATTEMPTS,
      concurrency: config.WORKER_CONCURRENCY,
      shutdownTimeoutMs: config.SHUTDOWN_TIMEOUT_MS,
    },
  });

  let stopPromise: Promise<void> | undefined;
  logger.info(
    {
      environment: config.NODE_ENV,
      mode: 'active',
      workerId,
      concurrency: config.WORKER_CONCURRENCY,
    },
    'worker ready',
  );

  return {
    stop(): Promise<void> {
      if (stopPromise) return stopPromise;
      stopPromise = (async () => {
        try {
          await runner.stop();
        } finally {
          await db.close();
          logger.info({ workerId }, 'worker stopped');
        }
      })();
      return stopPromise;
    },
  };
}
