import type { Ticket } from '../../shared/contracts';

/** `owner/repo#123` or `repo#123` → the ticket with that repository and number, when exactly one matches. */
export function ticketByRef(tickets: Iterable<Ticket>, ref: string): Ticket | null {
  const match = /^(?:([\w.-]+)\/)?([\w.-]+)#(\d+)$/.exec(ref.trim());
  if (!match) return null;
  const [, owner, repo, number] = match;
  const found = [...tickets].filter(ticket => ticket.number === Number(number)
    && (owner ? ticket.repository?.toLowerCase() === `${owner}/${repo}`.toLowerCase() : ticket.repository?.toLowerCase().endsWith(`/${repo.toLowerCase()}`)));
  return found.length === 1 ? found[0] : null;
}

