import type { ProjectRefs, ProjectTimeline } from '../../shared/work-projects';
import { daysBetween } from '../../shared/work-board';

/*
 * #458: pure helpers of the project tree (a parent page that holds its sub-projects like Notion sub-pages), the short
 * rail that shows where a project stands on its own dates, and the scroll a parent page gets back after Back.
 * No React, no request: tests/project-tree.test.ts checks them.
 */

export interface RailPoint { id: string; left: number; done: boolean; late: boolean; date: string }
export interface Rail {
  /** Dated milestones on the rail, left edge in percent (0–100). */
  points: RailPoint[];
  /** Today on the same rail (percent). */
  today: number;
  /** The project's end (`projectGoal.due`), when it has one (percent). */
  end: number | null;
  done: number;
  total: number;
  /** Planned milestones whose date is past. */
  late: number;
  /** The next planned milestone: the first dated today or later, else the first undated one. */
  next: { date: string | null; text: string } | null;
}

/**
 * A project's state on its own dates. The rail spans from the earliest of its first milestone and today to the latest
 * of its last milestone, its end and today; each milestone sits at its real date (no spreading: the rail is a picture
 * of time, too small for labels). Null when the plan has no milestone and no end.
 */
export function railOf(timeline: ProjectTimeline | undefined, today: string): Rail | null {
  if (!timeline) return null;
  const all = timeline.milestones;
  const dated = all.filter(m => m.date).sort((a, b) => a.date!.localeCompare(b.date!));
  if (!all.length && !timeline.end) return null;
  const days = [today, ...dated.map(m => m.date!), ...(timeline.end ? [timeline.end] : [])].sort();
  const start = days[0], finish = days[days.length - 1];
  const span = Math.max(1, daysBetween(start, finish));
  const at = (day: string) => Math.round((daysBetween(start, day) / span) * 1000) / 10;
  const planned = all.filter(m => m.state !== 'done');
  const upcoming = planned.filter(m => m.date && m.date >= today).sort((a, b) => a.date!.localeCompare(b.date!))[0] ?? planned.find(m => !m.date) ?? null;
  return {
    points: dated.map(m => ({ id: m.id, left: at(m.date!), done: m.state === 'done', late: m.state !== 'done' && m.date! < today, date: m.date! })),
    today: at(today),
    end: timeline.end ? at(timeline.end) : null,
    done: all.filter(m => m.state === 'done').length,
    total: all.length,
    late: planned.filter(m => m.date && m.date < today).length,
    next: upcoming ? { date: upcoming.date, text: upcoming.text } : null,
  };
}

/** How many references a project folds under its row, by kind. */
export const refCounts = (refs: ProjectRefs | undefined) => ({ pages: refs?.pages.length ?? 0, files: refs?.files.length ?? 0, urls: refs?.urls.length ?? 0 });
export const refTotal = (refs: ProjectRefs | undefined) => { const c = refCounts(refs); return c.pages + c.files + c.urls; };

/*
 * Back to the parent at the same place (acceptance: « the child's breadcrumb returns to the parent at the same scroll »).
 * A click on a sub-project keeps the parent's tab and scroll: in the parent's own history entry (the browser's Back finds
 * it there) and by slug for this browser tab (Back and the breadcrumb links ask for it). Any other way in opens at the top.
 */
type Place = { tab: string | null; top: number };
const places = new Map<string, Place>();
let wanted: string | null = null;
const KEY = 'mbProjectPlace';
export function keepPlace(slug: string, place: Place) {
  places.set(slug, place);
  try { window.history.replaceState({ ...(window.history.state ?? {}), [KEY]: { slug, ...place } }, ''); } catch { /* No history entry to mark. */ }
}
/** The next page for `slug` gets its kept place back (Back, a breadcrumb link). */
export const askPlace = (slug: string) => { wanted = slug; };
/**
 * The kept place of `slug` when Back or a breadcrumb asked for it, or when this history entry holds it (the browser's
 * Back); else null. It reads only (a render may run twice): `placeTaken` clears the request once the page is shown.
 */
export function peekPlace(slug: string): Place | null {
  if (wanted === slug && places.has(slug)) return places.get(slug)!;
  try {
    const kept = (window.history.state as Record<string, unknown> | null)?.[KEY] as (Place & { slug: string }) | undefined;
    if (kept?.slug === slug) return { tab: kept.tab ?? null, top: Number(kept.top) || 0 };
  } catch { /* No history. */ }
  return null;
}
export const placeTaken = () => { wanted = null; };
