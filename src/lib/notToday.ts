import { useCallback, useState } from 'react';
import { isObserver } from './uiTelemetry';

 

export const NOT_TODAY_KEY = 'mb.today.notToday';
type Store = Pick<Storage, 'getItem' | 'setItem'>;

/** The keys set aside on `day`; a list kept for another day reads as empty. Storage that throws reads as empty. */
export function readNotToday(storage: Store | null | undefined, day: string): Set<string> {
  if (!storage) return new Set();
  try {
    const value = JSON.parse(storage.getItem(NOT_TODAY_KEY) ?? 'null') as { day?: unknown; keys?: unknown } | null;
    return value?.day === day && Array.isArray(value.keys) ? new Set(value.keys.filter((key): key is string => typeof key === 'string').slice(0, 500)) : new Set();
  } catch { return new Set(); }
}

export function writeNotToday(storage: Store | null | undefined, day: string, keys: ReadonlySet<string>): void {
  if (!storage) return;
  try { storage.setItem(NOT_TODAY_KEY, JSON.stringify({ day, keys: [...keys].slice(0, 500) })); } catch { /* Kept for this page only. */ }
}

const local = () => { try { return typeof localStorage === 'undefined' ? null : localStorage; } catch { return null; } };

/** The set for `day`, and `add` / `remove` (Undo). An observer's choice lasts for the page only. */
export function useNotToday(day: string): { hidden: ReadonlySet<string>; add: (keys: string[]) => void; remove: (keys: string[]) => void } {
  const [state, setState] = useState(() => ({ day, keys: readNotToday(local(), day) }));
  const hidden = state.day === day ? state.keys : readNotToday(local(), day);
  const change = useCallback((keys: string[], on: boolean) => setState(current => {
    const base = current.day === day ? current.keys : readNotToday(local(), day);
    const next = new Set(base);
    for (const key of keys) if (on) next.add(key); else next.delete(key);
    if (!isObserver()) writeNotToday(local(), day, next);
    return { day, keys: next };
  }), [day]);
  return { hidden, add: useCallback((keys: string[]) => change(keys, true), [change]), remove: useCallback((keys: string[]) => change(keys, false), [change]) };
}
