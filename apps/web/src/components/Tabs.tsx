import { useRef } from 'react';

export interface TabItem<T extends string> {
  id: T;
  label: string;
  count?: number | undefined;
}

export function Tabs<T extends string>({
  items,
  activeId,
  onChange,
  label,
}: {
  items: Array<TabItem<T>>;
  activeId: T;
  onChange: (id: T) => void;
  label: string;
}) {
  const listRef = useRef<HTMLDivElement>(null);

  function handleKeyDown(e: React.KeyboardEvent, index: number) {
    let next = index;
    if (e.key === 'ArrowRight') next = (index + 1) % items.length;
    else if (e.key === 'ArrowLeft')
      next = (index - 1 + items.length) % items.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = items.length - 1;
    else return;
    e.preventDefault();
    const target = items[next];
    if (!target) return;
    onChange(target.id);
    const buttons =
      listRef.current?.querySelectorAll<HTMLButtonElement>(
        'button[role="tab"]',
      );
    buttons?.[next]?.focus();
  }

  return (
    <div ref={listRef} className="tablist" role="tablist" aria-label={label}>
      {items.map((item, idx) => {
        const selected = item.id === activeId;
        return (
          <button
            key={item.id}
            type="button"
            role="tab"
            className="tab-btn"
            aria-selected={selected}
            tabIndex={selected ? 0 : -1}
            onClick={() => onChange(item.id)}
            onKeyDown={(e) => handleKeyDown(e, idx)}
          >
            {item.label}
            {item.count !== undefined ? (
              <span
                className="num"
                style={{ marginInlineStart: 6, color: 'var(--ink-muted)' }}
              >
                {item.count}
              </span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}
