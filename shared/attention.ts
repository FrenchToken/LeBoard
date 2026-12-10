import type { QuestionContentBlock, DecisionCard, DecisionInteraction, DecisionRecord } from './decision-card';
import type { CardPreview, CardScene } from './question-preview';
import type { RefBlock } from './card-ref';
import { compareMatrix, matrixValues, type CardLearning, type MatrixFields } from './attention-matrix';
import type { CataloguePriority } from './catalogue';
import { stakesOf } from './question-stakes';
import type { PracticeFields } from './practice';
export type AnswerRouteKind = 'tool-response' | 'bridge' | 'via-parent' | 'native-only';
import type { PersonalRole, PersonalEvent } from './personal-agents';
import type { InTurnOffer } from './in-turn';
export interface RoleAnswerDelivery {role:PersonalRole;eventId:string;state:PersonalEvent['state'];runId:string|null;queuedAt:string}
/** Saving, native acceptance and tool retrieval are separate receipts. */
export interface QuestionAnswerDelivery {
  requestId: string;
  target: string;
  state: 'pending' | 'sending' | 'queued' | 'delivered' | 'blocked' | 'uncertain';
  /** `peer-message`: another agent relayed it by hand; `relay` holds its proof. */
  transport: 'codex-queue' | 'bridge' | 'native-chat' | 'peer-message' | 'in-turn' | null;
  receiptId: string | null;
  /**
   * `ANSWER_OPEN_IN_DESKTOP` (shown as blocked): Claude Desktop holds the asking chat, so the Board could not send it.
   * `ANSWER_RELAYED`: an agent relayed it and the Board found it in the asking chat. `ANSWER_FOUND_IN_CHAT`: a retry found it there already.
   */
  code: string | null;
  updatedAt: string;
  /** Context offered to a hook. Only its marker in the native transcript confirms receipt. */
  offer?: InTurnOffer;
  /** His "send again". Without it, his last act on this answer is the answer itself. */
  humanAt?: string;
  /** The native request of the current send, after his retry. Absent: `requestId`. One answer revision never gets a second id silently. */
  sendId?: string;
  /** Recovered after the service stopped mid-send: the next send reads the chat first. */
  resumed?: true;
  /** One automatic retry after native discovery. Persisted before dispatch and never renewed by a restart. */
  discoveryRetryAt?: string;
  /** An older service left it blocked on a missing folder; this service retries once. The chat is read first, and an unreadable chat keeps it blocked (Sol, PR 119). */
  recovered?: true;
  /** Who relayed it out of band, and the row in the asking chat that proves it arrived. */
  relay?: { by: string; at: string; quote: string; via: 'peer' | 'board' | 'human' };
}
export interface AnswerRoute {
  kind: AnswerRouteKind;
  target: string | null;
  available: boolean;
  reason: string | null;
}
/** Declarative content only. Unknown blocks render their fallback, never HTML. */
export type QuestionBlock =
  | { type: 'text'; md: string }
  | { type: 'steps'; title?: string; steps: { id: string; actor?: string; text: string; code?: string; mark?: 'here' | 'fork' }[] }
  | { type: 'code'; lang: string; source: string; highlight?: number[]; ref?: { path: string; commit?: string } }
  | { type: 'fallback'; format: string; fallback: string }
  | RefBlock
  | FigureBlock;
