import type { QuestionDocument, ReviewField, ReviewSourceRef, ReviewSourceTurn } from './attention';

/**
 * Lot 1: checks for `kind: 'review'` cards ("Valider ou corriger un objet").
 *
 * Two-tier server policy (spec 2026-11-24, chantier 2): `reviewProblem` refuses only what breaks the card
 * (no ask, no verifiable source, no 3-step trail, a button without its effect, an edit button without fields).
 * Slot lengths are guide marks for the agent; since #597 the Board gives no warning on them.
 * The source drawer (`sourceTurns`, resolved by the server from `sourceRef`) has no cap.
 */
export const REVIEW_SLOTS = {
  ask: 160,
  trailLabel: 60,
  trailDetail: 100,
  optionEffect: 120,
} as const;

export const REVIEW_ASK_REQUIRED = 'REVIEW_ASK_REQUIRED';
export const REVIEW_SOURCE_REQUIRED = 'REVIEW_SOURCE_REQUIRED';
export const REVIEW_OPTION_NO_EFFECT = 'REVIEW_OPTION_NO_EFFECT';
export const REVIEW_TRAIL_INVALID = 'REVIEW_TRAIL_INVALID';
export const REVIEW_FIELDS_REQUIRED = 'REVIEW_FIELDS_REQUIRED';

/** The schema's cap on one source turn's text (server/attention.ts ReviewSourceTurnSchema) and on the turn count. */
export const REVIEW_TURN_TEXT_MAX = 8000;
export const REVIEW_TURNS_MAX = 40;

export interface ReviewProblem {
  code:
    | typeof REVIEW_ASK_REQUIRED
    | typeof REVIEW_SOURCE_REQUIRED
    | typeof REVIEW_OPTION_NO_EFFECT
    | typeof REVIEW_TRAIL_INVALID
    | typeof REVIEW_FIELDS_REQUIRED;
  error: string;
}

type ReviewCardInput = { document?: Partial<QuestionDocument> | null };

function reviewDocument(card: ReviewCardInput | null | undefined): Partial<QuestionDocument> | null {
  const doc = card?.document;
  return doc && doc.kind === 'review' ? doc : null;
}

function validSourceRef(ref: ReviewSourceRef | undefined): boolean {
  if (!ref || typeof ref !== 'object') return false;
  if (ref.kind === 'conversation') return Boolean(ref.sessionId?.trim() && ref.messageId?.trim());
  if (ref.kind === 'file') return Boolean(ref.path?.trim());
  if (ref.kind === 'artifact') return Boolean(ref.id?.trim());
  return false;
}

const effectOf = (opt: { effect?: string; consequence?: string }) => (opt.effect ?? opt.consequence ?? '').trim();

/** Structural check of a `kind: 'review'` card at post/revise time. Non-review cards return null. Never checks length. */
export function reviewProblem(card: ReviewCardInput): ReviewProblem | null {
  const doc = reviewDocument(card);
  if (!doc) return null;

  if (!(doc.ask ?? '').trim()) {
    return {
      code: REVIEW_ASK_REQUIRED,
      error: `${REVIEW_ASK_REQUIRED}: a review card needs its question in document.ask.`,
    };
  }

  const review = doc.review;
  if (!review || !validSourceRef(review.sourceRef)) {
    return {
      code: REVIEW_SOURCE_REQUIRED,
      error: `${REVIEW_SOURCE_REQUIRED}: a review card must point to a verifiable sourceRef (conversation sessionId+messageId, file path, or artifact id) so the Board renders the real source instead of an agent summary.`,
    };
  }

  if (!Array.isArray(review.trail) || review.trail.length !== 3) {
    return {
      code: REVIEW_TRAIL_INVALID,
      error: `${REVIEW_TRAIL_INVALID}: review.trail must have exactly 3 short steps (origin, here now, next consequence).`,
    };
  }
  for (let i = 0; i < review.trail.length; i++) {
    if (!review.trail[i]?.label?.trim()) {
      return {
        code: REVIEW_TRAIL_INVALID,
        error: `${REVIEW_TRAIL_INVALID}: review.trail[${i}].label is empty.`,
      };
    }
  }

  const options = doc.options ?? [];
  for (const opt of options) {
    if (!effectOf(opt)) {
      return {
        code: REVIEW_OPTION_NO_EFFECT,
        error: `${REVIEW_OPTION_NO_EFFECT}: option "${opt.id}" must state its concrete effect (option.effect) so the reader knows what clicking it actually triggers.`,
      };
    }
  }

  if (review.editOptionId) {
    if (!options.some(opt => opt.id === review.editOptionId)) {
      return {
        code: REVIEW_FIELDS_REQUIRED,
        error: `${REVIEW_FIELDS_REQUIRED}: review.editOptionId "${review.editOptionId}" does not match any option on this card.`,
      };
    }
    if (!Array.isArray(review.fields) || review.fields.length === 0) {
      return {
        code: REVIEW_FIELDS_REQUIRED,
        error: `${REVIEW_FIELDS_REQUIRED}: review.editOptionId "${review.editOptionId}" requires at least one editable field in review.fields.`,
      };
    }
  }

  return null;
}

