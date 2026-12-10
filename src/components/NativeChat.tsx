import { Select } from './Select';
import { OverLimit } from './OverLimit';
import { ANSWER_LIMITS, charsOver } from '../../shared/answer-limits';
import { roleSessionId, setRoleDraft, usePersonalAgents, useRoleDraft } from '../lib/personalAgents';
import { useControlStates } from '../lib/work';
import { useNow } from '../lib/hooks';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent, type ReactNode } from 'react';
import {
  AppWindow, ArrowUp, ChevronDown, CircleHelp, Copy, ExternalLink, FileJson, FileText, Image as ImageIcon, ListPlus, LoaderCircle, MessageSquare, MoveRight, Pencil, PenLine, RefreshCw, RotateCcw,
  ShieldQuestion, Square, SquareTerminal, TerminalSquare, TriangleAlert, X,
} from 'lucide-react';
import type { AgentSession, TranscriptMessage } from '../../shared/contracts';
import { CLAUDE_MODELS, CODEX_MODELS, MODEL_EFFORTS } from '../../shared/model-settings';
import type { NativeChatCommand, NativeChatPrompt, NativeChatSendOptions, NativeDestination, NativeSessionIntegration } from '../../shared/native-chat';
import { api, toFailure, type ApiFailure } from '../api';
import { failureText, useI18n, type Messages } from '../i18n';
import { navigate, paths } from '../router';
import { useUi } from '../state/ui';
import { useWorkspace } from '../state/workspace';
import { isRenamed, nativeAgentName } from '../lib/agents';
import { isTypingTarget } from '../lib/hooks';
import { modelLabel } from '../lib/models';
import { TITLE_MAX, cleanTitle } from '../lib/chats';
import type { SessionHistory } from '../lib/history';
import { readDraft,
  IMAGE_TYPES, SEND_TEXT_MAX, addImage, appName, canIntegrate, canWrite, stoppedForHolder, turnDismissed, chatReason, chatStatus, composerTrigger, isContinuedHere, isLost, isTurnActive, isTurnSettled, nativeChatStore, outgoingMessages, runningHere, waitText, deliveriesToShow, deliveryWait, primaryDestination, refOfSession, removeImage, resumeCommand, safeUrl, sentTexts, targetName, useComposerImages, useComposerPick, useDraft, useNativeChat,
  type AnswerAttempt, type Attempt, type ComposerTrigger, type Entry, type NativeRef, type OpenAttempt, type Turn,
} from '../lib/nativeChat';
import { providerName, speakerName } from '../lib/sessions';
import { requestId } from '../lib/uuid';
import { ActionMenu, anchorOf, type Anchor, type MenuEntry } from './ChatControls';
import { CopyButton, copyText } from './Copy';
import { ProviderGlyph } from './Glyphs';
import { Markdown } from './Markdown';
import { composerAction, outgoingKey } from '../lib/chatWhileWorking';
import { ChangedFiles, NativeChatWork } from './NativeChatWork';
import { ThreadSourceLink } from './ThreadSourceLink';
import { ThreadMessage, useThreadAuthor } from './chat/Thread';
import { inNextFrame } from '../lib/frameResize';

/*
 * The same native conversation, continued here as a regular chat. The history
 * stays the conversation; a turn running here shows below it, and once it
 * ends the history is read again and takes its place. Where it runs, and what
 * can be done about it, is always said with the action that follows from it:
 * there is no dead-end "read only".
 *
 * Holds: `hold` (a board-owned worker run writes to it) keeps every action
 * off; `holdHere` (the assistant's own conversation) keeps only "Continue
 * here" off. Both are codes said in words.
 */

export interface Holds { hold?: string | null; holdHere?: string | null }

/** What the destinations need of a conversation: its canonical identity and provider (a listed session, or a `NativeRef`). */
type Openable = Pick<AgentSession, 'id' | 'provider'>;

const TARGETS: NativeDestination[] = ['iterm', 'desktop'];
/** Giving it to Claude desktop: its engine then stays resident, so coming back here is not La Régie's to decide. */
const keepsAfter = (target: NativeDestination, session: Openable) => target === 'desktop' && session.provider === 'claude';
const targetIcon = (target: NativeDestination) => (target === 'iterm' ? <SquareTerminal size={14} /> : <AppWindow size={14} />);

/* ───────────── Status ───────────── */

function statusText(snapshot: NativeSessionIntegration, provider: AgentSession['provider'], t: Messages) {
  const n = t.nativeChat;
  const status = chatStatus(snapshot);
  const app = appName(provider, t);
  // A Claude thread open in Desktop is still this thread (one thread, 01/11): the same words as any agent.
  if (status === 'desktop' && provider === 'claude') return { status: 'continuing' as const, label: n.status.continuing, hint: n.statusHint.alsoOpen(app) };
  if (status === 'desktop') return { status, label: n.status.desktop(app), hint: n.statusHint.desktop(app) };
  return { status, label: n.status[status], hint: n.statusHint[status] };
}

/**
 * Where this conversation runs now, in one word or two; nothing before the server has said. The owner is named only
 * from a read that succeeded: after a failed one (an earlier snapshot still held included), it is unknown, with the
 * reason, until a read succeeds again.
 */
export function NativeChatStatus({ session }: { session: AgentSession }) {
  const { t } = useI18n();
  const entry = useNativeChat(session.id);
  const controlStates = useControlStates(useNow());
  if (entry.error) {
    return (
      <span className="nchat-status nchat-status--unknown" title={`${t.nativeChat.statusHint.unknown} ${failureText(entry.error, t)}`}>
        <span className="nchat-status__dot" aria-hidden="true" />{t.nativeChat.status.unknown}
      </span>
    );
  }
  if (!entry.snapshot) return null;
  const { status, label, hint } = statusText(entry.snapshot, session.provider, t);
  // The real process: this chat may work in another app, and the words stay the same.
  const working = controlStates.get(session.id) === 'working';
  return (
    <span className={`nchat-status nchat-status--${working ? 'running' : status}`} title={hint}>
      <span className="nchat-status__dot" aria-hidden="true" />{working ? t.nativeChat.status.running : label}
    </span>
  );
}

/* ───────────── Destinations ───────────── */

export function useOpenRun(session: Openable) {
  const { notify } = useUi();
  return async (target: NativeDestination, when: 'now' | 'after-turn' | 'stop') => {
    const attempt = await nativeChatStore.open(session.id, target, when);
    const where = (m: Messages) => targetName(target, session.provider, m);
    const reason = (m: Messages) => (attempt.receipt ? chatReason(attempt.receipt.code, m) : attempt.failure ? failureText(attempt.failure, m) : null) ?? '';
    if (attempt.phase === 'answered' && attempt.receipt) {
      const outcome = attempt.receipt.outcome;
      // Said from the receipt's outcome and target alone: a code's label could name another place, or none.
      notify({
        tone: 'success',
        title: m => (outcome === 'queued' ? m.nativeChat.done.queued(where(m)) : outcome === 'shown' ? m.nativeChat.done.shown(where(m)) : m.nativeChat.done.opened(where(m))),
      });
      return;
    }
    notify({
      tone: 'danger',
      title: m => (attempt.phase === 'refused' ? m.nativeChat.openRefused(where(m)) : m.nativeChat.openNotConfirmed(where(m))),
      detail: m => (attempt.phase === 'lost' ? m.nativeChat.openLost : reason(m)),
    });
  };
}

/** Continue here: your consent, then this chat's page, where the composer appears. */
function continueHere(session: Openable) {
  void nativeChatStore.activate(session.id);
  // Already on its page (with your filters in the address): stay; from a list or the graph: go to it.
  const page = paths.agents(session.id);
  if (window.location.pathname !== page.split('?')[0]) navigate(page);
}

/**
 * One menu line per place this same conversation can be: here, iTerm2, the
 * provider's app. Each says what choosing it does; an action the server did
 * not enable is shown with its reason and does nothing. `ref`: the exact
 * conversation (`refOfSession`, or `nativeRef` of a recorded native ID); null
 * reads nothing.
 */
export function useDestinationEntries(ref: NativeRef | null, { hold = null, holdHere = null }: Holds = {}): { entries: MenuEntry[]; entry: Entry } {
  const { t } = useI18n();
  const entry = useNativeChat(ref?.id ?? null);
  const session: Openable = ref ?? { id: '', provider: 'claude' };
  const run = useOpenRun(session);
  const n = t.nativeChat;
  const d = n.destination;
  const snapshot = entry.snapshot;
  if (!snapshot || !ref) {
    const label = entry.error ? d.readFailed : d.checking;
    return { entry, entries: [{ kind: 'item', key: 'checking', label, disabled: true, icon: entry.error ? <TriangleAlert size={14} /> : <LoaderCircle size={14} className="spin" />, onSelect: () => undefined }] };
  }
  const entries: MenuEntry[] = [];
  const here = holdHere ?? hold;
  if (isContinuedHere(snapshot)) {
    entries.push({ kind: 'item', key: 'here', label: d.continuingHere, detail: n.statusHint.continuing, icon: <MessageSquare size={14} />, disabled: true, onSelect: () => undefined });
  } else {
    const on = snapshot.canActivate && !here && entry.activate?.phase !== 'sending';
    entries.push({
      kind: 'item', key: 'here', label: d.continueHere, detail: on ? d.continueHereDetail : chatReason(here ?? snapshot.reason, t) ?? n.foot.notHere,
      icon: <MessageSquare size={14} />, disabled: !on, onSelect: () => continueHere(session),
    });
  }
  const opening = entry.open?.phase === 'sending';
  const turnActive = isTurnActive(snapshot.turn);
  for (const target of TARGETS) {
    const place = snapshot.destinations[target];
    const where = targetName(target, session.provider, t);
    const icon = targetIcon(target);
    const off = !place.enabled || hold !== null || opening;
    const reason = (hold ? chatReason(hold, t) : chatReason(place.reason, t)) ?? d.unavailable;
    // Opening or moving it there gives it away: said on the choice itself, not after.
    const keeps = (text: string) => (keepsAfter(target, session) ? `${text} · ${d.keepsClaude}` : text);
    if (place.kind === 'handoff' && turnActive && !off) {
      // A reply runs here: moving it is your choice between letting it finish and stopping it. Never a silent interrupt.
      entries.push({ kind: 'item', key: `${target}-after`, label: d.afterTurn(where), detail: keeps(d.afterTurnDetail), icon, onSelect: () => void run(target, 'after-turn') });
      if (snapshot.canStop) entries.push({ kind: 'item', key: `${target}-stop`, label: d.stopAndMove(where), detail: keeps(d.stopAndMoveDetail), icon: <Square size={13} />, danger: true, onSelect: () => void run(target, 'stop') });
      continue;
    }
    const label = place.kind === 'show' ? d.show(where) : place.kind === 'handoff' ? d.move(where) : d.open(where);
    const detail = off ? reason : place.kind === 'show' ? d.showDetail : keeps(place.kind === 'handoff' ? d.moveDetail : d.openDetail);
    entries.push({ kind: 'item', key: target, label, detail, icon: place.kind === 'handoff' ? <MoveRight size={14} /> : icon, disabled: off, onSelect: () => void run(target, 'now') });
  }
  return { entries, entry };
}

