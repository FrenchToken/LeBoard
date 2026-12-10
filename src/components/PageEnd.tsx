import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Check } from 'lucide-react';
import type { EndComment } from '../../shared/page-record';
import { api } from '../api';
import { useI18n } from '../i18n';
import { useResource } from '../lib/hooks';
import { requestId } from '../lib/uuid';
import { isObserver } from '../lib/uiTelemetry';
import { refreshCatalogue } from '../lib/catalogue';
import '../styles/page-end.css';

/*
 * The end of a page or a document: "Read", the output vote (#605), and a last comment.
 * The Board records when he opened the version.
 */

export interface PageEndTarget {
  /** `page:<id>` or `artifact:<id>`. */
  key: string;
  /** The version shown: a page's number, a document's revision. */
  version: string;
  /** Opened by the Board, not by him (the Inbox's first card): no opening is recorded until he opens it. */
  unseen?: boolean;
}

/** The record of one page, its opening counted once per version shown. */
export function usePageEnd(target: PageEndTarget) {
  const record = useResource(`page-record:${target.key}@${target.version}`, (_, signal) => api.pageRecord(target.key, signal));
  const [error, setError] = useState(false);
  const opened = useRef<string | null>(null);
  useEffect(() => {
    const id = `${target.key}@${target.version}`;
    if (opened.current === id || target.unseen) return;
    opened.current = id;
    setError(false);
    if (isObserver()) return;
    void api.recordOpened(target.key, target.version).then(() => record.reload(), () => undefined);
    // Only when the page or its version changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target.key, target.version, target.unseen]);
  return { target, record, error, setError };
}
export type PageEndState = ReturnType<typeof usePageEnd>;

/**
 * The controls at the end of the page. `onRead` also marks the page read where its store keeps that (a document).
 * `onComment` refreshes the page's existing notes after a final comment.
 */
export function PageEnd({ state, vote, onRead, onComment }: {
  state: PageEndState;
  vote?: ReactNode;
  onRead?: (read: boolean) => Promise<unknown> | void;
  onComment?: () => void;
}) {
  const { t } = useI18n();
  const E = t.pageEnd;
  const { target, record } = state;
  const [readLocal, setReadLocal] = useState<{ version: string; read: boolean } | null>(null);
  const [reading, setReading] = useState(false);
  const readBusy = useRef(false);
  const recorded = record.data?.read?.version === target.version;
  const read = readLocal && readLocal.version === target.version ? readLocal.read : recorded;

  const toggleRead = async () => {
    if (readBusy.current) return;
    readBusy.current = true; setReading(true); state.setError(false);
    const next = !read;
    setReadLocal({ version: target.version, read: next });
    try { await api.recordRead(target.key, target.version, next); await onRead?.(next); record.reload(); refreshCatalogue(); }
    catch { setReadLocal({ version: target.version, read: !next }); state.setError(true); }
    finally { readBusy.current = false; setReading(false); }
  };

  return (
    <section className="pend" aria-label={E.label}>
      <div className="pend__row">
        <button type="button" className={`pend-btn pend-read${read ? ' is-on' : ''}`} aria-pressed={read} title={E.readTitle} disabled={reading || record.loading} onClick={() => void toggleRead()}>
          <Check size={15} aria-hidden="true" />{read ? E.read : E.markRead}
        </button>
        {vote}
      </div>
      <EndComments state={state} onComment={onComment} />
      {record.error && <p className="pend__error" role="alert">{E.loadFailed}</p>}
      {state.error && <p className="pend__error" role="alert">{E.failed}</p>}
    </section>
  );
}

/** The last comment: sent to the page's agent, or kept here. A document's earlier ones are listed with their delivery. */
function EndComments({ state, onComment }: { state: PageEndState; onComment?: () => void }) {
  const { t, f } = useI18n();
  const E = t.pageEnd;
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [after, setAfter] = useState<string | null>(null);
  const [sending, setSending] = useState<string | null>(null);
  const pending = useRef<{ text: string; send: boolean; id: string } | null>(null);
  const submitting = useRef(false);
  const isPage = state.target.key.startsWith('page:');
  const mine = isPage ? [] : state.record.data?.comments ?? [];
  const submit = async (send: boolean) => {
    if (!text.trim() || submitting.current) return;
    submitting.current = true;
    setBusy(true); state.setError(false);
    try {
      if (pending.current?.text !== text.trim() || pending.current.send !== send) pending.current = { text: text.trim(), send, id: requestId() };
      if (isPage) {
        await api.addPageNote(state.target.key.slice(5), { requestId: pending.current.id, pageVersion: Number(state.target.version),
          kind: 'comment', text: text.trim(), anchor: null, askAgent: send });
        onComment?.(); setAfter(send ? E.sentNote : E.keptPageNote);
      }
      else {
        await api.addEndComment({ key: state.target.key, version: state.target.version, requestId: pending.current.id, text: text.trim(), send }); setAfter(null);
      }
      pending.current = null; setText(''); state.record.reload();
    } catch { state.setError(true); } finally { submitting.current = false; setBusy(false); }
  };
  const sendLater = async (item: EndComment) => {
    setSending(item.id); state.setError(false);
    try { await api.sendEndComment(item.id); state.record.reload(); } catch { state.setError(true); } finally { setSending(null); }
  };
  return (
    <div className="pend__comment">
      <label className="pend__label" htmlFor={`pend-comment-${state.target.key}`}>{E.comment}</label>
      <textarea id={`pend-comment-${state.target.key}`} value={text} rows={2} placeholder={E.commentPlaceholder} maxLength={4000} disabled={busy}
        onChange={event => { setText(event.target.value); setAfter(null); }}
        onKeyDown={event => { if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) void submit(true); }} />
      <div className="pend__actions">
        <button type="button" className="pend-btn pend-btn--quiet" disabled={!text.trim() || busy} onClick={() => void submit(false)}>{E.keep}</button>
        <button type="button" className="pend-btn pend-btn--primary" disabled={!text.trim() || busy} onClick={() => void submit(true)}>{E.sendNow}</button>
      </div>
      {after && <p className="pend__meta" role="status">{after}</p>}
      {mine.length > 0 && (
        <ul className="pend__comments">
          {mine.map(item => (
            <li key={item.id} className="pend__item">
              <p className="pend__text">{item.text}</p>
              <p className="pend__meta">{E.ratedOn(item.version.length > 12 ? item.version.slice(0, 12) : item.version, f.fullDateTime(item.createdAt))}</p>
              <p className="pend__meta">
                {item.send ? E.delivery(item.delivery?.state ?? null) : E.keptNote}
                {!item.send && <button type="button" className="pend-link" disabled={sending === item.id} onClick={() => void sendLater(item)}>{E.sendNow}</button>}
              </p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
