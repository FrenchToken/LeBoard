import { systemText } from '../i18n/system';
import { useReveal, usePrivacyRevision } from '../lib/privacy';
import { privateName, privateTitle } from '../lib/privateName';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ArrowLeft, ChevronDown, Folder, GitBranch, Link2, LoaderCircle, Lock, RefreshCw, Search, SquareTerminal, Waypoints, Play,
} from 'lucide-react';
import type { AgentSession, Provider } from '../../shared/contracts';
import { api, toFailure } from '../api';
import { Link, paths } from '../router';
import { useWorkspace } from '../state/workspace';
import { useUi } from '../state/ui';
import { failureText, serverSentence, useI18n } from '../i18n';
import { useNow, useVisibleInterval } from '../lib/hooks';
import { isStaleHistory, useSessionHistory, type SessionHistory } from '../lib/history';
import {
  byActivity, isWaiting, isWorking, nativeResumeCommand, observationHint, observationLabel, providerName, sourceLabel,
} from '../lib/sessions';
import { matches } from '../lib/text';
import { agentName, nativeAgentName } from '../lib/agents';
import { basename, dayBucket, type DayBucket } from '../lib/format';
import { ticketsForSession } from '../lib/links';
import { ProviderGlyph, StateDot } from '../components/Glyphs';
import { SessionLine } from '../components/Items';
import { ticketLabel } from '../../shared/ticket-repositories';
import { CopyButton } from '../components/Copy';
import { SessionComposer } from '../components/Composer';
import { ConversationReader, FullHistory, type SegmentBoundary } from '../components/ConversationReader';
import { OpenFileContext } from '../components/Markdown';
import { NativeChatFoot, NativeChatLive, useLiveTurns, type Holds } from '../components/NativeChat';
import { canIntegrate, chatReason, isTurnActive, useNativeChat } from '../lib/nativeChat';
import { ColumnLayout } from '../components/ColumnLayout';

type ProviderFilter = 'all' | Provider;
const HISTORY_POLL_MS = 30_000;

export function SessionsView({ selectedId }: { selectedId: string | null }) {
  return (
    <ColumnLayout column="sessions" className={`view split${selectedId ? ' has-selection' : ''}`} side={<SessionList selectedId={selectedId} />}>
      <div className="split__detail">
        {selectedId ? <SessionDetailPane key={selectedId} id={selectedId} /> : <SessionsIntro />}
      </div>
    </ColumnLayout>
  );
}

