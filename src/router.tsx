import { morph } from './lib/motion';
import { useEffect, useMemo, useSyncExternalStore, type ComponentProps } from 'react';
import { navigateToNewBuild } from './lib/clientReliability';
import { hasPendingWrites, leaveAfterSaving } from './lib/pendingWrites';
import type { PersonalRole } from '../shared/personal-agents';
import { sourcePath, type SourceTarget } from '../shared/sources';

export type Route =
  | { view: 'today' }
  | { view: 'workBoard' }
  /** `/matin`: today's brief; `/matin/YYYY-MM-DD`: that day's edition; `…/sources`: its sources and diagnostics. */
  | { view: 'briefing'; date: string | null; panel: BriefingPanel; targetId?:string }
  /**
   * `/reprise`: this morning's work recall; `/reprise/YYYY-MM-DD`: the recall prepared that morning;
   * `/reprise/aujourdhui`: today's activity so far, kept apart from any recall.
   */
  | { view: 'workBrief'; date: string | null; panel: WorkBriefPanel }
  /** `project`: `?projet=<number>` opens that project's board, `?projet=aucun` the tickets without project. */
  | { view: 'tickets'; id: string | null; project: string | null; /** `/projects/<slug or id>`: a local project's Home (#193). */ home?: boolean }
  /** `/work/item/<key>`: one Work item as a full page (15/11). The key is a board card key or an item id. */
  | { view: 'workItem'; key: string }
  /** `query`: the roster filters (`?provider=…&project=…&input=1…`), kept in the address so a reload or a link keeps them. */
  | { view: 'agents'; id: string | null; query: string }
  /** `/inbox`: questions you owe, answered and closed; `/inbox/:id`: one question in full. */
  | { view: 'inbox'; id: string | null; query: string }
  | { view: 'exchanges'; agent: string | null; ticket: string | null; chain: string | null }
  | { view: 'threads'; id: string | null }
  /** `flow`: `?flux=fil:<threadId>` or `?flux=tache:<ticketId>` scopes Usage to that work. */
  | { view: 'usage'; flow: string | null }
  /** `/apprentissage`: goal, next action, skills and attempts; `/apprentissage/:skillId` opens one skill. Read-only. */
  | { view: 'learning'; skillId: string | null }
  /** `/workflows/:id`: one workflow, its steps, its runs and its settings; `?document=<key>` opens a run's document. */
  | { view: 'workflows'; id: string; document: string | null }
  /** `/workflows`: the list (default) or `?tab=map` the data map; `?focus=<workflow or data id>` selects on the map. */
  | { view: 'workflowGraph'; tab: WorkflowTab; focus: string | null; only: string | null }
  /** `/routines` and `/routines/:key`: the old Routines page, now redirected to Workflows. */
  | { view: 'legacy-routine'; id: string | null; query: string }
  /** `/calendrier`: Owner's calendar; `?vue=jour|semaine|mois` picks the view, `?date=YYYY-MM-DD` the day shown. */
  | { view: 'calendar'; mode: CalendarMode; date: string | null }
  /** `/notes`: Owner's notes; `/notes/:id` opens one in the editor. */
  | { view: 'notes'; id: string | null }
  /** `/more` (and `/more/:tab`): custom pages hub. */
  | { view: 'more'; tab: string | null }
  /** `/collections` and `/crm` (plus `/:id`): native flexible Object / CRM / Table collections. */
  | { view: 'collections'; id: string | null }
  /**
   * `/bibliotheque`: registered documents (`?kind=…&project=…&q=…`);
   * `/bibliotheque/:id`: one document in the reader (`?question=…` selects a question, `?revision=…` pins an earlier revision).
   */
  /** `/artifacts`: agent HTML pages; `/artifacts/:id` one page, `?v=<n>` an earlier version. */
  | { view: 'artifacts'; id: string | null; version: number | null }
  | { view: 'library'; id: string | null; query: string }
  /** `/sources/:id`: one raw source in the reader (#157); `#q=<exact>&p=<prefix>` or `#claim=<id>` opens a passage. */
  | { view: 'source'; id: string }
  /**
   * `/cours`: consolidated courses; `/cours/:id`: one course, its structure, concept map, attempts and next question;
   * `/cours/:id/:documentId`: one lesson read in that course (`/cours/-/:documentId` for a lesson no course lists yet),
   * with the same `?question=…`, `?revision=…` and `?view=original` as the library reader.
   */
  | { view: 'courses'; id: string | null; lesson?: string | null; query?: string }
  /**
   * `/apprendre`: one learning space, three tabs sharing one tree (agora 2026-10-25, D19).
   * `sources`: `/apprendre/sources`, `/apprendre/sources/:id` (a collection or an isolated resource),
   * `/apprendre/sources/:collectionId/:documentId` (a document read in its collection), with the reader's
   * `?question=…`, `?revision=…`, `?view=original`. `savoir`: `/apprendre/savoir`, `/apprendre/savoir/:conceptId`.
   * `progres`: `/apprendre/progres`, `/apprendre/progres/:skillId`, `?axe=<axisId>` brings an axis into view.
   * `tests-blancs`: `/apprendre/tests-blancs`, the Mock rounds tab (#526); `cours`: `/apprendre/cours`, the Courses tab (#526). No deeper address.
   * `tab` null: the bare `/apprendre` (and `/learn`), which opens the main Learning page (`progres`, #292).
   * Sources is no longer a tab (#292): the bare `/apprendre/sources` opens the Library; a collection or a
   * document under it still opens in Learn's reader.
   */
  | { view: 'apprendre'; tab: ApprendreTab | null; id: string | null; sub: string | null; query: string }
  /**
   * `/roles/coach`, `/roles/tutor`: the role's one always-on chat. `segment`: an old `?segment=<nativeId>` link,
   * read only to be dropped from the address (the page shows the same single chat).
   */
  | { view: 'role'; role: PersonalRole; segment: string | null }
  /**
   * `/main-agents/:entryId`: one main agent at an address that names its directory entry, not a native ID: the page
   * follows the entry to whatever conversation the server reports for it now.
   */
  | { view: 'mainAgent'; id: string; query: string }
  /** Links from the first version: `/sessions` and `/sessions/:id` now open Agents. */
  | { view: 'legacy-session'; id: string | null }
  /** `/t3/threads/:id`: one T3 Code thread, read only (#530, slice 2b). Reached by a direct address only; no link points here yet. */
  | { view: 't3Studio'; threadId: string | null }
  | { view: 't3Thread'; id: string }
  | { view: 'missing' };

