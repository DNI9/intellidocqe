import {
  buildOpenApiDocument,
  mvpResourceSchemas,
} from '@intellidocqe/contracts';
import { loadApiConfig } from '@intellidocqe/config';
import { createLogger } from '@intellidocqe/observability';
import { readFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';

let server: Server | undefined;

afterEach(async () => {
  if (!server) return;
  await new Promise<void>((resolve, reject) =>
    server!.close((error) => (error ? reject(error) : resolve())),
  );
  server = undefined;
});

async function listen(app: ReturnType<typeof createApp>): Promise<string> {
  server = createServer(app);
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No address');
  return `http://127.0.0.1:${address.port}`;
}

function collectRefs(value: unknown, refs: Set<string>): void {
  if (Array.isArray(value)) {
    for (const item of value) collectRefs(item, refs);
    return;
  }
  if (typeof value !== 'object' || value === null) return;
  for (const [key, entry] of Object.entries(value)) {
    if (key === '$ref' && typeof entry === 'string') refs.add(entry);
    else collectRefs(entry, refs);
  }
}

function hasKey(value: unknown, target: string): boolean {
  if (Array.isArray(value)) return value.some((item) => hasKey(item, target));
  if (typeof value !== 'object' || value === null) return false;
  return Object.entries(value).some(
    ([key, entry]) => key === target || hasKey(entry, target),
  );
}

describe('OpenAPI 3.1 spec and Scalar UI', () => {
  it('matches committed docs/openapi.json with valid refs and full route coverage', async () => {
    const generated = buildOpenApiDocument();
    expect(generated.openapi).toBe('3.1.0');
    expect(hasKey(generated.components.schemas, '$schema')).toBe(false);
    expect(hasKey(generated.paths, '$schema')).toBe(false);

    const committedPath = fileURLToPath(
      new URL('../../../docs/openapi.json', import.meta.url),
    );
    const committedText = await readFile(committedPath, 'utf8');
    expect(JSON.parse(committedText)).toEqual(generated);

    const refs = new Set<string>();
    collectRefs(generated, refs);
    expect(refs.size).toBeGreaterThan(0);
    for (const ref of refs) {
      expect(ref.startsWith('#/components/schemas/'), ref).toBe(true);
      const name = ref.slice('#/components/schemas/'.length);
      expect(generated.components.schemas[name], ref).toBeDefined();
    }

    const expectedPaths = [
      '/health',
      '/ready',
      '/api/v1/documents/{documentId}/status',
      '/api/v1/documents/{documentId}/content',
      '/api/v1/comparison-runs',
      '/api/v1/comparison-runs/{runId}',
      '/api/v1/baselines',
      '/api/v1/baselines/{baselineId}',
      '/api/v1/baselines/{baselineId}/archive',
      '/api/v1/baselines/{baselineId}/versions',
      '/api/v1/baselines/{baselineId}/versions/upload',
      '/api/v1/baselines/{baselineId}/versions/{versionId}',
      '/api/v1/baselines/{baselineId}/versions/{versionId}/download',
      '/api/v1/mvp/projects/{projectId}/tree',
      '/api/v1/mvp/automation-bindings/resolve',
      '/api/v1/mvp/history/{resource}',
      '/api/v1/mvp/evidence-upload/{attemptId}',
      '/api/v1/mvp/evidence-upload/{ownerType}/{ownerId}',
      '/api/v1/mvp/evidence-download/{evidenceId}',
      '/api/v1/reports/projects/{projectId}/summary',
      '/api/v1/reports/projects/{projectId}/history',
      '/api/v1/reports/attempts/{attemptId}',
      '/api/v1/reports/attempts/{attemptId}/events',
      '/api/v1/reports/comparisons/{runId}',
      '/api/v1/reports/evidence/{evidenceId}/download',
      ...Object.keys(mvpResourceSchemas).flatMap((resource) => [
        `/api/v1/mvp/${resource}`,
        `/api/v1/mvp/${resource}/{id}`,
      ]),
      '/api/v1/mvp/projects/{id}/archive',
      '/api/v1/mvp/project_nodes/{id}/archive',
      '/api/v1/mvp/test_cases/{id}/archive',
      '/api/v1/mvp/execution_batches/{id}/finish',
      '/api/v1/mvp/scenario_attempts/{id}/finish',
      '/api/v1/mvp/document_requests/{id}/finish',
    ];
    for (const path of expectedPaths) {
      expect(generated.paths[path], path).toBeDefined();
    }
  });

  it('serves /openapi.json and Scalar UI at /docs with route-scoped nonce CSP on loopback', async () => {
    const url = await listen(
      createApp(
        loadApiConfig({ NODE_ENV: 'test', HOST: '127.0.0.1' }),
        createLogger('test', 'silent'),
      ),
    );

    const specRes = await fetch(`${url}/openapi.json`);
    expect(specRes.status).toBe(200);
    expect(specRes.headers.get('content-type')).toContain('application/json');
    expect(specRes.headers.get('cache-control')).toBe('no-store');
    const spec = (await specRes.json()) as { openapi: string };
    expect(spec.openapi).toBe('3.1.0');

    const docsRes = await fetch(`${url}/docs`);
    expect(docsRes.status).toBe(200);
    expect(docsRes.headers.get('content-type')).toContain('text/html');
    const docsCsp = docsRes.headers.get('content-security-policy') ?? '';
    expect(docsCsp).toContain('https://cdn.jsdelivr.net');
    const nonceMatch = docsCsp.match(/'nonce-([^']+)'/);
    expect(nonceMatch?.[1]).toBeTruthy();
    expect(docsCsp).not.toMatch(/script-src[^;]*'unsafe-inline'/);

    const html = await docsRes.text();
    expect(html).toContain('/openapi.json');
    expect(html).toContain('@scalar/api-reference@1.89.0');
    expect(html).toContain(`nonce="${nonceMatch?.[1]}"`);

    const healthRes = await fetch(`${url}/health`);
    expect(healthRes.status).toBe(200);
    expect(
      healthRes.headers.get('content-security-policy') ?? '',
    ).not.toContain('cdn.jsdelivr.net');
  });

  it('does not mount /openapi.json or /docs on non-loopback host or in production', async () => {
    for (const env of [
      { NODE_ENV: 'test', HOST: '0.0.0.0' },
      { NODE_ENV: 'production', HOST: '127.0.0.1' },
    ]) {
      const url = await listen(
        createApp(loadApiConfig(env), createLogger('test', 'silent')),
      );
      expect(
        (await fetch(`${url}/openapi.json`)).status,
        JSON.stringify(env),
      ).toBe(404);
      expect((await fetch(`${url}/docs`)).status, JSON.stringify(env)).toBe(
        404,
      );
      await new Promise<void>((resolve, reject) =>
        server!.close((error) => (error ? reject(error) : resolve())),
      );
      server = undefined;
    }
  });
});
