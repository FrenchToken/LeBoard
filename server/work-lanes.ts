import { workColumn } from '../shared/work-projects';

/**
 * The Status of a project that means one Board lane, by meaning, not by name: 'En cours' in a French
 * project, 'In progress' in the La Régie work project. Null when no Status or several Statuses mean it.
 */
export function laneStatus(statuses: string[], column: 'backlog' | 'todo' | 'active' | 'review' | 'done'): string | null {
  const found = statuses.filter(status => workColumn(status) === column);
  return found.length === 1 ? found[0] : null;
}
/** True when the item status is in one of these lanes. An item without a status ('Sans statut') is never in a lane. */
export function inLanes(status: string, columns: string[]): boolean {
  return status !== 'Sans statut' && columns.includes(workColumn(status));
}
