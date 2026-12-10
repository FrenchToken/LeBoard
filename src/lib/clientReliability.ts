import { apiPattern, redactDiagnostic, type ClientErrorInput } from '../../shared/client-errors';
import { isObserver } from './uiTelemetry';
import { flushPendingWrites } from './pendingWrites';

declare const __MASTER_BOARD_BUILD_ID__: string;
/** Dev only (vite.config.ts): the `/src/…` files that exist, so a dev frame can be checked. Empty in a build. */
declare const __MASTER_BOARD_SOURCE_FILES__: readonly string[];
const SOURCE_FILES = new Set(typeof __MASTER_BOARD_SOURCE_FILES__ === 'object' ? __MASTER_BOARD_SOURCE_FILES__ : []);

/**
 * An Error from this window or from another realm (a same-origin frame's `Error` fails `instanceof Error`, and its
 * stack was dropped: #272). Duck-typed on the fields the report reads.
 */
type ErrorLike = { name: string; message: string; stack?: string };
function errorLike(value: unknown): ErrorLike | null {
  if (value instanceof Error) return value;
  if (typeof value !== 'object' || value === null) return null;
  const { name, message, stack } = value as Record<string, unknown>;
  return typeof name === 'string' && typeof message === 'string' && (stack === undefined || typeof stack === 'string') ? { name, message, stack } : null;
}

/** V8 starts a stack with `Name: message`, and a message can span lines. Cut through the message's own text. */
function framesPart(error: ErrorLike): string {
  const stack = error.stack ?? '';
  const at = error.message ? stack.indexOf(error.message) : -1;
  return at >= 0 && at <= 200 ? stack.slice(at + error.message.length) : stack;
}
export const BUILD_ID = typeof __MASTER_BOARD_BUILD_ID__ === 'string' ? __MASTER_BOARD_BUILD_ID__ : 'development';
export const CHUNK_RELOAD_KEY = 'master-board:chunk-reload';
let newerBuild = false;
const buildListeners = new Set<() => void>();
export const hasNewBuild = () => newerBuild;
export function subscribeBuild(listener: () => void) { buildListeners.add(listener); return () => { buildListeners.delete(listener); }; }
let reloading = false;
/** A render loop in one tab must not become a POST loop: one report per error per 30 s, at most 20 per page load. */
const REPORT_REPEAT_MS = 30_000, REPORT_LIMIT = 20;
const reported = new Map<string, number>();
let reportsSent = 0;

export function observeBuild(buildId: string | null) {
  if (buildId && buildId !== 'development' && BUILD_ID !== 'development' && buildId !== BUILD_ID && !newerBuild) {
    newerBuild = true;
    for (const listener of buildListeners) listener();
  }
}

/**
 * The next explicit navigation loads the new HTML and its matching chunks. The router calls this only after
 * every pending write has saved (`leaveAfterSaving` in src/lib/pendingWrites.ts); an unsaved one holds the page.
 */
export function navigateToNewBuild(to: string, replace = false): boolean {
  if (!newerBuild) return false;
  if (replace) window.location.replace(to);
  else window.location.assign(to);
  return true;
}

export function isChunkLoadError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  return /Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed|Loading (?:CSS )?chunk .+ failed|Unable to preload CSS for/i.test(message);
}

const target = () => window.location.pathname + window.location.search + window.location.hash;

export function canReloadChunk(): boolean {
  if (reloading) return true;
  try { return JSON.parse(sessionStorage.getItem(CHUNK_RELOAD_KEY) ?? 'null')?.url !== target(); }
  catch { return false; /* Without a durable guard, recovery could loop. */ }
}

/**
 * Record the destination, save every pending write, then reload. The marker survives changed build IDs.
 * `refused` runs when a pending write could not be saved: no reload happens and the caller shows its failure page.
 */
