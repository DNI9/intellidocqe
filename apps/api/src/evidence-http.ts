import type {
  ArtifactKind,
  ArtifactStoragePort,
} from '@intellidocqe/application';
import { uuidSchema } from '@intellidocqe/contracts';
import type { MvpStore } from '@intellidocqe/persistence';
import type { Response } from 'express';

export const CONTENT_TYPE_BY_KIND: Record<ArtifactKind, string> = {
  pdf: 'application/pdf',
  report: 'application/json',
  screenshot: 'image/png',
  log: 'text/plain; charset=utf-8',
  payload: 'application/octet-stream',
  other: 'application/octet-stream',
};

export const EXTENSION_BY_KIND: Record<ArtifactKind, string> = {
  pdf: 'pdf',
  report: 'json',
  screenshot: 'png',
  log: 'log',
  payload: 'bin',
  other: 'bin',
};

export async function sendEvidenceDownload(
  store: MvpStore,
  storage: ArtifactStoragePort,
  evidenceId: string,
  res: Response,
): Promise<void> {
  if (!uuidSchema.safeParse(evidenceId).success) {
    res.sendStatus(404);
    return;
  }
  try {
    const artifact = await store.getEvidenceArtifact(evidenceId);
    if (!artifact) {
      res.sendStatus(404);
      return;
    }
    const bytes = await storage.read(artifact);
    res.set({
      'Content-Type': CONTENT_TYPE_BY_KIND[artifact.kind],
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    res.send(Buffer.from(bytes));
  } catch {
    res.sendStatus(500);
  }
}

export function decodeTimeIdCursor(
  rawCursor: string,
  options?: { allowNullTime?: boolean },
): { time: Date; id: string } | null {
  try {
    const decoded: unknown = JSON.parse(
      Buffer.from(rawCursor, 'base64url').toString(),
    );
    if (!Array.isArray(decoded) || decoded.length !== 2) return null;
    const [rawTime, rawId] = decoded;
    if (!uuidSchema.safeParse(rawId).success) return null;
    if (rawTime === null) {
      if (!options?.allowNullTime) return null;
      return { time: new Date(0), id: rawId as string };
    }
    if (typeof rawTime !== 'string') return null;
    const time = new Date(rawTime);
    if (!Number.isFinite(time.getTime())) return null;
    return { time, id: rawId as string };
  } catch {
    return null;
  }
}
