import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type { InputRequest } from '../shared/attention';
import { tabOf } from '../shared/attention';
import type { Ticket } from '../shared/contracts';
import type { Note } from '../shared/notes';
import { isCareerText } from '../shared/private-text';
import { nextTicketSlot } from '../shared/ticket-hue';
import type { WorkAssignment, WorkSnapshot } from '../shared/work';
import { inBacklog, isAgentTask, isLate, isShelved, noteGesture, parisDayOf, requestGroup, TODO_REASON_MAX, type AskedRow, type AskedState, type BoardRequest, type RequestTicket, type TaskOrigin, type TodoObsolete, type TodoRecorder, type WorkBoardFilters, type WorkBoardSnapshot } from '../shared/work-board';
import { todoLabels } from '../shared/board-settings';
import { calendarDate } from './calendar-validation';
import { localTaskRequest } from '../shared/work-projects';
import { AREA_IDS, areaFromDomain, type AreaId } from '../shared/work-areas';

const decodeURIComponentSafe = (value: string) => { try { return decodeURIComponent(value); } catch { return value; } };
export class WorkBoardError extends Error {
  constructor(readonly code: string, readonly status: 400 | 403 | 404 | 409 = 409) { super(code); }
}
const title = z.string().trim().min(1).max(600), id = z.string().min(1).max(1000);
const reason = z.string().trim().max(TODO_REASON_MAX).nullable().transform(value => value || null);
// #337: the store checks a label against the configured set (WORK_BOARD_LABEL_UNKNOWN).
const label = z.string().trim().toLowerCase().min(1).max(32).nullable();
export const TodoWriteSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('create'), requestId: z.string().uuid(), title, due: calendarDate.nullable().optional(),
    domain: z.string().trim().min(1).max(100).optional(), area: z.enum(AREA_IDS).nullable().optional(), thread: id.nullable().optional(), ticket: id.nullable().optional(), assignee: z.enum(['coach', 'tutor']).optional(), projectId: id.nullable().optional(),
    label: label.optional(), backlog: z.boolean().optional() }).strict(),
  z.object({ action: z.literal('update'), requestId: z.string().uuid(), id, expectedRevision: z.number().int().positive(),
    title: title.optional(), due: calendarDate.nullable().optional(), state: z.enum(['todo', 'in-progress', 'done']).optional(), taskStatus: z.string().min(1).max(100).optional(),
    area: z.enum(AREA_IDS).nullable().optional(), label: label.optional(), backlog: z.boolean().optional() }).strict(),
  z.object({ action: z.literal('note-line'), requestId: z.string().uuid(), noteId: z.string().uuid(),
    expectedRevision: z.number().int().positive(), line: z.number().int().nonnegative() }).strict(),
  z.object({ action: z.literal('restore'), requestId: z.string().uuid(), id, expectedRevision: z.number().int().positive() }).strict(),
  // #336: his row menu. An empty reason is no reason.
  z.object({ action: z.literal('postpone'), requestId: z.string().uuid(), id, expectedRevision: z.number().int().positive(), to: calendarDate,
    reason: reason.optional() }).strict(),
  z.object({ action: z.literal('unpostpone'), requestId: z.string().uuid(), id, expectedRevision: z.number().int().positive() }).strict(),
  z.object({ action: z.literal('close'), requestId: z.string().uuid(), id, expectedRevision: z.number().int().positive(), reason: reason.optional() }).strict(),
  z.object({ action: z.literal('delete'), requestId: z.string().uuid(), id, expectedRevision: z.number().int().positive() }).strict(),
]);
/** The owner's Board page writes as `owner` (the same id as `addedBy` on project links). */
const OWNER = 'owner';
/** #336: the postpones kept on one to-do; the oldest go first. */
const POSTPONE_HISTORY_MAX = 50;
/**
 * #337: a leading `[word] ` whose word is a configured label: the label, and the title without it. `[Admin]` matches
 * `admin`. Null when the title has no such prefix (an unknown word stays in the title).
 */
export function titleLabel(text: string, labels: readonly string[]): { label: string; title: string } | null {
  const match = /^\s*\[([^\]\s]{1,32})\]\s+(\S[\s\S]*)$/u.exec(text);
  const word = match?.[1].toLowerCase();
  return word && labels.includes(word) ? { label: word, title: match![2].trim() } : null;
}
type LocalRow = BoardRequest & { ticketId: string | null };
/** #365: the id of the owner migration in `workflow_settings_migrations`. */
export const TASK_OWNER_MIGRATION = '2026-11-17-task-owner-365:work-board';
export interface OwnerMigration { rows: number; changed: number; his: number; agents: number; paused: number }
/**
 * #365: the 17 Nov stopgap prefixes, in capitals as they were written: « À TOI · », « AGENT <name> · », « EN PAUSE · ».
 * Several may follow each other. A title that is only prefixes keeps its text. Null: no prefix.
 */
export function ownerPrefix(text: string): { title: string; agent: string | null; paused: boolean } | null {
  const marker = /^\s*(?:À TOI|A TOI|AGENT ([^·\n]{1,60}?)|EN PAUSE)\s*·\s*/u;
  let title = text, agent: string | null = null, paused = false, found = false;
  for (let match = marker.exec(title); match; match = marker.exec(title)) {
    found = true;
    if (match[1]) agent = match[1].trim();
    if (match[0].includes('EN PAUSE')) paused = true;
    title = title.slice(match[0].length);
  }
  if (!found) return null;
  return { title: title.trim() || text.trim(), agent, paused };
}
/**
 * #365: the caller owns the task: the same Board session, or a task bound by name (`agent:<name>`) and the caller's
 * Board name is that name. The fallback name "Agent" never matches. #464: a task of a role's session follows the role:
 * the session that holds the role now owns it (`roleSessionIds`, from the Board's role binding, as for the role's cards).
 */
export const ownsTask = (owner: { id: string; name: string }, caller: TodoRecorder) => !caller.releasedSessionIds?.includes(owner.id) && (owner.id === caller.sessionId
  || caller.roleSessionIds?.includes(owner.id) === true
  || owner.id.startsWith('agent:') && caller.name !== 'Agent' && owner.name.trim().toLowerCase() === caller.name.trim().toLowerCase());
export interface RecordTaskInput {
  runMode?: 'direct' | 'subagent';
  requestId: string; title: string; due?: string | null; projectId: string; label?: string | null; backlog?: boolean;
  why: string; doneWhen: string; origin: TaskOrigin; files?: string[];
}
export type TaskStateChange =
  | { state: 'start' }
  | { state: 'done'; result: string; proof: string[]; files?: string[] }
  | { state: 'drop'; reason: string }
  | { state: 'done_by_Owner'; result: string; proof: string[]; files?: string[]; quote?: string | null };
