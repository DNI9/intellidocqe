import type {
  ArtifactKind,
  ArtifactStoragePort,
} from '@intellidocqe/application';
import {
  mvpResources,
  type EvidenceOwner,
  type MvpListFilter,
  type MvpResource,
  type MvpStore,
} from '@intellidocqe/persistence';
import { Router, raw, type Response } from 'express';
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';

const uuid = z.uuid();
const key = z.string().min(1).max(128);
const name = z.string().trim().min(1).max(200);
const optionalUuid = uuid.nullable().optional();
const sha256 = z.string().regex(/^[0-9a-f]{64}$/);
const artifactKindSchema = z.enum([
  'pdf',
  'report',
  'screenshot',
  'log',
  'payload',
  'other',
]);

const CONTENT_TYPE_BY_KIND: Record<ArtifactKind, string> = {
  pdf: 'application/pdf',
  report: 'application/json',
  screenshot: 'image/png',
  log: 'text/plain; charset=utf-8',
  payload: 'application/octet-stream',
  other: 'application/octet-stream',
};

const EXTENSION_BY_KIND: Record<ArtifactKind, string> = {
  pdf: 'pdf',
  report: 'json',
  screenshot: 'png',
  log: 'log',
  payload: 'bin',
  other: 'bin',
};

const fields: Record<MvpResource, z.ZodType> = {
  projects: z.strictObject({ project_key: key, name }),
  project_node_types: z.strictObject({
    project_id: uuid,
    type_key: key,
    label: name,
    depth: z.int().min(1).max(12),
  }),
  project_nodes: z.strictObject({
    project_id: uuid,
    parent_id: optionalUuid,
    node_type_id: uuid,
    node_key: key,
    name,
  }),
  test_cases: z.strictObject({
    project_id: uuid,
    node_id: uuid,
    case_key: key,
    name,
  }),
  automation_bindings: z.strictObject({
    test_case_id: uuid,
    framework: key,
    repository: key,
    scenario_key: key,
    tag: key,
  }),
  test_data_sets: z.strictObject({ project_id: uuid, data_key: key, name }),
  test_data_versions: z.strictObject({
    data_set_id: uuid,
    version: z.int().positive(),
    payload_artifact_id: optionalUuid,
    payload_sha256: sha256,
    schema_version: key,
  }),
  execution_batches: z.strictObject({
    project_id: uuid,
    external_run_id: key,
    framework: key,
    environment: key,
    git_commit: key.optional(),
    ci_id: key.optional(),
  }),
  scenario_runs: z.strictObject({
    project_id: uuid,
    batch_id: uuid,
    test_case_id: uuid,
    example_key: key.optional(),
    external_execution_id: key,
    tags: z.array(key).max(100).optional(),
  }),
  scenario_attempts: z.strictObject({
    scenario_run_id: uuid,
    attempt_number: z.int().positive(),
    data_version_id: optionalUuid,
    duration_ms: z.int().nonnegative().optional(),
  }),
  step_results: z.strictObject({
    attempt_id: uuid,
    sequence_no: z.int().nonnegative(),
    name,
    status: z.enum(['passed', 'failed', 'skipped', 'blocked']),
    duration_ms: z.int().nonnegative().optional(),
    error_message: z.string().max(4000).optional(),
  }),
  execution_events: z.strictObject({
    attempt_id: uuid,
    event_key: key,
    event_type: key,
    safe_metadata: z.record(z.string(), z.unknown()).optional(),
  }),
  document_requests: z.strictObject({
    attempt_id: uuid,
    request_key: key,
    document_type: key,
    source_type: z.literal('local'),
    source_reference: key,
    mode: z.literal('fetch-only'),
    payload_artifact_id: optionalUuid,
    payload_hash: sha256.optional(),
    correlation_id: key.optional(),
    deadline_at: z.iso.datetime(),
  }),
  document_request_attempts: z.strictObject({
    document_request_id: uuid,
    attempt_number: z.int().positive(),
    operation: z.enum(['submit', 'poll', 'retrieve']),
    status: z.enum(['success', 'pending', 'error']),
    error_code: key.optional(),
  }),
  evidence_links: z
    .strictObject({
      artifact_id: uuid,
      attempt_id: optionalUuid,
      document_request_id: optionalUuid,
      comparison_run_id: optionalUuid,
      kind: artifactKindSchema,
    })
    .refine(
      (v) =>
        [v.attempt_id, v.document_request_id, v.comparison_run_id].filter(
          Boolean,
        ).length === 1,
    ),
};

