import type { StepState } from '../lib/pageSteps';
import { useEffect, useRef, useState } from 'react';
import { AppWindow } from 'lucide-react';
import { useI18n } from '../i18n';
import type { FigureAnchor, NoteSelector } from '../../shared/page-notes';
import type { ClickyElementContext } from '../../shared/leclicky';
import { setSelectedElementContext } from '../lib/leclickyBridge';
import type { ArtifactAnchor } from './ArtifactStatus';
import type { QuestionPart } from '../../shared/attention';
import { postPartChoice, type LivePartAction } from '../lib/liveParts';
import { ARRIVAL_GAP, arrivalScroll } from '../lib/questionDeck';
import { navigate } from '../router';
import '../styles/pages.css';
import { usePageOutline } from './PageOutline';
import type { PageHeading } from '../../shared/page-outline';
import type { PageVersion } from '../../shared/pages';
import { useFrameViews } from '../lib/conceptViews';
import { COLUMN_RESIZED } from '../lib/columns';

/** The board's resolved theme; the content server resolves the framed page's prefers-color-scheme to it. */
export function useBoardTheme(): 'light' | 'dark' {
  const read = (): 'light' | 'dark' => (document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light');
  const [theme, setTheme] = useState(read);
  useEffect(() => {
    const observer = new MutationObserver(() => setTheme(read()));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => observer.disconnect();
  }, []);
  return theme;
}

/**
 * #398 (fourth Sol pass): a sanity bound on what a page may report, not a size limit. It was 40 000 px: a 40 810 px
 * page was cut at 40 000, and the Board's card under it was drawn over the page's end. A page taller than this bound
 * scrolls inside its frame from there, and a step card past the frame's end goes under the page instead.
 */
const MAX_HEIGHT = 2_000_000;

/** A highlight the page draws: `tone` colours Owner's and the agents' notes apart. */
/** #491: the chip drawn in the page after the passage of a « Change it now » thread. `action`: what a click does (show the new version, or open the thread's fold). */
export interface FrameChip { state: string; text: string; action: 'show' | 'open' | null }
export type FrameMark = { id: string; tone: 'owner' | 'agent'; active: boolean; chip?: FrameChip } & ({ selector: NoteSelector; figure?: never } | { figure: FigureAnchor; selector?: never });
export interface FrameRect { top: number; bottom: number; left: number; right: number }
export interface FrameNotes {
  marks: FrameMark[];
  /** #483: `figure` when he clicked a figure, image, table or slide (or selected text inside a drawing). */
  onSelection: (selection: NoteSelector | null, rect: FrameRect | null, figure?: FigureAnchor | null, element?: ClickyElementContext | null) => void;
  /** Each drawn highlight's top (and optional bottom/left) in the page; `missing` are notes whose passage this version does not have. */
  onTops: (tops: Record<string, number>, missing: string[], hidden?: Record<string, string>, ends?: Record<string, number>, lefts?: Record<string, number>) => void;
  onClick: (id: string) => void;
  onChip?: (id: string, action: 'show' | 'open') => void;
}

/**
 * One agent HTML page, sandboxed on the content origin, as tall as its
 * content (the page reports its height). `minHeight` reserves space while loading.
 */
/** An answer to a figure's prediction (figure@2), as the page reports it. */
export interface FramePractice { figure: string; questionHash: string; question: string; options: string[]; chosen: number[]; correct: boolean; hints: number; revealed: boolean; why?: string }

/** "Not understood well: where?" (components/PageEnd.tsx): while `active`, one click on the page reports the passage. */
export interface FramePick { active: boolean; onPick: (selection: NoteSelector, block: string | null) => void; onCancel: () => void }

/** Fired on the frame element, bubbling, when he first clicks or types inside the page. */
export const PAGE_INTERACTED = 'mb:page-interacted';

export function PageFrame({ src, title, minHeight, slots, onSlots, notes, onPractice, pick, anchor, live, stepState, inboxFocus, scale = 1, fitWidth = false, fill = null, doc = null, views = null, resume = null }: {
  /** #450 « Reprendre ici »: a new serial asks the page for the top of section `id` and scrolls the view there. */
  resume?: { id: string; serial: number } | null;
  /** #409: the shown page and version: its declared regions, reached, are recorded as views (src/lib/conceptViews.ts). */
  views?: { pageId: string; version: PageVersion } | null;
  /**
   * #312: the page is shown as a Board document. The frame is as tall as its page and the Board's view scrolls it;
   * `viewTop` gives the screen y where the visible area starts (under the Board's sticky bar). The frame tells the page
   * which part of it is visible (server/page-view-script.ts), so its sticky table of contents and its scroll-spy work.
   * #398: `aimTop` gives the screen y of the bar's bottom once the scroll is over (a bar that sticks during the scroll
   * ends higher than its bottom is now). A section the page asks for lands ARRIVAL_GAP under it, as in the reader and
   * the Inbox pane. Without `aimTop`, `viewTop` is used.
   */
  doc?: { viewTop: () => number; aimTop?: () => number } | null;
  /** #306: a fixed height in px. The page scrolls inside the frame (its own `position: sticky` works); its reported height is ignored. */
  fill?: number | null;
  /** The frame is at least as wide as the page's content (a 1440 px mock-up stays whole): its container scrolls sideways. */
  fitWidth?: boolean;
  /** The frame is drawn scaled by its container (Inbox page pane): page positions are multiplied by it. */
  scale?: number;
  /** Inbox shows one authored step; null restores the whole page. */
  inboxFocus?: string | null;
  src: string; title: string; minHeight?: string;
  stepState?: { steps: StepState[]; show: string; answered: string; earlier: string; fresh: string; inbox: boolean };
  /** Room to keep after a step (`id`) for the Board's question cards; the page reports each slot's top through `onSlots`. */
  slots?: { id: string; height: number }[]; onSlots?: (tops: Record<string, number>) => void;
  /** Highlights to draw on the page, and what the page reports about selections and highlights. */
  notes?: FrameNotes;
  /** Called once per answered prediction; the Board records it for the Tutor. */
  onPractice?: (practice: FramePractice) => void;
  pick?: FramePick;
  /** A status row's feature anchor (#70): the page scrolls to that passage. */
  anchor?: ArtifactAnchor | null;
  live?: { parts: QuestionPart[]; action: LivePartAction | null; onTop: (partId: string, top: number | null) => void;
    /** Drafted choices to show again each time the page loads (a reload, a theme change). */
    restore?: { partId: string; optionId: string }[];
    /** His click on the page's own answer control (`data-mb-choice="part=option"`): the card records the same answer. */
    onChoose?: (partId: string, optionId: string) => void;
    /** Where a centred step may sit, in viewport coordinates: the reader minus a bottom sheet. */
    free?: () => { top: number; bottom: number } | null };
}) {
  const theme = useBoardTheme();
  const frame = useRef<HTMLIFrameElement>(null);
  const outline = usePageOutline();
  const outlineRef = useRef(outline); outlineRef.current = outline;
  const headings = useRef<PageHeading[]>([]);
  function postOutlineViewport() {
    const element = frame.current;
    if (!element || !outlineRef.current) return;
    let scroll = element.parentElement;
    while (scroll && (!/(auto|scroll)/.test(getComputedStyle(scroll).overflowY) || scroll.scrollHeight <= scroll.clientHeight + 1)) scroll = scroll.parentElement;
    element.contentWindow?.postMessage({ type: 'master-board:outline-viewport', top: Math.max(0, (scroll?.getBoundingClientRect().top ?? 0) - element.getBoundingClientRect().top + 16) }, '*');
  }
  useEffect(() => {
    if (!outline) return;
    outline.bind(id => frame.current?.contentWindow?.postMessage({ type: 'master-board:scroll-to', id }, '*'));
    const update = () => postOutlineViewport();
    window.addEventListener('scroll', update, true); window.addEventListener('resize', update);
    return () => { outline.bind(null); window.removeEventListener('scroll', update, true); window.removeEventListener('resize', update); };
  }, [outline]);
  const [height, setHeight] = useState<number | null>(null);
  const [width, setWidth] = useState<number | null>(null);
  // A wider container lets a responsive page shrink back: forget the old width so the page measures itself again.
  useEffect(() => {
    const box = frame.current?.parentElement;
    if (!fitWidth || !box) return;
    let last = box.clientWidth;
    const watch = new ResizeObserver(() => { if (Math.abs(box.clientWidth - last) < 1) return; last = box.clientWidth; latest.current.width = null; setWidth(null); });
    watch.observe(box); return () => watch.disconnect();
  }, [fitWidth]);
  const scaleRef = useRef(scale); scaleRef.current = scale;
  const docRef = useRef(doc); docRef.current = doc;
  /** #312: the visible part of the page, in the page's own coordinates. */
  function postView() {
    const element = frame.current, view = docRef.current;
    if (!element || !view || !latest.current.ready) return;
    const scroll = scrollerOf(element);
    const bottom = scroll ? scroll.getBoundingClientRect().top + scroll.clientTop + scroll.clientHeight : window.innerHeight;
    const top = view.viewTop();
    element.contentWindow?.postMessage({ type: 'master-board:view', top: top - element.getBoundingClientRect().top, height: Math.max(1, bottom - top) }, '*');
  }
  /**
   * #312: the page asked for its y `top` to sit under the bar (a "#section" link, scrollIntoView, scrollTo), or
   * (#398) to move its view by `by` px (scrollBy: exactly that move, nothing added).
   * #398: `section`: a section lands ARRIVAL_GAP under the bar, as in the reader and the Inbox pane; a position asked
   * by scrollTo gets no gap. `follow`: the page asks again because its target moved (a picture loaded above it). The
   * Board follows only while he has not scrolled the view himself since the request (see `aiming`).
   */
  /**
   * #398: a page's scroll request comes from his gesture: the page's gesture message (his click or key in it, sent by
   * server/page-view-script.ts) is under 1 s old, he did nothing on the Board since (wheel, touch, key, pointer), and the
   * Board's window has transient user activation (a real click or key, in the Board or in a child frame; page code
   * cannot fake it). The Board never moves his focus to check this: typing in a page never loses a letter.
   * Known limit (docs/agent-pages.md): page code that forges the gesture message, while he has activation, can scroll
   * its own frame within 1 s of forging. The move is clamped to the frame, and his next input on the Board revokes it
   * and stops a smooth scroll. Pages are written by our agents; a forged gesture is an authoring defect.
   */
  const pageGesture = useRef(-Infinity);
  const fromHim = () => (navigator as Navigator & { userActivation?: { isActive: boolean } }).userActivation?.isActive === true
    && performance.now() - pageGesture.current <= GESTURE_MS && pageGesture.current > boardInput.at;
  /** #398: until when a smooth scroll the Board started for a page may still run (his input on the Board stops it). */
  const smoothUntil = useRef(0);
  const aiming = useRef<{ his: boolean; section?: { top: number; section: boolean }; until?: number; id?: number } | null>(null);
  function scrollView(request: { top: number; section: boolean; follow: boolean; aim?: number } | { by: number; smooth: boolean }) {
    const element = frame.current, view = docRef.current;
    if (!element || !view) return;
    const follow = 'top' in request && request.follow;
    // A follow moves the view only for the target of the request the Board obeyed, while that watch lasts (#398).
    if (follow && (!aiming.current || aiming.current.his || aiming.current.id !== request.aim || performance.now() > (aiming.current.until ?? 0))) return;
    if (!follow) aiming.current = { his: false, ...('top' in request ? { section: { top: request.top, section: request.section }, until: performance.now() + 2000, id: request.aim } : {}) };
    else if (aiming.current && 'top' in request) aiming.current.section = { top: request.top, section: request.section };
    const scroll = scrollerOf(element);
    const from = scroll ? scroll.scrollTop : window.scrollY;
    // A relative scroll asked at once moves at once, by the browser's own scrollBy: the value stays as the page gave it
    // and the browser rounds once, as for a native scrollBy. The position it lands on is noted as the Board's.
    const under = (view.aimTop ?? view.viewTop)();
    // A smooth one uses the browser's own smooth scroll, so a small move is the browser's (#398).
    if ('by' in request) {
      const g = viewGlide.current, pos = () => (scroll ? scroll.scrollTop : window.scrollY);
      const d = within(element, scroll, request.by, under), behavior: ScrollBehavior = request.smooth ? 'smooth' : 'instant';
      cancelAnimationFrame(g.raf); g.raf = 0;
      if (!d) return;
      if (scroll) scroll.scrollBy({ top: d, behavior }); else window.scrollBy({ top: d, behavior });
      if (request.smooth) smoothUntil.current = performance.now() + 2000;
      else if (pos() !== from) { g.at = pos(); g.wrote = true; }
      return;
    }
    const to = from + within(element, scroll, element.getBoundingClientRect().top + request.top - under - (request.section ? ARRIVAL_GAP : 0), under);
    if (Math.abs(to - from) >= 1) glideView(scroll, from, to);
  }
  /**
   * #398: the Home tab's own 300 ms glide (reduced motion jumps). It notes each position it writes and whether the
   * write moved the view, so the scroll event that follows is known as the Board's; any other position is his.
   */
  const viewGlide = useRef({ raf: 0, wrote: false, at: null as number | null });
  /**
   * #398: stops what the Board is moving for a page: Home's glide, and a smooth scroll it started (its current position
   * is written at once). Runs before a new frame or document drops the page's gesture and follow, so a scroll asked by
   * the old one never runs on.
   */
  function stopMotion() {
    const g = viewGlide.current;
    cancelAnimationFrame(g.raf); g.raf = 0;
    if (performance.now() < smoothUntil.current) {
      const scroll = frame.current ? scrollerOf(frame.current) : null;
      if (scroll) scroll.scrollTo({ top: scroll.scrollTop, behavior: 'instant' }); else window.scrollTo({ top: window.scrollY, behavior: 'instant' });
    }
    smoothUntil.current = 0;
  }
  function glideView(scroll: HTMLElement | null, from: number, to: number) {
    const g = viewGlide.current, pos = () => (scroll ? scroll.scrollTop : window.scrollY);
    cancelAnimationFrame(g.raf); g.raf = 0;
    const set = (value: number) => {
      const before = pos();
      if (scroll) scroll.scrollTop = value; else window.scrollTo(0, value);
      g.at = pos();
      if (g.at !== before) g.wrote = true;
    };
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) { set(to); return; }
    const start = performance.now();
    const step = (now: number) => {
      const t = Math.min(1, (now - start) / 300);
      set(from + (to - from) * (1 - Math.pow(1 - t, 3)));
      g.raf = t < 1 ? requestAnimationFrame(step) : 0;
    };
    g.raf = requestAnimationFrame(step);
  }
  // #398: the frame took its new height (the page grew): a section being followed is aimed again. The move is clamped to
  // the frame's extent, and a page's request can come before the frame's new height; this lets it reach its place.
  useEffect(() => {
    const aim = aiming.current;
    if (!aim || aim.his || !aim.section || performance.now() > (aim.until ?? 0)) return;
    scrollView({ ...aim.section, follow: true, aim: aim.id });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [height]);
  const openViews = useFrameViews(frame, views, src, scale);
  const openViewsRef = useRef(openViews); openViewsRef.current = openViews;
  const latest = useRef({ slots, onSlots, notes, onPractice, pick, anchor, live, stepState, ready: false, posted: -1, scrolled: -1, centred: -1, resized: -1, restored: false, height: null as number | null, width: null as number | null });
  latest.current.live = live;
  function scrollToTop(top: number) {
    const element = frame.current;
    if (!element) return;
    let scroll = element.parentElement;
    while (scroll && (!/(auto|scroll)/.test(getComputedStyle(scroll).overflowY) || scroll.scrollHeight <= scroll.clientHeight + 1)) scroll = scroll.parentElement;
    const offset = element.getBoundingClientRect().top + top * scaleRef.current;
    if (scroll) scroll.scrollBy({ top: offset - scroll.getBoundingClientRect().top - 16 });
    else window.scrollBy({ top: offset - 16 });
  }
  function postSteps() {
    if (!latest.current.ready) return;
    for (const part of latest.current.live?.parts ?? []) {
      const action = latest.current.live?.action;
      frame.current?.contentWindow?.postMessage({ type: 'master-board:step-top', partId: part.id, step: part.step,
        serial: action?.partId === part.id ? action.serial : undefined }, '*');
    }
  }
  function postLive() {
    if (!latest.current.ready) return;
    const live = latest.current.live;
    const choose = (partId: string, optionId?: string) => {
      const part = live?.parts.find(part => part.id === partId);
      const option = part?.options?.find(option => option.id === optionId);
      if (part && option) postPartChoice(frame.current?.contentWindow, part, option);
    };
    // A fresh page shows its defaults: put the drafted choices back once, before the action's own choice.
    if (!latest.current.restored && live?.restore?.length) {
      latest.current.restored = true;
      for (const choice of live.restore) choose(choice.partId, choice.optionId);
    }
    const action = live?.action;
    if (action && action.serial !== latest.current.posted) {
      latest.current.posted = action.serial;
      choose(action.partId, action.optionId);
      if (action.center) frame.current?.contentWindow?.postMessage({ type: 'master-board:scroll-to', partId: action.partId, step: action.step, serial: action.serial, outline: action.outline === true }, '*');
    }
    postSteps();
  }
  /** Puts a step's box in the middle of the free reader, in 300 ms (at once with reduced motion). */
  function centre(box: { top: number; height: number; left?: number; width?: number; intro?: number | null; prev?: number | null; lines?: [number, number][] }) {
    const element = frame.current;
    if (!element) return;
    let scroll = element.parentElement;
    while (scroll && !/(auto|scroll)/.test(getComputedStyle(scroll).overflowY)) scroll = scroll.parentElement;
    const viewport = scroll ? scroll.getBoundingClientRect() : { top: 0, bottom: window.innerHeight };
    const free = latest.current.live?.free?.() ?? { top: viewport.top, bottom: viewport.bottom };
    const from = scroll ? scroll.scrollTop : window.scrollY;
    const k = scaleRef.current;
    const to = arrivalScroll(box, k, element.getBoundingClientRect().top, free, from);
    glide(scroll, from, to);
    // A page wider than its pane: the region is centred sideways too, or starts at the left edge when it is wider than the pane.
    if (scroll && box.left !== undefined && box.width !== undefined && scroll.scrollWidth > scroll.clientWidth + 1) {
      const x = element.getBoundingClientRect().left - scroll.getBoundingClientRect().left + scroll.scrollLeft + box.left * k;
      const w = box.width * k;
      scroll.scrollLeft = w + 32 > scroll.clientWidth ? x - 16 : x + w / 2 - scroll.clientWidth / 2;
    }
    settle(box, scroll, element);
  }
  /**
   * The step can still move after it is centred: content above the page changes height (the Contents
   * button appears), or the page itself grows as its pictures load. For 5 s, either one centres the
   * step again. His own scroll (wheel, touch, keys) ends the watch.
   */
  const settling = useRef<{ timer: number; stop: () => void; grew: () => void } | null>(null);
  function settle(box: { top: number; height: number }, scroll: HTMLElement | null, element: HTMLIFrameElement) {
    settling.current?.stop();
    const offset = () => element.getBoundingClientRect().top + (scroll ? scroll.scrollTop - scroll.getBoundingClientRect().top : window.scrollY);
    const start = offset(), until = performance.now() + 5000;
    const target = scroll ?? window;
    if (!gliding.has(target)) boardScroll.set(target, scroll ? scroll.scrollTop : window.scrollY);
    // Wheel, touch and keys inside the page never reach the reader, but they scroll it:
    // any reader scroll the Board did not make itself is his, and ends the watch.
    const onScroll = () => {
      if (gliding.has(target)) return;
      const mine = boardScroll.get(target);
      if (mine === undefined || Math.abs((scroll ? scroll.scrollTop : window.scrollY) - mine) > 2) stop();
    };
    const stop = () => {
      window.clearInterval(timer);
      for (const type of ['wheel', 'touchstart', 'keydown'] as const) target.removeEventListener(type, stop);
      target.removeEventListener('scroll', onScroll);
      settling.current = null;
    };
    const timer = window.setInterval(() => {
      if (performance.now() > until || !element.isConnected) { stop(); return; }
      if (Math.abs(offset() - start) > 1) { stop(); centre(box); }
    }, 100);
    // The page grew: ask it again where the step is now. Its reply centres the step again.
    const grew = () => {
      const action = latest.current.live?.action;
      if (!action?.center || performance.now() > until) return;
      latest.current.centred = -1;
      element.contentWindow?.postMessage({ type: 'master-board:scroll-to', partId: action.partId, step: action.step, serial: action.serial, outline: action.outline === true }, '*');
    };
    for (const type of ['wheel', 'touchstart', 'keydown'] as const) target.addEventListener(type, stop, { passive: true });
    target.addEventListener('scroll', onScroll, { passive: true });
    settling.current = { timer, stop, grew };
  }
  useEffect(() => () => settling.current?.stop(), []);
  // #425: a drag of the column beside the page (the Inbox list) changes the page's width, so the page reflows and the
  // current step's region can leave the middle. After the drag, ask the page again where the step is; its reply centres it.
  useEffect(() => {
    const again = () => requestAnimationFrame(() => requestAnimationFrame(() => {
      const action = latest.current.live?.action, element = frame.current;
      if (!action?.center || !element?.isConnected) return;
      // The resize is not his scroll: centre even after an option click (keepVisible), whose region may still be in view.
      latest.current.centred = -1; latest.current.resized = action.serial;
      element.contentWindow?.postMessage({ type: 'master-board:scroll-to', partId: action.partId, step: action.step, serial: action.serial, outline: action.outline === true }, '*');
    }));
    window.addEventListener(COLUMN_RESIZED, again);
    return () => window.removeEventListener(COLUMN_RESIZED, again);
  }, []);
  latest.current.stepState = stepState;
  const focusRef = useRef(inboxFocus); focusRef.current = inboxFocus;
  const postFocus = () => { if (focusRef.current !== undefined) frame.current?.contentWindow?.postMessage({ type: 'master-board:inbox-focus', step: focusRef.current }, '*'); };
  useEffect(postFocus, [inboxFocus]);
  const postStepState = () => { postFocus(); if (latest.current.ready && latest.current.stepState) frame.current?.contentWindow?.postMessage({ type: 'master-board:step-state', ...latest.current.stepState }, '*'); };
  useEffect(postStepState, [JSON.stringify(stepState)]);
  latest.current.anchor = anchor;
  const postAnchor = () => { if (latest.current.ready && latest.current.anchor) frame.current?.contentWindow?.postMessage({ type: 'master-board:anchor', ...latest.current.anchor }, '*'); };
  latest.current.slots = slots; latest.current.onSlots = onSlots; latest.current.notes = notes; latest.current.onPractice = onPractice; latest.current.pick = pick;
  const postPick = () => { if (latest.current.ready && latest.current.pick) frame.current?.contentWindow?.postMessage({ type: 'master-board:pick', on: latest.current.pick.active }, '*'); };
  const post = () => { if (latest.current.ready && latest.current.slots?.length) frame.current?.contentWindow?.postMessage({ type: 'master-board:slots', slots: latest.current.slots }, '*'); };
  const postNotes = () => { if (latest.current.ready && latest.current.notes) frame.current?.contentWindow?.postMessage({ type: 'master-board:notes', notes: latest.current.notes.marks }, '*'); };
  useEffect(() => {
    function receive(event: MessageEvent) {
      if (event.source !== frame.current?.contentWindow) return;
      if (event.data?.type === 'master-board:view-scroll') {
        const top = Number(event.data.top), by = Number(event.data.by), smooth = event.data.smooth === true;
        // #398: the page moves the Board's view only as the direct result of his gesture in it (see `fromHim`). A timer
        // alone moves nothing. Only a section can be followed (Home), and only the one the Board obeyed (`scrollView`).
        const follow = event.data.follow === true;
        if (follow ? event.data.by !== undefined : !fromHim()) return;
        // #398: a relative scroll moves the view by exactly that much, in every place a page shows: the Home tab, and a
        // frame as tall as its page (the reader, the Inbox pane), which cannot scroll itself.
        if (event.data.by !== undefined) {
          if (!Number.isFinite(by) || Math.abs(by) > MAX_HEIGHT) return;
          if (docRef.current) scrollView({ by, smooth });
          else if (frame.current) {
            const scroll = scrollerOf(frame.current), d = within(frame.current, scroll, by * scaleRef.current, null);
            const move = { top: d, behavior: (smooth ? 'smooth' : 'instant') as ScrollBehavior };
            if (d) { if (scroll) scroll.scrollBy(move); else window.scrollBy(move); if (smooth) smoothUntil.current = performance.now() + 2000; }
          }
          return;
        }
        if (!docRef.current) return;
        if (Number.isFinite(top) && top >= 0 && top <= MAX_HEIGHT) scrollView({ top, section: event.data.section === true, follow, aim: Number(event.data.aim) || 0 });
        return;
      }
      if (event.data?.type === 'master-board:outline') {
        if (!Array.isArray(event.data.items)) return;
        const items = event.data.items.slice(0, 200).filter((item: PageHeading) => item && typeof item.id === 'string' && item.id.length <= 500
          && [1, 2, 3].includes(item.level) && typeof item.text === 'string' && item.text.length <= 300 && Number.isFinite(item.top) && item.top >= 0 && item.top <= MAX_HEIGHT
          && Array.isArray(item.anchors) && item.anchors.length <= 20 && item.anchors.every(id => typeof id === 'string' && id.length <= 500));
        headings.current = items;
        outlineRef.current?.report(items); postOutlineViewport(); return;
      }
      if (event.data?.type === 'master-board:outline-active') {
        if (headings.current.some(item => item.id === event.data.id)) outlineRef.current?.active(event.data.id);
        return;
      }
      // #450: the answer to « Reprendre ici », for the serial last asked: the same landing as a section link.
      if (event.data?.type === 'master-board:resume-top') {
        const { top, serial } = event.data, asked = resumeRef.current;
        if (!asked || serial !== asked.serial || typeof top !== 'number' || !Number.isFinite(top) || top < 0 || top > MAX_HEIGHT) return;
        if (docRef.current) scrollView({ top, section: true, follow: false }); else scrollToTop(top);
        return;
      }
      if (event.data?.type === 'master-board:outline-target') {
        const { id, top } = event.data;
        if (headings.current.some(item => item.id === id || item.anchors.includes(id)) && Number.isFinite(top) && top >= 0 && top <= MAX_HEIGHT) scrollToTop(top);
        return;
      }
      if (event.data?.type === 'master-board:clicky-rect' && event.data.ok === true) {
        // leclickyBridge (`mbc-*`) owns scrolling & Ghost Cursor placement; never double-scroll or yank visible marks.
        if (event.data.alreadyVisible === true || (typeof event.data.token === 'string' && event.data.token.startsWith('mbc-'))) {
          return;
        }
        const top = Number(event.data.top);
        if (Number.isFinite(top) && top >= 0 && top <= MAX_HEIGHT) {
          const aim = Math.max(0, top - 120);
          if (docRef.current) scrollView({ top: aim, section: true, follow: false });
          else scrollToTop(aim);
        }
        return;
      }
      // His click or key in the page opens 1 s for its requests; his wheel or touch in the page closes it.
      if (event.data?.type === 'master-board:gesture') {
        if (event.data.end !== true) { pageGesture.current = performance.now(); return; }
        pageGesture.current = -Infinity;
        // A new document in the frame (a reload): no gesture and no follow carry over from the one before.
        if (event.data.fresh === true) { stopMotion(); aiming.current = null; }
        return;
      }
      // #398: a page's own explanation-top (a step it opened, « reveal ») follows the same rule as any page request: his
      // gesture in the page, within the frame. The Board's own arrival on a card's step goes through step-top, not here.
      if (event.data?.type === 'master-board:explanation-top') {
        const top = event.data.top, element = frame.current;
        if (!element || typeof top !== 'number' || !Number.isFinite(top) || top < 0 || top >= MAX_HEIGHT || !fromHim()) return;
        const scroll = scrollerOf(element);
        const d = within(element, scroll, element.getBoundingClientRect().top + top * scaleRef.current - (scroll ? scroll.getBoundingClientRect().top : 0) - ARRIVAL_GAP, null);
        if (d) { if (scroll) scroll.scrollBy({ top: d }); else window.scrollBy({ top: d }); }
        return;
      }
      if (event.data?.type === 'master-board:page-choice') {
        const { partId, optionId } = event.data;
        // The browser proves his click (user activation), as for view-scroll: a page script that posts this message with no click selects nothing.
        if (fromHim() && typeof partId === 'string' && typeof optionId === 'string' && partId.length <= 80 && optionId.length <= 80) latest.current.live?.onChoose?.(partId, optionId);
        return;
      }
      if (event.data?.type === 'master-board:step-top') {
        const { partId, top, serial } = event.data;
        if (!latest.current.live?.parts.some(part => part.id === partId)) return;
        if (top !== null && (typeof top !== 'number' || !Number.isFinite(top) || top < 0 || top > MAX_HEIGHT)) return;
        latest.current.live.onTop(partId, top);
        const action = latest.current.live.action;
        if (top !== null && action && action.partId === partId && action.serial === serial && serial !== latest.current.scrolled) {
          latest.current.scrolled = serial;
          if (action.scroll !== false) scrollToTop(top);
        }
        return;
      }
      if (event.data?.type === 'master-board:step-box') {
        const { partId, top, height, serial } = event.data;
        const action = latest.current.live?.action;
        if (!action?.center || action.partId !== partId || action.serial !== serial || serial === latest.current.centred) return;
        if (typeof top !== 'number' || !Number.isFinite(top) || top < 0 || top > MAX_HEIGHT) return;
        if (typeof height !== 'number' || !Number.isFinite(height) || height < 0 || height > MAX_HEIGHT) return;
        latest.current.centred = serial;
        const { left, width } = event.data;
        const resized = latest.current.resized === serial; latest.current.resized = -1;
        if (action.keepVisible && !resized && inView({ top, height }, frame.current)) return;
        const side = typeof left === 'number' && Number.isFinite(left) && left >= -MAX_HEIGHT && left <= MAX_HEIGHT && typeof width === 'number' && Number.isFinite(width) && width >= 0 && width <= MAX_HEIGHT;
        // #398: the heading that introduces the region, and the text lines above it (the page's own report, checked).
        const intro = typeof event.data.intro === 'number' && Number.isFinite(event.data.intro) && event.data.intro >= 0 && event.data.intro <= top ? event.data.intro as number : null;
        const lines = Array.isArray(event.data.lines) ? (event.data.lines as unknown[]).slice(0, 400).filter((line): line is [number, number] => Array.isArray(line) && line.length === 2
          && line.every(value => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= MAX_HEIGHT) && line[0] <= line[1]) : [];
        const prev = typeof event.data.prev === 'number' && Number.isFinite(event.data.prev) && event.data.prev >= 0 && event.data.prev <= top ? event.data.prev as number : null;
        centre({ top, height, intro, prev, lines, ...(side ? { left, width } : {}) });
        return;
      }
      if (event.data?.type === 'master-board:anchor-top' && event.data.serial === latest.current.anchor?.serial) {
        const top = Number(event.data.top), element = frame.current;
        if (!element || !Number.isFinite(top) || top < 0 || top > MAX_HEIGHT) return;
        let scroll = element.parentElement;
        while (scroll && !/(auto|scroll)/.test(getComputedStyle(scroll).overflowY)) scroll = scroll.parentElement;
        const offset = element.getBoundingClientRect().top + top * scaleRef.current;
        if (scroll) scroll.scrollBy({ top: offset - scroll.getBoundingClientRect().top - 16 });
        else window.scrollBy({ top: offset - 16 });
        return;
      }
      const handlers = latest.current.notes;
      if (event.data?.type === 'master-board:selection') { const r = event.data.rect, k = scaleRef.current, elCtx = (event.data.element ?? null) as ClickyElementContext | null; if (elCtx) setSelectedElementContext(elCtx); handlers?.onSelection(event.data.selection ?? null, r && k !== 1 ? { top: r.top * k, bottom: r.bottom * k, left: r.left * k, right: r.right * k } : r ?? null, event.data.figure ?? null, elCtx); return; }
      if (event.data?.type === 'master-board:note-tops') {
        const k = scaleRef.current;
        const scaleMap = (raw: unknown): Record<string, number> | undefined => {
          if (!raw || typeof raw !== 'object') return undefined;
          const out: Record<string, number> = {};
          for (const [key, val] of Object.entries(raw as Record<string, unknown>)) if (typeof val === 'number' && Number.isFinite(val)) out[key] = k !== 1 ? val * k : val;
          return out;
        };
        handlers?.onTops(event.data.tops ?? {}, Array.isArray(event.data.missing) ? event.data.missing : [],
          event.data.hidden && typeof event.data.hidden === 'object' ? event.data.hidden : {},
          scaleMap(event.data.ends), scaleMap(event.data.lefts));
        return;
      }
      // His first click or key in the page: a reader around this frame may count the page as opened now.
      if (event.data?.type === 'master-board:interacted') { frame.current?.dispatchEvent(new CustomEvent(PAGE_INTERACTED, { bubbles: true })); return; }
      if (event.data?.type === 'master-board:open-source') {
        if (typeof event.data.path === 'string' && /^\/sources\/[a-z0-9][a-z0-9-]{0,159}(#[^\s]*)?$/.test(event.data.path)) navigate(event.data.path);
        return;
      }
      if (event.data?.type === 'master-board:note-chip') { if (typeof event.data.id === 'string') handlers?.onChip?.(event.data.id, event.data.action === 'show' ? 'show' : 'open'); return; }
      if (event.data?.type === 'master-board:note-click') { if (typeof event.data.id === 'string') handlers?.onClick(event.data.id); return; }
      if (event.data?.type === 'master-board:picked') {
        const selection = event.data.selection;
        if (latest.current.pick?.active && selection && typeof selection.exact === 'string' && selection.exact) latest.current.pick.onPick(selection, typeof event.data.block === 'string' ? event.data.block : null);
        return;
      }
      if (event.data?.type === 'master-board:pick-cancel') { latest.current.pick?.onCancel(); return; }
      if (event.data?.type === 'master-board:practice') {
        const { figure, questionHash, question, options, chosen, correct, hints, revealed, why } = event.data;
        if (typeof figure === 'string' && typeof questionHash === 'string' && Array.isArray(chosen))
          latest.current.onPractice?.({ figure, questionHash, question: String(question ?? ''), options: Array.isArray(options) ? options.map(String) : [], chosen, correct: correct === true, hints: Number(hints) || 0, revealed: revealed === true, ...(typeof why === 'string' && why ? { why } : {}) });
        return;
      }
      if (event.data?.type !== 'master-board:page-height') return;
      const wide = Number(event.data.width);
      if (Number.isFinite(wide) && wide > 0) { const next = Math.min(MAX_HEIGHT, Math.ceil(wide)); if (next !== latest.current.width) { latest.current.width = next; setWidth(next); } }
      const value = Number(event.data.height);
      if (Number.isFinite(value) && value > 0) {
        const next = Math.min(MAX_HEIGHT, Math.ceil(value));
        if (latest.current.height !== null && next !== latest.current.height) settling.current?.grew();
        latest.current.height = next;
        setHeight(next);
      }
      // The page listens once loaded: its first report is the moment to send the slots.
      const first = !latest.current.ready;
      if (first) { latest.current.ready = true; post(); postNotes(); postPick(); postAnchor(); postStepState(); postLive(); openViewsRef.current();
        // #449: a resume asked before the page was ready (Today's « Reprendre ») is sent once the sections are wrapped.
        const asked = resumeRef.current; if (asked) frame.current?.contentWindow?.postMessage({ type: 'master-board:resume', id: asked.id, serial: asked.serial }, '*'); }
      // #312: a new height can move what is visible; the first report is the page's first view.
      postView();
      // The first height precedes placement. Wait for the slot reply before deciding that an anchor is missing.
      // A slot past the frame's end (a page taller than MAX_HEIGHT) is not placed: its card goes under the page, never over it.
      if (!(first && latest.current.slots?.length) && event.data.slots && typeof event.data.slots === 'object') {
        const inside = Object.fromEntries(Object.entries(event.data.slots as Record<string, number>)
          .filter(([, top]) => typeof top === 'number' && Number.isFinite(top) && top >= 0 && top < (latest.current.height ?? MAX_HEIGHT)));
        latest.current.onSlots?.(inside);
      }
    }
    window.addEventListener('message', receive);
    return () => window.removeEventListener('message', receive);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    latest.current.ready = false; latest.current.posted = -1; latest.current.scrolled = -1; latest.current.centred = -1; latest.current.restored = false;
    // #398: a new frame element (another page, theme or mode) starts with no gesture and no follow from the old one.
    stopMotion(); pageGesture.current = -Infinity; aiming.current = null;
  }, [src, theme, !!doc]);
  const docOn = !!doc;
  // #398: his input on the Board stops a smooth scroll the Board started for a page (writing the current position).
  // His focus never moves.
  useEffect(() => {
    const element = frame.current;
    if (!element) return;
    const onInput = () => {
      if (performance.now() >= smoothUntil.current) return;
      smoothUntil.current = 0;
      const scroll = scrollerOf(element);
      if (scroll) scroll.scrollTo({ top: scroll.scrollTop, behavior: 'instant' }); else window.scrollTo({ top: window.scrollY, behavior: 'instant' });
    };
    const inputs = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;
    for (const type of inputs) window.addEventListener(type, onInput, { capture: true, passive: true });
    return () => { for (const type of inputs) window.removeEventListener(type, onInput, { capture: true }); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [src, theme, docOn]);
  // #398: his own scroll of the view ends the following of a section: a wheel, touch, key or pointer (the scrollbar,
  // the bar) on the view, or any scroll to a position the Board did not set. His scroll inside the page ends it there.
  useEffect(() => {
    const element = frame.current;
    if (!docOn || !element) return;
    const scroll = scrollerOf(element), target: HTMLElement | Window = scroll ?? window;
    const g = viewGlide.current;
    const his = () => {
      if (!aiming.current || aiming.current.his) return;
      aiming.current.his = true;
      cancelAnimationFrame(g.raf); g.raf = 0;
    };
    // Also during the glide: a scroll event comes before the glide's next step. A scroll event at exactly the position
    // the glide wrote last is the Board's; any other position, even 1 px away, is his (or a script's) and stops the
    // glide, also when it came in the same frame as the glide's write.
    const onScroll = () => {
      const now = scroll ? scroll.scrollTop : window.scrollY, ours = g.wrote && now === g.at;
      g.wrote = false;
      if (ours || !aiming.current || aiming.current.his) return;
      if (g.at === null || now !== g.at) his();
    };
    // A key scrolls the view or changes the tab from anywhere on the Board: seen in the capture phase, before any
    // handler can stop it.
    const inputs = ['wheel', 'touchstart', 'pointerdown'] as const;
    for (const type of inputs) target.addEventListener(type, his, { passive: true });
    window.addEventListener('keydown', his, { capture: true, passive: true });
    target.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      // The frame leaves (another tab, another page): its glide must not move the view any more.
      cancelAnimationFrame(g.raf); g.raf = 0; aiming.current = null;
      for (const type of inputs) target.removeEventListener(type, his);
      window.removeEventListener('keydown', his, { capture: true });
      target.removeEventListener('scroll', onScroll);
    };
  }, [docOn, src]);
  // #312: each scroll or resize of the Board's view tells the page what is visible, once per frame.
  useEffect(() => {
    if (!docOn) return;
    let pending = 0;
    const update = () => { if (!pending) pending = requestAnimationFrame(() => { pending = 0; postView(); }); };
    window.addEventListener('scroll', update, true); window.addEventListener('resize', update);
    const watch = new ResizeObserver(update);
    if (frame.current) watch.observe(frame.current);
    return () => { cancelAnimationFrame(pending); window.removeEventListener('scroll', update, true); window.removeEventListener('resize', update); watch.disconnect(); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docOn]);
  const stepKey = JSON.stringify(live?.parts.map(part => [part.id, part.step]) ?? []);
  // The frame grows with its content. Its outer scroll also refreshes step positions.
  useEffect(() => {
    if (!live) return;
    let pending = 0;
    const refresh = () => { if (!pending) pending = requestAnimationFrame(() => { pending = 0; postSteps(); }); };
    const observer = new ResizeObserver(refresh);
    if (frame.current) observer.observe(frame.current);
    window.addEventListener('scroll', refresh, true);
    window.addEventListener('resize', refresh);
    postLive();
    return () => { observer.disconnect(); window.removeEventListener('scroll', refresh, true); window.removeEventListener('resize', refresh); cancelAnimationFrame(pending); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stepKey, !!live]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(postLive, [live?.action]);
  const slotKey = JSON.stringify(slots ?? []);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(post, [slotKey]);
  const marksKey = JSON.stringify(notes?.marks ?? null);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(postNotes, [marksKey]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(postPick, [pick?.active]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(postAnchor, [anchor]);
  const resumeRef = useRef(resume); resumeRef.current = resume;
  useEffect(() => {
    if (resume && latest.current.ready) frame.current?.contentWindow?.postMessage({ type: 'master-board:resume', id: resume.id, serial: resume.serial }, '*');
  }, [resume?.serial]);
  return (
    <iframe ref={frame} key={`${src}:${theme}:${docOn}`} className="pages-frame" src={`${src}?theme=${theme}${docOn ? '&doc=1' : ''}`} title={title}
      sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox" referrerPolicy="no-referrer"
      style={{ colorScheme: theme, ...(fill !== null ? { height: fill } : { height: height ?? undefined, minHeight: height === null ? minHeight : undefined }), ...(fitWidth ? { width: '100%', minWidth: width ?? undefined } : {}) }} />
  );
}

/** #398: how long after his click or key in a page that page may still move the Board's view. */
const GESTURE_MS = 1000;
/** #398: the time of his last wheel, touch, key or pointer on the Board itself (not inside a page). */
const boardInput = { at: -Infinity };
if (typeof window !== 'undefined') for (const type of ['wheel', 'touchstart', 'keydown', 'pointerdown'] as const)
  window.addEventListener(type, () => { boardInput.at = performance.now(); }, { capture: true, passive: true });

/**
 * #398: a move asked by a page, clamped to that page's frame: scrolling down stops when the frame's bottom reaches the
 * view's bottom; scrolling up stops when the frame's top reaches the view's top (`top`: under the Board's bar, or the
 * scroller's top edge). A move already past that edge does not go further.
 */
function within(element: HTMLElement, scroll: HTMLElement | null, d: number, top: number | null): number {
  const frame = element.getBoundingClientRect(), box = scroll?.getBoundingClientRect();
  const viewTop = top ?? (box ? box.top + scroll!.clientTop : 0);
  const viewBottom = box ? box.top + scroll!.clientTop + scroll!.clientHeight : window.innerHeight;
  if (d > 0) return Math.min(d, Math.max(0, frame.bottom - viewBottom));
  if (d < 0) return Math.max(d, Math.min(0, frame.top - viewTop));
  return 0;
}

/** The nearest ancestor that scrolls vertically, or null for the window. */
function scrollerOf(element: HTMLElement): HTMLElement | null {
  let scroll = element.parentElement;
  while (scroll && !/(auto|scroll)/.test(getComputedStyle(scroll).overflowY)) scroll = scroll.parentElement;
  return scroll;
}

/** The step's box is already fully inside the frame's scrolling reader. */
function inView(box: { top: number; height: number }, element: HTMLIFrameElement | null): boolean {
  if (!element) return false;
  let scroll = element.parentElement;
  while (scroll && !/(auto|scroll)/.test(getComputedStyle(scroll).overflowY)) scroll = scroll.parentElement;
  const view = scroll ? scroll.getBoundingClientRect() : { top: 0, bottom: window.innerHeight };
  const top = element.getBoundingClientRect().top + box.top;
  // A step taller than the reader counts as in view while it fills the reader from near its top.
  if (box.height > view.bottom - view.top) return top <= view.top + 48 && top + box.height >= view.bottom;
  return top >= view.top - 1 && top + box.height <= view.bottom + 1;
}

const gliding = new WeakMap<object, number>();
/** The last scroll position the Board itself set, per reader: any other position is his. */
const boardScroll = new WeakMap<object, number>();
/** A 300 ms ease-out scroll that a newer one replaces; reduced motion jumps. */
function glide(scroll: HTMLElement | null, from: number, to: number) {
  const key = scroll ?? window;
  const set = (value: number) => {
    if (scroll) scroll.scrollTop = value; else window.scrollTo(0, value);
    boardScroll.set(key, scroll ? scroll.scrollTop : window.scrollY);
  };
  cancelAnimationFrame(gliding.get(key) ?? 0);
  if (Math.abs(to - from) < 1) return;
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) { set(to); return; }
  const start = performance.now();
  const step = (now: number) => {
    const t = Math.min(1, (now - start) / 300);
    set(from + (to - from) * (1 - Math.pow(1 - t, 3)));
    if (t < 1) gliding.set(key, requestAnimationFrame(step)); else gliding.delete(key);
  };
  gliding.set(key, requestAnimationFrame(step));
}

/** The page's private copy in Claude Desktop's Artifacts, made by the mirror session. */
export function DesktopLink({ url }: { url: string }) {
  const { t } = useI18n();
  return <a className="icon-btn" href={url} target="_blank" rel="noreferrer" title={t.pages.openInClaude} aria-label={t.pages.openInClaude}><AppWindow size={14} aria-hidden="true" /></a>;
}
