import { describe, expect, it } from 'vitest';
import {
  CONTRACT_VERSION,
  attemptEventsQuerySchema,
  comparisonFindingsQuerySchema,
  createBaselineSchema,
  createBaselineVersionSchema,
  finishAttemptSchema,
  finishBatchSchema,
  idempotencyKeySchema,
  listBaselinesQuerySchema,
  mvpResourceSchemas,
  projectSummaryQuerySchema,
  reportHistoryQuerySchema,
  submitComparisonRunSchema,
  transitionDocumentRequestSchema,
  uploadBaselineVersionQuerySchema,
} from '../src/index.js';

const id1 = '11111111-1111-4111-8111-111111111111';
const id2 = '22222222-2222-4222-8222-222222222222';
const id3 = '33333333-3333-4333-8333-333333333333';

describe('@intellidocqe/contracts v1', () => {
  it('exports v1 contract version', () => {
    expect(CONTRACT_VERSION).toBe('v1');
  });

  it('rejects unknown fields in strict ingestion schemas', () => {
    expect(
      mvpResourceSchemas.execution_batches.safeParse({
        project_id: id1,
        external_run_id: 'ci-run-1',
        framework: 'generic-http',
        environment: 'qa',
        extra: 'nope',
      }).success,
    ).toBe(false);

    expect(
      mvpResourceSchemas.execution_batches.safeParse({
        project_id: id1,
        external_run_id: 'ci-run-1',
        framework: 'generic-http',
        environment: 'qa',
      }).success,
    ).toBe(true);
  });

  it('requires exactly one owner on evidence_links', () => {
    expect(
      mvpResourceSchemas.evidence_links.safeParse({
        artifact_id: id1,
        kind: 'pdf',
      }).success,
    ).toBe(false);

    expect(
      mvpResourceSchemas.evidence_links.safeParse({
        artifact_id: id1,
        attempt_id: id2,
        comparison_run_id: id3,
        kind: 'pdf',
      }).success,
    ).toBe(false);

    expect(
      mvpResourceSchemas.evidence_links.safeParse({
        artifact_id: id1,
        attempt_id: id2,
        kind: 'report',
      }).success,
    ).toBe(true);
  });

  it('validates finish and transition payloads strictly', () => {
    expect(finishBatchSchema.safeParse({ status: 'passed' }).success).toBe(
      true,
    );
    expect(finishBatchSchema.safeParse({ status: 'running' }).success).toBe(
      false,
    );
    expect(
      finishAttemptSchema.safeParse({ status: 'passed', duration_ms: 120 })
        .success,
    ).toBe(true);
    expect(
      finishAttemptSchema.safeParse({ status: 'passed', duration_ms: -1 })
        .success,
    ).toBe(false);
    expect(
      transitionDocumentRequestSchema.safeParse({ status: 'ready' }).success,
    ).toBe(true);
    expect(
      transitionDocumentRequestSchema.safeParse({ status: 'pending' }).success,
    ).toBe(false);
  });

  it('validates comparison run submission and idempotency keys', () => {
    expect(
      submitComparisonRunSchema.safeParse({
        baselineVersionId: id1,
        source: { type: 'local', documentId: 'doc_123' },
        comparisonOptions: { ignoreWhitespace: false },
        timeoutSeconds: 60,
        scenarioAttemptId: id2,
        documentRequestId: id3,
      }).success,
    ).toBe(true);

    expect(
      submitComparisonRunSchema.safeParse({
        baselineVersionId: id1,
        source: { type: 'local', documentId: 'doc_123' },
        comparisonOptions: { ignoreWhitespace: false },
        timeoutSeconds: 5,
      }).success,
    ).toBe(false);

    expect(idempotencyKeySchema.safeParse('short').success).toBe(false);
    expect(idempotencyKeySchema.safeParse('valid_key-1234').success).toBe(true);
  });

  it('coerces and bounds reporting query parameters', () => {
    const summary = projectSummaryQuerySchema.safeParse({
      environment: 'staging',
      from: '2026-12-01T00:00:00.000Z',
      to: '2026-12-31T00:00:00.000Z',
      includeArchived: 'false',
    });
    expect(summary.success).toBe(true);
    expect(
      projectSummaryQuerySchema.safeParse({ from: 'not-a-date' }).success,
    ).toBe(false);

    const history = reportHistoryQuerySchema.safeParse({
      automationStatus: 'passed',
      comparisonStatus: 'completed',
      verdict: 'mismatch',
      limit: '25',
    });
    expect(history.success).toBe(true);
    if (history.success) expect(history.data.limit).toBe(25);
    expect(reportHistoryQuerySchema.safeParse({ limit: '101' }).success).toBe(
      false,
    );

    const events = attemptEventsQuerySchema.safeParse({
      eventType: 'comparison.queued',
    });
    expect(events.success).toBe(true);
    if (events.success) expect(events.data.limit).toBe(50);

    const findings = comparisonFindingsQuerySchema.safeParse({
      pageNo: '2',
      severity: 'error',
      limit: '20',
      offset: '10',
    });
    expect(findings.success).toBe(true);
    if (findings.success) {
      expect(findings.data.pageNo).toBe(2);
      expect(findings.data.limit).toBe(20);
      expect(findings.data.offset).toBe(10);
    }
    expect(
      comparisonFindingsQuerySchema.safeParse({ limit: '201' }).success,
    ).toBe(false);
    expect(
      comparisonFindingsQuerySchema.safeParse({ offset: '-1' }).success,
    ).toBe(false);
  });

  it('validates baseline management schemas strictly', () => {
    expect(
      createBaselineSchema.safeParse({
        name: 'Policy Golden',
        projectId: id1,
        documentType: 'policy',
      }).success,
    ).toBe(true);
    expect(createBaselineSchema.safeParse({ name: '   ' }).success).toBe(false);
    expect(
      createBaselineSchema.safeParse({ name: 'Golden', extra: true }).success,
    ).toBe(false);

    const list = listBaselinesQuerySchema.safeParse({
      projectId: id1,
      documentType: 'policy',
      includeArchived: 'true',
      limit: '10',
    });
    expect(list.success).toBe(true);
    if (list.success) expect(list.data.limit).toBe(10);
    expect(listBaselinesQuerySchema.safeParse({ limit: '101' }).success).toBe(
      false,
    );

    expect(
      createBaselineVersionSchema.safeParse({ artifactId: id2, version: 2 })
        .success,
    ).toBe(true);
    expect(
      createBaselineVersionSchema.safeParse({ artifactId: id2, version: 0 })
        .success,
    ).toBe(false);
    expect(
      uploadBaselineVersionQuerySchema.safeParse({ version: '3' }).success,
    ).toBe(true);
    expect(
      uploadBaselineVersionQuerySchema.safeParse({ version: '-1' }).success,
    ).toBe(false);
  });
});
