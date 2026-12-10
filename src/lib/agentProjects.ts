import { boardSettings } from '../../shared/board-settings';
import { projectForPaths } from '../../shared/project-settings';

/*
 * Conversations grouped by project, for the Agents home ("Other agents") and the rail beside a chat ("Other conversations").
 * A project is the configured Board project when one matches the folder, else the repository or folder name.
 * Scratch and one-off folders are noise: the rail folds them into one closed "Scratch & one-off" group.
 */

const DAY = 86_400_000;
/** The group key of the "Scratch & one-off" fold. Never a project key: those start with `board:`, `name:` or are empty. */
export const SCRATCH_KEY = '@scratch';
/** Roots shown in a big group before its "N more" line. */
export const GROUP_PREVIEW = 3;
/** Sub-agents shown open under their parent; more fold behind one "N sub-agents" line. */
export const CHILDREN_OPEN = 3;

export interface ProjectIdentity {
  /** `board:<id>` for a configured Board project, `name:<folder>` otherwise, `''` without a project. */
  key: string;
  label: string | null;
  configured: boolean;
  /** A configured project marked private in the Board settings. */
  private: boolean;
  /** A scratch, temporary or worktree temp folder. */
  scratch: boolean;
}

export interface ProjectSource {
  /** The provider's project name (git common dir, remote or folder). */
  name?: string | null;
  directory?: string | null;
  root?: string | null;
  source?: string | null;
}

// scratch-2026-11-07-000edf, scratch-2026-11-14, tmp, temp, tmp-abc, tmp.x1
const SCRATCH_NAME = /^(?:scratch[-_]\d{4}-\d{2}-\d{2}(?:[-_.].*)?|scratch|tmp|temp|te?mp[-_.].+)$/i;
// System temp folders (macOS per-user temp, /tmp) and agent worktree temp folders.
const TEMP_PATH = /(?:^|\/)(?:private\/)?(?:tmp|var\/folders)\/|\/T\/|\/\.claude\/worktrees\/|\/\.worktrees\//;

const tail = (path: string | null | undefined) => path?.replace(/\/+$/, '').split('/').pop() || null;

export function isScratchName(name: string | null | undefined): boolean {
  return Boolean(name && SCRATCH_NAME.test(name.trim()));
}

/** A folder made for one throwaway run. A git project (common dir or remote) inside a worktree is still its repository. */
export function isScratchFolder(source: ProjectSource): boolean {
  if (isScratchName(source.name) || (!source.name && isScratchName(tail(source.directory)))) return true;
  const folderOnly = !source.source || source.source === 'cwd';
  return folderOnly && Boolean(source.directory && TEMP_PATH.test(source.directory));
}

function configuredByName(name: string | null | undefined) {
  if (!name) return null;
  const lower = name.trim().toLowerCase();
  return boardSettings().projects?.find(project => project.id.toLowerCase() === lower || project.label?.toLowerCase() === lower
    || project.repositories?.some(repo => repo.toLowerCase() === lower || repo.split('/').pop()?.toLowerCase() === lower)) ?? null;
}

export function projectIdentity(source: ProjectSource): ProjectIdentity {
  const configured = projectForPaths([source.directory, source.root]) ?? configuredByName(source.name);
  if (configured) return { key: `board:${configured.id}`, label: configured.label ?? configured.id, configured: true, private: configured.private === true, scratch: false };
  const name = source.name?.trim() || tail(source.directory);
  if (!name) return { key: '', label: null, configured: false, private: false, scratch: false };
  return { key: `name:${name.toLowerCase()}`, label: name, configured: false, private: false, scratch: isScratchFolder(source) };
}

/* ───────────── Sub-agents under their parent ───────────── */

export interface Nested<T> { item: T; children: Nested<T>[]; /** Newest activity in this item and below it. */ at: number; size: number }

/**
 * Items whose parent is in the list sit under that parent; others are roots. Newest first at every level.
 * A cycle or a missing parent makes an item a root, never drops it.
 */
export function nestByParent<T>(items: readonly T[], id: (item: T) => string, parent: (item: T) => string | null | undefined, at: (item: T) => number | null): Nested<T>[] {
  const ids = new Map(items.map(item => [id(item), item] as const));
  const below = new Map<string, T[]>();
  // A parent cycle breaks at its smallest ID, which becomes a root; the rest of the cycle hangs below it.
  const forced = new Set<string>();
  for (const item of items) {
    const path: string[] = []; let current: T | undefined = item;
    while (current && !path.includes(id(current))) { path.push(id(current)); const up = parent(current); current = up ? ids.get(up) : undefined; }
    if (current) forced.add(path.slice(path.indexOf(id(current))).sort()[0]);
  }
  const roots: T[] = [];
  for (const item of items) {
    const up = parent(item), next = up ? ids.get(up) : undefined;
    if (next && !forced.has(id(item))) { const list = below.get(id(next)) ?? []; list.push(item); below.set(id(next), list); }
    else roots.push(item);
  }
  const build = (item: T, trail: Set<string>): Nested<T> => {
    const children = (below.get(id(item)) ?? []).filter(child => !trail.has(id(child))).map(child => build(child, new Set(trail).add(id(child))));
    children.sort((a, b) => b.at - a.at);
    return { item, children, at: Math.max(at(item) ?? 0, ...children.map(child => child.at)), size: 1 + children.reduce((sum, child) => sum + child.size, 0) };
  };
  return roots.map(item => build(item, new Set([id(item)]))).sort((a, b) => b.at - a.at);
}

