import { useEffect, useSyncExternalStore } from 'react';
import type { AgentSession } from '../../shared/contracts';
import type {
  NativeChatAnswerInput, NativeChatDeliveryState, NativeChatOpenInput, NativeChatOpenReceipt, NativeChatSendOptions, NativeChatTurn, NativeDestination, NativeSessionIntegration,
} from '../../shared/native-chat';
import type { Messages } from '../i18n/en';
import { api, isAbort, toFailure, type ApiFailure } from '../api';
import { nativeReason } from './native';
import { isTaskOnly } from './roster';
import { requestId } from './uuid';

/*
 * Continuing the same native conversation here, as a regular chat. The server
 * owns every decision (owner, activation, the engine, permissions); the board
 * keeps what you typed, asks with one request identity per attempt, and says
 * plainly what it does not know.
 *
 * Request identity, the one rule everywhere below: a request whose answer was
 * lost is retried with the same `requestId` (the server deduplicates, so it
 * can never happen twice); a clear answer, or a new decision of yours, gets a
 * fresh one. The message you send always goes: the server holds it until its
 * thread is free, whatever was written there since you read it.
 */

export type Turn = NativeChatTurn;
type TurnStatus = Turn['status'];

const TERMINAL: ReadonlySet<TurnStatus> = new Set(['completed', 'interrupted', 'failed']);
export const isTurnActive = (turn: Turn | null | undefined) => Boolean(turn) && !TERMINAL.has(turn!.status) && turn!.status !== 'uncertain';
export const isTurnSettled = (turn: Turn | null | undefined) => Boolean(turn) && TERMINAL.has(turn!.status);

/** Codes whose outcome is still open: a retry must carry the same request. */
const SAME_IDENTITY = new Set(['NATIVE_LAUNCH_UNCERTAIN', 'NATIVE_ACTION_PENDING', 'NATIVE_OPEN_PENDING', 'NATIVE_OPEN_UNCONFIRMED', 'NATIVE_RELEASE_UNCONFIRMED']);

/** The only receipt outcomes said as done. */
const SUCCESS: ReadonlySet<string> = new Set(['shown', 'opened', 'queued']);

/** No answer, a server failure, or an outcome the server could not confirm: the same request may be sent again. */
export function isLost(failure: ApiFailure, error?: unknown) {
  return isAbort(error) || failure.status === 0 || failure.status >= 500 || SAME_IDENTITY.has(failure.code);
}

