import { agentLabel } from '../../shared/work-areas';
import { Select } from '../components/Select';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ChartColumn, CircleAlert, Link2, LoaderCircle, NotebookPen, Plus, Search, Send, Sparkle, Waypoints } from 'lucide-react';
import type { ThreadEvent, WorkThread } from '../../shared/contracts';
import { api, toFailure } from '../api';
import { Link, paths } from '../router';
import { useWorkspace } from '../state/workspace';
import { useUi } from '../state/ui';
import { failureText, useI18n, type Localized } from '../i18n';
import { useNow, useResource } from '../lib/hooks';
import { matches } from '../lib/text';
import { providerName } from '../lib/sessions';
import { agentName } from '../lib/agents';
import { flowKey } from '../lib/flows';
import { listScope, usePublishPage } from '../lib/pageContext';
import { ProviderGlyph, StateDot } from '../components/Glyphs';
import { SessionLine, TicketLine } from '../components/Items';
import { Markdown } from '../components/Markdown';
import { SessionComposer } from '../components/Composer';
import { ColumnLayout } from '../components/ColumnLayout';
import { privateTitle } from '../lib/privateName';
import { PrivateGuard } from '../lib/privacy';

export function ThreadsView({ selectedId }: { selectedId: string | null }) {
  return (
    <ColumnLayout column="threads" className={`view split split--threads${selectedId ? ' has-selection' : ''}`} side={<ThreadList selectedId={selectedId} />}>
      <div className="split__detail">
        {selectedId ? <ThreadDetailPane key={selectedId} id={selectedId} /> : <ThreadsIntro />}
      </div>
    </ColumnLayout>
  );
}

function ThreadList({ selectedId }: { selectedId: string | null }) {
  const { snapshot } = useWorkspace();
  const { openDialog } = useUi();
  const { t } = useI18n();
  const now = useNow();
  const [query, setQuery] = useState('');
  const threads = snapshot?.threads ?? [];
  // #425: a private title is masked like every name on the Board; the search reads the shown title only.
  const visible = threads.filter(thread => matches(query, privateTitle(thread.title)));
  // For the assistant's page line: the threads listed, in order, and the search as typed in this list.
  usePublishPage({ kind: 'threads', threadId: selectedId, list: listScope(visible.map(thread => thread.id), visible.length, { search: query.trim() }) },
    t.companion.page.shown(visible.length));
  return (
    <section className="split__list" aria-label={t.threads.listLabel}>
      <header className="pane-head">
        <div className="pane-head__row">
          <h1 className="view__title">{t.threads.title}</h1>
          <span className="pane-head__count">{threads.length}</span>
          <span className="toolbar__spacer" />
          <button type="button" className="btn btn--secondary btn--sm" onClick={() => openDialog({ kind: 'thread' })}>
            <Plus size={14} aria-hidden="true" />{t.threads.new}
          </button>
        </div>
        {threads.length > 0 && (
          <label className="search search--block">
            <Search size={14} aria-hidden="true" />
            <span className="sr-only">{t.threads.filterLabel}</span>
            <input type="search" data-view-search value={query} onChange={event => setQuery(event.target.value)} placeholder={t.threads.filterPlaceholder} />
          </label>
        )}
      </header>
      <div className="pane-scroll">
        {threads.length === 0 ? (
          <div className="empty empty--pane">
            <p className="empty__title">{t.threads.noneYet}</p>
            <p className="empty__text">{t.threads.noneYetText}</p>
            <button type="button" className="btn btn--secondary btn--sm" onClick={() => openDialog({ kind: 'thread' })}><Waypoints size={14} aria-hidden="true" />{t.threads.newThread}</button>
          </div>
        ) : visible.length === 0 ? (
          <p className="empty__text empty--inline">{t.threads.noMatch}</p>
        ) : (
          <ul className="rows">
            {visible.map(thread => <ThreadRow key={thread.id} thread={thread} current={thread.id === selectedId} now={now} />)}
          </ul>
        )}
      </div>
    </section>
  );
}

