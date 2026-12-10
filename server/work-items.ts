import { createHash, randomUUID } from 'node:crypto';
import { statSync } from 'node:fs';
import { basename } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type { Ticket } from '../shared/contracts';
import { isAgentTask, type BoardRequest } from '../shared/work-board';
import type { ProjectLink, ProjectLinkKind } from '../shared/work-projects';
import { PROJECT_LINK_KINDS } from '../shared/work-projects';
import { WORK_ITEM_BODY_MAX, WORK_ITEM_TITLE_MAX, type WorkItemCurrent, type WorkItemPage, type WorkItemPatch } from '../shared/work-items';
import { linkRef } from './work-projects';

/*
 * A Work item as a page (15/11). The title and the body stay where they live: a GitHub issue on GitHub, a local
 * task in `local_tasks`, a to-do's title in its row. Only what has no home elsewhere is stored here: a to-do's body
 * and the item's links (pages, file paths, URLs). Links never read a page body or open a file.
 */

export class WorkItemError extends Error {
  constructor(readonly code: string, readonly status: 400 | 404 | 409 | 502 = 400, readonly detail?: Record<string, unknown>) { super(code); }
}

/** A body's revision: the first 16 hex characters of its SHA-256. The same text always has the same revision. */
export const bodyRevision = (body: string) => createHash('sha256').update(body).digest('hex').slice(0, 16);

export const WorkItemPatchSchema = z.object({
  title: z.string().trim().min(1).max(WORK_ITEM_TITLE_MAX).optional(),
  expectedTitle: z.string().max(1000).optional(),
  body: z.string().max(WORK_ITEM_BODY_MAX).optional(),
  expectedRevision: z.string().regex(/^[0-9a-f]{16}$/).optional(),
}).strict().refine(patch => patch.title !== undefined || patch.body !== undefined, { message: 'Nothing to change.' })
  .refine(patch => patch.title === undefined || patch.expectedTitle !== undefined, { message: 'expectedTitle is required with title.' })
  .refine(patch => patch.body === undefined || patch.expectedRevision !== undefined, { message: 'expectedRevision is required with body.' });
export const WorkItemLinkSchema = z.object({
  kind: z.enum(PROJECT_LINK_KINDS), ref: z.string().min(1).max(2000), title: z.string().trim().min(1).max(180).optional(), requestId: z.string().uuid().optional(),
}).strict();

type LinkRow = { id: string; item_id: string; kind: ProjectLinkKind; ref: string; title: string; added_by: string; added_at: string };
const link = (row: LinkRow): ProjectLink => ({ linkId: row.id, projectId: row.item_id, kind: row.kind, ref: row.ref, title: row.title, addedBy: row.added_by, addedAt: row.added_at });

