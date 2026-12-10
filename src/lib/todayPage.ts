import { projectForPath, projectForRepository } from '../../shared/project-settings';
import { boardSettings } from '../../shared/board-settings';
import type { CalendarEvent } from '../../shared/calendar';
import { isPrivatePlaceholder } from './privateName';
import type { AgentSession } from '../../shared/contracts';
import type { TodayAction } from '../../shared/personal';
import type { WorkAgent, WorkSnapshot } from '../../shared/work';
import type { RepairIncident } from '../../shared/workflow-repair';
import { fieldStrings, isCareerText, privateFields } from '../../shared/private-text';
import { parisDay } from './personal';
import { shownState } from './workCardAgents';

/*
 * Pure readings for the Today page (3/11). The page answers four questions in this order: what the Coach asks of
 * him today, what waits on him, how his projects stand, and what is broken. Nothing here is guessed: a time is
 * read from the Coach's own words, a project from a folder or a repository, a failure from an open repair.
 */

/* ───────────── Time estimates ───────────── */

const UNIT = String.raw`(\d+(?:[.,]\d+)?)\s*(h|hrs?|hours?|heures?|min|mins|minutes?|mn)\b(?:\s*(\d{1,2})(?!\s*(?:h|min|mn|\d)))?`;
const PAREN = new RegExp(String.raw`\s*\(([^()]*?\d[^()]*?)\)`, 'giu');
const ANY = new RegExp(UNIT, 'iu');

function minutesIn(text: string): number | null {
  const match = ANY.exec(text);
  if (!match) return null;
  const value = Number(match[1].replace(',', '.'));
  const hours = /^h/i.test(match[2]);
  const total = hours ? value * 60 + (match[3] ? Number(match[3]) : 0) : value;
  return Number.isFinite(total) && total > 0 && total <= 24 * 60 ? Math.round(total) : null;
}

/**
 * The time the Coach wrote for an action: "(5 min)", "(1 h of yours)", "(1 h 30)", or ", 5 min" in the title;
 * else a bracketed time in the detail. A number without a unit is never a time.
 */
export function estimateMinutes(title: string, detail?: string | null): number | null {
  for (const match of title.matchAll(PAREN)) {
    const minutes = minutesIn(match[1]);
    if (minutes !== null) return minutes;
  }
  const inTitle = minutesIn(title);
  if (inTitle !== null) return inTitle;
  for (const match of (detail ?? '').matchAll(PAREN)) {
    const minutes = minutesIn(match[1]);
    if (minutes !== null) return minutes;
  }
  return null;
}

/** The title without the time it carries: the time has its own column. */
export function titleWithoutTime(title: string): string {
  let out = title.replace(PAREN, (whole, inner: string) => (minutesIn(inner) !== null ? '' : whole));
  out = out.replace(new RegExp(String.raw`[,;·–-]\s*${UNIT}\s*$`, 'iu'), '');
  return out.trim() || title.trim();
}

/** 5 → "5 min", 60 → "1 h", 75 → "1 h 15". */
export function formatMinutes(minutes: number): string {
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60), rest = minutes % 60;
  return rest ? `${hours} h ${String(rest).padStart(2, '0')}` : `${hours} h`;
}

/* ───────────── The Coach's plan ───────────── */

interface PlanBase {
  key: string; verdictId: string; title: string; detail: string | null; link: string | null; minutes: number | null; start: string | null;
  /** Its title, detail or link names the private topic (privateRow): shown as "Private action" until he reveals it. */
  private: boolean;
}
export type PlanEntry = (PlanBase & { kind: 'action'; action: TodayAction }) | (PlanBase & { kind: 'event'; event: CalendarEvent });

/**
 * The one privacy gate of Today (Sol's review, 3/11). A row is private when ANY of its strings names the private topic:
 * title, detail, note, link URL, reason, summary, card question, options. Then every string and every href of that
 * row is replaced until he reveals it (lib/todayPrivacy). Pass every field the row could show; nested values count.
 */
export const privateRow = (fields: unknown[]): boolean => privateFields(fields) || fieldStrings(fields).some(isPrivatePlaceholder);

/** A Coach action that names the private topic: by its title, its detail or its link. */
export const isPrivateAction = (title: string, detail?: string | null, link?: string | null) => privateRow([title, detail, link]);

/**
 * Whether private rows show their words. Only his choice (a click, remembered by this browser) reveals them; an observer
 * (`?observer=1`, a simulated user or a shared screen) never sees them, whatever the click state says.
 */
export const revealPrivate = (clicked: boolean, observer: boolean) => clicked && !observer;

 
export const SHOW_PRIVATE_KEY = 'mb.showPrivate';
/** Today's key before the choice covered every page. Read once, moved to SHOW_PRIVATE_KEY, then removed. */
export const LEGACY_SHOW_PRIVATE_KEY = 'mb.today.showPrivate';
type KeyStore = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/**
 * The remembered choice: '1' Show, '0' Hide, nothing stored Show (#478). An observer never reads it. Storage that is
 * missing or throws (a private window, blocked site data) reads as masked: the Board cannot keep his Hide there.
 */