const NATIVE_ID = /^(claude|codex):[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * A conversation this chat can be about: one native conversation of its own, by its canonical
 * `provider:UUID` identity. A Happier bridge session keeps its own composer and actions; a task-only subagent has none.
 */
export const canIntegrate = (session: AgentSession) =>
  (session.provider === 'claude' || session.provider === 'codex') && session.source !== 'happier'
  && NATIVE_ID.test(session.id) && session.id.startsWith(`${session.provider}:`) && !isTaskOnly(session);

/**
 * What showing or opening one native conversation needs, and nothing more: its canonical `provider:UUID` and its
 * provider. It claims no presence, owner or name; the server's snapshot says those.
 */
export interface NativeRef { id: string; provider: 'claude' | 'codex' }

/** A recorded native ID of a provider, as its canonical identity. Null when none is recorded yet: never made up. */
export function nativeRef(provider: string | null | undefined, nativeId: string | null | undefined): NativeRef | null {
  if ((provider !== 'claude' && provider !== 'codex') || !nativeId) return null;
  const id = nativeId.startsWith(`${provider}:`) ? nativeId : `${provider}:${nativeId}`;
  return NATIVE_ID.test(id) ? { id, provider } : null;
}

/** A listed conversation, when it is one this chat can be about (see `canIntegrate`). */
export const refOfSession = (session: AgentSession): NativeRef | null =>
  canIntegrate(session) ? { id: session.id, provider: session.provider as NativeRef['provider'] } : null;

/* ───────────── Attempts ───────────── */

export type Attempt =
  | { phase: 'sending'; requestId: string }
  | { phase: 'lost'; requestId: string; failure: ApiFailure }
  | { phase: 'refused'; requestId: string; failure: ApiFailure };

/** One answer exactly as chosen: the prompt and turn it answers, and your decision, choices or content. */
export type AnswerChoice = Omit<NativeChatAnswerInput, 'requestId'>;
export type AnswerAttempt =
  | { phase: 'sending'; requestId: string; input: AnswerChoice }
  | { phase: 'lost' | 'refused'; requestId: string; input: AnswerChoice; failure: ApiFailure };

export type SendState =
  | { phase: 'idle' }
  /** `persisted`: its identity was stored for this tab before it left, so a reload can still retry it exactly. */
  | { phase: 'sending'; requestId: string; text: string; options: NativeChatSendOptions; persisted: boolean }
  /** Accepted: the Board holds it. `turnId`: its turn exists, and its progress is the snapshot's. `text`: shown until a snapshot has it. */
  | { phase: 'accepted'; requestId: string; turnId: string | null; text?: string }
  /**
   * No acknowledgement: retrying sends the same request and text. `restored`: read back after a
   * reload, never sent again by itself. `persisted: false`: memory only, so a reload would lose its identity.
   */
  | { phase: 'lost'; requestId: string; text: string; options: NativeChatSendOptions; failure: ApiFailure | null; persisted: boolean; restored: boolean }
  | { phase: 'refused'; failure: ApiFailure };

export interface OpenAttempt {
  target: NativeDestination; when: NativeChatOpenInput['when']; requestId: string;
  phase: 'sending' | 'answered' | 'lost' | 'refused' | 'uncertain';
  receipt: NativeChatOpenReceipt | null; failure: ApiFailure | null;
}

export interface Entry {
  snapshot: NativeSessionIntegration | null;
  error: ApiFailure | null;
  loading: boolean;
  /** `live`: the server streams the snapshot; `reconnecting`: the browser is re-establishing it. */
  stream: 'off' | 'live' | 'reconnecting';
  send: SendState;
  activate: Attempt | null;
  stop: Attempt | null;
  answers: Readonly<Record<string, AnswerAttempt>>;
  open: OpenAttempt | null;
  /** The last turn seen ending while this page watched it: the history is read again after it. */
  settled: { turnId: string; at: number } | null;
  /** Failed or unconfirmed turns you closed: not shown again. */
  dismissed: readonly string[];
  /** Replies that ended as the next queued message started: shown until the history has them. */
  trail: readonly Turn[];
  /** Messages on their way to the queue. `lost`: no answer, so the same request may be sent again. */
  queueing: readonly QueueingMessage[];
}

export interface QueueingMessage { id: string; text: string; options: NativeChatSendOptions; lost: boolean }

const EMPTY: Entry = {
  snapshot: null, error: null, loading: false, stream: 'off', send: { phase: 'idle' }, activate: null, stop: null, answers: {}, open: null, settled: null, dismissed: [], trail: [], queueing: [],
};

/* ───────────── Drafts ───────────── */

/** Per native conversation, for this tab: switching chats, or a reload, never loses what you were writing. */
const DRAFT_KEY = 'mb.native-chat.draft:';
const drafts = new Map<string, string>();
const draftListeners = new Set<() => void>();

export function readDraft(sessionId: string): string {
  if (!drafts.has(sessionId)) {
    let stored = '';
    try { stored = sessionStorage.getItem(DRAFT_KEY + sessionId) ?? ''; } catch { /* In memory only. */ }
    drafts.set(sessionId, stored);
  }
  return drafts.get(sessionId) ?? '';
}

export function writeDraft(sessionId: string, text: string) {
  drafts.set(sessionId, text);
  try {
    if (text) sessionStorage.setItem(DRAFT_KEY + sessionId, text);
    else sessionStorage.removeItem(DRAFT_KEY + sessionId);
  } catch { /* In memory only. */ }
  draftListeners.forEach(listener => listener());
}

export function useDraft(sessionId: string): [string, (text: string) => void] {
  const text = useSyncExternalStore(listener => { draftListeners.add(listener); return () => { draftListeners.delete(listener); }; }, () => readDraft(sessionId));
  return [text, (next: string) => writeDraft(sessionId, next)];
}

/** A send confirmed: its text leaves the draft, unless you have written something else there since. */
function clearSentDraft(sessionId: string, text: string) {
  if (readDraft(sessionId).trim() === text.trim()) writeDraft(sessionId, '');
}

/* ───────────── What the next message runs with ───────────── */

export interface ComposerPick { model: string; effort: string }
const PICK_KEY = 'mb.native-chat.pick:';
const NO_PICK: ComposerPick = { model: '', effort: '' };
const picks = new Map<string, ComposerPick>();

function readPick(sessionId: string): ComposerPick {
  let held = picks.get(sessionId);
  if (!held) {
    held = NO_PICK;
    try {
      const stored = JSON.parse(localStorage.getItem(PICK_KEY + sessionId) ?? 'null') as Partial<ComposerPick> | null;
      if (stored && typeof stored === 'object') held = { model: typeof stored.model === 'string' ? stored.model : '', effort: typeof stored.effort === 'string' ? stored.effort : '' };
    } catch { /* In memory only. */ }
    picks.set(sessionId, held);
  }
  return held;
}

/** The model and effort you chose for this conversation; empty: its own settings. Kept on this device. */
export function useComposerPick(sessionId: string): [ComposerPick, (next: Partial<ComposerPick>) => void] {
  const pick = useSyncExternalStore(listener => { draftListeners.add(listener); return () => { draftListeners.delete(listener); }; }, () => readPick(sessionId));
  return [pick, (next: Partial<ComposerPick>) => {
    const value = { ...readPick(sessionId), ...next };
    picks.set(sessionId, value);
    try {
      if (value.model || value.effort) localStorage.setItem(PICK_KEY + sessionId, JSON.stringify(value));
      else localStorage.removeItem(PICK_KEY + sessionId);
    } catch { /* In memory only. */ }
    draftListeners.forEach(listener => listener());
  }];
}

/** A pasted image, per chat: `id` once it is stored on the server, `failed` when it was refused. */
export interface ComposerImage { key: string; name: string; preview: string; id: string | null; failed: boolean }
const NO_IMAGES: readonly ComposerImage[] = [];
const images = new Map<string, readonly ComposerImage[]>();
const imagesOf = (sessionId: string) => images.get(sessionId) ?? NO_IMAGES;
function setImages(sessionId: string, next: readonly ComposerImage[]) {
  images.set(sessionId, next);
  draftListeners.forEach(listener => listener());
}
const forgetImages = (sessionId: string, ids: readonly string[]) => {
  if (ids.length) setImages(sessionId, imagesOf(sessionId).filter(image => !image.id || !ids.includes(image.id)));
};
/** Images of a queued message you take back to edit: stored already, shown without a preview. */
const restoreImages = (sessionId: string, ids: readonly string[]) => {
  if (ids.length) setImages(sessionId, [...imagesOf(sessionId), ...ids.map(id => ({ key: id, name: 'image', preview: '', id, failed: false }))]);
};
export const removeImage = (sessionId: string, key: string) => setImages(sessionId, imagesOf(sessionId).filter(image => image.key !== key));
export const useComposerImages = (sessionId: string) =>
  useSyncExternalStore(listener => { draftListeners.add(listener); return () => { draftListeners.delete(listener); }; }, () => imagesOf(sessionId));

export const IMAGE_TYPES: readonly string[] = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
export const IMAGE_BYTES_MAX = 10 * 1024 * 1024;

/** Shows the image at once and stores it on the server. Too large, or refused: the chip says so. */
export function addImage(sessionId: string, file: File) {
  const key = requestId();
  const update = (patch: Partial<ComposerImage>) => setImages(sessionId, imagesOf(sessionId).map(image => (image.key === key ? { ...image, ...patch } : image)));
  setImages(sessionId, [...imagesOf(sessionId), { key, name: file.name || 'image', preview: '', id: null, failed: file.size > IMAGE_BYTES_MAX }]);
  if (file.size > IMAGE_BYTES_MAX) return;
  const reader = new FileReader();
  reader.onerror = () => update({ failed: true });
  reader.onload = () => {
    const url = String(reader.result);
    update({ preview: url });
    api.nativeChatAttach(sessionId, { mediaType: file.type, data: url.slice(url.indexOf(',') + 1) })
      .then(stored => update({ id: stored.id }), () => update({ failed: true }));
  };
  reader.readAsDataURL(file);
}

/* ───────────── @ and / ───────────── */

export interface ComposerTrigger { kind: 'file' | 'command'; query: string; start: number }

/** What the text before the caret is asking for: a command at the very start, or a file after @. */
export function composerTrigger(text: string, caret: number): ComposerTrigger | null {
  const before = text.slice(0, caret);
  const command = /^\/([\w:.-]*)$/.exec(before);
  if (command) return { kind: 'command', query: command[1], start: 0 };
  const file = /(?:^|\s)@([^\s@]*)$/.exec(before);
  if (file) return { kind: 'file', query: file[1], start: caret - file[1].length - 1 };
  return null;
}

/** What up-arrow walks through: your messages, oldest first, without the engine's own wrapped commands. */
export function sentTexts(messages: readonly { role: string; text: string }[], running: string | null | undefined): string[] {
  const texts = messages.filter(message => message.role === 'user' && !message.text.trimStart().startsWith('<')).map(message => message.text);
  if (running && texts[texts.length - 1] !== running) texts.push(running);
  return texts;
}

/* ───────────── Pending send ───────────── */

/*
 * The one send whose outcome is not known yet, stored for this tab before it
 * leaves: after a reload it comes back unconfirmed, with its exact request
 * and text, so only that same request can be retried and
 * the server can recognise it. It is never sent again by itself. It goes
 * once the server has answered it (accepted or refused), a snapshot shows that
 * exact request, or you leave it behind yourself.
 */

const PENDING_KEY = 'mb.native-chat.pending:';
/** The composer's own limit. */
export const SEND_TEXT_MAX = 16_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
interface PendingSend { v: 1; requestId: string; text: string; options?: NativeChatSendOptions }

/** What a stored send ran with: anything else in the record means it is not ours. */
function validOptions(value: unknown): value is NativeChatSendOptions {
  if (value === undefined) return true;
  if (!value || typeof value !== 'object') return false;
  const { model, effort, attachments, delivery, intervention } = value as Record<string, unknown>;
  return (model === undefined || typeof model === 'string') && (effort === undefined || typeof effort === 'string')
    && (delivery === undefined || delivery === 'queue' || delivery === 'desktop')
    && (intervention === undefined || intervention === true)
    && (attachments === undefined || (Array.isArray(attachments) && attachments.every(id => typeof id === 'string' && UUID.test(id))));
}

function parsePending(raw: string | null): PendingSend | null {
  if (!raw || raw.length > SEND_TEXT_MAX * 6 + 2048) return null;
  let value: unknown;
  try { value = JSON.parse(raw); } catch { return null; }
  if (!value || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;
  const { requestId: id, text, options } = record;
  if (record.v !== 1 || typeof id !== 'string' || !UUID.test(id)) return null;
  if (typeof text !== 'string' || !text.trim() || text.length > SEND_TEXT_MAX) return null;
  if (!validOptions(options)) return null;
  return { v: 1, requestId: id, text, ...(options ? { options } : {}) };
}

/** The stored pending send of this conversation; anything malformed is dropped, never retried. */
function readPending(sessionId: string): PendingSend | null {
  try {
    const raw = sessionStorage.getItem(PENDING_KEY + sessionId);
    const pending = parsePending(raw);
    if (raw !== null && !pending) sessionStorage.removeItem(PENDING_KEY + sessionId);
    return pending;
  } catch { return null; }
}

/** Stored before the request leaves. False: this tab cannot keep it (no storage, or full). */
function savePending(sessionId: string, pending: Omit<PendingSend, 'v'>): boolean {
  try {
    sessionStorage.setItem(PENDING_KEY + sessionId, JSON.stringify({ v: 1, ...pending }));
    return parsePending(sessionStorage.getItem(PENDING_KEY + sessionId))?.requestId === pending.requestId;
  } catch { return false; }
}

/** Only that request's record: a different one stored since stays. */
function clearPending(sessionId: string, id: string) {
  try {
    if (parsePending(sessionStorage.getItem(PENDING_KEY + sessionId))?.requestId === id) sessionStorage.removeItem(PENDING_KEY + sessionId);
  } catch { /* Nothing was stored. */ }
}

/* ───────────── Store ───────────── */

const STREAM_RETRY_MS = 3000;
const FRESH_MS = 5000;

class NativeChatStore {
  private entries = new Map<string, Entry>();
  private listeners = new Set<() => void>();
  private readers = new Map<string, number>();
  private streams = new Map<string, EventSource>();
  private retry = new Map<string, number>();
  private loads = new Map<string, AbortController>();
  private readAt = new Map<string, number>();

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  get(sessionId: string): Entry {
    return this.entries.get(sessionId) ?? EMPTY;
  }

  private put(sessionId: string, patch: Partial<Entry>) {
    this.entries.set(sessionId, { ...this.get(sessionId), ...patch });
    this.listeners.forEach(listener => listener());
  }

  /** A new snapshot: notes a turn that ended while watched, confirms a lost send it now carries, and starts or stops the stream. */
  private adopt(sessionId: string, snapshot: NativeSessionIntegration) {
    const entry = this.get(sessionId);
    const before = entry.snapshot?.turn ?? null;
    const after = snapshot.turn;
    let settled = entry.settled;
    if (after && isTurnSettled(after) && (!before || before.id !== after.id || !isTurnSettled(before)) && (before !== null || entry.send.phase !== 'idle')) {
      settled = { turnId: after.id, at: Date.now() };
    }
    // The next queued message started straight after a reply: that reply ended here, even if no read saw it end.
    let trail = entry.trail;
    if (before && after && before.id !== after.id && isTurnActive(after)) {
      settled = { turnId: before.id, at: Date.now() };
      trail = [...trail.filter(turn => turn.id !== before.id), before];
    }
    // A message on its way to the queue, found in the snapshot: it arrived, whatever happened to its answer.
    const arrived = (id: string) => snapshot.queue?.some(item => item.id === id) || after?.requestId === id || after?.steers?.some(item=>item.id===id&&item.status==='accepted');
    const queueing = entry.queueing.some(item => arrived(item.id)) ? entry.queueing.filter(item => !arrived(item.id)) : entry.queueing;
    let send = entry.send;
    // A send whose acknowledgement was lost, found in the snapshot: it was accepted, and is not sent again.
    // A snapshot showing another turn proves nothing about it: it stays unconfirmed.
    if ((send.phase === 'lost' || send.phase === 'sending') && (after?.requestId === send.requestId || arrived(send.requestId))) {
      clearPending(sessionId, send.requestId);
      clearSentDraft(sessionId, send.text);
      send = { phase: 'accepted', requestId: send.requestId, turnId: after?.requestId === send.requestId ? after.id : null };
    } else if (send.phase === 'accepted' && !send.turnId && after?.requestId === send.requestId) send = { phase: 'accepted', requestId: send.requestId, turnId: after.id };
    this.readAt.set(sessionId, Date.now());
    this.put(sessionId, { snapshot, error: null, loading: false, settled, send, trail, queueing });
    this.syncStream(sessionId);
  }

  /** Reads the snapshot. Never starts a process. */
  load(sessionId: string) {
    this.loads.get(sessionId)?.abort();
    const controller = new AbortController();
    this.loads.set(sessionId, controller);
    this.put(sessionId, { loading: true });
    api.nativeChat(sessionId, controller.signal).then(
      snapshot => { if (!controller.signal.aborted) this.adopt(sessionId, snapshot); },
      error => {
        if (controller.signal.aborted || isAbort(error)) return;
        this.put(sessionId, { error: toFailure(error), loading: false });
      },
    ).finally(() => { if (this.loads.get(sessionId) === controller) this.loads.delete(sessionId); });
  }

  /** A view needs this conversation: read it once, and stream it while it is continued here. */
  watch(sessionId: string): () => void {
    this.readers.set(sessionId, (this.readers.get(sessionId) ?? 0) + 1);
    // Before the first read: a send left unconfirmed by a reload comes back as such, so the snapshot can settle it.
    this.restore(sessionId);
    const entry = this.get(sessionId);
    // Several parts of one page watch the same chat: one read serves them all; a view coming back later reads again.
    const fresh = Date.now() - (this.readAt.get(sessionId) ?? 0) < FRESH_MS;
    if (!entry.loading && !this.streams.has(sessionId) && !(entry.snapshot && fresh)) this.load(sessionId);
    else this.syncStream(sessionId);
    return () => {
      const left = (this.readers.get(sessionId) ?? 1) - 1;
      if (left > 0) { this.readers.set(sessionId, left); return; }
      this.readers.delete(sessionId);
      this.syncStream(sessionId);
    };
  }

  private wantsStream(sessionId: string) {
    const snapshot = this.get(sessionId).snapshot;
    if (!this.readers.has(sessionId) || !snapshot) return false;
    return snapshot.activated || isTurnActive(snapshot.turn) || snapshot.prompts.length > 0 || snapshot.handoff?.outcome === 'queued'
      || Boolean(snapshot.deliveries?.some(item => item.state !== 'replied'));
  }

  private syncStream(sessionId: string) {
    const open = this.streams.get(sessionId);
    if (!this.wantsStream(sessionId)) {
      if (open) { open.close(); this.streams.delete(sessionId); }
      window.clearTimeout(this.retry.get(sessionId));
      this.retry.delete(sessionId);
      if (this.get(sessionId).stream !== 'off') this.put(sessionId, { stream: 'off' });
      return;
    }
    if (open || this.retry.has(sessionId)) return;
    let source: EventSource;
    try { source = new EventSource(api.nativeChatEventsUrl(sessionId)); } catch { this.scheduleStream(sessionId); return; }
    this.streams.set(sessionId, source);
    source.addEventListener('state', event => {
      let snapshot: NativeSessionIntegration;
      try { snapshot = JSON.parse((event as MessageEvent<string>).data) as NativeSessionIntegration; } catch { return; }
      if (this.get(sessionId).stream !== 'live') this.put(sessionId, { stream: 'live' });
      this.adopt(sessionId, snapshot);
    });
    source.onopen = () => this.put(sessionId, { stream: 'live' });
    source.onerror = () => {
      if (source.readyState !== EventSource.CLOSED) { this.put(sessionId, { stream: 'reconnecting' }); return; }
      // Refused or ended by the server: read the snapshot again, then stream again if it is still needed.
      source.close();
      if (this.streams.get(sessionId) === source) this.streams.delete(sessionId);
      this.put(sessionId, { stream: 'reconnecting' });
      this.scheduleStream(sessionId);
    };
  }

  private scheduleStream(sessionId: string) {
    window.clearTimeout(this.retry.get(sessionId));
    this.retry.set(sessionId, window.setTimeout(() => {
      this.retry.delete(sessionId);
      if (!this.readers.has(sessionId)) return;
      this.load(sessionId);
    }, STREAM_RETRY_MS));
  }

  /* ── Actions ── */

  /** Your consent to continue this conversation here. Sends no message. */
  async activate(sessionId: string) {
    const previous = this.get(sessionId).activate;
    if (previous?.phase === 'sending') return;
    const id = previous?.phase === 'lost' ? previous.requestId : requestId();
    this.put(sessionId, { activate: { phase: 'sending', requestId: id } });
    try {
      const snapshot = await api.nativeChatActivate(sessionId, id);
      this.put(sessionId, { activate: null });
      this.adopt(sessionId, snapshot);
    } catch (error) {
      const failure = toFailure(error);
      this.put(sessionId, { activate: { phase: isLost(failure, error) ? 'lost' : 'refused', requestId: id, failure } });
      if (!isLost(failure, error)) this.load(sessionId);
    }
  }

  clearActivate(sessionId: string) { if (this.get(sessionId).activate?.phase !== 'sending') this.put(sessionId, { activate: null }); }

  /**
   * A new message. It shows in the thread now, and nothing about the conversation can hold it back: the server keeps it
   * until its thread is free. Refused only while an earlier send is unconfirmed. The first message of a chat is also your consent.
   */
  async send(sessionId: string, text: string, options: NativeChatSendOptions = {}): Promise<boolean> {
    // An unconfirmed send, here or stored by this tab before a reload, blocks any new one.
    if (this.restore(sessionId)) return false;
    if (this.get(sessionId).send.phase === 'sending' || text.length > SEND_TEXT_MAX) return false;
    return this.deliver(sessionId, requestId(), text, options);
  }

  /** The unconfirmed send again: same request, same text. */
  retrySend(sessionId: string): Promise<boolean> {
    const send = this.get(sessionId).send;
    if (send.phase !== 'lost') return Promise.resolve(false);
    return this.deliver(sessionId, send.requestId, send.text, send.options);
  }

  /**
   * Leaves an unconfirmed send behind, by your choice: its stored identity goes, its text returns to the
   * draft (unless you wrote something else there), and the next send is a new request.
   */
  abandonSend(sessionId: string) {
    const send = this.get(sessionId).send;
    if (send.phase !== 'lost') return;
    clearPending(sessionId, send.requestId);
    if (!readDraft(sessionId).trim()) writeDraft(sessionId, send.text);
    this.put(sessionId, { send: { phase: 'idle' } });
  }

  dismissSend(sessionId: string) {
    const phase = this.get(sessionId).send.phase;
    // An unconfirmed send is left only by `abandonSend`, never by closing a notice.
    if (phase === 'sending' || phase === 'lost') return;
    this.put(sessionId, { send: { phase: 'idle' } });
  }

  /** A pending send stored by this tab, back as unconfirmed. True when one is (or already was) unconfirmed. */
  private restore(sessionId: string): boolean {
    const send = this.get(sessionId).send;
    if (send.phase === 'sending' || send.phase === 'lost') return true;
    const pending = readPending(sessionId);
    if (!pending) return false;
    if (send.phase === 'accepted' && send.requestId === pending.requestId) { clearPending(sessionId, pending.requestId); return false; }
    this.put(sessionId, { send: { phase: 'lost', requestId: pending.requestId, text: pending.text, options: pending.options ?? {}, failure: null, persisted: true, restored: true } });
    return true;
  }

  /** The send that is leaving now, per chat: a message written meanwhile waits for its receipt. */
  private flights = new Map<string, Promise<boolean>>();
  private deliver(sessionId: string, id: string, text: string, options: NativeChatSendOptions): Promise<boolean> {
    const flight = this.deliverNow(sessionId, id, text, options);
    this.flights.set(sessionId, flight);
    void flight.finally(() => { if (this.flights.get(sessionId) === flight) this.flights.delete(sessionId); });
    return flight;
  }

  /**
   * A message written while the previous one still waits for its receipt (Sol review, PR 122). It shows at once as
   * queued, and goes to the server queue only after that receipt, so it can never overtake the first message. If the
   * first did not arrive, it returns to the draft: never lost, never sent twice.
   */
  async afterSend(sessionId: string, text: string, options: NativeChatSendOptions = {}) {
    const id = requestId();
    this.put(sessionId, { queueing: [...this.get(sessionId).queueing, { id, text, options, lost: false }] });
    const arrived = await (this.flights.get(sessionId) ?? Promise.resolve(true));
    if (arrived) { await this.enqueue(sessionId, text, options, id); return; }
    this.put(sessionId, { queueing: this.get(sessionId).queueing.filter(item => item.id !== id) });
    if (!readDraft(sessionId).trim()) writeDraft(sessionId, text);
  }

  private async deliverNow(sessionId: string, id: string, text: string, options: NativeChatSendOptions): Promise<boolean> {
    // Stored before the request leaves: whatever happens next, a reload still knows this exact request.
    const persisted = savePending(sessionId, { requestId: id, text, options });
    const restored = (() => { const send = this.get(sessionId).send; return send.phase === 'lost' && send.requestId === id && send.restored; })();
    this.put(sessionId, { send: { phase: 'sending', requestId: id, text, options, persisted } });
    try {
      const receipt=await api.nativeChatSend(sessionId, { requestId: id, text, ...options });
      if(receipt.outcome==='uncertain'){
        this.put(sessionId,{send:{phase:'lost',requestId:id,text,options,failure:null,persisted,restored}});
        this.load(sessionId);
        return false;
      }
      clearPending(sessionId, id);
      clearSentDraft(sessionId, text);
      forgetImages(sessionId, options.attachments ?? []);
      const entry = this.get(sessionId), turn = entry.snapshot?.turn;
      // A snapshot that already carries it has moved on from `sending`.
      if (entry.send.phase === 'sending' && entry.send.requestId === id) {
        this.put(sessionId, { send: { phase: 'accepted', requestId: id, turnId: receipt.turnId??(turn?.requestId === id ? turn.id : null), text } });
      }
      // The stream opens now if this message was your consent.
      if (entry.snapshot && !entry.snapshot.activated) { this.put(sessionId, { snapshot: { ...entry.snapshot, activated: true } }); this.syncStream(sessionId); }
      return true;
    } catch (error) {
      const failure = toFailure(error);
      if (isLost(failure, error)) {
        // Still unknown: the stored identity stays, and only this same request can be sent.
        this.put(sessionId, { send: { phase: 'lost', requestId: id, text, options, failure, persisted, restored } });
        return false;
      }
      // A definite refusal (a queue that is full, an image that is gone): it did not go. Its identity goes; the text stays in the draft.
      clearPending(sessionId, id);
      if (!readDraft(sessionId).trim()) writeDraft(sessionId, text);
      this.put(sessionId, { send: { phase: 'refused', failure } });
      this.load(sessionId);
      return false;
    }
  }

  /** A message for after this reply, at once on screen. A lost answer keeps it, to send under the same request. */
  async enqueue(sessionId: string, text: string, options: NativeChatSendOptions = {}, retryId?: string) {
    const id = retryId ?? requestId();
    const others = this.get(sessionId).queueing.filter(item => item.id !== id);
    this.put(sessionId, { queueing: [...others, { id, text, options, lost: false }] });
    const without = () => this.get(sessionId).queueing.filter(item => item.id !== id);
    try {
      const snapshot = await api.nativeChatQueue(sessionId, { requestId: id, text, ...options });
      forgetImages(sessionId, options.attachments ?? []);
      this.put(sessionId, { queueing: without() });
      this.adopt(sessionId, snapshot);
    } catch (error) {
      const failure = toFailure(error);
      if (isLost(failure, error)) {
        this.put(sessionId, { queueing: this.get(sessionId).queueing.map(item => (item.id === id ? { ...item, lost: true } : item)) });
        return;
      }
      // A definite refusal: nothing is queued, and your text comes back.
      if (!readDraft(sessionId).trim()) writeDraft(sessionId, text);
      this.put(sessionId, { queueing: without(), send: { phase: 'refused', failure } });
    }
  }

  retryQueueing(sessionId: string, id: string) {
    const item = this.get(sessionId).queueing.find(entry => entry.id === id);
    if (item) void this.enqueue(sessionId, item.text, item.options, id);
  }

  dropQueueing(sessionId: string, id: string) {
    this.put(sessionId, { queueing: this.get(sessionId).queueing.filter(item => item.id !== id) });
  }

  /** Withdraw first. A failed withdrawal must never create a second, editable copy. */
  async editQueued(sessionId: string, itemId: string) {
    const entry = this.get(sessionId);
    const item = entry.snapshot?.queue.find(queued => queued.id === itemId);
    if (!item || !entry.snapshot) return;
    let snapshot:NativeSessionIntegration;
    try{snapshot=await api.nativeChatQueueRemove(sessionId,itemId,true);}catch(error){
      this.put(sessionId,{send:{phase:'refused',failure:toFailure(error)}});this.load(sessionId);return;
    }
    // A racing turn took it before withdrawal. It belongs to that turn now.
    if(snapshot.turn?.requestId===itemId||snapshot.turn?.steers?.some(message=>message.id===itemId)){this.adopt(sessionId,snapshot);return;}
    if (entry.send.phase === 'accepted' && entry.send.requestId === itemId) this.put(sessionId, { send: { phase: 'idle' } });
    this.adopt(sessionId,snapshot);
    const draft = readDraft(sessionId);
    writeDraft(sessionId, draft.trim() ? `${draft}\n${item.text}` : item.text);
    restoreImages(sessionId, item.images);
  }

  async removeQueued(sessionId: string, itemId: string) {
    const entry = this.get(sessionId);
    if (entry.send.phase === 'accepted' && entry.send.requestId === itemId) this.put(sessionId, { send: { phase: 'idle' } });
    if (entry.snapshot) this.put(sessionId, { snapshot: { ...entry.snapshot, queue: entry.snapshot.queue.filter(queued => queued.id !== itemId) } });
    await this.queueAction(sessionId, () => api.nativeChatQueueRemove(sessionId, itemId));
  }

  /** "Send now": your decision, after a stop or a refusal. */
  async sendQueued(sessionId: string, itemId: string) {
    await this.queueAction(sessionId, () => api.nativeChatQueueSend(sessionId, itemId));
  }

  private async queueAction(sessionId: string, action: () => Promise<NativeSessionIntegration>) {
    try { this.adopt(sessionId, await action()); } catch (error) {
      this.put(sessionId, { send: { phase: 'refused', failure: toFailure(error) } });
      this.load(sessionId);
    }
  }

  clearTrail(sessionId: string) { if (this.get(sessionId).trail.length) this.put(sessionId, { trail: [] }); }

  /** Interrupts the board-owned turn named, and only it. */
  async stop(sessionId: string, turnId: string) {
    const previous = this.get(sessionId).stop;
    if (previous?.phase === 'sending') return;
    const id = previous?.phase === 'lost' ? previous.requestId : requestId();
    this.put(sessionId, { stop: { phase: 'sending', requestId: id } });
    try {
      const snapshot = await api.nativeChatStop(sessionId, id, turnId);
      this.put(sessionId, { stop: null });
      this.adopt(sessionId, snapshot);
    } catch (error) {
      const failure = toFailure(error);
      this.put(sessionId, { stop: { phase: isLost(failure, error) ? 'lost' : 'refused', requestId: id, failure } });
    }
  }

  clearStop(sessionId: string) { if (this.get(sessionId).stop?.phase !== 'sending') this.put(sessionId, { stop: null }); }

  /**
   * Your answer to one prompt, with a fresh request. While an earlier answer is unconfirmed,
   * only `retryAnswer` may send: the same request with the same answer, never a different one under its identity.
   */
  answer(sessionId: string, input: AnswerChoice) {
    const previous = this.get(sessionId).answers[input.promptId];
    if (previous?.phase === 'sending' || previous?.phase === 'lost') return Promise.resolve();
    return this.deliverAnswer(sessionId, requestId(), input);
  }

  retryAnswer(sessionId: string, promptId: string) {
    const previous = this.get(sessionId).answers[promptId];
    if (previous?.phase !== 'lost') return Promise.resolve();
    return this.deliverAnswer(sessionId, previous.requestId, previous.input);
  }

  private async deliverAnswer(sessionId: string, id: string, input: AnswerChoice) {
    const answers = (patch: AnswerAttempt | null) => {
      const next = { ...this.get(sessionId).answers };
      if (patch) next[input.promptId] = patch; else delete next[input.promptId];
      return next;
    };
    this.put(sessionId, { answers: answers({ phase: 'sending', requestId: id, input }) });
    try {
      const snapshot = await api.nativeChatAnswer(sessionId, { ...input, requestId: id });
      this.put(sessionId, { answers: answers(null) });
      this.adopt(sessionId, snapshot);
    } catch (error) {
      const failure = toFailure(error);
      this.put(sessionId, { answers: answers({ phase: isLost(failure, error) ? 'lost' : 'refused', requestId: id, failure, input }) });
      if (!isLost(failure, error)) this.load(sessionId);
    }
  }

  clearAnswer(sessionId: string, promptId: string) {
    const answers = { ...this.get(sessionId).answers };
    if (answers[promptId]?.phase === 'sending') return;
    delete answers[promptId];
    this.put(sessionId, { answers });
  }

  /** Shows, opens or moves the same conversation. A retry of an unconfirmed attempt carries the same request. */
  async open(sessionId: string, target: NativeDestination, when: NativeChatOpenInput['when']): Promise<OpenAttempt> {
    const previous = this.get(sessionId).open;
    if (previous?.phase === 'sending') return previous;
    const same = previous && (previous.phase === 'lost' || previous.phase === 'uncertain') && previous.target === target && previous.when === when;
    const id = same ? previous.requestId : requestId();
    const base = { target, when, requestId: id };
    this.put(sessionId, { open: { ...base, phase: 'sending', receipt: null, failure: null } });
    let next: OpenAttempt;
    try {
      const receipt = await api.nativeChatOpen(sessionId, { requestId: id, target, when });
      // Success only from an outcome that says so; any other (or an unknown one) is not claimed as done.
      const phase = receipt.outcome === 'refused' ? 'refused'
        : SUCCESS.has(receipt.outcome) && !SAME_IDENTITY.has(receipt.code) && receipt.target === target ? 'answered' : 'uncertain';
      next = { ...base, phase, receipt, failure: null };
    } catch (error) {
      const failure = toFailure(error);
      next = { ...base, phase: isLost(failure, error) ? 'lost' : 'refused', receipt: null, failure };
    }
    this.put(sessionId, { open: next.phase === 'answered' ? null : next });
    // Ownership may have moved: read it again rather than guess.
    this.load(sessionId);
    return next;
  }

  clearOpen(sessionId: string) { if (this.get(sessionId).open?.phase !== 'sending') this.put(sessionId, { open: null }); }

  dismissTurn(sessionId: string, turnId: string) {
    const entry = this.get(sessionId);
    if (!entry.dismissed.includes(turnId)) this.put(sessionId, { dismissed: [...entry.dismissed, turnId] });
    try { localStorage.setItem(DISMISSED_KEY + sessionId, turnId); } catch { /* In memory only: a reload shows it again. */ }
  }
}

export const nativeChatStore = new NativeChatStore();

/** The native integration of one conversation, read once and streamed while it is continued here. `null`: nothing is read. */
export function useNativeChat(sessionId: string | null): Entry {
  useEffect(() => (sessionId ? nativeChatStore.watch(sessionId) : undefined), [sessionId]);
  return useSyncExternalStore(nativeChatStore.subscribe, () => (sessionId ? nativeChatStore.get(sessionId) : EMPTY));
}

/* ───────────── Words ───────────── */

/** A server code in the interface language: this chat's own first, then the native actions' dictionary. */
export function chatReason(code: string | null | undefined, t: Messages): string | null {
  if (!code) return null;
  return t.nativeChat.codes[code] ?? nativeReason(code, t);
}

/** The provider's own app, by name. */
export const appName = (provider: AgentSession['provider'] | null, t: Messages) =>
  provider === 'codex' ? t.nativeChat.app.codex : provider === 'claude' ? t.nativeChat.app.claude : t.nativeChat.app.other;

export const targetName = (target: NativeDestination, provider: AgentSession['provider'] | null, t: Messages) =>
  target === 'iterm' ? t.nativeChat.iterm : appName(provider, t);

export type ChatStatus = 'running' | 'continuing' | 'desktop' | 'terminal' | 'background' | 'none' | 'unknown';

/** Continued here: by your consent, and nothing else holds it (between turns no process may run at all). */
export const isContinuedHere = (snapshot: NativeSessionIntegration) =>
  snapshot.activated && (snapshot.owner === 'board' || snapshot.owner === 'none');

/** What can hold a Claude thread you already continue here: your message waits for it, so it takes no box away. */
const HOLD_ONLY_DELAYS: ReadonlySet<string> = new Set(['NATIVE_OWNED_ELSEWHERE', 'NATIVE_OWNER_UNVERIFIED', 'NATIVE_PRESENCE_UNAVAILABLE', 'PERSONAL_RUN_BUSY', 'NATIVE_BUSY']);
/** The box shows: a thread you can send to now (open and idle in Claude too: the send closes it there), or one your message would wait for. */
export const canWrite = (snapshot: NativeSessionIntegration) =>
  isContinuedHere(snapshot) || snapshot.canActivate || snapshot.canSend
  || (snapshot.activated && snapshot.provider === 'claude' && snapshot.reason !== null && HOLD_ONLY_DELAYS.has(snapshot.reason));

/** The messages you sent that wait for their turn, in order: on screen in the thread from the moment you press Enter. */
export function outgoingMessages(entry: Entry): { id: string; text: string; images: number; held: boolean }[] {
  const send = entry.send, turn = entry.snapshot?.turn ?? null;
  const saved = (entry.snapshot?.queue ?? []).filter(item => item.sending&&!isTurnActive(turn)).map(item => ({ id: item.id, text: item.text, images: item.images.length, held: true }));
  const moving = send.phase === 'sending' ? send.text : send.phase === 'accepted' ? send.text ?? null : null;
  if (moving === null || send.phase === 'idle' || send.phase === 'lost' || send.phase === 'refused') return saved;
  // A send that has not reached a snapshot yet. A turn, a queue entry or a Desktop delivery (#321) with its request is the same message.
  if (entry.snapshot?.deliveries?.some(item => item.requestId === send.requestId) || turn?.requestId === send.requestId || turn?.steers?.some(item=>item.id===send.requestId) || entry.snapshot?.queue?.some(item=>item.id===send.requestId) || saved.some(item => item.id === send.requestId)) return saved;
  return [...saved, { id: send.requestId, text: moving, images: 0, held: false }];
}

/** #321: a delivery to Desktop with no reply this long says so plainly, never an endless "Starting". */
export const DELIVERY_QUIET_MS = 120_000;
/** A history row can carry a clock a little behind the Board's. */
const DELIVERY_SLACK_MS = 60_000;

/**
 * #321: messages handed to the chat Claude Desktop holds open that the history does not show yet (the transcript has not
 * written them, or the history was not read again since). The history shows each one in its place once it has it.
 */
export function deliveriesToShow(entry: Entry, messages: readonly { role: string; text: string; createdAt?: string | null }[]): NativeChatDeliveryState[] {
  const deliveries = entry.snapshot?.deliveries ?? [];
  if (!deliveries.length) return [];
  const used = new Set<number>();
  return deliveries.filter(delivery => {
    const since = Date.parse(delivery.deliveredAt) - DELIVERY_SLACK_MS;
    const index = messages.findIndex((message, i) => !used.has(i) && message.role === 'user' && message.text.trimEnd() === delivery.text.trimEnd()
      && !(message.createdAt && Date.parse(message.createdAt) < since));
    if (index < 0) return true;
    used.add(index);
    return false;
  });
}

/**
 * #321: the one line for the latest message handed to Desktop that has no reply yet, read from the transcript's state:
 * `working` while its turn runs, `delivered` until it starts, `quiet` after two minutes without a reply. Null once it replied.
 */
export function deliveryWait(entry: Entry, now: number): { delivery: NativeChatDeliveryState; phase: 'delivered' | 'working' | 'quiet' } | null {
  const delivery = entry.snapshot?.deliveries?.at(-1);
  if (!delivery || delivery.state === 'replied') return null;
  if (delivery.state === 'working') return { delivery, phase: 'working' };
  return { delivery, phase: now - Date.parse(delivery.deliveredAt) >= DELIVERY_QUIET_MS ? 'quiet' : 'delivered' };
}

/**
 * The Board stopped this turn because another process took its thread. It keeps your message and what it wrote: the history
 * may not hold its last words, since an engine writes a reply only when that reply is complete.
 */
const DISMISSED_KEY = 'mb.native-chat.dismissed:';
/** You closed this turn's notice. A turn that stays until closed does not come back at the next reload. */
export function turnDismissed(entry: Entry, sessionId: string | null, turnId: string): boolean {
  if (entry.dismissed.includes(turnId)) return true;
  try { return sessionId !== null && localStorage.getItem(DISMISSED_KEY + sessionId) === turnId; } catch { return false; }
}

export const stoppedForHolder = (turn: Turn | null | undefined) => turn?.status === 'interrupted' && (turn.error === 'NATIVE_EXTERNAL_WRITER' || turn.error === 'NATIVE_PRESENCE_UNAVAILABLE');

/** The one quiet line for a message that waits: never a code. `until`: when a wait for Desktop ends, as a clock time (#335). */
export function waitText(code: string | null, t: Messages, until?: string | null): string {
  const w = t.nativeChat.waits;
  switch (code) {
    case null: return t.nativeChat.live.starting;
    case 'NATIVE_TURN_RUNNING': return until ? w.turnInClaudeUntil(until) : w.turnInClaude;
    case 'NATIVE_DESKTOP_WAIT_EXPIRED': return w.desktopWaitExpired;
    case 'NATIVE_DESKTOP_INBOX_FAILED': return w.desktopInboxFailed;
    case 'NATIVE_BACKGROUND_WORK': return w.jobInClaude;
    case 'NATIVE_PROMPT_PENDING': return w.questionInClaude;
    case 'NATIVE_RELEASE_FAILED': case 'NATIVE_RELEASE_UNVERIFIED': case 'NATIVE_OWNER_UNVERIFIED': case 'NATIVE_OWNER_UNCERTAIN': case 'NATIVE_PRESENCE_UNAVAILABLE': return w.notConfirmed;
    case 'NATIVE_HELD_IN_CLAUDE': return w.openInClaude;
    case 'NATIVE_OWNED_ELSEWHERE': return w.heldElsewhere;
    case 'PERSONAL_RUN_BUSY': case 'NATIVE_BUSY': return w.turnHere;
    default: return w.other;
  }
}

/**
 * #335: the Board runs this Claude chat here (a turn runs, or its last turn was the Board's after it took the chat from
 * Desktop): the thread says "Running here · Open in Desktop" so that he can hand it back.
 */
export function runningHere(snapshot: NativeSessionIntegration): boolean {
  if (snapshot.provider !== 'claude' || snapshot.owner === 'desktop' || snapshot.owner === 'terminal') return false;
  return isTurnActive(snapshot.turn) || Boolean(snapshot.turn?.closedInClaude && (snapshot.owner === 'none' || snapshot.owner === 'board'));
}

/** One status, from the snapshot alone: an owner the server does not know is unknown, never idle. */
export function chatStatus(snapshot: NativeSessionIntegration): ChatStatus {
  if (snapshot.owner === 'board' || isContinuedHere(snapshot)) return isTurnActive(snapshot.turn) ? 'running' : 'continuing';
  if (snapshot.owner === 'desktop' || snapshot.owner === 'terminal' || snapshot.owner === 'background' || snapshot.owner === 'none') return snapshot.owner;
  return 'unknown';
}

/** A link a prompt asks you to open: only web addresses become links; anything else stays text. */
export function safeUrl(value: string | null): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null;
  } catch { return null; }
}

