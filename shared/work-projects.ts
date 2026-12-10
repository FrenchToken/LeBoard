/**
 * Chantier 3: how the project's work runs, stored once on the project (never per card). A: automatic loop on his
 * benchmark and tests. B: he builds and explains the core piece. C: pure learning. Null: not set.
 */
export const WORK_MODES = ['A', 'B', 'C'] as const;
export type WorkMode = (typeof WORK_MODES)[number];
export const isWorkMode = (value: unknown): value is WorkMode => typeof value === 'string' && (WORK_MODES as readonly string[]).includes(value);
/** A Board-owned project (#110, #193). GitHub projects never use this shape. */
export interface LocalProject {
  id: string;
  title: string;
  createdAt: string;
  /** The address name (`/projects/<slug>`). Made once from the title; a rename keeps it. */
  slug: string;
  /** The old plain description: since 15/11 the body's first 4000 characters, kept for older builds. */
  description: string;
  /** The project page (15/11): Markdown he and the agents write. The old description, migrated without loss. */
  body: string;
  /** Masks the project's Today rows and its chip on list rows. Its own home and pickers still show the name. */
  private: boolean;
  /** Increases with each change of title, body or private. */
  revision: number;
  updatedAt: string | null;
  /** #339: the one parent project (`board:<uuid>`), or null. No cycles: the Board refuses one. */
  parentId: string | null;
  /** Chantier 3: the project's work mode (A, B or C), or null. Absent from builds before it. */
  workMode?: WorkMode | null;
  /** Only on `GET /api/work/projects` and `board_project list`. Both task stores are counted. */
  counts?: LocalProjectCounts;
  /** #339: `counts` plus every sub-project's (children, their children…). Equal to `counts` without sub-projects. */
  treeCounts?: LocalProjectCounts;
}
export interface LocalProjectCounts {
  /** Every task of the project: local tasks and To-dos rows. */
  tasks: number;
  /** Tasks that are not done. */
  open: number;
  /** Open tasks due today (Paris day) and not late. */
  dueToday: number;
  /** Open tasks past their due day or time. */
  late: number;
  pages: number;
  files: number;
}
/** How a catalogue row or a page reader names the projects that link it. */
export interface LocalProjectRef {
  id: string;
  slug: string;
  title: string;
  private: boolean;
}
/** #339: a sub-project as its parent's page lists it: its tree counts and its NOW line. */
export interface ProjectChild extends LocalProjectRef {
  /** The child's tasks and its own sub-projects' tasks. */
  counts: LocalProjectCounts;
  /** The child's NOW (its one next action), or null. */
  now: { text: string; who: string } | null;
  /** #458: the child's « But du projet » (`projectGoal.text`), or null. Absent from builds before #458. */
  goal?: string | null;
  /** #458: the child's dated plan, for its state on its own timeline (a short rail on the parent's tree). */
  timeline?: ProjectTimeline;
  /** #458: the child's own pages, files and links, folded under its row on the parent (like Notion sub-pages). */
  refs?: ProjectRefs;
  /** #458: the child's own sub-projects, one more level (the tree stops at 3 levels under a page). */
  children?: ProjectChild[];
  /** #458 round 3: on the last level shown, how many sub-projects sit lower (all levels). 0 above it. */
  deeper?: number;
}
/** #458: a project's plan dates, enough to place today among its milestones. */
export interface ProjectTimeline {
  /** `projectGoal.due` (a Paris day), or null. */
  end: string | null;
  milestones: { id: string; date: string | null; text: string; state: 'planned' | 'done' }[];
}
/** #458: what a project links, by kind (the same rows as its home's pages, files and links). */
export interface ProjectRefs {
  pages: { id: string; title: string; read: boolean | null }[];
  files: { linkId: string; title: string }[];
  urls: { url: string; title: string }[];
}
/**
 * #458: one thing that links to a page or a project (Obsidian's backlinks pane, « Lié depuis »). `why` says how:
 * `parent` contains this project; `link` lists this page among its pages (or as its Home or audit); `plan` names it in
 * its plan (NOW, a resource, a shared step); `mention` is a page whose text links here.
 */
