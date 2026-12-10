import { useEffect, useRef, useState, type RefObject } from 'react';
import type { PageVersion } from '../../shared/pages';
import { api } from '../api';
import { isObserver } from './uiTelemetry';

/*
 * #409 (F2), part C: the Board app, never the page, decides that he reached a region or a section, and tells the server
 * (POST /api/concepts/seen). The server keeps only what the stored version declares it teaches.
 * Reached, for a page region: the page's script finds the region itself under at least half of its sample points
 * (server/page-regions-script.ts: IntersectionObserver, then a hit-test), at least half of it (or half of the visible
 * area, for a region taller than it) lies in the visible area of the window and of its panes, and both hold for 3
 * continuous seconds with the same set of regions in view. Once per region and per shown version.
 * A page region in view for those 3 s whose cadence the page's script could not keep (it measured the region less often
 * than every 1.2 s) is sent as `outcome: 'unmeasured'`: neither seen nor not seen, stored apart from views.
 * Observer mode sends nothing. An automated browser sends `webdriver: true`, and the server refuses it.
 */
export const REACHED_MS = 3000;
const TICK_MS = 500;

export type SeenBody = { store: 'page'; id: string; version: number; step?: string; outcome?: 'unmeasured' } | { store: 'document'; id: string; revision: string; section?: string };
/** What the Board read of a region after 3 s in view: seen, `unmeasured` (the page could not measure it often enough), or not yet. */
export type Readiness = boolean | 'unmeasured';

/** One view event; failures are quiet (a lost view only delays a practice card). `leaving`: sent as the page closes. */
export function postSeen(body: SeenBody, leaving = false) {
  if (isObserver()) return;
  const eventId = typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : `${Date.now().toString(16).padStart(8, '0')}-0000-4000-8000-${Math.random().toString(16).slice(2, 14).padEnd(12, '0')}`;
  void api.conceptSeen({ ...body, eventId }, leaving).catch(() => {});
}

export interface Box { top: number; bottom: number; left: number; right: number }

/**
 * The visible part of the window around `element`: the visual viewport (pinch zoom: its offset and size), cut by every
 * ancestor that clips its content, on both axes. Null when the visual viewport is unknown (no window.visualViewport): a
 * zoom other than 1 could not be known, so the read is unknown.
 */
export function visibleArea(element: Element): Box | null {
  const vv = window.visualViewport;
  if (!vv) return null;
  let box: Box = { top: vv.offsetTop, bottom: vv.offsetTop + vv.height, left: vv.offsetLeft, right: vv.offsetLeft + vv.width };
  for (let node = element.parentElement; node; node = node.parentElement) {
    const style = getComputedStyle(node);
    if (!/(auto|scroll|hidden|clip)/.test(`${style.overflowX} ${style.overflowY}`)) continue;
    box = cut(box, node.getBoundingClientRect());
  }
  return box;
}
const cut = (a: Box, b: Box): Box => ({ top: Math.max(a.top, b.top), bottom: Math.min(a.bottom, b.bottom), left: Math.max(a.left, b.left), right: Math.min(a.right, b.right) });

/** Whether a region (in window coordinates) counts as in view now: at least half of it, on each axis, or half of the area. */
export function inViewNow(region: Box, area: Box): boolean {
  const axis = (from: number, to: number, start: number, end: number) => {
    const size = to - from, seen = Math.min(to, end) - Math.max(from, start);
    return size > 0 && seen > 0 && seen >= 0.5 * Math.min(size, end - start);
  };
  return axis(region.top, region.bottom, area.top, area.bottom) && axis(region.left, region.right, area.left, area.right);
}

/** How the clock sends: `leaving` when the page is closing (the request must outlive it). */
export type SendReached = (id: string, outcome: 'seen' | 'unmeasured', leaving: boolean) => void;

