import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import type { MorePage, MorePageKind } from '../shared/more-pages';
import type { ObserverRule } from './observer-filter';
import type { BoardService } from './service';

export const MORE_PAGES_GET_ROUTES: Readonly<Record<string, ObserverRule>> = {
  '/api/more-pages': 'filtered',
};

const KIND_SCHEMA = z.enum(['note', 'board', 'link']);

const CREATE_SCHEMA = z.object({
  title: z.string().trim().min(1).max(160),
  kind: KIND_SCHEMA.optional().default('note'),
  url: z.string().trim().max(2000).nullable().optional(),
  body: z.string().max(40_000).nullable().optional(),
});

const UPDATE_SCHEMA = z.object({
  title: z.string().trim().min(1).max(160).optional(),
  kind: KIND_SCHEMA.optional(),
  url: z.string().trim().max(2000).nullable().optional(),
  body: z.string().max(40_000).nullable().optional(),
});

const REORDER_SCHEMA = z.object({
  ids: z.array(z.string().min(1)).max(200),
});

interface MorePageRow {
  id: string;
  title: string;
  kind: string;
  url: string | null;
  body: string | null;
  position: number;
  created_at: string;
  updated_at: string;
}

function sanitizeUrl(kind: MorePageKind, raw: string | null | undefined): string | null {
  const value = (raw ?? '').trim();
  if (!value) return null;
  if (kind === 'board') {
    return value.startsWith('/') ? value : `/${value}`;
  }
  if (kind === 'link') {
    try {
      const parsed = new URL(value);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return parsed.toString();
    } catch {
      return null;
    }
    return null;
  }
  return value.startsWith('/') || /^https?:\/\//i.test(value) ? value : null;
}

function toPage(row: MorePageRow): MorePage {
  const kind: MorePageKind = row.kind === 'board' || row.kind === 'link' ? row.kind : 'note';
  return {
    id: row.id,
    title: row.title,
    kind,
    url: row.url,
    body: row.body,
    position: row.position,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class MorePagesStore {
  constructor(private readonly db: DatabaseSync) {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS more_pages (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        kind TEXT NOT NULL DEFAULT 'note',
        url TEXT,
        body TEXT,
        position INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )
    `);
  }

  list(): MorePage[] {
    const rows = this.db
      .prepare('SELECT id, title, kind, url, body, position, created_at, updated_at FROM more_pages ORDER BY position ASC, created_at ASC')
      .all() as unknown as MorePageRow[];
    return rows.map(toPage);
  }

  get(id: string): MorePage | null {
    const row = this.db
      .prepare('SELECT id, title, kind, url, body, position, created_at, updated_at FROM more_pages WHERE id = ?')
      .get(id) as MorePageRow | undefined;
    return row ? toPage(row) : null;
  }

  create(input: z.infer<typeof CREATE_SCHEMA>, now: Date = new Date()): MorePage {
    const id = `more:${randomUUID()}`;
    const nowIso = now.toISOString();
    const maxRow = this.db.prepare('SELECT COALESCE(MAX(position), -1) AS max_pos FROM more_pages').get() as { max_pos: number } | undefined;
    const position = (maxRow?.max_pos ?? -1) + 1;
    const url = sanitizeUrl(input.kind, input.url);
    const body = input.body?.trim() ? input.body : null;
    this.db
      .prepare(
        `INSERT INTO more_pages (id, title, kind, url, body, position, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, input.title, input.kind, url, body, position, nowIso, nowIso);
    return this.get(id)!;
  }

  update(id: string, input: z.infer<typeof UPDATE_SCHEMA>, now: Date = new Date()): MorePage | null {
    const existing = this.get(id);
    if (!existing) return null;
    const kind = input.kind ?? existing.kind;
    const title = input.title ?? existing.title;
    const url = input.url !== undefined ? sanitizeUrl(kind, input.url) : existing.url;
    const body = input.body !== undefined ? (input.body?.trim() ? input.body : null) : existing.body;
    const nowIso = now.toISOString();
    this.db
      .prepare('UPDATE more_pages SET title = ?, kind = ?, url = ?, body = ?, updated_at = ? WHERE id = ?')
      .run(title, kind, url, body, nowIso, id);
    return this.get(id);
  }

  reorder(ids: readonly string[]): MorePage[] {
    const stmt = this.db.prepare('UPDATE more_pages SET position = ? WHERE id = ?');
    ids.forEach((id, index) => {
      stmt.run(index, id);
    });
    return this.list();
  }

  remove(id: string): boolean {
    const res = this.db.prepare('DELETE FROM more_pages WHERE id = ?').run(id);
    return Number(res.changes) > 0;
  }
}

export function registerMorePagesRoutes(
  app: Hono,
  service: BoardService,
  options: { ownerOnly: (c: Context) => Response | null },
) {
  const store = new MorePagesStore(service.store.db);

  app.get('/api/more-pages', (c) => {
    return c.json({ pages: store.list() });
  });

  app.post('/api/more-pages', async (c) => {
    const refused = options.ownerOnly(c);
    if (refused) return refused;
    const parsed = CREATE_SCHEMA.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'INVALID_MORE_PAGE', issues: parsed.error.issues }, 400);
    return c.json({ page: store.create(parsed.data) }, 201);
  });

  app.patch('/api/more-pages/:id', async (c) => {
    const refused = options.ownerOnly(c);
    if (refused) return refused;
    const parsed = UPDATE_SCHEMA.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'INVALID_MORE_PAGE', issues: parsed.error.issues }, 400);
    const updated = store.update(c.req.param('id'), parsed.data);
    if (!updated) return c.json({ error: 'NOT_FOUND' }, 404);
    return c.json({ page: updated });
  });

  app.post('/api/more-pages/reorder', async (c) => {
    const refused = options.ownerOnly(c);
    if (refused) return refused;
    const parsed = REORDER_SCHEMA.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'INVALID_REORDER', issues: parsed.error.issues }, 400);
    return c.json({ pages: store.reorder(parsed.data.ids) });
  });

  app.delete('/api/more-pages/:id', (c) => {
    const refused = options.ownerOnly(c);
    if (refused) return refused;
    const deleted = store.remove(c.req.param('id'));
    if (!deleted) return c.json({ error: 'NOT_FOUND' }, 404);
    return c.json({ ok: true });
  });
}