export interface LinkedFrom {
  kind: 'project' | 'page';
  /** A project id (`board:<uuid>`) or a page id. */
  id: string;
  /** A project's slug; absent on a page. */
  slug?: string;
  title: string;
  private: boolean;
  why: 'parent' | 'link' | 'plan' | 'mention';
}
/** #458: the parent's goal and dated plan, for the child's « Vue d'ensemble » line. */
export interface ProjectParentPlan extends ProjectTimeline {
  goal: string | null;
}
/** #339: a task of a sub-project, shown on the parent with the sub-project's name. */
export interface ProjectSubTask extends ProjectHomeTask {
  project: LocalProjectRef;
}
/** The project page body (15/11): Markdown, the same cap as a local task body. It fits the API's 64 KB request limit. */
export const PROJECT_BODY_MAX = 20_000;
export const PROJECT_LINK_KINDS = ['page', 'file', 'url'] as const;
export type ProjectLinkKind = (typeof PROJECT_LINK_KINDS)[number];
/** One stored link. `ref` is a page id, an absolute file path or an http(s) URL. */
export interface ProjectLink {
  linkId: string;
  projectId: string;
  kind: ProjectLinkKind;
  ref: string;
  title: string;
  /** `owner` for the Board page; else the agent's board id (`claude:<id>`, `codex:<id>`). */
  addedBy: string;
  addedAt: string;
}
/** One task of the project home, from either store. `task`: a local task (Board, List); `todo`: a To-dos row. */
export interface ProjectHomeTask {
  id: string;
  kind: 'task' | 'todo';
  title: string;
  due: string | null;
  state: 'todo' | 'in-progress' | 'done';
  doneAt: string | null;
  owner: { id: string; name: string } | null;
  /** #336: a To-dos row he postponed, oldest first, each with its optional reason. Absent when never postponed. */
  postponed?: import('./work-board').TodoPostpone[];
  /** #336: the To-dos revision, for his row menu's writes. Absent on a local task. */
  revision?: number;
  /** #337: a to-do's label (null: none) and its backlog bucket; the agent that recorded it. Absent on a local task. */
  label?: string | null;
  backlog?: boolean;
  createdBy?: import('./work-board').TodoRecorder;
  /*
   * #365: `owner` null is his task (he ticks it); an owner is the agent that starts, finishes or drops it. The four
   * parts and the proof come with every to-do; a local task has none of them.
   */
  why?: string | null;
  origin?: import('./work-board').TaskOrigin | null;
  doneWhen?: string | null;
  result?: string | null;
  files?: string[];
  proof?: string[];
  startedAt?: string | null;
  doneBy?: import('./work-board').TaskDoneBy;
}
export interface ProjectHomePage {
  linkId: string;
  /** The page id: it opens at `/artifacts/<id>`. */
  id: string;
  title: string;
  /** Null when the page no longer exists. */
  updatedAt: string | null;
  /** Null when the page no longer exists. */
  read: boolean | null;
  addedBy: string;
  addedAt: string;
}
export interface ProjectHomeFile {
  linkId: string;
  /** An absolute local path. The Board reads it only to show it to Owner (#286: preview, Reveal in Finder). */
  path: string;
  title: string;
  /** A stat when the home is read. */
  exists: boolean;
  /** #275: a file he added from the add bar, as the Board serves it (`/api/work/projects/<id>/uploads/<name>`). */
  upload?: string;
  addedBy: string;
  addedAt: string;
}
export interface ProjectHomeUrl {
  linkId: string;
  url: string;
  title: string;
  addedBy: string;
  addedAt: string;
}
export interface ProjectHeader {
  id: string;
  slug: string;
  title: string;
  description: string;
  /** Markdown. */
  body: string;
  private: boolean;
  revision: number;
  createdAt: string;
  updatedAt: string | null;
  /** #339: the parent project's id, or null. */
  parentId: string | null;
  /** Chantier 3: the project's work mode (A, B or C), or null. */
  workMode?: WorkMode | null;
}
/** #287: a To-dos row an agent marked obsolete. It is in no count; the page folds it under "Obsolete". */
export interface ProjectHomeObsolete {
  id: string;
  title: string;
  due: string | null;
  /** The to-do's revision, for his Restore. */
  revision: number;
  reason: string;
  /** The agent's board id (`claude:<id>`, `codex:<id>`). */
  by: string;
  /** The agent's name when it marked the to-do ("Coach", a main agent's label, "Agent"). */
  name: string;
  at: string;
}
/** #336: a To-dos row he closed as not needed from its row menu. `reason` is null when he gave none. */
export interface ProjectHomeClosed {
  id: string;
  title: string;
  due: string | null;
  /** The to-do's revision, for his Restore. */
  revision: number;
  reason: string | null;
  at: string;
  postponed?: import('./work-board').TodoPostpone[];
  /** #365: an agent dropped its own task (`task_state drop`): its name. Absent when he closed it. He cannot restore it. */
  droppedBy?: string;
}
/**
 * #286: the Board page an agent designated as the project's audit (`board_project audit`). The Audit tab shows it,
 * with "updated <date> by <agent>" and the latest version's note as "What changed".
 */