/**
 * The Board's clock for what he reached, one tick at a time (pure: the hook below feeds it).
 * - `seen`: an id in view for REACHED_MS, CONTINUOUSLY and with the same set of regions in view, whose `ready(id)` is
 *   true. Any change of that set (a region closes, another opens, he scrolls one in or out) restarts the clock. Once.
 * - `unmeasured`: an id in view whose `ready(id)` is 'unmeasured' (the page's script could not measure it often enough)
 *   is owed an `unmeasured` event, from the report that said so (`note`, called on every report, not only on a tick).
 *   It is sent after REACHED_MS with the same set in view, as for seen, or as soon as the id leaves the view, the
 *   measure becomes unknown or the page closes (`flush`), whichever comes first: a region reported `unmeasured` while
 *   in view is never left with nothing. It is sent by the `send` given when it was owed, so it carries the page version
 *   it was measured under. Once; a later `seen` still counts and clears the debt.
 * - A gap between two ticks longer than a measure may be (1.2 s) restarts the clock: a gap is « not seen », never assumed.
 */
export class ReachedClock {
  private readonly done = new Set<string>();
  private readonly unmeasured = new Set<string>();
  private readonly owed = new Map<string, SendReached>();
  private shown = '';
  private since = 0;
  private tickedAt = 0;

  restart(now: number) { this.shown = '\u0000restart'; this.since = now; }

  /** What is owed from the regions in view now (`visible`, or null when unknown); the clock does not move. */
  note(visible: string[] | null, ready: (id: string) => Readiness, send: SendReached) {
    for (const id of visible ?? []) if (!this.done.has(id) && !this.unmeasured.has(id) && !this.owed.has(id) && ready(id) === 'unmeasured') this.owed.set(id, send);
  }

  /** `visible`: the ids in view now, or null when the measure is unknown or stale (nothing counts then). */
  tick(now: number, visible: string[] | null, ready: (id: string) => Readiness, send: SendReached) {
    if (this.tickedAt && now - this.tickedAt > MAX_GAP_MS) this.restart(now);
    this.tickedAt = now;
    const ids = visible ?? [];
    this.note(visible, ready, send);
    for (const id of [...this.owed.keys()]) if (!ids.includes(id)) this.pay(id, false);
    const set = visible ? ids.join('\u0001') : '\u0000unknown';
    if (set !== this.shown) { this.shown = set; this.since = now; return; }
    if (!visible || now - this.since < REACHED_MS) return;
    for (const id of ids) {
      if (this.done.has(id)) continue;
      const state = ready(id);
      if (state === true) { this.done.add(id); this.owed.delete(id); send(id, 'seen', false); }
      else if (state === 'unmeasured') this.pay(id, false);
    }
  }

  /** The page closes, is hidden or reloads: every owed `unmeasured` is sent now. */
  flush(leaving = true) { for (const id of [...this.owed.keys()]) this.pay(id, leaving); }

  private pay(id: string, leaving: boolean) {
    const send = this.owed.get(id);
    this.owed.delete(id);
    if (!send || this.done.has(id) || this.unmeasured.has(id)) return;
    this.unmeasured.add(id);
    send(id, 'unmeasured', leaving);
  }
}

/**
 * Calls `onReached` as the ReachedClock says, ticking every TICK_MS. `regions()` returns the declared, rendered regions
 * in window coordinates, measured by the Board, or null when the measure is unknown or stale. `ready(id)` must also hold
 * before a region counts: for a page region, the page's script has seen it in a row for 3 s (its `reached`). The clock
 * starts again when the Board's page is hidden, frozen, left or restored from the back/forward cache; on `pagehide` and
 * when the hook ends (the page closes, or another version is shown), every owed `unmeasured` is sent, with a request
 * that outlives the page, under the version it was measured with. Returns `note`: call it on every new report, so what
 * a report owes is kept even when the page closes before the next tick. `key` resets what was reached.
 */
