import { Check, Copy } from 'lucide-react';
import { useState } from 'react';
import { shortId } from '../lib/format';

export function CopyableId({
  value,
  length = 8,
  title,
}: {
  value: string | null | undefined;
  length?: number;
  title?: string;
}) {
  const [copied, setCopied] = useState(false);

  if (!value) return <span style={{ color: 'var(--ink-muted)' }}>—</span>;

  async function handleCopy(e: React.MouseEvent) {
    e.stopPropagation();
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1400);
    } catch {
      // Clipboard API unavailable; ignore gracefully.
    }
  }

  return (
    <button
      type="button"
      className="mono-id"
      title={title ?? `Copy ${value}`}
      aria-label={`Copy ID ${value}`}
      onClick={handleCopy}
    >
      <span>{shortId(value, length)}</span>
      {copied ? (
        <Check size={11} strokeWidth={2} style={{ color: 'var(--pass-fg)' }} />
      ) : (
        <Copy size={11} strokeWidth={1.75} />
      )}
    </button>
  );
}
