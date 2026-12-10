import { Select } from './Select';
import { BoardToolsHint, TicketKnowledge } from './TicketKnowledge';
import { useMemo, useState } from 'react';
import { privateName } from '../lib/privateName';
import { ChevronDown, ChevronRight, MessageSquareText, Plus } from 'lucide-react';
import type { WorkAgent, WorkRequest, WorkRole, WorkStatus, WorkTicket } from '../../shared/work';
import { Link, navigate, paths } from '../router';
import { useI18n } from '../i18n';
import { useUi } from '../state/ui';
import { useWorkspace } from '../state/workspace';
import { api, toFailure } from '../api';
import { agentName } from '../lib/agents';
import { requestId as newId } from '../lib/uuid';
import { useNow } from '../lib/hooks';
import { openQuickAnswer } from '../lib/attention';
import { CONTROL_ORDER, STATUS_ORDER, appName, controlRows, familyColor, openWorkConversation, parentOf, refreshWork, rootOf, sortAgents, ticketRef, useWork, type ControlRow } from '../lib/work';
import { useCatalogue } from '../lib/catalogue';
import { ticketRows } from '../lib/catalogueList';
import { CatalogueRow, RowMeta, useDayName } from './CatalogueRow';
import { ProviderGlyph } from './Glyphs';

/*
 * Who works on which ticket (agora 2026-10-27, ACCORD with Astra). An agent
 * shows only through an explicit assignment; its colour is the server's
 * dominant signal, always said in words. A click opens the agent's own
 * conversation in its app; a question that needs Owner opens its answer card.
 */

export function WorkDot({ status }: { status: WorkStatus }) {
  return <span className={`wdot wdot--${status}`} aria-hidden="true" />;
}

/** The status in words, with what makes it specific: the question, the agent waited on, the reason. */
function useStatusText(agent: WorkAgent, requests: WorkRequest[]): string {
  const { t, f } = useI18n();
  const w = t.ticketWork;
  const now = useNow();
  const since = agent.since ? ` · ${w.since(f.relativeTime(agent.since, now))}` : '';
  if (agent.returned && agent.status !== 'needs-owner') return (agent.status === 'working' ? w.returnedWorking : w.returnedOpen) + since;
  switch (agent.status) {
    case 'needs-owner': {
      const request = requests.find(item => agent.openRequestIds.includes(item.id));
      return request ? `${w.line['needs-owner']} · ${request.title}` : w.line['needs-owner'] + since;
    }
    case 'waiting-agent':
      return agent.waitingOn ? w.waitingOn(privateName(agent.waitingOn.name, 'agent')) + since : w.line['waiting-agent'] + since;
    case 'blocked':
      return agent.reason ? `${w.line.blocked} · ${agent.reason}` : w.line.blocked + since;
    case 'unknown':
      return `${w.line.unknown} · ${w.unknownWhy}`;
    case 'idle':
      return (agent.reason === 'not-running' ? w.notRunning : w.line.idle) + since;
    default:
      return w.line[agent.status] + since;
  }
}

/**
 * A click on an agent opens its conversation on this Board, at once and always (Owner, 1/11: opening in the app failed
 * too often). Its page has the Open button for the app. A sub-agent with no conversation of its own opens its parent.
 */
function useOpenAgent(agent: WorkAgent) {
  const { t } = useI18n();
  const w = t.ticketWork;
  const target = agent.navigation.kind === 'parent-only' ? agent.navigation.parentSessionId : agent.sessionId;
  return { label: w.openHere(privateName(agent.name, 'agent')), enabled: Boolean(target), open: () => { if (target) navigate(paths.agents(target)); } };
}

function AnswerButton({ agent }: { agent: WorkAgent }) {
  const { t } = useI18n();
  const id = agent.openRequestIds[0];
  if (agent.status !== 'needs-owner' || !id) return null;
  return (
    <button type="button" className="btn btn--sm wagent__answer" onClick={() => openQuickAnswer(id)}>{t.ticketWork.answer}</button>
  );
}