/* ───────────── Open in ───────────── */

export interface PrimaryDestination {
  target: NativeDestination;
  kind: 'show' | 'open' | 'handoff';
  when: NativeChatOpenInput['when'];
  enabled: boolean;
  reason: string | null;
}

 
export function primaryDestination(snapshot: NativeSessionIntegration | null, session: Pick<AgentSession, 'provider' | 'desktopConversation'>): PrimaryDestination {
  const last: NativeDestination = session.provider === 'claude' && !session.desktopConversation ? 'iterm' : 'desktop';
  if (!snapshot) return { target: last, kind: 'open', when: 'now', enabled: true, reason: null };
  const other: NativeDestination = last === 'iterm' ? 'desktop' : 'iterm';
  const pick = (target: NativeDestination): PrimaryDestination => {
    const place = snapshot.destinations[target];
    const when = place.kind === 'handoff' && isTurnActive(snapshot.turn) ? 'after-turn' : 'now';
    return { target, kind: place.kind, when, enabled: place.enabled, reason: place.reason };
  };
  for (const target of [last, other]) if (snapshot.destinations[target].kind === 'show' && snapshot.destinations[target].enabled) return pick(target);
  if (snapshot.destinations[last].enabled) return pick(last);
  if (snapshot.destinations[other].enabled) return pick(other);
  return pick(last);
}

const shellWord = (value: string) => (/^[\w./-]+$/.test(value) ? value : `'${value.replace(/'/g, `'"'"'`)}'`);

/**
 * The command that resumes this exact conversation in any terminal, in its own folder. Null when the
 * conversation has no native ID to resume. Pasting it while another process holds the conversation
 * starts a second one: the menu says so beside the copy.
 */
export function resumeCommand(session: Pick<AgentSession, 'provider' | 'nativeId' | 'directory'>): string | null {
  if (!session.nativeId || !UUID.test(session.nativeId)) return null;
  const run = session.provider === 'claude' ? `claude --resume ${session.nativeId}`
    : session.provider === 'codex' ? `codex resume ${session.nativeId}` : null;
  if (!run) return null;
  return session.directory ? `cd ${shellWord(session.directory)} && ${run}` : run;
}
