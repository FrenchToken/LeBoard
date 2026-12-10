import type { Ticket, TicketProject, WorkspaceSnapshot } from '../../shared/contracts';
import { isOngoing } from './status';
import { repositoryState } from '../../shared/ticket-repositories';

/** URL value of the "no project" scope: `/tickets?projet=aucun`. */
export const NO_PROJECT = 'aucun';
/** URL value of the board combining every project: `/tickets?projet=tous`. */
export const ALL_PROJECTS = 'tous';

export type TicketScope =
  | { kind: 'repository' }
  | { kind: 'unassigned' }
  | { kind: 'combined' }
  | { kind: 'project'; project: TicketProject }
  | { kind: 'unknown'; slug: string };

/** Project numbers can collide across owners; the source ID is globally unique. */
export const projectSlug = (project: TicketProject) => project.id;

export function resolveScope(slug: string | null, projects: TicketProject[]): TicketScope {
  if (slug === null || slug === '') return { kind: 'repository' };
  if (slug === NO_PROJECT) return { kind: 'unassigned' };
  if (slug === ALL_PROJECTS) return { kind: 'combined' };
  const numbered = projects.filter(item => String(item.number) === slug);
  const project = projects.find(item => item.id === slug) ?? (numbered.length === 1 ? numbered[0] : undefined);
  return project ? { kind: 'project', project } : { kind: 'unknown', slug };
}

export const scopeSlug = (scope: TicketScope): string | null =>
  scope.kind === 'project' ? projectSlug(scope.project) : scope.kind === 'unassigned' ? NO_PROJECT : scope.kind === 'combined' ? ALL_PROJECTS : null;

const UNREAD_REASON = (title: string) => `« ${title} » n’a pas pu être lu : déplacement indisponible.`;

/**
 * A repository ticket seen through one project. Only that project's status and
 * movability apply; the canonical ticket keeps every other membership untouched.
 * `unreadReason` words the refusal in the interface language.
 */
export function projectTicket(ticket: Ticket, project: TicketProject, unreadReason: (title: string) => string = UNREAD_REASON,
  snapshot?: Pick<WorkspaceSnapshot, 'stale' | 'repositories' | 'repositoryCoverage'>): Ticket | null {
  const membership = ticket.projects?.find(item => item.projectId === project.id);
  if (!membership) return null;
  const coverage = snapshot ? repositoryState(snapshot, ticket) : null;
  const available = project.available && (!coverage || !coverage.stale && coverage.complete && coverage.projectsComplete);
  return {
    ...ticket,
    status: membership.status,
    projectId: project.id,
    ...(membership.sync ? { sync: membership.sync } : {}),
    movable: available,
    moveReason: available ? null : unreadReason(project.title),
  };
}

/**
 * Moves are tracked per (project, ticket): a pending move in one project must not
 * mark the same issue in another project, nor in the repository list.
 */
export const moveKey = (ticket: Pick<Ticket, 'id' | 'projectId'>) => (ticket.projectId ? `${ticket.projectId}::${ticket.id}` : ticket.id);

/** GitHub issues and drafts; local tasks are not part of any GitHub project. */
export const isGithubIssue = (ticket: Ticket) => ticket.source === 'github';

export function memberships(ticket: Ticket, projects: TicketProject[]): { project: TicketProject; status: string }[] {
  return (ticket.projects ?? []).flatMap(item => {
    const project = projects.find(candidate => candidate.id === item.projectId);
    return project ? [{ project, status: item.status }] : [];
  });
}

export type IssueState = 'open' | 'closed' | 'draft';

export function issueState(ticket: Ticket): IssueState | null {
  if (ticket.source !== 'github') return null;
  if (ticket.issueState) return ticket.issueState;
  return ticket.number === null ? 'draft' : null;
}

/**
 * When the project read is incomplete, a missing membership is unknown, not "no project".
 */
export function projectsKnown(snapshot: WorkspaceSnapshot | null, ticket?: Ticket): boolean {
  if (snapshot && ticket) return repositoryState(snapshot, ticket).projectsComplete;
  if (snapshot?.repositories) return snapshot.repositories.every(r => r.projectsComplete);
  return snapshot?.repositoryCoverage?.projectsComplete !== false;
}

export function isUnassigned(ticket: Ticket): boolean {
  return isGithubIssue(ticket) && issueState(ticket) !== 'draft' && (ticket.projects?.length ?? 0) === 0;
}

/** Ongoing in at least one project. A ticket can be "En cours" here and "Backlog" there. */
export function ongoingMemberships(ticket: Ticket, projects: TicketProject[]) {
  return memberships(ticket, projects).filter(item => isOngoing(item.status));
}
