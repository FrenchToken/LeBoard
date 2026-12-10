import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import type { ArtifactDetail } from '../../shared/artifacts';
import { api } from '../api';
import { requestId as newIdentity } from './uuid';
import { DRAFT_MAX, acceptPageDraft, currentOf, draftKey, peekDraft, questionState, subscribeDrafts, syncDraft, type ResponseState } from './artifacts';

/*
 * The optional author bridge between the board and a bridge-aware document
 * page. Scoped draft and resume synchronization only: never an agent, a
 * submission, a review or a general Board API.
 *
 * - The parent holds the exact iframe and a fresh nonce for each load. The
 *   frame stays sandboxed (`allow-scripts`, no same-origin), so its origin is
 *   opaque: the one `init` message goes to that exact window with target '*'.
 * - Accepted from the page, and only from that window, with origin "null",
 *   this load's nonce, this document and revision: `hello` (asks for init
 *   again), `ready` (completes the handshake), `draft`, `position` and
 *   `focus-question`, each bounded in size and rate, for registered questions
 *   only. Anything else (submit, review, launch, URLs) is ignored.
 * - A page draft goes through the same versioned drafts as the board's editor
 *   and is held, never applied, when it could replace text the page has not
 *   seen. The parent answers with `state` receipts after its own saves.
 * - Send and Review remain the board's own buttons, outside the frame.
 *
 * Legacy pages never send `ready`: they stay unmodified, with their notice.
 */

