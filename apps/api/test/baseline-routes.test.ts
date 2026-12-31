import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import type {
  BaselineStore,
  BaselineSummary,
  BaselineVersionRecord,
} from '@intellidocqe/application';
import { createLocalArtifactStorage } from '@intellidocqe/artifact-storage';
import { loadApiConfig } from '@intellidocqe/config';
import { createLogger } from '@intellidocqe/observability';
import { createApp } from '../src/app.js';

const servers: ReturnType<typeof createServer>[] = [];
const dirs: string[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  await Promise.all(
    dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

const baselineId = '11111111-1111-4111-8111-111111111111';
const versionId = '22222222-2222-4222-8222-222222222222';
const artifactId = '33333333-3333-4333-8333-333333333333';
const projectId = '44444444-4444-4444-8444-444444444444';
const now = new Date('2026-12-31T12:00:00.000Z');
const samplePdf = Buffer.from('%PDF-1.4\n%%EOF\n', 'utf8');

function makeVersion(
  overrides: Partial<BaselineVersionRecord> = {},
): BaselineVersionRecord {
  return {
    id: versionId,
    baselineId,
    version: 1,
    artifactId,
    approvedAt: now,
    artifact: {
      id: artifactId,
      storageKey: 'aa/sample.pdf',
      sha256: createHash('sha256').update(samplePdf).digest('hex'),
      sizeBytes: BigInt(samplePdf.length),
      createdAt: now,
    },
    downloadUrl: `/api/v1/baselines/${baselineId}/versions/${versionId}/download`,
    ...overrides,
  };
}

function makeBaseline(
  overrides: Partial<BaselineSummary> = {},
): BaselineSummary {
  return {
    id: baselineId,
    projectId,
    documentType: 'policy',
    name: 'Policy Golden',
    archivedAt: null,
    createdAt: now,
    versionCount: 0,
    latestVersion: null,
    ...overrides,
  };
}

function makeStore(overrides: Partial<BaselineStore> = {}): BaselineStore {
  return {
    createBaseline: vi.fn(async () => ({
      outcome: 'created' as const,
      baseline: makeBaseline(),
    })),
    getBaseline: vi.fn(async () => makeBaseline()),
    listBaselines: vi.fn(async () => ({ items: [], nextCursor: null })),
    archiveBaseline: vi.fn(async () => makeBaseline({ archivedAt: now })),
    listVersions: vi.fn(async () => []),
    getVersion: vi.fn(async () => null),
    createVersionFromArtifact: vi.fn(async () => ({
      outcome: 'created' as const,
      version: makeVersion(),
      reusedArtifact: true,
    })),
    createVersionWithArtifact: vi.fn(async (input) => ({
      outcome: 'created' as const,
      version: makeVersion({
        id: input.versionId,
        artifactId: input.artifactId,
        version: input.version ?? 1,
        artifact: {
          id: input.artifactId,
          storageKey: input.storageKey,
          sha256: input.sha256,
          sizeBytes: input.sizeBytes,
          createdAt: now,
        },
      }),
      reusedArtifact: false,
    })),
    ...overrides,
  };
}

async function start(
  store: BaselineStore,
  options: {
    host?: string;
    env?: string;
    storage?: ReturnType<typeof createLocalArtifactStorage>;
  } = {},
) {
  const config = loadApiConfig({
    NODE_ENV: options.env ?? 'test',
    HOST: options.host ?? '127.0.0.1',
  });
  const server = createServer(
    createApp(
      config,
      createLogger('test', 'silent'),
      undefined,
      undefined,
      undefined,
      options.storage,
      undefined,
      undefined,
      store,
    ),
  );
  servers.push(server);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No address');
  return `http://127.0.0.1:${address.port}/api/v1/baselines`;
}

it('restricts baseline routes to non-production loopback mode', async () => {
  const store = makeStore();
  expect((await fetch(`${await start(store)}`)).status).toBe(200);
  expect(
    (await fetch(`${await start(store, { host: '0.0.0.0' })}`)).status,
  ).toBe(404);
  expect(
    (await fetch(`${await start(store, { env: 'production' })}`)).status,
  ).toBe(404);
});

it('creates, lists, fetches, archives baselines and maps validation/conflict errors', async () => {
  const store = makeStore({
    getBaseline: vi.fn(async (id) =>
      id === baselineId ? makeBaseline() : null,
    ),
    createVersionFromArtifact: vi.fn(async () => ({
      outcome: 'version_conflict' as const,
    })),
  });
  const base = await start(store);

  const created = await fetch(base, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'Policy Golden', projectId }),
  });
  expect(created.status).toBe(201);
  expect(created.headers.get('location')).toBe(
    `/api/v1/baselines/${baselineId}`,
  );

  const invalid = await fetch(base, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'Bad', extra: true }),
  });
  expect(invalid.status).toBe(400);

  expect((await fetch(`${base}/not-a-uuid`)).status).toBe(400);
  expect((await fetch(`${base}/${versionId}`)).status).toBe(404);
  expect((await fetch(`${base}?cursor=bad!`)).status).toBe(400);

  const archived = await fetch(`${base}/${baselineId}/archive`, {
    method: 'POST',
  });
  expect(archived.status).toBe(200);

  const conflict = await fetch(`${base}/${baselineId}/versions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ artifactId, version: 1 }),
  });
  expect(conflict.status).toBe(409);
});

it('uploads raw PDFs, rejects invalid PDFs, cleans up orphans on conflict, and downloads with hardened headers', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'iqe-bl-api-'));
  dirs.push(dir);
  const storage = createLocalArtifactStorage(dir);

  const conflictStore = makeStore({
    createVersionWithArtifact: vi.fn(async () => ({
      outcome: 'version_conflict' as const,
    })),
  });
  const conflictBase = await start(conflictStore, { storage });
  const digest = createHash('sha256').update(samplePdf).digest('hex');
  const expectedKey = `${digest.slice(0, 2)}/${digest}.pdf`;
  const conflictRes = await fetch(
    `${conflictBase}/${baselineId}/versions/upload?version=1`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/pdf' },
      body: samplePdf,
    },
  );
  expect(conflictRes.status).toBe(409);
  expect(await storage.exists(expectedKey)).toBe(false);

  const invalidRes = await fetch(
    `${conflictBase}/${baselineId}/versions/upload`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/pdf' },
      body: Buffer.from('not a pdf'),
    },
  );
  expect(invalidRes.status).toBe(415);

  let savedVersion: BaselineVersionRecord | null = null;
  const okStore = makeStore({
    createVersionWithArtifact: vi.fn(async (input) => {
      savedVersion = makeVersion({
        id: input.versionId,
        artifactId: input.artifactId,
        version: input.version ?? 1,
        artifact: {
          id: input.artifactId,
          storageKey: input.storageKey,
          sha256: input.sha256,
          sizeBytes: input.sizeBytes,
          createdAt: now,
        },
      });
      return {
        outcome: 'created' as const,
        version: savedVersion,
        reusedArtifact: false,
      };
    }),
    getVersion: vi.fn(async (_b, vid) =>
      savedVersion && savedVersion.id === vid ? savedVersion : null,
    ),
  });
  const okBase = await start(okStore, { storage });
  const uploadRes = await fetch(`${okBase}/${baselineId}/versions/upload`, {
    method: 'POST',
    headers: { 'content-type': 'application/pdf' },
    body: samplePdf,
  });
  expect(uploadRes.status).toBe(201);
  const uploadJson = (await uploadRes.json()) as {
    version: { id: string; artifact: { sizeBytes: string } };
    reusedArtifact: boolean;
  };
  expect(uploadJson.reusedArtifact).toBe(false);
  expect(uploadJson.version.artifact.sizeBytes).toBe(String(samplePdf.length));

  const dlRes = await fetch(
    `${okBase}/${baselineId}/versions/${uploadJson.version.id}/download`,
  );
  expect(dlRes.status).toBe(200);
  expect(dlRes.headers.get('content-type')).toBe('application/pdf');
  expect(dlRes.headers.get('cache-control')).toBe('no-store');
  expect(dlRes.headers.get('x-content-type-options')).toBe('nosniff');
  expect(Buffer.from(await dlRes.arrayBuffer()).equals(samplePdf)).toBe(true);
  expect(
    (await fetch(`${okBase}/${baselineId}/versions/${artifactId}/download`))
      .status,
  ).toBe(404);
});
