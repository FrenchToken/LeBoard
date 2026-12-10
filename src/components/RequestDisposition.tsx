import { useId, useState, type MouseEvent, type ReactNode } from 'react';
import { Ban, LoaderCircle, Trash2, Undo2, X } from 'lucide-react';
import type { InputRequest } from '../../shared/attention';
import { useI18n } from '../i18n';
import { DELETE_UNDO_MS, useUi } from '../state/ui';
import { useNow } from '../lib/hooks';
import { attentionFailureText, canRefuse, disposeRequest, isDeleted, isRefused, isReported, requestHeadline, tabOf, type Disposition } from '../lib/attention';
import { Dialog } from './Dialog';
import { ActionMenu, anchorOf, type Anchor, type MenuEntry } from './ChatControls';
import { observerLock, unlessObserver } from '../lib/observerLock';
import { isObserver } from '../lib/uiTelemetry';
import '../styles/todo-menu.css';

/*
 * Refuse, Delete and Restore for one request, on a list row and on the full
 * page. Refuse is a "no" the agent receives: confirmed first, never undone
 * from here, never an answer or an approval. Delete only hides the card on
 * this board: nothing is sent, a native permission stays pending in its app,
 * and Undo or Restore brings it back. Close (elsewhere) stays as it was.
 */

/** One disposition at a time, reported in a toast; deleting offers Undo. */
function useDispose(request: InputRequest, hooks?: { onDeleted?: (updated: InputRequest) => void; onRestored?: (updated: InputRequest) => void }) {
  const { notify } = useUi();
  const [busy, setBusy] = useState<Disposition | null>(null);

  async function run(action: Disposition, reason?: string): Promise<boolean> {
    setBusy(action);
    const result = await disposeRequest(request, action, reason);
    setBusy(null);
    if (!result.ok) {
      notify({ tone: 'danger', title: m => m.attention.disposition.failed, detail: m => attentionFailureText(result.failure, m) });
      return false;
    }
    if (action === 'delete') {
      hooks?.onDeleted?.(result.request);
      notify({
        tone: 'neutral', title: m => m.attention.disposition.deleted, detail: m => m.attention.disposition.deletedDetail,
        durationMs: DELETE_UNDO_MS,
        // The row has already left this list; the undo reports for itself.
        action: {
          label: m => m.attention.disposition.undo,
          run: () => {
            void disposeRequest(result.request, 'restore').then(undo => {
              if (undo.ok) hooks?.onRestored?.(undo.request);
              notify(undo.ok
                ? { tone: 'success', title: m => m.attention.disposition.restored }
                : { tone: 'danger', title: m => m.attention.disposition.failed, detail: m => attentionFailureText(undo.failure, m) });
            });
          },
        },
      });
    } else if (action === 'restore') {
      hooks?.onRestored?.(result.request);
      notify({ tone: 'success', title: m => m.attention.disposition.restored });
    } else {
      notify({ tone: 'success', title: m => m.attention.disposition.refused, detail: m => m.attention.disposition.refusedDetail });
    }
    return true;
  }

  return { busy, run };
}

/**
 * #598: immediate delete on any Inbox card (list row, card pane, Today Now card).
 * Gives a hover/focus × button (always visible on touch) and a right-click menu with « Supprimer » / « Delete ».
 * Both close the card as user-deleted and offer a 6 s Undo toast. Hidden in observer mode or once already deleted.
 */