function SessionList({ selectedId }: { selectedId: string | null }) {
  const reveal = useReveal(), privacyRevision = usePrivacyRevision();
  const { snapshot } = useWorkspace();
  const { t } = useI18n();
  const now = useNow();
  const [query, setQuery] = useState('');
  const [provider, setProvider] = useState<ProviderFilter>('all');
  const sessions = snapshot?.sessions ?? [];
  const providers = useMemo(() => [...new Set(sessions.map(session => session.provider))], [sessions]);

  const groups = useMemo(() => {
    const visible = sessions
      .filter(session => provider === 'all' || session.provider === provider)
      .filter(session => matches(query, agentName(session), nativeAgentName(session), session.branch, session.directory, session.nativeId, session.bridgeId, providerName(session.provider, t)))
      .sort(byActivity);
    const result: { key: string; label: string; items: AgentSession[]; tone?: 'signal' }[] = [];
    const waiting = visible.filter(isWaiting);
    const working = visible.filter(isWorking);
    if (waiting.length) result.push({ key: 'waiting', label: t.sessions.waiting, items: waiting, tone: 'signal' });
    if (working.length) result.push({ key: 'working', label: t.sessions.working, items: working });
    const rest = visible.filter(session => !isWaiting(session) && !isWorking(session));
    const order: DayBucket[] = ['today', 'yesterday', 'week', 'older', 'unknown'];
    for (const bucket of order) {
      const items = rest.filter(session => dayBucket(session.lastActivityAt, now) === bucket);
      if (items.length) result.push({ key: bucket, label: t.sessions.bucket[bucket], items });
    }
    return { result, count: visible.length };
  }, [sessions, provider, query, now, t, reveal, privacyRevision]);

  return (
    <section className="split__list" aria-label={t.sessions.listLabel}>
      <header className="pane-head">
        <div className="pane-head__row">
          <h1 className="view__title">{t.sessions.title}</h1>
          <span className="pane-head__count">{sessions.length}</span>
        </div>
        <label className="search search--block">
          <Search size={14} aria-hidden="true" />
          <span className="sr-only">{t.sessions.filterLabel}</span>
          <input type="search" data-view-search value={query} onChange={event => setQuery(event.target.value)} placeholder={t.sessions.filterPlaceholder} />
        </label>
        {providers.length > 1 && (
          <div className="segmented segmented--block" role="radiogroup" aria-label={t.sessions.agent}>
            {(['all', ...providers] as ProviderFilter[]).map(value => (
              <button key={value} type="button" role="radio" aria-checked={provider === value} className="segmented__item" onClick={() => setProvider(value)}>
                {value === 'all' ? t.sessions.all : providerName(value, t)}
              </button>
            ))}
          </div>
        )}
      </header>
      <div className="pane-scroll">
        {sessions.length === 0 ? (
          <div className="empty empty--pane">
            <p className="empty__title">{t.sessions.noneVisible}</p>
            <p className="empty__text">{t.sessions.noneVisibleStart} <code className="md-code">sessionRoots</code>{t.sessions.noneVisibleEnd}</p>
          </div>
        ) : groups.count === 0 ? (
          <p className="empty__text empty--inline">{t.sessions.noMatch}</p>
        ) : groups.result.map(group => (
          <section key={group.key} className="list-group" aria-label={group.label}>
            <h2 className={`list-group__head${group.tone ? ` list-group__head--${group.tone}` : ''}`}>
              {group.label}<span className="list-group__count">{group.items.length}</span>
            </h2>
            <ul className="rows">
              {group.items.map(session => (
                <li key={session.id}>
                  <Link to={paths.sessions(session.id)} className={`row row--session${session.id === selectedId ? ' is-current' : ''}`}
                    aria-current={session.id === selectedId ? 'page' : undefined}>
                    <SessionLine session={session} now={now}
                      trailing={session.threadIds.length > 0 ? <span className="line__badge" title={t.sessions.linkedThreads(session.threadIds.length)}><Waypoints size={11} aria-hidden="true" />{session.threadIds.length}</span> : undefined} />
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </section>
  );
}

function SessionsIntro() {
  const { snapshot } = useWorkspace();
  const { t, f } = useI18n();
  const now = useNow();
  const connectors = (snapshot?.connectors ?? []).filter(connector => connector.id !== 'github');
  return (
    <div className="intro">
      <p className="intro__title">{t.sessions.introTitle}</p>
      <p className="intro__text">{t.sessions.introText}</p>
      <ul className="intro__sources">
        {connectors.map(connector => (
          <li key={connector.id}>
            <span className={`source__dot source__dot--${connector.state}`} aria-hidden="true" />
            <span><strong>{systemText(connector.name, t.locale)}</strong> — {systemText(connector.detail, t.locale)} <span className="muted">{t.sessions.checkedDot(f.relativeTime(connector.checkedAt, now))}</span></span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * `legacyActions`: the bridge's attach/resume buttons, for hosts that do not show the native action row.
 * `header`: false when the host already shows who this is (the agent page); the conversation then
 * starts right under the host's header, and its facts move to the host's details.
 */
/**
 * `nativeChat`: this conversation may be continued here as a native chat (the agent page);
 * its holds keep that off while something else writes to it. Absent: the reader alone.
 */
interface PaneOptions { id: string; showLinkAction?: boolean; legacyActions?: boolean; header?: boolean; nativeChat?: Holds | null; readOnly?: boolean }

export function SessionDetailPane(props: PaneOptions) {
  const detail = useSessionHistory(props.id);
  return <SessionConversation {...props} detail={detail} />;
}

/**
 * One conversation, from a history its host reads (the agent page reads it once
 * for its header and this pane). It starts reading as soon as it is opened,
 * whether or not the board's workspace has arrived; the workspace only adds to
 * what is shown, and its arrival never remounts or re-reads the conversation.
 */
/**
 * `foot`: the host's own way to write (a main role writes through its queue, never here as a second writer);
 * replaces every built-in composer. `after`: shown after the last message, inside the reader (a role's seen marker).
 * `segmentBoundary`: where each native conversation begins, in a history read across several (a main role's).
 * `readerKey`: keys the reader when it outlives `id` (a role's history, kept across its native conversations); `id` otherwise.
 */
export function SessionConversation({ id, detail, showLinkAction = true, legacyActions = true, header = true, nativeChat = null, foot, footNote, after, segmentBoundary, readerKey, showNativeLive = false, readOnly = false }: PaneOptions & {
  /** `footNote`: a line above the built-in composer (the agent page's "You stepped in"). With `readOnly`, `foot` replaces the plain "Read only". */
  detail: SessionHistory; foot?: ReactNode; footNote?: ReactNode; after?: ReactNode; segmentBoundary?: SegmentBoundary; readerKey?: string; showNativeLive?: boolean;
}) {
  const { snapshot, index } = useWorkspace();
  const { openDialog, notify } = useUi();
  const { t, f } = useI18n();
  const now = useNow();
  const indexed = index.sessions.get(id);
  const session = indexed ?? detail.session ?? null;
  const [action, setAction] = useState<'attach' | 'resume' | null>(null);
  const [sent, setSent] = useState(0);
  const reloadTimers = useRef<number[]>([]);

  // A bridge composer, where one exists, stays the way to write; otherwise the native chat, when this page offers it.
  const nativeOn = (foot === undefined || showNativeLive) && nativeChat !== null && session !== null && canIntegrate(session) && !session.capabilities.send && !snapshot?.demo;
  const native = useNativeChat(nativeOn && session ? session.id : null);
  // While a turn runs here, its own view shows it; the history is read again once, when it ends.
  const nativeActive = nativeOn && (isTurnActive(native.snapshot?.turn) || native.send.phase === 'sending');
  const { hideFrom, hideTo } = useLiveTurns(nativeOn && session ? session.id : null, detail);

  // A path in this chat opens the file, when the chat has a folder on this machine.
  const fileChat = !readOnly && session && canIntegrate(session) && !snapshot?.demo ? session.id : null;
  const openFile = useCallback((path: string) => {
    if (!fileChat) return;
    api.nativeChatOpenFile(fileChat, path).catch(error => {
      const known = toFailure(error);
      notify({ tone: 'danger', title: m => m.nativeChat.fileNotOpened(path), detail: m => chatReason(known.code, m) ?? failureText(known, m) });
    });
  }, [fileChat, notify]);

  // Follow the source: reread the latest page when the workspace reports newer activity
  // for this session, and fall back to a bounded poll while the pane is visible.
  // Older pages already loaded are kept by the merge. The workspace's first view of
  // this chat is a baseline, not news: the history was already read on its own.
  const activity = indexed ? `${indexed.lastActivityAt ?? ''}|${indexed.state}|${indexed.observation}` : '';
  const seenActivity = useRef<string | null>(null);
  const refreshHistory = detail.refresh;
  useEffect(() => {
    if (!activity) return;
    if (seenActivity.current === null || nativeActive) { seenActivity.current = activity; return; }
    if (activity === seenActivity.current) return;
    seenActivity.current = activity;
    refreshHistory();
  }, [activity, refreshHistory, nativeActive]);
  useVisibleInterval(refreshHistory, HISTORY_POLL_MS, !nativeActive);

  useEffect(() => () => reloadTimers.current.forEach(timer => window.clearTimeout(timer)), []);

  if (!session) {
    if (detail.loading) return <><TranscriptSkeleton />{detail.slow && <SlowHistory detail={detail} />}</>;
    return (
      <div className="intro" role={detail.error ? 'alert' : undefined}>
        {/* A failed read is said as one, never as a chat that does not exist. */}
        <p className="intro__title">{detail.error ? t.sessions.unreadable : t.sessions.missing}</p>
        <p className="intro__text">{detail.error ? failureText(detail.error, t) : t.sessions.missingText}</p>
        {detail.error && <button type="button" className="btn btn--secondary btn--sm" onClick={detail.reload}>{t.common.retry}</button>}
        <Link to={paths.sessions()} className="btn btn--secondary">{t.sessions.backToSessions}</Link>
      </div>
    );
  }

  // A task-only subagent has no conversation of its own: nothing typed here could reach it, and its parent never stands in for it.
  const taskOnly = session.spawnedBy?.address === 'task-only';
  const canSend = !readOnly && session.capabilities.send && !snapshot?.demo && !taskOnly;
  const provider = providerName(session.provider, t);

  function afterSend() {
    setSent(value => value + 1);
    reloadTimers.current.forEach(timer => window.clearTimeout(timer));
    reloadTimers.current = [window.setTimeout(detail.refresh, 1500), window.setTimeout(detail.refresh, 6000)];
  }

  async function runAction(kind: 'attach' | 'resume') {
    if (!session) return;
    setAction(kind);
    try {
      const result = kind === 'attach' ? await api.attach(session.id) : await api.resume(session.id);
      notify({
        tone: result.ok ? 'success' : 'danger',
        title: m => (result.ok ? m.sessions.actionAccepted : m.sessions.actionNotConfirmed),
        detail: m => serverSentence(result.message, result.ok ? m.sessions.actionAcceptedDetail : m.sessions.actionRefusedDetail, m),
      });
    } catch (failure) {
      const known = toFailure(failure);
      notify({ tone: 'danger', title: m => m.sessions.actionImpossible, detail: m => failureText(known, m) });
    } finally {
      setAction(null);
    }
  }

  return (
    <article className="convo" aria-labelledby={header ? 'session-title' : undefined} aria-label={header ? undefined : agentName(session)}>
      {header && <header className="convo__head">
        <Link to={paths.sessions()} className="icon-btn convo__back" aria-label={t.sessions.backToList}><ArrowLeft size={16} /></Link>
        <div className="convo__heading">
          <h2 id="session-title" className="convo__title" title={agentName(session)}>{agentName(session)}</h2>
          <p className="convo__meta">
            <span className="convo__provider">
              <ProviderGlyph provider={session.provider} />{provider}
              <span className="muted">· {sourceLabel(session, t)}</span>
            </span>
            <StateDot session={session} withLabel />
            <span className="muted" title={observationHint(session, t)}>{observationLabel(session, t)}</span>
            <span className="muted" title={f.fullDateTime(session.lastActivityAt)}>{t.sessions.lastActivity(f.relativeTime(session.lastActivityAt, now))}</span>
            <SessionWork session={session} />
          </p>
        </div>
        <div className="convo__actions">
          {showLinkAction && <button type="button" className="btn btn--secondary btn--sm" onClick={() => openDialog({ kind: 'session-to-thread', sessionId: session.id })}>
            <Link2 size={14} aria-hidden="true" />{t.sessions.linkThread}
          </button>}
          {legacyActions && session.capabilities.attach && (
            <button type="button" className="btn btn--secondary btn--sm" disabled={action !== null} onClick={() => void runAction('attach')}>
              {action === 'attach' ? <LoaderCircle size={14} className="spin" aria-hidden="true" /> : <SquareTerminal size={14} aria-hidden="true" />}{t.sessions.openTerminal}
            </button>
          )}
          {legacyActions && session.capabilities.resume && (
            <button type="button" className="btn btn--secondary btn--sm" disabled={action !== null} onClick={() => void runAction('resume')}>
              {action === 'resume' ? <LoaderCircle size={14} className="spin" aria-hidden="true" /> : <Play size={14} aria-hidden="true" />}{t.sessions.resume}
            </button>
          )}
          <button type="button" className="icon-btn" onClick={detail.reload} disabled={detail.reading} aria-label={t.sessions.refreshHistory} title={t.sessions.refreshHistory}>
            <RefreshCw size={15} className={detail.reading ? 'spin' : undefined} />
          </button>
        </div>
        <details className="ids">
          <summary><ChevronDown size={13} aria-hidden="true" />{t.sessions.identifiers}</summary>
          <div className="ids__panel"><SessionIdentifiers session={session} /></div>
        </details>
      </header>}

      {detail.loadedAt === null ? (
        <div className="convo__scroll">
          {detail.error ? (
            <div className="intro">
              <p className="intro__title">{t.sessions.unreadable}</p>
              <p className="intro__text">{failureText(detail.error, t)}</p>
              <button type="button" className="btn btn--secondary btn--sm" onClick={detail.reload}>{t.common.retry}</button>
            </div>
          ) : <><TranscriptSkeleton />{detail.slow && <SlowHistory detail={detail} />}</>}
        </div>
      ) : (
        <OpenFileContext.Provider value={fileChat ? openFile : null}>
        <ConversationReader key={readerKey ?? id} history={detail} provider={session.provider} follow={sent} segmentBoundary={segmentBoundary} hideFrom={nativeOn ? hideFrom : null} hideTo={nativeOn ? hideTo : null}>
          {detail.error && !isStaleHistory(detail.error) && <p className="send-status send-status--warn" role="alert">{t.sessions.refreshFailed(failureText(detail.error, t))}</p>}
          {nativeOn && <NativeChatLive session={session} history={detail} readOnly={readOnly} />}
          <p className="transcript__read">
            <span title={t.sessions.readTitle}>{t.sessions.readAt(f.clockTime(new Date(detail.loadedAt).toISOString()))}</span>
            <button type="button" className="btn btn--ghost btn--sm transcript__reread" title={t.sessions.refreshHistory}
              aria-busy={detail.reading || undefined} onClick={() => { if (!detail.reading) detail.reload(); }}>
              <RefreshCw size={12} className={detail.reading ? 'spin' : undefined} aria-hidden="true" />
              {detail.reading ? t.sessions.reading : t.reader.shell.reread}
            </button>
            <FullHistory history={detail} />
          </p>
          {after}
        </ConversationReader>
        </OpenFileContext.Provider>
      )}

      <footer className="convo__foot">
        {readOnly ? (foot !== undefined ? foot : <p className="readonly">{t.sessions.readOnly}</p>) : foot !== undefined ? foot : footNote}
        {readOnly || foot !== undefined ? null : canSend ? (
          <SessionComposer session={session} onSent={afterSend} />
        ) : nativeOn ? (
          <NativeChatFoot session={session} history={detail} hold={nativeChat?.hold} holdHere={nativeChat?.holdHere} onSent={() => setSent(value => value + 1)} />
        ) : (
          <p className="readonly"><Lock size={14} aria-hidden="true" /><span><strong>{t.sessions.readOnly}</strong> {taskOnly ? t.attention.roster.taskOnlyComposer : systemText(session.controlReason, t.locale) ?? t.sessions.readOnlyDefault}</span></p>
        )}
      </footer>
    </article>
  );
}

/** Branch, folder, linked threads and tickets, inline. Renders nothing when the session has none. */
export function SessionWork({ session }: { session: AgentSession }) {
  const { index, snapshot } = useWorkspace();
  const { t } = useI18n();
  const tickets = ticketsForSession(session, index);
  return <>
    {session.branch && <span className="inline-icon mono"><GitBranch size={12} aria-hidden="true" />{session.branch}</span>}
    {session.directory && <span className="inline-icon mono" title={privateName(session.directory)}><Folder size={12} aria-hidden="true" />{privateName(basename(session.directory) ?? "")}</span>}
    {session.threadIds.map(threadId => {
      const thread = index.threads.get(threadId);
      return thread ? <Link key={threadId} to={paths.threads(threadId)} className="pill"><Waypoints size={12} aria-hidden="true" />{privateTitle(thread.title)}</Link> : null;
    })}
    {tickets.map(ticket => (
      <Link key={ticket.id} to={paths.tickets(ticket.id)} className="pill pill--ticket">
        {ticket.source === 'local' ? t.common.local : ticket.number !== null ? ticketLabel(ticket, (snapshot?.repositories?.length ?? 0) > 1) : t.common.draft} {ticket.title}
      </Link>
    ))}
  </>;
}

/** Every identifier in full, each copyable, and the native resume command outside demo mode. */
export function SessionIdentifiers({ session }: { session: AgentSession }) {
  const { snapshot } = useWorkspace();
  const { t } = useI18n();
  const provider = providerName(session.provider, t);
  const command = snapshot?.demo ? null : nativeResumeCommand(session);
  return <>
    <dl className="ids__list">
      <IdRow label={t.sessions.native} hint={t.sessions.nativeHint(provider)} value={session.nativeId} />
      <IdRow label={t.sessions.bridge} hint={t.sessions.bridgeHint} value={session.bridgeId} />
      <IdRow label={t.sessions.board} hint={t.sessions.boardHint} value={session.id} />
    </dl>
    {command && (
      <div className="ids__command">
        <p className="muted">{t.sessions.resumeNote}</p>
        {/* A private folder is not shown in the command while private text is hidden; the copy keeps the real command. */}
        <div className="ids__code"><code className="mono">{session.directory && privateName(session.directory) !== session.directory
          ? nativeResumeCommand({ ...session, directory: privateName(session.directory) }) : command}</code><CopyButton value={command} label={t.sessions.copyCommand} /></div>
      </div>
    )}
  </>;
}

function IdRow({ label, hint, value }: { label: string; hint: string; value: string | null }) {
  const { t } = useI18n();
  return (
    <div className="ids__row">
      <dt title={hint}>{label}</dt>
      <dd>
        {value ? <><code className="mono" title={value}>{value}</code><CopyButton value={value} label={t.sessions.copyId(label)} /></> : <span className="muted">{t.sessions.notProvided}</span>}
      </dd>
    </div>
  );
}

/** A first read taking longer than usual: said, with a way to ask again now (it otherwise ends as a timeout). */
function SlowHistory({ detail }: { detail: SessionHistory }) {
  const { t } = useI18n();
  return (
    <p className="send-status history-slow" role="status">
      <LoaderCircle size={13} className="spin" aria-hidden="true" />
      <span>{t.sessions.slowHistory}</span>
      <button type="button" className="btn btn--ghost btn--sm" onClick={detail.reload}>{t.sessions.retryNow}</button>
    </p>
  );
}

function TranscriptSkeleton() {
  const { t } = useI18n();
  return (
    <div className="transcript" aria-busy="true" aria-label={t.sessions.loadingHistory}>
      {[0.9, 0.6, 0.8].map((width, i) => (
        <div key={i} className="msg">
          <span className="skeleton" style={{ width: 80, height: 10 }} />
          <span className="skeleton" style={{ width: `${width * 100}%`, height: 12, marginTop: 10 }} />
          <span className="skeleton" style={{ width: `${width * 70}%`, height: 12, marginTop: 8 }} />
        </div>
      ))}
    </div>
  );
}
