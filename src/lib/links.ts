import type { AgentSession, Ticket } from '../../shared/contracts';
import type { WorkspaceIndex } from '../state/workspace';
import { ticketLabel } from '../../shared/ticket-repositories';

/** Sessions reached through the work threads that explicitly link this ticket. */
export function sessionsForTicket(ticket: Ticket, index: WorkspaceIndex): AgentSession[] {
  const ids = new Set<string>();
  for (const threadId of ticket.threadIds) index.threads.get(threadId)?.sessionIds.forEach(id => ids.add(id));
  return [...ids].flatMap(id => index.sessions.get(id) ?? []);
}

export function threadTitleFor(ticket: Ticket, several = false): string {
  return (ticket.number !== null ? `${ticketLabel(ticket, several)} · ${ticket.title}` : ticket.title).slice(0, 180);
}

export function ticketsForSession(session: AgentSession, index: WorkspaceIndex): Ticket[] {
  const ids = new Set<string>();
  for (const threadId of session.threadIds) index.threads.get(threadId)?.ticketIds.forEach(id => ids.add(id));
  return [...ids].flatMap(id => index.tickets.get(id) ?? []);
}
