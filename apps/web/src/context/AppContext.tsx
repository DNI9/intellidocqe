import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from 'react';
import { api } from '../api/client';
import type { ProjectRow, ReadinessResponse } from '../api/types';

interface ToastItem {
  id: number;
  message: string;
  tone: 'info' | 'error';
}

interface AppContextValue {
  projects: ProjectRow[];
  projectsLoading: boolean;
  projectsError: string | null;
  selectedProjectId: string;
  setSelectedProjectId: (id: string) => void;
  refreshProjects: (preferId?: string) => Promise<void>;
  readiness: { ok: boolean; data: ReadinessResponse | null; checked: boolean };
  refreshReadiness: () => Promise<void>;
  toast: (message: string, tone?: 'info' | 'error') => void;
}

const STORAGE_KEY = 'intellidocqe.selectedProjectId';
const AppContext = createContext<AppContextValue | null>(null);

let toastSeq = 0;

export function AppProvider({ children }: { children: ReactNode }) {
  const [projects, setProjects] = useState<ProjectRow[]>([]);
  const [projectsLoading, setProjectsLoading] = useState(true);
  const [projectsError, setProjectsError] = useState<string | null>(null);
  const [selectedProjectId, setSelectedProjectIdState] = useState<string>(
    () => {
      try {
        return localStorage.getItem(STORAGE_KEY) ?? '';
      } catch {
        return '';
      }
    },
  );
  const [readiness, setReadiness] = useState<{
    ok: boolean;
    data: ReadinessResponse | null;
    checked: boolean;
  }>({ ok: false, data: null, checked: false });
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const setSelectedProjectId = useCallback((id: string) => {
    setSelectedProjectIdState(id);
    try {
      if (id) localStorage.setItem(STORAGE_KEY, id);
      else localStorage.removeItem(STORAGE_KEY);
    } catch {
      // Ignore storage failures in restricted browsing modes.
    }
  }, []);

  const toast = useCallback(
    (message: string, tone: 'info' | 'error' = 'info') => {
      const id = ++toastSeq;
      setToasts((prev) => [...prev.slice(-3), { id, message, tone }]);
      setTimeout(() => {
        setToasts((prev) => prev.filter((item) => item.id !== id));
      }, 3800);
    },
    [],
  );

  const refreshProjects = useCallback(async (preferId?: string) => {
    setProjectsLoading(true);
    setProjectsError(null);
    try {
      const rows = await api.listProjects();
      setProjects(rows);
      const active = rows.filter((r) => !r.archived_at);
      setSelectedProjectIdState((current) => {
        const candidate = preferId ?? current;
        if (candidate && rows.some((r) => r.id === candidate)) return candidate;
        const fallback = active[0]?.id ?? rows[0]?.id ?? '';
        try {
          if (fallback) localStorage.setItem(STORAGE_KEY, fallback);
          else localStorage.removeItem(STORAGE_KEY);
        } catch {
          // Ignore.
        }
        return fallback;
      });
    } catch (err) {
      setProjectsError(
        err instanceof Error ? err.message : 'Could not load projects',
      );
    } finally {
      setProjectsLoading(false);
    }
  }, []);

  const refreshReadiness = useCallback(async () => {
    try {
      const result = await api.getReadiness();
      setReadiness({ ok: result.ok, data: result.data, checked: true });
    } catch {
      setReadiness({ ok: false, data: null, checked: true });
    }
  }, []);

  useEffect(() => {
    void refreshProjects();
    void refreshReadiness();
    const timer = setInterval(() => {
      void refreshReadiness();
    }, 30000);
    return () => clearInterval(timer);
  }, [refreshProjects, refreshReadiness]);

  return (
    <AppContext.Provider
      value={{
        projects,
        projectsLoading,
        projectsError,
        selectedProjectId,
        setSelectedProjectId,
        refreshProjects,
        readiness,
        refreshReadiness,
        toast,
      }}
    >
      {children}
      <div className="toast-stack" role="status" aria-live="polite">
        {toasts.map((item) => (
          <div
            key={item.id}
            className={`toast${item.tone === 'error' ? ' toast-error' : ''}`}
          >
            <span>{item.message}</span>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              aria-label="Dismiss notification"
              onClick={() =>
                setToasts((prev) => prev.filter((t) => t.id !== item.id))
              }
            >
              Dismiss
            </button>
          </div>
        ))}
      </div>
    </AppContext.Provider>
  );
}

export function useApp(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp must be used inside AppProvider');
  return ctx;
}
