import type { CalendarEvent } from '../../shared/calendar';
import { sortLeft, type LeftItem } from '../../shared/today-left';
import { isLate, parisDayOf } from '../../shared/work-board';
import { titleWithoutTime } from './todayPage';
import { rowTime } from './todayRowTime';

/*
 * #478 part 2 (owner's choice on the card of 19 Nov: « One list in time order »): Today is one list of the day.
 * Calendar blocks, his to-dos and the NOWs of his projects are one kind of row, with the time on the left.
 * - A step that is a block and a to-do or a NOW is ONE row: the block's link opens the item (part 1's rule,
 *   lib/todayRowTime), or the to-do's own time is the block's start and the titles match.
 * - #477 point 4: a Coach item of `today.json` and a calendar event with the same start and a matching title are one row.
 * - A row whose time passed and that holds nothing of his to do (a block alone) goes under « Earlier ».
 * - A to-do or a NOW with no time, due today or late, is under « Today, no time ». Late by 7 days or more is folded.
 * - Everything for another day (or with no date) is one count, « Later », that opens Work: Today = this day.
 * Only the inputs decide; nothing is guessed from words except the title match of two copies at the same minute.
 */

export interface DayRow {
  /** Stable across a tick and a reload: the item's id, else the block's id. */
  key: string;
  /** The to-do or the NOW of this row; null for a calendar block alone. */
  item: LeftItem | null;
  /** The calendar block of this row. */
  event: CalendarEvent | null;
  /** Other copies of the same block (#477 point 4): their notes and link count when the block has none. */
  twins: CalendarEvent[];
  /** The row's time (ISO), its end, and where the time comes from. Null for an untimed row. */
  at: string | null;
  end: string | null;
  from: 'due' | 'block' | 'event' | null;
  done: boolean;
  /** A block alone whose end passed: folded under « Earlier ». */
  earlier: boolean;
  /** His to-do or NOW whose time passed and that is still open. */
  late: boolean;
  /** A to-do late by 7 days or more: under its own fold in « Today, no time ». */
  older: boolean;
}

export interface LaterGroup { day: string | null; count: number }
export interface DayModel {
  timed: DayRow[];
  untimed: DayRow[];
  later: { total: number; groups: LaterGroup[] };
}

export interface DayInput {
  /** « What's left » (`/api/today/left`): his open to-dos and his NOWs. */
  items: readonly LeftItem[];
  /** His to-dos done today that are no longer in `items`: they stay in place, struck. */
  done?: readonly LeftItem[];
  /** The day's calendar events (`/api/today`). Routines are not rows. */
  events: readonly CalendarEvent[];
  day: string;
  now: string | Date;
  /** Keys he set aside for today (« Not today »): an item id or a block id. */
  hidden?: ReadonlySet<string>;
}

/** Letters and digits only, no accents, no time: « Synthetic review block (30 min) » reads « synthetic review block ». */
export const titleKey = (title: string) => titleWithoutTime(title).normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
  .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
