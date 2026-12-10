import { boardTimezone } from '../shared/board-settings';
import type { DatabaseSync } from 'node:sqlite';
import { tabOf, type InputRequest } from '../shared/attention';
import type { CalendarSnapshot } from '../shared/calendar';
import { isPrivateEntry, type CatalogueEntry, type CatalogueSnapshot } from '../shared/catalogue';
import type { PageNote } from '../shared/page-notes';
import type { MergeCatchUp, WorkInactivity } from '../shared/work-reconcile';
import type { WorkAssignment } from '../shared/work';
import { isCareerText } from '../shared/private-text';
import { linkedPages } from '../shared/question-stakes';
import type { TodayAgentWork, TodayChange, TodayJobResult, TodayNowItem, TodaySnapshot } from '../shared/today';
import { nextDay, overlaps, parisDay, parisTime } from './calendar-validation';
import { withoutDomainBump } from './store';
import { todayRequests, type WorkBoardSnapshot } from '../shared/work-board';

interface TodaySources {
  requests(): InputRequest[];
  calendar(range: { from: string; to: string }): Promise<CalendarSnapshot>;
  catalogue(): Promise<CatalogueSnapshot>;
  moves(): MergeCatchUp[];
  comments(since: string, through: string): PageNote[];
  news(since: string, through: string): TodayJobResult[];
  recall(since: string, through: string): TodayJobResult[];
  workBoard?(): Promise<WorkBoardSnapshot>;
  /** #193: ids of the task rows that belong to a private local project. Today shows them as "Private project". */
  privateProjectRows?(): Set<string>;
  /** Assignment revisions (work_events) and inactivity observations, for the strip's agent lane. */
  agentWork?(since: string): { events: { at: string; assignment: WorkAssignment }[]; inactivity: WorkInactivity[] };
}

/**
 * When agents worked on each ticket in [from, until): an assignment works from each revision that is active with a
 * "working" (or no) declaration until its next revision, its end, an observed idle time, or `until`. Periods of
 * one ticket merge. Nothing is estimated: a ticket without a recorded working revision today is absent.
 */
export function agentWorkToday(events: { at: string; assignment: WorkAssignment }[], inactivity: WorkInactivity[], from: string, until: string,
  isPrivate: (ticketId: string, title: string) => boolean = () => false): TodayAgentWork[] {
  const start = Date.parse(from), end = Date.parse(until);
  if (!(end > start)) return [];
  const byAssignment = new Map<string, { at: string; assignment: WorkAssignment }[]>();
  for (const event of events) byAssignment.set(event.assignment.id, [...byAssignment.get(event.assignment.id) ?? [], event]);
  const tickets = new Map<string, { title: string; number: number | null; spans: [number, number][] }>();
  for (const revisions of byAssignment.values()) {
    revisions.sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.assignment.revision - b.assignment.revision);
    const last = revisions.at(-1)!.assignment;
    const quiet = inactivity.find(row => row.assignmentId === last.id && (row.state === 'idle' || row.state === 'ended') && row.since);
    revisions.forEach((revision, index) => {
      const a = revision.assignment;
      if (a.lifecycle !== 'active' || (a.declaration?.state ?? 'working') !== 'working') return;
      let stop = index + 1 < revisions.length ? Date.parse(revisions[index + 1].at) : a.endedAt ? Date.parse(a.endedAt) : end;
      if (index === revisions.length - 1 && quiet && Date.parse(quiet.since!) >= Date.parse(revision.at)) stop = Math.min(stop, Date.parse(quiet.since!));
      const span: [number, number] = [Math.max(start, Date.parse(revision.at)), Math.min(end, stop)];
      if (!(span[1] > span[0])) return;
      const ticket = tickets.get(a.ticketId) ?? { title: last.ticket.title, number: last.ticket.number ?? null, spans: [] };
      ticket.spans.push(span); tickets.set(a.ticketId, ticket);
    });
  }
  return [...tickets].map(([ticketId, ticket]) => {
    const merged: [number, number][] = [];
    for (const span of ticket.spans.sort((a, b) => a[0] - b[0])) {
      const previous = merged.at(-1);
      if (previous && span[0] <= previous[1]) previous[1] = Math.max(previous[1], span[1]); else merged.push([...span]);
    }
    return { ticketId, title: ticket.title, number: ticket.number, private: isPrivate(ticketId, ticket.title),
      periods: merged.map(([a, b]) => ({ from: new Date(a).toISOString(), to: new Date(b).toISOString() })) };
  }).sort((a, b) => a.periods[0].from.localeCompare(b.periods[0].from) || a.ticketId.localeCompare(b.ticketId));
}

/** The words a private project's Today row shows instead of its title. */
export const PRIVATE_PROJECT_ROW = 'Private project';
/** A page is private on Today when it is private itself or a private local project links it (#193). */
const isPrivate = isPrivateEntry;

