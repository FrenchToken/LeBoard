import { randomUUID } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type { CatalogueEntry } from '../shared/catalogue';
import type { PersonalEvent, PersonalEventInput } from '../shared/personal-agents';
import {
  NIGHT_BLOCK_DEFAULT_TIME, NIGHT_BLOCK_FIRST_WEEK_MAX_ITEMS, NIGHT_BLOCK_FORMATS, NIGHT_BLOCK_MAX_ITEMS, NIGHT_BLOCK_MAX_MINUTES, NIGHT_BLOCK_TTL_MS,
  type NightArtifact, type NightAttempt, type NightBlockAnswerReceipt, type NightBlockEventPayload, type NightBlockGiven, type NightBlockItemInput, type NightBlockItemView,
  type NightBlockResult, type NightBlockRunView, type NightBlockToday, type NightBlockView, type NightObservation, type NightRecord,
} from '../shared/night-block';
import type { RoutineCalendarOutcome } from '../shared/calendar';
import { canonical, digest, enqueuePersonalEventInTransaction, PersonalAgentError } from './personal-agent-runtime';
import { nextDay, parisDay, parisTime } from './calendar-validation';
import { readerBatchVisible } from './workflow-safe';
import { isCareerText } from '../shared/private-text';
import { ANSWER_LIMITS } from '../shared/answer-limits';

/*
 * The night block (issue #158). Three parts, one file:
 * - NightBlockRoutine: at the slot (23:00 Paris by default) it queues exactly one
 *   `night-block` event for the Tutor with the day's new material. The Tutor runs on
 *   Claude, in its own session; this routine reads the Board's own stores and calls no model.
 * - NightBlockStore: the Tutor writes one block a day (board_night_block); Owner answers it
 *   on Today. Keys stay on the server until their item is answered.
 * - The run record of each night, for Today's one-line notice and the Calendar.
 */

export class NightBlockError extends Error {
  constructor(readonly code: string, readonly status: 400 | 403 | 404 | 409 = 409, detail?: string) { super(detail ?? code); }
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
/** A night that the Mac slept through still runs if it wakes within this time after the slot. */
export const NIGHT_BLOCK_CATCH_UP_MS = 6 * 60 * 60 * 1000;
/** After this, a queued night event with no block counts as failed (the Tutor never wrote it). */
export const NIGHT_BLOCK_WRITE_DEADLINE_MS = 6 * 60 * 60 * 1000;
const EVENT_PAYLOAD_LIMIT = 30_000;
const previousDay = (day: string) => new Date(Date.parse(`${day}T12:00:00Z`) - 86400_000).toISOString().slice(0, 10);
const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T12:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);
const clip = (value: unknown, max: number) => typeof value === 'string' ? value.slice(0, max) : null;

/** The slot that governs `at`: the latest scheduled time at or before it, and the day whose material it reviews. A morning slot reviews the day before. */
export function nightSlot(time: string, at: number): { scheduledAt: string; day: string } | null {
  if (!TIME.test(time)) return null;
  const today = parisDay(new Date(at));
  let slotDay = today, scheduledAt = parisTime(today, time);
  if (!scheduledAt || Date.parse(scheduledAt) > at) { slotDay = previousDay(today); scheduledAt = parisTime(slotDay, time); }
  if (!scheduledAt) return null;
  return { scheduledAt, day: time >= '12:00' ? slotDay : previousDay(slotDay) };
}

/* ───────────── Inputs: the day's new material ───────────── */

/** What the Board knows about a registered source page: is it still the ingest stub? Null when the artifact is not a retained source. */
export type SourceSummaryState = (artifactId: string) => { hasTutorSummary: boolean } | null;

/**
 * Artifacts pages and registered documents first added on `day` (Europe/Paris).
 * Work notes are never a quiz source (Tutor, 04/11): dated work notes are left out.
 * A private entry (career, or one he made private) never leaves its page.
 * Status records, decisions, replaced pages and Learn paths are not new material.
 */
export function nightArtifacts(entries: CatalogueEntry[], day: string, sourceState: SourceSummaryState): NightArtifact[] {
  const out: NightArtifact[] = [];
  for (const entry of entries) {
    if (entry.store === 'course' || entry.private || entry.space === 'private' || entry.replacedBy) continue;
    if (entry.reason === 'work-notes' || /^work-notes-/.test(entry.id)) continue;
    if (entry.kind === 'record' || entry.kind === 'decision') continue;
    if (!entry.createdAt || !Number.isFinite(Date.parse(entry.createdAt)) || parisDay(new Date(entry.createdAt)) !== day) continue;
    const source = entry.store === 'artifact' ? sourceState(entry.id) : null;
    out.push({ id: entry.id, title: entry.title.slice(0, 180), kind: source ? 'source' : entry.kind === 'course' ? 'course' : 'explanation',
      hasTutorSummary: source ? source.hasTutorSummary : true, addedAt: entry.createdAt, origin: entry.origin ?? null, url: entry.url });
  }
  return out.sort((a, b) => a.addedAt.localeCompare(b.addedAt) || a.id.localeCompare(b.id));
}

/** The ingest helper's local record of each source (`knowledge/sources/<id>/meta.json`), by its Board page id. */
export function readIngestMeta(learningRoot: string): Map<string, { writtenBy: string | null; revision: string | null }> {
  const map = new Map<string, { writtenBy: string | null; revision: string | null }>();
  const root = join(learningRoot, 'knowledge', 'sources');
  let names: string[] = [];
  try { if (lstatSync(root).isDirectory()) names = readdirSync(root); } catch { return map; }
  for (const name of names.slice(0, 5000)) {
    try {
      const path = join(root, name, 'meta.json'), info = lstatSync(path);
      if (!info.isFile() || info.isSymbolicLink() || info.size > 512_000) continue;
      const meta = JSON.parse(readFileSync(path, 'utf8'));
      if (typeof meta?.page_artifact === 'string') map.set(meta.page_artifact, { writtenBy: typeof meta.page_written_by === 'string' ? meta.page_written_by : null, revision: typeof meta.page_revision === 'string' ? meta.page_revision : null });
    } catch { /* An unreadable record says nothing about the page. */ }
  }
  return map;
}

/**
 * A source page still waits for the Tutor when the ingest helper registered the current revision as its stub
 * (`page_written_by: "ingest"` and that revision), or when the current document still holds the stub's own block
 * (`id: "waiting"`). A revision registered by a Tutor run (`artifact_run_writes`) is Tutor-written.
 */
