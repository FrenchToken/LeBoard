import type { Ticket } from '../../shared/contracts';
import { Link, paths } from '../router';
import { useWorkspace } from '../state/workspace';
import { useI18n } from '../i18n';
import { issueState, memberships, projectSlug, projectsKnown } from '../lib/tickets';
import { StatusGlyph } from './Glyphs';

/**
 * One chip per project, each with that project's own status, linking to the
 * ticket inside that board. No status is merged, ranked or summarised.
 */
export function ProjectChips({ ticket, exclude }: { ticket: Ticket; exclude?: string }) {
  const { snapshot } = useWorkspace();
  const { t } = useI18n();
  const projects = snapshot?.projects ?? [];
  const list = memberships(ticket, projects).filter(item => item.project.id !== exclude);
  // Memberships of projects that are not declared here: kept, labelled, never linked.
  const unlisted = (ticket.projects ?? []).filter(item => item.projectId !== exclude && !projects.some(project => project.id === item.projectId));
  const unlistedChips = unlisted.map(item => (
    <span key={item.projectId} className="pchip pchip--none" title={t.tickets.unlistedTitle(item.projectId)}>
      <span className="pchip__project">{t.tickets.unlistedChip(item.projectId)}</span>
      <span className="pchip__status">{item.status || t.common.noStatus}</span>
    </span>
  ));
  if (!list.length && unlisted.length) return <>{unlistedChips}</>;
  if (!list.length) {
    if (exclude || issueState(ticket) === 'draft') return null;
    return <span className="pchip pchip--none">{projectsKnown(snapshot, ticket) ? t.tickets.noProjectChip : t.tickets.projectsUnverified}</span>;
  }
  return (
    <>
      {list.map(({ project, status }) => (
        <Link key={project.id} to={paths.tickets(ticket.id, projectSlug(project))} className="pchip" title={t.tickets.openInProject(project.title)}>
          <StatusGlyph status={status} order={project.statuses} size={12} />
          <span className="pchip__project">{project.title}</span>
          <span className="pchip__status">{status || t.common.noStatus}</span>
        </Link>
      ))}
      {unlistedChips}
    </>
  );
}
