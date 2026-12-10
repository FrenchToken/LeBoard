import type { CalendarEvent } from '../../shared/calendar';
import type { LeftItem } from '../../shared/today-left';
import { workItemId } from '../../shared/work-items';
import { parisDayOf } from '../../shared/work-board';
import { hasDueTime } from './todayStrip';

 

export interface RowTime { at: string; from: 'due' | 'block'; eventId: string | null }

/** The Work item id a Board link opens, or null: `/work/item/<key>`, or any Board path with `?item=<key>`. */
export function linkedItemId(link: string | null | undefined): string | null {
  if (!link) return null;
  let url: URL;
  try { url = new URL(link, 'http://board.local'); } catch { return null; }
  if (url.origin !== 'http://board.local' && !/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(url.origin)) return null;
  const path = /^\/work\/item\/([^/]+)\/?$/.exec(url.pathname);
  let key: string | null = null;
  try { key = path ? decodeURIComponent(path[1]) : url.searchParams.get('item'); } catch { return null; }
  return key ? workItemId(key) : null;
}

/** The first timed block of `day` whose link opens item `id`. */
export function blockFor(id: string | null | undefined, events: readonly CalendarEvent[], day: string): CalendarEvent | null {
  if (!id) return null;
  return [...events].filter(event => !event.allDay && event.state !== 'dropped' && parisDayOf(event.start) === day && linkedItemId(event.link) === id)
    .sort((a, b) => a.start.localeCompare(b.start))[0] ?? null;
}

/** The time a row shows in its left column on `day`, or null (the column stays, empty). */
export function rowTime(item: LeftItem, events: readonly CalendarEvent[], day: string): RowTime | null {
  if (item.kind === 'todo') {
    const block = blockFor(item.row.id, events, day);
    if (block) return { at: block.start, from: 'block', eventId: block.id };
    const due = item.row.due;
    return hasDueTime(due) && parisDayOf(due) === day ? { at: due, from: 'due', eventId: null } : null;
  }
  const block = blockFor(item.now.taskId, events, day);
  return block ? { at: block.start, from: 'block', eventId: block.id } : null;
}