/**
 * A place control as a button: where it runs is said elsewhere; this says where it can go. `name`: how the
 * conversation is called in the menu's title.
 */
export function NativeDestinations({ target, name, hold = null, holdHere = null, fallback }: Holds & { target: NativeRef; name: string; fallback?: ReactNode }) {
  const { t } = useI18n();
  const { entries, entry } = useDestinationEntries(target, { hold, holdHere });
  const [anchor, setAnchor] = useState<Anchor | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  // A server without this integration: the earlier native actions stay, rather than nothing.
  if (!entry.snapshot && entry.error?.status === 404 && fallback) return <>{fallback}</>;
  const busy = entry.open?.phase === 'sending' || (!entry.snapshot && entry.loading);
  return (
    <>
      <button ref={button} type="button" className="btn btn--secondary btn--sm nchat-dest" aria-haspopup="menu" aria-expanded={anchor !== null} aria-busy={busy || undefined}
        title={t.nativeChat.openInTitle(name)} onClick={event => setAnchor(anchor ? null : anchorOf(event.currentTarget))}>
        {busy ? <LoaderCircle size={14} className="spin" aria-hidden="true" /> : <AppWindow size={14} aria-hidden="true" />}
        <span className="native__label">{t.nativeChat.openIn}</span><ChevronDown size={12} aria-hidden="true" />
      </button>
      {anchor && <ActionMenu anchor={anchor} label={t.nativeChat.openInTitle(name)} entries={entries} align="end"
        onClose={focus => { setAnchor(null); if (focus) button.current?.focus(); }} />}
    </>
  );
}

/**
 * The header's one way out of the Board: a click on the left goes to the place this conversation
 * belongs, at once; the arrow lists the other places and the resume command. The click never waits for
 * the snapshot: the button says "Opening" in the same frame, the server checks ownership again and
 * refuses an unsafe open, and the outcome arrives as a notification.
 */
export function OpenInButton({ session, name, hold = null }: { session: AgentSession; name: string; hold?: string | null }) {
  const { t } = useI18n();
  const { notify } = useUi();
  const ref = refOfSession(session);
  const { entries, entry } = useDestinationEntries(ref, { hold });
  const run = useOpenRun(session);
  const [anchor, setAnchor] = useState<Anchor | null>(null);
  const arrow = useRef<HTMLButtonElement>(null);
  const o = t.nativeChat.openButton;
  const primary = primaryDestination(entry.snapshot, session);
  const where = targetName(primary.target, session.provider, t);
  const opening = entry.open?.phase === 'sending';
  const on = primary.enabled && hold === null;
  const off = (hold ? chatReason(hold, t) : chatReason(primary.reason, t)) ?? t.nativeChat.destination.unavailable;
  const label = opening ? o.opening(targetName(entry.open!.target, session.provider, t))
    : primary.kind === 'show' ? t.nativeChat.destination.show(where)
    : primary.kind === 'handoff' ? t.nativeChat.destination.move(where)
    : t.nativeChat.destination.open(where);
  const command = resumeCommand(session);
  const menu: MenuEntry[] = command ? [...entries, { kind: 'separator', key: 'copy-gap' }, {
    kind: 'item', key: 'copy-resume', label: o.copy, detail: o.copyDetail, icon: <Copy size={14} />,
    onSelect: () => void copyText(command).then(done => notify(done
      ? { tone: 'success', title: m => m.nativeChat.openButton.copied, detail: () => command }
      : { tone: 'danger', title: m => m.common.copyFailed })),
  }] : entries;
  return (
    <span className="open-in">
      <button type="button" className="btn btn--secondary btn--sm open-in__main" data-track="agent-open-primary" aria-disabled={!on || undefined} aria-busy={opening || undefined}
        title={on ? (primary.kind !== 'show' && keepsAfter(primary.target, session) ? `${label} · ${t.nativeChat.destination.keepsClaude}` : label) : off}
        onClick={() => { if (on && !opening) void run(primary.target, primary.when); }}>
        {opening ? <LoaderCircle size={14} className="spin" aria-hidden="true" /> : targetIcon(primary.target)}
        <span className="native__label">{label}</span>
      </button>
      <button ref={arrow} type="button" className="btn btn--secondary btn--sm open-in__more" data-track="agent-open-menu" aria-haspopup="menu" aria-expanded={anchor !== null}
        aria-label={t.nativeChat.openInTitle(name)} title={t.nativeChat.openInTitle(name)} onClick={event => setAnchor(anchor ? null : anchorOf(event.currentTarget))}>
        <ChevronDown size={13} aria-hidden="true" />
      </button>
      {anchor && <ActionMenu anchor={anchor} label={t.nativeChat.openInTitle(name)} entries={menu} align="end"
        onClose={focus => { setAnchor(null); if (focus) arrow.current?.focus(); }} />}
    </span>
  );
}

/** An open or move whose answer was lost or not confirmed: said where it cannot be missed, with the same request to retry. */
export function NativeOpenNote({ session }: { session: Openable }) {
  const { t } = useI18n();
  const entry = useNativeChat(session.id);
  const run = useOpenRun(session);
  const attempt: OpenAttempt | null = entry.open;
  const queued = entry.snapshot?.handoff?.outcome === 'queued' ? entry.snapshot.handoff : null;
  if (queued && !attempt) {
    return <p className="nchat-note" role="status"><MoveRight size={13} aria-hidden="true" /><span>{t.nativeChat.queuedNote(targetName(queued.target, session.provider, t))}</span></p>;
  }
  if (!attempt || attempt.phase === 'sending' || attempt.phase === 'answered') return null;
  const where = targetName(attempt.target, session.provider, t);
  const reason = attempt.receipt ? chatReason(attempt.receipt.code, t) : attempt.failure ? failureText(attempt.failure, t) : null;
  const retry = attempt.phase === 'lost' || attempt.phase === 'uncertain';
  return (
    <p className={`nchat-note nchat-note--warn${attempt.phase === 'refused' ? ' is-refused' : ''}`} role="alert">
      <TriangleAlert size={13} aria-hidden="true" />
      <span>{attempt.phase === 'refused' ? t.nativeChat.openRefused(where) : t.nativeChat.openNotConfirmed(where)} {attempt.phase === 'lost' ? t.nativeChat.openLost : reason}</span>
      {retry && <button type="button" className="btn btn--ghost btn--sm" onClick={() => void run(attempt.target, attempt.when)}><RefreshCw size={12} aria-hidden="true" />{t.native.retry}</button>}
      <button type="button" className="btn btn--ghost btn--sm" onClick={() => nativeChatStore.clearOpen(session.id)}>{t.native.dismiss}</button>
    </p>
  );
}

