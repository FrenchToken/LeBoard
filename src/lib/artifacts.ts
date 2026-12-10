import { useEffect, useSyncExternalStore } from 'react';
import type {
  ArtifactAttempt, ArtifactDetail, ArtifactDraft, ArtifactLink, ArtifactQuestion, ArtifactReview, ArtifactSummary, LearningAssistance,
} from '../../shared/artifacts';
import type { AgentSession } from '../../shared/contracts';
import { api, ApiFailure, isAbort, toFailure } from '../api';
import type { Messages } from '../i18n/en';
import { failureText } from '../i18n';
import { systemText } from '../i18n/system';
import { requestId as newIdentity } from './uuid';
import { registerPendingWrites } from './pendingWrites';

/*
 * Documents and courses, client side. Everything a learner does here is a
 * server record: drafts are versioned by the server, attempts are append-only,
 * reviews and learning records arrive from the server. The only thing kept in
 * the browser is an emergency copy of text typed but not yet acknowledged, in
 * this tab's session storage, labelled as such and removed once saved.
 */

export type ArtifactKind = ArtifactSummary['kind'];
export const ARTIFACT_KINDS: ArtifactKind[] = ['course', 'explanation', 'strategy', 'research', 'demo'];
export const ASSISTANCE: LearningAssistance[] = ['unknown', 'none', 'docs', 'hint', 'solution'];
/** A question as the reader receives it; `revision` is its semantic fingerprint when the server gives one. */
export type Question = ArtifactDetail['questions'][number];

/** A document registered with only an external address: a link, never a local copy. */
export const isLinkOnly = (artifact: ArtifactSummary) => !artifact.stored && artifact.externalUrl !== null;

export const projectLinks = (links: ArtifactLink[]) => links.filter(link => link.kind === 'project');

/**
 * The content server's address, accepted only on this machine's loopback
 * interface and over HTTP(S). Anything else is not framed.
 */
export function loopbackContent(url: string | null): string | null {
  if (!url) return null;
  let parsed: URL;
  try { parsed = new URL(url); } catch { return null; }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  if (!['127.0.0.1', 'localhost', '[::1]', '::1'].includes(parsed.hostname)) return null;
  if (parsed.username || parsed.password) return null;
  return parsed.toString();
}

/** An external source link, opened in a new tab only when it is plain HTTP(S). */
export function safeExternal(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.toString() : null;
  } catch { return null; }
}

/* ───────────── Authors ───────────── */

/** The exact board ID of a document's author: `provider:nativeId`, never shortened. */
export function creatorBoardId(creator: ArtifactSummary['creator']): string | null {
  if (!creator?.nativeId) return null;
  return creator.nativeId.startsWith(`${creator.provider}:`) ? creator.nativeId : `${creator.provider}:${creator.nativeId}`;
}

/** Whether this exact conversation registered the document: same provider, and its board ID, native ID or a recorded alias. */
export function isCreatedBy(creator: ArtifactSummary['creator'], session: AgentSession): boolean {
  const boardId = creatorBoardId(creator);
  if (!creator || !boardId || session.provider !== creator.provider) return false;
  const bare = boardId.slice(creator.provider.length + 1);
  if (session.id === boardId || session.nativeId === bare || session.identity?.nativeId === bare) return true;
  return (session.identity?.aliases ?? []).some(alias => alias === bare || alias === boardId);
}

/*
 * The registered document list, shared by small entry points (Today, an
 * agent's page): one list read, reused for a minute. Never a per-document read.
 */
let shared: { list: ArtifactSummary[] | null; at: number; failed: boolean } = { list: null, at: 0, failed: false };
let sharedReading = false;

function readShared(maxAge: number) {
  if (sharedReading || Date.now() - shared.at < maxAge) return;
  sharedReading = true;
  api.artifacts().then(
    ({ artifacts }) => { shared = { list: artifacts, at: Date.now(), failed: false }; },
    () => { shared = { ...shared, at: Date.now(), failed: true }; },
  ).finally(() => { sharedReading = false; emit(); });
}

/** The registered documents, or null while unknown (not read yet, or the read failed with nothing earlier). */
export function useRegisteredArtifacts(maxAge = 60_000): ArtifactSummary[] | null {
  useEffect(() => { readShared(maxAge); }, [maxAge]);
  return useSyncExternalStore(subscribe, () => shared.list, () => null);
}

/* ───────────── Where one question stands ───────────── */

/** The plain states of the response sequence. Never a score. */
export type ResponseState = 'none' | 'draft' | 'responded' | 'reviewing' | 'feedback' | 'review-failed' | 'recorded';

const time = (value: string | null | undefined) => (value ? Date.parse(value) || 0 : 0);
export const newestFirst = <T extends { createdAt: string }>(items: T[]) => [...items].sort((a, b) => time(b.createdAt) - time(a.createdAt));

