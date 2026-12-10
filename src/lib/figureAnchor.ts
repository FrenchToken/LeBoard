import type { FigureAnchor } from '../../shared/page-notes';

/*
 * #483 PR 3: figure anchors in a native Library document (the page script does the same in an Artifacts page's iframe).
 * A figure is a top-level <figure> or [data-mb-figure] in the reading. A click opens the bar on a real figure only: never
 * a plain table, never something smaller than 48 px on a side.
 */
export const FIGURE_SELECTOR = 'figure, [data-mb-figure]';
export const FIGURE_MIN = 48;
const CONTROL = 'a[href], button, input, select, textarea, label, summary, [role=button], [role=slider], [contenteditable=true]';

/** Same digest as the page script (server/page-notes-script.ts boardHash), so an anchor means the same in both readers. */
export function figureHash(text: string): string {
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h * 33) ^ text.charCodeAt(i)) >>> 0;
  return h.toString(36);
}
export function clickableFigure(tag: string, width: number, height: number): boolean {
  return tag.toLowerCase() !== 'table' && Math.min(width, height) >= FIGURE_MIN;
}
export interface FigureEntry { el: HTMLElement; id: string | null; hash: string; tag: string; label: string | null }

/** The reading's top-level figures, in order, each with its stable id and digest. */
export function figuresIn(root: HTMLElement): FigureEntry[] {
  const out: FigureEntry[] = [];
  for (const el of root.querySelectorAll<HTMLElement>(FIGURE_SELECTOR)) {
    if (el.parentElement?.closest(FIGURE_SELECTOR) || el.closest('[data-mb-ui]')) continue;
    const box = el.getBoundingClientRect();
    if (!box.width && !box.height) continue;
    const text = (el.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 500);
    const image = el.querySelector('img');
    const src = el.getAttribute('src') ?? image?.getAttribute('src') ?? '';
    const caption = el.querySelector('figcaption, caption')?.textContent ?? el.getAttribute('aria-label') ?? image?.getAttribute('alt') ?? el.getAttribute('title') ?? '';
    const label = caption.replace(/\s+/g, ' ').trim().slice(0, 200) || null;
    out.push({ el, id: el.getAttribute('data-mb-step') || el.id || null, hash: figureHash(`${el.tagName}|${text}|${src.slice(0, 300)}`), tag: el.tagName.toLowerCase(), label });
  }
  return out;
}
export function anchorOf(list: FigureEntry[], el: Element): FigureAnchor | null {
  const index = list.findIndex(item => item.el === el);
  if (index < 0) return null;
  const item = list[index];
  return { id: item.id, index, hash: item.hash, tag: item.tag.slice(0, 32), label: item.label };
}
/** The figure an anchor means: its id, then its place with the same digest, then its digest alone. A figure that is gone is not guessed. */
export function matchFigure(list: FigureEntry[], anchor: FigureAnchor): FigureEntry | null {
  if (anchor.id) { const byId = list.find(item => item.id === anchor.id); if (byId) return byId; }
  if (list[anchor.index]?.hash === anchor.hash) return list[anchor.index];
  return list.find(item => item.hash === anchor.hash) ?? null;
}
/** The figure he clicked, when the click may anchor one. A control inside it, a table, an icon: nothing. */
export function clickedFigure(root: HTMLElement, target: EventTarget | null): FigureEntry | null {
  const node = target as Element | null;
  if (!node || node.nodeType !== 1 || node.closest(CONTROL)) return null;
  const hit = node.closest<HTMLElement>(FIGURE_SELECTOR);
  if (!hit || !root.contains(hit)) return null;
  const list = figuresIn(root), top = list.find(item => item.el === hit || item.el.contains(hit));
  if (!top) return null;
  const box = top.el.getBoundingClientRect();
  return clickableFigure(top.tag, box.width, box.height) ? top : null;
}
