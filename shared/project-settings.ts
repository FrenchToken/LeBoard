import { boardSettings, type BoardProject } from './board-settings';

const matches = (patterns: string[] | undefined, value: string) => patterns?.some(pattern => new RegExp(pattern, 'i').test(value)) ?? false;

/** Match a configured root and its descendants, never a sibling with the same prefix. */
export function projectForPaths(paths: (string | null | undefined)[], canvas = false): BoardProject | null {
  return boardSettings().projects?.find(project => paths.some(path => path && (project.paths?.some(root => path === root || path.startsWith(root.replace(/\/$/, '') + '/'))
    || matches(canvas ? project.canvasPathPatterns ?? project.pathPatterns : project.pathPatterns, path)))) ?? null;
}
export const projectForPath = (path: string | null | undefined): BoardProject | null => projectForPaths([path]);

/** Short ticket refs match only an unambiguous configured repository name. */
export function projectForRepository(repository: string | null | undefined, patterns = false): BoardProject | null {
  if (!repository) return null;
  const name = repository.toLowerCase();
  const projects = boardSettings().projects ?? [];
  if (patterns) return projects.find(project => project.repositories?.some(repo => repo.toLowerCase() === name) || matches(project.repositoryPatterns, name)) ?? null;
  const found = projects.filter(project => project.repositories?.some(repo => repo.toLowerCase() === name || !name.includes('/') && repo.split('/').pop()?.toLowerCase() === name));
  return found.length === 1 ? found[0] : null;
}

export function projectForLink(id: string): { project: string; topics: string[] } | null {
  for (const project of boardSettings().projects ?? []) {
    const link = project.links?.find(link => matches([link.pattern], id));
    if (link || project.id.toLowerCase() === id.toLowerCase() || project.repositories?.some(repo => repo.toLowerCase() === id.toLowerCase())) {
      return { project: project.id, topics: link?.topics ?? [] };
    }
  }
  return null;
}

export const projectOrder = () => [...(boardSettings().projects ?? []).map(project => project.id), 'other'];
export const repositoryLabel = (repository: string) => projectForRepository(repository)?.shortLabel ?? repository;
export const noteOwnerProject = (owner: string) => boardSettings().projects?.find(project => project.noteOwner === owner);
export function noteOwnerName(owner: string, language: 'en' | 'fr' = 'en'): string {
  const project = noteOwnerProject(owner);
  return project?.noteOwnerNames?.[language] ?? (owner === 'learning' ? language === 'fr' ? 'au Tuteur' : 'the Tutor'
    : owner === 'board' ? language === 'fr' ? 'au responsable du Board' : 'the Board manager'
      : language === 'fr' ? `au responsable de ${project?.label ?? owner}` : `the ${project?.label ?? owner} manager`);
}
export const isProjectManager = (name: string, owner: string) => noteOwnerProject(owner)?.managerNames?.some(value => value.toLowerCase() === name.trim().toLowerCase()) ?? false;
