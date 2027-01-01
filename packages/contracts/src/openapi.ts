import { z } from 'zod';
import {
  CONTRACT_VERSION,
  artifactKindSchema,
  attemptEventsQuerySchema,
  attemptStatusSchema,
  batchStatusSchema,
  comparisonFindingsQuerySchema,
  comparisonRunListQuerySchema,
  createBaselineSchema,
  createBaselineVersionSchema,
  documentIdSchema,
  documentRequestStatusSchema,
  finishAttemptSchema,
  finishBatchSchema,
  historyQuerySchema,
  idempotencyKeySchema,
  listBaselinesQuerySchema,
  mvpResourceSchemas,
  projectEventsQuerySchema,
  projectSummaryQuerySchema,
  reportHistoryQuerySchema,
  resolveTagQuerySchema,
  runStatusSchema,
  runVerdictSchema,
  stepStatusSchema,
  submitComparisonRunSchema,
  transitionDocumentRequestSchema,
  triggerWorkflowSchema,
  uploadBaselineVersionQuerySchema,
  uuidSchema,
  type MvpResourceName,
} from './index.js';

export type JsonSchemaObject = Record<string, unknown>;

export interface OpenApiParameter {
  name: string;
  in: 'path' | 'query' | 'header';
  required?: boolean;
  description?: string;
  schema: JsonSchemaObject;
}

export interface OpenApiMediaType {
  schema: JsonSchemaObject;
}

export interface OpenApiResponse {
  description: string;
  headers?: Record<string, { description: string; schema: JsonSchemaObject }>;
  content?: Record<string, OpenApiMediaType>;
}

export interface OpenApiOperation {
  tags: string[];
  operationId: string;
  summary: string;
  description?: string;
  parameters?: OpenApiParameter[];
  requestBody?: {
    required: boolean;
    description?: string;
    content: Record<string, OpenApiMediaType>;
  };
  responses: Record<string, OpenApiResponse>;
}

export type OpenApiPathItem = Partial<
  Record<'get' | 'post' | 'put' | 'patch' | 'delete', OpenApiOperation>
>;

export interface OpenApiDocument {
  openapi: '3.1.0';
  info: {
    title: string;
    version: string;
    description: string;
  };
  servers: Array<{ url: string; description: string }>;
  tags: Array<{ name: string; description: string }>;
  paths: Record<string, OpenApiPathItem>;
  components: {
    schemas: Record<string, JsonSchemaObject>;
  };
}

function toSchema(schema: z.ZodType): JsonSchemaObject {
  const json = z.toJSONSchema(schema, {
    target: 'draft-2020-12',
    io: 'input',
  }) as JsonSchemaObject;
  delete json['$schema'];
  return json;
}

function ref(name: string): JsonSchemaObject {
  return { $ref: `#/components/schemas/${name}` };
}

function jsonContent(
  schema: JsonSchemaObject,
): Record<string, OpenApiMediaType> {
  return { 'application/json': { schema } };
}

function problemResponse(description: string): OpenApiResponse {
  return {
    description,
    content: { 'application/problem+json': { schema: ref('ProblemDetails') } },
  };
}

function codeErrorResponse(description: string): OpenApiResponse {
  return {
    description,
    content: jsonContent(ref('CodeError')),
  };
}

function messageErrorResponse(description: string): OpenApiResponse {
  return {
    description,
    content: jsonContent(ref('MessageError')),
  };
}

function queryParamsFromSchema(schema: z.ZodType): OpenApiParameter[] {
  const json = toSchema(schema);
  const properties = (json['properties'] ?? {}) as Record<
    string,
    JsonSchemaObject
  >;
  const required = new Set(
    Array.isArray(json['required']) ? (json['required'] as string[]) : [],
  );
  return Object.entries(properties).map(([name, propSchema]) => ({
    name,
    in: 'query' as const,
    required: required.has(name),
    schema: propSchema,
  }));
}

function uuidPathParam(name: string, description: string): OpenApiParameter {
  return {
    name,
    in: 'path',
    required: true,
    description,
    schema: toSchema(uuidSchema),
  };
}

