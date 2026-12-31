import type {
  BaselineStore,
  BaselineSummary,
  BaselineVersionRecord,
  CreateBaselineVersionOutcome,
} from '@intellidocqe/application';
import { sql, type SQL } from 'drizzle-orm';
import type { Database } from './database.js';

function pgErrorInfo(error: unknown): { code?: string; constraint?: string } {
  let current: unknown = error;
  for (let i = 0; i < 5; i += 1) {
    if (typeof current !== 'object' || current === null) return {};
    if ('code' in current && typeof current.code === 'string') {
      const constraint =
        'constraint' in current && typeof current.constraint === 'string'
          ? current.constraint
          : undefined;
      return constraint
        ? { code: current.code, constraint }
        : { code: current.code };
    }
    current = 'cause' in current ? current.cause : undefined;
  }
  return {};
}

function encodeCursor(time: Date, id: string): string {
  return Buffer.from(JSON.stringify([time.toISOString(), id])).toString(
    'base64url',
  );
}

function mapVersionRow(raw: Record<string, unknown>): BaselineVersionRecord {
  const id = String(raw['id']);
  const baselineId = String(raw['baseline_id']);
  return {
    id,
    baselineId,
    version: Number(raw['version']),
    artifactId: String(raw['artifact_id']),
    approvedAt: new Date(String(raw['approved_at'])),
    artifact: {
      id: String(raw['artifact_id']),
      storageKey: String(raw['storage_key']),
      sha256: String(raw['sha256']),
      sizeBytes: BigInt(String(raw['size_bytes'])),
      createdAt: new Date(String(raw['artifact_created_at'])),
    },
    downloadUrl: `/api/v1/baselines/${baselineId}/versions/${id}/download`,
  };
}

function mapBaselineRow(
  raw: Record<string, unknown>,
  latestVersion: BaselineVersionRecord | null,
): BaselineSummary {
  return {
    id: String(raw['id']),
    projectId: raw['project_id'] === null ? null : String(raw['project_id']),
    documentType:
      raw['document_type'] === null ? null : String(raw['document_type']),
    name: String(raw['name']),
    archivedAt:
      raw['archived_at'] === null ? null : new Date(String(raw['archived_at'])),
    createdAt: new Date(String(raw['created_at'])),
    versionCount: Number(raw['version_count'] ?? 0),
    latestVersion,
  };
}

async function fetchLatestVersions(
  db: Database,
  baselineIds: string[],
): Promise<Map<string, BaselineVersionRecord>> {
  const map = new Map<string, BaselineVersionRecord>();
  if (baselineIds.length === 0) return map;
  const res = await db.execute(sql`
    SELECT DISTINCT ON (bv.baseline_id)
      bv.id, bv.baseline_id, bv.version, bv.artifact_id, bv.approved_at,
      a.storage_key, a.sha256, a.size_bytes, a.created_at AS artifact_created_at
    FROM intellidocqe.baseline_versions bv
    JOIN intellidocqe.artifacts a ON a.id = bv.artifact_id
    WHERE bv.baseline_id IN (${sql.join(
      baselineIds.map((id) => sql`${id}`),
      sql`, `,
    )})
    ORDER BY bv.baseline_id, bv.version DESC
  `);
  for (const row of res.rows) {
    const rec = mapVersionRow(row as Record<string, unknown>);
    map.set(rec.baselineId, rec);
  }
  return map;
}

