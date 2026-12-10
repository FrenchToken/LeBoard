import { isLessonDocument } from '../../shared/catalogue';
import type { ArtifactAnswerDelivery, ArtifactAttempt, ArtifactDetail, ArtifactResponseRoute, ArtifactReview, ArtifactSummary, CourseView } from '../../shared/artifacts';
import { NATIVE_DOCUMENT_SCHEMA, type DocumentBlock, type NativeDocument, type VideoBlock } from '../../shared/native-documents';
import { answersCurrent, currentOf, loopbackContent, newestFirst } from './artifacts';
import type { CurrentQuestion, Question } from './artifacts';
import { attemptRoute, destinationOf, learningOffer, questionRoute, type Destination, type LearningOffer } from './answerRoute';

/*
 * Native documents, client side: which reading a document gets, where its
 * media lives, and how a document sits in Courses or the Library. The server
 * validates the document; everything here still treats it as untrusted data:
 * text stays text, paths stay inside this revision's bundle, nothing is fetched
 * from anywhere else.
 */

export const BLOCK_TYPES = new Set<DocumentBlock['type']>(['heading', 'text', 'aside', 'image', 'video', 'question', 'interactive', 'model3d', 'original']);

/** The document the server returned, if it is one this reader understands; never repaired here. */
export function nativeDocumentOf(detail: ArtifactDetail): NativeDocument | null {
  const document = detail.document;
  if (!document || typeof document !== 'object') return null;
  if (document.schema !== NATIVE_DOCUMENT_SCHEMA || !Array.isArray(document.blocks)) return null;
  return document;
}

/** A document was returned, but not in a form this reader understands. */
export const unreadableDocument = (detail: ArtifactDetail) => Boolean(detail.document) && !nativeDocumentOf(detail);

/* ───────────── Media in the bundle ───────────── */

