import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode, type RefObject } from 'react';
import { COLUMN_RESIZED, COLUMN_SIZES, FOLD_MARGIN, columnBounds, columnStore, useColumnWidth, useFolded, type FoldableColumn } from '../lib/columns';
import { useViewportWidth } from '../lib/dockLayout';
import { observeInFrame } from '../lib/frameResize';
import { useRoute } from '../router';
import { useI18n } from '../i18n';
import { FoldButton } from './FoldButton';

export const COLUMN_SHORTCUT = 'Control+Shift+Y Meta+Shift+Y';

/** Keep each existing narrow layout's control in its original position. */
export function NarrowFoldButton(props: Parameters<typeof FoldButton>[0]) {
  return useViewportWidth() <= 860 ? <FoldButton {...props} /> : null;
}

export function toggleActiveColumn() {
  const button = document.querySelector<HTMLButtonElement>('.column-tools > button:not(:disabled)');
  button?.click();
}

/**
 * A drag follows the window, not the handle: page frames beside a column would
 * otherwise take the pointer and drop the drag. While it lasts, frames ignore
 * the pointer (`is-column-resizing`). It commits once, on release.
 */
export function ColumnResize({ column, width, min, max, onPreview, onCommit, right = false }: {
  column: FoldableColumn; width: number; min: number; max: number; right?: boolean;
  onPreview: (width: number | null) => void; onCommit: (width: number, drag: boolean) => void;
}) {
  const { t } = useI18n();
  const end = useRef<(() => void) | null>(null);
  const latest = useRef({ onPreview, onCommit });
  latest.current = { onPreview, onCommit };
  useEffect(() => () => end.current?.(), []);
  function key(event: KeyboardEvent) {
    const step = right ? -16 : 16;
    const next = event.key === 'ArrowLeft' ? width - step : event.key === 'ArrowRight' ? width + step
      : event.key === 'Home' ? min : event.key === 'End' ? max : null;
    if (next === null) return;
    event.preventDefault(); event.stopPropagation(); onCommit(Math.max(min, Math.min(max, next)), false);
  }
  function start(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || !event.isPrimary) return;
    event.preventDefault();
    end.current?.();
    // Capture too: the release then reaches this handle even over another element.
    try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* The window listeners still follow it. */ }
    const from = { x: event.clientX, width, id: event.pointerId };
    const value = (x: number) => from.width + (x - from.x) * (right ? -1 : 1);
    const move = (e: globalThis.PointerEvent) => { if (e.pointerId === from.id) latest.current.onPreview(value(e.clientX)); };
    const stop = (commit: boolean) => (e: globalThis.PointerEvent) => {
      if (e.pointerId !== from.id) return;
      finish();
      if (commit) latest.current.onCommit(value(e.clientX), true);
    };
    const up = stop(true), cancel = stop(false);
    const finish = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancel);
      document.documentElement.classList.remove('is-column-resizing');
      end.current = null;
      latest.current.onPreview(null);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancel);
    document.documentElement.classList.add('is-column-resizing');
    end.current = finish;
  }
  return <div role="separator" aria-orientation="vertical" tabIndex={0} className="column-resize" data-resize-column={column}
    aria-label={t.nav.fold.resize} aria-valuemin={min} aria-valuemax={max} aria-valuenow={width}
    title={t.nav.fold.resizeHint} onKeyDown={key} onDoubleClick={() => { end.current?.(); columnStore.resetWidth(column); }}
    onPointerDown={start} />;
}

/**
 * #425 (lost with #179 and #230): a column drawn by its own page grid (the Inbox list beside a card, the Agents rail)
 * keeps the shared drag handle: drag, keyboard, double-click to reset, the width remembered per column. The page puts
 * `--column-size` in its grid's first track, on the positioned element (`ref`) that holds the handle. Nothing shows at rest.
 *
 * `reserve` is the width the rest of the grid keeps at least (the conversation, or the question and its page). The
 * applied maximum is the grid's width minus `reserve`, measured again when the window, the navigation or the assistant
 * changes it. The saved width never changes: a wider window gives it back. With no room to grow, the column stays at its
 * minimum and shows no handle.
 */
export function useColumnResize(column: FoldableColumn, enabled: boolean, reserve: number) {
  const preferred = useColumnWidth(column);
  const [preview, setPreview] = useState<number | null>(null);
  const [available, setAvailable] = useState(Infinity);
  const [grid, setGrid] = useState<HTMLElement | null>(null);
  // The grid's width does not depend on this column. It is read on the next frame (src/lib/frameResize.ts).
  useLayoutEffect(() => {
    if (!grid) return;
    return observeInFrame([grid], () => {
      const style = getComputedStyle(grid), px = (value: string) => parseFloat(value) || 0;
      const inner = Math.floor(grid.clientWidth - px(style.paddingLeft) - px(style.paddingRight) - px(style.columnGap));
      setAvailable(old => old === inner ? old : inner);
    });
  }, [grid]);
  const { min, max: largest } = COLUMN_SIZES[column];
  const max = Math.min(largest, available - reserve);
  const room = max > min;
  const width = room ? Math.round(Math.max(min, Math.min(max, preview ?? preferred))) : min;
  const handle = enabled && room ? <ColumnResize column={column} width={width} min={min} max={max} onPreview={setPreview}
    onCommit={value => { columnStore.setWidth(column, Math.max(min, Math.min(max, value))); window.dispatchEvent(new Event(COLUMN_RESIZED)); }} /> : null;
  return { width, handle, ref: setGrid, style: { position: 'relative', '--column-size': `${width}px` } as CSSProperties };
}

