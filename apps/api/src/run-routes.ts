import type {
  RunService,
  StoredRun,
  SubmitRun,
  RunStatus,
} from '@intellidocqe/application';
import { RunError } from '@intellidocqe/application';
import {
  comparisonRunListQuerySchema,
  idempotencyKeySchema,
  submitComparisonRunSchema,
  uuidSchema,
} from '@intellidocqe/contracts';
import { createHash } from 'node:crypto';
import { Router } from 'express';
import { decodeTimeIdCursor } from './evidence-http.js';

export function hashRun(input: SubmitRun): string {
  const parts: Array<string | boolean | number> = [
    input.baselineVersionId.toLowerCase(),
    input.source.type,
    input.source.documentId,
    input.comparisonOptions.ignoreWhitespace,
    input.timeoutSeconds,
  ];
  // Preserve legacy request hashes when no Phase 3 links are provided.
  if (
    input.scenarioAttemptId !== undefined ||
    input.documentRequestId !== undefined
  ) {
    parts.push(
      input.scenarioAttemptId?.toLowerCase() ?? '',
      input.documentRequestId?.toLowerCase() ?? '',
    );
  }
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}
function present(run: StoredRun) {
  return {
    id: run.id,
    baselineVersionId: run.baselineVersionId,
    source: { type: run.sourceType, documentId: run.sourceReference },
    comparisonOptions: run.settings,
    scenarioAttemptId: run.scenarioAttemptId,
    documentRequestId: run.documentRequestId,
    status: run.status,
    verdict: run.verdict,
    failureCode: run.failureCode,
    deadlineAt: run.deadlineAt,
    createdAt: run.createdAt,
    finishedAt: run.finishedAt,
  };
}
export function createRunRouter(service: RunService) {
  const router = Router();
  router.post('/', async (req, res) => {
    const parsed = submitComparisonRunSchema.safeParse(req.body);
    const key = req.get('Idempotency-Key');
    if (
      !parsed.success ||
      (key !== undefined && !idempotencyKeySchema.safeParse(key).success)
    ) {
      res.status(400).json({ code: 'INVALID_REQUEST' });
      return;
    }
    try {
      const result = await service.submit(parsed.data, key ?? null);
      res.setHeader('Location', `/api/v1/comparison-runs/${result.run.id}`);
      res.status(result.reused ? 200 : 201).json(present(result.run));
    } catch (error) {
      if (error instanceof RunError) {
        const status =
          error.code === 'BASELINE_NOT_FOUND'
            ? 404
            : error.code === 'INVALID_LINK'
              ? 422
              : 409;
        res.status(status).json({ code: error.code });
        return;
      }
      res.status(500).json({ code: 'INTERNAL_ERROR' });
    }
  });
  router.get('/:runId', async (req, res) => {
    const id = uuidSchema.safeParse(req.params['runId']);
    if (!id.success) {
      res.status(400).json({ code: 'INVALID_RUN_ID' });
      return;
    }
    try {
      const run = await service.get(id.data);
      if (!run) {
        res.status(404).json({ code: 'NOT_FOUND' });
        return;
      }
      res.json(present(run));
    } catch {
      res.status(500).json({ code: 'INTERNAL_ERROR' });
    }
  });
  router.get('/', async (req, res) => {
    const parsed = comparisonRunListQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ code: 'INVALID_QUERY' });
      return;
    }
    let cursor: { createdAt: Date; id: string } | undefined;
    if (parsed.data.cursor) {
      const decoded = decodeTimeIdCursor(parsed.data.cursor);
      if (!decoded) {
        res.status(400).json({ code: 'INVALID_CURSOR' });
        return;
      }
      cursor = { createdAt: decoded.time, id: decoded.id };
    }
    try {
      const filter: {
        status?: RunStatus;
        limit: number;
        cursor?: { createdAt: Date; id: string };
      } = { limit: parsed.data.limit };
      if (parsed.data.status) filter.status = parsed.data.status;
      if (cursor) filter.cursor = cursor;
      const page = await service.list(filter);
      res.json({ items: page.items.map(present), nextCursor: page.nextCursor });
    } catch {
      res.status(500).json({ code: 'INTERNAL_ERROR' });
    }
  });
  return router;
}
