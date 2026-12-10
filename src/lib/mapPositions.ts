import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiFailure } from '../api';
import { useResource } from './hooks';
import { isObserver } from './uiTelemetry';
import type { MapPoint, MapPositions } from '../../shared/agents-layout';

type Update = (positions: Readonly<Record<string, MapPoint>>) => Record<string, MapPoint>;
const EMPTY: MapPositions = { version: 0, positions: {}, updatedAt: null };

/**
 * Where the owner placed things on the Agents Map (#220), one set per Board. A move shows at once and is saved in order,
 * each with the version it was based on. A refused save (another browser moved something) reads the Board's set and applies the move again once.
 */
export function useMapPositions() {
  const saved = useResource('agents-map-positions', (_key, signal) => api.mapPositions(signal));
  const confirmed = useRef<MapPositions | null>(null), pending = useRef<Update[]>([]), chain = useRef<Promise<void>>(Promise.resolve());
  const [shown, setShown] = useState<MapPositions | null>(null), [failed, setFailed] = useState(false);
  const refresh = () => { const base = confirmed.current ?? EMPTY; setShown({ ...base, positions: pending.current.reduce((positions, update) => update(positions), base.positions) }); };
  useEffect(() => {
    if (!saved.data || pending.current.length || (confirmed.current && confirmed.current.version > saved.data.version)) return;
    confirmed.current = saved.data; refresh();
  }, [saved.data]);
  const save = useCallback((update: Update) => {
    if (isObserver()) return;
    pending.current.push(update); setFailed(false); refresh();
    chain.current = chain.current.then(async () => {
      try {
        for (let attempt = 0; attempt < 2; attempt++) {
          const base = confirmed.current ?? EMPTY;
          try { confirmed.current = await api.saveMapPositions({ expectedVersion: base.version, positions: update(base.positions) }); return; }
          catch (failure) {
            if (attempt === 0 && failure instanceof ApiFailure && failure.status === 409) { confirmed.current = await api.mapPositions(); continue; }
            throw failure;
          }
        }
      } catch { setFailed(true); }
      finally { pending.current = pending.current.filter(item => item !== update); refresh(); }
    });
  }, []);
  return { positions: (shown ?? saved.data ?? EMPTY).positions, save, failed, loaded: saved.data !== null || saved.error !== null };
}