function ThreadRow({ thread, current, now }: { thread: WorkThread; current: boolean; now: number }) {
  const { index } = useWorkspace();
  const { t, f } = useI18n();
  const sessions = thread.sessionIds.flatMap(id => index.sessions.get(id) ?? []);
  return (
    <li>
      <Link to={paths.threads(thread.id)} className={`row row--thread${current ? ' is-current' : ''}`} aria-current={current ? 'page' : undefined}>
        <span className="thread-row__title">{privateTitle(thread.title)}</span>
        <span className="thread-row__meta">
          {sessions.slice(0, 4).map(session => <StateDot key={session.id} session={session} />)}
          <span>{t.common.tickets(thread.ticketIds.length)} · {t.common.sessions(thread.sessionIds.length)}</span>
          <span className="line__time">{f.shortTime(thread.updatedAt, now)}</span>
        </span>
      </Link>
    </li>
  );
}

function ThreadsIntro() {
  const { t } = useI18n();
  return (
    <div className="intro">
      <p className="intro__title">{t.threads.introTitle}</p>
      <p className="intro__text">{t.threads.introText}</p>
      <p className="intro__text intro__uses">{t.threads.uses}</p>
    </div>
  );
}

function ThreadDetailPane({ id }: { id: string }) {
  const { snapshot, index } = useWorkspace();
  const { openDialog } = useUi();
  const { t, f } = useI18n();
  const now = useNow();
  const detail = useResource(`thread:${id}`, (_key, signal) => api.thread(id, signal));
  const thread = index.threads.get(id) ?? detail.data?.thread ?? null;
  const journalEnd = useRef<HTMLDivElement>(null);
  const revision = thread ? `${thread.updatedAt}|${thread.sessionIds.length}|${thread.ticketIds.length}` : '';
  const seenRevision = useRef(revision);
  const reloadDetail = detail.reload;

  useEffect(() => {
    if (revision && revision !== seenRevision.current) {
      seenRevision.current = revision;
      reloadDetail();
    }
  }, [revision, reloadDetail]);

  const eventCount = detail.data?.events.length ?? 0;
  useEffect(() => { journalEnd.current?.scrollIntoView({ block: 'nearest' }); }, [eventCount]);

  if (!thread) {
    if (detail.loading) return <div className="intro" aria-busy="true"><LoaderCircle size={18} className="spin" aria-label={t.common.loading} /></div>;
    return (
      <div className="intro">
        <p className="intro__title">{t.threads.missing}</p>
        <p className="intro__text">{detail.error ? failureText(detail.error, t) : t.threads.missingText}</p>
        <Link to={paths.threads()} className="btn btn--secondary">{t.threads.backToThreads}</Link>
      </div>
    );
  }

  const order = snapshot?.statuses ?? [];
  const sessions = thread.sessionIds.map(sessionId => ({ id: sessionId, session: index.sessions.get(sessionId) ?? null }));
  const sendable = sessions.flatMap(entry => (entry.session && entry.session.capabilities.send && !snapshot?.demo ? [entry.session] : []));

  return (
    <article className="hub" aria-labelledby="thread-title">
      <div className="hub__scroll">
        <header className="hub__head">
          <Link to={paths.threads()} className="icon-btn convo__back" aria-label={t.threads.backToList}><ArrowLeft size={16} /></Link>
          <p className="eyebrow">{t.threads.eyebrow}</p>
          <h2 id="thread-title" className="hub__title">{privateTitle(thread.title)}</h2>
          <p className="muted">
            {t.threads.created(f.relativeTime(thread.createdAt, now))} · {t.threads.updated} <span title={f.fullDateTime(thread.updatedAt)}>{f.relativeTime(thread.updatedAt, now)}</span>
            {' · '}<Link to={paths.usage(flowKey('thread', thread.id))} className="subtle-link inline-icon"><ChartColumn size={12} aria-hidden="true" />{t.threads.usageTrends}</Link>
          </p>
        </header>

        <div className="hub__context">
          <section className="hub__panel" aria-labelledby="hub-tickets">
            <h3 id="hub-tickets" className="block__title">{t.threads.tickets} <span className="block__count">{thread.ticketIds.length}</span></h3>
            {thread.ticketIds.length === 0 ? <p className="muted">{t.threads.noTicket}</p> : (
              <ul className="rows rows--compact">
                {thread.ticketIds.map(ticketId => {
                  const ticket = index.tickets.get(ticketId);
                  return (
                    <li key={ticketId}>
                      {ticket
                        ? <Link to={paths.tickets(ticketId)} className="row"><TicketLine ticket={ticket} order={order} trailing={<span className="line__meta">{ticket.status}</span>} /></Link>
                        : <span className="row muted">{t.threads.ticketOutside} <span className="mono">{ticketId}</span></span>}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
          <section className="hub__panel" aria-labelledby="hub-sessions">
            <div className="block__head">
              <h3 id="hub-sessions" className="block__title">{t.threads.sessions} <span className="block__count">{thread.sessionIds.length}</span></h3>
              <button type="button" className="btn btn--ghost btn--sm block__more" onClick={() => openDialog({ kind: 'thread-add-session', threadId: thread.id })}>
                <Link2 size={13} aria-hidden="true" />{t.threads.linkSession}
              </button>
            </div>
            {sessions.length === 0 ? <p className="muted">{t.threads.noSession}</p> : (
              <ul className="rows rows--compact">
                {sessions.map(({ id: sessionId, session }) => (
                  <li key={sessionId}>
                    {session
                      ? <Link to={paths.sessions(sessionId)} className="row"><SessionLine session={session} now={now} /></Link>
                      : <span className="row muted" title={sessionId}>{t.threads.sessionOutside} {agentLabel(null, sessionId.startsWith('codex:') ? 'codex' : sessionId.startsWith('claude:') ? 'claude' : 'other')}</span>}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>

        <section className="journal" aria-labelledby="hub-journal">
          <h3 id="hub-journal" className="block__title">{t.threads.journal}</h3>
          {detail.loading && !detail.data ? <p className="muted"><LoaderCircle size={13} className="spin" aria-hidden="true" /> {t.threads.loadingJournal}</p>
            : detail.error && !detail.data ? (
              <p className="form-error" role="alert">{failureText(detail.error, t)} <button type="button" className="btn btn--ghost btn--sm" onClick={detail.reload}>{t.common.retry}</button></p>
            ) : (
              <ol className="timeline">
                {(detail.data?.events ?? []).map(event => <JournalEntry key={event.id} event={event} now={now} />)}
              </ol>
            )}
          <div ref={journalEnd} />
        </section>
      </div>

      <footer className="hub__foot">
        <ThreadComposer threadId={thread.id} sendableIds={sendable.map(session => session.id)} hasSessions={sessions.length > 0} onChange={detail.reload} />
      </footer>
    </article>
  );
}

function JournalEntry({ event, now }: { event: ThreadEvent; now: number }) {
  const { index } = useWorkspace();
  const { t, f } = useI18n();
  const session = event.sessionId ? index.sessions.get(event.sessionId) ?? null : null;
  const sessionLabel = session
    ? <Link to={paths.sessions(session.id)} className="inline-icon timeline__session"><ProviderGlyph provider={session.provider} size={12} />{agentName(session)}</Link>
    : event.sessionId ? <span title={event.sessionId}>{agentLabel(null, event.sessionId.startsWith('codex:') ? 'codex' : event.sessionId.startsWith('claude:') ? 'claude' : 'other')}</span> : null;
  const time = <time className="timeline__time" dateTime={event.createdAt} title={f.fullDateTime(event.createdAt)}>{f.relativeTime(event.createdAt, now)}</time>;

  switch (event.type) {
    case 'created':
      return <li className="timeline__item timeline__item--quiet"><Sparkle size={13} className="timeline__icon" aria-hidden="true" /><span>{t.threads.eventCreated}</span>{time}</li>;
    case 'session-linked':
      return <li className="timeline__item timeline__item--quiet"><Link2 size={13} className="timeline__icon" aria-hidden="true" /><span>{t.threads.eventLinked} {sessionLabel}</span>{time}</li>;
    case 'note':
      return (
        <li className="timeline__item timeline__item--note">
          <NotebookPen size={13} className="timeline__icon" aria-hidden="true" />
          <div className="timeline__content"><p className="timeline__label">{t.threads.note} {time}</p><PrivateGuard fields={[event.text]}><Markdown text={event.text} /></PrivateGuard></div>
        </li>
      );
    case 'message-sent':
    case 'message-failed': {
      const failed = event.type === 'message-failed';
      return (
        <li className={`timeline__item timeline__item--message${failed ? ' is-failed' : ''}`}>
          {failed ? <CircleAlert size={13} className="timeline__icon" aria-hidden="true" /> : <Send size={13} className="timeline__icon" aria-hidden="true" />}
          <div className="timeline__content">
            <p className="timeline__label">{failed ? t.threads.notConfirmedTo : t.threads.acceptedFor} {sessionLabel} {time}</p>
            <PrivateGuard fields={[event.text]}><Markdown text={event.text} /></PrivateGuard>
          </div>
        </li>
      );
    }
    default:
      return <li className="timeline__item"><PrivateGuard fields={[event.text]}>{event.text}</PrivateGuard>{time}</li>;
  }
}

function ThreadComposer({ threadId, sendableIds, hasSessions, onChange }: { threadId: string; sendableIds: string[]; hasSessions: boolean; onChange: () => void }) {
  const { index, afterMutation } = useWorkspace();
  const { notify } = useUi();
  const { t } = useI18n();
  const [mode, setMode] = useState<'note' | 'message'>('note');
  const [target, setTarget] = useState<string>(sendableIds[0] ?? '');
  const [text, setText] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<Localized | null>(null);
  const inputId = useId();
  const selectId = useId();
  const targets = useMemo(() => sendableIds.flatMap(sessionId => index.sessions.get(sessionId) ?? []), [sendableIds, index]);
  const targetSession = targets.find(session => session.id === target) ?? targets[0] ?? null;
  const messaging = mode === 'message' && targetSession !== null;

  async function addNote() {
    if (!text.trim() || pending) return;
    setPending(true);
    setError(null);
    try {
      await api.addNote(threadId, text.trim());
      setText('');
      onChange();
      void afterMutation();
    } catch (failure) {
      const known = toFailure(failure);
      const explain: Localized = m => failureText(known, m);
      setError(() => explain);
      notify({ tone: 'danger', title: m => m.threads.noteFailed, detail: explain });
    } finally {
      setPending(false);
    }
  }

  const modeSwitch = targets.length > 0 && (
    <div className="composer__modes">
      <div className="segmented" role="radiogroup" aria-label={t.threads.entryType}>
        <button type="button" role="radio" aria-checked={mode === 'note'} className="segmented__item" onClick={() => setMode('note')}>
          <NotebookPen size={13} aria-hidden="true" />{t.threads.note}
        </button>
        <button type="button" role="radio" aria-checked={mode === 'message'} className="segmented__item" onClick={() => setMode('message')}>
          <Send size={13} aria-hidden="true" />{t.threads.message}
        </button>
      </div>
      {mode === 'message' && targets.length > 1 && (
        <>
          <label htmlFor={selectId} className="sr-only">{t.threads.recipient}</label>
          <Select id={selectId} className="select" value={targetSession?.id ?? ''} onChange={event => setTarget(event.target.value)}>
            {targets.map(session => <option key={session.id} value={session.id}>{providerName(session.provider, t)} · {agentName(session)}</option>)}
          </Select>
        </>
      )}
    </div>
  );

  if (messaging && targetSession) {
    return <SessionComposer key={targetSession.id} session={targetSession} threadId={threadId} onSent={() => { onChange(); void afterMutation(); }} header={modeSwitch} />;
  }

  return (
    <form className="composer" onSubmit={event => { event.preventDefault(); void addNote(); }}>
      {modeSwitch}
      <label htmlFor={inputId} className="sr-only">{t.threads.noteLabel}</label>
      <textarea
        id={inputId}
        className="composer__input"
        rows={3}
        maxLength={10_000}
        value={text}
        disabled={pending}
        placeholder={t.threads.notePlaceholder}
        onChange={event => setText(event.target.value)}
        onKeyDown={event => {
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); void addNote(); }
        }}
      />
      <div className="composer__bar">
        <span className="composer__hint">
          {hasSessions && targets.length === 0 ? t.threads.noteNoTarget : t.threads.notePrivate}
        </span>
        <kbd className="kbd">⌘</kbd><kbd className="kbd">↵</kbd>
        <button type="submit" className="btn btn--primary btn--sm" disabled={pending || !text.trim()}>
          {pending ? <LoaderCircle size={14} className="spin" aria-hidden="true" /> : <NotebookPen size={14} aria-hidden="true" />}
          {t.threads.addNote}
        </button>
      </div>
      {error && <p className="form-error" role="alert">{error(t)}</p>}
    </form>
  );
}