export function useCardDelete(
  request: InputRequest,
  hooks?: { onDeleted?: (updated: InputRequest) => void; onRestored?: (updated: InputRequest) => void },
) {
  const { t } = useI18n();
  const d = t.attention.disposition;
  const { busy, run } = useDispose(request, hooks);
  const [menuAnchor, setMenuAnchor] = useState<Anchor | null>(null);
  const live = !isObserver() && !isDeleted(request);
  const title = requestHeadline(request) || t.attention.card.untitled;

  const contextMenuProps = !live ? {} : {
    'data-deletable-card': '' as const,
    ...(menuAnchor ? { 'data-menu-open': '' as const } : {}),
    onContextMenu: (event: MouseEvent<HTMLElement>) => {
      if ((event.target as HTMLElement).closest('input, textarea, [contenteditable]')) return;
      event.preventDefault();
      const keyboard = event.clientX === 0 && event.clientY === 0;
      setMenuAnchor(keyboard
        ? anchorOf(event.currentTarget)
        : { left: event.clientX, top: event.clientY, right: event.clientX, bottom: event.clientY });
    },
  };

  const deleteButton: ReactNode = !live ? null : (
    <button
      type="button"
      className="item-delete-btn"
      data-delete-item="card"
      aria-label={d.deleteCard(title)}
      title={d.delete}
      disabled={busy !== null}
      onClick={event => { event.preventDefault(); event.stopPropagation(); void run('delete'); }}
    >
      <X size={14} aria-hidden="true" />
    </button>
  );

  const menuElement: ReactNode = !live || !menuAnchor ? null : (
    <ActionMenu
      anchor={menuAnchor}
      align="start"
      label={title}
      className="todo-menu"
      entries={[
        { kind: 'item', key: 'delete', label: d.delete, icon: <Trash2 size={14} />, danger: true, disabled: busy !== null, onSelect: () => void run('delete') },
      ]}
      onClose={() => setMenuAnchor(null)}
    />
  );

  return { contextMenuProps, deleteButton, menuElement, busy, remove: () => void run('delete') };
}

export function RequestDisposition({ request, variant }: { request: InputRequest; variant: 'row' | 'page' }) {
  const { t } = useI18n();
  const d = t.attention.disposition;
  const { busy, run } = useDispose(request);
  const [confirming, setConfirming] = useState(false);
  const deleted = isDeleted(request);
  const open = tabOf(request) === 'owe';
  const refusable = canRefuse(request);
  const sm = variant === 'row';
  const readOnly = t.workPage.readOnly;

  if (deleted) {
    return (
      <button type="button" className={`btn btn--secondary btn--sm qdispose qdispose--restore`} disabled={busy !== null} title={d.restoreTitle}
        onClick={() => void run('restore')}>
        {busy === 'restore' ? <LoaderCircle size={13} className="spin" aria-hidden="true" /> : <Undo2 size={13} aria-hidden="true" />}{d.restore}
      </button>
    );
  }

  // A reported decision has nobody waiting on a reply: Close already says it is handled.
  const showRefuse = open && !isReported(request) && (refusable || variant === 'page');
  return (
    <span className={`qdispose qdispose--${variant}`}>
      {showRefuse && (
        <button type="button" className={sm ? 'icon-btn icon-btn--sm' : 'btn btn--ghost btn--sm'} disabled={!refusable || busy !== null}
          title={refusable ? d.refuseTitle : d.refuseNativeOnly} aria-label={sm ? d.refuse : undefined} {...observerLock(readOnly)} onClick={unlessObserver(() => setConfirming(true))}>
          <Ban size={sm ? 14 : 13} aria-hidden="true" />{!sm && d.refuse}
        </button>
      )}
      <button type="button" className={sm ? 'icon-btn icon-btn--sm' : 'btn btn--ghost btn--sm'} disabled={busy !== null}
        title={d.deleteTitle} aria-label={sm ? d.delete : undefined} {...observerLock(readOnly)} onClick={unlessObserver(() => void run('delete'))}>
        {busy === 'delete' ? <LoaderCircle size={sm ? 14 : 13} className="spin" aria-hidden="true" /> : <Trash2 size={sm ? 14 : 13} aria-hidden="true" />}{!sm && d.delete}
      </button>
      {!refusable && showRefuse && variant === 'page' && <span className="qdispose__note">{d.refuseNativeOnly}</span>}
      {confirming && <RefuseDialog busy={busy === 'refuse'} onClose={() => setConfirming(false)}
        onRefuse={async reason => { if (await run('refuse', reason)) setConfirming(false); }} />}
    </span>
  );
}

/**
 * The same choices as lines of a list row's "…" menu: Refuse (confirmed in a
 * dialog first) and Delete (with Undo), or Restore once deleted. A row shows
 * Refuse only when the board can deliver it, as the row buttons did.
 */