const SEGMENT = /^[^/\\?#:]+$/;

/**
 * A bundle path resolved against this revision's content base, or null.
 * Relative only: no scheme, no leading slash, no `.` or `..`, no query or
 * fragment, no backslash; the result must stay under the base, on loopback.
 */
export function bundleUrl(contentBase: string | null | undefined, path: string | null | undefined): string | null {
  const base = loopbackContent(contentBase ?? null);
  if (!base || typeof path !== 'string' || !path || path.length > 512) return null;
  const segments = path.split('/');
  if (segments.some(segment => !SEGMENT.test(segment) || segment === '.' || segment === '..')) return null;
  const root = new URL(base.endsWith('/') ? base : `${base}/`);
  let resolved: URL;
  try { resolved = new URL(segments.map(encodeURIComponent).join('/'), root); } catch { return null; }
  if (resolved.origin !== root.origin || !resolved.pathname.startsWith(root.pathname)) return null;
  return resolved.toString();
}

/** The original entry of a converted document: the frame reader's own address first, else the source entry in this bundle. */
export function originalUrl(detail: ArtifactDetail, document: NativeDocument | null): string | null {
  const content = loopbackContent(detail.contentUrl);
  if (content) return content;
  return document?.source ? bundleUrl(detail.contentBase, document.source.entry) : null;
}

/* ───────────── Outline ───────────── */

export type OutlineItem =
  | { kind: 'section'; id: string; anchor: string; level: 2 | 3; text: string }
  | { kind: 'question'; id: string; anchor: string; questionId: string; title: string };

export const sectionAnchor = (blockId: string) => `s-${blockId}`;
/** The element an anchor names in a native document: an exact id, a block (`b-x` or `x`), or a heading section (`s-x`). */
export const findAnchor = (doc: Document, anchor: string): HTMLElement | null => {
  const id = anchor.replace(/^[bs]-/, '');
  return doc.getElementById(anchor) ?? doc.getElementById(blockAnchor(id)) ?? doc.getElementById(sectionAnchor(id));
};
export const questionAnchor = (questionId: string) => `q-${questionId}`;
export const blockAnchor = (blockId: string) => `b-${blockId}`;

/** `hidden`: blocks not shown yet (worked material still locked); never listed, so their headings never leak. */
export function outlineOf(document: NativeDocument, questions: Question[], hidden: ReadonlySet<string> = new Set()): OutlineItem[] {
  const byId = new Map(questions.map(question => [question.id, question]));
  const out: OutlineItem[] = [];
  for (const block of document.blocks) {
    if (hidden.has(block.id)) continue;
    if (block.type === 'heading') out.push({ kind: 'section', id: block.id, anchor: sectionAnchor(block.id), level: block.level === 3 ? 3 : 2, text: block.text });
    if (block.type === 'question') {
      const question = byId.get(block.questionId);
      if (question) out.push({ kind: 'question', id: block.id, anchor: questionAnchor(question.id), questionId: question.id, title: question.title });
    }
  }
  return out;
}

/** Registered questions the text never places: listed after it, never hidden. */
export function unplacedQuestions(document: NativeDocument, questions: Question[]): Question[] {
  const placed = new Set(document.blocks.flatMap(block => (block.type === 'question' ? [block.questionId] : [])));
  return questions.filter(question => !placed.has(question.id));
}

/** Attempts on questions this revision no longer has: kept reachable with the revision they answered. */
export function orphanAttempts(attempts: ArtifactAttempt[], questions: Question[]): ArtifactAttempt[] {
  const ids = new Set(questions.map(question => question.id));
  return attempts.filter(attempt => !ids.has(attempt.questionId));
}

/* ───────────── Worked material, opened by feedback ───────────── */

/**
 * Whether a review has come back on your answer to this question as it reads
 * now: a completed review on an attempt with the question's current
 * fingerprint (else the same bundle revision). An answer to an earlier
 * scenario never opens it. This only decides what is shown; it grades nothing.
 */
export function hasCurrentFeedback(question: Question | undefined, attempts: ArtifactAttempt[], bundleRevision: string): boolean {
  if (!question) return false;
  const current = currentOf(question, bundleRevision);
  return attempts.some(attempt => attempt.questionId === question.id && answersCurrent(attempt, current)
    && attempt.reviews.some(review => review.status === 'completed'));
}

/**
 * One locked stretch: consecutive blocks waiting on the same question(s).
 * Shown as a single notice at `anchor` (the first block's own anchor); nothing
 * of the blocks themselves is rendered, listed or loaded. `joint`: the block
 * named a list, and every listed question needs its feedback; `waitingOn`:
 * those still without it, in the order listed.
 */
export interface LockedRun { anchor: string; questionIds: string[]; waitingOn: string[]; joint: boolean; blockIds: string[] }

/** The questions a block waits on: one ID, or a list where every one is required. Empty: not gated. */
export function gateOf(block: DocumentBlock): { ids: string[]; joint: boolean } {
  const value = block?.requiresFeedbackFor;
  if (typeof value === 'string') return { ids: value ? [value] : [], joint: false };
  if (!Array.isArray(value)) return { ids: [], joint: false };
  const ids = [...new Set(value.filter((id): id is string => typeof id === 'string' && id !== ''))];
  return { ids, joint: true };
}
const gateKey = (ids: string[]) => JSON.stringify(ids);
export interface Gates {
  /** Every locked block, by id. */
  locked: ReadonlySet<string>;
  /** Where each locked block's place now is: its run's notice. */
  anchorOf: ReadonlyMap<string, string>;
  /** Runs by their first block id. */
  runs: ReadonlyMap<string, LockedRun>;
}

export function gatesOf(document: NativeDocument, questions: Question[], attempts: ArtifactAttempt[], bundleRevision: string): Gates {
  const byId = new Map(questions.map(question => [question.id, question]));
  const open = new Map<string, boolean>();
  const locked = new Set<string>();
  const anchorOf = new Map<string, string>();
  const runs = new Map<string, LockedRun>();
  const fed = (id: string) => {
    if (!open.has(id)) open.set(id, hasCurrentFeedback(byId.get(id), attempts, bundleRevision));
    return open.get(id) === true;
  };
  let run: LockedRun | null = null;
  let runKey: string | null = null;
  for (const block of document.blocks) {
    const gate = gateOf(block);
    // A question is never gated (the server refuses it); shown as is if it ever is.
    if (!gate.ids.length || block.type === 'question') { run = null; runKey = null; continue; }
    // Every listed question needs its own feedback on the question as it reads now.
    const waitingOn = gate.ids.filter(id => !fed(id));
    if (!waitingOn.length) { run = null; runKey = null; continue; }
    const key = gateKey(gate.ids);
    if (!run || runKey !== key) {
      run = { anchor: blockAnchor(block.id), questionIds: gate.ids, waitingOn, joint: gate.joint, blockIds: [] };
      runKey = key;
      runs.set(block.id, run);
    }
    run.blockIds.push(block.id);
    locked.add(block.id);
    anchorOf.set(block.id, run.anchor);
  }
  return { locked, anchorOf, runs };
}

/* ───────────── Links inside a document's text ───────────── */

const ASSET = 'asset:';
const FRAGMENT = /^#([sqb])-([A-Za-z0-9][A-Za-z0-9_-]{0,127})$/;

/**
 * A document's own links, read before the default Markdown rules:
 * `asset:relative/path` opens that file of this revision (or says it isn't
 * available); `#s-…`, `#q-…`, `#b-…` stay on the page, and a place still
 * locked points at its notice. Everything else (web citations, mail) is left
 * to the default rules, untouched.
 */
export function documentLinks(contentBase: string | null | undefined, gates: Gates, missingNote: string) {
  return (href: string): { kind: 'external' | 'fragment'; href: string } | { kind: 'missing'; note: string } | null => {
    if (href.startsWith(ASSET)) {
      let path = href.slice(ASSET.length);
      try { path = decodeURIComponent(path); } catch { return { kind: 'missing', note: missingNote }; }
      const url = bundleUrl(contentBase, path);
      return url ? { kind: 'external', href: url.replace(/\(/g, '%28').replace(/\)/g, '%29') } : { kind: 'missing', note: missingNote };
    }
    const fragment = FRAGMENT.exec(href);
    if (!fragment) return null;
    const [, kind, id] = fragment;
    if (kind !== 'q') {
      const locked = gates.anchorOf.get(id);
      if (locked) return { kind: 'fragment', href: `#${locked}` };
    }
    return { kind: 'fragment', href };
  };
}

/* ───────────── Resume markers ───────────── */

export const BLOCK_MARKER = 'block:';
export const QUESTION_MARKER = 'question:';

export function resumeBlock(artifact: ArtifactSummary): string | null {
  return artifact.pagePosition?.startsWith(BLOCK_MARKER) ? artifact.pagePosition.slice(BLOCK_MARKER.length) : null;
}

/* ───────────── Courses and the Library ───────────── */

/** The path segment for a lesson that no course lists yet. */
export const ORPHAN_COURSE = '-';

/** Lessons belong to Courses: a course lists it, it names a course, or it was registered as a course. */
export const isLesson = (artifact: ArtifactSummary): boolean => isLessonDocument(artifact);

/** Every course that lists this document, in the server's order, else from the course files themselves. */
export function coursesOf(artifact: ArtifactSummary, courses: CourseView[] | null): CourseView[] {
  if (!courses) return [];
  const listed = courses.filter(course => course.artifactIds.includes(artifact.id) || course.artifacts.some(item => item.id === artifact.id));
  const order = artifact.courseIds ?? [];
  return listed.sort((a, b) => rank(order, a.id) - rank(order, b.id));
}
const rank = (order: string[], id: string) => { const index = order.indexOf(id); return index < 0 ? order.length : index; };

/**
 * The course a lesson opens in: the first course that actually lists it; else
 * an existing course it names itself; else the server's own membership when
 * courses couldn't be read; else Courses' "not in a course yet".
 */
export function lessonCourseId(artifact: ArtifactSummary, courses: CourseView[] | null): string {
  const listed = coursesOf(artifact, courses);
  if (listed.length) return listed[0].id;
  const named = [...(artifact.courseIds ?? []), ...(artifact.courseId ? [artifact.courseId] : [])];
  if (courses) return named.find(id => courses.some(course => course.id === id)) ?? ORPHAN_COURSE;
  return named[0] ?? ORPHAN_COURSE;
}

/**
 * A course's documents in reading order: sections first, then the course's
 * own list, then documents that name the course without being listed (a
 * revision sheet attached by `courseId`), in the server's order.
 */
export function lessonOrder(course: CourseView): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const id of [...course.sections.flatMap(section => section.artifactIds), ...course.artifactIds, ...course.artifacts.map(artifact => artifact.id)]) {
    if (!seen.has(id)) { seen.add(id); out.push(id); }
  }
  return out;
}

