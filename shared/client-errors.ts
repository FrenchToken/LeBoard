import { isCareerText } from './private-text';

/**
 * Client diagnostics are controlled values only: the error class name, a message rebuilt from a fixed template
 * (redactMessage), bundle stack frames (file:line:col, no function names and no message text) and a route pattern. No DOM, page text, query string
 * or form state. A private topic is confidential: the browser and the server both redact, so an old tab or a
 * hand-written POST cannot put a private word in the table or in the Board manager's message.
 */
export interface ClientErrorInput {
  route: string;
  name: string;
  message: string;
  stack: string;
  buildId: string;
  time: string;
}

export interface ClientErrorRecord extends ClientErrorInput {
  id: string;
  count: number;
  firstSeen: string;
  lastSeen: string;
  /** From an older build, quiet past the grace period: kept for history, no longer counted by the client incident. */
  superseded?: boolean;
  supersededAt?: string;
}

/** A bundle frame whose file name matches a private rule. Messages never use it: they fall back to a template. */
export const PRIVATE_DIAGNOSTIC = '[private]';
export const MAX_STACK_FRAMES = 20;

/** Bound UTF-8 bytes, including non-ASCII error messages. */
export function diagnosticText(text: string, maxBytes = 2048): string {
  const encoder = new TextEncoder();
  let bytes = 0, end = 0;
  for (const char of text) {
    bytes += encoder.encode(char).length;
    if (bytes > maxBytes) break;
    end += char.length;
  }
  return text.slice(0, end);
}

/** `extra`: further private rules the caller holds (the server adds its private-routine rule). */
export type PrivateTest = (text: string) => boolean;
const isPrivate = (text: string, extra?: PrivateTest) => isCareerText(text) || Boolean(extra?.(text));

/** `TypeError`, `ChunkLoadError`: an identifier, never free text. */
export function errorName(raw: unknown, extra?: PrivateTest): string {
  return typeof raw === 'string' && /^[A-Za-z_$][\w$]{0,63}$/.test(raw) && !isPrivate(raw, extra) ? raw : 'Error';
}

/** Messages this module writes itself, and plain browser messages that carry no value. */
const FIXED = new Set(['Unhandled promise rejection', 'Page failed', 'Unknown client error', 'Maximum call stack size exceeded', 'Failed to fetch', 'Load failed',
  'A code chunk failed to load', 'ResizeObserver loop completed with undelivered notifications.', 'ResizeObserver loop limit exceeded', 'Script error.']);
const CHUNK = /^(?:Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed|Unable to preload CSS|Loading (?:CSS )?chunk \S+ failed)/;

/**
 * An allowlist of fixed words. No captured value survives: a property name, an identifier, a file name or a server
 * code can be built from data (Sol: `undefined[k]` with `k='SENTINEL_53'`). The bundle `file:line:col` frame in
 * the stack locates the error instead. The one value kept is React's `#N`, a number from React's own error table,
 * and an HTTP status number with the route pattern of the API path. Anything else, including free text with no
 * recognized private word, becomes `Unrecognized error (<name>)`.
 */
const TEMPLATES: ((message: string, extra?: PrivateTest) => string | null)[] = [
  message => FIXED.has(message) ? message : null,
  message => /^NetworkError when attempting to fetch resource\.?$/.test(message) ? 'NetworkError when attempting to fetch resource.' : null,
  message => CHUNK.test(message) ? 'A code chunk failed to load' : null,
  message => /^\S+ is not a function$/.test(message) ? '<identifier> is not a function' : null,
  message => /^\S+ is not defined$/.test(message) ? '<identifier> is not defined' : null,
  message => /^\S+ is not iterable$/.test(message) ? '<identifier> is not iterable' : null,
  message => {
    const m = /^Cannot (read|set) properties of (undefined|null) \((reading|setting) /.exec(message);
    return m ? `Cannot ${m[1]} properties of ${m[2]} (${m[3]} <prop>)` : null;
  },
  message => { const m = /^Minified React error #(\d{1,4})(?!\d)/.exec(message); return m ? `Minified React error #${m[1]}` : null; },
  (message, extra) => {
    const m = /^HTTP status (\d{1,3}) (?:\([^)]*\) )?from (\/api(?:\/[\w:%.-]{1,80}){0,8})$/.exec(message);
    return m ? `HTTP status ${m[1]} from ${apiPattern(m[2], extra)}` : null;
  },
  // The module's own fallback, so a second pass changes nothing.
  (message, extra) => { const m = /^Unrecognized error \(([^)]*)\)$/.exec(message); return m ? `Unrecognized error (${errorName(m[1], extra)})` : null; },
];
export function redactMessage(raw: string, name = 'Error', extra?: PrivateTest): string {
  const message = raw.trim();
  for (const template of TEMPLATES) {
    const kept = template(message, extra);
    if (kept !== null) return diagnosticText(kept);
  }
  return `Unrecognized error (${errorName(name, extra)})`;
}

