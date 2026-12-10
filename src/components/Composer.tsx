import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowUp, Check, LoaderCircle, PenLine, RotateCcw, TriangleAlert } from 'lucide-react';
import type { AgentSession } from '../../shared/contracts';
import { api, ApiFailure, toFailure } from '../api';
import { failureText, serverSentence, useI18n, type Localized } from '../i18n';
import { requestId } from '../lib/uuid';
import { speakerName } from '../lib/sessions';

export type SendState =
  | { phase: 'idle' }
  | { phase: 'sending'; id: string; text: string }
  | { phase: 'accepted'; id: string; say: Localized }
  /**
   * The outcome is not confirmed. `retry` means no definitive receipt exists,
   * so replaying the same requestId is safe and cannot duplicate the message.
   */
  | { phase: 'unconfirmed'; id: string; text: string; say: Localized; retry: boolean; blocked: boolean };

const RETRYABLE = new Set(['NETWORK', 'TIMEOUT', 'SEND_PENDING', 'SOURCE_ERROR']);
const BLOCKING = new Set(['ACTION_UNAVAILABLE', 'SESSION_NOT_FOUND', 'SESSION_NOT_LINKED']);

/**
 * One requestId per message. While a send is unconfirmed, the only way to send
 * is to replay that same identity; a new identity requires `startNew()`, an
 * explicit user decision taken after checking the history.
 */
export function useSend(sessionId: string, threadId?: string, onSettled?: () => void) {
  const [state, setState] = useState<SendState>({ phase: 'idle' });
  const current = useRef<SendState>(state);
  const busy = useRef(false);

  function update(next: SendState) {
    current.current = next;
    setState(next);
  }

  async function deliver(id: string, text: string): Promise<boolean> {
    busy.current = true;
    update({ phase: 'sending', id, text });
    try {
      const result = await api.send(sessionId, { text, requestId: id, ...(threadId ? { threadId } : {}) });
      // The bridge's sentence has no code yet: its `ok` flag picks the wording outside French.
      if (result.ok) {
        update({ phase: 'accepted', id: result.receiptId ?? id, say: t => serverSentence(result.message, t.composer.accepted, t) });
        return true;
      }
      update({ phase: 'unconfirmed', id, text, say: t => serverSentence(result.message, t.composer.notConfirmed, t), retry: false, blocked: false });
      return false;
    } catch (error) {
      const failure = toFailure(error);
      const retry = RETRYABLE.has(failure.code) || (failure instanceof ApiFailure && failure.status >= 500);
      update({ phase: 'unconfirmed', id, text, say: t => failureText(failure, t), retry, blocked: BLOCKING.has(failure.code) });
      return false;
    } finally {
      busy.current = false;
      onSettled?.();
    }
  }

  /** A new message. Refused while a previous send is in flight or unconfirmed. */
  function send(text: string): Promise<boolean> {
    const phase = current.current.phase;
    if (busy.current || phase === 'sending' || phase === 'unconfirmed') return Promise.resolve(false);
    return deliver(requestId(), text);
  }

  /** Replays the unconfirmed send with its original identity and text. */
  function retry(): Promise<boolean> {
    const last = current.current;
    if (busy.current || last.phase !== 'unconfirmed' || !last.retry || last.blocked) return Promise.resolve(false);
    return deliver(last.id, last.text);
  }

  /** Leaves an unconfirmed send behind; the next send gets a new identity. Returns its text. */
  function startNew(): string | null {
    const last = current.current;
    update({ phase: 'idle' });
    return last.phase === 'unconfirmed' ? last.text : null;
  }

  return { state, send, retry, startNew, dismiss: () => update({ phase: 'idle' }) };
}