/**
 * A document's title inside its course, without the course title it repeats:
 * the full course title ("Calculs de systèmes LLM · Reiner Pope" reads "Reiner
 * Pope"), or a code-like first word ("CS336 cours 2 · …" in "CS336 · …" reads
 * "Cours 2 · …"). Display only; the full title stays the document's.
 */
export function shortTitle(title: string, courseTitle: string): string {
  const full = courseTitle.trim();
  const after = full && title.startsWith(full) ? title.slice(full.length).replace(/^\s*[·:–—-]\s*/, '') : '';
  if (after && after !== title.slice(full.length)) return after.charAt(0).toLocaleUpperCase() + after.slice(1);
  // Only a code-like first word ("CS336") is dropped alone; a plain word ("Calculs") is part of the title.
  const head = /^[^\s·:–—-]+/.exec(full)?.[0] ?? '';
  if (!head || head.length < 2 || !/\d|^[A-Z]{2,}$/.test(head) || !title.startsWith(`${head} `)) return title;
  const rest = title.slice(head.length).trim();
  return rest ? rest.charAt(0).toLocaleUpperCase() + rest.slice(1) : title;
}

/* ───────────── Sections, for a course's tree ───────────── */

/** One level-2 section of a document, and how many of its registered questions it places. */
export interface DocSection { id: string; anchor: string; text: string; questions: number }

