import { useId, type ReactNode } from 'react';
import { AppWindow, CircleSlash, History, LoaderCircle, MessageSquare, Play, Plug, RefreshCw, Split, SquareTerminal, TriangleAlert } from 'lucide-react';
import type { AgentSession } from '../../shared/contracts';
import type { NativeActionReceipt, NativeOpenKind } from '../../shared/native-actions';
import { Link, paths } from '../router';
import { failureText, useI18n, type Messages } from '../i18n';
import { useWorkspace } from '../state/workspace';
import { useUi } from '../state/ui';
import { useNow } from '../lib/hooks';
import { agentName } from '../lib/agents';
import { providerName } from '../lib/sessions';
import {
  clearNativeAttempt, nativeActionsOf, nativeReason, runNativeAction, sessionByNativeId, useNativeAttempt, type NativeAction, type NativeAttempt,
} from '../lib/native';
import { CopyButton } from './Copy';

/*
 * One row per conversation: open it (focus, show, attach or resume, as the
 * server allows), fork it into a new conversation of the same provider, and
 * reach its board history and exchanges. The server re-checks everything;
 * an action it did not report is shown as unavailable, never assumed.
 */

/** Codes said in the native dictionary: its own, and the refusals of a board-owned worker run. */
const isNativeCode = (code: string) => code.startsWith('NATIVE_') || code.startsWith('COORDINATION_');

const OPEN_ICON: Record<NativeOpenKind, ReactNode> = {
  'focus-terminal': <SquareTerminal size={14} aria-hidden="true" />,
  'show-codex': <AppWindow size={14} aria-hidden="true" />,
  'attach-background': <Plug size={14} aria-hidden="true" />,
  'resume-terminal': <Play size={14} aria-hidden="true" />,
  'check-presence': <RefreshCw size={14} aria-hidden="true" />,
  unavailable: <CircleSlash size={14} aria-hidden="true" />,
};

function receiptTitle(receipt: NativeActionReceipt, m: Messages): string {
  const done = m.native.done;
  if (receipt.outcome === 'simulated') return done.simulated;
  if (receipt.action === 'fork') return done.forkOpened;
  if (receipt.outcome === 'focused') return done.focused;
  if (receipt.outcome === 'showed-codex') return done['showed-codex'];
  return receipt.terminal === 'iterm-tmux' ? done.openedTmux : done.opened;
}

function receiptDetail(receipt: NativeActionReceipt, m: Messages): string {
  const reason = nativeReason(receipt.code, m) ?? '';
  if (receipt.action !== 'fork' || receipt.outcome === 'simulated') return reason;
  const id = receipt.nativeId ? (m.locale === 'fr' ? 'Nouvelle conversation créée' : 'New conversation created') : m.native.newIdPending(m.briefing.provider[receipt.provider]);
  return `${reason} ${id}`.trim();
}

function useNativeRun(sessionId: string) {
  const { afterMutation } = useWorkspace();
  const { notify } = useUi();
  return async function run(action: NativeAction): Promise<NativeAttempt> {
    const attempt = await runNativeAction(sessionId, action);
    if (attempt.phase !== 'answered' || !attempt.receipt) return attempt;
    const receipt = attempt.receipt;
    notify({ tone: receipt.outcome === 'simulated' ? 'neutral' : 'success', title: m => receiptTitle(receipt, m), detail: m => receiptDetail(receipt, m) });
    clearNativeAttempt(attempt.key);
    // A fork or a resume changes presence: read it again rather than guess.
    void afterMutation();
    return attempt;
  };
}

/**
 * What the server allows for this session, and why not when it does not.
 * `openBlocked`: a code the host knows (a board-owned run writing to it) that
 * keeps Open off without guessing; Fork is a new conversation and is left to the server.
 */