/** "under <main agent>" for a sub-agent, in its family's colour; opens the agents graph on the main agent. */
function FamilyLine({ agent }: { agent: WorkAgent }) {
  const { t } = useI18n();
  const parent = parentOf(agent);
  if (!parent) return null;
  const root = rootOf(agent);
  return (
    <Link to={paths.agents(root.sessionId, '?view=graph')} className="wfamily" style={{ color: familyColor(root.sessionId) }}
      title={t.ticketWork.familyTitle(privateName(root.name, 'agent'))} onClick={event => event.stopPropagation()}>
      ↳ {t.ticketWork.under(privateName(parent.name, 'agent'))}
    </Link>
  );
}

function familyStyle(agent: WorkAgent) {
  return { ['--family' as string]: familyColor(rootOf(agent).sessionId) };
}

/** One agent on a board card: dot, name, status in words; the row opens its conversation. */
function CardAgent({ agent, requests }: { agent: WorkAgent; requests: WorkRequest[] }) {
  const status = useStatusText(agent, requests);
  const opener = useOpenAgent(agent);
  return (
    <div className="wagent wfam" style={familyStyle(agent)}>
      <button type="button" className="wagent__open" title={opener.label} disabled={!opener.enabled} onClick={() => void opener.open()}>
        <WorkDot status={agent.status} />
        <span className="wagent__text">
          <span className="wagent__name">{privateName(agent.name, 'agent')}</span>
          <span className={`wagent__status wink--${agent.status}`}>{status}</span>
        </span>
      </button>
      <BoardToolsHint tools={agent.tools} />
      <FamilyLine agent={agent} />
      <AnswerButton agent={agent} />
    </div>
  );
}

/** The agents on one board card: the most urgent first, at most three shown. */
export function CardAgents({ work }: { work: WorkTicket | null }) {
  const { t } = useI18n();
  const shown = work ? [...work.agents, ...work.returned ?? []] : [];
  if (!work || shown.length === 0) return null;
  const agents = sortAgents(shown);
  return (
    <div className="wagents">
      {agents.slice(0, 3).map(agent => <CardAgent key={agent.assignmentId} agent={agent} requests={work.requests} />)}
      {agents.length > 3 && <span className="wagents__more">{t.ticketWork.more(agents.length - 3)}</span>}
    </div>
  );
}

/** Counts by status above the board; a chip filters the board to tickets with an agent in that state. */
export function AgentsAtWork({ counts, filter, onFilter }: {
  counts: Record<WorkStatus, number>;
  filter: WorkStatus | null;
  onFilter: (status: WorkStatus | null) => void;
}) {
  const { t } = useI18n();
  const w = t.ticketWork;
  // Only states that ask for attention or show progress; idle and unknown stay on the cards.
  const shown = STATUS_ORDER.filter(status => status !== 'idle' && status !== 'unknown' && counts[status] > 0);
  // These chips count agents on tickets. Most running agents are on none, so the true total sits beside them.
  const { snapshot } = useWork();
  const now = useNow();
  const running = snapshot ? controlRows(snapshot, now).filter(row => row.state === 'working').length : null;
  if (shown.length === 0 && !running) return null;
  return (
    <span className="wbar" role="group" aria-label={w.atWork}>
      {shown.map(status => (
        <button key={status} type="button" className="wbar__chip" aria-pressed={filter === status} title={w.summaryTitle}
          onClick={() => onFilter(filter === status ? null : status)}>
          <WorkDot status={status} /><span><strong>{counts[status]}</strong> {counts[status] === 1 ? w.status[status] : w.statusPlural[status]}</span>
        </button>
      ))}
      {filter && <button type="button" className="btn btn--ghost btn--sm wbar__clear" onClick={() => onFilter(null)}>{w.summaryAll}</button>}
      {running !== null && <Link to={paths.agents()} className="wbar__all" title={w.runningAllTitle}>{w.runningAll(running)}</Link>}
    </span>
  );
}

/* ───────────── Ticket sheet ───────────── */

