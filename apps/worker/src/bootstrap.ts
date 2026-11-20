import type { WorkerConfig } from '@intellidocqe/config';
import type { Logger } from '@intellidocqe/observability';

export function startWorker(config: WorkerConfig, logger: Logger) {
  // Keep the idle process alive until shutdown.
  const keepAlive = setInterval(() => {}, 60000);
  let stopped = false;
  logger.info({ environment: config.NODE_ENV }, 'worker ready');
  return {
    stop(): void {
      if (stopped) return;
      stopped = true;
      clearInterval(keepAlive);
      logger.info('worker stopped');
    },
  };
}
