import { coursePractice } from './inboxCards';
import { focusQueue, projectInboxQueue, readInboxFocus, type InboxFocusValue, type InboxQueue } from '../../shared/inbox-queues';
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { tabOf } from '../../shared/attention';
import type {
  AnswerInput, AnswerRoute, AnswerRouteKind, AttentionSnapshot, InboxTab, InputRequest, InputSource, QuestionBlock, QuestionDocument,
} from '../../shared/attention';
import type { AgentSession } from '../../shared/contracts';
import type { Messages } from '../i18n/en';
import { failureText } from '../i18n';
import { systemText } from '../i18n/system';
import { api, ApiFailure, isAbort, onApiMutation, toFailure, type RequestActionReceipt } from '../api';
import { useWorkspace } from '../state/workspace';
import { useVisibleInterval } from './hooks';
import { toDate } from './format';
import { requestId as newIdentity } from './uuid';
import { decisionRows } from './cardGroups';
import { linkedReaders } from './pageQuestions';
import { onReaderChange, readerChanged } from './readerChanges';

/*
 * Explicit input requests: what an agent asked, where an answer would go,
 * and what was saved. Nothing here is inferred from activity: a later turn,
 * a quiet process or a closed terminal never opens or closes a question.
 * Only `closed` (from the source or from you) and `answer` change its state.
 */

export type { InboxTab };
export type InboxListTab = InboxTab | 'undelivered';
export const INBOX_TABS: InboxListTab[] = ['owe', 'undelivered', 'answered', 'closed', 'deleted'];

/** A known, structured question document. Anything else falls back to the plain text, which always works. */
export function documentOf(request: InputRequest): QuestionDocument | null {
  const doc = request.document;
  if (!doc || typeof doc !== 'object') return null;
  if (doc.schema !== 'board.question/1') return null;
  if (!['choose', 'open', 'predict'].includes(doc.format) || !['decision', 'practice'].includes(doc.purpose)) return null;
  if (typeof doc.title !== 'string' || typeof doc.ask !== 'string' || !doc.accepts || typeof doc.accepts !== 'object') return null;
  return doc;
}

/** The activity the author declared: work or study. Undeclared stays null, never guessed; the asker is unchanged either way. */
export function activityOf(request: InputRequest): 'work' | 'study' | null {
  const value = documentOf(request)?.activityContext;
  return value === 'work' || value === 'study' ? value : null;
}

export const isPractice = (request: InputRequest) => documentOf(request)?.purpose === 'practice';
export const isReported = (request: InputRequest) => request.origin === 'reported';
/** A card that only your next chat message closed: not an answer, so you can still close it yourself. */
export { isInferredClosure } from '../../shared/attention';
export const isPermission = (request: InputRequest) => request.kind === 'permission';

/** Hidden on this board by you, reversibly. Nothing was answered and the source may still be waiting. */
export const isDeleted = (request: InputRequest) => Boolean(request.disposition?.deletedAt);
/** You said no: closed as refused. Never an answer, never an approval. */
export const isRefused = (request: InputRequest) => request.closed?.by === 'user-refused';

/**
 * A card you deleted sits in Deleted until restored, whatever else is true of it.
 * Otherwise an answer saved by the board, or a chat answer its agent linked, places a question in Answered, whatever the source says next; closure alone places it in Closed.
 */
export { tabOf };

/** Within “You owe”: live requests first, then learning checks, then decisions an agent only reported in its text. */
export type OweGroup = 'requests' | 'practice' | 'reported';
export { INBOX_QUEUES, focusQueue, partitionInboxQueues, projectInboxQueue, type InboxQueue, type ProjectedCardState } from '../../shared/inbox-queues';

/**
 * Lot 3: which cards the Inbox lists. « Practice » (`?group=practice`, kept for bookmarks) lists the course practice
 * only. The main list holds both queues, Tutor practice included in « Decide & Learn »; a focus chip keeps one queue.
 */
export function queueScope(request: InputRequest, practice: boolean, focus: InboxFilters['focus']): boolean {
  if (practice) return coursePractice(request);
  const queue = focusQueue(focus);
  return !queue || projectInboxQueue(request).queue === queue;
}

/** A learning decision keeps the agent's view sealed until he answers. */
export const hidesRecommendation = (request: InputRequest) => projectInboxQueue(request).learning;

export const queueWords = (fr: boolean): Record<InboxQueue | 'all', string> => fr
  ? { all: 'Tout', blocking: 'Bloquant', async: 'À décider & Apprendre' }
  : { all: 'All', blocking: 'Blocking', async: 'Decide & Learn' };

export function oweGroupOf(request: InputRequest): OweGroup {
  if (isReported(request)) return 'reported';
  // An agent that waits for him is never optional, whatever kind of question it asks.
  if (coursePractice(request)) return 'practice';
  return 'requests';
}

export interface AttentionCounts { owe: number; practice: number; reported: number; answered: number; closed: number; deleted: number }

/** Live requests count as `owe`; the other groups keep their own count. */
const countKey = (group: OweGroup): keyof AttentionCounts => (group === 'requests' ? 'owe' : group);

export function countAttention(requests: InputRequest[]): AttentionCounts {
  const counts: AttentionCounts = { owe: 0, practice: 0, reported: 0, answered: 0, closed: 0, deleted: 0 };
  for (const request of requests) {
    const tab = tabOf(request);
    counts[tab === 'owe' ? countKey(oweGroupOf(request)) : tab] += 1;
  }
  return counts;
}

/** Open questions per asking session, counted apart so a badge never mixes them. */
export function openBySession(requests: InputRequest[]): Map<string, AttentionCounts> {
  const out = new Map<string, AttentionCounts>();
  for (const request of requests) {
    if (tabOf(request) !== 'owe') continue;
    const id = request.asker.sessionId;
    const entry = out.get(id) ?? { owe: 0, practice: 0, reported: 0, answered: 0, closed: 0, deleted: 0 };
    entry[countKey(oweGroupOf(request))] += 1;
    out.set(id, entry);
  }
  return out;
}

