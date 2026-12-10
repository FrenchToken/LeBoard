import type { PlanCourse, PlanMilestone, PlanResource, PlanTrain, UsedIn } from '../../shared/project-plan';
import { daysBetween, parisDayOf, type BoardRequest } from '../../shared/work-board';
import { paths } from '../router';

/*
 * #275: pure helpers of the six sections (goal of the week, NOW, Waiting for you, Since yesterday, Plan, Resources).
 * No React, no request: the page and Today's cards share them, and tests/plan-page.test.ts checks them.
 */

/** Days from today to the due day: 0 today, negative when past. */
export const daysLeft = (due: string, today: string) => daysBetween(today, due);

const MIN_GAP = 20;
/**
 * #450: one dated step of a timeline: a plan milestone on a project page, or a stage of a ticket (a to-do with its due
 * day or the day it was done). `goal` marks the step that proves the goal.
 */
export type TimelineItem = Pick<PlanMilestone, 'id' | 'date' | 'text' | 'state' | 'goal'>;
export interface TimelinePoint {
  id: string;
  date: string | null;
  text: string;
  /** Left edge in percent of the rail. */
  left: number;
  goal: boolean;
  done: boolean;
  today: boolean;
  past: boolean;
}

/**
 * Milestones on one rail, by date. #450: today is always on the rail, at its date: first when the first milestone is
 * later, between two milestones, or last when every milestone is past. A milestone dated today is today's point (no
 * second point). An undated milestone ("then") sits at the end, after a dashed stretch. Two dates never share a spot:
 * at least 20 % apart when they fit.
 */
export function timeline(milestones: TimelineItem[], today: string): { points: TimelinePoint[]; dashedFrom: number | null } {
  const dated = milestones.filter(m => m.date).sort((a, b) => a.date!.localeCompare(b.date!));
  const later = milestones.filter(m => !m.date);
  const start = dated[0]?.date && dated[0].date < today ? dated[0].date : today;
  const last = dated.length ? dated[dated.length - 1].date! : today;
  const end = last > today ? last : today;
  const usable = later.length ? 70 : 100;
  const span = Math.max(1, daysBetween(start, end));
  const points: TimelinePoint[] = dated.map(m => ({ id: m.id, date: m.date, text: m.text, left: (daysBetween(start, m.date!) / span) * usable,
    goal: !!m.goal, done: m.state === 'done', today: m.date === today, past: m.date! < today }));
  if (!dated.some(m => m.date === today)) {
    const at = points.findIndex(point => point.date! > today);
    points.splice(at < 0 ? points.length : at, 0, { id: 'today', date: today, text: '', left: (daysBetween(start, today) / span) * usable, goal: false, done: false, today: true, past: false });
  }
  // Keep labels apart (a label is about a fifth of the rail): push each point right of the one before, then pull the
  // rail back inside 0–usable.
  const gap = Math.min(MIN_GAP, usable / Math.max(1, points.length - 1));
  for (let i = 1; i < points.length; i++) points[i].left = Math.max(points[i].left, points[i - 1].left + gap);
  const right = points.length ? points[points.length - 1].left : 0;
  if (right > usable) for (const point of points) point.left = (point.left * usable) / right;
  later.forEach((m, i) => points.push({ id: m.id, date: null, text: m.text, left: usable + ((100 - usable) * (i + 1)) / later.length,
    goal: !!m.goal, done: m.state === 'done', today: false, past: false }));
  return { points, dashedFrom: later.length ? usable : null };
}

/**
 * #450: a ticket's stages for the timeline: each to-do on the Paris day it was done, or on its due day (a due may carry
 * a time: it is read as its Paris day), or "then" without either.
 */
export function ticketStages(rows: Pick<BoardRequest, 'id' | 'title' | 'state' | 'doneAt' | 'due'>[]): TimelineItem[] {
  return rows.map(row => ({ id: row.id, text: row.title, state: row.state === 'done' ? 'done' : 'planned',
    date: row.state === 'done' && row.doneAt ? parisDayOf(row.doneAt) : row.due ? parisDayOf(row.due) : null }));
}

/** A label to place by its point: `x` is the point on the rail, `w` the label's own width (px). */
export interface LabelBox { x: number; w: number }
export interface PlacedLabel { left: number; lane: number; align: 'start' | 'center' | 'end' }

/**
 * #349: the width each label may use, in px: half the room to each neighbour (less a gap), or to the rail's end, held
 * between 110 and 170. Labels that get their room sit on one row; a label held at 110 px may need a second row.
 */
export function labelRoom(xs: number[], width: number, gap = 14): number[] {
  return xs.map((x, i) => {
    const left = i > 0 ? Math.min(x, (x - xs[i - 1] - gap) / 2) : x;
    const right = i < xs.length - 1 ? Math.min(width - x, (xs[i + 1] - x - gap) / 2) : width - x;
    return Math.round(Math.max(110, Math.min(170, left + right)));
  });
}

