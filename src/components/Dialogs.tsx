import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type FormEvent, type ReactNode } from 'react';
import { privateName, privateTitle } from '../lib/privateName';
import { LoaderCircle, Plus, Search } from 'lucide-react';
import type { AgentSession, Ticket, WorkThread } from '../../shared/contracts';
import { specTemplate } from '../../shared/ticket-runs';
import { api, toFailure } from '../api';
import { navigate, paths } from '../router';
import { useUi, type DialogRequest } from '../state/ui';
import { useWorkspace } from '../state/workspace';
import { failureText, useI18n, type Localized } from '../i18n';
import { useNow } from '../lib/hooks';
import { byActivity, isWaiting, isWorking } from '../lib/sessions';
import { agentName, nativeAgentName } from '../lib/agents';
import { matches } from '../lib/text';
import { requestId } from '../lib/uuid';
import { Dialog } from './Dialog';
import { SessionLine, TicketLine } from './Items';
import { RunTicketSheet, type RunTicketDraft } from './RunTicketSheet';
import { SourceCaptureDialog } from './SourceCapture';

const MAX_LINKS = 30;

export function Dialogs() {
  const { dialog, closeDialog } = useUi();
  return (
    <>
      <TaskDialog open={dialog?.kind === 'task'} onClose={closeDialog} />
      <ThreadDialog request={dialog?.kind === 'thread' ? dialog : null} onClose={closeDialog} />
      <SessionToThreadDialog sessionId={dialog?.kind === 'session-to-thread' ? dialog.sessionId : null} onClose={closeDialog} />
      <ThreadAddSessionDialog threadId={dialog?.kind === 'thread-add-session' ? dialog.threadId : null} onClose={closeDialog} />
      <SourceCaptureDialog request={dialog?.kind === 'source' ? dialog : null} onClose={closeDialog} />
    </>
  );
}

function SubmitButton({ form, pending, children, disabled }: { form: string; pending: boolean; children: ReactNode; disabled?: boolean }) {
  return (
    <button type="submit" form={form} className="btn btn--primary" disabled={pending || disabled}>
      {pending && <LoaderCircle size={14} className="spin" aria-hidden="true" />}
      {children}
    </button>
  );
}

/** Errors are kept as wording functions, so a language switch rewords them in place. */
function FormError({ message }: { message: Localized | null }) {
  const { t } = useI18n();
  return message ? <p className="form-error" role="alert">{message(t)}</p> : null;
}

const fromFailure = (failure: unknown): Localized => {
  const known = toFailure(failure);
  return t => failureText(known, t);
};

function TaskDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useI18n();
  const [draft, setDraft] = useState<RunTicketDraft | null>(null);
  return <>
    <Dialog open={open} onClose={onClose} title={t.dialogs.taskTitle} description={t.dialogs.taskDescription}>
      {open && <TaskForm onClose={onClose} onRun={setDraft} />}
    </Dialog>
    <RunTicketSheet draft={draft} onClose={() => setDraft(null)} />
  </>;
}