export function attemptsFor(attempts: ArtifactAttempt[], questionId: string): ArtifactAttempt[] {
  return newestFirst(attempts.filter(attempt => attempt.questionId === questionId));
}

export function attemptState(attempt: ArtifactAttempt): Exclude<ResponseState, 'none' | 'draft'> {
  if (attempt.recorded) return 'recorded';
  const reviews = newestFirst(attempt.reviews);
  if (reviews.some(review => review.status === 'running')) return 'reviewing';
  if (reviews.some(review => review.status === 'completed')) return 'feedback';
  // The author's finished reply is feedback too (project feedback, never a verdict).
  if (attempt.delivery?.state === 'replied') return 'feedback';
  if (reviews.length && reviews.every(review => review.status === 'failed')) return 'review-failed';
  return 'responded';
}

/**
 * The question as shown now: the bundle revision on screen and, when the server
 * gives one, the question's semantic fingerprint (prompt, context, reference,
 * task…, not its title or the page's HTML and CSS).
 */
export interface CurrentQuestion { bundleRevision: string; fingerprint?: string | null }

export const currentOf = (question: Question, bundleRevision: string): CurrentQuestion => ({ bundleRevision, fingerprint: question.revision ?? null });

/**
 * Whether an attempt answered the question as it reads now. With a
 * fingerprint: the same fingerprint only, so a CSS-only bundle keeps its
 * attempts and a changed scenario does not; an attempt whose fingerprint is
 * unknown never counts. Without one: the exact bundle revision, conservatively.
 */
export function answersCurrent(attempt: ArtifactAttempt, current: CurrentQuestion): boolean {
  if (current.fingerprint) return attempt.questionRevision === current.fingerprint;
  return attempt.revision === current.bundleRevision;
}

/**
 * Where one question stands now: from attempts on this same question only
 * (`current`), and from drafts of the bundle revision shown. Older attempts stay
 * in the history; they never make a changed question read as answered or reviewed.
 */
export function questionState(questionId: string, attempts: ArtifactAttempt[], drafts: ArtifactDraft[], current?: CurrentQuestion): ResponseState {
  const mine = attemptsFor(attempts, questionId);
  const latest = (current ? mine.filter(attempt => answersCurrent(attempt, current)) : mine)[0];
  if (latest) return attemptState(latest);
  return drafts.some(draft => draft.questionId === questionId && (!current || draft.revision === current.bundleRevision) && draft.text.trim()) ? 'draft' : 'none';
}

/* ───────────── Unknown outcomes ───────────── */

export function isUnknownOutcome(failure: ApiFailure): boolean {
  return failure.status === 0 || failure.status >= 500 || failure.code === 'TIMEOUT' || failure.code === 'NETWORK';
}

/* ───────────── Why something didn't happen ───────────── */

export type FailureContext = 'draft' | 'answer' | 'review' | 'record' | 'deliver';
type FailureKey = keyof Messages['artifacts']['failures']['reasons'];

