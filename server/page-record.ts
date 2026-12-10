import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import {
  END_COMMENT_MAX, LINE_MAX, RATING_VALUES, RECORD_EVIDENCE, RECORD_KEY, WHERE_TEXT_MAX,
  type EndComment, type EndCommentDelivery, type PageRating, type PageRecord, type RatingSummary, type RecordEvent, type RecordEventKind,
} from '../shared/page-record';

/*
 * How Owner uses each page and document (shared/page-record.ts): every opening, "Read", each rating and each last
 * comment, per page and version. One log of acts, plus the current rating of each version. Nothing is deleted: a new
 * rating replaces the value shown, and the log keeps the earlier one. An observer never writes here: the /api guard
 * refuses its POST.
 */

export class PageRecordError extends Error {
  constructor(readonly code: string, readonly status: 400 | 404 | 409 = 400) { super(code); }
}

const Key = z.string().regex(RECORD_KEY, 'A key is page:<id> or artifact:<id>.');
const Version = z.string().trim().min(1).max(100);
const clip = (max: number) => z.string().max(max * 2).transform(text => text.trim().slice(0, max));
const Selector = z.object({
  exact: clip(WHERE_TEXT_MAX).pipe(z.string().min(1)), prefix: clip(64).optional(), suffix: clip(64).optional(),
  start: z.number().int().nonnegative().optional(), end: z.number().int().nonnegative().optional(),
}).strict();
export const RatingInputSchema = z.object({
  key: Key, version: Version, value: z.enum(RATING_VALUES),
  // Absent: unchanged. Null or empty: cleared.
  line: clip(LINE_MAX).nullable().optional(),
  where: z.object({ selector: Selector.nullable().optional(), block: z.string().trim().max(200).nullable().optional(), text: clip(WHERE_TEXT_MAX).nullable().optional() }).strict().nullable().optional(),
}).strict();
export const OpenedInputSchema = z.object({ key: Key, version: Version }).strict();
export const ReadInputSchema = z.object({ key: Key, version: Version, read: z.boolean() }).strict();
export const CommentInputSchema = z.object({ key: Key, version: Version, requestId: z.string().uuid(), text: z.string().max(END_COMMENT_MAX), send: z.boolean() }).strict();

type RatingRow = { key: string; version: string; value: string; opened_at: string | null; rated_at: string; updated_at: string; line: string | null; where_json: string | null };
type CommentRow = { id: string; key: string; version: string; text: string; created_at: string; send: number; delivery: string | null; input_hash: string };
type EventRow = { key: string; version: string; kind: string; at: string; payload: string };

export class PageRecords {
  constructor(private db: DatabaseSync, private now: () => string = () => new Date().toISOString()) {
    db.exec(`CREATE TABLE IF NOT EXISTS page_record_events(id INTEGER PRIMARY KEY AUTOINCREMENT,key TEXT NOT NULL,version TEXT NOT NULL,kind TEXT NOT NULL,at TEXT NOT NULL,payload TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS page_record_events_key ON page_record_events(key,id);
      CREATE TABLE IF NOT EXISTS page_ratings(key TEXT NOT NULL,version TEXT NOT NULL,value TEXT NOT NULL,opened_at TEXT,rated_at TEXT NOT NULL,updated_at TEXT NOT NULL,line TEXT,where_json TEXT,PRIMARY KEY(key,version));
      CREATE TABLE IF NOT EXISTS page_end_comments(id TEXT PRIMARY KEY,key TEXT NOT NULL,version TEXT NOT NULL,text TEXT NOT NULL,created_at TEXT NOT NULL,send INTEGER NOT NULL,delivery TEXT,input_hash TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS page_end_comments_key ON page_end_comments(key,created_at);`);
  }

  private log(key: string, version: string, kind: RecordEventKind, at: string, payload: Record<string, unknown> = {}) {
    this.db.prepare('INSERT INTO page_record_events(key,version,kind,at,payload) VALUES (?,?,?,?,?)').run(key, version, kind, at, JSON.stringify(payload));
  }

  private transaction<T>(write: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try { const result = write(); this.db.exec('COMMIT'); return result; }
    catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }

