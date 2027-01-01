import { z } from 'zod';

export const CONTRACT_VERSION = 'v1' as const;

export const uuidSchema = z.uuid();
export const keySchema = z.string().min(1).max(128);
export const nameSchema = z.string().trim().min(1).max(200);
export const optionalUuidSchema = uuidSchema.nullable().optional();
export const sha256Schema = z.string().regex(/^[0-9a-f]{64}$/);
export const documentIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/);
export const idempotencyKeySchema = z.string().regex(/^[A-Za-z0-9_-]{8,128}$/);

export const artifactKindSchema = z.enum([
  'pdf',
  'report',
  'screenshot',
  'log',
  'payload',
  'other',
]);
export type ArtifactKindContract = z.infer<typeof artifactKindSchema>;

export const runStatusSchema = z.enum([
  'queued',
  'waiting',
  'running',
  'completed',
  'failed',
  'timed_out',
]);
export const runVerdictSchema = z.enum(['match', 'mismatch']);
export const batchStatusSchema = z.enum([
  'running',
  'passed',
  'failed',
  'cancelled',
]);
export const attemptStatusSchema = z.enum([
  'running',
  'passed',
  'failed',
  'blocked',
  'skipped',
]);
export const stepStatusSchema = z.enum([
  'passed',
  'failed',
  'skipped',
  'blocked',
]);
export const documentRequestStatusSchema = z.enum([
  'pending',
  'submitted',
  'ready',
  'failed',
  'timed_out',
]);

// Phase 1-4 catalog, execution ingestion, document request, and evidence schemas.
// Strictly framework-agnostic (no Cucumber or runner-specific coupling).
export const mvpResourceSchemas = {
  projects: z.strictObject({ project_key: keySchema, name: nameSchema }),
  project_node_types: z.strictObject({
    project_id: uuidSchema,
    type_key: keySchema,
    label: nameSchema,
    depth: z.int().min(1).max(12),
  }),
  project_nodes: z.strictObject({
    project_id: uuidSchema,
    parent_id: optionalUuidSchema,
    node_type_id: uuidSchema,
    node_key: keySchema,
    name: nameSchema,
  }),
  test_cases: z.strictObject({
    project_id: uuidSchema,
    node_id: uuidSchema,
    case_key: keySchema,
    name: nameSchema,
  }),
  automation_bindings: z.strictObject({
    test_case_id: uuidSchema,
    framework: keySchema,
    repository: keySchema,
    scenario_key: keySchema,
    tag: keySchema,
  }),
  test_data_sets: z.strictObject({
    project_id: uuidSchema,
    data_key: keySchema,
    name: nameSchema,
  }),
  test_data_versions: z.strictObject({
    data_set_id: uuidSchema,
    version: z.int().positive(),
    payload_artifact_id: optionalUuidSchema,
    payload_sha256: sha256Schema,
    schema_version: keySchema,
  }),
  execution_batches: z.strictObject({
    project_id: uuidSchema,
    external_run_id: keySchema,
    framework: keySchema,
    environment: keySchema,
    git_commit: keySchema.optional(),
    ci_id: keySchema.optional(),
  }),
  scenario_runs: z.strictObject({
    project_id: uuidSchema,
    batch_id: uuidSchema,
    test_case_id: uuidSchema,
    example_key: keySchema.optional(),
    external_execution_id: keySchema,
    tags: z.array(keySchema).max(100).optional(),
  }),
  scenario_attempts: z.strictObject({
    scenario_run_id: uuidSchema,
    attempt_number: z.int().positive(),
    data_version_id: optionalUuidSchema,
    duration_ms: z.int().nonnegative().optional(),
  }),
  step_results: z.strictObject({
    attempt_id: uuidSchema,
    sequence_no: z.int().nonnegative(),
    name: nameSchema,
    status: stepStatusSchema,
    duration_ms: z.int().nonnegative().optional(),
    error_message: z.string().max(4000).optional(),
  }),
  execution_events: z.strictObject({
    attempt_id: uuidSchema,
    event_key: keySchema,
    event_type: keySchema,
    safe_metadata: z.record(z.string(), z.unknown()).optional(),
  }),
  document_requests: z.strictObject({
    attempt_id: uuidSchema,
    request_key: keySchema,
    document_type: keySchema,
    source_type: z.literal('local'),
    source_reference: keySchema,
    mode: z.literal('fetch-only'),
    payload_artifact_id: optionalUuidSchema,
    payload_hash: sha256Schema.optional(),
    correlation_id: keySchema.optional(),
    deadline_at: z.iso.datetime(),
  }),
  document_request_attempts: z.strictObject({
    document_request_id: uuidSchema,
    attempt_number: z.int().positive(),
    operation: z.enum(['submit', 'poll', 'retrieve']),
    status: z.enum(['success', 'pending', 'error']),
    error_code: keySchema.optional(),
  }),
  evidence_links: z
    .strictObject({
      artifact_id: uuidSchema,
      attempt_id: optionalUuidSchema,
      document_request_id: optionalUuidSchema,
      comparison_run_id: optionalUuidSchema,
      kind: artifactKindSchema,
    })
    .refine(
      (v) =>
        [v.attempt_id, v.document_request_id, v.comparison_run_id].filter(
          Boolean,
        ).length === 1,
    ),
} as const;

