import type {
  JsonObject,
  RunStatus,
  RunVerdict,
} from '@intellidocqe/application';
import { sql } from 'drizzle-orm';
import {
  bigint,
  integer,
  jsonb,
  pgSchema,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';

// Reviewed SQL migrations own PostgreSQL constraints, indexes, and triggers.
export const appSchema = pgSchema('intellidocqe');
const date = (name: string) =>
  timestamp(name, { withTimezone: true, mode: 'date' });
const statementTime = sql`statement_timestamp()`;

export const artifacts = appSchema.table('artifacts', {
  id: uuid('id').primaryKey(),
  storageKey: text('storage_key').notNull().unique(),
  sha256: text('sha256').notNull(),
  sizeBytes: bigint('size_bytes', { mode: 'bigint' }).notNull(),
  createdAt: date('created_at').notNull().default(statementTime),
});

export const baselines = appSchema.table('baselines', {
  id: uuid('id').primaryKey(),
  projectId: uuid('project_id').references(() => projects.id),
  documentType: text('document_type'),
  name: text('name').notNull(),
  archivedAt: date('archived_at'),
  createdAt: date('created_at').notNull().default(statementTime),
});

export const baselineVersions = appSchema.table('baseline_versions', {
  id: uuid('id').primaryKey(),
  baselineId: uuid('baseline_id')
    .notNull()
    .references(() => baselines.id),
  version: integer('version').notNull(),
  artifactId: uuid('artifact_id')
    .notNull()
    .references(() => artifacts.id),
  approvedAt: date('approved_at').notNull().default(statementTime),
});

export const comparisonRuns = appSchema.table('comparison_runs', {
  id: uuid('id').primaryKey(),
  baselineVersionId: uuid('baseline_version_id')
    .notNull()
    .references(() => baselineVersions.id),
  sourceReference: text('source_reference').notNull(),
  sourceType: text('source_type').notNull().default('local'),
  idempotencyKey: text('idempotency_key'),
  requestHash: text('request_hash'),
  settings: jsonb('settings').$type<JsonObject>().notNull(),
  status: text('status').$type<RunStatus>().notNull().default('queued'),
  verdict: text('verdict').$type<RunVerdict>(),
  deadlineAt: date('deadline_at').notNull(),
  nextPollAt: date('next_poll_at'),
  pollAttempts: integer('poll_attempts').notNull().default(0),
  documentRequestId: uuid('document_request_id').references(
    () => documentRequests.id,
  ),
  scenarioAttemptId: uuid('scenario_attempt_id').references(
    () => scenarioAttempts.id,
  ),
  generatedArtifactId: uuid('generated_artifact_id').references(
    () => artifacts.id,
  ),
  reportArtifactId: uuid('report_artifact_id').references(() => artifacts.id),
  summary: jsonb('summary').$type<JsonObject>(),
  failureCode: text('failure_code'),
  leaseOwner: text('lease_owner'),
  leaseToken: uuid('lease_token'),
  leaseExpiresAt: date('lease_expires_at'),
  attemptCount: integer('attempt_count').notNull().default(0),
  lastErrorCode: text('last_error_code'),
  createdAt: date('created_at').notNull().default(statementTime),
  updatedAt: date('updated_at').notNull().default(statementTime),
  finishedAt: date('finished_at'),
});

// Phase 1-4 catalog and execution tables. SQL migrations remain authoritative for
// cross-row hierarchy validation, composite foreign keys and partial indexes.
export const projects = appSchema.table('projects', {
  id: uuid('id').primaryKey(),
  projectKey: text('project_key').notNull(),
  name: text('name').notNull(),
  archivedAt: date('archived_at'),
  createdAt: date('created_at').notNull().default(statementTime),
});
export const projectNodeTypes = appSchema.table('project_node_types', {
  id: uuid('id').primaryKey(),
  projectId: uuid('project_id')
    .notNull()
    .references(() => projects.id),
  typeKey: text('type_key').notNull(),
  label: text('label').notNull(),
  depth: integer('depth').notNull(),
});
export const projectNodes = appSchema.table('project_nodes', {
  id: uuid('id').primaryKey(),
  projectId: uuid('project_id')
    .notNull()
    .references(() => projects.id),
  parentId: uuid('parent_id'),
  nodeTypeId: uuid('node_type_id')
    .notNull()
    .references(() => projectNodeTypes.id),
  nodeKey: text('node_key').notNull(),
  name: text('name').notNull(),
  archivedAt: date('archived_at'),
  createdAt: date('created_at').notNull().default(statementTime),
});
export const testCases = appSchema.table('test_cases', {
  id: uuid('id').primaryKey(),
  projectId: uuid('project_id')
    .notNull()
    .references(() => projects.id),
  nodeId: uuid('node_id')
    .notNull()
    .references(() => projectNodes.id),
  caseKey: text('case_key').notNull(),
  name: text('name').notNull(),
  archivedAt: date('archived_at'),
  createdAt: date('created_at').notNull().default(statementTime),
});
export const automationBindings = appSchema.table('automation_bindings', {
  id: uuid('id').primaryKey(),
  testCaseId: uuid('test_case_id')
    .notNull()
    .references(() => testCases.id),
  framework: text('framework').notNull(),
  repository: text('repository').notNull(),
  scenarioKey: text('scenario_key').notNull(),
  tag: text('tag').notNull(),
});
export const testDataSets = appSchema.table('test_data_sets', {
  id: uuid('id').primaryKey(),
  projectId: uuid('project_id')
    .notNull()
    .references(() => projects.id),
  dataKey: text('data_key').notNull(),
  name: text('name').notNull(),
});
export const testDataVersions = appSchema.table('test_data_versions', {
  id: uuid('id').primaryKey(),
  dataSetId: uuid('data_set_id')
    .notNull()
    .references(() => testDataSets.id),
  version: integer('version').notNull(),
  payloadArtifactId: uuid('payload_artifact_id').references(() => artifacts.id),
  payloadSha256: text('payload_sha256').notNull(),
  schemaVersion: text('schema_version').notNull(),
  createdAt: date('created_at').notNull().default(statementTime),
});
export const executionBatches = appSchema.table('execution_batches', {
  id: uuid('id').primaryKey(),
  projectId: uuid('project_id')
    .notNull()
    .references(() => projects.id),
  externalRunId: text('external_run_id').notNull(),
  framework: text('framework').notNull(),
  environment: text('environment').notNull(),
  gitCommit: text('git_commit'),
  ciId: text('ci_id'),
  status: text('status').notNull().default('running'),
  startedAt: date('started_at').notNull().default(statementTime),
  finishedAt: date('finished_at'),
});
export const scenarioRuns = appSchema.table('scenario_runs', {
  id: uuid('id').primaryKey(),
  projectId: uuid('project_id')
    .notNull()
    .references(() => projects.id),
  batchId: uuid('batch_id')
    .notNull()
    .references(() => executionBatches.id),
  testCaseId: uuid('test_case_id')
    .notNull()
    .references(() => testCases.id),
  exampleKey: text('example_key').notNull().default(''),
  externalExecutionId: text('external_execution_id').notNull(),
  tags: jsonb('tags')
    .$type<readonly string[]>()
    .notNull()
    .default(sql`'[]'::jsonb`),
  startedAt: date('started_at').notNull().default(statementTime),
});
export const scenarioAttempts = appSchema.table('scenario_attempts', {
  id: uuid('id').primaryKey(),
  scenarioRunId: uuid('scenario_run_id')
    .notNull()
    .references(() => scenarioRuns.id),
  attemptNumber: integer('attempt_number').notNull(),
  dataVersionId: uuid('data_version_id').references(() => testDataVersions.id),
  durationMs: bigint('duration_ms', { mode: 'bigint' }),
  status: text('status').notNull().default('running'),
  startedAt: date('started_at').notNull().default(statementTime),
  finishedAt: date('finished_at'),
});
export const stepResults = appSchema.table('step_results', {
  id: uuid('id').primaryKey(),
  attemptId: uuid('attempt_id')
    .notNull()
    .references(() => scenarioAttempts.id),
  sequenceNo: integer('sequence_no').notNull(),
  name: text('name').notNull(),
  status: text('status').notNull(),
  durationMs: bigint('duration_ms', { mode: 'bigint' }),
  errorMessage: text('error_message'),
});
export const executionEvents = appSchema.table('execution_events', {
  id: uuid('id').primaryKey(),
  attemptId: uuid('attempt_id')
    .notNull()
    .references(() => scenarioAttempts.id),
  eventKey: text('event_key').notNull(),
  eventType: text('event_type').notNull(),
  safeMetadata: jsonb('safe_metadata').$type<JsonObject>().notNull(),
  occurredAt: date('occurred_at').notNull().default(statementTime),
});
export const documentRequests = appSchema.table('document_requests', {
  id: uuid('id').primaryKey(),
  attemptId: uuid('attempt_id')
    .notNull()
    .references(() => scenarioAttempts.id),
  requestKey: text('request_key').notNull(),
  documentType: text('document_type').notNull(),
  sourceType: text('source_type').notNull().default('local'),
  sourceReference: text('source_reference').notNull(),
  mode: text('mode').notNull().default('fetch-only'),
  payloadArtifactId: uuid('payload_artifact_id').references(() => artifacts.id),
  payloadHash: text('payload_hash'),
  correlationId: text('correlation_id'),
  status: text('status').notNull().default('pending'),
  requestedAt: date('requested_at').notNull().default(statementTime),
  deadlineAt: date('deadline_at').notNull(),
});
export const documentRequestAttempts = appSchema.table(
  'document_request_attempts',
  {
    id: uuid('id').primaryKey(),
    documentRequestId: uuid('document_request_id')
      .notNull()
      .references(() => documentRequests.id),
    attemptNumber: integer('attempt_number').notNull(),
    operation: text('operation').notNull(),
    status: text('status').notNull(),
    errorCode: text('error_code'),
    occurredAt: date('occurred_at').notNull().default(statementTime),
  },
);
export const evidenceLinks = appSchema.table('evidence_links', {
  id: uuid('id').primaryKey(),
  artifactId: uuid('artifact_id')
    .notNull()
    .references(() => artifacts.id),
  attemptId: uuid('attempt_id').references(() => scenarioAttempts.id),
  documentRequestId: uuid('document_request_id').references(
    () => documentRequests.id,
  ),
  comparisonRunId: uuid('comparison_run_id').references(
    () => comparisonRuns.id,
  ),
  kind: text('kind').notNull(),
  createdAt: date('created_at').notNull().default(statementTime),
});

export const comparisonFindings = appSchema.table('comparison_findings', {
  id: uuid('id').primaryKey(),
  comparisonRunId: uuid('comparison_run_id')
    .notNull()
    .references(() => comparisonRuns.id),
  sequenceNo: integer('sequence_no').notNull(),
  pageNo: integer('page_no'),
  category: text('category').notNull(),
  severity: text('severity').notNull(),
  summary: text('summary').notNull(),
  details: jsonb('details').$type<JsonObject>(),
});