  /** He opened this version: one more opening. */
  opened(raw: unknown): { key: string; version: string; at: string } {
    const { key, version } = OpenedInputSchema.parse(raw), at = this.now();
    this.log(key, version, 'open', at);
    return { key, version, at };
  }

  /** #409 D: his openings and Read marks under this key, with the version each one was on (old records; read only). */
  marks(key: string): { version: string; at: string }[] {
    return this.db.prepare(`SELECT version,at FROM page_record_events WHERE key=? AND kind IN ('open','read') ORDER BY id`).all(key) as { version: string; at: string }[];
  }

  /** "Read" at the end of the page, or its undo. */
  read(raw: unknown): PageRecord['read'] {
    const { key, version, read } = ReadInputSchema.parse(raw), at = this.now();
    this.log(key, version, read ? 'read' : 'unread', at);
    return read ? { version, at } : null;
  }

  private lastOpen(key: string, version: string): string | null {
    const row = this.db.prepare(`SELECT at FROM page_record_events WHERE key=? AND version=? AND kind='open' ORDER BY id DESC LIMIT 1`).get(key, version) as { at: string } | undefined;
    return row?.at ?? null;
  }

  private rating(row: RatingRow): PageRating {
    return { key: row.key, version: row.version, value: row.value as PageRating['value'], openedAt: row.opened_at, ratedAt: row.rated_at, updatedAt: row.updated_at,
      line: row.line, where: row.where_json ? JSON.parse(row.where_json) : null, evidence: RECORD_EVIDENCE };
  }

  /**
   * His rating of this version. A new value is a new rating: its time and the opening before it are kept. The same
   * value with a sentence or a passage adds them and keeps the time he rated.
   */
  rate(raw: unknown): PageRating {
    const input = RatingInputSchema.parse(raw), at = this.now();
    return this.transaction(() => {
      const old = this.db.prepare('SELECT * FROM page_ratings WHERE key=? AND version=?').get(input.key, input.version) as RatingRow | undefined;
      const sameValue = old?.value === input.value;
      const line = input.line === undefined ? (sameValue ? old?.line ?? null : null) : input.line || null;
      const where = input.where === undefined ? (sameValue && old?.where_json ? JSON.parse(old.where_json) : null)
        : input.where && (input.where.selector || input.where.block || input.where.text) ? input.where : null;
      const ratedAt = sameValue ? old!.rated_at : at, openedAt = sameValue ? old!.opened_at : this.lastOpen(input.key, input.version);
      this.db.prepare(`INSERT INTO page_ratings VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(key,version) DO UPDATE SET value=excluded.value,opened_at=excluded.opened_at,
        rated_at=excluded.rated_at,updated_at=excluded.updated_at,line=excluded.line,where_json=excluded.where_json`)
        .run(input.key, input.version, input.value, openedAt, ratedAt, at, line, where ? JSON.stringify(where) : null);
      this.log(input.key, input.version, sameValue ? 'rating-detail' : 'rating', at, { value: input.value });
      return this.rating(this.db.prepare('SELECT * FROM page_ratings WHERE key=? AND version=?').get(input.key, input.version) as RatingRow);
    });
  }

  private comment(row: CommentRow): EndComment {
    return { id: row.id, key: row.key, version: row.version, text: row.text, createdAt: row.created_at, send: row.send === 1, delivery: row.delivery ? JSON.parse(row.delivery) : null };
  }

  /** A document's last comment. Idempotent by requestId: the same request returns the same comment; another under that id is refused. */
  addComment(raw: unknown): EndComment {
    const input = CommentInputSchema.parse(raw), text = input.text.trim();
    if (!input.key.startsWith('artifact:')) throw new PageRecordError('END_COMMENT_DOCUMENT_ONLY');
    if (!text) throw new PageRecordError('END_COMMENT_TEXT_REQUIRED');
    const hash = createHash('sha256').update(JSON.stringify([input.key, input.version, text, input.send])).digest('hex');
    return this.transaction(() => {
      const existing = this.db.prepare('SELECT * FROM page_end_comments WHERE id=?').get(input.requestId) as CommentRow | undefined;
      if (existing) { if (existing.input_hash !== hash) throw new PageRecordError('END_COMMENT_REQUEST_CONFLICT', 409); return this.comment(existing); }
      const at = this.now();
      this.db.prepare('INSERT INTO page_end_comments VALUES (?,?,?,?,?,?,?,?)').run(input.requestId, input.key, input.version, text, at, input.send ? 1 : 0, null, hash);
      this.log(input.key, input.version, 'comment', at, { send: input.send });
      return this.getComment(input.requestId);
    });
  }