export function sourceSummary(input: { currentRevision: string; ingest: { writtenBy: string | null; revision: string | null } | null; tutorWrote: boolean; stubBlock: boolean }): boolean {
  if (input.tutorWrote) return true;
  if (input.ingest?.writtenBy === 'ingest' && input.ingest.revision === input.currentRevision) return false;
  return !input.stubBlock;
}
export const hasStubBlock = (document: unknown) => Array.isArray((document as { blocks?: unknown })?.blocks)
  && ((document as { blocks: unknown[] }).blocks).some(block => (block as { id?: unknown })?.id === 'waiting');

/** Records the Board itself took from his own action on a Board page that day: page predictions and night-block answers. Agent-written journal evidence is not verified and stays out. */
export function nightRecords(db: DatabaseSync, day: string): NightRecord[] {
  const from = parisTime(day, '00:00'), to = parisTime(nextDay(day), '00:00');
  if (!from || !to) return [];
  const rows = db.prepare("SELECT id,source,created_at,payload FROM personal_agent_events WHERE role='tutor' AND type='evidence' AND source IN ('page-practice','night-block') AND created_at>=? AND created_at<? ORDER BY created_at,rowid LIMIT 200")
    .all(from, to) as { id: string; source: 'page-practice' | 'night-block'; created_at: string; payload: string }[];
  return rows.map(row => {
    const payload = (JSON.parse(row.payload).payload ?? {}) as Record<string, unknown>;
    const summary = row.source === 'page-practice'
      ? { pageId: clip(payload.pageId, 120), figure: clip(payload.figure, 80), question: clip(payload.question, 240), correct: payload.correct === true, hints: payload.hints ?? null, revealed: payload.revealed === true }
      : { blockId: clip(payload.blockId, 80), complete: payload.complete === true,
        results: (Array.isArray(payload.items) ? payload.items : []).slice(0, 8).map((item: any) => ({ itemId: clip(item?.itemId, 40), notion: clip(item?.notion, 200), result: clip(item?.result, 20) })) };
    return { id: row.id, source: row.source, at: row.created_at, summary };
  });
}

/** Reader observations of that day that the Reader marked `scope: "general-mechanism"`. Hidden batches stay hidden. */
export function nightObservations(db: DatabaseSync, day: string): NightObservation[] {
  const from = parisTime(day, '00:00'), to = parisTime(nextDay(day), '00:00');
  if (!from || !to) return [];
  let rows: { id: string; payload: string }[] = [];
  try {
    rows = db.prepare("SELECT id,payload FROM personal_reader_batches WHERE json_extract(payload,'$.observedAt')>=? AND json_extract(payload,'$.observedAt')<? ORDER BY json_extract(payload,'$.observedAt') LIMIT 200").all(from, to) as { id: string; payload: string }[];
  } catch { return []; }
  const out: NightObservation[] = [];
  for (const row of rows) {
    const observations = JSON.parse(row.payload).observations;
    if (!Array.isArray(observations) || !readerBatchVisible(row.id, JSON.stringify(observations))) continue;
    for (const o of observations) if (o?.scope === 'general-mechanism' && typeof o.text === 'string')
      out.push({ id: String(o.id).slice(0, 100), batchId: row.id, nature: String(o.nature).slice(0, 20), text: o.text.slice(0, 600) });
  }
  return out;
}

/** Drop the newest entries of the longest list until the event fits. What was dropped is counted, never hidden. */
export function boundPayload(payload: NightBlockEventPayload, limit = EVENT_PAYLOAD_LIMIT): NightBlockEventPayload {
  const value = structuredClone(payload);
  const lists = ['artifacts', 'records', 'observations'] as const;
  while (canonical(value).length > limit) {
    const longest = lists.reduce((a, b) => value[b].length > value[a].length ? b : a);
    if (!value[longest].length) break;
    value[longest].pop(); value.omitted[longest]++;
  }
  return value;
}

/* ───────────── The store ───────────── */

const ItemId = z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/, 'Item and option ids: lowercase letters, digits and hyphens.');
const OptionSchema = z.object({ id: ItemId, text: z.string().trim().min(1).max(300) }).strict();
const ItemSchema = z.object({
  id: ItemId, ask: z.string().trim().min(1).max(1000), format: z.enum(NIGHT_BLOCK_FORMATS),
  key: z.string().trim().min(1).max(1000), notion: z.string().trim().min(1).max(200), source: z.string().trim().min(1).max(300),
  concept: z.string().trim().min(1).max(200).optional(), ref: z.string().trim().min(1).max(300).optional(),
  options: z.array(OptionSchema).min(2).max(6).optional(), tolerance: z.number().finite().nonnegative().optional(),
  minutes: z.number().int().min(1).max(NIGHT_BLOCK_MAX_MINUTES).optional(), explanation: z.string().trim().max(1500).optional(),
}).strict().superRefine((item, context) => {
  const issue = (message: string) => context.addIssue({ code: 'custom', message: `${item.id}: ${message}` });
  if (item.format === 'choice') {
    if (!item.options) issue('a choice item needs options.');
    else {
      if (new Set(item.options.map(o => o.id)).size !== item.options.length) issue('option ids must be unique.');
      if (!item.options.some(o => o.id === item.key)) issue('the key of a choice item is one of its option ids.');
    }
  } else if (item.options) issue('only a choice item has options.');
  if (item.format === 'number' && !Number.isFinite(Number(item.key))) issue('the key of a number item is a number.');
  if (item.format !== 'number' && item.tolerance !== undefined) issue('only a number item has a tolerance.');
});
const WriteSchema = z.object({ requestId: z.string().uuid(), day: z.string().regex(DAY), items: z.array(z.unknown()).min(1).max(20) }).strict();
const GivenSchema = z.union([
  z.object({ choice: ItemId }).strict(),
  z.object({ value: z.number().finite() }).strict(),
  z.object({ text: z.string().trim().min(1).max(ANSWER_LIMITS.night) }).strict(),
  z.object({ skipped: z.literal(true) }).strict(),
]);
export const NightBlockAnswerSchema = z.object({ requestId: z.string().uuid(), itemId: ItemId, answer: GivenSchema }).strict();

/** #467: what the write resolved from the tree and the origin, kept with the item: a later tree or page change never rewrites it. */
type StoredItem = z.infer<typeof ItemSchema> & { topic?: string | null; tree?: string | null; refTitle?: string | null };
interface BlockRow { id: string; day: string; revision: number; created_at: string; expires_at: string; payload: string }
interface BlockPayload { items: StoredItem[]; writer: { provider: 'claude'; sessionId: string }; evidenceEventId: string | null; evidenceError: string | null }
interface AnswerRow { item_id: string; request_id: string; input_hash: string; at: string; payload: string }
/** `graded`: the Tutor's grade of a short answer (board_night_block action grade); `result` then holds it. */
interface StoredAnswer { given: NightBlockGiven; result: NightBlockResult; graded?: { result: 'correct' | 'incorrect'; at: string } }
const GradeSchema = z.object({ blockId: z.string().uuid(), itemId: ItemId, result: z.enum(['correct', 'incorrect']) }).strict();
interface RunRow { day: string; scheduled_at: string; queued_at: string | null; event_id: string | null; error: string | null; payload: string }
export interface NightBlockWriter { provider: 'claude'; sessionId: string }

