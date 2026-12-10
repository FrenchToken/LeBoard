import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { tabOf, type InputRequest } from '../shared/attention';
import { projectLabel } from '../shared/artifact-library';
import { isPrivateEntry, type CatalogueEntry } from '../shared/catalogue';
import { linkedPageIds } from '../shared/page-questions';
import { isCareerText, privateFields } from '../shared/private-text';
import { projectForRepository } from '../shared/project-settings';
import type { WorkAssignment, WorkDelivery } from '../shared/work';
import type { PageNote } from '../shared/page-notes';
import type { TodayJobResult } from '../shared/today';
import type { MergeCatchUp } from '../shared/work-reconcile';
import { mentionsPage } from './work-board';
import { parisDay, parisTime } from './calendar-validation';
import type { AskedRow } from '../shared/work-board';
import type { LocalProject } from '../shared/work-projects';
import type { PracticeRow } from '../shared/source-practice';
import { NOUVEAU_FIRST_DAYS, NOUVEAU_MAX_ROWS, NOUVEAU_SEEN_SHOWN, PRIVATE_PAGE_WORDS, type NouveauAction, type NouveauItem, type NouveauRelevance, type NouveauSnapshot } from '../shared/nouveau';

export const NouveauSeenSchema = z.union([
  z.object({ ids: z.array(z.string().min(1).max(420)).min(1).max(500) }).strict(),
  z.object({ all: z.literal(true) }).strict(),
]);
const ALL = '*';
/** An agent delivery with no verdict after this long reaches him once. */
export const UNVALIDATED_MS = 24 * 3_600_000;
export const UNVALIDATED_LOOK = 'An agent delivery waited 24 h with no validation';
const DAY = 86_400_000;

/** What the list reads. Every source is a read the Board already has; the list writes only his seen marks. */
export interface NouveauSources {
  /** Work › Asked rows (#337): tasks agents recorded and tickets agents started, with the same privacy gate. */
  asked: AskedRow[];
  cards: InputRequest[];
  entries: CatalogueEntry[];
  deliveries: WorkDelivery[];
  /** Inbox › Done read marks: ticket id → the newest delivery time he read. */
  doneReads: Record<string, string>;
  assignments: WorkAssignment[];
  projects: LocalProject[];
  /** The Work gate's sets (#336/#337): tickets, sessions and pages that are private. A row that touches one is private. */
  privateTickets?: Set<string>;
  privateSessions?: Set<string>;
  privatePages?: Set<string>;
  /** A ticket's Board lane ('review', 'done', 'active', …), as Inbox › Done reads it; null or absent: unknown. */
  ticketLane?: (ticketId: string) => string | null;
  /** What Today « Since your last visit » showed (#443 keeps it here): an agent's reply to his page note, the morning
   * brief and the work recall with their status, and pull requests merged by the Board's catch-up. */
  replies?: PageNote[];
  briefs?: TodayJobResult[];
  recalls?: TodayJobResult[];
  merges?: MergeCatchUp[];
  /** #445: practice rows work touched, still open (SourcePractice.lines). */
  practice?: PracticeRow[];
}

/**
 * A row title never shows an address: a link to a Board page becomes that page's title (`pageTitle`), any other
 * address leaves. Spaces collapse.
 */
