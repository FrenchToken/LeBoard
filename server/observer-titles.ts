import type { Context } from 'hono';
import type { ThreadDetail, WorkThread } from '../shared/contracts';
import type { NativePinsSnapshot } from '../shared/native-chat';
import type { WorkTicket } from '../shared/work';
import { isCareerText, privateFields } from '../shared/private-text';
import { PRIVATE_RELATION_TEXT } from './relations-privacy';
import type { LinkedFrom, LocalProjectRef, ProjectChild, ProjectHome } from '../shared/work-projects';
import { observerLinkedFrom, projectHidden } from './backlinks';

/*
 * #425: an observer (`?observer=1` or its cookie: a tester, a screen capture) never receives a private work-thread title,
 * thread note or app pin title. The server masks them before the response leaves it; the browser masks them again.
 */
export const observerRead = (c: Context) => /(?:^|;\s*)mb_observer=1(?:;|$)/.test(c.req.header('cookie') ?? '') || c.req.query('observer') === '1';

const mask = (text: string) => isCareerText(text) ? PRIVATE_RELATION_TEXT : text;

export const observerThread = (thread: WorkThread): WorkThread => isCareerText(thread.title) ? { ...thread, title: PRIVATE_RELATION_TEXT } : thread;

export const observerThreadDetail = (detail: ThreadDetail): ThreadDetail => ({
  thread: observerThread(detail.thread),
  events: detail.events.map(event => isCareerText(event.text) ? { ...event, text: PRIVATE_RELATION_TEXT } : event),
});

/*
 * A masked copy keeps the freshness of the view it was made from: the render caches key their deadline on the source
 * object, so `observedSource(copy)` gives it back. Without it, an observer's copy would expire at once (#425).
 */
const sources = new WeakMap<object, object>();
const derived = <T extends object>(source: T, copy: T): T => { sources.set(copy, source); return copy; };
export const observedSource = (value: object): object => sources.get(value) ?? value;

/** A copy: the cached workspace view stays the owner's. */
export const observerWorkspace = <T extends { threads?: WorkThread[]; tickets?: Array<{ private?: boolean }> }>(view: T): T => {
  const threads = view.threads ? view.threads.map(observerThread) : view.threads;
  const tickets = view.tickets ? view.tickets.filter(t => !t.private) : view.tickets;
  return derived(view, { ...view, ...(threads ? { threads } : {}), ...(tickets ? { tickets } : {}) });
};

export const observerPins = (snapshot: NativePinsSnapshot): NativePinsSnapshot => ({
  ...snapshot,
  pins: snapshot.pins.map(pin => ({ ...pin, title: mask(pin.title), directory: pin.directory && isCareerText(pin.directory) ? null : pin.directory })),
});

/** A ticket's work: a related thread (or branch) whose label names the private context is masked (#425). */
export const observerWorkTicket = <T extends Pick<WorkTicket, 'related'> & Partial<Pick<WorkTicket, 'validation'>>>(ticket: T): T => {
  const masked = { ...ticket, related: ticket.related.map(item => isCareerText(item.label) ? { ...item, label: PRIVATE_RELATION_TEXT } : item) };
  // #508 B: his « what to look at » line and an agent's verdict text are free words: a private one never reaches an observer.
  const v = ticket.validation;
  return v && privateFields([v.look, v.summary]) ? { ...masked, validation: { ...v, look: null, summary: null } } : masked;
};

/** A copy of the Work snapshot for an observer; the owner's cached one stays as it is. */
export const observerWork = <T extends { tickets: WorkTicket[] }>(work: T): T => derived(work, { ...work, tickets: work.tickets.filter(t => !t.ticket.private).map(observerWorkTicket) });

/**
 * #446 round 3: an observer never reads a calendar item's notes, nor a Mac calendar event's link (it came from its notes).
 * Both calendar routes (`/api/calendar`, `/api/today`) pass their events through this before answering an observer.
 */
export const observerCalendarEvent = <T extends { source: string; detail?: string | null; link: string | null }>(event: T): T => {
  const { detail: _detail, ...rest } = event;
  return { ...rest, link: event.source === 'eventkit' ? null : event.link } as T;
};

/**
 * #478 part 2: Today's one list merges calendar blocks with his rows, so `/api/today` gives an observer no private block
 * either: a block whose title, notes, link or source names the private topic keeps its time and loses its words, its
 * link and its notes. The page masks it again; this is the server's half.
 */
export const observerTodayEvent = <T extends { source: string; title: string; detail?: string | null; link: string | null; provenance?: unknown; github?: unknown }>(event: T): T => {
  const shown = observerCalendarEvent(event);
  if (!privateFields([event.title, event.detail, event.link, event.provenance, event.github])) return shown;
  const { github: _github, ...rest } = shown as T & { github?: unknown };
  const provenance = event.provenance && typeof event.provenance === 'object' ? { ...(event.provenance as object), label: PRIVATE_RELATION_TEXT, quote: undefined, nativeMessage: undefined } : event.provenance;
  return { ...rest, title: PRIVATE_RELATION_TEXT, link: null, provenance } as T;
};

/*
 * #458 round 3: a project page as an observer receives it. A private project (`private: true`, or a career word in its
 * title) above or below this one keeps its id (it opens by it), never its title or slug: its slug is made from its title.
 * A private parent's goal and dated plan are left out; a private sub-project keeps its counts only (no goal, NOW, dates,
 * references or sub-projects), and its tasks are left out. « Lié depuis » loses every private title and page id.
 */
const hiddenProject = (project: Pick<LocalProjectRef, 'private' | 'title'>) => projectHidden(project);
const maskedRef = <T extends LocalProjectRef>(project: T): T => ({ ...project, title: '', slug: project.id, private: true });
const observerChild = (child: ProjectChild): ProjectChild => hiddenProject(child)
  ? { ...maskedRef(child), now: null, goal: null, timeline: { end: null, milestones: [] }, refs: { pages: [], files: [], urls: [] }, children: [], deeper: 0 }
  : { ...child, children: child.children?.map(observerChild) };

export function observerProjectHome<T extends ProjectHome>(home: T): T {
  const parentHidden = !!home.parent && hiddenProject(home.parent);
  const hiddenIds = new Set<string>();
  const collect = (items: ProjectChild[] | undefined, under: boolean) => items?.forEach(item => {
    const hidden = under || hiddenProject(item);
    if (hidden) hiddenIds.add(item.id);
    collect(item.children, hidden);
  });
  collect(home.children, false);
  return {
    ...home,
    parent: home.parent && parentHidden ? maskedRef(home.parent) : home.parent,
    ancestors: home.ancestors?.map(item => (hiddenProject(item) ? maskedRef(item) : item)),
    parentPlan: parentHidden ? null : home.parentPlan,
    children: home.children.map(observerChild),
    subTasks: home.subTasks.filter(task => !hiddenIds.has(task.project.id) && !hiddenProject(task.project)),
    linkedFrom: home.linkedFrom && observerLinkedFrom(home.linkedFrom),
  };
}

/** #458 round 3: a page's detail as an observer receives it: « Lié depuis » and the projects that link it, masked. */
export function observerPageDetail<T extends { localProjects?: LocalProjectRef[]; linkedFrom?: LinkedFrom[] }>(detail: T): T {
  return { ...detail, localProjects: detail.localProjects?.map(item => (hiddenProject(item) ? maskedRef(item) : item)), linkedFrom: detail.linkedFrom && observerLinkedFrom(detail.linkedFrom) };
}