const historyQuerySchema = z.strictObject({
  projectId: uuid.optional(),
  parentId: z.union([uuid, z.literal('null')]).optional(),
  nodeId: uuid.optional(),
  batchId: uuid.optional(),
  scenarioRunId: uuid.optional(),
  attemptId: uuid.optional(),
  dataSetId: uuid.optional(),
  documentRequestId: uuid.optional(),
  comparisonRunId: uuid.optional(),
  status: key.optional(),
  includeArchived: z.enum(['true', 'false']).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z.string().max(512).optional(),
});

const resolveTagQuerySchema = z.strictObject({
  framework: key,
  repository: key,
  tag: key,
  includeArchived: z.enum(['true', 'false']).optional(),
});

function resource(value: string): MvpResource | null {
  return mvpResources.includes(value as MvpResource)
    ? (value as MvpResource)
    : null;
}

function dbFailure(error: unknown): number {
  let current: unknown = error;
  for (let i = 0; i < 5; i += 1) {
    if (typeof current !== 'object' || current === null) break;
    if ('code' in current && typeof current.code === 'string') {
      if (current.code === '23505' || current.code === '409_STATE') return 409;
      if (
        current.code === '23503' ||
        current.code === '23514' ||
        current.code === '23502'
      ) {
        return 422;
      }
    }
    current = 'cause' in current ? current.cause : undefined;
  }
  return 500;
}

function parseOwner(ownerType: string, ownerId: string): EvidenceOwner | null {
  if (!uuid.safeParse(ownerId).success) return null;
  if (ownerType === 'attempt') return { attemptId: ownerId };
  if (ownerType === 'document-request') return { documentRequestId: ownerId };
  if (ownerType === 'comparison-run') return { comparisonRunId: ownerId };
  return null;
}

const rawEvidenceBody = raw({
  type: [
    'application/pdf',
    'application/json',
    'image/png',
    'text/plain',
    'application/octet-stream',
  ],
  limit: '20mb',
});