function pageFor(request: InputRequest, entries: CatalogueEntry[]): CatalogueEntry | undefined {
  const page = request.document?.ticket?.page;
  const links = linkedPages(JSON.stringify([request.document, request.text, request.context]));
  return entries.find(entry => entry.store === 'page' && page && (page === entry.id || page.split(/[?#]/)[0]?.endsWith(`/artifacts/${entry.id}`)))
    ?? entries.find(entry => entry.openCards.some(card => card.id === request.id) || (entry.store === 'page' && links.includes(entry.id)));
}

/** Labels describe authored fields. Legacy plain questions get no invented labels. */
export function todayNowItem(request: InputRequest, page?: CatalogueEntry): TodayNowItem {
  const doc = request.document;
  const pageBacked = !!doc?.ticket?.page && doc.ticket.stakes === 'participation';
  const minutes = doc?.estimatedMinutes ?? null;
  const options = [...(doc?.options ?? []), ...(doc?.parts?.flatMap(part => part.options ?? []) ?? [])];
  const choices = doc?.parts?.length ?? (doc?.options ?? request.options).length;
  return {
    request,
    matrixCell: !doc ? null : pageBacked ? 'design' : doc.purpose === 'practice' ? (minutes === null ? null : 'prediction') : 'decision',
    agentState: !doc ? null : options.some(option => option.recommended) ? 'has-view' : 'unsure',
    minutes,
    needs: doc?.purpose === 'practice' && !pageBacked ? 'prediction' : doc?.parts ? 'choices' : choices === 2 ? 'yes-no' : choices ? 'choices' : 'answer',
    choices,
    private: !!page && isPrivateEntry(page),
  };
}

function rank(request: InputRequest): number {
  const doc = request.document;
  if (doc?.ticket?.stakes === 'blocker') return 0;
  if (doc?.ticket?.page && doc.ticket.stakes === 'participation') return 2;
  if (doc?.purpose === 'practice') return 3;
  return 1;
}

export class TodayVisitError extends Error {
  readonly status = 409 as const;
  constructor(readonly code: 'TODAY_VISIT_UNKNOWN_BOUND') { super(code); }
}

/** Reads existing sources only. Visiting is a separate, explicit browser mutation. */
export class TodayService {
  /** Bounds of complete snapshots this server served. A visit can only move to one of them. */
  private issued: string[] = [];
  constructor(private db: DatabaseSync, private sources: TodaySources, private clock = () => new Date()) {
    db.exec('CREATE TABLE IF NOT EXISTS today_visit(id INTEGER PRIMARY KEY CHECK(id=1),at TEXT NOT NULL)');
  }
  lastVisitAt(): string | null {
    return (this.db.prepare('SELECT at FROM today_visit WHERE id=1').get() as { at: string } | undefined)?.at ?? null;
  }
  /**
   * The visit ends at the snapshot Owner saw, never at the time of the write.
   * A snapshot with a failed source has no bound, so its unseen changes stay for the next visit.
   */
  visit(through: string): { visitedAt: string } {
    if (!this.issued.includes(through)) throw new TodayVisitError('TODAY_VISIT_UNKNOWN_BOUND');
    const at = through;
    withoutDomainBump(this.db, () => this.db.prepare('INSERT INTO today_visit VALUES(1,?) ON CONFLICT(id) DO UPDATE SET at=max(at,excluded.at)').run(at));
    return { visitedAt: this.lastVisitAt()! };
  }
  private masked(rows: WorkBoardSnapshot['rows']): WorkBoardSnapshot['rows'] {
    const hidden = this.sources.privateProjectRows?.() ?? new Set<string>();
    return hidden.size ? rows.map(row => hidden.has(row.id) ? { ...row, title: PRIVATE_PROJECT_ROW, noteLine: null, thread: null } : row) : rows;
  }
  async snapshot(): Promise<TodaySnapshot> {
    const now = this.clock(), through = now.toISOString(), lastVisitAt = this.lastVisitAt();
    const since = lastVisitAt ?? new Date(now.getTime() - 86_400_000).toISOString();
    const day = parisDay(now), from = parisTime(day, '00:00')!, to = parisTime(nextDay(day), '00:00')!;
    const [calendar, catalogue, workBoard] = await Promise.allSettled([
      this.sources.calendar({ from, to }), this.sources.catalogue(), this.sources.workBoard?.(),
    ]);
    const entries = catalogue.status === 'fulfilled' ? catalogue.value.entries : [];
    const requests = this.sources.requests();
    const pages = new Map(requests.map(request => [request.id, pageFor(request, entries)]));
    const open = requests.filter(request => tabOf(request) === 'owe' && request.kind !== 'permission');
    open.sort((a, b) => rank(a) - rank(b)
      || (pages.get(a.id)?.priority?.rank ?? Infinity) - (pages.get(b.id)?.priority?.rank ?? Infinity)
      || Date.parse(a.askedAt) - Date.parse(b.askedAt) || a.id.localeCompare(b.id));

    const changes: TodayChange[] = [];
    for (const entry of entries) if (entry.store !== 'course') changes.push({
      id: `page:${entry.key}`, kind: 'page', at: entry.at, title: entry.title, url: entry.url, private: isPrivate(entry),
    });
    for (const note of this.sources.comments(since, through)) {
      const entry = entries.find(entry => entry.store === note.store && entry.id === note.pageId);
      if (entry) changes.push({ id: `comment:${note.id}`, kind: 'comment', at: note.createdAt, title: entry.title,
        url: entry.url, private: isPrivate(entry) });
    }
    for (const move of this.sources.moves()) {
      const pr = move.prUrl.match(/github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)/);
      changes.push({ id: `merge:${move.prUrl}`, kind: 'merged-pr', at: move.claimedAt,
        title: pr ? `${pr[1]} · PR ${pr[2]}` : 'Pull request', url: move.prUrl,
        private: entries.some(entry => entry.space === 'private' && entry.pullRequests.some(pr => pr.url === move.prUrl)) });
      if (move.state === 'finished' && move.result?.outcome === 'confirmed' && move.finishedAt) {
        const ticket = entries.flatMap(entry => entry.ticket ? [entry.ticket] : []).find(ticket => ticket.ticketId === move.ticketId);
        changes.push({ id: `move:${move.requestId}`, kind: 'moved-ticket', at: move.finishedAt,
          title: ticket?.title ?? '', url: ticket?.url ?? `/tickets/${encodeURIComponent(move.ticketId)}`,
          private: entries.some(entry => entry.ticket?.ticketId === move.ticketId && entry.space === 'private') });
      }
    }
    const jobs = (kind: 'morning-brief' | 'work-recall', results: TodayJobResult[]) => {
      for (const result of results) changes.push({ id: `${kind}:${result.id}:${result.at}`, kind, at: result.at,
        title: '', url: `${kind === 'morning-brief' ? '/matin' : '/reprise'}/${encodeURIComponent(result.date)}${result.attempt ? `?attempt=${result.attempt}` : ''}`,
        status: result.status, count: result.count, private: false });
    };
    jobs('morning-brief', this.sources.news(since, through));
    jobs('work-recall', this.sources.recall(since, through));
    const recent = changes.filter(change => Date.parse(change.at) > Date.parse(since) && Date.parse(change.at) <= now.getTime())
      .sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || a.id.localeCompare(b.id));
    const doneToday = requests.flatMap(request => {
      if (tabOf(request) !== 'answered') return [];
      const at = request.answer?.savedAt ?? request.chatAnswer?.at ?? request.conversationAnswer?.at;
      return at && Date.parse(at) >= Date.parse(from) && Date.parse(at) < Date.parse(to)
        ? [{ request, at, private: !!pages.get(request.id) && isPrivateEntry(pages.get(request.id)!) }] : [];
    }).sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
    const unavailable = [...(calendar.status === 'rejected' ? ['calendar' as const] : []), ...(catalogue.status === 'rejected' ? ['pages' as const] : []),
      ...(workBoard.status === 'rejected' ? ['work-board' as const] : [])];
    let agentWork: TodayAgentWork[] | undefined;
    try {
      const work = this.sources.agentWork?.(from);
      if (work) {
        const privatePages = new Set(entries.filter(isPrivateEntry).flatMap(entry => [entry.ticket?.ticketId, entry.subjectTicket?.ticketId]));
        const privateRows = this.sources.privateProjectRows?.() ?? new Set<string>();
        agentWork = agentWorkToday(work.events, work.inactivity, from, through,
          (id, title) => privatePages.has(id) || privateRows.has(id) || isCareerText(title));
      }
    } catch { agentWork = undefined; }
    const visitThrough = unavailable.length ? null : through;
    if (visitThrough && !this.issued.includes(visitThrough)) this.issued = [...this.issued.slice(-63), visitThrough];
    return {
      now: { items: open.slice(0, 3).map(request => todayNowItem(request, pages.get(request.id))), more: Math.max(0, open.length - 3), inboxUrl: '/inbox' },
      today: { day, timeZone: boardTimezone(), available: calendar.status === 'fulfilled', events: calendar.status === 'fulfilled'
        ? calendar.value.events.filter(event => event.state !== 'dropped' && event.state !== 'proposed' && overlaps(event, from, to))
          .sort((a, b) => Number(b.allDay) - Number(a.allDay) || Date.parse(a.start) - Date.parse(b.start) || a.id.localeCompare(b.id)) : [],
        ...(calendar.status === 'fulfilled' && calendar.value.eventKit ? { access: calendar.value.eventKit } : {}) },
      sinceLastVisit: recent.filter((change, index) => recent.findIndex(other => other.id === change.id) === index).slice(0, 8),
      doneToday, lastVisitAt, generatedAt: through, visitThrough, unavailable, ...(agentWork ? { agentWork } : {}),
      ...(workBoard.status==='fulfilled'&&workBoard.value?{workBoard:todayRequests(this.masked(workBoard.value.rows),through)}:{}),
    };
  }
}