export function createBaselineStore(db: Database): BaselineStore {
  return {
    async createBaseline({ id, name, projectId, documentType }) {
      try {
        const res = await db.execute(sql`
          INSERT INTO intellidocqe.baselines (id, project_id, document_type, name)
          VALUES (${id}, ${projectId ?? null}, ${documentType ?? null}, ${name})
          RETURNING id, project_id, document_type, name, archived_at, created_at, 0::int AS version_count
        `);
        const row = res.rows[0] as Record<string, unknown>;
        return {
          outcome: 'created',
          baseline: mapBaselineRow(row, null),
        };
      } catch (error) {
        const info = pgErrorInfo(error);
        if (
          info.code === '23503' &&
          info.constraint === 'baselines_project_id_fkey'
        ) {
          return { outcome: 'project_not_found' };
        }
        throw error;
      }
    },

    async getBaseline(baselineId) {
      const res = await db.execute(sql`
        SELECT
          b.id, b.project_id, b.document_type, b.name, b.archived_at, b.created_at,
          (SELECT COUNT(*)::int FROM intellidocqe.baseline_versions bv WHERE bv.baseline_id = b.id) AS version_count
        FROM intellidocqe.baselines b
        WHERE b.id = ${baselineId}
        LIMIT 1
      `);
      const row = res.rows[0] as Record<string, unknown> | undefined;
      if (!row) return null;
      const latestMap = await fetchLatestVersions(db, [baselineId]);
      return mapBaselineRow(row, latestMap.get(baselineId) ?? null);
    },

    async listBaselines(filter) {
      const limit = Math.min(Math.max(filter.limit, 1), 100);
      const clauses: SQL[] = [];
      if (filter.projectId) {
        clauses.push(sql`b.project_id = ${filter.projectId}`);
      }
      if (filter.documentType) {
        clauses.push(sql`b.document_type = ${filter.documentType}`);
      }
      if (!filter.includeArchived) {
        clauses.push(sql`b.archived_at IS NULL`);
      }
      if (filter.cursor) {
        const timeExpr = sql`date_trunc('milliseconds', b.created_at)`;
        clauses.push(
          sql`(${timeExpr} < ${filter.cursor.time} OR (${timeExpr} = ${filter.cursor.time} AND b.id < ${filter.cursor.id}))`,
        );
      }
      const whereClause =
        clauses.length > 0
          ? sql`WHERE ${sql.join(clauses, sql` AND `)}`
          : sql``;

      const res = await db.execute(sql`
        SELECT
          b.id, b.project_id, b.document_type, b.name, b.archived_at, b.created_at,
          (SELECT COUNT(*)::int FROM intellidocqe.baseline_versions bv WHERE bv.baseline_id = b.id) AS version_count
        FROM intellidocqe.baselines b
        ${whereClause}
        ORDER BY date_trunc('milliseconds', b.created_at) DESC, b.id DESC
        LIMIT ${limit + 1}
      `);
      const pageRows = res.rows.slice(0, limit) as Array<
        Record<string, unknown>
      >;
      const latestMap = await fetchLatestVersions(
        db,
        pageRows.map((row) => String(row['id'])),
      );
      const items = pageRows.map((row) =>
        mapBaselineRow(row, latestMap.get(String(row['id'])) ?? null),
      );
      const last = items.at(-1);
      const nextCursor =
        res.rows.length > limit && last
          ? encodeCursor(last.createdAt, last.id)
          : null;
      return { items, nextCursor };
    },

    async archiveBaseline(baselineId) {
      const updated = await db.execute(sql`
        UPDATE intellidocqe.baselines
        SET archived_at = COALESCE(archived_at, statement_timestamp())
        WHERE id = ${baselineId}
        RETURNING id, project_id, document_type, name, archived_at, created_at,
          (SELECT COUNT(*)::int FROM intellidocqe.baseline_versions bv WHERE bv.baseline_id = baselines.id) AS version_count
      `);
      const row = updated.rows[0] as Record<string, unknown> | undefined;
      if (!row) return null;
      const latestMap = await fetchLatestVersions(db, [baselineId]);
      return mapBaselineRow(row, latestMap.get(baselineId) ?? null);
    },

    async listVersions(baselineId) {
      const exists = await db.execute(
        sql`SELECT 1 FROM intellidocqe.baselines WHERE id = ${baselineId} LIMIT 1`,
      );
      if (!exists.rows[0]) return null;
      const res = await db.execute(sql`
        SELECT
          bv.id, bv.baseline_id, bv.version, bv.artifact_id, bv.approved_at,
          a.storage_key, a.sha256, a.size_bytes, a.created_at AS artifact_created_at
        FROM intellidocqe.baseline_versions bv
        JOIN intellidocqe.artifacts a ON a.id = bv.artifact_id
        WHERE bv.baseline_id = ${baselineId}
        ORDER BY bv.version DESC
      `);
      return res.rows.map((row) =>
        mapVersionRow(row as Record<string, unknown>),
      );
    },

    async getVersion(baselineId, versionId) {
      const res = await db.execute(sql`
        SELECT
          bv.id, bv.baseline_id, bv.version, bv.artifact_id, bv.approved_at,
          a.storage_key, a.sha256, a.size_bytes, a.created_at AS artifact_created_at
        FROM intellidocqe.baseline_versions bv
        JOIN intellidocqe.artifacts a ON a.id = bv.artifact_id
        WHERE bv.baseline_id = ${baselineId} AND bv.id = ${versionId}
        LIMIT 1
      `);
      const row = res.rows[0] as Record<string, unknown> | undefined;
      return row ? mapVersionRow(row) : null;
    },

    async createVersionFromArtifact({
      versionId,
      baselineId,
      artifactId,
      version,
    }): Promise<CreateBaselineVersionOutcome> {
      return db.transaction(async (tx) => {
        const locked = await tx.execute(
          sql`SELECT id FROM intellidocqe.baselines WHERE id = ${baselineId} FOR UPDATE`,
        );
        if (!locked.rows[0]) return { outcome: 'baseline_not_found' };

        const artRes = await tx.execute(sql`
          SELECT id, storage_key, sha256, size_bytes, created_at
          FROM intellidocqe.artifacts
          WHERE id = ${artifactId}
          LIMIT 1
        `);
        const art = artRes.rows[0] as Record<string, unknown> | undefined;
        if (!art) return { outcome: 'artifact_not_found' };

        let resolvedVersion = version;
        if (resolvedVersion === undefined) {
          const maxRes = await tx.execute(sql`
            SELECT COALESCE(MAX(version), 0)::int AS max_version
            FROM intellidocqe.baseline_versions
            WHERE baseline_id = ${baselineId}
          `);
          resolvedVersion = Number(maxRes.rows[0]?.['max_version'] ?? 0) + 1;
        }

        try {
          const ins = await tx.execute(sql`
            INSERT INTO intellidocqe.baseline_versions (id, baseline_id, version, artifact_id)
            VALUES (${versionId}, ${baselineId}, ${resolvedVersion}, ${artifactId})
            RETURNING id, baseline_id, version, artifact_id, approved_at
          `);
          const v = ins.rows[0] as Record<string, unknown>;
          return {
            outcome: 'created',
            reusedArtifact: true,
            version: mapVersionRow({
              ...v,
              storage_key: art['storage_key'],
              sha256: art['sha256'],
              size_bytes: art['size_bytes'],
              artifact_created_at: art['created_at'],
            }),
          };
        } catch (error) {
          const info = pgErrorInfo(error);
          if (info.code === '23505') return { outcome: 'version_conflict' };
          throw error;
        }
      });
    },

    async createVersionWithArtifact({
      artifactId,
      versionId,
      baselineId,
      storageKey,
      sha256,
      sizeBytes,
      version,
    }): Promise<CreateBaselineVersionOutcome> {
      return db.transaction(async (tx) => {
        // Serialize auto-increment version allocation on the parent baseline row.
        const locked = await tx.execute(
          sql`SELECT id FROM intellidocqe.baselines WHERE id = ${baselineId} FOR UPDATE`,
        );
        if (!locked.rows[0]) return { outcome: 'baseline_not_found' };

        const existingArtRes = await tx.execute(sql`
          SELECT id, storage_key, sha256, size_bytes, created_at
          FROM intellidocqe.artifacts
          WHERE storage_key = ${storageKey}
          LIMIT 1
        `);
        let art = existingArtRes.rows[0] as Record<string, unknown> | undefined;
        let reusedArtifact = false;

        if (art) {
          if (
            String(art['sha256']) !== sha256 ||
            BigInt(String(art['size_bytes'])) !== sizeBytes
          ) {
            return { outcome: 'artifact_conflict' };
          }
          reusedArtifact = true;
        } else {
          const insertedArt = await tx.execute(sql`
            INSERT INTO intellidocqe.artifacts (id, storage_key, sha256, size_bytes)
            VALUES (${artifactId}, ${storageKey}, ${sha256}, ${sizeBytes})
            ON CONFLICT (storage_key) DO NOTHING
            RETURNING id, storage_key, sha256, size_bytes, created_at
          `);
          art = insertedArt.rows[0] as Record<string, unknown> | undefined;
          if (!art) {
            const raceRes = await tx.execute(sql`
              SELECT id, storage_key, sha256, size_bytes, created_at
              FROM intellidocqe.artifacts
              WHERE storage_key = ${storageKey}
              LIMIT 1
            `);
            art = raceRes.rows[0] as Record<string, unknown> | undefined;
            if (
              !art ||
              String(art['sha256']) !== sha256 ||
              BigInt(String(art['size_bytes'])) !== sizeBytes
            ) {
              return { outcome: 'artifact_conflict' };
            }
            reusedArtifact = true;
          }
        }

        let resolvedVersion = version;
        if (resolvedVersion === undefined) {
          const maxRes = await tx.execute(sql`
            SELECT COALESCE(MAX(version), 0)::int AS max_version
            FROM intellidocqe.baseline_versions
            WHERE baseline_id = ${baselineId}
          `);
          resolvedVersion = Number(maxRes.rows[0]?.['max_version'] ?? 0) + 1;
        }

        try {
          const ins = await tx.execute(sql`
            INSERT INTO intellidocqe.baseline_versions (id, baseline_id, version, artifact_id)
            VALUES (${versionId}, ${baselineId}, ${resolvedVersion}, ${String(art['id'])})
            RETURNING id, baseline_id, version, artifact_id, approved_at
          `);
          const v = ins.rows[0] as Record<string, unknown>;
          return {
            outcome: 'created',
            reusedArtifact,
            version: mapVersionRow({
              ...v,
              storage_key: art['storage_key'],
              sha256: art['sha256'],
              size_bytes: art['size_bytes'],
              artifact_created_at: art['created_at'],
            }),
          };
        } catch (error) {
          const info = pgErrorInfo(error);
          if (info.code === '23505') return { outcome: 'version_conflict' };
          throw error;
        }
      });
    },
  };
}
