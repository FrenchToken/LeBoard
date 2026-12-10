import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import type { Context, Next } from 'hono';
import { matchedRoutes } from 'hono/route';
import { isCareerText, privateWordsRevision } from '../shared/private-text';
import { PRIVATE_RELATION_TEXT } from './relations-privacy';
import { observerRead } from './observer-titles';
import { asObserver } from './observer-scope';
import { WORKFLOW_REPAIR_GET_ROUTES } from './workflow-repair-routes';
import { CUSTOM_WORKFLOW_GET_ROUTES } from './custom-workflows';
import { INTEL_RADAR_GET_ROUTES } from './intel-radar';
import { EVENING_BLOCK_GET_ROUTES } from './evening-block';
import { WHILE_AWAY_GET_ROUTES } from './while-away';
import { MORE_PAGES_GET_ROUTES } from './more-pages';
import { COLLECTIONS_GET_ROUTES } from './collections';

/*
 * #441: one server rule for every observer read (`?observer=1` or its cookie: a tester, a screen capture, an agent).
 *
 * Every GET route under /api declares what an observer receives (OBSERVER_GET_ROUTES):
 * - `filtered`: the JSON leaves the server through `observerFilter`: no private title, text, slug or id;
 * - `refused`: 403 `OBSERVER_PRIVATE` (a raw file, an image or a live feed of private text that no filter can read);
 * - `stream`: a live feed that carries no text of his (a « changed » signal and a build id);
 * - `silent`: a live feed of private text (a conversation's state, terminal output, page requests): an observer gets an
 *   open feed that never sends an event, so its page waits quietly and logs no error.
 * A route with no declaration answers an observer 403 `OBSERVER_UNDECLARED`, and tests/observer-routes.test.ts fails.
 * A `filtered` route that answers something other than JSON is refused too: the filter never lets through what it cannot read.
 */
export type ObserverRule = 'filtered' | 'refused' | 'stream' | 'silent';