function useNativeState(session: AgentSession, openBlocked: string | null = null) {
  const { t } = useI18n();
  const { refreshing } = useWorkspace();
  const n = t.native;
  const actions = nativeActionsOf(session);
  // A kind this board does not know yet is treated as unavailable, not guessed.
  const kind: NativeOpenKind = Object.hasOwn(OPEN_ICON, actions.open.kind) ? actions.open.kind : 'unavailable';
  const checking = kind === 'check-presence';
  const openOn = actions.open.enabled && kind !== 'unavailable' && !openBlocked;
  const forkOn = actions.fork.enabled;
  return {
    actions, kind, checking, openOn, forkOn,
    openText: checking && refreshing ? n.checking : n.open[kind],
    openHint: openOn ? n.openHint[kind] : nativeReason(openBlocked ?? actions.open.reason, t) ?? n.openHint.unavailable,
    forkHint: forkOn ? n.forkHint : n.forkOff(nativeReason(actions.fork.reason, t) ?? n.codes.NATIVE_UNSUPPORTED),
  };
}

/**
 * `card` and `detail` show buttons, hints, lineage and outcomes together.
 * `bar` is the buttons alone for a compact header: the hints stay attached for
 * assistive technology and as tooltips, and the host places
 * `SessionNativeNotes` and `SessionNativeFacts` where they have room.
 */
export function SessionNativeActions({ session, variant = 'card', openBlocked = null }: { session: AgentSession; variant?: 'card' | 'detail' | 'bar'; openBlocked?: string | null }) {
  const { t } = useI18n();
  const { refreshSources, refreshing } = useWorkspace();
  const id = useId();
  const n = t.native;
  const openAttempt = useNativeAttempt(session.id, 'open');
  const forkAttempt = useNativeAttempt(session.id, 'fork');
  const name = agentName(session);
  const provider = providerName(session.provider, t);
  const run = useNativeRun(session.id);
  const { kind, checking, openOn, forkOn, openText, openHint, forkHint } = useNativeState(session, openBlocked);
  const openBusy = checking ? refreshing : openAttempt?.phase === 'sending';
  const forkBusy = forkAttempt?.phase === 'sending';

  function onOpen() {
    if (!openOn || openBusy) return;
    // Presence is re-read through the workspace only; nothing is launched from here.
    if (checking) void refreshSources();
    else void run('open');
  }

  function onFork() {
    if (!forkOn || forkBusy) return;
    void run('fork');
  }

  const card = variant === 'card';
  const bar = variant === 'bar';

  return (
    <div className={`native native--${variant}`}>
      <div className="native__row">
        <button type="button" className={`btn btn--sm native__open ${openOn ? 'btn--primary' : 'btn--secondary'}`}
          aria-disabled={!openOn || undefined} aria-busy={openBusy || undefined} aria-describedby={`${id}-open`}
          aria-label={card ? n.openLabel(openText, name) : undefined} title={bar ? openHint : undefined} onClick={onOpen}>
          {openBusy ? <LoaderCircle size={14} className="spin" aria-hidden="true" /> : OPEN_ICON[kind]}
          <span className="native__label">{openText}</span>
        </button>
        <button type="button" className="btn btn--secondary btn--sm native__fork"
          aria-disabled={!forkOn || undefined} aria-busy={forkBusy || undefined} aria-describedby={`${id}-fork`}
          aria-label={n.forkLabel(provider, name)} title={bar ? forkHint : undefined} onClick={onFork}>
          {forkBusy ? <LoaderCircle size={14} className="spin" aria-hidden="true" /> : <Split size={14} aria-hidden="true" />}
          <span className="native__label">{n.fork}</span>
        </button>
        {card && (
          <span className="native__links">
            <Link to={paths.agents(session.id)} title={n.historyTitle}><History size={13} aria-hidden="true" />{n.history}</Link>
            <Link to={paths.exchanges({ agent: session.id })} aria-label={n.exchangesOf(name)}><MessageSquare size={13} aria-hidden="true" />{n.exchanges}</Link>
          </span>
        )}
      </div>
      <p className={bar ? 'sr-only' : 'native__hint'}>
        <span id={`${id}-open`} className={openOn ? undefined : 'native__off'}>{openHint}</span>{' '}
        <span id={`${id}-fork`} className={forkOn ? undefined : 'native__off'}>{forkHint}</span>
      </p>

      {!bar && <NativeLineage session={session} />}
      {!bar && <AttemptNote attempt={openAttempt} onRetry={() => void run('open')} />}
      {!bar && <AttemptNote attempt={forkAttempt} onRetry={() => void run('fork')} />}
    </div>
  );
}