export type BriefingPanel = 'brief' | 'sources';
export type WorkflowTab = 'list' | 'map';
/** Old Routines page keys and the Board routine each one is. */
const ROUTINE_KEYS: Record<string, string> = { brief: 'morning-brief', recall: 'work-recall', evening: 'evening-course', review: 'teaching-review', memory: 'memory-consolidation', watch: 'watch', reader: 'reader', coach: 'coach', tutor: 'tutor', feedback: 'feedback-review' };
export const routineRedirect = (id: string | null, query: string) => {
  const to = id ? `/workflows/${encodeURIComponent(ROUTINE_KEYS[id] ?? id)}` : '/workflows';
  return query && query !== '?' ? `${to}${query.startsWith('?') ? query : `?${query}`}` : to;
};
export type ApprendreTab = 'sources' | 'savoir' | 'progres' | 'tests-blancs' | 'cours';
const APPRENDRE_TABS: readonly ApprendreTab[] = ['sources', 'savoir', 'progres', 'tests-blancs', 'cours'];
export type CalendarMode = 'day' | 'week' | 'month';
const CALENDAR_MODE: Record<string, CalendarMode> = { jour: 'day', semaine: 'week', mois: 'month' };
export type WorkBriefPanel = 'recall' | 'today';
const TODAY_SLUG = 'aujourdhui';

const NAV_EVENT = 'master-board:navigate';
const DAY = /^\d{4}-\d{2}-\d{2}$/;

function parseBriefing(parts: string[]): Route {
  const rest = parts.slice(1);
  const panel: BriefingPanel = rest[rest.length - 1] === 'sources' ? 'sources' : 'brief';
  if (panel === 'sources') rest.pop();
  if (rest.length === 0) return { view: 'briefing', date: null, panel };
  return rest.length === 1 && DAY.test(rest[0]) ? { view: 'briefing', date: rest[0], panel } : { view: 'missing' };
}

function subscribe(callback: () => void) {
  window.addEventListener('popstate', callback);
  window.addEventListener(NAV_EVENT, callback);
  return () => {
    window.removeEventListener('popstate', callback);
    window.removeEventListener(NAV_EVENT, callback);
  };
}

const currentLocation = () => window.location.pathname + window.location.search;

