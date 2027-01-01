import { Archive, Plus, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { api } from '../api/client';
import type { MvpRecord, ProjectTreeNode } from '../api/types';
import { EmptyState } from '../components/EmptyState';
import { ErrorBanner } from '../components/ErrorBanner';
import { Modal } from '../components/Modal';
import { StatusPill } from '../components/StatusPill';
import { Tabs } from '../components/Tabs';
import { useApp } from '../context/AppContext';
import { slugifyKey } from '../lib/format';

type CatalogTab = 'sections' | 'tags' | 'projects';

function flattenTree(
  nodes: ProjectTreeNode[],
  depth = 0,
): Array<{ node: ProjectTreeNode; indent: number }> {
  const out: Array<{ node: ProjectTreeNode; indent: number }> = [];
  for (const n of nodes) {
    out.push({ node: n, indent: depth });
    if (n.children.length > 0) out.push(...flattenTree(n.children, depth + 1));
  }
  return out;
}

export function CatalogPage() {
  const { projects, selectedProjectId, refreshProjects, toast } = useApp();
  const [tab, setTab] = useState<CatalogTab>('sections');
  const [error, setError] = useState<string | null>(null);
  const [includeArchived, setIncludeArchived] = useState(false);

  const [nodeTypes, setNodeTypes] = useState<MvpRecord[]>([]);
  const [tree, setTree] = useState<ProjectTreeNode[]>([]);
  const [testCases, setTestCases] = useState<MvpRecord[]>([]);
  const [bindings, setBindings] = useState<MvpRecord[]>([]);

  const [modal, setModal] = useState<
    null | 'project' | 'nodeType' | 'node' | 'testCase' | 'binding'
  >(null);
  const [submitting, setSubmitting] = useState(false);

  // Forms (keys auto-derived from name when blank)
  const [projectName, setProjectName] = useState('');
  const [projectKey, setProjectKey] = useState('');

  const [typeLabel, setTypeLabel] = useState('');
  const [typeKey, setTypeKey] = useState('');
  const [typeDepth, setTypeDepth] = useState('1');

  const [nodeParentId, setNodeParentId] = useState('');
  const [nodeTypeId, setNodeTypeId] = useState('');
  const [nodeName, setNodeName] = useState('');
  const [nodeKey, setNodeKey] = useState('');

  const [caseNodeId, setCaseNodeId] = useState('');
  const [caseName, setCaseName] = useState('');
  const [caseKey, setCaseKey] = useState('');

  const [bindCaseId, setBindCaseId] = useState('');
  const [bindFw, setBindFw] = useState('cucumber-jvm');
  const [bindRepo, setBindRepo] = useState('qe-suite');
  const [bindScenarioKey, setBindScenarioKey] = useState('');
  const [bindTag, setBindTag] = useState('');

  const loadAll = useCallback(async () => {
    setError(null);
    if (!selectedProjectId) return;
    try {
      const [nt, tr, tc] = await Promise.all([
        api.listResource('project_node_types', selectedProjectId),
        api.getProjectTree(selectedProjectId, includeArchived),
        api.listResource('test_cases', selectedProjectId),
      ]);
      setNodeTypes(nt);
      setTree(tr.nodes);
      setTestCases(tc);

      const caseIds = new Set(tc.map((c) => String(c['id'])));
      const allBindings: MvpRecord[] = [];
      let bCursor: string | undefined;
      for (let page = 0; page < 10; page += 1) {
        const res = await api.listMvpHistory('automation_bindings', {
          limit: 100,
          cursor: bCursor,
        });
        for (const row of res.items) {
          if (caseIds.has(String(row['test_case_id']))) allBindings.push(row);
        }
        if (!res.nextCursor) break;
        bCursor = res.nextCursor;
      }
      setBindings(allBindings);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Could not load test cases',
      );
    }
  }, [selectedProjectId, includeArchived]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const flatNodes = flattenTree(tree);
  const activeCases = testCases.filter(
    (c) => includeArchived || !c['archived_at'],
  );
  const linkableCases = testCases.filter((c) => !c['archived_at']);
  const nodeNameById = new Map(flatNodes.map((n) => [n.node.id, n.node.name]));
  const caseNameById = new Map(
    testCases.map((c) => [String(c['id']), String(c['name'])]),
  );

  async function submitForm(e: React.FormEvent, action: () => Promise<void>) {
    e.preventDefault();
    setSubmitting(true);
    try {
      await action();
      setModal(null);
      await loadAll();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not save', 'error');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleArchive(
    resource: 'projects' | 'project_nodes' | 'test_cases',
    id: string,
    label: string,
  ) {
    try {
      await api.archiveMvpResource(resource, id);
      toast(`${label} archived`);
      if (resource === 'projects') {
        await refreshProjects();
      } else {
        await loadAll();
      }
    } catch (err) {
      toast(
        err instanceof Error ? err.message : `Could not archive ${label}`,
        'error',
      );
    }
  }

  return (
    <>
      <div className="page-header">
        <div>
          <h1>Test Cases</h1>
          <p className="page-subtitle">
            Organize projects, sections, test cases, and their linked test tags.
          </p>
        </div>
        <div className="page-actions">
          <label className="field-inline" style={{ marginInlineEnd: 6 }}>
            <input
              type="checkbox"
              className="checkbox"
              checked={includeArchived}
              onChange={(e) => setIncludeArchived(e.target.checked)}
            />
            Show archived
          </label>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => void loadAll()}
          >
            <RefreshCw size={14} strokeWidth={1.75} />
            Refresh
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => {
              setProjectName('');
              setProjectKey('');
              setModal('project');
            }}
          >
            <Plus size={14} strokeWidth={1.75} />
            New project
          </button>
        </div>
      </div>

      {error ? (
        <ErrorBanner message={error} onRetry={() => void loadAll()} />
      ) : null}

      <Tabs
        label="Test cases sections"
        activeId={tab}
        onChange={setTab}
        items={[
          {
            id: 'sections',
            label: 'Sections & Cases',
            count: activeCases.length,
          },
          { id: 'tags', label: 'Linked tags', count: bindings.length },
          { id: 'projects', label: 'Projects', count: projects.length },
        ]}
      />

      {tab === 'sections' ? (
        !selectedProjectId ? (
          <div className="sheet">
            <EmptyState
              title="No project selected"
              description="Create a project to organize sections and test cases."
              action={
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => setModal('project')}
                >
                  <Plus size={13} />
                  New project
                </button>
              }
            />
          </div>
        ) : (
          <div className="form-stack" style={{ gap: 20 }}>
            <section className="sheet">
              <div className="sheet-header">
                <div>
                  <h2 className="sheet-title">Sections</h2>
                  <p className="sheet-desc">
                    Group related test cases by area or document type.
                  </p>
                </div>
                <div style={{ display: 'flex', gap: 8 }}>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => {
                      setTypeLabel('');
                      setTypeKey('');
                      setTypeDepth(String(Math.min(nodeTypes.length + 1, 12)));
                      setModal('nodeType');
                    }}
                  >
                    <Plus size={13} />
                    Add level
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={nodeTypes.length === 0}
                    onClick={() => {
                      setNodeTypeId(String(nodeTypes[0]?.['id'] ?? ''));
                      setNodeParentId('');
                      setNodeName('');
                      setNodeKey('');
                      setModal('node');
                    }}
                  >
                    <Plus size={13} />
                    Add section
                  </button>
                </div>
              </div>
              {nodeTypes.length === 0 ? (
                <EmptyState
                  title="Start by adding a section level"
                  description="For example, add a level named Module or Folder before creating sections."
                  action={
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => {
                        setTypeLabel('Module');
                        setTypeKey('');
                        setTypeDepth('1');
                        setModal('nodeType');
                      }}
                    >
                      <Plus size={13} />
                      Add level
                    </button>
                  }
                />
              ) : flatNodes.length === 0 ? (
                <EmptyState
                  title="No sections yet"
                  description="Add your first section (for example, Invoices) to group test cases."
                  action={
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => {
                        setNodeTypeId(String(nodeTypes[0]?.['id'] ?? ''));
                        setNodeParentId('');
                        setNodeName('');
                        setNodeKey('');
                        setModal('node');
                      }}
                    >
                      <Plus size={13} />
                      Add section
                    </button>
                  }
                />
              ) : (
                <div className="table-scroll">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th scope="col">Name</th>
                        <th scope="col">Level</th>
                        <th scope="col">Status</th>
                        <th scope="col" style={{ inlineSize: 96 }} />
                      </tr>
                    </thead>
                    <tbody>
                      {flatNodes.map(({ node, indent }) => (
                        <tr key={node.id}>
                          <td>
                            <span className="tree-row-label">
                              <span
                                className="tree-indent"
                                style={{ inlineSize: indent * 18 }}
                              />
                              <span style={{ fontWeight: 500 }}>
                                {node.name}
                              </span>
                            </span>
                          </td>
                          <td>
                            <span className="tag-chip">
                              {node.nodeType.label}
                            </span>
                          </td>
                          <td>
                            <StatusPill
                              status={node.archivedAt ? 'archived' : 'ready'}
                              label={node.archivedAt ? 'Archived' : 'Active'}
                            />
                          </td>
                          <td style={{ textAlign: 'end' }}>
                            {!node.archivedAt ? (
                              <button
                                type="button"
                                className="btn btn-ghost btn-sm"
                                aria-label={`Archive ${node.name}`}
                                onClick={() =>
                                  void handleArchive(
                                    'project_nodes',
                                    node.id,
                                    node.name,
                                  )
                                }
                              >
                                <Archive size={13} />
                              </button>
                            ) : null}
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
                <div>
                  <h2 className="sheet-title">Test cases</h2>
                  <p className="sheet-desc">
                    Individual checks tracked across automated test runs.
                  </p>
                </div>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={flatNodes.length === 0}
                  onClick={() => {
                    setCaseNodeId(flatNodes[0]?.node.id ?? '');
                    setCaseName('');
                    setCaseKey('');
                    setModal('testCase');
                  }}
                >
                  <Plus size={13} />
                  Add test case
                </button>
              </div>
              {activeCases.length === 0 ? (
                <EmptyState
                  title="No test cases yet"
                  description={
                    flatNodes.length === 0
                      ? 'Create a section above first, then add test cases.'
                      : 'Add a test case to start tracking runs and PDF checks.'
                  }
                />
              ) : (
                <div className="table-scroll">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th scope="col">Name</th>
                        <th scope="col">Section</th>
                        <th scope="col">Status</th>
                        <th scope="col" style={{ inlineSize: 96 }} />
                      </tr>
                    </thead>
                    <tbody>
                      {activeCases.map((tc) => {
                        const archived = Boolean(tc['archived_at']);
                        const id = String(tc['id']);
                        const name = String(tc['name']);
                        const sectionName =
                          nodeNameById.get(String(tc['node_id'])) ?? '—';
                        return (
                          <tr key={id}>
                            <td style={{ fontWeight: 500 }}>{name}</td>
                            <td>
                              <span className="tag-chip">{sectionName}</span>
                            </td>
                            <td>
                              <StatusPill
                                status={archived ? 'archived' : 'ready'}
                                label={archived ? 'Archived' : 'Active'}
                              />
                            </td>
                            <td style={{ textAlign: 'end' }}>
                              {!archived ? (
                                <button
                                  type="button"
                                  className="btn btn-ghost btn-sm"
                                  aria-label={`Archive ${name}`}
                                  onClick={() =>
                                    void handleArchive('test_cases', id, name)
                                  }
                                >
                                  <Archive size={13} />
                                </button>
                              ) : null}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </div>
        )
      ) : null}

      {tab === 'tags' ? (
        !selectedProjectId ? (
          <div className="sheet">
            <EmptyState
              title="No project selected"
              description="Choose a project in the top bar to view linked test tags."
            />
          </div>
        ) : (
          <section className="sheet">
            <div className="sheet-header">
              <div>
                <h2 className="sheet-title">Linked tags</h2>
                <p className="sheet-desc">
                  Connect each test case to the tag used in your automated test
                  suite.
                </p>
              </div>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={linkableCases.length === 0}
                onClick={() => {
                  setBindCaseId(String(linkableCases[0]?.['id'] ?? ''));
                  setBindScenarioKey('');
                  setBindTag('');
                  setModal('binding');
                }}
              >
                <Plus size={13} />
                Link tag
              </button>
            </div>
            {bindings.length === 0 ? (
              <EmptyState
                title="No linked tags yet"
                description={
                  linkableCases.length === 0
                    ? 'Add an active test case first, then link its automation tag here.'
                    : 'Link a test tag (for example, @invoice_pdf) to connect automated runs to a test case.'
                }
              />
            ) : (
              <div className="table-scroll">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th scope="col">Test case</th>
                      <th scope="col">Tag</th>
                      <th scope="col">Scenario</th>
                      <th scope="col">Framework</th>
                    </tr>
                  </thead>
                  <tbody>
                    {bindings.map((b) => (
                      <tr key={String(b['id'])}>
                        <td style={{ fontWeight: 500 }}>
                          {caseNameById.get(String(b['test_case_id'])) ?? '—'}
                        </td>
                        <td>
                          <span className="tag-chip">{String(b['tag'])}</span>
                        </td>
                        <td style={{ color: 'var(--ink-secondary)' }}>
                          {String(b['scenario_key'])}
                        </td>
                        <td>
                          <span className="tag-chip">
                            {String(b['framework'])}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        )
      ) : null}

      {tab === 'projects' ? (
        <section className="sheet">
          {projects.length === 0 ? (
            <EmptyState
              title="No projects yet"
              description="Create a project to start organizing test cases."
              action={
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => setModal('project')}
                >
                  <Plus size={13} />
                  New project
                </button>
              }
            />
          ) : (
            <div className="table-scroll">
              <table className="data-table">
                <thead>
                  <tr>
                    <th scope="col">Name</th>
                    <th scope="col">Key</th>
                    <th scope="col">Status</th>
                    <th scope="col" style={{ inlineSize: 96 }} />
                  </tr>
                </thead>
                <tbody>
                  {projects.map((p) => (
                    <tr key={p.id}>
                      <td style={{ fontWeight: 500 }}>{p.name}</td>
                      <td>
                        <span className="tag-chip">{p.project_key}</span>
                      </td>
                      <td>
                        <StatusPill
                          status={p.archived_at ? 'archived' : 'ready'}
                          label={p.archived_at ? 'Archived' : 'Active'}
                        />
                      </td>
                      <td style={{ textAlign: 'end' }}>
                        {!p.archived_at ? (
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            aria-label={`Archive ${p.name}`}
                            onClick={() =>
                              void handleArchive('projects', p.id, p.name)
                            }
                          >
                            <Archive size={13} />
                          </button>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      ) : null}

      {/* New project modal */}
      <Modal
        open={modal === 'project'}
        title="New project"
        onClose={() => setModal(null)}
        footer={
          <>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setModal(null)}
            >
              Cancel
            </button>
            <button
              type="submit"
              form="cat-project-form"
              className="btn btn-primary"
              disabled={submitting}
            >
              {submitting ? 'Saving…' : 'Create project'}
            </button>
          </>
        }
      >
        <form
          id="cat-project-form"
          className="form-stack"
          onSubmit={(e) =>
            void submitForm(e, async () => {
              const resolvedKey =
                projectKey.trim() ||
                slugifyKey(projectName, { separator: '_', uppercase: true });
              if (!resolvedKey) {
                throw new Error('Please enter a valid project name');
              }
              const created = await api.createResource<{ id: string }>(
                'projects',
                { project_key: resolvedKey, name: projectName.trim() },
              );
              toast('Project created');
              await refreshProjects(created.id);
            })
          }
        >
          <div className="field">
            <label className="field-label" htmlFor="cat-proj-name">
              Project name
            </label>
            <input
              id="cat-proj-name"
              className="input"
              value={projectName}
              onChange={(e) => setProjectName(e.target.value)}
              placeholder="Payments PDF Suite"
              required
              autoFocus
            />
          </div>
          <details>
            <summary className="details-summary">Advanced</summary>
            <div className="field" style={{ marginBlockStart: 10 }}>
              <label className="field-label" htmlFor="cat-proj-key">
                Project key (optional)
              </label>
              <input
                id="cat-proj-key"
                className="input mono"
                value={projectKey}
                onChange={(e) => setProjectKey(e.target.value)}
                placeholder={
                  slugifyKey(projectName, {
                    separator: '_',
                    uppercase: true,
                  }) || 'PAYMENTS_PDF_SUITE'
                }
              />
              <span className="field-hint">
                Generated automatically from the name if left blank.
              </span>
            </div>
          </details>
        </form>
      </Modal>

      {/* Add section level modal */}
      <Modal
        open={modal === 'nodeType'}
        title="Add section level"
        onClose={() => setModal(null)}
        footer={
          <>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setModal(null)}
            >
              Cancel
            </button>
            <button
              type="submit"
              form="cat-nt-form"
              className="btn btn-primary"
              disabled={submitting}
            >
              {submitting ? 'Saving…' : 'Save level'}
            </button>
          </>
        }
      >
        <form
          id="cat-nt-form"
          className="form-stack"
          onSubmit={(e) =>
            void submitForm(e, async () => {
              const resolvedKey =
                typeKey.trim() || slugifyKey(typeLabel, { separator: '_' });
              if (!resolvedKey) {
                throw new Error('Please enter a valid level name');
              }
              await api.createResource('project_node_types', {
                project_id: selectedProjectId,
                type_key: resolvedKey,
                label: typeLabel.trim(),
                depth: Number(typeDepth),
              });
              toast('Section level added');
            })
          }
        >
          <div className="field">
            <label className="field-label" htmlFor="nt-label">
              Level name
            </label>
            <input
              id="nt-label"
              className="input"
              value={typeLabel}
              onChange={(e) => setTypeLabel(e.target.value)}
              placeholder="Module"
              required
              autoFocus
            />
          </div>
          <div className="field">
            <label className="field-label" htmlFor="nt-depth">
              Level order (1 is top level)
            </label>
            <input
              id="nt-depth"
              type="number"
              min={1}
              max={12}
              className="input num"
              value={typeDepth}
              onChange={(e) => setTypeDepth(e.target.value)}
              required
            />
          </div>
          <details>
            <summary className="details-summary">Advanced</summary>
            <div className="field" style={{ marginBlockStart: 10 }}>
              <label className="field-label" htmlFor="nt-key">
                Level key (optional)
              </label>
              <input
                id="nt-key"
                className="input mono"
                value={typeKey}
                onChange={(e) => setTypeKey(e.target.value)}
                placeholder={
                  slugifyKey(typeLabel, { separator: '_' }) || 'module'
                }
              />
            </div>
          </details>
        </form>
      </Modal>

      {/* Add section modal */}
      <Modal
        open={modal === 'node'}
        title="Add section"
        onClose={() => setModal(null)}
        footer={
          <>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setModal(null)}
            >
              Cancel
            </button>
            <button
              type="submit"
              form="cat-node-form"
              className="btn btn-primary"
              disabled={submitting}
            >
              {submitting ? 'Saving…' : 'Save section'}
            </button>
          </>
        }
      >
        <form
          id="cat-node-form"
          className="form-stack"
          onSubmit={(e) =>
            void submitForm(e, async () => {
              const resolvedKey = nodeKey.trim() || slugifyKey(nodeName);
              if (!resolvedKey) {
                throw new Error('Please enter a valid section name');
              }
              await api.createResource('project_nodes', {
                project_id: selectedProjectId,
                node_type_id: nodeTypeId,
                ...(nodeParentId ? { parent_id: nodeParentId } : {}),
                node_key: resolvedKey,
                name: nodeName.trim(),
              });
              toast('Section added');
            })
          }
        >
          <div className="field">
            <label className="field-label" htmlFor="nd-name">
              Section name
            </label>
            <input
              id="nd-name"
              className="input"
              value={nodeName}
              onChange={(e) => setNodeName(e.target.value)}
              placeholder="Invoices"
              required
              autoFocus
            />
          </div>
          <div className="form-grid">
            <div className="field">
              <label className="field-label" htmlFor="nd-type">
                Level
              </label>
              <select
                id="nd-type"
                className="select"
                value={nodeTypeId}
                onChange={(e) => setNodeTypeId(e.target.value)}
                required
              >
                {nodeTypes.map((nt) => (
                  <option key={String(nt['id'])} value={String(nt['id'])}>
                    {String(nt['label'])}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label className="field-label" htmlFor="nd-parent">
                Parent section (optional)
              </label>
              <select
                id="nd-parent"
                className="select"
                value={nodeParentId}
                onChange={(e) => setNodeParentId(e.target.value)}
              >
                <option value="">None (top level)</option>
                {flatNodes.map(({ node }) => (
                  <option key={node.id} value={node.id}>
                    {node.name}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <details>
            <summary className="details-summary">Advanced</summary>
            <div className="field" style={{ marginBlockStart: 10 }}>
              <label className="field-label" htmlFor="nd-key">
                Section key (optional)
              </label>
              <input
                id="nd-key"
                className="input mono"
                value={nodeKey}
                onChange={(e) => setNodeKey(e.target.value)}
                placeholder={slugifyKey(nodeName) || 'invoices'}
              />
            </div>
          </details>
        </form>
      </Modal>

      {/* Add test case modal */}
      <Modal
        open={modal === 'testCase'}
        title="Add test case"
        onClose={() => setModal(null)}
        footer={
          <>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setModal(null)}
            >
              Cancel
            </button>
            <button
              type="submit"
              form="cat-tc-form"
              className="btn btn-primary"
              disabled={submitting}
            >
              {submitting ? 'Saving…' : 'Save test case'}
            </button>
          </>
        }
      >
        <form
          id="cat-tc-form"
          className="form-stack"
          onSubmit={(e) =>
            void submitForm(e, async () => {
              const resolvedKey =
                caseKey.trim() ||
                slugifyKey(caseName, { separator: '_', uppercase: true });
              if (!resolvedKey) {
                throw new Error('Please enter a valid test case name');
              }
              await api.createResource('test_cases', {
                project_id: selectedProjectId,
                node_id: caseNodeId,
                case_key: resolvedKey,
                name: caseName.trim(),
              });
              toast('Test case added');
            })
          }
        >
          <div className="field">
            <label className="field-label" htmlFor="tc-name">
              Test case name
            </label>
            <input
              id="tc-name"
              className="input"
              value={caseName}
              onChange={(e) => setCaseName(e.target.value)}
              placeholder="Monthly invoice matches approved PDF"
              required
              autoFocus
            />
          </div>
          <div className="field">
            <label className="field-label" htmlFor="tc-node">
              Section
            </label>
            <select
              id="tc-node"
              className="select"
              value={caseNodeId}
              onChange={(e) => setCaseNodeId(e.target.value)}
              required
            >
              {flatNodes.map(({ node }) => (
                <option key={node.id} value={node.id}>
                  {node.name}
                </option>
              ))}
            </select>
          </div>
          <details>
            <summary className="details-summary">Advanced</summary>
            <div className="field" style={{ marginBlockStart: 10 }}>
              <label className="field-label" htmlFor="tc-key">
                Test case key (optional)
              </label>
              <input
                id="tc-key"
                className="input mono"
                value={caseKey}
                onChange={(e) => setCaseKey(e.target.value)}
                placeholder={
                  slugifyKey(caseName, { separator: '_', uppercase: true }) ||
                  'TC_MONTHLY_INVOICE'
                }
              />
            </div>
          </details>
        </form>
      </Modal>

      {/* Link tag modal */}
      <Modal
        open={modal === 'binding'}
        title="Link test tag"
        onClose={() => setModal(null)}
        footer={
          <>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setModal(null)}
            >
              Cancel
            </button>
            <button
              type="submit"
              form="cat-bind-form"
              className="btn btn-primary"
              disabled={submitting}
            >
              {submitting ? 'Saving…' : 'Link tag'}
            </button>
          </>
        }
      >
        <form
          id="cat-bind-form"
          className="form-stack"
          onSubmit={(e) =>
            void submitForm(e, async () => {
              await api.createResource('automation_bindings', {
                test_case_id: bindCaseId,
                framework: bindFw.trim(),
                repository: bindRepo.trim(),
                scenario_key: bindScenarioKey.trim(),
                tag: bindTag.trim(),
              });
              toast('Tag linked');
            })
          }
        >
          <div className="field">
            <label className="field-label" htmlFor="bd-case">
              Test case
            </label>
            <select
              id="bd-case"
              className="select"
              value={bindCaseId}
              onChange={(e) => setBindCaseId(e.target.value)}
              required
            >
              {linkableCases.map((tc) => (
                <option key={String(tc['id'])} value={String(tc['id'])}>
                  {String(tc['name'])}
                </option>
              ))}
            </select>
          </div>
          <div className="form-grid">
            <div className="field">
              <label className="field-label" htmlFor="bd-tag">
                Tag
              </label>
              <input
                id="bd-tag"
                className="input mono"
                value={bindTag}
                onChange={(e) => setBindTag(e.target.value)}
                placeholder="@invoice_pdf"
                required
                autoFocus
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="bd-fw">
                Framework
              </label>
              <input
                id="bd-fw"
                className="input"
                value={bindFw}
                onChange={(e) => setBindFw(e.target.value)}
                placeholder="cucumber-jvm"
                required
              />
            </div>
          </div>
          <div className="form-grid">
            <div className="field">
              <label className="field-label" htmlFor="bd-scenario">
                Scenario name
              </label>
              <input
                id="bd-scenario"
                className="input"
                value={bindScenarioKey}
                onChange={(e) => setBindScenarioKey(e.target.value)}
                placeholder="invoice.monthly.pdf"
                required
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="bd-repo">
                Repository
              </label>
              <input
                id="bd-repo"
                className="input"
                value={bindRepo}
                onChange={(e) => setBindRepo(e.target.value)}
                placeholder="qe-suite"
                required
              />
            </div>
          </div>
        </form>
      </Modal>
    </>
  );
}