function TaskForm({ onClose, onRun }: { onClose: () => void; onRun: (draft: RunTicketDraft) => void }) {
  const { mergeTicket } = useWorkspace();
  const { notify } = useUi();
  const { t, locale } = useI18n();
  const fr = locale === 'fr';
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [runAfterCreate, setRunAfterCreate] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<Localized | null>(null);
  const formId = useId();
  const titleId = useId();
  const bodyId = useId();

  async function submit(event?: FormEvent) {
    event?.preventDefault();
    if (pending) return;
    if (!title.trim()) { setError(() => (m: typeof t) => m.dialogs.taskTitleRequired); return; }
    setPending(true);
    setError(null);
    try {
      const ticket = await api.createTask(title.trim(), body);
      mergeTicket(ticket);
      if (runAfterCreate) onRun({ ticketId: ticket.id, title: ticket.title, body: ticket.body });
      else notify({ tone: 'success', title: m => m.dialogs.taskCreated, detail: ticket.title });
      onClose();
      navigate(paths.tickets(ticket.id));
    } catch (failure) {
      setError(() => fromFailure(failure));
    } finally {
      setPending(false);
    }
  }

  return (
    <>
    <form id={formId} className="form dialog__body" onSubmit={submit} onKeyDown={event => {
      if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); void submit(); }
    }}>
      <div className="field">
        <label htmlFor={titleId} className="field__label">{t.dialogs.title}</label>
        <input id={titleId} className="input input--lg" data-autofocus value={title} maxLength={180} required
          placeholder={t.dialogs.titlePlaceholder} onChange={event => { setTitle(event.target.value); }} disabled={pending} />
      </div>
      <div className="field">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
          <label htmlFor={bodyId} className="field__label">{t.dialogs.description} <span className="field__optional">{t.dialogs.optional}</span></label>
          {!body.includes('## ') && (
            <button type="button" className="trun-link-btn" onClick={() => setBody(cur => cur.trim() ? `${cur.trim()}\n\n${specTemplate(fr ? 'fr' : 'en')}` : specTemplate(fr ? 'fr' : 'en'))}>
              {fr ? '+ Modèle spec' : '+ Spec template'}
            </button>
          )}
        </div>
        <textarea id={bodyId} className="textarea" rows={5} value={body} maxLength={20_000}
          placeholder={t.dialogs.descriptionPlaceholder} onChange={event => { setBody(event.target.value); }} disabled={pending} />
      </div>
      <label className="field__label"><input type="checkbox" checked={runAfterCreate} onChange={event => setRunAfterCreate(event.target.checked)} /> {fr ? 'Envoyer à un agent' : 'Send to an agent'}</label>
      <FormError message={error} />
    </form>
    <footer className="dialog__foot">
      <span className="dialog__hint"><kbd className="kbd">⌘</kbd><kbd className="kbd">↵</kbd> {t.dialogs.toCreate}</span>
      <button type="button" className="btn btn--ghost" onClick={onClose}>{t.common.cancel}</button>
      <SubmitButton form={formId} pending={pending}>
        {pending
          ? t.dialogs.creating
          : runAfterCreate ? (fr ? 'Créer et envoyer…' : 'Create and send…') : t.dialogs.createTask}
      </SubmitButton>
    </footer>
    </>
  );
}

type ThreadRequest = Extract<DialogRequest, { kind: 'thread' }>;

/*
 * #425: one thread creation at a time, across close and reopen. Escape can close the form while it sends; a reopened
 * form shows that send still running and cannot start a second one. Each send carries a `requestId`; a failed send keeps
 * it for the same content, so a retry after a lost response returns the thread the server already made (server/store.ts).
 */
let creatingThread = false;
const creatingListeners = new Set<() => void>();
const retryIds = new Map<string, string>();
const setCreatingThread = (value: boolean) => { creatingThread = value; creatingListeners.forEach(listener => listener()); };
const subscribeCreating = (listener: () => void) => { creatingListeners.add(listener); return () => { creatingListeners.delete(listener); }; };

function ThreadDialog({ request, onClose }: { request: ThreadRequest | null; onClose: () => void }) {
  const { t } = useI18n();
  return (
    <Dialog open={request !== null} onClose={onClose} size="lg" title={t.dialogs.threadTitle} description={t.dialogs.threadDescription}>
      {request && <ThreadForm request={request} onClose={onClose} />}
    </Dialog>
  );
}