export function useDispositionEntries(request: InputRequest): { entries: MenuEntry[]; dialog: ReactNode } {
  const { t } = useI18n();
  const d = t.attention.disposition;
  const { busy, run } = useDispose(request);
  const [confirming, setConfirming] = useState(false);
  const entries: MenuEntry[] = [];
  if (isDeleted(request)) {
    entries.push({ kind: 'item', key: 'restore', label: d.restore, note: d.restoreTitle, icon: <Undo2 size={14} />, disabled: busy !== null, onSelect: () => void run('restore') });
  } else {
    if (tabOf(request) === 'owe' && !isReported(request) && canRefuse(request)) {
      entries.push({ kind: 'item', key: 'refuse', label: d.refuse, note: d.refuseTitle, icon: <Ban size={14} />, danger: true, disabled: busy !== null, onSelect: () => setConfirming(true) });
    }
    entries.push({ kind: 'item', key: 'delete', label: d.delete, note: d.deleteTitle, icon: <Trash2 size={14} />, disabled: busy !== null, onSelect: () => void run('delete') });
  }
  const dialog = confirming
    ? <RefuseDialog busy={busy === 'refuse'} onClose={() => setConfirming(false)} onRefuse={async reason => { if (await run('refuse', reason)) setConfirming(false); }} />
    : null;
  return { entries, dialog };
}

/** The server's own bound for a refusal reason. */
const REASON_MAX = 800;

function RefuseDialog({ busy, onClose, onRefuse }: { busy: boolean; onClose: () => void; onRefuse: (reason: string) => void }) {
  const { t } = useI18n();
  const d = t.attention.disposition;
  const [reason, setReason] = useState('');
  const id = useId();
  return (
    <Dialog open onClose={busy ? () => undefined : onClose} title={d.refuseHeading} description={d.refuseText} size="sm">
      <form className="dialog__body form" onSubmit={event => { event.preventDefault(); if (!busy) onRefuse(reason); }}>
        <label className="field" htmlFor={id}>
          <span className="field__label">{d.reason} <span className="field__optional">{d.reasonHint}</span></span>
          <textarea id={id} className="textarea" rows={3} maxLength={REASON_MAX} value={reason} placeholder={d.reasonPlaceholder} onChange={event => setReason(event.target.value)} />
          <span className="field__optional qdispose__count">{reason.length} / {REASON_MAX}</span>
        </label>
        <div className="dialog__foot">
          <button type="button" className="btn btn--ghost" onClick={onClose} disabled={busy} data-autofocus>{d.refuseKeep}</button>
          <button type="submit" className="btn btn--primary" disabled={busy}>
            {busy ? <><LoaderCircle size={14} className="spin" aria-hidden="true" />{d.refusing}</> : <><Ban size={14} aria-hidden="true" />{d.refuseConfirm}</>}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

/** On the full page and in history: what deleting or refusing did, said plainly. */
export function DispositionNote({ request }: { request: InputRequest }) {
  const { t, f } = useI18n();
  const now = useNow();
  const d = t.attention.disposition;
  const disposition = request.disposition;
  const refusedAt = isRefused(request) ? request.closed?.at ?? disposition?.refusedAt ?? null : disposition?.refusedAt ?? null;
  if (!disposition?.deletedAt && !refusedAt) return null;
  return (
    <div className="qdisposition" role="note">
      {disposition?.deletedAt && <p title={f.fullDateTime(disposition.deletedAt)}><Trash2 size={13} aria-hidden="true" />{d.deletedNote(f.relativeTime(disposition.deletedAt, now))}</p>}
      {disposition?.deletedAt && !request.closed && !request.answer && <p className="qdisposition__warn">{d.stillOpen}</p>}
      {refusedAt && <p title={f.fullDateTime(refusedAt)}><Ban size={13} aria-hidden="true" />{d.refusedNote(f.relativeTime(refusedAt, now))}</p>}
      {refusedAt && disposition?.reason && <p className="qdisposition__reason">{d.reasonNote(disposition.reason)}</p>}
    </div>
  );
}
