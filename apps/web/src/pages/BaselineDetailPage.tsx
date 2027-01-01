import { Archive, Download, Eye, Link2, Upload } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router';
import { api } from '../api/client';
import type { BaselineSummary, BaselineVersion } from '../api/types';
import { CopyableId } from '../components/CopyableId';
import { EmptyState } from '../components/EmptyState';
import { ErrorBanner } from '../components/ErrorBanner';
import { FileDropzone } from '../components/FileDropzone';
import { Modal } from '../components/Modal';
import { StatusPill } from '../components/StatusPill';
import { useApp } from '../context/AppContext';
import { formatBytes, formatDateTime } from '../lib/format';

export function BaselineDetailPage() {
  const { baselineId = '' } = useParams();
  const { toast } = useApp();

  const [baseline, setBaseline] = useState<BaselineSummary | null>(null);
  const [versions, setVersions] = useState<BaselineVersion[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [previewVersionId, setPreviewVersionId] = useState<string>('');
  const [pdfFile, setPdfFile] = useState<File | null>(null);
  const [explicitVersion, setExplicitVersion] = useState('');
  const [uploading, setUploading] = useState(false);

  const [linkOpen, setLinkOpen] = useState(false);
  const [artifactId, setArtifactId] = useState('');
  const [linkVersion, setLinkVersion] = useState('');
  const [archiveOpen, setArchiveOpen] = useState(false);

  const load = useCallback(async () => {
    if (!baselineId) return;
    setLoading(true);
    setError(null);
    try {
      const [b, v] = await Promise.all([
        api.getBaseline(baselineId),
        api.listBaselineVersions(baselineId),
      ]);
      setBaseline(b);
      setVersions(v.items);
      setPreviewVersionId((cur) => cur || v.items[0]?.id || '');
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed to load baseline detail',
      );
    } finally {
      setLoading(false);
    }
  }, [baselineId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleUpload(e: React.FormEvent) {
    e.preventDefault();
    if (!pdfFile) {
      toast('Choose a PDF file first', 'error');
      return;
    }
    setUploading(true);
    try {
      const ver = explicitVersion.trim()
        ? Number(explicitVersion.trim())
        : undefined;
      const result = await api.uploadBaselinePdf(baselineId, pdfFile, ver);
      toast(
        result.reusedArtifact
          ? `Version v${result.version.version} created (reused existing artifact)`
          : `Version v${result.version.version} uploaded`,
      );
      setPdfFile(null);
      setExplicitVersion('');
      setPreviewVersionId(result.version.id);
      await load();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Upload failed', 'error');
    } finally {
      setUploading(false);
    }
  }

  async function handleLinkArtifact(e: React.FormEvent) {
    e.preventDefault();
    try {
      const ver = linkVersion.trim() ? Number(linkVersion.trim()) : undefined;
      const result = await api.createBaselineVersionFromArtifact(baselineId, {
        artifactId: artifactId.trim(),
        ...(ver !== undefined ? { version: ver } : {}),
      });
      toast(`Version v${result.version.version} linked`);
      setLinkOpen(false);
      setArtifactId('');
      setLinkVersion('');
      setPreviewVersionId(result.version.id);
      await load();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Link failed', 'error');
    }
  }

  async function handleArchive() {
    try {
      await api.archiveBaseline(baselineId);
      toast('Baseline archived');
      setArchiveOpen(false);
      await load();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Archive failed', 'error');
    }
  }

  if (loading && !baseline) {
    return (
      <div className="sheet">
        <div className="empty-state">
          <p className="empty-desc">Loading baseline…</p>
        </div>
      </div>
    );
  }

  if (error || !baseline) {
    return (
      <ErrorBanner
        message={error ?? 'Baseline not found'}
        onRetry={() => void load()}
      />
    );
  }

  const previewVersion = versions.find((v) => v.id === previewVersionId);

  return (
    <>
      <nav className="breadcrumbs" aria-label="Breadcrumb">
        <Link to="/baselines">Baselines</Link>
        <span aria-hidden="true">/</span>
        <span className="breadcrumb-current">{baseline.name}</span>
      </nav>

      <div className="page-header">
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <h1>{baseline.name}</h1>
            <StatusPill
              status={baseline.archivedAt ? 'archived' : 'ready'}
              label={baseline.archivedAt ? 'archived' : 'active'}
            />
          </div>
          <p className="page-subtitle">
            <CopyableId value={baseline.id} length={12} />{' '}
            {baseline.documentType ? (
              <span className="tag-chip">{baseline.documentType}</span>
            ) : null}{' '}
            · {baseline.versionCount} immutable revision
            {baseline.versionCount === 1 ? '' : 's'}
          </p>
        </div>
        <div className="page-actions">
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => setLinkOpen(true)}
          >
            <Link2 size={14} strokeWidth={1.75} />
            Link artifact
          </button>
          {!baseline.archivedAt ? (
            <button
              type="button"
              className="btn btn-danger"
              onClick={() => setArchiveOpen(true)}
            >
              <Archive size={14} strokeWidth={1.75} />
              Archive
            </button>
          ) : null}
        </div>
      </div>

      <div className="form-stack" style={{ gap: 20 }}>
        <section className="sheet">
          <div className="sheet-header">
            <div>
              <h2 className="sheet-title">Upload golden PDF</h2>
              <p className="sheet-desc">
                Creates an immutable, content-addressed revision.
              </p>
            </div>
          </div>
          <form className="sheet-body form-stack" onSubmit={handleUpload}>
            <FileDropzone
              accept="application/pdf,.pdf"
              label="Choose approved golden PDF"
              hint="Raw application/pdf up to configured MAX_DOCUMENT_SIZE_MB"
              file={pdfFile}
              onSelect={setPdfFile}
            />
            <div className="filter-bar" style={{ alignItems: 'flex-end' }}>
              <div className="field" style={{ inlineSize: 160 }}>
                <label className="field-label" htmlFor="bl-ver-num">
                  Version (optional)
                </label>
                <input
                  id="bl-ver-num"
                  className="input num"
                  type="number"
                  min={1}
                  value={explicitVersion}
                  onChange={(e) => setExplicitVersion(e.target.value)}
                  placeholder="Auto (next)"
                />
              </div>
              <button
                type="submit"
                className="btn btn-primary"
                disabled={uploading || !pdfFile}
              >
                <Upload size={14} />
                {uploading ? 'Uploading…' : 'Upload revision'}
              </button>
            </div>
          </form>
        </section>

        <section className="sheet">
          <div className="sheet-header">
            <h2 className="sheet-title">Revision history</h2>
          </div>
          {versions.length === 0 ? (
            <EmptyState
              title="No revisions yet"
              description="Upload a golden PDF or link an existing artifact to create v1."
            />
          ) : (
            <div className="table-scroll">
              <table className="data-table">
                <thead>
                  <tr>
                    <th scope="col">Revision</th>
                    <th scope="col">Version ID</th>
                    <th scope="col">SHA-256</th>
                    <th scope="col" className="col-num">
                      Size
                    </th>
                    <th scope="col">Approved</th>
                    <th scope="col" className="col-num">
                      Actions
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {versions.map((v) => (
                    <tr key={v.id}>
                      <td>
                        <span className="tag-chip">v{v.version}</span>
                      </td>
                      <td>
                        <CopyableId value={v.id} title={`Version ID ${v.id}`} />
                      </td>
                      <td>
                        <CopyableId value={v.artifact.sha256} length={12} />
                      </td>
                      <td className="col-num" style={{ whiteSpace: 'nowrap' }}>
                        {formatBytes(v.artifact.sizeBytes)}
                      </td>
                      <td
                        className="num"
                        style={{
                          whiteSpace: 'nowrap',
                          fontSize: 'var(--text-xs)',
                          color: 'var(--ink-secondary)',
                        }}
                      >
                        {formatDateTime(v.approvedAt)}
                      </td>
                      <td className="col-num">
                        <span className="row-actions">
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            aria-label={`Preview version ${v.version}`}
                            onClick={() => setPreviewVersionId(v.id)}
                          >
                            <Eye size={13} />
                          </button>
                          <a
                            href={api.baselineDownloadUrl(baseline.id, v.id)}
                            className="btn btn-ghost btn-sm"
                            download={`baseline-v${v.version}.pdf`}
                            aria-label={`Download version ${v.version}`}
                          >
                            <Download size={13} />
                          </a>
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>

      {previewVersion ? (
        <section className="sheet">
          <div className="sheet-header">
            <div>
              <h2 className="sheet-title">
                Preview · v{previewVersion.version}
              </h2>
              <p className="sheet-desc mono">
                {previewVersion.artifact.sha256}
              </p>
            </div>
            <a
              href={api.baselineDownloadUrl(baseline.id, previewVersion.id)}
              className="btn btn-secondary btn-sm"
              target="_blank"
              rel="noreferrer"
            >
              <Download size={13} />
              Open PDF
            </a>
          </div>
          <div className="sheet-body">
            <iframe
              title={`Baseline version ${previewVersion.version} PDF preview`}
              className="pdf-frame"
              src={api.baselineDownloadUrl(baseline.id, previewVersion.id)}
            />
          </div>
        </section>
      ) : null}

      <Modal
        open={linkOpen}
        title="Link existing artifact"
        onClose={() => setLinkOpen(false)}
        footer={
          <>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setLinkOpen(false)}
            >
              Cancel
            </button>
            <button
              type="submit"
              form="link-art-form"
              className="btn btn-primary"
            >
              Link revision
            </button>
          </>
        }
      >
        <form
          id="link-art-form"
          className="form-stack"
          onSubmit={handleLinkArtifact}
        >
          <div className="field">
            <label className="field-label" htmlFor="la-id">
              Artifact UUID
            </label>
            <input
              id="la-id"
              className="input mono"
              value={artifactId}
              onChange={(e) => setArtifactId(e.target.value)}
              required
              autoFocus
            />
          </div>
          <div className="field">
            <label className="field-label" htmlFor="la-ver">
              Version (optional)
            </label>
            <input
              id="la-ver"
              className="input num"
              type="number"
              min={1}
              value={linkVersion}
              onChange={(e) => setLinkVersion(e.target.value)}
              placeholder="Auto (next)"
            />
          </div>
        </form>
      </Modal>

      <Modal
        open={archiveOpen}
        title="Archive baseline?"
        onClose={() => setArchiveOpen(false)}
        footer={
          <>
            <button
              type="button"
              className="btn btn-secondary"
              autoFocus
              onClick={() => setArchiveOpen(false)}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-danger"
              onClick={() => void handleArchive()}
            >
              Archive baseline
            </button>
          </>
        }
      >
        <p
          style={{ fontSize: 'var(--text-sm)', color: 'var(--ink-secondary)' }}
        >
          Archiving hides <strong>{baseline.name}</strong> from default lists
          while keeping all immutable revisions and historical comparison runs
          intact.
        </p>
      </Modal>
    </>
  );
}