/** Server codes, by what they mean for you. Several spellings map to one explanation; none is shown raw. */
const REASONS: Record<string, FailureKey> = {
  DRAFT_TOO_LARGE: 'tooLarge', ARTIFACT_DRAFT_TOO_LARGE: 'tooLarge', TEXT_TOO_LARGE: 'tooLarge', ANSWER_TOO_LARGE: 'tooLarge',
  DRAFT_CONFLICT: 'staleDraft', STALE_DRAFT: 'staleDraft', DRAFT_STALE: 'staleDraft', DRAFT_VERSION_CONFLICT: 'staleDraft',
  ARTIFACT_DRAFT_CONFLICT: 'staleDraft', ARTIFACT_DRAFT_STALE: 'staleDraft', DRAFT_VERSION_MISMATCH: 'staleDraft',
  STALE_REVISION: 'staleRevision', REVISION_CHANGED: 'staleRevision', ARTIFACT_REVISION_STALE: 'staleRevision', REVISION_NOT_FOUND: 'staleRevision',
  EMPTY_ANSWER: 'empty', EMPTY_DRAFT: 'empty',
  REVIEWER_UNAVAILABLE: 'reviewerUnavailable', REVIEW_UNAVAILABLE: 'reviewerUnavailable', PROVIDER_UNAVAILABLE: 'reviewerUnavailable',
  ARTIFACT_REVIEWER_UNAVAILABLE: 'reviewerUnavailable', COMPANION_PROVIDER_UNAVAILABLE: 'reviewerUnavailable',
  REVIEW_RUNNING: 'reviewRunning', REVIEW_IN_PROGRESS: 'reviewRunning', REVIEW_PENDING: 'reviewRunning',
  REVIEW_NOT_COMPLETED: 'reviewIncomplete', REVIEW_NOT_COMPLETE: 'reviewIncomplete', REVIEW_FAILED: 'reviewIncomplete',
  REVIEW_UNGRADED: 'ungraded', UNGRADED_REVIEW: 'ungraded', ARTIFACT_REVIEW_UNGRADED: 'ungraded', REVIEW_NOT_GRADED: 'ungraded',
  REVIEW_CONFLICT: 'disagree', REVIEWS_DISAGREE: 'disagree', REVIEW_DISAGREEMENT: 'disagree', CONFLICTING_REVIEWS: 'disagree',
  ARTIFACT_REVIEW_CONFLICT: 'disagree', REVIEW_CONTESTED: 'disagree',
  LEARNING_UNAVAILABLE: 'learningUnavailable', LEARNING_FILE_UNAVAILABLE: 'learningUnavailable', LEARNING_SOURCE_UNAVAILABLE: 'learningUnavailable',
  LEARNING_REPOSITORY_UNAVAILABLE: 'learningUnavailable', LEARNING_WRITE_FAILED: 'learningUnavailable', EVIDENCE_UNAVAILABLE: 'learningUnavailable',
  EVIDENCE_WRITE_FAILED: 'learningUnavailable',
  ALREADY_RECORDED: 'alreadyRecorded', ATTEMPT_ALREADY_RECORDED: 'alreadyRecorded',
  DECISION_NOT_EVIDENCE: 'decision', DECISION_NOT_RECORDABLE: 'decision',
  ARTIFACT_NOT_FOUND: 'missing', ATTEMPT_NOT_FOUND: 'missing', QUESTION_NOT_FOUND: 'missing', REVIEW_NOT_FOUND: 'missing',
  // The backend's own codes.
  ARTIFACT_REVIEW_REQUIRED: 'reviewIncomplete',
  ARTIFACT_REVIEWS_DISAGREE: 'disagree',
  ARTIFACT_REVIEW_ALREADY_RECORDED: 'alreadyRecorded',
  ARTIFACT_DECISION_NOT_EVIDENCE: 'decision',
  LEARNING_RECORD_FAILED: 'learningUnavailable', LEARNING_RECORD_UNAVAILABLE: 'learningUnavailable', LEARNING_RECORD_TIMEOUT: 'learningUnavailable',
  ARTIFACT_ATTEMPT_NOT_FOUND: 'missing', ARTIFACT_QUESTION_NOT_FOUND: 'missing',
  // Routing (docs/question-routing.md).
  ARTIFACT_REVIEW_INTENT_REQUIRED: 'authorAnswer',
  ARTIFACT_NOT_AUTHOR_RESPONSE: 'notAuthor',
  // Aids (docs/artifacts.md): try first.
  ARTIFACT_AID_ATTEMPT_REQUIRED: 'attemptFirst',
};

/** Conflicts whose meaning depends on the action: worded like any 409 for that action, never as a changed revision it may not be. */
const ACTION_CONFLICTS = new Set(['ARTIFACT_OPERATION_CONFLICT']);
const CONFLICT_BY_CONTEXT: Record<FailureContext, FailureKey> = { draft: 'staleDraft', answer: 'staleDraft', review: 'reviewRunning', record: 'recordRefused', deliver: 'deliverConflict' };

const MACHINE = /^[A-Z][A-Z0-9_]+$/;

/**
 * One sentence saying why, in the interface language, and what you can do;
 * the server's code only as a technical detail. An unknown code falls back to
 * what its status means for this kind of action, never to the code itself.
 */
export function artifactFailure(failure: ApiFailure, t: Messages, context: FailureContext): { text: string; technical: string | null } {
  const R = t.artifacts.failures.reasons;
  const message = failure.fromServer ? failure.message.trim() : '';
  const known = REASONS[failure.code] ?? (MACHINE.test(message) ? REASONS[message] : undefined);
  const technical = failure.code && !['NETWORK', 'TIMEOUT', 'INVALID_RESPONSE'].includes(failure.code)
    ? `${failure.code}${failure.status ? ` · HTTP ${failure.status}` : ''}` : null;
  if (known) return { text: R[known], technical };
  if (ACTION_CONFLICTS.has(failure.code) || ACTION_CONFLICTS.has(message)) return { text: R[CONFLICT_BY_CONTEXT[context]], technical };
  if (failure.status === 0 || failure.code === 'NETWORK' || failure.code === 'TIMEOUT') return { text: failureText(failure, t), technical };
  if (failure.status === 404) return { text: R.missing, technical };
  if (failure.status === 409) return { text: R[CONFLICT_BY_CONTEXT[context]], technical };
  if (failure.status === 413) return { text: R.tooLarge, technical };
  if (failure.status === 503 || failure.status === 502) {
    return { text: context === 'review' ? R.reviewerUnavailable : context === 'record' ? R.learningUnavailable : failureText(failure, t), technical };
  }
  // A server sentence (not a bare code) is shown as written; a bare code never is.
  if (message && !MACHINE.test(message)) return { text: failureText(failure, t), technical };
  return { text: t.artifacts.failures.generic[context], technical };
}

