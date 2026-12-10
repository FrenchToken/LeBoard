import { useRef, useState } from 'react';
import type { NoteOutboxReceipt, NoteOutboxSnapshot } from '../../shared/note-outbox';
import { clock } from '../../shared/video-timing';
import { api } from '../api';
import { requestId } from '../lib/uuid';
import { useNoteOutbox, noteOutboxChanged } from '../lib/useNoteOutbox';
import { useI18n } from '../i18n';
import { Dialog } from './Dialog';

const KEY = 'board:note-outbox:send';
function pendingSend(): string {
  try { const saved = sessionStorage.getItem(KEY); if (saved) return saved; } catch { /* Restricted storage. */ }
  const id = requestId(); try { sessionStorage.setItem(KEY, id); } catch { /* The ref still pins this attempt. */ } return id;
}
export function outboxReason(code: string | null): string {
  if (code === 'NOTE_OWNER_NOT_FOUND') return 'The page’s owner is not available.';
  if (code === 'NATIVE_BUSY' || code === 'NATIVE_SESSION_BUSY' || code === 'NATIVE_CHAT_OWNED') return 'The agent’s chat is busy. Retry when it is free.';
  if (code === 'NOTE_PRIVATE_HIDDEN') return 'The page is private. Open its own comment thread.';
  if (code === 'NOTE_SEND_INTERRUPTED' || code === 'NOTE_SEND_UNCONFIRMED') return 'Delivery is not confirmed. Check the agent’s chat.';
  return 'The agent could not receive this message. The comments stay here.';
}
const receiptText = (r: NoteOutboxReceipt) => r.state === 'queued' ? r.code ? 'Waiting for the agent’s chat to be free.' : 'Queued in the agent’s chat.'
  : r.state === 'delivered' ? 'Delivered to the agent’s chat.'
  : r.state === 'pending' ? 'Waiting to send.' : outboxReason(r.code);

export function NoteOutboxDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const resource = useNoteOutbox(), data = resource.data;
  const [busy, setBusy] = useState(false), [error, setError] = useState(false);
  const id = useRef<string | null>(null);
  const { t } = useI18n();
  if (!data || !open) return null;
  const send = async (batch?: string, destinationId?: string) => {
    if (busy) return;
    setBusy(true); setError(false);
    try {
      if (batch) await api.retryNoteBatch(batch, destinationId);
      else { id.current ??= pendingSend(); await api.sendNoteOutbox(id.current); id.current = null; try { sessionStorage.removeItem(KEY); } catch { /* Restricted storage. */ } }
      noteOutboxChanged();
    } catch { setError(true); } finally { setBusy(false); }
  };
  return (
    <Dialog open={open} onClose={onClose} title={t.pageNotes.outboxTitle} size="lg">
      <div className="dialog__body note-outbox">
        <OutboxContents data={data} busy={busy} onRetry={(batch, destinationId) => void send(batch, destinationId)} />
        {error && <p role="alert">Could not confirm this Send. Retry with the same saved batch.</p>}
        {resource.error && <p role="alert">Could not refresh the outbox. Your comments remain saved.</p>}
      </div>
      <div className="dialog__foot">
        <button type="button" className="btn btn--secondary" onClick={onClose}>{t.pageNotes.closeOutbox}</button>
        <button type="button" className="btn btn--primary" disabled={busy || !data.items.some(item => item.batchId === null)} onClick={() => void send()}>Send kept comments</button>
      </div>
    </Dialog>
  );
}

export function NoteOutboxControl({ variant = 'default' }: { variant?: 'default' | 'quiet' } = {}) {
  const resource = useNoteOutbox(), data = resource.data;
  const [open, setOpen] = useState(false);
  const { t } = useI18n();
  if (!data || (!data.count && !open)) return null;
  return <>
    <button
      type="button"
      className={variant === 'quiet' ? 'note-outbox__open note-outbox__open--quiet' : 'note-outbox__open'}
      onClick={() => setOpen(true)}
      title={t.pageNotes.outboxCount(data.count, data.pages)}
    >
      {variant === 'quiet' ? (
        <>
          <span className="note-outbox__dot" aria-hidden="true" />
          <span className="note-outbox__count">{data.count}</span>
        </>
      ) : (
        t.pageNotes.outboxCount(data.count, data.pages)
      )}
    </button>
    <NoteOutboxDialog open={open} onClose={() => setOpen(false)} />
  </>;
}

/** Pure rendering also lets server-rendered tests check masking and receipt wording without a live Board. */
export function OutboxContents({ data, busy, onRetry }: { data: NoteOutboxSnapshot; busy: boolean; onRetry: (batch: string, destinationId: string) => void }) {
  return <>
    {data.items.map(item => <article className="note-outbox__item" key={item.note.id}>
      <a href={item.url}>{item.title}</a>
      <p className="note-outbox__meta">{item.note.revision ? `Revision ${item.note.revision.slice(0, 12)}` : `Version ${item.note.pageVersion}`} · {new Date(item.note.createdAt).toLocaleString('en-GB')}</p>
      {item.note.anchor?.video && <p>Video at {clock(item.note.anchor.video.time)}{item.note.anchor.video.beat ? ` · ${item.note.anchor.video.beat.id}` : ''}</p>}
      {item.note.anchor?.selector && <blockquote>{item.note.anchor.selector.exact}</blockquote>}
      <p className="note-outbox__words">{item.note.text}</p>
      <p className="note-outbox__meta">Destination: {item.destination ? item.destinationName ?? 'The page’s agent' : 'Owner not available'}</p>
      {item.reason && <p>{outboxReason(item.reason)}</p>}
    </article>)}
    {data.receipts.map(receipt => <div className="note-outbox__receipt" key={receipt.id}>
      <p>{receipt.count} comments · {receiptText(receipt)}</p>
      {receipt.state === 'blocked' && <button type="button" className="btn btn--secondary" disabled={busy} onClick={() => onRetry(receipt.batchId, receipt.id)}>Retry failed delivery</button>}
    </div>)}
  </>;
}

/** Kept counts on an Artifacts row use the same store identity as comment threads. */
export function NoteOutboxRowCount({ data, store, id }: { data: NoteOutboxSnapshot | null; store: string; id: string }) {
  const { t } = useI18n();
  const count = data?.byPage.find(p => p.store === store && p.id === id)?.count ?? 0;
  return count ? <span className="note-outbox__row-count">{t.pageNotes.commentsToSend(count)}</span> : null;
}
