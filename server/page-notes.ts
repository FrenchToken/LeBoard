import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import {
  AGENT_NOTE_KINDS, FEEDBACK_REASONS, FEEDBACK_WORKING_TEXT_MAX, OUTPUT_KINDS, NOTE_CONTEXT, NOTE_EXACT_MAX, NOTE_STORES, NOTE_TEXT_MAX, foldText,
  type ContinuedInChat, type NoteAnchor, type NoteAuthor, type NoteDelivery, type NoteImport, type NoteOwner, type NoteStore, type PageAgentMode, type PageNote, type PageNoteKind,
  isOpenFeedback, CHANGE_OLD_HTML_MAX, CHANGE_OLD_TEXT_MAX, type FeedbackKindCount, type NoteChange, type NoteFeedback, type OutputKind,
} from '../shared/page-notes';

/*
 * The notes on Artifacts pages and Library documents (shared/page-notes.ts).
 * One row per note, keyed by its store and its page or document id; a reply
 * points to its thread's first note. An edit keeps the earlier text in
 * `versions`; nothing is deleted. Owner writes through the Board UI, agents
 * through board_page_notes, which stamps their session as the author.
 */

export class PageNotesError extends Error {
  /** `sentence`: when given, the refusal body carries it as `error` (the code stays the same). */
  constructor(readonly code: string, readonly status: 400 | 403 | 404 | 409 = 409, readonly sentence?: string) { super(code); }
}

const SelectorSchema = z.object({
  exact: z.string().min(1).max(NOTE_EXACT_MAX),
  prefix: z.string().max(NOTE_CONTEXT * 2).optional(),
  suffix: z.string().max(NOTE_CONTEXT * 2).optional(),
  start: z.number().int().nonnegative().optional(),
  end: z.number().int().nonnegative().optional(),
}).strict();
export const VideoAnchorSchema = z.object({
  blockId: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/), src: z.string().min(1).max(1000),
  time: z.number().finite().nonnegative(), duration: z.number().finite().positive().optional(),
  frame: z.string().max(350_000).regex(/^data:image\/(?:jpeg|png);base64,[A-Za-z0-9+/]+={0,2}$/).nullable().optional(),
  beat: z.object({ id: z.string(), chapter: z.string().nullable(), start: z.number(), speech_end: z.number(), end: z.number() }).nullable().optional(),
  captions: z.object({ before: z.array(z.object({ start: z.number(), end: z.number(), text: z.string() })), current: z.array(z.object({ start: z.number(), end: z.number(), text: z.string() })), after: z.array(z.object({ start: z.number(), end: z.number(), text: z.string() })) }).optional(),
  scene: z.object({ id: z.string(), title: z.string() }).nullable().optional(), correctionRound: z.number().int().positive().optional(),
}).strict();
/** #483: a figure, image, table or slide as the anchor (shared/page-notes.ts FigureAnchor). */
export const FigureAnchorSchema = z.object({
  id: z.string().min(1).max(200).nullable(), index: z.number().int().nonnegative().max(10_000), hash: z.string().regex(/^[a-z0-9]{1,16}$/),
  tag: z.string().regex(/^[a-z][a-z0-9-]{0,31}$/), label: z.string().max(200).nullable(),
  // #538: a label or a number inside the figure, and the figure's state.
  part: z.object({ text: z.string().min(1).max(NOTE_EXACT_MAX), prefix: z.string().max(NOTE_CONTEXT * 2), suffix: z.string().max(NOTE_CONTEXT * 2), start: z.number().int().nonnegative().optional() }).strict().nullable().optional(),
  state: z.string().max(80).nullable().optional(),
}).strict();
const AnchorSchema = z.union([z.object({ selector: SelectorSchema }).strict(), z.object({ video: VideoAnchorSchema }).strict(), z.object({ figure: FigureAnchorSchema }).strict()]);
const text = z.string().max(NOTE_TEXT_MAX);

export const NoteCreateSchema = z.object({
  requestId: z.string().uuid(),
  pageVersion: z.number().int().positive(),
  kind: z.enum(['highlight', 'comment', 'ask', 'reply', 'feedback', ...AGENT_NOTE_KINDS]),
  text,
  /** #483: kind feedback only: the short reasons he clicked. */
  reasons: z.array(z.enum(FEEDBACK_REASONS)).max(FEEDBACK_REASONS.length).optional(),
  anchor: AnchorSchema.nullable().optional(),
  replyTo: z.string().uuid().nullable().optional(),
  askAgent: z.boolean().optional(),
  /** #724: per-page agent target override persisted for this page ('page-agent' default vs 'creator'). */
  agentTarget: z.enum(['page-agent', 'creator']).optional(),
  /** Optional provider/model override when dispatching to a page agent (strictly validated). */
  provider: z.string().trim().min(1).max(64).regex(/^[a-zA-Z0-9._:-]+$/).optional(),
  model: z.string().trim().min(1).max(160).regex(/^[a-zA-Z0-9._:/-]+$/).optional(),
  /** #491: « Change it now »: a comment that asks the page's agent to change the passage or figure. Implies askAgent. */
  change: z.object({ requested: z.literal(true) }).strict().optional(),
  links: z.array(z.string().url().max(2000)).max(10).optional(),
}).strict();
/** A note on a Library document: on the exact revision he reads, which the server turns into its place in the list. */
export const DocumentNoteSchema = NoteCreateSchema.omit({ pageVersion: true }).extend({ revision: z.string().regex(/^[a-f0-9]{64}$/) }).strict();
export const PageAgentModeSchema = z.object({ mode: z.enum(['page-agent', 'creator']) }).strict();
export const NoteEditSchema = z.object({ text }).strict();
export const NoteStatusSchema = z.object({ status: z.enum(['open', 'resolved']) }).strict();
/** #483: the owner of the skill settles a feedback: the rule and file it changed, or no change with its reason. */
export const FeedbackSettleSchema = z.discriminatedUnion('outcome', [
  z.object({ outcome: z.literal('changed'), text: z.string().trim().min(1).max(2000), rule: z.string().trim().min(1).max(400), file: z.string().trim().min(1).max(400) }).strict(),
  z.object({ outcome: z.literal('no-change'), text: z.string().trim().min(1).max(2000) }).strict(),
]);
const hex64 = z.string().regex(/^[a-f0-9]{64}$/);
/**
 * #491: the page's agent settles a change request. `changed`: the page was republished; a page needs `toVersion`, a document
 * `toRevision`; the Board checks the version exists and is newer than the one he asked on. `newQuote` or `newFigure` say where
 * the changed passage is now. `declined`: `reason` is required and shows under his words.
 */
