import type {
  ArtifactRepository,
  BaselineRepository,
  ComparisonRunRepository,
} from '@intellidocqe/application';
import { eq } from 'drizzle-orm';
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
