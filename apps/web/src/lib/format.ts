export function shortId(id: string | null | undefined, length = 8): string {
  if (!id) return '—';
  return id.length > length ? id.slice(0, length) : id;
}

export function formatBytes(raw: string | number | null | undefined): string {
  if (raw === null || raw === undefined || raw === '') return '—';
  const bytes = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(bytes) || bytes < 0) return String(raw);
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatDuration(
  raw: string | number | null | undefined,
): string {
  if (raw === null || raw === undefined || raw === '') return '—';
  const ms = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(ms)) return String(raw);
  if (ms < 1000) return `${ms} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return iso;
  return new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

export function formatPercent(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return '—';
  }
  return `${(value * 100).toFixed(1)}%`;
}

export function defaultDeadlineIso(hoursFromNow = 2): string {
  return new Date(Date.now() + hoursFromNow * 3_600_000).toISOString();
}
