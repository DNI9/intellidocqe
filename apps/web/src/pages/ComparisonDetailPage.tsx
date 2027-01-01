import { Download, RefreshCw, Upload } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router';
import { api } from '../api/client';
import type {
  ArtifactKind,
  ComparisonDetail,
  FindingSeverity,
} from '../api/types';
import { CopyableId } from '../components/CopyableId';
import { EmptyState } from '../components/EmptyState';
import { ErrorBanner } from '../components/ErrorBanner';
import { FileDropzone } from '../components/FileDropzone';
import { StatusPill } from '../components/StatusPill';
import { useApp } from '../context/AppContext';
import { formatBytes, formatDateTime } from '../lib/format';

export function ComparisonDetailPage() {
  const { runId = '' } = useParams();
  const { toast } = useApp();

  const [detail, setDetail] = useState<ComparisonDetail | null>(null);
  const [severity, setSeverity] = useState<FindingSeverity | ''>('');
  const [pageNo, setPageNo] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [reportJson, setReportJson] = useState<string | null>(null);
  const [evKind, setEvKind] = useState<ArtifactKind>('other');
  const [evFile, setEvFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);

  const load = useCallback(
    async (offset = 0) => {
      if (!runId) return;
      setLoading(true);
      setError(null);
      try {
        const data = await api.getComparisonDetail(runId, {
          ...(severity ? { severity } : {}),
          ...(pageNo.trim() ? { pageNo: Number(pageNo.trim()) } : {}),
          limit: 100,
          offset,
        });
        setDetail((prev) =>
          offset > 0 && prev
            ? { ...data, findings: [...prev.findings, ...data.findings] }
            : data,
        );
      } catch (err) {
        setError(
          err instanceof Error ? err.message : 'Failed to load comparison run',
        );
      } finally {
        setLoading(false);
      }
    },
    [runId, severity, pageNo],
  );

  useEffect(() => {
    void load(0);
  }, [load]);

  const active =
    detail?.comparisonStatus === 'queued' ||
    detail?.comparisonStatus === 'waiting' ||
    detail?.comparisonStatus === 'running';

  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => void load(0), 2500);
    return () => clearInterval(t);
  }, [active, load]);

  async function handleViewReport(url: string) {
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      setReportJson(JSON.stringify(json, null, 2));
    } catch (err) {
      toast(
        err instanceof Error ? err.message : 'Could not load report',
        'error',
      );
    }
  }

  async function handleUploadEvidence(e: React.FormEvent) {
    e.preventDefault();
    if (!evFile) return;
    setUploading(true);
    try {
      await api.uploadEvidence('comparison-run', runId, evKind, evFile);
      toast('Evidence uploaded');
      setEvFile(null);
      await load();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Upload failed', 'error');
    } finally {
      setUploading(false);
    }
  }

  if (loading && !detail) {
    return (
      <div className="sheet">
        <div className="empty-state">
          <p className="empty-desc">Loading comparison…</p>
        </div>
      </div>
    );
  }

  if (error || !detail) {
    return (
      <ErrorBanner
        message={error ?? 'Comparison run not found'}
        onRetry={() => void load()}
      />
    );
  }

  const reportEv = detail.evidence.find((e) => e.kind === 'report');

  return (
    <>
      <nav className="breadcrumbs" aria-label="Breadcrumb">
        <Link to="/runs">Runs</Link>
        {detail.scenarioAttemptId ? (
          <>
            <span aria-hidden="true">/</span>
            <Link to={`/attempts/${detail.scenarioAttemptId}`}>Attempt</Link>
          </>
        ) : null}
        <span aria-hidden="true">/</span>
        <span className="breadcrumb-current mono">{detail.id.slice(0, 8)}</span>
      </nav>

      <div className="page-header">
        <div>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 10,
              flexWrap: 'wrap',
            }}
          >
            <h1>Comparison {detail.id.slice(0, 8)}</h1>
            <StatusPill status={detail.comparisonStatus} />
            {detail.comparisonVerdict ? (
              <StatusPill status={detail.comparisonVerdict} />
            ) : null}
          </div>
          <p className="page-subtitle">
            Source <span className="tag-chip">{detail.sourceReference}</span> ·
            Pinned baseline <CopyableId value={detail.baselineVersionId} />
          </p>
        </div>
        <div className="page-actions">
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => void load()}
            disabled={loading}
          >
            <RefreshCw size={14} strokeWidth={1.75} />
            Refresh
          </button>
          {reportEv ? (
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => void handleViewReport(reportEv.downloadUrl)}
            >
              Inspect report JSON
            </button>
          ) : null}
        </div>
      </div>

      <section className="sheet">
        <div className="sheet-body meta-grid">
          <div className="meta-item">
            <span className="meta-label">Execution status</span>
            <span className="meta-value">
              <StatusPill status={detail.comparisonStatus} />
            </span>
          </div>
          <div className="meta-item">
            <span className="meta-label">Verdict</span>
            <span className="meta-value">
              {detail.comparisonVerdict ? (
                <StatusPill status={detail.comparisonVerdict} />
              ) : (
                '—'
              )}
            </span>
          </div>
          <div className="meta-item">
            <span className="meta-label">Failure code</span>
            <span className="meta-value mono">{detail.failureCode ?? '—'}</span>
          </div>
          <div className="meta-item">
            <span className="meta-label">Settings</span>
            <span
              className="meta-value"
              style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}
            >
              {Object.entries(detail.settings).length === 0
                ? '—'
                : Object.entries(detail.settings).map(([k, v]) => (
                    <span key={k} className="tag-chip">
                      {k}: {String(v)}
                    </span>
                  ))}
            </span>
          </div>
          <div className="meta-item">
            <span className="meta-label">Created</span>
            <span className="meta-value num">
              {formatDateTime(detail.createdAt)}
            </span>
          </div>
          <div className="meta-item">
            <span className="meta-label">Finished</span>
            <span className="meta-value num">
              {formatDateTime(detail.finishedAt)}
            </span>
          </div>
        </div>
      </section>

      {detail.summary ? (
        <section className="sheet">
          <div className="sheet-header">
            <h2 className="sheet-title">Comparison summary</h2>
          </div>
          <div className="sheet-body">
            <pre className="json-viewer">
              {JSON.stringify(detail.summary, null, 2)}
            </pre>
          </div>
        </section>
      ) : null}

      <section className="sheet">
        <div className="sheet-header">
          <div>
            <h2 className="sheet-title">Findings ({detail.findingsTotal})</h2>
            <p className="sheet-desc">
              Immutable comparison differences extracted by the worker.
            </p>
          </div>
          <div className="filter-bar">
            <select
              className="select"
              style={{ inlineSize: 130, minBlockSize: 28 }}
              value={severity}
              onChange={(e) =>
                setSeverity(e.target.value as FindingSeverity | '')
              }
              aria-label="Filter by severity"
            >
              <option value="">All severities</option>
              <option value="error">error</option>
              <option value="warning">warning</option>
              <option value="info">info</option>
            </select>
            <input
              className="input num"
              style={{ inlineSize: 96, minBlockSize: 28 }}
              type="number"
              min={1}
              value={pageNo}
              onChange={(e) => setPageNo(e.target.value)}
              placeholder="Page #"
              aria-label="Filter by page number"
            />
          </div>
        </div>
        {detail.findings.length === 0 ? (
          <EmptyState
            title="No findings"
            description={
              detail.comparisonVerdict === 'match'
                ? 'Generated PDF matched the pinned golden baseline.'
                : active
                  ? 'Comparison is still in progress. Refreshing automatically…'
                  : 'No findings match the current filter.'
            }
          />
        ) : (
          <>
            <div className="table-scroll">
              <table className="data-table">
                <thead>
                  <tr>
                    <th scope="col" className="col-num">
                      Page
                    </th>
                    <th scope="col">Severity</th>
                    <th scope="col">Category</th>
                    <th scope="col">Summary</th>
                  </tr>
                </thead>
                <tbody>
                  {detail.findings.map((f) => (
                    <tr key={f.id}>
                      <td className="col-num num">{f.pageNo ?? '—'}</td>
                      <td>
                        <StatusPill status={f.severity} />
                      </td>
                      <td className="mono">{f.category}</td>
                      <td>{f.summary}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {detail.findings.length < detail.findingsTotal ? (
              <div className="table-footer">
                <span>
                  Showing {detail.findings.length} of {detail.findingsTotal}{' '}
                  findings
                </span>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={loading}
                  onClick={() => void load(detail.findings.length)}
                >
                  Load more
                </button>
              </div>
            ) : null}
          </>
        )}
      </section>

      {reportJson ? (
        <section className="sheet">
          <div className="sheet-header">
            <h2 className="sheet-title">Report artifact JSON</h2>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => setReportJson(null)}
            >
              Close
            </button>
          </div>
          <div className="sheet-body">
            <pre className="json-viewer">{reportJson}</pre>
          </div>
        </section>
      ) : null}

      <div className="split-grid" style={{ alignItems: 'start' }}>
        <section className="sheet">
          <div className="sheet-header">
            <h2 className="sheet-title">Evidence & artifacts</h2>
          </div>
          {detail.evidence.length === 0 ? (
            <EmptyState
              title="No artifacts attached"
              description="Worker outputs and uploaded evidence appear here."
            />
          ) : (
            <div className="table-scroll">
              <table className="data-table" style={{ minInlineSize: 380 }}>
                <thead>
                  <tr>
                    <th scope="col">Kind</th>
                    <th scope="col">SHA-256</th>
                    <th scope="col" className="col-num">
                      Size
                    </th>
                    <th scope="col" className="col-num">
                      File
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {detail.evidence.map((ev) => (
                    <tr key={ev.id}>
                      <td>
                        <span className="tag-chip">{ev.kind}</span>
                      </td>
                      <td>
                        <CopyableId value={ev.sha256} length={10} />
                      </td>
                      <td className="col-num">{formatBytes(ev.sizeBytes)}</td>
                      <td className="col-num">
                        <a
                          href={ev.downloadUrl}
                          className="btn btn-ghost btn-sm"
                          target="_blank"
                          rel="noreferrer"
                        >
                          <Download size={13} />
                          Open
                        </a>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="sheet">
          <div className="sheet-header">
            <h2 className="sheet-title">Attach evidence</h2>
          </div>
          <form
            className="sheet-body form-stack"
            onSubmit={handleUploadEvidence}
          >
            <div className="field">
              <label className="field-label" htmlFor="cmp-ev-kind">
                Kind
              </label>
              <select
                id="cmp-ev-kind"
                className="select"
                value={evKind}
                onChange={(e) => setEvKind(e.target.value as ArtifactKind)}
              >
                <option value="other">other</option>
                <option value="log">log</option>
                <option value="screenshot">screenshot</option>
                <option value="pdf">pdf</option>
                <option value="report">report</option>
                <option value="payload">payload</option>
              </select>
            </div>
            <FileDropzone
              label="Choose file to attach"
              file={evFile}
              onSelect={setEvFile}
            />
            <button
              type="submit"
              className="btn btn-primary"
              disabled={uploading || !evFile}
            >
              <Upload size={14} />
              {uploading ? 'Uploading…' : 'Upload evidence'}
            </button>
          </form>
        </section>
      </div>
    </>
  );
}