function SheetAgent({ agent, requests }: { agent: WorkAgent; requests: WorkRequest[] }) {
  const { t } = useI18n();
  const w = t.ticketWork;
  const status = useStatusText(agent, requests);
  const opener = useOpenAgent(agent);
  const role = w.role[agent.role];
  const meta = [appName(agent.provider), role, agent.coordinator ? w.coordinatedBy(privateName(agent.coordinator.name, 'agent')) : null].filter(Boolean).join(' · ');
  return (
    <div className={`wcard wcard--${agent.status} wfam`} style={familyStyle(agent)}>
      <div className="wcard__top">
        <WorkDot status={agent.status} />
        <ProviderGlyph provider={agent.provider} size={14} />
        <span className="wcard__name">{privateName(agent.name, 'agent')}</span>
        <span className="wcard__meta">{meta}</span>
      </div>
      <BoardToolsHint tools={agent.tools} />
      <FamilyLine agent={agent} />
      <span className={`wcard__status wink--${agent.status}`}>{status}</span>
      <div className="wcard__actions">
        <AnswerButton agent={agent} />
        <button type="button" className="btn btn--secondary btn--sm" disabled={!opener.enabled} onClick={() => void opener.open()}>
          <MessageSquareText size={14} aria-hidden="true" />{opener.label}
        </button>
        {agent.returned ? null : <UnassignButton agent={agent} />}
      </div>
    </div>
  );
}

function EndedAgents({ agents }: { agents: WorkAgent[] }) {
  const { t, f } = useI18n();
  const { snapshot } = useWorkspace();
  const now = useNow();
  const w = t.ticketWork.sheet;
  if (agents.length === 0) return null;
  return (
    <details className="wended">
      <summary>{w.ended(agents.length)}</summary>
      {agents.map(agent => {
        const a = agent.assignment;
        const reason = agent.movedTo ? w.movedTo(ticketRef(agent.movedTo, (snapshot?.repositories?.length ?? 0) > 1)) : w.endReason[a.endReason ?? 'completed'] ?? '';
        return (
          <div key={agent.assignmentId} className="wended__row">
            <ProviderGlyph provider={agent.provider} size={13} />
            <span>{privateName(agent.name, 'agent')} — {w.endedLine(f.relativeTime(a.endedAt, now), reason)}</span>
          </div>
        );
      })}
    </details>
  );
}

/** Ends Owner's or an agent's assignment on this ticket; the server refuses a stale revision. */
function UnassignButton({ agent }: { agent: WorkAgent }) {
  const { t } = useI18n();
  const { notify } = useUi();
  const [busy, setBusy] = useState(false);
  async function end() {
    setBusy(true);
    try {
      await api.workMutate({ action: 'end', requestId: newId(), assignmentId: agent.assignmentId, expectedRevision: agent.assignment.revision, endReason: 'unassigned' });
      await refreshWork();
    } catch (error) {
      const failure = toFailure(error);
      notify({ tone: 'danger', title: m => m.ticketWork.sheet.assignFailed, detail: () => failure.message });
    } finally { setBusy(false); }
  }
  return <button type="button" className="btn btn--ghost btn--sm" disabled={busy} onClick={() => void end()}>{t.ticketWork.sheet.unassign}</button>;
}

const ROLES: WorkRole[] = ['implementer', 'reviewer', 'coordinator', 'unknown'];