export interface ProjectAudit {
  pageId: string;
  title: string;
  /** False when the page no longer exists. */
  exists: boolean;
  updatedAt: string | null;
  /** Who published the latest version ("Coach", a main agent's label), or null when unknown. */
  by: string | null;
  /** The latest version's note, or null. */
  changed: string | null;
  read: boolean | null;
}
/** `GET /api/work/projects/:ref/home` and `board_project get`. Never a page body. */
export interface ProjectHome {
  project: ProjectHeader;
  /**
   * #450: the project's Home page (`board_project home`), shown under « Accueil ». Null until an agent designates one:
   * Accueil then shows the plan (project goal, timeline, NOW), never the audit.
   */
  home: ProjectAudit | null;
  /** #286: the opening audit (`board_project audit`), in its own Audit tab. Null until an agent designates one. */
  audit: ProjectAudit | null;
  tasks: ProjectHomeTask[];
  /** #287: obsolete To-dos rows, newest first. Not in `tasks` and not counted. */
  obsolete: ProjectHomeObsolete[];
  /** #336: To-dos rows he closed as not needed, newest first. Not in `tasks` and not counted. */
  closed: ProjectHomeClosed[];
  pages: ProjectHomePage[];
  files: ProjectHomeFile[];
  urls: ProjectHomeUrl[];
  /** #339: the parent project, or null. The child page shows it as a breadcrumb. */
  parent: LocalProjectRef | null;
  /** #458: every project above this one, the root first (the breadcrumb « Root › Parent › Child »). Ends with `parent`. */
  ancestors?: LocalProjectRef[];
  /** #458: the parent's goal and dated plan (« Vue d'ensemble »), or null without a parent. */
  parentPlan?: ProjectParentPlan | null;
  /** #458: this project's own dated plan. */
  timeline?: ProjectTimeline;
  /** #458: the projects and pages that link here (« Lié depuis »). */
  linkedFrom?: LinkedFrom[];
  /** #339: the direct sub-projects, by title. */
  children: ProjectChild[];
  /** #339: the tasks of every sub-project (children, their children…), each with its project. Not in `tasks`. */
  subTasks: ProjectSubTask[];
}
/** `PATCH /api/work/projects/:id`. `expectedRevision` is required with title, description or private. */
export interface ProjectPatch {
  hidden?: boolean;
  /** #209: the project's area, for any project id. Null moves it to "To sort". */
  area?: import('./work-areas').AreaId | null;
  title?: string;
  /** The old name of the body: it replaces the body. */
  description?: string;
  /** Markdown, at most 20 000 characters. */
  body?: string;
  private?: boolean;
  expectedRevision?: number;
  /** #339: the parent project (id or slug), or null to remove it. Needs no revision. */
  parent?: string | null;
  /** Chantier 3: the project's work mode, or null to clear it. Needs no revision. */
  workMode?: WorkMode | null;
}
/** `POST /api/work/projects/:id/links`. The same project, kind and ref twice returns the first link. */
export interface ProjectLinkInput {
  kind: ProjectLinkKind;
  ref: string;
  title?: string;
  requestId: string;
}
export const projectHeader = (project: LocalProject): ProjectHeader => ({
  id: project.id, slug: project.slug, title: project.title, description: project.description, body: project.body, private: project.private,
  revision: project.revision, createdAt: project.createdAt, updatedAt: project.updatedAt, parentId: project.parentId ?? null,
  workMode: project.workMode ?? null,
});
export const projectRef = (project: Pick<LocalProject, 'id' | 'slug' | 'title' | 'private'>): LocalProjectRef =>
  ({ id: project.id, slug: project.slug, title: project.title, private: project.private });
