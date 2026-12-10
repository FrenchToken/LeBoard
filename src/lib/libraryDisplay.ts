import { TREE_VIEW_MODES, type TreeViewMode } from './libraryFolders';
import type { CatalogueEntry } from '../../shared/catalogue';
import { libraryType, projectLabel } from '../../shared/artifact-library';

export const LIBRARY_DISPLAY_KEY = 'master-board:library:display';
/** `tags` is kind · project as quiet words, with "Needs you" first when a card is open (Library v2, 15 Nov 2026). */
export const LIBRARY_COLUMNS = ['tags', 'needs', 'from', 'kind', 'project', 'origin', 'lifetime', 'ticket', 'pr', 'updated', 'created', 'opened'] as const;
export type LibraryColumn = typeof LIBRARY_COLUMNS[number];
export interface LibraryDisplay {
  /**
   * 2: the columns empty or "Unknown" on most rows left the default once. Later choices stay the owner's.
   * 3 (#443): the tree became the Library's main view; a choice saved before it opens the tree once, then stays his.
   */
  v: 3;
  /** `tree` (#443, owner 18 Nov 2026: « Un arbre à gauche »): projects › kinds › pages. Table and Groups stay as second views. */
  mode: 'tree' | 'map' | 'table' | 'groups';
  /** W5: which Notion-style nested hierarchy the Library tree builds. */
  treeView: TreeViewMode;
  columns: LibraryColumn[];
  sort: LibraryColumn | 'title';
  dir: 'asc' | 'desc';
  group: 'kind' | 'project' | 'origin';
  leave: 'week' | 'answered' | 'manual';
  widths: Partial<Record<LibraryColumn | 'title', number>>;
}
export const PROJECT_COLUMNS: LibraryColumn[] = ['needs', 'kind', 'project', 'origin', 'lifetime', 'updated', 'opened'];
export const OLD_COLUMNS: LibraryColumn[] = ['needs', 'from', 'kind', 'lifetime', 'updated', 'created', 'opened'];
export const DEFAULT_COLUMNS: LibraryColumn[] = ['tags', 'updated'];
const DROPPED: LibraryColumn[] = ['needs', 'origin', 'lifetime', 'opened'];
/** A saved choice from before v2: the four mostly empty columns leave, and Kind and Project become one Kind · project column. */
function migrateColumns(columns: LibraryColumn[]): LibraryColumn[] {
  const kept = columns.filter(id => !DROPPED.includes(id));
  const at = kept.findIndex(id => id === 'kind' || id === 'project');
  if (at < 0) return kept;
  const rest = kept.filter(id => id !== 'kind' && id !== 'project' && id !== 'tags');
  return [...rest.slice(0, at), 'tags', ...rest.slice(at)];
}
export const DEFAULT_LIBRARY_DISPLAY: LibraryDisplay = { v: 3, mode: 'tree', treeView: 'project', columns: DEFAULT_COLUMNS, sort: 'updated', dir: 'desc', group: 'kind', leave: 'week', widths: {} };
export function parseLibraryDisplay(raw: string | null): LibraryDisplay {
  try {
    const saved = JSON.parse(raw ?? 'null');
    if (!saved || typeof saved !== 'object') return { ...DEFAULT_LIBRARY_DISPLAY };
    const widths: LibraryDisplay['widths'] = {};
    for (const column of ['title', ...LIBRARY_COLUMNS] as const) {
      const width = saved.widths?.[column];
      if (Number.isFinite(width) && width >= 70 && width <= 800) widths[column] = width;
    }
    const current = saved.v === 2 || saved.v === 3;
    const valid: LibraryColumn[] | null = Array.isArray(saved.columns) ? [...new Set<LibraryColumn>(saved.columns.filter((id: LibraryColumn) => LIBRARY_COLUMNS.includes(id)))] : null;
    // The saved sort stays as it is, even when its column left the default (owner, 15 Nov 2026: keep today's sort).
    const sort: LibraryDisplay['sort'] = saved.sort === 'title' || LIBRARY_COLUMNS.includes(saved.sort) ? saved.sort : 'updated';
    const dir: LibraryDisplay['dir'] = saved.dir === 'asc' ? 'asc' : 'desc';
    // Before v3 every visit saved `table`: that was the default, not a choice, so it opens the tree once.
    const mode: LibraryDisplay['mode'] = saved.v === 3 && (saved.mode === 'map' || saved.mode === 'table' || saved.mode === 'groups') ? saved.mode : 'tree';
    const treeView: TreeViewMode = (TREE_VIEW_MODES as readonly string[]).includes(saved.treeView) ? saved.treeView : 'project';
    return { v: 3, mode, treeView,
      columns: valid ? current ? valid : migrateColumns(valid) : DEFAULT_COLUMNS,
      sort, dir, group: ['project', 'origin'].includes(saved.group) ? saved.group : 'kind',
      leave: ['answered', 'manual'].includes(saved.leave) ? saved.leave : 'week', widths };
  } catch { return { ...DEFAULT_LIBRARY_DISPLAY }; }
}

/** Filing is a view only. Open questions never disappear into a quiet group. */
export function isTemporary(entry: CatalogueEntry): boolean {
  return entry.publicationReason === 'question' || entry.purpose === 'decide' || entry.purpose === 'status' || entry.kind === 'decision'
    || entry.reason === 'work-notes' || entry.reason === 'status';
}
export function librarySection(entry: CatalogueEntry, now: number, leave: LibraryDisplay['leave'] = 'week'): 'active' | 'answered' | 'archived' {
  if (entry.openCards.length) return 'active';
  if (entry.replacedBy) return 'archived';
  if (entry.archivedAt || entry.tier === 'quiet' && entry.reason === 'fact') return 'archived';
  if (entry.kept) return 'active';
  const changed = Date.parse(entry.at);
  if (isTemporary(entry) && (leave === 'week' && Number.isFinite(changed) && now - changed >= 7 * 864e5 || leave === 'answered' && entry.read)) return 'answered';
  return entry.tier === 'quiet' && !isTemporary(entry) ? 'archived' : 'active';
}

export function displaySort(rows: CatalogueEntry[], display: LibraryDisplay, nameOf: (entry: CatalogueEntry) => string): CatalogueEntry[] {
  const value = (entry: CatalogueEntry): string | number => {
    switch (display.sort) {
      case 'title': return entry.title.toLocaleLowerCase();
      case 'needs': return entry.openCards.length;
      case 'from': return nameOf(entry).toLocaleLowerCase();
      case 'tags': return `${libraryType(entry)} ${entry.project ? projectLabel(entry.project).toLocaleLowerCase() : ''}`;
      case 'kind': return libraryType(entry);
      case 'project': return entry.project ? projectLabel(entry.project).toLocaleLowerCase() : '';
      case 'origin': return entry.initiative ?? '';
      case 'lifetime': return isTemporary(entry) ? 1 : 0;
      case 'ticket': return entry.ticket?.ref ?? '';
      case 'pr': return entry.pullRequests[0]?.ref ?? '';
      case 'updated': return Date.parse(entry.at) || 0;
      case 'created': return Date.parse(entry.createdAt) || 0;
      case 'opened': return entry.opens;
    }
  };
  const sign = display.dir === 'asc' ? 1 : -1;
  return [...rows].sort((a, b) => {
    const x = value(a), y = value(b);
    // #443: the importance × learning order left the Library (owner, 18 Nov 2026); the chosen column decides.
    return (x < y ? -1 : x > y ? 1 : 0) * sign || (Date.parse(b.at) || 0) - (Date.parse(a.at) || 0) || a.key.localeCompare(b.key);
  });
}
