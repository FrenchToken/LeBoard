import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { ColumnResize } from './ColumnLayout';
import { columnStore, COLUMN_SIZES, useColumnWidth } from '../lib/columns';
import { useViewportWidth } from '../lib/dockLayout';
import '../styles/reader-side-slot.css';

/**
 * A generic right slot. A future overlay can cover it without changing the page or its form.
 * `mode="deck"`: the slot holds one card at a time, fixed beside the screen; under 1200 px it docks as a bottom sheet.
 */
export function ReaderSideSlot({ children, side, label, mode, sideFirst = false }: { children: ReactNode; side: ReactNode; label: string; mode?: 'deck' | 'panel'; sideFirst?: boolean }) {
  const root = useRef<HTMLDivElement>(null);
  const wide = useViewportWidth() >= 1200;
  const preferred = useColumnWidth('reader');
  const [preview, setPreview] = useState<number | null>(null);
  const [available, setAvailable] = useState(0);
  useLayoutEffect(() => {
    const element = root.current;
    if (!element) return;
    const measure = () => setAvailable(element.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const min = Math.min(COLUMN_SIZES.reader.min, Math.max(240, available - 240));
  const max = Math.max(min, Math.min(COLUMN_SIZES.reader.max, available - 320));
  const width = Math.max(min, Math.min(max, preview ?? preferred));
  return <div ref={root} className="reader-side-slot" data-wide={wide} data-mode={mode} data-side-first={sideFirst || undefined} style={{ '--reader-side-width': `${width}px` } as CSSProperties}>
    <div className="reader-side-slot__page">{children}</div>
    <aside className="reader-side-slot__side" aria-label={label}>{side}</aside>
    {wide && <ColumnResize column="reader" width={width} min={min} max={max} right={!sideFirst} onPreview={setPreview}
      onCommit={value => columnStore.setWidth('reader', Math.max(min, Math.min(max, value)))} />}
  </div>;
}
