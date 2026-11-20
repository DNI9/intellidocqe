import type { ApiConfig } from '@intellidocqe/config';
import type { Logger } from '@intellidocqe/observability';
import cors from 'cors';
import express, { type ErrorRequestHandler } from 'express';
import helmet from 'helmet';
import { randomUUID } from 'node:crypto';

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

export function createApp(config: ApiConfig, logger: Logger) {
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
    res.on('finish', () =>
      log.info(
        {
          method: req.method,
          status: res.statusCode,
          durationMs: performance.now() - start,
        },
        'request completed',
      ),
    );
    next();
  });

  app.use(helmet());
  app.use(cors({ origin: config.CORS_ORIGINS, credentials: false }));
  app.use(express.json({ limit: '1mb', strict: true }));
  app.get('/health', (_req, res) => {
    res.json({ status: 'ok' });
  });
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
