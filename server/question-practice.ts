import type { DocumentBlock, NativeDocument } from '../shared/native-documents';
import { linkedReaders, type ReaderReference } from '../shared/page-questions';
import { isPracticeDocument, MAX_PRACTICE_MINUTES, MAX_RECALLS, PRACTICE_KINDS } from '../shared/practice';
import { fidelityRefusal, hasPicture, regionFidelity, regionHtml, PICTURE_FIDELITY } from './question-live';

/*
 * #350: the Board refuses a practice card that arrives cold. A practice question lives in a course page, at a step,
 * under the Tutor's format (shared/practice.ts). Three refusals, checked when an agent posts or revises a card:
 * - PRACTICE_TUTOR_ONLY: only the Tutor posts practice cards. Another agent sends the Tutor the real case and does
 *   not ask him itself (Tutor's format, revision 2, rule 5; owner's rule of 18 Nov).
 * - PRACTICE_NEEDS_PAGE: the card links no course page at a step, or the page does not exist.
 * - QUESTION_PRACTICE_NO_CONTEXT: the practice fields, the page step or the kind do not hold.
 * - QUESTION_PICTURE_FIDELITY (#395): on a Board page, each picture of the step region declares data-mb-fidelity, as in a
 *   decision region (server/question-live.ts, regionFidelity). A drawn data-mb-screen mock of element boxes no longer
 *   passes alone. A native document's step has no HTML: its image blocks are not checked.
 * Decisions, ticket blockers, Design requests and cards with no learning are not practice: nothing changes for them.
 *
 * The Board does not grade, so it cannot see "passed". It checks what it records: his earlier answers to cards of the
 * same capability, when he last saw the page or a recall, and the page's structure. The Tutor owns the verdict.
 */
export const PRACTICE_TUTOR_ONLY = 'PRACTICE_TUTOR_ONLY';
export const PRACTICE_NEEDS_PAGE = 'PRACTICE_NEEDS_PAGE';
export const PRACTICE_NO_CONTEXT = 'QUESTION_PRACTICE_NO_CONTEXT';
/** A variant waits this long after his last Send on the capability. */
export const VARIANT_AFTER_HOURS = 24;
/** A variant becomes a reprise when he has not seen the capability for longer than this. */
export const REPRISE_AFTER_DAYS = 7;
export const PRACTICE_SKILL = 'the cours skill, practice questions (the Tutor\'s format)';
/** Blocks that count as a figure: the first block after the step's heading must be one. */
const FIGURES = new Set<DocumentBlock['type']>(['interactive', 'image', 'video', 'model3d']);

export interface PracticeAttempt { at: string; taskId: string | null }
export interface PracticeContext {
  /** The caller's personal-agent role ("tutor", "coach", …), or null for any other agent. */
  role: string | null;
  /** The served HTML of a Board page, or null when it does not exist. */
  page: (id: string, version: number | null) => string | null;
  /** A native document's current content, or null when there is none. */
  document: (id: string) => NativeDocument | null;
  /** His answered practice cards on one capability. */
  attempts: (capabilityId: string) => PracticeAttempt[];
  /** When he last saw a page, a document or a recall reference: its last opening or his last answer about it. */
  lastSeen: (ref: string) => string | null;
  now: number;
}
interface Card { document?: Record<string, unknown> | null; question?: string; text?: string; context?: string | null }
export interface PracticeRefusal { code: string; error: string }

const str = (value: unknown) => typeof value === 'string' && value.trim().length > 0;
const day = (at: string) => at.slice(0, 10);
const LINK_FIX = 'Fix: a practice question lives in a course page. Publish the page (board_document, or board_publish_artifact with reason question), then link the card to its step: /bibliotheque/<id>#<heading id> for a native document, /artifacts/<id>#<step> for a Board page (board_ask_ticket: page; board_ask_human: a link in comesFrom or standsNow).';

