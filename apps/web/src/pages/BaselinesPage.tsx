import { Plus, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { api } from '../api/client';
import type { BaselineSummary } from '../api/types';
import { EmptyState } from '../components/EmptyState';
import { ErrorBanner } from '../components/ErrorBanner';
import { Modal } from '../components/Modal';
import { StatusPill } from '../components/StatusPill';
import { useApp } from '../context/AppContext';
import { formatBytes, formatDateTime } from '../lib/format';

export function BaselinesPage() {
  const { projects, selectedProjectId, toast } = useApp();
  const navigate = useNavigate();

  const [scopeProjectOnly, setScopeProjectOnly] = useState(false);
  const [documentType, setDocumentType] = useState('');
  const [includeArchived, setIncludeArchived] = useState(false);
  const [items, setItems] = useState<BaselineSummary[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState('');
  const [newProjectId, setNewProjectId] = useState('');
  const [newDocType, setNewDocType] = useState('');
  const [creating, setCreating] = useState(false);

  const loadBaselines = useCallback(
    async (cursor?: string) => {
      setLoading(true);
      setError(null);
      try {
        const page = await api.listBaselines({
          ...(scopeProjectOnly && selectedProjectId
            ? { projectId: selectedProjectId }
            : {}),
          ...(documentType.trim() ? { documentType: documentType.trim() } : {}),
          includeArchived,
          limit: 25,
          ...(cursor ? { cursor } : {}),
        });
        setItems((prev) => (cursor ? [...prev, ...page.items] : page.items));
        setNextCursor(page.nextCursor);
      } catch (err) {
        setError(
          err instanceof Error ? err.message : 'Could not load approved PDFs',
        );
      } finally {
        setLoading(false);
      }
    },
    [scopeProjectOnly, selectedProjectId, documentType, includeArchived],
  );

  useEffect(() => {
    void loadBaselines();
  }, [loadBaselines]);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setCreating(true);
    try {
      const created = await api.createBaseline({
        name: name.trim(),
        ...(newProjectId ? { projectId: newProjectId } : {}),
        ...(newDocType.trim() ? { documentType: newDocType.trim() } : {}),
      });
      toast('Approved PDF created');
      setCreateOpen(false);
      setName('');
      setNewDocType('');
      navigate(`/baselines/${created.id}`);
    } catch (err) {
      toast(
        err instanceof Error ? err.message : 'Could not create approved PDF',
        'error',
      );
    } finally {
      setCreating(false);
    }
  }

  return (
    <>
      <div className="page-header">
        <div>
          <h1>Approved PDFs</h1>
          <p className="page-subtitle">
            Golden reference PDFs used to check newly generated documents.
          </p>
        </div>
        <div className="page-actions">
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => void loadBaselines()}
            disabled={loading}
          >
            <RefreshCw size={14} strokeWidth={1.75} />
            Refresh
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => {
              setNewProjectId(selectedProjectId);
              setCreateOpen(true);
            }}
          >
            <Plus size={14} strokeWidth={1.75} />
            New approved PDF
          </button>
        </div>
      </div>

      <search>
        <div className="filter-bar">
          <div className="field" style={{ inlineSize: 220 }}>
            <label className="field-label" htmlFor="bl-doctype">
              Document type
            </label>
            <input
              id="bl-doctype"
              className="input"
              value={documentType}
              onChange={(e) => setDocumentType(e.target.value)}
              placeholder="invoice, policy…"
            />
          </div>
          {selectedProjectId ? (
            <label className="field-inline" style={{ paddingBlockEnd: 7 }}>
              <input
                type="checkbox"
                className="checkbox"
                checked={scopeProjectOnly}
                onChange={(e) => setScopeProjectOnly(e.target.checked)}
              />
              Current project only
            </label>
          ) : null}
          <label className="field-inline" style={{ paddingBlockEnd: 7 }}>
            <input
              type="checkbox"
              className="checkbox"
              checked={includeArchived}
              onChange={(e) => setIncludeArchived(e.target.checked)}
            />
            Include archived
          </label>
        </div>
      </search>

      {error ? (
        <ErrorBanner message={error} onRetry={() => void loadBaselines()} />
      ) : null}

      <section className="sheet">
        {items.length === 0 ? (
          <EmptyState
            title="No approved PDFs yet"
            description="Add a reference PDF and upload its first approved version to start comparing generated documents."
            action={
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => {
                  setNewProjectId(selectedProjectId);
                  setCreateOpen(true);
                }}
              >
                <Plus size={13} />
                New approved PDF
              </button>
            }
          />
        ) : (
          <>
            <div
              className="table-scroll"
              role="region"
              aria-label="Approved PDFs table"
              tabIndex={0}
            >
              <table className="data-table">
                <thead>
                  <tr>
                    <th scope="col">Name</th>
                    <th scope="col">Document type</th>
                    <th scope="col" className="col-num">
                      Versions
                    </th>
                    <th scope="col">Latest version</th>
                    <th scope="col">Status</th>
                    <th scope="col">Created</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((b) => (
                    <tr
                      key={b.id}
                      className="cell-click"
                      onClick={() => navigate(`/baselines/${b.id}`)}
                    >
                      <td>
                        <Link
                          to={`/baselines/${b.id}`}
                          className="row-link"
                          onClick={(e) => e.stopPropagation()}
                        >
                          {b.name}
                        </Link>
                      </td>
                      <td>
                        {b.documentType ? (
                          <span className="tag-chip">{b.documentType}</span>
                        ) : (
                          <span style={{ color: 'var(--ink-muted)' }}>—</span>
                        )}
                      </td>
                      <td className="col-num">{b.versionCount}</td>
                      <td>
                        {b.latestVersion ? (
                          <span className="num">
                            <span className="tag-chip">
                              v{b.latestVersion.version}
                            </span>{' '}
                            <span
                              style={{
                                fontSize: 'var(--text-xs)',
                                color: 'var(--ink-muted)',
                              }}
                            >
                              {formatBytes(b.latestVersion.artifact.sizeBytes)}
                            </span>
                          </span>
                        ) : (
                          <span style={{ color: 'var(--ink-muted)' }}>
                            No PDF uploaded
                          </span>
                        )}
                      </td>
                      <td>
                        <StatusPill
                          status={b.archivedAt ? 'archived' : 'ready'}
                          label={b.archivedAt ? 'Archived' : 'Active'}
                        />
                      </td>
                      <td
                        className="num"
                        style={{ color: 'var(--ink-secondary)' }}
                      >
                        {formatDateTime(b.createdAt)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {nextCursor ? (
              <div className="table-footer">
                <span>Showing {items.length} approved PDFs</span>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={loading}
                  onClick={() => void loadBaselines(nextCursor)}
                >
                  Load more
                </button>
              </div>
            ) : null}
          </>
        )}
      </section>

      <Modal
        open={createOpen}
        title="New approved PDF"
        onClose={() => setCreateOpen(false)}
        footer={
          <>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setCreateOpen(false)}
            >
              Cancel
            </button>
            <button
              type="submit"
              form="new-bl-form"
              className="btn btn-primary"
              disabled={creating}
            >
              {creating ? 'Creating…' : 'Create'}
            </button>
          </>
        }
      >
        <form id="new-bl-form" className="form-stack" onSubmit={handleCreate}>
          <div className="field">
            <label className="field-label" htmlFor="nb-name">
              Name
            </label>
            <input
              id="nb-name"
              className="input"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Monthly invoice template"
              required
              autoFocus
            />
          </div>
          <div className="field">
            <label className="field-label" htmlFor="nb-project">
              Project (optional)
            </label>
            <select
              id="nb-project"
              className="select"
              value={newProjectId}
              onChange={(e) => setNewProjectId(e.target.value)}
            >
              <option value="">Shared across projects</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label className="field-label" htmlFor="nb-doctype">
              Document type (optional)
            </label>
            <input
              id="nb-doctype"
              className="input"
              value={newDocType}
              onChange={(e) => setNewDocType(e.target.value)}
              placeholder="invoice"
            />
          </div>
        </form>
      </Modal>
    </>
  );
}
