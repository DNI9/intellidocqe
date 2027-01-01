import { ArrowUpRight, Download, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router';
import { api } from '../api/client';
import type { ComparisonDetail, FindingSeverity } from '../api/types';
import { EmptyState } from '../components/EmptyState';
import { ErrorBanner } from '../components/ErrorBanner';
import { StatusPill } from '../components/StatusPill';
import {
  formatBytes,
  formatDateTime,
  humanizeArtifactKind,
  humanizeCategory,
  humanizeSetting,
  parseReportDiffs,
  type ParsedDiffExcerpt,
} from '../lib/format';

function severityLabel(severity: FindingSeverity): string {
  if (severity === 'error') return 'High';
  if (severity === 'warning') return 'Warning';
  return 'Note';
}

export function ComparisonDetailPage() {
  const { runId = '' } = useParams();
  const [detail, setDetail] = useState<ComparisonDetail | null>(null);
  const [diffs, setDiffs] = useState<ParsedDiffExcerpt[]>([]);
  const [severity, setSeverity] = useState<FindingSeverity | ''>('');
  const [pageNo, setPageNo] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    async (offset = 0) => {
      if (!runId) return;
      setLoading(true);
      setError(null);
      try {
        const res = await api.getComparisonDetail(runId, {
          ...(severity ? { severity } : {}),
          ...(pageNo ? { pageNo: Number(pageNo) } : {}),
          limit: 50,
          offset,
        });
        setDetail((prev) =>
          offset > 0 && prev
            ? { ...res, findings: [...prev.findings, ...res.findings] }
            : res,
        );
      } catch (err) {
        setError(
          err instanceof Error
            ? err.message
            : 'Could not load PDF comparison details',
        );
      } finally {
        setLoading(false);
      }
    },
    [runId, severity, pageNo],
  );

  useEffect(() => {
    void load();
  }, [load]);

  const active =
    detail?.comparisonStatus === 'queued' ||
    detail?.comparisonStatus === 'waiting' ||
    detail?.comparisonStatus === 'running';

  useEffect(() => {
    if (!active) return;
    const id = setInterval(() => void load(), 3000);
    return () => clearInterval(id);
  }, [active, load]);

  const reportUrl = detail?.evidence.find(
    (e) => e.kind === 'report',
  )?.downloadUrl;
  const hasMismatch = detail?.comparisonVerdict === 'mismatch';

  useEffect(() => {
    if (!reportUrl || !hasMismatch) {
      setDiffs([]);
      return;
    }
    let cancelled = false;
    void api
      .fetchText(reportUrl)
      .then((text) => {
        if (!cancelled) setDiffs(parseReportDiffs(text));
      })
      .catch(() => {
        if (!cancelled) setDiffs([]);
      });
    return () => {
      cancelled = true;
    };
  }, [reportUrl, hasMismatch]);

  if (error && !detail) {
    return <ErrorBanner message={error} onRetry={() => void load()} />;
  }

  if (!detail) {
    return (
      <div className="sheet">
        <div className="empty-state">
          <p className="empty-desc">Loading PDF comparison…</p>
        </div>
      </div>
    );
  }

  const settingsEntries = Object.entries(detail.settings).map(([k, v]) =>
    humanizeSetting(k, v),
  );
  const diffExcerpts = diffs.filter(
    (d) => d.expectedExcerpt !== undefined || d.actualExcerpt !== undefined,
  );

  return (
    <>
      <nav className="breadcrumbs" aria-label="Breadcrumb">
        <Link to="/runs">Test Runs</Link>
        {detail.scenarioAttemptId ? (
          <>
            <span aria-hidden="true">/</span>
            <Link to={`/attempts/${detail.scenarioAttemptId}`}>
              Test Run Details
            </Link>
          </>
        ) : null}
        <span aria-hidden="true">/</span>
        <span className="breadcrumb-current">{detail.sourceReference}</span>
      </nav>

      <div className="page-header">
        <div>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              flexWrap: 'wrap',
            }}
          >
            <h1>PDF Comparison</h1>
            <StatusPill status={detail.comparisonStatus} />
            {detail.comparisonVerdict ? (
              <StatusPill status={detail.comparisonVerdict} />
            ) : null}
          </div>
          <p className="page-subtitle">
            Document <strong>{detail.sourceReference}</strong>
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
          {reportUrl ? (
            <a
              href={reportUrl}
              download={`comparison-report-${detail.sourceReference}.json`}
              className="btn btn-secondary"
            >
              <Download size={14} strokeWidth={1.75} />
              Download report
            </a>
          ) : null}
        </div>
      </div>

      <section className="sheet">
        <div className="sheet-body meta-grid">
          <div className="meta-item">
            <span className="meta-label">Check status</span>
            <span className="meta-value">
              <StatusPill status={detail.comparisonStatus} />
            </span>
          </div>
          <div className="meta-item">
            <span className="meta-label">Match result</span>
            <span className="meta-value">
              {detail.comparisonVerdict ? (
                <StatusPill status={detail.comparisonVerdict} />
              ) : (
                '—'
              )}
            </span>
          </div>
          <div className="meta-item">
            <span className="meta-label">Document</span>
            <span className="meta-value">{detail.sourceReference}</span>
          </div>
          <div className="meta-item">
            <span className="meta-label">Options</span>
            <span
              className="meta-value"
              style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}
            >
              {settingsEntries.length === 0
                ? 'Default'
                : settingsEntries.map((s) => (
                    <span key={s.label} className="tag-chip">
                      {s.label}: {s.value}
                    </span>
                  ))}
            </span>
          </div>
          <div className="meta-item">
            <span className="meta-label">Started</span>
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

      {detail.failureCode ? (
        <section className="sheet">
          <div className="sheet-body">
            <p className="field-label" style={{ marginBlockEnd: 4 }}>
              Why this check did not finish
            </p>
            <p style={{ fontSize: 'var(--text-sm)', color: 'var(--fail-fg)' }}>
              {detail.failureCode.replaceAll('_', ' ')}
            </p>
          </div>
        </section>
      ) : null}

      {diffExcerpts.length > 0 ? (
        <section className="sheet">
          <div className="sheet-header">
            <div>
              <h2 className="sheet-title">Expected vs. Actual</h2>
              <p className="sheet-desc">
                Side-by-side text excerpts where the generated PDF differs from
                the approved PDF.
              </p>
            </div>
          </div>
          <div className="sheet-body diff-list">
            {diffExcerpts.map((d) => (
              <div key={d.sequenceNo} className="diff-card">
                <div className="diff-card-header">
                  <span style={{ fontWeight: 600 }}>
                    {d.pageNo !== null ? `Page ${d.pageNo}` : 'Document'} ·{' '}
                    {humanizeCategory(d.category)}
                  </span>
                  <StatusPill
                    status={d.severity}
                    label={severityLabel(d.severity)}
                  />
                </div>
                <div className="diff-grid">
                  <div className="diff-box diff-expected">
                    <span className="diff-box-label">
                      Approved PDF (Expected)
                    </span>
                    <pre className="diff-excerpt">
                      {d.expectedExcerpt ?? '—'}
                    </pre>
                  </div>
                  <div className="diff-box diff-actual">
                    <span className="diff-box-label">
                      Generated PDF (Actual)
                    </span>
                    <pre className="diff-excerpt">{d.actualExcerpt ?? '—'}</pre>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </section>
      ) : null}

      <section className="sheet">
        <div className="sheet-header">
          <div>
            <h2 className="sheet-title">
              Differences ({detail.findingsTotal})
            </h2>
            <p className="sheet-desc">
              Every difference detected between the generated and approved PDF.
            </p>
          </div>
          {detail.findingsTotal > 0 ? (
            <div className="filter-bar">
              <select
                className="select"
                style={{ inlineSize: 135, minBlockSize: 28 }}
                value={severity}
                onChange={(e) =>
                  setSeverity(e.target.value as FindingSeverity | '')
                }
                aria-label="Filter by severity"
              >
                <option value="">All levels</option>
                <option value="error">High</option>
                <option value="warning">Warning</option>
                <option value="info">Note</option>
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
          ) : null}
        </div>
        {detail.findings.length === 0 ? (
          <EmptyState
            title="No differences found"
            description={
              detail.comparisonVerdict === 'match'
                ? 'The generated PDF matched the approved PDF.'
                : active
                  ? 'PDF check is still in progress. Updating automatically…'
                  : 'No differences match the current filter.'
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
                    <th scope="col">Type</th>
                    <th scope="col">Description</th>
                  </tr>
                </thead>
                <tbody>
                  {detail.findings.map((f) => (
                    <tr key={f.id}>
                      <td className="col-num num">{f.pageNo ?? '—'}</td>
                      <td>
                        <StatusPill
                          status={f.severity}
                          label={severityLabel(f.severity)}
                        />
                      </td>
                      <td>{humanizeCategory(f.category)}</td>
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
                  differences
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

      <section className="sheet">
        <div className="sheet-header">
          <h2 className="sheet-title">Files</h2>
        </div>
        {detail.evidence.length === 0 ? (
          <EmptyState
            title="No files attached"
            description="Generated PDFs and comparison reports appear here once ready."
          />
        ) : (
          <div className="table-scroll">
            <table className="data-table">
              <thead>
                <tr>
                  <th scope="col">Type</th>
                  <th scope="col" className="col-num">
                    Size
                  </th>
                  <th scope="col">Added</th>
                  <th scope="col" style={{ inlineSize: 120 }} />
                </tr>
              </thead>
              <tbody>
                {detail.evidence.map((ev) => (
                  <tr key={ev.id}>
                    <td style={{ fontWeight: 500 }}>
                      {humanizeArtifactKind(ev.kind)}
                    </td>
                    <td className="col-num">{formatBytes(ev.sizeBytes)}</td>
                    <td
                      className="num"
                      style={{ color: 'var(--ink-secondary)' }}
                    >
                      {formatDateTime(ev.createdAt)}
                    </td>
                    <td style={{ textAlign: 'end' }}>
                      <a
                        href={ev.downloadUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="btn btn-secondary btn-sm"
                      >
                        Open
                        <ArrowUpRight size={13} />
                      </a>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}
