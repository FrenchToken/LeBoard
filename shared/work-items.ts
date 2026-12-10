import type { ProjectHomeFile, ProjectHomePage, ProjectHomeUrl } from './work-projects';

/*
 * A Work item as a page (15/11): a GitHub issue, a local task or a to-do, with a title he can rename and a
 * Markdown body he and the agents can edit. The body's revision is a hash of its text: a save names the text it
 * started from, so a stale write is refused (409) whatever store holds the body.
 */

/** The body cap of every item: the same as a local task body. It fits the API's 64 KB request limit. */
export const WORK_ITEM_BODY_MAX = 20_000;
export const WORK_ITEM_TITLE_MAX = 180;

export type WorkItemKind = 'github' | 'local' | 'todo';
export type WorkItemSource =
  | { kind: 'github'; repository: string; number: number; url: string | null; state: 'open' | 'closed' | 'draft'; syncedAt: string | null }
  | { kind: 'local' }
  | { kind: 'todo' };

/** `GET /api/work/items/:id/page`. Linked pages carry metadata only, never a page body. */
export interface WorkItemPage {
  creator?: { name: string; runMode: 'direct' | 'subagent' };
  /** The canonical id: `github:<node>`, `local:<uuid>` or a to-do row id. */
  id: string;
  kind: WorkItemKind;
  title: string;
  /** Markdown. A GitHub issue's own body; a local task's body; a to-do's Board body. */
  body: string;
  /** The body's revision: send it back as `expectedRevision` with a body change. */
  revision: string;
  /** False when the source cannot take a write (a GitHub draft without an issue). */
  writable: boolean;
  source: WorkItemSource;
  pages: ProjectHomePage[];
  files: ProjectHomeFile[];
  urls: ProjectHomeUrl[];
}

/**
 * `PATCH /api/work/items/:id`. A title change names the title it replaces (`expectedTitle`); a body change names the
 * body revision it started from (`expectedRevision`). Either refusal is `WORK_ITEM_STALE` with the current text.
 */
export interface WorkItemPatch {
  title?: string;
  expectedTitle?: string;
  body?: string;
  expectedRevision?: string;
}

/** A 409 refusal's detail: what the item holds now. */
export interface WorkItemCurrent {
  title: string;
  body: string;
  revision: string;
}

/**
 * The Work page opens an item with `?item=<key>`. A board card key is `<projectId>::<ticketId>` for a GitHub
 * project membership, `todo-row:<rowId>` for a to-do tile, or the bare id elsewhere. The page reads the canonical id.
 */
export function workItemId(key: string): string {
  if (key.startsWith('todo-row:')) return key.slice('todo-row:'.length);
  const at = key.lastIndexOf('::');
  return at >= 0 ? key.slice(at + 2) : key;
}
