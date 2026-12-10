import { useCallback, useMemo, useState } from 'react';
import { navigate, paths } from '../router';
import { DEFAULT_DIRECTION, readRosterFilters, readStoredOrdering, storeOrdering, writeRosterFilters, type RosterFilters, type RosterView, type StoredOrdering } from './roster';

export interface ChatQuery {
  filters: RosterFilters;
  /** The address query for these filters, kept on every link inside the view. */
  query: string;
  setFilters: (patch: Partial<RosterFilters>) => void;
  setView: (view: RosterView) => void;
  /**
   * The address of a chat with this query: the open main agent keeps its stable address (`/main-agents/:entryId`),
   * so a filter, an order or graph/list never moves it to a native ID that may advance; any other chat its own.
   */
  pathFor: (id: string | null, query: string) => string;
}

const withQueryString = (path: string, query: string) => `${path}${query && query !== '?' ? (query.startsWith('?') ? query : `?${query}`) : ''}`;

/**
 * Filters live in the address (a reload or a link keeps them); your last ordering is remembered on this device.
 * `mainAgentId`: the page is a main agent's, opened at its stable address on `selectedId`.
 */
export function useChatQuery(selectedId: string | null, query: string, mainAgentId: string | null = null): ChatQuery {
  const [stored, setStored] = useState<StoredOrdering | null>(readStoredOrdering);
  const filters = useMemo(() => readRosterFilters(query, stored), [query, stored]);
  const written = writeRosterFilters(filters);
  const pathFor = useCallback((id: string | null, next: string) => (
    mainAgentId && id !== null && id === selectedId ? withQueryString(paths.mainAgent(mainAgentId), next) : paths.agents(id, next)
  ), [mainAgentId, selectedId]);
  const setFilters = useCallback((patch: Partial<RosterFilters>) => {
    const next = { ...filters, ...patch };
    if (patch.sort && !patch.dir) next.dir = DEFAULT_DIRECTION[patch.sort];
    if (patch.sort !== undefined || patch.dir !== undefined || patch.group !== undefined) {
      const ordering = { sort: next.sort, dir: next.dir, group: next.group };
      storeOrdering(ordering);
      setStored(ordering);
    }
    navigate(pathFor(selectedId, writeRosterFilters(next)), { replace: true });
  }, [filters, selectedId, pathFor]);
  const setView = useCallback((view: RosterView) => {
    navigate(pathFor(selectedId, writeRosterFilters({ ...filters, view })));
  }, [filters, selectedId, pathFor]);
  return { filters, query: written, setFilters, setView, pathFor };
}