/** The list stays mounted while folded, preserving searches, scroll and pending drafts. */
export function ColumnLayout({ column, side, children, className = '', right = false, elementRef, enabled = true }: {
  column: FoldableColumn; side: ReactNode; children: ReactNode; className?: string; right?: boolean; elementRef?: RefObject<HTMLDivElement | null>; enabled?: boolean;
}) {
  const ownRoot = useRef<HTMLDivElement>(null);
  const root = elementRef ?? ownRoot;
  const preferred = useColumnWidth(column);
  const choice = useFolded(column);
  const desktop = useViewportWidth() > 860 && enabled;
  const [available, setAvailable] = useState(Infinity);
  const [preview, setPreview] = useState<number | null>(null);
  useLayoutEffect(() => {
    const element = root.current;
    if (!element) return;
    const measure = () => setAvailable(element.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const bounds = columnBounds(column, preview ?? preferred, available);
  /*
   * No room beside the page (a narrow window with the assistant open): the column
   * stays reachable. Its button opens it over the page, as a drawer, until Escape,
   * a press outside it, or another page.
   */
  const [drawer, setDrawer] = useState(false);
  const overlay = desktop && bounds.forced && !choice && drawer;
  const folded = desktop && (choice || bounds.forced);
  // Re-render on every address change; only another page (path) closes the drawer, not a search in it.
  useRoute();
  const path = window.location.pathname;
  useEffect(() => { setDrawer(false); }, [path, bounds.forced]);
  useEffect(() => {
    if (!overlay) return;
    const outside = (event: Event) => {
      const target = event.target as Node;
      if (!root.current?.querySelector(':scope > .column-side')?.contains(target) && !root.current?.querySelector(':scope > .column-tools')?.contains(target)) setDrawer(false);
    };
    const escape = (event: globalThis.KeyboardEvent) => { if (event.key === 'Escape' && !event.defaultPrevented) { event.preventDefault(); setDrawer(false); } };
    // Focus moving into a page frame (another document) never reaches these listeners: close on blur too.
    const blur = () => setDrawer(false);
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('keydown', escape, true);
    window.addEventListener('blur', blur);
    return () => { document.removeEventListener('pointerdown', outside, true); document.removeEventListener('keydown', escape, true); window.removeEventListener('blur', blur); };
  }, [overlay, root]);
  useLayoutEffect(() => {
    // Only focus that was inside the column being hidden moves to its button; the page keeps its own (a note being typed).
    if (folded && !overlay && root.current?.querySelector(':scope > .column-side')?.contains(document.activeElement)) root.current.querySelector<HTMLButtonElement>('.column-tools > button')?.focus();
  }, [folded, overlay, root]);
  const id = `column-${column}`;
  const commit = (value: number, drag: boolean) => {
    if (drag && value <= bounds.min - FOLD_MARGIN) columnStore.dragWidth(column, value);
    else columnStore.setWidth(column, Math.max(bounds.min, Math.min(bounds.max, value)));
  };
  const drawerWidth = Math.max(0, Math.min(preferred, available - 48));
  const sideNode = <div key="side" className={`column-side${overlay ? ' is-drawer' : ''}`} id={id} hidden={folded && !overlay}
    style={overlay ? { width: drawerWidth } : undefined}>{side}</div>;
  const contentNode = <div key="content" className="column-content">{children}</div>;
  return <div ref={root} className={`column-layout ${className}`.trim()} data-column-layout={enabled ? column : undefined}
    data-column-folded={folded} data-column-drawer={overlay || undefined} data-column-right={right || undefined}
    style={{ '--column-size': `${folded ? 0 : bounds.width}px` } as CSSProperties}>
    {right ? contentNode : sideNode}
    {right ? sideNode : contentNode}
    {/* Covers the page, page frames included, so a press beside the drawer closes it. */}
    {overlay && <div className="column-backdrop" aria-hidden="true" onPointerDown={() => setDrawer(false)} />}
    {desktop && <div className="column-tools"><FoldButton column={column} controls={id} shortcut={COLUMN_SHORTCUT} shortcutLabel="Cmd/Ctrl+Shift+Y" folded={folded && !overlay}
      onToggle={bounds.forced ? () => {
        // One click opens it: a fold saved on a wider window is cleared and the drawer opens at once.
        if (choice) { columnStore.setFolded(column, false); setDrawer(true); } else setDrawer(open => !open);
      } : undefined} /></div>}
    {desktop && !folded && <ColumnResize column={column} {...bounds} right={right} onPreview={setPreview} onCommit={commit} />}
  </div>;
}
