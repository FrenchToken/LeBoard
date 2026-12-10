/*
 * Notes on Artifacts pages (Owner via the Tutor, 30/10: "surligner, write on
 * it, comment like a notion page… i should be able to work with my agent").
 * One record for Owner's highlights and comments, the agents' replies, and the
 * agents' own notes (good to know, suspicious, …). Claims use the same anchor.
 *
 * Anchor (W3C Web Annotation, text quote first), agreed with the Tutor:
 *   exact   the quoted text, whitespace folded
 *   prefix  up to 32 characters before it, to tell repeats apart
 *   suffix  up to 32 characters after it
 *   start/end  offsets in the page's folded text, the fallback
 * Folded text: script and style removed, a block boundary counts as one space,
 * runs of whitespace become one space. Resolution: exact with prefix and
 * suffix, then the offsets, else the note is "not found" and stays listed.
 */

export const NOTE_CONTEXT = 32;
export const NOTE_TEXT_MAX = 8_000;
export const NOTE_EXACT_MAX = 2_000;

export interface NoteSelector { exact: string; prefix?: string; suffix?: string; start?: number; end?: number }
export interface VideoBeat { id: string; chapter: string | null; start: number; speech_end: number; end: number }
export interface VideoCaption { start: number; end: number; text: string }
/** The server derives beat, captions and scene from this immutable revision's bundle. */
export interface VideoNoteAnchor {
  blockId: string; src: string; time: number; duration?: number;
  /** A small local JPEG or PNG; unavailable capture never prevents a comment. */
  frame?: string | null;
  beat?: VideoBeat | null;
  captions?: { before: VideoCaption[]; current: VideoCaption[]; after: VideoCaption[] };
  scene?: { id: string; title: string } | null;
  correctionRound?: number;
}
/**
 * #483: a figure, image, table, canvas, video or slide as the anchor, not a text quote. `id`: the element's
 * `data-mb-step` or id when it has one. `index`: its place among the page's top-level figures. `hash`: a short digest
 * of its tag, text and image source, so a moved figure is still found. `label`: its caption, alt or title, if any.
 */
export interface FigureAnchor {
  id: string | null; index: number; hash: string; tag: string; label: string | null;
  /** #538: a label or a number inside the figure (HTML text or SVG text). Absent: the whole figure. */
  part?: FigurePart | null;
  /** #538: the figure's state when the note was made (its root's `data-mb-state`). Null or absent: the figure has none. */
  state?: string | null;
}
/** #538: the exact selected text of a figure, with its context in the figure's own folded text (same folding as a page quote). */
export interface FigurePart { text: string; prefix: string; suffix: string; start?: number }
/** #538: a note's figure part is found again in the figure's text by exact text with prefix and suffix; null when the figure no longer has it. */
export const resolveFigurePart = (figureText: string, part: FigurePart | null | undefined): [number, number] | null =>
  part ? resolveQuote(figureText, { exact: part.text, prefix: part.prefix, suffix: part.suffix, start: part.start }) : null;
/** #538: a note made at a state shows only while the figure shows that state. A figure or a note with no state always shows. */
export const figureStateShown = (noteState: string | null | undefined, current: string | null | undefined): boolean => noteState == null || noteState === (current ?? null);

export type NoteAnchor =
  | { selector: NoteSelector; video?: never; figure?: never }
  | { video: VideoNoteAnchor; selector?: never; figure?: never }
  | { figure: FigureAnchor; selector?: never; video?: never };

/** Owner's kinds, then the agents' kinds (skills/claims-and-notes in the learning repo). */
export const HUMAN_NOTE_KINDS = ['highlight', 'comment', 'ask'] as const;
export const AGENT_NOTE_KINDS = ['good-to-know', 'suspicious', 'counter-argument', 'controversial', 'partly-true', 'evolution', 'disagreement', 'trend'] as const;
export type PageNoteKind = typeof HUMAN_NOTE_KINDS[number] | typeof AGENT_NOTE_KINDS[number] | 'reply' | 'feedback';

/*
 * #483: one record for both intents. A comment that asks the page's agent is intent « ask » (kind comment, the existing
 * thread). Kind `feedback` is intent « feedback »: his words on how the output was made. It asks for no answer in the
 * thread, makes no card and no bell row, and is never sent. It waits for the next write of its output kind: the owner
 * of the skill reads it (board_page_notes action feedback) and settles it with the rule and file it changed.
 */
