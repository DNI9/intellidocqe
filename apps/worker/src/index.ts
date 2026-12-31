import { loadEnvironment, loadWorkerConfig } from '@intellidocqe/config';
import { createLogger } from '@intellidocqe/observability';
import { startWorker } from './bootstrap.js';

loadEnvironment();
const config = loadWorkerConfig();
const logger = createLogger('worker', config.LOG_LEVEL);
const worker = startWorker(config, logger);

let stopping = false;

function shutdown(code: number): void {
  process.exitCode = Math.max(Number(process.exitCode ?? 0), code);
  if (stopping) return;
  stopping = true;
  void worker.stop().catch((error: unknown) => {
    logger.error({ err: error }, 'worker shutdown failed');
    process.exitCode = 1;
  });
}

process.on('SIGTERM', () => shutdown(0));
process.on('SIGINT', () => shutdown(0));
process.once('uncaughtException', (error: Error) => {
  logger.fatal({ err: error }, 'fatal process error');
  shutdown(1);
});
process.once('unhandledRejection', (error: unknown) => {
  logger.fatal({ err: error }, 'unhandled rejection');
  shutdown(1);
});