export function rowTitle(text: string, pageTitle: (id: string) => string | null = () => null, privatePage: (id: string) => boolean = () => false): string {
  return text.replace(/(?:https?:\/\/[^\s<>"')\]]+|\/artifacts\/[a-z0-9][a-z0-9-]{0,79}[^\s<>"')\]]*)/gi, url => {
    const id = url.match(/\/artifacts\/([a-z0-9][a-z0-9-]{0,79})/i)?.[1];
    // A private page never lends its title to a row.
    if (id && privatePage(id)) return PRIVATE_PAGE_WORDS;
    return (id && pageTitle(id)) || '';
  }).replace(/\s+/g, ' ').replace(/\s+([?.!,;:])/g, '$1').trim();
}
const repositoryOf = (url: string | null | undefined) => url?.match(/github\.com\/([^/]+\/[^/]+)\/(?:issues|pull)\//)?.[1] ?? null;

/**
 * #443 « Nouveau ». His seen marks live in the #376 table (`inbox_activity_seen`): the marks he made on the Activity chip
 * still hold. A row is marked by a click on it or on « Vu »; « Tout marquer vu » marks everything up to now (one
 * watermark). Reading marks nothing. A mark is never removed.
 */
export class Nouveau {
  constructor(private db: DatabaseSync, private clock = () => new Date()) {
    db.exec('CREATE TABLE IF NOT EXISTS inbox_activity_seen(id TEXT PRIMARY KEY,at TEXT NOT NULL)');
    // #443 follow-up: at the first start with « Nouveau », what arrived before today (Paris) counts as seen, except what
    // still needs him. One row, written once and never moved: 139 unseen at first launch was the flood he refused.
    db.exec('CREATE TABLE IF NOT EXISTS nouveau_state(key TEXT PRIMARY KEY,value TEXT NOT NULL)');
    const now = this.clock();
    db.prepare("INSERT OR IGNORE INTO nouveau_state VALUES('baseline',?)").run(parisTime(parisDay(now), '00:00') ?? now.toISOString());
  }
  /** The one-time baseline: the start of the Paris day of the first start. Older items count as seen unless « pour toi ». */
  baseline(): string | null {
    return (this.db.prepare("SELECT value FROM nouveau_state WHERE key='baseline'").get() as { value: string } | undefined)?.value ?? null;
  }
  private marks(): Map<string, string> {
    return new Map((this.db.prepare('SELECT id,at FROM inbox_activity_seen').all() as { id: string; at: string }[]).map(row => [row.id, row.at]));
  }
  mark(raw: unknown): { through: string | null; ids: string[]; at: string } {
    const input = NouveauSeenSchema.parse(raw), at = this.clock().toISOString();
    if ('all' in input) {
      this.db.prepare('INSERT INTO inbox_activity_seen VALUES(?,?) ON CONFLICT(id) DO UPDATE SET at=max(at,excluded.at)').run(ALL, at);
      return { through: at, ids: [], at };
    }
    const save = this.db.prepare('INSERT INTO inbox_activity_seen VALUES(?,?) ON CONFLICT(id) DO NOTHING');
    this.db.exec('BEGIN IMMEDIATE');
    try { for (const id of new Set(input.ids)) if (id !== ALL) save.run(id, at); this.db.exec('COMMIT'); } catch (error) { this.db.exec('ROLLBACK'); throw error; }
    return { through: this.marks().get(ALL) ?? null, ids: [...new Set(input.ids)], at };
  }

  /**
   * Every item that arrived, before the seen marks. Exported for the tests. A row is private when it touches what the
   * Board's own views mask (the Work gate's private tickets, sessions and pages, a private project or page) or when any
   * of its fields names the private topic (`privateFields`, the row gate of Today and the Inbox). The test runs on the
   * final title too, after `rowTitle`.
   */
  items(sources: NouveauSources, now: Date = this.clock()): Omit<NouveauItem, 'seenAt'>[] {
    type Project = { key: string; label: string; private: boolean } | null;
    const privateTickets = sources.privateTickets ?? new Set<string>(), privateSessions = sources.privateSessions ?? new Set<string>();
    const privatePages = new Set([...sources.privatePages ?? [], ...sources.entries.filter(isPrivateEntry).map(entry => entry.id)]);
    const local = new Map(sources.projects.map(project => [project.id, project]));
    const localProject = (id: string | null | undefined): Project => {
      const project = id ? local.get(id) : undefined;
      return project ? { key: project.id, label: project.title, private: project.private } : null;
    };
    const repoProject = (repository: string | null | undefined): Project => {
      const project = projectForRepository(repository, true) ?? (repository?.includes('/') ? projectForRepository(repository.split('/').pop(), true) : null);
      return project ? { key: project.id, label: project.label ?? project.id, private: false } : null;
    };
    // A ticket belongs to the local project of a task linked to it, else to the Board project of its repository.
    const ticketProject = new Map<string, Project>();
    for (const row of sources.asked) if (row.kind === 'todo' && row.ticketId && row.projectId && !ticketProject.has(row.ticketId)) {
      const project = localProject(row.projectId);
      if (project) ticketProject.set(row.ticketId, project);
    }
    const tickets = new Map<string, { title: string; number: number | null; url: string | null }>();
    for (const assignment of sources.assignments) tickets.set(assignment.ticketId, { title: assignment.ticket.title, number: assignment.ticket.number ?? null, url: assignment.ticket.url ?? null });
    const projectOfTicket = (id: string, url: string | null | undefined) => ticketProject.get(id) ?? repoProject(repositoryOf(url));
    const entryProject = (entry: CatalogueEntry): Project => {
      const linked = entry.localProjects?.[0];
      if (linked) return { key: linked.id, label: linked.title, private: linked.private };
      if (entry.project) return { key: entry.project, label: projectLabel(entry.project), private: false };
      if (entry.store === 'course' || entry.isLesson || entry.opensInLearn) return { key: 'learning', label: 'Learning', private: false };
      return repoProject(repositoryOf(entry.ticket?.url) ?? entry.ticket?.ref.split('#')[0]);
    };
    const shown = (project: Project) => project && !project.private ? { key: project.key, label: project.label } : null;
    // The Library's mask: a private entry, a private session or ticket behind it, or any of its words.
    const entryPrivate = (entry: CatalogueEntry) => privatePages.has(entry.id) || isPrivateEntry(entry) || !!entryProject(entry)?.private
      || privateTickets.has(entry.ticket?.ticketId ?? '') || privateTickets.has(entry.subjectTicket?.ticketId ?? '') || privateSessions.has(entry.creator?.sessionId ?? '')
      || privateFields([entry.title, entry.summary, entry.line, entry.subject, entry.ticket, entry.subjectTicket, entry.otherTicketRefs, entry.pullRequests, entry.topics, entry.localProjects]);
    const byPage = new Map(sources.entries.map(entry => [entry.id, entry]));
    type Raw = Omit<NouveauItem, 'seenAt' | 'action' | 'relevance'> & { mask: unknown[]; quietArtifact?: boolean };
    const out: Raw[] = [];

    for (const row of sources.asked) {
      if (row.state === 'closed') continue;
      const his = row.kind === 'todo' && !row.owner;
      if (his && row.state === 'done') continue;
      const project = row.kind === 'todo' ? localProject(row.projectId) : projectOfTicket(row.id, row.ticket?.url);
      // The Asked gate already left out private tickets and sessions; his own rows skip its word test, so it runs here.
      const priv = !!project?.private || privateTickets.has(row.ticketId ?? '') || privateTickets.has(row.ticket?.id ?? '') || privateSessions.has(row.agent?.id ?? '');
      const title = row.kind === 'ticket' && row.ticket?.number ? `#${row.ticket.number} ${row.title}` : row.title;
      const base = { title, url: `/work/item/${encodeURIComponent(row.id)}`, project: shown(project), private: priv, agent: row.agent?.name ?? null,
        mask: [row.title, row.label, row.ticket, row.why, row.doneWhen, row.agent?.name, row.owner?.name, row.result, row.proof] };
      // `added:` keeps the #376 id, so a row he marked on the Activity chip stays seen.
      if (row.state !== 'done' || row.kind === 'ticket') out.push({ ...base, id: `added:${row.id}`, kind: row.kind === 'ticket' ? 'ticket' : 'task', at: row.askedAt, forYou: his });
      if (row.kind === 'todo' && !his && row.state === 'done' && row.doneAt) out.push({ ...base, id: `finished:${row.id}`, kind: 'task-done', at: row.doneAt, forYou: false });
    }
    for (const delivery of sources.deliveries) {
      const ticket = tickets.get(delivery.ticketId);
      const project = projectOfTicket(delivery.ticketId, ticket?.url);
      const title = ticket ? `${ticket.number ? `#${ticket.number} ` : ''}${ticket.title}` : delivery.summary;
      // « pour toi » while it waits for his validation: not once the ticket is validated, closed or sent back elsewhere.
      const lane = sources.ticketLane?.(delivery.ticketId) ?? null;
      // #508 B: an `agent` delivery is activity from the start; he sees it as « Validated by an agent » or « Returned by an agent » once an agent judged it.
      const byAgent = delivery.validation?.by === 'agent';
      // After 24 h with no verdict an agent delivery reaches him once: read at this moment, no job.
      const waited = byAgent && !delivery.verdict && now.getTime() - Date.parse(delivery.at) >= UNVALIDATED_MS;
      const state = delivery.verdict ? (delivery.verdict.verdict === 'pass' ? 'validated' : 'returned') : waited ? 'unvalidated' : 'pending';
      out.push({ id: `delivery:${delivery.requestId}`, kind: 'delivery', at: byAgent && delivery.verdict ? delivery.verdict.at : waited ? new Date(Date.parse(delivery.at) + UNVALIDATED_MS).toISOString() : delivery.at, title,
        url: byAgent ? `/work/item/${encodeURIComponent(delivery.ticketId)}` : '/inbox?tab=done', project: shown(project),
        private: !!project?.private || privateTickets.has(delivery.ticketId) || privateSessions.has(delivery.sessionId), forYou: !byAgent && (lane === null || lane === 'review'), agent: null,
        validation: { by: byAgent ? 'agent' : 'owner', state: byAgent ? state : 'pending', ...(waited ? { look: UNVALIDATED_LOOK } : delivery.validation?.look && !byAgent ? { look: delivery.validation.look } : {}) },
        mask: [title, delivery.summary, delivery.prs, delivery.validation?.look, delivery.verdict] });
    }
    for (const entry of sources.entries) {
      if (entry.archivedAt || entry.replacedBy) continue;
      const kind = entry.native ? 'document' : entry.fresh === 'updated' ? 'page-updated' : 'page';
      const hasOpenCard = entry.openCards.length > 0;
      const quietArtifact = hasOpenCard || entry.purpose === 'status' || entry.tier === 'quiet';
      out.push({ id: `page:${entry.key}@${entry.at}`, kind, at: entry.at, title: entry.title, url: entry.url, project: shown(entryProject(entry)),
        // A page's open card is its own « Répondre » row: the page only informs, so he sees one row to answer.
        private: entryPrivate(entry), forYou: false, agent: null, mask: [], quietArtifact,
        // #722: every pushed artifact (HTML page or native document) appears in the top-right bell unless an open card stands for it or it is a quiet/status entry.
        needs: hasOpenCard ? 'nothing' : entry.needs ?? undefined });
    }
    for (const card of sources.cards) {
      if (tabOf(card) !== 'owe' || card.kind === 'permission') continue;
      const title = card.document?.title?.trim() || card.text.split('\n')[0].slice(0, 200);
      const page = linkedPageIds(card).map(id => byPage.get(id)).find(Boolean);
      const project = page ? entryProject(page) : repoProject(card.document?.ticket?.ticket?.split('#')[0]);
      // The Inbox's mask: its card strings (document, text, context, options), its asker, its ticket and any private page it names.
      const priv = !!card.document?.ticket?.private || !!project?.private || (!!page && entryPrivate(page)) || privateSessions.has(card.asker?.sessionId ?? '')
        || privateTickets.has((card as { ticketId?: string }).ticketId ?? '') || mentionsPage(card, privatePages);
      out.push({ id: `card:${card.id}`, kind: 'card', at: card.askedAt, title, url: `/inbox/${encodeURIComponent(card.id)}`, project: shown(project),
        private: priv, forYou: true, agent: null, mask: [card.document, card.text, card.context, card.options, card.asker] });
    }
    // What Today « Since your last visit » showed.
    for (const note of sources.replies ?? []) {
      const entry = sources.entries.find(item => item.store === note.store && item.id === note.pageId);
      if (!entry) continue;
      out.push({ id: `reply:${note.id}`, kind: 'reply', at: note.createdAt, title: entry.title, url: entry.url, project: shown(entryProject(entry)),
        private: entryPrivate(entry), forYou: false, agent: null, mask: [note.text] });
    }
    for (const [kind, results, path] of [['brief', sources.briefs ?? [], '/matin'], ['recall', sources.recalls ?? [], '/reprise']] as const) for (const result of results) {
      // A failed or interrupted run needs him while it is the job's latest run.
      // Only the latest run of the job (any day) can need him; an older failure is history (18 Nov: 11 old
      // « Job en échec » rows while both jobs ran fine that day).
      const rerun = results.some(other => other.at > result.at);
      out.push({ id: `${kind}:${result.id}:${result.at}`, kind, at: result.at, title: result.date, url: `${path}/${encodeURIComponent(result.date)}${result.attempt ? `?attempt=${result.attempt}` : ''}`,
        project: null, private: false, forYou: (result.status === 'failed' || result.status === 'interrupted') && !rerun, agent: null, mask: [], status: result.status, count: result.count });
    }
    for (const move of sources.merges ?? []) {
      const pr = move.prUrl.match(/github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)/);
      const title = pr ? `${pr[1].split('/').pop()} · PR ${pr[2]}` : 'Pull request';
      const project = projectOfTicket(move.ticketId, move.prUrl);
      out.push({ id: `merged:${move.prUrl}`, kind: 'merged', at: move.claimedAt, title, url: move.prUrl, project: shown(project),
        private: !!project?.private || privateTickets.has(move.ticketId) || sources.entries.some(entry => entryPrivate(entry) && entry.pullRequests.some(item => item.url === move.prUrl)),
        forYou: false, agent: null, mask: [] });
    }
    // #445: one line per touched row, « pour toi ». The words are the source's, quoted exactly. A private source's row is private.
    for (const row of sources.practice ?? []) {
      if ((row.match !== 'differs' && row.match !== 'none') || row.decision !== 'open' || !row.touchedAt) continue;
      out.push({ id: `practice:${row.id}`, kind: 'practice', at: row.touchedAt, title: row.quote, url: row.url, project: null, private: false, forYou: true, agent: null,
        practice: { id: row.id, quote: row.quote, source: row.sourceTitle, publisher: row.publisher, weDo: row.weDo, ourRule: row.ourRule, match: row.match },
        mask: [row.quote, row.sourceTitle, row.sourceUrl, row.publisher, row.weDo, row.ourRule, row.section] });
    }
    // Every kind: a title never shows an address, and a private page never lends its title. Then the word test.
    const pageTitle = (id: string) => byPage.get(id)?.title ?? null;
    // #443: what « pour toi » asks of him, as one short verb in the row.
    const actionOf = (item: Omit<Raw, 'mask'>): NouveauAction | null => !item.forYou ? null
      : item.kind === 'delivery' ? 'validate' : item.kind === 'card' ? 'answer' : item.kind === 'brief' || item.kind === 'recall' ? 'job-failed'
        : item.kind === 'task' ? 'your-task' : item.kind === 'practice' ? 'practice' : null;
    // #508 / #722: `you` = a task of his, a delivery to validate, a card, a practice line, a failed job,
    // an agent's reply to his page note, and any pushed artifact (page, updated page, native document) without an open card.
    // `activity` = everything else (including a page whose open card already stands for it in the bell).
    const relevanceOf = (item: Omit<Raw, 'mask'>): NouveauRelevance => {
      if (item.forYou || (item.kind === 'delivery' && item.validation?.state === 'unvalidated')) return 'you';
      if (item.kind === 'page' || item.kind === 'page-updated' || item.kind === 'document') {
        return item.quietArtifact ? 'activity' : 'you';
      }
      // His question or note on a passage, answered by an agent: he waits for it.
      return item.kind === 'reply' ? 'you' : 'activity';
    };
    return out.map(({ mask, quietArtifact, ...item }) => {
      const title = item.kind === 'practice' ? item.title : rowTitle(item.title, pageTitle, id => privatePages.has(id));
      return { ...item, title, action: actionOf(item), relevance: relevanceOf({ ...item, quietArtifact }), private: item.private || title.includes(PRIVATE_PAGE_WORDS) || privateFields([title, item.title, mask, item.project?.label]) };
    });
  }

  snapshot(sources: NouveauSources, now = this.clock()): NouveauSnapshot {
    const marks = this.marks(), through = marks.get(ALL) ?? null, baseline = this.baseline();
    const floor = through ?? new Date(now.getTime() - NOUVEAU_FIRST_DAYS * DAY).toISOString();
    const entries = new Map(sources.entries.map(entry => [entry.key, entry]));
    const deliveries = new Map(sources.deliveries.map(row => [`delivery:${row.requestId}`, row]));
    const items: NouveauItem[] = this.items(sources, now).filter(item => Date.parse(item.at) <= now.getTime()).map(item => {
      // A ticket marked on the #376 chip as « started » or « finished » keeps that mark on its one row now.
      const old = item.kind === 'ticket' ? marks.get(`finished:${item.id.slice('added:'.length)}`) ?? marks.get(`started:${item.id.slice('added:'.length)}`) : undefined;
      let seenAt = marks.get(item.id) ?? old ?? (through && item.at <= through ? through : null)
        ?? (baseline && !item.forYou && Date.parse(item.at) < Date.parse(baseline) ? baseline : null);
      // Reading the thing itself counts: the latest version of a page he opened; a delivery he read in Done.
      if (!seenAt && (item.kind === 'page' || item.kind === 'page-updated' || item.kind === 'document')) {
        const entry = entries.get(item.id.slice('page:'.length, item.id.lastIndexOf('@')));
        if (entry && entry.fresh === null && entry.read) seenAt = entry.lastOpenedAt ?? item.at;
      }
      if (!seenAt && item.kind === 'delivery') {
        const delivery = deliveries.get(item.id);
        const read = delivery && sources.doneReads[delivery.ticketId];
        if (read && read >= item.at) seenAt = read;
      }
      return { ...item, seenAt };
    });
    const newest = (a: NouveauItem, b: NouveauItem) => b.at.localeCompare(a.at) || a.id.localeCompare(b.id);
    // « À toi d'agir »: a row whose action is still open stays in the list, seen or not (« Vu » only greys it), at any
    // age; it leaves when the action is done (the card answered, the delivery validated, his task done, the job rerun).
    const open = (item: NouveauItem) => item.forYou && item.action !== null;
    const unseen = items.filter(item => !item.seenAt && (item.at > floor || open(item))).sort(newest);
    // #508: under the cap, what is for him comes before what only informs, and agent activity last.
    const rank = (item: NouveauItem) => item.relevance === 'you' ? 0 : item.relevance === 'read' ? 1 : 2;
    const shown = [...items.filter(open).sort(newest), ...unseen.filter(item => !open(item)).sort((a, b) => rank(a) - rank(b) || newest(a, b))];
    const seen = items.filter(item => item.seenAt && !open(item) && Date.parse(item.at) > now.getTime() - 30 * DAY)
      .sort((a, b) => b.seenAt!.localeCompare(a.seenAt!) || newest(a, b)).slice(0, NOUVEAU_SEEN_SHOWN);
    // The GET carries at most NOUVEAU_MAX_ROWS rows, the open « À toi d'agir » rows first so none is cut; the counts are
    // of everything unseen.
    return { items: shown.slice(0, NOUVEAU_MAX_ROWS), seen, unseen: unseen.filter(item => item.relevance === 'you').length, unseenAll: unseen.length, forYou: unseen.filter(item => item.forYou).length, through, generatedAt: now.toISOString() };
  }
}

/** A fingerprint of what the bell shows: unseen count and shown row ids/seen states. A change sends the `nouveau` live event. */
export const nouveauFingerprint = (snapshot: NouveauSnapshot) =>
  createHash('sha256').update(`${snapshot.unseen}\n${snapshot.items.map(item => `${item.id}:${item.seenAt ? 1 : 0}`).join('\n')}`).digest('hex').slice(0, 16);

/** Observer mode never carries a private row's words: the title and the address leave, the count stays. */
export function observerNouveau(snapshot: NouveauSnapshot): NouveauSnapshot {
  const strip = (item: NouveauItem): NouveauItem => item.private ? { ...item, title: '', url: '', agent: null, practice: undefined } : item;
  return { ...snapshot, items: snapshot.items.map(strip), seen: snapshot.seen.map(strip) };
}
