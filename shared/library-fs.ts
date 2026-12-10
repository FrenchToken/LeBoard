/*
 * Notion-style nested filesystem & Obsidian-style document graph for the Library:
 * - Arbitrary nested folder paths (`folderPath`, e.g. "Architecture/Voice/Realtime")
 * - Document-under-document sub-page imbrication (`parentKey`, e.g. "artifact:system-spec")
 * - Cross-document links extracted from `/artifacts/<id>`, `/bibliotheque/<id>`, and Obsidian `[[id]]` wikilinks.
 */

export const MAX_FOLDER_DEPTH = 8;
export const MAX_FOLDER_SEGMENT_LENGTH = 60;
export const MAX_FOLDER_PATH_LENGTH = 240;

/**
 * Normalizes a nested folder path like " /Architecture // Voice / Realtime/ " into "Architecture/Voice/Realtime".
 * Returns null if empty or invalid. Strips traversal segments (`.` and `..`) and control chars.
 */
export function normalizeFolderPath(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const segments = raw
    .replace(/\\/g, '/')
    .split('/')
    .map(part => part.replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim())
    .filter(part => part.length > 0 && part !== '.' && part !== '..')
    .slice(0, MAX_FOLDER_DEPTH)
    .map(part => part.slice(0, MAX_FOLDER_SEGMENT_LENGTH).trim())
    .filter(Boolean);
  if (!segments.length) return null;
  const joined = segments.join('/');
  return joined.length <= MAX_FOLDER_PATH_LENGTH ? joined : joined.slice(0, MAX_FOLDER_PATH_LENGTH).replace(/\/+$/, '') || null;
}

/** Splits a normalized folder path into segments. */
export function folderSegments(path: string | null | undefined): string[] {
  const clean = normalizeFolderPath(path);
  return clean ? clean.split('/') : [];
}

/** Parent folder path, or null when already at root. */
export function parentFolderPath(path: string | null | undefined): string | null {
  const segs = folderSegments(path);
  return segs.length > 1 ? segs.slice(0, -1).join('/') : null;
}

/** True when `candidate` is equal to `ancestor` or nested inside `ancestor`. */
export function isFolderDescendant(candidate: string | null | undefined, ancestor: string): boolean {
  const clean = normalizeFolderPath(candidate);
  const root = normalizeFolderPath(ancestor);
  if (!clean || !root) return false;
  return clean === root || clean.startsWith(`${root}/`);
}

/**
 * Extracts referenced document ids/keys from Markdown or HTML text:
 * - Board paths: `/artifacts/<id>`, `/bibliotheque/<id>`, `/library/<id>`
 * - Obsidian wikilinks: `[[<id>]]`, `[[<id>|Label]]`, `[[artifact:<id>]]`, `[[page:<id>]]`
 */
