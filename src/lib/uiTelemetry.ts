import type { UiEventInput } from '../../shared/ui-usage';

/*
 * Records which section Owner views, how long, and which controls he clicks
 * (shared/ui-usage.ts). Labels come from the control itself: its data-track,
 * aria-label, title or visible text, cut to 80 characters. Typed text and
 * message content are never read. Events go to the local server in batches.
 *
 * `?observer=1` turns this browser into a read-only observer (a simulated
 * user): the server refuses its writes. #398: an observer sends no request but
 * GET, so it records no usage event either (the server would file them as `tester`).
 */

const NAV_EVENT = 'master-board:navigate';
const CONTROL = '[data-track],button,a[href],[role="button"],[role="tab"],[role="menuitem"],[role="option"],summary,input[type="checkbox"],input[type="radio"],select';
let queue: UiEventInput[] = [];
let route = '';
let shownAt = 0;

const now = () => new Date().toISOString();
const path = () => location.pathname || '/';
const clip = (text: string) => text.replace(/\s+/g, ' ').trim().slice(0, 80);

function label(el: Element): string {
  const own = (el as HTMLElement).dataset?.track || el.getAttribute('aria-label') || el.getAttribute('title')
    || (el instanceof HTMLInputElement || el instanceof HTMLSelectElement ? el.name || el.id : '') || clip((el as HTMLElement).innerText ?? el.textContent ?? '');
  const area = el.closest('[data-track-area],nav,aside,header,[role="dialog"],[role="toolbar"]');
  const where = area ? (area as HTMLElement).dataset?.trackArea || area.getAttribute('aria-label') || area.tagName.toLowerCase() : '';
  return clip(where ? `${where} › ${own || el.tagName.toLowerCase()}` : own || el.tagName.toLowerCase());
}

function push(event: UiEventInput) {
  queue.push(event);
  if (queue.length >= 50) flush();
}

function closeDwell() {
  if (route && shownAt && document.visibilityState === 'visible') push({ kind: 'dwell', route, ms: Math.round(performance.now() - shownAt), at: now() });
  shownAt = 0;
}

function onRoute() {
  const next = path();
  if (next === route) return;
  closeDwell();
  route = next; shownAt = performance.now();
  push({ kind: 'view', route, at: now() });
}

export function flush(keepalive = false) {
  if (isObserver()) { queue = []; return; }
  if (!queue.length) return;
  const events = queue.splice(0, 200);
  void fetch('/api/ui-events', {
    method: 'POST', keepalive, credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', 'X-Master-Board-Action': 'local' },
    body: JSON.stringify({ events }),
  }).catch(() => { /* A lost batch only lowers a count. */ });
}

/** `?observer=1` sets read-only observer mode for this browser; `?observer=0` clears it. */
export function applyObserverParam() {
  const value = new URLSearchParams(location.search).get('observer');
  if (value === '1') document.cookie = 'mb_observer=1; path=/; SameSite=Strict';
  if (value === '0') document.cookie = 'mb_observer=; path=/; max-age=0; SameSite=Strict';
}
export const isObserver = () => typeof document !== 'undefined' && /(?:^|;\s*)mb_observer=1(?:;|$)/.test(document.cookie);

export function startUiTelemetry() {
  onRoute();
  window.addEventListener(NAV_EVENT, onRoute);
  window.addEventListener('popstate', onRoute);
  document.addEventListener('click', event => {
    const el = event.target instanceof Element ? event.target.closest(CONTROL) : null;
    if (!el || el.closest('[data-track-ignore]')) return;
    push({ kind: 'click', route: path(), target: label(el), at: now() });
  }, true);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') { closeDwell(); flush(true); } else shownAt = performance.now();
  });
  window.addEventListener('pagehide', () => { closeDwell(); flush(true); });
  window.setInterval(() => flush(), 20_000);
}