/** Owner links an agent conversation to this ticket. Agents usually declare themselves with board_work. */
function AssignForm({ ticketId, taken }: { ticketId: string; taken: Set<string> }) {
  const { t, f } = useI18n();
  const now = useNow();
  const { notify } = useUi();
  const { snapshot } = useWorkspace();
  const [open, setOpen] = useState(false);
  const [sessionId, setSessionId] = useState('');
  const [role, setRole] = useState<WorkRole>('implementer');
  const [busy, setBusy] = useState(false);
  const w = t.ticketWork.sheet;
  const sessions = (snapshot?.sessions ?? [])
    .filter(session => (session.provider === 'claude' || session.provider === 'codex') && !session.archived && !taken.has(session.id))
    .sort((a, b) => Number(b.presence?.status === 'open') - Number(a.presence?.status === 'open') || (b.lastActivityAt ?? '').localeCompare(a.lastActivityAt ?? ''))
    .slice(0, 60);
  async function assign() {
    if (!sessionId) return;
    setBusy(true);
    try {
      await api.workMutate({ action: 'start', requestId: newId(), assignmentId: newId(), expectedRevision: 0, sessionId, ticket: ticketId, role });
      await refreshWork();
      setOpen(false); setSessionId('');
    } catch (error) {
      const failure = toFailure(error);
      notify({ tone: 'danger', title: m => m.ticketWork.sheet.assignFailed, detail: () => failure.message });
    } finally { setBusy(false); }
  }
  if (!open) {
    return <button type="button" className="btn btn--ghost btn--sm wassign__open" onClick={() => setOpen(true)}><Plus size={14} aria-hidden="true" />{w.assign}</button>;
  }
  return (
    <div className="wassign">
      <label className="wassign__field">{w.assignAgent}
        <Select value={sessionId} onChange={event => setSessionId(event.target.value)}>
          <option value="">{w.assignPick}</option>
          {/* Several conversations can share a name: the app, whether it is open now and its last activity tell them apart. */}
          {sessions.map(session => (
            <option key={session.id} value={session.id}>
              {[agentName(session), appName(session.provider), session.presence?.status === 'open' ? w.assignOpenNow : null,
                session.lastActivityAt ? f.relativeTime(session.lastActivityAt, now) : null].filter(Boolean).join(' · ')}
            </option>
          ))}
        </Select>
      </label>
      <label className="wassign__field">{w.assignRole}
        <Select value={role} onChange={event => setRole(event.target.value as WorkRole)}>
          {ROLES.map(item => <option key={item} value={item}>{w.roleOption[item]}</option>)}
        </Select>
      </label>
      <div className="wcard__actions">
        <button type="button" className="btn btn--primary btn--sm" disabled={!sessionId || busy} onClick={() => void assign()}>{w.assignDo}</button>
        <button type="button" className="btn btn--ghost btn--sm" onClick={() => setOpen(false)}>{w.assignCancel}</button>
      </div>
    </div>
  );
}

/** The ticket's pages, from both stores: what waits for him, the explanations, then the rest behind a fold. Never private. */
function TicketPages({ ticketRef, work }: { ticketRef: string | null; work: WorkTicket | null }) {
  const { t } = useI18n();
  const C = t.catalogue;
  const now = useNow();
  const day = useDayName(now);
  const { data } = useCatalogue();
  const [open, setOpen] = useState(false);
  // A document can name a ticket in its text: the work index links those.
  const linked = useMemo(() => new Set(work?.artifacts.map(artifact => artifact.id) ?? []), [work]);
  const rows = useMemo(() => ticketRows(data?.entries ?? [], ticketRef, linked), [data, ticketRef, linked]);
  const items = work?.courses ?? [];
  if (!rows.thought.length && !rows.main.length && !rows.more.length && !items.length) return null;
  return (
    <section className="wsheet__section">
      <h3 className="wsheet__head">{C.sheet.title}</h3>
      <ul className="shelfrows">
        {[...rows.thought, ...rows.main].map(entry => <CatalogueRow key={entry.key} entry={entry} meta={<RowMeta entry={entry} day={day(entry.at)} />} />)}
      </ul>
      {rows.more.length > 0 && (
        <div className="afold">
          <button type="button" className="afold__toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}{C.sheet.more(rows.more.length)}
          </button>
          {open && (
            <ul className="shelfrows">
              {rows.more.map(entry => <CatalogueRow key={entry.key} entry={entry} tag={entry.tier === 'quiet' ? C.results.old : undefined} meta={<RowMeta entry={entry} day={day(entry.at)} />} />)}
            </ul>
          )}
        </div>
      )}
      {items.length > 0 && (
        <div className="wlist">
          {items.map(course => (
            <Link key={course.id} to={paths.courses(course.id)} className="wlist__row">
              <span className="wlist__main">
                <span className="wlist__title">{course.title}</span>
                <span className="wlist__meta">{t.ticketWork.sheet.relation['in-course']}</span>
              </span>
            </Link>
          ))}
        </div>
      )}
    </section>
  );
}

