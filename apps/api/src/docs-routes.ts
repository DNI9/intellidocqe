import { buildOpenApiDocument } from '@intellidocqe/contracts';
import { Scalar } from '@scalar/express-api-reference';
import { Router, type RequestHandler } from 'express';
import helmet from 'helmet';
import { randomBytes } from 'node:crypto';

const SCALAR_CDN_URL =
  'https://cdn.jsdelivr.net/npm/@scalar/api-reference@1.89.0';

export function createDocsRouter() {
  const router = Router();
  const openApiDocument = buildOpenApiDocument();

  router.get('/openapi.json', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(openApiDocument);
  });

  // Route-scoped CSP with a per-request nonce so global API Helmet headers stay strict.
  // Passing both `cdn` and `nonce` selects Scalar's single-file UMD bundle (no un-nonced ESM chunks).
  router.get('/docs', (_req, res, next) => {
    const nonce = randomBytes(16).toString('base64');
    res.locals['cspNonce'] = nonce;
    helmet.contentSecurityPolicy({
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'", `'nonce-${nonce}'`, 'https://cdn.jsdelivr.net'],
        styleSrc: [
          "'self'",
          "'unsafe-inline'",
          'https://cdn.jsdelivr.net',
          'https://fonts.googleapis.com',
        ],
        fontSrc: [
          "'self'",
          'data:',
          'https://fonts.scalar.com',
          'https://fonts.gstatic.com',
        ],
        imgSrc: ["'self'", 'data:', 'https://cdn.jsdelivr.net'],
        connectSrc: ["'self'"],
      },
    })(_req, res, next);
  });

  router.get('/docs', (req, res, next) => {
    const nonce = String(res.locals['cspNonce']);
    const handler: RequestHandler = Scalar({
      url: '/openapi.json',
      cdn: SCALAR_CDN_URL,
      theme: 'default',
      pageTitle: 'IntelliDocQE API Reference',
      nonce,
    }) as RequestHandler;
    handler(req, res, next);
  });

  return router;
}