export function storedReveal(storage: KeyStore | null | undefined, observer: boolean): boolean {
  if (observer || !storage) return false;
  try {
    let current = storage.getItem(SHOW_PRIVATE_KEY);
    const legacy = storage.getItem(LEGACY_SHOW_PRIVATE_KEY);
    if (legacy !== null) {
      storage.removeItem(LEGACY_SHOW_PRIVATE_KEY);
      if (current === null) { current = legacy === '1' ? '1' : '0'; storage.setItem(SHOW_PRIVATE_KEY, current); }
    }
    return current !== '0';
  } catch { return false; }
}

/** Remembers his choice: Show stores '1', Hide stores '0'. An observer never writes. A refused write keeps the page's state. */
export function storeReveal(storage: KeyStore | null | undefined, show: boolean, observer: boolean): void {
  if (observer || !storage) return;
  try {
    storage.removeItem(LEGACY_SHOW_PRIVATE_KEY);
    storage.setItem(SHOW_PRIVATE_KEY, show ? '1' : '0');
  } catch { /* Kept for this page only. */ }
}

/** A pending calendar proposal that names the private topic: by its title, its detail, its link, or what it would change. */
export const isPrivateProposal = (event: Pick<CalendarEvent, 'title' | 'detail' | 'proposal' | 'link'>) =>
  privateRow([event.title, event.detail, event.link, event.proposal]);

/** The Paris day an action belongs to: its slot when it has one, else its date. */
const actionDay = (action: TodayAction) => (action.start ? parisDay(action.start) : action.date);

/**
 * Today's open asks from the Coach, numbered in this order: timed ones by their hour, then the rest as the Coach
 * wrote them. Two sources: its dated actions (`coach/today.json`) and calendar items it created on the Board.
 * A dated action also shows in the calendar as `coach:<id>`: it is listed once, from the file.
 */
export function coachPlan(actions: TodayAction[] | null | undefined, events: CalendarEvent[] | null | undefined, day: string): PlanEntry[] {
  const fromFile: PlanEntry[] = (actions ?? []).filter(action => action.state === 'open' && actionDay(action) === day).map(action => ({
    kind: 'action', key: `coach:${action.id}`, verdictId: `coach:${action.id}`,
    title: titleWithoutTime(action.title), detail: action.detail, link: action.link,
    minutes: estimateMinutes(action.title, action.detail) ?? spanMinutes(action.start, action.end),
    start: action.start ?? null, private: isPrivateAction(action.title, action.detail, action.link), action,
  }));
  const listed = new Set(fromFile.map(entry => entry.key));
  const fromCalendar: PlanEntry[] = (events ?? [])
    .filter(event => event.createdBy === 'coach' && event.state === 'planned' && !event.id.startsWith('coach:') && !listed.has(event.id) && parisDay(event.allDay ? `${event.start.slice(0, 10)}T12:00:00Z` : event.start) === day)
    .map(event => ({
      kind: 'event', key: event.id, verdictId: event.id, title: titleWithoutTime(event.title), detail: event.detail ?? null, link: event.link,
      minutes: estimateMinutes(event.title, event.detail) ?? (event.allDay ? null : spanMinutes(event.start, event.end)), start: event.allDay ? null : event.start,
      private: isPrivateAction(event.title, event.detail, event.link), event,
    }));
  const all = [...fromFile, ...fromCalendar].map((entry, index) => ({ entry, index }));
  const at = (entry: PlanEntry) => (entry.start ? Date.parse(entry.start) : Infinity);
  return all.sort((a, b) => at(a.entry) - at(b.entry) || a.index - b.index).map(item => item.entry);
}

function spanMinutes(start: string | null | undefined, end: string | null | undefined): number | null {
  if (!start || !end) return null;
  const span = Math.round((Date.parse(end) - Date.parse(start)) / 60_000);
  return span > 0 && span <= 12 * 60 ? span : null;
}

/** Today's actions the Coach wrote that he already marked done: the way back if he clicked too fast. */
export function doneToday(actions: TodayAction[] | null | undefined, day: string): TodayAction[] {
  return (actions ?? []).filter(action => action.state === 'done' && actionDay(action) === day);
}

/** The total of the known times; null when no action says how long it takes. */
export function totalMinutes(entries: PlanEntry[]): number | null {
  const known = entries.map(entry => entry.minutes).filter((minutes): minutes is number => minutes !== null);
  return known.length ? known.reduce((sum, minutes) => sum + minutes, 0) : null;
}

/**
 * An open Coach repair explains the missing plan. Only a delivered hand-off proves the manager received it.
 * The repair does not establish whether the Coach ran today.
 */
export function emptyPlanReason(repairs: RepairIncident[] | null | undefined): 'coach-broken' | 'coach-with-manager' | 'nothing' {
  const incident = (repairs ?? []).find(incident => !incident.closedAt && incident.workflowId === 'coach');
  return incident ? incident.handoff?.state === 'delivered' ? 'coach-with-manager' : 'coach-broken' : 'nothing';
}

/* ───────────── Broken workflows ───────────── */