function ThreadForm({ request, onClose }: { request: ThreadRequest; onClose: () => void }) {
  const { snapshot, afterMutation } = useWorkspace();
  const { notify } = useUi();
  const { t } = useI18n();
  const now = useNow();
  const [title, setTitle] = useState(request.title ?? '');
  const [ticketIds, setTicketIds] = useState<string[]>(request.ticketIds ?? []);
  const [sessionIds, setSessionIds] = useState<string[]>(request.sessionIds ?? []);
  const [sending, setSending] = useState(false);
  const inFlight = useSyncExternalStore(subscribeCreating, () => creatingThread);
  const pending = sending || inFlight;
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const [error, setError] = useState<Localized | null>(null);
  const formId = useId();
  const titleId = useId();
  const order = snapshot?.statuses ?? [];

  const suggested = useMemo(() => new Set(request.suggestedSessionIds ?? []), [request.suggestedSessionIds]);
  const sessions = useMemo(() => [...(snapshot?.sessions ?? [])].sort((a, b) =>
    Number(suggested.has(b.id)) - Number(suggested.has(a.id))
    || Number(isWaiting(b) || isWorking(b)) - Number(isWaiting(a) || isWorking(a))
    || byActivity(a, b)), [snapshot, suggested]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (pending || creatingThread) return;
    if (!title.trim()) { setError(() => (m: typeof t) => m.dialogs.threadTitleRequired); return; }
    const fingerprint = JSON.stringify([title.trim(), [...new Set(ticketIds)].sort(), [...new Set(sessionIds)].sort()]);
    const id = retryIds.get(fingerprint) ?? requestId();
    retryIds.set(fingerprint, id);
    setSending(true);
    setCreatingThread(true);
    setError(null);
    try {
      const detail = await api.createThread(title.trim(), ticketIds, sessionIds, id);
      retryIds.delete(fingerprint);
      notify({ tone: 'success', title: m => m.dialogs.threadCreated, detail: privateTitle(detail.thread.title) });
      onClose();
      navigate(paths.threads(detail.thread.id));
      void afterMutation();
    } catch (failure) {
      // A form closed during the send still reports its failure.
      if (mounted.current) setError(() => fromFailure(failure));
      else notify({ tone: 'danger', title: fromFailure(failure) });
    } finally {
      setCreatingThread(false);
      if (mounted.current) setSending(false);
    }
  }

  return (
    <>
      <form id={formId} className="form dialog__body" onSubmit={submit}>
        <div className="field">
          <label htmlFor={titleId} className="field__label">{t.dialogs.threadTitleLabel}</label>
          <input id={titleId} className="input input--lg" data-autofocus value={title} maxLength={180}
            placeholder={t.dialogs.threadTitlePlaceholder} onChange={event => setTitle(event.target.value)} disabled={pending} />
        </div>
        <div className="pick-grid">
          <Picker<Ticket>
            label={t.dialogs.tickets}
            items={snapshot?.tickets ?? []}
            selected={ticketIds}
            onChange={setTicketIds}
            multiple
            filter={(ticket, query) => matches(query, ticket.title, ticket.number, ticket.status, ticket.labels.join(' '))}
            render={ticket => <TicketLine ticket={ticket} order={order} />}
            empty={t.dialogs.noTickets}
          />
          <Picker<AgentSession>
            label={t.dialogs.sessions}
            items={sessions}
            selected={sessionIds}
            onChange={setSessionIds}
            multiple
            filter={(session, query) => matches(query, agentName(session), nativeAgentName(session), session.branch, session.directory, session.provider)}
            render={session => (
              <SessionLine session={session} now={now} trailing={suggested.has(session.id) ? <span className="tag tag--hint">{t.dialogs.suggested}</span> : undefined} />
            )}
            empty={t.dialogs.noSessions}
          />
        </div>
        <FormError message={error} />
      </form>
      <footer className="dialog__foot">
        <span className="dialog__hint">
          {t.common.tickets(ticketIds.length)} · {t.common.sessions(sessionIds.length)}
        </span>
        <button type="button" className="btn btn--ghost" onClick={onClose}>{t.common.cancel}</button>
        <SubmitButton form={formId} pending={pending}>{t.dialogs.createThread}</SubmitButton>
      </footer>
    </>
  );
}

interface PickerProps<T extends { id: string }> {
  label: string;
  items: T[];
  selected: string[];
  onChange: (ids: string[]) => void;
  multiple: boolean;
  filter: (item: T, query: string) => boolean;
  render: (item: T) => ReactNode;
  empty: string;
  disabledIds?: Set<string>;
  disabledNote?: string;
}

