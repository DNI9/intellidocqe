import {
  Activity,
  ArrowUpRight,
  Clock,
  FileCheck2,
  FolderTree,
  LayoutDashboard,
  Menu,
  Play,
  RefreshCw,
  X,
} from 'lucide-react';
import { useRef, useState, type ReactNode } from 'react';
import { Link, NavLink, useLocation } from 'react-router';
import { useApp } from '../context/AppContext';
import { Modal } from './Modal';
import { StatusPill } from './StatusPill';

const NAV_ITEMS = [
  { to: '/', label: 'Overview', icon: LayoutDashboard, end: true },
  { to: '/catalog', label: 'Catalog', icon: FolderTree, end: false },
  { to: '/baselines', label: 'Baselines', icon: FileCheck2, end: false },
  { to: '/runs', label: 'Runs & Workflow', icon: Play, end: false },
  { to: '/history', label: 'History', icon: Clock, end: false },
] as const;

function pageTitleFromPath(pathname: string): string {
  if (pathname === '/') return 'Overview';
  if (pathname.startsWith('/catalog')) return 'Catalog';
  if (pathname.startsWith('/baselines/')) return 'Baseline Detail';
  if (pathname.startsWith('/baselines')) return 'Baselines';
  if (pathname.startsWith('/runs')) return 'Runs & Workflow';
  if (pathname.startsWith('/history')) return 'History';
  if (pathname.startsWith('/attempts/')) return 'Attempt Detail';
  if (pathname.startsWith('/comparisons/')) return 'Comparison Detail';
  return 'Console';
}