/** Where it runs, its settings, and why each place is or is not available: for the header's details. */
export function NativeChatFacts({ session }: { session: AgentSession }) {
  const { t } = useI18n();
  const entry = useNativeChat(session.id);
  const n = t.nativeChat;
  const snapshot = entry.snapshot;
  if (!snapshot) return <p className="agent-control__hint muted">{entry.error ? `${n.foot.readFailed} ${failureText(entry.error, t)}` : n.foot.checking}</p>;
  const { label, hint } = statusText(snapshot, session.provider, t);
  return (
    <div className="nchat-facts">
      <p className="agent-control__hint"><strong>{label}.</strong> {hint}{snapshot.reason && <> {chatReason(snapshot.reason, t)}</>}</p>
      <Settings snapshot={snapshot} />
      <ul className="nchat-facts__list">
        {TARGETS.map(target => {
          const place = snapshot.destinations[target];
          const where = targetName(target, session.provider, t);
          return (
            <li key={target} className={place.enabled ? undefined : 'native__off'}>
              {targetIcon(target)}
              <span>{place.kind === 'show' ? n.destination.show(where) : place.kind === 'handoff' ? n.destination.move(where) : n.destination.open(where)}</span>
              {!place.enabled && <span className="muted"> · {chatReason(place.reason, t) ?? n.destination.unavailable}</span>}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function Settings({ snapshot }: { snapshot: NativeSessionIntegration }) {
  const { t } = useI18n();
  const s = t.nativeChat.settings;
  const settings = snapshot.settings;
  if (!settings || (!settings.model && !settings.effort && !settings.permissions)) return null;
  const parts = [settings.model && s.model(settings.model), settings.effort && s.effort(settings.effort), settings.permissions && s.permissions(settings.permissions)].filter(Boolean);
  return <p className="nchat-settings" title={s.note}><span className="sr-only">{s.label}: </span>{parts.join(' · ')}</p>;
}

/* ───────────── Names ───────────── */

/**
 * Renaming from the header: the native title itself when the provider takes it
 * (and the board name, now redundant, is cleared), the board-only name otherwise.
 * Nothing claims a name went where it did not.
 */
export function useNativeRename(session: AgentSession | undefined, boardRename: (value: string) => Promise<boolean>) {
  const { t } = useI18n();
  const { notify } = useUi();
  const { setPreferences, afterMutation } = useWorkspace();
  const entry = useNativeChat(session && canIntegrate(session) ? session.id : null);
  const title = entry.snapshot?.title;
  const native = session !== undefined && title?.mode === 'native' && title.enabled;
  const provider = session ? providerName(session.provider, t) : '';
  async function rename(value: string): Promise<boolean> {
    if (!session || !native) return boardRename(value);
    const next = cleanTitle(value).slice(0, TITLE_MAX);
    // Empty: no board name. The native title is never emptied from here.
    if (!next) return boardRename('');
    if (next === nativeAgentName(session) && !isRenamed(session)) return true;
    try {
      await api.nativeChatTitle(session.id, requestId(), next);
      if (isRenamed(session)) await setPreferences(session.id, { titleOverride: null });
      const own = session.provider;
      notify({ tone: 'success', title: m => m.nativeChat.rename.done(providerName(own, m)), detail: () => next });
      void afterMutation();
      return true;
    } catch (error) {
      const known = toFailure(error);
      // Unconfirmed is not "nothing changed": the name may have been written.
      const unknown = known.code === 'NATIVE_RENAME_UNCONFIRMED' || isLost(known, error);
      notify({ tone: 'danger', title: m => (unknown ? m.nativeChat.rename.unconfirmed : m.nativeChat.rename.failed), detail: m => chatReason(known.code, m) ?? failureText(known, m) });
      return false;
    }
  }
  return { native, rename, hint: native ? t.nativeChat.rename.native(provider) : t.nativeChat.rename.boardOnly };
}

/* ───────────── The live turn ───────────── */

/**
 * What shows live instead of the history: the turn running here, and replies that just ended. It disappears when the
 * read that has it lands, so a message is never shown twice: `hideFrom` keeps those rows out of the history until then.
 * A reload during a reply reads rows the engine has written already, and this same rule leaves one copy of them.
 */
export function useLiveTurns(sessionId: string | null, history: SessionHistory) {
  const entry = useNativeChat(sessionId);
  const turn = entry.snapshot?.turn ?? null;
  const settled = entry.settled;
  const updated = settled !== null && history.loadedAt !== null && history.loadedAt > settled.at && !history.reading;
  let shown: Turn | null = turn;
  if (turn && turnDismissed(entry, sessionId, turn.id)) shown = null;
  else if (turn && isTurnSettled(turn) && turn.status!=='completed') {
    const watched = settled?.turnId === turn.id;
    // A turn that ended before this page opened is already in the history; one that just ended stays until the history has it.
    if (turn.status !== 'failed' && !stoppedForHolder(turn) && (!watched || updated)) shown = null;
  }
  const trail = updated ? [] : entry.trail.filter(item => item.id !== shown?.id);
  // An unconfirmed turn may hold less than its rows: the history keeps them.
  const hideFrom = trail[0]?.startedAt ?? (shown && shown.status !== 'uncertain' ? shown.startedAt : null);
  // Stopped for another holder: what that holder wrote since is not this turn, and stays in the history.
  const hideTo = !trail.length && (stoppedForHolder(shown)||shown?.status==='completed') ? shown!.finishedAt : null;
  return { entry, shown, trail, updated, hideFrom, hideTo };
}

const asTurnSteps = (turn: Turn) => <NativeChatWork turn={turn} />;

/** The agent's name, face and time above its reply (#220); the provider name only where no agent is known. */
function AgentWho({ provider, at, reply, children }: { provider: AgentSession['provider']; at?: string | null; reply?: string | null; children?: ReactNode }) {
  const { t, f } = useI18n(), author = useThreadAuthor();
  return <header className="msg__meta tmsg__meta">
    {author ? (author.face ? <span className="tmsg__face" aria-hidden="true">{author.face}</span> : null) : <ProviderGlyph provider={provider} size={13} />}
    <span className="msg__who tmsg__who">{author?.name ?? speakerName(provider, t)}</span>
    {at ? <time className="tmsg__time" dateTime={at} title={f.fullDateTime(at)}>{f.clockTime(at)}</time> : null}
    {children}
    {reply?.trim() && <span className="msg__tools tmsg__acts"><CopyButton value={reply} label={t.reader.copyMessage} /></span>}
  </header>;
}

/** A reply that ended a moment ago, as the history will show it. */
function PastTurn({ turn, provider }: { turn: Turn; provider: AgentSession['provider'] }) {
  const { t, f } = useI18n();
  return <>
    <article id={`turn-${turn.id}`} className="msg msg--user">
      <header className="msg__meta"><span className="msg__who">{t.nativeChat.turn.you}</span><time dateTime={turn.startedAt}>{f.clockTime(turn.startedAt)}</time></header>
      <div className="msg__content"><div className="msg__body"><Markdown text={turn.text} className="md--reading md--chat" /></div></div>
      <ThreadSourceLink note={turn.fromNote} />
    </article>
    <article className="msg msg--assistant">
      <AgentWho provider={provider} at={turn.finishedAt ?? turn.startedAt} reply={turn.reply} />
      {asTurnSteps(turn)}
      {turn.reply && <div className="msg__content"><div className="msg__body"><Markdown text={turn.reply} className="md--reading md--chat" /></div></div>}
      <ChangedFiles turn={turn} />
    </article>
  </>;
}

/**
 * The turn running here, below the history. Once it ends the history is read
 * again; the turn disappears when that read lands, so it is never shown twice.
 * A failed or unconfirmed turn stays until you close it.
 */
export function NativeChatLive({ session, history, readOnly = false }: { session: AgentSession; history: SessionHistory; readOnly?: boolean }) {
  const { t, f } = useI18n();
  const { entry, shown, trail, updated } = useLiveTurns(session.id, history);
  const root = useRef<HTMLDivElement>(null);
  const n = t.nativeChat;
  const settled = entry.settled;
  const turn = entry.snapshot?.turn ?? null;

  // A turn that ended while watched: read the history again, once.
  const reload = history.reload;
  useEffect(() => { if (settled) reload(); }, [settled, reload]);
  useEffect(() => { if (updated) nativeChatStore.clearTrail(session.id); }, [updated, session.id]);

  const updateFailed = settled !== null && !updated && !history.reading && history.error !== null;
  const outgoing = outgoingMessages(entry);
  /*
   * #321: a message handed to the chat Claude Desktop holds open. The transcript is the one source: the server reads from it
   * whether the message arrived, whether its turn runs and when it ended. Each change reads the history again, so the reply
   * shows as soon as Desktop writes it, and the message shows here only until the history has it.
   */
  const now = useNow();
  const delivered = deliveriesToShow(entry, history.messages);
  const desktop = deliveryWait(entry, now);
  const deliveryKey = (entry.snapshot?.deliveries ?? []).map(item => `${item.requestId}:${item.state}`).join(',');
  const seenDeliveries = useRef<string | null>(null);
  useEffect(() => {
    if (seenDeliveries.current !== null && seenDeliveries.current !== deliveryKey) reload();
    seenDeliveries.current = deliveryKey;
  }, [deliveryKey, reload]);
  const holdFirst = outgoing.length > 0 && !isTurnActive(turn) && entry.snapshot?.queueHold ? entry.snapshot.queueHold : null;

  const asked = (entry.snapshot?.prompts ?? []).filter(prompt=>prompt.kind!=='approval');
  // A question stops the reply until you answer: it comes into view wherever you are reading.
  const newest = asked.length ? asked[asked.length - 1].id : null;
  useEffect(() => {
    if (newest) root.current?.querySelector(`[data-prompt="${CSS.escape(newest)}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [newest]);

  if (!shown && !outgoing.length && !asked.length && !trail.length && !delivered.length && !desktop) return <div ref={root} />;
  const provider = session.provider;
  const status = shown?.status;
  const streaming = status === 'running' || status === 'starting';
  // What runs now is said once, above the composer. Here: only an outcome that stays.
  const outcome = status === 'interrupted' ? n.turn.interrupted : status === 'uncertain' ? n.turn.uncertain : null;
  const users=[...(shown?[{id:shown.requestId,text:shown.text,createdAt:shown.startedAt,status:'accepted',closed:shown.closedInClaude,fromNote:shown.fromNote,turnId:shown.id}]:[]),
    ...(shown?.steers??[]).map(item=>({...item,status:entry.send.phase==='sending'&&entry.send.requestId===item.id?'sending':item.status,closed:false})),...outgoing.map(item=>({...item,createdAt:null,status:'sending',closed:false}))];

  return (
    <div ref={root} className="transcript nchat-live">
      {trail.map(item => <PastTurn key={item.id} turn={item} provider={provider} />)}
      {users.map(user=><ThreadMessage key={outgoingKey(user.id)} mine id={'turnId' in user ? `turn-${user.turnId}` : undefined} className={user.status==='sending'?'is-outgoing':''}
          data={{ 'user-request': user.id, outgoing: user.status==='sending'?user.id:undefined }} at={user.createdAt}>
          <div className="msg__body"><Markdown text={user.text} className="md--reading md--chat" /></div>
          <ThreadSourceLink note={'fromNote' in user ? user.fromNote : undefined} />
          {user.status==='uncertain'&&<p className="nchat-closed" role="status">Delivery is uncertain. Check this conversation before sending again.</p>}
          {user.closed&&<p className="nchat-closed" data-closed-in-claude>{n.turn.closedInClaude}</p>}
        </ThreadMessage>)}
      {shown &&
        <article className={`msg msg--assistant nchat-reply nchat-reply--${status ?? 'starting'}`}>
          <AgentWho provider={provider} at={shown.startedAt} reply={shown.reply}>{outcome && <span className={`nchat-reply__status is-${status}`} role="status">{outcome}</span>}</AgentWho>
          {shown && asTurnSteps(shown)}
          {shown?.reply
            ? <div className="msg__content"><div className="msg__body"><Markdown text={shown.reply} className={`md--reading md--chat${streaming ? ' is-streaming' : ''}`} stream={streaming} /></div></div>
            : null}
          <ChangedFiles turn={shown} />
          {status === 'failed' && <p className="cturn__error" role="alert">{n.turn.failed}{shown?.error && <> {chatReason(shown.error, t)}</>}</p>}
          {status === 'uncertain' && <p className="cturn__note" role="note">{n.turn.uncertainText}</p>}
          {stoppedForHolder(shown) && <p className="cturn__note" role="note" data-turn-stopped>{shown!.error === 'NATIVE_EXTERNAL_WRITER' ? chatReason(shown!.error, t) : n.turn.stoppedUnverified}</p>}
          {updateFailed && <p className="cturn__note" role="note">{n.turn.updateFailed}</p>}
          {shown && (status === 'failed' || status === 'uncertain' || stoppedForHolder(shown) || updateFailed) && (
            <div className="cturn__actions">
              {(status === 'uncertain' || updateFailed) && <button type="button" className="btn btn--ghost btn--sm" onClick={() => { nativeChatStore.load(session.id); history.reload(); }}>
                <RefreshCw size={12} aria-hidden="true" />{n.composer.check}
              </button>}
              <button type="button" className="btn btn--ghost btn--sm" onClick={() => nativeChatStore.dismissTurn(session.id, shown.id)}>{n.turn.dismiss}</button>
            </div>
          )}
          {!readOnly && entry.snapshot && asked.length > 0 && <Prompts session={session} snapshot={entry.snapshot} entry={entry} />}
        </article>
      }
      {delivered.map(item => <ThreadMessage key={outgoingKey(item.requestId)} mine at={item.deliveredAt} data={{ 'user-request': item.requestId, delivered: item.state }}>
        <div className="msg__body"><Markdown text={item.text} className="md--reading md--chat" /></div>
      </ThreadMessage>)}
      {desktop && desktop.phase !== 'quiet' && !shown && !outgoing.length && (
        <article className="msg msg--assistant nchat-reply nchat-reply--starting" data-desktop-working>
          <AgentWho provider={provider} />
          <p className="cturn__waiting" aria-hidden="true"><i /><i /><i /></p>
        </article>
      )}
      {outgoing.length > 0 && !shown && !holdFirst && (
        <article className="msg msg--assistant nchat-reply nchat-reply--starting">
          <AgentWho provider={provider} />
          <p className="cturn__waiting" aria-hidden="true"><i /><i /><i /></p>
        </article>
      )}
    </div>
  );
}

/* ───────────── Footer ───────────── */

/** #335: "Running here · Open in Desktop". Open hands the chat back to Claude Desktop; a reply running here ends first. */
function RunningHere({ session, snapshot, entry }: { session: AgentSession; snapshot: NativeSessionIntegration; entry: ReturnType<typeof useNativeChat> }) {
  const { t } = useI18n();
  const r = t.nativeChat.runningHere, place = snapshot.destinations.desktop;
  const opening = entry.open?.phase === 'sending';
  return <p className="nchat-state nchat-here" data-running-here>
    <span className="nchat-state__what" role="status">{r.label}</span>
    <span aria-hidden="true">·</span>
    <button type="button" className="btn btn--ghost btn--sm" data-open-in-desktop disabled={!place.enabled || opening} title={place.enabled ? r.openTitle : chatReason(place.reason, t) ?? r.openTitle}
      onClick={() => void nativeChatStore.open(session.id, 'desktop', isTurnActive(snapshot.turn) ? 'after-turn' : 'now')}>
      <AppWindow size={12} aria-hidden="true" />{r.open}
    </button>
  </p>;
}

/**
 * Where you would type. Continued here: the provider's prompts, then the
 * composer. Otherwise: where it runs, why it is not continued here, and the
 * actions that follow (continue here, show or open it elsewhere, check again).
 */
export function NativeChatFoot({ session, history, onSent, hold = null, holdHere = null }: Holds & { session: AgentSession; history: SessionHistory; onSent: () => void }) {
  const { t, f } = useI18n();
  const entry = useNativeChat(session.id);
  const now = useNow();
  const n = t.nativeChat;
  const snapshot = entry.snapshot;
  if (!snapshot) {
    if (!entry.error) return <p className="nchat-wait" role="status"><LoaderCircle size={14} className="spin" aria-hidden="true" />{n.foot.checking}</p>;
    return (
      <div className="nchat-start nchat-start--warn" role="alert">
        <p className="nchat-start__title"><TriangleAlert size={14} aria-hidden="true" />{n.foot.readFailed}</p>
        <p className="nchat-start__text">{chatReason(entry.error.code, t) ?? failureText(entry.error, t)}</p>
        <div className="nchat-start__actions"><RecheckButton session={session} /></div>
      </div>
    );
  }
  // No step before typing: a thread you can write to shows its composer, and the first send is the consent.
  const continued = canWrite(snapshot);
  const outgoing = outgoingMessages(entry).length > 0;
  const desktop = deliveryWait(entry, now);
  const desktopText = desktop ? n.delivery[desktop.phase] : null;
  return (
    <div className="nchat-foot">
      <T3CodeNote />
      {!isTurnActive(snapshot.turn)&&outgoing&&(()=>{const text=waitText(snapshot.queueHold, t, snapshot.holdUntil ? f.clockTime(snapshot.holdUntil) : null);
        return <p className="nchat-state" data-live-status data-finishing-in-desktop={snapshot.queueHold==='NATIVE_TURN_RUNNING'||undefined}><span className="nchat-state__what" role="status" title={text}>{text}</span></p>;})()}
      {/* #335: the Board runs this chat here, in the same line as the wait before it, so nothing moves when the turn starts. */}
      {!outgoing&&!desktop&&runningHere(snapshot)&&<RunningHere session={session} snapshot={snapshot} entry={entry} />}
      {!isTurnActive(snapshot.turn)&&!outgoing&&desktop&&<p className={`nchat-state is-${desktop.phase}`} data-live-status data-delivery={desktop.phase}>
        <span className="nchat-state__what" role="status" title={desktop.phase === 'quiet' ? n.delivery.quietHint : desktopText!}>{desktopText}</span></p>}
      <Queue session={session} snapshot={snapshot} entry={entry} />
      {hold
        ? <HeldCard session={session} snapshot={snapshot} entry={entry} reason={hold} closed />
        : continued
          ? <Composer session={session} snapshot={snapshot} entry={entry} history={history} onSent={onSent} />
          : <HeldCard session={session} snapshot={snapshot} entry={entry} reason={holdHere} />}
    </div>
  );
}

/** Lot 5 (refonte): one quiet line. Live agent conversations are handled in T3 Code; this chat still works. */
function T3CodeNote() {
  const { t } = useI18n();
  const fr = t.locale === 'fr';
  return <p className="nchat-note nchat-note--t3" data-t3-note role="note">
    <span>{fr ? 'Les conversations d’agents en direct se font désormais dans T3 Code. Ce fil reste utilisable ici.' : 'Live agent conversations are now handled in T3 Code. This thread still works here.'}</span>
  </p>;
}

function RecheckButton({ session, entry }: { session: AgentSession; entry?: Entry }) {
  const { t } = useI18n();
  const loading = entry?.loading ?? false;
  return (
    <button type="button" className="btn btn--ghost btn--sm" aria-busy={loading || undefined} onClick={() => nativeChatStore.load(session.id)}>
      <RefreshCw size={13} className={loading ? 'spin' : undefined} aria-hidden="true" />{t.nativeChat.foot.recheck}
    </button>
  );
}

/** Not continued here: why, and what can be done instead. Never a lock without a way forward. */
function HeldCard({ session, snapshot, entry, reason, closed = false }: { session: AgentSession; snapshot: NativeSessionIntegration; entry: Entry; reason: string | null; closed?: boolean }) {
  const { t } = useI18n();
  const n = t.nativeChat;
  const run = useOpenRun(session);
  const provider = providerName(session.provider, t);
  const { status, label, hint } = statusText(snapshot, session.provider, t);
  const canStart = snapshot.canActivate && !reason && !snapshot.activated;
  const attempt = entry.activate;
  const starting = attempt?.phase === 'sending';
  const opening = entry.open?.phase === 'sending';
  // Showing or opening it elsewhere, as the server allows; nothing while a board-owned run writes to it.
  const places = closed ? [] : TARGETS.filter(target => snapshot.destinations[target].enabled && snapshot.destinations[target].kind !== 'handoff');
  // The owner is already said by the status; its generic code would only say it again.
  const code = reason ?? snapshot.reason;
  const why = code === 'NATIVE_OWNED_ELSEWHERE' && status !== 'unknown' && status !== 'none' ? null : chatReason(code, t);
  const newFromThis = t.companion.continue.button.replace(/…$/, '');
  return (
    <div className={`nchat-start${canStart ? ' nchat-start--ready' : ''}`}>
      {canStart ? <>
        <p className="nchat-start__title"><MessageSquare size={14} aria-hidden="true" />{n.foot.title}</p>
        <p className="nchat-start__text">{n.foot.text(provider)}</p>
        <Settings snapshot={snapshot} />
      </> : <>
        <p className="nchat-start__title"><span className={`nchat-status nchat-status--${status}`}><span className="nchat-status__dot" aria-hidden="true" />{label}</span></p>
        <p className="nchat-start__text">
          {status === 'none' && !snapshot.activated ? n.foot.notHere : hint}
          {/* A terminal's CLI is yours to end; a desktop app's engine stays: no wording suggests a close that frees it. */}
          {status === 'terminal' && <> {n.foot.neverCloses}</>}
          {status === 'desktop' && session.provider !== 'claude' && <> {n.foot.notTakenOver(newFromThis)}</>}
          {why && <> {why}</>}
        </p>
      </>}
      <div className="nchat-start__actions">
        {canStart && (
          <button type="button" className="btn btn--primary btn--sm" aria-busy={starting || undefined} disabled={starting} onClick={() => void nativeChatStore.activate(session.id)}>
            {starting ? <LoaderCircle size={14} className="spin" aria-hidden="true" /> : <MessageSquare size={14} aria-hidden="true" />}
            {starting ? n.foot.continuing : n.foot.continue}
          </button>
        )}
        {places.map(target => {
          const place = snapshot.destinations[target];
          const where = targetName(target, session.provider, t);
          return (
            <button key={target} type="button" className="btn btn--secondary btn--sm" disabled={opening} onClick={() => void run(target, 'now')}
              title={place.kind === 'open' && keepsAfter(target, session) ? n.destination.keepsClaude : undefined}>
              {targetIcon(target)}{place.kind === 'show' ? n.destination.show(where) : n.destination.open(where)}
            </button>
          );
        })}
        {!canStart && <RecheckButton session={session} entry={entry} />}
      </div>
      <AttemptLine attempt={attempt} lost={n.foot.activateLost} refused={n.foot.activateRefused}
        onRetry={() => void nativeChatStore.activate(session.id)} onDismiss={() => nativeChatStore.clearActivate(session.id)} />
    </div>
  );
}

/** A lost or refused request, in one line: the same request to retry when its answer was lost. */
function AttemptLine({ attempt, lost, refused, onRetry, onDismiss }: { attempt: Attempt | AnswerAttempt | null | undefined; lost: string; refused: string; onRetry: () => void; onDismiss?: () => void }) {
  const { t } = useI18n();
  if (!attempt || attempt.phase === 'sending') return null;
  const failure: ApiFailure = attempt.failure;
  const reason = chatReason(failure.code, t) ?? failureText(failure, t);
  return (
    <p className={`nchat-note nchat-note--warn${attempt.phase === 'refused' ? ' is-refused' : ''}`} role="alert">
      <TriangleAlert size={13} aria-hidden="true" />
      <span>{attempt.phase === 'lost' ? lost : `${refused} ${reason}`}</span>
      {attempt.phase === 'lost' && <button type="button" className="btn btn--ghost btn--sm" onClick={onRetry}><RotateCcw size={12} aria-hidden="true" />{t.nativeChat.composer.retry}</button>}
      {onDismiss && attempt.phase === 'refused' && <button type="button" className="btn btn--ghost btn--sm" onClick={onDismiss}>{t.nativeChat.composer.dismiss}</button>}
    </p>
  );
}

/* ───────────── Live state ───────────── */

/** Time since `from`, as it reads in the status line: 8s, 1m 05s, 1h 02m. */
export { elapsedText } from '../lib/chatWhileWorking';

/* ───────────── Queue ───────────── */

/** Messages for after this reply: dashed, because they are not sent yet. Each can come back to the box, or go. */
function Queue({ session, snapshot, entry }: { session: AgentSession; snapshot: NativeSessionIntegration; entry: Entry }) {
  const { t } = useI18n();
  const c = t.nativeChat.composer;
  const idle = !isTurnActive(snapshot.turn) && entry.send.phase !== 'sending';
  const saved = snapshot.queue ?? [];
  const known = new Set((snapshot.queue ?? []).map(item => item.id));
  const moving = entry.queueing.filter(item => !known.has(item.id));
  if (!saved.length && !moving.length) return null;
  const focusBox = () => window.requestAnimationFrame(() => {
    const box = document.querySelector<HTMLTextAreaElement>('.nchat-composer textarea');
    if (box) { box.focus(); box.setSelectionRange(box.value.length, box.value.length); }
  });
  return (
    <div className="nchat-queue-wrap">
      {/* #335: a wait for Desktop to finish is said once, in the line above ("Finishing in Desktop…"): it goes by itself, it does not wait for you. */}
      {snapshot.queueHold && !snapshot.holdUntil && <p className="nchat-note nchat-note--warn" role="status"><TriangleAlert size={13} aria-hidden="true" /><span>{c.queueHeld} {chatReason(snapshot.queueHold, t)}</span></p>}
      <ul className="nchat-queue" aria-label={c.queueLabel(saved.length + moving.length)}>
        {saved.map(item => (
          <li key={item.id} id={item.turnId ? `turn-${item.turnId}` : undefined} className="nchat-queued" data-queue-item={item.id}>
            <span className="nchat-queued__label">Queued ·</span><span className="nchat-queued__text" title={item.text}>{item.text}</span>
            <ThreadSourceLink note={item.fromNote} />
            {item.images.length > 0 && <ImageIcon size={14} className="nchat-queued__image" aria-label={c.images} />}
            <button type="button" className="btn btn--ghost btn--sm" data-queue-send disabled={item.canSendNow===false||!idle&&snapshot.delivery!=='steer'} title={item.canSendNow===false||!idle&&snapshot.delivery!=='steer'?'Available when the current turn ends':c.queueSendTitle} onClick={() => void nativeChatStore.sendQueued(session.id, item.id)}>{c.queueSend}</button>
            <button type="button" className="icon-btn nchat-queued__tool" data-queue-edit aria-label={c.queueEdit} title={c.queueEdit} onClick={() => { void nativeChatStore.editQueued(session.id, item.id); focusBox(); }}><Pencil size={13} aria-hidden="true" /></button>
            <button type="button" className="icon-btn nchat-queued__tool" data-queue-remove aria-label={c.queueRemove} title={c.queueRemove} onClick={() => void nativeChatStore.removeQueued(session.id, item.id)}><X size={14} aria-hidden="true" /></button>
          </li>
        ))}
        {moving.map(item => (
          <li key={item.id} className={`nchat-queued${item.lost ? ' is-lost' : ' is-saving'}`} data-queue-item={item.id}>
            <span className="nchat-queued__label">Queued ·</span><span className="nchat-queued__text" title={item.text}>{item.text}</span>
            {item.lost ? <>
              <span className="nchat-queued__why" role="alert">{c.queueLost}</span>
              <button type="button" className="btn btn--ghost btn--sm" onClick={() => nativeChatStore.retryQueueing(session.id, item.id)}><RotateCcw size={12} aria-hidden="true" />{c.retry}</button>
              <button type="button" className="icon-btn nchat-queued__tool" aria-label={c.queueRemove} title={c.queueRemove} onClick={() => nativeChatStore.dropQueueing(session.id, item.id)}><X size={14} aria-hidden="true" /></button>
            </> : <LoaderCircle size={13} className="spin" aria-label={c.queueSaving} />}
          </li>
        ))}
      </ul>
    </div>
  );
}

/* ───────────── Composer ───────────── */

interface MenuItem { key: string; insert: string; label: string; detail: string }

/** The list that @ and / open above the composer: arrows move, Enter or Tab take, Esc closes. */
function useComposerMenu(session: AgentSession, trigger: ComposerTrigger | null) {
  const [items, setItems] = useState<MenuItem[]>([]);
  const [active, setActive] = useState(0);
  const commands = useRef<NativeChatCommand[] | null>(null);
  const wanted = trigger ? `${trigger.kind}:${trigger.query}` : null;
  useEffect(() => {
    if (!trigger) { setItems([]); return; }
    const controller = new AbortController();
    const timer = window.setTimeout(() => void (async () => {
      try {
        let next: MenuItem[];
        if (trigger.kind === 'file') {
          const { files } = await api.nativeChatFiles(session.id, trigger.query, controller.signal);
          next = files.map(file => ({ key: file, insert: `@${file} `, label: file, detail: '' }));
        } else {
          commands.current ??= (await api.nativeChatCommands(session.id, controller.signal)).commands;
          const query = trigger.query.toLowerCase();
          next = commands.current.filter(command => command.name.toLowerCase().includes(query)).slice(0, 12)
            .map(command => ({ key: command.name, insert: `/${command.name} `, label: `/${command.name}`, detail: command.description }));
        }
        if (!controller.signal.aborted) { setItems(next); setActive(0); }
      } catch { if (!controller.signal.aborted) setItems([]); }
    })(), 60);
    return () => { window.clearTimeout(timer); controller.abort(); };
    // The trigger is read by its kind and text: its position alone changes nothing to ask for.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wanted, session.id]);
  return { items, active, setActive };
}

function Composer({ session, snapshot, entry, history, onSent }: { session: AgentSession; snapshot: NativeSessionIntegration; entry: Entry; history: SessionHistory; onSent: () => void }) {
  const { t } = useI18n();
  const n = t.nativeChat;
  const c = n.composer;
  const [draft, setDraft] = useDraft(session.id);
  // Coach and Tutor write here like any chat. A draft another page prepared for them (a page's question, a calendar item) lands in this box.
  const role = usePersonalAgents().agents?.find(agent => roleSessionId(agent) === session.id)?.role ?? null;
  const prepared = useRoleDraft(role ?? 'coach');
  useEffect(() => {
    if (!role || !prepared.trim()) return;
    if (!draft.trim()) setDraft(prepared);
    setRoleDraft(role, '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [role, prepared]);
  const [pick, setPick] = useComposerPick(session.id);
  const images = useComposerImages(session.id);
  const inputId = useId();
  const menuId = useId();
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const provider = providerName(session.provider, t);
  const send = entry.send;
  const turn = snapshot.turn;
  const busy = isTurnActive(turn);
  const sending = send.phase === 'sending';
  const lost = send.phase === 'lost' ? send : null;
  const stopping = turn?.status === 'stopping' || entry.stop?.phase === 'sending';
  const shown = lost ? lost.text : draft;
  const uploading = images.some(image => !image.id && !image.failed);
  // A message always goes: the state of the conversation can make it wait, never hold back the Enter that sends it.
  const canSend = !busy && !sending && !lost && !uploading && draft.trim() !== '';
  // A reply runs: the same Enter puts the message next in line. You are never held back from writing.
  const canQueue = (busy || sending) && !lost && !uploading && draft.trim() !== '';
  // One question waits: this box is where your own words for it go. There is one place to write, never two.
  const asked = snapshot.prompts.length ? [...snapshot.prompts].sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0] : null;
  const ownAnswer = asked?.kind === 'question' && asked.questions.length === 1 && entry.answers[asked.id]?.phase !== 'sending' ? asked : null;
  const approval=[...snapshot.prompts].sort((a,b)=>a.createdAt.localeCompare(b.createdAt)).find(prompt=>prompt.kind==='approval')??null;
  const changesSettings=Boolean(pick.model&&pick.model!==snapshot.settings?.model||pick.effort&&pick.effort!==snapshot.settings?.effort);
  const action=composerAction({running:busy,hasText:Boolean(draft.trim()),delivery:snapshot.delivery,queue:busy&&changesSettings});
  const actionLabel={send:'Send',steer:'Steer',queue:'Queue',stop:stopping?'Stopping':'Stop','after-tool':'After this tool'}[action];
  // One word for what the box is doing now (#220): idle, ready, sending, streaming or error.
  const composerState = lost || send.phase === 'refused' ? 'error' : sending ? 'sending' : busy ? 'streaming' : draft.trim() ? 'ready' : 'idle';
  const author = useThreadAuthor();
  const placeholder = author ? (t.locale === 'fr' ? `Écrire à ${author.name}…` : `Message ${author.name}…`) : `${c.placeholder(provider)}…`;

  useLayoutEffect(() => {
    const element = inputRef.current;
    if (!element) return;
    const measure = () => {
      element.style.height = 'auto';
      element.style.height = `${element.scrollHeight + 2}px`;
    };
    measure();
    // A box measured before its column has its width wraps every word: it measures again when its width changes.
    // #320: it watches the box's column, not the box whose height it writes, and writes on the next frame.
    if (typeof ResizeObserver === 'undefined') return;
    let width = element.offsetWidth;
    const frame = inNextFrame(() => { if (element.offsetWidth !== width) { width = element.offsetWidth; measure(); } });
    const observer = new ResizeObserver(frame.schedule);
    observer.observe(element.parentElement ?? element);
    return () => { observer.disconnect(); frame.cancel(); };
  }, [shown]);

  // No step before typing: opening a chat puts you in its box, unless you are typing somewhere else. Not on touch: no keyboard pops up unasked.
  useEffect(() => {
    if (isTypingTarget(document.activeElement) || window.matchMedia?.('(pointer: coarse)').matches) return;
    inputRef.current?.focus({ preventScroll: true });
  }, [session.id]);

  const [caret, setCaret] = useState(0);
  const [closedAt, setClosedAt] = useState<string | null>(null);
  const trigger = !lost && closedAt !== shown ? composerTrigger(shown, caret) : null;
  const menu = useComposerMenu(session, trigger);
  const menuOpen = trigger !== null && menu.items.length > 0;
  /** Where up-arrow is in your earlier messages; null while you write. */
  const walk = useRef<number | null>(null);

  function setText(text: string, at = text.length) {
    setDraft(text);
    setCaret(at);
    window.requestAnimationFrame(() => { inputRef.current?.setSelectionRange(at, at); });
  }

  function take(item: MenuItem) {
    if (!trigger) return;
    const after = shown.slice(caret);
    setText(`${shown.slice(0, trigger.start)}${item.insert}${after}`, trigger.start + item.insert.length);
    inputRef.current?.focus();
  }

  async function submit(forceQueue=false) {
    if (lost) { await nativeChatStore.retrySend(session.id); return; }
    if(approval)return;
    const chosen=composerAction({running:busy,hasText:Boolean(draft.trim()),delivery:snapshot.delivery,queue:forceQueue||busy&&changesSettings});
    if(chosen==='stop'){
      if(turn&&snapshot.canStop&&!stopping)await nativeChatStore.stop(session.id,turn.id);
      return;
    }
    if (!canSend && !canQueue) return;
    if (send.phase === 'refused') nativeChatStore.dismissSend(session.id);
    const text = draft.trim();
    if (ownAnswer) {
      walk.current = null;
      setDraft('');
      await nativeChatStore.answer(session.id, { turnId: ownAnswer.turnId, promptId: ownAnswer.id, answers: { [ownAnswer.questions[0].id]: [text] } });
      return;
    }
    const attachments = images.flatMap(image => (image.id ? [image.id] : []));
    const options: NativeChatSendOptions = { ...(pick.model ? { model: pick.model } : {}), ...(pick.effort ? { effort: pick.effort } : {}), ...(attachments.length ? { attachments } : {}),...(chosen==='queue'?{delivery:'queue'}:{}) };
    // The box is free at once. A refused message comes back to it.
    walk.current = null;
    setDraft('');
    // A message typed while the previous send still waits for its receipt goes to the durable queue:
    // it is delivered once, after it, and never dropped (Sol review, PR 122).
    if (send.phase==='sending') { await nativeChatStore.afterSend(session.id, text, options); return; }
    if (busy&&chosen==='queue') { await nativeChatStore.enqueue(session.id, text, options); return; }
    onSent();
    const sent=await nativeChatStore.send(session.id, text, options);
    // Refused before leaving (another send became pending meanwhile): the text comes back, never lost.
    if(!sent&&nativeChatStore.get(session.id).send.phase!=='refused'&&!readDraft(session.id).trim())setDraft(text);
  }

  /** #335: the explicit secondary choice: the chat open in Claude Desktop takes this message through its inbox, text only. */
  const canSendToDesktop = Boolean(snapshot.canSendToDesktop) && canSend && !ownAnswer && images.length === 0;
  async function sendToDesktop() {
    if (!canSendToDesktop) return;
    const text = draft.trim();
    walk.current = null;
    setDraft('');
    onSent();
    const sent = await nativeChatStore.send(session.id, text, { delivery: 'desktop' });
    if (!sent && nativeChatStore.get(session.id).send.phase !== 'refused' && !readDraft(session.id).trim()) setDraft(text);
  }

  // Esc stops the reply, wherever the focus is, unless you are in a dialog, a menu or another field.
  const stoppable = busy && snapshot.canStop && turn ? turn.id : null;
  useEffect(() => {
    if (!stoppable) return;
    function onKey(event: globalThis.KeyboardEvent) {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
      if (document.querySelector('dialog[open], [role="menu"]')) return;
      const target = event.target;
      if (isTypingTarget(target) && !(target instanceof HTMLTextAreaElement && target.closest('.nchat-composer'))) return;
      event.preventDefault();
      void nativeChatStore.stop(session.id, stoppable!);
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [stoppable, session.id]);

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.nativeEvent.isComposing) return;
    if (menuOpen) {
      const count = menu.items.length;
      if (event.key === 'ArrowDown') { event.preventDefault(); menu.setActive((menu.active + 1) % count); return; }
      if (event.key === 'ArrowUp') { event.preventDefault(); menu.setActive((menu.active - 1 + count) % count); return; }
      if ((event.key === 'Enter' && !event.shiftKey) || event.key === 'Tab') { event.preventDefault(); take(menu.items[Math.min(menu.active, count - 1)]); return; }
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setClosedAt(shown); return; }
    }
    if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); void submit(event.metaKey||event.ctrlKey); return; }
    // Idle, Esc gives the keys back to the page.
    if (event.key === 'Escape' && !busy) { event.currentTarget.blur(); return; }
    const element = event.currentTarget;
    const atStart = !shown.slice(0, element.selectionStart).includes('\n');
    if(event.key==='ArrowUp'&&shown===''&&!event.shiftKey&&!event.metaKey&&!event.ctrlKey){
      const last=snapshot.queue?.at(-1);
      if(last){event.preventDefault();void nativeChatStore.editQueued(session.id,last.id).then(()=>inputRef.current?.focus({preventScroll:true}));return;}
    }
    if (event.key === 'ArrowUp' && atStart && !event.shiftKey && !event.altKey && !event.metaKey && !event.ctrlKey && (shown === '' || walk.current !== null)) {
      const texts = sentTexts(history.messages, turn?.text);
      const at = (walk.current ?? texts.length) - 1;
      if (at >= 0) { event.preventDefault(); walk.current = at; setText(texts[at]); }
      return;
    }
    if (event.key === 'ArrowDown' && walk.current !== null && !shown.slice(element.selectionEnd).includes('\n')) {
      event.preventDefault();
      const texts = sentTexts(history.messages, turn?.text);
      const at = walk.current + 1;
      if (at < texts.length) { walk.current = at; setText(texts[at]); } else { walk.current = null; setText(''); }
    }
  }

  function addFiles(files: File[]) {
    const accepted = files.filter(file => IMAGE_TYPES.includes(file.type));
    accepted.forEach(file => addImage(session.id, file));
    return accepted.length > 0;
  }

  const hint = lost ? c.lostSafe
      : busy ? ''
        : entry.stream === 'reconnecting' ? c.offline : '';

  return (
    <form className="composer nchat-composer" data-composer-state={composerState} onSubmit={event => { event.preventDefault(); void submit(); }}
      onDragOver={(event: DragEvent) => { if (event.dataTransfer.types.includes('Files')) event.preventDefault(); }}
      onDrop={(event: DragEvent) => { if (addFiles([...event.dataTransfer.files])) event.preventDefault(); }}>
      {menuOpen && (
        <ul className="nchat-menu" id={menuId} role="listbox" data-composer-menu aria-label={trigger!.kind === 'file' ? c.menuFiles : c.menuCommands}>
          {menu.items.map((item, index) => (
            <li key={item.key} id={`${menuId}-${index}`} role="option" aria-selected={index === menu.active} className={`nchat-menu__item${index === menu.active ? ' is-active' : ''}`}
              onMouseEnter={() => menu.setActive(index)} onMouseDown={event => { event.preventDefault(); take(item); }}>
              {trigger!.kind === 'file' ? <FileText size={14} aria-hidden="true" /> : <TerminalSquare size={14} aria-hidden="true" />}
              <span className="nchat-menu__label" title={item.label}>{item.label}</span>
              {item.detail && <span className="nchat-menu__detail">{item.detail}</span>}
            </li>
          ))}
        </ul>
      )}
      {!approval&&<label htmlFor={inputId} className="sr-only">{c.label(provider)}</label>}
      {approval&&<PromptCard session={session} prompt={approval} attempt={entry.answers[approval.id]} keys />}
      {images.length > 0 && (
        <ul className="nchat-images" aria-label={c.images}>
          {images.map(image => (
            <li key={image.key} data-attachment={image.id ?? ''} className={`nchat-image${image.failed ? ' is-failed' : ''}`} title={image.failed ? c.imageFailed : image.name}>
              {image.preview ? <img src={image.preview} alt="" /> : <ImageIcon size={16} aria-hidden="true" />}
              <span className="nchat-image__name">{image.failed ? c.imageFailed : image.name}</span>
              {!image.id && !image.failed && <LoaderCircle size={13} className="spin" aria-hidden="true" />}
              <button type="button" className="nchat-image__remove" aria-label={c.removeImage(image.name)} onClick={() => removeImage(session.id, image.key)}><X size={13} aria-hidden="true" /></button>
            </li>
          ))}
        </ul>
      )}
      {!approval&&<textarea id={inputId} ref={inputRef} data-role-compose={role ?? undefined} className="composer__input composer__input--grow" rows={1} maxLength={SEND_TEXT_MAX}
        value={shown} readOnly={lost !== null||Boolean(approval)} aria-disabled={approval?true:undefined} aria-describedby={hint ? `${inputId}-hint` : undefined} placeholder={approval?'Resolve the permission request to continue':ownAnswer ? c.ownAnswer : placeholder}
        role="combobox" aria-autocomplete="list" aria-expanded={menuOpen} aria-controls={menuOpen ? menuId : undefined} aria-activedescendant={menuOpen ? `${menuId}-${menu.active}` : undefined}
        onChange={event => { walk.current = null; setDraft(event.target.value); setCaret(event.target.selectionStart); }}
        onSelect={event => setCaret(event.currentTarget.selectionStart)}
        onPaste={(event: ClipboardEvent<HTMLTextAreaElement>) => { if (addFiles([...event.clipboardData.files])) event.preventDefault(); }}
        onKeyDown={onKeyDown} />}
      {!approval&&<div className="composer__bar">
        <span className="nchat-picks">
          <Select className="nchat-pick" data-composer-model aria-label={c.model} title={c.model} value={pick.model} onChange={event => setPick({ model: event.target.value })}>
            <option value="">{modelLabel(snapshot.settings?.model) ?? c.modelDefault}</option>
            {(session.provider === 'codex' ? CODEX_MODELS : CLAUDE_MODELS).map(model => <option key={model} value={model}>{modelLabel(model)}</option>)}
          </Select>
          <Select className="nchat-pick" data-composer-effort aria-label={c.effort} title={c.effort} value={pick.effort} onChange={event => setPick({ effort: event.target.value })}>
            <option value="">{snapshot.settings?.effort ? c.effortName[snapshot.settings.effort] ?? snapshot.settings.effort : c.effortDefault}</option>
            {MODEL_EFFORTS.map(effort => <option key={effort} value={effort}>{c.effortName[effort]}</option>)}
          </Select>
        </span>
        <span className="composer__hint" id={`${inputId}-hint`}>{hint}</span>
        {lost ? <>
          <button type="button" className="btn btn--ghost btn--sm" onClick={() => { nativeChatStore.load(session.id); history.reload(); }}>{c.check}</button>
          <button type="button" className="btn btn--ghost btn--sm" title={c.writeNewTitle} onClick={() => { nativeChatStore.abandonSend(session.id); window.requestAnimationFrame(() => inputRef.current?.focus()); }}>
            <PenLine size={13} aria-hidden="true" />{c.writeNew}
          </button>
          <button type="submit" className="btn btn--primary btn--sm"><RotateCcw size={14} aria-hidden="true" />{c.retry}</button>
        </> : !approval&&<>
        {/* While a reply streams and you write the next message, Stop stays one click away beside it. */}
        {busy && action !== 'stop' && snapshot.canStop && turn ? <button type="button" className="icon-btn nchat-stop" data-composer-stop aria-label={stopping ? 'Stopping' : 'Stop'} title={stopping ? 'Stopping' : 'Stop (Esc)'} disabled={stopping}
          onClick={() => void nativeChatStore.stop(session.id, turn.id)}>{stopping ? <LoaderCircle size={14} className="spin" aria-hidden="true" /> : <Square size={11} fill="currentColor" strokeWidth={0} aria-hidden="true" />}</button> : null}
        {/* #335: shown for as long as Desktop holds the chat, so that typing never moves the bar. */}
        {snapshot.canSendToDesktop && <button type="button" className="btn btn--ghost btn--sm" data-send-to-desktop disabled={!canSendToDesktop}
          title={t.nativeChat.runningHere.sendToDesktopTitle} onClick={() => void sendToDesktop()}><AppWindow size={13} aria-hidden="true" />{t.nativeChat.runningHere.sendToDesktop}</button>}
        <span className="nchat-primary">
          <span className="nchat-primary__hint" role="tooltip">{action==='stop'?'Enter or Esc to stop':'Enter to '+actionLabel.toLowerCase()+' · ⌘ / Ctrl + Enter to queue'}</span>
          <button type="submit" className={`composer__send nchat-primary__button${action==='stop'?' is-stop':''}`}
            disabled={action==='stop'?stopping||!snapshot.canStop:!canSend&&!canQueue} aria-label={ownAnswer?c.answer:actionLabel} aria-busy={sending||stopping||undefined} data-primary-action={action}>
            {sending||stopping?<LoaderCircle size={15} className="spin" aria-hidden="true" />:action==='stop'?<Square size={11} fill="currentColor" strokeWidth={0} aria-hidden="true" />:action==='queue'?<ListPlus size={15} aria-hidden="true" />:<ArrowUp size={15} aria-hidden="true" />}
            <span>{ownAnswer?c.answer:actionLabel}</span>
          </button>
        </span></>}
      </div>}
      {send.phase === 'refused' && (
        <div className="send-status send-status--warn nchat-inline-error" role="alert">
          <TriangleAlert size={14} aria-hidden="true" /><span>{c.refused} {chatReason(send.failure.code, t) ?? failureText(send.failure, t)}</span>
          {draft.trim() ? <button type="button" className="btn btn--secondary btn--sm" data-composer-retry onClick={() => void submit()}><RotateCcw size={13} aria-hidden="true" />{c.retry}</button> : null}
          {/* Your text stays in the draft; who holds the conversation is read again only when you ask. */}
          <RecheckButton session={session} entry={entry} />
          <button type="button" className="btn btn--ghost btn--sm" onClick={() => nativeChatStore.dismissSend(session.id)}>{c.dismiss}</button>
        </div>
      )}
      {lost && (
        <p className="send-status send-status--warn" role="alert">
          <TriangleAlert size={14} aria-hidden="true" />
          <span>{lost.restored ? c.restored : c.lost} {lost.failure ? failureText(lost.failure, t) : ''}</span>
        </p>
      )}
      {/* Said only when it is true: without storage, a reload would lose this send's identity. */}
      {(send.phase === 'sending' || send.phase === 'lost') && !send.persisted && <p className="send-status" role="note">{c.notStored}</p>}
      <AttemptLine attempt={entry.stop} lost={c.stopLost} refused={c.stopRefused}
        onRetry={() => { if (turn) void nativeChatStore.stop(session.id, turn.id); }} onDismiss={() => nativeChatStore.clearStop(session.id)} />
    </form>
  );
}

/* ───────────── Prompts ───────────── */

/** The provider's requests, oldest first. Their text is the provider's, shown as text, never as markup. The keys answer the oldest. */
function Prompts({ session, snapshot, entry }: { session: AgentSession; snapshot: NativeSessionIntegration; entry: Entry }) {
  const prompts = useMemo(() => snapshot.prompts.filter(prompt=>prompt.kind!=='approval').sort((a, b) => a.createdAt.localeCompare(b.createdAt)), [snapshot.prompts]);
  return (
    <div className="nchat-prompts">
      {prompts.map((prompt, index) => <PromptCard key={prompt.id} session={session} prompt={prompt} attempt={entry.answers[prompt.id]} keys={index === 0} />)}
    </div>
  );
}

const PROMPT_ICON = { approval: ShieldQuestion, question: CircleHelp, form: FileJson, url: ExternalLink };

/**
 * A number key answers: Nth option, or Nth decision. From anywhere but a field you are writing in. The chat's own box
 * counts as free while it is empty, because that is where the focus stays during a reply.
 */
function useNumberKeys(active: boolean, choose: ((index: number) => boolean) | null) {
  const latest = useRef(choose);
  useLayoutEffect(() => { latest.current = choose; });
  useEffect(() => {
    if (!active) return;
    function onKey(event: globalThis.KeyboardEvent) {
      if (event.metaKey || event.ctrlKey || event.altKey || event.isComposing || event.defaultPrevented || !latest.current) return;
      if (!/^[1-9]$/.test(event.key)) return;
      const target = event.target;
      const freeBox = target instanceof HTMLTextAreaElement && target.value === '' && target.closest('.nchat-composer');
      if (isTypingTarget(target) && !freeBox) return;
      if (latest.current(Number(event.key) - 1)) event.preventDefault();
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [active]);
}

function PromptCard({ session, prompt, attempt, keys }: { session: AgentSession; prompt: NativeChatPrompt; attempt: AnswerAttempt | undefined; keys: boolean }) {
  const { t } = useI18n();
  const p = t.nativeChat.prompt;
  const Icon = PROMPT_ICON[prompt.kind];
  const busy = attempt?.phase === 'sending' || attempt?.phase === 'lost';
  const answer = (choice: Pick<AnswerAttempt['input'], 'decision' | 'answers' | 'content' | 'scope'>) => {
    if (busy) return;
    void nativeChatStore.answer(session.id, { turnId: prompt.turnId, promptId: prompt.id, ...choice });
  };
  const titleId = useId();
  return (
    <section className={`nchat-prompt nchat-prompt--${prompt.kind}`} data-prompt={prompt.id} aria-labelledby={titleId} aria-busy={attempt?.phase === 'sending' || undefined}>
      {/* A question's own words are enough: the name of the tool that asks and its generic title say nothing more. */}
      {prompt.kind === 'question'
        ? <p id={titleId} className="sr-only">{prompt.title}</p>
        : <>
          <header className="nchat-prompt__head">
            <Icon size={15} aria-hidden="true" />
            <span className="nchat-prompt__kind">{p[prompt.kind]}</span>
            {prompt.toolName && <span className="nchat-prompt__tool"><span className="sr-only">{p.tool}: </span><span aria-hidden="true">· </span>{toolWords(prompt.toolName)}</span>}
          </header>
          <p id={titleId} className="nchat-prompt__title">{prompt.title}</p>
        </>}
      {prompt.command?<>
        <div className="nchat-prompt__detail"><pre>{prompt.command}</pre></div>
        {prompt.detail&&<details className="nchat-approval-context"><summary><ChevronDown size={13} aria-hidden="true" />Permission details</summary><Detail text={prompt.detail} /></details>}
      </>:prompt.detail&&<Detail text={prompt.detail} />}
      {prompt.kind === 'approval' && <div className="nchat-prompt__actions">
        {prompt.decisions.includes('allow')&&<button type="button" className="btn btn--primary btn--sm" disabled={busy} onClick={()=>answer({decision:'allow'})}>Approve</button>}
        {prompt.decisions.includes('deny')&&<button type="button" className="btn btn--secondary btn--sm" disabled={busy} onClick={()=>answer({decision:'deny'})}>Decline</button>}
        <button type="button" className="btn btn--ghost btn--sm" disabled={busy||!prompt.allowForSession} title={prompt.allowForSession?'Allow this operation for this native session':'This native request supports approval for one operation only'} onClick={()=>answer({decision:'allow',scope:'session'})}>Always here</button>
      </div>}
      {prompt.kind === 'question' && <QuestionForm prompt={prompt} disabled={busy} keys={keys} onAnswer={answer} />}
      {prompt.kind === 'form' && <ContentForm prompt={prompt} disabled={busy} onAnswer={answer} />}
      {prompt.kind === 'url' && <UrlPrompt prompt={prompt} disabled={busy} onAnswer={answer} />}
      {attempt?.phase === 'sending' && <p className="nchat-wait" role="status"><LoaderCircle size={13} className="spin" aria-hidden="true" />{p.sending}</p>}
      <AttemptLine attempt={attempt} lost={p.lost} refused={p.refused}
        onRetry={() => void nativeChatStore.retryAnswer(session.id, prompt.id)} onDismiss={() => nativeChatStore.clearAnswer(session.id, prompt.id)} />
    </section>
  );
}

/** A native tool type in plain words: `commandExecution` is a protocol name, not something to show. */
const TOOL_WORDS: Record<string, string> = {
  commandExecution: 'Command', fileChange: 'File change', mcpToolCall: 'MCP tool', webSearch: 'Web search',
  imageView: 'Image', dynamicToolCall: 'Tool', collabAgentToolCall: 'Agent',
};
const toolWords = (name: string) => TOOL_WORDS[name] ?? name.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, first => first.toUpperCase());

const LONG_DETAIL = 600;

/** The provider's detail, as plain text: long ones open on demand. */
function Detail({ text }: { text: string }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const long = text.length > LONG_DETAIL || text.split('\n').length > 12;
  return (
    <div className="nchat-prompt__detail">
      <pre className={long && !open ? 'is-clamped' : undefined}>{text}</pre>
      {long && <button type="button" className="btn btn--ghost btn--sm" aria-expanded={open} onClick={() => setOpen(value => !value)}>{open ? t.nativeChat.prompt.showLess : t.nativeChat.prompt.showMore}</button>}
    </div>
  );
}

const DECISIONS = ['allow', 'deny', 'cancel'] as const;

/**
 * Only the decisions the provider offers, in a fixed order. "Allow" is always once: nothing lasting is granted here.
 * `keys`: each carries its number, and that number answers (an approval only: a question's numbers are its options).
 */
function Decisions({ prompt, disabled, onDecide, primary, keys = false }: { prompt: NativeChatPrompt; disabled: boolean; onDecide: (decision: 'allow' | 'deny' | 'cancel') => void; primary?: ReactNode; keys?: boolean }) {
  const { t } = useI18n();
  const p = t.nativeChat.prompt;
  const offered = DECISIONS.filter(decision => prompt.decisions.includes(decision));
  const numbered = keys && prompt.kind === 'approval';
  useNumberKeys(numbered, disabled ? null : index => { const decision = offered[index]; if (decision) onDecide(decision); return Boolean(decision); });
  const hint = (decision: typeof DECISIONS[number]) => (numbered ? <kbd className="kbd nchat-key" aria-hidden="true">{offered.indexOf(decision) + 1}</kbd> : null);
  return (
    <div className="nchat-prompt__actions">
      {primary ?? (offered.includes('allow') && <button type="button" className="btn btn--primary btn--sm" title={p.allowTitle} disabled={disabled} onClick={() => onDecide('allow')}>{p.allow}{hint('allow')}</button>)}
      {offered.includes('deny') && <button type="button" className="btn btn--secondary btn--sm" title={p.denyTitle} disabled={disabled} onClick={() => onDecide('deny')}>{p.deny}{hint('deny')}</button>}
      {offered.includes('cancel') && <button type="button" className="btn btn--ghost btn--sm" title={p.cancelTitle} disabled={disabled} onClick={() => onDecide('cancel')}>{p.cancel}{hint('cancel')}</button>}
    </div>
  );
}

type Answer = (choice: Pick<AnswerAttempt['input'], 'decision' | 'answers' | 'content'>) => void;

/**
 * The provider's questions: its options as given, any number when it allows several, and your own words when none fits.
 * One question with one answer takes one click, or its number. Anything else is sent with the button.
 */
function QuestionForm({ prompt, disabled, keys, onAnswer }: { prompt: NativeChatPrompt; disabled: boolean; keys: boolean; onAnswer: Answer }) {
  const { t } = useI18n();
  const p = t.nativeChat.prompt;
  const formId = useId();
  const [picked, setPicked] = useState<Record<string, string[]>>({});
  const [other, setOther] = useState<Record<string, string>>({});
  const answers = Object.fromEntries(prompt.questions.map(question => {
    const own = other[question.id]?.trim();
    return [question.id, [...(picked[question.id] ?? []), ...(own ? [own] : [])]];
  }));
  // #491: a paste over the limit is never cut: the box says so and Send waits.
  const tooLong = prompt.questions.some(question => charsOver(other[question.id]?.trim(), ANSWER_LIMITS.chat) > 0);
  const complete = prompt.questions.length > 0 && prompt.questions.every(question => answers[question.id].length > 0) && !tooLong;
  const one = prompt.questions.length === 1;
  const single = one && !prompt.questions[0].multiSelect;
  const toggle = (id: string, label: string, multi: boolean) => {
    if (single && !multi) {
      if (disabled) return;
      setPicked({ [id]: [label] });
      onAnswer({ answers: { [id]: [label] } });
      return;
    }
    setPicked(previous => {
      const current = previous[id] ?? [];
      if (!multi) return { ...previous, [id]: [label] };
      return { ...previous, [id]: current.includes(label) ? current.filter(value => value !== label) : [...current, label] };
    });
  };
  // The numbers belong to the first question still without an answer.
  const open = prompt.questions.find(question => !(picked[question.id]?.length)) ?? prompt.questions[0];
  useNumberKeys(keys, disabled || !open ? null : index => {
    const option = open.options[index];
    if (option) toggle(open.id, option.label, open.multiSelect);
    return Boolean(option);
  });
  return (
    <form className="nchat-question" onSubmit={event => { event.preventDefault(); if (complete && !disabled) onAnswer({ answers }); }}>
      {prompt.questions.map((question, index) => {
        const name = `${formId}-${index}`;
        return (
          <fieldset key={question.id} className="nchat-question__item" disabled={disabled}>
            <legend>
              {question.header && <span className="nchat-question__header">{question.header}</span>}
              <span className="nchat-question__text">{question.question}</span>
              {question.multiSelect && <span className="nchat-question__multi">{p.multi}</span>}
            </legend>
            <div className="nchat-question__options">
              {question.options.map((option, optionIndex) => (
                <label key={option.label} className="nchat-option">
                  <input type={question.multiSelect ? 'checkbox' : 'radio'} name={name} checked={(picked[question.id] ?? []).includes(option.label)}
                    onChange={() => toggle(question.id, option.label, question.multiSelect)} />
                  <span className="nchat-option__text">
                    <span className="nchat-option__label">{option.label}</span>
                    {option.description && <span className="nchat-option__description">{option.description}</span>}
                  </span>
                  {keys && question === open && optionIndex < 9 && <kbd className="kbd nchat-key" aria-hidden="true">{optionIndex + 1}</kbd>}
                </label>
              ))}
              {/* One question: your own words go in the box below. Several: each needs its own place. */}
              {!one && <><label className="nchat-option nchat-option--other">
                <span className="sr-only">{p.other}</span>
                <input type="text" className="input" placeholder={p.otherPlaceholder} value={other[question.id] ?? ''}
                  onChange={event => {
                    const value = event.target.value;
                    setOther(previous => ({ ...previous, [question.id]: value }));
                    // A single-choice question takes one answer: your own words replace a picked option.
                    if (!question.multiSelect && value.trim()) setPicked(previous => ({ ...previous, [question.id]: [] }));
                  }} />
              </label><OverLimit text={other[question.id]?.trim()} max={ANSWER_LIMITS.chat} /></>}
            </div>
          </fieldset>
        );
      })}
      <Decisions prompt={{ ...prompt, decisions: prompt.decisions.filter(decision => decision !== 'allow') }} disabled={disabled} onDecide={decision => onAnswer({ decision })}
        primary={!single ? <button type="submit" className="btn btn--primary btn--sm" disabled={disabled || !complete} title={complete ? undefined : p.pick}>{p.submit}</button> : null} />
    </form>
  );
}

type Field = { key: string; type: 'string' | 'number' | 'integer' | 'boolean'; title: string; description: string; options: string[] | null; required: boolean };

/** A schema simple enough for plain fields; anything else is edited as JSON, so nothing is guessed. */
function fieldsOf(schema: Record<string, unknown> | null): Field[] | null {
  const properties = schema?.properties;
  if (!properties || typeof properties !== 'object' || Array.isArray(properties)) return null;
  const required = Array.isArray(schema?.required) ? (schema.required as unknown[]).filter((value): value is string => typeof value === 'string') : [];
  const fields: Field[] = [];
  for (const [key, raw] of Object.entries(properties as Record<string, unknown>)) {
    if (!raw || typeof raw !== 'object') return null;
    const property = raw as Record<string, unknown>;
    const type = property.type;
    if (type !== 'string' && type !== 'number' && type !== 'integer' && type !== 'boolean') return null;
    const options = Array.isArray(property.enum) && property.enum.every(value => typeof value === 'string') ? property.enum as string[] : null;
    fields.push({
      key, type, options, required: required.includes(key),
      title: typeof property.title === 'string' ? property.title : key,
      description: typeof property.description === 'string' ? property.description : '',
    });
  }
  return fields;
}

function ContentForm({ prompt, disabled, onAnswer }: { prompt: NativeChatPrompt; disabled: boolean; onAnswer: Answer }) {
  const { t } = useI18n();
  const p = t.nativeChat.prompt;
  const fields = useMemo(() => fieldsOf(prompt.schema), [prompt.schema]);
  const [values, setValues] = useState<Record<string, string | boolean>>({});
  const [json, setJson] = useState('{\n  \n}');
  const jsonId = useId();
  const accept = prompt.decisions.includes('allow') ? { decision: 'allow' as const } : {};

  let content: Record<string, unknown> | null = null;
  if (fields) {
    const built: Record<string, unknown> = {};
    let ok = true;
    for (const field of fields) {
      const value = values[field.key];
      if (field.type === 'boolean') { built[field.key] = value === true; continue; }
      const text = typeof value === 'string' ? value.trim() : '';
      if (!text) { if (field.required) ok = false; continue; }
      if (field.type === 'string') built[field.key] = text;
      else {
        const number = Number(text);
        if (!Number.isFinite(number) || (field.type === 'integer' && !Number.isInteger(number))) ok = false;
        else built[field.key] = number;
      }
    }
    content = ok ? built : null;
  } else {
    try {
      const parsed: unknown = JSON.parse(json);
      content = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null;
    } catch { content = null; }
  }

  return (
    <form className="nchat-form" onSubmit={event => { event.preventDefault(); if (content && !disabled) onAnswer({ ...accept, content }); }}>
      {fields ? fields.map(field => (
        <label key={field.key} className="nchat-form__field">
          <span className="nchat-form__label">{field.title}{field.required && <span className="muted"> · {p.required}</span>}</span>
          {field.description && <span className="nchat-form__hint">{field.description}</span>}
          {field.type === 'boolean'
            ? <input type="checkbox" disabled={disabled} checked={values[field.key] === true} onChange={event => setValues(previous => ({ ...previous, [field.key]: event.target.checked }))} />
            : field.options
              ? (
                <Select className="select" disabled={disabled} value={typeof values[field.key] === 'string' ? values[field.key] as string : ''} onChange={event => setValues(previous => ({ ...previous, [field.key]: event.target.value }))}>
                  <option value="" />
                  {field.options.map(option => <option key={option} value={option}>{option}</option>)}
                </Select>
              )
              : <input className="input" type={field.type === 'string' ? 'text' : 'number'} disabled={disabled} required={field.required}
                value={typeof values[field.key] === 'string' ? values[field.key] as string : ''} onChange={event => setValues(previous => ({ ...previous, [field.key]: event.target.value }))} />}
        </label>
      )) : (
        <div className="nchat-form__field">
          <label htmlFor={jsonId} className="nchat-form__label">{p.jsonLabel}</label>
          <span className="nchat-form__hint">{p.jsonHint}</span>
          <textarea id={jsonId} className="textarea mono nchat-form__json" rows={6} spellCheck={false} disabled={disabled} value={json} onChange={event => setJson(event.target.value)}
            aria-invalid={content === null || undefined} />
          {content === null && <span className="nchat-form__error">{p.jsonInvalid}</span>}
        </div>
      )}
      <Decisions prompt={{ ...prompt, decisions: prompt.decisions.filter(decision => decision !== 'allow') }} disabled={disabled} onDecide={decision => onAnswer({ decision })}
        primary={<button type="submit" className="btn btn--primary btn--sm" disabled={disabled || content === null}>{p.submit}</button>} />
    </form>
  );
}

/** A link is opened only by you, then confirmed by you: never followed for you, never anything but a web address. */
function UrlPrompt({ prompt, disabled, onAnswer }: { prompt: NativeChatPrompt; disabled: boolean; onAnswer: Answer }) {
  const { t } = useI18n();
  const p = t.nativeChat.prompt;
  const [opened, setOpened] = useState(false);
  const url = safeUrl(prompt.url);
  return (
    <div className="nchat-url">
      {prompt.url && <p className="nchat-url__address mono">{prompt.url}</p>}
      {!url && <p className="nchat-form__error">{p.notLink}</p>}
      {opened && <p className="nchat-form__hint">{p.linkOpened}</p>}
      <Decisions prompt={{ ...prompt, decisions: prompt.decisions.filter(decision => decision !== 'allow') }} disabled={disabled} onDecide={decision => onAnswer({ decision })}
        primary={url ? (opened
          ? <button type="button" className="btn btn--primary btn--sm" disabled={disabled} onClick={() => onAnswer({ decision: 'allow' })}>{p.confirm}</button>
          : <a className="btn btn--primary btn--sm" href={url} target="_blank" rel="noopener noreferrer" onClick={() => setOpened(true)}><ExternalLink size={13} aria-hidden="true" />{p.openLink}</a>) : null} />
    </div>
  );
}
