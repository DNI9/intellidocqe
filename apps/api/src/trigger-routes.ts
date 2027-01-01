import {
  TriggerError,
  type JsonObject,
  type TriggerInput,
  type TriggerService,
} from '@intellidocqe/application';
import {
  idempotencyKeySchema,
  triggerWorkflowSchema,
} from '@intellidocqe/contracts';
import { Router } from 'express';
import { createHash } from 'node:crypto';

export function hashTrigger(input: TriggerInput): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        testCaseId: input.testCaseId ?? null,
        binding: input.binding ?? null,
        projectKey: input.projectKey ?? null,
        caseKey: input.caseKey ?? null,
        environment: input.environment,
        externalRunId: input.externalRunId ?? null,
        externalExecutionId: input.externalExecutionId ?? null,
        exampleKey: input.exampleKey ?? null,
        gitCommit: input.gitCommit ?? null,
        ciId: input.ciId ?? null,
        tags: input.tags ?? null,
        durationMs: input.durationMs ?? null,
        steps: input.steps ?? null,
        documentType: input.documentType,
        sourceReference: input.sourceReference ?? null,
        mode: input.mode,
        correlationId: input.correlationId ?? null,
        baselineVersionId: input.baselineVersionId ?? null,
        baselineId: input.baselineId ?? null,
        baselineVersion: input.baselineVersion ?? null,
        ignoreWhitespace: input.ignoreWhitespace,
        timeoutSeconds: input.timeoutSeconds,
        automationStatus: input.automationStatus,
        closeBatch: input.closeBatch ?? null,
        payload: input.payload ?? null,
      }),
    )
    .digest('hex');
}

export function createTriggerRouter(service: TriggerService) {
  const router = Router();

  router.post('/', async (req, res) => {
    const parsed = triggerWorkflowSchema.safeParse(req.body);
    const key = req.get('Idempotency-Key');
    if (
      !parsed.success ||
      (key !== undefined && !idempotencyKeySchema.safeParse(key).success)
    ) {
      res.status(400).json({
        code: 'INVALID_REQUEST',
        error: parsed.success
          ? 'Invalid Idempotency-Key header'
          : (parsed.error.issues[0]?.message ?? 'Invalid trigger payload'),
      });
      return;
    }

    try {
      const { payload, ...rest } = parsed.data;
      const input: TriggerInput = {
        ...rest,
        ...(payload ? { payload: payload as JsonObject } : {}),
      };
      const result = await service.trigger(input, key ?? null);
      res.setHeader('Location', `/api/v1/reports/attempts/${result.attemptId}`);
      res.status(result.reused ? 200 : 201).json(result);
    } catch (error) {
      if (error instanceof TriggerError) {
        const status =
          error.code === 'TEST_CASE_NOT_FOUND' ||
          error.code === 'BASELINE_NOT_FOUND'
            ? 404
            : error.code === 'BASELINE_AMBIGUOUS' ||
                error.code === 'IDEMPOTENCY_CONFLICT'
              ? 409
              : 400;
        res.status(status).json({ code: error.code, error: error.message });
        return;
      }
      res.status(500).json({ code: 'INTERNAL_ERROR' });
    }
  });

  return router;
}
