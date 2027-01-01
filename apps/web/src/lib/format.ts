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

export function slugifyKey(
  input: string,
  options?: { separator?: '-' | '_'; uppercase?: boolean; maxLength?: number },
): string {
  const sep = options?.separator ?? '-';
  const maxLength = options?.maxLength ?? 48;
  const cleaned = input
    .trim()
    .replace(/[^a-zA-Z0-9]+/g, sep)
    .replace(new RegExp(`^\\${sep}+|\\${sep}+$`, 'g'), '')
    .slice(0, maxLength);
  return options?.uppercase ? cleaned.toUpperCase() : cleaned.toLowerCase();
}

export function humanizeCategory(category: string): string {
  switch (category) {
    case 'text_mismatch':
      return 'Text difference';
    case 'page_count_mismatch':
      return 'Page count difference';
    case 'findings_truncated':
      return 'Additional differences omitted';
    default:
      return category.replaceAll('_', ' ');
  }
}

export function humanizeArtifactKind(kind: string): string {
  switch (kind) {
    case 'pdf':
      return 'PDF document';
    case 'report':
      return 'Comparison report';
    case 'screenshot':
      return 'Screenshot';
    case 'log':
      return 'Log file';
    case 'payload':
      return 'Data file';
    default:
      return 'Attachment';
  }
}

export function humanizeSetting(
  key: string,
  value: unknown,
): { label: string; value: string } {
  if (key === 'ignoreWhitespace') {
    return {
      label: 'Ignore whitespace',
      value: value ? 'Yes' : 'No',
    };
  }
  const label = key
    .replace(/([A-Z])/g, ' $1')
    .replaceAll('_', ' ')
    .trim()
    .replace(/^./, (c) => c.toUpperCase());
  if (typeof value === 'boolean') {
    return { label, value: value ? 'Yes' : 'No' };
  }
  return { label, value: String(value ?? '—') };
}

export interface ParsedDiffExcerpt {
  sequenceNo: number;
  pageNo: number | null;
  severity: 'info' | 'warning' | 'error';
  category: string;
  summary: string;
  expectedExcerpt?: string;
  actualExcerpt?: string;
  expectedPages?: number;
  actualPages?: number;
}

export function parseReportDiffs(rawJson: string): ParsedDiffExcerpt[] {
  try {
    const parsed = JSON.parse(rawJson) as { findings?: unknown };
    if (!Array.isArray(parsed.findings)) return [];
    const out: ParsedDiffExcerpt[] = [];
    for (let i = 0; i < parsed.findings.length; i += 1) {
      const f = parsed.findings[i] as Record<string, unknown> | null;
      if (!f || typeof f !== 'object') continue;
      const details =
        f['details'] && typeof f['details'] === 'object'
          ? (f['details'] as Record<string, unknown>)
          : null;
      const severityRaw = f['severity'];
      const severity: 'info' | 'warning' | 'error' =
        severityRaw === 'error' ||
        severityRaw === 'warning' ||
        severityRaw === 'info'
          ? severityRaw
          : 'info';
      const entry: ParsedDiffExcerpt = {
        sequenceNo:
          typeof f['sequenceNo'] === 'number' ? f['sequenceNo'] : i + 1,
        pageNo: typeof f['pageNo'] === 'number' ? f['pageNo'] : null,
        severity,
        category: String(f['category'] ?? 'difference'),
        summary: String(f['summary'] ?? ''),
      };
      if (details) {
        if (typeof details['expectedExcerpt'] === 'string') {
          entry.expectedExcerpt = details['expectedExcerpt'];
        }
        if (typeof details['actualExcerpt'] === 'string') {
          entry.actualExcerpt = details['actualExcerpt'];
        }
        if (typeof details['expectedPages'] === 'number') {
          entry.expectedPages = details['expectedPages'];
        }
        if (typeof details['actualPages'] === 'number') {
          entry.actualPages = details['actualPages'];
        }
      }
      out.push(entry);
    }
    return out;
  } catch {
    return [];
  }
}

export function humanizeOperation(operation: string): string {
  switch (operation) {
    case 'submit':
      return 'Request PDF';
    case 'poll':
      return 'Check status';
    case 'retrieve':
      return 'Download PDF';
    default:
      return operation.replaceAll('_', ' ');
  }
}

export function humanizeEvent(
  eventType: string,
  safeMetadata?: Record<string, unknown> | null,
): string {
  const verdict =
    typeof safeMetadata?.['verdict'] === 'string'
      ? safeMetadata['verdict']
      : undefined;
  const reason =
    typeof safeMetadata?.['reason'] === 'string'
      ? safeMetadata['reason']
      : undefined;
  const failureCode =
    typeof safeMetadata?.['failureCode'] === 'string'
      ? safeMetadata['failureCode']
      : undefined;

  switch (eventType) {
    case 'workflow.triggered':
      return 'Test run triggered';
    case 'document.submitted':
      return 'Document generation requested';
    case 'document.submit_retry':
      return 'Retrying document generation request';
    case 'document.waiting':
      return reason === 'source_unavailable'
        ? 'Waiting for document service to respond'
        : 'Waiting for generated PDF';
    case 'document.retrieved':
      return 'Generated PDF received';
    case 'comparison.started':
      return 'Comparing PDF against approved version';
    case 'comparison.completed':
      if (verdict === 'match') return 'Comparison finished — Matched';
      if (verdict === 'mismatch')
        return 'Comparison finished — Differences found';
      return 'Comparison finished';
    case 'comparison.failed':
      return failureCode
        ? `Comparison failed (${failureCode.replaceAll('_', ' ').toLowerCase()})`
        : 'Comparison failed';
    case 'comparison.timed_out':
      return 'Timed out waiting for generated PDF';
    default:
      return eventType.replaceAll('.', ' · ').replaceAll('_', ' ');
  }
}
