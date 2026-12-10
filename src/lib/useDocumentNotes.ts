import { useEffect, useRef, type RefObject } from 'react';
import type { PageNotesState } from '../components/PageNotes';
import { indexText, rangeOf, selectorOf } from './textAnchor';
import { anchorOf, clickedFigure, figuresIn, matchFigure } from './figureAnchor';
import { FIGURE_SELECTION_EVENT, type FigureSelectionDetail } from '../components/DocumentFigure';

const HIGHLIGHTS = ['mb-note', 'mb-note-agent', 'mb-note-active', 'mb-note-agent-active'] as const;
const FIGURE_CLASS = 'board-note-figure', FIGURE_ACTIVE = 'board-note-figure--active';
const same = (a: Record<string, number>, b: Record<string, number>) => JSON.stringify(a) === JSON.stringify(b);

/** Paint ranges without changing React's text nodes. All positions use the document layout's origin. */
export function useDocumentNotes(state: PageNotesState, article: RefObject<HTMLElement | null>, layout: RefObject<HTMLDivElement | null>) {
  const latest = useRef(state); latest.current = state;
  const marks = JSON.stringify(state.frame.marks);
  useEffect(() => {
    const root = article.current, stage = layout.current;
    if (!root || !stage) return;
    const ranges = new Map<string, Range>();
    let animation = 0, timer: ReturnType<typeof setTimeout> | undefined;
    let lastTops: Record<string, number> = {}, lastMissing = '';
    // #483 PR 3: a figure he clicked stays the selection until the next click elsewhere. Only a Library document anchors figures.
    let clicked: HTMLElement | null = null;
    // #606: active text selection bridged from a sandboxed interactive figure iframe.
    let figureSelected: { figureEl: HTMLElement; clear?: () => void } | null = null;
    const figuresOn = () => latest.current.place.store === 'artifact';
    const paint = () => {
      animation = 0;
      const stageRect = stage.getBoundingClientRect();
      const index = indexText(root), origin = stageRect.top, originLeft = stageRect.left;
      const groups: Range[][] = HIGHLIGHTS.map(() => []);
      const tops: Record<string, number> = {}, ends: Record<string, number> = {}, lefts: Record<string, number> = {}, missing: string[] = [];
      ranges.clear();
      const figureList = figuresOn() ? figuresIn(root) : [], outlined = new Map<HTMLElement, boolean>();
      for (const mark of latest.current.frame.marks) {
        if (mark.figure) {
          const hit = matchFigure(figureList, mark.figure);
          if (!hit) { missing.push(mark.id); continue; }
          const box = hit.el.getBoundingClientRect();
          tops[mark.id] = Math.round(box.top - origin); ends[mark.id] = Math.round(box.bottom - origin); lefts[mark.id] = Math.round(box.left - originLeft);
          outlined.set(hit.el, Boolean(outlined.get(hit.el) || mark.active));
          continue;
        }
        const range = mark.selector ? rangeOf(index, mark.selector) : null;
        if (!range || !range.getClientRects().length) { missing.push(mark.id); continue; }
        ranges.set(mark.id, range);
        const rect = range.getBoundingClientRect();
        tops[mark.id] = Math.round(rect.top - origin);
        ends[mark.id] = Math.round(rect.bottom - origin);
        lefts[mark.id] = Math.round(rect.left - originLeft);
        groups[(mark.tone === 'agent' ? 1 : 0) + (mark.active ? 2 : 0)].push(range);
      }
      for (const el of root.querySelectorAll<HTMLElement>(`.${FIGURE_CLASS}`)) if (!outlined.has(el)) el.classList.remove(FIGURE_CLASS, FIGURE_ACTIVE);
      for (const [el, active] of outlined) {
        if (!el.classList.contains(FIGURE_CLASS)) el.classList.add(FIGURE_CLASS);
        if (el.classList.contains(FIGURE_ACTIVE) !== active) el.classList.toggle(FIGURE_ACTIVE, active);
      }
      if (CSS.highlights && typeof Highlight !== 'undefined') {
        HIGHLIGHTS.forEach((name, i) => CSS.highlights.set(name, new Highlight(...groups[i])));
      }
      if (!latest.current.reported || !same(tops, lastTops) || JSON.stringify(missing) !== lastMissing) {
        latest.current.frame.onTops(tops, missing);
        lastTops = tops; lastMissing = JSON.stringify(missing);
      }
      latest.current.setEnds(current => same(current, ends) ? current : ends);
      latest.current.setLefts(current => same(current, lefts) ? current : lefts);
      const draft = latest.current.draft;
      if (draft?.selector) {
        const range = rangeOf(index, draft.selector);
        if (range) {
          const top = Math.round(range.getBoundingClientRect().bottom - origin) + 8;
          latest.current.setDraft(current => current?.selector === draft.selector && current.top !== top ? { ...current, top } : current);
        }
      }
    };
    const later = () => { if (!animation) animation = requestAnimationFrame(paint); };
    const selection = () => {
      const selected = window.getSelection();
      const range = selected?.rangeCount ? selected.getRangeAt(0) : null;
      const selector = range ? selectorOf(root, range) : null;
      if (selector && range) {
        if (figureSelected) { figureSelected.clear?.(); figureSelected = null; }
        const rect = range.getBoundingClientRect(), box = stage.getBoundingClientRect();
        latest.current.frame.onSelection(selector, {
          top: rect.top - box.top, bottom: rect.bottom - box.top,
          left: Math.max(0, Math.min(rect.left - box.left, box.width - 220)), right: rect.right - box.left,
        });
        return;
      }
      if (figureSelected?.figureEl.isConnected && figuresOn()) return;
      figureSelected = null;
      if (clicked?.isConnected && figuresOn() && selected?.isCollapsed !== false) {
        const entry = anchorOf(figuresIn(root), clicked), box = clicked.getBoundingClientRect(), frame = stage.getBoundingClientRect();
        if (entry) { latest.current.frame.onSelection(null, { top: box.top - frame.top, bottom: box.bottom - frame.top, left: Math.max(0, Math.min(box.left - frame.left, frame.width - 220)), right: box.right - frame.left }, entry); return; }
      }
      latest.current.frame.onSelection(null, null);
    };
    const onFigureSelection = (event: Event) => {
      const detail = (event as CustomEvent<FigureSelectionDetail>).detail;
      if (!detail || !figuresOn()) return;
      if (!detail.part || !detail.rect) {
        if (figureSelected?.figureEl === detail.figureEl) {
          figureSelected = null;
          latest.current.frame.onSelection(null, null);
        }
        return;
      }
      const entry = anchorOf(figuresIn(root), detail.figureEl);
      if (!entry) return;
      const box = stage.getBoundingClientRect();
      clicked = null;
      figureSelected = { figureEl: detail.figureEl, clear: detail.clear };
      latest.current.frame.onSelection(null, {
        top: detail.rect.top - box.top,
        bottom: detail.rect.bottom - box.top,
        left: Math.max(0, detail.rect.left - box.left),
        right: detail.rect.right - box.left,
      }, { ...entry, part: detail.part, state: detail.state ?? null });
    };
    const selectLater = () => { clearTimeout(timer); timer = setTimeout(selection, 120); };
    const mouseDown = (event: MouseEvent) => {
      if (figureSelected && !figureSelected.figureEl.contains(event.target as Node)) {
        figureSelected.clear?.();
        figureSelected = null;
        latest.current.frame.onSelection(null, null);
      }
    };
    const down = (event: MouseEvent) => { clicked = figuresOn() && window.getSelection()?.isCollapsed !== false ? clickedFigure(root, event.target)?.el ?? null : null; };
    const click = (event: MouseEvent) => {
      if (!window.getSelection()?.isCollapsed || (event.target as Element)?.closest('a, button, input, textarea, select')) return;
      for (const mark of latest.current.frame.marks) {
        const hit = mark.figure && figuresOn() ? matchFigure(figuresIn(root), mark.figure) : null;
        if (hit?.el.contains(event.target as Node)) { clicked = null; latest.current.setSelection(null); latest.current.frame.onClick(mark.id); return; }
      }
      for (const [id, range] of ranges) {
        if ([...range.getClientRects()].some(rect => event.clientX >= rect.left && event.clientX <= rect.right && event.clientY >= rect.top && event.clientY <= rect.bottom)) {
          latest.current.setSelection(null); latest.current.frame.onClick(id); break;
        }
      }
    };
    const resize = new ResizeObserver(later);
    resize.observe(root); resize.observe(stage);
    const mutation = new MutationObserver(later);
    mutation.observe(root, { subtree: true, childList: true, characterData: true, attributes: true });
    root.addEventListener('mousedown', mouseDown);
    root.addEventListener('mouseup', down); root.addEventListener('mouseup', selectLater);
    root.addEventListener('keyup', selectLater);
    root.addEventListener('click', click);
    root.addEventListener(FIGURE_SELECTION_EVENT, onFigureSelection);
    document.addEventListener('selectionchange', selectLater);
    paint();
    return () => {
      clearTimeout(timer); cancelAnimationFrame(animation); resize.disconnect(); mutation.disconnect();
      root.removeEventListener('mousedown', mouseDown);
      root.removeEventListener('mouseup', down); root.removeEventListener('mouseup', selectLater); root.removeEventListener('keyup', selectLater); root.removeEventListener('click', click);
      root.removeEventListener(FIGURE_SELECTION_EVENT, onFigureSelection);
      document.removeEventListener('selectionchange', selectLater);
      if (CSS.highlights) HIGHLIGHTS.forEach(name => CSS.highlights.delete(name));
    };
  }, [article, layout, marks]);
}