/*
 * #467: what a block item points at. `concepts`: one Library tree read (the check and the stored topic use the same
 * one). `origin`: the title of the Board object a path names (a page and its step's heading, a source, a document, a
 * wiki entry), `private` when an observer must not read it; null when the path names nothing.
 */
export interface NightConcepts {
  loaded: boolean; revision: string | null;
  resolve: (id: string) => { id: string; kind: 'topic' | 'group'; title: string } | null;
  topics: { id: string; title: string; aliases: string[] }[];
}
export interface NightLinks {
  concepts: () => NightConcepts;
  origin: (ref: string) => { title: string; private: boolean } | null;
}
/** The Board paths an item may come from. A path is relative to the Board, opened by its router. */
export const NIGHT_REF = /^\/(?:artifacts|sources|bibliotheque|cours|apprendre\/(?:savoir|sources))\/[^\s/#?][^\s]*$/;
const READ_TREE = 'board_library({action: "read", target: "tree"})';
const words = (text: string) => text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').split(/[^a-z0-9]+/).filter(word => word.length > 1);
function distance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let previous = row[0]; row[0] = i;
    for (let j = 1; j <= b.length; j++) { const kept = row[j]; row[j] = Math.min(row[j] + 1, row[j - 1] + 1, previous + (a[i - 1] === b[j - 1] ? 0 : 1)); previous = kept; }
  }
  return row[b.length];
}
/** The topics closest to an unknown id: shared words in the id, the title and the aliases, then spelling distance. At most `n`. */
export function closeTopics(id: string, topics: NightConcepts['topics'], n = 3): NightConcepts['topics'] {
  const asked = new Set(words(id)), flat = id.toLowerCase();
  const scored = topics.map(topic => {
    const names = [topic.id, ...topic.aliases];
    const shared = new Set([...names, topic.title].flatMap(words).filter(word => asked.has(word) || [...asked].some(a => a.length > 3 && (word.startsWith(a) || a.startsWith(word))))).size;
    const near = Math.min(...names.map(name => distance(flat, name.toLowerCase()) / Math.max(flat.length, name.length)));
    const inside = names.some(name => name.toLowerCase().includes(flat) || flat.includes(name.toLowerCase())) ? 1 : 0;
    return { topic, score: shared * 2 + inside * 2 + (1 - near) };
  });
  return scored.filter(item => item.score > 0.45).sort((a, b) => b.score - a.score || a.topic.id.localeCompare(b.topic.id)).slice(0, n).map(item => item.topic);
}
/** Puts one event in the Tutor's queue inside the caller's transaction. */
export type NightEnqueue = (db: DatabaseSync, event: PersonalEventInput, at: string) => PersonalEvent;
const defaultEnqueue: NightEnqueue = (db, event, at) => enqueuePersonalEventInTransaction(db, 'tutor', event, at);

export class NightBlockStore {
  /** #467: the tree and the origin titles (BoardService sets them). Without them, a write checks only the shape of `concept` and `ref`. */
  links: NightLinks | null = null;
  constructor(readonly db: DatabaseSync, private now: () => number = Date.now, private enqueue: NightEnqueue = defaultEnqueue, private firstUseDay: string | null = null) {
    db.exec(`CREATE TABLE IF NOT EXISTS night_blocks(id TEXT PRIMARY KEY,day TEXT UNIQUE NOT NULL,revision INTEGER NOT NULL,created_at TEXT NOT NULL,expires_at TEXT NOT NULL,payload TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS night_block_revisions(block_id TEXT NOT NULL,revision INTEGER NOT NULL,at TEXT NOT NULL,payload TEXT NOT NULL,PRIMARY KEY(block_id,revision));
      CREATE TABLE IF NOT EXISTS night_block_writes(request_id TEXT PRIMARY KEY,input_hash TEXT NOT NULL,block_id TEXT NOT NULL,revision INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS night_block_answers(block_id TEXT NOT NULL,item_id TEXT NOT NULL,request_id TEXT UNIQUE NOT NULL,input_hash TEXT NOT NULL,at TEXT NOT NULL,payload TEXT NOT NULL,PRIMARY KEY(block_id,item_id));
      CREATE TABLE IF NOT EXISTS night_block_runs(day TEXT PRIMARY KEY,scheduled_at TEXT NOT NULL,queued_at TEXT,event_id TEXT,error TEXT,payload TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS night_block_meta(id TEXT PRIMARY KEY,value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS night_block_attempts(block_id TEXT NOT NULL,item_id TEXT NOT NULL,day TEXT NOT NULL,concept TEXT NOT NULL,topic TEXT NOT NULL,result TEXT NOT NULL,at TEXT NOT NULL,PRIMARY KEY(block_id,item_id));`);
    const first=db.prepare('SELECT min(scheduled_at) at FROM night_block_runs').get() as {at:string|null};
    db.prepare("INSERT OR IGNORE INTO night_block_meta VALUES('calendar-created-at',?)").run(first.at??new Date(this.now()).toISOString());
  }
  calendarSince(){return (this.db.prepare("SELECT value FROM night_block_meta WHERE id='calendar-created-at'").get() as {value:string}).value;}
  private stamp() { return new Date(this.now()).toISOString(); }
  private tx<T>(f: () => T): T { this.db.exec('BEGIN IMMEDIATE'); try { const r = f(); this.db.exec('COMMIT'); return r; } catch (e) { this.db.exec('ROLLBACK'); throw e; } }
  private row(id: string) { return this.db.prepare('SELECT * FROM night_blocks WHERE id=?').get(id) as BlockRow | undefined; }
  private byDay(day: string) { return this.db.prepare('SELECT * FROM night_blocks WHERE day=?').get(day) as BlockRow | undefined; }
  private answers(blockId: string) { return this.db.prepare('SELECT item_id,request_id,input_hash,at,payload FROM night_block_answers WHERE block_id=?').all(blockId) as unknown as AnswerRow[]; }

