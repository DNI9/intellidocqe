import type {
  ArtifactRepository,
  BaselineRepository,
  ComparisonRunRepository,
} from '@intellidocqe/application';
import { and, desc, eq, lt, or, sql } from 'drizzle-orm';
import type { RunStore } from '@intellidocqe/application';
import type { Database } from './database.js';
import {
  artifacts,
  baselines,
  baselineVersions,
  comparisonRuns,
} from './schema.js';

// Both a Drizzle database and a Drizzle transaction expose these operations.
type RepositoryDatabase = Pick<Database, 'insert' | 'select'>;

function inserted<Row>(rows: Row[]): Row {
  const [row] = rows;
  if (!row) throw new Error('Insert did not return a row');
  return row;
}

export function createRepositories(db: RepositoryDatabase): {
  artifacts: ArtifactRepository;
  baselines: BaselineRepository;
  comparisonRuns: ComparisonRunRepository;
} {
  return {
    artifacts: {
      async register(input) {
        const { id, storageKey, sha256, sizeBytes } = input;
        return inserted(
          await db
            .insert(artifacts)
            .values({ id, storageKey, sha256, sizeBytes })
            .returning(),
        );
      },
      async findById(id) {
        const [row] = await db
          .select()
          .from(artifacts)
          .where(eq(artifacts.id, id));
        return row ?? null;
      },
    },
    baselines: {
      async create(input) {
        const { id, name } = input;
        return inserted(
          await db.insert(baselines).values({ id, name }).returning(),
        );
      },
      async addApprovedVersion(input) {
        const { id, baselineId, version, artifactId } = input;
        return inserted(
          await db
            .insert(baselineVersions)
            .values({ id, baselineId, version, artifactId })
            .returning(),
        );
      },
      async findApprovedVersion(id) {
        const [row] = await db
          .select()
          .from(baselineVersions)
          .where(eq(baselineVersions.id, id));
        return row ?? null;
      },
    },
    comparisonRuns: {
      async createQueued(input) {
        return inserted(
          await db
            .insert(comparisonRuns)
            .values({
              id: input.id,
              baselineVersionId: input.baselineVersionId,
              sourceReference: input.sourceReference,
              settings: input.settings,
              deadlineAt: input.deadlineAt,
            })
            .returning(),
        );
      },
      async findById(id) {
        const [row] = await db
          .select()
          .from(comparisonRuns)
          .where(eq(comparisonRuns.id, id));
        return row ?? null;
      },
    },
  };
}

function missingBaseline(error: unknown): boolean {
  let current: unknown = error;
  for (let i = 0; i < 5; i += 1) {
    if (typeof current !== 'object' || current === null) return false;
    if (
      'code' in current &&
      current.code === '23503' &&
      'constraint' in current &&
      current.constraint === 'comparison_runs_baseline_version_id_fkey'
    )
      return true;
    current = 'cause' in current ? current.cause : undefined;
  }
  return false;
}

export function createRunStore(db: Database): RunStore {
  return {
    async create(input) {
      if (input.idempotencyKey !== null) {
        const [previous] = await db
          .select()
          .from(comparisonRuns)
          .where(eq(comparisonRuns.idempotencyKey, input.idempotencyKey))
          .limit(1);
        if (previous) return { run: previous, reused: true };
      }
      const [baseline] = await db
        .select({ id: baselineVersions.id })
        .from(baselineVersions)
        .where(eq(baselineVersions.id, input.baselineVersionId))
        .limit(1);
      if (!baseline) return null;
      let created: typeof comparisonRuns.$inferSelect | undefined;
      try {
        [created] = await db
          .insert(comparisonRuns)
          .values(input)
          .onConflictDoNothing()
          .returning();
      } catch (error) {
        if (missingBaseline(error)) return null;
        throw error;
      }
      if (created) return { run: created, reused: false };
      if (input.idempotencyKey !== null) {
        const [previous] = await db
          .select()
          .from(comparisonRuns)
          .where(eq(comparisonRuns.idempotencyKey, input.idempotencyKey))
          .limit(1);
        if (previous) return { run: previous, reused: true };
      }
      throw new Error('Unexpected run insertion conflict');
    },
    async get(id) {
      const [row] = await db
        .select()
        .from(comparisonRuns)
        .where(eq(comparisonRuns.id, id))
        .limit(1);
      return row ?? null;
    },
    async list(filter) {
      const time = sql`date_trunc('milliseconds', ${comparisonRuns.createdAt})`;
      const clauses = [];
      if (filter.status) clauses.push(eq(comparisonRuns.status, filter.status));
      if (filter.cursor)
        clauses.push(
          or(
            lt(time, filter.cursor.createdAt),
            and(
              eq(time, filter.cursor.createdAt),
              lt(comparisonRuns.id, filter.cursor.id),
            ),
          )!,
        );
      const rows = await db
        .select()
        .from(comparisonRuns)
        .where(clauses.length ? and(...clauses) : undefined)
        .orderBy(desc(time), desc(comparisonRuns.id))
        .limit(filter.limit + 1);
      const items = rows.slice(0, filter.limit);
      const last = items.at(-1);
      return {
        items,
        nextCursor:
          rows.length > filter.limit && last
            ? Buffer.from(
                JSON.stringify([last.createdAt.toISOString(), last.id]),
              ).toString('base64url')
            : null,
      };
    },
  };
}
