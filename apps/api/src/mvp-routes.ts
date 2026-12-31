import type { ArtifactStoragePort } from '@intellidocqe/application';
import {
  artifactKindSchema,
  finishAttemptSchema,
  finishBatchSchema,
  historyQuerySchema,
  mvpResourceSchemas,
  resolveTagQuerySchema,
  transitionDocumentRequestSchema,
  uuidSchema,
} from '@intellidocqe/contracts';
import {
  mvpResources,
  type EvidenceOwner,
  type MvpListFilter,
  type MvpResource,
  type MvpStore,
} from '@intellidocqe/persistence';
import { Router, raw, type Response } from 'express';
import { createHash, randomUUID } from 'node:crypto';
import {
  EXTENSION_BY_KIND,
  decodeTimeIdCursor,
  sendEvidenceDownload,
} from './evidence-http.js';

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
  if (!uuidSchema.safeParse(ownerId).success) return null;
  if (ownerType === 'attempt') return { attemptId: ownerId };
  if (ownerType === 'document-request') return { documentRequestId: ownerId };
  if (ownerType === 'comparison-run') return { comparisonRunId: ownerId };
  return null;
}

export function createMvpRouter(
  store: MvpStore,
  storage?: ArtifactStoragePort,
  maxUploadMb = 20,
) {
  const router = Router();
  const rawEvidenceBody = raw({
    type: [
      'application/pdf',
      'application/json',
      'image/png',
      'text/plain',
      'application/octet-stream',
    ],
    limit: `${maxUploadMb}mb`,
  });

  if (storage) {
    const artifactStorage = storage;
    router.get('/evidence-download/:evidenceId', (req, res) =>
      sendEvidenceDownload(
        store,
        artifactStorage,
        String(req.params['evidenceId']),
        res,
      ),
    );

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
    if (!uuidSchema.safeParse(projectId).success) {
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

  // Phase 1: Framework-agnostic automation tag resolution endpoint.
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
      const decoded = decodeTimeIdCursor(parsed.data.cursor, {
        allowNullTime: true,
      });
      if (!decoded) {
        res.status(400).json({ error: 'Invalid cursor' });
        return;
      }
      cursor = decoded;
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
    const parsed = mvpResourceSchemas[table].safeParse(req.body);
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
      (typeof filter !== 'string' || !uuidSchema.safeParse(filter).success)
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
    if (!table || !uuidSchema.safeParse(id).success) {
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
      !uuidSchema.safeParse(id).success ||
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
    if (!uuidSchema.safeParse(id).success) {
      res.sendStatus(400);
      return;
    }
    try {
      if (table === 'execution_batches') {
        const parsed = finishBatchSchema.safeParse(req.body);
        if (!parsed.success) {
          res.sendStatus(400);
          return;
        }
        const result = await store.finishBatch(id, parsed.data.status);
        if (result.outcome === 'not_found') res.sendStatus(404);
        else if (result.outcome === 'conflict') res.sendStatus(409);
        else res.json(result.row);
      } else if (table === 'scenario_attempts') {
        const parsed = finishAttemptSchema.safeParse(req.body);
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
        const parsed = transitionDocumentRequestSchema.safeParse(req.body);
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