/** #384: a drawing from the card scene kit; `when: "<part>=<option>"` is the scene that option shows. */
export type FigureBlock = { type: 'figure'; when?: string } & CardScene;
/** Ticket bookkeeping. This is not part of the authored question body. */
export interface TicketQuestionMetadata {
  /** First line of the card (Owner, 01/11). Absent on cards from before the rule. */
  stakes?: 'blocker' | 'participation';
  /** Optional: the Artifacts page that puts a participation question in context, when the card alone is not enough. */
  page?: string;
  mode: 'design' | 'understand' | 'build';
  subject: string;
  ticket?: string;
  step?: number;
  of?: number;
  goal: string;
  answerUse: string;
  /** Required when the card has high learning; absent when its learning is none (#111). */
  competence?: string;
  understand?: 'predict' | 'explain';
  file?: string;
  reservedSymbol?: string;
  codeRevision?: string;
  contract?: string;
  /** #374: a private card is copied to the ticket thread as « question privée », with its link and without its text. */
  private?: boolean;
}
/**
 * Refonte Lot 2B: a short local video or image in a card's content (a decision with several pieces, a flow that moves).
 * `src` and `poster` are Board-local only: a loopback URL (`http://127.0.0.1:<port>/…`, `http://localhost:<port>/…`) or a
 * relative `/api/…` path. The server refuses any other URL (server/attention.ts).
 */
export interface CardMediaBlock { type: 'media'; mediaKind: 'video' | 'image'; src: string; caption?: string; poster?: string; part?: string }
/** A block of a card's `content`: the decision-card shapes, or a local media piece. */
export type CardBlock = QuestionContentBlock | CardMediaBlock;
/** Every block of a card's content, media included (QuestionDocument.content declares only the older shapes). */
export const cardBlocksOf = (doc: Pick<QuestionDocument, 'content'> | null | undefined): CardBlock[] => (doc?.content ?? []) as CardBlock[];
/** The media pieces of a card's content, in order. */
export const mediaBlocksOf = (doc: Pick<QuestionDocument, 'content'> | null | undefined): CardMediaBlock[] =>
  cardBlocksOf(doc).filter((block): block is CardMediaBlock => block.type === 'media');
/**
 * Lot 2C: the client's own check before it draws a media piece. It repeats the server's rule (server/attention.ts
 * `isLocalMediaUrl`) and is stricter: it also refuses an encoded dot (`%2e`), which a browser resolves as `..`. A card
 * stored before the rule, or a value the server let through, is never drawn from another host.
 */
