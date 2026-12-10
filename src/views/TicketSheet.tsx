import { agentLabel } from '../../shared/work-areas';
import { PrivateGuard } from '../lib/privacy';
import { TicketWorkSections } from '../components/WorkAgents';
import { normalTicketRef } from '../../shared/catalogue';
import { useWork, workTicket } from '../lib/work';
import { systemText } from '../i18n/system';
import { useEffect, useId, useRef, useState, type RefObject } from 'react';
import { ArrowUpRight, ChartColumn, LoaderCircle, Pencil, Plus, Send, Waypoints, X } from 'lucide-react';
import type { Ticket, TicketProject } from '../../shared/contracts';
import { api, toFailure } from '../api';
import { Link, navigate, paths } from '../router';
import { useWorkspace } from '../state/workspace';
import { useUi } from '../state/ui';
import { failureText, useI18n, type Localized } from '../i18n';
import { isTypingTarget, useNow } from '../lib/hooks';
import { relatedSessions } from '../lib/sessions';
import { sessionsForTicket, threadTitleFor } from '../lib/links';
import { flowKey } from '../lib/flows';
import { issueState } from '../lib/tickets';
import { Avatar, IssueGlyph, LabelChip } from '../components/Glyphs';
import { ProjectChips } from '../components/ProjectChips';
import { SessionLine, TicketRef } from '../components/Items';
import { Markdown } from '../components/Markdown';
import { CopyButton } from '../components/Copy';
import { MoveMenu, MoveNotice } from '../components/MoveMenu';
import { TicketQuestions } from '../components/TicketQuestions';
import { openTicketDispatchInChat } from '../lib/t3SideChannelActions';
import { isObserver } from '../lib/uiTelemetry';
import { privateTitle } from '../lib/privateName';

/** Closing keeps the scope: a sheet opened from a project returns to that project's board. */
function closeSheet(id: string, scopeParam: string | null) {
  navigate(paths.tickets(null, scopeParam));
  window.requestAnimationFrame(() => {
    document.querySelector<HTMLElement>(`[data-ticket="${CSS.escape(id)}"]`)?.focus();
  });
}

/**
 * `project` is set only when `ticket` is projected into it: status and moves are
 * that project's. Otherwise the canonical repository ticket is shown read-only,
 * with one line per project. `viewedProject` is the board the sheet was opened over.
 */
export function TicketSheet({ id, ticket, project, viewedProject, scopeParam, onClose }: {
  id: string;
  ticket: Ticket | null;
  project: TicketProject | null;
  viewedProject: TicketProject | null;
  scopeParam: string | null;
  onClose?: () => void;
}) {
  const { t } = useI18n();
  const headingRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => { headingRef.current?.focus(); }, []);
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.defaultPrevented || isTypingTarget(event.target)) return;
      if (document.querySelector('dialog[open]')) return;
      if (onClose) onClose(); else closeSheet(ticket?.id ?? id, scopeParam);
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [id, ticket?.id, scopeParam, onClose]);

  return (
    <aside className="sheet" aria-label={t.sheet.label}>
      {ticket ? <PrivateGuard fields={[ticket]}><SheetContent ticket={ticket} project={project} viewedProject={viewedProject} scopeParam={scopeParam} headingRef={headingRef} onClose={onClose} /></PrivateGuard> : (
        <div className="sheet__missing">
          <h2 ref={headingRef} tabIndex={-1} className="sheet__title">{t.sheet.missing}</h2>
          <p className="muted">{t.sheet.missingText}</p>
          <p className="mono muted">{id}</p>
          <button type="button" className="btn btn--secondary" onClick={() => onClose ? onClose() : closeSheet(id, scopeParam)}>{t.common.close}</button>
        </div>
      )}
    </aside>
  );
}