const F: ObserverRule = 'filtered', R: ObserverRule = 'refused';
export const OBSERVER_GET_ROUTES: Readonly<Record<string, ObserverRule>> = {
  '/api/display-settings': F, '/api/display-preferences': F, '/api/health': F, '/api/client-errors': F,
  // Multi-user auth & personal workspace session endpoints (OAuth redirects, BYOK keys, and full exports are refused to observers).
  '/api/auth/session': F, '/api/auth/workspace': F, '/api/auth/google/start': R, '/api/auth/google/callback': R,
  '/api/auth/account/keys': R, '/api/auth/account/export': R,
  // The private words themselves: the route answers an observer an empty list (app.ts), and the filter runs after it.
  '/api/private-words': F,
  '/api/calendar': F, '/api/calendar/access': F, '/api/calendar/agent': F,
  '/api/today': F, '/api/today/left': F, '/api/today/qcm': F, '/api/today/verdicts': F, '/api/kickoff': F,
  '/api/work-board': F, '/api/work-board/asked': F,
  '/api/work/projects': F, '/api/work/projects/:ref/home': F,
  '/api/plans': F, '/api/plans/:ref': F,
  // A file he uploaded: raw bytes, never filtered. A linked file's preview and table refuse an observer themselves
  // (ownerOnly in app.ts, 403 OBSERVER_READ_ONLY); the filter stays behind them.
  '/api/work/projects/:id/uploads/:name': R, '/api/work/projects/:id/files/preview': F, '/api/work/projects/:id/files/table': F,
  '/api/work/items/:id/page': F, '/api/work/items/:id/thread': F,
  '/api/mail/state': F, '/api/notes': F, '/api/native/pins': F,
  '/api/live': 'stream',
  // Live feeds of page requests, conversation state and terminal output: text no filter reads on the way.
  '/api/companion/sight/events': 'silent', '/api/sessions/:id/native/events': 'silent', '/api/terminal/:id/events': 'silent',
  '/api/sessions/:id/native': F, '/api/sessions/:id/native/files': F, '/api/sessions/:id/native/commands': F,
  '/api/learning': F, '/api/profile': F, '/api/focus': F,
  '/api/artifacts': F, '/api/artifacts/:id': F, '/api/artifacts/:id/source-versions/:sha256': F, '/api/artifacts/:id/citations/:sha256': F,
  '/api/artifacts/:id/notes': F, '/api/artifacts/:id/work': F,
  '/api/artifacts/:id/probes': R, '/api/probes/:probeId': R,
  '/api/artifacts/:id/rewrites': R, '/api/feedback/rewrites': R,
  '/api/agents/team': F, '/api/agents/layout': F, '/api/agents/map-positions': F, '/api/agents/pins': F, '/api/agents/hidden': F,
  '/api/agents/replay': F, '/api/agents/:id/interventions': F,
  '/api/main-agents': F, '/api/personal-agents': F, '/api/personal-agents/:role': F, '/api/personal-agents/:role/history': F,
  '/api/workflow-settings': F, '/api/workflow-settings/:id': F, '/api/workflow-settings/:id/history': F,
  '/api/courses': F, '/api/courses/:id': F, '/api/courses/:id/work': F,
  '/api/workflows/reader/batches': F, '/api/workflows/reader/batches/:batchId/trace': F,
  '/api/skills-check': F, '/api/workflow-graph': F, '/api/workflow-repairs': F, '/api/workflows': F, '/api/workflows/health': F,
  '/api/install/hold': F, '/api/install/jobs': F,
  '/api/workflows/:id/detail': F, '/api/workflows/:id/stage-settings': F, '/api/workflows/:id/stage-settings/history': F,
  '/api/workflows/:id/documents/:documentId': F, '/api/workflows/morning-brief/sources/history': F,
  '/api/personal/sources/:id': F, '/api/sessions/:id/terminal': F,
  '/api/companion': F, '/api/companion/context': F, '/api/companion/conversations/:id': F, '/api/companion/turns/:id': F,
  '/api/companion/conversations/:id/coordination': F,
  '/api/native-continuations/:id': F,
  '/api/work-brief/status': F, '/api/work-brief/preview': F, '/api/work-brief': F, '/api/work-notes': F,
  '/api/source-peek': R, '/api/source-peek/pdf': R,
  '/api/requests': F, '/api/band': F, '/api/requests/:id': F, '/api/requests/:id/revisions': F, '/api/requests/:id/draft': F,
  '/api/inbox/done': F, '/api/nouveau': F,
  '/api/work/assignments': F, '/api/work/status-moves': F, '/api/inputs/history': F,
  '/api/work': F, '/api/relations': F, '/api/work/index': F,
  '/api/projects/:id/work': F, '/api/tickets/:id/work': F, '/api/sessions/:id/work': F,
  '/api/knowledge/changes': F, '/api/knowledge/stats': F, '/api/knowledge/recall': F, '/api/knowledge/graph': F, '/api/knowledge/health': F,
  '/api/learning/fsrs': F, '/api/learning/error-book': F, '/api/learning/adaptive-profile': F,
  '/api/library/tree': F, '/api/library/folders': F, '/api/library/map': F, '/api/library/templates': F, '/api/library/topics/:id': F, '/api/library/paths': F,
  '/api/graph/knowledge': F, '/api/wikilinks/node': F, '/api/wikilinks/suggest': F,
  '/api/library/paths/:id': F, '/api/library/resolve': F, '/api/library/export': F, '/api/library/deleted': F,
  '/api/pages': F, '/api/pages/mirror': F, '/api/pages/:id': F, '/api/pages/:id/notes': F,
  '/api/catalogue': F, '/api/catalogue/status': F, '/api/catalogue/search': F,
  '/api/ui-usage': F, '/api/night-block/today': F, '/api/night-block/history': F, '/api/feedback-review/today': F,
  '/api/note-outbox': F, '/api/note-outbox/:id/:destination/context': F,
  '/api/sources': F, '/api/sources/:id': F, '/api/sources/:id/notes': F,
  '/api/notes/:id/comments': F,
  '/api/page-notes/:id/chat': F, '/api/page-notes/:id/continued-in-chat': F, '/api/page-notes/:id/context': F,
  // A video frame he captured with a note: an image, never filtered.
  '/api/page-notes/:id/frame': R,
  '/api/page-record': F, '/api/concepts/document-credits': F, '/api/concepts/state': F, '/api/concepts/degrees': F, '/api/mock-rounds': F, '/api/practice/last-seen': F,
  '/api/briefing': F, '/api/workspace': F, '/api/usage': F, '/api/messages': F,
  // #555: model spend from T3, aggregates only (no session path); the filter runs after.
  '/api/usage/spend': F,
  '/api/rooms': F, '/api/rooms/:id': F, '/api/coordination': F,
  '/api/threads/:id': F, '/api/sessions/:id': F,
  // #530 / #729: T3 Code headless engine & threads. Snapshots leave through the filter; the live feed carries conversation text.
  '/api/engine/status': F,
  '/api/t3/overview': F, '/api/t3/sync-status': F, '/api/t3/prefs': F, '/api/t3/threads/:id': F, '/api/t3/threads/:id/events': 'silent',
  // Ticket run history & dispatch targets (handlers return empty sets for observers; filter runs after).
  '/api/ticket-runs': F, '/api/ticket-runs/targets': F,
  // LeClicky voice/model/photo endpoints: owner-only / binary payloads refused to observers.
  '/api/leclicky/models': R, '/api/leclicky/context': R, '/api/leclicky/speak': R,
  '/api/leclicky/photo/search': R, '/api/leclicky/photo/proxy': R,
  // MCP Connectors Hub & inbound export config: owner-only, refused to observers.
  '/api/mcp/connectors': R, '/api/mcp/export-config': R,
  // Each masks for an observer itself (an empty wiki, feedback counts only, no private practice); the filter runs after.
  '/api/wiki': F, '/api/page-feedback': F, '/api/votes': F, '/api/practice': F,
  ...WORKFLOW_REPAIR_GET_ROUTES,
  ...CUSTOM_WORKFLOW_GET_ROUTES,
  ...INTEL_RADAR_GET_ROUTES,
  ...EVENING_BLOCK_GET_ROUTES,
  ...WHILE_AWAY_GET_ROUTES,
  ...MORE_PAGES_GET_ROUTES,
  ...COLLECTIONS_GET_ROUTES,
};