export interface BrokenRow { id: string; workflowId: string; title: string; reason: string; owner: 'manager' | 'waiting-manager' | 'you' | 'retrying' | 'ignored'; cardId: string | null }

/** Open repairs, one row each: what broke in plain words, and who has it. A closed repair is not broken. */
export function brokenRows(repairs: RepairIncident[] | null | undefined): BrokenRow[] {
  return (repairs ?? []).filter(incident => !incident.closedAt && incident.state !== 'fixed').map(incident => ({
    id: incident.id, workflowId: incident.workflowId, title: incident.workflowTitle,
    reason: plainReason(incident.reason),
    owner: incident.state === 'needs-owner' ? 'you' : incident.state === 'gave-up' ? 'ignored' : incident.state === 'with-manager' || incident.state === 'fix-ready' ? incident.handoff?.state === 'delivered' ? 'manager' : 'waiting-manager' : 'retrying',
    cardId: incident.cardId,
  }));
}

/** The first sentence of a recorded failure, without a log tail or a path. */
export function plainReason(reason: string): string {
  const first = reason.split(/(?<=[.!?])\s+(?=[A-Z])/)[0] ?? reason;
  return first.replace(/(?:~|\/Users\/[^/\s]+)(?:\/[^\s:]+)+/g, '…').replace(/\s+/g, ' ').trim().slice(0, 160);
}

/* ───────────── Projects ───────────── */

export type ProjectKey = string;
/** Project roots and repository mappings come from local configuration. */
export const projectOfPath = (path: string | null | undefined): ProjectKey | null => path?.includes('/Library/Application Support/Master Board/') ? null : projectForPath(path)?.id ?? null;
export const projectOfRepository = (repository: string | null | undefined): ProjectKey | null => projectForRepository(repository, true)?.id ?? null;

export interface ProjectRow {
  key: ProjectKey;
  /** Tickets with an active agent assignment. */
  tickets: number;
  working: number;
  blocked: { name: string; on: string }[];
  lastChange: string | null;
  /** zephyr rows show counts only: no agent name, no reason. */
  private: boolean;
}

const BLOCKED: WorkAgent['status'][] = ['blocked', 'needs-owner', 'waiting-agent'];
const PRIVATE = '[Private content]';

function waitsOn(agent: WorkAgent): string {
  const shown = shownState(agent);
  if (shown.status === 'needs-owner') return 'you';
  if (agent.waitingOn?.name) return agent.waitingOn.name;
  return shown.reason ?? '';
}

const later = (a: string | null, b: string | null) => (!a ? b : !b ? a : Date.parse(a) >= Date.parse(b) ? a : b);

/**
 * One row per project that shows any sign of life: tickets with agents (from the work snapshot), sessions in its
 * folders (from the workspace), who works and who is blocked on what. zephyr keeps its counts and loses its words.
 */
export function projectRows(work: Pick<WorkSnapshot, 'tickets'> | null | undefined, sessions: AgentSession[] | null | undefined): ProjectRow[] {
  const rows = new Map<ProjectKey, ProjectRow & { workingIds: Set<string>; blockedIds: Set<string> }>();
  const row = (key: ProjectKey) => {
    let value = rows.get(key);
    if (!value) rows.set(key, value = { key, tickets: 0, working: 0, blocked: [], lastChange: null, private: boardSettings().projects?.find(project => project.id === key)?.private === true, workingIds: new Set(), blockedIds: new Set() });
    return value;
  };
  const sessionProject = new Map<string, ProjectKey>();
  for (const session of sessions ?? []) {
    if (session.worker || session.archived) continue;
    const key = projectOfPath(session.project?.root ?? session.directory);
    if (!key) continue;
    sessionProject.set(session.id, key);
    const value = row(key);
    value.lastChange = later(value.lastChange, session.lastActivityAt);
    if (session.state === 'working') value.workingIds.add(session.id);
  }
  for (const item of work?.tickets ?? []) {
    if (!item.agents.length) continue;
    const key = projectOfRepository(item.ticket.repository) ?? sessionProject.get(item.agents[0].sessionId) ?? null;
    if (!key) continue;
    const value = row(key);
    value.tickets += 1;
    for (const agent of item.agents) {
      value.lastChange = later(value.lastChange, agent.since);
      // #313: a declared blocker is blocked, even when a later turn retired it on the server.
      const status = shownState(agent).status;
      if (status === 'working') value.workingIds.add(agent.sessionId);
      else if (BLOCKED.includes(status) && !value.blockedIds.has(agent.sessionId)) {
        value.blockedIds.add(agent.sessionId);
        const on = waitsOn(agent);
        // A zephyr row never carries words. Any other row keeps them; Today's gate masks a row that names the private topic.
        value.blocked.push({ name: value.private ? PRIVATE : agent.name, on: value.private ? PRIVATE : on });
      }
    }
  }
  return (boardSettings().projects?.map(project => project.id) ?? []).flatMap(key => {
    const value = rows.get(key);
    if (!value) return [];
    // A blocked agent is not also counted as working.
    for (const id of value.blockedIds) value.workingIds.delete(id);
    const { workingIds, blockedIds, ...rest } = value;
    return [{ ...rest, working: workingIds.size }];
  });
}
