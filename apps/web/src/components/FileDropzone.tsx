import { Upload } from 'lucide-react';
import { useId, useState } from 'react';
import { formatBytes } from '../lib/format';

export function FileDropzone({
  accept,
  label,
  hint,
  file,
  onSelect,
}: {
  accept?: string;
  label: string;
  hint?: string;
  file: File | null;
  onSelect: (file: File | null) => void;
}) {
  const id = useId();
  const [dragging, setDragging] = useState(false);

  return (
    <div
      className={`dropzone${dragging ? ' dropzone-active' : ''}`}
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        const dropped = e.dataTransfer.files[0];
        if (dropped) onSelect(dropped);
      }}
    >
      <Upload
        size={18}
        strokeWidth={1.5}
        style={{ color: 'var(--ink-muted)' }}
      />
      <label
        htmlFor={id}
        style={{
          fontSize: 'var(--text-sm)',
          fontWeight: 500,
          color: 'var(--ink-primary)',
          cursor: 'pointer',
        }}
      >
        {file ? file.name : label}
      </label>
      <span className="field-hint">
        {file
          ? `${formatBytes(file.size)} · Click label to change file`
          : (hint ?? 'Drag and drop or click to choose a file')}
      </span>
      <input
        id={id}
        type="file"
        accept={accept}
        className="visually-hidden"
        onChange={(e) => onSelect(e.target.files?.[0] ?? null)}
      />
    </div>
  );
}
