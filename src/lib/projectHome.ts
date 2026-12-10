import type { BoardRequest } from '../../shared/work-board';
import { daysBetween, isLate, parisDayOf } from '../../shared/work-board';
import type { LocalProject, LocalProjectCounts, LocalProjectRef, ProjectHome, ProjectHomeTask } from '../../shared/work-projects';

/** The task groups of a project home, in screen order. Backlog (#337) and Done are folded. */
export const HOME_GROUPS = ['late', 'today', 'upcoming', 'anytime', 'backlog', 'done'] as const;
export type HomeGroup = (typeof HOME_GROUPS)[number];

/** Groups tasks from both stores. Late is its own group; Today holds open tasks due today and not late. */
export function groupHomeTasks(tasks: ProjectHomeTask[], now: string | Date): Record<HomeGroup, ProjectHomeTask[]> {
  const today = parisDayOf(now);
  const groups: Record<HomeGroup, ProjectHomeTask[]> = { late: [], today: [], upcoming: [], anytime: [], backlog: [], done: [] };
  for (const task of tasks) {
    if (task.state === 'done') groups.done.push(task);
    // #337: the Backlog fold wins over a date.
    else if (task.backlog) groups.backlog.push(task);
    else if (!task.due) groups.anytime.push(task);
    else if (isLate(task.due, now)) groups.late.push(task);
    else if (parisDayOf(task.due) === today) groups.today.push(task);
    else groups.upcoming.push(task);
  }
  const byDue = (a: ProjectHomeTask, b: ProjectHomeTask) => (a.due ?? '9999').localeCompare(b.due ?? '9999') || a.title.localeCompare(b.title);
  for (const key of ['late', 'today', 'upcoming'] as const) groups[key].sort(byDue);
  groups.anytime.sort((a, b) => a.title.localeCompare(b.title));
  groups.backlog.sort((a, b) => a.title.localeCompare(b.title));
  groups.done.sort((a, b) => (b.doneAt ?? '').localeCompare(a.doneAt ?? ''));
  return groups;
}

/** What the date column says. The view words it in the interface language. */
export type HomeDue =
  | { kind: 'none' }
  | { kind: 'late'; day: string; days: number }
  | { kind: 'today' }
  | { kind: 'tomorrow' }
  | { kind: 'day'; day: string };
export function homeDue(due: string | null, now: string | Date): HomeDue {
  if (!due) return { kind: 'none' };
  const day = parisDayOf(due), distance = daysBetween(parisDayOf(now), day);
  if (isLate(due, now)) return { kind: 'late', day, days: Math.max(0, -distance) };
  if (distance === 0) return { kind: 'today' };
  if (distance === 1) return { kind: 'tomorrow' };
  return { kind: 'day', day };
}

/** The counts of the meta line, read from the home itself (same rules as the server's `counts`). */
export function homeCounts(home: Pick<ProjectHome, 'tasks' | 'pages' | 'files'> & Partial<Pick<ProjectHome, 'subTasks'>>, now: string | Date): LocalProjectCounts {
  // #339: a parent's counts include its sub-projects' tasks (pages and files stay its own).
  const tasks = [...home.tasks, ...(home.subTasks ?? [])];
  // #365: an agent's task is never in his open, due-today or late counts (the same rule as the server's counts).
  const his = tasks.filter(task => !task.owner);
  const groups = groupHomeTasks(his, now);
  return {
    tasks: tasks.length,
    // #337: a backlog to-do is not open work (the same rule as the server's counts).
    open: his.length - groups.done.length - groups.backlog.length,
    dueToday: groups.today.length,
    late: groups.late.length,
    pages: home.pages.length,
    files: home.files.length,
  };
}

/** A to-do or a local task is ticked through the To-dos write route, which needs the row's revision. */
export function tickTarget(task: ProjectHomeTask, rows: BoardRequest[] | null | undefined): BoardRequest | null {
  return rows?.find(row => row.id === task.id && row.kind === 'todo') ?? null;
}

/** A project by its id or its slug. */
export function findLocalProject<T extends Pick<LocalProject, 'id' | 'slug'>>(projects: T[], ref: string | null): T | undefined {
  if (!ref) return undefined;
  return projects.find(project => project.id === ref) ?? projects.find(project => project.slug === ref);
}

