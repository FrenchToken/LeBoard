import { useLayoutEffect, useRef, useState, type ComponentProps } from 'react';
import { morph } from '../lib/motion';

export function Toolbar({ className = '', ...props }: ComponentProps<'div'>) {
  return <div {...props} className={`system-toolbar ${className}`} />;
}

/** A sliding lens follows the actual labels, including a language or size change. */
export function Segmented<T extends string>({ label, value, options, onChange }: {
  label: string; value: T; options: readonly { value: T; label: string; badge?: number }[]; onChange: (value: T) => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const [lens, setLens] = useState({ width: 0, left: 0 });
  useLayoutEffect(() => {
    const node = root.current;
    if (!node) return;
    const measure = () => {
      const button = node.querySelector<HTMLButtonElement>('[aria-checked="true"]');
      if (button) setLens({ width: button.offsetWidth, left: button.offsetLeft });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [value, options]);
  return <div ref={root} className="system-segmented" role="radiogroup" aria-label={label}>
    <span className="system-segmented__lens" style={{ width: lens.width, transform: `translateX(${lens.left}px)` }} />
    {options.map((option, index) => <button key={option.value} type="button" role="radio" aria-checked={value === option.value}
      tabIndex={value === option.value ? 0 : -1} onClick={() => onChange(option.value)} onKeyDown={event => {
        const next = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? (index + 1) % options.length
          : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? (index + options.length - 1) % options.length
            : event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1 : null;
        if (next === null) return;
        event.preventDefault(); onChange(options[next].value);
        root.current?.querySelectorAll<HTMLButtonElement>('button')[next]?.focus();
      }}>{option.label}{option.badge !== undefined && option.badge > 0 && <span className="system-segmented__badge" aria-hidden="true">{option.badge}</span>}</button>)}
  </div>;
}

export function Card({ className = '', ...props }: ComponentProps<'article'>) {
  return <article {...props} className={`system-card ${className}`} />;
}

// Existing column controls own persisted widths, pointer capture and keyboard resizing.
export { ColumnLayout as Pane } from './ColumnLayout';

export { ActionMenu as Menu } from './ChatControls';
export { CommandPalette as CommandBar } from './CommandPalette';
export { Toasts as Toast } from './Toasts';
export { morph };
