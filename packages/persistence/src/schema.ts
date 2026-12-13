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
  name: text('name').notNull(),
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
  generatedArtifactId: uuid('generated_artifact_id').references(
    () => artifacts.id,
  ),
  reportArtifactId: uuid('report_artifact_id').references(() => artifacts.id),
  summary: jsonb('summary').$type<JsonObject>(),
  failureCode: text('failure_code'),
  createdAt: date('created_at').notNull().default(statementTime),
  finishedAt: date('finished_at'),
});