/** Vite's built asset name: `/assets/<Name>-<hash of 8+ chars>.js`. */
export const BUILT_ASSET = /^\/assets\/[\w.-]{1,80}-[\w-]{8,}\.js$/;
const DEV_SOURCE = /^\/src\/[\w/.-]{1,200}\.(?:ts|tsx|js|jsx)$/;
/** `isSourceFile`: whether `/src/…` is a real file of the source tree (dev only). Without it, no `/src` frame is kept. */
export interface FrameOptions { extra?: PrivateTest; isSourceFile?: (path: string) => boolean }

/** A full frame line only: V8 `    at fn (url:l:c)` / `    at url:l:c`, Firefox and Safari `fn@url:l:c`, or a reduced `path:l:c`. */
function frameLine(line: string): { url: string; line: string; column: string } | null {
  const m = /^\s+at (?:.*? \()?(\S+?):(\d+):(\d+)\)?\s*$/.exec(line) ?? /^[^@\s]*@(\S+?):(\d+):(\d+)$/.exec(line) ?? /^(\S+?):(\d+):(\d+)$/.exec(line);
  return m ? { url: m[1], line: m[2], column: m[3] } : null;
}

/**
 * Bundle frames as `file:line:col`. The header (everything before the first frame line) is the message and is
 * never read (Sol: a property name holding `/assets/SENTINEL_53.js:1:1`). A frame is kept only when its file has
 * the shape of a built asset or is a real dev source file, on the Board's own origin.
 */
export function stackFrames(raw: string, { extra, isSourceFile }: FrameOptions = {}): string {
  const frames: string[] = [];
  for (const text of raw.split('\n')) {
    const frame = frameLine(text);
    if (!frame) continue; // The header (the message), or any other line that is not a frame.
    let path: string;
    try {
      const url = new URL(frame.url, 'http://127.0.0.1');
      if (!/^(?:127\.0\.0\.1|localhost|\[::1\])$/.test(url.hostname) || !/^https?:$/.test(url.protocol)) continue;
      path = url.pathname;
    } catch { continue; }
    const shaped = BUILT_ASSET.test(path) || (DEV_SOURCE.test(path) && !path.includes('..') && Boolean(isSourceFile?.(path)));
    if (!shaped || isPrivate(path, extra)) continue;
    frames.push(`${path}:${frame.line}:${frame.column}`);
    if (frames.length >= MAX_STACK_FRAMES) break;
  }
  return diagnosticText(frames.join('\n'));
}

/**
 * The static path parts of the app's router (`parseRoute` in src/router.tsx), as prefixes; `:id` is any dynamic
 * segment. tests/client-errors.test.ts checks this table against the router, so a new page cannot drift silently.
 */
export const ROUTER_STATIC_PREFIXES: ReadonlySet<string> = new Set([
  '/work-board', '/work', '/work/item', '/work/item/:id', '/tickets', '/projects', '/agents', '/inbox', '/sessions', '/fils', '/reprise', '/reprise/aujourdhui', '/echanges', '/usage',
  '/apprentissage', '/routines', '/workflows', '/roles', '/roles/coach', '/roles/tutor', '/notes', '/main-agents',
  '/calendrier', '/artifacts', '/bibliotheque', '/library', '/sources', '/cours', '/courses',
  '/matin', '/matin/sources', '/matin/:id/sources',
  '/apprendre', '/apprendre/sources', '/apprendre/savoir', '/apprendre/progres',
  '/t3', '/t3/threads', '/t3/threads/:id',
]);

/** A page route keeps only the router's static parts; every other segment (an ID, a title, a slug) becomes `:id`. */
export function routePattern(raw: string): string {
  let pattern = '';
  for (const segment of raw.split(/[?#]/, 1)[0].split('/').filter(Boolean).slice(0, 8)) {
    pattern += ROUTER_STATIC_PREFIXES.has(`${pattern}/${segment}`) ? `/${segment}` : '/:id';
  }
  return pattern || '/';
}

/** An API path keeps `/api` and its resource word; everything after it becomes `:id`. */
export function apiPattern(raw: string, extra?: PrivateTest): string {
  const [, resource, ...rest] = raw.split(/[?#]/, 1)[0].split('/').filter(Boolean).slice(0, 8);
  const word = resource && /^[a-z]{1,30}(?:-[a-z]{1,30}){0,4}$/.test(resource) && !isPrivate(resource, extra) ? resource : resource ? ':id' : '';
  return ['/api', word, ...rest.map(() => ':id')].filter(Boolean).join('/');
}

/** The single redaction both sides apply. Idempotent: the server runs it again on what the browser sent. */
export function redactDiagnostic<T extends Pick<ClientErrorInput, 'route' | 'name' | 'message' | 'stack'>>(value: T, extra?: PrivateTest, isSourceFile?: (path: string) => boolean): T {
  return { ...value, route: routePattern(value.route), name: errorName(value.name, extra), message: redactMessage(value.message, value.name, extra), stack: stackFrames(value.stack, { extra, isSourceFile }) };
}
