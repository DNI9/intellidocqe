import type {
  ArtifactStoragePort,
  StoredArtifact,
} from './artifact-storage.js';
import type { JsonObject, RunStatus } from './index.js';
import type { AttemptStatus } from './reporting.js';

export interface TriggerStepInput {
  sequenceNo?: number | undefined;
  name: string;
  status: 'passed' | 'failed' | 'skipped' | 'blocked';
  durationMs?: number | undefined;
  errorMessage?: string | undefined;
}

export interface TriggerInput {
  testCaseId?: string | undefined;
  binding?:
    | {
        framework: string;
        repository: string;
        tag: string;
      }
    | undefined;
  projectKey?: string | undefined;
  caseKey?: string | undefined;
  environment: string;
  externalRunId?: string | undefined;
  externalExecutionId?: string | undefined;
  exampleKey?: string | undefined;
  gitCommit?: string | undefined;
  ciId?: string | undefined;
  tags?: string[] | undefined;
  automationStatus: AttemptStatus;
  durationMs?: number | undefined;
  steps?: TriggerStepInput[] | undefined;
  documentType: string;
  sourceReference?: string | undefined;
  mode: 'trigger-and-fetch' | 'fetch-only';
  correlationId?: string | undefined;
  payload?: JsonObject | undefined;
  baselineVersionId?: string | undefined;
  baselineId?: string | undefined;
  baselineVersion?: number | undefined;
  ignoreWhitespace: boolean;
  timeoutSeconds: number;
  closeBatch?: boolean | undefined;
}

export interface TriggerResult {
  projectId: string;
  batchId: string;
  scenarioRunId: string;
  attemptId: string;
  documentRequestId: string;
  comparisonRunId: string;
  baselineVersionId: string;
  sourceReference: string;
  automationStatus: AttemptStatus;
  batchStatus: 'running' | 'passed' | 'failed' | 'cancelled';
  documentRequestStatus:
    | 'pending'
    | 'submitted'
    | 'ready'
    | 'failed'
    | 'timed_out';
  comparisonStatus: RunStatus;
  reused: boolean;
}

export class TriggerError extends Error {
  constructor(
    readonly code:
      | 'TEST_CASE_NOT_FOUND'
      | 'BASELINE_NOT_FOUND'
      | 'BASELINE_AMBIGUOUS'
      | 'IDEMPOTENCY_CONFLICT'
      | 'INVALID_REQUEST',
    message?: string,
  ) {
    super(message ?? code);
    this.name = 'TriggerError';
  }
}

export interface TriggerStore {
  createTriggeredWorkflow(input: {
    trigger: TriggerInput;
    ids: {
      batchId: string;
      scenarioRunId: string;
      attemptId: string;
      documentRequestId: string;
      comparisonRunId: string;
      eventId: string;
      payloadArtifactId: string;
      newId(): string;
    };
    sourceReference: string;
    externalRunId: string;
    externalExecutionId: string;
    closeBatch: boolean;
    deadlineAt: Date;
    idempotencyKey: string | null;
    requestHash: string | null;
    payloadArtifact: StoredArtifact | null;
  }): Promise<TriggerResult>;
}

export function createTriggerService(
  store: TriggerStore,
  deps: {
    now(): Date;
    newId(): string;
    hash(input: TriggerInput): string;
    storage?: ArtifactStoragePort | undefined;
  },
) {
  return {
    async trigger(
      input: TriggerInput,
      idempotencyKey: string | null,
    ): Promise<TriggerResult> {
      const comparisonRunId = deps.newId();
      const autoBatch = !input.externalRunId;
      const externalRunId =
        input.externalRunId ?? `trigger-${comparisonRunId.slice(0, 12)}`;
      const externalExecutionId =
        input.externalExecutionId ?? `exec-${comparisonRunId.slice(0, 12)}`;
      const sourceReference =
        input.sourceReference ?? `doc-${comparisonRunId.slice(0, 12)}`;
      const closeBatch = input.closeBatch ?? autoBatch;

      let payloadArtifact: StoredArtifact | null = null;
      if (input.payload !== undefined) {
        if (!deps.storage) {
          throw new TriggerError(
            'INVALID_REQUEST',
            'Artifact storage is required to store document generation payload',
          );
        }
        payloadArtifact = await deps.storage.put(
          'payload',
          Buffer.from(JSON.stringify(input.payload), 'utf8'),
        );
      }

      const deadlineAt = new Date(
        deps.now().getTime() + input.timeoutSeconds * 1000,
      );

      return store.createTriggeredWorkflow({
        trigger: input,
        ids: {
          batchId: deps.newId(),
          scenarioRunId: deps.newId(),
          attemptId: deps.newId(),
          documentRequestId: deps.newId(),
          comparisonRunId,
          eventId: deps.newId(),
          payloadArtifactId: deps.newId(),
          newId: deps.newId,
        },
        sourceReference,
        externalRunId,
        externalExecutionId,
        closeBatch,
        deadlineAt,
        idempotencyKey,
        requestHash: idempotencyKey === null ? null : deps.hash(input),
        payloadArtifact,
      });
    },
  };
}

export type TriggerService = ReturnType<typeof createTriggerService>;