/*
 * Prefixes whose routes need a local tool's bearer credential and refuse any browser Origin (see createApi). A browser in
 * observer mode cannot reach them; tests/observer-routes.test.ts still checks that each of their routes refuses an observer.
 */
export const TOKEN_PREFIXES = ['/input-api/', '/artifact-api/', '/agent-api/', '/calendar-bridge/'] as const;

/** The one write an observer makes: its own click record, kept as `tester` (#425). */
export const OBSERVER_WRITES = new Set(['POST /api/ui-events']);

export const PRIVATE_TEXT = PRIVATE_RELATION_TEXT;
/** An opaque id: the same value gives the same id, so lists keep their keys; nothing of the value can be read back. */
export const opaqueId = (raw: string) => `private:${createHash('sha256').update(raw).digest('hex').slice(0, 24)}`;

/**
 * An id made of random characters (a uuid, `board:<uuid>`, a long hex hash) names nothing: it stays as it is, so the
 * observer's page still joins rows and opens a private project by its id (#458). An id made of words is text and is
 * masked like text.
 */
export const isOpaqueId = (raw: string) => /^(?:[a-z][a-z-]{0,23}:)?(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{24,64})$/i.test(raw);
// A field that names an object: masked with an opaque id, so the page keeps one key per row.
const ID_KEY = /^(?:id|ids|slug|ref|key|parent|anchor)$|(?:Id|Ids|Ref|Refs|Slug|Key)$/;
// Inside a private object, a short machine value in these fields stays: it says what the row is, never what it says.
const KIND_KEY = /^(?:kind|type|state|status|role|provider|lane|priority|tone|mode|phase|level|stage|store|format|lang|mime)$/;
const MACHINE_VALUE = /^[a-z][a-z0-9_.:-]{0,31}$/;
const ISO_TIME = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;

