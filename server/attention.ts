import { QuestionContentBlockSchema, DecisionCardSchema, DecisionInteractionSchema, DECISION_OPTIONS } from './decision-card';
import { OptionMetricSchema, QuestionBlockSchema, CardPreviewSchema, PartsSchema, PartInputSchema, PartsDraftInputSchema, QuestionDrafts, answerParts, partAnswer, renderParts } from './question-parts';
import { isTicketCard, isLegacyTicketCard } from '../scripts/ticket-question.mjs';
import { randomUUID, randomBytes, createHash, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import type { NativePinsSnapshot, NativePinsReceipt } from '../shared/native-chat';
import type { DatabaseSync } from 'node:sqlite';
import { isInferredClosure, requestMatrix, tabOf, type AnswerInput, type InputRequest, type QuestionDocument } from '../shared/attention';
import { CARD_LEARNING, IMPORTANCE } from '../shared/attention-matrix';
import type { CataloguePriority } from '../shared/catalogue';
import type { PersonalRole } from '../shared/personal-agents';
import type { AgentPreferences, AgentPreferencesPatch, AgentSession } from '../shared/contracts';
import type { Runtime } from './config';
import { ownsCard, roleTakeover } from './card-owner';
import { linkedPageIds } from '../shared/page-questions';
import { MAX_PRACTICE_MINUTES, MAX_RECALLS, PRACTICE_KINDS } from '../shared/practice';
import { MAX_CONCEPTS } from './question-concepts';
import { rawDataIn } from '../shared/plain-card';
import { ANSWER_LIMITS, ANSWER_MAX_BYTES, renderPlainAnswer } from '../shared/answer-limits';
import { promisedEffectOf } from '../shared/review-card';

/** The one safety-net card of a page: a stable UUID from its id, so a repeated sweep never asks twice. */
export function pageGoUuid(pageId:string){
  const h=createHash('sha256').update(`page-go:${pageId}`).digest('hex');
  return `${h.slice(0,8)}-${h.slice(8,12)}-4${h.slice(13,16)}-8${h.slice(17,20)}-${h.slice(20,32)}`;
}
export const pageGoId=(pageId:string)=>`input:${pageGoUuid(pageId)}`;
/** When he answered a card: on the card, in chat, or through the native prompt. Null while it waits. */
export const answeredAt=(r:Pick<InputRequest,'answer'|'chatAnswer'|'conversationAnswer'>)=>r.answer?.savedAt??r.chatAnswer?.at??r.conversationAnswer?.at??null;
/** #409: one operation on a card: its id, the revision it starts from (0 for an ask), the content it stores. */
export interface ConceptPinKey { id:string; base:number; contentHash:string }
export class AttentionError extends Error {
  /** `evidence` (#369): 'transcript-too-large' when a caller proof read its whole bound without finding the call. */
  constructor(readonly code: string, readonly status: 400 | 403 | 404 | 409 = 409, readonly hint?: string, readonly evidenceMismatch = false,
    readonly evidence?: 'transcript-too-large') { super(code); }
}
const short = (max: number) => z.string().trim().min(1).max(max);
/** #409: a Library tree topic id or alias (the alias format of server/library-schema.ts). */
const conceptId = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,199}$/);
// #610: `needsNote` makes the note required with this option (« Pas encore : je dis quoi changer »).
const option = z.object({
  id: short(80), label: short(240), effect: short(240).optional(), consequence: short(600).optional(), cost: short(200).optional(),
  recommended: z.object({ reason: short(600) }).strict().optional(), needsNote: z.boolean().optional(),
  previewHtml: z.string().trim().min(1).max(32_768).optional(),
  metrics: z.array(OptionMetricSchema).min(1).max(6).optional(),
  pros: z.array(short(200)).min(1).max(5).optional(),
  cons: z.array(short(200)).min(1).max(5).optional(),
}).strict();
const ReviewOriginStepSchema = z.object({ label: short(120), detail: short(200).optional(), current: z.boolean().optional() }).strict();
const ReviewSourceRefSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("conversation"), sessionId: short(200), messageId: short(200), before: z.number().int().min(0).max(20).optional(), after: z.number().int().min(0).max(20).optional() }).strict(),
  z.object({ kind: z.literal("file"), path: short(400), startLine: z.number().int().min(1).optional(), endLine: z.number().int().min(1).optional() }).strict(),
  z.object({ kind: z.literal("artifact"), id: short(200), version: z.number().int().min(1).optional(), sectionId: short(200).optional() }).strict(),
]);
const ReviewSourceTurnSchema = z.object({ speaker: short(80), at: short(60).optional(), text: z.string().trim().min(1).max(8000), highlight: z.enum(["miss", "focus"]).optional() }).strict();
const ReviewFieldSchema = z.object({ id: short(80), label: short(120), value: z.string().max(4000), hint: short(200).optional() }).strict();
const ReviewSchema = z.object({
  trail: z.array(ReviewOriginStepSchema).min(1).max(5),
  sourceRef: ReviewSourceRefSchema.optional(),
  sourceTitle: short(160).optional(),
  sourceTurns: z.array(ReviewSourceTurnSchema).max(40).optional(),
  targetLabel: short(160).optional(),
  fields: z.array(ReviewFieldSchema).max(8).optional(),
  editOptionId: short(80).optional(),
}).strict();
/**
 * Lot 2B: a card's media file is served by this Board only: a loopback URL with a path, or a relative `/api/…` path.
 * No other host, no protocol-relative URL, no `..` segment, no space or control character.
 */
