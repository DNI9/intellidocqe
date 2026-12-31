import { loadApiConfig } from '@intellidocqe/config';
import { createLogger, type Logger } from '@intellidocqe/observability';
import express from 'express';
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, errorHandler } from '../src/app.js';

let server: Server | undefined;

afterEach(async () => {
  if (server) {
    const current = server;
    server = undefined;
    await new Promise<void>((resolve, reject) =>
      current.close((error) => (error ? reject(error) : resolve())),
    );
  }
});

async function listen(app: ReturnType<typeof express>) {
  server = createServer(app);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string')
    throw new Error('No server address');
  return `http://127.0.0.1:${address.port}`;
}

describe('HTTP foundation', () => {
  it('serves health with security headers and request ID', async () => {
    const url = await listen(
      createApp(loadApiConfig({}), createLogger('test', 'silent')),
    );
    const response = await fetch(`${url}/health`, {
      headers: { 'x-request-id': 'test-123' },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: 'ok' });
    expect(response.headers.get('x-request-id')).toBe('test-123');
    expect(response.headers.has('x-content-type-options')).toBe(true);
    expect(response.headers.has('x-powered-by')).toBe(false);
  });

  it('serves readiness reflecting unconfigured, healthy, and failing probes', async () => {
    const unconfiguredUrl = await listen(
      createApp(loadApiConfig({}), createLogger('test', 'silent')),
    );
    const r0 = await fetch(`${unconfiguredUrl}/ready`);
    expect(r0.status).toBe(200);
    expect(await r0.json()).toEqual({
      status: 'ready',
      database: 'unconfigured',
      storage: 'unconfigured',
    });
    await new Promise<void>((resolve, reject) =>
      server!.close((err) => (err ? reject(err) : resolve())),
    );
    server = undefined;

    const okUrl = await listen(
      createApp(
        loadApiConfig({}),
        createLogger('test', 'silent'),
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        { database: async () => true, storage: async () => true },
      ),
    );
    const r1 = await fetch(`${okUrl}/ready`);
    expect(r1.status).toBe(200);
    expect(await r1.json()).toEqual({
      status: 'ready',
      database: 'ok',
      storage: 'ok',
    });
    await new Promise<void>((resolve, reject) =>
      server!.close((err) => (err ? reject(err) : resolve())),
    );
    server = undefined;

    const failUrl = await listen(
      createApp(
        loadApiConfig({}),
        createLogger('test', 'silent'),
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        {
          database: async () => {
            throw new Error('db down');
          },
          storage: async () => true,
        },
      ),
    );
    const r2 = await fetch(`${failUrl}/ready`);
    expect(r2.status).toBe(503);
    expect(r2.headers.get('content-type')).toContain(
      'application/problem+json',
    );
    const body = (await r2.json()) as Record<string, unknown>;
    expect(body['database']).toBe('error');
    expect(body['storage']).toBe('ok');
    expect(JSON.stringify(body)).not.toContain('db down');
    await new Promise<void>((resolve, reject) =>
      server!.close((err) => (err ? reject(err) : resolve())),
    );
    server = undefined;

    const storageFailUrl = await listen(
      createApp(
        loadApiConfig({}),
        createLogger('test', 'silent'),
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        { database: async () => true, storage: async () => false },
      ),
    );
    const r3 = await fetch(`${storageFailUrl}/ready`);
    expect(r3.status).toBe(503);
    expect(await r3.json()).toMatchObject({
      status: 503,
      database: 'ok',
      storage: 'error',
    });
  });

  it('returns not found and rejects malformed JSON', async () => {
    const url = await listen(
      createApp(loadApiConfig({}), createLogger('test', 'silent')),
    );
    expect((await fetch(`${url}/missing`)).status).toBe(404);
    expect(
      (
        await fetch(`${url}/health`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: '{',
        })
      ).status,
    ).toBe(400);
  });

  it('sanitizes unexpected errors', async () => {
    const app = express();
    app.use(() => {
      throw new Error('secret');
    });
    app.use(errorHandler);
    const url = await listen(app);
    const response = await fetch(url);
    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain('secret');
  });
});

it('does not log malformed submitted bodies', async () => {
  const logger: Logger = createLogger('test', 'silent');
  const child = logger.child<string>({});
  const warn = vi.spyOn(child, 'warn');
  vi.spyOn(logger, 'child').mockReturnValue(child);
  const url = await listen(createApp(loadApiConfig({}), logger));
  const response = await fetch(`${url}/health`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{"password":"sensitive-value"',
  });
  expect(response.status).toBe(400);
  expect(warn).toHaveBeenCalled();
  expect(JSON.stringify(warn.mock.calls)).not.toContain('sensitive-value');
});

it('enforces body limit and CORS allow list', async () => {
  const url = await listen(
    createApp(
      loadApiConfig({ CORS_ORIGINS: 'https://allowed.example' }),
      createLogger('test', 'silent'),
    ),
  );
  const allowed = await fetch(`${url}/health`, {
    headers: { origin: 'https://allowed.example' },
  });
  expect(allowed.headers.get('access-control-allow-origin')).toBe(
    'https://allowed.example',
  );
  const denied = await fetch(`${url}/health`, {
    headers: { origin: 'https://denied.example', 'x-request-id': 'bad id' },
  });
  expect(denied.headers.has('access-control-allow-origin')).toBe(false);
  expect(denied.headers.get('x-request-id')).toMatch(/^[a-f0-9-]{36}$/);
  const oversized = await fetch(`${url}/health`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ data: 'x'.repeat(1024 * 1024) }),
  });
  expect(oversized.status).toBe(413);
});