export const BRIDGE_PROTOCOL = 'master-board.artifact/1';
/** Serialized bound, in UTF-16 units: room for a full draft even when JSON escaping doubles it, never unbounded. */
const MAX_MESSAGE = 100_000;
const MARKER = /^[A-Za-z0-9 _.:#-]{1,120}$/;
/** How the first bridge version stored a page marker in `position`; read for compatibility, never written. */
const LEGACY_PREFIX = 'page:';
const RATE_WINDOW = 2_000;
const RATE_MAX = 40;
const POSITION_EVERY = 5_000;
const HELLO_MAX = 5;

export type BridgeStatus = 'legacy' | 'connected';
/** `too-long`: over the server's draft limit. `not-seen`: applying it could replace text the page has not seen. */
type HeldReason = 'too-long' | 'not-seen';

/** The page marker for the revision shown: `pagePosition`, else one stored by the first bridge version. */
function pageMarkerOf(artifact: ArtifactDetail['artifact']): string | null {
  if (artifact.pagePosition) return artifact.pagePosition;
  return artifact.position?.startsWith(LEGACY_PREFIX) ? artifact.position.slice(LEGACY_PREFIX.length) : null;
}

/** `none`: the server holds no draft for this question yet. `saved` only ever follows a server receipt. */
type DraftReceipt = { status: 'none' | 'saved' | 'unsaved' | 'saving' | 'unconfirmed' | 'conflict' | 'error' | 'held'; version: number; savedAt: string | null; text: string };

interface Inbound { protocol: string; type: string; nonce?: unknown; artifactId?: unknown; revision?: unknown; questionId?: unknown; text?: unknown; baseVersion?: unknown; marker?: unknown }

function receiptOf(key: string, held: boolean): DraftReceipt | null {
  const entry = peekDraft(key);
  if (!entry) return null;
  const status: DraftReceipt['status'] = held ? 'held'
    : entry.status === 'clean' ? (entry.base.version > 0 && entry.base.savedAt ? 'saved' : 'none')
      : entry.status === 'dirty' ? 'unsaved' : entry.status === 'uncertain' ? 'unconfirmed' : entry.status;
  // The saved text and its version: what the board holds, never an unsaved guess.
  return { status, version: entry.base.version, savedAt: entry.base.savedAt, text: entry.base.text };
}

export function useArtifactBridge(frame: RefObject<HTMLIFrameElement | null>, detail: ArtifactDetail, onFocusQuestion: (questionId: string) => void, currentQuestion: string | null) {
  const [status, setStatus] = useState<BridgeStatus>('legacy');
  const nonce = useRef<string | null>(null);
  const latest = useRef(detail);
  latest.current = detail;
  const focus = useRef(onFocusQuestion);
  focus.current = onFocusQuestion;
  const selected = useRef(currentQuestion);
  selected.current = currentQuestion;
  const sent = useRef(new Map<string, string>());
  const rate = useRef<number[]>([]);
  const hellos = useRef(0);
  const position = useRef<{ marker: string | null; timer: number | undefined; last: number }>({ marker: null, timer: undefined, last: 0 });
  const connected = useRef(false);
  const toldMarker = useRef<string | null>(null);

  const artifactId = detail.artifact.id;
  const revision = detail.artifact.revision;
  const questionIds = detail.questions.map(question => question.id);
  const questionKey = questionIds.join('\n');

  const post = useCallback((message: Record<string, unknown>) => {
    const target = frame.current?.contentWindow;
    if (!target || !nonce.current) return;
    const { artifact } = latest.current;
    // The frame's origin is opaque: '*' is the only target that reaches it, and this exact window is the only recipient.
    target.postMessage({ protocol: BRIDGE_PROTOCOL, nonce: nonce.current, artifactId: artifact.id, revision: artifact.revision, ...message }, '*');
  }, [frame]);

  const init = useCallback(() => {
    const current = latest.current;
    const { artifact } = current;
    const drafts = current.questions.map(question => {
      const key = draftKey(artifact.id, artifact.revision, question.id);
      const held = peekDraft(key);
      const server = current.drafts.find(draft => draft.questionId === question.id && draft.revision === artifact.revision);
      return { questionId: question.id, text: held?.base.text ?? server?.text ?? '', version: held?.base.version ?? server?.version ?? 0, savedAt: held?.base.savedAt ?? server?.savedAt ?? null };
    });
    toldMarker.current = pageMarkerOf(artifact);
    post({
      type: 'init',
      questions: current.questions.map(question => question.id),
      drafts,
      position: toldMarker.current,
      limits: { draft: DRAFT_MAX },
      currentQuestion: selected.current,
      // Said explicitly, so a page never assumes more: no submission and no review through the frame.
      features: { draft: true, position: true, focusQuestion: true, state: true, submit: false, review: false },
    });
  }, [post]);

  /** Each load of the frame is a new page: a new nonce, a new handshake. */
  const onLoad = useCallback(() => {
    nonce.current = newIdentity();
    connected.current = false;
    sent.current.clear();
    hellos.current = 0;
    setStatus('legacy');
    init();
  }, [init]);

  /** `held`: why the page's last draft was not applied, said in its receipt. */
  const sendReceipts = useCallback((only: string | null = null, heldFor: HeldReason | null = null) => {
    const held = heldFor !== null;
    if (!connected.current) return;
    const current = latest.current;
    const { artifact } = current;
    for (const question of current.questions) {
      if (only && question.id !== only) continue;
      const key = draftKey(artifact.id, artifact.revision, question.id);
      const draft = receiptOf(key, held && question.id === only);
      // Only attempts on this question as it reads now: feedback on an earlier scenario never opens this one's explanation.
      const response: ResponseState = questionState(question.id, current.attempts, current.drafts, currentOf(question, artifact.revision));
      const signature = JSON.stringify([draft?.status, draft?.version, response]);
      if (!held && sent.current.get(question.id) === signature) continue;
      sent.current.set(question.id, signature);
      post({ type: 'state', questionId: question.id, draft, response, ...(held && question.id === only ? { reason: heldFor } : {}) });
    }
  }, [post]);

  // Receipts after the board's own saves, and when attempts or reviews change.
  useEffect(() => subscribeDrafts(() => sendReceipts()), [sendReceipts]);
  useEffect(() => {
    for (const question of detail.questions) {
      const key = draftKey(artifactId, revision, question.id);
      if (peekDraft(key)) syncDraft(key, detail.drafts.find(draft => draft.questionId === question.id && draft.revision === revision));
    }
    sendReceipts();
    // The page marker as the server now holds it for this revision, once it differs from what the page was told.
    const marker = pageMarkerOf(detail.artifact);
    if (connected.current && marker !== toldMarker.current) { toldMarker.current = marker; post({ type: 'state', position: marker }); }
  }, [detail, artifactId, revision, sendReceipts, post]);

  // The board's own selection, told to a connected page.
  useEffect(() => { if (connected.current && currentQuestion) post({ type: 'focus', questionId: currentQuestion }); }, [currentQuestion, post]);

  useEffect(() => {
    function savePosition(marker: string) {
      const state = position.current;
      state.marker = marker;
      window.clearTimeout(state.timer);
      const wait = Math.max(0, state.last + POSITION_EVERY - Date.now());
      state.timer = window.setTimeout(() => {
        state.last = Date.now();
        const value = state.marker;
        if (!value) return;
        // The page's own resume marker, kept apart from the question you were on, for the revision shown. Never read or learned.
        const { artifact } = latest.current;
        void api.artifactPreferences(artifact.id, { pagePosition: value, revision: artifact.revision }).catch(() => undefined);
      }, wait);
    }

    function onMessage(event: MessageEvent) {
      const frameWindow = frame.current?.contentWindow;
      if (!frameWindow || event.source !== frameWindow || event.origin !== 'null') return;
      const data = event.data as Inbound | null;
      if (!data || typeof data !== 'object' || Array.isArray(data) || data.protocol !== BRIDGE_PROTOCOL || typeof data.type !== 'string') return;
      let size = 0;
      try { size = JSON.stringify(data).length; } catch { return; }
      if (size > MAX_MESSAGE) return;
      const now = Date.now();
      rate.current = rate.current.filter(at => now - at < RATE_WINDOW);
      if (rate.current.length >= RATE_MAX) return;
      rate.current.push(now);

      const { artifact, questions } = latest.current;
      // Before any nonce check: a page whose script started late asks for init again, a few times per load.
      if (data.type === 'hello') {
        if (nonce.current && hellos.current < HELLO_MAX) { hellos.current += 1; init(); }
        return;
      }
      if (!nonce.current || data.nonce !== nonce.current || data.artifactId !== artifact.id || data.revision !== artifact.revision) return;
      const registered = (id: unknown): id is string => typeof id === 'string' && questions.some(question => question.id === id);

      switch (data.type) {
        case 'ready':
          if (!connected.current) { connected.current = true; setStatus('connected'); sendReceipts(); }
          return;
        case 'draft': {
          if (!connected.current || !registered(data.questionId) || typeof data.text !== 'string') return;
          // Over the server's limit: refused here with a receipt, so the page can say so; nothing is cut.
          if (data.text.length > DRAFT_MAX) { sendReceipts(data.questionId, 'too-long'); return; }
          const baseVersion = typeof data.baseVersion === 'number' && Number.isInteger(data.baseVersion) && data.baseVersion >= 0 ? data.baseVersion : -1;
          const server = latest.current.drafts.find(draft => draft.questionId === data.questionId && draft.revision === artifact.revision);
          const outcome = acceptPageDraft(artifact.id, artifact.revision, data.questionId, server, data.text, baseVersion);
          sendReceipts(data.questionId, outcome === 'held' ? 'not-seen' : null);
          return;
        }
        case 'position':
          if (!connected.current || typeof data.marker !== 'string' || !MARKER.test(data.marker)) return;
          savePosition(data.marker);
          return;
        case 'focus-question':
          if (!connected.current || !registered(data.questionId)) return;
          focus.current(data.questionId);
          return;
        default:
          // submit, review, launch, navigation, URLs, paths: not part of this bridge.
          return;
      }
    }
    window.addEventListener('message', onMessage);
    return () => {
      window.removeEventListener('message', onMessage);
      window.clearTimeout(position.current.timer);
    };
  }, [frame, init, sendReceipts]);

  // Registered questions read differently: the same page gets a fresh nonce and a new handshake, never stale IDs.
  useEffect(() => {
    if (nonce.current) onLoad();
    // Only when the document's identity or questions change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [artifactId, revision, questionKey]);

  return { status, onLoad };
}