/**
 * One test for every private name in a longer text: a long one anywhere, a short one as a whole word (same rule as
 * relations-privacy). Built once per answer: an answer holds thousands of texts.
 */
function namesMatcher(names: string[]): (raw: string) => boolean {
  if (!names.length) return () => false;
  const escape = (name: string) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const long = names.filter(name => name.length >= 8).map(escape), short = names.filter(name => name.length < 8).map(escape);
  const parts = [...(long.length ? [`(?:${long.join('|')})`] : []), ...(short.length ? [`(?<![\\p{L}\\p{N}])(?:${short.join('|')})(?![\\p{L}\\p{N}])`] : [])];
  const rule = new RegExp(parts.join('|'), 'iu');
  return raw => rule.test(raw);
}

/**
 * An object the Board marks private: `private: true`, a Library entry in the private space, or one that a private local
 * project links (shared/catalogue.ts isPrivateEntry).
 */
const privateObject = (record: Record<string, unknown>) => record.private === true || record.space === 'private'
  || (Array.isArray(record.localProjects) && record.localProjects.some(project => !!project && typeof project === 'object' && (project as { private?: unknown }).private === true));

// A title counts from 4 characters, an id or a slug from 8: a short id (« now ») would mask every sentence that uses the word.
const NAME_FIELDS: [string, number][] = [['title', 4], ['name', 4], ['label', 4], ['slug', 8], ['id', 8], ['ref', 8]];
// A placeholder another rule already wrote (« Private », « [Private content] ») is not a name.
const PLACEHOLDER = /^\[?private\b/i;
const usableName = (name: string, min: number) => name.length >= min && !PLACEHOLDER.test(name);
/** The names a response itself marks private: the title, slug and id of every object with `private: true`. */
function privateNamesIn(value: unknown, out: Set<string>, depth = 0): Set<string> {
  if (depth > 64 || !value || typeof value !== 'object') return out;
  if (Array.isArray(value)) { for (const item of value) privateNamesIn(item, out, depth + 1); return out; }
  const record = value as Record<string, unknown>;
  if (privateObject(record)) for (const [field, min] of NAME_FIELDS) {
    const name = record[field];
    if (typeof name === 'string' && usableName(name.trim(), min) && !isOpaqueId(name.trim())) out.add(name.trim());
  }
  for (const item of Object.values(record)) privateNamesIn(item, out, depth + 1);
  return out;
}

/*
 * A long text (a ticket body, a message) is the costly part of a check: a Board answer holds megabytes of them, mostly the
 * same from one read to the next. Their verdicts are kept across answers until the private words change.
 */
const LONG_TEXT = 512, LONG_TEXT_BUDGET = 32_000_000;
let longVerdicts = new Map<string, boolean>(), longChars = 0, longRevision = -1;
function careerText(text: string): boolean {
  if (text.length < LONG_TEXT) return isCareerText(text);
  const revision = privateWordsRevision();
  if (revision !== longRevision) { longVerdicts = new Map(); longChars = 0; longRevision = revision; }
  let found = longVerdicts.get(text);
  if (found === undefined) {
    found = isCareerText(text);
    if (longChars + text.length > LONG_TEXT_BUDGET) { longVerdicts = new Map(); longChars = 0; }
    longVerdicts.set(text, found); longChars += text.length;
  }
  return found;
}
/**
 * Checks the long texts of an answer a few at a time, giving the event loop back every few milliseconds, so other reads
 * (Today) are served while a large answer (the workspace) is filtered for the first time.
 */
async function checkLongTexts(value: unknown): Promise<void> {
  const texts: string[] = [];
  const collect = (item: unknown, depth: number) => {
    if (typeof item === 'string') { if (item.length >= LONG_TEXT) texts.push(item); return; }
    if (!item || typeof item !== 'object' || depth > 64) return;
    for (const entry of Array.isArray(item) ? item : Object.values(item)) collect(entry, depth + 1);
  };
  collect(value, 0);
  let slice = performance.now();
  for (const text of texts) {
    careerText(text);
    if (performance.now() - slice > 8) { await new Promise(resolve => setImmediate(resolve)); slice = performance.now(); }
  }
}

const isHeading = (block: unknown): block is { type: 'heading'; level?: number; text?: string; id?: string } =>
  !!block && typeof block === 'object' && (block as { type?: unknown }).type === 'heading';

/**
 * An observer's copy of a JSON value. Owner responses never pass here.
 * - An object with `private: true` keeps its shape: an id made of words becomes opaque (a random id stays), its kind,
 *   state and dates stay, every other text becomes « [Private content] ». Everything under it is private too.
 * - Anywhere else, a text with a private word (shared/private-text.ts) or a private name (`names`, plus the names the
 *   response marks private) becomes « [Private content] »; in an id field it becomes an opaque id.
 * - A document's blocks: a section whose heading is private is private down to the next heading of the same level.
 */
export function observerFilter(value: unknown, names: Iterable<string> = []): unknown {
  const known = [...new Set([...names].map(name => name.trim()).filter(name => usableName(name, 4) && !isOpaqueId(name)).concat([...privateNamesIn(value, new Set())]))];
  const named = namesMatcher(known), seen = new Map<string, boolean>();
  // The same text often comes back many times in one answer (a project name on every row): test it once.
  const privateText = (text: string) => {
    let found = seen.get(text);
    if (found === undefined) { found = careerText(text) || named(text); if (text.length < 512) seen.set(text, found); }
    return found;
  };
  const text = (raw: string, key: string, hidden: boolean): string => {
    // An empty text says nothing: a route that already masked a title to '' keeps it.
    if (!raw) return raw;
    if (ID_KEY.test(key)) return isOpaqueId(raw) || !(hidden || privateText(raw)) ? raw : opaqueId(raw);
    if (hidden) return ISO_TIME.test(raw) || (KIND_KEY.test(key) && MACHINE_VALUE.test(raw) && !privateText(raw)) ? raw : PRIVATE_TEXT;
    return privateText(raw) ? PRIVATE_TEXT : raw;
  };
  const blocks = (items: unknown[], key: string, hidden: boolean, depth: number): unknown[] => {
    let sectionLevel = Infinity, sectionHidden = false;
    return items.map(item => {
      if (isHeading(item)) {
        const level = typeof item.level === 'number' ? item.level : 2;
        if (!(sectionHidden && level > sectionLevel)) {
          sectionLevel = level;
          sectionHidden = privateText(item.text ?? '') || privateText(item.id ?? '');
        }
      }
      return visit(item, key, hidden || sectionHidden, depth + 1);
    });
  };
  const visit = (item: unknown, key: string, hidden: boolean, depth: number): unknown => {
    if (typeof item === 'string') return text(item, key, hidden);
    if (!item || typeof item !== 'object') return item;
    // Deeper than any Board answer: nothing below is read, so nothing below is sent.
    if (depth > 64) return null;
    if (Array.isArray(item)) return item.some(isHeading) ? blocks(item, key, hidden, depth) : item.map(entry => visit(entry, key, hidden, depth + 1));
    const record = item as Record<string, unknown>;
    const inside = hidden || privateObject(record);
    const out: Record<string, unknown> = {};
    for (const [field, entry] of Object.entries(record)) {
      // A record keyed by a private id or title keeps one opaque key per entry.
      const name = !isOpaqueId(field) && privateText(field) ? opaqueId(field) : field;
      out[name] = visit(entry, field, inside, depth + 1);
    }
    return out;
  };
  return visit(value, '', false, 0);
}

const refuse = (c: Context, code: 'OBSERVER_PRIVATE' | 'OBSERVER_UNDECLARED') =>
  c.json({ error: 'Observer mode does not read this.', code }, 403);

/** An event stream that stays open and sends only a keep-alive comment: the route's handler never runs. */
function silentFeed(): Response {
  let keep: ReturnType<typeof setInterval> | undefined;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = () => { try { controller.enqueue(new TextEncoder().encode(':\n\n')); } catch { clearInterval(keep); } };
      keep = setInterval(send, 25_000);
      send();
    },
    cancel() { clearInterval(keep); },
  });
  return new Response(body, { headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-store' } });
}

/** The registered GET route a request reached: the first GET pattern without a wildcard (Hono runs it first). */
export const observedRoute = (c: Context): string | null =>
  matchedRoutes(c).find(route => route.method === 'GET' && !route.path.endsWith('*'))?.path ?? null;

/**
 * The /api read guard for observers. It runs before every route: an owner's request passes untouched; an observer's GET
 * runs in the observer scope (no write, see observer-scope.ts) and its answer leaves through `observerFilter`.
 * `privateNames`: the titles, slugs and ids the Board stores as private (local projects, private Library pages), masked
 * wherever they appear.
 */
export function observerReadGuard(privateNames: () => string[] | Promise<string[]>) {
  // The last filtered answers, by the owner's bytes, the private names and the private words: a large unchanged answer
  // (the workspace) is filtered once, not on every poll.
  const filteredCache = new Map<string, string>();
  const filterOnce = async (bytes: Buffer, names: string[]) => {
    const key = createHash('sha1').update(bytes).update(`\0${privateWordsRevision()}\0${names.join('\0')}`).digest('base64');
    let filtered = filteredCache.get(key);
    if (filtered === undefined) {
      const value: unknown = JSON.parse(bytes.toString('utf8'));
      await checkLongTexts(value);
      filtered = JSON.stringify(observerFilter(value, names));
      filteredCache.set(key, filtered);
      let size = 0;
      for (const value of filteredCache.values()) size += value.length;
      for (const old of filteredCache.keys()) { if (filteredCache.size <= 24 && size <= 32_000_000) break; size -= filteredCache.get(old)!.length; filteredCache.delete(old); }
    } else { filteredCache.delete(key); filteredCache.set(key, filtered); }
    return filtered;
  };
  return async (c: Context, next: Next) => {
    if (!observerRead(c) || (c.req.method !== 'GET' && c.req.method !== 'HEAD')) return next();
    const route = observedRoute(c);
    // No route: the /api fallback answers 404 with fixed words.
    if (!route) return asObserver(next);
    const rule = OBSERVER_GET_ROUTES[route];
    if (!rule) return refuse(c, 'OBSERVER_UNDECLARED');
    if (rule === 'refused') return refuse(c, 'OBSERVER_PRIVATE');
    if (rule === 'silent') return silentFeed();
    await asObserver(next);
    if (rule === 'stream') return;
    const res = c.res;
    if (res.status === 204 || res.status === 304 || res.body === null) return;
    if (!(res.headers.get('content-type') ?? '').includes('application/json')) { c.res = undefined; c.res = refuse(c, 'OBSERVER_PRIVATE'); return; }
    let bytes = Buffer.from(await res.arrayBuffer());
    if (res.headers.get('content-encoding') === 'gzip') bytes = gunzipSync(bytes);
    const filtered = await filterOnce(bytes, await privateNames());
    const headers = new Headers(res.headers);
    // The validator and the encoding described the owner's bytes; the outer compression encodes these again.
    for (const name of ['content-encoding', 'content-length', 'etag']) headers.delete(name);
    headers.set('cache-control', 'no-store');
    // Hono copies the old headers into a new response; clear it first so the owner's ETag and encoding stay out.
    c.res = undefined;
    c.res = new Response(filtered, { status: res.status, headers });
  };
}

/**
 * #441: the content server's rule (server/artifact-content.ts): a Library entry is hidden from an observer when it is
 * private by the filter's own marks (private flag, private space, a private local project) or its title has a private
 * word. Read again at most every 5 seconds: the Library list is built from several stores.
 */
export function observerHiddenKeys(entries: () => Promise<{ key: string; title: string; private?: boolean | null; space?: string; localProjects?: { private?: boolean }[] }[]>) {
  let read: { at: number; keys: Promise<Set<string>> } | null = null;
  return async (key: string): Promise<boolean> => {
    if (!read || Date.now() - read.at > 5_000) read = { at: Date.now(), keys: entries().then(list => new Set(list
      .filter(entry => privateObject(entry as Record<string, unknown>) || isCareerText(entry.title)).map(entry => entry.key))) };
    return (await read.keys).has(key);
  };
}
