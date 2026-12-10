import { boardTimezone } from '../shared/board-settings';
import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type { CompanionProvider } from '../shared/companion';
import type { ModelEffort, ModelId } from '../shared/model-settings';
import { NOTE_TEXT_MAX, NOTES_PER_CONSOLIDATION_MAX, type Note, type NoteConsolidation, type NoteConsolidationReceipt, type NotesSnapshot } from '../shared/notes';
import { ModelEffortSchema, ModelIdSchema } from './model-settings';

export class NotesError extends Error {
  constructor(readonly code: string, readonly status: 400 | 404 | 409 = 409) { super(code); }
}

const text = z.string().max(NOTE_TEXT_MAX);
const revision = z.number().int().positive();
export const NoteCreateSchema = z.object({ requestId: z.string().uuid(), text }).strict();
export const NoteUpdateSchema = z.object({ expectedRevision: revision, text }).strict();
export const NoteDeleteSchema = z.object({ expectedRevision: revision }).strict();
export const NoteConsolidateSchema = z.object({
  requestId: z.string().uuid(),
  notes: z.array(z.object({ id: z.string().uuid(), revision }).strict()).min(1).max(NOTES_PER_CONSOLIDATION_MAX),
  provider: z.enum(['claude', 'codex']),
  model: ModelIdSchema.optional(),
  effort: ModelEffortSchema.optional(),
}).strict();

/** The assistant's message limit (server/app.ts companionInput). */
const MESSAGE_MAX = 12_000;
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

type NoteRow = { id: string; text: string; created_at: string; updated_at: string; revision: number; consolidated_revision: number | null; consolidation_id: string | null };
type ConsolidationRow = { id: string; input_hash: string; notes: string; previous: string; provider: CompanionProvider; model: string | null; conversation_id: string | null; turn_id: string | null; created_at: string };
type Previous = { id: string; consolidatedRevision: number | null; consolidationId: string | null };

/** Starts the assistant conversation. Idempotent by request ID, like the companion route. */
export type StartConversation = (input: { requestId: string; provider: CompanionProvider; text: string; model?: ModelId; effort?: ModelEffort }) =>
  { conversation: { id: string }; turn: { id: string } };