export const ChangeSettleSchema = z.discriminatedUnion('outcome', [
  z.object({ outcome: z.literal('changed'), toVersion: z.number().int().positive().optional(), toRevision: hex64.optional(),
    newQuote: SelectorSchema.pick({ exact: true, prefix: true, suffix: true }).optional(), newFigure: FigureAnchorSchema.optional() }).strict(),
  z.object({ outcome: z.literal('declined'), reason: z.string().trim().min(1).max(500) }).strict(),
]);
export type ChangeSettle = z.infer<typeof ChangeSettleSchema>;
/** What the Board read of the old passage when he asked, kept in the thread (server/service.ts oldPassage). */
export interface ChangeSeed { fromRevision: string | null; oldText: string | null; oldHtml: string | null }
/** The checked result of a settle: the version the agent published, as the Board numbers it. */
export interface ChangeTarget { toVersion: number; toRevision: string | null }

/** #483: what the Board knows of the page when he gives feedback: its output kind and the agent that made it. */
export interface FeedbackMeta { outputKind: OutputKind; madeBy: string | null; owner: NoteFeedback['owner'] }

type Row = {
  id: string; page_id: string; page_version: number; anchor: string | null; kind: string; text: string; author: string;
  created_at: string; reply_to: string | null; status: string; ask_agent: number; delivery: string | null; versions: string; links: string; input_hash: string;
  store: string; revision: string | null; asked_at: string | null; send_attempt: string | null; continued_in_chat: string | null;
  feedback: string | null; change: string | null; promoted_ask: number;
  author_model: string | null; author_provider: string | null;
};
/** Where a note is: its store, and for a document the exact revision it was written on. */
export interface NotePlace { store: NoteStore; revision: string | null }
const PAGE_PLACE: NotePlace = { store: 'page', revision: null };
/** Written before transport admission. Recovery keeps the exact destination, message and human action. */
export interface NoteSendAttempt { to: string; via: NonNullable<NoteDelivery['via']>; owner: NoteOwner | null; text: string; humanAt: string; modelSelection?: { provider: string; instanceId?: string | null; model: string } | null }

