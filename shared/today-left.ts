import type { NowView } from './project-plan';
import type { BoardRequest } from './work-board';
import { isLate, lateDays, parisDayOf } from './work-board';

/*
 * #449 « Ce qu'il te reste »: Today opens on one list of what is left for him, ranked by importance, and one line
 * « Reprendre où tu t'es arrêté » on top. Owner, 18 Nov 22:20: « pourquoi je vois tous ces projets dans Today, je
 * devrais voir par important ou ce qu'il me reste dans mes à-faire, ou je sais pas, continuer d'hier ».
 * No card per project: a project shows only through its NOW (a paused project has none) or a to-do of his.
 */

/** The project a row belongs to, shown as a quiet tag. `@learning` is Learning. */
export interface LeftProject { id: string; slug: string | null; title: string; private: boolean }

export type LeftItem =
  /** `deadline`: a date he set on an agent's ticket or card that falls today (« échéance »); the agent does the work. */
  | { kind: 'todo'; id: string; rank: number; row: BoardRequest; project: LeftProject | null; private: boolean; deadline?: boolean }
  /** A project's NOW that is his (`who` is You). `goalDue`: the goal of the week's date, the date the row shows. */
  | { kind: 'now'; id: string; rank: number; owner: string; now: NowView; goalDue: string | null; project: LeftProject; private: boolean };

/** The last thing he started and did not finish, and the address that opens it at its place. */
export interface ResumeItem {
  kind: 'page' | 'card' | 'todo';
  id: string;
  title: string;
  /** A Board path: a page with `?reprendre=1` (the reader scrolls to the first section new since his read), a card, a to-do. */
  href: string | null;
  /** When he left it: the page opened, the draft saved, the to-do started (or created, for an old row). */
  at: string;
  /** Pages: how many sections are new since his read; cards: parts with a draft. */
  count?: number | null;
  project: LeftProject | null;
  private: boolean;
}

export interface TodayLeft {
  items: LeftItem[];
  resume: ResumeItem | null;
  generatedAt: string;
}

/** Rows shown before « + n autres ». */
export const LEFT_CAP = 8;
/** How many rows show before the fold: LEFT_CAP, or more so that nothing due today or late (rank 2 or less) is folded. */
export const leftShown = (items: Pick<LeftItem, 'rank'>[]) => Math.max(LEFT_CAP, items.filter(item => item.rank <= 2).length);

/**
 * Importance, smaller first:
 * 0 late to-do · 1 started (a to-do or a NOW in progress) · 2 due today, or the main project's NOW ·
 * 3 another project's NOW · 4 a to-do due later · 5 a to-do with no date · 6 late by 7 days or more (Today folded
 * these before #449; last, they fall under « + n autres »).
 */
export function leftRank(item: { kind: 'todo'; row: Pick<BoardRequest, 'due' | 'state'> } | { kind: 'now'; now: Pick<NowView, 'taskState'>; main: boolean }, now: string | Date): number {
  if (item.kind === 'now') return item.now.taskState === 'in-progress' ? 1 : item.main ? 2 : 3;
  const { due, state } = item.row;
  if (isLate(due, now)) return lateDays(due, now) >= 7 ? 6 : 0;
  if (state === 'in-progress') return 1;
  if (due && parisDayOf(due) === parisDayOf(now)) return 2;
  return due ? 4 : 5;
}

const dueOf = (item: LeftItem) => item.kind === 'todo' ? item.row.due : item.goalDue;
const titleOf = (item: LeftItem) => item.kind === 'todo' ? item.row.title : item.now.text;

/** Rank, then the nearest date (no date last), then the title: the same list in the same order on every read. */
export function sortLeft(items: LeftItem[]): LeftItem[] {
  return [...items].sort((a, b) => a.rank - b.rank
    || Number(!dueOf(a)) - Number(!dueOf(b)) || (dueOf(a) ?? '').localeCompare(dueOf(b) ?? '')
    || titleOf(a).localeCompare(titleOf(b)) || a.id.localeCompare(b.id));
}

/** The most recent unfinished thing; on a tie, a page before a card before a to-do. */
export function pickResume(candidates: ResumeItem[]): ResumeItem | null {
  const order = { page: 0, card: 1, todo: 2 } as const;
  return [...candidates].sort((a, b) => b.at.localeCompare(a.at) || order[a.kind] - order[b.kind] || a.id.localeCompare(b.id))[0] ?? null;
}