export function useReached(key: string | null, regions: () => (Box & { id: string })[] | null, area: () => Box | null,
  onReached: SendReached, ready: (id: string) => Readiness = () => true) {
  const latest = useRef({ regions, area, onReached, ready });
  latest.current = { regions, area, onReached, ready };
  const noting = useRef<() => void>(() => {});
  useEffect(() => {
    if (!key || isObserver()) return;
    const clock = new ReachedClock();
    const look = () => {
      const view = latest.current.area(), list = view && document.visibilityState === 'visible' ? latest.current.regions() : null;
      return list && view ? list.filter(region => inViewNow(region, view)).map(region => region.id).sort() : list ? [] : null;
    };
    const restart = () => clock.restart(Date.now());
    const hide = () => { clock.note(look(), id => latest.current.ready(id), latest.current.onReached); clock.flush(true); restart(); };
    noting.current = () => clock.note(look(), id => latest.current.ready(id), latest.current.onReached);
    const lifecycle = ['pageshow', 'freeze', 'resume', 'visibilitychange'] as const;
    for (const name of lifecycle) (name === 'pageshow' ? window : document).addEventListener(name, restart, true);
    window.addEventListener('pagehide', hide, true);
    const timer = setInterval(() => clock.tick(Date.now(), look(), id => latest.current.ready(id), latest.current.onReached), TICK_MS);
    return () => {
      clearInterval(timer);
      noting.current = () => {};
      for (const name of lifecycle) (name === 'pageshow' ? window : document).removeEventListener(name, restart, true);
      window.removeEventListener('pagehide', hide, true);
      clock.flush(true);
    };
  }, [key]);
  return () => noting.current();
}
/** The longest gap between two observations that still counts as seeing in a row (the page script's GAP). */
export const MAX_GAP_MS = 1200;

const PAGE = '\u0000page';
/** `share`: the part of the region's sample points where the browser finds the region itself (hit-test, in the page). */
/**
 * `reached`: the page's script has seen the region in a row for 3 s, from positive measures each within 1.2 s.
 * `unmeasured`: its measured interval between two measures (`every`, ms) is longer than 1.2 s.
 */
type Region = { step: string; top: number; left: number; width: number; height: number; share: number; reached: boolean; unmeasured: boolean; every: number };
const regionList = (value: unknown): Region[] => Array.isArray(value) ? value.flatMap(item => item && typeof item.step === 'string'
  && typeof item.reached === 'boolean' && typeof item.unmeasured === 'boolean' && [item.top, item.left, item.width, item.height, item.share, item.every].every(n => Number.isFinite(n))
  ? [{ step: item.step, top: +item.top, left: +item.left, width: +item.width, height: +item.height, share: +item.share, reached: item.reached, unmeasured: item.unmeasured, every: +item.every }] : []) : [];
/** At least half of a region's sample points must show the region itself. */
export const MIN_SHARE = 0.5;

/**
 * A Board page in a frame (Inbox pane, Artifacts reader, project Home): its declared regions, reached, become view
 * events; a page that teaches as a whole counts when the frame itself stays in view. Returns the function the frame
 * calls once the page is loaded: it hands the page's injected script (server/page-regions-script.ts) a private port and
 * the list of the regions that teach. A page whose script never answers (it was not injected) records no region.
 */
