/*
 * #275: a project page and the Learning page tell him what to do. One record per page, in one shape:
 * the project's goal (#450), goal of the week, NOW, plan milestones, courses, what the project trains, resources, and the cards it waits on.
 * Agents write it through `board_project` (action `plan`, `log`); he edits it inline. The page adds what the
 * Board already knows: his open cards (Waiting for you) and what happened since yesterday 00:00 (Paris).
 */

/** The Learning page's record. Not a project slug: slugs are `[a-z0-9-]` only, so this never collides. */
export const LEARNING_PLAN = '@learning';
export const PLAN_TEXT_MAX = 600;
export const PLAN_LIST_MAX = 24;

 
export interface PlanProjectGoal {
  /** One or two sentences: what exists when the project is over. */
  text: string;
  /** `YYYY-MM-DD` (a Paris day) when the project should end, or null. */
  due?: string | null;
  /** Who set it and from where, in words ("Coach, 18 Nov"). */
  source?: string | null;
}
export interface PlanGoal {
  /** One sentence: what is true at the end of the week. */
  text: string;
  /** What he can show: the evidence that the goal is met. */
  proof: string;
  /** `YYYY-MM-DD` (a Paris day), or null. */
  due: string | null;
  /** Who set it and from where, in words ("Coach, 16 Nov"). */
  source: string;
  /** Optional measured progress, for example 0 of 3 models run. */
  progress?: { done: number; total: number; label: string } | null;
  /** Optional skill line ("Evals, level 1 today…"). */
  skill?: string | null;
}
export interface PlanNow {
  /** The one next action. */
  text: string;
  /** Who does it: "You", "Tutor", an agent name. */
  who: string;
  minutes: number | null;
  /** One short line after the duration. */
  note?: string | null;
  /** Where Start opens, inside the Board (`/inbox/…`, `/artifacts/…`) or an http(s) address. */
  link?: string | null;
  /** The To-dos row Start made or reused. One row serves every page that shares this step. */
  taskId?: string | null;
  /** The same step as another page's NOW (a project id): this page shows and starts that one. */
  sameAs?: string | null;
  /** What follows NOW today, one short row each. */
  then?: { when: string; text: string }[];
}
export type MilestoneState = 'planned' | 'done';
export interface PlanMilestone {
  id: string;
  /** `YYYY-MM-DD`, or null for an undated "then". */
  date: string | null;
  text: string;
  state: MilestoneState;
  /** The milestone that proves the goal of the week. */
  goal?: boolean;
}
export interface PlanCourse {
  id: string;
  code: string;
  title: string;
  /** In words: "In progress · lecture 1 page done", "Planned · from 23 Nov". */
  state: string;
  /** A Board course id, or an http(s) address. */
  ref?: string | null;
}
export const TRAIN_KINDS = ['skill', 'concept', 'course'] as const;
export type TrainKind = (typeof TRAIN_KINDS)[number];
/** What working on this project trains: a skill (`core:evals`), a Learn topic, or a course (Board id or address). */
export interface PlanTrain {
  /** The part of the project that trains it ("Rubric grading"). */
  via: string;
  kind: TrainKind;
  ref: string;
  label: string;
}
export const PLAN_RESOURCE_KINDS = ['page', 'file', 'course', 'url'] as const;
export type PlanResourceKind = (typeof PLAN_RESOURCE_KINDS)[number];
/** A resource the record carries itself (Learning has no link table; a project's own links stay in its home). */
export interface PlanResource {
  id: string;
  kind: PlanResourceKind;
  /** A page id, an absolute path, a Board course id, or an http(s) address. */
  ref: string;
  title: string;
  sub?: string | null;
}
/** The stored record. `revision` 0: nothing written yet. */
export interface ProjectPlan {
  owner: string;
  /** #450: the project's goal. Records written before #450 have none (null). */
  projectGoal: PlanProjectGoal | null;
  goal: PlanGoal | null;
  now: PlanNow | null;
  milestones: PlanMilestone[];
  courses: PlanCourse[];
  trains: PlanTrain[];
  resources: PlanResource[];
  /** Inbox card ids this page waits on, beside the ones the Board finds by itself. */
  cards: string[];
  revision: number;
  updatedAt: string | null;
  /** `owner`, an agent's board id (`claude:<id>`), or a role (`coach`, `tutor`) for the seed. */
  updatedBy: string | null;
}
/** `PATCH /api/plans/:owner` and `board_project plan`: each field given replaces the stored one; null clears goal or NOW. */
export interface PlanPatch {
  projectGoal?: PlanProjectGoal | null;
  goal?: PlanGoal | null;
  now?: PlanNow | null;
  milestones?: PlanMilestone[];
  courses?: PlanCourse[];
  trains?: PlanTrain[];
  resources?: PlanResource[];
  cards?: string[];
  expectedRevision: number;
}
export interface PlanLogEntry {
  id: string;
  at: string;
  /** The words shown: "You", "Tutor", "Board manager". */
  who: string;
  actor: string;
  text: string;
  result?: string | null;
}
export interface PlanNote {
  id: string;
  text: string;
  addedBy: string;
  addedAt: string;
}
/** #339: the sub-project a parent page's row comes from. Absent on the page's own rows. */
export interface RowProject {
  id: string;
  slug: string;
  title: string;
  private: boolean;
}
export interface WaitingCard {
  id: string;
  title: string;
  context: string | null;
  options: { id: string; label: string }[];
  private: boolean;
  /** #339: the sub-project whose task the card is about. */
  project?: RowProject;
}
export interface SinceEntry {
  id: string;
  at: string;
  who: string;
  /** `owner` for his own acts. */
  mine: boolean;
  text: string;
  result: string | null;
  /** Where the row opens, when it names something on the Board. */
  link: string | null;
  /** #339: the sub-project the row comes from. Absent on the page's own rows. */
  project?: RowProject;
}
/** NOW as the page shows it: the shared step resolved, with its To-dos row state. */
export interface NowView extends PlanNow {
  /** The page whose NOW this is, when `sameAs` points at another one. */
  sharedWith: { owner: string; slug: string; title: string } | null;
  taskState: 'todo' | 'in-progress' | 'done' | null;
}
export interface UsedIn {
  kind: TrainKind;
  ref: string;
  /** The first project's short name for it ("Evals"). */
  label: string;
  projects: { id: string; slug: string; title: string; private: boolean }[];
}
/** `GET /api/plans/:owner`. */
export interface PlanView {
  plan: ProjectPlan;
  owner: string;
  title: string;
  slug: string | null;
  private: boolean;
  now: NowView | null;
  /** #286: he finished a NOW on this page at least once. A project page opens on Work after that, on Audit before. */
  nowDone: boolean;
  waiting: WaitingCard[];
  since: SinceEntry[];
  /** Since when: yesterday (a Paris day, `YYYY-MM-DD`), from 00:00. */
  sinceFrom: string;
  notes: PlanNote[];
  /** Learning: each skill, topic or course a project trains, with those projects. A project: empty. */
  usedIn: UsedIn[];
  /** The morning brief's main project (`PATCH /api/briefing/preferences`), id or slug, or null. */
  mainProject: string | null;
  /**
   * #339: a project with sub-projects: its tasks and theirs, done of all, and how many come from sub-projects.
   * The goal of the week shows it beside the agent's progress. Null without sub-projects (and on Learning).
   */
  tree?: { done: number; total: number; subDone: number; subTotal: number; projects: number } | null;
}
/** `GET /api/plans`: one card per page with a goal of the week, for Today. */
export interface PlanCards {
  cards: PlanView[];
}
export const emptyPlan = (owner: string): ProjectPlan => ({
  owner, projectGoal: null, goal: null, now: null, milestones: [], courses: [], trains: [], resources: [], cards: [], revision: 0, updatedAt: null, updatedBy: null,
});
/** A plan with nothing a page can show. */
export const planIsEmpty = (plan: ProjectPlan) =>
  !plan.projectGoal && !plan.goal && !plan.now && !plan.milestones.length && !plan.courses.length && !plan.trains.length && !plan.resources.length && !plan.cards.length;