export function createMvpRouter(
  store: MvpStore,
  storage?: ArtifactStoragePort,
) {
  const router = Router();

  if (storage) {
    const artifactStorage = storage;
    router.get('/evidence-download/:evidenceId', async (req, res) => {
      const evidenceId = String(req.params['evidenceId']);
      if (!uuid.safeParse(evidenceId).success) {
        res.sendStatus(404);
        return;
      }
      try {
        const artifact = await store.getEvidenceArtifact(evidenceId);
        if (!artifact) {
          res.sendStatus(404);
          return;
        }
        const bytes = await artifactStorage.read(artifact);
        res.set({
          'Content-Type': CONTENT_TYPE_BY_KIND[artifact.kind],
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        });
        res.send(Buffer.from(bytes));
      } catch {
        res.sendStatus(500);
      }
    });

    async function handleEvidenceUpload(
      owner: EvidenceOwner | null,
      rawKind: unknown,
      body: unknown,
      res: Response,
    ): Promise<void> {
      if (!owner) {
        res.sendStatus(400);
        return;
      }
      const kindParsed = artifactKindSchema.safeParse(rawKind ?? 'pdf');
      if (!kindParsed.success) {
        res.status(400).json({ error: 'Invalid artifact kind' });
        return;
      }
      const kind = kindParsed.data;
      if (!Buffer.isBuffer(body)) {
        res.sendStatus(400);
        return;
      }
      let storedKey: string | undefined;
      let existedBefore = true;
      try {
        const exists = await store.ownerExists(owner);
        if (!exists) {
          res.status(404).json({ error: 'Evidence owner not found' });
          return;
        }
        const digest = createHash('sha256').update(body).digest('hex');
        const expectedKey = `${digest.slice(0, 2)}/${digest}.${EXTENSION_BY_KIND[kind]}`;
        existedBefore = await artifactStorage.exists(expectedKey);

        const artifact = await artifactStorage.put(kind, body);
        storedKey = artifact.storageKey;

        const result = await store.registerArtifactAndEvidence({
          artifactId: randomUUID(),
          evidenceId: randomUUID(),
          ...owner,
          kind,
          ...artifact,
        });
        res.status(result.reused ? 200 : 201).json({
          evidence: result.link,
          reused: result.reused,
          artifact: {
            sha256: artifact.sha256,
            sizeBytes: String(artifact.sizeBytes),
            kind,
          },
        });
      } catch (error) {
        if (storedKey && !existedBefore) {
          try {
            if (!(await store.hasArtifactByKey(storedKey))) {
              await artifactStorage.delete(storedKey);
            }
          } catch {
            // Best-effort cleanup; orphan sweep handles remaining files.
          }
        }
        if (
          error instanceof Error &&
          /Invalid (PDF|PNG|artifact)|size limit/.test(error.message)
        ) {
          res.status(415).json({ error: 'Invalid artifact payload' });
          return;
        }
        const status = dbFailure(error);
        res.status(status === 500 ? 422 : status).json({
          error: 'Artifact could not be registered',
        });
      }
    }

    router.post('/evidence-upload/:attemptId', rawEvidenceBody, (req, res) =>
      handleEvidenceUpload(
        parseOwner('attempt', String(req.params['attemptId'])),
        req.query['kind'],
        req.body,
        res,
      ),
    );

    router.post(
      '/evidence-upload/:ownerType/:ownerId',
      rawEvidenceBody,
      (req, res) =>
        handleEvidenceUpload(
          parseOwner(
            String(req.params['ownerType']),
            String(req.params['ownerId']),
          ),
          req.query['kind'],
          req.body,
          res,
        ),
    );
  }

  // Phase 1: Project hierarchy tree endpoint.
  router.get('/projects/:projectId/tree', async (req, res) => {
    const projectId = String(req.params['projectId']);
    if (!uuid.safeParse(projectId).success) {
      res.sendStatus(400);
      return;
    }
    const includeArchived = req.query['includeArchived'] === 'true';
    try {
      const tree = await store.getProjectTree(projectId, { includeArchived });
      if (tree === null) {
        res.sendStatus(404);
        return;
      }
      res.json({ projectId, nodes: tree });
    } catch {
      res.sendStatus(500);
    }
  });

  // Phase 1: Cucumber tag resolution endpoint.
  router.get('/automation-bindings/resolve', async (req, res) => {
    const parsed = resolveTagQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid query parameters' });
      return;
    }
    try {
      const resolved = await store.resolveTag({
        framework: parsed.data.framework,
        repository: parsed.data.repository,
        tag: parsed.data.tag,
        includeArchived: parsed.data.includeArchived === 'true',
      });
      if (!resolved) {
        res.sendStatus(404);
        return;
      }
      res.json(resolved);
    } catch {
      res.sendStatus(500);
    }
  });

  // Phase 2: Filtered cursor-paginated history endpoint.
  router.get('/history/:resource', async (req, res) => {
    const table = resource(String(req.params['resource']));
    if (!table) {
      res.sendStatus(404);
      return;
    }
    const parsed = historyQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid query parameters' });
      return;
    }
    let cursor: { time: Date; id: string } | undefined;
    if (parsed.data.cursor) {
      try {
        const decoded: unknown = JSON.parse(
          Buffer.from(parsed.data.cursor, 'base64url').toString(),
        );
        if (
          !Array.isArray(decoded) ||
          decoded.length !== 2 ||
          (decoded[0] !== null && typeof decoded[0] !== 'string') ||
          !uuid.safeParse(decoded[1]).success
        ) {
          throw new Error('Bad cursor');
        }
        const time = decoded[0] === null ? new Date(0) : new Date(decoded[0]);
        if (!Number.isFinite(time.getTime()))
          throw new Error('Bad cursor time');
        cursor = { time, id: decoded[1] as string };
      } catch {
        res.status(400).json({ error: 'Invalid cursor' });
        return;
      }
    }
    const filter: MvpListFilter = {
      projectId: parsed.data.projectId,
      parentId: parsed.data.parentId === 'null' ? null : parsed.data.parentId,
      nodeId: parsed.data.nodeId,
      batchId: parsed.data.batchId,
      scenarioRunId: parsed.data.scenarioRunId,
      attemptId: parsed.data.attemptId,
      dataSetId: parsed.data.dataSetId,
      documentRequestId: parsed.data.documentRequestId,
      comparisonRunId: parsed.data.comparisonRunId,
      status: parsed.data.status,
      includeArchived:
        parsed.data.includeArchived === undefined
          ? undefined
          : parsed.data.includeArchived === 'true',
      limit: parsed.data.limit,
      cursor,
    };
    try {
      res.json(await store.listPage(table, filter));
    } catch (error) {
      res
        .status(
          error instanceof Error && /Unsupported .* filter/.test(error.message)
            ? 400
            : 500,
        )
        .json({ error: 'List failed' });
    }
  });

  router.post('/:resource', async (req, res) => {
    const table = resource(String(req.params['resource']));
    if (!table) {
      res.sendStatus(404);
      return;
    }
    const parsed = fields[table].safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid request fields' });
      return;
    }
    try {
      const result = await store.createOrReuse(
        table,
        randomUUID(),
        parsed.data as Record<string, unknown>,
      );
      res.status(result.reused ? 200 : 201).json(result.row);
    } catch (error) {
      res
        .status(dbFailure(error))
        .json({ error: 'Resource could not be created' });
    }
  });

  router.get('/:resource', async (req, res) => {
    const table = resource(String(req.params['resource']));
    if (!table) {
      res.sendStatus(404);
      return;
    }
    const filter = req.query['projectId'];
    if (
      filter !== undefined &&
      (typeof filter !== 'string' || !uuid.safeParse(filter).success)
    ) {
      res.sendStatus(400);
      return;
    }
    try {
      res.json(
        await store.list(
          table,
          typeof filter === 'string' ? filter : undefined,
        ),
      );
    } catch (error) {
      res
        .status(
          error instanceof Error &&
            error.message === 'Unsupported project filter'
            ? 400
            : 500,
        )
        .json({ error: 'List failed' });
    }
  });

  router.get('/:resource/:id', async (req, res) => {
    const table = resource(String(req.params['resource']));
    const id = String(req.params['id']);
    if (!table || !uuid.safeParse(id).success) {
      res.sendStatus(404);
      return;
    }
    try {
      const row = await store.get(table, id);
      if (!row) res.sendStatus(404);
      else res.json(row);
    } catch {
      res.sendStatus(500);
    }
  });

  router.post('/:resource/:id/archive', async (req, res) => {
    const table = String(req.params['resource']);
    const id = String(req.params['id']);
    if (
      !uuid.safeParse(id).success ||
      !['projects', 'project_nodes', 'test_cases'].includes(table)
    ) {
      res.sendStatus(404);
      return;
    }
    try {
      const row = await store.archive(
        table as 'projects' | 'project_nodes' | 'test_cases',
        id,
      );
      if (!row) res.sendStatus(404);
      else res.json(row);
    } catch {
      res.sendStatus(500);
    }
  });

  router.post('/:resource/:id/finish', async (req, res) => {
    const table = String(req.params['resource']);
    const id = String(req.params['id']);
    if (!uuid.safeParse(id).success) {
      res.sendStatus(400);
      return;
    }
    try {
      if (table === 'execution_batches') {
        const parsed = z
          .strictObject({ status: z.enum(['passed', 'failed', 'cancelled']) })
          .safeParse(req.body);
        if (!parsed.success) {
          res.sendStatus(400);
          return;
        }
        const result = await store.finishBatch(id, parsed.data.status);
        if (result.outcome === 'not_found') res.sendStatus(404);
        else if (result.outcome === 'conflict') res.sendStatus(409);
        else res.json(result.row);
      } else if (table === 'scenario_attempts') {
        const parsed = z
          .strictObject({
            status: z.enum(['passed', 'failed', 'blocked', 'skipped']),
            duration_ms: z.int().nonnegative().optional(),
          })
          .safeParse(req.body);
        if (!parsed.success) {
          res.sendStatus(400);
          return;
        }
        const result = await store.finishAttempt(
          id,
          parsed.data.status,
          parsed.data.duration_ms,
        );
        if (result.outcome === 'not_found') res.sendStatus(404);
        else if (result.outcome === 'conflict') res.sendStatus(409);
        else res.json(result.row);
      } else if (table === 'document_requests') {
        const parsed = z
          .strictObject({
            status: z.enum(['submitted', 'ready', 'failed', 'timed_out']),
          })
          .safeParse(req.body);
        if (!parsed.success) {
          res.sendStatus(400);
          return;
        }
        const result = await store.transitionDocumentRequest(
          id,
          parsed.data.status,
        );
        if (result.outcome === 'not_found') res.sendStatus(404);
        else if (result.outcome === 'conflict') res.sendStatus(409);
        else res.json(result.row);
      } else {
        res.sendStatus(404);
      }
    } catch {
      res.sendStatus(500);
    }
  });

  return router;
}
