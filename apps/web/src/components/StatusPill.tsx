export type PillTone = 'pass' | 'warn' | 'fail' | 'info' | 'neutral';

export function toneForStatus(value: string | null | undefined): PillTone {
  switch (value) {
    case 'passed':
    case 'match':
    case 'ready':
    case 'READY':
    case 'completed':
    case 'ok':
      return 'pass';
    case 'mismatch':
    case 'warning':
    case 'waiting':
    case 'timed_out':
      return 'warn';
    case 'failed':
    case 'error':
    case 'cancelled':
      return 'fail';
    case 'running':
    case 'queued':
    case 'submitted':
      return 'info';
    default:
      return 'neutral';
  }
}

export function StatusPill({
  status,
  label,
}: {
  status: string | null | undefined;
  label?: string;
}) {
  const display = label ?? (status ? status.replaceAll('_', ' ') : '—');
  const tone = status ? toneForStatus(status) : 'neutral';
  return (
    <span className={`status-pill status-${tone}`}>
      <span className="status-dot" aria-hidden="true" />
      <span>{display}</span>
    </span>
  );
}
