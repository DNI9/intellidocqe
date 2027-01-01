export type PillTone = 'pass' | 'warn' | 'fail' | 'info' | 'neutral';

export function toneForStatus(value: string | null | undefined): PillTone {
  switch (value) {
    case 'passed':
    case 'match':
    case 'ready':
    case 'READY':
    case 'completed':
    case 'success':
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

export function labelForStatus(value: string | null | undefined): string {
  switch (value) {
    case 'passed':
      return 'Passed';
    case 'failed':
      return 'Failed';
    case 'blocked':
      return 'Blocked';
    case 'skipped':
      return 'Skipped';
    case 'cancelled':
      return 'Cancelled';
    case 'running':
      return 'Running';
    case 'queued':
      return 'Queued';
    case 'waiting':
      return 'Waiting';
    case 'completed':
      return 'Done';
    case 'timed_out':
      return 'Timed out';
    case 'match':
      return 'Matched';
    case 'mismatch':
      return 'Differences found';
    case 'pending':
      return 'Pending';
    case 'submitted':
      return 'Requested';
    case 'ready':
    case 'READY':
      return 'Ready';
    case 'success':
      return 'Success';
    case 'ok':
      return 'Healthy';
    case 'error':
      return 'Issue';
    case 'warning':
      return 'Warning';
    case 'info':
      return 'Note';
    case 'unconfigured':
      return 'Not set up';
    default:
      return value ? value.replaceAll('_', ' ') : '—';
  }
}

export function StatusPill({
  status,
  label,
}: {
  status: string | null | undefined;
  label?: string;
}) {
  const display = label ?? labelForStatus(status);
  const tone = status ? toneForStatus(status) : 'neutral';
  return (
    <span className={`status-pill status-${tone}`}>
      <span className="status-dot" aria-hidden="true" />
      <span>{display}</span>
    </span>
  );
}