export function useFrameViews(frame: RefObject<HTMLIFrameElement | null>, views: { pageId: string; version: PageVersion } | null | undefined, src: string, scale = 1) {
  type Measure = { regions: Region[]; width: number; height: number; generation: number; element: HTMLIFrameElement };
  const measure = useRef<Measure | null>(null), port = useRef<{ port: MessagePort; window: Window } | null>(null);
  // The document generation: each port carries one, and every report must carry it back, from the same frame element.
  const generation = useRef(0);
  const declared = views ? Object.keys(views.version.teaches?.steps ?? {}) : [];
  const whole = !!views?.version.teaches?.page.length;
  const key = views && (declared.length || whole) ? `${views.pageId}@${views.version.version}:${src}` : null;
  /** The last report, only while it belongs to the current port's document and to the frame element shown now. */
  const current = () => { const m = measure.current; return m && m.generation === generation.current && m.element === frame.current ? m : null; };
  /** Forget the document: its port, its report; a report still on its way is dropped by its generation. */
  const drop = () => { port.current?.port.close(); port.current = null; measure.current = null; generation.current += 1; };
  useEffect(() => () => drop(), [key]);
  const note = useReached(key, () => {
    const element = frame.current;
    if (!element) return null;
    const box = element.getBoundingClientRect(), frameBox = { top: box.top, bottom: box.bottom, left: box.left, right: box.right };
    // The page's script sends a report only when something changed (an empty one when nothing is left in view): its last
    // report is what is shown now. A region counts only once that report says `reached` (see `ready` below). An
    // `unmeasured` region is in view by its box alone: its share is unknown.
    const fresh = current()?.regions ?? null;
    if (declared.length && !fresh && !whole) return null;
    // A region id the page repeats is ambiguous: the server refuses such a page when it teaches, so it is skipped here.
    const counts = new Map<string, number>(); for (const region of fresh ?? []) counts.set(region.step, (counts.get(region.step) ?? 0) + 1);
    return [...(whole ? [{ id: PAGE, ...frameBox }] : []),
      ...(fresh ?? []).filter(region => (region.unmeasured || region.share >= MIN_SHARE) && declared.includes(region.step) && counts.get(region.step) === 1).map(region => {
        // The visible area is cut by the frame's own box: a region past the frame's right edge is never in view.
        return { id: region.step, top: box.top + region.top * scale, bottom: box.top + (region.top + region.height) * scale, left: box.left + region.left * scale, right: box.left + (region.left + region.width) * scale };
      })];
  }, () => {
    const element = frame.current;
    if (!element) return null;
    const box = element.getBoundingClientRect(), shown = current(), visible = visibleArea(element);
    if (!visible) return null;
    // The frame's own viewport too: a page wider or taller than its frame shows only that part.
    const own = shown && shown.width && shown.height ? { top: box.top, left: box.left, bottom: box.top + shown.height * scale, right: box.left + shown.width * scale } : null;
    const framed = cut(visible, { top: box.top, bottom: box.bottom, left: box.left, right: box.right }), area = own ? cut(framed, own) : framed;
    // Tell the page's script what is shown of the frame, in its own coordinates: it reports only the regions near it.
    port.current?.port.postMessage({ type: 'view', top: (area.top - box.top) / scale, bottom: (area.bottom - box.top) / scale, left: (area.left - box.left) / scale, right: (area.right - box.left) / scale });
    return area;
  // This render's `views`: an event owed under one version is sent under that version, even after another is shown.
  }, (id, outcome, leaving) => {
    if (!views) return;
    postSeen(id === PAGE ? { store: 'page', id: views.pageId, version: views.version.version }
      : { store: 'page', id: views.pageId, version: views.version.version, step: id, ...(outcome === 'unmeasured' ? { outcome } : {}) }, leaving);
  // A page region counts only when the page's script has seen it in a row for 3 s; the whole page needs no script.
  }, id => {
    if (id === PAGE) return true;
    const region = current()?.regions.find(item => item.step === id);
    return region?.reached ? true : region?.unmeasured ? 'unmeasured' : false;
  });
  const open = () => {
    const element = frame.current, target = element?.contentWindow;
    // No declared region: no port, so the page's script runs no observer and no timer.
    if (!key || !declared.length || !element || !target || isObserver() || port.current?.window === target) return;
    drop();
    const mine = generation.current, channel = new MessageChannel();
    let reports = 0, worst = 0;
    channel.port1.onmessage = event => {
      // Only the current document's reports, from this frame element: anything else is from a document he no longer sees.
      if (mine !== generation.current || frame.current !== element || event.data?.generation !== mine) return;
      // The page is going away (`pagehide`, a reload or a navigation in the frame): its report no longer holds.
      if (event.data?.type === 'gone') { measure.current = null; return; }
      if (event.data?.type !== 'regions') return;
      measure.current = { regions: regionList(event.data.regions), width: Number(event.data.width) || 0, height: Number(event.data.height) || 0, generation: mine, element };
      // What this report owes (an `unmeasured` region in view) is kept now, not at the next tick.
      note();
      // Diagnostics on the frame, read by the e2e: how many reports came, and the longest tick the script measured.
      reports += 1; worst = Math.max(worst, Number(event.data.ms) || 0);
      element.dataset.mbRegionsReports = String(reports); element.dataset.mbRegionsTickMs = worst.toFixed(2);
    };
    port.current = { port: channel.port1, window: target };
    target.postMessage({ type: 'master-board:regions-port', steps: declared, generation: mine }, '*', [channel.port2]);
  };
  const opener = useRef(open); opener.current = open;
  const keyNow = useRef(key); keyNow.current = key;
  // Every load of the frame is a new document, even when its window stays the same (a reload in place): the old port
  // and its last report are dropped, and nothing counts before the new document's own measure. When the frame's first
  // load comes after the port was opened (the first height report can come first), the page's script takes the new
  // port in place of the old one and keeps its measures. The listener follows the frame element: a theme change mounts
  // a new one, and the old element's port and report are dropped with it.
  const bound = useRef<{ element: HTMLIFrameElement; off: () => void } | null>(null);
  useEffect(() => {
    const element = frame.current;
    if (bound.current?.element === element) return;
    if (bound.current) { bound.current.off(); bound.current = null; drop(); }
    if (!element) return;
    const reload = () => { if (!keyNow.current) return; drop(); opener.current(); };
    element.addEventListener('load', reload);
    bound.current = { element, off: () => element.removeEventListener('load', reload) };
  });
  useEffect(() => () => { bound.current?.off(); bound.current = null; }, []);
  return open;
}

