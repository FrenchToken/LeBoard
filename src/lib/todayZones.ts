import type { TodaySnapshot } from '../../shared/today';

/** Keep this visit's changes visible after its timestamp is saved, including after answering a card. */
export function mergeTodaySnapshot(previous: TodaySnapshot | null, next: TodaySnapshot): TodaySnapshot {
  if (!previous) return next;
  const changes = new Map(previous.sinceLastVisit.map(change => [change.id, change]));
  for (const change of next.sinceLastVisit) changes.set(change.id, change);
  return { ...next, lastVisitAt: previous.lastVisitAt, sinceLastVisit: [...changes.values()]
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || a.id.localeCompare(b.id)).slice(0, 8) };
}
