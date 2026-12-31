import type { createLocalArtifactStorage } from '@intellidocqe/artifact-storage';
import {
  mvpResources,
  type MvpResource,
  type MvpStore,
} from '@intellidocqe/persistence';
import { Router, raw } from 'express';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';

const uuid = z.uuid();
const key = z.string().min(1).max(128);
const name = z.string().trim().min(1).max(200);
const optionalUuid = uuid.nullable().optional();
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
    payload_sha256: z.string().regex(/^[0-9a-f]{64}$/),
    schema_version: key,
  }),
  execution_batches: z.strictObject({
    project_id: uuid,
    external_run_id: key,
    framework: key,
    environment: key,
    git_commit: key.optional(),
  }),
  scenario_runs: z.strictObject({
    project_id: uuid,
    batch_id: uuid,
    test_case_id: uuid,
    example_key: key.optional(),
    external_execution_id: key,
  }),
  scenario_attempts: z.strictObject({
    scenario_run_id: uuid,
    attempt_number: z.int().positive(),
    data_version_id: optionalUuid,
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
      kind: z.enum(['pdf', 'report', 'screenshot', 'log', 'payload', 'other']),
    })
    .refine(
      (v) =>
        [v.attempt_id, v.document_request_id, v.comparison_run_id].filter(
          Boolean,
        ).length === 1,
    ),
};
function resource(value: string): MvpResource | null {
  return mvpResources.includes(value as MvpResource)
    ? (value as MvpResource)
    : null;
}
function dbFailure(error: unknown): number {
  if (error && typeof error === 'object' && 'code' in error) {
    if (error.code === '23505') return 409;
    if (
      error.code === '23503' ||
      error.code === '23514' ||
      error.code === '23502'
    )
      return 422;
  }
  return 500;
}
export function createMvpRouter(
  store: MvpStore,
  storage?: ReturnType<typeof createLocalArtifactStorage>,
) {
  const router = Router();
  if (storage) {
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
        const bytes = await storage.read(artifact);
        res.set({
          'Content-Type': 'application/pdf',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        });
        res.send(Buffer.from(bytes));
      } catch {
        res.sendStatus(500);
      }
    });
    router.post(
      '/evidence-upload/:attemptId',
      raw({ type: 'application/pdf', limit: '20mb' }),
      async (req, res) => {
        const attemptId = String(req.params['attemptId']);
        if (!uuid.safeParse(attemptId).success || !Buffer.isBuffer(req.body)) {
          res.sendStatus(400);
          return;
        }
        try {
          const artifact = await storage.putPdf(req.body);
          const link = await store.registerArtifactAndEvidence({
            artifactId: randomUUID(),
            evidenceId: randomUUID(),
            attemptId,
            kind: 'pdf',
            ...artifact,
          });
          res.status(201).json({
            evidence: link,
            artifact: {
              sha256: artifact.sha256,
              sizeBytes: String(artifact.sizeBytes),
            },
          });
        } catch (error) {
          if (
            error instanceof Error &&
            /Invalid PDF|size limit/.test(error.message)
          ) {
            res.status(415).json({ error: 'Invalid PDF' });
            return;
          }
          res.status(422).json({ error: 'Artifact could not be registered' });
        }
      },
    );
  }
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
          .strict()
          .safeParse(req.body);
        if (!parsed.success) {
          res.sendStatus(400);
          return;
        }
        const row = await store.finishBatch(id, parsed.data.status);
        if (!row) res.sendStatus(409);
        else res.json(row);
      } else if (table === 'scenario_attempts') {
        const parsed = z
          .strictObject({
            status: z.enum(['passed', 'failed', 'blocked', 'skipped']),
          })
          .strict()
          .safeParse(req.body);
        if (!parsed.success) {
          res.sendStatus(400);
          return;
        }
        const row = await store.finishAttempt(id, parsed.data.status);
        if (!row) res.sendStatus(409);
        else res.json(row);
      } else res.sendStatus(404);
    } catch {
      res.sendStatus(500);
    }
  });
  return router;
}