export function recoverChunk(error: unknown, refused: () => void = () => undefined): boolean {
  if (!isChunkLoadError(error)) return false;
  if (reloading) return true;
  if (!canReloadChunk()) return false;
  const marker = JSON.stringify({ url: target(), buildId: BUILD_ID });
  try { sessionStorage.setItem(CHUNK_RELOAD_KEY, marker); }
  catch { return false; }
  reloading = true;
  void flushPendingWrites().then(saved => {
    if (saved) { window.location.reload(); return; }
    // Nothing reloaded: a later failure on this URL may try again.
    reloading = false;
    try { if (sessionStorage.getItem(CHUNK_RELOAD_KEY) === marker) sessionStorage.removeItem(CHUNK_RELOAD_KEY); } catch { /* Storage can be disabled. */ }
    refused();
  });
  return true;
}

/** A successful route on a different build clears the marker. Keep it on the same build:
 * a delayed or idle-prefetch failure must not start a reload loop after a successful first paint. */
export function routeRecovered() {
  if (reloading) return;
  try {
    const guard = JSON.parse(sessionStorage.getItem(CHUNK_RELOAD_KEY) ?? 'null');
    if (guard?.url === target() && guard.buildId !== BUILD_ID) sessionStorage.removeItem(CHUNK_RELOAD_KEY);
  }
  catch { /* Storage can be disabled. */ }
}

/**
 * `stack`: frames to use when the error carries none: a React component stack, or the `file:line:col` of an
 * ErrorEvent without an Error object (a ResizeObserver loop, a thrown string). Only Board bundle frames survive
 * (shared/client-errors.ts), so a redacted message still keeps where it happened, never what it said.
 */
export function reportClientError(raw: unknown, fallback = 'Unknown client error', stack = '') {
  if (isObserver()) return;
  const error = errorLike(raw);
  // An API failure's text is the server's own words; the report keeps its status, code and route pattern only.
  const api = error && error.name === 'ApiFailure' ? error as ErrorLike & { status?: unknown; code?: unknown; path?: unknown } : null;
  const message = api && typeof api.status === 'number' && typeof api.path === 'string' && api.path.startsWith('/api')
    ? `HTTP status ${api.status} ${typeof api.code === 'string' ? `(${api.code}) ` : ''}from ${apiPattern(api.path)}`
    : error ? error.message : typeof raw === 'string' ? raw : fallback;
  // Controlled values only (shared/client-errors.ts): the server redacts the same way again.
  const diagnostic: ClientErrorInput = {
    ...redactDiagnostic({
      route: window.location.pathname,
      name: error ? error.name : 'Error',
      message: message || fallback,
      // An Error whose own stack has no frame (cut by the browser, or thrown in another realm) keeps the given frames.
      stack: error && /:\d+:\d+/.test(framesPart(error)) ? framesPart(error) : stack,
    }, undefined, path => SOURCE_FILES.has(path)),
    buildId: BUILD_ID,
    time: new Date().toISOString(),
  };
  const key = `${diagnostic.route}\n${diagnostic.name}\n${diagnostic.message}\n${diagnostic.stack.split('\n', 1)[0]}`, last = reported.get(key), at = Date.now();
  if (reportsSent >= REPORT_LIMIT || (last !== undefined && at - last < REPORT_REPEAT_MS)) return;
  reported.set(key, at); reportsSent++;
  // A lost report never creates another rejection; keepalive lets a recovery reload finish the POST.
  void fetch('/api/client-errors', {
    method: 'POST', keepalive: true, credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', 'X-Master-Board-Action': 'local' },
    body: JSON.stringify(diagnostic),
  }).catch(() => undefined);
}

export function startClientReliability() {
  window.addEventListener('error', event => {
    // The event's own location is the only frame an ErrorEvent without an Error object has.
    if (event instanceof ErrorEvent) reportClientError(event.error, event.message, event.filename && event.lineno ? `${event.filename}:${event.lineno}:${event.colno}` : '');
  });
  window.addEventListener('unhandledrejection', event => reportClientError(event.reason, 'Unhandled promise rejection'));
  // `vite:preloadError` is left alone on purpose. On a navigation the failed import rejects into RouteBoundary, which
  // reloads once. During an idle prefetch the rejection is swallowed: reloading there would discard a draft on the
  // page being read, and a stale prefetch after an install is not a bug to send to the Board manager.
}