/**
 * The document's level-2 sections in order, each with the questions placed
 * under it (a question counts once, where the text first places it). `hidden`:
 * locked worked material, never listed, so its headings never leak.
 */
export function documentSections(document: NativeDocument, questions: { id: string }[], hidden: ReadonlySet<string> = new Set()): DocSection[] {
  const known = new Set(questions.map(question => question.id));
  const counted = new Set<string>();
  const out: DocSection[] = [];
  let current: DocSection | null = null;
  for (const block of document.blocks) {
    if (!block || typeof block !== 'object' || hidden.has(block.id)) continue;
    if (block.type === 'heading' && block.level !== 3) {
      current = { id: block.id, anchor: sectionAnchor(block.id), text: block.text, questions: 0 };
      out.push(current);
    } else if (block.type === 'question' && known.has(block.questionId) && !counted.has(block.questionId)) {
      counted.add(block.questionId);
      if (current) current.questions += 1;
    }
  }
  return out;
}

/** The level-2 section a block sits in (a level-3 heading belongs to the section above it). */
export function sectionOf(document: NativeDocument, blockId: string | null): string | null {
  if (!blockId) return null;
  let current: string | null = null;
  for (const block of document.blocks) {
    if (block?.type === 'heading' && block.level !== 3) current = block.id;
    if (block?.id === blockId) return current;
  }
  return null;
}

/** Every heading's text by block ID, to name a saved reading position. */
export function headingTexts(document: NativeDocument): Map<string, string> {
  return new Map(document.blocks.flatMap(block => (block?.type === 'heading' ? [[block.id, block.text] as const] : [])));
}

/** What a course's tree and its « Reprendre » need from one document: its visible sections and every visible heading's text. */
export interface DocumentOutline { sections: DocSection[]; headings: Map<string, string> }

/**
 * The outline of a document as the reader shows it: locked worked material
 * (closed until feedback) is left out, so its headings never appear in a tree.
 * A document without a native reading has no sections.
 */
