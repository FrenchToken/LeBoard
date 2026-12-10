import { useEffect } from 'react';
import { useRoute } from '../router';

/*
 * #556: the last places he opened, for the palette's empty box. Per browser (localStorage), never sent anywhere.
 * A place is an address and a time, never a title: a title could be private, and this storage is read in any mode of
 * the same profile. The palette resolves the title at display time from its masked index, and shows only a place that
 * resolves to a visible item. An older version stored titles: they are dropped when the list is read.
 */

const KEY = 'mb.recentPlaces';
export const RECENT_LIMIT = 8;
const SETTLE_MS = 700;

export interface Place { path: string; at: number }

export function readPlaces(): Place[] {
  try {
    const raw = localStorage.getItem(KEY);
    const parsed: unknown = JSON.parse(raw ?? '[]');
    if (!Array.isArray(parsed)) return [];
    const places = parsed.filter((place): place is Place => !!place && typeof place.path === 'string' && typeof place.at === 'number')
      .map(place => ({ path: place.path, at: place.at })).slice(0, RECENT_LIMIT);
    // Clear a title stored by an older version.
    if (raw && /"title"/.test(raw)) localStorage.setItem(KEY, JSON.stringify(places));
    return places;
  } catch { return []; }
}

/** The list with `place` first and no other entry for the same address. */
export function withPlace(list: Place[], place: Place): Place[] {
  return [place, ...list.filter(item => item.path !== place.path)].slice(0, RECENT_LIMIT);
}

export function recordPlace(path: string) {
  try { localStorage.setItem(KEY, JSON.stringify(withPlace(readPlaces(), { path, at: Date.now() }))); } catch { /* Private window or blocked storage: no recent places. */ }
}

const skipped = (path: string) => path === '/' || path.startsWith('/api/');

/** Records each route he opens. An observer's screen records nothing. */
export function useRecordPlaces(observer: boolean) {
  const route = useRoute();
  useEffect(() => {
    if (observer) { readPlaces(); return; }
    if (skipped(location.pathname)) return;
    const path = `${location.pathname}${location.search}`;
    const timer = window.setTimeout(() => recordPlace(path), SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, [route, observer]);
}
