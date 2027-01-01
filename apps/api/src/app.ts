import type {
  ArtifactStoragePort,
  BaselineStore,
  DocumentAcquisitionService,
  ReportingStore,
  RunService,
  TriggerService,
} from '@intellidocqe/application';
import { DocumentError } from '@intellidocqe/application';
import { isLoopbackHost, type ApiConfig } from '@intellidocqe/config';
import type { Logger } from '@intellidocqe/observability';
import cors from 'cors';
import express, { type ErrorRequestHandler } from 'express';
import helmet from 'helmet';
import { randomUUID } from 'node:crypto';
import { createRunRouter } from './run-routes.js';
import { createMvpRouter } from './mvp-routes.js';
import { createReportingRouter } from './reporting-routes.js';
import { createBaselineRouter } from './baseline-routes.js';
import { createDocsRouter } from './docs-routes.js';
import { createTriggerRouter } from './trigger-routes.js';
import type { MvpStore } from '@intellidocqe/persistence';

export const errorHandler: ErrorRequestHandler = (
  error: unknown,
  _req,
  res,
  next,
) => {
  if (res.headersSent) {
    next(error);
    return;
  }
  const status =
    typeof error === 'object' &&
    error !== null &&
    'status' in error &&
    (error.status === 400 || error.status === 413 || error.status === 415)
      ? error.status
      : 500;
  res
    .status(status)
    .type('application/problem+json')
    .json({
      type: 'about:blank',
      title: status === 500 ? 'Internal Server Error' : 'Invalid Request',
      status,
      requestId: res.getHeader('x-request-id'),
    });
};

export interface ReadinessChecks {
  database?: () => Promise<boolean>;
  storage?: () => Promise<boolean>;
}

export interface AppDependencies {
  documents?: DocumentAcquisitionService | undefined;
  runs?: RunService | undefined;
  mvp?: MvpStore | undefined;
  storage?: ArtifactStoragePort | undefined;
  reports?: ReportingStore | undefined;
  readiness?: ReadinessChecks | undefined;
  baselines?: BaselineStore | undefined;
  triggers?: TriggerService | undefined;
}