  /** The first week of use starts with the first block written (or `personal.nightBlock.firstUseDay`). Before any block, the first week applies. */
  cap(day: string) {
    const first = this.firstUseDay ?? (this.db.prepare("SELECT value FROM night_block_meta WHERE id='first-use-day'").get() as { value: string } | undefined)?.value ?? null;
    const firstWeek = !first || day < addDays(first, 7);
    return { items: firstWeek ? NIGHT_BLOCK_FIRST_WEEK_MAX_ITEMS : NIGHT_BLOCK_MAX_ITEMS, minutes: NIGHT_BLOCK_MAX_MINUTES, firstWeek };
  }

  /** board_night_block write: one block per day; a second write replaces it with a new revision until he answers an item. */
  write(raw: unknown, writer: NightBlockWriter) {
    const input = WriteSchema.safeParse(raw);
    if (!input.success) throw new NightBlockError('NIGHT_BLOCK_INVALID', 400, input.error.issues.map(i => i.message).join(' '));
    const { requestId, day } = input.data;
    // The key is written first (Tutor rule 1): an item without one is refused by name.
    for (const item of input.data.items) if (!item || typeof item !== 'object' || typeof (item as { key?: unknown }).key !== 'string' || !(item as { key: string }).key.trim())
      throw new NightBlockError('NIGHT_BLOCK_KEY_REQUIRED', 400, `Every item needs its answer key, written before the block is delivered${item && typeof item === 'object' && typeof (item as { id?: unknown }).id === 'string' ? ` (item ${(item as { id: string }).id})` : ''}.`);
    const parsed = z.array(ItemSchema).safeParse(input.data.items);
    if (!parsed.success) throw new NightBlockError('NIGHT_BLOCK_ITEM_INVALID', 400, parsed.error.issues.map(i => i.message).join(' '));
    const cap = this.cap(day);
    // #467: the size rules first (they name the whole block), then each item's concept and origin.
    if (parsed.data.length > cap.items) throw new NightBlockError('NIGHT_BLOCK_TOO_MANY_ITEMS', 400, `At most ${cap.items} items${cap.firstWeek ? ' in the first week' : ''}; this block has ${parsed.data.length}.`);
    if (new Set(parsed.data.map(i => i.id)).size !== parsed.data.length) throw new NightBlockError('NIGHT_BLOCK_ITEM_INVALID', 400, 'Item ids must be unique.');
    const minutes = parsed.data.reduce((sum, item) => sum + (item.minutes ?? 2), 0);
    if (minutes > cap.minutes) throw new NightBlockError('NIGHT_BLOCK_TOO_LONG', 400, `At most ${cap.minutes} minutes in all; these items take ${minutes}.`);
    const items = this.checkLinks(parsed.data);
    const today = parisDay(new Date(this.now()));
    if (day > today || day < previousDay(today)) throw new NightBlockError('NIGHT_BLOCK_DAY_INVALID', 400, `Write tonight's block: day ${previousDay(today)} or ${today}.`);
    const hash = digest({ day, items: parsed.data, writer: writer.sessionId });
    return this.tx(() => {
      const prior = this.db.prepare('SELECT input_hash,block_id,revision FROM night_block_writes WHERE request_id=?').get(requestId) as { input_hash: string; block_id: string; revision: number } | undefined;
      if (prior) {
        if (prior.input_hash !== hash) throw new NightBlockError('NIGHT_BLOCK_REQUEST_CONFLICT');
        return { status: 'replayed' as const, block: this.tutorView(prior.block_id), cap };
      }
      const at = this.stamp(), old = this.byDay(day);
      const payload: BlockPayload = { items, writer, evidenceEventId: null, evidenceError: null };
      let id: string, revision: number, status: 'written' | 'replaced';
      if (old) {
        if (Date.parse(old.expires_at) <= this.now()) throw new NightBlockError('NIGHT_BLOCK_EXPIRED');
        if (this.answers(old.id).length) throw new NightBlockError('NIGHT_BLOCK_ANSWERED', 409, 'He has answered this block: it can no longer be replaced.');
        id = old.id; revision = old.revision + 1; status = 'replaced';
        this.db.prepare('UPDATE night_blocks SET revision=?,payload=? WHERE id=?').run(revision, JSON.stringify(payload), id);
      } else {
        id = randomUUID(); revision = 1; status = 'written';
        this.db.prepare('INSERT INTO night_blocks VALUES(?,?,?,?,?,?)').run(id, day, revision, at, new Date(this.now() + NIGHT_BLOCK_TTL_MS).toISOString(), JSON.stringify(payload));
        this.db.prepare("INSERT OR IGNORE INTO night_block_meta VALUES('first-use-day',?)").run(day);
      }
      this.db.prepare('INSERT INTO night_block_revisions VALUES(?,?,?,?)').run(id, revision, at, JSON.stringify(payload));
      this.db.prepare('INSERT INTO night_block_writes VALUES(?,?,?,?)').run(requestId, hash, id, revision);
      return { status, block: this.tutorView(id), cap };
    });
  }