export function documentOutline(detail: ArtifactDetail): DocumentOutline {
  const document = nativeDocumentOf(detail);
  if (!document) return { sections: [], headings: new Map() };
  const gates = gatesOf(document, detail.questions, detail.attempts, detail.artifact.revision);
  const headings = headingTexts(document);
  for (const id of gates.locked) headings.delete(id);
  return { sections: documentSections(document, detail.questions, gates.locked), headings };
}

/* ───────────── A course's own page ───────────── */

/**
 * The course's one-line subtitle: the first sentence of its summary, else
 * nothing (the title alone). A first sentence too long for one line is not
 * cut in the middle: the title stays alone.
 */
export function courseSubtitle(summary: string | null | undefined, max = 180): string | null {
  const text = summary?.replace(/\s+/g, ' ').trim() ?? '';
  if (!text) return null;
  // The end of the first sentence: a stop followed by a space and a capital, or the end of the text. Parentheses never end it.
  let depth = 0;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char === '(') depth += 1;
    else if (char === ')') depth = Math.max(0, depth - 1);
    else if (depth === 0 && /[.!?]/.test(char) && (index === text.length - 1 || (text[index + 1] === ' ' && /[\p{Lu}\d«“"]/u.test(text[index + 2] ?? '')))) {
      const sentence = text.slice(0, index + 1);
      return sentence.length <= max ? sentence : null;
    }
  }
  return text.length <= max ? text : null;
}

/** The documents of a course in reading order, each with its summary when the library has it. */
export function courseDocuments(course: CourseView): { id: string; artifact: ArtifactSummary | null }[] {
  const byId = new Map(course.artifacts.map(artifact => [artifact.id, artifact]));
  return lessonOrder(course).map(id => ({ id, artifact: byId.get(id) ?? null }));
}

/* ───────────── When you last read a document ───────────── */

/*
 * The server keeps where you are in each document, without a date. Until it
 * does, this browser notes when the reader saved that place, so a course can
 * say which reading was the last one. Per browser only, never a claim of
 * learning; without it, nothing is guessed.
 */
const READ_AT = 'master-board:reading-at:';

export function noteReadingTime(artifactId: string, at = Date.now()) {
  try { window.localStorage.setItem(READ_AT + artifactId, String(at)); } catch { /* Not kept: nothing is guessed later. */ }
}

export function readingTime(artifactId: string): number | null {
  try {
    const value = Number(window.localStorage.getItem(READ_AT + artifactId));
    return Number.isFinite(value) && value > 0 ? value : null;
  } catch { return null; }
}

/** A stored place in one document: a section (`block:`) or a question (`question:`). */
export interface ReadingPlaceMark { artifactId: string; kind: 'section' | 'question'; id: string; at: number | null }

export function storedPlace(artifact: ArtifactSummary): ReadingPlaceMark | null {
  const block = resumeBlock(artifact);
  const at = readingTime(artifact.id);
  if (block) return { artifactId: artifact.id, kind: 'section', id: block, at };
  if (artifact.position?.startsWith(QUESTION_MARKER)) return { artifactId: artifact.id, kind: 'question', id: artifact.position.slice(QUESTION_MARKER.length), at };
  return null;
}

/**
 * Where you stopped in a course: the stored place of the document you read
 * last (by this browser's dated note). One stored place with no date is still
 * that place. Several undated ones are ordered only by a dated fact the board
 * keeps: the document of your newest answer, if it has a stored place.
 * Otherwise none is chosen: nothing is guessed.
 */
export function lastPlace(artifacts: ArtifactSummary[], attempts: Pick<ArtifactAttempt, 'artifactId' | 'createdAt'>[] = []): ReadingPlaceMark | null {
  const marks = artifacts.map(storedPlace).filter((mark): mark is ReadingPlaceMark => mark !== null);
  const dated = marks.filter(mark => mark.at !== null).sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
  if (dated.length) return dated[0];
  if (marks.length === 1) return marks[0];
  const newest = [...attempts].sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  return (newest && marks.find(mark => mark.artifactId === newest.artifactId)) ?? null;
}

/* ───────────── One question's card ───────────── */

export type AidStep = 'hint1' | 'hint2' | 'solution';
const AID_STEPS: readonly AidStep[] = ['hint1', 'hint2', 'solution'];
const AID_RANK: Record<string, number> = { locked: 0, hint1: 1, hint2: 2, solution: 3 };

/** An opened aid, as the server materialised it: an ordinary text block keeping the aid's block ID. */
export interface AidText { blockId: string; stage: AidStep | null; markdown: string }

/** What the aid line under a question offers: the next closed stage to name, and whether the solution can be asked for. */
export interface AidLadderView { next: AidStep | null; canOpen: boolean }

/**
 * Try first: before an attempt on the question as it reads now, the card says
 * nothing about aids (no line, no control; the server refuses the solution
 * too). After it, the next closed stage and the solution on request. A
 * pre-test never gets a verdict, so no line promises an aid « if your answer
 * gets Partial ». Null when there is nothing to say.
 */
export function aidLadderOf(detail: Pick<ArtifactDetail, 'aids' | 'lockedAidBlocks' | 'attempts' | 'questions' | 'artifact'>, questionId: string): AidLadderView | null {
  const state = detail.aids?.find(aid => aid.questionId === questionId) ?? null;
  const locked = new Set((detail.lockedAidBlocks ?? []).filter(block => block.questionId === questionId).map(block => block.stage));
  // A question without authored aids keeps its earlier behavior: nothing to show.
  if (!state || (state.stage === 'locked' && locked.size === 0)) return null;
  const question = detail.questions.find(item => item.id === questionId);
  const current = question ? currentOf(question, detail.artifact.revision) : null;
  const attempted = current !== null && detail.attempts.some(attempt => attempt.questionId === questionId && answersCurrent(attempt, current));
  if (!attempted) return null;
  const reached = AID_RANK[state.stage] ?? 0;
  const next = question?.pretest ? null : AID_STEPS.find(step => AID_RANK[step] > reached) ?? null;
  const canOpen = reached < AID_RANK.solution && locked.has('solution');
  return next || canOpen ? { next, canOpen } : null;
}

const words = (text: string) => text.replace(/[*_`>#]/g, '').replace(/\s+/g, ' ').trim().toLocaleLowerCase();
/** The same words, whatever the emphasis and spacing: a reply that only repeats an aid says nothing more. */
export const sameWords = (a: string, b: string) => { const x = words(a); return x !== '' && x === words(b); };

/**
 * The opened aids of each question in this document. A text block is a
 * question's aid when it keeps the authored aid ID (`<question>-<stage>`, the
 * convention of the aids contract) for a stage the server opened, or when a
 * partial or failed review of that question returned exactly its text (the
 * server's progressive disclosure puts the aid there). Anything else is the
 * document's own text and stays where it is.
 */
export function openedAids(document: NativeDocument, detail: Pick<ArtifactDetail, 'aids' | 'attempts'>): Map<string, AidText[]> {
  const states = new Map((detail.aids ?? []).map(state => [state.questionId, state]));
  const fed = new Map<string, { stage: AidStep; text: string }[]>();
  for (const attempt of detail.attempts) {
    if (!states.has(attempt.questionId) || attempt.aidStageAtSubmit === undefined) continue;
    const stage = AID_STEPS[Math.min(2, AID_RANK[attempt.aidStageAtSubmit] ?? 0)];
    for (const review of attempt.reviews) {
      if (review.status !== 'completed' || (review.result !== 'partial' && review.result !== 'fail') || !review.feedback.trim()) continue;
      fed.set(attempt.questionId, [...(fed.get(attempt.questionId) ?? []), { stage, text: review.feedback }]);
    }
  }
  const out = new Map<string, AidText[]>();
  if (!states.size) return out;
  for (const block of document.blocks) {
    if (block?.type !== 'text') continue;
    for (const [questionId, state] of states) {
      const own = AID_STEPS.find(step => block.id === `${questionId}-${step}` && AID_RANK[step] <= (AID_RANK[state.stage] ?? 0)) ?? null;
      const echoed = fed.get(questionId)?.find(item => sameWords(item.text, block.markdown)) ?? null;
      if (!own && !echoed) continue;
      out.set(questionId, [...(out.get(questionId) ?? []), { blockId: block.id, stage: own ?? echoed?.stage ?? null, markdown: block.markdown }]);
      break;
    }
  }
  for (const [questionId, aids] of out) out.set(questionId, aids.sort((a, b) => (a.stage ? AID_RANK[a.stage] : 9) - (b.stage ? AID_RANK[b.stage] : 9)));
  return out;
}

/** The context, when it is one short line: a label rather than a scenario. */
export function kindLabel(context: string | undefined): string | null {
  const text = context?.trim() ?? '';
  return text && !text.includes('\n') && text.length <= 140 ? text : null;
}

/** Whether the document labels the question as a check of the text or as an exercise; null when it says neither. */
export function kindOf(label: string): 'check' | 'exercise' | null {
  if (/^(exercice|exercise|s[’']entra[iî]ner|variante|variant)\b/i.test(label)) return 'exercise';
  if (/^(v[ée]rif|check)/i.test(label)) return 'check';
  return null;
}

export type Verdict = ArtifactReview['result'];

/** What the card says back: the review's state, its verdict in words, and its feedback when it adds something. */
export interface CardReply {
  state: 'none' | 'running' | 'failed' | 'completed';
  review: ArtifactReview | null;
  verdict: Verdict | null;
  /** Null when there is none, or when it only repeats an opened aid the card shows once. */
  feedback: string | null;
}

/** One reply per answer: the newest completed review, else the one running, else the newest failure. */
export function replyOf(attempt: ArtifactAttempt, aids: AidText[] = []): CardReply {
  const reviews = newestFirst(attempt.reviews);
  const review = reviews.find(item => item.status === 'completed') ?? reviews.find(item => item.status === 'running') ?? reviews.find(item => item.status === 'failed') ?? null;
  if (!review) return { state: 'none', review: null, verdict: null, feedback: null };
  if (review.status !== 'completed') return { state: review.status, review, verdict: null, feedback: null };
  const text = review.feedback.trim();
  const repeats = text !== '' && aids.some(aid => sameWords(aid.markdown, text));
  return { state: 'completed', review, verdict: review.result, feedback: text && !repeats ? text : null };
}

const STARTS_BLOCK = /^\s*([-*+]\s|\d+[.)]\s|#|>|```|\|)/;

/** The verdict in words, then the feedback: one paragraph when the feedback starts as text, else the feedback below. */
export function replyMarkdown(verdict: string, feedback: string | null): string {
  const lead = `**${verdict}**`;
  if (!feedback) return lead;
  return STARTS_BLOCK.test(feedback) ? `${lead}\n\n${feedback}` : `${lead} ${feedback}`;
}

/** Everything about an answer that is not the answer or its reply: shown only inside the closed « Détails ». */
export type CardDetail =
  | { kind: 'route'; route: ArtifactResponseRoute }
  | { kind: 'delivery'; delivery: ArtifactAnswerDelivery }
  | { kind: 'review'; review: ArtifactReview; assessment: boolean }
  | { kind: 'basis'; text: string }
  | { kind: 'recorded'; recorded: NonNullable<ArtifactAttempt['recorded']> }
  | { kind: 'assistance'; value: ArtifactAttempt['assistance'] }
  | { kind: 'revision'; revision: string; sameQuestion: boolean };

/** One answer and what came back: where it went (its frozen route), the author's reply or the review, never both as one. */
export interface AnswerModel {
  attempt: ArtifactAttempt;
  route: ArtifactResponseRoute;
  destination: Destination;
  /**
   * The review's reply, the only source of a verdict word: the review of a
   * study answer, or the learning assessment you asked for on an answer sent
   * to its author. Null for a decision.
   */
  reply: CardReply | null;
  learning: LearningOffer;
}

export interface CardModel {
  /** Your newest answer to the question as it reads now, shown in full. */
  latest: ArtifactAttempt | null;
  /** Where the next answer goes, as the server declares it now. */
  route: ArtifactResponseRoute;
  /** The newest answer's own route, destination, reply and learning offer. */
  answer: AnswerModel | null;
  reply: CardReply | null;
  /** Older answers, newest first, each with its own destination and reply. */
  earlier: (AnswerModel & { current: boolean })[];
  /** The opened aids, each once, in stage order. */
  aids: AidText[];
  details: CardDetail[];
}

type Purpose = 'practice' | 'decision';

/** `pretest`: the answer tried a pre-test, which is never judged: any verdict reads as plain feedback. */
export function answerModel(attempt: ArtifactAttempt, purpose: Purpose, aids: AidText[] = [], pretest = false): AnswerModel {
  const route = attemptRoute(attempt, purpose);
  const destination = destinationOf(attempt, route);
  const reviewed = route.recipient === 'review' || (route.recipient === 'author' && purpose === 'practice') || attempt.reviews.length > 0;
  const reply = reviewed ? replyOf(attempt, aids) : null;
  const unjudged = reply && pretest && reply.verdict ? { ...reply, verdict: 'ungraded' as const } : reply;
  return { attempt, route, destination, reply: unjudged, learning: learningOffer(attempt, route, purpose) };
}

/**
 * `question`: its purpose, the route the server declares for it now (the
 * next answer's destination), and whether it is a pre-test. Each saved answer
 * keeps its own route.
 */
export function cardModel(attempts: ArtifactAttempt[], current: CurrentQuestion, aids: AidText[] = [],
  question: { purpose: Purpose; responseRoute?: ArtifactResponseRoute; pretest?: true } = { purpose: 'practice' }): CardModel {
  const mine = newestFirst(attempts);
  const latest = mine.find(attempt => answersCurrent(attempt, current)) ?? null;
  const pretest = question.pretest === true;
  const answer = latest ? answerModel(latest, question.purpose, aids, pretest) : null;
  const details: CardDetail[] = [];
  if (latest && answer) {
    details.push({ kind: 'route', route: answer.route });
    if (latest.delivery) details.push({ kind: 'delivery', delivery: latest.delivery });
    for (const review of newestFirst(latest.reviews)) {
      details.push({ kind: 'review', review, assessment: answer.route.recipient === 'author' });
      if (review.basis) details.push({ kind: 'basis', text: review.basis });
    }
    if (latest.recorded) details.push({ kind: 'recorded', recorded: latest.recorded });
    details.push({ kind: 'assistance', value: latest.assistance });
    if (latest.revision !== current.bundleRevision) details.push({ kind: 'revision', revision: latest.revision, sameQuestion: true });
  }
  return {
    latest, answer, details, aids,
    route: questionRoute(question),
    reply: answer?.reply ?? null,
    earlier: mine.filter(attempt => attempt !== latest).map(attempt => {
      const same = answersCurrent(attempt, current);
      return { ...answerModel(attempt, question.purpose, aids, pretest && same), current: same };
    }),
  };
}

/* ───────────── Video ───────────── */

export { parseVtt, clock } from '../../shared/video-timing';
export type { Cue } from '../../shared/video-timing';
export type Scene = Omit<NonNullable<VideoBlock['scenes']>[number], 'end'> & { end: number | null };

/** The scenes as playable ranges: valid starts only, in order, each ending where it says or where the next begins. */
export function scenesOf(video: VideoBlock, duration: number | null): Scene[] {
  const limit = duration && Number.isFinite(duration) ? duration : video.duration && Number.isFinite(video.duration) ? video.duration : null;
  const valid = (video.scenes ?? [])
    .filter(scene => Number.isFinite(scene.start) && scene.start >= 0 && (limit === null || scene.start < limit))
    .sort((a, b) => a.start - b.start);
  return valid.map((scene, index) => {
    const next = valid[index + 1]?.start ?? limit;
    const own = typeof scene.end === 'number' && Number.isFinite(scene.end) && scene.end > scene.start ? scene.end : null;
    const end = own !== null && next !== null ? Math.min(own, next) : own ?? next ?? null;
    return { ...scene, end };
  });
}

export function sceneAt(scenes: Scene[], time: number): number {
  for (let index = scenes.length - 1; index >= 0; index -= 1) if (time >= scenes[index].start - 0.05) return index;
  return -1;
}