function SheetContent({ ticket, project, viewedProject, scopeParam, headingRef, onClose }: {
  ticket: Ticket;
  project: TicketProject | null;
  viewedProject: TicketProject | null;
  scopeParam: string | null;
  headingRef: RefObject<HTMLHeadingElement | null>;
  onClose?: () => void;
}) {
  const { snapshot, index } = useWorkspace();
  const { openDialog } = useUi();
  const { t, f, locale } = useI18n();
  const fr = locale === 'fr';
  const observer = isObserver();
  const now = useNow();
  const local = ticket.source === 'local';
  const order = project ? project.statuses : snapshot?.statuses ?? [];
  const state = issueState(ticket);
  const linkedSessions = sessionsForTicket(ticket, index);
  const suggestions = relatedSessions(ticket, snapshot?.sessions ?? [], new Set(linkedSessions.map(s => s.id)));
  const [editing, setEditing] = useState(false);
  const { snapshot: work, loading: workLoading } = useWork();
  const tw = workTicket(work, ticket.id);
  const s = t.sheet;

  const handleSendToAgent = () => {
    const selected = typeof window !== 'undefined' ? window.getSelection()?.toString().trim() ?? '' : '';
    openTicketDispatchInChat({
      ticketId: ticket.id,
      number: ticket.number ?? null,
      title: ticket.title,
      project: project?.title ?? viewedProject?.title ?? null,
      status: ticket.status ?? null,
      summary: ticket.body,
      body: ticket.body,
      url: ticket.url ?? null,
      path: paths.tickets(ticket.id, scopeParam),
      repository: ticket.repository ?? null,
      workTicket: tw,
      linkedSessions: linkedSessions.length > 0 ? linkedSessions : suggestions,
      quotedText: selected.length >= 2 ? selected : undefined,
    });
  };

  const openThread = () => openDialog({
    kind: 'thread',
    title: threadTitleFor(ticket, (snapshot?.repositories?.length ?? 0) > 1),
    ticketIds: [ticket.id],
    suggestedSessionIds: suggestions.map(session => session.id),
  });

  return (
    <>
      <header className="sheet__bar">
        <TicketRef ticket={ticket} />
        {ticket.repository && <span className="mono muted sheet__repo">{ticket.repository}</span>}
        <span className="toolbar__spacer" />
        {!observer && (
          <button
            type="button"
            className="btn btn--primary btn--sm"
            data-ticket-send-agent
            data-t3-talk-anywhere
            title={fr ? 'Ouvrir dans le chat agent avec le ticket cité' : 'Open in Agent Chat with this ticket quoted'}
            onClick={handleSendToAgent}
          >
            <Send size={13} aria-hidden="true" />
            <span>{fr ? 'Envoyer à l’agent' : 'Send to agent'}</span>
          </button>
        )}
        {ticket.url && (
          <a className="btn btn--ghost btn--sm" href={ticket.url} target="_blank" rel="noreferrer noopener">
            GitHub<ArrowUpRight size={13} aria-hidden="true" />
          </a>
        )}
        <button type="button" className="icon-btn" onClick={() => onClose ? onClose() : closeSheet(ticket.id, scopeParam)} aria-label={s.closeDetail}>
          <X size={16} />
        </button>
      </header>

      <div className="sheet__scroll">
        {editing ? (
          <TaskEditor ticket={ticket} onDone={() => setEditing(false)} />
        ) : (
          <>
            <h2 ref={headingRef} tabIndex={-1} className="sheet__title">{ticket.title}</h2>
            <TicketQuestions ticketId={ticket.id} />
            <dl className="facts">
              {(local || project) && (
                <div className="facts__row">
                  <dt>{project ? <>{s.status} <span className="facts__scope">{s.statusIn(project.title)}</span></> : s.status}</dt>
                  <dd className="status-cell">
                    <MoveMenu ticket={ticket} order={order} variant="field" />
                    <span className="muted status-cell__hint">
                      {ticket.movable === false
                        ? systemText(ticket.moveReason, t.locale) ?? s.moveUnavailable
                        : local ? s.localTask : s.projectWrite}
                    </span>
                    <MoveNotice ticket={ticket} />
                  </dd>
                </div>
              )}
              {state && (
                <div className="facts__row">
                  <dt>{s.githubState}</dt>
                  <dd className="inline-icon">
                    <IssueGlyph state={state} />{t.tickets.issueState[state]}
                    <span className="muted status-cell__hint">{s.githubStateHint}</span>
                  </dd>
                </div>
              )}
              {!local && (
                <div className="facts__row">
                  <dt>{project ? s.otherProjects : s.projects}</dt>
                  <dd className="chips">
                    <ProjectChips ticket={ticket} exclude={project?.id} />
                    {project && (ticket.projects?.length ?? 0) <= 1 && <span className="muted">{t.common.none}</span>}
                    {!project && viewedProject && <span className="muted status-cell__hint">{s.notInProject(viewedProject.title)}</span>}
                    {!project && !viewedProject && (ticket.projects?.length ?? 0) > 0 && <span className="muted status-cell__hint">{s.openProjectToMove}</span>}
                  </dd>
                </div>
              )}
              {ticket.labels.length > 0 && (
                <div className="facts__row"><dt>{s.labels}</dt><dd className="chips">{ticket.labels.map(label => <LabelChip key={label} label={label} />)}</dd></div>
              )}
              {ticket.assignees.length > 0 && (
                <div className="facts__row"><dt>{s.assignee}</dt><dd className="chips">{ticket.assignees.map(login => (
                  <span key={login} className="inline-icon"><Avatar login={login} />{login}</span>
                ))}</dd></div>
              )}
              <div className="facts__row">
                <dt>{s.updated}</dt>
                <dd title={f.fullDateTime(ticket.updatedAt)}>{f.relativeTime(ticket.updatedAt, now)}</dd>
              </div>
            </dl>
            <TicketWorkSections ticketId={ticket.id} ticketRef={ticket.repository && ticket.number !== null ? normalTicketRef(`${ticket.repository}#${ticket.number}`) : null} work={workTicket(work, ticket.id)} loading={workLoading && !work} />
          </>
        )}

        <section className="sheet__section" aria-labelledby="ticket-work">
          <div className="block__head">
            <h3 id="ticket-work" className="block__title">{s.linkedWork}</h3>
            {ticket.threadIds.length > 0 && (
              <>
                <Link to={paths.usage(flowKey('task', ticket.id))} className="btn btn--ghost btn--sm block__more">
                  <ChartColumn size={13} aria-hidden="true" />{s.usageTrends}
                </Link>
                <button type="button" className="btn btn--ghost btn--sm" onClick={openThread}>
                  <Plus size={13} aria-hidden="true" />{s.newThread}
                </button>
              </>
            )}
          </div>
          {ticket.threadIds.length === 0 ? (
            <div className="unstarted">
              <p className="unstarted__title">{s.noThread}</p>
              <p className="muted">{s.noThreadText}</p>
              <button type="button" className="btn btn--secondary btn--sm" onClick={openThread}>
                <Waypoints size={14} aria-hidden="true" />{s.openThread}
              </button>
            </div>
          ) : (
            <ul className="threads-linked">
              {ticket.threadIds.map(threadId => {
                const thread = index.threads.get(threadId);
                if (!thread) return <li key={threadId} className="muted">{s.threadUnavailable} <span className="mono">{threadId}</span></li>;
                return (
                  <li key={threadId} className="linked-thread">
                    <Link to={paths.threads(threadId)} className="linked-thread__title">
                      <Waypoints size={14} aria-hidden="true" />{privateTitle(thread.title)}
                    </Link>
                    {thread.sessionIds.length === 0 ? <p className="muted linked-thread__empty">{s.noSessionLinked}</p> : (
                      <ul className="rows rows--compact">
                        {thread.sessionIds.map(sessionId => {
                          const session = index.sessions.get(sessionId);
                          return (
                            <li key={sessionId}>
                              {session
                                ? <Link to={paths.sessions(sessionId)} className="row"><SessionLine session={session} now={now} /></Link>
                                : <span className="row muted" title={sessionId}>{s.sessionOutside} {agentLabel(null, sessionId.startsWith('codex:') ? 'codex' : sessionId.startsWith('claude:') ? 'claude' : 'other')}</span>}
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {suggestions.length > 0 && (
            <div className="suggest">
              <p className="suggest__title">{s.maybeLinked} <span className="muted">{s.maybeLinkedHint}</span></p>
              <ul className="rows rows--compact">
                {suggestions.map(session => (
                  <li key={session.id}><Link to={paths.sessions(session.id)} className="row"><SessionLine session={session} now={now} /></Link></li>
                ))}
              </ul>
            </div>
          )}
        </section>

        {!editing && (
          <section className="sheet__section" aria-labelledby="ticket-body">
            <div className="block__head">
              <h3 id="ticket-body" className="block__title">{s.description}</h3>
              {local && (
                <button type="button" className="btn btn--ghost btn--sm block__more" onClick={() => setEditing(true)}>
                  <Pencil size={13} aria-hidden="true" />{t.common.edit}
                </button>
              )}
            </div>
            {ticket.body.trim() ? <Markdown text={ticket.body} className="md--reading" /> : <p className="muted">{s.noDescription}</p>}
          </section>
        )}

        <footer className="sheet__ids">
          <span className="muted">{s.identifier}</span>
          <span className="mono" title={ticket.id}>{ticket.externalId ?? ticket.id}</span>
          <CopyButton value={ticket.externalId ?? ticket.id} label={s.copyIdentifier} />
          {!local && <span className="muted">{s.githubManaged}</span>}
          {ticket.threadIds.length > 0 && <span className="muted">· {t.common.threads(ticket.threadIds.length)}</span>}
        </footer>
      </div>
    </>
  );
}

function TaskEditor({ ticket, onDone }: { ticket: Ticket; onDone: () => void }) {
  const { mergeTicket } = useWorkspace();
  const { notify } = useUi();
  const { t } = useI18n();
  const [title, setTitle] = useState(ticket.title);
  const [body, setBody] = useState(ticket.body);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<Localized | null>(null);
  const titleId = useId();
  const bodyId = useId();

  async function save() {
    if (!title.trim()) { setError(() => (m: typeof t) => m.sheet.titleRequired); return; }
    const changes: { title?: string; body?: string } = {};
    if (title.trim() !== ticket.title) changes.title = title.trim();
    if (body !== ticket.body) changes.body = body;
    if (!Object.keys(changes).length) { onDone(); return; }
    setSaving(true);
    setError(null);
    try {
      mergeTicket(await api.updateTask(ticket.id, changes));
      notify({ tone: 'success', title: m => m.sheet.saved });
      onDone();
    } catch (failure) {
      const known = toFailure(failure);
      setError(() => (m: typeof t) => failureText(known, m));
    } finally {
      setSaving(false);
    }
  }

  return (
    <form className="form editor" onSubmit={event => { event.preventDefault(); void save(); }} onKeyDown={event => {
      if (event.key === 'Escape') { event.preventDefault(); onDone(); }
      if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); void save(); }
    }}>
      <div className="field">
        <label htmlFor={titleId} className="field__label">{t.sheet.title}</label>
        <input id={titleId} className="input input--lg" value={title} maxLength={180} autoFocus disabled={saving} onChange={event => setTitle(event.target.value)} />
      </div>
      <div className="field">
        <label htmlFor={bodyId} className="field__label">{t.sheet.description}</label>
        <textarea id={bodyId} className="textarea" rows={12} value={body} maxLength={20_000} disabled={saving} onChange={event => setBody(event.target.value)} />
      </div>
      {error && <p className="form-error" role="alert">{error(t)}</p>}
      <div className="editor__actions">
        <span className="dialog__hint"><kbd className="kbd">⌘</kbd><kbd className="kbd">↵</kbd> {t.sheet.saveHint} · <kbd className="kbd">esc</kbd> {t.sheet.cancelHint}</span>
        <button type="button" className="btn btn--ghost btn--sm" onClick={onDone} disabled={saving}>{t.common.cancel}</button>
        <button type="submit" className="btn btn--primary btn--sm" disabled={saving}>
          {saving && <LoaderCircle size={13} className="spin" aria-hidden="true" />}{t.common.save}
        </button>
      </div>
    </form>
  );
}