/**
 * Only the open action, for places that answer questions: the server's own
 * kind and reason, its outcome inline. Never a fork, never another session.
 */
export function NativeOpenButton({ session, label, openBlocked = null }: {
  session: AgentSession;
  /** Says where it opens ("Open in Claude Code"); the server's own mechanism and reason stay the hint. Not used while presence is rechecked. */
  label?: string;
  openBlocked?: string | null;
}) {
  const { t } = useI18n();
  const { refreshSources, refreshing } = useWorkspace();
  const id = useId();
  const attempt = useNativeAttempt(session.id, 'open');
  const run = useNativeRun(session.id);
  const { kind, checking, openOn, openText, openHint } = useNativeState(session, openBlocked);
  const busy = checking ? refreshing : attempt?.phase === 'sending';
  const text = label && openOn && !checking ? label : openText;
  return (
    <span className="native native--inline">
      <button type="button" className="btn btn--secondary btn--sm native__open" aria-disabled={!openOn || undefined} aria-busy={busy || undefined}
        aria-describedby={id} title={label && text === label ? `${openText} · ${openHint}` : openHint} onClick={() => {
          if (!openOn || busy) return;
          if (checking) void refreshSources();
          else void run('open');
        }}>
        {busy ? <LoaderCircle size={14} className="spin" aria-hidden="true" /> : OPEN_ICON[kind]}
        <span className="native__label">{text}</span>
      </button>
      <span id={id} className="sr-only">{openHint}</span>
      <AttemptNote attempt={attempt} onRetry={() => void run('open')} />
    </span>
  );
}

/**
 * The open action for a menu: the server's own kind, label and reason, and the
 * same request identity rules. The outcome arrives as a notification.
 */
export function useNativeOpen(session: AgentSession) {
  const { refreshSources, refreshing } = useWorkspace();
  const { notify } = useUi();
  const attempt = useNativeAttempt(session.id, 'open');
  const run = useNativeRun(session.id);
  const { kind, checking, openOn, openText, openHint } = useNativeState(session);
  const busy = checking ? refreshing : attempt?.phase === 'sending';
  return {
    kind, enabled: openOn && !busy, label: openText, hint: openHint, icon: OPEN_ICON[kind],
    run: () => {
      if (!openOn || busy) return;
      if (checking) { void refreshSources(); return; }
      void run('open').then(done => {
        if (done.phase === 'answered') return;
        // A menu has no room for the inline note: say it here; the chat's own header keeps the retry.
        const code = done.receipt?.code ?? (done.failure && isNativeCode(done.failure.code) ? done.failure.code : null);
        const failure = done.failure;
        notify({
          tone: 'danger',
          title: m => (done.phase === 'lost' ? m.native.lost : done.phase === 'uncertain' ? m.native.notConfirmed : m.native.refused),
          detail: m => (code ? nativeReason(code, m) : failure ? failureText(failure, m) : null) ?? '',
        });
      });
    },
  };
}

/** For a `bar` host: outcomes that need the person, shown where they cannot be missed. */
export function SessionNativeNotes({ session }: { session: AgentSession }) {
  const openAttempt = useNativeAttempt(session.id, 'open');
  const forkAttempt = useNativeAttempt(session.id, 'fork');
  const run = useNativeRun(session.id);
  if (!openAttempt && !forkAttempt) return null;
  return (
    <div className="native native--notes">
      <AttemptNote attempt={openAttempt} onRetry={() => void run('open')} />
      <AttemptNote attempt={forkAttempt} onRetry={() => void run('fork')} />
    </div>
  );
}

