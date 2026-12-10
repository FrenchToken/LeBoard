import type { BoardRequest } from '../../shared/work-board';
import { AREA_IDS, CONFIG_PROJECT, TO_SORT, inArea, projectArea, todoArea, type AreaFilter, type AreaId, type AreaSources } from '../../shared/work-areas';
import { projectForRepository } from '../../shared/project-settings';
import { boardSettings } from '../../shared/board-settings';
import type { BoardEntry } from './ticketBoard';
import type { WorkTicket } from '../../shared/work';
import { agentLabel } from '../../shared/work-areas';

/*
 * Work page areas and project chips (#209). A ticket's Work project: its GitHub project, else its local project,
 * else the configured project of its repository (`config:<id>`), else none ("No project").
 */
export const AREA_FILTERS: AreaFilter[] = ['all', ...AREA_IDS, TO_SORT];
export const NO_WORK_PROJECT = 'none';

export function areaSources(saved: Record<string, AreaId | null> | undefined): AreaSources {
  return { saved: saved ?? {}, config: boardSettings().projects ?? [] };
}

type ProjectedEntry = Pick<BoardEntry, 'projectId' | 'ticket'> & { project?: BoardEntry['project'] };

/**
 * The Board's own GitHub project (`mirror`, config `github.project`) holds the repository's tickets for their statuses.
 * It is not a Work project of its own: its tickets keep their repository's configured project, with its area.
 */
export function workProjectOf(entry: ProjectedEntry): string | null {
  const config = projectForRepository(entry.ticket.repository ?? null);
  if (entry.projectId && !(entry.project?.mirror && config)) return entry.projectId;
  return config ? CONFIG_PROJECT + config.id : null;
}

/**
 * The fields of a Work card that the privacy rule reads: the ticket and the project name it shows. The project's GitHub
 * URL (`github.com/users/<owner>/projects/<n>`) is never shown, so it never masks a card.
 */
export const entryPrivacyFields = (entry: Pick<BoardEntry, 'ticket' | 'project'>): unknown[] => [entry.ticket, entry.project?.title ?? null];

/** A configured project's display name. */
export function configProjectTitle(id: string): string | null {
  if (!id.startsWith(CONFIG_PROJECT)) return null;
  const project = boardSettings().projects?.find(item => CONFIG_PROJECT + item.id === id);
  return project ? project.label ?? project.id : null;
}

export const entryArea = (entry: ProjectedEntry, sources: AreaSources) => projectArea(workProjectOf(entry), sources);
export const requestArea = (row: Pick<BoardRequest, 'projectId' | 'area' | 'domain'>, sources: AreaSources) => todoArea(row, sources);
export const entryInArea = (entry: ProjectedEntry, filter: AreaFilter, sources: AreaSources) => inArea(entryArea(entry, sources), filter);
export const requestInArea = (row: Pick<BoardRequest, 'projectId' | 'area' | 'domain'>, filter: AreaFilter, sources: AreaSources) => inArea(requestArea(row, sources), filter);

/**
 * One row per item (#209). A To-dos row that stands for a ticket a list already shows (a local task) is left out, and
 * several agent requests on one ticket show once, on that ticket, with their number in `requests`.
 */
export function withoutTicketTwins(rows: BoardRequest[], ticketIds: Set<string>): { rows: BoardRequest[]; requests: Map<string, number> } {
  const first = new Map<string, BoardRequest>(), requests = new Map<string, number>(), kept: BoardRequest[] = [];
  for (const row of rows) {
    if (ticketIds.has(row.id)) continue;
    if (row.kind === 'agent' && row.ticket) {
      const key = row.ticket.id, held = first.get(key);
      if (held) { requests.set(held.id, (requests.get(held.id) ?? 1) + 1); continue; }
      first.set(key, row);
    }
    kept.push(row);
  }
  return { rows: kept, requests };
}

/** Done items stay out of the default list; "Show done" brings them back. */
export const visibleByDone = <T,>(items: T[], isDone: (item: T) => boolean, showDone: boolean) => (showDone ? items : items.filter(item => !isDone(item)));

/** Groups of list rows: private rows are counted, never rendered (one bounded row per group). */
export function splitPrivate<T>(items: T[], isPrivate: (item: T) => boolean): { shown: T[]; hidden: number } {
  const shown: T[] = [];
  let hidden = 0;
  for (const item of items) if (isPrivate(item)) hidden++; else shown.push(item);
  return { shown, hidden };
}

/** The owner cell of a List row: the lead agent's readable name (never an id), "+N" for more, else ended or none. */
export function ticketOwner(work: WorkTicket | undefined, ended: (n: number) => string, none = '—', nameOf?: (sessionId: string) => string | null): string {
  const active = work ? [...work.agents, ...(work.returned ?? [])] : [];
  const known = active.length ? nameOf?.(active[0].sessionId) : null;
  const name = known && !/ conversation$/.test(agentLabel(known, active[0].provider)) ? agentLabel(known, active[0].provider) : active.length ? agentLabel(active[0].name, active[0].provider) : '';
  if (active.length) return `${name}${active.length > 1 ? ` +${active.length - 1}` : ''}`;
  return work?.endedAgents.length ? ended(work.endedAgents.length) : none;
}
/** A To-dos or List row's owner: its readable name, never an id. */
export const requestOwner = (owner: { id: string; name: string } | null, fallback: string) =>
  owner ? agentLabel(owner.name, owner.id.startsWith('codex:') ? 'codex' : owner.id.startsWith('claude:') ? 'claude' : 'other') : fallback;