export class NotesStore {
  constructor(readonly db: DatabaseSync, readonly clock: () => Date = () => new Date(), private onSaved: (note: Note) => void = () => undefined) {
    db.exec(`CREATE TABLE IF NOT EXISTS board_notes(id TEXT PRIMARY KEY,text TEXT NOT NULL,created_at TEXT NOT NULL,updated_at TEXT NOT NULL,revision INTEGER NOT NULL,consolidated_revision INTEGER,consolidation_id TEXT);
      CREATE TABLE IF NOT EXISTS board_note_requests(id TEXT PRIMARY KEY,input_hash TEXT NOT NULL,note_id TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS board_note_consolidations(id TEXT PRIMARY KEY,input_hash TEXT NOT NULL,notes TEXT NOT NULL,previous TEXT NOT NULL,provider TEXT NOT NULL,model TEXT,conversation_id TEXT,turn_id TEXT,created_at TEXT NOT NULL);`);
  }
  private transaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try { const result = fn(); this.db.exec('COMMIT'); return result; } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  private row(id: string): NoteRow {
    const row = this.db.prepare('SELECT * FROM board_notes WHERE id=?').get(id) as NoteRow | undefined;
    if (!row) throw new NotesError('NOTE_NOT_FOUND', 404);
    return row;
  }
  private note(row: NoteRow): Note {
    return { id: row.id, text: row.text, createdAt: row.created_at, updatedAt: row.updated_at, revision: row.revision, consolidatedRevision: row.consolidated_revision, consolidationId: row.consolidation_id };
  }
  private consolidationRow(id: string) { return this.db.prepare('SELECT * FROM board_note_consolidations WHERE id=?').get(id) as ConsolidationRow | undefined; }
  private consolidation(row: ConsolidationRow): NoteConsolidation {
    return { id: row.id, notes: JSON.parse(row.notes), provider: row.provider, model: row.model as ModelId | null, conversationId: row.conversation_id, turnId: row.turn_id, createdAt: row.created_at };
  }
  snapshot(): NotesSnapshot {
    return {
      notes: (this.db.prepare('SELECT * FROM board_notes ORDER BY updated_at DESC,rowid DESC').all() as NoteRow[]).map(row => this.note(row)),
      consolidations: (this.db.prepare('SELECT * FROM board_note_consolidations ORDER BY created_at DESC,rowid DESC').all() as ConsolidationRow[]).map(row => this.consolidation(row)),
    };
  }
  create(raw: unknown): Note {
    const input = NoteCreateSchema.parse(raw), inputHash = hash(input.text);
    return this.transaction(() => {
      const prior = this.db.prepare('SELECT input_hash,note_id FROM board_note_requests WHERE id=?').get(input.requestId) as { input_hash: string; note_id: string } | undefined;
      if (prior) {
        if (prior.input_hash !== inputHash) throw new NotesError('NOTE_REQUEST_CONFLICT');
        return this.note(this.row(prior.note_id));
      }
      const id = randomUUID(), now = this.clock().toISOString();
      this.db.prepare('INSERT INTO board_notes VALUES(?,?,?,?,?,NULL,NULL)').run(id, input.text, now, now, 1);
      this.db.prepare('INSERT INTO board_note_requests VALUES(?,?,?)').run(input.requestId, inputHash, id);
      const note = this.note(this.row(id)); this.onSaved(note); return note;
    });
  }
  /** Saves the text Owner typed on top of the revision he was editing. */
  update(id: string, raw: unknown): Note {
    const input = NoteUpdateSchema.parse(raw);
    return this.transaction(() => {
      const row = this.row(id);
      if (row.revision !== input.expectedRevision) throw new NotesError('NOTE_REVISION_CONFLICT');
      if (row.text === input.text) return this.note(row);
      this.db.prepare('UPDATE board_notes SET text=?,updated_at=?,revision=revision+1 WHERE id=?').run(input.text, this.clock().toISOString(), id);
      const note = this.note(this.row(id)); this.onSaved(note); return note;
    });
  }
  remove(id: string, raw: unknown): { id: string; deleted: true } {
    const input = NoteDeleteSchema.parse(raw);
    return this.transaction(() => {
      const row = this.db.prepare('SELECT revision FROM board_notes WHERE id=?').get(id) as { revision: number } | undefined;
      if (!row) return { id, deleted: true as const };
      if (row.revision !== input.expectedRevision) throw new NotesError('NOTE_REVISION_CONFLICT');
      this.db.prepare('DELETE FROM board_notes WHERE id=?').run(id);
      return { id, deleted: true as const };
    });
  }