/** For a `bar` host: why each action is or is not available, and where this conversation was forked. */
export function SessionNativeFacts({ session, openBlocked = null }: { session: AgentSession; openBlocked?: string | null }) {
  const { openOn, forkOn, openHint, forkHint } = useNativeState(session, openBlocked);
  return (
    <div className="native native--facts">
      <p className="native__hint">
        <span className={openOn ? undefined : 'native__off'}>{openHint}</span>{' '}
        <span className={forkOn ? undefined : 'native__off'}>{forkHint}</span>
      </p>
      <NativeLineage session={session} />
    </div>
  );
}

/** Where it was forked from and its latest fork; also beside the native chat's facts. */
export function NativeLineage({ session }: { session: AgentSession }) {
  const { t, f } = useI18n();
  const { snapshot } = useWorkspace();
  const now = useNow();
  const n = t.native;
  const actions = nativeActionsOf(session);
  const sessions = snapshot?.sessions ?? [];
  const parent = actions.forkedFrom ? sessionByNativeId(sessions, actions.forkedFrom.nativeId) : null;
  const latest = actions.latestFork;
  const child = latest?.nativeId ? sessionByNativeId(sessions, latest.nativeId) : null;
  return <>
    {actions.forkedFrom && (
      <p className="native__lineage">
        <span>{n.forkedFrom}</span>
        <IdValue value={actions.forkedFrom.nativeId} to={parent ? paths.agents(parent.id) : null} />
      </p>
    )}
    {latest && (
      <p className="native__lineage">
        <span title={f.fullDateTime(latest.openedAt)}>{n.latestFork(f.relativeTime(latest.openedAt, now))}</span>
        {latest.nativeId
          ? <IdValue value={latest.nativeId} to={child ? paths.agents(child.id) : null} />
          : <span className="native__pending" title={n.awaitingIdTitle}>{latest.viewClosed?n.viewClosed:n.awaitingId}</span>}
      </p>
    )}
  </>;
}

/** The exact identifier, never shortened; linked when the board still knows that session. */
function IdValue({ value, to }: { value: string; to: string | null }) {
  const { t } = useI18n();
  return (
    <span className="native__idwrap">
      {to ? <Link to={to} className="native__id">{value}</Link> : <code className="native__id">{value}</code>}
      <CopyButton value={value} label={t.native.copyId(value)} />
    </span>
  );
}

/** Only outcomes that need the user speak inline: not confirmed (retry, same request) or refused. */
function AttemptNote({ attempt, onRetry }: { attempt: NativeAttempt | undefined; onRetry: () => void }) {
  const { t } = useI18n();
  const n = t.native;
  if (!attempt || attempt.phase === 'sending' || attempt.phase === 'answered') return null;
  const failure = attempt.failure;
  const code = attempt.receipt?.code ?? (failure && isNativeCode(failure.code) ? failure.code : null);
  const reason = code ? nativeReason(code, t) : failure ? failureText(failure, t) : null;
  const retry = attempt.phase === 'uncertain' || attempt.phase === 'lost';
  const head = attempt.phase === 'lost' ? n.lost : attempt.phase === 'uncertain' ? n.notConfirmed : n.refused;
  return (
    <p className={`native__note${attempt.phase === 'refused' ? ' is-refused' : ''}`} role="alert">
      <TriangleAlert size={13} aria-hidden="true" />
      <span>{head}{reason && attempt.phase !== 'lost' ? ` ${reason}` : ''}</span>
      {retry && (
        <button type="button" className="btn btn--ghost btn--sm" title={n.retryTitle} onClick={onRetry}>
          <RefreshCw size={12} aria-hidden="true" />{n.retry}
        </button>
      )}
      <button type="button" className="btn btn--ghost btn--sm" onClick={() => clearNativeAttempt(attempt.key)}>{n.dismiss}</button>
    </p>
  );
}
