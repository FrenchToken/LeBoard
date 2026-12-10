import { DatabaseSync } from 'node:sqlite';
import { randomUUID, createHash } from 'node:crypto';
import type { Ticket, WorkThread, ThreadEvent, ThreadDetail, ActionResult } from '../shared/contracts';
import { WorkProjectsStore } from './work-projects';
import { ProjectPlansStore } from './project-plans';
import type { LocalTaskOptions } from '../shared/work-projects';
import { localTaskRequest, workColumn } from '../shared/work-projects';
import type { TodoWrite, BoardRequest } from '../shared/work-board';

const ignoredChangesByDb = new WeakMap<DatabaseSync, number>();
const ignoredDepthByDb = new WeakMap<DatabaseSync, number>();

/** Runs non-domain SQLite writes (telemetry, usage, presence, map positions, background caches) without busting viewVersion(). Reentrant. */
export function withoutDomainBump<T>(db: DatabaseSync, fn: () => T): T {
  const depth = ignoredDepthByDb.get(db) ?? 0;
  if (depth > 0) {
    ignoredDepthByDb.set(db, depth + 1);
    try { return fn(); } finally { ignoredDepthByDb.set(db, depth); }
  }
  const before = Number((db.prepare('SELECT total_changes() AS n').get() as { n: number | bigint }).n);
  ignoredDepthByDb.set(db, 1);
  try { return fn(); }
  finally {
    ignoredDepthByDb.set(db, 0);
    const after = Number((db.prepare('SELECT total_changes() AS n').get() as { n: number | bigint }).n);
    const delta = after - before;
    if (delta > 0) ignoredChangesByDb.set(db, (ignoredChangesByDb.get(db) ?? 0) + delta);
  }
}

/** In-process SQLite row changes excluding telemetry/background cache writes tracked via withoutDomainBump(). */
export function domainChanges(db: DatabaseSync): number {
  const total = Number((db.prepare('SELECT total_changes() AS n').get() as { n: number | bigint }).n);
  return total - (ignoredChangesByDb.get(db) ?? 0);
}

const threadFingerprint = (title: string, ticketIds: string[], sessionIds: string[]) =>
  createHash('sha256').update(JSON.stringify([title, [...new Set(ticketIds)].sort(), [...new Set(sessionIds)].sort()])).digest('hex');

