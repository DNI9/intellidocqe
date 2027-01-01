import { BrowserRouter, Navigate, Route, Routes } from 'react-router';
import { AppShell } from './components/AppShell';
import { AppProvider } from './context/AppContext';
import { AttemptDetailPage } from './pages/AttemptDetailPage';
import { BaselineDetailPage } from './pages/BaselineDetailPage';
import { BaselinesPage } from './pages/BaselinesPage';
import { CatalogPage } from './pages/CatalogPage';
import { ComparisonDetailPage } from './pages/ComparisonDetailPage';
import { HistoryPage } from './pages/HistoryPage';
import { OverviewPage } from './pages/OverviewPage';
import { RunsPage } from './pages/RunsPage';

export function App() {
  return (
    <BrowserRouter>
      <AppProvider>
        <AppShell>
          <Routes>
            <Route path="/" element={<OverviewPage />} />
            <Route path="/catalog" element={<CatalogPage />} />
            <Route path="/baselines" element={<BaselinesPage />} />
            <Route
              path="/baselines/:baselineId"
              element={<BaselineDetailPage />}
            />
            <Route path="/runs" element={<RunsPage />} />
            <Route path="/history" element={<HistoryPage />} />
            <Route
              path="/attempts/:attemptId"
              element={<AttemptDetailPage />}
            />
            <Route
              path="/comparisons/:runId"
              element={<ComparisonDetailPage />}
            />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </AppShell>
      </AppProvider>
    </BrowserRouter>
  );
}