export function parseRoute(location: string): Route {
  const url = new URL(location, 'http://board.local');
  const parts = url.pathname.split('/').filter(Boolean);
  if (parts.length === 0) return { view: 'today' };
  if (parts[0] === 'matin' && parts.length <= 3) {const route=parseBriefing(parts),targetId=url.searchParams.get('story');return route.view==='briefing'&&targetId?{...route,targetId}:route;}
  if ((parts[0] === 'cours' || parts[0] === 'courses') && parts.length === 3) {
    try { return { view: 'courses', id: decodeURIComponent(parts[1]), lesson: decodeURIComponent(parts[2]), query: url.search }; } catch { return { view: 'missing' }; }
  }
  if (parts[0] === 'apprendre') return parseApprendre(parts.slice(1), url.search);
  // `/learn`: the English name of the Learn entry; it opens the main Learning page (#292).
  if (parts[0] === 'learn' && parts.length === 1) return { view: 'apprendre', tab: null, id: null, sub: null, query: url.search };
  if (parts[0] === 'work' && parts[1] === 'item' && parts.length === 3) {
    try { return { view: 'workItem', key: decodeURIComponent(parts[2]) }; } catch { return { view: 'missing' }; }
  }
  if (parts[0] === 't3' && parts.length === 1) {
    return { view: 't3Studio', threadId: url.searchParams.get('thread') || null };
  }
  if (parts[0] === 't3' && parts[1] === 'threads' && parts.length === 3) {
    try { return { view: 't3Thread', id: decodeURIComponent(parts[2]) }; } catch { return { view: 'missing' }; }
  }
  if (parts.length > 2) return { view: 'missing' };
  let id: string | null = null;
  if (parts[1] !== undefined) {
    try { id = decodeURIComponent(parts[1]); } catch { return { view: 'missing' }; }
  }
  switch (parts[0]) {
    case 'work-board': return { view: 'workBoard' };
    case 'tickets': return { view: 'tickets', id, project: url.searchParams.get('projet') };
    case 'projects': return id ? { view: 'tickets', id: null, project: id, home: true } : { view: 'tickets', id: null, project: null };
    case 'agents': return { view: 'agents', id, query: url.search };
    case 'inbox': return { view: 'inbox', id, query: url.search };
    case 'sessions': return { view: 'legacy-session', id };
    case 'fils': return { view: 'threads', id };
    case 'reprise':
      if (id === null) return { view: 'workBrief', date: null, panel: 'recall' };
      if (id === TODAY_SLUG) return { view: 'workBrief', date: null, panel: 'today' };
      return DAY.test(id) ? { view: 'workBrief', date: id, panel: 'recall' } : { view: 'missing' };
    case 'echanges':
      return id === null
        ? { view: 'exchanges', agent: url.searchParams.get('agent'), ticket: url.searchParams.get('ticket'), chain: url.searchParams.get('chain') }
        : { view: 'missing' };
    case 'usage': return id === null ? { view: 'usage', flow: url.searchParams.get('flux') } : { view: 'missing' };
    case 'apprentissage': return { view: 'learning', skillId: id };
    case 'routines': return { view: 'legacy-routine', id, query: url.search };
    case 'workflows': return id === null
      ? { view: 'workflowGraph', tab: url.searchParams.get('tab') === 'map' ? 'map' : 'list', focus: url.searchParams.get('focus'), only: url.searchParams.get('only') }
      : { view: 'workflows', id, document: url.searchParams.get('document') };
    case 'roles': return id === 'coach' || id === 'tutor' || id === 'editor' ? { view: 'role', role: id, segment: url.searchParams.get('segment') || null } : { view: 'missing' };
    case 'notes': return { view: 'notes', id };
    case 'more':
    case 'plus': return { view: 'more', tab: id };
    case 'collections':
    case 'crm': return { view: 'collections', id };
    case 'main-agents': return id ? { view: 'mainAgent', id, query: url.search } : { view: 'agents', id: null, query: url.search };
    // #398: English names an agent may type for a sidebar entry: `/calendar`, `/today` and `/work` open the same pages.
    case 'today': return id === null ? { view: 'today' } : { view: 'missing' };
    case 'work': return id === null ? { view: 'tickets', id: null, project: url.searchParams.get('projet') } : { view: 'missing' };
    case 'calendar':
    case 'calendrier': {
      if (id !== null) return { view: 'missing' };
      const date = url.searchParams.get('date');
      return { view: 'calendar', mode: CALENDAR_MODE[url.searchParams.get('vue') ?? ''] ?? 'week', date: date && DAY.test(date) ? date : null };
    }
    // `/library` and `/courses`: English aliases from earlier server links; the board itself links the French paths.
    case 'artifacts': { const v = Number(url.searchParams.get('v')); return { view: 'artifacts', id, version: Number.isInteger(v) && v > 0 ? v : null }; }
    case 'bibliotheque': case 'library': return { view: 'library', id, query: url.search };
    // A raw source; `/sources` alone is the Library, where sources sit under their topics.
    case 'sources': return id ? { view: 'source', id } : { view: 'library', id: null, query: url.search };
    case 'cours': case 'courses': return { view: 'courses', id };
    default: return { view: 'missing' };
  }
}