function Picker<T extends { id: string }>({ label, items, selected, onChange, multiple, filter, render, empty, disabledIds, disabledNote }: PickerProps<T>) {
  const { t } = useI18n();
  const [query, setQuery] = useState('');
  const name = useId();
  const visible = useMemo(() => items.filter(item => filter(item, query)).slice(0, 120), [items, filter, query]);
  const selectedSet = new Set(selected);
  const full = multiple && selected.length >= MAX_LINKS;

  function toggle(id: string, checked: boolean) {
    if (!multiple) { onChange(checked ? [id] : []); return; }
    onChange(checked ? [...selected, id] : selected.filter(value => value !== id));
  }

  return (
    <fieldset className="picker">
      <legend className="picker__legend">
        {label}
        {multiple && selected.length > 0 && <span className="picker__count">{selected.length}</span>}
      </legend>
      <label className="picker__search">
        <Search size={14} aria-hidden="true" />
        <span className="sr-only">{t.dialogs.filterLabel(label)}</span>
        <input type="search" value={query} placeholder={t.common.filter} onChange={event => setQuery(event.target.value)} />
      </label>
      <div className="picker__list">
        {visible.length === 0 && <p className="picker__empty">{items.length ? t.common.noResult : empty}</p>}
        {visible.map(item => {
          const disabled = disabledIds?.has(item.id) ?? false;
          const checked = selectedSet.has(item.id);
          return (
            <label key={item.id} className={`pick${checked ? ' is-checked' : ''}${disabled ? ' is-disabled' : ''}`}>
              <input
                type={multiple ? 'checkbox' : 'radio'}
                name={name}
                checked={checked}
                disabled={disabled || (full && !checked)}
                onChange={event => toggle(item.id, event.target.checked)}
              />
              {render(item)}
              {disabled && disabledNote && <span className="tag">{disabledNote}</span>}
            </label>
          );
        })}
      </div>
      {full && <p className="picker__note">{t.dialogs.limitReached(MAX_LINKS)}</p>}
    </fieldset>
  );
}

function SessionToThreadDialog({ sessionId, onClose }: { sessionId: string | null; onClose: () => void }) {
  const { index } = useWorkspace();
  const { t } = useI18n();
  const session = sessionId ? index.sessions.get(sessionId) ?? null : null;
  return (
    <Dialog
      open={sessionId !== null}
      onClose={onClose}
      title={t.dialogs.linkTitle}
      description={session ? <>{t.dialogs.linkDescriptionStart}{agentName(session)}{t.dialogs.linkDescriptionEnd}</> : undefined}
    >
      {sessionId && <SessionToThreadForm sessionId={sessionId} session={session} onClose={onClose} />}
    </Dialog>
  );
}

