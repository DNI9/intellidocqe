import type {
  RunService,
  StoredRun,
  SubmitRun,
  RunStatus,
} from '@intellidocqe/application';
import { RunError } from '@intellidocqe/application';
import { createHash } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';

const uuid = z.uuid();
const request = z.strictObject({
  baselineVersionId: uuid,
  source: z.strictObject({
    type: z.literal('local'),
    documentId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/),
  }),
  comparisonOptions: z.strictObject({ ignoreWhitespace: z.boolean() }),
  timeoutSeconds: z.number().int().min(10).max(3600),
  scenarioAttemptId: uuid.optional(),
  documentRequestId: uuid.optional(),
});
const query = z.strictObject({
  status: z
    .enum(['queued', 'waiting', 'running', 'completed', 'failed', 'timed_out'])
    .optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.string().max(512).optional(),
});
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
    const parsed = request.safeParse(req.body);
    const key = req.get('Idempotency-Key');
    if (
      !parsed.success ||
      (key !== undefined && !/^[A-Za-z0-9_-]{8,128}$/.test(key))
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
    const id = uuid.safeParse(req.params['runId']);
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
    const parsed = query.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ code: 'INVALID_QUERY' });
      return;
    }
    let cursor: { createdAt: Date; id: string } | undefined;
    if (parsed.data.cursor) {
      try {
        const decoded: unknown = JSON.parse(
          Buffer.from(parsed.data.cursor, 'base64url').toString(),
        );
        if (
          !Array.isArray(decoded) ||
          decoded.length !== 2 ||
          typeof decoded[0] !== 'string' ||
          !uuid.safeParse(decoded[1]).success
        )
          throw Error();
        const createdAt = new Date(decoded[0]);
        if (!Number.isFinite(createdAt.getTime())) throw Error();
        cursor = { createdAt, id: decoded[1] as string };
      } catch {
        res.status(400).json({ code: 'INVALID_CURSOR' });
        return;
      }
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