  /**
   * #467: every item names its concept (a tree topic) and where it comes from (a Board path that names something).
   * Refused by item and field, with the close topics or the paths that work. Returns the items with what the write
   * resolved: the topic, the tree revision, the origin's title at write time (a fallback if the page goes later).
   */
  private checkLinks(items: z.infer<typeof ItemSchema>[]): StoredItem[] {
    const tree = this.links?.concepts() ?? null;
    return items.map(item => {
      if (!item.ref) throw new NightBlockError('NIGHT_BLOCK_REF_REQUIRED', 400, [
        `NIGHT_BLOCK_REF_REQUIRED: items[${item.id}].ref is missing. Every item names the Board page it comes from, so that Owner opens it in one click.`,
        'Fix: give ref a Board path, opened at its step: /artifacts/<page>#<step>, /sources/<id>, /bibliotheque/<id>, /apprendre/savoir/<topic> (a wiki entry).',
        'Example: "ref": "/artifacts/kv-cache-explained#reuse"'].join('\n'));
      if (!NIGHT_REF.test(item.ref) || item.ref.includes('..') || item.ref.includes('//')) throw new NightBlockError('NIGHT_BLOCK_REF_INVALID', 400, [
        `NIGHT_BLOCK_REF_INVALID: items[${item.id}].ref "${item.ref}" is not a Board path.`,
        'Fix: a path that starts with /artifacts/, /sources/, /bibliotheque/, /cours/, /apprendre/savoir/ or /apprendre/sources/, with no host. A step goes after #.'].join('\n'));
      const origin = this.links ? this.links.origin(item.ref) : null;
      if (this.links && !origin) throw new NightBlockError('NIGHT_BLOCK_REF_UNKNOWN', 400, [
        `NIGHT_BLOCK_REF_UNKNOWN: items[${item.id}].ref "${item.ref}" names nothing on the Board.`,
        'Fix: point at the page, source, document or wiki entry the question comes from. Its id is in the night-block event (artifacts[].url) or in the Library.'].join('\n'));
      if (!tree?.loaded) {
        // No Library tree yet (a fresh Board): the concept cannot be checked, so it is kept as written and counts nowhere.
        return { ...item, topic: null, tree: null, refTitle: origin?.title ?? null };
      }
      if (!item.concept) throw new NightBlockError('NIGHT_BLOCK_CONCEPT_REQUIRED', 400, [
        `NIGHT_BLOCK_CONCEPT_REQUIRED: items[${item.id}].concept is missing. Every item names the Library tree topic it checks; his answer counts on it.`,
        `Fix: give concept a topic id (or an alias) of the tree; read them with ${READ_TREE}.`,
        ...(() => { const close = closeTopics(item.notion, tree.topics); return close.length ? [`Close topics: ${close.map(topic => `"${topic.id}" (${topic.title})`).join(', ')}.`] : []; })()].join('\n'));
      const topic = tree.resolve(item.concept);
      if (!topic || topic.kind !== 'topic') {
        const close = closeTopics(item.concept, tree.topics);
        throw new NightBlockError('NIGHT_BLOCK_CONCEPT_UNKNOWN', 400, [
          `NIGHT_BLOCK_CONCEPT_UNKNOWN: items[${item.id}].concept "${item.concept}" ${topic ? 'is a group, not a concept' : 'is not in the Library tree'}.`,
          `Fix: give a topic id (or an alias) of the tree; read them with ${READ_TREE}. A concept the tree lacks is added by the Tutor first.`,
          close.length ? `Close topics: ${close.map(close => `"${close.id}" (${close.title})`).join(', ')}.` : 'No close topic: the tree has none near this id.',
          ...(close.length ? [`Example: "concept": "${close[0].id}"`] : [])].join('\n'));
      }
      return { ...item, topic: topic.id, tree: tree.revision, refTitle: origin?.title ?? null };
    });
  }

  /** #467: the item's concept and origin as shown, read live (the tree's title, the page's current title), else what the write kept. */
  private shown(item: StoredItem, observer: boolean): Pick<NightBlockItemView, 'concept' | 'origin'> {
    let title: string | null = null;
    if (item.concept) try { const topic = this.links?.concepts().resolve(item.topic ?? item.concept); title = topic?.title ?? null; } catch { /* The tree is unreadable: the id stays. */ }
    let origin: NightBlockItemView['origin'] = null;
    if (item.ref) {
      let live: { title: string; private: boolean } | null = null;
      try {
        const memo = this.origins;
        live = memo?.has(item.ref) ? memo.get(item.ref)! : this.links?.origin(item.ref) ?? null;
        memo?.set(item.ref, live);
      } catch { /* Unreadable: what the write kept. */ }
      const text = live?.title ?? item.refTitle ?? item.source;
      // An observer (a tester, a capture) never gets a private origin's path or title: the path names the page by its id,
      // and an id is a slug of its title. An origin the Board cannot read now is treated as private.
      origin = observer && (!live || live.private || isCareerText(text) || isCareerText(item.ref)) ? { ref: null, title: PRIVATE_ORIGIN } : { ref: item.ref, title: text };
    }
    return { concept: item.concept ? { id: item.concept, topic: item.topic ?? null, title } : null, origin };
  }

  private view(row: BlockRow, keys: boolean, observer = false): NightBlockView {
    const payload = JSON.parse(row.payload) as BlockPayload, answers = new Map(this.answers(row.id).map(a => [a.item_id, a]));
    const items: NightBlockItemView[] = payload.items.map(item => {
      const answer = answers.get(item.id), stored = answer ? JSON.parse(answer.payload) as StoredAnswer : null, shown = keys || Boolean(answer);
      return { id: item.id, ask: item.ask, format: item.format, options: item.options ?? null, notion: item.notion, source: item.source, ...this.shown(item, observer), minutes: item.minutes ?? 2,
        // An observer never reads his answer text (#467): the result and the key only.
        answer: stored ? { given: observer ? null : stored.given, result: stored.result, at: answer!.at } : null,
        key: shown ? item.key : null, explanation: shown ? item.explanation ?? null : null };
    });
    const answered = items.filter(i => i.answer).length;
    return { id: row.id, day: row.day, revision: row.revision, createdAt: row.created_at, expiresAt: row.expires_at,
      state: answered === items.length ? 'complete' : Date.parse(row.expires_at) <= this.now() ? 'expired' : 'open',
      minutes: items.reduce((sum, item) => sum + item.minutes, 0), total: items.length, answered, items };
  }
  /** His view: a key appears only with its answer. */
  publicView(id: string, observer = false): NightBlockView { const row = this.row(id); if (!row) throw new NightBlockError('NIGHT_BLOCK_NOT_FOUND', 404); return this.view(row, false, observer); }
  /** #467: Learn › « Révisions du soir »: every block, newest night first, as he sees it (a key only with its answer). */
  history(observer = false, limit = 60): NightBlockView[] {
    // One read of each origin for the whole list: many nights point at the same pages.
    this.origins = new Map();
    try { return (this.db.prepare('SELECT * FROM night_blocks WHERE created_at<=? ORDER BY day DESC,created_at DESC LIMIT ?').all(this.stamp(), limit) as unknown as BlockRow[]).map(row => this.view(row, false, observer)); }
    finally { this.origins = null; }
  }
  private origins: Map<string, { title: string; private: boolean } | null> | null = null;
  /** #467: every night answer on a concept, oldest first: the attempts the #409 read model counts (kind « night »). Read only. */
  attempts(): NightAttempt[] {
    return (this.db.prepare('SELECT block_id,item_id,day,concept,topic,result,at FROM night_block_attempts ORDER BY at,rowid').all() as { block_id: string; item_id: string; day: string; concept: string; topic: string; result: string; at: string }[])
      .map(row => ({ blockId: row.block_id, itemId: row.item_id, day: row.day, concept: row.concept, topic: row.topic, result: row.result as NightBlockResult, at: row.at }));
  }
  /** The Tutor's view: its own keys, with his answers. */
  tutorView(id: string): NightBlockView { const row = this.row(id); if (!row) throw new NightBlockError('NIGHT_BLOCK_NOT_FOUND', 404); return this.view(row, true); }
  tutorRead(day?: string) {
    const row = day ? this.byDay(day) : this.db.prepare('SELECT * FROM night_blocks ORDER BY created_at DESC LIMIT 1').get() as BlockRow | undefined;
    return { block: row ? this.view(row, true) : null, run: day ? this.run(day) : this.latestRun() };
  }