export const FEEDBACK_REASONS = ['unclear', 'too-long', 'wrong-picture', 'wrong', 'other'] as const;
export type FeedbackReason = typeof FEEDBACK_REASONS[number];
/** What kind of output a page or document is: the key the feedback is consolidated by (the output skills). */
export const OUTPUT_KINDS = ['course-step', 'blog-post', 'source-page', 'video', 'practice-question', 'debrief', 'decision-page', 'audit', 'status', 'other'] as const;
export type OutputKind = typeof OUTPUT_KINDS[number];
/** Who settles feedback: the Skills editor, the Tutor, or the Board manager. */
export type FeedbackOwner = 'tutor' | 'board-manager' | 'editor';
/** The content kinds the Skills editor owns when its session exists. */
export const EDITOR_OUTPUT_KINDS: readonly OutputKind[] = ['course-step', 'blog-post', 'source-page', 'video', 'practice-question', 'debrief'];
/** The learning kinds that fall back to the Tutor when the Skills editor has no session (the Board manager owns the rest). */
const TUTOR_FALLBACK_KINDS: readonly OutputKind[] = ['course-step', 'source-page', 'video', 'practice-question', 'debrief'];
/**
 * Who settles feedback on an output kind. With a Skills editor session, a content kind goes to the editor (never also to the
 * Tutor). Without one, as before: the Tutor for course steps and source pages, the Board manager for the rest.
 */
export const outputKindOwner = (kind: OutputKind, editorSession = false): FeedbackOwner =>
  editorSession && EDITOR_OUTPUT_KINDS.includes(kind) ? 'editor' : TUTOR_FALLBACK_KINDS.includes(kind) ? 'tutor' : 'board-manager';

/** True when `value` is one of OUTPUT_KINDS. */
export const isOutputKind = (value: unknown): value is OutputKind => typeof value === 'string' && (OUTPUT_KINDS as readonly string[]).includes(value);
/** The refusal for an unknown declared kind (a page or a document). */
export const OUTPUT_KIND_UNKNOWN = `OUTPUT_KIND_UNKNOWN: outputKind must be one of: ${OUTPUT_KINDS.join(', ')}.`;

/** A page's output kind: the kind its maker declared, else read from its declared reason, purpose and origin. */
export function pageOutputKind(page: { reason?: string | null; purpose?: string | null; origin?: string | null; kind?: string | null; outputKind?: string | null }): OutputKind {
  if (isOutputKind(page.outputKind)) return page.outputKind;
  if (page.reason === 'course' || page.purpose === 'teach') return 'course-step';
  if (page.reason === 'resource' || page.origin === 'external') return 'source-page';
  if (page.reason === 'question' || page.purpose === 'decide' || page.kind === 'decision') return 'decision-page';
  if (page.purpose === 'status' || page.kind === 'status') return 'status';
  if (page.purpose === 'explain' || page.purpose === 'consolidate' || page.kind === 'explainer') return 'blog-post';
  return 'other';
}
/** A Library document's output kind: the kind its maker declared, else read from its manifest kind. Nothing is derived from its blocks. */
export function documentOutputKind(kind: string | null | undefined, doc?: { outputKind?: string | null } | null): OutputKind {
  if (isOutputKind(doc?.outputKind)) return doc.outputKind;
  return kind === 'course' ? 'course-step' : kind === 'explanation' ? 'blog-post' : kind === 'strategy' || kind === 'research' ? 'audit' : 'other';
}

/** The owner of the skill settles a feedback: the rule and file it changed, or « no change » with the reason in `text`. */
export interface FeedbackSettle { outcome: 'changed' | 'no-change'; text: string; rule: string | null; file: string | null; at: string; by: NoteAuthor }
/** #483: the maker claimed a feedback (board_page_notes working): « <maker> is on it · since HH:MM », and one line. The feedback stays open. */
export const FEEDBACK_WORKING_TEXT_MAX = 240;
/** `by` is null for an observer: no label, no session id. */
export interface FeedbackWorking { by: NoteAuthor | null; at: string; text?: string }
export interface NoteFeedback {
  reasons: FeedbackReason[];
  outputKind: OutputKind;
  /** The agent that made the page (`provider:sessionId`), or null when not recorded. */
  madeBy: string | null;
  /** Who settles it (outputKindOwner). */
  owner: FeedbackOwner;
  settle: FeedbackSettle | null;
  /** The maker's claim, set by action `working`; null or absent before. */
  working?: FeedbackWorking | null;
}

export type NoteAuthor =
  | { kind: 'owner' }
  | { kind: 'agent'; provider: 'claude' | 'codex' | 'gemini'; sessionId: string; name: string };

/**
 * Where a note lives. A page (Artifacts, the pages store) and a document (the Library, the artifacts store) can
 * share an id, so a note is keyed by both: `page:abc` and `artifact:abc` never collide. `source`: a raw source the
 * Tutor saved with ingest.py (`knowledge/sources/<id>`), read in the Board's source reader (#157).
 */
export const NOTE_STORES = ['page', 'artifact', 'note', 'source'] as const;
export type NoteStore = typeof NOTE_STORES[number];