export class BoardStore {
  readonly db: DatabaseSync;
  readonly workProjects: WorkProjectsStore;
  /** #275: goal of the week, NOW, plan and resources of each project page and of Learning. */
  readonly plans: ProjectPlansStore;
  constructor(path: string, private clock = () => new Date()) {
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA journal_mode=WAL;
      PRAGMA synchronous=NORMAL;
      PRAGMA cache_size=-65536;
      PRAGMA mmap_size=268435456;
      PRAGMA temp_store=MEMORY;
      PRAGMA foreign_keys=ON;
      PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS local_tasks(id TEXT PRIMARY KEY,title TEXT NOT NULL,body TEXT NOT NULL,status TEXT NOT NULL,created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS local_task_deletions(task_id TEXT PRIMARY KEY REFERENCES local_tasks(id),deleted_at TEXT NOT NULL,previous_status TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS local_task_log(id TEXT PRIMARY KEY,task_id TEXT NOT NULL REFERENCES local_tasks(id),action TEXT NOT NULL,from_status TEXT NOT NULL,to_status TEXT NOT NULL,actor TEXT NOT NULL,at TEXT NOT NULL,reason TEXT);
      CREATE TABLE IF NOT EXISTS deletion_log(id TEXT PRIMARY KEY,kind TEXT NOT NULL,object_id TEXT NOT NULL,action TEXT NOT NULL,actor TEXT NOT NULL,at TEXT NOT NULL,reason TEXT);
      CREATE TABLE IF NOT EXISTS threads(id TEXT PRIMARY KEY,title TEXT NOT NULL,created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS thread_tickets(thread_id TEXT REFERENCES threads(id),ticket_id TEXT,PRIMARY KEY(thread_id,ticket_id));
      CREATE TABLE IF NOT EXISTS thread_sessions(thread_id TEXT REFERENCES threads(id),session_id TEXT,PRIMARY KEY(thread_id,session_id));
      CREATE TABLE IF NOT EXISTS events(id TEXT PRIMARY KEY,thread_id TEXT REFERENCES threads(id),type TEXT NOT NULL,text TEXT NOT NULL,session_id TEXT,created_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS receipts(id TEXT PRIMARY KEY,session_id TEXT NOT NULL,payload_hash TEXT NOT NULL,result TEXT,created_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS moves(id TEXT PRIMARY KEY,payload_hash TEXT NOT NULL,result TEXT,created_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS demo_status(id TEXT PRIMARY KEY,status TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS thread_receipts(id TEXT PRIMARY KEY,fingerprint TEXT NOT NULL,thread_id TEXT NOT NULL REFERENCES threads(id),created_at TEXT NOT NULL);
    `);
    const localLogCols = (this.db.prepare('PRAGMA table_info(local_task_log)').all() as { name: string }[]).map(c => c.name);
    if (!localLogCols.includes('reason')) this.db.exec('ALTER TABLE local_task_log ADD COLUMN reason TEXT');
    this.workProjects = new WorkProjectsStore(this.db);
    const detailCols = (this.db.prepare('PRAGMA table_info(local_task_details)').all() as { name: string }[]).map(c => c.name);
    if (!detailCols.includes('private')) this.db.exec('ALTER TABLE local_task_details ADD COLUMN private INTEGER NOT NULL DEFAULT 0');
    this.plans = new ProjectPlansStore(this.db, clock);
  }
  close() { this.db.close(); }
  private txDepth = 0;
  /** Runs `fn` inside a single `BEGIN IMMEDIATE` transaction, nesting via `SAVEPOINT` if already active. */
  withTransaction<T>(fn: () => T): T {
    return this.transaction(fn);
  }
  private transaction<T>(fn: () => T): T {
    if (this.txDepth > 0) {
      const sp = `mb_sp_${this.txDepth}`;
      this.txDepth += 1;
      this.db.exec(`SAVEPOINT ${sp}`);
      try {
        const value = fn();
        this.db.exec(`RELEASE SAVEPOINT ${sp}`);
        return value;
      } catch (error) {
        try { this.db.exec(`ROLLBACK TO SAVEPOINT ${sp}`); this.db.exec(`RELEASE SAVEPOINT ${sp}`); } catch { /* noop */ }
        throw error;
      } finally {
        this.txDepth -= 1;
      }
    }
    this.txDepth = 1;
    this.db.exec('BEGIN IMMEDIATE');
    try { const value = fn(); this.db.exec('COMMIT'); return value; }
    catch (error) { try { this.db.exec('ROLLBACK'); } catch { /* noop */ } throw error; }
    finally { this.txDepth = 0; }
  }
  tasks(): Ticket[] {
    return (this.db.prepare('SELECT t.*,d.project_id,d.due,d.revision,d.done_at,d.private AS private_flag FROM local_tasks t LEFT JOIN local_task_details d ON d.task_id=t.id LEFT JOIN local_task_deletions del ON del.task_id=t.id WHERE del.task_id IS NULL ORDER BY t.created_at DESC').all() as any[]).map(row => ({
      id: row.id, externalId: null, number: null, title: row.title, body: row.body, status: row.status, source: 'local', url: null, repository: null, labels: [], assignees: [], updatedAt: row.updated_at, threadIds: [], movable: true, moveReason: null,
      ...(row.revision == null ? {} : { localProjectId: row.project_id, due: row.due, revision: row.revision, createdAt: row.created_at, doneAt: row.done_at }),
      ...(row.private_flag ? { private: true } : {}),
    }));
  }
  /** #598/#600: soft-delete a local task (state deleted, hidden from lists, kept on disk and in the log). */
  deleteTask(id: string, input: { requestId?: string; expectedRevision?: number; actor?: string; reason?: string | null; idempotent?: boolean } = {}): { task: { id: string; title: string; status: 'deleted'; deletedAt: string; revision?: number } } | { error: 'NOT_FOUND' | 'WORK_BOARD_STALE' | 'WORK_BOARD_REQUEST_CONFLICT' } {
    return this.transaction(() => {
      const fingerprint = input.requestId ? createHash('sha256').update(JSON.stringify({ action: 'delete', id, expectedRevision: input.expectedRevision })).digest('hex') : null;
      if (input.requestId) {
        const prior = this.db.prepare('SELECT fingerprint,payload FROM local_task_receipts WHERE id=?').get(input.requestId) as { fingerprint: string; payload: string } | undefined;
        if (prior) return prior.fingerprint === fingerprint ? { task: JSON.parse(prior.payload) } : { error: 'WORK_BOARD_REQUEST_CONFLICT' };
      }
      const row = this.db.prepare('SELECT t.*,d.revision,del.deleted_at FROM local_tasks t LEFT JOIN local_task_details d ON d.task_id=t.id LEFT JOIN local_task_deletions del ON del.task_id=t.id WHERE t.id=?').get(id) as any;
      if (!row) return { error: 'NOT_FOUND' };
      if (row.deleted_at) {
        if (input.idempotent) return { task: { id, title: row.title, status: 'deleted' as const, deletedAt: row.deleted_at, ...(row.revision != null ? { revision: Number(row.revision) } : {}) } };
        return { error: 'NOT_FOUND' };
      }
      if (input.expectedRevision !== undefined && row.revision != null && row.revision !== input.expectedRevision) return { error: 'WORK_BOARD_STALE' };
      const now = this.clock().toISOString();
      const actor = input.actor ?? 'owner';
      const reason = input.reason?.trim() ? input.reason.trim().slice(0, 800) : null;
      this.db.prepare('UPDATE local_tasks SET status=?,updated_at=? WHERE id=?').run('deleted', now, id);
      this.db.prepare('INSERT OR REPLACE INTO local_task_deletions(task_id,deleted_at,previous_status) VALUES(?,?,?)').run(id, now, row.status);
      this.db.prepare('INSERT INTO local_task_log(id,task_id,action,from_status,to_status,actor,at,reason) VALUES(?,?,?,?,?,?,?,?)').run(randomUUID(), id, 'delete', row.status, 'deleted', actor, now, reason);
      let revision: number | undefined = row.revision ?? undefined;
      if (row.revision != null) {
        const nextRevision = Number(row.revision) + 1;
        revision = nextRevision;
        this.db.prepare('UPDATE local_task_details SET revision=? WHERE task_id=?').run(nextRevision, id);
      }
      const task = { id, title: row.title, status: 'deleted' as const, deletedAt: now, ...(revision !== undefined ? { revision } : {}) };
      if (input.requestId && fingerprint) this.db.prepare('INSERT INTO local_task_receipts VALUES(?,?,?)').run(input.requestId, fingerprint, JSON.stringify(task));
      return { task };
    });
  }
  /** #598/#600: undo a soft-deleted local task, restoring its previous status and logging the restore. */
  restoreTask(id: string, input: { requestId?: string; expectedRevision?: number; actor?: string; reason?: string | null; idempotent?: boolean } = {}): { task: Ticket } | { error: 'NOT_FOUND' | 'WORK_BOARD_STALE' | 'WORK_BOARD_REQUEST_CONFLICT' } {
    return this.transaction(() => {
      const fingerprint = input.requestId ? createHash('sha256').update(JSON.stringify({ action: 'restore', id, expectedRevision: input.expectedRevision })).digest('hex') : null;
      if (input.requestId) {
        const prior = this.db.prepare('SELECT fingerprint,payload FROM local_task_receipts WHERE id=?').get(input.requestId) as { fingerprint: string; payload: string } | undefined;
        if (prior) return prior.fingerprint === fingerprint ? { task: JSON.parse(prior.payload) } : { error: 'WORK_BOARD_REQUEST_CONFLICT' };
      }
      const row = this.db.prepare('SELECT t.*,d.revision,del.deleted_at,del.previous_status FROM local_tasks t LEFT JOIN local_task_details d ON d.task_id=t.id LEFT JOIN local_task_deletions del ON del.task_id=t.id WHERE t.id=?').get(id) as any;
      if (!row) return { error: 'NOT_FOUND' };
      if (!row.deleted_at) {
        if (input.idempotent) {
          const existing = this.tasks().find(t => t.id === id);
          if (existing) return { task: existing };
        }
        return { error: 'NOT_FOUND' };
      }
      if (input.expectedRevision !== undefined && row.revision != null && row.revision !== input.expectedRevision) return { error: 'WORK_BOARD_STALE' };
      const now = this.clock().toISOString();
      const actor = input.actor ?? 'owner';
      const reason = input.reason?.trim() ? input.reason.trim().slice(0, 800) : null;
      const restoredStatus = row.previous_status || 'To do';
      this.db.prepare('UPDATE local_tasks SET status=?,updated_at=? WHERE id=?').run(restoredStatus, now, id);
      this.db.prepare('DELETE FROM local_task_deletions WHERE task_id=?').run(id);
      this.db.prepare('INSERT INTO local_task_log(id,task_id,action,from_status,to_status,actor,at,reason) VALUES(?,?,?,?,?,?,?,?)').run(randomUUID(), id, 'restore', 'deleted', restoredStatus, actor, now, reason);
      if (row.revision != null) this.db.prepare('UPDATE local_task_details SET revision=revision+1 WHERE task_id=?').run(id);
      const task = this.tasks().find(t => t.id === id)!;
      if (input.requestId && fingerprint) this.db.prepare('INSERT INTO local_task_receipts VALUES(?,?,?)').run(input.requestId, fingerprint, JSON.stringify(task));
      return { task };
    });
  }
  taskLog(taskId?: string): { id: string; taskId: string; action: string; fromStatus: string; toStatus: string; actor: string; at: string; reason: string | null }[] {
    const sql = taskId ? 'SELECT * FROM local_task_log WHERE task_id=? ORDER BY rowid' : 'SELECT * FROM local_task_log ORDER BY rowid';
    const rows = (taskId ? this.db.prepare(sql).all(taskId) : this.db.prepare(sql).all()) as any[];
    return rows.map(r => ({ id: r.id, taskId: r.task_id, action: r.action, fromStatus: r.from_status, toStatus: r.to_status, actor: r.actor, at: r.at, reason: r.reason ?? null }));
  }
  /** #600: unified deletion audit log across pages, documents, cards and tasks (who, when, why). */
  recordDeletion(entry: { kind: 'page' | 'document' | 'card' | 'task'; objectId: string; action: 'delete' | 'restore'; actor: string; at?: string; reason?: string | null }) {
    const at = entry.at ?? this.clock().toISOString();
    const reason = entry.reason?.trim() ? entry.reason.trim().slice(0, 800) : null;
    this.db.prepare('INSERT INTO deletion_log(id,kind,object_id,action,actor,at,reason) VALUES(?,?,?,?,?,?,?)')
      .run(randomUUID(), entry.kind, entry.objectId, entry.action, entry.actor, at, reason);
  }
  deletionLog(filter?: { kind?: 'page' | 'document' | 'card' | 'task'; objectId?: string }): { id: string; kind: string; objectId: string; action: string; actor: string; at: string; reason: string | null }[] {
    const clauses: string[] = [], params: string[] = [];
    if (filter?.kind) { clauses.push('kind=?'); params.push(filter.kind); }
    if (filter?.objectId) { clauses.push('object_id=?'); params.push(filter.objectId); }
    const where = clauses.length ? ` WHERE ${clauses.join(' AND ')}` : '';
    const rows = this.db.prepare(`SELECT * FROM deletion_log${where} ORDER BY rowid`).all(...params) as any[];
    return rows.map(r => ({ id: r.id, kind: r.kind, objectId: r.object_id, action: r.action, actor: r.actor, at: r.at, reason: r.reason ?? null }));
  }
  createTask(title: string, body = '', options?: LocalTaskOptions): Ticket {
    if (options?.localProjectId && !this.workProjects.snapshot().projects.some(p => p.id === options.localProjectId)) throw new Error('LOCAL_PROJECT_NOT_FOUND');
    const id = `local:${randomUUID()}`, now = this.clock().toISOString();
    this.transaction(() => {
      this.db.prepare('INSERT INTO local_tasks VALUES(?,?,?,?,?,?)').run(id, title, body, options ? 'To do' : 'Backlog', now, now);
      if (options) this.db.prepare('INSERT INTO local_task_details(task_id,project_id,due,revision,done_at,private) VALUES(?,?,?,1,NULL,?)').run(id, options.localProjectId ?? null, options.due ?? null, options.private ? 1 : 0);
    });
    return this.tasks().find(t => t.id === id)!;
  }
  updateTask(id: string, changes: { title?: string; body?: string; status?: string; due?: string | null }): Ticket | null {
    const row = this.tasks().find(t => t.id === id);
    if (!row) return null;
    const status = changes.status ?? row.status, now = this.clock().toISOString();
    this.db.prepare('UPDATE local_tasks SET title=?,body=?,status=?,updated_at=? WHERE id=?').run(changes.title ?? row.title, changes.body ?? row.body, status, now, id);
    this.db.prepare('UPDATE local_task_details SET due=?,revision=revision+1,done_at=? WHERE task_id=?').run(changes.due === undefined ? row.due ?? null : changes.due, this.completionTime(row, status, now), id);
    return this.tasks().find(t => t.id === id)!;
  }
  /**
   * A title or body edit from the item page (15/11), compare and set: it applies only while each changed field still
   * holds the text the editor started from. Null when one changed. The status, due date and revision rules stay.
   */
  writeTask(id: string, change: { title?: string; body?: string }, expected: { title?: string; body?: string }): Ticket | null {
    return this.transaction(() => {
      const row = this.tasks().find(task => task.id === id);
      if (!row || (expected.title !== undefined && row.title !== expected.title) || (expected.body !== undefined && row.body !== expected.body)) return null;
      return this.updateTask(id, { title: change.title, body: change.body });
    });
  }
  compareStatus(id: string, from: string, to: string): boolean {
    return this.transaction(() => {
      const row = this.tasks().find(task => task.id === id);
      if (!row || row.status !== from) return false;
      const now = this.clock().toISOString();
      const changed = this.db.prepare('UPDATE local_tasks SET status=?,updated_at=? WHERE id=? AND status=?').run(to, now, id, from).changes > 0;
      if (changed) this.db.prepare('UPDATE local_task_details SET revision=revision+1,done_at=? WHERE task_id=?').run(this.completionTime(row, to, now), id);
      return changed;
    });
  }
  private completionTime(task: Ticket, status: string, now: string): string | null {
    if (workColumn(status) !== 'done') return null;
    return workColumn(task.status) === 'done' ? task.doneAt ?? null : now;
  }
  /** Same receipt and revision rules as the request board, with one atomic local write. */
  writeTaskRequest(input: Extract<TodoWrite, { action: 'update' }>): { row: BoardRequest } | { error: 'NOT_FOUND' | 'WORK_BOARD_STALE' | 'WORK_BOARD_REQUEST_CONFLICT' } {
    return this.transaction(() => {
      const fingerprint = createHash('sha256').update(JSON.stringify(input)).digest('hex');
      const prior = this.db.prepare('SELECT fingerprint,payload FROM local_task_receipts WHERE id=?').get(input.requestId) as { fingerprint: string; payload: string } | undefined;
      if (prior) return prior.fingerprint === fingerprint ? { row: JSON.parse(prior.payload) } : { error: 'WORK_BOARD_REQUEST_CONFLICT' };
      const task = this.tasks().find(task => task.id === input.id);
      if (!task || task.revision === undefined) return { error: 'NOT_FOUND' };
      if (task.revision !== input.expectedRevision) return { error: 'WORK_BOARD_STALE' };
      if (input.taskStatus !== undefined && (input.state === undefined || localTaskRequest({ ...task, status: input.taskStatus }).state !== input.state)) return { error: 'WORK_BOARD_REQUEST_CONFLICT' };
      const updated = this.updateTask(task.id, { title: input.title, due: input.due,
        ...(input.state ? { status: input.taskStatus ?? { todo: 'To do', 'in-progress': 'In progress', done: 'Done' }[input.state] } : {}) })!;
      const row = localTaskRequest(updated);
      this.db.prepare('INSERT INTO local_task_receipts VALUES(?,?,?)').run(input.requestId, fingerprint, JSON.stringify(row));
      return { row };
    });
  }
  threads(): WorkThread[] {
    const tickets = this.db.prepare('SELECT * FROM thread_tickets').all() as any[];
    const sessions = this.db.prepare('SELECT * FROM thread_sessions').all() as any[];
    return (this.db.prepare('SELECT * FROM threads ORDER BY updated_at DESC').all() as any[]).map(row => ({ id: row.id, title: row.title, ticketIds: tickets.filter(r => r.thread_id === row.id).map(r => r.ticket_id), sessionIds: sessions.filter(r => r.thread_id === row.id).map(r => r.session_id), createdAt: row.created_at, updatedAt: row.updated_at }));
  }
  detail(id: string): ThreadDetail | null {
    const thread = this.threads().find(t => t.id === id);
    if (!thread) return null;
    const events = (this.db.prepare('SELECT * FROM events WHERE thread_id=? ORDER BY rowid').all(id) as any[]).map(row => ({ id: row.id, threadId: row.thread_id, type: row.type, text: row.text, sessionId: row.session_id, createdAt: row.created_at } satisfies ThreadEvent));
    return { thread, events };
  }
  /**
   * #425: with a `requestId`, a repeated request (a retry, or the form sent again after Escape and a reopen) returns the
   * thread it already created. The same id with other content is a conflict, never a second thread.
   */
  createThread(title: string, ticketIds: string[], sessionIds: string[], requestId?: string): ThreadDetail {
    return this.transaction(() => {
      const fingerprint = requestId ? threadFingerprint(title, ticketIds, sessionIds) : '';
      if (requestId) {
        const existing = this.threadForRequest(requestId, title, ticketIds, sessionIds);
        if (existing) return existing;
      }
      const id = randomUUID(), now = new Date().toISOString();
      this.db.prepare('INSERT INTO threads VALUES(?,?,?,?)').run(id, title, now, now);
      for (const ticket of new Set(ticketIds)) this.db.prepare('INSERT INTO thread_tickets VALUES(?,?)').run(id, ticket);
      for (const session of new Set(sessionIds)) this.db.prepare('INSERT INTO thread_sessions VALUES(?,?)').run(id, session);
      this.addEvent(id, 'created', 'Fil de travail créé.');
      if (requestId) this.db.prepare('INSERT OR REPLACE INTO thread_receipts VALUES(?,?,?,?)').run(requestId, fingerprint, id, now);
      return this.detail(id)!;
    });
  }
  /**
   * The thread a `requestId` already created, read before anything else: a resend after a lost answer gets it back even
   * when one of its tickets or sessions has left the sources since. Other content under the same id is a conflict.
   */
  threadForRequest(requestId: string, title: string, ticketIds: string[], sessionIds: string[]): ThreadDetail | null {
    const prior = this.db.prepare('SELECT fingerprint,thread_id FROM thread_receipts WHERE id=?').get(requestId) as { fingerprint: string; thread_id: string } | undefined;
    if (!prior) return null;
    if (prior.fingerprint !== threadFingerprint(title, ticketIds, sessionIds)) throw new Error('THREAD_REQUEST_CONFLICT');
    return this.detail(prior.thread_id);
  }
  addEvent(threadId: string, type: ThreadEvent['type'], text: string, sessionId: string | null = null): ThreadEvent {
    const event = { id: randomUUID(), threadId, type, text, sessionId, createdAt: new Date().toISOString() };
    this.db.prepare('INSERT INTO events VALUES(?,?,?,?,?,?)').run(event.id, threadId, type, text, sessionId, event.createdAt);
    this.db.prepare('UPDATE threads SET updated_at=? WHERE id=?').run(event.createdAt, threadId);
    return event;
  }
  linkSession(threadId: string, sessionId: string): ThreadDetail {
    return this.transaction(() => {
      const result = this.db.prepare('INSERT OR IGNORE INTO thread_sessions VALUES(?,?)').run(threadId, sessionId);
      if (result.changes) this.addEvent(threadId, 'session-linked', 'Session liée à ce fil.', sessionId);
      return this.detail(threadId)!;
    });
  }
  claimSend(id: string, sessionId: string, text: string, threadId?: string): { claimed: boolean; result?: ActionResult; conflict?: boolean } {
    const hash = createHash('sha256').update(JSON.stringify([sessionId, text, threadId ?? null])).digest('hex');
    return this.transaction(() => {
      const prior = this.db.prepare('SELECT * FROM receipts WHERE id=?').get(id) as any;
      if (prior) {
        if (prior.session_id !== sessionId || prior.payload_hash !== hash) return { claimed: false, conflict: true };
        return { claimed: false, ...(prior.result ? { result: JSON.parse(prior.result) } : {}) };
      }
      this.db.prepare('INSERT INTO receipts VALUES(?,?,?,?,?)').run(id, sessionId, hash, null, new Date().toISOString());
      return { claimed: true };
    });
  }
  /** What a bridge send under this request left, or null when no bridge ever took it. */
  sendClaim(id: string): { result?: ActionResult } | null {
    const prior = this.db.prepare('SELECT result FROM receipts WHERE id=?').get(id) as { result: string | null } | undefined;
    return prior ? (prior.result ? { result: JSON.parse(prior.result) } : {}) : null;
  }
  finishSend(id: string, result: ActionResult) { this.db.prepare('UPDATE receipts SET result=? WHERE id=?').run(JSON.stringify(result), id); }
  claimMove(id: string, payload: unknown): { claimed: boolean; conflict?: boolean; result?: any } {
    const hash = createHash('sha256').update(JSON.stringify(payload)).digest('hex');
    const prior = this.db.prepare('SELECT * FROM moves WHERE id=?').get(id) as any;
    if (prior) return { claimed: false, conflict: prior.payload_hash !== hash, result: prior.result ? JSON.parse(prior.result) : undefined };
    this.db.prepare('INSERT INTO moves VALUES(?,?,NULL,?)').run(id, hash, new Date().toISOString());
    return { claimed: true };
  }
  finishMove(id: string, result: unknown) { this.db.prepare('UPDATE moves SET result=? WHERE id=?').run(JSON.stringify(result), id); }
}