/** Two titles name the same step: equal, or one holds the other when the shorter has at least 6 characters. */
export function sameTitle(a: string, b: string): boolean {
  const x = titleKey(a), y = titleKey(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  return short.length >= 6 && long.includes(short);
}

const isRoutine = (event: CalendarEvent) => !!event.routine || event.source === 'routine';
const isCoachItem = (event: CalendarEvent) => event.source === 'coach' || event.id.startsWith('coach:');
const titleOf = (item: LeftItem) => item.kind === 'todo' ? item.row.title : item.now.text;
const itemDone = (item: LeftItem) => item.kind === 'todo' ? item.row.state === 'done' : item.now.taskState === 'done';
const ms = (at: string) => Date.parse(at);

/** The block's notes and link, from its first copy that has them. */
export function blockDetail(row: Pick<DayRow, 'event' | 'twins'>): { detail: string | null; link: string | null } {
  const copies = [row.event, ...row.twins].filter((event): event is CalendarEvent => !!event);
  return { detail: copies.find(event => event.detail?.trim())?.detail ?? null, link: copies.find(event => event.link)?.link ?? null };
}

/** The minutes of a block, or the NOW's own estimate. */
export function rowMinutes(row: Pick<DayRow, 'at' | 'end' | 'item'>): number | null {
  if (row.at && row.end) {
    const span = Math.round((ms(row.end) - ms(row.at)) / 60_000);
    if (span > 0 && span <= 24 * 60) return span;
  }
  return row.item?.kind === 'now' ? row.item.now.minutes ?? null : null;
}

export function dayModel({ items, done = [], events, day, now, hidden = new Set() }: DayInput): DayModel {
  const at = new Date(now), nowMs = at.getTime();
  const live = events.filter(event => !isRoutine(event) && event.state !== 'dropped' && event.state !== 'proposed');
  // 1. The day's blocks; copies at the same minute with a matching title are one block. The calendar's copy leads (its
  //    notes come from the Mac calendar); the Coach's item adds its notes and link when the copy has none.
  const timedEvents = live.filter(event => !event.allDay && parisDayOf(event.start) === day)
    .sort((a, b) => ms(a.start) - ms(b.start) || Number(isCoachItem(a)) - Number(isCoachItem(b)) || a.id.localeCompare(b.id));
  const blocks: { event: CalendarEvent; twins: CalendarEvent[]; item: LeftItem | null }[] = [];
  const blockOf = new Map<string, (typeof blocks)[number]>();
  for (const event of timedEvents) {
    const same = blocks.find(block => ms(block.event.start) === ms(event.start) && sameTitle(block.event.title, event.title));
    if (same) { same.twins.push(event); blockOf.set(event.id, same); continue; }
    const block = { event, twins: [], item: null };
    blocks.push(block); blockOf.set(event.id, block);
  }

  // 2. Each item finds its time: a block linked to it (that block's row), else its own time (one row with a block at the
  //    same minute and a matching title), else no time.
  const rows: DayRow[] = [];
  const untimed: DayRow[] = [];
  const later: LeftItem[] = [];
  const seen = new Set<string>();
  const row = (item: LeftItem | null, event: CalendarEvent | null, twins: CalendarEvent[], time: { at: string; end: string | null; from: DayRow['from'] } | null): DayRow => {
    const finished = item ? itemDone(item) : event?.state === 'done';
    const endMs = time ? ms(time.end ?? time.at) : NaN;
    const lateDays = item?.kind === 'todo' && item.row.due && !finished && isLate(item.row.due, at)
      ? Math.floor((ms(`${day}T12:00:00Z`) - ms(`${parisDayOf(item.row.due)}T12:00:00Z`)) / 86_400_000) : 0;
    return { key: item?.id ?? event!.id, item, event, twins, at: time?.at ?? null, end: time?.end ?? null, from: time?.from ?? null, done: finished,
      earlier: !item && !!time && endMs <= nowMs, late: !!item && !finished && !!time && endMs < nowMs, older: lateDays >= 7 };
  };
  for (const item of [...items, ...done]) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    const time = rowTime(item, timedEvents, day);
    if (time?.from === 'block') {
      const block = blockOf.get(time.eventId!);
      if (block && !block.item) { block.item = item; continue; }
      const event = block?.event ?? null;
      rows.push(row(item, null, [], { at: time.at, end: event?.end ?? null, from: 'block' }));
      continue;
    }
    if (time?.from === 'due') {
      const block = blocks.find(block => !block.item && ms(block.event.start) === ms(time.at) && sameTitle(block.event.title, titleOf(item)));
      if (block) { block.item = item; continue; }
      rows.push(row(item, null, [], { at: time.at, end: null, from: 'due' }));
      continue;
    }
    if (ofToday(item, day, at)) untimed.push(row(item, null, [], null));
    else later.push(item);
  }
  for (const block of blocks) rows.push(row(block.item, block.event, block.twins, {
    at: block.event.start, end: block.event.end, from: block.item ? 'block' : 'event' }));
  // An all-day block of today has no time: it is with the untimed rows, first.
  const allDay = live.filter(event => event.allDay && event.start.slice(0, 10) === day).map(event => row(null, event, [], null));

  const shown = (value: DayRow) => !hidden.has(value.key) && !(value.event && hidden.has(value.event.id));
  // A to-do set aside today that is now due another day (or has no date) counts in Later, even with a block today.
  for (const value of [...rows, ...untimed]) {
    const item = value.item;
    if (!shown(value) && item?.kind === 'todo' && item.row.state !== 'done' && (!item.row.due || parisDayOf(item.row.due) > day)) later.push(item);
  }
  const timed = rows.filter(shown).sort((a, b) => ms(a.at!) - ms(b.at!) || (a.end ? ms(a.end) : 0) - (b.end ? ms(b.end) : 0) || a.key.localeCompare(b.key));
  // No time: #449's importance order (late first, then started, due today and the main project's NOW, the other NOWs by
  // goal date: shared/today-left `sortLeft`). A to-do done today takes the rank of a to-do due today.
  const byItem = new Map(untimed.map(value => [value.item!, value]));
  const ranked = sortLeft(untimed.map(value => value.done && value.item!.rank > 2 ? { ...value.item!, rank: 2 } as LeftItem : value.item!));
  const sortedUntimed = [...allDay, ...ranked.map(item => byItem.get(item) ?? untimed.find(value => value.key === item.id)!)].filter(shown);

  const counts = new Map<string | null, number>();
  // « Not today » hides a row of today only: a to-do it moved to tomorrow is counted in Later at once.
  for (const item of later) {
    const key = item.kind === 'todo' && item.row.due ? parisDayOf(item.row.due) : null;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const groups = [...counts].map(([key, count]) => ({ day: key, count }))
    .sort((a, b) => Number(a.day === null) - Number(b.day === null) || (a.day ?? '').localeCompare(b.day ?? ''));
  return { timed, untimed: sortedUntimed, later: { total: groups.reduce((sum, group) => sum + group.count, 0), groups } };
}

/**
 * A row of today with no time: a NOW (the step of today), a to-do due today or late, a deadline he set for today, a
 * to-do he started, or a to-do he did today. Anything else is for another day.
 */
function ofToday(item: LeftItem, day: string, now: Date): boolean {
  if (item.kind === 'now') return true;
  const { row } = item;
  if (item.deadline || row.state === 'in-progress') return true;
  if (row.state === 'done') return !!row.doneAt && parisDayOf(row.doneAt) === day;
  return !!row.due && (parisDayOf(row.due) <= day || isLate(row.due, now));
}
