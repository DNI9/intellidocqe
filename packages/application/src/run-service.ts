import type { ComparisonRun, JsonObject, RunStatus } from './index.js';

export interface SubmitRun {
  baselineVersionId: string;
  source: { type: 'local'; documentId: string };
  comparisonOptions: { ignoreWhitespace: boolean };
  timeoutSeconds: number;
  scenarioAttemptId?: string | undefined;
  documentRequestId?: string | undefined;
}
export interface StoredRun extends ComparisonRun {
  sourceType: string;
  idempotencyKey: string | null;
  requestHash: string | null;
  scenarioAttemptId: string | null;
  documentRequestId: string | null;
}
export interface RunPage {
  items: StoredRun[];
  nextCursor: string | null;
}
export interface RunStore {
  create(input: {
    id: string;
    baselineVersionId: string;
    sourceType: string;
    sourceReference: string;
    settings: JsonObject;
    deadlineAt: Date;
    idempotencyKey: string | null;
    requestHash: string | null;
    scenarioAttemptId: string | null;
    documentRequestId: string | null;
  }): Promise<{ run: StoredRun; reused: boolean } | null>;
  get(id: string): Promise<StoredRun | null>;
  list(filter: {
    status?: RunStatus;
    limit: number;
    cursor?: { createdAt: Date; id: string };
  }): Promise<RunPage>;
}
export class RunError extends Error {
  constructor(
    readonly code:
      | 'BASELINE_NOT_FOUND'
      | 'IDEMPOTENCY_CONFLICT'
      | 'INVALID_LINK',
  ) {
    super(code);
  }
}
export function createRunService(
  store: RunStore,
  deps: { now(): Date; newId(): string; hash(input: SubmitRun): string },
) {
  return {
    async submit(input: SubmitRun, key: string | null) {
      const scenarioAttemptId = input.scenarioAttemptId ?? null;
      const documentRequestId = input.documentRequestId ?? null;
      if (documentRequestId !== null && scenarioAttemptId === null) {
        throw new RunError('INVALID_LINK');
      }
      const result = await store.create({
        id: deps.newId(),
        baselineVersionId: input.baselineVersionId,
        sourceType: input.source.type,
        sourceReference: input.source.documentId,
        settings: input.comparisonOptions,
        deadlineAt: new Date(
          deps.now().getTime() + input.timeoutSeconds * 1000,
        ),
        idempotencyKey: key,
        requestHash: key === null ? null : deps.hash(input),
        scenarioAttemptId,
        documentRequestId,
      });
      if (!result) throw new RunError('BASELINE_NOT_FOUND');
      if (result.reused && result.run.requestHash !== deps.hash(input)) {
        throw new RunError('IDEMPOTENCY_CONFLICT');
      }
      return result;
    },
    get: (id: string) => store.get(id),
    list: (filter: {
      status?: RunStatus;
      limit: number;
      cursor?: { createdAt: Date; id: string };
    }) => store.list(filter),
  };
}
export type RunService = ReturnType<typeof createRunService>;