export type MvpResourceName = keyof typeof mvpResourceSchemas;

export const finishBatchSchema = z.strictObject({
  status: z.enum(['passed', 'failed', 'cancelled']),
});
export const finishAttemptSchema = z.strictObject({
  status: stepStatusSchema,
  duration_ms: z.int().nonnegative().optional(),
});
export const transitionDocumentRequestSchema = z.strictObject({
  status: z.enum(['submitted', 'ready', 'failed', 'timed_out']),
});

export const historyQuerySchema = z.strictObject({
  projectId: uuidSchema.optional(),
  parentId: z.union([uuidSchema, z.literal('null')]).optional(),
  nodeId: uuidSchema.optional(),
  batchId: uuidSchema.optional(),
  scenarioRunId: uuidSchema.optional(),
  attemptId: uuidSchema.optional(),
  dataSetId: uuidSchema.optional(),
  documentRequestId: uuidSchema.optional(),
  comparisonRunId: uuidSchema.optional(),
  status: keySchema.optional(),
  includeArchived: z.enum(['true', 'false']).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z.string().max(512).optional(),
});

export const resolveTagQuerySchema = z.strictObject({
  framework: keySchema,
  repository: keySchema,
  tag: keySchema,
  includeArchived: z.enum(['true', 'false']).optional(),
});

// Comparison-run submission and listing schemas.
export const submitComparisonRunSchema = z.strictObject({
  baselineVersionId: uuidSchema,
  source: z.strictObject({
    type: z.literal('local'),
    documentId: documentIdSchema,
  }),
  comparisonOptions: z.strictObject({ ignoreWhitespace: z.boolean() }),
  timeoutSeconds: z.number().int().min(10).max(3600),
  scenarioAttemptId: uuidSchema.optional(),
  documentRequestId: uuidSchema.optional(),
});
export type SubmitComparisonRunContract = z.infer<
  typeof submitComparisonRunSchema
>;

export const comparisonRunListQuerySchema = z.strictObject({
  status: runStatusSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.string().max(512).optional(),
});

// Phase 8 reporting API query schemas.
export const projectSummaryQuerySchema = z.strictObject({
  environment: keySchema.optional(),
  from: z.iso.datetime().optional(),
  to: z.iso.datetime().optional(),
  includeArchived: z.enum(['true', 'false']).optional(),
});

export const reportHistoryQuerySchema = z.strictObject({
  testCaseId: uuidSchema.optional(),
  nodeId: uuidSchema.optional(),
  batchId: uuidSchema.optional(),
  environment: keySchema.optional(),
  automationStatus: attemptStatusSchema.optional(),
  comparisonStatus: runStatusSchema.optional(),
  verdict: runVerdictSchema.optional(),
  from: z.iso.datetime().optional(),
  to: z.iso.datetime().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.string().max(512).optional(),
});