/* ───────────── Project groups ───────────── */

export interface ProjectGroup<T> {
  key: string;
  label: string | null;
  configured: boolean;
  private: boolean;
  /** Scratch, temporary, or a one-off folder gone quiet: folded into "Scratch & one-off" where the view asks for it. */
  noise: boolean;
  items: T[];
  /** Conversations in the group, sub-agents included. */
  count: number;
  latest: number | null;
}

export interface GroupOptions<T> {
  identity: (item: T) => ProjectIdentity;
  /** Newest activity of the item and what sits under it. */
  at: (item: T) => number | null;
  /** Conversations this item stands for (itself and its sub-agents). */
  size?: (item: T) => number;
  /** Activity times of the conversations this item stands for. */
  times?: (item: T) => (number | null)[];
  now: number;
  /** Put noise groups into one `SCRATCH_KEY` group at the end. */
  foldNoise?: boolean;
  /** Group order: newest activity first (default), or by name with "No project" last. */
  order?: 'latest' | 'name';
}

/**
 * A real project is configured in the Board, or had at least two conversations in the last 14 days.
 * Noise: scratch or temporary folders, and one-conversation folders quiet for more than 7 days.
 */
export function isNoise(group: Pick<ProjectGroup<unknown>, 'configured' | 'count' | 'latest'> & { scratch: boolean; recent: number }, now: number): boolean {
  if (group.configured) return false;
  if (group.scratch) return true;
  if (group.recent >= 2) return false;
  return group.count <= 1 && (group.latest === null || now - group.latest > 7 * DAY);
}

export function groupByProject<T>(items: readonly T[], options: GroupOptions<T>): ProjectGroup<T>[] {
  const { identity, at, now } = options, size = options.size ?? (() => 1), times = options.times ?? (item => [at(item)]);
  const found = new Map<string, ProjectGroup<T> & { scratch: boolean; recent: number }>();
  for (const item of items) {
    const who = identity(item);
    let group = found.get(who.key);
    if (!group) found.set(who.key, group = { key: who.key, label: who.label, configured: who.configured, private: who.private, scratch: who.scratch, noise: false, items: [], count: 0, latest: null, recent: 0 });
    group.items.push(item);
    group.count += size(item);
    group.recent += times(item).filter(time => time !== null && now - time <= 14 * DAY).length;
    const time = at(item);
    if (time !== null && (group.latest === null || time > group.latest)) group.latest = time;
  }
  const byLatest = (a: ProjectGroup<T>, b: ProjectGroup<T>) => (b.latest ?? 0) - (a.latest ?? 0) || (a.label ?? '').localeCompare(b.label ?? '');
  const byName = (a: ProjectGroup<T>, b: ProjectGroup<T>) => Number(a.key === '') - Number(b.key === '')
    || (a.label ?? '').localeCompare(b.label ?? '', undefined, { sensitivity: 'base', numeric: true }) || a.key.localeCompare(b.key);
  const groups = [...found.values()].map(({ scratch, recent, ...group }) => ({ ...group, noise: isNoise({ ...group, scratch, recent }, now) }));
  groups.sort(options.order === 'name' ? byName : byLatest);
  if (!options.foldNoise) return groups;
  const real = groups.filter(group => !group.noise), noise = groups.filter(group => group.noise);
  if (!noise.length) return real;
  const scratchItems = noise.flatMap(group => group.items).sort((a, b) => (at(b) ?? 0) - (at(a) ?? 0));
  const latest = noise.reduce<number | null>((max, group) => group.latest !== null && (max === null || group.latest > max) ? group.latest : max, null);
  return [...real, { key: SCRATCH_KEY, label: null, configured: false, private: false, noise: true, items: scratchItems, count: noise.reduce((sum, group) => sum + group.count, 0), latest }];
}

/** A short stable hash for fold keys: a project name never enters browser storage. */
export function foldKey(key: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) { hash ^= key.charCodeAt(i); hash = Math.imul(hash, 0x01000193); }
  return (hash >>> 0).toString(36);
}
