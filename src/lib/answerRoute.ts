import type { ArtifactAnswerDelivery, ArtifactAttempt, ArtifactResponseRoute, ArtifactReview } from '../../shared/artifacts';
import { newestFirst } from './artifacts';

/*
 * Where an answer goes, client side. The server decides the route and sends
 * the answer when it saves it (docs/question-routing.md). The client only
 * reads that route and its receipts, and says them in words:
 *
 * - `author`: the answer goes back to the document's author. The author's
 *   reply is project feedback, never a verdict. A practice answer can also be
 *   assessed for learning, but only on your explicit request.
 * - `review`: the answer goes to a separate review. The card names the actual
 *   reviewer from the review itself, never « the Tutor ».
 * - `none`: a decision is saved and not reviewed.
 */

export type Creator = ArtifactResponseRoute['target'];

/** The behaviour before routing existed: practice went to a separate review, a decision to nobody. */
export function legacyRoute(purpose: 'practice' | 'decision'): ArtifactResponseRoute {
  return { context: 'unspecified', recipient: purpose === 'practice' ? 'review' : 'none', target: null, learningEligible: purpose === 'practice', basis: 'legacy' };
}

/** The route of a question as it reads now, as the server declared it. */
export function questionRoute(question: { purpose: 'practice' | 'decision'; responseRoute?: ArtifactResponseRoute }): ArtifactResponseRoute {
  return question.responseRoute ?? legacyRoute(question.purpose);
}

/**
 * The route an answer was saved under, frozen with it. An answer saved before
 * routing existed has none: it followed the legacy behaviour. A later change
 * of the document never moves an answer already saved.
 */
export function attemptRoute(attempt: Pick<ArtifactAttempt, 'responseRoute' | 'delivery'>, purpose: 'practice' | 'decision'): ArtifactResponseRoute {
  return attempt.responseRoute ?? attempt.delivery?.route ?? legacyRoute(purpose);
}

/**
 * The one button under the field:
 * - `author`: « Envoyer à <auteur> », the author is known;
 * - `save`: « Enregistrer », the answer is for an author nobody recorded;
 * - `review`: « Envoyer pour relecture »;
 * - `decision`: « Enregistrer ma réponse », nothing is sent.
 */
export type PrimaryAction = 'author' | 'save' | 'review' | 'decision';

export function primaryAction(route: ArtifactResponseRoute): PrimaryAction {
  if (route.recipient === 'author') return route.target ? 'author' : 'save';
  if (route.recipient === 'review') return 'review';
  return 'decision';
}

/**
 * The page's declared activity, for the question's kind line: « Travail » or
 * « Étude ». Null when nothing was declared (a legacy document): the line
 * stays neutral, never guessed from a course or a title.
 */
export function activityOf(route: ArtifactResponseRoute): 'work' | 'study' | null {
  return route.context === 'unspecified' ? null : route.context;
}

/** The general helper (the Tutor in the side assistant) is offered where it cannot pass for the recipient. */
export const offersTutorHelp = (route: ArtifactResponseRoute) => route.recipient !== 'author';

/* ───────────── After an answer ───────────── */

/**
 * The author operation in words. `blocked` also covers « no receipt at all »:
 * the answer is saved and was not delivered. `queued` is not read;
 * `delivered` (a bridge accepted it) is not replied.
 */
export type AuthorState = 'sending' | 'blocked' | 'queued' | 'delivered' | 'replied' | 'failed' | 'uncertain';

export function authorState(delivery: ArtifactAnswerDelivery | null | undefined): AuthorState {
  if (!delivery || delivery.state === 'saved') return 'blocked';
  return delivery.state;
}

/** One review, as the card shows it: the newest completed, else the one running, else the newest failure. */
export function shownReview(reviews: ArtifactReview[]): ArtifactReview | null {
  const ordered = newestFirst(reviews);
  return ordered.find(review => review.status === 'completed') ?? ordered.find(review => review.status === 'running') ?? ordered.find(review => review.status === 'failed') ?? null;
}

export type Destination =
  | { to: 'author'; target: Creator; state: AuthorState; code: string | null; reply: string | null; delivery: ArtifactAnswerDelivery | null }
  | { to: 'review'; review: ArtifactReview | null }
  | { to: 'none' };

/** Where this answer went and how far it got, from the server's receipts only. */
export function destinationOf(attempt: ArtifactAttempt, route: ArtifactResponseRoute): Destination {
  if (route.recipient === 'author') {
    const delivery = attempt.delivery ?? null;
    const state = authorState(delivery);
    return {
      to: 'author', target: delivery?.route.target ?? route.target, state,
      code: delivery?.code ?? null,
      // Only a native turn that finished carries the author's reply.
      reply: state === 'replied' && delivery?.reply?.trim() ? delivery.reply.trim() : null,
      delivery,
    };
  }
  if (route.recipient === 'review') return { to: 'review', review: shownReview(attempt.reviews) };
  return { to: 'none' };
}

/**
 * The secondary « Demander une évaluation pour mon apprentissage » on an
 * answer to its author: offered for practice only, and only before any
 * assessment exists. It starts an assessment, not a learning record. Then it
 * shows that assessment: running, failed or completed.
 */
export type LearningOffer = { kind: 'offer' } | { kind: 'review'; review: ArtifactReview } | null;

export function learningOffer(attempt: ArtifactAttempt, route: ArtifactResponseRoute, purpose: 'practice' | 'decision'): LearningOffer {
  if (route.recipient !== 'author' || purpose !== 'practice' || !route.learningEligible) return null;
  const review = shownReview(attempt.reviews);
  return review ? { kind: 'review', review } : { kind: 'offer' };
}

/** Whether the board should read the page again soon: a review running, or an author send not settled. */
export function answerPending(attempts: ArtifactAttempt[]): boolean {
  return attempts.some(attempt => attempt.reviews.some(review => review.status === 'running')
    || attempt.delivery?.state === 'sending' || attempt.delivery?.state === 'queued');
}

/**
 * A manual send to the author is possible only when the server says so: it
 * projects `delivery.retryable` for a blocked send whose reason can change
 * (the author's conversation was open elsewhere, say) and enforces it. A
 * missing field (an older server or record) means no retry was qualified.
 * An unknown outcome is never resent.
 */
export function canSendToAuthor(destination: Destination): boolean {
  if (destination.to !== 'author' || destination.state !== 'blocked' || !destination.delivery) return false;
  return (destination.delivery as ArtifactAnswerDelivery & { retryable?: unknown }).retryable === true;
}

/** « Copier ma réponse »: one line naming the document and the question, then the saved answer. Nothing else: no draft, no reference. */
export function answerCopyText(header: string, attempt: Pick<ArtifactAttempt, 'text'>): string {
  return `${header}\n\n${attempt.text}`;
}