/**
 * #349: labels of close points never cover each other. A label sits under its point: centred, or starting or ending at
 * the point, and always inside the rail. A label that would touch a label of the same lane goes to the next lane (a
 * second row, then a third), with a leader line from its point. A spot is refused when it would cover the leader line
 * of a point in a deeper lane, or when its own leader line would cross a label of a lane above it, so lines never run
 * through text. A spot that leaves the next point's line free is preferred. When nothing fits, the first lane free of
 * labels is used: text never overlaps, a line may.
 */
export function placeLabels(items: LabelBox[], width: number, gap = 14): PlacedLabel[] {
  const placed: (PlacedLabel & { x: number; w: number })[] = [];
  const covers = (x: number, left: number, w: number) => x > left - 6 && x < left + w + 6;
  items.forEach((item, i) => {
    const w = Math.min(item.w, width);
    const clamp = (left: number) => Math.max(0, Math.min(width - w, left));
    const spots = [clamp(item.x - w / 2), clamp(item.x - 6), clamp(item.x + 6 - w)];
    const next = items[i + 1]?.x;
    const fits = (lane: number, left: number, soft: boolean) =>
      placed.every(p => p.lane !== lane || left >= p.left + p.w + gap || left + w + gap <= p.left)
      && placed.every(p => (p.lane > lane ? !covers(p.x, left, w) : p.lane < lane ? !covers(item.x, p.left, p.w) : true))
      && (!soft || next === undefined || !covers(next, left, w));
    const deepest = placed.reduce((max, p) => Math.max(max, p.lane), -1) + 1;
    let spot: { lane: number; left: number } | null = null;
    for (const soft of [true, false]) {
      for (let lane = 0; lane <= deepest && !spot; lane++) for (const left of spots) if (!spot && fits(lane, left, soft)) spot = { lane, left };
      if (spot) break;
    }
    if (!spot) {
      let lane = 0;
      while (!placed.every(p => p.lane !== lane || spots[0] >= p.left + p.w + gap || spots[0] + w + gap <= p.left)) lane++;
      spot = { lane, left: spots[0] };
    }
    const centred = item.x - w / 2;
    const align: PlacedLabel['align'] = spot.left > centred + 0.5 ? 'start' : spot.left < centred - 0.5 ? 'end' : 'center';
    placed.push({ ...spot, align, x: item.x, w });
  });
  return placed.map(({ left, lane, align }) => ({ left, lane, align }));
}

/** "Rubric grading → Evals · Evaluation lectures": one row per part of the project. */
export function trainRows(trains: PlanTrain[]): { via: string; targets: PlanTrain[] }[] {
  const rows: { via: string; targets: PlanTrain[] }[] = [];
  for (const train of trains) {
    const row = rows.find(item => item.via === train.via);
    if (row) row.targets.push(train);
    else rows.push({ via: train.via, targets: [train] });
  }
  return rows;
}

const external = (ref: string) => /^https?:\/\//.test(ref);
/** Where a train opens: a skill on Learn, a topic in Learn's Topics, a Board course, or the course's site. */
export function trainHref(train: Pick<PlanTrain, 'kind' | 'ref'>): { href: string; external: boolean } {
  if (external(train.ref)) return { href: train.ref, external: true };
  if (train.kind === 'skill') return { href: paths.progres(train.ref), external: false };
  if (train.kind === 'concept') return { href: paths.savoir(train.ref), external: false };
  return { href: paths.courses(train.ref), external: false };
}
export function courseHref(course: Pick<PlanCourse, 'ref'>): { href: string; external: boolean } | null {
  if (!course.ref) return null;
  return external(course.ref) ? { href: course.ref, external: true } : { href: paths.courses(course.ref), external: false };
}
/** A resource's link, or null for a local file (shown with Copy path). */
export function resourceHref(resource: Pick<PlanResource, 'kind' | 'ref'>): { href: string; external: boolean } | null {
  if (external(resource.ref)) return { href: resource.ref, external: true };
  if (resource.kind === 'page') return { href: resource.ref.startsWith('artifact:') ? paths.library(resource.ref.slice(9)) : paths.artifacts(resource.ref), external: false };
  if (resource.kind === 'course') return { href: paths.courses(resource.ref), external: false };
  return null;
}

/** The projects that train a skill, a topic or a course, for Learning's "Used in". */
export function usedInFor(usedIn: UsedIn[], kind: UsedIn['kind'], ref: string) {
  return usedIn.find(item => item.kind === kind && item.ref === ref)?.projects ?? [];
}

/** A NOW link inside the Board opens in place; an address opens in a new tab. */
export const isBoardPath = (link: string) => /^\/(?!\/)/.test(link);