function toPascal(value: string): string {
  return value
    .split(/[_-]/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join('');
}

const archivableResources = new Set<MvpResourceName>([
  'projects',
  'project_nodes',
  'test_cases',
]);
const finishSchemas: Partial<
  Record<MvpResourceName, { schemaName: string; summary: string }>
> = {
  execution_batches: {
    schemaName: 'FinishBatchRequest',
    summary: 'Finish an execution batch',
  },
  scenario_attempts: {
    schemaName: 'FinishAttemptRequest',
    summary: 'Finish a scenario attempt (independent of background comparison)',
  },
  document_requests: {
    schemaName: 'TransitionDocumentRequest',
    summary: 'Transition a document request status',
  },
};

function hasProjectIdField(resource: MvpResourceName): boolean {
  const json = toSchema(mvpResourceSchemas[resource]);
  const props = json['properties'] as Record<string, unknown> | undefined;
  return props !== undefined && 'project_id' in props;
}

const nullableString: JsonSchemaObject = { type: ['string', 'null'] };
const nullableDateTime: JsonSchemaObject = {
  type: ['string', 'null'],
  format: 'date-time',
};
const nullableInteger: JsonSchemaObject = { type: ['integer', 'null'] };
const nullableNumber: JsonSchemaObject = { type: ['number', 'null'] };

export function buildOpenApiDocument(): OpenApiDocument {
  const mvpResourceNames = Object.keys(mvpResourceSchemas) as MvpResourceName[];
  const schemas: Record<string, JsonSchemaObject> = {
    ArtifactKind: toSchema(artifactKindSchema),
    RunStatus: toSchema(runStatusSchema),
    RunVerdict: toSchema(runVerdictSchema),
    BatchStatus: toSchema(batchStatusSchema),
    AttemptStatus: toSchema(attemptStatusSchema),
    StepStatus: toSchema(stepStatusSchema),
    DocumentRequestStatus: toSchema(documentRequestStatusSchema),

    ProblemDetails: {
      type: 'object',
      required: ['type', 'title', 'status'],
      properties: {
        type: { type: 'string', examples: ['about:blank'] },
        title: { type: 'string' },
        status: { type: 'integer' },
        code: { type: 'string' },
        requestId: { type: 'string' },
      },
    },
    CodeError: {
      type: 'object',
      required: ['code'],
      properties: {
        code: { type: 'string' },
      },
    },
    MessageError: {
      type: 'object',
      required: ['error'],
      properties: {
        error: { type: 'string' },
      },
    },

    HealthResponse: {
      type: 'object',
      required: ['status'],
      properties: {
        status: { type: 'string', const: 'ok' },
      },
    },
    ReadinessResponse: {
      type: 'object',
      required: ['status', 'database', 'storage'],
      properties: {
        status: { type: 'string', const: 'ready' },
        database: { type: 'string', enum: ['ok', 'error', 'unconfigured'] },
        storage: { type: 'string', enum: ['ok', 'error', 'unconfigured'] },
      },
    },
    ReadinessUnavailableResponse: {
      type: 'object',
      required: ['type', 'title', 'status', 'database', 'storage'],
      properties: {
        type: { type: 'string', const: 'about:blank' },
        title: { type: 'string', const: 'Service Unavailable' },
        status: { type: 'integer', const: 503 },
        database: { type: 'string', enum: ['ok', 'error', 'unconfigured'] },
        storage: { type: 'string', enum: ['ok', 'error', 'unconfigured'] },
        requestId: { type: 'string' },
      },
    },

    DocumentStatusResponse: {
      type: 'object',
      required: ['documentId', 'source', 'status'],
      properties: {
        documentId: { type: 'string' },
        source: { type: 'string', const: 'local' },
        status: { type: 'string', enum: ['PENDING', 'READY'] },
      },
    },

    SubmitComparisonRunRequest: toSchema(submitComparisonRunSchema),
    ComparisonRunResponse: {
      type: 'object',
      required: [
        'id',
        'baselineVersionId',
        'source',
        'comparisonOptions',
        'status',
        'deadlineAt',
        'createdAt',
      ],
      properties: {
        id: { type: 'string', format: 'uuid' },
        baselineVersionId: { type: 'string', format: 'uuid' },
        source: {
          type: 'object',
          required: ['type', 'documentId'],
          properties: {
            type: { type: 'string' },
            documentId: { type: 'string' },
          },
        },
        comparisonOptions: {
          type: 'object',
          properties: {
            ignoreWhitespace: { type: 'boolean' },
          },
        },
        scenarioAttemptId: nullableString,
        documentRequestId: nullableString,
        status: ref('RunStatus'),
        verdict: { anyOf: [ref('RunVerdict'), { type: 'null' }] },
        failureCode: nullableString,
        deadlineAt: { type: 'string', format: 'date-time' },
        createdAt: { type: 'string', format: 'date-time' },
        finishedAt: nullableDateTime,
      },
    },
    ComparisonRunListResponse: {
      type: 'object',
      required: ['items', 'nextCursor'],
      properties: {
        items: { type: 'array', items: ref('ComparisonRunResponse') },
        nextCursor: nullableString,
      },
    },

    ArtifactMetadata: {
      type: 'object',
      required: ['id', 'storageKey', 'sha256', 'sizeBytes', 'createdAt'],
      properties: {
        id: { type: 'string', format: 'uuid' },
        storageKey: { type: 'string' },
        sha256: { type: 'string' },
        sizeBytes: {
          type: 'string',
          description: 'Unsigned byte count serialized as a string.',
        },
        createdAt: { type: 'string', format: 'date-time' },
      },
    },
    CreateBaselineRequest: toSchema(createBaselineSchema),
    CreateBaselineVersionRequest: toSchema(createBaselineVersionSchema),
    BaselineVersion: {
      type: 'object',
      required: [
        'id',
        'baselineId',
        'version',
        'artifactId',
        'approvedAt',
        'artifact',
        'downloadUrl',
      ],
      properties: {
        id: { type: 'string', format: 'uuid' },
        baselineId: { type: 'string', format: 'uuid' },
        version: { type: 'integer' },
        artifactId: { type: 'string', format: 'uuid' },
        approvedAt: { type: 'string', format: 'date-time' },
        artifact: ref('ArtifactMetadata'),
        downloadUrl: { type: 'string' },
      },
    },
    BaselineSummary: {
      type: 'object',
      required: [
        'id',
        'projectId',
        'documentType',
        'name',
        'archivedAt',
        'createdAt',
        'versionCount',
        'latestVersion',
      ],
      properties: {
        id: { type: 'string', format: 'uuid' },
        projectId: nullableString,
        documentType: nullableString,
        name: { type: 'string' },
        archivedAt: nullableDateTime,
        createdAt: { type: 'string', format: 'date-time' },
        versionCount: { type: 'integer' },
        latestVersion: { anyOf: [ref('BaselineVersion'), { type: 'null' }] },
      },
    },
    BaselineListResponse: {
      type: 'object',
      required: ['items', 'nextCursor'],
      properties: {
        items: { type: 'array', items: ref('BaselineSummary') },
        nextCursor: nullableString,
      },
    },
    BaselineVersionCreatedResponse: {
      type: 'object',
      required: ['version', 'reusedArtifact'],
      properties: {
        version: ref('BaselineVersion'),
        reusedArtifact: { type: 'boolean' },
      },
    },

    FinishBatchRequest: toSchema(finishBatchSchema),
    FinishAttemptRequest: toSchema(finishAttemptSchema),
    TransitionDocumentRequest: toSchema(transitionDocumentRequestSchema),
    MvpRecord: {
      type: 'object',
      additionalProperties: true,
      description: 'Persisted database row for the requested MVP resource.',
    },
    MvpHistoryPage: {
      type: 'object',
      required: ['items', 'nextCursor'],
      properties: {
        items: { type: 'array', items: ref('MvpRecord') },
        nextCursor: nullableString,
      },
    },
    ProjectTreeNode: {
      type: 'object',
      required: [
        'id',
        'parentId',
        'nodeKey',
        'name',
        'typeKey',
        'depth',
        'children',
      ],
      properties: {
        id: { type: 'string', format: 'uuid' },
        parentId: nullableString,
        nodeKey: { type: 'string' },
        name: { type: 'string' },
        typeKey: { type: 'string' },
        typeLabel: { type: 'string' },
        depth: { type: 'integer' },
        archivedAt: nullableDateTime,
        children: { type: 'array', items: ref('ProjectTreeNode') },
      },
    },
    ProjectTreeResponse: {
      type: 'object',
      required: ['projectId', 'nodes'],
      properties: {
        projectId: { type: 'string', format: 'uuid' },
        nodes: { type: 'array', items: ref('ProjectTreeNode') },
      },
    },
    ResolvedTagResponse: {
      type: 'object',
      additionalProperties: true,
      description:
        'Resolved automation binding, owning test case, and ancestor hierarchy node path.',
      properties: {
        binding: { type: 'object', additionalProperties: true },
        testCase: { type: 'object', additionalProperties: true },
        nodePath: {
          type: 'array',
          items: { type: 'object', additionalProperties: true },
        },
      },
    },
    EvidenceUploadResponse: {
      type: 'object',
      required: ['evidence', 'reused', 'artifact'],
      properties: {
        evidence: { type: 'object', additionalProperties: true },
        reused: { type: 'boolean' },
        artifact: {
          type: 'object',
          required: ['sha256', 'sizeBytes', 'kind'],
          properties: {
            sha256: { type: 'string' },
            sizeBytes: { type: 'string' },
            kind: ref('ArtifactKind'),
          },
        },
      },
    },

    AutomationCounts: {
      type: 'object',
      required: [
        'totalAttempts',
        'running',
        'passed',
        'failed',
        'blocked',
        'skipped',
      ],
      properties: {
        totalAttempts: { type: 'integer' },
        running: { type: 'integer' },
        passed: { type: 'integer' },
        failed: { type: 'integer' },
        blocked: { type: 'integer' },
        skipped: { type: 'integer' },
      },
    },
    ComparisonCounts: {
      type: 'object',
      required: [
        'totalComparisons',
        'queued',
        'waiting',
        'running',
        'completed',
        'failed',
        'timedOut',
        'match',
        'mismatch',
        'matchRate',
      ],
      properties: {
        totalComparisons: { type: 'integer' },
        queued: { type: 'integer' },
        waiting: { type: 'integer' },
        running: { type: 'integer' },
        completed: { type: 'integer' },
        failed: { type: 'integer' },
        timedOut: { type: 'integer' },
        match: { type: 'integer' },
        mismatch: { type: 'integer' },
        matchRate: nullableNumber,
      },
    },
    NodeSummary: {
      type: 'object',
      required: [
        'id',
        'parentId',
        'nodeKey',
        'name',
        'typeKey',
        'typeLabel',
        'depth',
        'archivedAt',
        'testCaseCount',
        'automation',
        'comparison',
        'children',
      ],
      properties: {
        id: { type: 'string', format: 'uuid' },
        parentId: nullableString,
        nodeKey: { type: 'string' },
        name: { type: 'string' },
        typeKey: { type: 'string' },
        typeLabel: { type: 'string' },
        depth: { type: 'integer' },
        archivedAt: nullableDateTime,
        testCaseCount: { type: 'integer' },
        automation: ref('AutomationCounts'),
        comparison: ref('ComparisonCounts'),
        children: { type: 'array', items: ref('NodeSummary') },
      },
    },
    ProjectSummary: {
      type: 'object',
      required: [
        'projectId',
        'projectKey',
        'name',
        'testCaseCount',
        'automation',
        'comparison',
        'nodes',
      ],
      properties: {
        projectId: { type: 'string', format: 'uuid' },
        projectKey: { type: 'string' },
        name: { type: 'string' },
        testCaseCount: { type: 'integer' },
        automation: ref('AutomationCounts'),
        comparison: ref('ComparisonCounts'),
        nodes: { type: 'array', items: ref('NodeSummary') },
      },
    },
    EvidenceMetadata: {
      type: 'object',
      required: [
        'id',
        'artifactId',
        'kind',
        'storageKey',
        'sha256',
        'sizeBytes',
        'createdAt',
        'downloadUrl',
      ],
      properties: {
        id: { type: 'string', format: 'uuid' },
        artifactId: { type: 'string', format: 'uuid' },
        kind: ref('ArtifactKind'),
        storageKey: { type: 'string' },
        sha256: { type: 'string' },
        sizeBytes: { type: 'string' },
        createdAt: { type: 'string', format: 'date-time' },
        downloadUrl: { type: 'string' },
      },
    },
    ScenarioHistoryItem: {
      type: 'object',
      properties: {
        attemptId: { type: 'string', format: 'uuid' },
        scenarioRunId: { type: 'string', format: 'uuid' },
        testCaseId: { type: 'string', format: 'uuid' },
        batchId: { type: 'string', format: 'uuid' },
        automationStatus: ref('AttemptStatus'),
        comparisonStatus: { anyOf: [ref('RunStatus'), { type: 'null' }] },
        comparisonVerdict: { anyOf: [ref('RunVerdict'), { type: 'null' }] },
        durationMs: nullableString,
        startedAt: { type: 'string', format: 'date-time' },
        finishedAt: nullableDateTime,
      },
      additionalProperties: true,
    },
    ReportHistoryResponse: {
      type: 'object',
      required: ['items', 'nextCursor'],
      properties: {
        items: { type: 'array', items: ref('ScenarioHistoryItem') },
        nextCursor: nullableString,
      },
    },
    AttemptDetail: {
      type: 'object',
      properties: {
        attemptId: { type: 'string', format: 'uuid' },
        status: ref('AttemptStatus'),
        durationMs: nullableString,
        steps: {
          type: 'array',
          items: { type: 'object', additionalProperties: true },
        },
        comparisons: {
          type: 'array',
          items: { type: 'object', additionalProperties: true },
        },
        evidence: { type: 'array', items: ref('EvidenceMetadata') },
      },
      additionalProperties: true,
    },
    EventLogItem: {
      type: 'object',
      required: ['id', 'attemptId', 'eventKey', 'eventType', 'occurredAt'],
      properties: {
        id: { type: 'string', format: 'uuid' },
        attemptId: { type: 'string', format: 'uuid' },
        eventKey: { type: 'string' },
        eventType: { type: 'string' },
        safeMetadata: { type: 'object', additionalProperties: true },
        occurredAt: { type: 'string', format: 'date-time' },
      },
    },
    AttemptEventsResponse: {
      type: 'object',
      required: ['items', 'nextCursor'],
      properties: {
        items: { type: 'array', items: ref('EventLogItem') },
        nextCursor: nullableString,
      },
    },
    ComparisonFinding: {
      type: 'object',
      properties: {
        id: { type: 'string', format: 'uuid' },
        pageNo: nullableInteger,
        severity: { type: 'string', enum: ['info', 'warning', 'error'] },
        category: { type: 'string' },
        summary: { type: 'string' },
      },
      additionalProperties: true,
    },
    ComparisonDetail: {
      type: 'object',
      properties: {
        id: { type: 'string', format: 'uuid' },
        status: ref('RunStatus'),
        verdict: { anyOf: [ref('RunVerdict'), { type: 'null' }] },
        failureCode: nullableString,
        findings: { type: 'array', items: ref('ComparisonFinding') },
        findingsTotal: { type: 'integer' },
        evidence: { type: 'array', items: ref('EvidenceMetadata') },
      },
      additionalProperties: true,
    },
  };

  for (const resource of mvpResourceNames) {
    schemas[`Create${toPascal(resource)}Request`] = toSchema(
      mvpResourceSchemas[resource],
    );
  }

  const paths: Record<string, OpenApiPathItem> = {
    '/health': {
      get: {
        tags: ['System'],
        operationId: 'getHealth',
        summary: 'Process liveness probe',
        responses: {
          '200': {
            description: 'API process is alive.',
            content: jsonContent(ref('HealthResponse')),
          },
        },
      },
    },
    '/ready': {
      get: {
        tags: ['System'],
        operationId: 'getReadiness',
        summary: 'Database and storage readiness probe',
        responses: {
          '200': {
            description: 'All configured dependencies are reachable.',
            content: jsonContent(ref('ReadinessResponse')),
          },
          '503': {
            description: 'One or more dependencies are unavailable.',
            content: {
              'application/problem+json': {
                schema: ref('ReadinessUnavailableResponse'),
              },
            },
          },
        },
      },
    },

    '/api/v1/documents/{documentId}/status': {
      get: {
        tags: ['Local Documents'],
        operationId: 'getLocalDocumentStatus',
        summary: 'Check local PDF readiness',
        description:
          'Mounted only when `LOCAL_DOCUMENT_API_ENABLED=true` in non-production loopback mode.',
        parameters: [
          {
            name: 'documentId',
            in: 'path',
            required: true,
            schema: toSchema(documentIdSchema),
          },
        ],
        responses: {
          '200': {
            description: 'Document status.',
            content: jsonContent(ref('DocumentStatusResponse')),
          },
          '400': problemResponse('Invalid document ID.'),
          '413': problemResponse('Document exceeds configured size limit.'),
          '422': problemResponse('Invalid PDF.'),
          '500': problemResponse('Document source unavailable.'),
        },
      },
    },
    '/api/v1/documents/{documentId}/content': {
      get: {
        tags: ['Local Documents'],
        operationId: 'getLocalDocumentContent',
        summary: 'Download a ready local PDF',
        description:
          'Mounted only when `LOCAL_DOCUMENT_API_ENABLED=true` in non-production loopback mode.',
        parameters: [
          {
            name: 'documentId',
            in: 'path',
            required: true,
            schema: toSchema(documentIdSchema),
          },
        ],
        responses: {
          '200': {
            description: 'PDF bytes.',
            content: {
              'application/pdf': {
                schema: { type: 'string', format: 'binary' },
              },
            },
          },
          '202': {
            description: 'Document is still pending.',
            headers: {
              'Retry-After': {
                description: 'Suggested retry interval in seconds.',
                schema: { type: 'string', examples: ['2'] },
              },
            },
            content: jsonContent(ref('DocumentStatusResponse')),
          },
          '400': problemResponse('Invalid document ID.'),
          '413': problemResponse('Document exceeds configured size limit.'),
          '422': problemResponse('Invalid PDF.'),
          '500': problemResponse('Document source unavailable.'),
          '503': {
            description: 'Server is busy serving concurrent downloads.',
            headers: {
              'Retry-After': {
                description: 'Suggested retry interval in seconds.',
                schema: { type: 'string', examples: ['2'] },
              },
            },
            content: jsonContent({
              type: 'object',
              properties: { status: { type: 'string', const: 'BUSY' } },
            }),
          },
        },
      },
    },

    '/api/v1/comparison-runs': {
      post: {
        tags: ['Comparison Runs'],
        operationId: 'submitComparisonRun',
        summary: 'Queue a PDF comparison run',
        description:
          'Pins an explicit `baselineVersionId` and comparison options. Supports idempotent retries via `Idempotency-Key`.',
        parameters: [
          {
            name: 'Idempotency-Key',
            in: 'header',
            required: false,
            description:
              'Optional idempotency key (8–128 URL-safe characters).',
            schema: toSchema(idempotencyKeySchema),
          },
        ],
        requestBody: {
          required: true,
          content: jsonContent(ref('SubmitComparisonRunRequest')),
        },
        responses: {
          '200': {
            description: 'Idempotent replay returning existing run.',
            headers: {
              Location: {
                description: 'URL of the comparison run.',
                schema: { type: 'string' },
              },
            },
            content: jsonContent(ref('ComparisonRunResponse')),
          },
          '201': {
            description: 'Comparison run queued.',
            headers: {
              Location: {
                description: 'URL of the created comparison run.',
                schema: { type: 'string' },
              },
            },
            content: jsonContent(ref('ComparisonRunResponse')),
          },
          '400': codeErrorResponse('Invalid request body or Idempotency-Key.'),
          '404': codeErrorResponse('Baseline version not found.'),
          '409': codeErrorResponse('Idempotency key conflict.'),
          '422': codeErrorResponse(
            'Invalid scenarioAttemptId / documentRequestId link.',
          ),
          '500': codeErrorResponse('Internal error.'),
        },
      },
      get: {
        tags: ['Comparison Runs'],
        operationId: 'listComparisonRuns',
        summary: 'List comparison runs',
        parameters: queryParamsFromSchema(comparisonRunListQuerySchema),
        responses: {
          '200': {
            description: 'Cursor-paginated list of comparison runs.',
            content: jsonContent(ref('ComparisonRunListResponse')),
          },
          '400': codeErrorResponse('Invalid query or cursor.'),
          '500': codeErrorResponse('Internal error.'),
        },
      },
    },
    '/api/v1/comparison-runs/{runId}': {
      get: {
        tags: ['Comparison Runs'],
        operationId: 'getComparisonRun',
        summary: 'Get a comparison run by ID',
        parameters: [uuidPathParam('runId', 'Comparison run ID.')],
        responses: {
          '200': {
            description: 'Comparison run details.',
            content: jsonContent(ref('ComparisonRunResponse')),
          },
          '400': codeErrorResponse('Invalid run ID.'),
          '404': codeErrorResponse('Comparison run not found.'),
          '500': codeErrorResponse('Internal error.'),
        },
      },
    },

    '/api/v1/baselines': {
      post: {
        tags: ['Baselines'],
        operationId: 'createBaseline',
        summary: 'Create a logical golden PDF baseline',
        requestBody: {
          required: true,
          content: jsonContent(ref('CreateBaselineRequest')),
        },
        responses: {
          '201': {
            description: 'Baseline created.',
            headers: {
              Location: {
                description: 'URL of the created baseline.',
                schema: { type: 'string' },
              },
            },
            content: jsonContent(ref('BaselineSummary')),
          },
          '400': codeErrorResponse('Invalid request body.'),
          '422': codeErrorResponse('Referenced project not found.'),
          '500': codeErrorResponse('Internal error.'),
        },
      },
      get: {
        tags: ['Baselines'],
        operationId: 'listBaselines',
        summary: 'List baselines with cursor pagination',
        parameters: queryParamsFromSchema(listBaselinesQuerySchema),
        responses: {
          '200': {
            description: 'Paginated baseline summaries.',
            content: jsonContent(ref('BaselineListResponse')),
          },
          '400': codeErrorResponse('Invalid query or cursor.'),
          '500': codeErrorResponse('Internal error.'),
        },
      },
    },
    '/api/v1/baselines/{baselineId}': {
      get: {
        tags: ['Baselines'],
        operationId: 'getBaseline',
        summary: 'Get baseline summary by ID',
        parameters: [uuidPathParam('baselineId', 'Baseline ID.')],
        responses: {
          '200': {
            description: 'Baseline summary.',
            content: jsonContent(ref('BaselineSummary')),
          },
          '400': codeErrorResponse('Invalid baseline ID.'),
          '404': codeErrorResponse('Baseline not found.'),
          '500': codeErrorResponse('Internal error.'),
        },
      },
    },
    '/api/v1/baselines/{baselineId}/archive': {
      post: {
        tags: ['Baselines'],
        operationId: 'archiveBaseline',
        summary: 'Archive a baseline',
        parameters: [uuidPathParam('baselineId', 'Baseline ID.')],
        responses: {
          '200': {
            description: 'Archived baseline summary.',
            content: jsonContent(ref('BaselineSummary')),
          },
          '400': codeErrorResponse('Invalid baseline ID.'),
          '404': codeErrorResponse('Baseline not found.'),
          '500': codeErrorResponse('Internal error.'),
        },
      },
    },
    '/api/v1/baselines/{baselineId}/versions': {
      get: {
        tags: ['Baselines'],
        operationId: 'listBaselineVersions',
        summary: 'List immutable versions for a baseline',
        parameters: [uuidPathParam('baselineId', 'Baseline ID.')],
        responses: {
          '200': {
            description: 'Baseline versions.',
            content: jsonContent({
              type: 'object',
              required: ['items'],
              properties: {
                items: { type: 'array', items: ref('BaselineVersion') },
              },
            }),
          },
          '400': codeErrorResponse('Invalid baseline ID.'),
          '404': codeErrorResponse('Baseline not found.'),
          '500': codeErrorResponse('Internal error.'),
        },
      },
      post: {
        tags: ['Baselines'],
        operationId: 'createBaselineVersionFromArtifact',
        summary: 'Create a baseline version referencing an existing artifact',
        parameters: [uuidPathParam('baselineId', 'Baseline ID.')],
        requestBody: {
          required: true,
          content: jsonContent(ref('CreateBaselineVersionRequest')),
        },
        responses: {
          '201': {
            description: 'Baseline version created.',
            headers: {
              Location: {
                description: 'URL of the created baseline version.',
                schema: { type: 'string' },
              },
            },
            content: jsonContent(ref('BaselineVersionCreatedResponse')),
          },
          '400': codeErrorResponse('Invalid baseline ID or body.'),
          '404': codeErrorResponse('Baseline not found.'),
          '409': codeErrorResponse('Version or artifact conflict.'),
          '422': codeErrorResponse('Artifact not found.'),
          '500': codeErrorResponse('Internal error.'),
        },
      },
    },
    '/api/v1/baselines/{baselineId}/versions/upload': {
      post: {
        tags: ['Baselines'],
        operationId: 'uploadBaselineVersionPdf',
        summary: 'Upload a golden PDF and create an immutable baseline version',
        description:
          'Requires `ARTIFACT_STORAGE_DIR` to be configured. Maximum body size is controlled by `MAX_DOCUMENT_SIZE_MB`.',
        parameters: [
          uuidPathParam('baselineId', 'Baseline ID.'),
          ...queryParamsFromSchema(uploadBaselineVersionQuerySchema),
        ],
        requestBody: {
          required: true,
          description: 'Raw PDF binary payload.',
          content: {
            'application/pdf': { schema: { type: 'string', format: 'binary' } },
          },
        },
        responses: {
          '201': {
            description: 'PDF stored and baseline version created.',
            headers: {
              Location: {
                description: 'URL of the created baseline version.',
                schema: { type: 'string' },
              },
            },
            content: jsonContent(ref('BaselineVersionCreatedResponse')),
          },
          '400': codeErrorResponse('Invalid baseline ID, query, or body.'),
          '404': codeErrorResponse('Baseline not found.'),
          '409': codeErrorResponse('Version or artifact conflict.'),
          '415': codeErrorResponse(
            'Invalid PDF payload or size limit exceeded.',
          ),
          '422': codeErrorResponse('Artifact could not be linked.'),
          '500': codeErrorResponse('Internal error.'),
        },
      },
    },
    '/api/v1/baselines/{baselineId}/versions/{versionId}': {
      get: {
        tags: ['Baselines'],
        operationId: 'getBaselineVersion',
        summary: 'Get a specific baseline version',
        parameters: [
          uuidPathParam('baselineId', 'Baseline ID.'),
          uuidPathParam('versionId', 'Baseline version ID.'),
        ],
        responses: {
          '200': {
            description: 'Baseline version metadata.',
            content: jsonContent(ref('BaselineVersion')),
          },
          '400': codeErrorResponse('Invalid ID.'),
          '404': codeErrorResponse('Baseline version not found.'),
          '500': codeErrorResponse('Internal error.'),
        },
      },
    },
    '/api/v1/baselines/{baselineId}/versions/{versionId}/download': {
      get: {
        tags: ['Baselines'],
        operationId: 'downloadBaselineVersionPdf',
        summary: 'Download the golden PDF bytes for a baseline version',
        description: 'Requires `ARTIFACT_STORAGE_DIR` to be configured.',
        parameters: [
          uuidPathParam('baselineId', 'Baseline ID.'),
          uuidPathParam('versionId', 'Baseline version ID.'),
        ],
        responses: {
          '200': {
            description: 'Golden PDF bytes.',
            content: {
              'application/pdf': {
                schema: { type: 'string', format: 'binary' },
              },
            },
          },
          '400': codeErrorResponse('Invalid ID.'),
          '404': codeErrorResponse('Baseline version not found.'),
          '500': codeErrorResponse('Internal error.'),
        },
      },
    },

    '/api/v1/mvp/projects/{projectId}/tree': {
      get: {
        tags: ['Catalog & Ingestion (MVP)'],
        operationId: 'getProjectTree',
        summary: 'Get the nested hierarchy tree for a project',
        parameters: [
          uuidPathParam('projectId', 'Project ID.'),
          {
            name: 'includeArchived',
            in: 'query',
            required: false,
            schema: { type: 'string', enum: ['true', 'false'] },
          },
        ],
        responses: {
          '200': {
            description: 'Project hierarchy tree.',
            content: jsonContent(ref('ProjectTreeResponse')),
          },
          '400': { description: 'Invalid project ID.' },
          '404': { description: 'Project not found.' },
          '500': { description: 'Internal error.' },
        },
      },
    },
    '/api/v1/mvp/automation-bindings/resolve': {
      get: {
        tags: ['Catalog & Ingestion (MVP)'],
        operationId: 'resolveAutomationBindingTag',
        summary:
          'Resolve a framework-agnostic tag to its test case and node path',
        parameters: queryParamsFromSchema(resolveTagQuerySchema),
        responses: {
          '200': {
            description: 'Resolved binding and test case.',
            content: jsonContent(ref('ResolvedTagResponse')),
          },
          '400': messageErrorResponse('Invalid query parameters.'),
          '404': { description: 'No matching binding found.' },
          '500': { description: 'Internal error.' },
        },
      },
    },
    '/api/v1/mvp/history/{resource}': {
      get: {
        tags: ['Catalog & Ingestion (MVP)'],
        operationId: 'listMvpHistory',
        summary: 'Cursor-paginated filtered listing for an MVP resource',
        parameters: [
          {
            name: 'resource',
            in: 'path',
            required: true,
            schema: { type: 'string', enum: mvpResourceNames },
          },
          ...queryParamsFromSchema(historyQuerySchema),
        ],
        responses: {
          '200': {
            description: 'Filtered cursor page.',
            content: jsonContent(ref('MvpHistoryPage')),
          },
          '400': messageErrorResponse(
            'Invalid query, cursor, or unsupported filter.',
          ),
          '404': { description: 'Unknown resource.' },
          '500': messageErrorResponse('List failed.'),
        },
      },
    },
    '/api/v1/mvp/evidence-upload/{attemptId}': {
      post: {
        tags: ['Catalog & Ingestion (MVP)'],
        operationId: 'uploadAttemptEvidence',
        summary: 'Upload raw evidence bytes linked to a scenario attempt',
        description:
          'Requires `ARTIFACT_STORAGE_DIR` to be configured. Maximum body size is controlled by `MAX_DOCUMENT_SIZE_MB`.',
        parameters: [
          uuidPathParam('attemptId', 'Scenario attempt ID.'),
          {
            name: 'kind',
            in: 'query',
            required: false,
            schema: { ...ref('ArtifactKind'), default: 'pdf' },
          },
        ],
        requestBody: {
          required: true,
          content: {
            'application/pdf': { schema: { type: 'string', format: 'binary' } },
            'application/json': {
              schema: { type: 'string', format: 'binary' },
            },
            'image/png': { schema: { type: 'string', format: 'binary' } },
            'text/plain': { schema: { type: 'string', format: 'binary' } },
            'application/octet-stream': {
              schema: { type: 'string', format: 'binary' },
            },
          },
        },
        responses: {
          '200': {
            description: 'Existing evidence link reused.',
            content: jsonContent(ref('EvidenceUploadResponse')),
          },
          '201': {
            description: 'Artifact stored and evidence link created.',
            content: jsonContent(ref('EvidenceUploadResponse')),
          },
          '400': messageErrorResponse('Invalid owner ID or artifact kind.'),
          '404': messageErrorResponse('Evidence owner not found.'),
          '409': messageErrorResponse('Evidence conflict.'),
          '415': messageErrorResponse('Invalid artifact payload.'),
          '422': messageErrorResponse('Artifact could not be registered.'),
        },
      },
    },
    '/api/v1/mvp/evidence-upload/{ownerType}/{ownerId}': {
      post: {
        tags: ['Catalog & Ingestion (MVP)'],
        operationId: 'uploadOwnedEvidence',
        summary:
          'Upload raw evidence bytes linked to an attempt, document request, or comparison run',
        description:
          'Requires `ARTIFACT_STORAGE_DIR` to be configured. Maximum body size is controlled by `MAX_DOCUMENT_SIZE_MB`.',
        parameters: [
          {
            name: 'ownerType',
            in: 'path',
            required: true,
            schema: {
              type: 'string',
              enum: ['attempt', 'document-request', 'comparison-run'],
            },
          },
          uuidPathParam('ownerId', 'Owner record ID.'),
          {
            name: 'kind',
            in: 'query',
            required: false,
            schema: { ...ref('ArtifactKind'), default: 'pdf' },
          },
        ],
        requestBody: {
          required: true,
          content: {
            'application/pdf': { schema: { type: 'string', format: 'binary' } },
            'application/json': {
              schema: { type: 'string', format: 'binary' },
            },
            'image/png': { schema: { type: 'string', format: 'binary' } },
            'text/plain': { schema: { type: 'string', format: 'binary' } },
            'application/octet-stream': {
              schema: { type: 'string', format: 'binary' },
            },
          },
        },
        responses: {
          '200': {
            description: 'Existing evidence link reused.',
            content: jsonContent(ref('EvidenceUploadResponse')),
          },
          '201': {
            description: 'Artifact stored and evidence link created.',
            content: jsonContent(ref('EvidenceUploadResponse')),
          },
          '400': messageErrorResponse('Invalid owner or artifact kind.'),
          '404': messageErrorResponse('Evidence owner not found.'),
          '409': messageErrorResponse('Evidence conflict.'),
          '415': messageErrorResponse('Invalid artifact payload.'),
          '422': messageErrorResponse('Artifact could not be registered.'),
        },
      },
    },
    '/api/v1/mvp/evidence-download/{evidenceId}': {
      get: {
        tags: ['Catalog & Ingestion (MVP)'],
        operationId: 'downloadMvpEvidence',
        summary: 'Download stored evidence bytes by evidence link ID',
        description: 'Requires `ARTIFACT_STORAGE_DIR` to be configured.',
        parameters: [uuidPathParam('evidenceId', 'Evidence link ID.')],
        responses: {
          '200': {
            description: 'Stored evidence bytes.',
            content: {
              'application/pdf': {
                schema: { type: 'string', format: 'binary' },
              },
              'application/json': {
                schema: { type: 'string', format: 'binary' },
              },
              'image/png': { schema: { type: 'string', format: 'binary' } },
              'text/plain': { schema: { type: 'string', format: 'binary' } },
              'application/octet-stream': {
                schema: { type: 'string', format: 'binary' },
              },
            },
          },
          '404': { description: 'Evidence link not found.' },
          '500': { description: 'Storage read failed.' },
        },
      },
    },

    '/api/v1/reports/projects/{projectId}/summary': {
      get: {
        tags: ['Reporting'],
        operationId: 'getProjectReportSummary',
        summary:
          'Get hierarchical automation and comparison summary for a project',
        parameters: [
          uuidPathParam('projectId', 'Project ID.'),
          ...queryParamsFromSchema(projectSummaryQuerySchema),
        ],
        responses: {
          '200': {
            description: 'Project summary tree with rolled-up counts.',
            content: jsonContent(ref('ProjectSummary')),
          },
          '400': codeErrorResponse('Invalid project ID, query, or date range.'),
          '404': codeErrorResponse('Project not found.'),
          '500': codeErrorResponse('Internal error.'),
        },
      },
    },
    '/api/v1/reports/projects/{projectId}/history': {
      get: {
        tags: ['Reporting'],
        operationId: 'listProjectReportHistory',
        summary: 'List scenario attempt history with linked comparison status',
        parameters: [
          uuidPathParam('projectId', 'Project ID.'),
          ...queryParamsFromSchema(reportHistoryQuerySchema),
        ],
        responses: {
          '200': {
            description: 'Paginated scenario history.',
            content: jsonContent(ref('ReportHistoryResponse')),
          },
          '400': codeErrorResponse(
            'Invalid project ID, query, date range, or cursor.',
          ),
          '500': codeErrorResponse('Internal error.'),
        },
      },
    },
    '/api/v1/reports/attempts/{attemptId}': {
      get: {
        tags: ['Reporting'],
        operationId: 'getAttemptReportDetail',
        summary:
          'Get detailed attempt report including steps, comparisons, and evidence',
        parameters: [uuidPathParam('attemptId', 'Scenario attempt ID.')],
        responses: {
          '200': {
            description: 'Attempt detail.',
            content: jsonContent(ref('AttemptDetail')),
          },
          '400': codeErrorResponse('Invalid attempt ID.'),
          '404': codeErrorResponse('Attempt not found.'),
          '500': codeErrorResponse('Internal error.'),
        },
      },
    },
    '/api/v1/triggers': {
      post: {
        tags: ['Comparison Runs'],
        operationId: 'triggerWorkflow',
        summary:
          'Single-call workflow trigger: resolves test case + baseline, creates run records, stores optional generation payload, and queues worker job',
        parameters: [
          {
            name: 'Idempotency-Key',
            in: 'header',
            required: false,
            description: 'Optional idempotency key (8-128 chars).',
            schema: toSchema(idempotencyKeySchema),
          },
        ],
        requestBody: {
          required: true,
          content: jsonContent(toSchema(triggerWorkflowSchema)),
        },
        responses: {
          '201': {
            description: 'Workflow triggered and comparison job queued.',
            content: jsonContent({
              type: 'object',
              additionalProperties: true,
            }),
          },
          '200': {
            description: 'Idempotent replay of an earlier trigger request.',
            content: jsonContent({
              type: 'object',
              additionalProperties: true,
            }),
          },
          '400': codeErrorResponse(
            'Invalid trigger request or Idempotency-Key.',
          ),
          '404': codeErrorResponse('Test case or approved baseline not found.'),
          '409': codeErrorResponse(
            'Baseline ambiguous or idempotency conflict.',
          ),
          '500': codeErrorResponse('Internal error.'),
        },
      },
    },
    '/api/v1/reports/projects/{projectId}/events': {
      get: {
        tags: ['Reporting'],
        operationId: 'listProjectReportEvents',
        summary: 'List recent execution events across a project',
        parameters: [
          uuidPathParam('projectId', 'Project ID.'),
          ...queryParamsFromSchema(projectEventsQuerySchema),
        ],
        responses: {
          '200': {
            description: 'Paginated project execution events.',
            content: jsonContent({
              type: 'object',
              additionalProperties: true,
            }),
          },
          '400': codeErrorResponse('Invalid project ID, query, or cursor.'),
          '404': codeErrorResponse('Project not found.'),
          '500': codeErrorResponse('Internal error.'),
        },
      },
    },
    '/api/v1/reports/projects/{projectId}/stream': {
      get: {
        tags: ['Reporting'],
        operationId: 'streamProjectUpdates',
        summary:
          'SSE live stream for project summary counts and recent activity',
        parameters: [uuidPathParam('projectId', 'Project ID.')],
        responses: {
          '200': {
            description: 'text/event-stream emitting snapshot events.',
            content: { 'text/event-stream': { schema: { type: 'string' } } },
          },
          '400': codeErrorResponse('Invalid project ID.'),
        },
      },
    },
    '/api/v1/reports/attempts/{attemptId}/stream': {
      get: {
        tags: ['Reporting'],
        operationId: 'streamAttemptUpdates',
        summary:
          'SSE live stream for attempt detail, comparison status, and logs',
        parameters: [uuidPathParam('attemptId', 'Scenario attempt ID.')],
        responses: {
          '200': {
            description: 'text/event-stream emitting update events.',
            content: { 'text/event-stream': { schema: { type: 'string' } } },
          },
          '400': codeErrorResponse('Invalid attempt ID.'),
        },
      },
    },
    '/api/v1/reports/attempts/{attemptId}/events': {
      get: {
        tags: ['Reporting'],
        operationId: 'listAttemptReportEvents',
        summary: 'List execution events for a scenario attempt',
        parameters: [
          uuidPathParam('attemptId', 'Scenario attempt ID.'),
          ...queryParamsFromSchema(attemptEventsQuerySchema),
        ],
        responses: {
          '200': {
            description: 'Paginated attempt execution events.',
            content: jsonContent(ref('AttemptEventsResponse')),
          },
          '400': codeErrorResponse(
            'Invalid attempt ID, query, date range, or cursor.',
          ),
          '404': codeErrorResponse('Attempt not found.'),
          '500': codeErrorResponse('Internal error.'),
        },
      },
    },
    '/api/v1/reports/comparisons/{runId}': {
      get: {
        tags: ['Reporting'],
        operationId: 'getComparisonReportDetail',
        summary:
          'Get comparison run detail with paginated findings and evidence',
        parameters: [
          uuidPathParam('runId', 'Comparison run ID.'),
          ...queryParamsFromSchema(comparisonFindingsQuerySchema),
        ],
        responses: {
          '200': {
            description: 'Comparison detail.',
            content: jsonContent(ref('ComparisonDetail')),
          },
          '400': codeErrorResponse('Invalid run ID or query.'),
          '404': codeErrorResponse('Comparison run not found.'),
          '500': codeErrorResponse('Internal error.'),
        },
      },
    },
    '/api/v1/reports/evidence/{evidenceId}/download': {
      get: {
        tags: ['Reporting'],
        operationId: 'downloadReportEvidence',
        summary: 'Download stored evidence bytes via the reporting API',
        description: 'Requires `ARTIFACT_STORAGE_DIR` to be configured.',
        parameters: [uuidPathParam('evidenceId', 'Evidence link ID.')],
        responses: {
          '200': {
            description: 'Stored evidence bytes.',
            content: {
              'application/pdf': {
                schema: { type: 'string', format: 'binary' },
              },
              'application/json': {
                schema: { type: 'string', format: 'binary' },
              },
              'image/png': { schema: { type: 'string', format: 'binary' } },
              'text/plain': { schema: { type: 'string', format: 'binary' } },
              'application/octet-stream': {
                schema: { type: 'string', format: 'binary' },
              },
            },
          },
          '404': { description: 'Evidence link not found.' },
          '500': { description: 'Storage read failed.' },
        },
      },
    },
  };

  for (const resource of mvpResourceNames) {
    const pascal = toPascal(resource);
    const basePath = `/api/v1/mvp/${resource}`;
    const listParams: OpenApiParameter[] = hasProjectIdField(resource)
      ? [
          {
            name: 'projectId',
            in: 'query',
            required: false,
            description: 'Optional project UUID filter.',
            schema: toSchema(uuidSchema),
          },
        ]
      : [];

    paths[basePath] = {
      post: {
        tags: ['Catalog & Ingestion (MVP)'],
        operationId: `create${pascal}`,
        summary: `Create or idempotently reuse ${resource}`,
        requestBody: {
          required: true,
          content: jsonContent(ref(`Create${pascal}Request`)),
        },
        responses: {
          '200': {
            description: 'Existing record reused by idempotency key.',
            content: jsonContent(ref('MvpRecord')),
          },
          '201': {
            description: 'Record created.',
            content: jsonContent(ref('MvpRecord')),
          },
          '400': messageErrorResponse('Invalid request fields.'),
          '409': messageErrorResponse('Conflict or invalid state transition.'),
          '422': messageErrorResponse('Foreign key or constraint violation.'),
          '500': messageErrorResponse('Resource could not be created.'),
        },
      },
      get: {
        tags: ['Catalog & Ingestion (MVP)'],
        operationId: `list${pascal}`,
        summary: `List ${resource} (up to 100 rows)`,
        ...(listParams.length > 0 ? { parameters: listParams } : {}),
        responses: {
          '200': {
            description: `Array of ${resource} rows.`,
            content: jsonContent({ type: 'array', items: ref('MvpRecord') }),
          },
          '400': { description: 'Invalid or unsupported projectId filter.' },
          '500': messageErrorResponse('List failed.'),
        },
      },
    };

    paths[`${basePath}/{id}`] = {
      get: {
        tags: ['Catalog & Ingestion (MVP)'],
        operationId: `get${pascal}ById`,
        summary: `Get ${resource} row by ID`,
        parameters: [uuidPathParam('id', `${resource} ID.`)],
        responses: {
          '200': {
            description: `${resource} row.`,
            content: jsonContent(ref('MvpRecord')),
          },
          '404': { description: 'Record not found or invalid ID.' },
          '500': { description: 'Internal error.' },
        },
      },
    };

    if (archivableResources.has(resource)) {
      paths[`${basePath}/{id}/archive`] = {
        post: {
          tags: ['Catalog & Ingestion (MVP)'],
          operationId: `archive${pascal}`,
          summary: `Archive a ${resource} record`,
          parameters: [uuidPathParam('id', `${resource} ID.`)],
          responses: {
            '200': {
              description: `Archived ${resource} row.`,
              content: jsonContent(ref('MvpRecord')),
            },
            '404': { description: 'Record not found or invalid ID.' },
            '500': { description: 'Internal error.' },
          },
        },
      };
    }

    const finishMeta = finishSchemas[resource];
    if (finishMeta) {
      paths[`${basePath}/{id}/finish`] = {
        post: {
          tags: ['Catalog & Ingestion (MVP)'],
          operationId: `finish${pascal}`,
          summary: finishMeta.summary,
          parameters: [uuidPathParam('id', `${resource} ID.`)],
          requestBody: {
            required: true,
            content: jsonContent(ref(finishMeta.schemaName)),
          },
          responses: {
            '200': {
              description: `Updated ${resource} row.`,
              content: jsonContent(ref('MvpRecord')),
            },
            '400': { description: 'Invalid ID or request body.' },
            '404': { description: 'Record not found.' },
            '409': {
              description: 'Record is already in a terminal or invalid state.',
            },
            '500': { description: 'Internal error.' },
          },
        },
      };
    }
  }

  return {
    openapi: '3.1.0',
    info: {
      title: 'IntelliDocQE Backend API',
      version: '1.0.0',
      description:
        `Contract version: \`${CONTRACT_VERSION}\`.\n\n` +
        'Backend-only, framework-agnostic HTTP API for catalog management, external automation ingestion, immutable golden PDF baselines, comparison-run orchestration, and reporting.\n\n' +
        '- **Non-blocking status model:** Each `scenario_attempt` finishes independently (`automationStatus`) without waiting for background PDF comparison (`comparisonStatus` / `comparisonVerdict`).\n' +
        '- **Local-dev boundary:** Until Phase 9 centralized auth lands, `/api/v1/{mvp,baselines,comparison-runs,reports}`, `/openapi.json`, and `/docs` are mounted only when `NODE_ENV !== "production"` and `HOST` is loopback (`127.0.0.1`, `::1`, or `localhost`).',
    },
    servers: [
      {
        url: '/',
        description: 'Current server (local loopback in non-production)',
      },
    ],
    tags: [
      { name: 'System', description: 'Liveness and readiness probes.' },
      {
        name: 'Local Documents',
        description:
          'Local folder PDF retrieval endpoints (requires `LOCAL_DOCUMENT_API_ENABLED=true`).',
      },
      {
        name: 'Baselines',
        description:
          'Logical golden PDF baselines and immutable approved revisions.',
      },
      {
        name: 'Comparison Runs',
        description: 'Queue and inspect deterministic PDF comparison runs.',
      },
      {
        name: 'Catalog & Ingestion (MVP)',
        description:
          'Project hierarchy, automation bindings, execution history, document requests, and evidence uploads.',
      },
      {
        name: 'Reporting',
        description:
          'Read-only aggregated summaries, scenario history, execution events, and comparison findings.',
      },
    ],
    paths,
    components: {
      schemas,
    },
  };
}