/**
 * Who answers a note when the agent that made the page cannot: the owner of its project (Owner, 05/11).
 * Owners are configured project identifiers. A private page has none.
 */
export type NoteOwner = string;

/**
 * #724: who handles comments and Ask on a page or document.
 * - `page-agent` (default): one dedicated T3 agent thread spawned on the first comment/Ask for this page and reused for all subsequent comments and Ask on the same page.
 * - `creator`: the original agent session that created the page/document.
 */
export type PageAgentMode = 'page-agent' | 'creator';
export interface PageAgentRouting {
  mode: PageAgentMode;
  /** The pinned dedicated agent session id (`t3:<threadId>`) once spawned for this page; null until the first comment/Ask is sent. */
  pageAgentSessionId: string | null;
  /** True when the page/document has a recorded creator session Owner can choose instead. */
  creatorAvailable: boolean;
}

/**
 * Where Owner's question to the agent went. `via`: creator (the session that made the page), continued (the same
 * Desktop conversation, now under a newer session), owner (the project's owner, because the creator cannot take it),
 * or page-agent (the dedicated agent pinned to this page for all its comments and Ask).
 * `owner` names that owner, also on a blocked note whose owner was not found.
 */
export interface NoteDelivery {
  to: string; state: 'queued' | 'delivered' | 'uncertain' | 'blocked'; code: string | null; at: string;
  via?: 'creator' | 'continued' | 'owner' | 'page-agent'; owner?: NoteOwner | null;
}

export interface PageNoteVersion { text: string; at: string }

/*
 * #491: « Change it now ». His Ask asks the page's agent to change the passage or figure, not to answer in words.
 * requested  the thread was sent; nobody has taken it ("Waiting for the agent").
 * working    the agent claimed it (board_page_notes working) ("Agent working on this passage · since HH:MM").
 * changed    the agent republished and settled with a newer version; the Board kept the old passage ("Changed on DD/MM").
 * declined   the agent could not change it; the reason shows and the thread is an open feedback.
 * `fromVersion`/`toVersion`: a page's version, or a document revision's place in the list of revisions (1 first).
 * `oldText`, `oldHtml`: the passage as it was when he asked, kept in the thread so the fold never depends on finding
 * the selector again in an old version. `oldHtml` is a figure's sanitized HTML, capped.
 */
export const CHANGE_STATES = ['requested', 'working', 'changed', 'declined'] as const;
export type ChangeState = typeof CHANGE_STATES[number];
export const CHANGE_OLD_TEXT_MAX = 2_000;
export const CHANGE_OLD_HTML_MAX = 40_000;
export interface NoteChange {
  state: ChangeState;
  requestedAt: string;
  fromVersion: number;
  /** A document: the exact revision he asked on. Null on a page. */
  fromRevision: string | null;
  oldText: string | null;
  oldHtml: string | null;
  workingAt?: string | null;
  workingBy?: string | null;
  toVersion?: number | null;
  toRevision?: string | null;
  /** Where the changed passage is in the new version, when the agent said. */
  newAnchor?: NoteAnchor | null;
  settledAt?: string | null;
  reason?: string | null;
}

/** A chat message keeps the identity of the comment thread it came from. */
export interface FromNote { pageId: string; noteId: string; store?: NoteStore }
export interface ContinuedInChat { turnId: string; at: string }

export function noteThreadUrl(note: FromNote): string {
  const path = note.store === 'artifact' ? 'bibliotheque' : note.store === 'note' ? 'notes' : note.store === 'source' ? 'sources' : 'artifacts';
  return `/${path}/${encodeURIComponent(note.pageId)}#note-${encodeURIComponent(note.noteId)}`;
}

export interface PageNote {
  id: string;
  /** With `store`, what the note is on: a page id or a document id. */
  pageId: string;
  store: NoteStore;
  /** The page version it was written on; for a document, its revision's place in the list of revisions, 1 first. */
  pageVersion: number;
  /** A document's exact revision (content digest); null on a page, whose version is exact. */
  revision: string | null;
  /** Null for a note on the whole page, and for a reply (it sits in its thread). */
  anchor: NoteAnchor | null;
  kind: PageNoteKind;
  text: string;
  author: NoteAuthor;
  createdAt: string;
  /** The first note of the thread this one answers. */
  replyTo: string | null;
  status: 'open' | 'resolved';
  /** This comment keeps the question and answers from a quick Ask. */
  promotedAsk?: true;
  /** Owner asked the page's agent to answer. */
  askAgent: boolean;
  /** When Owner asked for delivery: creation, a later Send, or an explicit retry of a blocked send. */
  askedAt: string | null;
  delivery: NoteDelivery | null;
  /** A saved bulk Send owns this comment; retry that batch, never this note alone. */
  batchId?: string | null;
  /** Written once, after the chat accepts the new message. Answers stay in that chat. */
  continuedInChat?: ContinuedInChat | null;
  /** Earlier texts: an edit adds one, nothing is lost. */
  versions: PageNoteVersion[];
  /** Where the counter-evidence lives (agent notes). */
  links: string[];
  /** On a source: the annotation this note was imported from. */
  imported?: NoteImport | null;
  /** #483: kind feedback only; #491: also a change request that was declined (open) or made (fixed). */
  feedback?: NoteFeedback | null;
  /** #491: a thread he sent with « Change it now ». */
  change?: NoteChange | null;
  /** Actual answering model (on agent replies) or requested model (on human comments/asks). */
  authorModel?: string | null;
  /** Provider family associated with `authorModel` (e.g. 'claude', 'gemini', 'codex'). */
  authorProvider?: string | null;
}

