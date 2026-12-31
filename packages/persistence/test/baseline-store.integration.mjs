import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { createHash, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { sql } from 'drizzle-orm';
import {
  createBaselineStore,
  createMvpStore,
  createRepositories,
  openDatabase,
  readDatabaseUrl,
} from '../dist/index.js';

function sha(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

test('BaselineStore supports legacy NULL metadata, filtering, archival, concurrent auto-versioning, artifact reuse, and conflicts', async () => {
  const { database, close } = openDatabase(
    readDatabaseUrl(process.env.DATABASE_URL),
  );
  const mvp = createMvpStore(database);
  const repos = createRepositories(database);
  const baselines = createBaselineStore(database);

  const suffix = randomUUID().replaceAll('-', '').slice(0, 10);
  const projectId = randomUUID();
  const legacyBaselineId = randomUUID();
  const legacyVersionId = randomUUID();
  const scopedBaselineId = randomUUID();
  const v1Id = randomUUID();
  const v2Id = randomUUID();
  const v3Id = randomUUID();
  const artIds = [];

  try {
    await mvp.create('projects', projectId, {
      project_key: `BL_${suffix}`,
      name: 'Baseline Test Project',
    });

    // Legacy baseline created without project_id/document_type.
    const legacyBytes = Buffer.from(`%PDF-1.4\nlegacy-${suffix}\n%%EOF\n`);
    const legacyDigest = sha(legacyBytes);
    const legacyArtId = randomUUID();
    artIds.push(legacyArtId);
    await repos.artifacts.register({
      id: legacyArtId,
      storageKey: `${legacyDigest.slice(0, 2)}/${legacyDigest}.pdf`,
      sha256: legacyDigest,
      sizeBytes: BigInt(legacyBytes.length),
    });
    await repos.baselines.create({
      id: legacyBaselineId,
      name: `Legacy-${suffix}`,
    });
    await repos.baselines.addApprovedVersion({
      id: legacyVersionId,
      baselineId: legacyBaselineId,
      version: 1,
      artifactId: legacyArtId,
    });

    const legacy = await baselines.getBaseline(legacyBaselineId);
    assert.ok(legacy);
    assert.equal(legacy.projectId, null);
    assert.equal(legacy.documentType, null);
    assert.equal(legacy.versionCount, 1);
    assert.equal(legacy.latestVersion?.version, 1);

    // Project-scoped baseline + missing project error.
    const missingProj = await baselines.createBaseline({
      id: randomUUID(),
      name: 'Orphan',
      projectId: randomUUID(),
    });
    assert.equal(missingProj.outcome, 'project_not_found');

    const created = await baselines.createBaseline({
      id: scopedBaselineId,
      name: `Policy-${suffix}`,
      projectId,
      documentType: 'policy',
    });
    assert.equal(created.outcome, 'created');

    // Concurrent auto-increment allocations must serialize cleanly as versions 1 and 2.
    const b1 = Buffer.from(`%PDF-1.4\nv1-${suffix}\n%%EOF\n`);
    const d1 = sha(b1);
    const b2 = Buffer.from(`%PDF-1.4\nv2-${suffix}\n%%EOF\n`);
    const d2 = sha(b2);
    const a1 = randomUUID();
    const a2 = randomUUID();
    artIds.push(a1, a2);

    const [r1, r2] = await Promise.all([
      baselines.createVersionWithArtifact({
        artifactId: a1,
        versionId: v1Id,
        baselineId: scopedBaselineId,
        storageKey: `${d1.slice(0, 2)}/${d1}.pdf`,
        sha256: d1,
        sizeBytes: BigInt(b1.length),
      }),
      baselines.createVersionWithArtifact({
        artifactId: a2,
        versionId: v2Id,
        baselineId: scopedBaselineId,
        storageKey: `${d2.slice(0, 2)}/${d2}.pdf`,
        sha256: d2,
        sizeBytes: BigInt(b2.length),
      }),
    ]);
    assert.equal(r1.outcome, 'created');
    assert.equal(r2.outcome, 'created');
    assert.deepEqual(
      [r1.version.version, r2.version.version].sort((x, y) => x - y),
      [1, 2],
    );

    // Uploading identical bytes as a new revision reuses the existing artifact row.
    const r3 = await baselines.createVersionWithArtifact({
      artifactId: randomUUID(),
      versionId: v3Id,
      baselineId: scopedBaselineId,
      storageKey: `${d1.slice(0, 2)}/${d1}.pdf`,
      sha256: d1,
      sizeBytes: BigInt(b1.length),
    });
    assert.equal(r3.outcome, 'created');
    assert.equal(r3.reusedArtifact, true);
    assert.equal(r3.version.version, 3);
    assert.equal(r3.version.artifactId, a1);

    // Duplicate explicit version returns version_conflict.
    const dup = await baselines.createVersionFromArtifact({
      versionId: randomUUID(),
      baselineId: scopedBaselineId,
      artifactId: a1,
      version: 1,
    });
    assert.equal(dup.outcome, 'version_conflict');

    // Wrong baseline_id returns null.
    assert.equal(await baselines.getVersion(legacyBaselineId, v1Id), null);

    // Filter by projectId + documentType, then archive and verify visibility toggle.
    const activePage = await baselines.listBaselines({
      projectId,
      documentType: 'policy',
      limit: 10,
    });
    assert.equal(activePage.items.length, 1);
    assert.equal(activePage.items[0].id, scopedBaselineId);
    assert.equal(activePage.items[0].versionCount, 3);

    const archived = await baselines.archiveBaseline(scopedBaselineId);
    assert.ok(archived?.archivedAt);

    const afterArchive = await baselines.listBaselines({
      projectId,
      documentType: 'policy',
      limit: 10,
    });
    assert.equal(afterArchive.items.length, 0);

    const withArchived = await baselines.listBaselines({
      projectId,
      documentType: 'policy',
      includeArchived: true,
      limit: 10,
    });
    assert.equal(withArchived.items.length, 1);
    assert.equal((await baselines.listVersions(scopedBaselineId))?.length, 3);
  } finally {
    try {
      await database.execute(
        sql`DELETE FROM intellidocqe.baseline_versions WHERE baseline_id IN (${legacyBaselineId}, ${scopedBaselineId})`,
      );
      await database.execute(
        sql`DELETE FROM intellidocqe.baselines WHERE id IN (${legacyBaselineId}, ${scopedBaselineId})`,
      );
      await database.execute(
        sql`DELETE FROM intellidocqe.projects WHERE id = ${projectId}`,
      );
      if (artIds.length > 0) {
        await database.execute(
          sql`DELETE FROM intellidocqe.artifacts WHERE id IN (${sql.join(
            artIds.map((id) => sql`${id}`),
            sql`, `,
          )})`,
        );
      }
    } finally {
      await close();
    }
  }
});
