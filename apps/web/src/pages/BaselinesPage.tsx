import { Plus, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { api } from '../api/client';
import type { BaselineSummary } from '../api/types';
import { CopyableId } from '../components/CopyableId';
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
          err instanceof Error ? err.message : 'Failed to load baselines',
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
      toast('Baseline created');
      setCreateOpen(false);
      setName('');
      setNewDocType('');
      navigate(`/baselines/${created.id}`);
    } catch (err) {
      toast(
        err instanceof Error ? err.message : 'Could not create baseline',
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
          <h1>Baselines</h1>
          <p className="page-subtitle">
            Logical golden PDF documents and their immutable approved revisions.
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
            New baseline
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
              className="input mono"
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
            title="No baselines found"
            description="Create a baseline and upload an approved golden PDF revision to start running comparisons."
            action={
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => setCreateOpen(true)}
              >
                <Plus size={13} />
                Create baseline
              </button>
            }
          />
        ) : (
          <>
            <div
              className="table-scroll"
              role="region"
              aria-label="Baselines table"
              tabIndex={0}
            >
              <table className="data-table">
                <thead>
                  <tr>
                    <th scope="col">Baseline</th>
                    <th scope="col">Document type</th>
                    <th scope="col" className="col-num">
                      Revisions
                    </th>
                    <th scope="col">Latest version</th>
                    <th scope="col">Status</th>
                    <th scope="col">ID</th>
                    <th scope="col">Created</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((b) => (
                    <tr key={b.id}>
                      <td>
                        <Link to={`/baselines/${b.id}`} className="row-link">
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
                            No PDF yet
                          </span>
                        )}
                      </td>
                      <td>
                        <StatusPill
                          status={b.archivedAt ? 'archived' : 'ready'}
                          label={b.archivedAt ? 'archived' : 'active'}
                        />
                      </td>
                      <td>
                        <CopyableId value={b.id} />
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
                <span>Showing {items.length} baselines</span>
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
        title="New baseline"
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
              {creating ? 'Creating…' : 'Create baseline'}
            </button>
          </>
        }
      >
        <form id="new-bl-form" className="form-stack" onSubmit={handleCreate}>
          <div className="field">
            <label className="field-label" htmlFor="nb-name">
              Baseline name
            </label>
            <input
              id="nb-name"
              className="input"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Policy issuance golden PDF"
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
              <option value="">Unscoped (legacy / global)</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({p.project_key})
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
              className="input mono"
              value={newDocType}
              onChange={(e) => setNewDocType(e.target.value)}
              placeholder="policy_pdf"
            />
          </div>
        </form>
      </Modal>
    </>
  );
}