/** A stable note id for an imported annotation: a name-based UUID (version 5 layout) of the source and annotation ids. */
export function importedNoteId(sourceId: string, annotationId: string): string {
  const hex = createHash('sha256').update(`source-annotation\u0000${sourceId}\u0000${annotationId}`).digest('hex').slice(0, 32).split('');
  hex[12] = '5';
  hex[16] = ((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
  const h = hex.join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

const sameAuthor = (a: NoteAuthor, b: NoteAuthor) => a.kind === b.kind && (a.kind === 'owner' || (b.kind === 'agent' && a.sessionId === b.sessionId));

/** #491: a change request that stays `working` this long with no settle may be claimed by another handler. */
export const CHANGE_CLAIM_STALE_MS = 30 * 60_000;

/** The one sentence an agent gets when it replies to a feedback (the code stays NOTE_REPLY_TARGET_INVALID). */
export const FEEDBACK_NO_REPLY = 'A feedback takes no reply: claim it with action working (one line of text), then settle it.';

export class PageNotes {
  constructor(private db: DatabaseSync, private now: () => string = () => new Date().toISOString()) {
    db.exec(`CREATE TABLE IF NOT EXISTS page_notes(id TEXT PRIMARY KEY,page_id TEXT NOT NULL,page_version INTEGER NOT NULL,anchor TEXT,kind TEXT NOT NULL,text TEXT NOT NULL,author TEXT NOT NULL,
      created_at TEXT NOT NULL,reply_to TEXT,status TEXT NOT NULL,ask_agent INTEGER NOT NULL,delivery TEXT,versions TEXT NOT NULL,links TEXT NOT NULL,input_hash TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS page_notes_page ON page_notes(page_id,created_at);`);
    // Notes on documents (05/11): the store keeps a document id apart from a page id; older rows are on pages.
    const columns = new Set((db.prepare('PRAGMA table_info(page_notes)').all() as { name: string }[]).map(column => column.name));
    if (!columns.has('store')) db.exec("ALTER TABLE page_notes ADD COLUMN store TEXT NOT NULL DEFAULT 'page'");
    if (!columns.has('revision')) db.exec('ALTER TABLE page_notes ADD COLUMN revision TEXT');
    if (!columns.has('asked_at')) db.exec('ALTER TABLE page_notes ADD COLUMN asked_at TEXT');
    if (!columns.has('send_attempt')) db.exec('ALTER TABLE page_notes ADD COLUMN send_attempt TEXT');
    if (!columns.has('continued_in_chat')) db.exec('ALTER TABLE page_notes ADD COLUMN continued_in_chat TEXT');
    // #483: his feedback on how an output was made (reasons, output kind, maker, settle). Null on every other note.
    if (!columns.has('feedback')) db.exec('ALTER TABLE page_notes ADD COLUMN feedback TEXT');
    if (!columns.has('promoted_ask')) db.exec('ALTER TABLE page_notes ADD COLUMN promoted_ask INTEGER NOT NULL DEFAULT 0');
    // #491: « Change it now » (state, versions, the old passage). Null on every other note.
    if (!columns.has('change')) db.exec('ALTER TABLE page_notes ADD COLUMN change TEXT');
    if (!columns.has('author_model')) db.exec('ALTER TABLE page_notes ADD COLUMN author_model TEXT');
    if (!columns.has('author_provider')) db.exec('ALTER TABLE page_notes ADD COLUMN author_provider TEXT');
    db.exec('CREATE INDEX IF NOT EXISTS page_notes_place ON page_notes(store,page_id,created_at); CREATE TABLE IF NOT EXISTS note_batch_claims(note_id TEXT PRIMARY KEY,batch_id TEXT NOT NULL)');
    // His annotations the Tutor entered for him on a raw source (annotations.json, 7/11): one row per annotation, imported once.
    db.exec(`CREATE TABLE IF NOT EXISTS source_annotation_imports(source_id TEXT NOT NULL,annotation_id TEXT NOT NULL,note_id TEXT NOT NULL,
      input_hash TEXT NOT NULL,text TEXT NOT NULL,detail TEXT NOT NULL,imported_at TEXT NOT NULL,PRIMARY KEY(source_id,annotation_id))`);
    // #724: per-page comment/Ask agent preference ('page-agent' default vs 'creator'), the pinned T3 thread id, its bound provider session id, and its secret binding token.
    db.exec(`CREATE TABLE IF NOT EXISTS page_note_agents(store TEXT NOT NULL,page_id TEXT NOT NULL,mode TEXT NOT NULL DEFAULT 'page-agent',session_id TEXT,agent_session_id TEXT,claim_token TEXT,updated_at TEXT NOT NULL,PRIMARY KEY(store,page_id))`);
    const agentColumns = new Set((db.prepare('PRAGMA table_info(page_note_agents)').all() as { name: string }[]).map(column => column.name));
    if (!agentColumns.has('agent_session_id')) db.exec('ALTER TABLE page_note_agents ADD COLUMN agent_session_id TEXT');
    if (!agentColumns.has('claim_token')) db.exec('ALTER TABLE page_note_agents ADD COLUMN claim_token TEXT');
    if (!agentColumns.has('provider')) db.exec('ALTER TABLE page_note_agents ADD COLUMN provider TEXT');
    if (!agentColumns.has('model')) db.exec('ALTER TABLE page_note_agents ADD COLUMN model TEXT');
  }
  getPageAgent(store: NoteStore, pageId: string): { mode: PageAgentMode; sessionId: string | null; agentSessionId: string | null; claimToken: string | null; provider: string | null; model: string | null; explicit: boolean } {
    const row = this.db.prepare('SELECT mode,session_id,agent_session_id,claim_token,provider,model FROM page_note_agents WHERE store=? AND page_id=?').get(store, pageId) as { mode: string; session_id: string | null; agent_session_id: string | null; claim_token: string | null; provider: string | null; model: string | null } | undefined;
    if (!row) return { mode: 'page-agent', sessionId: null, agentSessionId: null, claimToken: null, provider: null, model: null, explicit: false };
    return { mode: row.mode === 'creator' ? 'creator' : 'page-agent', sessionId: row.session_id ?? null, agentSessionId: row.agent_session_id ?? null, claimToken: row.claim_token ?? null, provider: row.provider ?? null, model: row.model ?? null, explicit: true };
  }
  setPageAgentModel(store: NoteStore, pageId: string, provider: string | null, model: string | null): void {
    const existing = this.getPageAgent(store, pageId);
    const at = this.now();
    this.db.prepare('INSERT INTO page_note_agents(store,page_id,mode,session_id,agent_session_id,claim_token,provider,model,updated_at) VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(store,page_id) DO UPDATE SET provider=excluded.provider,model=excluded.model,updated_at=excluded.updated_at')
      .run(store, pageId, existing.mode, existing.sessionId, existing.agentSessionId, existing.claimToken, provider, model, at);
  }
  setPageAgentMode(store: NoteStore, pageId: string, mode: PageAgentMode): { mode: PageAgentMode; sessionId: string | null } {
    const existing = this.getPageAgent(store, pageId);
    const at = this.now();
    this.db.prepare('INSERT INTO page_note_agents(store,page_id,mode,session_id,agent_session_id,claim_token,updated_at) VALUES(?,?,?,?,?,?,?) ON CONFLICT(store,page_id) DO UPDATE SET mode=excluded.mode,updated_at=excluded.updated_at')
      .run(store, pageId, mode, existing.sessionId, existing.agentSessionId, existing.claimToken, at);
    return { mode, sessionId: existing.sessionId };
  }
  setPageAgentSession(store: NoteStore, pageId: string, sessionId: string, claimToken?: string): string {
    const existing = this.getPageAgent(store, pageId);
    const at = this.now();
    const same = existing.sessionId === sessionId;
    const keepBound = same ? existing.agentSessionId : null;
    const token = claimToken ?? (same && existing.claimToken ? existing.claimToken : randomBytes(16).toString('hex'));
    this.db.prepare('INSERT INTO page_note_agents(store,page_id,mode,session_id,agent_session_id,claim_token,updated_at) VALUES(?,?,?,?,?,?,?) ON CONFLICT(store,page_id) DO UPDATE SET session_id=excluded.session_id,agent_session_id=excluded.agent_session_id,claim_token=excluded.claim_token,updated_at=excluded.updated_at')
      .run(store, pageId, existing.mode, sessionId, keepBound, token, at);
    return token;
  }
  /** Bind the underlying provider session to a dedicated page-agent row ONLY when the caller proves it holds that page's secret claim token. */
  bindPageAgentByToken(token: string, agentSessionId: string): boolean {
    const rows = this.db.prepare('SELECT store,page_id,agent_session_id,claim_token FROM page_note_agents WHERE session_id IS NOT NULL AND claim_token IS NOT NULL').all() as { store: string; page_id: string; agent_session_id: string | null; claim_token: string }[];
    const candidate = Buffer.from(token, 'utf8');
    for (const row of rows) {
      const expected = Buffer.from(row.claim_token, 'utf8');
      if (candidate.length !== expected.length || !timingSafeEqual(candidate, expected)) continue;
      if (row.agent_session_id && row.agent_session_id !== agentSessionId) return false;
      if (!row.agent_session_id) {
        this.db.prepare('UPDATE page_note_agents SET agent_session_id=?,updated_at=? WHERE store=? AND page_id=? AND agent_session_id IS NULL')
          .run(agentSessionId, this.now(), row.store, row.page_id);
      }
      return true;
    }
    return false;
  }
  clearPageAgentSession(store: NoteStore, pageId: string): void {
    const at = this.now();
    this.db.prepare('UPDATE page_note_agents SET session_id=NULL,agent_session_id=NULL,claim_token=NULL,updated_at=? WHERE store=? AND page_id=?')
      .run(at, store, pageId);
  }
  private note(row: Row): PageNote {
    return {
      id: row.id, pageId: row.page_id, store: row.store === 'note' ? 'note' : row.store === 'artifact' ? 'artifact' : row.store === 'source' ? 'source' : 'page', pageVersion: row.page_version, revision: row.revision ?? null, anchor: row.anchor ? JSON.parse(row.anchor) : null, kind: row.reply_to && row.kind === 'ask' ? 'reply' : row.kind as PageNoteKind,
      text: row.text, author: JSON.parse(row.author), createdAt: row.created_at, replyTo: row.reply_to, status: row.status as PageNote['status'],
      batchId: (this.db.prepare('SELECT batch_id FROM note_batch_claims WHERE note_id=?').get(row.id) as {batch_id:string}|undefined)?.batch_id??null,
      continuedInChat: row.continued_in_chat ? JSON.parse(row.continued_in_chat) : null,
      askAgent: row.ask_agent === 1, askedAt: row.asked_at ?? (row.ask_agent === 1 ? row.created_at : null), delivery: row.delivery ? JSON.parse(row.delivery) : null, versions: JSON.parse(row.versions), links: JSON.parse(row.links),
      ...(row.promoted_ask ? { promotedAsk: true as const } : {}),
      ...(row.feedback ? { feedback: JSON.parse(row.feedback) as NoteFeedback } : {}),
      ...(row.change ? { change: JSON.parse(row.change) as NoteChange } : {}),
      ...(row.author_model ? { authorModel: row.author_model } : {}),
      ...(row.author_provider ? { authorProvider: row.author_provider } : {}),
    };
  }
  private row(id: string): Row | undefined { return this.db.prepare('SELECT * FROM page_notes WHERE id=?').get(id) as Row | undefined; }
  get(id: string): PageNote {
    const row = this.row(id);
    if (!row) throw new PageNotesError('NOTE_NOT_FOUND', 404);
    return this.note(row);
  }
  /** True when a note with this id exists (a retried request is not new). */
  has(id: string): boolean { return Boolean(this.row(id)); }
  list(pageId: string, store: NoteStore = 'page'): PageNote[] {
    return (this.db.prepare('SELECT * FROM page_notes WHERE store=? AND page_id=? ORDER BY rowid').all(store, pageId) as Row[]).map(row => this.note(row));
  }
  /** Replies are evidence of an answer. Sending a comment through the outbox is not. */
  answeredComments(since: string, through: string): PageNote[] {
    return (this.db.prepare(`SELECT reply.* FROM page_notes reply JOIN page_notes root ON root.id=reply.reply_to
      WHERE json_extract(reply.author,'$.kind')='agent' AND json_extract(root.author,'$.kind')='owner'
      AND reply.created_at>? AND reply.created_at<=? ORDER BY reply.created_at DESC LIMIT 8`).all(since, through) as Row[])
      .map(row => this.note(row));
  }
  /** Idempotent by requestId: the same request returns the same note; a different one under that id is refused. */
  create(pageId: string, raw: unknown, author: NoteAuthor, place: NotePlace = PAGE_PLACE, meta?: FeedbackMeta, seed?: ChangeSeed, modelMeta?: { provider?: string | null; model?: string | null }): PageNote {
    const parsed = NoteCreateSchema.parse(raw);
    const { agentTarget: _agentTarget, provider: requestedProvider, model: requestedModel, ...input } = parsed;
    // A page's hash stays what it was before documents had notes, so a retried page request still matches.
    const hash = createHash('sha256').update(JSON.stringify(place.store === 'page' ? [pageId, input, author] : [place, pageId, input, author])).digest('hex');
    const existing = this.row(input.requestId);
    if (existing) { if (existing.input_hash !== hash) throw new PageNotesError('NOTE_REQUEST_CONFLICT'); return this.note(existing); }
    const human = author.kind === 'owner';
    if (human ? !['highlight', 'comment', 'ask', 'reply', 'feedback'].includes(input.kind) : input.kind === 'highlight' || input.kind === 'comment' || input.kind === 'ask' || input.kind === 'feedback') throw new PageNotesError('NOTE_KIND_NOT_ALLOWED', 400);
    if ((input.askAgent || input.change) && !human) throw new PageNotesError('NOTE_KIND_NOT_ALLOWED', 400);
    if (input.reasons && input.kind !== 'feedback') throw new PageNotesError('NOTE_KIND_NOT_ALLOWED', 400);
    // #606: a quick Ask is on an agent's page or document, always sent at once, never a reply or a change request; closed, nothing stays.
    if (input.kind === 'ask' && (place.store !== 'page' && place.store !== 'artifact' || input.replyTo || input.change))
      throw new PageNotesError('NOTE_KIND_NOT_ALLOWED', 400);
    // #491: only his comment, with words, on an agent's page or document, and it asks the agent.
    if (input.change && (!human || input.kind !== 'comment' || (place.store !== 'page' && place.store !== 'artifact') || !input.text.trim()))
      throw new PageNotesError('CHANGE_NOT_ALLOWED', 400);
    const askAgent = Boolean(input.askAgent || input.change || input.kind === 'ask');
    let anchor = input.anchor ?? null;
    let storedKind: PageNoteKind = input.kind;
    let feedback: NoteFeedback | null = null;
    if (input.kind === 'feedback') {
      // #483: feedback is on an agent's page or document, never sent, never a reply; a reason or words are needed.
      if (!meta || (place.store !== 'page' && place.store !== 'artifact')) throw new PageNotesError('NOTE_KIND_NOT_ALLOWED', 400);
      if (input.askAgent || input.replyTo) throw new PageNotesError('NOTE_KIND_NOT_ALLOWED', 400);
      const reasons = [...new Set(input.reasons ?? [])];
      if (!reasons.length && !input.text.trim()) throw new PageNotesError('NOTE_TEXT_REQUIRED', 400);
      feedback = { reasons, outputKind: meta.outputKind, madeBy: meta.madeBy, owner: meta.owner, settle: null };
    } else if (input.kind === 'reply') {
      if (!input.replyTo) throw new PageNotesError('NOTE_REPLY_TARGET_REQUIRED', 400);
      const root = this.get(input.replyTo);
      if (root.pageId !== pageId || root.store !== place.store || root.replyTo) throw new PageNotesError('NOTE_REPLY_TARGET_INVALID', 400);
      if (root.kind === 'feedback') throw new PageNotesError('NOTE_REPLY_TARGET_INVALID', 400, FEEDBACK_NO_REPLY);
      if (root.kind === 'ask' && human) {
        if (!input.askAgent || root.status !== 'open' || this.thread(root.id).at(-1)?.author.kind !== 'agent')
          throw new PageNotesError('NOTE_REPLY_TARGET_INVALID', 400);
        // A blocked inline follow-up stays eligible for its own retry, outside the comments outbox.
        storedKind = 'ask';
      }
      if (!input.text.trim()) throw new PageNotesError('NOTE_TEXT_REQUIRED', 400);
      anchor = null;
    } else {
      if (input.replyTo) throw new PageNotesError('NOTE_REPLY_TARGET_INVALID', 400);
      if (input.kind === 'highlight' ? !anchor : !input.text.trim()) throw new PageNotesError(input.kind === 'highlight' ? 'NOTE_ANCHOR_REQUIRED' : 'NOTE_TEXT_REQUIRED', 400);
    }
    if (anchor && 'selector' in anchor) anchor = { selector: { ...anchor.selector, exact: foldText(anchor.selector.exact) } };
    const at = this.now();
    let change: NoteChange | null = null;
    if (input.change) {
      change = { state: 'requested', requestedAt: at, fromVersion: input.pageVersion, fromRevision: place.revision,
        oldText: (seed?.oldText ?? (anchor && 'selector' in anchor ? anchor.selector?.exact : null) ?? null)?.slice(0, CHANGE_OLD_TEXT_MAX) ?? null,
        oldHtml: seed?.oldHtml && seed.oldHtml.length <= CHANGE_OLD_HTML_MAX ? seed.oldHtml : null };
    }
    const authorModel = modelMeta?.model?.trim() || requestedModel || null;
    const authorProvider = modelMeta?.provider?.trim() || requestedProvider || (author.kind === 'agent' ? author.provider : null);
    this.db.prepare(`INSERT INTO page_notes(id,page_id,page_version,anchor,kind,text,author,created_at,reply_to,status,ask_agent,delivery,versions,links,input_hash,store,revision,asked_at,feedback,change,author_model,author_provider)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      input.requestId, pageId, input.pageVersion, anchor ? JSON.stringify(anchor) : null, storedKind, input.text.trim(), JSON.stringify(author),
      at, input.kind === 'reply' ? input.replyTo! : null, 'open', askAgent ? 1 : 0, null, '[]', JSON.stringify(input.links ?? []), hash,
      place.store, place.revision, askAgent ? at : null, feedback ? JSON.stringify(feedback) : null, change ? JSON.stringify(change) : null,
      authorModel, authorProvider);
    return this.get(input.requestId);
  }
  /** Only the author edits a note; the earlier text is kept. */
  edit(id: string, raw: unknown, author: NoteAuthor): PageNote {
    const { text } = NoteEditSchema.parse(raw), note = this.get(id);
    if (!sameAuthor(note.author, author)) throw new PageNotesError('NOTE_NOT_YOURS', 403);
    if (note.text === text.trim()) return note;
    if (!text.trim() && note.kind !== 'highlight' && !(note.kind === 'feedback' && note.feedback?.reasons.length)) throw new PageNotesError('NOTE_TEXT_REQUIRED', 400);
    const versions = [...note.versions, { text: note.text, at: this.now() }];
    // A highlight with words becomes a comment; the passage stays the same.
    const newKind = note.kind === 'highlight' && text.trim() ? 'comment' : null;
    this.db.prepare('UPDATE page_notes SET text=?,kind=coalesce(?,kind),versions=? WHERE id=?').run(text.trim(), newKind, JSON.stringify(versions), id);
    return this.get(id);
  }
  /** Owner resolves or reopens a thread; only its first note carries the status. */
  setStatus(id: string, raw: unknown): PageNote {
    const { status } = NoteStatusSchema.parse(raw), note = this.get(id);
    if (note.replyTo) throw new PageNotesError('NOTE_REPLY_TARGET_INVALID', 400);
    this.db.prepare('UPDATE page_notes SET status=? WHERE id=?').run(status, id);
    return this.get(id);
  }
  /** #606: closing a quick Ask removes it and its replies so no thread is kept. */
  dismiss(id: string): { id: string; dismissed: true } {
    const note = this.get(id);
    if (note.kind !== 'ask' || note.replyTo) throw new PageNotesError('NOTE_KIND_NOT_ALLOWED', 400);
    this.db.prepare('DELETE FROM page_notes WHERE id=? OR reply_to=?').run(id, id);
    return { id, dismissed: true };
  }
  /** Permanently deletes a comment or reply. Deleting a root comment cascades to all its replies. */
  delete(id: string): { id: string; deleted: true; deletedCount: number; rootId: string } {
    const note = this.get(id);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      let deletedCount = 0;
      if (!note.replyTo) {
        this.db.prepare('DELETE FROM note_batch_claims WHERE note_id=? OR note_id IN (SELECT id FROM page_notes WHERE reply_to=?)').run(id, id);
        this.db.prepare('DELETE FROM source_annotation_imports WHERE note_id=?').run(id);
        const info = this.db.prepare('DELETE FROM page_notes WHERE id=? OR reply_to=?').run(id, id);
        deletedCount = Number(info.changes);
      } else {
        this.db.prepare('DELETE FROM note_batch_claims WHERE note_id=?').run(id);
        const info = this.db.prepare('DELETE FROM page_notes WHERE id=?').run(id);
        deletedCount = Number(info.changes);
      }
      this.db.exec('COMMIT');
      return { id, deleted: true, deletedCount, rootId: note.replyTo ?? note.id };
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
  /** Keep the question and its replies at the same anchor. A repeated save returns the same comment. */
  promote(id: string): PageNote {
    const note = this.get(id);
    if (note.promotedAsk) return note;
    if (note.kind !== 'ask' || note.replyTo || note.author.kind !== 'owner' || note.status !== 'open')
      throw new PageNotesError('NOTE_KIND_NOT_ALLOWED', 400);
    const latest = this.thread(id).at(-1);
    if (latest?.author.kind !== 'agent') throw new PageNotesError('NOTE_ANSWER_REQUIRED', 409);
    this.db.prepare(`UPDATE page_notes SET kind=CASE WHEN reply_to IS NULL THEN 'comment' ELSE 'reply' END,
      promoted_ask=CASE WHEN reply_to IS NULL THEN 1 ELSE 0 END WHERE id=? OR (reply_to=? AND kind='ask')`).run(id, id);
    return this.get(id);
  }
  continueInChat(id: string, receipt: ContinuedInChat): PageNote {
    const root = this.get(id);
    if (root.replyTo) throw new PageNotesError('NOTE_REPLY_TARGET_INVALID', 400);
    this.db.prepare('UPDATE page_notes SET continued_in_chat=? WHERE id=? AND continued_in_chat IS NULL')
      .run(JSON.stringify({ turnId: receipt.turnId, at: receipt.at }), id);
    return this.get(id);
  }
  /** Notes he asked the agent about that a stop cut off before they went. */
  undelivered(): PageNote[] {
    return (this.db.prepare('SELECT * FROM page_notes WHERE ask_agent=1 AND delivery IS NULL AND id NOT IN (SELECT note_id FROM note_batch_claims) ORDER BY rowid').all() as Row[]).map(row => this.note(row));
  }
  /**
   * He sends a comment he first kept to himself: it now asks the page's agent. Only his own note, and only once.
   * A send that was blocked (no one could take it) is cleared, so he can try again once an owner exists.
   */
  askAgentLater(id: string, author: NoteAuthor): PageNote {
    const note = this.get(id);
    if (this.db.prepare('SELECT 1 FROM note_batch_claims WHERE note_id=?').get(id)) throw new PageNotesError('NOTE_BATCH_PENDING');
    if (!sameAuthor(note.author, author)) throw new PageNotesError('NOTE_NOT_YOURS', 403);
    // #483: feedback is never sent to an agent; it waits for the next write of its output kind.
    if (note.kind === 'feedback') throw new PageNotesError('NOTE_KIND_NOT_ALLOWED', 400);
    if (note.kind === 'highlight' && !note.text) throw new PageNotesError('NOTE_TEXT_REQUIRED', 400);
    if (!note.askAgent || note.delivery?.state === 'blocked') this.db.prepare('UPDATE page_notes SET ask_agent=1,delivery=NULL,send_attempt=NULL,asked_at=? WHERE id=?').run(this.now(), id);
    return this.get(id);
  }
  setDelivery(id: string, delivery: Omit<NoteDelivery, 'at'>): PageNote {
    this.db.prepare('UPDATE page_notes SET delivery=? WHERE id=?').run(JSON.stringify({ ...delivery, at: this.now() }), id);
    return this.get(id);
  }
  sendAttempt(id: string): NoteSendAttempt | null {
    const row = this.row(id);
    return row?.send_attempt ? JSON.parse(row.send_attempt) as NoteSendAttempt : null;
  }
  setSendAttempt(id: string, attempt: NoteSendAttempt): void {
    this.db.prepare('UPDATE page_notes SET send_attempt=? WHERE id=?').run(JSON.stringify(attempt), id);
  }
  clearSendAttempt(id: string): void {
    this.db.prepare('UPDATE page_notes SET send_attempt=NULL WHERE id=?').run(id);
  }
  /**
   * One of his annotations on a source, imported as his own note. Keyed by the source and the annotation's id, so a
   * second import of the same file adds nothing. A changed annotation (the Tutor re-pointed it to a new version) moves
   * the note's passage; its words change only while he has not edited them in the Board: his later edit wins.
   */
  importAnnotation(sourceId: string, input: { annotationId: string; text: string; anchor: NoteAnchor; revision: string | null; pageVersion: number; createdAt: string | null; detail: NoteImport }):
    { noteId: string; outcome: 'created' | 'updated' | 'same' } {
    const hash = createHash('sha256').update(JSON.stringify([input.text, input.anchor, input.revision, input.pageVersion, input.detail])).digest('hex');
    const saved = this.db.prepare('SELECT * FROM source_annotation_imports WHERE source_id=? AND annotation_id=?').get(sourceId, input.annotationId) as
      { note_id: string; input_hash: string; text: string } | undefined;
    const text = input.text.trim(), at = this.now();
    if (saved) {
      if (saved.input_hash === hash) return { noteId: saved.note_id, outcome: 'same' };
      const note = this.row(saved.note_id);
      if (note) {
        const untouched = note.text === saved.text;
        const kind = untouched ? (text ? 'comment' : note.kind === 'comment' && !text ? 'highlight' : note.kind) : note.kind;
        this.db.prepare('UPDATE page_notes SET anchor=?,revision=?,page_version=?,text=?,kind=? WHERE id=?')
          .run(JSON.stringify(input.anchor), input.revision, input.pageVersion, untouched ? text : note.text, kind, saved.note_id);
      }
      this.db.prepare('UPDATE source_annotation_imports SET input_hash=?,text=?,detail=?,imported_at=? WHERE source_id=? AND annotation_id=?')
        .run(hash, note && note.text !== saved.text ? saved.text : text, JSON.stringify(input.detail), at, sourceId, input.annotationId);
      return { noteId: saved.note_id, outcome: 'updated' };
    }
    const noteId = importedNoteId(sourceId, input.annotationId);
    const created = input.createdAt && Number.isFinite(Date.parse(input.createdAt)) ? new Date(Date.parse(input.createdAt)).toISOString() : at;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (!this.row(noteId)) this.db.prepare(`INSERT INTO page_notes(id,page_id,page_version,anchor,kind,text,author,created_at,reply_to,status,ask_agent,delivery,versions,links,input_hash,store,revision,asked_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(noteId, sourceId, input.pageVersion, JSON.stringify(input.anchor), text ? 'comment' : 'highlight', text,
        JSON.stringify({ kind: 'owner' }), created, null, 'open', 0, null, '[]', '[]', `import:${hash}`, 'source', input.revision, null);
      this.db.prepare('INSERT INTO source_annotation_imports VALUES(?,?,?,?,?,?,?)').run(sourceId, input.annotationId, noteId, hash, text, JSON.stringify(input.detail), at);
      this.db.exec('COMMIT');
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
    return { noteId, outcome: 'created' };
  }
  /** What an imported note came from, by note id. */
  imports(sourceId: string): Map<string, NoteImport> {
    const rows = this.db.prepare('SELECT note_id,detail FROM source_annotation_imports WHERE source_id=?').all(sourceId) as { note_id: string; detail: string }[];
    return new Map(rows.map(row => [row.note_id, JSON.parse(row.detail) as NoteImport]));
  }
  /** Every imported note's detail, for connections between sources. */
  allImports(): { sourceId: string; noteId: string; detail: NoteImport }[] {
    return (this.db.prepare('SELECT source_id,note_id,detail FROM source_annotation_imports').all() as { source_id: string; note_id: string; detail: string }[])
      .map(row => ({ sourceId: row.source_id, noteId: row.note_id, detail: JSON.parse(row.detail) as NoteImport }));
  }
  /** His notes on every source: their text can link another source. */
  sourceNotes(): PageNote[] {
    return (this.db.prepare("SELECT * FROM page_notes WHERE store='source' ORDER BY rowid").all() as Row[]).map(row => this.note(row));
  }
  /** #483: every feedback, oldest first; `outputKind` and `state` narrow it. */
  feedback(filter: { outputKind?: OutputKind; state?: 'open' | 'settled' | 'all' } = {}): PageNote[] {
    const state = filter.state ?? 'open';
    // #491: a change that was declined is an open feedback; one that was made is a feedback already fixed (settled, never open).
    return (this.db.prepare("SELECT * FROM page_notes WHERE kind='feedback' OR feedback IS NOT NULL ORDER BY rowid").all() as Row[]).map(row => this.note(row))
      .filter(note => (!filter.outputKind || note.feedback?.outputKind === filter.outputKind)
        && (state === 'all' || (state === 'open') === isOpenFeedback(note)));
  }
  /** #483: open and settled feedback by output kind, every kind listed. */
  feedbackCounts(): FeedbackKindCount[] {
    const all = this.feedback({ state: 'all' });
    return OUTPUT_KINDS.map(outputKind => {
      const mine = all.filter(note => note.feedback?.outputKind === outputKind);
      return { outputKind, open: mine.filter(isOpenFeedback).length, settled: mine.filter(note => !isOpenFeedback(note)).length };
    });
  }
  /** #483: the owner of the skill settles one feedback, once. The same settle again is safe; a different one is refused. */
  settleFeedback(id: string, raw: unknown, by: NoteAuthor): PageNote {
    const input = FeedbackSettleSchema.parse(raw), note = this.get(id);
    // #491: a change request he sent that was declined is an open feedback too.
    if (!note.feedback || (note.kind !== 'feedback' && note.change?.state !== 'declined')) throw new PageNotesError('FEEDBACK_NOT_FOUND', 404);
    if (by.kind !== 'agent') throw new PageNotesError('NOTE_AGENT_SESSION_REQUIRED', 403);
    const rule = input.outcome === 'changed' ? input.rule : null, file = input.outcome === 'changed' ? input.file : null;
    const old = note.feedback.settle;
    if (old) {
      if (old.outcome === input.outcome && old.text === input.text && old.rule === rule && old.file === file) return note;
      throw new PageNotesError('FEEDBACK_ALREADY_SETTLED');
    }
    const feedback: NoteFeedback = { ...note.feedback, settle: { outcome: input.outcome, text: input.text, rule, file, at: this.now(), by } };
    this.db.prepare('UPDATE page_notes SET feedback=? WHERE id=?').run(JSON.stringify(feedback), id);
    return this.get(id);
  }
  /**
   * #483: the maker claims a feedback with one line (what it does, or the short answer). The feedback stays open.
   * The same agent again only changes the line. Another agent is refused while the claim is younger than 30 minutes.
   * `by` is the agent's session; the caller checked that it may handle this feedback.
   */
  startFeedback(id: string, by: NoteAuthor, text?: string): PageNote {
    const note = this.get(id), feedback = note.feedback;
    if (!feedback || note.kind !== 'feedback' || note.replyTo) throw new PageNotesError('FEEDBACK_NOT_FOUND', 404);
    if (by.kind !== 'agent') throw new PageNotesError('NOTE_AGENT_SESSION_REQUIRED', 403);
    if (feedback.settle) throw new PageNotesError('FEEDBACK_ALREADY_SETTLED');
    const line = text?.trim() || undefined;
    const old = feedback.working, at = this.now();
    const mine = old?.by?.kind === 'agent' && old.by.sessionId === by.sessionId;
    if (old && !mine && Date.parse(at) - Date.parse(old.at) <= CHANGE_CLAIM_STALE_MS) throw new PageNotesError('FEEDBACK_ALREADY_CLAIMED');
    const working = { by, at: mine ? old.at : at, ...(line ? { text: line } : {}) };
    this.saveFeedback(id, { ...feedback, working });
    return this.get(id);
  }
  /**
   * #491: the agent claims a change request. The same agent again is safe. Once settled, or taken by another agent, it is refused.
   * `by` is the agent's session; the caller checked that it may handle this thread.
   */
  startChange(id: string, by: NoteAuthor): PageNote {
    const note = this.get(id), change = note.change;
    if (!change || note.replyTo) throw new PageNotesError('CHANGE_NOT_FOUND', 404);
    if (by.kind !== 'agent') throw new PageNotesError('NOTE_AGENT_SESSION_REQUIRED', 403);
    if (change.state === 'changed' || change.state === 'declined') throw new PageNotesError('CHANGE_ALREADY_SETTLED');
    if (change.state === 'working') {
      if (change.workingBy === by.sessionId) return note;
      // A claim with no settle for 30 minutes is stuck: another handler may take it. `workingAt` keeps the first time.
      if (!this.staleClaim(change)) throw new PageNotesError('CHANGE_ALREADY_CLAIMED');
      return this.saveChange(id, { ...change, workingBy: by.sessionId });
    }
    return this.saveChange(id, { ...change, state: 'working', workingAt: this.now(), workingBy: by.sessionId });
  }
  /**
   * #491: the agent settles a change request, once. `target` is the version the Board checked (service.changeTarget); `meta` the
   * page's output kind and maker, so the row joins the feedback list: fixed when changed, open when declined.
   * The same settle again is safe; a different one is refused.
   */
  settleChange(id: string, input: ChangeSettle, target: ChangeTarget | null, by: NoteAuthor, meta: FeedbackMeta): PageNote {
    const note = this.get(id), change = note.change;
    if (!change || note.replyTo) throw new PageNotesError('CHANGE_NOT_FOUND', 404);
    if (by.kind !== 'agent') throw new PageNotesError('NOTE_AGENT_SESSION_REQUIRED', 403);
    if (change.state === 'working' && change.workingBy && change.workingBy !== by.sessionId && !this.staleClaim(change)) throw new PageNotesError('CHANGE_ALREADY_CLAIMED');
    const at = this.now();
    if (input.outcome === 'declined') {
      if (change.state === 'declined' && change.reason === input.reason) return note;
      if (change.state === 'changed' || change.state === 'declined') throw new PageNotesError('CHANGE_ALREADY_SETTLED');
      this.saveChange(id, { ...change, state: 'declined', reason: input.reason, settledAt: at });
      // The request stays his open word: an open feedback for the next output, no settle.
      this.saveFeedback(id, { reasons: [], outputKind: meta.outputKind, madeBy: meta.madeBy, owner: meta.owner, settle: null });
      return this.get(id);
    }
    if (!target) throw new PageNotesError('CHANGE_VERSION_REQUIRED', 400);
    if (change.state === 'changed') {
      if (change.toVersion === target.toVersion) return note;
      throw new PageNotesError('CHANGE_ALREADY_SETTLED');
    }
    if (change.state === 'declined') throw new PageNotesError('CHANGE_ALREADY_SETTLED');
    if (target.toVersion <= change.fromVersion) throw new PageNotesError('CHANGE_VERSION_NOT_NEWER');
    const newAnchor: NoteAnchor | null = input.newFigure ? { figure: input.newFigure } : input.newQuote ? { selector: { ...input.newQuote, exact: foldText(input.newQuote.exact) } } : null;
    this.saveChange(id, { ...change, state: 'changed', toVersion: target.toVersion, toRevision: target.toRevision, newAnchor, reason: null, settledAt: at });
    // Already fixed: settled at once, so it is never counted open and is read as a lesson.
    this.saveFeedback(id, { reasons: [], outputKind: meta.outputKind, madeBy: meta.madeBy, owner: meta.owner,
      settle: { outcome: 'changed', text: `Changed on the page: version ${change.fromVersion} to ${target.toVersion}.`, rule: null, file: null, at, by } });
    return this.get(id);
  }
  private staleClaim(change: NoteChange): boolean {
    return Date.parse(this.now()) - Date.parse(change.workingAt ?? change.requestedAt) > CHANGE_CLAIM_STALE_MS;
  }
  private saveChange(id: string, change: NoteChange): PageNote {
    this.db.prepare('UPDATE page_notes SET change=? WHERE id=?').run(JSON.stringify(change), id);
    return this.get(id);
  }
  private saveFeedback(id: string, feedback: NoteFeedback): void {
    this.db.prepare('UPDATE page_notes SET feedback=? WHERE id=?').run(JSON.stringify(feedback), id);
  }
  /** The first note of a thread, then its replies in order. */
  thread(id: string): PageNote[] {
    const note = this.get(id), root = note.replyTo ? this.get(note.replyTo) : note;
    return [root, ...(this.db.prepare('SELECT * FROM page_notes WHERE reply_to=? ORDER BY rowid').all(root.id) as Row[]).map(row => this.note(row))];
  }
  /** Threads where Owner's last word asked this session (directly or via a dedicated page-agent T3 thread bound to it) and no answer from it came after. */
  awaiting(sessionId: string): PageNote[][] {
    const boundT3 = (this.db.prepare('SELECT session_id FROM page_note_agents WHERE agent_session_id=? AND session_id IS NOT NULL').all(sessionId) as { session_id: string }[])
      .map(row => row.session_id);
    const targets = new Set([sessionId, ...boundT3]);
    const asked = (this.db.prepare("SELECT * FROM page_notes WHERE ask_agent=1 AND delivery IS NOT NULL ORDER BY rowid").all() as Row[])
      .map(row => this.note(row)).filter(note => Boolean(note.delivery?.to && targets.has(note.delivery.to)));
    const threads = new Map<string, PageNote[]>();
    for (const note of asked) { const root = note.replyTo ?? note.id; if (!threads.has(root)) threads.set(root, this.thread(root)); }
    return [...threads.values()].filter(thread => {
      const last = thread[thread.length - 1];
      return last.author.kind === 'owner' && last.askAgent && Boolean(last.delivery?.to && targets.has(last.delivery.to)) && thread[0].status === 'open';
    });
  }
}

const pageAgentToken = z.string().min(16).max(128).optional();
const agentReplyModel = z.string().trim().min(1).max(160).regex(/^[a-zA-Z0-9._:/-]+$/).optional();

/** board_page_notes, the agents' side. A quote is the exact text on the page, with optional context. */
export const AgentNotesSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('waiting'), pageAgentToken }).strict(),
  z.object({ action: z.literal('read'), pageId: z.string().min(1).max(200), store: z.enum(NOTE_STORES).optional() }).strict(),
  z.object({ action: z.literal('reply'), requestId: z.string().uuid(), noteId: z.string().uuid(), text: text.min(1), pageAgentToken, model: agentReplyModel }).strict(),
  z.object({ action: z.literal('edit'), noteId: z.string().uuid(), text: text.min(1) }).strict(),
  // #483: his open feedback by output kind (read it before writing a new output of that kind), and its settle.
  z.object({ action: z.literal('feedback'), outputKind: z.enum(OUTPUT_KINDS).optional(), state: z.enum(['open', 'settled', 'all']).optional() }).strict(),
  // #491: `settle` is a feedback settle (rule and file) or, on a « Change it now » thread, a change settle; the Board picks by the thread.
  z.object({ action: z.literal('settle'), noteId: z.string().uuid(), settle: z.record(z.string(), z.unknown()), pageAgentToken }).strict(),
  // #491: claim a change request: the passage then shows « Agent working on this passage ».
  // #483: also a feedback, with one line (what you do, or the short answer); the feedback stays open until settle.
  z.object({ action: z.literal('working'), noteId: z.string().uuid(), text: z.string().max(FEEDBACK_WORKING_TEXT_MAX).optional(), pageAgentToken }).strict(),
  // #607: the Skills editor's summary of the evening review (server/feedback-review.ts checks it).
  z.object({ action: z.literal('review'), day: z.string(), causes: z.array(z.unknown()) }).strict(),
  z.object({ action: z.literal('note'), requestId: z.string().uuid(), pageId: z.string().min(1).max(200), store: z.enum(NOTE_STORES).optional(), kind: z.enum(AGENT_NOTE_KINDS), text: text.min(1),
    revision: z.string().regex(/^[a-f0-9]{64}$/).optional(), video: VideoAnchorSchema.optional(),
    quote: SelectorSchema.pick({ exact: true, prefix: true, suffix: true }).optional(), links: z.array(z.string().url().max(2000)).max(10).optional(), model: agentReplyModel }).strict(),
]);