/** A failed review's own error, which may be a bare code: mapped like any failure, a sentence kept as written. */
export function reviewErrorText(error: string, t: Messages): { text: string; technical: string | null } {
  if (MACHINE.test(error)) return artifactFailure(new ApiFailure(error, error, 0, true), t, 'review');
  return { text: systemText(error, t.locale) ?? error, technical: null };
}

/* ───────────── Versioned drafts ───────────── */

/**
 * One draft per document, revision and question, held here so that leaving
 * the page or switching questions never drops what you typed: a save in
 * flight finishes, a pending one is flushed on the way out.
 *
 * - `clean`: what you see is the server's saved version.
 * - `dirty`: typed since; saved shortly after you pause.
 * - `saving`: one write in flight, against the version it was typed on.
 * - `uncertain`: no answer; the same write (same identity, same text) is retried.
 * - `conflict`: another tab saved first. Your text stays on screen; nothing is overwritten until you choose.
 * - `error`: refused for another reason; your text stays and can be saved again.
 */
export type DraftStatus = 'clean' | 'dirty' | 'saving' | 'uncertain' | 'conflict' | 'error';
export type DraftSource = 'board' | 'page';

export interface DraftEntry {
  key: string;
  artifactId: string;
  revision: string;
  questionId: string;
  text: string;
  base: { version: number; text: string; savedAt: string | null };
  status: DraftStatus;
  inflight: { requestId: string; text: string; expectedVersion: number; source: DraftSource } | null;
  failure: ApiFailure | null;
  /** Where the unsaved text was last typed: the board's own editor, or a bridge-aware page. Null when clean. */
  editedBy: DraftSource | null;
  /**
   * The newest saved version that did not come from the page: a page draft is
   * accepted only once the page has been told of it, so it never overwrites
   * text written here or in another tab that it has not seen.
   */
  foreignVersion: number;
  /** The version another tab saved, once read. */
  theirs: ArtifactDraft | null;
  /** Your text, set aside when you loaded theirs. */
  kept: string | null;
  /** An emergency copy this tab kept from before a reload, not yet saved. */
  recovered: { text: string; at: string } | null;
}

/** The server's draft limit, in characters: the editor, the bridge and every save hold to it. */
export const DRAFT_MAX = 16_000;
const tooLarge = () => new ApiFailure('Draft longer than the server accepts.', 'DRAFT_TOO_LARGE', 413);

const COPY_PREFIX = 'master-board:artifact-draft-copy:';
const SAVE_DELAY = 900;
const RETRY_DELAYS = [1500, 4000, 10000];

const entries = new Map<string, DraftEntry>();
const timers = new Map<string, number>();
const retries = new Map<string, number>();
const listeners = new Set<() => void>();
/** Called when a conflict needs the server's version read again. */
const conflictReaders = new Map<string, () => void>();

export const draftKey = (artifactId: string, revision: string, questionId: string) => JSON.stringify([artifactId, revision, questionId]);

function emit() { listeners.forEach(listener => listener()); }
function subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; }

function put(key: string, patch: Partial<DraftEntry>) {
  const current = entries.get(key);
  if (!current) return;
  entries.set(key, { ...current, ...patch });
  emit();
}