const BOARD_LOCAL_MEDIA = /^(?:https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d{1,5})?\/|\/api\/)[^\s\u0000-\u001f\u007f\\]*$/;
export function isBoardLocalMediaUrl(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 1000 || value !== value.trim()) return false;
  if (!BOARD_LOCAL_MEDIA.test(value)) return false;
  const path = value.split(/[?#]/)[0];
  return !/(?:^|\/)\.\.(?:\/|$)/.test(path) && !/%2e/i.test(path);
}
/** The address to draw, or null when it is not Board-local. */
export const safeMediaUrl = (value: unknown): string | null => isBoardLocalMediaUrl(value) ? value : null;
/** Lot 2C: the body of a follow-up on one block of a card's content (POST /api/requests/:id/feedback). */
export interface BlockFollowUpInput { requestId: string; revision: number; text: string; aboutBlockIndex: number }
export function blockFollowUpInput(request: Pick<InputRequest, 'revision'>, operation: string, text: string, aboutBlockIndex: number): BlockFollowUpInput {
  if (!Number.isInteger(aboutBlockIndex) || aboutBlockIndex < 0) throw new RangeError('aboutBlockIndex must be a block index (0 or more).');
  return { requestId: operation, revision: request.revision, text: text.trim(), aboutBlockIndex };
}
/** How many feedback notes name one block of the card. */
export const blockFollowUpCount = (request: Pick<InputRequest, 'feedback'>, index: number) =>
  (request.feedback ?? []).filter(item => item.aboutBlockIndex === index).length;
/** The piece a feedback note is about, as a short tag: « Piece 2 » (1-based), or the kind of source it names. */
export function feedbackAboutLabel(item: Pick<CardFeedback, 'aboutRef' | 'aboutBlockIndex'>, fr: boolean): string | null {
  if (item.aboutBlockIndex !== undefined) return `${fr ? 'Pièce' : 'Piece'} ${item.aboutBlockIndex + 1}`;
  const ref = item.aboutRef;
  if (!ref) return null;
  if (ref.kind === 'file') return `${fr ? 'Fichier' : 'File'} · ${ref.path.split('/').pop() || ref.path}${ref.startLine ? `:${ref.startLine}` : ''}`;
  if (ref.kind === 'conversation') return fr ? 'Conversation' : 'Conversation';
  return fr ? 'Page' : 'Page';
}
export interface ReviewOriginStep { label: string; detail?: string; current?: boolean }
export type ReviewSourceRef =
  | { kind: "conversation"; sessionId: string; messageId: string; before?: number; after?: number }
  | { kind: "file"; path: string; startLine?: number; endLine?: number }
  | { kind: "artifact"; id: string; version?: number; /** A heading block id: only that section is shown. */ sectionId?: string };
export interface ReviewSourceTurn { speaker: string; at?: string; text: string; highlight?: "miss" | "focus" }
export interface ReviewField { id: string; label: string; value: string; hint?: string }
export interface ReviewSpec {
  /** Compact 3-step visual origin trail: origin -> here now -> next consequence. */
  trail: ReviewOriginStep[];
  /** Verifiable source reference resolved by the server (never an agent-written summary). */
  sourceRef?: ReviewSourceRef;
  /** Label shown on the collapsed source drawer (e.g. "Session · 22/08"). */
  sourceTitle?: string;
  /** Real turns/lines resolved from sourceRef; uncapped because the drawer starts collapsed. */
  sourceTurns?: ReviewSourceTurn[];
  /** Target file/artifact touched downstream (e.g. "cas/mes-5-moments.md"). */
  targetLabel?: string;
  /** Editable fields opened directly in place when the edit option is picked. */
  fields?: ReviewField[];
  /** Option id that opens inline editing of review.fields. */
  editOptionId?: string;
}
export interface OptionMetric {
  label: string;
  value: string;
  delta?: string;
  tone?: 'good' | 'warn' | 'bad' | 'neutral';
}
export interface QuestionOption {
  id: string; label: string; effect?: string; consequence?: string; cost?: string; recommended?: { reason: string };
  /** #610: with this option, the note is required (the form and the server refuse an empty one). */
  needsNote?: boolean;
  /** Live page preview. Only part options accept this field: `<partId>=<optionId>`. */
  preview?: { choice: string };
  /** Inline live HTML/SVG preview for this option: morphs smoothly in the right pane at scale 1. */
  previewHtml?: string;
  /** Structured key metrics shown in the option comparison & visual decision matrix. */
  metrics?: OptionMetric[];
  /** Concrete advantages of choosing this option. */
  pros?: string[];
  /** Concrete trade-offs or risks of choosing this option. */
  cons?: string[];
}
/** One question in a card. Free text stays available beside its buttons. */
export interface QuestionPart {
  id: string;
  title?: string;
  ask: string;
  options?: QuestionOption[];
  preview?: CardPreview;
  /** Part-level live HTML/SVG preview rendered at scale 1 in the right pane. */
  visualHtml?: string;
  /** Optional title/caption for the part-level visual stage. */
  visualCaption?: string;
  /** Optional explicit initial height (px) for the part-level visual stage. */
  visualHeight?: number;
  /** Anchor on the card's linked Artifacts page, without #. */
  step?: string;
  /** #384: this question's own context. The Inbox shows it beside this part only. */
  context?: QuestionBlock[];
}
export interface PartInput { id: string; choice?: string; text?: string; skip?: boolean }
export interface PartAnswer { id: string; choice: string | null; label: string | null; text: string; skipped: boolean }
/** Human-only draft. It is never included in an asking agent's poll or mailbox. */
export interface PartsDraft {
  revision: number;
  contentHash: string;
  parts: Record<string, Omit<PartInput, 'id'>>;
  cleared: string[];
  /** When a part was last saved. Older drafts have none. */
  savedAt?: string;
}
export interface PartDraftInput { revision: number; contentHash: string; part: PartInput }
export interface QuestionDocument extends Omit<MatrixFields, 'learning'> {
  /** `none` (#111): no learning. The card keeps no competence and is never consolidated; it lists with low learning. */
  learning?: CardLearning;
  schema: 'board.question/1';
  format: 'choose' | 'open' | 'predict';
  purpose: 'decision' | 'practice';
  /** The author's time estimate for an answer, in minutes. Older cards can omit it. */
  estimatedMinutes?: number;
  /** Authored activity context. It does not change the exact asking owner. */
  activityContext?: 'work' | 'study';
  /** Opens a fixed local settings destination; never grants the permission itself. */
  action?: 'calendar-access';
  /** Why the options have no visual effect on the linked page. Stored on the card; no check reads it since #597. */
  liveExempt?: string;
  /** What a decision is about (#273). Required on new decision cards: "ui" and "system" must show the screen or the diagram (server/question-live.ts). */
  subject?: 'ui' | 'system' | 'other';
  /** Card primitive: `simple`/`fact` (no render), `review` (origin trail + real source drawer + effect/button + inline edits), `decision` (visual comparison), `practice` (Tutor only). */
  kind?: "fact" | "simple" | "review" | "decision" | "practice";
  /** #492: explicit blocker signal. `blocking` is the new canonical boolean (Lot 1+). */
  blocks?: true;
  blocking?: boolean;
  /** Lot 1: structured review payload for `kind: "review"` cards. */
  review?: ReviewSpec;
  /** #350: a practice question's course, kind, recall chips and size (shared/practice.ts). */
  practice?: PracticeFields;
  /** #409: the Library tree topics (ids or aliases) this card needs, 1 to 6. Context; only `practice.assesses` is assessed. */
  concepts?: string[];
  title: string;
  ask: string;
  why?: string;
  /** What he asked, in his words with the time, or the event that caused this card. */
  /** Why only he can decide. Required with a recommendation: an obvious answer gets no card. */
  onlyYou?: string;
  comesFrom?: string;
  /** One sentence: what exists now, and where he sees it. */
  standsNow?: string;
  /** Card-level live HTML/SVG preview rendered at scale 1 in the dark/light native right pane. */
  visualHtml?: string;
  /** Optional title/caption for the visual stage. */
  visualCaption?: string;
  /** Optional explicit initial height (px) for the visual stage. */
  visualHeight?: number;
  preview?: CardPreview;
  /**
   * Lot 2B/2C: the decision-card shapes or a local media piece (CardMediaBlock). A follow-up names a block by its index
   * here (CardFeedback.aboutBlockIndex). src/components/DecisionCard.tsx draws media only from a Board-local address.
   */
  content?: CardBlock[];
  decision?: DecisionCard;
  ticket?: TicketQuestionMetadata;
  terms?: { term: string; meaning: string }[];
  context?: QuestionBlock[];
  options?: QuestionOption[];
  parts?: QuestionPart[];
  accepts: { text: boolean; code?: boolean; step?: boolean };
}
/**
 * #409: the topic each concept id of a card named when that revision was posted, and the tree revision used. The
 * submitted ids stay in `document`; this record keeps their meaning when a later import moves or removes an alias.
 */
export type CardConceptTopics = Record<string, { topic: string | null; tree: string | null }>;
/**
 * #463: his feedback on the form of a card (« this card is unclear »), kept apart from his answer. The asking agent reads
 * it with board_mailbox and replies with the rule it fixed; the thread stays on the card.
 */
export interface CardFeedback {
  id: string; revision: number; text: string; at: string; reply?: { text: string; rule: string; at: string };
  /** Lot 2B: a follow-up on one piece of the card: a real source it shows, or the index of a block in its `content`. */
  aboutRef?: ReviewSourceRef;
  aboutBlockIndex?: number;
}
export const FEEDBACK_UNCLEAR = 'This card is unclear.';
export interface InputRequest extends MatrixFields {
  /** #463: feedback on the form of this card, apart from the answer. */
  feedback?: CardFeedback[];
  /** #409: what the card's concept ids named at post time (server/question-concepts.ts). Absent on cards without concepts. */
  conceptTopics?: CardConceptTopics;
  /** Coach overrides live separately from the authored question and its content hash. */
  priority?: CataloguePriority;
  /** Steps removed by a card revision, with that revision time. Never inferred from reading. */
  clarifications?: { id: string; text: string; question?: string; revision: number; at: string; state: 'sending' | 'clarifying' | 'failed' | 'clarified'; error?: string; resolvedRevision?: number; changed?: string[] }[];
  earlierSteps?: { id: string; at: string }[];
  id: string;
  /** Prefer the asking agent's own chat and board_link_answer. A card answer remains allowed; revisions keep this preference. */
  answerIn?: 'chat';
  /** Server-authored observation. Its answer stays in the Board; it never starts a native agent or changes a declaration. */
  system?: {kind:'work-inactivity';assignmentId:string;sessionId:string}|{kind:'workflow-repair';incidentId:string};
  /** #111 safety net: the Board asked for his go on a decision page whose agent posted no card. The answer goes to the page's creator. */
  pageGo?: { pageId: string; version: number };
  /** Captured at publication/revision; a question never creates an assignment. */
  assignmentId?: string | null;
  ticketId?: string | null;
  revision: number;
  contentHash: string;
  document: QuestionDocument | null;
  follows: string | null;
  /** When the current revision was issued; absent for revision 1, which was issued at `askedAt`. */
  revisedAt?: string;
  origin: 'board-tool' | 'native' | 'reported';
  kind: 'question' | 'permission' | 'decision';
  asker: { sessionId: string; attribution: 'connection' | 'confirmed-transcript' | 'native'; runId?:string; role?:PersonalRole };
  text: string;
  context: string | null;
  options: { id: string; label: string }[];
  allowText: boolean;
  askedAt: string;
  evidence: { source: string; ref: string; observedAt: string };
  /** `inferred`: closed only because you wrote later in the asking conversation, never an answer. */
  closed: { at: string; by: 'source-resolved' | 'source-cancelled' | 'user' | 'user-refused' | 'user-deleted' | 'agent-deleted'; inferred?: true;
    closedBy?: { sessionId: string; label: string }; continuedFrom?: string; reason?: string; collectedAt?: string } | null;
  disposition?: { deletedAt: string | null; deletedBy?: string | null; refusedAt: string | null; reason: string | null; closedBeforeDelete?: InputRequest['closed'] };
  /** A native prompt's answer, read from the correlated tool result in its own conversation. Never inferred from a later message. */
  conversationAnswer?: { text: string; callId: string; at: string } | null;
  /** Your chat message that the asking agent linked to this card, checked by the board in that agent's own conversation. */
  /** `via: 'chat-question'` (#111): his answer to the agent's own chat question tool, not a plain message. */
  chatAnswer?: { text: string; nativeMessageId: string; at: string; linkedAt: string; revision: number; via?: 'chat-question' } | null;
  routes: AnswerRoute[];
  answer: {
    requestId: string;
    text: string;
    route: AnswerRouteKind;
    deliveredTo: string;
    savedAt: string;
    receiptId: string | null;
    collected: { at: string; evidence: 'tool-client' | 'transcript' | 'mailbox' } | null;
    /** What the asking agent says it did with the answer. Reading is not acting: only this closes the loop. */
    outcome?: { state: 'applied' | 'not-needed' | 'needs-clarification'; at: string; note: string | null;
      /** Review cards: what the clicked button promised (its effect), and whether the agent says it did exactly that. */
      promisedEffect?: string | null; effectMatched?: boolean };
    uncertain: boolean;
    revision: number;
    contentHash: string;
    choice: string | null;
    step: string | null;
    code: string | null;
    parts?: PartAnswer[];
    /** Exact response returned to the requesting tool. */
    rendered: string;
    decision?: DecisionRecord;
    /** Queue delivery is separate from collected, the requesting tool's receipt. */
    roleDelivery?:RoleAnswerDelivery;
    delivery?:QuestionAnswerDelivery;
  } | null;
  waitingClient: { seenAt: string; connected: boolean } | null;
  /**
   * #464: a card a Coach or Tutor session asked belongs to its role. Each entry says that the role's current session,
   * proven by the Board's role binding, took the card over from an earlier session of that role.
   */
  roleMoves?: { role: PersonalRole; from: string; to: string; at: string }[];
  /** Correlation metadata for native multi-question callbacks. */
  nativeInput?: { required: number; answered: number[] };
  action?: {kind:'calendar-access';state:'needed'|'verified'|'unavailable';verifiedAt:string|null;openedAt:string|null};
}
export interface AnswerInput {
  decision?: DecisionInteraction;
  text?: string; choice?: string; step?: string; code?: string; parts?: PartInput[];
  requestId: string; revision: number; contentHash: string; route: AnswerRouteKind;
}
export interface InputSource { provider: 'claude' | 'codex' | 'board'; available: boolean; checkedAt: string; error: string | null }
export interface DeliveryIncident {
  id: string; firstAt: string; lastAt: string; attempts: number;
  provider: 'claude' | 'codex' | 'gemini'; declaredSession: string; title: string | null;
  cause: 'UNCONFIRMED_CALLER' | 'VERIFICATION_EXPIRED' | 'MANAGED_RUN_CAPABILITY_REQUIRED';
  resolution?:{questionId:string;at:string;kind:'card-linked';evidence:'confirmed-transcript'|'managed-run'};
}
export interface AttentionSnapshot { requests: InputRequest[]; sources: InputSource[]; incidents: DeliveryIncident[]; resolvedIncidents?:DeliveryIncident[] }

export function requestMatrix(request: Pick<InputRequest, 'document' | 'kind' | 'text' | 'context' | 'importance' | 'learning' | 'priority'>): Required<MatrixFields> {
  return matrixValues({ kind: request.kind, purpose: request.document?.purpose, stakes: stakesOf(request),
    importance: request.priority?.importance ?? request.importance ?? request.document?.importance,
    learning: request.priority?.learning ?? request.learning ?? request.document?.learning });
}
export const compareRequestMatrix = (a: InputRequest, b: InputRequest) => compareMatrix(requestMatrix(a), requestMatrix(b))
  || (a.priority?.rank ?? Number.MAX_SAFE_INTEGER) - (b.priority?.rank ?? Number.MAX_SAFE_INTEGER);

/** Which tab of the Inbox a card sits in: the one rule, for the server and the client. "owe" is a card that still waits. */
export type InboxTab = 'owe' | 'answered' | 'closed' | 'deleted';
export function tabOf(request: Pick<InputRequest, 'disposition' | 'answer' | 'chatAnswer' | 'conversationAnswer' | 'closed'>): InboxTab {
  if (request.disposition?.deletedAt) return 'deleted';
  if (request.answer || request.chatAnswer || request.conversationAnswer) return 'answered';
  if (request.closed) return 'closed';
  return 'owe';
}

/**
 * Closed only because you wrote later in the asking conversation (a reported decision, or a native question you
 * answered in plain chat instead of its own form). It is not an answer: you can still close it yourself, and a
 * blocking card keeps its ticket's delivery waiting. Reported closures saved before the flag mean the same.
 */
export function isInferredClosure(r: Pick<InputRequest, 'origin' | 'closed' | 'answer' | 'chatAnswer' | 'conversationAnswer'>): boolean {
  return r.closed?.by === 'source-resolved' && (r.closed.inferred === true || r.origin === 'reported') && !r.answer && !r.chatAnswer && !r.conversationAnswer;
}