export function createApp(
  config: ApiConfig,
  logger: Logger,
  deps: AppDependencies = {},
) {
  const {
    documents,
    runs,
    mvp,
    storage,
    reports,
    readiness,
    baselines,
    triggers,
  } = deps;
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', false);
  app.use((req, res, next) => {
    const supplied = req.get('x-request-id');
    const requestId =
      supplied && /^[a-zA-Z0-9._-]{1,128}$/.test(supplied)
        ? supplied
        : randomUUID();
    res.setHeader('x-request-id', requestId);
    const log = logger.child({ requestId });
    res.locals['logger'] = log;
    const start = performance.now();
    res.on('finish', () => {
      const routePath: unknown = req.route?.path;
      const route =
        typeof routePath === 'string'
          ? `${req.baseUrl}${routePath}`
          : undefined;
      log.info(
        {
          method: req.method,
          ...(route ? { route } : {}),
          status: res.statusCode,
          durationMs: performance.now() - start,
        },
        'request completed',
      );
    });
    next();
  });

  app.use(helmet());
  app.use(cors({ origin: config.CORS_ORIGINS, credentials: false }));
  const jsonParser = express.json({ limit: '1mb', strict: true });
  app.use((req, res, next) => {
    if (
      req.path.startsWith('/api/v1/mvp/evidence-upload/') ||
      (req.path.startsWith('/api/v1/baselines/') &&
        req.path.endsWith('/versions/upload'))
    ) {
      next();
      return;
    }
    jsonParser(req, res, next);
  });
  app.get('/health', (_req, res) => {
    res.json({ status: 'ok' });
  });
  app.get('/ready', async (_req, res) => {
    const runProbe = async (
      fn: (() => Promise<boolean>) | undefined,
    ): Promise<'ok' | 'error' | 'unconfigured'> => {
      if (!fn) return 'unconfigured';
      try {
        return (await fn()) ? 'ok' : 'error';
      } catch {
        return 'error';
      }
    };
    const [database, storageState] = await Promise.all([
      runProbe(readiness?.database),
      runProbe(readiness?.storage),
    ]);
    const ok = database !== 'error' && storageState !== 'error';
    if (!ok) {
      res
        .status(503)
        .type('application/problem+json')
        .json({
          type: 'about:blank',
          title: 'Service Unavailable',
          status: 503,
          database,
          storage: storageState,
          requestId: res.getHeader('x-request-id'),
        });
      return;
    }
    res.json({ status: 'ready', database, storage: storageState });
  });
  if (config.LOCAL_DOCUMENT_API_ENABLED && documents) {
    const route = '/api/v1/documents/:documentId';
    const handleError = (error: unknown, res: express.Response) => {
      const code = error instanceof DocumentError ? error.code : 'UNAVAILABLE';
      const status =
        code === 'INVALID_ID'
          ? 400
          : code === 'TOO_LARGE'
            ? 413
            : code === 'INVALID_PDF'
              ? 422
              : 500;
      res
        .status(status)
        .type('application/problem+json')
        .json({
          type: 'about:blank',
          title: 'Document retrieval failed',
          status,
          code,
          requestId: res.getHeader('x-request-id'),
        });
    };
    app.get(`${route}/status`, async (req, res) => {
      try {
        const documentId = String(req.params['documentId']);
        const status = await documents.status(documentId);
        res.json({ documentId, source: 'local', status });
      } catch (error) {
        handleError(error, res);
      }
    });
    let activeDownloads = 0;
    app.get(`${route}/content`, async (req, res) => {
      if (activeDownloads >= 4) {
        res.setHeader('Retry-After', '2');
        res.status(503).json({ status: 'BUSY' });
        return;
      }
      activeDownloads += 1;
      try {
        const documentId = String(req.params['documentId']);
        const bytes = await documents.content(documentId);
        if (!bytes) {
          res.setHeader('Retry-After', '2');
          res
            .status(202)
            .json({ documentId, source: 'local', status: 'PENDING' });
          return;
        }
        res
          .status(200)
          .set({
            'Content-Type': 'application/pdf',
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
          })
          .send(Buffer.from(bytes));
      } catch (error) {
        handleError(error, res);
      } finally {
        activeDownloads -= 1;
      }
    });
  }
  if (runs && config.NODE_ENV !== 'production' && isLoopbackHost(config.HOST)) {
    app.use('/api/v1/comparison-runs', createRunRouter(runs));
  }
  if (
    triggers &&
    config.NODE_ENV !== 'production' &&
    isLoopbackHost(config.HOST)
  ) {
    app.use('/api/v1/triggers', createTriggerRouter(triggers));
  }
  if (mvp && config.NODE_ENV !== 'production' && isLoopbackHost(config.HOST)) {
    app.use(
      '/api/v1/mvp',
      createMvpRouter(mvp, storage, config.MAX_DOCUMENT_SIZE_MB),
    );
  }
  if (
    reports &&
    config.NODE_ENV !== 'production' &&
    isLoopbackHost(config.HOST)
  ) {
    app.use('/api/v1/reports', createReportingRouter(reports, mvp, storage));
  }
  if (
    baselines &&
    config.NODE_ENV !== 'production' &&
    isLoopbackHost(config.HOST)
  ) {
    app.use(
      '/api/v1/baselines',
      createBaselineRouter(
        baselines,
        storage,
        mvp,
        config.MAX_DOCUMENT_SIZE_MB,
      ),
    );
  }
  if (config.NODE_ENV !== 'production' && isLoopbackHost(config.HOST)) {
    app.use(createDocsRouter());
  }
  app.use((_req, res) => {
    res
      .status(404)
      .type('application/problem+json')
      .json({
        type: 'about:blank',
        title: 'Not Found',
        status: 404,
        requestId: res.getHeader('x-request-id'),
      });
  });

  const logError: ErrorRequestHandler = (error: unknown, _req, res, next) => {
    const log: Logger = res.locals['logger'] as Logger;
    // Parser errors can contain submitted body text, including in their message.
    const clientError =
      typeof error === 'object' &&
      error !== null &&
      'status' in error &&
      typeof error.status === 'number' &&
      error.status >= 400 &&
      error.status < 500;
    if (clientError) log.warn({ status: error.status }, 'request rejected');
    else log.error({ err: error }, 'request failed');
    next(error);
  };
  app.use(logError);
  app.use(errorHandler);
  return app;
}