/**
 * A native document in the Board's own reader: a section whose heading declares teaches counts when he reaches it; the
 * whole document counts only for what that revision teaches as a whole (the topics it is the wiki entry of, as the server
 * resolves them for the revision shown), never for all its headings.
 */
export function useDocumentViews(article: RefObject<HTMLElement | null>, id: string, revision: string, blocks: readonly { type: string; id: string; teaches?: string[] }[]) {
  const declared = blocks.flatMap(block => block.type === 'heading' && block.teaches?.length ? [block.id] : []);
  const [home, setHome] = useState(false);
  // Whether opening this revision counts is the server's answer for the revision shown, never the current tree's.
  useEffect(() => {
    let live = true; setHome(false);
    if (!isObserver()) void api.conceptDocumentCredits(id, revision).then(answer => { if (live) setHome(Object.keys(answer.credits).length > 0); }, () => {});
    return () => { live = false; };
  }, [id, revision]);
  const key = declared.length || home ? `${id}@${revision}:${home}` : null;
  useReached(key, () => {
    const root = article.current;
    if (!root) return null;
    const box = root.getBoundingClientRect();
    const headings = [...root.querySelectorAll<HTMLElement>('[data-section]')];
    return [...(home ? [{ id: PAGE, top: box.top, bottom: box.bottom, left: box.left, right: box.right }] : []), ...declared.flatMap(section => {
      const at = headings.findIndex(element => element.dataset.section === section);
      const heading = headings[at];
      // A section counts only when its heading is really rendered (not hidden, not inside a closed <details>).
      if (!heading || !heading.getClientRects().length || heading.closest('details:not([open])') || getComputedStyle(heading).visibility === 'hidden') return [];
      const next = headings[at + 1];
      return [{ id: section, top: heading.getBoundingClientRect().top, bottom: next ? next.getBoundingClientRect().top : box.bottom, left: box.left, right: box.right }];
    })];
  }, () => (article.current ? visibleArea(article.current) : null), section => {
    postSeen(section === PAGE ? { store: 'document', id, revision } : { store: 'document', id, revision, section });
  });
}
