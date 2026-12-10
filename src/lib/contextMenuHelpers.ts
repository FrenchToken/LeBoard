import { isFolderDescendant, normalizeFolderPath, parentFolderPath } from '../../shared/library-fs';
import type { TreeFolderNode } from './libraryFolders';

/**
 * Pure helpers for right-click context menus across Library and Work surfaces.
 */

/** True when a tree folder can host new pages or subfolders (project roots, local projects, custom FS folders, unassigned). */
export function folderSupportsFsCreate(
  node: Pick<TreeFolderNode, 'key' | 'isCustomFolder' | 'localProjectId' | 'projectScope' | 'private' | 'kind' | 'icon'>,
  locked: boolean,
): boolean {
  if (locked || node.private || node.kind || node.icon === 'topic') return false;
  return Boolean(node.isCustomFolder || node.localProjectId || node.projectScope === node.key);
}

/**
 * Resolves a folder rename input against its current normalized FS path.
 * - Bare name (no slash): renames the leaf inside the same parent directory.
 * - Path with slash: moves/renames to that normalized path.
 * - Returns null when empty, invalid, or moving a folder inside itself.
 */
export function resolveFolderRenamePath(oldPath: string, rawInput: string): string | null {
  const cleanOld = normalizeFolderPath(oldPath);
  if (!cleanOld) return null;
  const trimmed = rawInput.trim();
  if (!trimmed) return null;
  const hasSlash = trimmed.includes('/') || trimmed.includes('\\');
  const candidate = hasSlash
    ? normalizeFolderPath(trimmed)
    : (() => {
        const parent = parentFolderPath(cleanOld);
        return normalizeFolderPath(parent ? `${parent}/${trimmed}` : trimmed);
      })();
  if (!candidate) return null;
  if (candidate !== cleanOld && isFolderDescendant(candidate, cleanOld)) return null;
  return candidate;
}

/** Human-readable copyable path for a Library tree folder (prefers custom FS path, else localized breadcrumb trail). */
export function folderCopyPath(
  node: Pick<TreeFolderNode, 'fsPath' | 'key'>,
  trailLabels: readonly string[],
): string {
  if (node.fsPath) return node.fsPath;
  const joined = trailLabels.map(part => part.trim()).filter(Boolean).join('/');
  return joined || node.key;
}

/** Canonical ID copied from a Work list row or board card (`#123` for GitHub issues, else the Board ticket/todo ID). */
export function workItemCopyId(item: {
  github: number | null;
  item: { kind: 'ticket'; entry: { ticket: { id: string } } } | { kind: 'todo'; row: { id: string } };
}): string {
  if (item.github !== null) return `#${item.github}`;
  return item.item.kind === 'ticket' ? item.item.entry.ticket.id : item.item.row.id;
}