/** #483 PR 3: a feedback is open until its owner settles it or he resolves it. Every count and list of « open » uses this one test. */
export const isOpenFeedback = (note: Pick<PageNote, 'status' | 'feedback'>) => note.status === 'open' && !note.feedback?.settle;

/** #491: a change that was made counts as feedback already fixed: a lesson for the next output, never work to do. */
export const isFixedChange = (note: Pick<PageNote, 'change'>) => note.change?.state === 'changed';

/** #483: one feedback with its page, for the Library list and the agents' read. #491: `state` fixed for a change that was made. */
export interface FeedbackItem { note: PageNote; page: { id: string; store: NoteStore; title: string; url: string }; state?: 'open' | 'settled' | 'fixed'; fixed?: { fromVersion: number; toVersion: number } }
export interface FeedbackKindCount { outputKind: OutputKind; open: number; settled: number }
/** #483: an observer gets the counts only, never his words: `items` is then empty. */
export interface FeedbackSnapshot { kinds: FeedbackKindCount[]; items: FeedbackItem[]; observer: boolean }

/**
 * A note the Board imported from the Tutor's record of Owner's annotations on a source (`annotations.json`, 7/11): he
 * highlighted or commented before the reader existed. It is his note; `original` keeps his words as he said them, and
 * `links` the other sources his comment connects.
 */
export interface NoteImport {
  annotationId: string;
  enteredBy: string | null;
  via: string | null;
  original: string | null;
  /** `private`: the linked source is private; the reader masks the link until he reveals private text. */
  links: { sourceId: string; title: string | null; why: string | null; private?: boolean }[];
}

export interface PageNotesSnapshot { pageId: string; store?: NoteStore; notes: PageNote[]; agentRouting?: PageAgentRouting }

/** Fold whitespace the way the page script does. */
export const foldText = (text: string) => text.replace(/\s+/g, ' ').trim();

export interface FoldedText { text: string; node: number[]; off: number[] }

/**
 * PAGE_NOTES_CORE boardFold: pieces of text, each with its block, into one folded text and a map back to the pieces.
 * The Board's document reader (src/lib/textAnchor.ts) and the source reader's server side (shared/sources.ts) share it.
 */
export function foldPieces(pieces: { text: string; block: unknown }[]): FoldedText {
  let text = '';
  const node: number[] = [], off: number[] = [];
  let space = true, block: unknown = null;
  for (let p = 0; p < pieces.length; p += 1) {
    const t = pieces[p].text;
    if (pieces[p].block !== block && !space) { text += ' '; node.push(p); off.push(0); space = true; }
    block = pieces[p].block;
    for (let i = 0; i < t.length; i += 1) {
      if (/\s/.test(t[i])) { if (!space) { text += ' '; node.push(p); off.push(i); space = true; } }
      else { text += t[i]; node.push(p); off.push(i); space = false; }
    }
  }
  return { text, node, off };
}

/** PAGE_NOTES_CORE boardResolve: where a quote sits in the folded text, or null when this version does not have it. */
export function resolveQuote(text: string, selector: NoteSelector | null | undefined): [number, number] | null {
  if (!selector?.exact) return null;
  let best = -1, score = -1, i = text.indexOf(selector.exact);
  while (i >= 0) {
    let s = 0;
    if (selector.prefix && text.slice(Math.max(0, i - selector.prefix.length), i) === selector.prefix) s += 2;
    if (selector.suffix && text.slice(i + selector.exact.length, i + selector.exact.length + selector.suffix.length) === selector.suffix) s += 2;
    if (typeof selector.start === 'number') s += 1 / (1 + Math.abs(i - selector.start));
    if (s > score) { score = s; best = i; }
    i = text.indexOf(selector.exact, i + 1);
  }
  return best < 0 ? null : [best, best + selector.exact.length];
}
