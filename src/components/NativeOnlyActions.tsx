import { useRef, useState } from 'react';
import { CalendarClock, Check, CircleCheck, LoaderCircle, RefreshCw, TriangleAlert } from 'lucide-react';
import type { InputRequest } from '../../shared/attention';
import type { AgentSession } from '../../shared/contracts';
import { useI18n } from '../i18n';
import { useWorkspace } from '../state/workspace';
import { useUi } from '../state/ui';
import { useNow } from '../lib/hooks';
import { providerName } from '../lib/sessions';
import { isTaskOnly, parentConversationOf } from '../lib/roster';
import {
  attentionFailureText, clearActionOpen, dismissRequest, isPermission, openRequestAction, useActionOpen, type CalendarAction,
} from '../lib/attention';
import { NativeOpenButton } from './SessionNativeActions';

/*
 * A request the board cannot answer, acted on where it asks: the exact asking
 * conversation, or for a typed calendar action its one fixed settings pane;
 * then Done once you did it. Opening proves nothing and closes nothing. Done
 * is your word: a local close that answers and approves nothing. Access the
 * server verifies closes the card on its own.
 */

/** The asking conversation through the server's own open action; a task-only subagent through its parent. */
export function AskerOpenButton({ asker }: { asker: AgentSession }) {
  const { t } = useI18n();
  const { snapshot, index } = useWorkspace();
  const q = t.companion.question;
  if (!isTaskOnly(asker)) return <NativeOpenButton session={asker} label={q.openIn(providerName(asker.provider, t))} />;
  const parent = parentConversationOf(asker, snapshot?.sessions ?? [], index.sessions);
  if (!parent) return <span className="qnative__note">{t.attention.native.taskOnly}</span>;
  return <NativeOpenButton session={parent} label={q.openParentIn(providerName(parent.provider, t))} />;
}

/** Opens macOS Privacy & Security › Calendars, nothing else. After no reply, the same request is retried. */
export function CalendarOpenButton({ request, action, primary = false }: { request: InputRequest; action: CalendarAction; primary?: boolean }) {
  const { t } = useI18n();
  const a = t.attention.act;
  const open = useActionOpen(request.id);
  const busy = open?.phase === 'sending';
  if (action.state === 'verified') return null;
  const lost = open?.phase === 'lost';
  return (
    <button type="button" className={`btn btn--sm ${primary ? 'btn--primary' : 'btn--secondary'}`} aria-busy={busy || undefined} title={a.calendarTitle}
      onClick={() => { if (!busy) void openRequestAction(request); }}>
      {busy ? <LoaderCircle size={14} className="spin" aria-hidden="true" /> : lost ? <RefreshCw size={14} aria-hidden="true" /> : <CalendarClock size={14} aria-hidden="true" />}
      {lost ? a.retry : a.calendarOpen}
    </button>
  );
}

type Tone = 'muted' | 'warn' | 'ok';

/** Where the calendar action stands, from the server's request and this tab's last opening. `short`: the few words of a list row. */
export function CalendarNote({ request, action, short = false }: { request: InputRequest; action: CalendarAction; short?: boolean }) {
  const { t, f } = useI18n();
  const now = useNow();
  const a = t.attention.act;
  const open = useActionOpen(request.id);
  const openedAt = action.openedAt ?? (open?.phase === 'opened' ? open.receipt?.at ?? null : null);
  let tone: Tone = 'muted';
  let text: string | null = null;
  if (action.state === 'verified' || open?.receipt?.outcome === 'verified') { tone = 'ok'; text = short ? a.short.verified : a.verified; }
  else if (open?.phase === 'sending') text = short ? a.short.opening : a.opening;
  else if (open?.phase === 'uncertain') { tone = 'warn'; text = short ? a.short.unconfirmed : a.unconfirmed; }
  else if (open?.phase === 'lost') { tone = 'warn'; text = short ? a.short.lost : a.lost; }
  else if (open?.phase === 'refused') {
    tone = 'warn';
    text = short ? a.short.refused : `${a.refused}${open.failure ? ` ${attentionFailureText(open.failure, t)}` : ''}`;
  } else if (open?.receipt?.outcome === 'simulated') text = a.simulated;
  else if (openedAt) text = short ? a.short.opened(f.relativeTime(openedAt, now)) : a.opened;
  else if (short) text = action.state === 'unavailable' ? a.short.unavailable : a.short.needed;

  if (short) return text ? <span className={`qrow__status qact--${tone}`} title={openedAt ? f.fullDateTime(openedAt) : undefined}>{text}</span> : null;
  const unavailable = action.state === 'unavailable' ? a.unavailable : null;
  if (!text && !unavailable) return null;
  const clearable = open && open.phase !== 'sending' && tone === 'warn';
  return (
    <div className="qact" role={tone === 'warn' ? 'alert' : 'status'}>
      {text && (
        <p className={`qact__line qact--${tone}`}>
          {tone === 'ok' ? <CircleCheck size={13} aria-hidden="true" /> : tone === 'warn' ? <TriangleAlert size={13} aria-hidden="true" /> : null}
          <span>{text}</span>
          {clearable && <button type="button" className="btn btn--ghost btn--sm" onClick={() => clearActionOpen(request.id)}>{a.dismiss}</button>}
        </p>
      )}
      {unavailable && <p className="qact__line qact--muted">{unavailable}</p>}
    </div>
  );
}

/**
 * "I did it": closes the card on this board through the explicit close. It
 * answers nothing, approves nothing and does not touch the source. Focus goes
 * to `focusAfter` (the next row), else to the popup's close button or the
 * page's way back, so the keyboard never falls to the top of the page.
 */
export function DoneButton({ request, focusAfter }: { request: InputRequest; focusAfter?: () => HTMLElement | null }) {
  const { t } = useI18n();
  const { afterMutation } = useWorkspace();
  const { notify } = useUi();
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLButtonElement>(null);
  const a = t.attention.act;
  if (request.closed || request.answer) return null;
  const title = a.doneTitle[isPermission(request) ? 'permission' : request.origin];

  async function done() {
    if (busy) return;
    const targets = [
      focusAfter?.() ?? null,
      ref.current?.closest('dialog')?.querySelector<HTMLElement>('.dialog__head .icon-btn') ?? null,
      document.querySelector<HTMLElement>('.qpage__back'),
    ];
    setBusy(true);
    const result = await dismissRequest(request);
    setBusy(false);
    if (!result.ok) {
      notify({ tone: 'danger', title: m => m.attention.act.doneFailed, detail: m => attentionFailureText(result.failure, m) });
      return;
    }
    notify({ tone: 'success', title: m => m.attention.act.doneToast, detail: m => m.attention.act.doneDetail });
    void afterMutation();
    requestAnimationFrame(() => targets.find(target => target?.isConnected)?.focus());
  }

  return (
    <button ref={ref} type="button" className="btn btn--secondary btn--sm qdone" aria-busy={busy || undefined} aria-label={a.doneLabel} title={title}
      onClick={() => void done()}>
      {busy ? <LoaderCircle size={14} className="spin" aria-hidden="true" /> : <Check size={14} aria-hidden="true" />}{a.done}
    </button>
  );
}
