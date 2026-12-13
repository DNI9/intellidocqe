import { createDocumentAcquisitionService } from '@intellidocqe/application';
import { createLocalFolderSource } from '@intellidocqe/source-connectors';
import { loadApiConfig, loadEnvironment } from '@intellidocqe/config';
import { createLogger } from '@intellidocqe/observability';
import { createServer } from 'node:http';
import { createApp } from './app.js';

loadEnvironment();

const config = loadApiConfig();
const logger = createLogger('api', config.LOG_LEVEL);
const documents = config.LOCAL_DOCUMENT_API_ENABLED
  ? createDocumentAcquisitionService(
      createLocalFolderSource(
        config.LOCAL_DOCUMENT_DIR,
        config.MAX_DOCUMENT_SIZE_MB * 1024 * 1024,
      ),
    )
  : undefined;
const server = createServer(createApp(config, logger, documents));

server.requestTimeout = 30000;
server.headersTimeout = 15000;
server.keepAliveTimeout = 5000;

let stopping = false;

function shutdown(code: number, reason: string): void {
  process.exitCode = Math.max(Number(process.exitCode ?? 0), code);
  if (stopping) return;
  stopping = true;
  logger.info({ reason }, 'API shutting down');
  const deadline = setTimeout(() => {
    server.closeAllConnections();
    process.exit(1);
  }, config.SHUTDOWN_TIMEOUT_MS);
  deadline.unref();
  server.close((error) => {
    clearTimeout(deadline);
    if (error) logger.error({ err: error }, 'shutdown failed');
    if (error) process.exitCode = 1;
  });
}

process.on('SIGTERM', () => shutdown(0, 'SIGTERM'));
process.on('SIGINT', () => shutdown(0, 'SIGINT'));
process.once('uncaughtException', (error: Error) => {
  logger.fatal({ err: error }, 'fatal process error');
  shutdown(1, 'uncaughtException');
});
process.once('unhandledRejection', (error: unknown) => {
  logger.fatal({ err: error }, 'unhandled rejection');
  shutdown(1, 'unhandledRejection');
});

server.once('error', (error: Error) => {
  logger.fatal({ err: error }, 'server failed');
  shutdown(1, 'serverError');
});

server.listen(config.PORT, config.HOST, () =>
  logger.info({ host: config.HOST, port: config.PORT }, 'API ready'),
);