export const byAsked = (a: InputRequest, b: InputRequest) =>
  (toDate(a.askedAt)?.getTime() ?? 0) - (toDate(b.askedAt)?.getTime() ?? 0) || a.id.localeCompare(b.id);

/** The most recent event of a request: its answer, its closure, or the question itself. */
export function settledAt(request: InputRequest): string {
  return request.answer?.savedAt ?? request.closed?.at ?? request.askedAt;
}

/* ───────────── Routes ───────────── */

const ROUTE_PREFERENCE: AnswerRouteKind[] = ['tool-response', 'bridge', 'via-parent'];

/**
 * Routes the board may use from here, best first. Permissions are answered in
 * the native app only, whatever a route claims: there is no approve button.
 */
export function answerRoutes(request: InputRequest): AnswerRoute[] {
  if (isPermission(request) || request.closed || request.answer) return [];
  return ROUTE_PREFERENCE.flatMap(kind => request.routes.filter(route => route.kind === kind && route.available));
}

/** The same decisions in the sidebar, You owe and Today. Practice and native-only requests have separate counts. */
export const owedRows = (requests: InputRequest[]) => decisionRows(requests.filter(request =>
  tabOf(request) === 'owe' && oweGroupOf(request) === 'requests' && answerRoutes(request).length > 0));

/** Why the board cannot answer, from the source's own words when it gave any. */
export function nativeOnlyReason(request: InputRequest, t: Messages): string {
  if (isPermission(request)) return t.attention.native.permission;
  const native = request.routes.find(route => route.kind === 'native-only');
  const off = request.routes.find(route => route.kind !== 'native-only' && !route.available && route.reason);
  return systemText(native?.reason ?? off?.reason ?? null, t.locale) ?? t.attention.native.noRoute;
}

/* ───────────── Density ───────────── */

export type Density = 'inline' | 'popup' | 'full';

/** Density follows the content: a short plain question answers in place, traces and code need the full page. */
export function densityOf(request: InputRequest): Density {
  if (linkedReaders(request).length) return 'full';
  const doc = documentOf(request);
  if (doc) {
    if (doc.decision || doc.content?.length) return 'full';
    const rich = (doc.context ?? []).some(block => block.type === 'steps' || block.type === 'code');
    // A card with a drawing opens wide wherever you click it: it never asks you to go to another page first.
    if (doc.preview) return 'popup';
    if (rich || doc.accepts.code || doc.accepts.step) return 'full';
    return 'popup';
  }
  if (request.context || request.text.length > 280 || request.text.includes('\n')) return 'popup';
  return 'inline';
}

export interface BlockSummary { steps: number; code: number; other: number }
export function summarizeBlocks(blocks: QuestionBlock[] | undefined): BlockSummary {
  const out: BlockSummary = { steps: 0, code: 0, other: 0 };
  for (const block of blocks ?? []) {
    if (block.type === 'steps') out.steps += 1;
    else if (block.type === 'code') out.code += 1;
    else if (block.type !== 'text') out.other += 1;
  }
  return out;
}