  getComment(id: string): EndComment {
    const row = this.db.prepare('SELECT * FROM page_end_comments WHERE id=?').get(id) as CommentRow | undefined;
    if (!row) throw new PageRecordError('END_COMMENT_NOT_FOUND', 404);
    return this.comment(row);
  }

  /** A comment he kept here goes to the agent now. */
  sendLater(id: string): EndComment {
    return this.transaction(() => {
      const comment = this.getComment(id);
      if (comment.send) return comment;
      this.db.prepare('UPDATE page_end_comments SET send=1 WHERE id=?').run(id);
      this.log(comment.key, comment.version, 'comment-sent', this.now());
      return this.getComment(id);
    });
  }

  setDelivery(id: string, delivery: Omit<EndCommentDelivery, 'at'>): EndComment {
    this.db.prepare('UPDATE page_end_comments SET delivery=? WHERE id=?').run(JSON.stringify({ ...delivery, at: this.now() }), id);
    return this.getComment(id);
  }

  /** Comments he sent that a stop cut off before they went. */
  undelivered(): EndComment[] {
    return (this.db.prepare('SELECT * FROM page_end_comments WHERE send=1 AND delivery IS NULL ORDER BY created_at').all() as CommentRow[]).map(row => this.comment(row));
  }

  record(key: string): Omit<PageRecord, 'notes'> {
    Key.parse(key);
    const events = this.db.prepare('SELECT key,version,kind,at,payload FROM page_record_events WHERE key=? ORDER BY id').all(key) as EventRow[];
    const opens = events.filter(event => event.kind === 'open');
    const versions = new Map<string, { version: string; count: number; lastAt: string }>();
    for (const open of opens) versions.set(open.version, { version: open.version, count: (versions.get(open.version)?.count ?? 0) + 1, lastAt: open.at });
    const lastRead = [...events].reverse().find(event => event.kind === 'read' || event.kind === 'unread');
    const ratings = (this.db.prepare('SELECT * FROM page_ratings WHERE key=? ORDER BY rated_at DESC').all(key) as RatingRow[]).map(row => this.rating(row));
    const comments = (this.db.prepare('SELECT * FROM page_end_comments WHERE key=? ORDER BY created_at DESC').all(key) as CommentRow[]).map(row => this.comment(row));
    return {
      key, evidence: RECORD_EVIDENCE,
      opens: { count: opens.length, firstAt: opens[0]?.at ?? null, lastAt: opens.at(-1)?.at ?? null, versions: [...versions.values()].sort((a, b) => b.lastAt.localeCompare(a.lastAt)) },
      read: lastRead?.kind === 'read' ? { version: lastRead.version, at: lastRead.at } : null,
      ratings, comments,
      events: events.slice(-50).reverse().map(event => {
        const value = (JSON.parse(event.payload) as { value?: PageRating['value'] }).value;
        return { kind: event.kind as RecordEventKind, version: event.version, at: event.at, ...(value ? { value } : {}) } satisfies RecordEvent;
      }),
    };
  }

  /** Each entry's latest rating, for the catalogue. `current(key)` names the version shown now. No words. */
  summaries(current: (key: string) => string | null): Map<string, RatingSummary> {
    const rows = this.db.prepare('SELECT * FROM page_ratings ORDER BY rated_at').all() as RatingRow[];
    const out = new Map<string, RatingSummary>();
    for (const row of rows) out.set(row.key, { value: row.value as RatingSummary['value'], version: row.version, current: current(row.key) === row.version, openedAt: row.opened_at, ratedAt: row.rated_at, evidence: RECORD_EVIDENCE });
    return out;
  }
}
