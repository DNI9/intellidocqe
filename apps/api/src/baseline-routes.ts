import type {
  ArtifactStoragePort,
  BaselineStore,
  BaselineSummary,
  BaselineVersionRecord,
} from '@intellidocqe/application';
import {
  createBaselineSchema,
  createBaselineVersionSchema,
  listBaselinesQuerySchema,
  uploadBaselineVersionQuerySchema,
  uuidSchema,
} from '@intellidocqe/contracts';
import type { MvpStore } from '@intellidocqe/persistence';
import { Router, raw } from 'express';
import { createHash, randomUUID } from 'node:crypto';
import { decodeTimeIdCursor } from './evidence-http.js';

function serializeVersion(version: BaselineVersionRecord) {
  return {
    ...version,
    artifact: {
      ...version.artifact,
      sizeBytes: String(version.artifact.sizeBytes),
    },
  };
}

function serializeBaseline(summary: BaselineSummary) {
  return {
    ...summary,
    latestVersion: summary.latestVersion
      ? serializeVersion(summary.latestVersion)
      : null,
  };
}

export function createBaselineRouter(
  baselines: BaselineStore,
  storage?: ArtifactStoragePort,
  mvp?: MvpStore,
  maxUploadMb = 20,
) {
  const router = Router();
  const rawPdfBody = raw({
    type: ['application/pdf'],
    limit: `${maxUploadMb}mb`,
  });

  router.post('/', async (req, res) => {
    const parsed = createBaselineSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ code: 'INVALID_REQUEST' });
      return;
    }
    try {
      const result = await baselines.createBaseline({
        id: randomUUID(),
        name: parsed.data.name,
        projectId: parsed.data.projectId,
        documentType: parsed.data.documentType,
      });
      if (result.outcome === 'project_not_found') {
        res.status(422).json({ code: 'PROJECT_NOT_FOUND' });
        return;
      }
      res.setHeader('Location', `/api/v1/baselines/${result.baseline.id}`);
      res.status(201).json(serializeBaseline(result.baseline));
    } catch {
      res.status(500).json({ code: 'INTERNAL_ERROR' });
    }
  });

  router.get('/', async (req, res) => {
    const parsed = listBaselinesQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ code: 'INVALID_QUERY' });
      return;
    }
    let cursor: { time: Date; id: string } | undefined;
    if (parsed.data.cursor) {
      const decoded = decodeTimeIdCursor(parsed.data.cursor);
      if (!decoded) {
        res.status(400).json({ code: 'INVALID_CURSOR' });
        return;
      }
      cursor = decoded;
    }
    try {
      const page = await baselines.listBaselines({
        projectId: parsed.data.projectId,
        documentType: parsed.data.documentType,
        includeArchived:
          parsed.data.includeArchived === undefined
            ? undefined
            : parsed.data.includeArchived === 'true',
        limit: parsed.data.limit,
        cursor,
      });
      res.json({
        items: page.items.map(serializeBaseline),
        nextCursor: page.nextCursor,
      });
    } catch {
      res.status(500).json({ code: 'INTERNAL_ERROR' });
    }
  });

  router.get('/:baselineId', async (req, res) => {
    const baselineId = uuidSchema.safeParse(req.params['baselineId']);
    if (!baselineId.success) {
      res.status(400).json({ code: 'INVALID_BASELINE_ID' });
      return;
    }
    try {
      const baseline = await baselines.getBaseline(baselineId.data);
      if (!baseline) {
        res.status(404).json({ code: 'NOT_FOUND' });
        return;
      }
      res.json(serializeBaseline(baseline));
    } catch {
      res.status(500).json({ code: 'INTERNAL_ERROR' });
    }
  });

  router.post('/:baselineId/archive', async (req, res) => {
    const baselineId = uuidSchema.safeParse(req.params['baselineId']);
    if (!baselineId.success) {
      res.status(400).json({ code: 'INVALID_BASELINE_ID' });
      return;
    }
    try {
      const archived = await baselines.archiveBaseline(baselineId.data);
      if (!archived) {
        res.status(404).json({ code: 'NOT_FOUND' });
        return;
      }
      res.json(serializeBaseline(archived));
    } catch {
      res.status(500).json({ code: 'INTERNAL_ERROR' });
    }
  });

  router.get('/:baselineId/versions', async (req, res) => {
    const baselineId = uuidSchema.safeParse(req.params['baselineId']);
    if (!baselineId.success) {
      res.status(400).json({ code: 'INVALID_BASELINE_ID' });
      return;
    }
    try {
      const versions = await baselines.listVersions(baselineId.data);
      if (versions === null) {
        res.status(404).json({ code: 'NOT_FOUND' });
        return;
      }
      res.json({ items: versions.map(serializeVersion) });
    } catch {
      res.status(500).json({ code: 'INTERNAL_ERROR' });
    }
  });

  router.post('/:baselineId/versions', async (req, res) => {
    const baselineId = uuidSchema.safeParse(req.params['baselineId']);
    if (!baselineId.success) {
      res.status(400).json({ code: 'INVALID_BASELINE_ID' });
      return;
    }
    const parsed = createBaselineVersionSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ code: 'INVALID_REQUEST' });
      return;
    }
    try {
      const result = await baselines.createVersionFromArtifact({
        versionId: randomUUID(),
        baselineId: baselineId.data,
        artifactId: parsed.data.artifactId,
        version: parsed.data.version,
      });
      if (result.outcome === 'baseline_not_found') {
        res.status(404).json({ code: 'BASELINE_NOT_FOUND' });
        return;
      }
      if (result.outcome === 'artifact_not_found') {
        res.status(422).json({ code: 'ARTIFACT_NOT_FOUND' });
        return;
      }
      if (result.outcome === 'version_conflict') {
        res.status(409).json({ code: 'VERSION_CONFLICT' });
        return;
      }
      if (result.outcome === 'artifact_conflict') {
        res.status(409).json({ code: 'ARTIFACT_CONFLICT' });
        return;
      }
      res.setHeader(
        'Location',
        `/api/v1/baselines/${baselineId.data}/versions/${result.version.id}`,
      );
      res.status(201).json({
        version: serializeVersion(result.version),
        reusedArtifact: result.reusedArtifact,
      });
    } catch {
      res.status(500).json({ code: 'INTERNAL_ERROR' });
    }
  });

  if (storage) {
    const artifactStorage = storage;
    router.post(
      '/:baselineId/versions/upload',
      rawPdfBody,
      async (req, res) => {
        const baselineId = uuidSchema.safeParse(req.params['baselineId']);
        if (!baselineId.success) {
          res.status(400).json({ code: 'INVALID_BASELINE_ID' });
          return;
        }
        const queryParsed = uploadBaselineVersionQuerySchema.safeParse(
          req.query,
        );
        if (!queryParsed.success) {
          res.status(400).json({ code: 'INVALID_QUERY' });
          return;
        }
        if (!Buffer.isBuffer(req.body)) {
          res.status(400).json({ code: 'INVALID_PDF' });
          return;
        }

        let storedKey: string | undefined;
        let existedBefore = true;
        const cleanupStored = async () => {
          if (!storedKey || existedBefore) return;
          try {
            if (mvp && (await mvp.hasArtifactByKey(storedKey))) return;
            await artifactStorage.delete(storedKey);
          } catch {
            // Best-effort cleanup; orphan sweep handles remaining files.
          }
        };

        try {
          const existingBaseline = await baselines.getBaseline(baselineId.data);
          if (!existingBaseline) {
            res.status(404).json({ code: 'BASELINE_NOT_FOUND' });
            return;
          }
          const digest = createHash('sha256').update(req.body).digest('hex');
          const expectedKey = `${digest.slice(0, 2)}/${digest}.pdf`;
          existedBefore = await artifactStorage.exists(expectedKey);

          const artifact = await artifactStorage.putPdf(req.body);
          storedKey = artifact.storageKey;

          const result = await baselines.createVersionWithArtifact({
            artifactId: randomUUID(),
            versionId: randomUUID(),
            baselineId: baselineId.data,
            version: queryParsed.data.version,
            ...artifact,
          });
          if (result.outcome === 'baseline_not_found') {
            await cleanupStored();
            res.status(404).json({ code: 'BASELINE_NOT_FOUND' });
            return;
          }
          if (result.outcome === 'version_conflict') {
            await cleanupStored();
            res.status(409).json({ code: 'VERSION_CONFLICT' });
            return;
          }
          if (result.outcome === 'artifact_conflict') {
            res.status(409).json({ code: 'ARTIFACT_CONFLICT' });
            return;
          }
          if (result.outcome === 'artifact_not_found') {
            await cleanupStored();
            res.status(422).json({ code: 'ARTIFACT_NOT_FOUND' });
            return;
          }
          res.setHeader(
            'Location',
            `/api/v1/baselines/${baselineId.data}/versions/${result.version.id}`,
          );
          res.status(201).json({
            version: serializeVersion(result.version),
            reusedArtifact: result.reusedArtifact,
          });
        } catch (error) {
          await cleanupStored();
          if (
            error instanceof Error &&
            /Invalid (PDF|artifact)|size limit/.test(error.message)
          ) {
            res.status(415).json({ code: 'INVALID_PDF' });
            return;
          }
          res.status(500).json({ code: 'INTERNAL_ERROR' });
        }
      },
    );

    router.get(
      '/:baselineId/versions/:versionId/download',
      async (req, res) => {
        const baselineId = uuidSchema.safeParse(req.params['baselineId']);
        const versionId = uuidSchema.safeParse(req.params['versionId']);
        if (!baselineId.success || !versionId.success) {
          res.status(400).json({ code: 'INVALID_ID' });
          return;
        }
        try {
          const version = await baselines.getVersion(
            baselineId.data,
            versionId.data,
          );
          if (!version) {
            res.status(404).json({ code: 'NOT_FOUND' });
            return;
          }
          const bytes = await artifactStorage.read(version.artifact);
          res.set({
            'Content-Type': 'application/pdf',
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
          });
          res.send(Buffer.from(bytes));
        } catch {
          res.status(500).json({ code: 'INTERNAL_ERROR' });
        }
      },
    );
  }

  router.get('/:baselineId/versions/:versionId', async (req, res) => {
    const baselineId = uuidSchema.safeParse(req.params['baselineId']);
    const versionId = uuidSchema.safeParse(req.params['versionId']);
    if (!baselineId.success || !versionId.success) {
      res.status(400).json({ code: 'INVALID_ID' });
      return;
    }
    try {
      const version = await baselines.getVersion(
        baselineId.data,
        versionId.data,
      );
      if (!version) {
        res.status(404).json({ code: 'NOT_FOUND' });
        return;
      }
      res.json(serializeVersion(version));
    } catch {
      res.status(500).json({ code: 'INTERNAL_ERROR' });
    }
  });

  return router;
}