/** One line for a list: the document title, or the first line of the plain text. */
export function requestHeadline(request: InputRequest): string {
  const doc = documentOf(request);
  if (doc?.title.trim()) return doc.title.trim();
  const first = request.text.split('\n').map(line => line.trim()).find(Boolean) ?? '';
  return first.replace(/^#+\s*/, '');
}

/* ───────────── Latest known state ───────────── */

/*
 * The workspace snapshot, the request list, single reads and answer
 * responses all report requests, and any of them can arrive late. Every read
 * is reconciled against what is held, never written over it: a request never
 * goes back (a higher revision, a saved answer, a collection or a closure seen
 * once is kept until a read shows something further along), and on equal
 * progress the read that started later wins. A request a later read no longer
 * returns (a 404, or absent from the request list) keeps its last known
 * content and is marked unavailable; nothing is erased.
 */

/** One read of a request, stamped with the time the read started. */
export interface RequestRead { request: InputRequest; at: number }

/** A chat answer linked by its agent, or a native prompt's own answer, is as final as a board answer. */
const answered = (request: InputRequest) => Boolean(request.answer || request.chatAnswer || request.conversationAnswer);
function progress(request: InputRequest): number[] {
  return [request.revision, answered(request) ? 1 : 0, request.answer?.collected ? 1 : 0, request.closed && request.closed.by !== 'user-deleted' && request.closed.by !== 'agent-deleted' ? 1 : 0];
}

function compare(a: number[], b: number[]): number {
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}

/** The read to keep: the one further along, or on equal progress the later one. Pure. */
export function reconcileRead(held: RequestRead | undefined, incoming: RequestRead): RequestRead {
  if (!held) return incoming;
  const order = compare(progress(incoming.request), progress(held.request));
  if (order !== 0) return order > 0 ? incoming : held;
  return incoming.at >= held.at ? incoming : held;
}

/** Whether a request is no longer returned: a 404 or a full list without it, started after the last read that returned it. Pure. */
export function isGoneAfter(listedAt: number | undefined, goneAt: number | undefined, fullReadAt: number): boolean {
  const listed = listedAt ?? -Infinity;
  return (goneAt ?? -Infinity) > listed || fullReadAt > listed;
}

const held = new Map<string, RequestRead>();
/** Start of the latest read that returned each request. */
const listedAt = new Map<string, number>();
/** Start of the latest single read that answered 404. */
const goneAt = new Map<string, number>();
/**
 * Start of the latest request list. Only that list counts as complete: the
 * workspace snapshot is reconciled like any read but never marks a request
 * unavailable by leaving it out.
 */
let fullReadAt = -Infinity;
const absorbedLists = new WeakSet<InputRequest[]>();
let heldSources: { list: InputSource[]; at: number } | null = null;
let version = 0;
const storeListeners = new Set<() => void>();

function emit() {
  version += 1;
  storeListeners.forEach(listener => listener());
}
let stopReaderChanges: (() => void) | undefined;
function subscribeStore(listener: () => void) {
  if (!stopReaderChanges && typeof window !== 'undefined') stopReaderChanges = onReaderChange('request', null, id => { void refreshRequest(id).catch(() => undefined); });
  storeListeners.add(listener);
  return () => { storeListeners.delete(listener); if (!storeListeners.size) { stopReaderChanges?.(); stopReaderChanges = undefined; } };
}
const storeVersion = () => version;

function absorb(requests: InputRequest[], at: number) {
  for (const request of requests) {
    held.set(request.id, reconcileRead(held.get(request.id), { request, at }));
    listedAt.set(request.id, Math.max(listedAt.get(request.id) ?? -Infinity, at));
    settleAttempt(request);
  }
}

/** A single request read or returned by a mutation. `at`: when its read started. */
export function putRequest(request: InputRequest, at = Date.now()) {
  absorb([request], at);
  emit();
}

/** The full request list. `at`: when its read started. */
export function putSnapshot(snapshot: AttentionSnapshot, at = Date.now()) {
  absorb(snapshot.requests, at);
  fullReadAt = Math.max(fullReadAt, at);
  if (!heldSources || at >= heldSources.at) heldSources = { list: snapshot.sources, at };
  emit();
}

const isGone = (id: string) => isGoneAfter(listedAt.get(id), goneAt.get(id), fullReadAt);

function newestSources(a: InputSource[], b: InputSource[]): InputSource[] {
  const out = new Map<string, InputSource>();
  for (const source of [...a, ...b]) {
    const known = out.get(source.provider);
    if (!known || (toDate(source.checkedAt)?.getTime() ?? 0) >= (toDate(known.checkedAt)?.getTime() ?? 0)) out.set(source.provider, source);
  }
  return [...out.values()];
}

export interface Attention {
  requests: InputRequest[];
  byId: Map<string, InputRequest>;
  sources: InputSource[];
  /** Sources the server could not read: their questions are the last ones read, not proof that nothing is open. */
  down: InputSource[];
  counts: AttentionCounts;
  bySession: Map<string, AttentionCounts>;
  isUnavailable: (id: string) => boolean;
}

export function useAttention(): Attention {
  const { snapshot, receivedAt, readStartedAt } = useWorkspace();
  const tick = useSyncExternalStore(subscribeStore, storeVersion, storeVersion);
  return useMemo(() => {
    // Each workspace list is reconciled into the held state once, without
    // notifying: every reader recomputes from the same snapshot anyway.
    const base = snapshot?.inputRequests;
    if (base && !absorbedLists.has(base)) {
      absorbedLists.add(base);
      absorb(base, readStartedAt ?? receivedAt ?? 0);
    }
    const all = [...held.values()].map(entry => entry.request).sort(byAsked);
    const requests = visibleRequests(all);
    // Every list hides a card that is on its way; its own page and popup can still read it.
    const byId = new Map(all.map(request => [request.id, request]));
    const sources = newestSources(snapshot?.inputSources ?? [], heldSources?.list ?? []);
    return {
      requests, byId, sources,
      down: sources.filter(source => !source.available),
      counts: countAttention(requests),
      bySession: openBySession(requests),
      isUnavailable: isGone,
    };
    // `tick` is the version of the module store read inside.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [snapshot, receivedAt, readStartedAt, tick]);
}

/** Reads one request again. A 404 keeps the last known content and marks it unavailable. */
export async function refreshRequest(id: string, signal?: AbortSignal): Promise<InputRequest | null> {
  const at = Date.now();
  try {
    const request = await api.inputRequest(id, signal);
    putRequest(request, at);
    return request;
  } catch (error) {
    if (isAbort(error)) return null;
    const failure = toFailure(error);
    if (failure.status === 404) { goneAt.set(id, Math.max(goneAt.get(id) ?? -Infinity, at)); emit(); }
    throw failure;
  }
}

let requestsInflight: Promise<AttentionSnapshot> | null = null;
let lastRequestsSnapshot: { at: number; snapshot: AttentionSnapshot } | null = null;
onApiMutation(() => { lastRequestsSnapshot = null; });

/** Shared deduplicated read of /api/requests so Inbox and DeliveryIncidents never fire duplicate calls. */
export function fetchAttentionRequests(force = false): Promise<AttentionSnapshot> {
  if (!force && lastRequestsSnapshot && Date.now() - lastRequestsSnapshot.at < 8_000) {
    return Promise.resolve(lastRequestsSnapshot.snapshot);
  }
  if (requestsInflight) return requestsInflight;
  const at = Date.now();
  const pending = api.requests().then(snapshot => {
    putSnapshot(snapshot, at);
    lastRequestsSnapshot = { at: Date.now(), snapshot };
    return snapshot;
  }).finally(() => {
    if (requestsInflight === pending) requestsInflight = null;
  });
  requestsInflight = pending;
  return pending;
}

/** Gentle polling of the request list while the inbox is visible. Failures keep what was read. */
export function useAttentionPolling(ms = 12_000) {
  const [error, setError] = useState<ApiFailure | null>(null);
  const read = useCallback((force = false) => {
    fetchAttentionRequests(force).then(() => setError(null), failure => { if (!isAbort(failure)) setError(toFailure(failure)); });
  }, []);
  useEffect(() => { read(false); }, [read]);
  useVisibleInterval(() => read(true), ms);
  return error;
}

/** Polls one request while its page or popup is open. The draft lives elsewhere and is never touched. */
export function useRequestPolling(id: string | null, ms = 8_000) {
  const [error, setError] = useState<ApiFailure | null>(null);
  const [loading, setLoading] = useState(id !== null);
  const read = useCallback(() => {
    if (!id) return;
    refreshRequest(id).then(
      () => { setError(null); setLoading(false); },
      failure => { setError(toFailure(failure)); setLoading(false); },
    );
  }, [id]);
  useEffect(() => { setLoading(id !== null); read(); }, [id, read]);
  useVisibleInterval(read, ms, id !== null);
  return { error, loading, reload: read };
}

/* ───────────── Drafts ───────────── */

/**
 * One draft per question, shared by the inline form, the popup and the full
 * page. It is bound to the revision it was written against: when the agent
 * revises the question, the draft is kept but must be reviewed before it can
 * be sent.
 */
export interface Draft {
  revision: number;
  contentHash: string;
  choice: string | null;
  step: string | null;
  text: string;
  code: string;
}

const DRAFT_PREFIX = 'master-board:answer-draft:';
const drafts = new Map<string, Draft | null>();
const draftListeners = new Set<() => void>();

function subscribeDrafts(listener: () => void) {
  draftListeners.add(listener);
  return () => { draftListeners.delete(listener); };
}

function loadDraft(id: string): Draft | null {
  if (drafts.has(id)) return drafts.get(id) ?? null;
  let value: Draft | null = null;
  try {
    const raw = sessionStorage.getItem(DRAFT_PREFIX + id);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<Draft>;
      if (typeof parsed.revision === 'number' && typeof parsed.contentHash === 'string') {
        value = {
          revision: parsed.revision, contentHash: parsed.contentHash,
          choice: typeof parsed.choice === 'string' ? parsed.choice : null,
          step: typeof parsed.step === 'string' ? parsed.step : null,
          text: typeof parsed.text === 'string' ? parsed.text : '',
          code: typeof parsed.code === 'string' ? parsed.code : '',
        };
      }
    }
  } catch { value = null; }
  drafts.set(id, value);
  return value;
}

function storeDraft(id: string, draft: Draft | null) {
  drafts.set(id, draft);
  try {
    if (draft && hasContent(draft)) sessionStorage.setItem(DRAFT_PREFIX + id, JSON.stringify(draft));
    else sessionStorage.removeItem(DRAFT_PREFIX + id);
  } catch { /* In-memory only. */ }
  draftListeners.forEach(listener => listener());
}

export const hasContent = (draft: Draft) => Boolean(draft.choice || draft.step || draft.text.trim() || draft.code.trim());

export function clearDraft(id: string) { storeDraft(id, null); }

export interface DraftState {
  draft: Draft;
  /** Written against an earlier revision: kept, shown, and blocked until reviewed. */
  needsReview: boolean;
  update: (patch: Partial<Omit<Draft, 'revision' | 'contentHash'>>) => void;
  /** Binds the draft to the current revision. Returns what no longer exists in it and was removed. */
  confirmReview: () => { choice: string | null; step: string | null };
}

export function useDraft(request: InputRequest): DraftState {
  const stored = useSyncExternalStore(subscribeDrafts, () => loadDraft(request.id), () => null);
  const fresh: Draft = { revision: request.revision, contentHash: request.contentHash, choice: null, step: null, text: '', code: '' };
  const usable = stored && hasContent(stored) ? stored : null;
  const draft = usable ?? fresh;
  const needsReview = usable !== null && (usable.revision !== request.revision || usable.contentHash !== request.contentHash);
  return {
    draft,
    needsReview,
    update: patch => storeDraft(request.id, { ...draft, ...patch }),
    confirmReview: () => {
      const doc = documentOf(request);
      const options = doc?.options?.map(option => option.id) ?? request.options.map(option => option.id);
      const steps = (doc?.context ?? []).flatMap(block => (block.type === 'steps' ? block.steps.map(step => step.id) : []));
      const dropped = {
        choice: draft.choice && !options.includes(draft.choice) ? draft.choice : null,
        step: draft.step && !steps.includes(draft.step) ? draft.step : null,
      };
      storeDraft(request.id, {
        ...draft,
        revision: request.revision,
        contentHash: request.contentHash,
        choice: dropped.choice ? null : draft.choice,
        step: dropped.step ? null : draft.step,
      });
      return dropped;
    },
  };
}

/* ───────────── Answer attempts ───────────── */

/**
 * One answer identity per send. `uncertain`: no definitive outcome, so the
 * question is read again before anything is replayed, and a replay carries
 * the same identity and content. `refused`: the server answered; nothing new
 * was saved, and the next send gets a new identity.
 *
 * The identity and the exact payload are written to session storage before
 * the request leaves, like drafts. After a reload the outcome of whatever was
 * in flight is unknown: the attempt comes back `uncertain`, and nothing is
 * sent again until the question has been read and the person asks for it.
 *
 * `away`: the form that sent it has already moved on, so no list shows the card
 * while it travels. Any outcome but a saved answer brings the card back, and so
 * does `AWAY_LIMIT_MS` without a reply: the request is never cut off, and the
 * card shows that it is still sending. `away` is not stored: after a reload the
 * card comes back as uncertain.
 */
export type AnswerPhase = 'undo' | 'sending' | 'checking' | 'uncertain' | 'refused';
export interface AnswerAttempt { questionId: string; sendId: string; input: Readonly<AnswerInput>; phase: AnswerPhase; failure: ApiFailure | null; away?: boolean }

export const AWAY_LIMIT_MS = 10_000;

/** What survives a reload: the identity and the payload, never the phase. */
interface StoredAttempt { questionId: string; sendId: string; input: AnswerInput }

const ATTEMPT_PREFIX = 'master-board:answer-attempt:';
const attempts = new Map<string, AnswerAttempt | null>();
const attemptListeners = new Set<() => void>();

const optionalText = (value: unknown) => value === undefined || typeof value === 'string';

/** A stored attempt, restored as uncertain. Anything malformed is dropped rather than guessed. Pure. */
export function restoreAttempt(id: string, raw: string): AnswerAttempt | null {
  let parsed: Partial<StoredAttempt>;
  try { parsed = JSON.parse(raw) as Partial<StoredAttempt>; } catch { return null; }
  const input = parsed?.input;
  if (!parsed || parsed.questionId !== id || typeof parsed.sendId !== 'string' || !input || typeof input !== 'object') return null;
  if (input.requestId !== parsed.sendId || typeof input.revision !== 'number' || typeof input.contentHash !== 'string' || typeof input.route !== 'string') return null;
  if (input.parts !== undefined && (!Array.isArray(input.parts) || input.parts.length < 2 || input.parts.length > 8 || input.parts.some(p =>
    !p || typeof p.id !== 'string' || !optionalText(p.choice) || !optionalText(p.text) || (p.skip !== undefined && typeof p.skip !== 'boolean')))) return null;
  if (![input.text, input.choice, input.step, input.code].every(optionalText)) return null;
  return { questionId: id, sendId: parsed.sendId, input: Object.freeze({ ...input }), phase: 'uncertain', failure: null };
}

function loadAttempt(id: string): AnswerAttempt | undefined {
  if (!attempts.has(id)) {
    let value: AnswerAttempt | null = null;
    try {
      const raw = sessionStorage.getItem(ATTEMPT_PREFIX + id);
      if (raw) value = restoreAttempt(id, raw);
    } catch { value = null; }
    attempts.set(id, value);
  }
  return attempts.get(id) ?? undefined;
}

function putAttempt(attempt: AnswerAttempt | null, id: string) {
  const moved = Boolean(attempts.get(id)?.away) !== Boolean(attempt?.away);
  attempts.set(id, attempt);
  try {
    // A refused attempt saved nothing: it is not kept across a reload.
    if (attempt && attempt.phase !== 'refused' && attempt.phase !== 'undo') {
      const stored: StoredAttempt = { questionId: attempt.questionId, sendId: attempt.sendId, input: attempt.input };
      sessionStorage.setItem(ATTEMPT_PREFIX + id, JSON.stringify(stored));
    } else sessionStorage.removeItem(ATTEMPT_PREFIX + id);
  } catch { /* In-memory only. */ }
  attemptListeners.forEach(listener => listener());
  if (moved) emit();
}

/** What the lists show: every request but those on their way from a form that has moved on. */
export function visibleRequests(requests: InputRequest[]): InputRequest[] {
  return requests.filter(request => !attempts.get(request.id)?.away);
}

/** The attempt as it stands now, for code that outlives the form that sent it. */
export function attemptOf(id: string): AnswerAttempt | undefined {
  return loadAttempt(id);
}

/** No answer is on its way or unknown, so a new one may start. A refused attempt saved nothing. */
export function canStartAnswer(id: string): boolean {
  const attempt = loadAttempt(id);
  return !attempt || attempt.phase === 'refused';
}

/** The second click of a double-click. The answered card has already left, so it would land on the next card, which has slid under the pointer. */
export const isRepeatClick = (event: { detail: number }) => event.detail > 1;

/** Whether one of these requests holds an answer that failed and needs his eyes. */
export function useAnswerFailed(ids: string[]): boolean {
  return useSyncExternalStore(subscribeAttempts, () => ids.some(id => {
    const phase = loadAttempt(id)?.phase;
    return phase === 'uncertain' || phase === 'refused';
  }), () => false);
}

function subscribeAttempts(listener: () => void) {
  attemptListeners.add(listener);
  return () => { attemptListeners.delete(listener); };
}

export function useAnswerAttempt(id: string): AnswerAttempt | undefined {
  return useSyncExternalStore(subscribeAttempts, () => loadAttempt(id), () => undefined);
}

export function dismissAttempt(id: string) {
  const attempt = loadAttempt(id);
  if (attempt && attempt.phase === 'refused') putAttempt(null, id);
}

/** Codes the server sends for answers and closures that cannot apply. */
export const CONFLICT_CODES = ['ALREADY_ANSWERED', 'STALE_QUESTION', 'REQUEST_CLOSED', 'ANSWER_CONFLICT'] as const;

const conflict = (code: (typeof CONFLICT_CODES)[number]) => new ApiFailure(code, code, 409);

/**
 * A read that shows how an attempt ended settles it; it never sends anything.
 * Our identity saved: done. Answered otherwise or closed while uncertain: it
 * can no longer apply. Deferred, because reads are also absorbed while rendering.
 */
function settleAttempt(request: InputRequest) {
  const attempt = loadAttempt(request.id);
  if (!attempt || attempt.phase === 'refused') return;
  const saved = request.answer?.requestId === attempt.sendId;
  const code = attempt.phase !== 'uncertain' ? null : request.answer ? 'ALREADY_ANSWERED' : request.closed ? 'REQUEST_CLOSED' : null;
  if (!saved && !code) return;
  queueMicrotask(() => {
    if (attempts.get(request.id) !== attempt) return;
    if (saved) { putAttempt(null, request.id); clearDraft(request.id); }
    else if (code) putAttempt({ ...attempt, phase: 'refused', failure: conflict(code) }, request.id);
  });
}

function isUnknownOutcome(error: unknown, failure: ApiFailure): boolean {
  return isAbort(error) || failure.status === 0 || failure.status >= 500 || failure.code === 'TIMEOUT' || failure.code === 'NETWORK';
}

async function deliver(id: string, input: Readonly<AnswerInput>, away = false): Promise<InputRequest | null> {
  const sending: AnswerAttempt = { questionId: id, sendId: input.requestId, input, phase: 'sending', failure: null, away };
  putAttempt(sending, id);
  const limit = away ? setTimeout(() => { if (attempts.get(id) === sending) putAttempt({ ...sending, away: false }, id); }, AWAY_LIMIT_MS) : undefined;
  try {
    const updated = await api.answerRequest(id, input);
    putRequest(updated);
    readerChanged('request', id);
    putAttempt(null, id);
    clearDraft(id);
    return updated;
  } catch (error) {
    const failure = toFailure(error);
    // A read that landed meanwhile may already show this answer saved.
    const known = held.get(id)?.request;
    if (known?.answer?.requestId === input.requestId) {
      putAttempt(null, id);
      clearDraft(id);
      readerChanged('request', id);
      return known;
    }
    const unknown = isUnknownOutcome(error, failure);
    putAttempt({ questionId: id, sendId: input.requestId, input, phase: unknown ? 'uncertain' : 'refused', failure }, id);
    // A conflict or a missing question means it moved on: show where it is now.
    if (!unknown && (failure.status === 409 || failure.status === 404)) void refreshRequest(id).catch(() => undefined);
    return null;
  } finally {
    clearTimeout(limit);
  }
}

export type AnswerFields = Pick<AnswerInput, 'text' | 'choice' | 'step' | 'code' | 'parts' | 'decision'>;

/** A new answer for the revision on screen. Refused while an earlier one is in flight or uncertain. `away`: see `AnswerAttempt`. */
export function submitAnswer(request: InputRequest, fields: AnswerFields, route: AnswerRouteKind, { away = false, undoMs = 0 }: { away?: boolean; undoMs?: number } = {}): Promise<InputRequest | null> {
  if (!canStartAnswer(request.id)) return Promise.resolve(null);
  const input: Readonly<AnswerInput> = Object.freeze({ ...fields, requestId: newIdentity(), revision: request.revision, contentHash: request.contentHash, route });
  if (undoMs > 0) return new Promise(resolve => {
    putAttempt({ questionId: request.id, sendId: input.requestId, input, phase: 'undo', failure: null, away: true }, request.id);
    const timer = setTimeout(() => { undoSends.delete(request.id); void deliver(request.id, input, true).then(resolve); }, undoMs);
    undoSends.set(request.id, () => { clearTimeout(timer); putAttempt(null, request.id); resolve(null); });
    if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(INBOX_SEND_EVENT, { detail: { id: request.id, delay: undoMs } }));
  });
  return deliver(request.id, input, away);
}

export const INBOX_SEND_EVENT = 'mb:inbox-send';
const undoSends = new Map<string, () => void>();
export function undoInboxSend(id: string): boolean {
  const undo = undoSends.get(id); if (!undo) return false;
  undoSends.delete(id); undo(); return true;
}

/** The batch preserves each card's answer identity and records each failure separately. */
export async function submitAnswerBatch(items: { request: InputRequest; fields: AnswerFields; route: AnswerRouteKind }[], comments = false, undoMs = 0): Promise<boolean> {
  const answers = items.filter(item => canStartAnswer(item.request.id)).map(item => ({ id: item.request.id,
    input: Object.freeze({ ...item.fields, requestId: newIdentity(), revision: item.request.revision, contentHash: item.request.contentHash, route: item.route }) }));
  if (undoMs > 0 && answers.length) {
    const proceed = await new Promise<boolean>(resolve => {
      const timer = setTimeout(() => { answers.forEach(a => undoSends.delete(a.id)); resolve(true); }, undoMs);
      const undo = () => { clearTimeout(timer); answers.forEach(a => { undoSends.delete(a.id); putAttempt(null,a.id); }); resolve(false); };
      for (const {id,input} of answers) { putAttempt({questionId:id,sendId:input.requestId,input,phase:'undo',failure:null,away:true},id); undoSends.set(id,undo); }
      if (typeof window !== 'undefined') for (const {id} of answers) window.dispatchEvent(new CustomEvent(INBOX_SEND_EVENT,{detail:{id,delay:undoMs}}));
    });
    if (!proceed) return true;
  }
  for (const { id, input } of answers) putAttempt({ questionId: id, sendId: input.requestId, input, phase: 'sending', failure: null, away:undoMs>0 }, id);
  try {
    const result = await api.sendInbox({ requestId: newIdentity(), answers, comments });
    for (const row of result.answers) {
      const sent = answers.find(answer => answer.id === row.id)!;
      if (row.request) { putRequest(row.request); putAttempt(null, row.id); clearDraft(row.id); readerChanged('request', row.id); }
      else putAttempt({ questionId: row.id, sendId: sent.input.requestId, input: sent.input, phase: 'refused', failure: new ApiFailure(row.error ?? 'ANSWER_CONFLICT', row.error ?? 'ANSWER_CONFLICT', row.status ?? 409) }, row.id);
    }
    return result.answers.every(row => Boolean(row.request));
  } catch (error) {
    const failure = toFailure(error);
    for (const { id, input } of answers) {
      const known = held.get(id)?.request;
      if (known?.answer?.requestId === input.requestId) { putAttempt(null, id); clearDraft(id); }
      else putAttempt({ questionId: id, sendId: input.requestId, input, phase: isUnknownOutcome(error, failure) ? 'uncertain' : 'refused', failure }, id);
    }
    return false;
  }
}

/**
 * After an uncertain outcome: read the question first. The same identity and
 * content are replayed only when the question is unchanged and holds no answer.
 */
export async function checkAndReplay(id: string): Promise<InputRequest | null> {
  const previous = loadAttempt(id);
  if (!previous || previous.phase !== 'uncertain') return null;
  putAttempt({ ...previous, phase: 'checking' }, id);
  let current: InputRequest;
  try {
    const read = await refreshRequest(id);
    if (!read) { putAttempt({ ...previous, phase: 'uncertain' }, id); return null; }
    current = read;
  } catch (error) {
    putAttempt({ ...previous, phase: 'uncertain', failure: toFailure(error) }, id);
    return null;
  }
  if (current.answer?.requestId === previous.sendId) {
    putAttempt(null, id);
    clearDraft(id);
    readerChanged('request', id);
    return current;
  }
  const refuse = (code: (typeof CONFLICT_CODES)[number]) => { putAttempt({ ...previous, phase: 'refused', failure: conflict(code) }, id); return null; };
  if (current.answer) return refuse('ALREADY_ANSWERED');
  if (current.closed) return refuse('REQUEST_CLOSED');
  if (current.revision !== previous.input.revision || current.contentHash !== previous.input.contentHash) return refuse('STALE_QUESTION');
  return deliver(id, previous.input);
}

/** Closing is a dismissal, never an answer. On a conflict the question is read again. */
export async function dismissRequest(request: InputRequest): Promise<{ ok: true } | { ok: false; failure: ApiFailure }> {
  try {
    const updated = await api.closeRequest(request.id, { revision: request.revision, contentHash: request.contentHash });
    putRequest(updated);
    readerChanged('request', request.id);
    return { ok: true };
  } catch (error) {
    const failure = toFailure(error);
    if (failure.status === 409 || failure.status === 404) void refreshRequest(request.id).catch(() => undefined);
    return { ok: false, failure };
  }
}

/* ───────────── Typed actions ───────────── */

export type CalendarAction = NonNullable<InputRequest['action']>;

/** Only the action the server typed for this request: a document's word alone opens nothing. */
export const calendarActionOf = (request: InputRequest): CalendarAction | null =>
  (request.action?.kind === 'calendar-access' ? request.action : null);

/**
 * How a closed calendar action ended, from the action's own state, never its
 * text: `verified` by the server's check; `done-local` when you said Done and
 * nothing verified it. Neither is an answer or an approval.
 */
export function actionClosureOf(request: InputRequest): 'verified' | 'done-local' | null {
  const action = calendarActionOf(request);
  const by = request.closed?.by;
  if (!action || !by || by === 'user-refused' || by === 'user-deleted' || by === 'agent-deleted' || by === 'source-cancelled') return null;
  if (action.state === 'verified') return 'verified';
  return by === 'user' ? 'done-local' : null;
}

/**
 * Opening the fixed settings destination. It never grants access or closes
 * the card: the server checks access itself and closes it as resolved.
 * `lost`: no reply, so a retry carries the same identity and replays the
 * receipt, never a second launch. `uncertain`: the server replied but could
 * not confirm the launch; replaying would only return that, so opening again
 * is a new request.
 */
export type ActionOpenPhase = 'sending' | 'opened' | 'uncertain' | 'lost' | 'refused';
export interface ActionOpen { requestId: string; phase: ActionOpenPhase; receipt: RequestActionReceipt | null; failure: ApiFailure | null }

const actionOpens = new Map<string, ActionOpen>();
const actionListeners = new Set<() => void>();

function putActionOpen(id: string, open: ActionOpen | null) {
  if (open) actionOpens.set(id, open); else actionOpens.delete(id);
  actionListeners.forEach(listener => listener());
}

export function useActionOpen(id: string): ActionOpen | undefined {
  return useSyncExternalStore(
    listener => { actionListeners.add(listener); return () => { actionListeners.delete(listener); }; },
    () => actionOpens.get(id),
    () => undefined,
  );
}

export function clearActionOpen(id: string) {
  if (actionOpens.get(id)?.phase !== 'sending') putActionOpen(id, null);
}

export async function openRequestAction(request: InputRequest): Promise<ActionOpen> {
  const previous = actionOpens.get(request.id);
  if (previous?.phase === 'sending') return previous;
  const requestId = previous?.phase === 'lost' ? previous.requestId : newIdentity();
  putActionOpen(request.id, { requestId, phase: 'sending', receipt: null, failure: null });
  let next: ActionOpen;
  try {
    const receipt = await api.openRequestAction(request.id, { revision: request.revision, contentHash: request.contentHash, requestId });
    next = { requestId, phase: receipt.outcome === 'uncertain' ? 'uncertain' : 'opened', receipt, failure: null };
  } catch (error) {
    const failure = toFailure(error);
    next = { requestId, phase: isUnknownOutcome(error, failure) ? 'lost' : 'refused', receipt: null, failure };
  }
  putActionOpen(request.id, next);
  // The request carries when it was opened and whether access is now verified: read it rather than guess.
  if (next.phase !== 'lost') void refreshRequest(request.id).catch(() => undefined);
  return next;
}

export type Disposition = 'refuse' | 'delete' | 'restore';

/**
 * Refuse: the agent is told no; the request closes as refused. Not an answer, not an approval, not undoable.
 * Delete: the card leaves your lists on this board only and can be restored; nothing is sent, nothing native is cancelled.
 * Bound to the revision shown; on a conflict the request is read again.
 */
export async function disposeRequest(request: InputRequest, action: Disposition, reason?: string): Promise<{ ok: true; request: InputRequest } | { ok: false; failure: ApiFailure }> {
  try {
    const trimmed = reason?.trim();
    const updated = action === 'delete'
      ? await api.deleteRequest(request.id, { revision: request.revision, contentHash: request.contentHash })
      : action === 'restore'
        ? await api.restoreRequest(request.id, { revision: request.revision, contentHash: request.contentHash })
        : await api.requestDisposition(request.id, { revision: request.revision, contentHash: request.contentHash, action, ...(trimmed ? { reason: trimmed } : {}) });
    putRequest(updated);
    return { ok: true, request: updated };
  } catch (error) {
    const failure = toFailure(error);
    if (failure.status === 409 || failure.status === 404) void refreshRequest(request.id).catch(() => undefined);
    return { ok: false, failure };
  }
}

/** Refusing needs a way to tell the agent; a native-only request (a permission) is refused where it was asked. */
export const canRefuse = (request: InputRequest) => tabOf(request) === 'owe' && !isReported(request) && answerRoutes(request).length > 0;

const MACHINE_CODE = /^[A-Z][A-Z0-9_]+$/;

/**
 * Attention codes always in the interface language, in French too: the
 * server's attention errors carry a machine code, sometimes as their error
 * text. An unknown machine code is never shown raw; other failures go
 * through the shared wording.
 */
export function attentionFailureText(failure: ApiFailure, t: Messages): string {
  const codes = t.attention.codes;
  const message = failure.fromServer ? failure.message.trim() : '';
  const code = [failure.code, message].find(value => Object.prototype.hasOwnProperty.call(codes, value));
  if (code) return codes[code];
  if (failure.fromServer && MACHINE_CODE.test(message)) return t.attention.unknownFailure;
  return failureText(failure, t);
}

/* ───────────── Quick answer popup ───────────── */

/** The popup is opened from anywhere (inbox, roster, Today, agent page); one host renders it. */
let quickId: string | null = null;
const quickListeners = new Set<() => void>();

let quickPick: { id: string; option: string } | null = null;
/** The option clicked on another page, taken once by the form it opens. */
export function takeQuickPick(id: string): string | null {
  if (quickPick?.id !== id) return null;
  const { option } = quickPick;
  quickPick = null;
  return option;
}
export function openQuickAnswer(id: string | null, option?: string) {
  quickPick = id && option ? { id, option } : null;
  quickId = id;
  quickListeners.forEach(listener => listener());
}

/**
 * A send that failed after the popup moved to another card. The open popup covers any toast, so it shows the failed
 * card instead, with its Check and retry. The other card's draft is kept. With no popup open, this does nothing.
 */
export function showFailedInPopup(id: string) {
  if (quickId !== null) openQuickAnswer(id);
}

export function useQuickAnswerId(): string | null {
  return useSyncExternalStore(
    listener => { quickListeners.add(listener); return () => { quickListeners.delete(listener); }; },
    () => quickId,
    () => null,
  );
}

/* ───────────── Inbox filters ───────────── */

export interface InboxFilters {
  tab: InboxListTab;
  group: 'all' | OweGroup;
  /** Lot 3: `blocking` or `async`; the older `blocks`, `decisions` and `learning` still read (see focusQueue). */
  focus: 'all' | InboxFocusValue;
  q: string;
  provider: string;
  project: string;
  kind: 'all' | InputRequest['kind'];
  where: 'all' | 'here' | 'native';
  agent: string;
  cards?: string;
}

export function readInboxFilters(query: string): InboxFilters {
  const params = new URLSearchParams(query);
  const tab = params.get('tab');
  const kind = params.get('kind');
  const where = params.get('where');
  const group = params.get('group');
  return {
    tab: tab === 'answered' || tab === 'closed' || tab === 'deleted' || tab === 'undelivered' ? tab : 'owe',
    group: group === 'practice' || group === 'reported' || group === 'requests' ? group : 'all',
    focus: readInboxFocus(params.get('focus')),
    q: params.get('q') ?? '',
    provider: params.get('provider') ?? 'all',
    project: params.get('project') ?? 'all',
    kind: kind === 'question' || kind === 'permission' || kind === 'decision' ? kind : 'all',
    where: where === 'here' || where === 'native' ? where : 'all',
    agent: params.get('agent') ?? '',
    ...(params.get('cards') ? { cards: params.get('cards')!.slice(0, 16000) } : {}),
  };
}

export function writeInboxFilters(filters: InboxFilters): string {
  const params = new URLSearchParams();
  if (filters.tab !== 'owe') params.set('tab', filters.tab);
  if (filters.focus !== 'all') params.set('focus', filters.focus);
  if (filters.group === 'practice' || filters.tab === 'owe' && filters.group !== 'all') params.set('group', filters.group);
  if (filters.q.trim()) params.set('q', filters.q);
  if (filters.provider !== 'all') params.set('provider', filters.provider);
  if (filters.project !== 'all') params.set('project', filters.project);
  if (filters.kind !== 'all') params.set('kind', filters.kind);
  if (filters.where !== 'all') params.set('where', filters.where);
  if (filters.agent) params.set('agent', filters.agent);
  if (filters.cards) params.set('cards', filters.cards);
  const text = params.toString();
  return text ? `?${text}` : '';
}

/** Where the inbox was left, so the full page can return to the same list and row. */
/**
 * The card the Inbox opened by itself (the first one you owe, as in mail). Its page counts as neither read nor opened
 * until you open it: a click on its row, or a click or key inside its reader (Coach, 06/11: the Sunday review counts reads).
 */
export const inboxAutoOpen: { id: string | null } = { id: null };
export const INBOX_OPEN_EVENT = 'mb:inbox-open';
export const inboxReturn: { query: string; focusId: string | null; scrollTop: number; keepList: boolean } = { query: '', focusId: null, scrollTop: 0, keepList: false };

/** The session that asked, and the one a route names, when the board still knows them. */
export function askerOf(request: InputRequest, sessions: Map<string, AgentSession>): AgentSession | null {
  return sessions.get(request.asker.sessionId) ?? null;
}

/**
 * A new blocker raises one notification with its Answer button (Owner, 1/11). Participation stays quiet: the work
 * continues without him, and the Inbox count says it is there. Cards known when the Board opens never ring.
 * Lot 3: « blocker » is the « Blocking » queue (shared/inbox-queues.ts), so the bell and the list agree.
 */
export function newBlockers(requests: InputRequest[], known: Set<string>): InputRequest[] {
  const fresh = requests.filter(request => tabOf(request) === 'owe' && !known.has(request.id) && projectInboxQueue(request).blocking && answerRoutes(request).length > 0);
  for (const request of requests) known.add(request.id);
  return fresh;
}