/** A to-do's body and every item's links. */
export class WorkItemStore {
  constructor(private db: DatabaseSync, private clock = () => new Date()) {
    db.exec(`CREATE TABLE IF NOT EXISTS work_item_bodies(id TEXT PRIMARY KEY,body TEXT NOT NULL,updated_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS work_item_links(id TEXT PRIMARY KEY,item_id TEXT NOT NULL,kind TEXT NOT NULL CHECK(kind IN ('page','file','url')),ref TEXT NOT NULL,title TEXT NOT NULL,added_by TEXT NOT NULL,added_at TEXT NOT NULL,UNIQUE(item_id,kind,ref));`);
  }
  body(id: string): string {
    return (this.db.prepare('SELECT body FROM work_item_bodies WHERE id=?').get(id) as { body: string } | undefined)?.body ?? '';
  }
  /** Compare and set: the body changes only when its revision is still `expected`. Null on a stale revision. */
  writeBody(id: string, body: string, expected: string): string | null {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (bodyRevision(this.body(id)) !== expected) { this.db.exec('ROLLBACK'); return null; }
      this.db.prepare('INSERT INTO work_item_bodies VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body,updated_at=excluded.updated_at')
        .run(id, body, this.clock().toISOString());
      this.db.exec('COMMIT');
      return body;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
  links(itemId: string): ProjectLink[] {
    return (this.db.prepare('SELECT * FROM work_item_links WHERE item_id=? ORDER BY added_at,rowid').all(itemId) as unknown as LinkRow[]).map(link);
  }
  /** The same item, kind and ref twice returns the first link unchanged. */
  addLink(itemId: string, input: { kind: ProjectLinkKind; ref: string; title?: string }, addedBy: string, pageTitle?: string): ProjectLink {
    const ref = linkRef(input.kind, input.ref);
    const select = () => this.db.prepare('SELECT * FROM work_item_links WHERE item_id=? AND kind=? AND ref=?').get(itemId, input.kind, ref) as LinkRow | undefined;
    const existing = select();
    if (existing) return link(existing);
    const title = input.title?.trim() || (input.kind === 'page' ? pageTitle : input.kind === 'file' ? basename(ref) : ref) || ref;
    this.db.prepare('INSERT INTO work_item_links VALUES(?,?,?,?,?,?,?) ON CONFLICT(item_id,kind,ref) DO NOTHING')
      .run(randomUUID(), itemId, input.kind, ref, title, addedBy, this.clock().toISOString());
    return link(select()!);
  }
  /** Removes the link only. A linked page stays in Library. */
  removeLink(itemId: string, linkId: string) {
    if (!this.db.prepare('DELETE FROM work_item_links WHERE id=? AND item_id=?').run(linkId, itemId).changes) throw new WorkItemError('WORK_ITEM_LINK_NOT_FOUND', 404);
    return { removed: linkId };
  }
}

/** A GitHub issue's live text and one guarded write. */
export interface IssueWriter {
  /**
   * Reads the issue, runs `check` on its live text, and writes only when it passes.
   * `stale`: nothing was written. Throws when GitHub refuses or does not answer.
   */
  editIssue(ticketId: string, check: (live: { title: string; body: string }) => boolean, change: { title?: string; body?: string }):
    Promise<{ status: 'stale' | 'written'; live: { title: string; body: string } }>;
}

export interface WorkItemDeps {
  items: WorkItemStore;
  /** Local tasks, read now. */
  tasks(): Ticket[];
  /** GitHub issues as last read, and when. */
  github(): Promise<{ tickets: Ticket[]; fetchedAt: string | null }>;
  /** Stored to-do rows. */
  todos(): BoardRequest[];
  page(id: string): { title: string; updatedAt: string; read: boolean } | null;
  /** Compare and set on a local task: null when its title or body changed. */
  writeTask(id: string, change: { title?: string; body?: string }, expected: { title?: string; body?: string }): Ticket | null;
  renameTodo(row: BoardRequest, title: string): BoardRequest;
  issues: IssueWriter;
}

type Resolved =
  | { kind: 'github'; ticket: Ticket; fetchedAt: string | null }
  | { kind: 'local'; ticket: Ticket }
  | { kind: 'todo'; row: BoardRequest };

/** `id`: a canonical id (`local:…`, `github:…`, a to-do row id) or a GitHub issue as `owner/repo#12`. */
async function resolve(id: string, deps: WorkItemDeps): Promise<Resolved> {
  if (id.startsWith('local:')) {
    const ticket = deps.tasks().find(task => task.id === id);
    if (ticket) return { kind: 'local', ticket };
    throw new WorkItemError('WORK_ITEM_NOT_FOUND', 404);
  }
  // His own to-dos are pages, and (#365) an agent's task of the task store; an agent request lives on its ticket.
  const row = deps.todos().find(item => item.id === id && (item.kind === 'todo' || isAgentTask(item)));
  if (row) return { kind: 'todo', row };
  const github = await deps.github();
  // An agent may name an issue as `owner/repo#12`.
  const ref = /^([\w.-]+\/[\w.-]+)#(\d+)$/.exec(id);
  const ticket = github.tickets.find(item => item.source === 'github' && (ref
    ? item.repository?.toLowerCase() === ref[1].toLowerCase() && item.number === Number(ref[2])
    : item.id === id || item.aliases?.includes(id)));
  if (ticket) return { kind: 'github', ticket, fetchedAt: github.fetchedAt };
  throw new WorkItemError('WORK_ITEM_NOT_FOUND', 404);
}

const text = (item: Resolved) => item.kind === 'todo' ? { title: item.row.title, body: '' } : { title: item.ticket.title, body: item.ticket.body };

function page(item: Resolved, deps: WorkItemDeps, override?: { title: string; body: string }): WorkItemPage {
  const id = item.kind === 'todo' ? item.row.id : item.ticket.id;
  const current = override ?? (item.kind === 'todo' ? { title: item.row.title, body: deps.items.body(id) } : text(item));
  const links = deps.items.links(id);
  const source: WorkItemPage['source'] = item.kind === 'github'
    ? { kind: 'github', repository: item.ticket.repository ?? '', number: item.ticket.number ?? 0, url: item.ticket.url,
      state: item.ticket.issueState ?? (item.ticket.number === null ? 'draft' : 'open'), syncedAt: item.fetchedAt }
    : { kind: item.kind };
  return {
    id, kind: item.kind, title: current.title, body: current.body, revision: bodyRevision(current.body),
    writable: item.kind !== 'github' || (item.ticket.number !== null && !!item.ticket.repository),
    source,
    pages: links.filter(row => row.kind === 'page').map(row => {
      const found = deps.page(row.ref);
      return { linkId: row.linkId, id: row.ref, title: found?.title ?? row.title, updatedAt: found?.updatedAt ?? null, read: found ? found.read : null, addedBy: row.addedBy, addedAt: row.addedAt };
    }),
    files: links.filter(row => row.kind === 'file').map(row => ({ linkId: row.linkId, path: row.ref, title: row.title, exists: pathExists(row.ref), addedBy: row.addedBy, addedAt: row.addedAt })),
    urls: links.filter(row => row.kind === 'url').map(row => ({ linkId: row.linkId, url: row.ref, title: row.title, addedBy: row.addedBy, addedAt: row.addedAt })),
  };
}

export async function workItemPage(id: string, deps: WorkItemDeps): Promise<WorkItemPage> {
  return page(await resolve(id, deps), deps);
}

/** One rename or body save, checked against the text the editor started from. */
export async function editWorkItem(id: string, raw: unknown, deps: WorkItemDeps): Promise<WorkItemPage> {
  const patch: WorkItemPatch = WorkItemPatchSchema.parse(raw);
  const item = await resolve(id, deps);
  const stale = (now: { title: string; body: string }) => new WorkItemError('WORK_ITEM_STALE', 409, { current: { ...now, revision: bodyRevision(now.body) } satisfies WorkItemCurrent });
  const titleOk = (now: string) => patch.title === undefined || now === patch.expectedTitle;
  const bodyOk = (now: string) => patch.body === undefined || bodyRevision(now) === patch.expectedRevision;
  if (item.kind === 'local') {
    const now = text(item);
    if (!titleOk(now.title) || !bodyOk(now.body)) throw stale(now);
    const saved = deps.writeTask(item.ticket.id, { title: patch.title, body: patch.body }, { title: patch.title === undefined ? undefined : now.title, body: patch.body === undefined ? undefined : now.body });
    if (!saved) { const fresh = deps.tasks().find(task => task.id === item.ticket.id); throw stale(fresh ? { title: fresh.title, body: fresh.body } : now); }
    return page({ kind: 'local', ticket: saved }, deps);
  }
  if (item.kind === 'todo') {
    const now = { title: item.row.title, body: deps.items.body(item.row.id) };
    if (!titleOk(now.title) || !bodyOk(now.body)) throw stale(now);
    let row = item.row;
    if (patch.body !== undefined && deps.items.writeBody(row.id, patch.body, patch.expectedRevision!) === null) throw stale({ title: now.title, body: deps.items.body(row.id) });
    if (patch.title !== undefined && patch.title !== row.title) row = deps.renameTodo(row, patch.title);
    return page({ kind: 'todo', row }, deps);
  }
  if (item.ticket.number === null || !item.ticket.repository) throw new WorkItemError('WORK_ITEM_READ_ONLY', 409);
  let result: Awaited<ReturnType<IssueWriter['editIssue']>>;
  try {
    const change = { ...(patch.title !== undefined ? { title: patch.title } : {}), ...(patch.body !== undefined ? { body: patch.body } : {}) };
    result = await deps.issues.editIssue(item.ticket.id, live => titleOk(live.title) && bodyOk(live.body), change);
  } catch {
    // Nothing is retried here: he sees a quiet sync note and his text stays in the editor.
    throw new WorkItemError('WORK_ITEM_SYNC_FAILED', 502);
  }
  if (result.status === 'stale') throw stale(result.live);
  return page(item, deps, result.live);
}

export async function linkWorkItem(id: string, raw: unknown, addedBy: string, deps: WorkItemDeps): Promise<ProjectLink> {
  const { requestId: _requestId, ...input } = WorkItemLinkSchema.parse(raw);
  const item = await resolve(id, deps);
  const itemId = item.kind === 'todo' ? item.row.id : item.ticket.id;
  let pageTitle: string | undefined;
  if (input.kind === 'page') {
    const found = deps.page(input.ref.trim());
    if (!found) throw new WorkItemError('PAGE_NOT_FOUND', 404);
    pageTitle = found.title;
  }
  // linkRef refuses a bad ref with a WorkProjectError (PROJECT_LINK_INVALID, PROJECT_LINK_PATH_RELATIVE): the API answers it as a 400.
  return deps.items.addLink(itemId, input, addedBy, pageTitle);
}

/** A stat only: the Board never opens a linked file. */
function pathExists(path: string): boolean {
  try { statSync(path); return true; } catch { return false; }
}

/*
 * `board_work_item` (15/11): an agent reads a Work item page, replaces its Markdown body, or renames it, each against
 * the text it read. It never moves, ticks or deletes an item: those stay with board_work and with him.
 */
const itemRef = z.string().trim().min(1).max(300);
export const WorkItemToolSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('get'), item: itemRef }).strict(),
  z.object({ action: z.literal('body'), item: itemRef, body: z.string().max(WORK_ITEM_BODY_MAX), expectedRevision: z.string().regex(/^[0-9a-f]{16}$/) }).strict(),
  z.object({ action: z.literal('rename'), item: itemRef, title: z.string().trim().min(1).max(WORK_ITEM_TITLE_MAX), expectedTitle: z.string().max(1000) }).strict(),
]);
export async function runWorkItemTool(raw: unknown, deps: WorkItemDeps, origin: string) {
  const input = WorkItemToolSchema.parse(raw);
  const url = (item: WorkItemPage) => `${origin}/work/item/${encodeURIComponent(item.id)}`;
  const result = input.action === 'get' ? await workItemPage(input.item, deps)
    : input.action === 'body' ? await editWorkItem(input.item, { body: input.body, expectedRevision: input.expectedRevision }, deps)
    : await editWorkItem(input.item, { title: input.title, expectedTitle: input.expectedTitle }, deps);
  return { item: result, url: url(result) };
}