export interface WorkBoardSources {
  work: WorkSnapshot; tickets: Ticket[]; cards: InputRequest[]; assignments: WorkAssignment[];
  privateTickets?: Set<string>; privateSessions?: Set<string>; privatePages?: Set<string>;
  privateNotes?: Set<string>;
  threads?: {id:string;title:string}[];
  /**
   * 15/11: the owner's own Board view. His own to-dos stay in the list when their text has a private word; the page
   * masks them like any private row (PrivateGuard). An observer and other readers keep the drop.
   */
  ownerView?: boolean;
}
type Agent = { id: string; name: string };
/**
 * A card names one of these pages anywhere (context, text, document, links): by an /artifacts/ or /pages/ path, or by a
 * page id long enough to be unique. The Work lists hide such a card; « Nouveau » (#443) masks it the same way.
 */
export function mentionsPage(card: unknown, pages: Iterable<string> | undefined): boolean {
  const pageIds = [...pages ?? []];
  if (!pageIds.length) return false;
  const text = JSON.stringify(card);
  const paths = new Set([...text.matchAll(/\/(?:artifacts|pages)\/([^/#?"\s\\]+)/g)].map(match => decodeURIComponentSafe(match[1])));
  // A structured field that holds a page id exactly (document.ticket.page = "p1") counts at any length (Sol, PR 146).
  const exact = new Set<string>();
  const walk = (value: unknown): void => {
    if (typeof value === 'string') exact.add(value);
    else if (Array.isArray(value)) value.forEach(walk);
    else if (value && typeof value === 'object') Object.values(value).forEach(walk);
  };
  walk(card);
  return pageIds.some(id => paths.has(id) || exact.has(id) || id.length >= 8 && text.includes(id));
}

export class WorkBoardStore {
  constructor(readonly db: DatabaseSync, private clock = () => new Date(),
    private agent: (role: string) => Agent | null = () => null,
    private dispatch: (role: string, row: BoardRequest) => void = () => undefined,
    /** #337: the configured label set (the local config's `todoLabels`, else the generic default). */
    readonly labels: () => readonly string[] = todoLabels) {
    db.exec(`CREATE TABLE IF NOT EXISTS work_board_requests(id TEXT PRIMARY KEY,payload TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS work_board_receipts(id TEXT PRIMARY KEY,fingerprint TEXT NOT NULL,payload TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS work_board_hues(ticket_id TEXT PRIMARY KEY,slot INTEGER NOT NULL,open INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS work_board_read_notes(id TEXT PRIMARY KEY,at TEXT NOT NULL);`);
    db.exec('CREATE TABLE IF NOT EXISTS work_board_due(id TEXT PRIMARY KEY,due TEXT,revision INTEGER NOT NULL)');
    db.exec('CREATE TABLE IF NOT EXISTS work_board_task_log(id TEXT PRIMARY KEY,task_id TEXT NOT NULL,action TEXT NOT NULL,actor TEXT NOT NULL,at TEXT NOT NULL,reason TEXT)');
    const logCols = (db.prepare('PRAGMA table_info(work_board_task_log)').all() as { name: string }[]).map(c => c.name);
    if (!logCols.includes('reason')) db.exec('ALTER TABLE work_board_task_log ADD COLUMN reason TEXT');
    this.migrateAreas();
    this.migrateLabels();
    this.migrateOwnersOnce();
  }
  /**
   * #365: once per data folder, recorded with the other settings and data migrations. Title prefixes become the
   * owner field; nothing else changes (see `applyOwnerMigration`).
   */
  migrateOwnersOnce(): 'done' | 'migrated' {
    this.db.exec('CREATE TABLE IF NOT EXISTS workflow_settings_migrations(id TEXT PRIMARY KEY,at TEXT NOT NULL)');
    if (this.db.prepare('SELECT 1 FROM workflow_settings_migrations WHERE id=?').get(TASK_OWNER_MIGRATION)) return 'done';
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.applyOwnerMigration(false);
      this.db.prepare('INSERT INTO workflow_settings_migrations VALUES(?,?)').run(TASK_OWNER_MIGRATION, this.clock().toISOString());
      this.db.exec('COMMIT');
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
    return 'migrated';
  }
  /**
   * #365: the stopgap title prefixes of 17 Nov become the owner field. « À TOI · » is his task; « EN PAUSE · » is his
   * task in the backlog; « AGENT <name> · » is that agent's task: the recorder when its name matches, else an agent
   * bound by name (`agent:<name>`), which the first caller with that Board name claims. The prefix leaves the title.
   * Every row, tick, label, date, postpone and shelf record is kept. A row with no prefix stays his, its why and
   * done-when empty (shown « à préciser »). `transaction`: false when the caller already holds one.
   */
  applyOwnerMigration(transaction = true): OwnerMigration {
    const report: OwnerMigration = { rows: 0, changed: 0, his: 0, agents: 0, paused: 0 };
    const changed = this.all().flatMap(row => {
      report.rows++;
      if (row.kind !== 'todo' || row.owner) return [];
      const parsed = ownerPrefix(row.title);
      if (!parsed) return [];
      report.changed++;
      const base = { ...row, title: parsed.title, revision: row.revision + 1 };
      if (parsed.agent) {
        report.agents++;
        const named = parsed.agent.toLowerCase(), by = row.createdBy;
        const owner = by && by.name.toLowerCase() === named ? { id: by.sessionId, name: by.name } : { id: `agent:${parsed.agent}`, name: parsed.agent };
        return [{ ...base, kind: 'agent' as const, owner }];
      }
      report.his++;
      if (parsed.paused) report.paused++;
      return [{ ...base, ...(parsed.paused ? { backlog: true } : {}) }];
    });
    if (!changed.length) return report;
    if (transaction) this.db.exec('BEGIN IMMEDIATE');
    try {
      const save = this.db.prepare('UPDATE work_board_requests SET payload=? WHERE id=?');
      for (const row of changed) save.run(JSON.stringify(row), row.id);
      if (transaction) this.db.exec('COMMIT');
    } catch (error) { if (transaction) this.db.exec('ROLLBACK'); throw error; }
    return report;
  }
  /**
   * #365 `board_project add_task`: a task with its owner and its four parts. `owner` null is his to-do; an owner is the
   * agent that starts, finishes or drops it. Retry-safe on `requestId`, like every create.
   */
  recordTask(input: RecordTaskInput, recorder: TodoRecorder, owner: Agent | null): BoardRequest {
    const fingerprint = createHash('sha256').update(JSON.stringify(['task', input, owner])).digest('hex');
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const prior = this.db.prepare('SELECT fingerprint,payload FROM work_board_receipts WHERE id=?').get(input.requestId) as { fingerprint: string; payload: string } | undefined;
      if (prior) {
        if (prior.fingerprint !== fingerprint) throw new WorkBoardError('WORK_BOARD_REQUEST_CONFLICT');
        this.db.exec('COMMIT'); return JSON.parse(prior.payload);
      }
      const label = this.checkLabel(input.label ?? undefined) ?? null;
      const row = this.save({ id: `todo:${randomUUID()}`, kind: owner ? 'agent' : 'todo', title: input.title, due: input.due ?? null, doneAt: null, state: 'todo',
        domain: 'Personal', area: null, thread: null, ticket: null, ticketId: null, owner, eta: null, proof: [], noteLine: null, revision: 1,
        createdAt: this.clock().toISOString(), projectId: input.projectId, ...(label ? { label } : {}), ...(input.backlog ? { backlog: true } : {}),
        createdBy: recorder, ...(input.runMode ? { runMode: input.runMode } : {}), why: input.why, doneWhen: input.doneWhen, origin: input.origin, ...(input.files?.length ? { files: input.files } : {}) });
      this.db.prepare('INSERT INTO work_board_receipts VALUES(?,?,?)').run(input.requestId, fingerprint, JSON.stringify(row));
      this.db.exec('COMMIT'); return row;
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  /**
   * #365 `board_project task_state`: an agent starts, finishes (result and proof) or drops (reason) one of its own tasks.
   * `done_by_Owner`: the agent that recorded one of HIS tasks notes that he did it outside the Board, with a proof; it is
   * the one write an agent makes on his task. Anything else is TASK_NOT_YOURS. `finished` is true only on the call that
   * finished the task, so its Since-yesterday row is written once.
   */
  taskState(id: string, change: TaskStateChange, caller: TodoRecorder): { row: BoardRequest; finished: boolean } {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const old = this.all().find(row => row.id === id);
      if (!old || old.deleted) throw new WorkBoardError('WORK_BOARD_NOT_FOUND', 404);
      const now = this.clock().toISOString();
      let row: LocalRow = old, finished = false;
      if (change.state === 'done_by_Owner') {
        if (old.kind !== 'todo' || old.owner || (old.createdBy?.sessionId !== caller.sessionId && !caller.roleSessionIds?.includes(old.createdBy?.sessionId ?? ''))) throw new WorkBoardError('TASK_NOT_YOURS', 403);
        if (old.closed || old.obsolete) throw new WorkBoardError('WORK_BOARD_TODO_CLOSED');
        if (old.state !== 'done') {
          row = this.save({ ...old, state: 'done', doneAt: now, result: change.result, proof: [...new Set([...old.proof, ...change.proof])],
            ...(change.files?.length ? { files: [...new Set([...old.files ?? [], ...change.files])] } : {}),
            doneBy: { by: caller.sessionId, name: caller.name, at: now, quote: change.quote ?? null }, revision: old.revision + 1 });
          finished = true;
        }
      } else {
        if (old.kind !== 'agent' || !old.owner || !ownsTask(old.owner, caller)) throw new WorkBoardError('TASK_NOT_YOURS', 403);
        // A task bound by name (from the 17 Nov prefixes) becomes the caller's own session at its first write.
        const owner = old.owner.id === caller.sessionId ? old.owner : { id: caller.sessionId, name: old.owner.name };
        if (old.closed) {
          if (change.state !== 'drop') throw new WorkBoardError('TASK_DROPPED');
        } else if (change.state === 'start') {
          if (old.state === 'done') throw new WorkBoardError('TASK_DONE');
          if (old.state !== 'in-progress') row = this.save({ ...old, owner, state: 'in-progress', startedAt: now, revision: old.revision + 1 });
        } else if (change.state === 'done') {
          if (old.state !== 'done') {
            row = this.save({ ...old, owner, state: 'done', doneAt: now, startedAt: old.startedAt ?? now, result: change.result,
              proof: [...new Set([...old.proof, ...change.proof])], ...(change.files?.length ? { files: [...new Set([...old.files ?? [], ...change.files])] } : {}),
              revision: old.revision + 1 });
            finished = true;
          }
        } else {
          if (old.state === 'done') throw new WorkBoardError('TASK_DONE');
          row = this.save({ ...old, owner, closed: { reason: change.reason, at: now, by: caller.sessionId }, revision: old.revision + 1 });
        }
      }
      this.db.exec('COMMIT'); return { row, finished };
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  /**
   * #337: a to-do whose title starts with `[word] ` for a configured label gets that label, and the title loses the
   * prefix. Idempotent: a row that already has a label is never rewritten, and a stripped title no longer matches.
   * Runs at each start, so a label added to the config later also picks up its old titles.
   */
  migrateLabels() {
    const labels = this.labels();
    const rows = this.all().flatMap(row => {
      if (row.kind !== 'todo' || row.label) return [];
      const found = titleLabel(row.title, labels);
      return found ? [{ ...row, title: found.title, label: found.label, revision: row.revision + 1 }] : [];
    });
    if (!rows.length) return 0;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const save = this.db.prepare('UPDATE work_board_requests SET payload=? WHERE id=?');
      for (const row of rows) save.run(JSON.stringify(row), row.id);
      this.db.exec('COMMIT');
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
    return rows.length;
  }
  /** #337: a label from a write: null clears it; an unknown word is refused with the set. */
  private checkLabel(value: string | null | undefined) {
    if (value === undefined || value === null) return value;
    if (!this.labels().includes(value)) throw new WorkBoardError('WORK_BOARD_LABEL_UNKNOWN', 400);
    return value;
  }
  /**
   * #209: each stored to-do gets an explicit area from its old domain ("Personal" → personal). The domain stays on the
   * row, so no item and no value is lost. Idempotent: a row that has an `area` key is never rewritten.
   */
  private migrateAreas() {
    const rows = this.all().filter(row => !Object.prototype.hasOwnProperty.call(row, 'area'));
    if (!rows.length) return;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const save = this.db.prepare('UPDATE work_board_requests SET payload=? WHERE id=?');
      for (const row of rows) save.run(JSON.stringify({ ...row, area: areaFromDomain(row.domain) }), row.id);
      this.db.exec('COMMIT');
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  /** Every stored row, obsolete, closed and deleted ones included (#287, #336). Only the store, a note sync and the project page read these. */
  all(): LocalRow[] {
    return (this.db.prepare('SELECT payload FROM work_board_requests ORDER BY rowid').all() as { payload: string }[]).map(row => JSON.parse(row.payload));
  }
  /**
   * The live rows. #287: an obsolete to-do is not here, so it is in no open, late, Today, Work or project count.
   * `obsoleteRows()` gives them to the project page.
   */
  list(): LocalRow[] {
    return this.all().filter(row => !isShelved(row));
  }
  obsoleteRows(): LocalRow[] {
    return this.all().filter(row => !!row.obsolete && !row.closed && !row.deleted);
  }
  /** #336: the to-dos he closed as not needed, newest first. A deleted row is in no list. */
  closedRows(): LocalRow[] {
    return this.all().filter(row => !!row.closed && !row.deleted).sort((a, b) => b.closed!.at.localeCompare(a.closed!.at) || a.id.localeCompare(b.id));
  }
  /**
   * #287: an agent marks one of his open to-dos obsolete. A second call keeps the first record. A done row, an agent
   * request and an unknown id are refused. Nothing is deleted: `restore` puts the row back as it was.
   */
  markObsolete(id: string, record: Omit<TodoObsolete, 'at'>): BoardRequest {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const old = this.all().find(row => row.id === id);
      if (!old) throw new WorkBoardError('WORK_BOARD_NOT_FOUND', 404);
      if (old.kind !== 'todo') throw new WorkBoardError('WORK_BOARD_OWNER', 403);
      if (old.obsolete) { this.db.exec('COMMIT'); return old; }
      // #336: he already closed or deleted it; the agent's mark would hide his own choice.
      if (old.closed || old.deleted) throw new WorkBoardError('WORK_BOARD_TODO_CLOSED');
      if (old.state === 'done') throw new WorkBoardError('WORK_BOARD_TODO_DONE');
      const row = this.save({ ...old, obsolete: { ...record, at: this.clock().toISOString() }, revision: old.revision + 1 });
      this.db.exec('COMMIT'); return row;
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  /** #287: the row goes back to his lists with its title, due date and state. A live row is returned unchanged. */
  restoreObsolete(id: string): BoardRequest {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const old = this.all().find(row => row.id === id);
      if (!old) throw new WorkBoardError('WORK_BOARD_NOT_FOUND', 404);
      // #336: the agent's restore never reopens what he closed or deleted himself.
      const row = old.obsolete && !old.closed && !old.deleted ? this.unmark(old) : old;
      this.db.exec('COMMIT'); return row;
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  /** #287, #336: back in his lists with its title, due date, state and postpone history. */
  private unmark(old: LocalRow) {
    const { obsolete: _obsolete, closed: _closed, deleted: _deleted, ...row } = old;
    return this.save({ ...row, revision: old.revision + 1 });
  }
  /** #336: one of his live to-dos for a row-menu write, at the revision he read. */
  private ownLive(id: string, expectedRevision: number) {
    const old = this.all().find(row => row.id === id);
    if (!old || old.deleted) throw new WorkBoardError(id.startsWith('todo:') ? 'WORK_BOARD_NOT_FOUND' : 'WORK_BOARD_OWNER', id.startsWith('todo:') ? 404 : 403);
    if (old.kind !== 'todo') throw new WorkBoardError('WORK_BOARD_OWNER', 403);
    if (old.revision !== expectedRevision) throw new WorkBoardError('WORK_BOARD_STALE');
    if (old.closed) throw new WorkBoardError('WORK_BOARD_TODO_CLOSED');
    if (old.obsolete) throw new WorkBoardError('WORK_BOARD_TODO_OBSOLETE');
    return old;
  }
  private save(row: LocalRow) {
    this.db.prepare('INSERT INTO work_board_requests VALUES(?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload').run(row.id, JSON.stringify(row));
    return row;
  }
  private create(input: { title: string; due?: string | null; domain?: string; area?: AreaId | null; ticket?: string | null; thread?: string | null; projectId?: string | null;
    label?: string | null; backlog?: boolean }, noteLine: BoardRequest['noteLine'] = null, owner: Agent | null = null, createdBy: TodoRecorder | null = null) {
    // #337: an explicit label wins; else a leading `[label] ` in his own title sets it.
    const prefixed = !owner && !noteLine && input.label === undefined ? titleLabel(input.title, this.labels()) : null;
    const label = this.checkLabel(input.label) ?? prefixed?.label ?? null;
    return this.save({ id: `todo:${randomUUID()}`, kind: owner ? 'agent' : 'todo', title: prefixed?.title ?? input.title, due: input.due ?? null,
      doneAt: null, state: 'todo', domain: input.domain ?? 'Personal',
      // A new to-do keeps the area it was given, else its explicit domain's area, else To sort (null).
      area: input.area !== undefined ? input.area : input.domain ? areaFromDomain(input.domain) : null, thread: input.thread ?? null, ticket: null, ticketId: input.ticket ?? null,
      owner, eta: null, proof: [], noteLine, revision: 1, createdAt: this.clock().toISOString(),
      ...(input.projectId !== undefined ? { projectId: input.projectId } : {}),
      ...(label ? { label } : {}), ...(input.backlog ? { backlog: true } : {}), ...(createdBy ? { createdBy } : {}) });
  }
  /** Runs in the note's transaction. Each linked row keeps one line: same line and text first, then same text, then the
   * same position when its text left the note. Two identical lines therefore keep two rows, and a row never moves lines
   * because a twin line was converted. */
  syncNote(note: Note, onlyLine?: number): BoardRequest[] {
    if (isCareerText(note.text)) return [];
    // #287: obsolete rows included, so a note edit never makes a second row for a line he already has.
    const lines = note.text.split('\n'), prior = this.all().filter(row => row.noteLine?.noteId === note.id);
    const used = new Set<string>(), match = new Map<number, LocalRow>(), linked: BoardRequest[] = [];
    const claim = (pick: (row: LocalRow, line: number, text: string) => boolean) => {
      for (const [line, text] of lines.entries()) {
        if (match.has(line)) continue;
        const row = prior.find(row => !used.has(row.id) && pick(row, line, text));
        if (row) { used.add(row.id); match.set(line, row); }
      }
    };
    claim((row, line, text) => row.noteLine!.line === line && row.noteLine!.text === text);
    claim((row, _line, text) => row.noteLine!.text === text);
    claim((row, line) => row.noteLine!.line === line && !lines.includes(row.noteLine!.text));
    for (const [line, text] of lines.entries()) {
      if (onlyLine !== undefined && onlyLine !== line) continue;
      const old = match.get(line);
      const gesture = noteGesture(text) ?? ((onlyLine === line || old) && text.trim() ? { title: text.trim(), agent: null } : null);
      if (!gesture || isCareerText(gesture.title)) continue;
      const owner = gesture.agent ? this.agent(gesture.agent) : null;
      if (gesture.agent && !owner) continue;
      const noteLine = { noteId: note.id, line, text };
      let row: LocalRow;
      if (old) {
        // Once assigned, a note edit cannot change its owner or its declared state.
        const assigned = old.kind === 'todo' && owner;
        row = old.title === gesture.title && old.noteLine?.line === line && old.noteLine?.text === text && !assigned ? old
          : this.save({ ...old, title: gesture.title, noteLine, revision: old.revision + 1,
            ...(assigned ? { kind: 'agent', owner, state: 'todo', doneAt: null } : {}) });
        if (assigned && gesture.agent) this.dispatch(gesture.agent, row);
      } else {
        row = this.create({ title: gesture.title, due: parisDayOf(this.clock()) }, noteLine, owner);
        if (gesture.agent) this.dispatch(gesture.agent, row);
      }
      linked.push(row);
    }
    return linked;
  }
  /**
   * `createdBy` (#337): the agent that records this to-do through `board_project add_task`. Only the server sets it;
   * the Board page's own writes never carry it.
   */
  write(raw: unknown, notes: { snapshot(): { notes: Note[] } }, derived: BoardRequest[] = [], createdBy: TodoRecorder | null = null): BoardRequest {
    const input = TodoWriteSchema.parse(raw), fingerprint = createHash('sha256').update(JSON.stringify(input)).digest('hex');
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const prior = this.db.prepare('SELECT fingerprint,payload FROM work_board_receipts WHERE id=?').get(input.requestId) as { fingerprint: string; payload: string } | undefined;
      if (prior) {
        if (prior.fingerprint !== fingerprint) throw new WorkBoardError('WORK_BOARD_REQUEST_CONFLICT');
        this.db.exec('COMMIT'); return JSON.parse(prior.payload);
      }
      let row: BoardRequest;
      if (input.action === 'create') {
        const owner = input.assignee ? this.agent(input.assignee) : null;
        if (input.assignee && !owner) throw new WorkBoardError('WORK_BOARD_OWNER', 403);
        row = this.create(input, null, owner, input.action === 'create' && !owner ? createdBy : null);
        if (input.assignee) this.dispatch(input.assignee, row);
      }
      else if (input.action === 'restore') {
        const old = this.all().find(row => row.id === input.id);
        if (!old) throw new WorkBoardError('WORK_BOARD_NOT_FOUND', 404);
        if (old.kind !== 'todo') throw new WorkBoardError('WORK_BOARD_OWNER', 403);
        if (old.revision !== input.expectedRevision) throw new WorkBoardError('WORK_BOARD_STALE');
        row = isShelved(old) ? this.unmark(old) : old;
      }
      else if (input.action === 'postpone') {
        const old = this.ownLive(input.id, input.expectedRevision);
        if (old.state === 'done') throw new WorkBoardError('WORK_BOARD_TODO_DONE');
        const entry = { from: old.due, to: input.to, reason: input.reason ?? null, at: this.clock().toISOString(), by: OWNER };
        row = this.save({ ...old, due: input.to, postponed: [...old.postponed ?? [], entry].slice(-POSTPONE_HISTORY_MAX), revision: old.revision + 1 });
      }
      else if (input.action === 'unpostpone') {
        const old = this.ownLive(input.id, input.expectedRevision), last = old.postponed?.at(-1);
        // Only the postpone still in effect can be undone; a later date change made it history.
        if (!last || last.to !== old.due) throw new WorkBoardError('WORK_BOARD_STALE');
        const postponed = old.postponed!.slice(0, -1);
        const { postponed: _postponed, ...rest } = old;
        row = this.save({ ...rest, due: last.from, ...(postponed.length ? { postponed } : {}), revision: old.revision + 1 });
      }
      else if (input.action === 'close') {
        const old = this.ownLive(input.id, input.expectedRevision);
        if (old.state === 'done') throw new WorkBoardError('WORK_BOARD_TODO_DONE');
        row = this.save({ ...old, closed: { reason: input.reason ?? null, at: this.clock().toISOString(), by: OWNER }, revision: old.revision + 1 });
      }
      else if (input.action === 'delete') {
        const old = this.ownLive(input.id, input.expectedRevision);
        row = this.save({ ...old, deleted: { at: this.clock().toISOString(), by: OWNER }, revision: old.revision + 1 });
      }
      else if (input.action === 'note-line') {
        const note = notes.snapshot().notes.find(note => note.id === input.noteId);
        if (!note) throw new WorkBoardError('WORK_BOARD_NOTE_MISSING', 404);
        if (note.revision !== input.expectedRevision) throw new WorkBoardError('WORK_BOARD_STALE');
        const result = this.syncNote(note, input.line)[0];
        if (!result) throw new WorkBoardError('WORK_BOARD_LINE_EMPTY', 400);
        row = result;
      } else {
        if (input.taskStatus !== undefined) throw new WorkBoardError('WORK_BOARD_OWNER', 403);
        const local = this.list().find(row => row.id === input.id);
        // #287, #336: a shelved to-do is restored first; a tick or an edit never reaches it hidden.
        const shelved = local ? null : this.all().find(row => row.id === input.id && isShelved(row));
        if (shelved?.deleted) throw new WorkBoardError('WORK_BOARD_NOT_FOUND', 404);
        if (shelved?.closed) throw new WorkBoardError('WORK_BOARD_TODO_CLOSED');
        if (shelved) throw new WorkBoardError('WORK_BOARD_TODO_OBSOLETE');
        const old = derived.find(row => row.id === input.id) ?? local;
        if (!old) throw new WorkBoardError(input.id.startsWith('todo:') ? 'WORK_BOARD_NOT_FOUND' : 'WORK_BOARD_OWNER', input.id.startsWith('todo:') ? 404 : 403);
        if (old.kind !== 'todo' && (input.state !== undefined || input.title !== undefined || input.area !== undefined || input.label !== undefined
          || input.backlog !== undefined || input.due === undefined)) throw new WorkBoardError('WORK_BOARD_OWNER', 403);
        if (old.revision !== input.expectedRevision) throw new WorkBoardError('WORK_BOARD_STALE');
        if (old.kind === 'agent') {
          const saved = this.db.prepare('SELECT revision FROM work_board_due WHERE id=?').get(old.id) as {revision:number}|undefined;
          this.db.prepare('INSERT INTO work_board_due VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET due=excluded.due,revision=excluded.revision').run(old.id,input.due!, (saved?.revision??0)+1);
          row = {...old,due:input.due!,revision:old.revision+1};
        } else {
        const state = input.state ?? old.state;
        if ((input.area !== undefined || input.label !== undefined || input.backlog !== undefined) && !local) throw new WorkBoardError('WORK_BOARD_OWNER', 403);
        const label = this.checkLabel(input.label);
        row = this.save({ ...local!, title: input.title ?? old.title, due: input.due === undefined ? old.due : input.due,
          ...(input.area !== undefined ? { area: input.area } : {}),
          ...(label !== undefined ? { label } : {}), ...(input.backlog !== undefined ? { backlog: input.backlog } : {}),
          state, doneAt: state === 'done' ? old.doneAt ?? this.clock().toISOString() : null, revision: old.revision + 1 });
        }
      }
      this.db.prepare('INSERT INTO work_board_receipts VALUES(?,?,?)').run(input.requestId, fingerprint, JSON.stringify(row));
      this.db.exec('COMMIT'); return row;
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  /** #598: owner-only soft-delete of any live task row (his to-do or an agent project task), kept in SQLite for Undo and log. */
  deleteByOwner(id: string, input: { requestId: string; expectedRevision?: number }): BoardRequest {
    const fingerprint = createHash('sha256').update(JSON.stringify({ action: 'owner-delete', id, expectedRevision: input.expectedRevision })).digest('hex');
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const prior = this.db.prepare('SELECT fingerprint,payload FROM work_board_receipts WHERE id=?').get(input.requestId) as { fingerprint: string; payload: string } | undefined;
      if (prior) {
        if (prior.fingerprint !== fingerprint) throw new WorkBoardError('WORK_BOARD_REQUEST_CONFLICT');
        this.db.exec('COMMIT'); return JSON.parse(prior.payload);
      }
      const old = this.all().find(row => row.id === id);
      if (!old || old.deleted) throw new WorkBoardError('WORK_BOARD_NOT_FOUND', 404);
      if (input.expectedRevision !== undefined && old.revision !== input.expectedRevision) throw new WorkBoardError('WORK_BOARD_STALE');
      if (old.closed) throw new WorkBoardError('WORK_BOARD_TODO_CLOSED');
      if (old.obsolete) throw new WorkBoardError('WORK_BOARD_TODO_OBSOLETE');
      const at = this.clock().toISOString();
      const row = this.save({ ...old, deleted: { at, by: OWNER }, revision: old.revision + 1 });
      this.db.prepare('INSERT INTO work_board_task_log(id,task_id,action,actor,at) VALUES(?,?,?,?,?)').run(randomUUID(), id, 'delete', OWNER, at);
      this.db.prepare('INSERT INTO work_board_receipts VALUES(?,?,?)').run(input.requestId, fingerprint, JSON.stringify(row));
      this.db.exec('COMMIT'); return row;
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  /** #598: owner-only restore of a soft-deleted task row (or shelved own to-do). Never restores an agent's own drop. */
  restoreByOwner(id: string, input: { requestId: string; expectedRevision?: number }): BoardRequest {
    const fingerprint = createHash('sha256').update(JSON.stringify({ action: 'owner-restore', id, expectedRevision: input.expectedRevision })).digest('hex');
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const prior = this.db.prepare('SELECT fingerprint,payload FROM work_board_receipts WHERE id=?').get(input.requestId) as { fingerprint: string; payload: string } | undefined;
      if (prior) {
        if (prior.fingerprint !== fingerprint) throw new WorkBoardError('WORK_BOARD_REQUEST_CONFLICT');
        this.db.exec('COMMIT'); return JSON.parse(prior.payload);
      }
      const old = this.all().find(row => row.id === id);
      if (!old) throw new WorkBoardError('WORK_BOARD_NOT_FOUND', 404);
      if (old.kind !== 'todo' && !old.deleted) throw new WorkBoardError('WORK_BOARD_OWNER', 403);
      if (input.expectedRevision !== undefined && old.revision !== input.expectedRevision) throw new WorkBoardError('WORK_BOARD_STALE');
      const at = this.clock().toISOString();
      const row = isShelved(old) ? this.unmark(old) : old;
      if (isShelved(old)) this.db.prepare('INSERT INTO work_board_task_log(id,task_id,action,actor,at) VALUES(?,?,?,?,?)').run(randomUUID(), id, 'restore', OWNER, at);
      this.db.prepare('INSERT INTO work_board_receipts VALUES(?,?,?)').run(input.requestId, fingerprint, JSON.stringify(row));
      this.db.exec('COMMIT'); return row;
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  /** #600: any confirmed agent may soft-delete a task row via board_delete, recording actor, time and reason. */
  deleteByActor(id: string, input: { actor: string; reason?: string | null }): BoardRequest {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const old = this.all().find(row => row.id === id);
      if (!old) throw new WorkBoardError('WORK_BOARD_NOT_FOUND', 404);
      if (old.deleted) { this.db.exec('COMMIT'); return old; }
      if (old.closed || old.obsolete) throw new WorkBoardError('WORK_BOARD_TODO_CLOSED');
      const at = this.clock().toISOString();
      const reason = input.reason?.trim() ? input.reason.trim().slice(0, 800) : null;
      const row = this.save({ ...old, deleted: { at, by: input.actor, ...(reason ? { reason } : {}) }, revision: old.revision + 1 });
      this.db.prepare('INSERT INTO work_board_task_log(id,task_id,action,actor,at,reason) VALUES(?,?,?,?,?,?)').run(randomUUID(), id, 'delete', input.actor, at, reason);
      this.db.exec('COMMIT'); return row;
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  /** #600: any confirmed agent may restore a soft-deleted task row via board_delete, recording actor, time and reason. */
  restoreByActor(id: string, input: { actor: string; reason?: string | null }): BoardRequest {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const old = this.all().find(row => row.id === id);
      if (!old) throw new WorkBoardError('WORK_BOARD_NOT_FOUND', 404);
      if (!old.deleted) { this.db.exec('COMMIT'); return old; }
      const at = this.clock().toISOString();
      const reason = input.reason?.trim() ? input.reason.trim().slice(0, 800) : null;
      const row = this.unmark(old);
      this.db.prepare('INSERT INTO work_board_task_log(id,task_id,action,actor,at,reason) VALUES(?,?,?,?,?,?)').run(randomUUID(), id, 'restore', input.actor, at, reason);
      this.db.exec('COMMIT'); return row;
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  /** Local agent requests are valid board_work targets. Personal requests remain human-owned. */
  tickets(): Ticket[] {
    return this.list().filter(row => row.kind === 'agent').map(row => ({ id: row.id, externalId: null, number: null, title: row.title,
      body: '', status: 'To do', source: 'local', url: null, repository: null, labels: [], assignees: [row.owner!.id], updatedAt: row.createdAt, threadIds: [] }));
  }
  assertAgentOwner(ticketId: string, sessionId: string | null) {
    const row = this.list().find(row => row.id === ticketId);
    if (row && row.owner?.id !== sessionId) throw new WorkBoardError('WORK_BOARD_OWNER', 403);
  }
  readNote(id: string) {
    this.db.prepare('INSERT OR IGNORE INTO work_board_read_notes VALUES(?,?)').run(id, this.clock().toISOString());
    return { id, read: true };
  }
  private ticketColours(tickets: Ticket[]): Map<string, RequestTicket> {
    const stored = this.db.prepare('SELECT ticket_id,slot,open FROM work_board_hues ORDER BY rowid').all() as { ticket_id: string; slot: number; open: number }[];
    const open: Ticket[] = [];
    const openIds = new Set<string>();
    const closedIds = new Set<string>();
    for (const ticket of tickets) {
      if (ticket.issueState === 'closed') closedIds.add(ticket.id);
      else { open.push(ticket); openIds.add(ticket.id); }
    }
    const openStored = new Set<string>();
    const occupied: number[] = [];
    const slots = new Map<string, number>();
    for (const row of stored) {
      if (!row.open) continue;
      openStored.add(row.ticket_id);
      slots.set(row.ticket_id, row.slot);
      if (!closedIds.has(row.ticket_id)) occupied.push(row.slot);
    }
    // Only write when an open hue actually transitions to closed; avoids mutating SQLite (and bumping total_changes) on every GET.
    const toClose: string[] = [];
    for (const id of closedIds) if (openStored.has(id)) toClose.push(id);
    if (toClose.length) {
      const closeStmt = this.db.prepare('UPDATE work_board_hues SET open=0 WHERE ticket_id=? AND open=1');
      for (const id of toClose) closeStmt.run(id);
    }
    const toInsert: [string, number][] = [];
    for (const ticket of open.sort((a, b) => a.id.localeCompare(b.id))) {
      if (ticket.number === null || slots.has(ticket.id)) continue;
      const slot = nextTicketSlot(ticket.number, occupied); occupied.push(slot); slots.set(ticket.id, slot);
      toInsert.push([ticket.id, slot]);
    }
    if (toInsert.length) {
      const upsertStmt = this.db.prepare('INSERT INTO work_board_hues VALUES(?,?,1) ON CONFLICT(ticket_id) DO UPDATE SET slot=excluded.slot,open=1');
      for (const [id, slot] of toInsert) upsertStmt.run(id, slot);
    }
    return new Map(tickets.map(ticket => [ticket.id, { id: ticket.id, number: ticket.number, title: ticket.title, url: ticket.url,
      slot: openIds.has(ticket.id) ? slots.get(ticket.id) ?? null : null }]));
  }
  /**
   * #337: Work › Asked: every to-do an agent recorded for him (`board_project add_task`, with `createdBy`) and every
   * ticket an agent started with `board_work`, newest first, through the same privacy gate as the Work lists. A deleted
   * to-do is gone; a closed or obsolete one shows as closed. One row per ticket: the first agent that started it.
   */
  asked(sources: WorkBoardSources): AskedRow[] {
    const colours = this.ticketColours(sources.tickets), labels = this.labels();
    const { privateTicket, privateSession, visible } = this.gate(sources);
    const todoState = (row: LocalRow): AskedState => row.state === 'done' ? 'done' : row.closed || row.obsolete ? 'closed' : row.state === 'in-progress' ? 'in-progress' : 'open';
    // #365: an agent's own task it recorded is listed too, with its owner; his row menu never acts on it (revision null).
    const todos: AskedRow[] = this.all().filter(row => (row.kind === 'todo' || isAgentTask(row)) && row.createdBy && !row.deleted && !privateTicket(row.ticketId))
      .map(({ ticketId, ...row }) => ({ ...row, ticket: ticketId ? colours.get(ticketId) ?? null : null, ticketId }))
      .filter(row => visible(row) && !privateSession(row.createdBy!.sessionId))
      .map(row => ({ id: row.id, kind: 'todo' as const, title: row.title, label: row.label ?? null, backlog: !!row.backlog, state: todoState(row),
        projectId: row.projectId ?? null, ticketId: row.ticketId, ticket: row.ticket, agent: { id: row.createdBy!.sessionId, name: row.createdBy!.name },
        askedAt: row.createdAt, due: row.due, revision: row.kind === 'todo' ? row.revision : null, owner: row.kind === 'todo' ? null : row.owner,
        why: row.why ?? null, doneWhen: row.doneWhen ?? null, startedAt: row.startedAt ?? null, doneAt: row.state === 'done' ? row.doneAt : null,
        result: row.result ?? null, proof: [...new Set([...row.proof, ...row.files ?? []])],
        ...(row.postponed?.length ? { postponed: row.postponed } : {}) }));
    const names = new Map(sources.work.sessions.map(session => [session.sessionId, session.name]));
    const tickets = new Map(sources.tickets.map(ticket => [ticket.id, ticket]));
    const byTicket = new Map<string, WorkAssignment[]>();
    for (const a of sources.assignments) {
      if (privateTicket(a.ticketId) || privateSession(a.sessionId)) continue;
      byTicket.set(a.ticketId, [...byTicket.get(a.ticketId) ?? [], a]);
    }
    const started: AskedRow[] = [...byTicket].flatMap(([ticketId, all]) => {
      // Started by an agent's own board_work call; a coordinator's delegation or his own Board move is not a start.
      const first = all.filter(a => a.source.kind === 'native-tool').sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))[0];
      if (!first) return [];
      const ticket = tickets.get(ticketId), latest = [...all].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
      const title = ticket?.title ?? first.ticket.title;
      if (isCareerText(title)) return [];
      const state: AskedState = ticket?.source === 'github' && ticket.issueState === 'closed' ? 'done'
        : all.some(a => a.lifecycle === 'active') ? 'in-progress'
        : latest.endReason === 'completed' ? 'done' : latest.endReason === 'cancelled' ? 'closed' : 'open';
      const label = ticket?.labels.map(word => word.toLowerCase()).find(word => labels.includes(word)) ?? null;
      return [{ id: ticketId, kind: 'ticket' as const, title, label, backlog: false, state, projectId: null, ticketId,
        ticket: colours.get(ticketId) ?? { id: ticketId, number: first.ticket.number, title, url: first.ticket.url, slot: null },
        agent: { id: first.sessionId, name: names.get(first.sessionId) ?? 'Agent' }, askedAt: first.createdAt, due: null, revision: null,
        // #376: the start, and the latest completed end with its summary, PRs and proof.
        startedAt: first.createdAt, doneAt: latest.lifecycle === 'ended' && latest.endReason === 'completed' ? latest.endedAt ?? latest.updatedAt : null,
        result: latest.endReason === 'completed' ? latest.result?.summary ?? null : null,
        proof: latest.endReason === 'completed' ? [...new Set([...latest.result?.prs ?? [], ...latest.result?.proof ?? []])] : [] }];
    });
    return [...todos, ...started].sort((a, b) => b.askedAt.localeCompare(a.askedAt) || a.id.localeCompare(b.id));
  }
  /** The privacy gate of the Work lists (#336 closed rows and #337 Asked go through it too). */
  private gate(sources: WorkBoardSources) {
    const privateTicket = (id: string | null) => !!id && sources.privateTickets?.has(id);
    const privateSession = (id: string) => sources.privateSessions?.has(id);
    // A card names a private page anywhere (context, text, document, links): by an /artifacts/ or /pages/ path, or by a
    // page id long enough to be unique. Any mention hides the whole card.
    const mentionsPrivatePage = (card: InputRequest) => mentionsPage(card, sources.privatePages);
    const privateThreads=new Set(sources.threads?.filter(thread=>isCareerText(thread.title)).map(thread=>thread.id));
    const ownTodo = (row: BoardRequest) => !!sources.ownerView && row.kind === 'todo' && !row.owner;
    const visible = (row: BoardRequest) => (ownTodo(row) || !isCareerText([row.title, row.domain, row.thread, row.owner?.name, row.noteLine?.text, row.ticket?.title].join(' ')))
      && !privateTicket(row.ticket?.id ?? null) && !(row.owner && privateSession(row.owner.id))
      && !(row.noteLine&&sources.privateNotes?.has(row.noteLine.noteId))
      && !(row.thread&&privateThreads.has(row.thread)) && !row.threadIds?.some(id=>privateThreads.has(id))
      && !row.proof.some(link=>{const id=/\/artifacts\/([^/#?]+)/.exec(link)?.[1];return !!id&&sources.privatePages?.has(id);});
    return { privateTicket, privateSession, mentionsPrivatePage, visible };
  }
  snapshot(sources: WorkBoardSources, filters: WorkBoardFilters = {}): WorkBoardSnapshot {
    const now = this.clock().toISOString(), colours = this.ticketColours(sources.tickets);
    const { privateTicket, privateSession, mentionsPrivatePage, visible } = this.gate(sources);
    const names = new Map(sources.work.sessions.map(session => [session.sessionId, session.name]));
    const ticketsById = new Map(sources.tickets.map(ticket=>[ticket.id,ticket]));
    const assignmentsById = new Map(sources.assignments.map(a=>[`assignment:${a.id}`,a]));
    const agentRows = sources.assignments.filter(a => !privateTicket(a.ticketId) && !privateSession(a.sessionId)).map(a => {
      const ticket = ticketsById.get(a.ticketId);
      const declaredByOwner = a.updatedBy ? a.updatedBy.kind !== 'human' : a.source.kind !== 'human';
      const proof=[...new Set([...(a.result?.prs??[]),...(a.result?.proof??[])])];
      const complete = declaredByOwner && a.lifecycle === 'ended' && a.endReason === 'completed' && proof.length>0;
      const ticketClosed = ticket?.source === 'github' && ticket.issueState === 'closed';
      return { id: `assignment:${a.id}`, kind: 'agent' as const, title: ticket?.title ?? a.ticket.title, due: null, doneAt: complete ? a.endedAt : ticketClosed ? (a.endedAt ?? ticket.updatedAt ?? a.updatedAt) : null,
        state: complete || ticketClosed ? 'done' as const : declaredByOwner && a.lifecycle === 'active' && (a.declaration?.state ?? 'working') === 'working' ? 'in-progress' as const : 'todo' as const,
        domain: ticket?.repository?.split('/').at(-1) ?? a.ticket.repository?.split('/').at(-1) ?? 'Work', thread: ticket?.threadIds[0] ?? null, threadIds:ticket?.threadIds??[],
        ticket: colours.get(a.ticketId) ?? null, owner: { id: a.sessionId, name: names.get(a.sessionId) ?? 'Agent' },
        eta: a.eta ?? null, proof: complete ? proof : [], noteLine: null, revision: a.revision, createdAt: a.createdAt };
    });
    const assignmentForRequest = new Map<string,BoardRequest>();
    for(const row of agentRows){
      const raw=assignmentsById.get(row.id)!,key=`${raw.ticketId}\0${row.owner.id}`,old=assignmentForRequest.get(key),previous=old?assignmentsById.get(old.id):null;
      if(!previous||raw.lifecycle==='active'&&previous.lifecycle!=='active'||raw.lifecycle===previous.lifecycle&&raw.updatedAt>previous.updatedAt)assignmentForRequest.set(key,row);
    }
    // The stored ticket id is checked, not the joined ticket: a private ticket the ticket source omits stays hidden.
    const local = this.list().filter(row => !privateTicket(row.ticketId)).map(({ ticketId, ...row }) => {
      const assignment = row.kind === 'agent' ? assignmentForRequest.get(`${row.id}\0${row.owner?.id}`) : null;
      return { ...row, ticket: ticketId ? colours.get(ticketId) ?? null : null,
        ...(assignment ? { state: assignment.state, doneAt: assignment.doneAt, eta: assignment.eta, proof: assignment.proof } : {}) };
    });
    const assignedLocal = new Set(local.filter(row => row.kind === 'agent').map(row => row.id));
    const cards: BoardRequest[] = sources.cards.filter(card => tabOf(card) === 'owe' && card.kind !== 'permission' && !privateSession(card.asker.sessionId)
      && !privateTicket(card.ticketId ?? null) && !mentionsPrivatePage(card)
      && !isCareerText([card.document?.title, card.document?.ask, card.context, card.text].join(' '))).map(card => ({
        id: `card:${card.id}`, kind: 'agent', title: card.document?.title ?? card.text, due: null, doneAt: null, state: 'todo', domain: 'Work', thread: null,threadIds:card.ticketId?ticketsById.get(card.ticketId)?.threadIds:[],
        ticket: card.ticketId ? colours.get(card.ticketId) ?? null : null, owner: { id: card.asker.sessionId, name: names.get(card.asker.sessionId) ?? 'Agent' },
        eta: null, proof: [], noteLine: null, revision: card.revision, createdAt: card.askedAt,
      }));
    const deadlines = new Map((this.db.prepare('SELECT id,due,revision FROM work_board_due').all() as {id:string;due:string|null;revision:number}[]).map(row=>[row.id,row]));
    const tasks: BoardRequest[] = sources.tickets.filter(t => t.source === 'local' && t.revision !== undefined && !privateTicket(t.id)).map(localTaskRequest);
    const rows = [...local, ...tasks, ...agentRows.filter(row => !assignedLocal.has(assignmentsById.get(row.id)!.ticketId)), ...cards].filter(visible).map(row=>{
      const deadline=deadlines.get(row.id);return deadline?{...row,due:deadline.due,revision:row.revision+deadline.revision}:row;
    });
    const selected = rows.filter(row => (!filters.domain || row.domain === filters.domain) && (!filters.agent || row.owner?.id === filters.agent)
      && (!filters.thread || row.thread === filters.thread || row.threadIds?.includes(filters.thread))).sort((a, b) => (a.due ?? '9999').localeCompare(b.due ?? '9999') || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
    const groupNames = filters.group === 'state' ? ['To do', 'In progress', 'Done'] : ['Today', 'This week', 'Later', 'Done'];
    const read = new Set((this.db.prepare('SELECT id FROM work_board_read_notes').all() as { id: string }[]).map(row => row.id));
    const noteCounts = new Map<string, number>();
    const notes = sources.assignments.flatMap(a => {
      if (!a.note || a.source.kind === 'human' || privateTicket(a.ticketId) || privateSession(a.sessionId) || read.has(a.note.id)
        || Date.parse(now) - Date.parse(a.note.at) >= 86400_000 || isCareerText(a.note.text)) return [];
      const count = noteCounts.get(a.sessionId) ?? 0; if (count >= 3) return []; noteCounts.set(a.sessionId, count + 1);
      const row = rows.find(row => row.id === `assignment:${a.id}` || row.id === a.ticketId);
      if (!row || filters.domain && row.domain !== filters.domain || filters.agent && a.sessionId !== filters.agent || filters.thread && row.thread !== filters.thread && !row.threadIds?.includes(filters.thread)) return [];
      return [{ id: a.note.id, owner: names.get(a.sessionId) ?? 'Agent', text: a.note.text, at: a.note.at, ticket: colours.get(a.ticketId) ?? null }];
    });
    // #336: his closed to-dos, through the same privacy gate as his open ones.
    // #365: an agent's dropped task is not one of his closed to-dos.
    const closed = this.closedRows().filter(row => row.kind === 'todo' && !privateTicket(row.ticketId)).map(({ ticketId, ...row }) => ({ ...row, ticket: ticketId ? colours.get(ticketId) ?? null : null }))
      .filter(visible).filter(row => (!filters.domain || row.domain === filters.domain) && !filters.agent && (!filters.thread || row.thread === filters.thread));
    return { rows: selected, closed, notes, generatedAt: now, groups: groupNames.map(name => ({ name, ids: selected.filter(row =>
      (filters.group === 'state' ? ({ todo: 'To do', 'in-progress': 'In progress', done: 'Done' }[row.state]) : requestGroup(row, now)) === name).map(row => row.id) })),
      counts: { todo: selected.filter(row => row.state === 'todo').length, inProgress: selected.filter(row => row.state === 'in-progress').length,
        doneToday: selected.filter(row => row.doneAt && parisDayOf(row.doneAt) === parisDayOf(now)).length,
        // #365: his late count: an agent's task is never late for him.
        late: selected.filter(row => !isAgentTask(row) && row.state !== 'done' && !inBacklog(row) && isLate(row.due, now)).length,
        yoursToday: selected.filter(row => row.kind === 'todo' && row.state !== 'done' && !inBacklog(row) && row.due && parisDayOf(row.due) === parisDayOf(now)).length },
      filters: { domains: [...new Set(rows.map(row => row.domain))].sort(), agents: [...new Map(rows.flatMap(row => row.owner ? [[row.owner.id, row.owner] as const] : [])).values()],
        threads: [...new Set(rows.flatMap(row => [...row.thread?[row.thread]:[],...row.threadIds??[]]))].sort().map(id=>({id,name:sources.threads?.find(thread=>thread.id===id)?.title??id})) } };
  }
}