const LOCAL_MEDIA = /^(?:https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d{1,5})?\/|\/api\/)[^\s\u0000-\u001f\u007f\\]*$/;
export const isLocalMediaUrl = (value: string) => LOCAL_MEDIA.test(value) && !/(?:^|\/)\.\.(?:\/|$|[?#])/.test(value.split(/[?#]/)[0]);
const localMedia = z.string().trim().min(1).max(1000).refine(isLocalMediaUrl, 'Media src and poster must be a Board-local URL: http://127.0.0.1:<port>/…, http://localhost:<port>/… or /api/….');
export const MediaBlockSchema = z.object({
  type: z.literal('media'), mediaKind: z.enum(['video', 'image']), src: localMedia, caption: short(200).optional(), poster: localMedia.optional(),
  part: z.string().trim().min(1).max(80).regex(/^[A-Za-z][\w-]*$/).optional(),
}).strict();
/** A card's content block: a decision-card shape (server/decision-card.ts) or a local media piece. Each keeps its own errors. */
const CardBlockSchema = z.unknown().transform((value, ctx) => {
  const media = typeof value === 'object' && value !== null && (value as { type?: unknown }).type === 'media';
  const parsed = (media ? MediaBlockSchema : QuestionContentBlockSchema).safeParse(value);
  if (parsed.success) return parsed.data as z.infer<typeof QuestionContentBlockSchema>;
  for (const issue of parsed.error.issues) ctx.addIssue({ ...issue, path: issue.path } as Parameters<typeof ctx.addIssue>[0]);
  return z.NEVER;
});
/** Lot 2B: a follow-up on one piece of a card (a real source it shows, or a block of its content). */
export const FeedbackSchema = z.object({
  requestId: z.string().uuid(), revision: z.number().int().positive(), text: short(4000),
  aboutRef: ReviewSourceRefSchema.optional(), aboutBlockIndex: z.number().int().min(0).max(63).optional(),
}).strict().refine(v => v.aboutRef === undefined || v.aboutBlockIndex === undefined, 'Give aboutRef or aboutBlockIndex, not both.');
const ticketMetadata = z.object({
  mode:z.enum(['design','understand','build']),subject:short(60),ticket:short(250).optional(),
  step:z.number().int().positive().optional(),of:z.number().int().positive().optional(),
  stakes:z.enum(['blocker','participation']).optional(),page:short(300).optional(),
  goal:short(300),answerUse:short(300),competence:short(80).regex(/^[a-z0-9-]+:[a-z0-9-]+$/).optional(),
  understand:z.enum(['predict','explain']).optional(),file:short(200).optional(),reservedSymbol:short(200).optional(),
  codeRevision:short(200).optional(),contract:short(1200).optional(),private:z.literal(true).optional(),
}).strict();
export const QuestionSchema = z.object({
  importance: z.enum(IMPORTANCE).optional(), learning: z.enum(CARD_LEARNING).optional(),
  schema: z.literal('board.question/1'), format: z.enum(['choose','open','predict']), purpose: z.enum(['decision','practice']),
  estimatedMinutes: z.number().int().min(1).max(120).optional(),
  activityContext:z.enum(['work','study']).optional(),
  action:z.literal('calendar-access').optional(),
  // Why this decision's options have no visual effect on its linked page (server/question-live.ts). Stored on the card.
  liveExempt: short(300).optional(),
  // What a decision is about (#273): required at post time for new decision cards, optional here so stored cards parse.
  subject: z.enum(['ui', 'system', 'other']).optional(),
  // Card primitive (Lot 1+): fact/simple (no render), review (origin trail + real source drawer + effect/button), decision, practice.
  kind: z.enum(["fact", "simple", "review", "decision", "practice"]).optional(), blocks: z.literal(true).optional(), blocking: z.boolean().optional(),
  review: ReviewSchema.optional(),
  // #350: a practice question's home and kind (shared/practice.ts). Checked at post time by server/question-practice.ts.
  practice: z.object({
    course: z.object({ id: short(80), lesson: short(160), step: short(160) }).strict(),
    kind: z.enum(PRACTICE_KINDS),
    recalls: z.array(z.object({ ref: short(300), label: short(80), lastSeenAt: z.string().max(40).nullable().optional(), concept: conceptId.optional() }).strict()).max(MAX_RECALLS).optional(),
    sizeOfAnswer: short(160), minutes: z.number().int().min(1).max(MAX_PRACTICE_MINUTES),
    capabilityId: short(120), taskId: short(120), sealed: z.literal(true),
    // #409: the one concept this question assesses; checked against the Library tree at post time (server/question-concepts.ts).
    assesses: conceptId.optional(),
  }).strict().optional(),
  // #409: the Library tree topics this card needs (1 to 6), checked at post time. Context only, except practice.assesses.
  concepts: z.array(conceptId).min(1).max(MAX_CONCEPTS).optional(),
  title: short(80), ask: short(600), why: short(800).optional(), onlyYou: short(200).optional(), comesFrom: short(280).optional(), standsNow: short(320).optional(),
  visualHtml: z.string().trim().min(1).max(32_768).optional(),
  visualCaption: short(160).optional(),
  visualHeight: z.number().int().min(80).max(900).optional(),
  preview: CardPreviewSchema.optional(), ticket:ticketMetadata.optional(), terms: z.array(z.object({term:short(100),meaning:short(400)}).strict()).max(12).optional(),
  context: z.array(QuestionBlockSchema).max(8).optional(),
  content: z.array(CardBlockSchema).max(12).optional(),
  decision: DecisionCardSchema.optional(),
  parts: PartsSchema.optional(),
  // Lot 2B: zero (an open question), or two to eight options. One option is refused below.
  options: z.array(option).max(8).optional(), accepts: z.object({text:z.boolean(),code:z.boolean().optional(),step:z.boolean().optional()}).strict(),
}).strict().superRefine((d, ctx) => {
  const fail = (message: string) => ctx.addIssue({code:'custom',message});
  if (d.decision) {
    // #595: one rule for the count, in code, docs/agent-pages.md and the tool text. 4 columns is what stays side by side at 1291 px.
    if (d.parts || d.purpose !== 'decision' || !d.options || d.options.length < DECISION_OPTIONS.min || d.options.length > DECISION_OPTIONS.max)
      fail(DECISION_OPTIONS.rule);
    const ids = d.options?.map(o => o.id) ?? [];
    const same = (values: string[]) => values.length === ids.length && new Set(values).size === ids.length && values.every(id => ids.includes(id));
    if (!ids.includes(d.decision.agentView.pick) || !same(d.decision.agentView.options.map(o => o.optionId))) fail('Agent view must cover every option.');
    for (const lens of d.decision.lenses) if (!same(lens.cells.map(c => c.optionId))) fail('Each lens must cover every option once.');
  }
  if (d.parts) {
    if (d.options || d.preview || d.action || d.accepts.code || d.accepts.step) fail('A parts card uses only per-part options and text.');
    if (!d.comesFrom || !d.standsNow) fail('A parts card needs comesFrom (the goal) and standsNow (this part of the work).');
    // #367: a content block's part exists on this card. A block without one is refused at post time (QUESTION_PICTURE_NO_PART).
    for (const block of d.content ?? []) if (block.part && !d.parts.some(part => part.id === block.part)) fail(`Content block part "${block.part}" is not a part of this card.`);
    for (const part of d.parts) {
      if (d.purpose === 'practice' && part.options?.some(o => o.recommended)) fail(`Part "${part.id}": Practice questions cannot contain recommendations.`);
      if (part.step && !d.ticket?.page && !d.context?.some(b => b.type === 'text' && /\/artifacts\/[a-z0-9-]+/.test(b.md))) fail(`Part "${part.id}": A step needs a linked Artifacts page.`);
    }
  }
  if (!d.parts && d.content?.some(block => block.part)) fail('A content block names a part, but this card has no parts.');
  if (Buffer.byteLength(JSON.stringify(d)) > 131_072) fail('Question document exceeds 128 KiB.');
  if (d.options?.length === 1) fail('Give zero options (an open question) or two to eight.');
  // Lot 2B: a simple card may be an open question: no options, whatever its format.
  const simple = d.kind === 'simple' || d.kind === 'fact';
  if (d.format === 'choose' && !d.parts && !d.options?.length && !simple) fail('Choose questions require at least 2 options (or use format: "open").');
  if (d.preview && Object.keys(d.preview.options).some(id => !d.options?.some(o => o.id === id))) fail('preview.options names an option that does not exist.');
  if (d.format !== 'choose' && d.options?.length) fail('Options belong to choose questions.');
  if (d.format === 'predict' && d.purpose !== 'practice') fail('Predict questions must be practice.');
  if (d.purpose === 'practice' && d.options?.some(o => o.recommended)) fail('Practice questions cannot contain recommendations.');
  if (d.action&&d.purpose!=='decision')fail('External actions are not practice questions.');
  if (!d.accepts.text) fail('Keep the free-text response available.');
  const ids = d.options?.map(o=>o.id) ?? [];
  if (new Set(ids).size !== ids.length) fail('Option IDs must be unique.');
  const steps = d.context?.flatMap(b=>b.type === 'steps' ? b.steps.map(s=>s.id) : []) ?? [];
  if (new Set(steps).size !== steps.length) fail('Step IDs must be unique across blocks.');
  for (const b of d.context ?? []) if (b.type === 'code' && b.source.split('\n').length > 80) fail('Code excerpts are limited to 80 lines.');
});
export const AskSchema = z.object({
  requestId: z.string().uuid(), question: short(8000).optional(), document: QuestionSchema.optional(),
  answerIn: z.literal('chat').optional(),
  context: z.string().max(8000).optional(), follows: z.string().max(160).optional(),
}).strict().refine(v => !!v.question !== !!v.document, 'Provide question OR document.');

/**
 * Focused anti-spam gate for new Inbox asks: rejects ONLY genuinely broken or low-signal noise cards
 * with a crisp 1-line hint. Never blocks valid rich cards or legitimate learning/practice questions.
 */
export function inboxSpamProblem(input: unknown): { code: string; error: string } | null {
  if (!input || typeof input !== 'object') return null;
  const raw = input as Record<string, unknown>;
  if (raw.question !== undefined && (typeof raw.question !== 'string' || !raw.question.trim())) {
    return { code: 'EMPTY_QUESTION', error: 'EMPTY_QUESTION: Provide a clear, non-empty question (or document.ask).' };
  }
  const doc = raw.document;
  if (!doc || typeof doc !== 'object') return null;
  const d = doc as Record<string, unknown>;
  if (typeof d.ask === 'string' && !d.ask.trim()) {
    return { code: 'EMPTY_QUESTION', error: 'EMPTY_QUESTION: document.ask cannot be empty — state the exact decision or question.' };
  }
  const hasParts = Array.isArray(d.parts) && d.parts.length > 0;
  const hasOptions = Array.isArray(d.options) && d.options.length >= 2;
  if (d.format === 'choose' && !hasParts && !hasOptions && d.kind !== 'simple') {
    return { code: 'EMPTY_CHOICES', error: 'EMPTY_CHOICES: A choose card needs at least 2 options (or set format: "open" for free text).' };
  }
  const isLearningOrPractice = d.purpose === 'practice' || d.learning === 'high' || Boolean(d.practice);
  if (d.importance === 'not-important' && !isLearningOrPractice) {
    return {
      code: 'INBOX_NOISE_CARD',
      error: 'INBOX_NOISE_CARD: Do not spam Owner\'s Inbox with importance: "not-important" decision noise — decide locally or set importance: "important" only when his decision truly blocks work.',
    };
  }
  return null;
}
export const AnswerSchema = z.object({
  decision:DecisionInteractionSchema.optional(),
  requestId:z.string().uuid(),revision:z.number().int().min(1),contentHash:z.string().regex(/^[a-f0-9]{64}$/),route:z.enum(['tool-response','bridge','via-parent','native-only']),
  parts:z.array(PartInputSchema).min(2).max(8).optional(),
  text:z.string().max(ANSWER_LIMITS.card).optional(),choice:short(80).optional(),step:short(80).optional(),code:z.string().max(ANSWER_LIMITS.card).optional(),
}).strict();
const hash = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex');
const now = () => new Date().toISOString();
export const AgentPreferencesPatchSchema = z.object({
  titleOverride: z.string().trim().min(1).max(180).refine(s => !/[\u0000-\u001f\u007f]/.test(s), 'Use a single-line title.').nullable().optional(),
  pinned: z.boolean().optional(),
  promoted: z.boolean().optional(),
}).strict().refine(v => Object.keys(v).length > 0, 'Provide a preference to update.');

interface PreferenceRow { id: string; archived_at: string | null; title_override: string | null; pinned: number; pinned_at: string | null; promoted: number; updated_at: string | null; revision: number }
const emptyPreferences = (): AgentPreferences => ({ titleOverride: null, pinned: false, pinnedAt: null, promoted: false, updatedAt: null, revision: 0 });
const preferencesOf = (row?: PreferenceRow): AgentPreferences => row
  ? { titleOverride: row.title_override, pinned: row.pinned === 1, pinnedAt: row.pinned_at, promoted: row.promoted === 1, updatedAt: row.updated_at, revision: row.revision }
  : emptyPreferences();

/** Task-only children have a composite identity; their parent is never an alias for preferences. */
function preferenceIds(session: AgentSession): string[] {
  if (session.spawnedBy?.address === 'task-only' || /^claude:.+:agent:/.test(session.id)) return [session.id];
  const aliases = session.identity?.aliases ?? [];
  const native = ['claude','codex','gemini'].includes(session.provider) && session.nativeId
    && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(session.nativeId)
    ? `${session.provider}:${session.nativeId}` : null;
  const canonical = native ?? (session.id.startsWith(`${session.provider}:`) ? session.id : aliases.find(id => id.startsWith(`${session.provider}:`))) ?? session.id;
  const previous=session.desktopConversation?.currentSessionId===session.id?[...session.desktopConversation.previousSessionIds].reverse():[];
  return [...new Set([canonical, session.id, ...aliases,...previous])];
}
export interface Caller { sessionId: string; parent: string; toolUseId: string; attribution: 'confirmed-transcript' | 'connection'; runId?:string; cwd?:string; priorSessionIds?:string[];
  cardProofs?:{questionId:string;askerId:string}[];
  /** #464: the role this main thread holds now, from the Board's role binding, and every session that role ever had. */
  role?:{name:PersonalRole;sessionIds:string[]};
  /** #464: sessions of a role this caller does not hold now. Their cards are that role's, never this caller's. */
  releasedSessionIds?:string[] }
export interface AnswerDeliveryHooks {
  savedInTransaction:(request:InputRequest)=>void;
  committed:(request:InputRequest)=>void;
  collectedInTransaction:(request:InputRequest)=>void;
  closedInTransaction?:(request:InputRequest)=>void;
  /** #374: a new card, inside its insert. A retry of the same card returns before this. */
  askedInTransaction?:(request:InputRequest)=>void;
}

/** Pre-check for revise before async work (cold reader): closed, ticket-card guard, stale revision and schema. */
export function assertReviseAllowed(r:InputRequest,revision:number,document:unknown,viaTicket=false) {
  const doc=QuestionSchema.parse(document);
  if(r.answer||r.closed)throw new AttentionError('REQUEST_CLOSED');
  if(!viaTicket&&(isTicketCard(r.document)||isLegacyTicketCard(r.document)||isTicketCard(doc)))throw new AttentionError('TICKET_CARD_REVISION');
  if(r.revision!==revision)throw new AttentionError('STALE_QUESTION');
  return doc;
}
export class AttentionStore {
  private drafts: QuestionDrafts;
  /** #409: set by the service: the topics a card's concept ids name now (server/question-concepts.ts, conceptTopicsOf). */
  conceptTopics?: (document: unknown, previous: import('../shared/attention').CardConceptTopics | null) => import('../shared/attention').CardConceptTopics | null;
  /**
   * `admit` is the one turn check (ManagedInput.admit). Every method that acts for a caller runs it first, in the same tick as its read
   * or change, after all the asynchronous reads of the route. So a route cannot forget it. `askInTransaction` is the one exception:
   * Board workers and settings proposals use it, not the input route.
   */
  constructor(readonly db: DatabaseSync,private answerDelivery?:AnswerDeliveryHooks,
    private workLink?:(sessionId:string,reference?:string)=>{assignmentId:string|null;ticketId:string|null},
    private admit?:(caller:Caller)=>void,
    private priority?:(id:string)=>CataloguePriority|undefined) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS input_requests(id TEXT PRIMARY KEY, owner TEXT NOT NULL, creation_hash TEXT NOT NULL, payload TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS input_answers(request_id TEXT PRIMARY KEY, question_id TEXT NOT NULL, payload_hash TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS input_revisions(question_id TEXT NOT NULL, revision INTEGER NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(question_id,revision));
      CREATE TABLE IF NOT EXISTS agent_preferences(id TEXT PRIMARY KEY, archived_at TEXT);
      CREATE TABLE IF NOT EXISTS question_concept_pins(question_id TEXT NOT NULL, base_revision INTEGER NOT NULL, content_hash TEXT NOT NULL, topics TEXT NOT NULL, PRIMARY KEY(question_id,base_revision,content_hash));
    `);
    this.drafts = new QuestionDrafts(db);
    const columns = new Set((this.db.prepare('PRAGMA table_info(agent_preferences)').all() as {name:string}[]).map(c => c.name));
    for (const [name, type] of [['title_override','TEXT'], ['pinned','INTEGER NOT NULL DEFAULT 0'], ['promoted','INTEGER NOT NULL DEFAULT 0'],
      ['pinned_at','TEXT'], ['updated_at','TEXT'], ['revision','INTEGER NOT NULL DEFAULT 0']]) {
      if (!columns.has(name)) this.db.exec(`ALTER TABLE agent_preferences ADD COLUMN ${name} ${type}`);
    }
  }
  private transaction<T>(fn:()=>T):T {
    const name = `attention_${randomUUID().replaceAll('-', '')}`;
    this.db.exec(`SAVEPOINT ${name}`);
    try {const v=fn();this.db.exec(`RELEASE ${name}`);return v;}catch(e){this.db.exec(`ROLLBACK TO ${name}`);this.db.exec(`RELEASE ${name}`);throw e;}
  }
  private save(r:InputRequest) {
    const {importance,learning,priority,...stored}=r;
    this.db.prepare('UPDATE input_requests SET payload=? WHERE id=?').run(JSON.stringify(stored),r.id);
    return this.withMatrix(stored);
  }
  get(id:string):InputRequest {
    const row=this.db.prepare('SELECT payload FROM input_requests WHERE id=?').get(id) as any;
    if(!row)throw new AttentionError('REQUEST_NOT_FOUND',404);
    const r=JSON.parse(row.payload) as InputRequest;
    if (r.revision > 1 && r.document?.parts && r.earlierSteps === undefined) {
      const revisions = (this.db.prepare('SELECT payload FROM input_revisions WHERE question_id=? AND revision<=? ORDER BY revision').all(id, r.revision) as { payload: string }[]).map(row => JSON.parse(row.payload) as InputRequest);
      const removed = new Map<string, string>();
      for (let i = 1; i < revisions.length; i++) {
        const current = revisions[i], remaining = new Set(current.document?.parts?.map(part => part.step));
        for (const step of remaining) if (step) removed.delete(step);
        for (const part of revisions[i - 1].document?.parts ?? []) if (part.step && !remaining.has(part.step)) removed.set(part.step, current.revisedAt ?? current.evidence.observedAt);
      }
      r.earlierSteps = [...removed].map(([id, at]) => ({ id, at }));
    }
    if(r.waitingClient&&Date.now()-Date.parse(r.waitingClient.seenAt)>=15000)r.waitingClient.connected=false;
    return this.withMatrix(r);
  }
  private withMatrix(r:InputRequest):InputRequest {
    const priority=this.priority?.(r.id);
    return {...r,priority,...requestMatrix({...r,priority})};
  }
  /** #350: his answered practice cards on one capability, newest first: when he sent and which task it was. */
  practiceAttempts(capabilityId:string):{at:string;taskId:string|null}[] {
    const rows=this.db.prepare("SELECT payload FROM input_requests WHERE json_extract(payload,'$.document.practice.capabilityId')=?").all(capabilityId) as {payload:string}[];
    return rows.flatMap(row=>{const r=JSON.parse(row.payload) as InputRequest,at=answeredAt(r);return at?[{at,taskId:r.document?.practice?.taskId??null}]:[];}).sort((a,b)=>b.at.localeCompare(a.at));
  }
  /** #350: when he last answered a card that links a page or a document (`/artifacts/<id>` or `/bibliotheque/<id>`). */
  lastAnswerLinking(path:string):string|null {
    const rows=this.db.prepare('SELECT payload FROM input_requests WHERE instr(payload,?)>0').all(path) as {payload:string}[];
    return rows.map(row=>answeredAt(JSON.parse(row.payload) as InputRequest)).filter((at):at is string=>!!at).sort().at(-1)??null;
  }
  private listCache:{version:string;rows:InputRequest[]}|null=null;
  private dbVersion():string {
    return `${(this.db.prepare('SELECT total_changes() AS n').get() as {n:number}).n}:${(this.db.prepare('PRAGMA data_version').get() as {data_version:number}).data_version}`;
  }
  list():InputRequest[] {
    const version=this.dbVersion();
    if(this.listCache&&this.listCache.version===version)return this.listCache.rows.slice();
    const rows=(this.db.prepare('SELECT payload FROM input_requests ORDER BY rowid DESC').all() as any[]).map(r=>this.withMatrix(JSON.parse(r.payload)));
    this.listCache={version,rows};
    return rows.slice();
  }
  ask(caller:Caller, raw:unknown, confirmed?:()=>void):InputRequest {
    return this.transaction(()=>{this.admit?.(caller);return this.askInTransaction(caller,raw,confirmed);});
  }
  /** Internal only. The caller commits this card with its durable inactivity observation in the same transaction. */
  /** Internal only. A Board worker (not an agent session) asks Owner; `owner` is the worker's stable identity. */
  askSystemInTransaction(input:{requestId:string;owner:string;ref:string;system:NonNullable<InputRequest['system']>;document:QuestionDocument;observedAt:string}):InputRequest{
    const r=this.askInTransaction({sessionId:input.owner,parent:input.owner,toolUseId:input.ref,attribution:'connection'},{requestId:input.requestId,document:input.document});
    r.system=input.system;r.evidence={source:'La Régie worker observation',ref:input.ref,observedAt:input.observedAt};
    this.db.prepare('UPDATE input_revisions SET payload=? WHERE question_id=? AND revision=?').run(JSON.stringify(r),r.id,r.revision);
    return this.save(r);
  }
  /**
   * #111 safety net. A decision page with no card for 5 minutes gets one Board card, asked for its creator: his answer
   * reaches the creator through the normal delivery. One card per page; a real card that links the page replaces it.
   */
  askPageGo(input:{page:{id:string;title:string;version:number};creator:string;observedAt:string;owner?:string|null}):InputRequest|null{
    return this.transaction(()=>{
      const id=pageGoId(input.page.id);
      if(this.db.prepare('SELECT 1 FROM input_requests WHERE id=?').get(id))return null;
      const native=input.creator.split(':')[1]??input.creator;
      // #610: an agent-written title is shown only when it is plain; else « une page de <agent or project> ».
      const raw=input.page.title.trim().slice(0,200),owner=input.owner?.trim();
      const plain=raw&&!rawDataIn(raw).length?raw:null,who=owner&&!rawDataIn(owner).length?`Une page de ${owner.slice(0,80)}`:'Une page d’un agent';
      const subject=plain?`La page « ${plain} »`:who,link=(plain??'la page').replace(/[[\]]/g,'');
      const r=this.askInTransaction({sessionId:input.creator,parent:native,toolUseId:`page-go:${input.page.id}`,attribution:'connection'},{requestId:pageGoUuid(input.page.id),document:{
        // #443: never a card without options on a decision page: « Go » and « Not yet », and his words in the text box.
        // #610: a fixed text in his words, two lines; the buttons are the two answers the question names.
        schema:'board.question/1',format:'choose',purpose:'decision',importance:'important',learning:'low',title:'Ton go sur une page',
        ask:`${subject} attend ta décision. Tu donnes ton go, ou tu dis ce qu’il faut changer ?`,subject:'other',liveExempt:'The safety net asks for a go on the whole page; an option changes nothing on it.',
        options:[{id:'go',label:'Go'},{id:'not-yet',label:'Pas encore : je dis quoi changer',needsNote:true}],
        context:[{type:'text',md:`Ouvre [${link}](/artifacts/${input.page.id}) pour la lire. Son agent n’a pas posé de carte : ta réponse lui revient.`}],
        accepts:{text:true}}});
      r.pageGo={pageId:input.page.id,version:input.page.version};r.evidence={source:'La Régie safety net',ref:`page:${input.page.id}`,observedAt:input.observedAt};
      this.db.prepare('UPDATE input_revisions SET payload=? WHERE question_id=? AND revision=?').run(JSON.stringify(r),r.id,r.revision);
      return this.save(r);
    });
  }
  /** A real card that links a page replaces its open, unanswered safety-net card: one item, not two (#111). */
  private replacePageGo(card:InputRequest){
    if(card.pageGo)return;
    for(const pageId of linkedPageIds(card)){
      if(card.id===pageGoId(pageId))continue;
      const row=this.db.prepare('SELECT payload FROM input_requests WHERE id=?').get(pageGoId(pageId)) as {payload:string}|undefined;
      if(!row)continue;
      const net=JSON.parse(row.payload) as InputRequest;
      if(net.answer||net.chatAnswer||net.closed||net.disposition?.deletedAt)continue;
      this.drafts.clear(net.id);
      this.db.prepare('DELETE FROM input_revisions WHERE question_id=?').run(net.id);
      this.db.prepare('DELETE FROM input_requests WHERE id=?').run(net.id);
    }
  }
  /** Deletes one safety-net card, only while it is unanswered, not closed and not deleted. Returns true when it was deleted. */
  removeOpenPageGo(id:string):boolean{
    return this.transaction(()=>{
      const row=this.db.prepare('SELECT payload FROM input_requests WHERE id=?').get(id) as {payload:string}|undefined;
      if(!row)return false;
      const net=JSON.parse(row.payload) as InputRequest;
      if(!net.pageGo||net.answer||net.chatAnswer||net.conversationAnswer||net.closed||net.disposition?.deletedAt)return false;
      this.drafts.clear(net.id);
      this.db.prepare('DELETE FROM input_revisions WHERE question_id=?').run(net.id);
      this.db.prepare('DELETE FROM input_requests WHERE id=?').run(net.id);
      return true;
    });
  }
  /** Caller owns the transaction when publication must commit with another durable request. */
  askInTransaction(caller:Caller, raw:unknown, confirmed?:()=>void):InputRequest {
    const input=AskSchema.parse(raw), id=`input:${input.requestId}`, creationHash=hash(input);
      const prior=this.db.prepare('SELECT owner,creation_hash FROM input_requests WHERE id=?').get(id) as any;
      if(prior) {
        if(!ownsCard(caller,prior.owner,id) || prior.creation_hash!==creationHash)throw new AttentionError('QUESTION_CONFLICT');
        confirmed?.();
        return this.get(id);
      }
      if (input.follows) { const p=this.get(input.follows);if(!ownsCard(caller,p.asker.sessionId,p.id,p.asker.role))throw new AttentionError('QUESTION_OWNER',403); }
      const at=now(), document=input.document as QuestionDocument|undefined;
      const r:InputRequest={
        ...this.workLink?.(caller.sessionId,document?.ticket?.ticket),
        id,revision:1,contentHash:hash([document??null,input.question??null,input.context??null]),document:document??null,follows:input.follows??null,
        ...(input.answerIn?{answerIn:input.answerIn}:{}),
        origin:'board-tool',kind:'question',asker:{sessionId:caller.sessionId,attribution:caller.attribution,...(caller.runId?{runId:caller.runId}:{}),...(caller.role ? { role: caller.role.name } : {})},
        text:document?.ask??input.question!,context:input.context??document?.why??null,options:document?.options?.map(o=>({id:o.id,label:o.label}))??[],
        allowText:true,askedAt:at,evidence:{source:caller.runId?'Managed role MCP connection':'Native MCP tool call',ref:caller.toolUseId,observedAt:at},
        closed:null,answer:null,waitingClient:null,routes:[{kind:'tool-response',target:caller.sessionId,available:true,reason:null}],
      };
      // #409: the topics the card's concept ids named when the route checked it (pinned), beside the submitted ids.
      const topics=this.pinnedConceptTopics({id,base:0,contentHash:r.contentHash})??this.conceptTopics?.(document??null,null);if(topics)r.conceptTopics=topics;
      this.db.prepare('INSERT INTO input_requests VALUES(?,?,?,?)').run(id,caller.sessionId,creationHash,JSON.stringify(r));
      this.db.prepare('INSERT INTO input_revisions VALUES(?,?,?)').run(id,1,JSON.stringify(r));
      this.replacePageGo(r);
      this.answerDelivery?.askedInTransaction?.(r);
      confirmed?.();
      return this.withMatrix(r);
  }
  assertOwner(id:string,caller:Caller) {
    this.admit?.(caller);
    const r=this.get(id);
    if(r.origin!=='board-tool'||!ownsCard(caller,r.asker.sessionId,r.id,r.asker.role))throw new AttentionError('QUESTION_OWNER',403);
    return this.noteRoleMove(r,caller)?this.save(r):r;
  }
  /** #464: log once on the card that the role's current session took it over from an earlier session of that role. */
  private noteRoleMove(r:InputRequest,caller:Pick<Caller,'sessionId'|'priorSessionIds'|'cardProofs'|'role'|'releasedSessionIds'>):boolean{
    const role=roleTakeover(caller,r.asker.sessionId,r.asker.role);
    if(!role||r.roleMoves?.at(-1)?.to===caller.sessionId)return false;
    const from=r.roleMoves?.at(-1)?.to??r.asker.sessionId;
    r.roleMoves=[...(r.roleMoves??[]),{role,from,to:caller.sessionId,at:now()}].slice(-20);
    return true;
  }
  /** Human request, saved before dispatch. A retry keeps its exact text and native send ID. */
  requestClarification(id:string,raw:unknown) {
    const input=z.object({requestId:z.string().uuid(),revision:z.number().int().positive(),contentHash:short(64),text:short(8000)}).strict().parse(raw);
    return this.transaction(()=>{
      const r=this.get(id), old=r.clarifications?.find(item=>item.id===input.requestId);
      if(old) { if(old.text!==input.text||old.revision!==input.revision)throw new AttentionError('ANSWER_CONFLICT'); return r; }
      if(r.answer||r.closed||r.chatAnswer)throw new AttentionError('REQUEST_CLOSED');
      if(r.revision!==input.revision||r.contentHash!==input.contentHash)throw new AttentionError('STALE_QUESTION');
      if((r.clarifications?.length??0)>=30)throw new AttentionError('CLARIFICATION_LIMIT',400);
      r.clarifications=[...(r.clarifications??[]),{id:input.requestId,text:input.text,question:r.document?.ask??r.text,revision:r.revision,at:now(),state:'sending'}];
      return this.save(r);
    });
  }
  /**
   * #463: his feedback on the form of a card, apart from his answer. It works on an open, answered or closed card, since
   * the form can be unclear after he answered. The same request id with the same text is a safe replay.
   */
  addFeedback(id:string,raw:unknown) {
    const input=FeedbackSchema.parse(raw);
    const about=input.aboutRef?{aboutRef:input.aboutRef}:input.aboutBlockIndex!==undefined?{aboutBlockIndex:input.aboutBlockIndex}:{};
    return this.transaction(()=>{
      const r=this.get(id), old=r.feedback?.find(item=>item.id===input.requestId);
      if(old){ if(old.text!==input.text||old.revision!==input.revision||JSON.stringify(old.aboutRef??null)!==JSON.stringify(input.aboutRef??null)||(old.aboutBlockIndex??null)!==(input.aboutBlockIndex??null))throw new AttentionError('ANSWER_CONFLICT'); return r; }
      if(r.origin!=='board-tool')throw new AttentionError('FEEDBACK_NOT_A_BOARD_CARD',400);
      if(input.revision>r.revision)throw new AttentionError('STALE_QUESTION');
      if((r.feedback?.length??0)>=30)throw new AttentionError('FEEDBACK_LIMIT',400);
      // Lot 2B: a follow-up names a block that this card's content holds.
      if(input.aboutBlockIndex!==undefined&&input.aboutBlockIndex>=(r.document?.content?.length??0))throw new AttentionError('FEEDBACK_BLOCK_UNKNOWN',400);
      r.feedback=[...(r.feedback??[]),{id:input.requestId,revision:input.revision,text:input.text,at:now(),...about}];
      return this.save(r);
    });
  }
  /** #463: feedback on this caller's cards that waits for its reply, oldest first. */
  feedbackFor(caller:Pick<Caller,'sessionId'|'priorSessionIds'|'cardProofs'|'role'|'releasedSessionIds'>){
    return this.list().filter(r=>r.origin==='board-tool'&&!r.disposition?.deletedAt&&ownsCard(caller,r.asker.sessionId,r.id,r.asker.role))
      .flatMap(r=>(r.feedback??[]).filter(f=>!f.reply).map(f=>({questionId:r.id,title:r.document?.title??r.text.split('\n')[0],feedbackId:f.id,revision:f.revision,text:f.text,at:f.at,
        ...(f.aboutRef?{aboutRef:f.aboutRef}:{}),...(f.aboutBlockIndex!==undefined?{aboutBlockIndex:f.aboutBlockIndex}:{})})))
      .sort((a,b)=>a.at.localeCompare(b.at));
  }
  clarificationDelivery(id:string,requestId:string,error?:string) {
    return this.transaction(()=>{
      const r=this.get(id), item=r.clarifications?.find(c=>c.id===requestId);
      if(!item)throw new AttentionError('REQUEST_NOT_FOUND',404);
      if(item.state!=='clarified'){item.state=error?'failed':'clarifying';if(error)item.error=error;else delete item.error;}
      return this.save(r);
    });
  }
  revisions(id:string) {
    this.get(id);
    return (this.db.prepare('SELECT payload FROM input_revisions WHERE question_id=? ORDER BY revision DESC').all(id) as {payload:string}[]).map(row=>{const r=JSON.parse(row.payload) as InputRequest;return {revision:r.revision,document:r.document};});
  }
  /**
   * #409: the key the route pins a concept resolution to: the card id, the revision the operation starts from (0 for an
   * ask), and the content hash it will store. The same operation repeated has the same key; the same content sent again
   * from a later revision is a new operation, checked again. Null when the input is invalid.
   */
  askKey(raw:unknown):ConceptPinKey|null {
    const parsed=AskSchema.safeParse(raw);if(!parsed.success)return null;
    return {id:`input:${parsed.data.requestId}`,base:0,contentHash:hash([parsed.data.document??null,parsed.data.question??null,parsed.data.context??null])};
  }
  reviseKey(id:string,base:unknown,document:unknown):ConceptPinKey|null {
    const parsed=QuestionSchema.safeParse(document);
    return parsed.success&&Number.isInteger(base)?{id,base:base as number,contentHash:hash([parsed.data])}:null;
  }
  /**
   * #409: the resolution checked by the route, stored exactly when the proof arrives, whatever the tree became meanwhile.
   * The first pin of an operation wins: the same operation repeated reuses it, never overwrites it.
   */
  pinConceptTopics(key:ConceptPinKey,topics:import('../shared/attention').CardConceptTopics) {
    this.db.prepare('INSERT OR IGNORE INTO question_concept_pins VALUES(?,?,?,?)').run(key.id,key.base,key.contentHash,JSON.stringify(topics));
  }
  /** #409: this same operation was already checked and pinned. */
  hasConceptPin(key:ConceptPinKey):boolean { return this.pinnedConceptTopics(key)!==null; }
  private pinnedConceptTopics(key:ConceptPinKey):import('../shared/attention').CardConceptTopics|null {
    const row=this.db.prepare('SELECT topics FROM question_concept_pins WHERE question_id=? AND base_revision=? AND content_hash=?').get(key.id,key.base,key.contentHash) as {topics:string}|undefined;
    return row?JSON.parse(row.topics):null;
  }
  /** #409: this exact ask was already delivered (same requestId, same content): a retry gets its receipt, not a new check. */
  delivered(raw:unknown):boolean {
    const parsed=AskSchema.safeParse(raw);if(!parsed.success)return false;
    const prior=this.db.prepare('SELECT creation_hash FROM input_requests WHERE id=?').get(`input:${parsed.data.requestId}`) as {creation_hash:string}|undefined;
    return prior?.creation_hash===hash(parsed.data);
  }
  /** viaTicket: the document was built by ticketDocument from board_ask_ticket fields. */
  revise(id:string,caller:Caller,revision:number,document:unknown,viaTicket=false) {
    const doc=QuestionSchema.parse(document);
    return this.transaction(()=>{
      const r=this.assertOwner(id,caller);
      if(r.answer||r.closed)throw new AttentionError('REQUEST_CLOSED');
      // Ticket cards (learning decision 2026-10-26) change only through the ticket validator.
      if(!viaTicket&&(isTicketCard(r.document)||isLegacyTicketCard(r.document)||isTicketCard(doc)))throw new AttentionError('TICKET_CARD_REVISION');
      if(r.revision!==revision)throw new AttentionError('STALE_QUESTION');
      const previous=structuredClone(r);
      const remaining = new Set(doc.parts?.map(part => part.step));
      const removed = previous.document?.parts?.filter(part => part.step && !remaining.has(part.step)) ?? [];
      r.earlierSteps = [...(r.earlierSteps ?? []).filter(old => !remaining.has(old.id)), ...removed.map(part => ({ id: part.step!, at: now() }))];
      r.revision++;r.document=doc;r.text=doc.ask;r.context=doc.why??null;r.options=doc.options?.map(o=>({id:o.id,label:o.label}))??[];
      if(this.workLink)Object.assign(r,this.workLink(caller.sessionId,doc.ticket?.ticket));
      r.contentHash=hash([doc]);r.evidence.observedAt=now();r.revisedAt=r.evidence.observedAt;
      // #409: what the route checked (pinned); else an id the card already held keeps its topic and a new id names the current tree's.
      const topics=this.pinnedConceptTopics({id,base:revision,contentHash:r.contentHash})??this.conceptTopics?.(doc,previous.conceptTopics??null);if(topics)r.conceptTopics=topics;else delete r.conceptTopics;
      for (const item of r.clarifications??[]) if ((item.state==='clarifying'||item.state==='sending')&&item.revision<r.revision) {
        const changed:string[]=[];
        for(const field of ['ask','comesFrom','standsNow','content','preview','context','parts','options'] as const)
          if(JSON.stringify(previous.document?.[field])!==JSON.stringify(r.document?.[field]))changed.push(field);
        for(const lens of r.document?.decision?.lenses??[])if(JSON.stringify(previous.document?.decision?.lenses.find(l=>l.id===lens.id))!==JSON.stringify(lens))changed.push(`lens:${lens.id}`);
        if (JSON.stringify(previous.document?.decision?.scenario)!==JSON.stringify(r.document?.decision?.scenario) || JSON.stringify(previous.document?.decision?.timing)!==JSON.stringify(r.document?.decision?.timing)) changed.push('decision');
        if (changed.length) {item.state='clarified';item.resolvedRevision=r.revision;item.changed=changed;}
      }
      this.drafts.revise(previous,r);
      this.db.prepare('INSERT INTO input_revisions VALUES(?,?,?)').run(id,r.revision,JSON.stringify(r));
      this.replacePageGo(r);
      return this.save(r);
    });
  }
  answer(id:string,raw:AnswerInput):InputRequest {
    const input=AnswerSchema.parse(raw), payloadHash=hash([id,input]);
    let changed=false;
    const saved=this.transaction(()=>{
      const r=this.get(id);
      const prior=this.db.prepare('SELECT * FROM input_answers WHERE request_id=?').get(input.requestId) as any;
      if(prior) {
        if(prior.question_id!==id||prior.payload_hash!==payloadHash)throw new AttentionError('ANSWER_CONFLICT');
        return r;
      }
      if(r.answer)throw new AttentionError('ALREADY_ANSWERED');
      if(r.closed)throw new AttentionError('REQUEST_CLOSED');
      if(r.revision!==input.revision||r.contentHash!==input.contentHash)throw new AttentionError('STALE_QUESTION');
      // Native approvals are never converted into generic messages or synthetic approvals.
      const route=r.routes.find(v=>v.kind===input.route&&v.available);
      if(r.kind==='permission'||r.origin!=='board-tool'||route?.kind!=='tool-response')throw new AttentionError('ANSWER_ROUTE_UNAVAILABLE');
      let parts: ReturnType<typeof answerParts> | undefined;
      if(r.document?.parts) {
        if(!input.parts || input.choice || input.step || input.code || input.text) throw new AttentionError('INVALID_ANSWER',400);
        try { parts=answerParts(r.document.parts,input.parts); } catch(e) { throw new AttentionError((e as Error).message,400); }
      } else if(input.parts) throw new AttentionError('INVALID_ANSWER',400);
      const choice=input.choice?r.document?.options?.find(o=>o.id===input.choice):undefined;
      const steps=r.document?.context?.flatMap(b=>b.type==='steps'?b.steps:[])??[];
      const selectedStep=input.step?steps.find(s=>s.id===input.step):undefined;
      if(input.choice&&!choice||input.step&&(!selectedStep||!r.document?.accepts.step)||input.code&&!r.document?.accepts.code)throw new AttentionError('INVALID_ANSWER',400);
      const text=input.text?.trim()??'',code=input.code?.trim()??'';
      if(!parts&&!text&&!code&&!choice&&!selectedStep)throw new AttentionError('EMPTY_ANSWER',400);
      if(choice?.needsNote&&!text)throw new AttentionError('NOTE_REQUIRED',400);
      const rendered=parts?renderParts(r.document!.parts!,parts):renderPlainAnswer({choiceLabel:choice?.label,stepText:selectedStep?.text,text,code});
      if(Buffer.byteLength(rendered)>ANSWER_MAX_BYTES)throw new AttentionError('ANSWER_TOO_LARGE',400);
      r.answer={requestId:input.requestId,text,route:route.kind,deliveredTo:route.target!,savedAt:now(),receiptId:input.requestId,
        collected:null,uncertain:false,revision:r.revision,contentHash:r.contentHash,choice:input.choice??null,step:input.step??null,code:code||null,rendered,...(parts?{parts}:{})};
      if (input.decision) {
        const card = r.document?.decision;
        if (!card || input.decision.opened.some(id => !card.lenses.some(l => l.id === id)) || input.decision.openedBeforeChoice.some(id => !input.decision!.opened.includes(id))) throw new AttentionError('INVALID_ANSWER',400);
        r.answer.decision = { ...input.decision, scenario:card.scenario, agentPick:card.agentView.pick, agentReason:card.agentView.reason,
          references:card.lenses.flatMap(l => l.cells.flatMap(c => c.blocks.flatMap(b => b.type === 'references' ? b.items : []))) };
      }
      this.drafts.clear(id);
      this.db.prepare('INSERT INTO input_answers VALUES(?,?,?)').run(input.requestId,id,payloadHash);
      this.save(r);this.answerDelivery?.savedInTransaction(r);this.closeChatTwins(r);changed=true;return r;
    });
    if(changed)this.answerDelivery?.committed(saved);
    return saved;
  }
  /**
   * An important question is asked in his chat and posted as a card (#111): either answer closes both. When the card
   * is answered, the same agent's open chat question asked after it, with the same question, closes in the Inbox.
   * The agent receives the card answer through the normal delivery. Only text the agent wrote twice links them.
   */
  private closeChatTwins(card:InputRequest){
    const norm=(value:string|null|undefined)=>(value??'').toLowerCase().replace(/[\s*_`"'’“”?.!:;,]+/g,' ').trim();
    const asks=[card.document?.ask,card.document?.title,card.text].map(norm).filter(v=>v.length>=12);
    if(!asks.length)return;
    const since=Date.parse(card.revisedAt??card.askedAt);
    for(const row of this.db.prepare('SELECT payload FROM input_requests WHERE owner=?').all(card.asker.sessionId) as {payload:string}[]){
      const twin=JSON.parse(row.payload) as InputRequest;
      if(twin.origin!=='native'||twin.kind!=='question'||twin.closed||twin.conversationAnswer||Date.parse(twin.askedAt)<since)continue;
      const text=norm(twin.text);
      if(text.length<12||!asks.some(ask=>text.includes(ask)||ask.includes(text)))continue;
      twin.closed={at:now(),by:'source-resolved',reason:`Answered on the card ${card.id}.`};
      this.save(twin);
    }
  }
  /**
   * Records your chat message as the answer to a card its own agent asked. One message answers one card,
   * and a card keeps its first linked message. The caller found the message in its own conversation.
   */
  linkChatAnswer(id:string,caller:Caller,input:{revision:number;message:{at:string;text:string;id:string;via?:'chat-question'}}):InputRequest {
    let changed=false;
    const saved=this.transaction(()=>{
      this.admit?.(caller);
      const r=this.get(id);
      if(!ownsCard(caller,r.asker.sessionId,r.id,r.asker.role)||r.origin==='native')throw new AttentionError('QUESTION_OWNER',403);
      if(r.chatAnswer){if(r.chatAnswer.nativeMessageId===input.message.id)return r;throw new AttentionError('ALREADY_ANSWERED');}
      if(r.answer)throw new AttentionError('ALREADY_ANSWERED');
      if(r.disposition?.deletedAt||r.disposition?.refusedAt||r.closed&&r.closed.by!=='source-resolved')throw new AttentionError('REQUEST_CLOSED');
      if(r.revision!==input.revision)throw new AttentionError('STALE_QUESTION');
      // An answer must follow the revision it answers: a reply to the first wording never answers a later one.
      if(Date.parse(input.message.at)<Date.parse(r.revisedAt??r.askedAt))throw new AttentionError('CHAT_MESSAGE_BEFORE_QUESTION',400);
      const other=this.list().find(o=>o.id!==id&&(ownsCard(caller,o.asker.sessionId,o.id,o.asker.role)||o.asker.sessionId===r.asker.sessionId)&&o.chatAnswer?.nativeMessageId===input.message.id);
      if(other)throw new AttentionError('CHAT_MESSAGE_ALREADY_LINKED');
      r.chatAnswer={text:input.message.text,nativeMessageId:input.message.id,at:input.message.at,linkedAt:now(),revision:r.revision,...(input.message.via?{via:input.message.via}:{})};
      const closing=!r.closed;if(closing)r.closed={at:input.message.at,by:'source-resolved'};
      this.save(r);this.answerDelivery?.savedInTransaction(r);if(closing)this.answerDelivery?.closedInTransaction?.(r);changed=true;return r;
    });
    if(changed)this.answerDelivery?.committed(saved);
    return saved;
  }
  close(id:string,revision:number,contentHash:string,by:NonNullable<InputRequest['closed']>['by']='user',source?:{closedBy:{sessionId:string;label:string};continuedFrom?:string;reason?:string}) {
    return this.transaction(()=>{
      const r=this.get(id);
      if(r.revision!==revision||r.contentHash!==contentHash)throw new AttentionError('STALE_QUESTION');
      // Your own close replaces a closure only inferred from your next chat message, which was never an answer.
      const inferred=isInferredClosure(r);
      if(!r.closed||inferred&&by==='user')r.closed={at:now(),by,...(by==='source-cancelled'?source:{})};
      this.save(r);this.answerDelivery?.closedInTransaction?.(r);return r;
    });
  }
  disposition(id:string,raw:unknown) {
    const input=z.object({revision:z.number().int().min(1),contentHash:z.string().regex(/^[a-f0-9]{64}$/),
      action:z.enum(['refuse','delete','restore']),reason:z.string().trim().max(800).optional()}).strict().parse(raw);
    return this.transaction(()=>{
      const r=this.get(id);
      if(r.revision!==input.revision||r.contentHash!==input.contentHash)throw new AttentionError('STALE_QUESTION');
      const d=r.disposition??{deletedAt:null,refusedAt:null,reason:null};
      if(input.action==='refuse'){
        if(r.answer)throw new AttentionError('ALREADY_ANSWERED');
        if(r.closed&&r.closed.by!=='user-refused')throw new AttentionError('REQUEST_CLOSED');
        d.refusedAt??=now();d.reason=input.reason??d.reason;r.closed={at:d.refusedAt,by:'user-refused'};
      }else if(input.action==='delete'){
        const at=d.deletedAt??now();d.deletedAt=at;d.deletedBy='owner';
        if(!r.answer&&(!r.closed||isInferredClosure(r))){if(r.closed&&r.closed.by!=='user-deleted'&&r.closed.by!=='agent-deleted')d.closedBeforeDelete=r.closed;r.closed={at,by:'user-deleted',reason:'supprimée par Owner'};}
      }else{
        d.deletedAt=null;delete d.deletedBy;
        if(r.closed?.by==='user-deleted'||r.closed?.by==='agent-deleted')r.closed=d.closedBeforeDelete??null;delete d.closedBeforeDelete;
      }
      r.disposition=d;this.save(r);if(r.closed||d.deletedAt)this.answerDelivery?.closedInTransaction?.(r);return r;
    });
  }
  /** #600: any confirmed agent may soft-delete any card (including another agent's card). Closes unanswered cards for the asker. */
  deleteByActor(id:string,actor:{sessionId:string;label:string},reason?:string|null):InputRequest {
    return this.transaction(()=>{
      const r=this.get(id);
      const d=r.disposition??{deletedAt:null,refusedAt:null,reason:null};
      const at=d.deletedAt??now();
      const trimmed=reason?.trim()?reason.trim().slice(0,800):null;
      d.deletedAt=at;d.deletedBy=actor.label||actor.sessionId;
      if(trimmed)d.reason=trimmed;
      if(!r.answer&&(!r.closed||isInferredClosure(r))){
        if(r.closed&&r.closed.by!=='user-deleted'&&r.closed.by!=='agent-deleted')d.closedBeforeDelete=r.closed;
        r.closed={at,by:'agent-deleted',closedBy:{sessionId:actor.sessionId,label:actor.label},reason:trimmed??`supprimée par ${actor.label||actor.sessionId}`};
      }
      r.disposition=d;this.save(r);if(r.closed||d.deletedAt)this.answerDelivery?.closedInTransaction?.(r);return r;
    });
  }
  /** #600: any confirmed agent may restore a soft-deleted card, reopening it if it was closed by delete. */
  restoreByActor(id:string):InputRequest {
    return this.transaction(()=>{
      const r=this.get(id);
      const d=r.disposition??{deletedAt:null,refusedAt:null,reason:null};
      d.deletedAt=null;delete d.deletedBy;
      if(r.closed?.by==='user-deleted'||r.closed?.by==='agent-deleted')r.closed=d.closedBeforeDelete??null;
      delete d.closedBeforeDelete;
      r.disposition=d;this.save(r);return r;
    });
  }
  touch(id:string,caller:Caller):InputRequest {
    const r=this.assertOwner(id,caller);r.waitingClient={seenAt:now(),connected:true};return this.save(r);
  }
  collect(id:string,caller:Caller,receiptId:string):InputRequest {
    return this.transaction(()=>this.collectInTransaction(id,caller,receiptId));
  }
  /** The caller owns the transaction, including any delivery and queue changes. */
  collectInTransaction(id:string,caller:Caller,receiptId:string,evidence:'tool-client'|'transcript'='tool-client'):InputRequest {
    const r=this.assertOwner(id,caller);
    if(!r.answer||r.answer.requestId!==receiptId)throw new AttentionError('ANSWER_NOT_FOUND');
    if(!r.answer.collected)r.answer.collected={at:now(),evidence};
    r.waitingClient=null;this.save(r);this.answerDelivery?.collectedInTransaction(r);return r;
  }
  /**
   * The answer this card already holds, or null: a sent answer, an answer linked from chat, or a saved draft with at
   * least one part filled. Used to refuse an agent cancel that would lose it. Never returned by a poll or mailbox.
   */
  heldAnswer(id:string):{kind:'sent'|'chat'|'draft';text:string;at:string|null}|null {
    const r=this.get(id);
    if(r.answer)return {kind:'sent',text:r.answer.rendered,at:r.answer.savedAt};
    if(r.chatAnswer)return {kind:'chat',text:r.chatAnswer.text,at:r.chatAnswer.at};
    if(!r.document?.parts)return null;
    const draft=this.drafts.read(r),lines:string[]=[];
    for(const part of r.document.parts){
      const value=draft.parts[part.id];if(!value)continue;
      const label=value.choice?part.options?.find(o=>o.id===value.choice)?.label??value.choice:null;
      const text=value.skip?'skipped':[label,value.text?.trim()].filter(Boolean).join(': ');
      if(text)lines.push(`${part.id}: ${text}`);
    }
    return lines.length?{kind:'draft',text:lines.join('; '),at:draft.savedAt??null}:null;
  }
  /**
   * #449: his open cards with a saved draft (at least one part chosen, written or skipped), newest first. Human routes
   * only: Today's « Reprendre » line. Never an answered, closed or deleted card.
   */
  savedDrafts():{request:InputRequest;savedAt:string;parts:number}[] {
    const open=new Map(this.list().filter(r=>tabOf(r)==='owe'&&r.document?.parts).map(r=>[r.id,r]));
    return this.drafts.all().flatMap(({id,draft})=>{
      const r=open.get(id);if(!r||!draft.savedAt||draft.revision!==r.revision)return [];
      const parts=Object.values(draft.parts).filter(v=>v.skip||v.choice||v.text?.trim()).length;
      return parts?[{request:r,savedAt:draft.savedAt,parts}]:[];
    }).sort((a,b)=>b.savedAt.localeCompare(a.savedAt));
  }
  /** Human routes only. A draft is never returned by an agent input route. */
  draft(id:string) {
    const r=this.get(id);
    if(!r.document?.parts)throw new AttentionError('INVALID_ANSWER',400);
    return this.drafts.read(r);
  }
  saveDraft(id:string,raw:unknown) {
    const input=PartsDraftInputSchema.parse(raw);
    return this.transaction(()=>{
      const r=this.get(id);
      if(r.answer||r.closed)throw new AttentionError('REQUEST_CLOSED');
      if(r.revision!==input.revision||r.contentHash!==input.contentHash)throw new AttentionError('STALE_QUESTION');
      if(r.kind==='permission'||r.origin!=='board-tool'||!r.document?.parts)throw new AttentionError('INVALID_ANSWER',400);
      const part=r.document.parts.find(p=>p.id===input.part.id);
      if(!part)throw new AttentionError(`Part "${input.part.id}": Unknown part.`,400);
      try {partAnswer(part,input.part);}catch(e){throw new AttentionError((e as Error).message,400);}
      const draft=this.drafts.read(r),{id:partId,...value}=input.part;
      draft.parts[partId]=value;draft.cleared=draft.cleared.filter(id=>id!==partId);draft.savedAt=now();
      return this.drafts.save(r,draft);
    });
  }
  /** Answers waiting for this agent, oldest first. A chat-linked answer is already in its own conversation. */
  private mail(caller:Pick<Caller,'sessionId'|'priorSessionIds'|'cardProofs'|'role'|'releasedSessionIds'>){
    return this.list().filter(r=>ownsCard(caller,r.asker.sessionId,r.id,r.asker.role)&&r.answer&&!r.closed&&!r.disposition?.deletedAt).sort((a,b)=>a.answer!.savedAt.localeCompare(b.answer!.savedAt));
  }
  unreadCount(caller:string|Pick<Caller,'sessionId'|'priorSessionIds'|'cardProofs'|'role'|'releasedSessionIds'>){return this.unread(typeof caller==='string'?{sessionId:caller}:caller).length;}
  /** Answers this caller owns and has not read yet. Reading this list collects nothing. */
  unread(caller:Pick<Caller,'sessionId'|'priorSessionIds'|'cardProofs'|'role'|'releasedSessionIds'>){return this.mail(caller).filter(r=>!r.answer!.collected);}
  /** Cards closed as deleted (by Owner or another agent) that this agent has not yet seen in board_mailbox (#598, #600). */
  closedFor(caller:Pick<Caller,'sessionId'|'priorSessionIds'|'cardProofs'|'role'|'releasedSessionIds'>){
    return this.list().filter(r=>ownsCard(caller,r.asker.sessionId,r.id,r.asker.role)&&!r.answer&&(r.closed?.by==='user-deleted'||r.closed?.by==='agent-deleted')&&!r.closed.collectedAt)
      .sort((a,b)=>a.closed!.at.localeCompare(b.closed!.at));
  }
  /** Reading the mailbox collects what was unread. Reading is not acting: `unsettled` stays until the agent says what it did. */
  mailbox(caller:Caller){
    return this.transaction(()=>{
      this.admit?.(caller);
      const rows=this.mail(caller),unread=rows.filter(r=>!r.answer!.collected);
      for(const r of unread){r.answer!.collected={at:now(),evidence:'mailbox'};this.noteRoleMove(r,caller);this.save(r);this.answerDelivery?.collectedInTransaction(r);}
      const unsettled=rows.filter(r=>r.answer!.collected&&!r.answer!.outcome&&!unread.includes(r)).slice(-20);
      // #464: only the cards this read returns are taken over and logged.
      for(const r of unsettled)if(this.noteRoleMove(r,caller))this.save(r);
      const closedRows=this.closedFor(caller);
      for(const r of closedRows){r.closed={...r.closed!,collectedAt:now()};this.noteRoleMove(r,caller);this.save(r);}
      const closed=closedRows.map(r=>({questionId:r.id,title:r.document?.title??r.text.split('\n')[0],ask:r.document?.ask??r.text,closedBy:r.closed!.by,...(r.closed!.closedBy?{deletedBy:r.closed!.closedBy}:{}),closedAt:r.closed!.at,reason:r.closed!.reason??(r.closed!.by==='agent-deleted'?'supprimée par un agent':'supprimée par Owner')}));
      const entry=(r:InputRequest)=>({questionId:r.id,title:r.document?.title??r.text.split('\n')[0],ask:r.document?.ask??r.text,answer:r.answer!.rendered,choice:r.answer!.choice,step:r.answer!.step,code:r.answer!.code,...(r.answer!.parts?{parts:r.answer!.parts}:{}),
        revision:r.answer!.revision,receiptId:r.answer!.requestId,answeredAt:r.answer!.savedAt,purpose:r.document?.purpose??'decision',
        ...(()=>{const promisedEffect=promisedEffectOf(r.document,r.answer!.choice);return promisedEffect?{promisedEffect}:{};})()});
      return {unread:unread.map(entry),unsettled:unsettled.map(entry),
        instruction:'Each answer needs one settle call: applied, not-needed or needs-clarification. If you already passed this question, say so with not-needed and why. Ask again with a new card when you need clarification.',
        ...(closed.length?{closed,closedInstruction:closed.some(c=>c.closedBy==='agent-deleted')?'These cards were deleted without being answered. Do not treat them as answers or approvals.':'Owner closed these cards without answering. Do not treat them as answers or approvals.'}:{})};
    });
  }
  /** One outcome per answer. The same outcome again is safe; a different one is refused, so the record stays true. */
  // Review cards (Lot 1): the outcome keeps what the clicked button promised, and whether the agent did exactly that.
  settleAnswer(id:string,caller:Caller,input:{receiptId:string;state:'applied'|'not-needed'|'needs-clarification';note?:string;effectMatched?:boolean}):InputRequest{
    return this.transaction(()=>{
      const r=this.assertOwner(id,caller);
      if(!r.answer||r.answer.requestId!==input.receiptId)throw new AttentionError('ANSWER_NOT_FOUND');
      if(r.answer.outcome&&r.answer.outcome.state!==input.state)throw new AttentionError('ANSWER_ALREADY_SETTLED');
      if(r.answer.outcome)return r;
      r.answer.collected??={at:now(),evidence:'mailbox'};
      const promisedEffect=promisedEffectOf(r.document,r.answer.choice);
      r.answer.outcome={state:input.state,at:now(),note:input.note?.trim()||null,
        ...(promisedEffect?{promisedEffect,effectMatched:input.effectMatched??(input.state==='applied')}:{})};
      this.save(r);this.answerDelivery?.collectedInTransaction(r);return r;
    });
  }
  disconnect(id:string,caller:Caller) {
    const r=this.assertOwner(id,caller);
    if(r.waitingClient)r.waitingClient.connected=false;
    return this.save(r);
  }
  import(r:InputRequest) {
    const prior=this.db.prepare('SELECT payload FROM input_requests WHERE id=?').get(r.id) as any;
    if(!prior) this.db.prepare('INSERT INTO input_requests VALUES(?,?,?,?)').run(r.id,r.asker.sessionId,hash([r.text]),JSON.stringify(r));
    else if(r.closed||r.nativeInput||r.conversationAnswer) {
      const old=JSON.parse(prior.payload) as InputRequest;
      // A closure read from the source itself replaces one only inferred from a later chat message.
      if(r.closed&&(!old.closed||old.closed.inferred&&!r.closed.inferred))old.closed=r.closed;
      if(r.nativeInput)old.nativeInput=r.nativeInput;
      // The answer read from the correlated tool result arrives with the closure; the first one read is kept.
      if(!old.conversationAnswer&&r.conversationAnswer)old.conversationAnswer=r.conversationAnswer;
      this.save(old);
    }
  }
  archive(session:AgentSession,archived:boolean) {
    const at=archived?now():null;
    this.savePreferences(session, {}, at);
    return {archived:at?{at}:null};
  }
  updatePreferences(session:AgentSession,input:AgentPreferencesPatch) {
    const patch=AgentPreferencesPatchSchema.parse(input);
    return {preferences:this.savePreferences(session,patch),canonicalId:preferenceIds(session)[0]};
  }
  private savePreferences(session:AgentSession,patch:AgentPreferencesPatch,archivedAt?:string|null):AgentPreferences {
    return this.transaction(()=>{
    const ids=preferenceIds(session);
    const prior=ids.map(id=>this.db.prepare('SELECT * FROM agent_preferences WHERE id=?').get(id) as PreferenceRow|undefined).find(Boolean);
    const at=now(), preferences={...preferencesOf(prior),...patch,updatedAt:at,revision:(prior?.revision??0)+1};
    preferences.pinnedAt=preferences.pinned?(prior?.pinned_at??at):null;
    this.db.prepare(`INSERT INTO agent_preferences(id,archived_at,title_override,pinned,promoted,pinned_at,updated_at,revision) VALUES(?,?,?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET archived_at=excluded.archived_at,title_override=excluded.title_override,pinned=excluded.pinned,promoted=excluded.promoted,
        pinned_at=excluded.pinned_at,updated_at=excluded.updated_at,revision=excluded.revision`)
      .run(ids[0],archivedAt===undefined?prior?.archived_at??null:archivedAt,preferences.titleOverride,Number(preferences.pinned),Number(preferences.promoted),preferences.pinnedAt,at,preferences.revision);
    return preferences;
    });
  }
  archivedIds():string[] { return (this.db.prepare('SELECT id FROM agent_preferences WHERE archived_at IS NOT NULL').all() as any[]).map(r=>r.id); }
  retainedIds():string[] {
    return (this.db.prepare('SELECT id FROM agent_preferences WHERE archived_at IS NOT NULL OR title_override IS NOT NULL OR pinned=1 OR promoted=1').all() as {id:string}[]).map(r=>r.id);
  }
  importPins(snapshot: NativePinsSnapshot, requestId: string): NativePinsReceipt {
    z.string().uuid().parse(requestId);
    this.db.exec('CREATE TABLE IF NOT EXISTS native_pin_imports(request_id TEXT PRIMARY KEY,input_hash TEXT NOT NULL,payload TEXT NOT NULL)');
    return this.transaction(() => {
      const inputHash=hash(snapshot.sources.map(s=>s.provider).sort());
      const prior = this.db.prepare('SELECT input_hash,payload FROM native_pin_imports WHERE request_id=?').get(requestId) as {input_hash:string;payload:string}|undefined;
      if (prior) { if(prior.input_hash!==inputHash)throw new AttentionError('REQUEST_CONFLICT');return JSON.parse(prior.payload); }
      const result: NativePinsReceipt = { requestId, imported: [], alreadyPinned: [], skippedArchived: [], sources: snapshot.sources, at: now() };
      for (const pin of snapshot.pins) {
        if (!/^(codex|claude):[a-f0-9-]{36}$/i.test(pin.id)) continue;
        const current = this.db.prepare('SELECT * FROM agent_preferences WHERE id=?').get(pin.id) as PreferenceRow|undefined;
        if (current?.archived_at) { result.skippedArchived.push(pin.id); continue; }
        if (current?.pinned) { result.alreadyPinned.push(pin.id); continue; }
        this.db.prepare(`INSERT INTO agent_preferences(id,archived_at,title_override,pinned,promoted,pinned_at,updated_at,revision)
          VALUES(?,NULL,NULL,1,0,?,?,1) ON CONFLICT(id) DO UPDATE SET pinned=1,pinned_at=COALESCE(pinned_at,excluded.pinned_at),updated_at=excluded.updated_at,revision=revision+1`)
          .run(pin.id,result.at,result.at);
        result.imported.push(pin.id);
      }
      this.db.prepare('INSERT INTO native_pin_imports VALUES(?,?,?)').run(requestId,inputHash,JSON.stringify(result));
      return result;
    });
  }
  decorate(sessions:AgentSession[]) {
    const prefs=new Map((this.db.prepare('SELECT * FROM agent_preferences').all() as unknown as PreferenceRow[]).map(r=>[r.id,r]));
    // A bridge can learn its provider identity after preferences were saved.
    // Copy only through an explicit alias, before decorating either route.
    for(const session of sessions){
      const ids=preferenceIds(session);
      if(!prefs.has(ids[0])&&ids.slice(1).some(id=>prefs.has(id))){
        this.savePreferences(session,{});
        prefs.set(ids[0],this.db.prepare('SELECT * FROM agent_preferences WHERE id=?').get(ids[0]) as unknown as PreferenceRow);
      }
    }
    return sessions.map(s=>{
      const row=preferenceIds(s).map(id=>prefs.get(id)).find(Boolean);
      return {...s,archived:row?.archived_at?{at:row.archived_at}:null,preferences:preferencesOf(row)};
    });
  }
}

/** Local credential for this narrow tool API. It cannot answer questions or control native sessions. */
export class InputCredential {
  private token:Buffer|null=null;
  readonly file:string;
  constructor(private runtime:Runtime) {
    this.file=join(runtime.dataDir,'input-tool.json');
    if(runtime.demo) { this.token=randomBytes(32); return; }
  }
  initialize() {
    if(this.token)return;
    const runtime=this.runtime;
    mkdirSync(runtime.dataDir,{recursive:true,mode:0o700});
    let token:string;
    try {token=JSON.parse(readFileSync(this.file,'utf8')).token;if(!/^[a-f0-9]{64}$/.test(token))throw Error('Invalid input tool config');}
    catch(e) {
      if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;
      token=randomBytes(32).toString('hex');
      writeFileSync(this.file,JSON.stringify({url:`http://127.0.0.1:${runtime.port}`,token}),{mode:0o600,flag:'wx'});
    }
    this.token=Buffer.from(token,'hex');
  }
  authenticate(token:string) {
    if(!/^[a-f0-9]{64}$/.test(token))return false;
    this.initialize();
    return timingSafeEqual(this.token!,Buffer.from(token,'hex'));
  }
}