export function extractDocumentRefs(text: string): { id: string; store?: 'page' | 'artifact' }[] {
  if (!text) return [];
  const seen = new Set<string>();
  const out: { id: string; store?: 'page' | 'artifact' }[] = [];
  const push = (id: string, store?: 'page' | 'artifact') => {
    const clean = id.trim().toLowerCase().replace(/\.+$/, '');
    if (!clean || clean.length > 120) return;
    const dedup = `${store ?? '*'}:${clean}`;
    if (seen.has(dedup)) return;
    seen.add(dedup);
    out.push(store ? { id: clean, store } : { id: clean });
  };

  // Board relative or loopback URLs
  const urlRe = /(?:^|[^a-zA-Z0-9_/-])(?:https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):\d+)?\/(artifacts|bibliotheque|library)\/([a-z0-9][a-z0-9._-]{0,119})(?![a-z0-9._-])/gi;
  for (const m of text.matchAll(urlRe)) {
    const seg = m[1].toLowerCase();
    const id = m[2].toLowerCase().replace(/\.+$/, '');
    if (id === 'decisions' || id === 'feedback' || id === 'deleted' || id === 'sources') continue;
    push(id, seg === 'artifacts' ? 'page' : 'artifact');
  }

  // Obsidian [[target]] or [[target|label]] wikilinks
  const wikiRe = /\[\[\s*([^\[\]|\n#]{1,120})(?:#[^\[\]|\n]*)?(?:\|[^\[\]\n]*)?\s*\]\]/g;
  for (const m of text.matchAll(wikiRe)) {
    const raw = m[1].trim();
    const prefixed = /^(page|artifact):([a-z0-9][a-z0-9._-]{0,119})$/i.exec(raw);
    if (prefixed) {
      push(prefixed[2], prefixed[1].toLowerCase() as 'page' | 'artifact');
    } else if (/^[a-z0-9][a-z0-9._-]{0,119}$/i.test(raw)) {
      push(raw);
    } else {
      // Allow matching by normalized title slug too
      const slug = raw.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
      if (slug) push(slug);
    }
  }
  return out;
}

/** A persisted custom folder in the Library FS (allows empty folders & explicit hierarchy). */
export interface LibraryFolderRecord {
  id: string;
  /** Config project id, local project key (`local:<id>`), or null for root/unassigned. */
  project: string | null;
  /** Normalized nested path, e.g. "Architecture/Voice". */
  path: string;
  createdAt: string;
}

export interface LibraryMapNode {
  key: string;
  id: string;
  store: 'page' | 'artifact' | 'course';
  title: string;
  kind: string;
  project: string | null;
  projectLabel: string;
  localProjectIds: string[];
  folderPath: string | null;
  parentKey: string | null;
  url: string;
  read: boolean;
  needs: string | null;
  openCards: number;
  native: boolean;
  at: string;
  inDegree: number;
  outDegree: number;
}

export interface LibraryMapEdge {
  source: string;
  target: string;
  kind: 'parent' | 'link';
}

export interface LibraryMapPayload {
  nodes: LibraryMapNode[];
  edges: LibraryMapEdge[];
  folders: LibraryFolderRecord[];
  generatedAt: string;
}

export const FOLDER_KEY_PREFIX = 'fs:';
export function fsFolderKey(projectScope: string, path: string): string {
  return `${FOLDER_KEY_PREFIX}${projectScope}::${path}`;
}

export function parseFsFolderKey(key: string): { projectScope: string; path: string } | null {
  if (!key.startsWith(FOLDER_KEY_PREFIX)) return null;
  const rest = key.slice(FOLDER_KEY_PREFIX.length);
  const idx = rest.indexOf('::');
  if (idx < 0) return null;
  return { projectScope: rest.slice(0, idx), path: rest.slice(idx + 2) };
}


export type SlashTriggerMode = 'menu' | 'ia' | 'image' | 'page' | 'link' | 'agent';

export interface SlashTriggerMatch {
  mode: SlashTriggerMode;
  from: number;
  to: number;
  query: string;
  /** Original slash keyword when matched (e.g. "coach", "ia", "image"), for optional pre-selection. */
  command?: string;
}

/**
 * Pure detector for Notion slash commands (`/`, `/ia`, `/image`, `/page`, `/agent`, `/link`)
 * and Obsidian `[[...` triggers right before the caret.
 */
export function detectSlashTrigger(textBefore: string, cursorPos: number): SlashTriggerMatch | null {
  const wiki = /\[\[([^\[\]\n]{0,80})$/.exec(textBefore);
  if (wiki) {
    return {
      mode: 'link',
      from: cursorPos - wiki[0].length,
      to: cursorPos,
      query: wiki[1].trim(),
    };
  }
  const slash = /(?:^|\s)(\/(page|subpage|sous-page|link|doc|ia|ai|ask|write_ia|write|image|image_ia|img|visuel|schema|agent|coach|tutor|tuteur|t3))(?:\s+([^\n]{0,160}))?$/i.exec(textBefore);
  if (slash) {
    const tokenStart = cursorPos - slash[0].length + (slash[0].startsWith(' ') || slash[0].startsWith('\t') ? 1 : 0);
    const cmd = slash[2].toLowerCase();
    const query = (slash[3] ?? '').trim();
    if (cmd === 'link') {
      return { mode: 'link', from: tokenStart, to: cursorPos, query };
    }
    if (cmd === 'page' || cmd === 'subpage' || cmd === 'sous-page' || cmd === 'doc') {
      return { mode: 'page', from: tokenStart, to: cursorPos, query };
    }
    if (cmd === 'ia' || cmd === 'ai' || cmd === 'ask' || cmd === 'write_ia' || cmd === 'write') {
      return { mode: 'ia', from: tokenStart, to: cursorPos, query, command: cmd };
    }
    if (cmd === 'image' || cmd === 'image_ia' || cmd === 'img' || cmd === 'visuel' || cmd === 'schema') {
      return { mode: 'image', from: tokenStart, to: cursorPos, query, command: cmd };
    }
    return { mode: 'agent', from: tokenStart, to: cursorPos, query, command: cmd };
  }
  // General `/` palette at start of paragraph or after whitespace (never inside URLs/paths).
  const menu = /(?:^|\s)(\/([a-z0-9_-]{0,24}))$/i.exec(textBefore);
  if (menu) {
    const tokenStart = cursorPos - menu[0].length + (menu[0].startsWith(' ') || menu[0].startsWith('\t') ? 1 : 0);
    return {
      mode: 'menu',
      from: tokenStart,
      to: cursorPos,
      query: (menu[2] ?? '').trim().toLowerCase(),
    };
  }
  return null;
}