/** "Défense" → "defense", "Launch review!" → "launch-review". A clash takes `-2`, `-3`. */
export function projectSlug(title: string, taken: ReadonlySet<string> = new Set()): string {
  const base = title.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '') || 'project';
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) if (!taken.has(`${base}-${n}`)) return `${base}-${n}`;
}
export interface WorkProjects {
  projects: LocalProject[];
  hiddenIds: string[];
  /** #209: the area saved for a project (local, GitHub or `config:<id>`). Null is an explicit "To sort". */
  areas?: Record<string, import('./work-areas').AreaId | null>;
  captureAgents?: string[];
}
export const LOCAL_STATUSES = ['Backlog', 'To do', 'In progress', 'To validate', 'Done'];
export interface LocalTaskOptions {
  localProjectId?: string | null;
  due?: string | null;
  private?: boolean;
}
export function localTaskRequest(task: Ticket): BoardRequest {
  const column = workColumn(task.status);
  return {
    id: task.id,
    kind: 'todo',
    title: task.title,
    due: task.due ?? null,
    doneAt: column === 'done' ? task.doneAt ?? null : null,
    state: column === 'done' ? 'done' : column === 'active' || column === 'review' ? 'in-progress' : 'todo',
    domain: 'Work',
    thread: null,
    threadIds: task.threadIds,
    ticket: null,
    owner: null,
    eta: null,
    proof: [],
    noteLine: null,
    revision: task.revision!,
    createdAt: task.createdAt ?? task.updatedAt!,
    taskStatus: task.status,
  };
}
/** Presentation buckets only. Writes always use a project's exact source label. */
export function workColumn(status: string): string {
  const text = status
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
  if (!text || /^(backlog|triage|inbox|no status|sans statut)$/.test(text)) return 'backlog';
  if (/\b(done|closed|complete|completed|termine|ferme|livre|resolved|merged|archive|cancel)/.test(text)) return 'done';
  if (/\b(valid|review|revue|verif|test|qa|approval)/.test(text)) return 'review';
  if (/\b(in progress|en cours|doing|wip|active|ongoing)/.test(text)) return 'active';
  if (/\b(to do|todo|a faire|ready|pret|planned|next)/.test(text)) return 'todo';
  return `other:${status}`;
}
import type { Ticket } from './contracts';
import type { BoardRequest } from './work-board';