function parseApprendre(rest: string[], query: string): Route {
  if (rest.length === 0) return { view: 'apprendre', tab: null, id: null, sub: null, query };
  const tab = APPRENDRE_TABS.find(value => value === rest[0]);
  // A document in its collection takes two segments; every other page one at most.
  if (!tab || rest.length > (tab === 'sources' ? 3 : tab === 'tests-blancs' || tab === 'cours' ? 1 : 2)) return { view: 'missing' };
  try {
    const [id = null, sub = null] = rest.slice(1).map(decodeURIComponent);
    return { view: 'apprendre', tab, id, sub, query };
  } catch { return { view: 'missing' }; }
}

/** The reader's own place in a document: a question, a revision, the original layout, a place in the original. */
export interface ReadingOptions { question?: string | null; revision?: string | null; view?: 'original' | null; at?: string | null }

export function readingQuery(options: ReadingOptions = {}): string {
  const query = new URLSearchParams();
  if (options.question) query.set('question', options.question);
  if (options.revision) query.set('revision', options.revision);
  if (options.view) query.set('view', options.view);
  if (options.at) query.set('at', options.at);
  const search = query.toString();
  return search ? `?${search}` : '';
}

export const paths = {
  today: () => '/',
  workBoard: () => '/work-board',
  briefing: (date?: string | null, story?: string | null) =>
    `${date ? `/matin/${encodeURIComponent(date)}` : '/matin'}${story ? `?story=${encodeURIComponent(story)}#story-${encodeURIComponent(story)}` : ''}`,
  /** The sources of that edition; `source` lands on one of them. */
  briefingSources: (date?: string | null, source?: string | null, targetId?:string) =>
    `${date ? `/matin/${encodeURIComponent(date)}` : '/matin'}/sources${targetId?`?story=${encodeURIComponent(targetId)}`:''}${source ? `#source-${encodeURIComponent(source)}` : ''}`,
  /** `topic` lands on that topic of the recall. */
  workBrief: (date?: string | null, topic?: string | null) =>
    `${date ? `/reprise/${encodeURIComponent(date)}` : '/reprise'}${topic ? `#topic-${encodeURIComponent(topic)}` : ''}`,
  /** Today's activity: always today, never a selected date. */
  workBriefToday: () => `/reprise/${TODAY_SLUG}`,
  tickets: (id?: string | null, project?: string | null) => {
    const path = id ? `/tickets/${encodeURIComponent(id)}` : '/tickets';
    return project ? `${path}?projet=${encodeURIComponent(project)}` : path;
  },
  /** One Work item as a full page. */
  workItem: (key: string) => `/work/item/${encodeURIComponent(key)}`,
  t3Studio: (threadId?: string | null) => (threadId ? `/t3?thread=${encodeURIComponent(threadId)}` : '/t3'),
  t3Thread: (id: string) => `/t3/threads/${encodeURIComponent(id)}`,
  agents: (id?: string | null, query?: string) => `${id ? `/agents/${encodeURIComponent(id)}` : '/agents'}${query && query !== '?' ? (query.startsWith('?') ? query : `?${query}`) : ''}`,
  rooms: (id?: string | null) => `/agents/rooms${id ? `?room=${encodeURIComponent(id)}` : ''}`,
  inbox: (id?: string | null, query?: string) => `${id ? `/inbox/${encodeURIComponent(id)}` : '/inbox'}${query && query !== '?' ? (query.startsWith('?') ? query : `?${query}`) : ''}`,
  /** Existing call sites; conversations now live under /agents. */
  sessions: (id?: string | null) => (id ? `/agents/${encodeURIComponent(id)}` : '/agents'),
  exchanges: (filter: { agent?: string | null; ticket?: string | null; chain?: string | null } = {}) => {
    const query = new URLSearchParams();
    if (filter.agent) query.set('agent', filter.agent);
    if (filter.ticket) query.set('ticket', filter.ticket);
    if (filter.chain) query.set('chain', filter.chain);
    const search = query.toString();
    return search ? `/echanges?${search}` : '/echanges';
  },
  threads: (id?: string | null) => (id ? `/fils/${encodeURIComponent(id)}` : '/fils'),
  usage: (flow?: string | null) => (flow ? `/usage?flux=${encodeURIComponent(flow)}` : '/usage'),
  learning: (skillId?: string | null) => (skillId ? `/apprentissage/${encodeURIComponent(skillId)}` : '/apprentissage'),
  /** Learn: the main Learning page (#292). */
  learn: () => '/apprendre',
  /** One workflow's page; without an id, the Workflows list. */
  workflows: (id?: string | null, document?: string | null) => (id ? `/workflows/${encodeURIComponent(id)}${document ? `?document=${encodeURIComponent(document)}` : ''}` : '/workflows'),
  /** The list, or the data map with an optional selection and "show only" workflow. */
  workflowGraph: (options: { tab?: WorkflowTab; focus?: string | null; only?: string | null } = {}) => {
    const query = new URLSearchParams();
    if (options.tab === 'map') query.set('tab', 'map');
    if (options.focus) query.set('focus', options.focus);
    if (options.only) query.set('only', options.only);
    const search = query.toString();
    return search ? `/workflows?${search}` : '/workflows';
  },
  /** A main role's one chat (it leads to its main-agent page). */
  role: (role: PersonalRole) => `/roles/${role}`,
  notes: (id?: string | null) => (id ? `/notes/${encodeURIComponent(id)}` : '/notes'),
  more: (tab?: string | null) => (tab ? `/more/${encodeURIComponent(tab)}` : '/more'),
  collections: (id?: string | null) => (id ? `/collections/${encodeURIComponent(id)}` : '/collections'),
  /** One main agent, by its directory entry: stable while its native conversation advances. */
  mainAgent: (entryId: string) => `/main-agents/${encodeURIComponent(entryId)}`,
  calendar: (mode: CalendarMode = 'week', date?: string | null) => {
    const query = new URLSearchParams();
    if (mode !== 'week') query.set('vue', mode === 'day' ? 'jour' : 'mois');
    if (date) query.set('date', date);
    const search = query.toString();
    return search ? `/calendrier?${search}` : '/calendrier';
  },
  /** Agent HTML pages; `version` pins an earlier version. */
  artifacts: (id?: string | null, version?: number | null) => `${id ? `/artifacts/${encodeURIComponent(id)}` : '/artifacts'}${id && version ? `?v=${version}` : ''}`,
  library: (id?: string | null, query?: string) => `${id ? `/bibliotheque/${encodeURIComponent(id)}` : '/bibliotheque'}${query && query !== '?' ? (query.startsWith('?') ? query : `?${query}`) : ''}`,
  /** One document; `question` selects one of its questions, `revision` pins that revision. */
  artifact: (id: string, options: { question?: string | null; revision?: string | null } = {}) => {
    const query = new URLSearchParams();
    if (options.question) query.set('question', options.question);
    if (options.revision) query.set('revision', options.revision);
    const search = query.toString();
    return `/bibliotheque/${encodeURIComponent(id)}${search ? `?${search}` : ''}`;
  },
  courses: (id?: string | null) => (id ? `/cours/${encodeURIComponent(id)}` : '/cours'),
  /** One raw source in the reader; `target` opens a passage, a claim or a thread. */
  source: (id: string, target?: SourceTarget) => sourcePath(id, target),
  /** One lesson in a course; `-` as the course for a lesson no course lists yet. */
  lesson: (courseId: string, id: string, options: { question?: string | null; revision?: string | null; view?: 'original' | null } = {}) => {
    const query = new URLSearchParams();
    if (options.question) query.set('question', options.question);
    if (options.revision) query.set('revision', options.revision);
    if (options.view) query.set('view', options.view);
    const search = query.toString();
    return `/cours/${encodeURIComponent(courseId)}/${encodeURIComponent(id)}${search ? `?${search}` : ''}`;
  },
  /** A collection or isolated resource, or a document read in its collection; with no `id`, an old link that opens the Library (#292). */
  sources: (id?: string | null, documentId?: string | null, options: ReadingOptions = {}, hash?: string | null) => {
    const segments = ['apprendre', 'sources', ...(id ? [id] : []), ...(id && documentId ? [documentId] : [])];
    return `/${segments.map(encodeURIComponent).join('/')}${id ? readingQuery(options) : ''}${hash ? `#${hash}` : ''}`;
  },
  /** Learn's Topics: every topic by axis (`pathId`: one path's steps instead), or one topic (an old concept ID still opens it). */
  savoir: (topicId?: string | null, pathId?: string | null) =>
    `${topicId ? `/apprendre/savoir/${encodeURIComponent(topicId)}` : '/apprendre/savoir'}${pathId ? `?path=${encodeURIComponent(pathId)}` : ''}`,
  /** Learn's Courses tab (#526). A course itself opens at `paths.sources(courseId)`. */
  courseList: () => '/apprendre/cours',
  /** Learn's Mock rounds tab (#526). */
  mockRounds: () => '/apprendre/tests-blancs',
  /** Learn's main page (route `progres`, tab "Overview"); `axis` brings that axis into view, `skillId` opens one skill. */
  progres: (skillId?: string | null, axis?: string | null) =>
    `${skillId ? `/apprendre/progres/${encodeURIComponent(skillId)}` : '/apprendre/progres'}${axis ? `?axe=${encodeURIComponent(axis)}` : ''}`,
};