  /**
   * Sends exactly the notes Owner displayed, at their displayed revisions.
   * They are marked sent before the conversation starts, so a second click
   * cannot send the same revisions twice; a failed start restores them.
   */
  consolidate(raw: unknown, start: StartConversation): NoteConsolidationReceipt {
    const input = NoteConsolidateSchema.parse(raw);
    const inputHash = hash({ notes: input.notes, provider: input.provider, model: input.model ?? null, effort: input.effort ?? null });
    const claimed = this.transaction(() => {
      const prior = this.consolidationRow(input.requestId);
      if (prior) {
        if (prior.input_hash !== inputHash) throw new NotesError('NOTE_REQUEST_CONFLICT');
        return { row: prior, fresh: false, rows: undefined as NoteRow[] | undefined };
      }
      if (new Set(input.notes.map(n => n.id)).size !== input.notes.length) throw new NotesError('NOTE_DUPLICATE', 400);
      const rows = input.notes.map(expected => {
        const row = this.row(expected.id);
        if (row.revision !== expected.revision) throw new NotesError('NOTE_REVISION_CONFLICT');
        if (row.consolidated_revision === row.revision) throw new NotesError('NOTE_ALREADY_SENT');
        if (!row.text.trim()) throw new NotesError('NOTE_EMPTY', 400);
        return row;
      }).sort((a, b) => a.created_at.localeCompare(b.created_at));
      const sent = rows.map(row => ({ id: row.id, revision: row.revision }));
      const previous: Previous[] = rows.map(row => ({ id: row.id, consolidatedRevision: row.consolidated_revision, consolidationId: row.consolidation_id }));
      this.db.prepare('INSERT INTO board_note_consolidations VALUES(?,?,?,?,?,?,NULL,NULL,?)').run(input.requestId, inputHash, JSON.stringify(sent), JSON.stringify(previous), input.provider, input.model ?? null, this.clock().toISOString());
      const mark = this.db.prepare('UPDATE board_notes SET consolidated_revision=?,consolidation_id=? WHERE id=?');
      for (const row of rows) mark.run(row.revision, input.requestId, row.id);
      return { row: this.consolidationRow(input.requestId)!, fresh: true, rows };
    });
    if (claimed.row.conversation_id) return { consolidation: this.consolidation(claimed.row), replayed: true };

    let started: ReturnType<StartConversation>;
    try {
      // A retry after an interrupted start resends the stored text only if no note changed since.
      const rows = claimed.rows ?? this.sentRows(claimed.row);
      const message = consolidationMessage(rows);
      if (message.length > MESSAGE_MAX) throw new NotesError('NOTES_TOO_LONG', 400);
      started = start({ requestId: input.requestId, provider: input.provider, text: message, ...(input.model ? { model: input.model } : {}), ...(input.effort ? { effort: input.effort } : {}) });
    } catch (error) {
      if (claimed.fresh) this.release(claimed.row);
      throw error;
    }
    this.db.prepare('UPDATE board_note_consolidations SET conversation_id=?,turn_id=? WHERE id=?').run(started.conversation.id, started.turn.id, input.requestId);
    return { consolidation: this.consolidation(this.consolidationRow(input.requestId)!), replayed: !claimed.fresh };
  }
  private sentRows(row: ConsolidationRow): NoteRow[] {
    return (JSON.parse(row.notes) as { id: string; revision: number }[]).map(sent => {
      const note = this.row(sent.id);
      if (note.revision !== sent.revision) throw new NotesError('NOTE_REVISION_CONFLICT');
      return note;
    });
  }
  private release(row: ConsolidationRow) {
    this.transaction(() => {
      const restore = this.db.prepare('UPDATE board_notes SET consolidated_revision=?,consolidation_id=? WHERE id=? AND consolidation_id=?');
      for (const previous of JSON.parse(row.previous) as Previous[]) restore.run(previous.consolidatedRevision, previous.consolidationId, previous.id, row.id);
      this.db.prepare('DELETE FROM board_note_consolidations WHERE id=?').run(row.id);
    });
  }
}

const stamp = () => new Intl.DateTimeFormat('fr-FR', { timeZone: boardTimezone(), weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });

/** Owner's message to the assistant: a fixed request, then his notes verbatim, oldest first. */
export function consolidationMessage(notes: { text: string; created_at: string; updated_at: string; consolidated_revision: number | null }[]): string {
  const body = notes.map((note, index) => {
    const when = `écrite le ${stamp().format(new Date(note.created_at))}${note.updated_at !== note.created_at ? `, modifiée le ${stamp().format(new Date(note.updated_at))}` : ''}`;
    const again = note.consolidated_revision !== null ? ' · déjà envoyée une fois, version modifiée' : '';
    return `--- Note ${index + 1} · ${when}${again}\n${note.text.trim()}`;
  }).join('\n\n');
  return [
    `Consolide mes ${notes.length} note${notes.length > 1 ? 's' : ''} ci-dessous, écrites dans La Régie.`,
    '',
    '1. Regroupe les idées proches et résume chaque groupe en une phrase.',
    '2. Pour chaque date, échéance ou action à planifier que j\'ai écrite, propose-la dans mon calendrier avec calendar_propose. Ce sont des propositions : je les validerai. Une date relative se lit par rapport au moment où la note a été écrite. N\'invente aucune date : si une idée mérite un créneau sans date, demande-moi lequel.',
    '3. Challenge les idées les plus fragiles : hypothèse non vérifiée, coût caché, alternative plus simple. Une ou deux questions précises par idée, pas plus.',
    '4. Termine par la première chose que tu ferais cette semaine.',
    '',
    body,
  ].join('\n');
}