export function SendStatus({ state, onCheck, onStartNew, onDismiss }: {
  state: SendState;
  onCheck?: () => void;
  onStartNew: () => void;
  onDismiss: () => void;
}) {
  const { t } = useI18n();
  if (state.phase === 'idle') return null;
  if (state.phase === 'sending') {
    return <p className="send-status" role="status"><LoaderCircle size={14} className="spin" aria-hidden="true" />{t.composer.sending}</p>;
  }
  if (state.phase === 'accepted') {
    return (
      <div className="send-status send-status--ok" role="status">
        <Check size={14} aria-hidden="true" />
        <span>{state.say(t)} <span className="mono">{t.composer.receipt(state.id.slice(0, 8))}</span></span>
        {onCheck && <button type="button" className="btn btn--ghost btn--sm" onClick={onCheck}>{t.composer.refreshHistory}</button>}
        <button type="button" className="btn btn--ghost btn--sm" onClick={onDismiss}>{t.composer.ok}</button>
      </div>
    );
  }
  return (
    <div className="send-status send-status--warn" role="alert">
      <TriangleAlert size={14} aria-hidden="true" />
      <span>
        {state.say(t)}
        {!state.blocked && (state.retry ? t.composer.replaySafe : t.composer.checkFirst)}
      </span>
      {onCheck && <button type="button" className="btn btn--ghost btn--sm" onClick={onCheck}>{t.composer.checkHistory}</button>}
      {state.blocked ? (
        // Refused before any send identity was claimed: nothing can have been delivered.
        <button type="button" className="btn btn--ghost btn--sm" onClick={onDismiss}>{t.common.close}</button>
      ) : (
        <button type="button" className="btn btn--ghost btn--sm" onClick={onStartNew}>
          <PenLine size={13} aria-hidden="true" />{t.composer.writeNew}
        </button>
      )}
    </div>
  );
}

/** Composer for a session that the bridge declares able to receive messages. */
export function SessionComposer({ session, threadId, onSent, header }: {
  session: AgentSession;
  threadId?: string;
  onSent?: () => void;
  header?: ReactNode;
}) {
  const { t } = useI18n();
  const [text, setText] = useState('');
  const { state, send, retry, startNew, dismiss } = useSend(session.id, threadId, onSent);
  const inputId = useId();
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const sending = state.phase === 'sending';
  const unconfirmed = state.phase === 'unconfirmed' ? state : null;
  const pending = unconfirmed !== null;
  const canReplay = unconfirmed !== null && unconfirmed.retry && !unconfirmed.blocked;
  const speaker = speakerName(session.provider, t);
  const shown = unconfirmed ? unconfirmed.text : text;

  // Grows with the text up to its cap (40vh in app.css), then scrolls.
  useLayoutEffect(() => {
    const element = inputRef.current;
    if (!element) return;
    element.style.height = 'auto';
    element.style.height = `${element.scrollHeight + 2}px`;
  }, [shown]);

  async function submit() {
    if (pending) {
      // The primary action never mints a new identity for an uncertain send.
      if (canReplay) await retry();
      return;
    }
    const value = text.trim();
    if (!value) return;
    if (await send(value)) setText('');
  }

  function writeNew() {
    const previous = startNew();
    if (previous !== null) setText(previous);
    window.requestAnimationFrame(() => inputRef.current?.focus());
  }

  return (
    <form className="composer" onSubmit={event => { event.preventDefault(); void submit(); }}>
      {header}
      <label htmlFor={inputId} className="sr-only">{t.composer.messageTo(speaker)}</label>
      <textarea
        id={inputId}
        ref={inputRef}
        className="composer__input composer__input--grow"
        rows={2}
        maxLength={16_000}
        value={shown}
        readOnly={pending}
        disabled={sending || (unconfirmed?.blocked ?? false)}
        aria-describedby={pending ? `${inputId}-locked` : undefined}
        placeholder={t.composer.writeTo(speaker)}
        onChange={event => setText(event.target.value)}
        onKeyDown={event => {
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); void submit(); }
        }}
      />
      <div className="composer__bar">
        <span className="composer__hint" id={pending ? `${inputId}-locked` : undefined}>
          {pending ? t.composer.locked : t.composer.relayed}
        </span>
        <kbd className="kbd" aria-hidden="true">⌘</kbd><kbd className="kbd" aria-hidden="true">↵</kbd>
        {pending ? (
          // Replaying an uncertain send is a distinct decision: said in words, never as the usual arrow.
          <button type="submit" className="btn btn--primary btn--sm" disabled={!canReplay}>
            <RotateCcw size={14} aria-hidden="true" />{t.composer.replay}
          </button>
        ) : (
          <button type="submit" className="composer__send" disabled={sending || !text.trim()} aria-label={t.composer.send} title={`${t.composer.send} (⌘↵)`}
            aria-busy={sending || undefined}>
            {sending ? <LoaderCircle size={16} className="spin" aria-hidden="true" /> : <ArrowUp size={17} strokeWidth={2.2} aria-hidden="true" />}
          </button>
        )}
      </div>
      <SendStatus state={state} onCheck={onSent} onStartNew={writeNew} onDismiss={dismiss} />
    </form>
  );
}