  /** POST /api/night-block/:id/answer. The first answer to an item counts. The last one sends the block's evidence to the Tutor. */
  answer(blockId: string, raw: unknown): NightBlockAnswerReceipt {
    const input = NightBlockAnswerSchema.parse(raw), hash = digest({ blockId, ...input });
    const receipt = this.tx(() => {
      const row = this.row(blockId); if (!row) throw new NightBlockError('NIGHT_BLOCK_NOT_FOUND', 404);
      const payload = JSON.parse(row.payload) as BlockPayload;
      const prior = this.db.prepare('SELECT block_id,item_id,input_hash,at,payload FROM night_block_answers WHERE request_id=?').get(input.requestId) as (AnswerRow & { block_id: string }) | undefined;
      if (prior) {
        if (prior.input_hash !== hash) throw new NightBlockError('NIGHT_BLOCK_REQUEST_CONFLICT');
        const item = payload.items.find(i => i.id === prior.item_id)!, stored = JSON.parse(prior.payload) as StoredAnswer;
        return { blockId, itemId: item.id, result: stored.result, key: item.key, explanation: item.explanation ?? null, answeredAt: prior.at, replayed: true,
          evidence: payload.evidenceEventId ? { eventId: payload.evidenceEventId } : null, block: this.view(row, false) };
      }
      if (Date.parse(row.expires_at) <= this.now()) throw new NightBlockError('NIGHT_BLOCK_EXPIRED');
      const item = payload.items.find(i => i.id === input.itemId);
      if (!item) throw new NightBlockError('NIGHT_BLOCK_ITEM_NOT_FOUND', 404);
      if (this.answers(blockId).some(a => a.item_id === item.id)) throw new NightBlockError('NIGHT_BLOCK_ITEM_ANSWERED');
      const result = grade(item, input.answer), at = this.stamp();
      this.db.prepare('INSERT INTO night_block_answers VALUES(?,?,?,?,?,?)').run(blockId, item.id, input.requestId, hash, at, JSON.stringify({ given: input.answer, result } satisfies StoredAnswer));
      // #467: in the same transaction, one attempt on the item's topic (none for an old item, or a concept the tree did not know).
      const stored = item as StoredItem;
      if (stored.concept && stored.topic) this.db.prepare('INSERT INTO night_block_attempts VALUES(?,?,?,?,?,?,?)').run(blockId, item.id, row.day, stored.concept, stored.topic, result, at);
      if (this.answers(blockId).length === payload.items.length) this.sendEvidence(row, payload, true);
      const current = this.row(blockId)!, now = JSON.parse(current.payload) as BlockPayload;
      return { blockId, itemId: item.id, result, key: item.key, explanation: item.explanation ?? null, answeredAt: at, replayed: false,
        evidence: now.evidenceEventId ? { eventId: now.evidenceEventId } : null, block: this.view(current, false) };
    });
    return receipt;
  }

  /**
   * #467 round 3: board_night_block action grade. The Tutor grades a short answer it received as `recorded`: the answer
   * and its attempt on the concept take the grade (pending → right or wrong), in one transaction. The same grade again is
   * a replay; another grade of a graded answer, or a grade of a choice or number answer (the Board graded it), is refused.
   */
  grade(raw: unknown): { status: 'graded' | 'replayed'; block: NightBlockView } {
    const input = GradeSchema.safeParse(raw);
    if (!input.success) throw new NightBlockError('NIGHT_BLOCK_INVALID', 400, input.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join(' '));
    const { blockId, itemId, result } = input.data;
    return this.tx(() => {
      const row = this.row(blockId); if (!row) throw new NightBlockError('NIGHT_BLOCK_NOT_FOUND', 404);
      const answer = this.answers(blockId).find(a => a.item_id === itemId);
      if (!answer) throw new NightBlockError('NIGHT_BLOCK_NOT_ANSWERED', 409, `Item ${itemId} has no answer yet.`);
      const stored = JSON.parse(answer.payload) as StoredAnswer;
      if (stored.graded) {
        if (stored.graded.result !== result) throw new NightBlockError('NIGHT_BLOCK_GRADED', 409, `Item ${itemId} is already graded ${stored.graded.result}.`);
        return { status: 'replayed' as const, block: this.view(row, true) };
      }
      if (stored.result !== 'recorded') throw new NightBlockError('NIGHT_BLOCK_NOT_SHORT', 409, `Item ${itemId} was graded by the Board against its key (${stored.result}); only a short answer (recorded) takes your grade.`);
      const at = this.stamp();
      this.db.prepare('UPDATE night_block_answers SET payload=? WHERE block_id=? AND item_id=?').run(JSON.stringify({ ...stored, result, graded: { result, at } } satisfies StoredAnswer), blockId, itemId);
      this.db.prepare('UPDATE night_block_attempts SET result=? WHERE block_id=? AND item_id=?').run(result, blockId, itemId);
      return { status: 'graded' as const, block: this.view(row, true) };
    });
  }

  /** One evidence event for the whole block: one wake of the Tutor, not one per answer. Inside the caller's transaction. */
  private sendEvidence(row: BlockRow, payload: BlockPayload, complete: boolean) {
    if (payload.evidenceEventId) return;
    const answers = new Map(this.answers(row.id).map(a => [a.item_id, a]));
    const items = payload.items.flatMap(item => {
      const answer = answers.get(item.id); if (!answer) return [];
      const stored = JSON.parse(answer.payload) as StoredAnswer;
      return [{ itemId: item.id, notion: item.notion, source: item.source, concept: (item as StoredItem).concept ?? null, topic: (item as StoredItem).topic ?? null, ref: (item as StoredItem).ref ?? null, format: item.format, ask: item.ask.slice(0, 300), given: stored.given, result: stored.result, answeredAt: answer.at }];
    });
    try {
      const event = this.enqueue(this.db, { type: 'evidence', source: 'night-block', key: `${row.id}@${row.revision}`,
        payload: { blockId: row.id, day: row.day, revision: row.revision, complete, total: payload.items.length, items,
          verification: 'board-ui', note: 'His answers on Today, recorded by the Board from its own page. Graded against your keys; short answers are recorded for you to grade.' } }, this.stamp());
      payload.evidenceEventId = event.id; payload.evidenceError = null;
    } catch (error) {
      // No Tutor queue (or a refused event): the answers stay saved and the next tick sends them again.
      payload.evidenceError = error instanceof PersonalAgentError ? error.code : 'NIGHT_BLOCK_EVIDENCE_FAILED';
    }
    this.db.prepare('UPDATE night_blocks SET payload=? WHERE id=?').run(JSON.stringify(payload), row.id);
  }