export function AppShell({ children }: { children: ReactNode }) {
  const {
    projects,
    selectedProjectId,
    setSelectedProjectId,
    readiness,
    refreshReadiness,
  } = useApp();
  const location = useLocation();
  const drawerRef = useRef<HTMLDialogElement>(null);
  const drawerPressedOutside = useRef(false);
  const [systemOpen, setSystemOpen] = useState(false);

  function isOutsideDrawer(clientX: number, clientY: number): boolean {
    const dialog = drawerRef.current;
    if (!dialog) return false;
    const r = dialog.getBoundingClientRect();
    return (
      clientX < r.left ||
      clientX > r.right ||
      clientY < r.top ||
      clientY > r.bottom
    );
  }

  const readyTone = !readiness.checked
    ? 'neutral'
    : readiness.ok
      ? 'pass'
      : 'fail';
  const readyLabel = !readiness.checked
    ? 'Checking'
    : readiness.ok
      ? 'Ready'
      : 'Degraded';

  function renderNavLinks(onNavigate?: () => void) {
    return (
      <>
        <Link to="/" className="brand" onClick={onNavigate}>
          <span className="brand-mark" aria-hidden="true">
            IQ
          </span>
          <span>IntelliDocQE</span>
        </Link>
        <nav className="nav-section" aria-label="Primary navigation">
          {NAV_ITEMS.map(({ to, label, icon: Icon, end }) => (
            <NavLink
              key={to}
              to={to}
              end={end}
              className="nav-link"
              onClick={onNavigate}
            >
              <Icon size={15} strokeWidth={1.65} aria-hidden="true" />
              <span>{label}</span>
            </NavLink>
          ))}
        </nav>
        <div className="sidebar-footer">
          <a href="/docs" target="_blank" rel="noreferrer" className="nav-link">
            <ArrowUpRight size={15} strokeWidth={1.65} aria-hidden="true" />
            <span>API Docs</span>
          </a>
          <button
            type="button"
            className="nav-link"
            onClick={() => {
              onNavigate?.();
              void refreshReadiness();
              setSystemOpen(true);
            }}
          >
            <Activity size={15} strokeWidth={1.65} aria-hidden="true" />
            <span>System</span>
          </button>
        </div>
      </>
    );
  }

  return (
    <div className="app-shell">
      <aside className="sidebar">{renderNavLinks()}</aside>

      <dialog
        ref={drawerRef}
        className="drawer"
        aria-label="Navigation menu"
        onPointerDown={(e) => {
          drawerPressedOutside.current = isOutsideDrawer(e.clientX, e.clientY);
        }}
        onPointerUp={(e) => {
          if (
            drawerPressedOutside.current &&
            isOutsideDrawer(e.clientX, e.clientY)
          ) {
            drawerRef.current?.close();
          }
          drawerPressedOutside.current = false;
        }}
      >
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            blockSize: '100%',
            padding: '14px 12px',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
            <button
              type="button"
              className="btn btn-ghost btn-icon"
              aria-label="Close navigation menu"
              onClick={() => drawerRef.current?.close()}
            >
              <X size={16} strokeWidth={1.75} />
            </button>
          </div>
          {renderNavLinks(() => drawerRef.current?.close())}
        </div>
      </dialog>

      <div className="main-column">
        <header className="topbar">
          <div className="topbar-left">
            <button
              type="button"
              className="btn btn-ghost btn-icon mobile-menu-btn"
              aria-label="Open navigation menu"
              onClick={() => drawerRef.current?.showModal()}
            >
              <Menu size={17} strokeWidth={1.75} />
            </button>
            <span
              style={{
                fontSize: 'var(--text-sm)',
                fontWeight: 500,
                color: 'var(--ink-secondary)',
              }}
            >
              {pageTitleFromPath(location.pathname)}
            </span>
          </div>
          <div className="topbar-right">
            {projects.length > 0 ? (
              <label
                className="visually-hidden"
                htmlFor="global-project-select"
              >
                Active project
              </label>
            ) : null}
            {projects.length > 0 ? (
              <select
                id="global-project-select"
                className="select inline-select"
                value={selectedProjectId}
                onChange={(e) => setSelectedProjectId(e.target.value)}
                style={{ minBlockSize: 30, fontSize: 'var(--text-xs)' }}
              >
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({p.project_key})
                    {p.archived_at ? ' · archived' : ''}
                  </option>
                ))}
              </select>
            ) : null}
            <button
              type="button"
              className="health-chip"
              onClick={() => {
                void refreshReadiness();
                setSystemOpen(true);
              }}
            >
              <span
                className="status-dot"
                style={{ color: `var(--${readyTone}-fg)` }}
                aria-hidden="true"
              />
              <span>{readyLabel}</span>
            </button>
          </div>
        </header>

        <main className="page-container">{children}</main>
      </div>

      <Modal
        open={systemOpen}
        title="System Readiness"
        onClose={() => setSystemOpen(false)}
        footer={
          <>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => void refreshReadiness()}
            >
              <RefreshCw size={14} strokeWidth={1.75} />
              Refresh
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => setSystemOpen(false)}
            >
              Done
            </button>
          </>
        }
      >
        <div className="form-stack">
          <div className="meta-grid">
            <div className="meta-item">
              <span className="meta-label">API readiness</span>
              <span className="meta-value">
                <StatusPill
                  status={readiness.ok ? 'ok' : 'error'}
                  label={readiness.ok ? 'ready' : 'unavailable'}
                />
              </span>
            </div>
            <div className="meta-item">
              <span className="meta-label">Database</span>
              <span className="meta-value">
                <StatusPill
                  status={readiness.data?.database ?? 'unconfigured'}
                />
              </span>
            </div>
            <div className="meta-item">
              <span className="meta-label">Artifact storage</span>
              <span className="meta-value">
                <StatusPill
                  status={readiness.data?.storage ?? 'unconfigured'}
                />
              </span>
            </div>
          </div>
          <hr className="divider" />
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            <a
              href="/docs"
              target="_blank"
              rel="noreferrer"
              className="btn btn-secondary btn-sm"
            >
              Scalar UI (/docs)
              <ArrowUpRight size={13} />
            </a>
            <a
              href="/openapi.json"
              target="_blank"
              rel="noreferrer"
              className="btn btn-secondary btn-sm"
            >
              OpenAPI 3.1 (/openapi.json)
              <ArrowUpRight size={13} />
            </a>
          </div>
          <p className="field-hint">
            Local development mode without authentication. Functional routes are
            restricted to loopback hosts outside production.
          </p>
        </div>
      </Modal>
    </div>
  );
}
