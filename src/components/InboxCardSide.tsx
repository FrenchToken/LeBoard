import type { ReactNode } from 'react';
import type { InputRequest, QuestionDocument } from '../../shared/attention';
import type { WorkAgent, WorkTicket } from '../../shared/work';
import { useI18n } from '../i18n';
import { useNow } from '../lib/hooks';
import { ticketRef, useWork } from '../lib/work';
import { Link, paths } from '../router';
import { Markdown } from './Markdown';

/*
 * #274: the right pane of a card without a page. Since PR 269 it repeated the two context lines of the question
 * column in a large empty box.
 * #350: it shows the card's own material, never a chat reply: the context blocks the agent wrote for this
 * question (the course line shows once, above the question), then the card's ticket (title, state, last agent report,
 * PR links). The asking agent's last message is gone: it was an unrelated chat reply (owner, 17 Nov).
 * #367 (owner, 17 Nov): « la question doit être à gauche et le changement de représentation à droite ». The pane opens
 * with the picture of the question on screen, titled by the figure or « Aperçu ». A card with no picture, no context
 * block and no ticket has no pane: the question takes the width, and « This question has no page » is never shown.
 */
type Words = boolean;

/** The Work ticket this card belongs to: its recorded ticket, or the ticket that lists the card. */
export function cardTicket(request: InputRequest, tickets: WorkTicket[] | undefined): WorkTicket | null {
  if (!tickets) return null;
  return tickets.find(t => !!request.ticketId && t.ticket.id === request.ticketId) ?? tickets.find(t => t.requests.some(r => r.id === request.id)) ?? null;
}

/** The latest end report on the ticket, from any agent that worked on it. */
export function lastReport(ticket: WorkTicket): { agent: WorkAgent; at: string; summary: string; prs: string[] } | null {
  const agents = [...ticket.agents, ...ticket.endedAgents, ...(ticket.returned ?? [])];
  const reports = agents.flatMap(agent => agent.assignment.result?.summary ? [{ agent, at: agent.assignment.endedAt ?? agent.assignment.updatedAt,
    summary: agent.assignment.result.summary, prs: agent.assignment.result.prs ?? [] }] : []);
  return reports.sort((a, b) => b.at.localeCompare(a.at))[0] ?? null;
}

const prLabel = (pr: string) => { const n = /\/pull\/(\d+)/.exec(pr)?.[1] ?? /#(\d+)$/.exec(pr)?.[1]; return n ? `PR ${n}` : pr; };

export interface SidePicture { node: ReactNode; title: string | null }

/**
 * The right pane of a card without a page, or null when the card has nothing to show there. Decided from the card
 * itself, before the Work snapshot loads, so the pane never appears late and moves the question.
 */
export function sidePane(request: InputRequest, doc: QuestionDocument | null, own: ReactNode | null, picture: SidePicture | null, note: ReactNode = null, partId?: string) {
  if (!picture && !own && !request.ticketId) return null;
  // Keyed by the part on screen (#384): another part's context opens at its top, never mid-scroll.
  return <CardSidePane key={partId ?? 'card'} request={request} doc={doc} own={own} picture={picture} note={note} />;
}

export function CardSidePane({ request, own, picture, note = null }: { request: InputRequest; doc: QuestionDocument | null;
  /** One quiet line under the context: a page the card names that failed to load (#367). */
  note?: ReactNode;
  /** The card's own context blocks, drawn by the card (they can hold answer controls). */
  own: ReactNode | null;
  /** The picture of the question on screen (#367), drawn by the card: it follows the chosen option. */
  picture?: SidePicture | null }) {
  const { t } = useI18n(), words: Words = t.locale === 'fr';
  const { snapshot } = useWork();
  const ticket = cardTicket(request, snapshot?.tickets);
  const kind = picture ? 'picture' : own ? 'context' : 'ticket';
  const title = picture ? picture.title ?? (words ? 'Aperçu' : 'Preview') : own ? (words ? 'Contexte' : 'Context') : 'Ticket';
  return <aside className="inbox-page-pane inbox-page-pane--context" data-side={kind} aria-label={title}>
    <header className="inbox-page-pane__head"><span className="inbox-page-pane__title">{title}</span>
      {ticket && <Link className="inbox-link-chip" to={paths.tickets(ticket.ticket.id)}>{words ? 'Ouvrir dans Work' : 'Open in Work'} <span aria-hidden="true">↗</span></Link>}</header>
    <div className="inbox-page-pane__scroll inbox-context-pane">
      {picture && <div className="inbox-side__picture" data-titled={picture.title ? true : undefined}>{picture.node}</div>}
      <div className="inbox-side">
        {own && <div className={picture ? 'inbox-side__own inbox-side__after' : 'inbox-side__own'}>
          {picture && <span className="ivm__kicker inbox-side__ref-kicker">{words ? 'Source liée' : 'Linked reference'}</span>}
          {own}
        </div>}
        {ticket ? <section className={own || picture ? 'inbox-side__ticket' : undefined} aria-label="Ticket"><TicketSide ticket={ticket} words={words} /></section>
          : !own && !picture && <p className="inbox-side__quiet" role="status">{snapshot ? (words ? 'Ce ticket n’est pas dans Work.' : 'This ticket is not in Work.') : (words ? 'Chargement du ticket…' : 'Loading the ticket…')}</p>}
        {note}
      </div>
    </div>
  </aside>;
}

export function TicketSide({ ticket, words }: { ticket: WorkTicket; words: Words }) {
  const { f } = useI18n(), now = useNow();
  const state = ticket.ticket.projects?.find(p => p.status)?.status ?? (ticket.ticket.status && ticket.ticket.status !== 'Unknown' ? ticket.ticket.status : null);
  const report = lastReport(ticket);
  const working = ticket.agents.filter(agent => agent.assignment.lifecycle === 'active');
  const ref = ticketRef(ticket.ticket);
  return <>
    <p className="inbox-side__meta">{ticket.ticket.url ? <a href={ticket.ticket.url} target="_blank" rel="noreferrer">{ref}</a> : ref}
      {state && <span className="inbox-side__state">{state}</span>}</p>
    <h2 className="inbox-side__title">{ticket.ticket.title}</h2>
    {working.length > 0 && <p className="inbox-side__line">{words ? 'Au travail : ' : 'At work: '}{working.map(agent => agent.name).join(', ')}</p>}
    <section className="inbox-side__report" aria-label={words ? 'Dernier rapport' : 'Last report'}>
      <h3>{words ? 'Dernier rapport' : 'Last report'}{report && <span> · {report.agent.name} · {f.relativeTime(report.at, now)}</span>}</h3>
      {report ? <Markdown text={report.summary} /> : <p className="inbox-side__quiet">{words ? 'Aucun agent n’a encore rendu compte sur ce ticket.' : 'No agent has reported on this ticket yet.'}</p>}
      {report && report.prs.length > 0 && <ul className="inbox-side__prs">{report.prs.map(pr => <li key={pr}>
        {/^https?:\/\//.test(pr) ? <a className="inbox-link-chip" href={pr} target="_blank" rel="noreferrer">{prLabel(pr)} <span aria-hidden="true">↗</span></a> : prLabel(pr)}</li>)}</ul>}
    </section>
  </>;
}