/**
 * After code changed the address itself (a hash set by an explicit choice, as
 * a link would): tells listeners such as the assistant's page line. Never for
 * anything inferred from scrolling.
 */
export function notifyLocation() {
  window.dispatchEvent(new Event(NAV_EVENT));
}

export function navigate(to: string, options: { replace?: boolean } = {}) {
  if (to === currentLocation()) return;
  // An unsaved write (a note whose save failed) holds the page and its text until a save succeeds (pendingWrites.ts).
  leaveAfterSaving(() => {
    // After a new build: a full load of the new HTML and its chunks.
    if (navigateToNewBuild(to, options.replace)) return;
    morph(() => {
      if (options.replace) window.history.replaceState(null, '', to);
      else window.history.pushState(null, '', to);
      window.dispatchEvent(new Event(NAV_EVENT));
    });
  });
}

/*
 * The Back and Forward buttons change the address before anyone can refuse. With an unsaved write, this first
 * listener (registered at load, before the router's own) puts the page back and holds the move like `navigate`.
 */
const fullLocation = () => window.location.pathname + window.location.search + window.location.hash;
let shownLocation = typeof window === 'undefined' ? '/' : fullLocation();
/** The page shown before this one (another path, not another place on the same page): a reader's Back names it. */
let previous: string | null = null;
const moved = () => {
  const next = fullLocation();
  if (new URL(next, 'http://board.local').pathname !== new URL(shownLocation, 'http://board.local').pathname) previous = shownLocation;
  shownLocation = next;
};
export const previousLocation = () => previous;
if (typeof window !== 'undefined') {
  window.addEventListener(NAV_EVENT, moved);
  window.addEventListener('popstate', event => {
    if (!hasPendingWrites()) { moved(); return; }
    event.stopImmediatePropagation();
    const target = fullLocation();
    window.history.pushState(null, '', shownLocation);
    leaveAfterSaving(() => {
      if (navigateToNewBuild(target)) return;
      window.history.pushState(null, '', target);
      window.dispatchEvent(new Event(NAV_EVENT));
    });
  });
}

export function useRoute(): Route {
  const location = useSyncExternalStore(subscribe, currentLocation, () => '/');
  return useMemo(() => parseRoute(location), [location]);
}

export function Redirect({ to }: { to: string }) {
  useEffect(() => { navigate(to, { replace: true }); }, [to]);
  return null;
}

type LinkProps = Omit<ComponentProps<'a'>, 'href'> & { to: string; replace?: boolean };

export function Link({ to, replace, onClick, ...rest }: LinkProps) {
  return (
    <a
      {...rest}
      href={to}
      onClick={event => {
        onClick?.(event);
        if (event.defaultPrevented || event.button !== 0) return;
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        if (rest.target && rest.target !== '_self') return;
        event.preventDefault();
        navigate(to, { replace });
      }}
    />
  );
}