function SessionToThreadForm({ sessionId, session, onClose }: { sessionId: string; session: AgentSession | null; onClose: () => void }) {
  const { snapshot, afterMutation } = useWorkspace();
  const { notify, openDialog } = useUi();
  const { t, f } = useI18n();
  const now = useNow();
  const [selected, setSelected] = useState<string[]>([]);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<Localized | null>(null);
  const formId = useId();
  const threads = snapshot?.threads ?? [];
  const linked = useMemo(() => new Set(threads.filter(thread => thread.sessionIds.includes(sessionId)).map(thread => thread.id)), [threads, sessionId]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const threadId = selected[0];
    if (!threadId || pending) return;
    setPending(true);
    setError(null);
    try {
      const detail = await api.linkSession(threadId, sessionId);
      notify({ tone: 'success', title: m => m.dialogs.sessionLinked, detail: m => m.dialogs.sessionLinkedTo(privateTitle(detail.thread.title)) });
      onClose();
      void afterMutation();
    } catch (failure) {
      setError(() => fromFailure(failure));
    } finally {
      setPending(false);
    }
  }

  return (
    <>
      <form id={formId} className="form dialog__body" onSubmit={submit}>
        {threads.length > 0 ? (
          <Picker<WorkThread>
            label={t.dialogs.existingThreads}
            items={threads}
            selected={selected}
            onChange={setSelected}
            multiple={false}
            disabledIds={linked}
            disabledNote={t.dialogs.alreadyLinked}
            // #425: a private title is masked like every name on the Board, and the filter reads the shown title only.
            filter={(thread, query) => matches(query, privateTitle(thread.title))}
            render={thread => (
              <span className="line">
                <span className="line__title">{privateTitle(thread.title)}</span>
                <span className="line__meta">{t.common.tickets(thread.ticketIds.length)} · {t.common.sessions(thread.sessionIds.length)}</span>
                <span className="line__time">{f.shortTime(thread.updatedAt, now)}</span>
              </span>
            )}
            empty={t.dialogs.noThread}
          />
        ) : (
          <p className="muted">{t.dialogs.noThreadYet}</p>
        )}
        <FormError message={error} />
      </form>
      <footer className="dialog__foot">
        <button type="button" className="btn btn--ghost dialog__foot-start" onClick={() => openDialog({
          // A private native title is not put in the new thread's name field while private text is hidden (lib/privateName).
          kind: 'thread', title: session && privateName(session.title) === session.title ? session.title.slice(0, 180) : '', sessionIds: [sessionId],
        })}>
          <Plus size={14} aria-hidden="true" />{t.dialogs.newThreadWith}
        </button>
        <button type="button" className="btn btn--ghost" onClick={onClose}>{t.common.cancel}</button>
        <SubmitButton form={formId} pending={pending} disabled={!selected.length}>{t.dialogs.link}</SubmitButton>
      </footer>
    </>
  );
}

function ThreadAddSessionDialog({ threadId, onClose }: { threadId: string | null; onClose: () => void }) {
  const { index } = useWorkspace();
  const { t } = useI18n();
  const thread = threadId ? index.threads.get(threadId) ?? null : null;
  return (
    <Dialog
      open={threadId !== null}
      onClose={onClose}
      title={t.dialogs.addTitle}
      description={thread ? <>{t.dialogs.addDescriptionStart}{privateTitle(thread.title)}{t.dialogs.addDescriptionEnd}</> : undefined}
    >
      {threadId && <ThreadAddSessionForm threadId={threadId} thread={thread} onClose={onClose} />}
    </Dialog>
  );
}

function ThreadAddSessionForm({ threadId, thread, onClose }: { threadId: string; thread: WorkThread | null; onClose: () => void }) {
  const { snapshot, afterMutation } = useWorkspace();
  const { notify } = useUi();
  const { t } = useI18n();
  const now = useNow();
  const [selected, setSelected] = useState<string[]>([]);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<Localized | null>(null);
  const formId = useId();
  const linked = useMemo(() => new Set(thread?.sessionIds ?? []), [thread]);
  const sessions = useMemo(() => [...(snapshot?.sessions ?? [])].sort(byActivity), [snapshot]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const sessionId = selected[0];
    if (!sessionId || pending) return;
    setPending(true);
    setError(null);
    try {
      await api.linkSession(threadId, sessionId);
      notify({ tone: 'success', title: m => m.dialogs.addedToThread });
      onClose();
      void afterMutation();
    } catch (failure) {
      setError(() => fromFailure(failure));
    } finally {
      setPending(false);
    }
  }

  return (
    <>
      <form id={formId} className="form dialog__body" onSubmit={submit}>
        <Picker<AgentSession>
          label={t.dialogs.sessions}
          items={sessions}
          selected={selected}
          onChange={setSelected}
          multiple={false}
          disabledIds={linked}
          disabledNote={t.dialogs.alreadyLinked}
          filter={(session, query) => matches(query, agentName(session), nativeAgentName(session), session.branch, session.directory, session.provider)}
          render={session => <SessionLine session={session} now={now} />}
          empty={t.dialogs.noSessions}
        />
        <FormError message={error} />
      </form>
      <footer className="dialog__foot">
        <button type="button" className="btn btn--ghost" onClick={onClose}>{t.common.cancel}</button>
        <SubmitButton form={formId} pending={pending} disabled={!selected.length}>{t.dialogs.linkSession}</SubmitButton>
      </footer>
    </>
  );
}