/** #286: a file preview cap. A larger file shows its size and Reveal in Finder only. */
export const PROJECT_PREVIEW_MAX = 5 * 1024 * 1024;
/** How the preview draws a file. `folder`: its first entries. `other`: no preview, Reveal only. */
export type ProjectPreviewKind = 'markdown' | 'text' | 'image' | 'pdf' | 'folder' | 'other' | 'too-large';
/** `GET /api/work/projects/:id/files/preview?link=<linkId>` (#286). Only a linked path; never for an observer. */
export interface ProjectFilePreview {
  linkId: string;
  name: string;
  /** The real path after symbolic links. */
  path: string;
  kind: ProjectPreviewKind;
  bytes: number;
  mediaType: string | null;
  /** markdown and text: the file as UTF-8. */
  text?: string;
  /** image and pdf: the bytes, base64. */
  data?: string;
  /** folder: its first entries, folders first, then by name. */
  entries?: { name: string; folder: boolean }[];
  /** folder: how many entries it has in all. */
  total?: number;
}

/*
 * #325: a linked `.csv` file opens as a table on the project's Work tab. The status column and the "last contact"
 * column are chosen by name; change these lists to support other names. The first name found in the header wins.
 */
export const CSV_TABLE_COLUMNS = {
  status: ['statut', 'status'],
  /** The real date of the last contact (YYYY-MM-DD). "Sent this week" reads it; a planned send date never counts. */
  contact: ['dernier_contact', 'last_contact'],
} as const;
/** The status select always offers these, in this order, then any other value found in the file. */
export const CSV_FIXED_STATUSES = ['à contacter', 'envoyé', 'répondu', 'café fixé', 'café fait', 'pas de réponse'] as const;
/** The status that writes today's date into an empty "last contact" cell. */
export const CSV_SENT_STATUS = 'envoyé';
/** "envoyé" and every later status count as sent (normalized: lower case, no accents). */
export const CSV_SENT_OR_LATER = ['envoye', 'repondu', 'cafe fixe', 'cafe fait', 'pas de reponse', 'sent', 'replied', 'no reply', 'no response'];
/** Lower case, accents removed, spaces collapsed: "Café  fixé" and "cafe fixe" are one status. */
export const csvNorm = (value: string) => value.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/^﻿/, '').trim().replace(/\s+/g, ' ').toLowerCase();
/** The Monday and Sunday (Paris days, YYYY-MM-DD) of the week of `today`. */
export function csvWeekOf(today: string): { from: string; to: string } {
  const day = new Date(`${today}T12:00:00Z`), back = (day.getUTCDay() + 6) % 7;
  const at = (offset: number) => new Date(day.getTime() + offset * 86400_000).toISOString().slice(0, 10);
  return { from: at(-back), to: at(6 - back) };
}
/** Sent this week: the status is "envoyé" or later and the last contact date falls in the week. */
export const csvSentInWeek = (status: string, contact: string, week: { from: string; to: string }) => {
  const day = contact.trim().slice(0, 10);
  return CSV_SENT_OR_LATER.includes(csvNorm(status)) && /^\d{4}-\d{2}-\d{2}$/.test(day) && day >= week.from && day <= week.to;
};
/** `GET /api/work/projects/:id/files/table?link=<linkId>` (#325). Only a linked `.csv`; never for an observer. */
export interface ProjectCsvTable {
  linkId: string;
  name: string;
  /** The real path after symbolic links. */
  path: string;
  /** sha256 of the file's bytes. A write carries it; a different hash on disk refuses the write. */
  hash: string;
  columns: string[];
  /** Data rows only (no header, no blank line). `index` is the record's place in the file, the header being 0. */
  rows: { index: number; cells: string[] }[];
  statusColumn: number | null;
  contactColumn: number | null;
  /** The select's choices: the fixed list, then other values found in the file. */
  statuses: string[];
  /** Rows per status, the fixed order first. An empty status is "". */
  counts: { status: string; count: number }[];
  sentThisWeek: number;
  week: { from: string; to: string };
}
/** `POST /api/work/projects/:id/files/table`: change cells of one row. */
export interface ProjectCsvWrite {
  linkId: string;
  hash: string;
  row: number;
  values: { column: number; value: string }[];
}
