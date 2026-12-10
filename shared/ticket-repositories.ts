import type { Ticket, WorkspaceSnapshot } from './contracts';

type Source = Pick<WorkspaceSnapshot, 'stale' | 'repositoryCoverage' | 'repositories'>;
/** Old snapshots have one repository. New snapshots must qualify each ticket's own repository. */
export function repositoryState(source: Source, ticket: Pick<Ticket, 'repository'>) {
  if (source.repositories && ticket.repository) {
    return source.repositories.find(r => r.repository.toLowerCase() === ticket.repository?.toLowerCase())
      ?? { stale: true, complete: false, projectsComplete: false };
  }
  return { stale: source.stale, complete: source.repositoryCoverage?.complete ?? true,
    projectsComplete: source.repositoryCoverage?.projectsComplete ?? true };
}

/** Keep the one-repository display unchanged. Qualified labels distinguish equal issue numbers. */
export function ticketLabel(ticket: Pick<Ticket, 'repository' | 'number' | 'title'>, several = false): string {
  return ticket.number === null ? ticket.title
    : `${several && ticket.repository ? ticket.repository.split('/').at(-1) : ''}#${ticket.number}`;
}