  /** Expired blocks with some answers send what he answered; a complete block whose evidence failed retries. Returns the events sent. */
  flushEvidence(): number {
    return this.tx(() => {
      let sent = 0;
      for (const row of this.db.prepare('SELECT * FROM night_blocks WHERE json_extract(payload,\'$.evidenceEventId\') IS NULL').all() as unknown as BlockRow[]) {
        const payload = JSON.parse(row.payload) as BlockPayload, count = this.answers(row.id).length, complete = count === payload.items.length;
        if (!count || (!complete && Date.parse(row.expires_at) > this.now())) continue;
        this.sendEvidence(row, payload, complete);
        if (payload.evidenceEventId) sent++;
      }
      return sent;
    });
  }

  /* Run records */

  /**
   * Claims the night for `day`. False when another tick already did: one event per night. A claim that never queued
   * (the service stopped while it read its inputs) is taken again after five minutes; the event key still admits one event.
   */
  claimRun(day: string, scheduledAt: string): boolean {
    return this.tx(() => {
      const at = this.stamp(), claim = JSON.stringify({ unavailable: [], claimedAt: at });
      if (Number(this.db.prepare('INSERT OR IGNORE INTO night_block_runs VALUES(?,?,NULL,NULL,NULL,?)').run(day, scheduledAt, claim).changes) === 1) return true;
      const row = this.db.prepare('SELECT queued_at,error,payload FROM night_block_runs WHERE day=?').get(day) as { queued_at: string | null; error: string | null; payload: string };
      const claimedAt = JSON.parse(row.payload).claimedAt as string | undefined;
      if (row.queued_at || row.error || !claimedAt || this.now() - Date.parse(claimedAt) < 5 * 60_000) return false;
      this.db.prepare('UPDATE night_block_runs SET payload=? WHERE day=?').run(claim, day);
      return true;
    });
  }
  recordQueued(day: string, eventId: string, unavailable: string[]) {
    this.db.prepare('UPDATE night_block_runs SET queued_at=?,event_id=?,error=NULL,payload=? WHERE day=?').run(this.stamp(), eventId, JSON.stringify({ unavailable }), day);
  }
  recordFailed(day: string, code: string) { this.db.prepare('UPDATE night_block_runs SET error=? WHERE day=?').run(code, day); }

  private runView(row: RunRow): NightBlockRunView {
    const block = this.byDay(row.day), base = { day: row.day, scheduledAt: row.scheduled_at, queuedAt: row.queued_at, eventId: row.event_id, blockId: block?.id ?? null };
    const result = (outcome: RoutineCalendarOutcome, cause: string | null = null): NightBlockRunView => ({ ...base, outcome, cause });
    if (row.error) return result('failed', row.error);
    const event = row.event_id ? this.db.prepare('SELECT state,run_id FROM personal_agent_events WHERE id=?').get(row.event_id) as { state: string; run_id: string | null } | undefined : undefined;
    const agentRun = event?.run_id ? this.db.prepare('SELECT status FROM personal_agent_runs WHERE id=?').get(event.run_id) as { status: string } | undefined : undefined;
    const unavailable = (JSON.parse(row.payload).unavailable ?? []) as string[];
    if (block) {
      if (agentRun && ['failed', 'uncertain'].includes(agentRun.status)) return result('partial', 'TUTOR_RUN_ENDED_AFTER_WRITE');
      return unavailable.length ? result('partial', 'NIGHT_BLOCK_INPUTS_PARTIAL') : result('done');
    }
    if (!row.queued_at) return this.now() - Date.parse(row.scheduled_at) > NIGHT_BLOCK_CATCH_UP_MS ? result('failed', 'NIGHT_BLOCK_NOT_QUEUED') : result('running');
    if (!event) return result('failed', 'NIGHT_BLOCK_EVENT_MISSING');
    if (['completed', 'filtered', 'superseded'].includes(event.state)) return result('failed', 'NIGHT_BLOCK_EMPTY');
    if (agentRun?.status === 'failed') return result('failed', 'TUTOR_RUN_FAILED');
    if (this.now() - Date.parse(row.queued_at) > NIGHT_BLOCK_WRITE_DEADLINE_MS) return result('failed', 'NIGHT_BLOCK_NOT_WRITTEN');
    return result('running');
  }
  run(day: string): NightBlockRunView | null { const row = this.db.prepare('SELECT * FROM night_block_runs WHERE day=?').get(day) as RunRow | undefined; return row ? this.runView(row) : null; }
  latestRun(): NightBlockRunView | null {
    const row = this.db.prepare('SELECT * FROM night_block_runs WHERE scheduled_at<=? ORDER BY scheduled_at DESC LIMIT 1').get(this.stamp()) as RunRow | undefined;
    return row ? this.runView(row) : null;
  }
  runs(limit = 60): (NightBlockRunView & { blockCreatedAt: string | null })[] {
    return (this.db.prepare('SELECT * FROM night_block_runs ORDER BY scheduled_at DESC LIMIT ?').all(limit) as unknown as RunRow[])
      .map(row => ({ ...this.runView(row), blockCreatedAt: this.byDay(row.day)?.created_at ?? null }));
  }

  /** GET /api/night-block/today: the open block (keys hidden), the last night's run, and one line when that run failed or wrote nothing. */
  /** `upcoming`: the routine's next scheduled time, when it is on (NightBlockRoutine.upcoming). */
  today(upcoming: string | null = null, observer = false): NightBlockToday {
    const now = this.stamp(), day = parisDay(new Date(this.now()));
    const row = this.db.prepare('SELECT * FROM night_blocks WHERE created_at<=? AND expires_at>? ORDER BY created_at DESC LIMIT 1').get(now, now) as BlockRow | undefined;
    const latest = this.latestRun(), run = latest && this.now() - Date.parse(latest.scheduledAt) < 36 * 3600_000 ? latest : null;
    // 15/11: a failure of the 14th was shown as "Tonight's review" on the 15th, before the 15th's run.
    const earlier = run ? parisDay(new Date(Date.parse(run.scheduledAt))) < day : false;
    const pending = upcoming && Date.parse(upcoming) > this.now() && parisDay(new Date(Date.parse(upcoming))) === day && !this.db.prepare('SELECT 1 FROM night_block_runs WHERE scheduled_at=?').get(upcoming);
    return { block: row ? this.view(row, false, observer) : null, run, notice: run ? notice(run) : null, earlier, next: pending ? { scheduledAt: upcoming } : null };
  }
}