/** Who works on the ticket, its questions, its pages, and what is only related. */
export function TicketWorkSections({ ticketId, ticketRef, work, loading }: { ticketId: string; ticketRef: string | null; work: WorkTicket | null; loading: boolean }) {
  const { t, f } = useI18n();
  const now = useNow();
  const w = t.ticketWork.sheet;
  if (!work) {
    return (
      <div className="wsheet">
        <TicketPages ticketRef={ticketRef} work={null} />
        <section className="wsheet__section">
          <h3 className="wsheet__head">{w.who}</h3>
          <p className="wsheet__quiet">{loading ? w.loading : w.nobody}</p>
          {!loading && <AssignForm ticketId={ticketId} taken={new Set()} />}
        </section>
        <TicketKnowledge ticketId={ticketId} work={null} />
      </div>
    );
  }
  const agents = sortAgents([...work.agents, ...work.returned ?? []]);
  const branches = work.related.filter(item => item.kind === 'branch');
  const requests = [...work.requests].sort((a, b) => (a.status === 'open' ? 0 : 1) - (b.status === 'open' ? 0 : 1) || b.askedAt.localeCompare(a.askedAt));
  return (
    <div className="wsheet">
      {/* What to read on this ticket comes first: the list of agents can be long. */}
      <TicketPages ticketRef={ticketRef} work={work} />

      <section className="wsheet__section">
        <h3 className="wsheet__head">{w.who}</h3>
        {agents.length === 0 && <p className="wsheet__quiet">{w.nobody}</p>}
        {agents.map(agent => <SheetAgent key={agent.assignmentId} agent={agent} requests={work.requests} />)}
        <AssignForm ticketId={work.ticket.id} taken={new Set(work.agents.map(agent => agent.sessionId))} />
        <EndedAgents agents={work.endedAgents} />
      </section>
      <TicketKnowledge ticketId={ticketId} work={work} />

      {requests.length > 0 && (
        <section className="wsheet__section">
          <h3 className="wsheet__head">{w.questions}</h3>
          <div className="wlist">
            {requests.map(request => (
              <button key={request.id} type="button" className="wlist__row" onClick={() => openQuickAnswer(request.id)}>
                <WorkDot status={request.status === 'open' ? 'needs-owner' : 'idle'} />
                <span className="wlist__main">
                  <span className="wlist__title">{request.title}</span>
                  <span className="wlist__meta">{privateName(request.authorName, 'agent')} · {f.relativeTime(request.askedAt, now)}</span>
                </span>
                <span className="wlist__side">{w.requestStatus[request.status]}</span>
              </button>
            ))}
          </div>
        </section>
      )}

      {/* Threads keep their own section below the sheet; branches show here, without a status. */}
      {branches.length > 0 && (
        <section className="wsheet__section wrelated">
          <h3 className="wsheet__head">{w.related}</h3>
          <p className="wsheet__quiet">{w.relatedHint}</p>
          <p className="wsheet__quiet">{branches.map(item => `${w.relatedKind[item.kind] ?? item.kind} ${item.label}`).join(' · ')}</p>
        </section>
      )}
    </div>
  );
}

/** The ticket a question belongs to, as a chip on its Inbox row. */
export function TicketChip({ work }: { work: WorkTicket | null }) {
  const { t } = useI18n();
  const { snapshot } = useWorkspace();
  if (!work) return null;
  const ref = ticketRef(work.ticket, (snapshot?.repositories?.length ?? 0) > 1);
  return (
    <Link to={paths.tickets(work.ticket.id)} className="wticket" title={t.ticketWork.inboxTicket(ref)} onClick={event => event.stopPropagation()}>
      <span className="wticket__num">{ref}</span><span className="wticket__title">{work.ticket.title}</span>
    </Link>
  );
}

/** On an agent's page: the ticket it works on now, with its status, linked to the ticket. */
export function AgentTicketFact({ sessionId }: { sessionId: string }) {
  const { t } = useI18n();
  const { snapshot: workspace } = useWorkspace();
  const { snapshot } = useWork();
  const session = snapshot?.sessions.find(item => item.sessionId === sessionId);
  const active = session?.tickets.filter(item => item.lifecycle === 'active' || item.returned) ?? [];
  if (active.length === 0) return null;
  const w = t.ticketWork;
  return (
    <>
      {active.map(item => (
        <span key={item.assignmentId} className="agent-head__fact inline-icon">
          <WorkDot status={item.status} />
          <Link to={paths.tickets(item.ticketId)} className="subtle-link" title={item.title}>
            {w.agentTicket(w.line[item.status], ticketRef(item, (workspace?.repositories?.length ?? 0) > 1))}
          </Link>
        </span>
      ))}
    </>
  );
}

