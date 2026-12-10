import type { Context, Hono } from 'hono';
import { z } from 'zod';
import type { BoardService } from './service';
import {
  T3ThreadPrefPatchSchema,
  type T3ThreadPref,
  type T3ThreadPrefPatch,
  type T3ThreadPrefsView,
} from '../shared/t3-chat';

type PrefRow = {
  thread_id: string;
  pinned: number;
  pinned_at: string | null;
  project_mode: number;
  custom_title: string | null;
  archived: number;
  parent_override: string | null;
  updated_at: string;
};

function rowToPref(row: PrefRow): T3ThreadPref {
  const projectMode = row.project_mode === 1;
  const pinned = projectMode || row.pinned === 1;
  return {
    threadId: row.thread_id,
    pinned,
    pinnedAt: pinned ? row.pinned_at : null,
    projectMode,
    customTitle: row.custom_title,
    archived: row.archived === 1,
    parentOverride: row.parent_override,
    updatedAt: row.updated_at,
  };
}

const isObserverRequest = (c: Context) =>
  c.req.query('observer') === '1' || /\bmb_observer=1\b/u.test(c.req.header('cookie') ?? '');

function defaultOwnerOnly(c: Context): Response | null {
  if (isObserverRequest(c)) return c.json({ error: 'Observer mode is read-only.', code: 'OBSERVER_READ_ONLY' }, 403);
  const site = c.req.header('sec-fetch-site');
  if ((site !== undefined && site !== 'same-origin') || c.req.header('x-master-board-action') !== 'local') {
    return c.json({ error: 'Action autorisée seulement depuis le board local.', code: 'INVALID_ORIGIN' }, 403);
  }
  return null;
}

export interface T3ThreadPrefsStore {
  list(): Record<string, T3ThreadPref>;
  get(threadId: string): T3ThreadPref | null;
  patch(input: T3ThreadPrefPatch): { pref: T3ThreadPref; prefs: Record<string, T3ThreadPref> };
}

/** Lazy-initialized SQLite store for local Board preferences layered on top of T3 Code threads. */
export function createT3ThreadPrefsStore(service: BoardService): T3ThreadPrefsStore {
  let opened: BoardService['store']['db'] | null = null;
  const db = () => {
    if (opened) return opened;
    opened = service.store.db;
    opened.exec(
      'CREATE TABLE IF NOT EXISTS t3_thread_prefs(' +
        'thread_id TEXT PRIMARY KEY,' +
        'pinned INTEGER NOT NULL DEFAULT 0,' +
        'pinned_at TEXT,' +
        'project_mode INTEGER NOT NULL DEFAULT 0,' +
        'custom_title TEXT,' +
        'archived INTEGER NOT NULL DEFAULT 0,' +
        'parent_override TEXT,' +
        'updated_at TEXT NOT NULL' +
      ')',
    );
    return opened;
  };

  const get = (threadId: string): T3ThreadPref | null => {
    const row = db()
      .prepare('SELECT thread_id,pinned,pinned_at,project_mode,custom_title,archived,parent_override,updated_at FROM t3_thread_prefs WHERE thread_id=?')
      .get(threadId) as PrefRow | undefined;
    return row ? rowToPref(row) : null;
  };

  const list = (): Record<string, T3ThreadPref> => {
    const rows = db()
      .prepare('SELECT thread_id,pinned,pinned_at,project_mode,custom_title,archived,parent_override,updated_at FROM t3_thread_prefs ORDER BY updated_at DESC, thread_id ASC')
      .all() as PrefRow[];
    const out: Record<string, T3ThreadPref> = {};
    for (const row of rows) {
      const pref = rowToPref(row);
      out[pref.threadId] = pref;
    }
    return out;
  };

  const patch = (input: T3ThreadPrefPatch): { pref: T3ThreadPref; prefs: Record<string, T3ThreadPref> } => {
    const existing = get(input.threadId);
    const now = new Date().toISOString();

    let pinned = input.pinned ?? existing?.pinned ?? false;
    let projectMode = input.projectMode ?? existing?.projectMode ?? false;
    let pinnedAt: string | null = existing?.pinnedAt ?? null;

    // Enforce invariant: Project Mode implies pinned; unpinning disables Project Mode.
    if (input.projectMode === true) {
      projectMode = true;
      pinned = true;
      pinnedAt = pinnedAt ?? now;
    } else if (input.pinned === false) {
      pinned = false;
      projectMode = false;
      pinnedAt = null;
    } else if (input.pinned === true) {
      pinned = true;
      pinnedAt = pinnedAt ?? now;
    } else if (pinned) {
      pinnedAt = pinnedAt ?? now;
    } else {
      pinnedAt = null;
    }

    const customTitle =
      input.customTitle !== undefined
        ? (input.customTitle?.trim() || null)
        : (existing?.customTitle ?? null);

    const archived = input.archived ?? existing?.archived ?? false;

    const parentOverride =
      input.parentOverride !== undefined
        ? (input.parentOverride?.trim() || null)
        : (existing?.parentOverride ?? null);

    db()
      .prepare(
        'INSERT INTO t3_thread_prefs(thread_id,pinned,pinned_at,project_mode,custom_title,archived,parent_override,updated_at) ' +
        'VALUES(?,?,?,?,?,?,?,?) ' +
        'ON CONFLICT(thread_id) DO UPDATE SET ' +
        'pinned=excluded.pinned,pinned_at=excluded.pinned_at,project_mode=excluded.project_mode,' +
        'custom_title=excluded.custom_title,archived=excluded.archived,parent_override=excluded.parent_override,' +
        'updated_at=excluded.updated_at',
      )
      .run(
        input.threadId,
        pinned ? 1 : 0,
        pinnedAt,
        projectMode ? 1 : 0,
        customTitle,
        archived ? 1 : 0,
        parentOverride,
        now,
      );

    const pref: T3ThreadPref = {
      threadId: input.threadId,
      pinned,
      pinnedAt,
      projectMode,
      customTitle,
      archived,
      parentOverride,
      updatedAt: now,
    };
    return { pref, prefs: list() };
  };

  return { list, get, patch };
}

export function t3ThreadPrefsApi(
  app: Hono,
  prefsStore: T3ThreadPrefsStore,
  options: { ownerOnly?: (c: Context) => Response | null } = {},
): void {
  const guardOwner = options.ownerOnly ?? defaultOwnerOnly;

  app.get('/api/t3/prefs', (c) => {
    c.header('cache-control', 'no-store');
    const view: T3ThreadPrefsView = { prefs: prefsStore.list() };
    return c.json(view);
  });

  app.post('/api/t3/prefs', async (c) => {
    const denied = guardOwner(c);
    if (denied) return denied;
    try {
      const body = T3ThreadPrefPatchSchema.parse(await c.req.json());
      return c.json(prefsStore.patch(body));
    } catch (error) {
      if (error instanceof z.ZodError) {
        return c.json({ error: 'Invalid T3 thread preference payload.', code: 'T3_PREF_INVALID' }, 400);
      }
      throw error;
    }
  });
}