const PRIVATE_ORIGIN = 'Page privée';
const NOTICES: Record<string, string> = {
  NIGHT_BLOCK_EMPTY: 'The Tutor ran tonight but wrote no review block.',
  NIGHT_BLOCK_NOT_WRITTEN: 'The Tutor did not write the review block.',
  TUTOR_RUN_FAILED: 'The Tutor\'s night run failed, so there is no review block tonight.',
  NIGHT_BLOCK_NOT_QUEUED: 'Tonight\'s review could not be sent to the Tutor.',
  NIGHT_BLOCK_EVENT_MISSING: 'Tonight\'s review could not be sent to the Tutor.',
};
/** One line, only when a night produced no block. A partial night with a block needs no line. */
export function notice(run: NightBlockRunView): string | null {
  if (run.outcome !== 'failed' || run.blockId) return null;
  return NOTICES[run.cause ?? ''] ?? 'Tonight\'s review could not be sent to the Tutor.';
}

function grade(item: StoredItem, given: NightBlockGiven): NightBlockResult {
  if ('skipped' in given) return 'skipped';
  const wrong = () => new NightBlockError('NIGHT_BLOCK_ANSWER_FORMAT', 400, `Item ${item.id} takes ${item.format === 'choice' ? 'one option id (choice)' : item.format === 'number' ? 'a number (value)' : 'a short text (text)'}.`);
  if (item.format === 'choice') {
    if (!('choice' in given)) throw wrong();
    if (!item.options!.some(o => o.id === given.choice)) throw new NightBlockError('NIGHT_BLOCK_ANSWER_INVALID', 400, 'That option is not in this item.');
    return given.choice === item.key ? 'correct' : 'incorrect';
  }
  if (item.format === 'number') {
    if (!('value' in given)) throw wrong();
    const key = Number(item.key), tolerance = item.tolerance ?? 0;
    return Math.abs(given.value - key) <= tolerance + 1e-9 * Math.max(1, Math.abs(key)) ? 'correct' : 'incorrect';
  }
  if (!('text' in given)) throw wrong();
  return 'recorded';
}

/* ───────────── The routine ───────────── */

export interface NightBlockInputs { artifacts: NightArtifact[]; records: NightRecord[]; observations: NightObservation[]; unavailable: string[] }
export interface NightBlockRoutineOptions {
  /** HH:MM, Europe/Paris. Default 23:00. */
  time?: () => string;
  /** The Tutor role is on and the night block is not turned off. */
  enabled: () => boolean;
  now?: () => number;
  inputs: (day: string) => Promise<NightBlockInputs>;
  /** Wakes the Tutor's queue after an event is admitted. */
  notify?: () => void;
}

export function nightInstruction(day: string, cap: { items: number; minutes: number }) {
  return `Build the review block for ${day} from this material (learning v3 §4.1–4.2). Work notes are already left out. `
    + `Write it with board_night_block, action "write", day "${day}": at most ${cap.items} items and ${cap.minutes} minutes in all, each with its answer key. `
    + 'A source with hasTutorSummary false has no summary yet: write its summary before you quiz it. '
    + 'If nothing deserves a review tonight, write no block and say why in your journal: Today then says that no block was written.';
}

export class NightBlockRoutine {
  private timer: ReturnType<typeof setInterval> | null = null;
  private active: Promise<NightBlockRunView | null> | null = null;
  private now: () => number;
  constructor(private store: NightBlockStore, private options: NightBlockRoutineOptions) { this.now = options.now ?? Date.now; }
  time() { const value = this.options.time?.() ?? NIGHT_BLOCK_DEFAULT_TIME; return TIME.test(value) ? value : NIGHT_BLOCK_DEFAULT_TIME; }
  enabled() { try { return this.options.enabled(); } catch { return false; } }
  /** The next scheduled time after now, when the routine is on. Today calls tonight's run "Tonight at 23:00". */
  upcoming(): string | null {
    if (!this.enabled()) return null;
    const at = this.now(), today = parisDay(new Date(at));
    const tonight = parisTime(today, this.time());
    return tonight && Date.parse(tonight) > at ? tonight : parisTime(nextDay(today), this.time());
  }
  /** The Calendar's rule for this routine, when it is on. */
  schedule(): { id: string; title: string; rules: string[]; activeSince:string } | null {
    if (!this.enabled()) return null;
    const [hour, minute] = this.time().split(':').map(Number);
    return { id: 'night-block', title: 'Tutor night block', activeSince:this.store.calendarSince(), rules: [`FREQ=DAILY;BYHOUR=${hour};BYMINUTE=${minute}`] };
  }
  start() { if (this.timer) return; void this.tick().catch(() => undefined); this.timer = setInterval(() => { void this.tick().catch(() => undefined); }, 30_000).unref(); }
  stop() { if (this.timer) clearInterval(this.timer); this.timer = null; }
  async shutdown() { this.stop(); await this.active?.catch(() => undefined); }
  tick(): Promise<NightBlockRunView | null> {
    if (!this.active) this.active = this.once().finally(() => { this.active = null; });
    return this.active;
  }
  private async once(): Promise<NightBlockRunView | null> {
    if (!this.enabled()) return null;
    try { this.store.flushEvidence(); } catch { /* The next tick tries again. */ }
    const at = this.now(), slot = nightSlot(this.time(), at);
    if (!slot || at < Date.parse(slot.scheduledAt) || at - Date.parse(slot.scheduledAt) > NIGHT_BLOCK_CATCH_UP_MS) return null;
    if (!this.store.claimRun(slot.day, slot.scheduledAt)) return null;
    try {
      const inputs = await this.options.inputs(slot.day), cap = this.store.cap(slot.day);
      const payload = boundPayload({ day: slot.day, cap, artifacts: inputs.artifacts, records: inputs.records, observations: inputs.observations,
        omitted: { artifacts: 0, records: 0, observations: 0 }, unavailable: inputs.unavailable, instruction: nightInstruction(slot.day, cap) });
      const db = this.store.db;
      db.exec('BEGIN IMMEDIATE');
      try {
        const event = enqueuePersonalEventInTransaction(db, 'tutor', { type: 'night-block', source: 'night-block', key: `night-block:${slot.day}`, payload: payload as unknown as Record<string, unknown> }, new Date(this.now()).toISOString());
        this.store.recordQueued(slot.day, event.id, inputs.unavailable);
        db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
      this.options.notify?.();
    } catch (error) {
      this.store.recordFailed(slot.day, error instanceof PersonalAgentError ? error.code : 'NIGHT_BLOCK_QUEUE_FAILED');
    }
    return this.store.run(slot.day);
  }
}