/** The refusal for a practice card, or null. Not a practice card: null. */
export function practiceProblem(card: Card, ctx: PracticeContext): PracticeRefusal | null {
  const doc = card.document as Parameters<typeof isPracticeDocument>[0] & Record<string, unknown> | null | undefined;
  if (!isPracticeDocument(doc)) return null;
  if (ctx.role !== 'tutor') return { code: PRACTICE_TUTOR_ONLY, error: [
    `${PRACTICE_TUTOR_ONLY}: only the Tutor posts practice cards and practice pages.`,
    'Fix: Only the Tutor posts practice. Send the Tutor the real case (what happened, the object, what he would learn); do not ask him yourself. A design question during a ticket is a Design request (board_ask_ticket mode design), not practice.',
    `See ${PRACTICE_SKILL}.`].join('\n') };
  const readers = linkedReaders({ text: card.question ?? card.text ?? '', context: card.context ?? null, document: doc as never });
  const at = readers.find(ref => ref.step);
  const needs = (why: string) => ({ code: PRACTICE_NEEDS_PAGE, error: [`${PRACTICE_NEEDS_PAGE}: ${why}`, LINK_FIX, `See ${PRACTICE_SKILL}.`].join('\n') });
  if (!at) return needs(readers.length ? `the card links ${readers.map(where).join(', ')} but no step of it (#<step>).` : 'the card links no course page.');
  const page = at.store === 'page' ? ctx.page(at.id, at.version) : null;
  const document = at.store === 'artifact' ? ctx.document(at.id) : null;
  if (page === null && document === null) return needs(`${where(at)} does not exist${at.store === 'artifact' ? ' or is not a native document' : ''}.`);

  const missing: string[] = [];
  const p = doc!.practice as Record<string, unknown> | undefined;
  if (!p || typeof p !== 'object' || Array.isArray(p)) missing.push('no practice fields: practice {course: {id, lesson, step}, kind, sizeOfAnswer, minutes, capabilityId, taskId, sealed: true}');
  const fields = p && typeof p === 'object' && !Array.isArray(p) ? p : {};
  const course = fields.course as Record<string, unknown> | undefined;
  for (const key of ['id', 'lesson', 'step'] as const) if (p && !str(course?.[key])) missing.push(`practice.course.${key} (the programme, the lesson and the programme step)`);
  const kind = fields.kind as string;
  if (p && !(PRACTICE_KINDS as readonly string[]).includes(kind)) missing.push('practice.kind: new, reprise or variant');
  for (const key of ['sizeOfAnswer', 'capabilityId', 'taskId'] as const) if (p && !str(fields[key])) missing.push(`practice.${key}`);
  const minutes = fields.minutes;
  if (p && !(Number.isInteger(minutes) && (minutes as number) >= 1 && (minutes as number) <= MAX_PRACTICE_MINUTES)) missing.push(`practice.minutes: a whole number from 1 to ${MAX_PRACTICE_MINUTES}`);
  if (p && fields.sealed !== true) missing.push('practice.sealed: true (the result and the reference stay closed until Send)');
  const recalls = Array.isArray(fields.recalls) ? fields.recalls as Record<string, unknown>[] : fields.recalls === undefined ? [] : null;
  if (recalls === null) missing.push('practice.recalls must be a list');
  else {
    if (recalls.some(recall => !recall || !str(recall.ref) || !str(recall.label))) missing.push('each recall chip needs ref (where the fact is) and label (the fact, in a few words)');
    if (kind === 'reprise' && (recalls.length < 1 || recalls.length > MAX_RECALLS)) missing.push(`kind reprise: give 1 to ${MAX_RECALLS} recall chips, one fact each`);
    if ((kind === 'new' || kind === 'variant') && recalls.length) missing.push(`kind ${kind}: no recall chips (chips exist only on a reprise page; a new page defines its words at first use)`);
  }

  // The page step: its first thing is a figure; a new step explains before it asks; a variant shows no mechanism.
  const step = at.step!;
  const fidelity: string[] = [];
  if (document) {
    const blocks = document.blocks;
    const start = blocks.findIndex(block => block.type === 'heading' && block.id === step);
    if (start < 0) missing.push(`no heading "${step}" in the document ${at.id}; link the step's heading id`);
    else {
      const level = (blocks[start] as { level: number }).level;
      const end = blocks.findIndex((block, i) => i > start && block.type === 'heading' && (block as { level: number }).level <= level);
      const section = blocks.slice(start + 1, end < 0 ? blocks.length : end);
      if (!section[0] || !FIGURES.has(section[0].type)) missing.push(`the first block after heading "${step}" is ${section[0]?.type ?? 'nothing'}, not a figure (interactive, image, video or model3d): draw the object first`);
      const question = section.findIndex(block => block.type === 'question'), text = section.findIndex(block => block.type === 'text');
      if (kind === 'new' && text < 0) missing.push(`kind new: the step "${step}" has no explanation (a text block) before the question`);
      else if (kind === 'new' && question >= 0 && question < text) missing.push(`kind new: the question block comes before the explanation in the step "${step}"`);
      if (kind === 'variant' && (section.filter(block => FIGURES.has(block.type)).length > 1 || section.some(block => block.type === 'model3d')))
        missing.push(`kind variant: the step "${step}" holds a mechanism (more than one figure, or a model explorer); a variant shows the object, the question and "I am stuck" only`);
    }
  } else if (page !== null) {
    const region = regionHtml(page, step);
    if (region !== null) fidelity.push(...regionFidelity(step, region));
    if (region === null) missing.push(`no data-mb-step="${step}" region on the page ${at.id}`);
    else {
      if (!hasPicture(region)) missing.push(`the region "${step}" holds no figure (svg, img, canvas or video, or a drawn data-mb-screen, each with data-mb-fidelity): draw the object first`);
      if (kind === 'new' && !/<p\b[^>]*>\s*[^<\s]/i.test(page.slice(0, page.indexOf(region) + region.length))) missing.push(`kind new: no explanation (a paragraph) before or in the region "${step}"`);
      if (kind !== 'reprise' && /\bdata-mb-chip\b/i.test(region)) missing.push(`kind ${kind || 'new'}: the region "${step}" has recall chips (data-mb-chip); chips exist only on a reprise page`);
    }
  }

  // The kind follows what the Board recorded: his earlier answers on this capability and when he last saw it.
  if (str(fields.capabilityId) && (PRACTICE_KINDS as readonly string[]).includes(kind)) {
    const capability = String(fields.capabilityId).trim();
    const attempts = ctx.attempts(capability).sort((a, b) => b.at.localeCompare(a.at));
    const last = attempts[0] ?? null;
    if (kind === 'new' && last) missing.push(`kind new, but he answered capability "${capability}" on ${day(last.at)}: use reprise (or variant when the step is passed and due)`);
    if (kind === 'variant') {
      if (!last) missing.push(`kind variant, but no answer is recorded for capability "${capability}": use new (first contact) or reprise`);
      else {
        const hours = (ctx.now - Date.parse(last.at)) / 3_600_000;
        if (hours < VARIANT_AFTER_HOURS) missing.push(`kind variant ${Math.floor(hours)} h after his last answer on "${capability}"; a variant is due ${VARIANT_AFTER_HOURS} h after his Send (${new Date(Date.parse(last.at) + VARIANT_AFTER_HOURS * 3_600_000).toISOString()})`);
        const seen = [last.at, ctx.lastSeen(where({ ...at, step: null }))].filter((value): value is string => !!value).sort().at(-1)!;
        const days = (ctx.now - Date.parse(seen)) / 86_400_000;
        if (days > REPRISE_AFTER_DAYS) missing.push(`kind variant, but he last saw "${capability}" ${Math.floor(days)} days ago (more than ${REPRISE_AFTER_DAYS}): use reprise`);
        if (str(fields.taskId) && attempts.some(attempt => attempt.taskId === String(fields.taskId).trim())) missing.push(`kind variant reuses taskId "${String(fields.taskId).trim()}": a variant keeps the capability and changes the task`);
      }
    }
  }
  if (!missing.length) return fidelity.length ? { code: PICTURE_FIDELITY, error: fidelityRefusal(fidelity,
    `Practice step ${where(at)}: its figure follows the same rule as a decision region.`) } : null;
  const shown = missing.length > 8 ? [...missing.slice(0, 8), `and ${missing.length - 8} more`] : missing;
  return { code: PRACTICE_NO_CONTEXT, error: [
    `${PRACTICE_NO_CONTEXT}: this practice card links ${where(at)}, but it does not hold the practice format.`,
    `Missing: ${shown.join('; ')}.`,
    'Fix: complete practice {course: {id, lesson, step}, kind, recalls (reprise only), sizeOfAnswer, minutes, capabilityId, taskId, sealed: true}; put a figure first at the step; post again.',
    `See ${PRACTICE_SKILL}.`].join('\n') };
}

const where = (ref: ReaderReference) => ref.store === 'page' ? `/artifacts/${ref.id}${ref.step ? `#${ref.step}` : ''}` : `/bibliotheque/${ref.id}${ref.step ? `#${ref.step}` : ''}`;

export interface SeenSources {
  /** When he last opened a Board page. */
  pageSeen: (id: string) => string | null;
  /** When he marked a Library document read. */
  documentRead: (id: string) => string | null;
  /** When he last answered a card that links this path (`/artifacts/<id>` or `/bibliotheque/<id>`). */
  answered: (path: string) => string | null;
}
/**
 * lastSeen(ref) (#350): the latest of the page's last opening and his answers to cards that link it, or null.
 * `ref` is a Board link: `/artifacts/<id>`, `/bibliotheque/<id>`, with or without origin and step.
 */
export function lastSeenOf(ref: string, seen: SeenSources): string | null {
  const target = linkedReaders({ text: ref, context: null, document: null })[0];
  if (!target) return null;
  const path = where({ ...target, step: null });
  const times = [target.store === 'page' ? seen.pageSeen(target.id) : seen.documentRead(target.id), seen.answered(path)];
  return times.filter((at): at is string => !!at).sort().at(-1) ?? null;
}
