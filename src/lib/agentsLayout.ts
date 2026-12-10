import { useCallback, useMemo, useRef, useState } from 'react';
import { api } from '../api';
import { ApiFailure } from '../api';
import { useResource } from './hooks';
import { isObserver } from './uiTelemetry';
import { defaultLayout, layoutToSave, mergeLayout, sameLayout, type AgentsLayout, type LayoutTile } from '../../shared/agents-layout';

/**
 * The tiles of the Agents home: the saved layout merged with the agents present now.
 * A change shows at once and is then saved with the version it was based on. A refused save takes the Board's layout.
 */
export function useAgentsLayout(present: readonly string[]) {
  const saved = useResource('agents-layout', (_key, signal) => api.agentsLayout(signal));
  const [local, setLocal] = useState<AgentsLayout | null>(null);
  const [error, setError] = useState<'changed' | 'failed' | null>(null);
  const current = local && (!saved.data || local.version >= saved.data.version) ? local : saved.data;
  const presentKey = present.join('\n');
  const tiles = useMemo(() => mergeLayout(current?.tiles ?? null, present), [current, presentKey]);
  const busy = useRef(false);
  const save = useCallback(async (next: LayoutTile[]) => {
    if (isObserver() || busy.current) return;
    const base = current ?? { version: 0, tiles: [], updatedAt: null };
    const tilesToSave = layoutToSave(next, base.tiles.length ? base.tiles : null);
    // Show it now; the version only moves when the Board accepts it.
    setLocal({ ...base, tiles: tilesToSave }); setError(null); busy.current = true;
    try { setLocal(await api.saveAgentsLayout({ expectedVersion: base.version, tiles: tilesToSave })); }
    catch (failure) {
      setLocal(null); setError(failure instanceof ApiFailure && failure.status === 409 ? 'changed' : 'failed');
      saved.reload();
    } finally { busy.current = false; }
  }, [current, saved]);
  const reset = useCallback(() => save(defaultLayout(present)), [save, presentKey]);
  const isDefault = sameLayout(tiles, defaultLayout(present));
  return { tiles, save, reset, isDefault, error, loaded: saved.data !== null || saved.error !== null };
}