export const attemptEventsQuerySchema = z.strictObject({
  eventType: keySchema.optional(),
  from: z.iso.datetime().optional(),
  to: z.iso.datetime().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z.string().max(512).optional(),
});

export const comparisonFindingsQuerySchema = z.strictObject({
  pageNo: z.coerce.number().int().positive().optional(),
  severity: z.enum(['info', 'warning', 'error']).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

// Baseline management API schemas.
export const createBaselineSchema = z.strictObject({
  name: nameSchema,
  projectId: uuidSchema.optional(),
  documentType: keySchema.optional(),
});

export const listBaselinesQuerySchema = z.strictObject({
  projectId: uuidSchema.optional(),
  documentType: keySchema.optional(),
  includeArchived: z.enum(['true', 'false']).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.string().max(512).optional(),
});

export const createBaselineVersionSchema = z.strictObject({
  artifactId: uuidSchema,
  version: z.int().positive().optional(),
});

export const uploadBaselineVersionQuerySchema = z.strictObject({
  version: z.coerce.number().int().positive().optional(),
});

// Single-call workflow trigger schema (POST /api/v1/triggers).
export const triggerStepSchema = z.strictObject({
  sequenceNo: z.int().nonnegative().optional(),
  name: nameSchema,
  status: stepStatusSchema,
  durationMs: z.int().nonnegative().optional(),
  errorMessage: z.string().max(4000).optional(),
});

export const triggerWorkflowSchema = z
  .strictObject({
    testCaseId: uuidSchema.optional(),
    binding: z
      .strictObject({
        framework: keySchema,
        repository: keySchema,
        tag: keySchema,
      })
      .optional(),
    projectKey: keySchema.optional(),
    caseKey: keySchema.optional(),
    environment: keySchema.default('default'),
    externalRunId: keySchema.optional(),
    externalExecutionId: keySchema.optional(),
    exampleKey: keySchema.optional(),
    gitCommit: keySchema.optional(),
    ciId: keySchema.optional(),
    tags: z.array(keySchema).max(100).optional(),
    automationStatus: attemptStatusSchema.default('passed'),
    durationMs: z.int().nonnegative().optional(),
    steps: z.array(triggerStepSchema).max(200).optional(),
    documentType: keySchema,
    sourceReference: documentIdSchema.optional(),
    mode: z
      .enum(['trigger-and-fetch', 'fetch-only'])
      .default('trigger-and-fetch'),
    correlationId: keySchema.optional(),
    payload: z.record(z.string(), z.unknown()).optional(),
    baselineVersionId: uuidSchema.optional(),
    baselineId: uuidSchema.optional(),
    baselineVersion: z.int().positive().optional(),
    ignoreWhitespace: z.boolean().default(false),
    timeoutSeconds: z.number().int().min(10).max(3600).default(120),
    closeBatch: z.boolean().optional(),
  })
  .superRefine((v, ctx) => {
    const hasId = Boolean(v.testCaseId);
    const hasBinding = Boolean(v.binding);
    const hasKeyPair = Boolean(v.projectKey && v.caseKey);
    const count = [hasId, hasBinding, hasKeyPair].filter(Boolean).length;
    if (count !== 1) {
      ctx.addIssue({
        code: 'custom',
        message:
          'Provide exactly one of testCaseId, binding, or projectKey + caseKey',
      });
    }
    if (Boolean(v.projectKey) !== Boolean(v.caseKey)) {
      ctx.addIssue({
        code: 'custom',
        message: 'projectKey and caseKey must be provided together',
      });
    }
    if (v.baselineVersion !== undefined && !v.baselineId) {
      ctx.addIssue({
        code: 'custom',
        message: 'baselineVersion requires baselineId',
      });
    }
  });
export type TriggerWorkflowContract = z.infer<typeof triggerWorkflowSchema>;

export const projectEventsQuerySchema = z.strictObject({
  eventType: keySchema.optional(),
  attemptId: uuidSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
  cursor: z.string().max(512).optional(),
});

export { buildOpenApiDocument, type OpenApiDocument } from './openapi.js';
