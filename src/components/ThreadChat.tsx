import { ownerName } from '../../shared/board-settings';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { ThreadChatPreview, ThreadChatReceipt, ThreadChatSend } from '../../shared/comment-threads';
import { noteThreadUrl } from '../../shared/page-notes';
import { api, toFailure } from '../api';
import { useSessionHistory } from '../lib/history';
import { nativeChatStore } from '../lib/nativeChat';
import { useSessionHolds } from '../lib/sessionHolds';
import { requestId } from '../lib/uuid';
import { companionStore } from '../state/companion';
import { SessionConversation } from '../views/Sessions';
import { useI18n } from '../i18n';
import { Link } from '../router';

interface ThreadChat {
  preview: ThreadChatPreview;
  cancel: () => void;
  sent: () => void;
  receipt: ThreadChatReceipt | null;
}
let current: ThreadChat | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach(listener => listener());
export function useThreadChat() {
  return useSyncExternalStore(listener => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => current, () => null);
}
export function openThreadChat(preview: ThreadChatPreview, cancel: () => void, sent: () => void) {
  // This transient draft never replaces a draft already typed in the agent's normal chat composer.
  current = { preview, cancel, sent, receipt: null }; emit(); companionStore.setOpen(true);
}
/**
 * A send whose answer never arrived, kept per thread outside the pane. Folding or closing the chat unmounts the
 * pane; reopening the same thread resumes this attempt, and Retry reuses its request id, so the server sees one send.
 */
interface PendingSend { input: ThreadChatSend; text: string }
const PENDING_KEY = 'master-board:thread-chat-pending';
function readPending(): Record<string, PendingSend> {
  try { return JSON.parse(sessionStorage.getItem(PENDING_KEY) ?? '{}') as Record<string, PendingSend>; } catch { return {}; }
}
function writePending(noteId: string, value: PendingSend | null) {
  const all = readPending();
  if (value) all[noteId] = value; else delete all[noteId];
  try { sessionStorage.setItem(PENDING_KEY, JSON.stringify(all)); } catch { /* Storage can be unavailable; the attempt then lasts for this pane only. */ }
}
export const pendingThreadSend = (noteId: string): PendingSend | null => readPending()[noteId] ?? null;

export function closeThreadChat() {
  const previous = current; current = null; emit(); previous?.cancel();
}

/** The side chat's regular history, with a single Board-built continuation composer until Send succeeds. */
export function ThreadChatPane({ chat }: { chat: ThreadChat }) {
  const { preview } = chat;
  const { t } = useI18n();
  const copy = t.pageNotes.threadChat;
  const history = useSessionHistory(preview.target.sessionId);
  const { holds } = useSessionHolds(preview.target.sessionId, history.session, false);
  const noteId = preview.fromNote.noteId;
  const [resumed] = useState(() => pendingThreadSend(noteId));
  const [text, setText] = useState(resumed?.text ?? copy.prefix);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(resumed ? copy.unconfirmed : null);
  const [uncertain, setUncertain] = useState(Boolean(resumed));
  const attempt = useRef<ThreadChatSend | null>(resumed?.input ?? null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { textarea.current?.focus(); }, []);
  const cancel = () => { if (!busy && !uncertain) { closeThreadChat(); companionStore.setOpen(false); } };
  const send = async () => {
    if (busy) return;
    setBusy(true); setError(null);
    const input = attempt.current ?? { requestId: requestId(), expectedRevision: preview.revision, continuation: text.startsWith(copy.prefix.trimEnd()) ? text.slice(copy.prefix.trimEnd().length).replace(/^\s/, '') : text };
    attempt.current = input;
    // Kept before the request leaves, so that a pane closed while it travels still resumes the same id.
    writePending(noteId, { input, text });
    try {
      const receipt = await api.continueThreadChat(noteId, input);
      writePending(noteId, null);
      if (current === chat) { current = { ...chat, receipt }; emit(); }
      chat.sent(); nativeChatStore.load(preview.target.sessionId); history.refresh();
    } catch (failure) {
      const known = toFailure(failure);
      const lost = known.status === 0 || known.status >= 500 || known.code === 'NOTE_CHAT_UNCONFIRMED';
      setUncertain(lost);
      if (!lost) { attempt.current = null; writePending(noteId, null); }
      setError(lost ? copy.unconfirmed : known.code === 'NOTE_CHAT_CHANGED' ? copy.changed : copy.failed);
    } finally { setBusy(false); }
  };
  const foot = chat.receipt ? undefined : <div className="thread-chat-compose">
    <div className="thread-chat-compose__source">
      <strong>{copy.notSent}</strong>
      <span>{copy.source(preview.title, preview.section, preview.pageVersion)}</span>
      <details><summary>{copy.attached(preview.entries.length)}</summary>
        <ol>{preview.entries.map(entry => <li key={entry.id}><strong>{entry.author.kind === 'owner' ? ownerName() : entry.author.name} · {entry.createdAt}</strong><p>{entry.text}</p></li>)}</ol>
      </details>
      <span>{copy.order}</span>
    </div>
    <textarea ref={textarea} aria-label={copy.message} rows={3} value={text} disabled={busy || uncertain} onChange={event => { setText(event.target.value); attempt.current = null; }} />
    <div className="thread-chat-compose__actions">
      <button type="button" disabled={busy || uncertain} onClick={cancel}>{copy.cancel}</button>
      <button type="button" disabled={busy} onClick={() => void send()}>{busy ? copy.sending : uncertain ? copy.retry : copy.send}</button>
    </div>
    {error && <p role="alert">{error}</p>}
  </div>;
  return <div className="thread-chat-pane">
    {chat.receipt && <p className="thread-chat-pane__receipt" role="status">
      {copy.accepted} <Link to={noteThreadUrl(preview.fromNote)}>{copy.backToThread}</Link>
      <button type="button" onClick={() => { current = null; emit(); companionStore.setOpen(false); chat.cancel(); }}>{copy.backToPage}</button>
    </p>}
    <SessionConversation id={preview.target.sessionId} detail={history} header={false} showLinkAction={false} legacyActions={false} nativeChat={holds} foot={foot} showNativeLive />
  </div>;
}
