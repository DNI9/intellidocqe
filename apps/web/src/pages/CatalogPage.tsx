import { Archive, Plus, RefreshCw, Search } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { api } from '../api/client';
import type { MvpRecord, ProjectTreeNode, ResolvedTag } from '../api/types';
import { CopyableId } from '../components/CopyableId';
import { EmptyState } from '../components/EmptyState';
import { ErrorBanner } from '../components/ErrorBanner';
import { Modal } from '../components/Modal';
import { StatusPill } from '../components/StatusPill';
import { Tabs } from '../components/Tabs';
import { useApp } from '../context/AppContext';

type CatalogTab = 'hierarchy' | 'bindings' | 'testdata' | 'projects';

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
  const [tab, setTab] = useState<CatalogTab>('hierarchy');
  const [error, setError] = useState<string | null>(null);
  const [includeArchived, setIncludeArchived] = useState(false);

  const [nodeTypes, setNodeTypes] = useState<MvpRecord[]>([]);
  const [tree, setTree] = useState<ProjectTreeNode[]>([]);
  const [testCases, setTestCases] = useState<MvpRecord[]>([]);
  const [bindings, setBindings] = useState<MvpRecord[]>([]);
  const [dataSets, setDataSets] = useState<MvpRecord[]>([]);
  const [dataVersions, setDataVersions] = useState<MvpRecord[]>([]);

  // Modals
  const [modal, setModal] = useState<
    | null
    | 'project'
    | 'nodeType'
    | 'node'
    | 'testCase'
    | 'binding'
    | 'dataSet'
    | 'dataVersion'
  >(null);
  const [submitting, setSubmitting] = useState(false);

  // Forms
  const [projectKey, setProjectKey] = useState('');
  const [projectName, setProjectName] = useState('');

  const [typeKey, setTypeKey] = useState('');
  const [typeLabel, setTypeLabel] = useState('');
  const [typeDepth, setTypeDepth] = useState('1');

  const [nodeParentId, setNodeParentId] = useState('');
  const [nodeTypeId, setNodeTypeId] = useState('');
  const [nodeKey, setNodeKey] = useState('');
  const [nodeName, setNodeName] = useState('');

  const [caseNodeId, setCaseNodeId] = useState('');
  const [caseKey, setCaseKey] = useState('');
  const [caseName, setCaseName] = useState('');

  const [bindCaseId, setBindCaseId] = useState('');
  const [bindFw, setBindFw] = useState('cucumber-jvm');
  const [bindRepo, setBindRepo] = useState('qe-suite');
  const [bindScenarioKey, setBindScenarioKey] = useState('');
  const [bindTag, setBindTag] = useState('');

  const [resolveFw, setResolveFw] = useState('cucumber-jvm');
  const [resolveRepo, setResolveRepo] = useState('qe-suite');
  const [resolveTagStr, setResolveTagStr] = useState('');
  const [resolved, setResolved] = useState<ResolvedTag | null>(null);
  const [resolveError, setResolveError] = useState<string | null>(null);

  const [dsKey, setDsKey] = useState('');
  const [dsName, setDsName] = useState('');

  const [dvSetId, setDvSetId] = useState('');
  const [dvVersion, setDvVersion] = useState('1');
  const [dvSha, setDvSha] = useState('');
  const [dvSchema, setDvSchema] = useState('v1');

  const loadAll = useCallback(async () => {
    setError(null);
    if (!selectedProjectId) return;
    try {
      const [nt, tr, tc, ds] = await Promise.all([
        api.listResource('project_node_types', selectedProjectId),
        api.getProjectTree(selectedProjectId, includeArchived),
        api.listResource('test_cases', selectedProjectId),
        api.listResource('test_data_sets', selectedProjectId),
      ]);
      setNodeTypes(nt);
      setTree(tr.nodes);
      setTestCases(tc);
      setDataSets(ds);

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

      const versionPages = await Promise.all(
        ds.map((s) =>
          api.listMvpHistory('test_data_versions', {
            dataSetId: String(s['id']),
            limit: 100,
          }),
        ),
      );
      setDataVersions(versionPages.flatMap((p) => p.items));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load catalog');
    }
  }, [selectedProjectId, includeArchived]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const flatNodes = flattenTree(tree);
  const activeCases = testCases.filter(
    (c) => includeArchived || !c['archived_at'],
  );

  async function submitForm(e: React.FormEvent, action: () => Promise<void>) {
    e.preventDefault();
    setSubmitting(true);
    try {
      await action();
      setModal(null);
      await loadAll();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Operation failed', 'error');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleArchive(
    resource: 'projects' | 'project_nodes' | 'test_cases',
    id: string,
  ) {
    try {
      await api.archiveMvpResource(resource, id);
      toast('Record archived');
      if (resource === 'projects') await refreshProjects();
      await loadAll();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Archive failed', 'error');
    }
  }

  async function handleResolve(e: React.FormEvent) {
    e.preventDefault();
    setResolveError(null);
    setResolved(null);
    try {
      const res = await api.resolveTag({
        framework: resolveFw.trim(),
        repository: resolveRepo.trim(),
        tag: resolveTagStr.trim(),
        includeArchived,
      });
      setResolved(res);
    } catch (err) {
      setResolveError(err instanceof Error ? err.message : 'Binding not found');
    }
  }

  return (
    <>
      <div className="page-header">
        <div>
          <h1>Catalog</h1>
          <p className="page-subtitle">
            Manage projects, hierarchy levels, test cases, automation tag
            bindings, and versioned test data.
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
            Include archived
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
              setProjectKey('');
              setProjectName('');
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
        label="Catalog sections"
        activeId={tab}
        onChange={setTab}
        items={[
          {
            id: 'hierarchy',
            label: 'Hierarchy & Cases',
            count: flatNodes.length,
          },
          { id: 'bindings', label: 'Bindings & Tags', count: bindings.length },
          { id: 'testdata', label: 'Test Data', count: dataSets.length },
          { id: 'projects', label: 'Projects', count: projects.length },
        ]}
      />

      {!selectedProjectId && tab !== 'projects' ? (
        <div className="sheet">
          <EmptyState
            title="Select or create a project"
            description="Hierarchy, test cases, bindings, and test data are scoped to a project."
            action={
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => setModal('project')}
              >
                Create project
              </button>
            }
          />
        </div>
      ) : null}

      {selectedProjectId && tab === 'hierarchy' ? (
        <div className="form-stack" style={{ gap: 20 }}>
          <section className="sheet">
            <div className="sheet-header">
              <div>
                <h2 className="sheet-title">Hierarchy levels (node types)</h2>
                <p className="sheet-desc">
                  Define depth-ordered taxonomy (e.g. Product → Module →
                  Feature).
                </p>
              </div>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => {
                  setTypeKey('');
                  setTypeLabel('');
                  setTypeDepth(String(nodeTypes.length + 1));
                  setModal('nodeType');
                }}
              >
                <Plus size={13} />
                Add level
              </button>
            </div>
            {nodeTypes.length === 0 ? (
              <EmptyState
                title="No levels defined"
                description="Add at least one level before creating hierarchy nodes."
              />
            ) : (
              <div className="table-scroll">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th scope="col">Depth</th>
                      <th scope="col">Key</th>
                      <th scope="col">Label</th>
                      <th scope="col">ID</th>
                    </tr>
                  </thead>
                  <tbody>
                    {[...nodeTypes]
                      .sort((a, b) => Number(a['depth']) - Number(b['depth']))
                      .map((nt) => (
                        <tr key={String(nt['id'])}>
                          <td className="num">{String(nt['depth'])}</td>
                          <td className="mono">{String(nt['type_key'])}</td>
                          <td>{String(nt['label'])}</td>
                          <td>
                            <CopyableId value={String(nt['id'])} />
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
                <h2 className="sheet-title">Hierarchy tree</h2>
                <p className="sheet-desc">
                  Nested organization tree for the active project.
                </p>
              </div>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={nodeTypes.length === 0}
                onClick={() => {
                  setNodeParentId('');
                  setNodeTypeId(String(nodeTypes[0]?.['id'] ?? ''));
                  setNodeKey('');
                  setNodeName('');
                  setModal('node');
                }}
              >
                <Plus size={13} />
                Add node
              </button>
            </div>
            {flatNodes.length === 0 ? (
              <EmptyState
                title="No nodes yet"
                description="Create root or nested nodes using your defined levels."
              />
            ) : (
              <div className="table-scroll">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th scope="col">Node</th>
                      <th scope="col">Key</th>
                      <th scope="col">Level</th>
                      <th scope="col">ID</th>
                      <th scope="col" className="col-num">
                        Actions
                      </th>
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
                            <span style={{ fontWeight: 500 }}>{node.name}</span>
                            {node.archivedAt ? (
                              <StatusPill status="archived" />
                            ) : null}
                          </span>
                        </td>
                        <td className="mono">{node.nodeKey}</td>
                        <td>
                          <span className="tag-chip">
                            {node.nodeType.label}
                          </span>
                        </td>
                        <td>
                          <CopyableId value={node.id} />
                        </td>
                        <td className="col-num">
                          {!node.archivedAt ? (
                            <button
                              type="button"
                              className="btn btn-ghost btn-sm"
                              onClick={() =>
                                void handleArchive('project_nodes', node.id)
                              }
                            >
                              <Archive size={13} />
                              Archive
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
                  Logical document validation cases anchored to leaf or parent
                  nodes.
                </p>
              </div>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={flatNodes.length === 0}
                onClick={() => {
                  setCaseNodeId(flatNodes[0]?.node.id ?? '');
                  setCaseKey('');
                  setCaseName('');
                  setModal('testCase');
                }}
              >
                <Plus size={13} />
                Add test case
              </button>
            </div>
            {activeCases.length === 0 ? (
              <EmptyState
                title="No test cases"
                description="Create a test case under a hierarchy node to link automation runs."
              />
            ) : (
              <div className="table-scroll">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th scope="col">Test case</th>
                      <th scope="col">Case key</th>
                      <th scope="col">Node</th>
                      <th scope="col">ID</th>
                      <th scope="col" className="col-num">
                        Actions
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {activeCases.map((tc) => {
                      const nodeNameMatch = flatNodes.find(
                        (x) => x.node.id === String(tc['node_id']),
                      )?.node.name;
                      return (
                        <tr key={String(tc['id'])}>
                          <td style={{ fontWeight: 500 }}>
                            {String(tc['name'])}{' '}
                            {tc['archived_at'] ? (
                              <StatusPill status="archived" />
                            ) : null}
                          </td>
                          <td className="mono">{String(tc['case_key'])}</td>
                          <td>
                            {nodeNameMatch ?? (
                              <CopyableId value={String(tc['node_id'])} />
                            )}
                          </td>
                          <td>
                            <CopyableId value={String(tc['id'])} />
                          </td>
                          <td className="col-num">
                            {!tc['archived_at'] ? (
                              <button
                                type="button"
                                className="btn btn-ghost btn-sm"
                                onClick={() =>
                                  void handleArchive(
                                    'test_cases',
                                    String(tc['id']),
                                  )
                                }
                              >
                                <Archive size={13} />
                                Archive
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
      ) : null}

      {selectedProjectId && tab === 'bindings' ? (
        <div className="form-stack" style={{ gap: 20 }}>
          <section className="sheet">
            <div className="sheet-header">
              <div>
                <h2 className="sheet-title">Resolve tag</h2>
                <p className="sheet-desc">
                  Test how an external framework tag maps to a test case and
                  hierarchy path.
                </p>
              </div>
            </div>
            <div className="sheet-body form-stack">
              <form className="filter-bar" onSubmit={handleResolve}>
                <div className="field" style={{ inlineSize: 160 }}>
                  <label className="field-label" htmlFor="res-fw">
                    Framework
                  </label>
                  <input
                    id="res-fw"
                    className="input mono"
                    value={resolveFw}
                    onChange={(e) => setResolveFw(e.target.value)}
                    required
                  />
                </div>
                <div className="field" style={{ inlineSize: 180 }}>
                  <label className="field-label" htmlFor="res-repo">
                    Repository
                  </label>
                  <input
                    id="res-repo"
                    className="input mono"
                    value={resolveRepo}
                    onChange={(e) => setResolveRepo(e.target.value)}
                    required
                  />
                </div>
                <div className="field" style={{ flex: '1 1 200px' }}>
                  <label className="field-label" htmlFor="res-tag">
                    Tag
                  </label>
                  <input
                    id="res-tag"
                    className="input mono"
                    value={resolveTagStr}
                    onChange={(e) => setResolveTagStr(e.target.value)}
                    placeholder="@qe_case_invoice_01"
                    required
                  />
                </div>
                <button type="submit" className="btn btn-secondary">
                  <Search size={14} />
                  Resolve
                </button>
              </form>
              {resolveError ? <ErrorBanner message={resolveError} /> : null}
              {resolved ? (
                <div className="info-banner" style={{ display: 'block' }}>
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      gap: 12,
                      flexWrap: 'wrap',
                    }}
                  >
                    <div>
                      <strong style={{ color: 'var(--ink-primary)' }}>
                        {resolved.testCase.name}
                      </strong>{' '}
                      <span className="tag-chip">
                        {resolved.testCase.caseKey}
                      </span>
                      <div style={{ marginTop: 4 }}>
                        Path:{' '}
                        {resolved.nodePath.map((n) => n.name).join(' / ') ||
                          '—'}
                      </div>
                    </div>
                    <CopyableId value={resolved.testCase.id} />
                  </div>
                </div>
              ) : null}
            </div>
          </section>

          <section className="sheet">
            <div className="sheet-header">
              <div>
                <h2 className="sheet-title">Automation bindings</h2>
                <p className="sheet-desc">
                  Framework-agnostic mappings between external scenario tags and
                  test cases.
                </p>
              </div>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={testCases.length === 0}
                onClick={() => {
                  setBindCaseId(String(testCases[0]?.['id'] ?? ''));
                  setBindScenarioKey('');
                  setBindTag('');
                  setModal('binding');
                }}
              >
                <Plus size={13} />
                Add binding
              </button>
            </div>
            {bindings.length === 0 ? (
              <EmptyState
                title="No bindings yet"
                description="Attach an external framework tag to any test case."
              />
            ) : (
              <div className="table-scroll">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th scope="col">Tag</th>
                      <th scope="col">Framework</th>
                      <th scope="col">Repository</th>
                      <th scope="col">Scenario key</th>
                      <th scope="col">Test case</th>
                    </tr>
                  </thead>
                  <tbody>
                    {bindings.map((b) => (
                      <tr key={String(b['id'])}>
                        <td>
                          <span className="tag-chip">{String(b['tag'])}</span>
                        </td>
                        <td className="mono">{String(b['framework'])}</td>
                        <td className="mono">{String(b['repository'])}</td>
                        <td className="mono">{String(b['scenario_key'])}</td>
                        <td>
                          <CopyableId value={String(b['test_case_id'])} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      ) : null}

      {selectedProjectId && tab === 'testdata' ? (
        <div className="form-stack" style={{ gap: 20 }}>
          <section className="sheet">
            <div className="sheet-header">
              <div>
                <h2 className="sheet-title">Test data sets</h2>
                <p className="sheet-desc">
                  Logical payload definitions referenced by immutable versions.
                </p>
              </div>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => {
                  setDsKey('');
                  setDsName('');
                  setModal('dataSet');
                }}
              >
                <Plus size={13} />
                Add data set
              </button>
            </div>
            {dataSets.length === 0 ? (
              <EmptyState
                title="No test data sets"
                description="Create a logical data set to version payloads for repeatable runs."
              />
            ) : (
              <div className="table-scroll">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th scope="col">Name</th>
                      <th scope="col">Key</th>
                      <th scope="col">ID</th>
                    </tr>
                  </thead>
                  <tbody>
                    {dataSets.map((s) => (
                      <tr key={String(s['id'])}>
                        <td style={{ fontWeight: 500 }}>{String(s['name'])}</td>
                        <td className="mono">{String(s['data_key'])}</td>
                        <td>
                          <CopyableId value={String(s['id'])} />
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
                <h2 className="sheet-title">Immutable data versions</h2>
                <p className="sheet-desc">
                  Pin a version ID onto a scenario attempt for reproducibility.
                </p>
              </div>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={dataSets.length === 0}
                onClick={() => {
                  setDvSetId(String(dataSets[0]?.['id'] ?? ''));
                  setDvVersion('1');
                  setDvSha('');
                  setDvSchema('v1');
                  setModal('dataVersion');
                }}
              >
                <Plus size={13} />
                Add version
              </button>
            </div>
            {dataVersions.length === 0 ? (
              <EmptyState
                title="No versions yet"
                description="Register a SHA-256 checksummed data version."
              />
            ) : (
              <div className="table-scroll">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th scope="col">Data set</th>
                      <th scope="col" className="col-num">
                        Version
                      </th>
                      <th scope="col">Schema</th>
                      <th scope="col">Payload SHA-256</th>
                      <th scope="col">ID</th>
                    </tr>
                  </thead>
                  <tbody>
                    {dataVersions.map((v) => (
                      <tr key={String(v['id'])}>
                        <td>
                          <CopyableId value={String(v['data_set_id'])} />
                        </td>
                        <td className="col-num mono">
                          v{String(v['version'])}
                        </td>
                        <td className="mono">{String(v['schema_version'])}</td>
                        <td>
                          <CopyableId
                            value={String(v['payload_sha256'])}
                            length={12}
                          />
                        </td>
                        <td>
                          <CopyableId value={String(v['id'])} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      ) : null}

      {tab === 'projects' ? (
        <section className="sheet">
          <div className="sheet-header">
            <h2 className="sheet-title">All projects</h2>
          </div>
          {projects.length === 0 ? (
            <EmptyState
              title="No projects"
              description="Create your first project to get started."
            />
          ) : (
            <div className="table-scroll">
              <table className="data-table">
                <thead>
                  <tr>
                    <th scope="col">Name</th>
                    <th scope="col">Key</th>
                    <th scope="col">Status</th>
                    <th scope="col">ID</th>
                    <th scope="col" className="col-num">
                      Actions
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {projects.map((p) => (
                    <tr key={p.id}>
                      <td style={{ fontWeight: 500 }}>{p.name}</td>
                      <td className="mono">{p.project_key}</td>
                      <td>
                        <StatusPill
                          status={p.archived_at ? 'archived' : 'ready'}
                          label={p.archived_at ? 'archived' : 'active'}
                        />
                      </td>
                      <td>
                        <CopyableId value={p.id} />
                      </td>
                      <td className="col-num">
                        {!p.archived_at ? (
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            onClick={() => void handleArchive('projects', p.id)}
                          >
                            <Archive size={13} />
                            Archive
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

      {/* Modals */}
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
              Create
            </button>
          </>
        }
      >
        <form
          id="cat-project-form"
          className="form-stack"
          onSubmit={(e) =>
            void submitForm(e, async () => {
              const row = await api.createResource<{ id: string }>('projects', {
                project_key: projectKey.trim(),
                name: projectName.trim(),
              });
              toast('Project created');
              await refreshProjects(row.id);
            })
          }
        >
          <div className="field">
            <label className="field-label" htmlFor="p-key">
              Project key
            </label>
            <input
              id="p-key"
              className="input mono"
              value={projectKey}
              onChange={(e) => setProjectKey(e.target.value)}
              required
              autoFocus
            />
          </div>
          <div className="field">
            <label className="field-label" htmlFor="p-name">
              Name
            </label>
            <input
              id="p-name"
              className="input"
              value={projectName}
              onChange={(e) => setProjectName(e.target.value)}
              required
            />
          </div>
        </form>
      </Modal>

      <Modal
        open={modal === 'nodeType'}
        title="Add hierarchy level"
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
              Add level
            </button>
          </>
        }
      >
        <form
          id="cat-nt-form"
          className="form-stack"
          onSubmit={(e) =>
            void submitForm(e, async () => {
              await api.createResource('project_node_types', {
                project_id: selectedProjectId,
                type_key: typeKey.trim(),
                label: typeLabel.trim(),
                depth: Number(typeDepth),
              });
              toast('Hierarchy level added');
            })
          }
        >
          <div className="field">
            <label className="field-label" htmlFor="nt-key">
              Type key
            </label>
            <input
              id="nt-key"
              className="input mono"
              value={typeKey}
              onChange={(e) => setTypeKey(e.target.value)}
              placeholder="module"
              required
              autoFocus
            />
          </div>
          <div className="field">
            <label className="field-label" htmlFor="nt-label">
              Label
            </label>
            <input
              id="nt-label"
              className="input"
              value={typeLabel}
              onChange={(e) => setTypeLabel(e.target.value)}
              placeholder="Module"
              required
            />
          </div>
          <div className="field">
            <label className="field-label" htmlFor="nt-depth">
              Depth (1–12)
            </label>
            <input
              id="nt-depth"
              className="input num"
              type="number"
              min={1}
              max={12}
              value={typeDepth}
              onChange={(e) => setTypeDepth(e.target.value)}
              required
            />
          </div>
        </form>
      </Modal>

      <Modal
        open={modal === 'node'}
        title="Add hierarchy node"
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
              Add node
            </button>
          </>
        }
      >
        <form
          id="cat-node-form"
          className="form-stack"
          onSubmit={(e) =>
            void submitForm(e, async () => {
              await api.createResource('project_nodes', {
                project_id: selectedProjectId,
                node_type_id: nodeTypeId,
                parent_id: nodeParentId || null,
                node_key: nodeKey.trim(),
                name: nodeName.trim(),
              });
              toast('Node added');
            })
          }
        >
          <div className="field">
            <label className="field-label" htmlFor="n-type">
              Level
            </label>
            <select
              id="n-type"
              className="select"
              value={nodeTypeId}
              onChange={(e) => setNodeTypeId(e.target.value)}
              required
            >
              {nodeTypes.map((nt) => (
                <option key={String(nt['id'])} value={String(nt['id'])}>
                  Depth {String(nt['depth'])} — {String(nt['label'])}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label className="field-label" htmlFor="n-parent">
              Parent node (optional for depth 1)
            </label>
            <select
              id="n-parent"
              className="select"
              value={nodeParentId}
              onChange={(e) => setNodeParentId(e.target.value)}
            >
              <option value="">None (root)</option>
              {flatNodes.map(({ node, indent }) => (
                <option key={node.id} value={node.id}>
                  {'— '.repeat(indent)}
                  {node.name} ({node.nodeType.label})
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label className="field-label" htmlFor="n-key">
              Node key
            </label>
            <input
              id="n-key"
              className="input mono"
              value={nodeKey}
              onChange={(e) => setNodeKey(e.target.value)}
              required
            />
          </div>
          <div className="field">
            <label className="field-label" htmlFor="n-name">
              Name
            </label>
            <input
              id="n-name"
              className="input"
              value={nodeName}
              onChange={(e) => setNodeName(e.target.value)}
              required
            />
          </div>
        </form>
      </Modal>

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
              Create test case
            </button>
          </>
        }
      >
        <form
          id="cat-tc-form"
          className="form-stack"
          onSubmit={(e) =>
            void submitForm(e, async () => {
              await api.createResource('test_cases', {
                project_id: selectedProjectId,
                node_id: caseNodeId,
                case_key: caseKey.trim(),
                name: caseName.trim(),
              });
              toast('Test case created');
            })
          }
        >
          <div className="field">
            <label className="field-label" htmlFor="tc-node">
              Hierarchy node
            </label>
            <select
              id="tc-node"
              className="select"
              value={caseNodeId}
              onChange={(e) => setCaseNodeId(e.target.value)}
              required
            >
              {flatNodes.map(({ node, indent }) => (
                <option key={node.id} value={node.id}>
                  {'— '.repeat(indent)}
                  {node.name}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label className="field-label" htmlFor="tc-key">
              Case key
            </label>
            <input
              id="tc-key"
              className="input mono"
              value={caseKey}
              onChange={(e) => setCaseKey(e.target.value)}
              placeholder="TC_INVOICE_PDF"
              required
            />
          </div>
          <div className="field">
            <label className="field-label" htmlFor="tc-name">
              Name
            </label>
            <input
              id="tc-name"
              className="input"
              value={caseName}
              onChange={(e) => setCaseName(e.target.value)}
              placeholder="Monthly invoice PDF matches baseline"
              required
            />
          </div>
        </form>
      </Modal>

      <Modal
        open={modal === 'binding'}
        title="Add automation binding"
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
              Save binding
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
              toast('Binding saved');
            })
          }
        >
          <div className="field">
            <label className="field-label" htmlFor="b-tc">
              Test case
            </label>
            <select
              id="b-tc"
              className="select"
              value={bindCaseId}
              onChange={(e) => setBindCaseId(e.target.value)}
              required
            >
              {testCases.map((tc) => (
                <option key={String(tc['id'])} value={String(tc['id'])}>
                  {String(tc['name'])} ({String(tc['case_key'])})
                </option>
              ))}
            </select>
          </div>
          <div className="form-grid">
            <div className="field">
              <label className="field-label" htmlFor="b-fw">
                Framework
              </label>
              <input
                id="b-fw"
                className="input mono"
                value={bindFw}
                onChange={(e) => setBindFw(e.target.value)}
                required
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="b-repo">
                Repository
              </label>
              <input
                id="b-repo"
                className="input mono"
                value={bindRepo}
                onChange={(e) => setBindRepo(e.target.value)}
                required
              />
            </div>
          </div>
          <div className="field">
            <label className="field-label" htmlFor="b-sk">
              Scenario key
            </label>
            <input
              id="b-sk"
              className="input mono"
              value={bindScenarioKey}
              onChange={(e) => setBindScenarioKey(e.target.value)}
              placeholder="invoice.monthly.pdf"
              required
            />
          </div>
          <div className="field">
            <label className="field-label" htmlFor="b-tag">
              Tag
            </label>
            <input
              id="b-tag"
              className="input mono"
              value={bindTag}
              onChange={(e) => setBindTag(e.target.value)}
              placeholder="@qe_case_invoice_01"
              required
            />
          </div>
        </form>
      </Modal>

      <Modal
        open={modal === 'dataSet'}
        title="Add test data set"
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
              form="cat-ds-form"
              className="btn btn-primary"
              disabled={submitting}
            >
              Create data set
            </button>
          </>
        }
      >
        <form
          id="cat-ds-form"
          className="form-stack"
          onSubmit={(e) =>
            void submitForm(e, async () => {
              await api.createResource('test_data_sets', {
                project_id: selectedProjectId,
                data_key: dsKey.trim(),
                name: dsName.trim(),
              });
              toast('Data set created');
            })
          }
        >
          <div className="field">
            <label className="field-label" htmlFor="ds-key">
              Data key
            </label>
            <input
              id="ds-key"
              className="input mono"
              value={dsKey}
              onChange={(e) => setDsKey(e.target.value)}
              required
              autoFocus
            />
          </div>
          <div className="field">
            <label className="field-label" htmlFor="ds-name">
              Name
            </label>
            <input
              id="ds-name"
              className="input"
              value={dsName}
              onChange={(e) => setDsName(e.target.value)}
              required
            />
          </div>
        </form>
      </Modal>

      <Modal
        open={modal === 'dataVersion'}
        title="Add test data version"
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
              form="cat-dv-form"
              className="btn btn-primary"
              disabled={submitting}
            >
              Create version
            </button>
          </>
        }
      >
        <form
          id="cat-dv-form"
          className="form-stack"
          onSubmit={(e) =>
            void submitForm(e, async () => {
              await api.createResource('test_data_versions', {
                data_set_id: dvSetId,
                version: Number(dvVersion),
                payload_sha256: dvSha.trim().toLowerCase(),
                schema_version: dvSchema.trim(),
              });
              toast('Data version created');
            })
          }
        >
          <div className="field">
            <label className="field-label" htmlFor="dv-set">
              Data set
            </label>
            <select
              id="dv-set"
              className="select"
              value={dvSetId}
              onChange={(e) => setDvSetId(e.target.value)}
              required
            >
              {dataSets.map((s) => (
                <option key={String(s['id'])} value={String(s['id'])}>
                  {String(s['name'])} ({String(s['data_key'])})
                </option>
              ))}
            </select>
          </div>
          <div className="form-grid">
            <div className="field">
              <label className="field-label" htmlFor="dv-ver">
                Version
              </label>
              <input
                id="dv-ver"
                className="input num"
                type="number"
                min={1}
                value={dvVersion}
                onChange={(e) => setDvVersion(e.target.value)}
                required
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="dv-schema">
                Schema version
              </label>
              <input
                id="dv-schema"
                className="input mono"
                value={dvSchema}
                onChange={(e) => setDvSchema(e.target.value)}
                required
              />
            </div>
          </div>
          <div className="field">
            <label className="field-label" htmlFor="dv-sha">
              Payload SHA-256 (64 lowercase hex chars)
            </label>
            <input
              id="dv-sha"
              className="input mono"
              value={dvSha}
              onChange={(e) => setDvSha(e.target.value)}
              pattern="[0-9a-fA-F]{64}"
              placeholder="0000...ffff"
              required
            />
          </div>
        </form>
      </Modal>
    </>
  );
}