function readCopy(key: string): { text: string; at: string } | null {
  try {
    const raw = sessionStorage.getItem(COPY_PREFIX + key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { text?: unknown; at?: unknown };
    return typeof parsed.text === 'string' && typeof parsed.at === 'string' ? { text: parsed.text, at: parsed.at } : null;
  } catch { return null; }
}
function writeCopy(key: string, text: string) {
  try { sessionStorage.setItem(COPY_PREFIX + key, JSON.stringify({ text, at: new Date().toISOString() })); } catch { /* In-memory only. */ }
}
function clearCopy(key: string) {
  try { sessionStorage.removeItem(COPY_PREFIX + key); } catch { /* In-memory only. */ }
}

/** Created on first read from the server's draft, if any; never emits while rendering. */
function entryFor(artifactId: string, revision: string, questionId: string, server: ArtifactDraft | undefined): DraftEntry {
  const key = draftKey(artifactId, revision, questionId);
  const known = entries.get(key);
  if (known) return known;
  const base = server ? { version: server.version, text: server.text, savedAt: server.savedAt } : { version: 0, text: '', savedAt: null };
  const copy = readCopy(key);
  const entry: DraftEntry = {
    key, artifactId, revision, questionId, text: base.text, base, status: 'clean', inflight: null, failure: null, theirs: null, kept: null,
    editedBy: null, foreignVersion: base.version,
    recovered: copy && copy.text !== base.text && copy.text.trim() ? copy : null,
  };
  if (copy && !entry.recovered) clearCopy(key);
  entries.set(key, entry);
  return entry;
}

/** A newer server version, read by polling or after a conflict. Never replaces text you typed. */
function syncServer(key: string, server: ArtifactDraft | undefined) {
  const entry = entries.get(key);
  if (!entry || !server || server.version <= entry.base.version) return;
  // Our own uncertain write, which did land.
  if (entry.inflight && server.text === entry.inflight.text && entry.status === 'uncertain') {
    window.clearTimeout(retries.get(key));
    const status: DraftStatus = entry.text === server.text ? 'clean' : 'dirty';
    put(key, {
      base: { version: server.version, text: server.text, savedAt: server.savedAt }, inflight: null, failure: null, status,
      foreignVersion: entry.inflight.source === 'page' ? entry.foreignVersion : server.version, editedBy: status === 'clean' ? null : entry.editedBy,
    });
    if (status === 'clean') clearCopy(key); else schedule(key);
    return;
  }
  if (entry.status === 'saving') return;
  if (entry.status === 'clean' && entry.text === entry.base.text) {
    put(key, { base: { version: server.version, text: server.text, savedAt: server.savedAt }, text: server.text, theirs: null, foreignVersion: server.version, editedBy: null });
    return;
  }
  if (server.text === entry.text) {
    put(key, { base: { version: server.version, text: server.text, savedAt: server.savedAt }, status: 'clean', theirs: null, failure: null, foreignVersion: server.version, editedBy: null });
    clearCopy(key);
    return;
  }
  window.clearTimeout(timers.get(key));
  put(key, { status: 'conflict', theirs: server });
}

function schedule(key: string, delay = SAVE_DELAY) {
  window.clearTimeout(timers.get(key));
  timers.set(key, window.setTimeout(() => { void saveDraft(key); }, delay));
}

export function editDraft(key: string, text: string, source: DraftSource = 'board') {
  const entry = entries.get(key);
  if (!entry) return;
  const blocked = entry.status === 'conflict' || entry.status === 'uncertain' || entry.status === 'saving';
  const status: DraftStatus = blocked ? entry.status : text === entry.base.text ? 'clean' : 'dirty';
  put(key, { text, status, failure: status === 'dirty' || status === 'clean' ? null : entry.failure, editedBy: text === entry.base.text && !blocked ? null : source });
  if (text === entry.base.text) clearCopy(key); else writeCopy(key, text);
  if (status === 'dirty') schedule(key);
}

// Leaving a page saves answer drafts that are waiting or on their way. A draft that cannot be saved (a conflict, an
// uncertain write, an error) does not hold the page: these entries outlive a client navigation, and this tab's
// emergency copy brings the text back after a reload. Only a draft without that copy holds a reload.
const unsaved = (entry: DraftEntry) => entry.text !== entry.base.text || entry.inflight !== null;
const keptInCopy = (entry: DraftEntry) => readCopy(entry.key)?.text === entry.text;
registerPendingWrites({
  dirty: () => [...entries.values()].some(entry => entry.status === 'dirty' || entry.status === 'saving'),
  flush: async () => {
    const after = await Promise.all([...entries.values()].filter(unsaved).map(entry => flushDraft(entry.key)));
    return after.every(entry => !entry || !unsaved(entry) || keptInCopy(entry));
  },
});

/** Saves now: on leaving the page, switching questions, or before sending. Resolves once nothing is pending. */
export async function flushDraft(key: string): Promise<DraftEntry | null> {
  window.clearTimeout(timers.get(key));
  await saveDraft(key);
  return entries.get(key) ?? null;
}

const pending = new Map<string, Promise<void>>();

async function saveDraft(key: string): Promise<void> {
  const running = pending.get(key);
  if (running) { await running; return; }
  const entry = entries.get(key);
  if (!entry || entry.status === 'conflict' || entry.status === 'uncertain' || entry.inflight) return;
  if (entry.text === entry.base.text) { if (entry.status !== 'clean') put(key, { status: 'clean' }); return; }
  // Never sent, never cut: the text stays (and in this tab's emergency copy) until it is shortened.
  if (entry.text.length > DRAFT_MAX) { put(key, { status: 'error', failure: tooLarge() }); return; }
  const inflight = { requestId: newIdentity(), text: entry.text, expectedVersion: entry.base.version, source: entry.editedBy ?? 'board' };
  await deliverDraft(key, inflight);
}

function deliverDraft(key: string, inflight: NonNullable<DraftEntry['inflight']>): Promise<void> {
  const run = (async () => {
    const entry = entries.get(key);
    if (!entry) return;
    put(key, { inflight, status: 'saving', failure: null });
    try {
      const saved = await api.artifactDraft(entry.artifactId, {
        questionId: entry.questionId, revision: entry.revision, expectedVersion: inflight.expectedVersion, text: inflight.text, requestId: inflight.requestId,
      });
      retries.delete(key);
      const current = entries.get(key)!;
      const status: DraftStatus = current.text === inflight.text ? 'clean' : 'dirty';
      put(key, {
        base: { version: saved.version, text: inflight.text, savedAt: saved.savedAt }, inflight: null, status, failure: null, theirs: null,
        foreignVersion: inflight.source === 'page' ? current.foreignVersion : saved.version, editedBy: status === 'clean' ? null : current.editedBy,
      });
      if (status === 'clean') clearCopy(key); else schedule(key);
    } catch (error) {
      if (isAbort(error)) return;
      const failure = toFailure(error);
      if (failure.status === 409) {
        put(key, { inflight: null, status: 'conflict', failure });
        conflictReaders.get(key)?.();
      } else if (isUnknownOutcome(failure)) {
        const tries = retries.get(key) ?? 0;
        put(key, { status: 'uncertain', failure });
        if (tries < RETRY_DELAYS.length) {
          retries.set(key, tries + 1);
          window.setTimeout(() => { void retryDraft(key); }, RETRY_DELAYS[tries]);
        }
      } else {
        put(key, { inflight: null, status: 'error', failure });
      }
    }
  })();
  pending.set(key, run);
  return run.finally(() => { pending.delete(key); });
}

/** The same write again, unchanged, after an unknown outcome. */
export function retryDraft(key: string): Promise<void> {
  const entry = entries.get(key);
  if (!entry || entry.status !== 'uncertain' || !entry.inflight || pending.has(key)) return Promise.resolve();
  return deliverDraft(key, entry.inflight);
}

/** A refused save: try again with a new identity, against the version shown. */
export function saveAgain(key: string) {
  const entry = entries.get(key);
  if (!entry || entry.status !== 'error') return;
  put(key, { status: 'dirty', failure: null });
  void saveDraft(key);
}

/** Conflict: show the version another tab saved; your text is set aside, copyable, and can be put back. */
export function loadTheirs(key: string) {
  const entry = entries.get(key);
  if (!entry?.theirs) return;
  const theirs = entry.theirs;
  put(key, {
    kept: entry.text !== theirs.text && entry.text.trim() ? entry.text : null,
    text: theirs.text, base: { version: theirs.version, text: theirs.text, savedAt: theirs.savedAt }, theirs: null, status: 'clean', failure: null,
    foreignVersion: theirs.version, editedBy: null,
  });
  clearCopy(key);
}

/** Conflict: your choice to save your text as the next version, over the one another tab saved. */
export function keepMine(key: string) {
  const entry = entries.get(key);
  if (!entry?.theirs) return;
  const theirs = entry.theirs;
  put(key, {
    base: { version: theirs.version, text: theirs.text, savedAt: theirs.savedAt }, theirs: null, status: entry.text === theirs.text ? 'clean' : 'dirty', failure: null,
    foreignVersion: theirs.version, editedBy: entry.text === theirs.text ? null : 'board',
  });
  void saveDraft(key);
}

/*
 * A draft written in a bridge-aware page. It joins the same versioned draft
 * as the board's editor, and is held (not applied) when applying it could
 * replace text the page has not seen: unsaved typing in the board's editor,
 * an unresolved conflict, or a version saved elsewhere since the page last
 * heard. The page keeps its text; its receipt says what the board holds.
 */
export function acceptPageDraft(artifactId: string, revision: string, questionId: string, server: ArtifactDraft | undefined, text: string, baseVersion: number): 'accepted' | 'held' {
  guardUnload();
  if (text.length > DRAFT_MAX) return 'held';
  const entry = entryFor(artifactId, revision, questionId, server);
  if (entry.status === 'conflict' || entry.recovered) return 'held';
  if (entry.editedBy === 'board' && entry.status !== 'clean') return 'held';
  if (baseVersion < entry.foreignVersion) return 'held';
  if (text === entry.text) return 'accepted';
  editDraft(entry.key, text, 'page');
  return 'accepted';
}

export const subscribeDrafts = (listener: () => void) => subscribe(listener);
/** A newer server draft for an entry that exists, whether or not its question is on screen. */
export const syncDraft = (key: string, server: ArtifactDraft | undefined) => syncServer(key, server);
export const peekDraft = (key: string): DraftEntry | null => entries.get(key) ?? null;

/** Puts the text you set aside back into the editor; it is saved like any edit. */
export function restoreKept(key: string) {
  const entry = entries.get(key);
  if (!entry?.kept) return;
  const text = entry.kept;
  put(key, { kept: null });
  editDraft(key, text);
}

export function dropKept(key: string) { put(key, { kept: null }); }

/** The emergency copy from before a reload: put back into the editor (and saved), or discarded. */
export function resolveRecovered(key: string, use: boolean) {
  const entry = entries.get(key);
  if (!entry?.recovered) return;
  const text = entry.recovered.text;
  put(key, { recovered: null });
  if (use) editDraft(key, text); else clearCopy(key);
}

const hasUnsaved = () => [...entries.values()].some(entry => entry.status !== 'clean');

let unloadGuard = false;
function guardUnload() {
  if (unloadGuard) return;
  unloadGuard = true;
  window.addEventListener('beforeunload', event => {
    if (!hasUnsaved()) return;
    // Starts the pending saves; the emergency copy covers the rest.
    for (const entry of entries.values()) if (entry.status === 'dirty') void saveDraft(entry.key);
    event.preventDefault();
  });
}

/**
 * The draft for one question of the revision shown. `server` is the draft the
 * last read returned; `onConflict` reads the document again.
 */
export function useArtifactDraft(artifactId: string, revision: string, questionId: string, server: ArtifactDraft | undefined, onConflict: () => void): DraftEntry {
  const key = draftKey(artifactId, revision, questionId);
  const entry = useSyncExternalStore(subscribe, () => entryFor(artifactId, revision, questionId, server), () => entryFor(artifactId, revision, questionId, server));
  useEffect(() => { guardUnload(); }, []);
  useEffect(() => { syncServer(key, server); }, [key, server]);
  useEffect(() => {
    conflictReaders.set(key, onConflict);
    return () => { if (conflictReaders.get(key) === onConflict) conflictReaders.delete(key); };
  }, [key, onConflict]);
  // Leaving the question or the page saves what is pending.
  useEffect(() => () => { void flushDraft(key); }, [key]);
  return entry;
}

/* ───────────── One-shot operations: answer, review, record ───────────── */

/**
 * Each send has one identity, written to this tab's session storage before it
 * leaves. No answer: `uncertain`, retried only with the same identity and the
 * same input. Refused: `refused`, and the next try gets a new identity. A
 * reload brings an in-flight operation back as `uncertain`; nothing is resent
 * until you ask.
 */
export interface Operation<I> { key: string; input: I; phase: 'sending' | 'uncertain' | 'refused'; failure: ApiFailure | null }

const OP_PREFIX = 'master-board:artifact-op:';
const ops = new Map<string, Operation<unknown> | null>();

function loadOp(key: string): Operation<unknown> | null {
  if (ops.has(key)) return ops.get(key) ?? null;
  let value: Operation<unknown> | null = null;
  try {
    const raw = sessionStorage.getItem(OP_PREFIX + key);
    if (raw) {
      const parsed = JSON.parse(raw) as { input?: { requestId?: unknown } };
      if (parsed.input && typeof parsed.input.requestId === 'string') value = { key, input: parsed.input, phase: 'uncertain', failure: null };
    }
  } catch { value = null; }
  ops.set(key, value);
  return value;
}

function putOp(key: string, op: Operation<unknown> | null) {
  ops.set(key, op);
  try {
    if (op && op.phase !== 'refused') sessionStorage.setItem(OP_PREFIX + key, JSON.stringify({ input: op.input }));
    else sessionStorage.removeItem(OP_PREFIX + key);
  } catch { /* In-memory only. */ }
  emit();
}

export function useOperation<I>(key: string): Operation<I> | null {
  return useSyncExternalStore(subscribe, () => loadOp(key), () => null) as Operation<I> | null;
}

export async function runOperation<I extends { requestId: string }, R>(key: string, input: I, call: (input: I) => Promise<R>): Promise<R | null> {
  const previous = loadOp(key);
  if (previous && previous.phase !== 'refused') return null;
  return deliverOp(key, Object.freeze({ ...input }), call);
}

/** After an unknown outcome: the same identity, the same input. */
export async function retryOperation<I extends { requestId: string }, R>(key: string, call: (input: I) => Promise<R>): Promise<R | null> {
  const previous = loadOp(key);
  if (!previous || previous.phase !== 'uncertain') return null;
  return deliverOp(key, previous.input as I, call);
}

export function dismissOperation(key: string) {
  const op = loadOp(key);
  if (op && op.phase !== 'sending') putOp(key, null);
}

async function deliverOp<I, R>(key: string, input: I, call: (input: I) => Promise<R>): Promise<R | null> {
  putOp(key, { key, input, phase: 'sending', failure: null });
  try {
    const result = await call(input);
    putOp(key, null);
    return result;
  } catch (error) {
    const failure = toFailure(error);
    putOp(key, { key, input, phase: isAbort(error) || isUnknownOutcome(failure) ? 'uncertain' : 'refused', failure });
    return null;
  }
}

export const answerOpKey = (artifactId: string, revision: string, questionId: string) => `answer:${draftKey(artifactId, revision, questionId)}`;
export const reviewOpKey = (attemptId: string) => `review:${attemptId}`;
export const deliverOpKey = (attemptId: string) => `deliver:${attemptId}`;
export const recordOpKey = (attemptId: string, reviewId: string) => `record:${attemptId}:${reviewId}`;

export type AnswerInput = { questionId: string; revision: string; draftVersion: number; text: string; assistance: LearningAssistance; requestId: string };
/**
 * An explicit review request. No provider: the server's default reviewer, named
 * later by the review itself. `intent: 'assessment'` asks for a learning
 * assessment of an answer that went to its author.
 */
export type ReviewInput = { attemptId: string; requestId: string; intent?: 'assessment' };
export type DeliverInput = { attemptId: string; requestId: string };

/* ───────────── The question card's network actions ───────────── */

/*
 * Each one is a single call, on your explicit action only. Saving an answer
 * asks for nothing else: the server sends it where the question says
 * (docs/question-routing.md). A review is never requested after a save.
 */

/** Saves your answer, exactly as displayed. After an unknown outcome, the same identity and input. */
export function submitAnswer(artifactId: string, input: AnswerInput): Promise<ArtifactAttempt | null> {
  const key = answerOpKey(artifactId, input.revision, input.questionId);
  return runOperation(key, input, value => api.artifactAttempt(artifactId, value));
}
export function retryAnswer(artifactId: string, revision: string, questionId: string): Promise<ArtifactAttempt | null> {
  return retryOperation<AnswerInput, ArtifactAttempt>(answerOpKey(artifactId, revision, questionId), value => api.artifactAttempt(artifactId, value));
}

const reviewOf = (artifactId: string) => (input: ReviewInput) => api.artifactReview(artifactId, input);

/**
 * « Demander une évaluation pour mon apprentissage »: a separate learning assessment of
 * an answer that went to its author. No provider: the server's default
 * reviewer, which the review then names.
 */
export function requestAssessment(artifactId: string, attemptId: string): Promise<ArtifactReview | null> {
  const key = reviewOpKey(attemptId);
  if (loadOp(key)?.phase === 'uncertain') return retryOperation(key, reviewOf(artifactId));
  return runOperation(key, { attemptId, requestId: newIdentity(), intent: 'assessment' } satisfies ReviewInput, reviewOf(artifactId));
}

/** « Envoyer pour relecture » on a study answer whose review never started or failed. No provider, no intent. */
export function requestStudyReview(artifactId: string, attemptId: string): Promise<ArtifactReview | null> {
  const key = reviewOpKey(attemptId);
  if (loadOp(key)?.phase === 'uncertain') return retryOperation(key, reviewOf(artifactId));
  return runOperation(key, { attemptId, requestId: newIdentity() } satisfies ReviewInput, reviewOf(artifactId));
}

/** Sends a saved answer that was not delivered to its author. The server keeps one send per answer. */
export function sendToAuthor(artifactId: string, attemptId: string): Promise<ArtifactAttempt | null> {
  const key = deliverOpKey(attemptId);
  const call = (input: DeliverInput) => api.artifactDeliver(artifactId, input);
  if (loadOp(key)?.phase === 'uncertain') return retryOperation(key, call);
  return runOperation(key, { attemptId, requestId: newIdentity() }, call);
}
export type RecordInput = { attemptId: string; reviewId: string; requestId: string };

/* ───────────── Question titles, for course pages ───────────── */

/*
 * A course names its next questions and your attempts by ID only. Their
 * titles come from each document's own detail, read once per page load and
 * shared; until then (or when it fails) the ID is shown, never a guess.
 */
type Titles = { status: 'loading' | 'ready' | 'failed'; questions: Map<string, Question> };
const titleCache = new Map<string, Titles>();

function readTitles(artifactId: string) {
  if (titleCache.has(artifactId)) return;
  titleCache.set(artifactId, { status: 'loading', questions: new Map() });
  api.artifact(artifactId).then(
    detail => { titleCache.set(artifactId, { status: 'ready', questions: new Map(detail.questions.map(question => [question.id, question])) }); emit(); },
    () => { titleCache.set(artifactId, { status: 'failed', questions: new Map() }); emit(); },
  );
}

export function useQuestion(artifactId: string, questionId: string): { question: Question | null; status: Titles['status'] } {
  useEffect(() => { readTitles(artifactId); }, [artifactId]);
  const entry = useSyncExternalStore(subscribe, () => titleCache.get(artifactId) ?? null, () => null);
  return { question: entry?.questions.get(questionId) ?? null, status: entry?.status ?? 'loading' };
}

/* ───────────── Reading ───────────── */

/** The detail of one revision; later reads stay on that revision. */
export const detailKey = (id: string, revision: string | null) => JSON.stringify([id, revision]);
export const readDetail = (key: string, signal: AbortSignal): Promise<ArtifactDetail> => {
  const [id, revision] = JSON.parse(key) as [string, string | null];
  return api.artifact(id, revision, signal);
};
