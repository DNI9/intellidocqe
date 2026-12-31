import { createRunService } from '@intellidocqe/application';
import {
  openDatabase,
  createRunStore,
  createMvpStore,
  createReportingStore,
} from '@intellidocqe/persistence';
import { hashRun } from './run-routes.js';
import { randomUUID } from 'node:crypto';
import { createDocumentAcquisitionService } from '@intellidocqe/application';
import { createLocalFolderSource } from '@intellidocqe/source-connectors';
import { loadApiConfig, loadEnvironment } from '@intellidocqe/config';
import { createLogger } from '@intellidocqe/observability';
import { createServer } from 'node:http';
import { createApp } from './app.js';
import { createLocalArtifactStorage } from '@intellidocqe/artifact-storage';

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
const local =
  config.NODE_ENV !== 'production' &&
  ['127.0.0.1', '::1', 'localhost'].includes(config.HOST);
const db =
  local && config.DATABASE_URL ? openDatabase(config.DATABASE_URL) : undefined;
const runs = db
  ? createRunService(createRunStore(db.database), {
      now: () => new Date(),
      newId: randomUUID,
      hash: hashRun,
    })
  : undefined;
const mvpStore = db ? createMvpStore(db.database) : undefined;
const artifactStorage =
  local && config.ARTIFACT_STORAGE_DIR
    ? createLocalArtifactStorage(config.ARTIFACT_STORAGE_DIR)
    : undefined;
const reportingStore = db ? createReportingStore(db.database) : undefined;
const server = createServer(
  createApp(
    config,
    logger,
    documents,
    runs,
    mvpStore,
    artifactStorage,
    reportingStore,
  ),
);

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
  server.close(async (error) => {
    try {
      await db?.close();
    } catch (failure) {
      logger.error({ err: failure }, 'database close failed');
      process.exitCode = 1;
    }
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
