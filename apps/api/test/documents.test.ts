import { mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { afterEach, expect, it } from 'vitest';
import { createDocumentAcquisitionService } from '@intellidocqe/application';
import { createLocalFolderSource } from '@intellidocqe/source-connectors';
import { loadApiConfig } from '@intellidocqe/config';
import { createLogger } from '@intellidocqe/observability';
import { createApp } from '../src/app.js';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanups.splice(0)) await close();
});

it('serves pending and ready PDFs, errors, and disables routes by default', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'intellidocqe-api-'));
  const config = loadApiConfig({
    NODE_ENV: 'test',
    HOST: '127.0.0.1',
    LOCAL_DOCUMENT_API_ENABLED: 'true',
  });
  const service = createDocumentAcquisitionService(
    createLocalFolderSource(folder, 1024),
  );
  const server = createServer(
    createApp(config, createLogger('test', 'silent'), { documents: service }),
  );
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  cleanups.push(async () => {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
    await rm(folder, { recursive: true, force: true });
  });
  const address = server.address();
  if (!address || typeof address === 'string')
    throw new Error('No listening port');
  const base = `http://127.0.0.1:${address.port}`;
  const status = await fetch(`${base}/api/v1/documents/sample/status`);
  expect(status.status).toBe(200);
  expect(await status.json()).toMatchObject({ status: 'PENDING' });
  const pending = await fetch(`${base}/api/v1/documents/sample/content`);
  expect(pending.status).toBe(202);
  expect(pending.headers.get('retry-after')).toBe('2');
  const pdf = Buffer.from('%PDF-1.4\nhello\n%%EOF');
  await writeFile(join(folder, 'sample.pdf.tmp'), pdf);
  await rename(join(folder, 'sample.pdf.tmp'), join(folder, 'sample.pdf'));
  expect(
    await (await fetch(`${base}/api/v1/documents/sample/status`)).json(),
  ).toMatchObject({ status: 'READY' });
  const response = await fetch(`${base}/api/v1/documents/sample/content`);
  expect(response.status).toBe(200);
  expect(response.headers.get('content-type')).toMatch('application/pdf');
  expect(Buffer.from(await response.arrayBuffer())).toEqual(pdf);
  expect(
    (await fetch(`${base}/api/v1/documents/%2e%2e%2fsecret/content`)).status,
  ).toBe(400);
  const disabled = createServer(
    createApp(
      loadApiConfig({ NODE_ENV: 'test' }),
      createLogger('test', 'silent'),
    ),
  );
  await new Promise<void>((resolve) =>
    disabled.listen(0, '127.0.0.1', resolve),
  );
  cleanups.push(async () => {
    await new Promise<void>((resolve) => disabled.close(() => resolve()));
  });
  const address2 = disabled.address();
  if (!address2 || typeof address2 === 'string') throw new Error('No port');
  expect(
    (
      await fetch(
        `http://127.0.0.1:${address2.port}/api/v1/documents/sample/status`,
      )
    ).status,
  ).toBe(404);
});

it('does not allow local endpoints in production', () => {
  expect(() =>
    loadApiConfig({
      NODE_ENV: 'production',
      LOCAL_DOCUMENT_API_ENABLED: 'true',
    }),
  ).toThrow();
});

it('rejects network binding when local acquisition is enabled', () => {
  expect(() =>
    loadApiConfig({
      NODE_ENV: 'development',
      HOST: '0.0.0.0',
      LOCAL_DOCUMENT_API_ENABLED: 'true',
    }),
  ).toThrow('loopback HOST');
});
