import { loadEnvironment, loadWorkerConfig } from '@intellidocqe/config';
import { createLogger } from '@intellidocqe/observability';
import { startWorker } from './bootstrap.js';

loadEnvironment();
const config = loadWorkerConfig();
const logger = createLogger('worker', config.LOG_LEVEL);
function shutdown(code: number): void {
  worker?.stop();
  process.exitCode = Math.max(Number(process.exitCode ?? 0), code);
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

const worker = startWorker(config, logger);