/** A turn's text, verbatim up to the schema cap; a cut is marked, never summarised. */
function verbatim(text: string): string {
  return text.length > REVIEW_TURN_TEXT_MAX ? `${text.slice(0, REVIEW_TURN_TEXT_MAX - 2)} …` : text;
}

/** Server-side resolver for a verifiable `file` sourceRef so the Board loads verbatim lines directly. */
export function resolveFileSourceTurns(
  ref: Extract<ReviewSourceRef, { kind: 'file' }>,
  readText: (path: string) => string | null,
): ReviewSourceTurn[] {
  const raw = readText(ref.path);
  if (raw === null) return [];
  const lines = raw.split(/\r?\n/);
  const start = Math.max(1, ref.startLine ?? 1);
  const end = Math.min(lines.length, ref.endLine ?? lines.length);
  const excerpt = lines.slice(start - 1, end).join('\n').trim();
  if (!excerpt) return [];
  return [{
    speaker: (ref.path.split('/').pop() || ref.path).slice(0, 80),
    at: start === end ? `L${start}` : `L${start}–L${end}`,
    text: verbatim(excerpt),
  }];
}

/** One message of a conversation, as the session reader returns it (shared/contracts.ts TranscriptMessage). */
export interface ReviewConversationMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  text: string;
  createdAt: string | null;
}

const SPEAKER: Record<ReviewConversationMessage['role'], string> = { user: 'Owner', assistant: 'Agent', system: 'Système' };
const turnWindow = (n: number | undefined) => Math.min(5, Math.max(0, Math.trunc(n ?? 2)));

/**
 * The real turns around `ref.messageId`: `before` turns, the message itself (highlighted), `after` turns.
 * `before` and `after` default to 2 and are clamped to 0..5. An unknown message id returns [].
 */
export function resolveConversationSourceTurns(
  ref: Extract<ReviewSourceRef, { kind: 'conversation' }>,
  messages: readonly ReviewConversationMessage[],
): ReviewSourceTurn[] {
  const idx = messages.findIndex(m => m.id === ref.messageId);
  if (idx < 0) return [];
  const slice = messages.slice(Math.max(0, idx - turnWindow(ref.before)), idx + turnWindow(ref.after) + 1);
  return slice
    .filter(m => m.text.trim())
    .map(m => ({
      speaker: SPEAKER[m.role] ?? m.role,
      ...(m.createdAt ? { at: m.createdAt } : {}),
      text: verbatim(m.text.trim()),
      ...(m.id === ref.messageId ? { highlight: 'focus' as const } : {}),
    }));
}

/** The parts of an artifact detail this resolver reads (shared/artifacts.ts ArtifactDetail). */
export interface ReviewArtifactDetail {
  artifact?: { title?: string | null; summary?: string | null } | null;
  document?: { blocks?: readonly { type: string; id?: string; level?: number; text?: string; markdown?: string }[] } | null;
}

/**
 * Verbatim text of an artifact: the section under `ref.sectionId` (up to the next heading of the same or a higher
 * level) when given, else every heading and text block; else its title and summary. Nothing readable returns [].
 */
export function resolveArtifactSourceTurns(
  ref: Extract<ReviewSourceRef, { kind: 'artifact' }>,
  detail: ReviewArtifactDetail | null | undefined,
): ReviewSourceTurn[] {
  if (!detail) return [];
  const blocks = detail.document?.blocks ?? [];
  let picked = blocks;
  if (ref.sectionId) {
    const start = blocks.findIndex(b => b.type === 'heading' && b.id === ref.sectionId);
    if (start < 0) return [];
    const level = blocks[start].level ?? 2;
    const stop = blocks.findIndex((b, i) => i > start && b.type === 'heading' && (b.level ?? 2) <= level);
    picked = blocks.slice(start, stop < 0 ? blocks.length : stop);
  }
  let heading = detail.artifact?.title?.trim() || ref.id;
  const turns: ReviewSourceTurn[] = [];
  for (const b of picked) {
    if (b.type === 'heading' && b.text?.trim()) {
      heading = b.text.trim();
      turns.push({ speaker: 'Titre', text: verbatim(heading) });
    } else if (b.type === 'text' && b.markdown?.trim()) {
      turns.push({ speaker: heading.slice(0, 80), text: verbatim(b.markdown.trim()) });
    }
  }
  if (turns.length) return turns.slice(0, REVIEW_TURNS_MAX);
  if (ref.sectionId) return [];
  const title = detail.artifact?.title?.trim();
  const summary = detail.artifact?.summary?.trim();
  if (summary) return [{ speaker: (title || ref.id).slice(0, 80), text: verbatim(summary) }];
  if (title) return [{ speaker: 'Titre', text: verbatim(title) }];
  return [];
}

/** What the clicked button promised: its `effect` (or legacy `consequence`), trimmed. Null when none. */
export function promisedEffectOf(
  doc: Pick<QuestionDocument, 'options'> | null | undefined,
  choice: string | null | undefined,
): string | null {
  if (!doc || !choice) return null;
  const opt = doc.options?.find(o => o.id === choice);
  const effect = opt ? effectOf(opt) : '';
  return effect || null;
}

/** Encode inline-edited review fields into a clean structured answer string. */
export function formatReviewEdits(fields: ReviewField[], values: Record<string, string>): string {
  return fields
    .map(f => `${f.label}: ${(values[f.id] ?? f.value).trim()}`)
    .join('\n');
}