/** A row's agents in one line: a dot per agent, the most urgent state in words. Nothing without an assigned agent. */
export function WorkMini({ work }: { work: WorkTicket | null }) {
  const { t } = useI18n();
  const shown = work ? [...work.agents, ...work.returned ?? []] : [];
  if (shown.length === 0) return null;
  const agents = sortAgents(shown);
  const lead = agents[0];
  return (
    <span className="wmini" title={agents.map(agent => `${privateName(agent.name, 'agent')}: ${t.ticketWork.status[agent.status]}`).join('\n')}>
      {agents.slice(0, 4).map(agent => <WorkDot key={agent.assignmentId} status={agent.status} />)}
      <span className={`wink--${lead.status}`}>{agents.length === 1 ? privateName(lead.name, 'agent') : `${agents.length} · ${t.ticketWork.status[lead.status]}`}</span>
    </span>
  );
}

/* ───────────── Every agent, by what it needs ───────────── */

function ControlLine({ row, activity }: { row: ControlRow; activity: string | null }) {
  const { t, f } = useI18n();
  const now = useNow();
  const c = t.ticketWork.control;
  const since = row.since ? f.relativeTime(row.since, now) : null;
  if (row.state === 'waiting' && row.waitingOn) return <>{t.ticketWork.waitingOn(row.waitingOn)}</>;
  if (row.state === 'quiet') return <>{activity ? c.quiet(f.relativeTime(activity, now)) : c.quietUnknown}</>;
  if (row.state === 'working') return <>{since ? c.workingSince(since) : c.working}</>;
  if (row.state === 'needs-you' && !row.requestId) return <>{c.inApp(row.reason ?? '')}</>;
  return <>{row.reason ?? since ?? ''}</>;
}

/** One agent: what it needs in words, its tickets, the one useful action. The row opens its conversation here. */
function ControlRowView({ row, query }: { row: ControlRow; query: string }) {
  const { t } = useI18n();
  const { index } = useWorkspace();
  const session = index.sessions.get(row.sessionId) ?? null;
  const c = t.ticketWork.control;
  return (
    <li className={`ctrl__row ctrl__row--${row.state}`}>
      <Link to={paths.agents(row.sessionId, query)} className="ctrl__main">
        <span className={`ctrl__dot ctrl__dot--${row.state}`} aria-hidden="true" />
        <ProviderGlyph provider={row.provider} size={14} />
        <span className="ctrl__name">{session ? agentName(session) : row.name}</span>
        <span className="ctrl__line"><ControlLine row={row} activity={session?.lastActivityAt ?? null} /></span>
      </Link>
      <span className="ctrl__tickets">
        {row.tickets.slice(0, 2).map(ticket => <Link key={ticket.id} to={paths.tickets(ticket.id)} className="ctrl__ticket" title={`${ticket.ref} ${ticket.title}`}><strong>{ticket.ref}</strong> {ticket.title}</Link>)}
        {row.tickets.length > 2 && <span className="ctrl__more">{c.more(row.tickets.length - 2)}</span>}
      </span>
      {row.requestId && <button type="button" className="btn btn--sm wagent__answer" onClick={() => openQuickAnswer(row.requestId!)}>{t.ticketWork.answer}</button>}
    </li>
  );
}

 
export function ControlRoom({ query }: { query: string }) {
  const { t } = useI18n();
  const { snapshot, failure } = useWork();
  const now = useNow();
  const c = t.ticketWork.control;
  if (!snapshot) return <p className="muted" role="status">{failure ? t.tickets.workUnavailable : t.tickets.workReading}</p>;
  const rows = controlRows(snapshot, now);
  if (!rows.length) return <p className="ctrl__none">{c.none}</p>;
  return (
    <div className="ctrl">
      {CONTROL_ORDER.map(state => {
        const shown = rows.filter(row => row.state === state);
        if (!shown.length) return null;
        return (
          <section key={state} className="ctrl__group" aria-label={c.group[state]}>
            <h2 className="ctrl__head">{c.group[state]}<span className="ctrl__count">{shown.length}</span></h2>
            {state === 'quiet' && <p className="ctrl__hint">{c.quietHint}</p>}
            <ul className="ctrl__list">{shown.map(row => <ControlRowView key={row.sessionId} row={row} query={query} />)}</ul>
          </section>
        );
      })}
    </div>
  );
}
