import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { sharedThreadEntries, threadChatText, type ThreadChatPreview, type ThreadChatReceipt } from '../shared/comment-threads';
import type { PageNote } from '../shared/page-notes';
import { PageNotes, PageNotesError } from './page-notes';
import type { TranscriptMessage } from '../shared/contracts';

const hash = (input: unknown) => createHash('sha256').update(JSON.stringify(input)).digest('hex');
export const ThreadChatSendSchema = z.object({
  requestId: z.string().uuid(), expectedRevision: z.string().regex(/^[a-f0-9]{64}$/), continuation: z.string().max(8000),
}).strict();
interface ChatPlace { title: string; section: string; target: ThreadChatPreview['target'] }
interface SavedSend { fingerprint: string; preview: ThreadChatPreview; continuation: string; receipt: ThreadChatReceipt | null }

/** Preparing a draft reads only. Only Send freezes a packet and calls the existing native chat queue. */
export class CommentChat {
  private running = new Map<string, { fingerprint: string; promise: Promise<ThreadChatReceipt> }>();
  constructor(private db: DatabaseSync, private notes: PageNotes, private deps: {
    place: (root: PageNote, entries: PageNote[]) => Promise<ChatPlace>;
    send: (target: string, input: { requestId: string; text: string; fromNote: ThreadChatPreview['fromNote'] }) => Promise<{ turnId?: string }>;
  }) {
    db.exec(`CREATE TABLE IF NOT EXISTS note_chat_sends(id TEXT PRIMARY KEY,payload TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS note_chat_target ON note_chat_sends(json_extract(payload,'$.preview.target.sessionId'));
      CREATE INDEX IF NOT EXISTS note_chat_turn ON note_chat_sends(json_extract(payload,'$.receipt.turnId'));`);
  }
  async preview(id: string): Promise<ThreadChatPreview> {
    const thread = this.notes.thread(id), root = thread[0];
    const entries = sharedThreadEntries(thread);
    if (!entries.length) throw new PageNotesError('NOTE_CHAT_KEPT', 409);
    const place = await this.deps.place(root, entries);
    const context = { fromNote: { pageId: root.pageId, noteId: root.id, ...(root.store === 'page' ? {} : { store: root.store }) },
      ...place, pageVersion: root.pageVersion, entries };
    return { ...context, revision: hash(context), text: threadChatText(context) };
  }
  receipt(id: string): ThreadChatReceipt | null {
    const root = this.notes.thread(id)[0], turn = root.continuedInChat?.turnId;
    if (!turn) return null;
    const row = this.db.prepare("SELECT payload FROM note_chat_sends WHERE json_extract(payload,'$.receipt.turnId')=? LIMIT 1").get(turn) as { payload: string } | undefined;
    return row ? (JSON.parse(row.payload) as SavedSend).receipt : null;
  }
  /** Match only this session's accepted, exact packet. Native history keeps its own message IDs and authors. */
  decorate(sessionId: string, messages: TranscriptMessage[]): TranscriptMessage[] {
    const sends = (this.db.prepare("SELECT payload FROM note_chat_sends WHERE json_extract(payload,'$.preview.target.sessionId')=?").all(sessionId) as { payload: string }[])
      .map(row => JSON.parse(row.payload) as SavedSend).filter(send => send.receipt);
    return messages.map(message => {
      if (message.role !== 'user') return message;
      const send = sends.find(send => message.text.trim() === (send.preview.text + send.continuation).trim());
      return send?.receipt ? { ...message, fromNote: send.preview.fromNote, chatTurnId: send.receipt.turnId } : message;
    });
  }
  private saved(id: string): SavedSend | null {
    const row = this.db.prepare('SELECT payload FROM note_chat_sends WHERE id=?').get(id) as { payload: string } | undefined;
    return row ? JSON.parse(row.payload) : null;
  }
  send(id: string, raw: unknown): Promise<ThreadChatReceipt> {
    const input = ThreadChatSendSchema.parse(raw);
    const fingerprint = hash([id, input]);
    const saved = this.saved(input.requestId);
    if (saved && saved.fingerprint !== fingerprint) throw new PageNotesError('NOTE_REQUEST_CONFLICT');
    // The comment's request can never become a chat request, including a reply's identity.
    if (this.db.prepare('SELECT 1 FROM page_notes WHERE id=?').get(input.requestId)) throw new PageNotesError('NOTE_REQUEST_CONFLICT');
    const active = this.running.get(input.requestId);
    if (active) {
      if (active.fingerprint !== fingerprint) throw new PageNotesError('NOTE_REQUEST_CONFLICT');
      return active.promise;
    }
    const operation = this.deliver(id, input, fingerprint).finally(() => this.running.delete(input.requestId));
    this.running.set(input.requestId, { fingerprint, promise: operation });
    return operation;
  }
  private async deliver(id: string, input: z.infer<typeof ThreadChatSendSchema>, fingerprint: string): Promise<ThreadChatReceipt> {
    let saved = this.saved(input.requestId);
    if (saved?.receipt) return saved.receipt;
    if (!saved) {
      const preview = await this.preview(id);
      if (preview.revision !== input.expectedRevision) throw new PageNotesError('NOTE_CHAT_CHANGED');
      saved = { fingerprint, preview, continuation: input.continuation, receipt: null };
      this.db.prepare('INSERT INTO note_chat_sends VALUES(?,?)').run(input.requestId, JSON.stringify(saved));
    }
    // A retry reuses these exact bytes and this target, even if new comments have arrived meanwhile.
    const accepted = await this.deps.send(saved.preview.target.sessionId, {
      requestId: input.requestId, text: saved.preview.text + saved.continuation, fromNote: saved.preview.fromNote,
    });
    if (!accepted.turnId) throw new PageNotesError('NOTE_CHAT_UNCONFIRMED');
    const receipt: ThreadChatReceipt = { fromNote: saved.preview.fromNote, turnId: accepted.turnId,
      at: new Date().toISOString(), sessionId: saved.preview.target.sessionId,
      url: `/agents/${encodeURIComponent(saved.preview.target.sessionId)}#turn-${accepted.turnId}` };
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.notes.continueInChat(saved.preview.fromNote.noteId, receipt);
      this.db.prepare('UPDATE note_chat_sends SET payload=? WHERE id=?').run(JSON.stringify({ ...saved, receipt }), input.requestId);
      this.db.exec('COMMIT');
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
    return receipt;
  }
}