/** #339: a project and every sub-project under it (children, their children…). Any other scope is itself. */
export function projectTree(projects: Pick<LocalProject, 'id' | 'parentId'>[], id: string): Set<string> {
  const tree = new Set([id]);
  for (let grew = true; grew;) {
    grew = false;
    for (const project of projects) if (project.parentId && tree.has(project.parentId) && !tree.has(project.id)) { tree.add(project.id); grew = true; }
  }
  return tree;
}
/** #339: a project, then its parent, its parent's parent… A broken chain stops; never loops. */
export function projectAncestry(projects: Pick<LocalProject, 'id' | 'parentId'>[], id: string): string[] {
  const chain = [id];
  for (let at = projects.find(project => project.id === id)?.parentId; at && !chain.includes(at); at = projects.find(project => project.id === at)?.parentId) chain.push(at);
  return chain;
}
export const projectHomePath = (project: Pick<LocalProject, 'slug' | 'id'>) => `/projects/${encodeURIComponent(project.slug || project.id)}`;

/**
 * Whether a project scope can be named yet. Until the local projects arrive, a scope that is not a GitHub project is
 * `loading`: never "not found", never its raw id.
 */
export function scopeState(input: { scope: string; known: boolean; projectsLoaded: boolean; projectsFailed: boolean }): 'all' | 'found' | 'loading' | 'missing' {
  if (input.scope === 'all' || input.scope === 'unsorted') return 'all';
  if (input.known) return 'found';
  if (!input.projectsLoaded && !input.projectsFailed) return 'loading';
  return 'missing';
}

/** A list row's project chip: a private project reads "Private project". */
export function projectChip(project: Pick<LocalProjectRef, 'title' | 'private'>, privateLabel: string): { label: string; private: boolean } {
  return project.private ? { label: privateLabel, private: true } : { label: project.title, private: false };
}

/** A file row: the name and a short folder hint. Copy path retains the exact absolute path. */
export function fileParts(path: string): { name: string; folder: string } {
  const clean = path.replace(/\/+$/, '');
  const at = clean.lastIndexOf('/');
  const name = at >= 0 ? clean.slice(at + 1) : clean;
  const folder = at > 0 ? clean.slice(0, at) : '/';
  const short = folder.replace(/^\/(?:Users|home)\/[^/]+(?=\/|$)/, '~');
  const parts = short.split('/').filter(Boolean);
  const hint = parts.length > 2 ? `…/${parts.slice(-2).join('/')}` : short;
  return { name: name || clean, folder: hint.length > 56 ? `…${hint.slice(-55)}` : hint };
}

/** The description editor's state after a save answer. */
export type DescriptionSave =
  | { kind: 'saved'; revision: number; description: string }
  | { kind: 'stale'; mine: string; theirs: string; revision: number };
export function staleDescription(mine: string, current: { description: string; revision: number }): DescriptionSave {
  return { kind: 'stale', mine, theirs: current.description, revision: current.revision };
}

/** "Link a page" search: Library pages whose title matches every word, linked ones last. */
export interface LinkCandidate { id: string; title: string; at: string; linked: boolean; parts: { text: string; hit: boolean }[] }
export function linkCandidates(pages: { id: string; title: string; at: string }[], query: string, linked: Set<string>, limit = 8): LinkCandidate[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const hits = pages.filter(page => words.every(word => page.title.toLowerCase().includes(word)));
  hits.sort((a, b) => Number(linked.has(a.id)) - Number(linked.has(b.id)) || b.at.localeCompare(a.at));
  return hits.slice(0, limit).map(page => ({ id: page.id, title: page.title, at: page.at, linked: linked.has(page.id), parts: highlight(page.title, words) }));
}
function highlight(title: string, words: string[]): { text: string; hit: boolean }[] {
  if (!words.length) return [{ text: title, hit: false }];
  const lower = title.toLowerCase(), marks = new Array<boolean>(title.length).fill(false);
  for (const word of words) for (let at = lower.indexOf(word); at >= 0; at = lower.indexOf(word, at + 1)) marks.fill(true, at, at + word.length);
  const parts: { text: string; hit: boolean }[] = [];
  for (let i = 0; i < title.length; i++) {
    const last = parts.at(-1);
    if (last && last.hit === marks[i]) last.text += title[i];
    else parts.push({ text: title[i], hit: marks[i] });
  }
  return parts;
}

/**
 * The Overview card of a local project: the total from both stores, the five status columns (to-dos map to To do,
 * In progress and Done; local tasks keep their exact column), and the quiet extra line.
 */
export function overviewColumns(input: { localColumns: number[]; todos: BoardRequest[]; counts: LocalProjectCounts }): { total: number; columns: number[] } {
  const columns = [...input.localColumns];
  for (const row of input.todos) if (row.state !== 'done') columns[row.state === 'in-progress' ? 2 : 1]++;
  const shown = columns.slice(0, 4).reduce((sum, n) => sum + n, 0);
  columns[4] = Math.max(0, input.counts.tasks - shown);
  return { total: Math.max(input.counts.tasks, shown), columns };
}
