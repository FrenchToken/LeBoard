import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import {
  COLLECTION_PRESETS,
  type Collection,
  type CollectionAction,
  type CollectionActivity,
  type CollectionColumn,
  type CollectionDetail,
  type CollectionPreset,
  type CollectionRecord,
  type CollectionSummary,
  type CollectionViewKind,
} from '../shared/collections';
import { isCareerText } from '../shared/private-text';
import type { ObserverRule } from './observer-filter';
import type { BoardService } from './service';

export const COLLECTIONS_GET_ROUTES: Readonly<Record<string, ObserverRule>> = {
  '/api/collections': 'filtered',
  '/api/collections/:id': 'filtered',
};

const COLUMN_TYPE_SCHEMA = z.enum([
  'text',
  'longtext',
  'select',
  'multiselect',
  'number',
  'currency',
  'checkbox',
  'url',
  'email',
  'date',
  'relation',
]);

const PRESET_SCHEMA = z.enum(['crm', 'cofounders', 'startups', 'hiring', 'custom']);
const VIEW_SCHEMA = z.enum(['table', 'board']);

const COLUMN_SCHEMA = z.object({
  id: z.string().trim().min(1).max(64).regex(/^[a-zA-Z0-9_-]+$/),
  name: z.string().trim().min(1).max(80),
  type: COLUMN_TYPE_SCHEMA.default('text'),
  visibleInTable: z.boolean().default(true),
  options: z.array(z.string().trim().min(1).max(80)).max(60).optional(),
  currency: z.string().trim().max(8).optional(),
});

const ACTION_SCHEMA = z.object({
  id: z.string().trim().min(1).max(64),
  label: z.string().trim().min(1).max(60),
  kind: z.enum(['agent_prompt', 'set_stage', 'mark_done']),
  promptTemplate: z.string().max(1500).optional(),
  stageValue: z.string().max(80).optional(),
});

const CREATE_COLLECTION_SCHEMA = z.object({
  title: z.string().trim().min(1).max(160),
  slug: z.string().trim().min(1).max(100).optional(),
  description: z.string().max(1000).nullable().optional(),
  preset: PRESET_SCHEMA.optional().default('crm'),
  projectId: z.string().trim().max(120).nullable().optional(),
  defaultView: VIEW_SCHEMA.optional().default('table'),
  stageOptions: z.array(z.string().trim().min(1).max(60)).max(30).optional(),
  columns: z.array(COLUMN_SCHEMA).max(50).optional(),
  actions: z.array(ACTION_SCHEMA).max(16).optional(),
});

const UPDATE_COLLECTION_SCHEMA = z.object({
  title: z.string().trim().min(1).max(160).optional(),
  description: z.string().max(1000).nullable().optional(),
  projectId: z.string().trim().max(120).nullable().optional(),
  defaultView: VIEW_SCHEMA.optional(),
  stageOptions: z.array(z.string().trim().min(1).max(60)).max(30).optional(),
  columns: z.array(COLUMN_SCHEMA).max(50).optional(),
  actions: z.array(ACTION_SCHEMA).max(16).optional(),
});

const ADD_COLUMN_SCHEMA = z.object({
  id: z.string().trim().min(1).max(64).regex(/^[a-zA-Z0-9_-]+$/).optional(),
  name: z.string().trim().min(1).max(80),
  type: COLUMN_TYPE_SCHEMA.optional().default('text'),
  visibleInTable: z.boolean().optional().default(true),
  options: z.array(z.string().trim().min(1).max(80)).max(60).optional(),
  currency: z.string().trim().max(8).optional(),
});

const UPDATE_COLUMN_SCHEMA = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  type: COLUMN_TYPE_SCHEMA.optional(),
  visibleInTable: z.boolean().optional(),
  options: z.array(z.string().trim().min(1).max(80)).max(60).optional(),
  currency: z.string().trim().max(8).optional(),
});

const ACTIVITY_INPUT_SCHEMA = z.object({
  actor: z.enum(['user', 'agent']).optional().default('user'),
  kind: z.enum(['note', 'message', 'status', 'enrichment']).optional().default('note'),
  text: z.string().trim().min(1).max(4000),
});

const UPSERT_RECORD_SCHEMA = z.object({
  id: z.string().trim().min(1).max(120).optional(),
  title: z.string().trim().min(1).max(240),
  done: z.boolean().optional(),
  stage: z.string().trim().max(80).nullable().optional(),
  fields: z.record(z.string(), z.unknown()).optional(),
  notes: z.string().max(40_000).optional(),
  activity: ACTIVITY_INPUT_SCHEMA.optional(),
});

const UPDATE_RECORD_SCHEMA = z.object({
  title: z.string().trim().min(1).max(240).optional(),
  done: z.boolean().optional(),
  stage: z.string().trim().max(80).nullable().optional(),
  /** Merges into existing fields (pass null for a key to clear it). */
  fields: z.record(z.string(), z.unknown()).optional(),
  notes: z.string().max(40_000).optional(),
  archived: z.boolean().optional(),
  activity: ACTIVITY_INPUT_SCHEMA.optional(),
});

interface CollectionRow {
  id: string;
  slug: string;
  title: string;
  description: string | null;
  preset: string;
  project_id: string | null;
  default_view: string;
  stage_options_json: string;
  columns_json: string;
  actions_json: string;
  created_at: string;
  updated_at: string;
}

interface RecordRow {
  id: string;
  collection_id: string;
  title: string;
  done: number;
  stage: string | null;
  fields_json: string;
  notes: string;
  activities_json: string;
  position: number;
  archived: number;
  created_at: string;
  updated_at: string;
}

function slugify(raw: string): string {
  const base = raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 72);
  return base || `collection-${randomUUID().slice(0, 6)}`;
}

function safeJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function toCollection(row: CollectionRow): Collection {
  const preset: CollectionPreset =
    row.preset === 'cofounders' || row.preset === 'startups' || row.preset === 'hiring' || row.preset === 'custom'
      ? row.preset
      : 'crm';
  const defaultView: CollectionViewKind = row.default_view === 'board' ? 'board' : 'table';
  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    description: row.description,
    preset,
    projectId: row.project_id,
    defaultView,
    stageOptions: safeJson<string[]>(row.stage_options_json, COLLECTION_PRESETS[preset].stageOptions),
    columns: safeJson<CollectionColumn[]>(row.columns_json, COLLECTION_PRESETS[preset].columns),
    actions: safeJson<CollectionAction[]>(row.actions_json, COLLECTION_PRESETS[preset].actions),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toRecord(row: RecordRow): CollectionRecord {
  return {
    id: row.id,
    collectionId: row.collection_id,
    title: row.title,
    done: Boolean(row.done),
    stage: row.stage,
    fields: safeJson<Record<string, unknown>>(row.fields_json, {}),
    notes: row.notes ?? '',
    activities: safeJson<CollectionActivity[]>(row.activities_json, []),
    position: row.position,
    archived: Boolean(row.archived),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class CollectionsStore {
  constructor(private readonly db: DatabaseSync) {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS collections (
        id TEXT PRIMARY KEY,
        slug TEXT UNIQUE NOT NULL,
        title TEXT NOT NULL,
        description TEXT,
        preset TEXT NOT NULL DEFAULT 'crm',
        project_id TEXT,
        default_view TEXT NOT NULL DEFAULT 'table',
        stage_options_json TEXT NOT NULL DEFAULT '[]',
        columns_json TEXT NOT NULL DEFAULT '[]',
        actions_json TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS collection_records (
        id TEXT PRIMARY KEY,
        collection_id TEXT NOT NULL,
        title TEXT NOT NULL,
        done INTEGER NOT NULL DEFAULT 0,
        stage TEXT,
        fields_json TEXT NOT NULL DEFAULT '{}',
        notes TEXT NOT NULL DEFAULT '',
        activities_json TEXT NOT NULL DEFAULT '[]',
        position INTEGER NOT NULL DEFAULT 0,
        archived INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_collection_records_col
        ON collection_records(collection_id, archived, position);
    `);
  }

  list(): CollectionSummary[] {
    const rows = this.db
      .prepare('SELECT * FROM collections ORDER BY updated_at DESC, created_at DESC')
      .all() as unknown as CollectionRow[];
    const stats = this.db
      .prepare(
        `SELECT collection_id, COUNT(*) AS total, SUM(CASE WHEN done = 1 THEN 1 ELSE 0 END) AS done_count
         FROM collection_records WHERE archived = 0 GROUP BY collection_id`,
      )
      .all() as unknown as Array<{ collection_id: string; total: number; done_count: number | null }>;
    const byId = new Map(stats.map((s) => [s.collection_id, s] as const));
    return rows.map((r) => {
      const col = toCollection(r);
      const st = byId.get(col.id);
      return {
        ...col,
        recordCount: Number(st?.total ?? 0),
        doneCount: Number(st?.done_count ?? 0),
      };
    });
  }

  resolve(idOrSlug: string): Collection | null {
    const row = this.db
      .prepare('SELECT * FROM collections WHERE id = ? OR slug = ? LIMIT 1')
      .get(idOrSlug, idOrSlug) as CollectionRow | undefined;
    return row ? toCollection(row) : null;
  }

  getDetail(idOrSlug: string, includeArchived = false): CollectionDetail | null {
    const collection = this.resolve(idOrSlug);
    if (!collection) return null;
    const sql = includeArchived
      ? 'SELECT * FROM collection_records WHERE collection_id = ? ORDER BY position ASC, created_at ASC'
      : 'SELECT * FROM collection_records WHERE collection_id = ? AND archived = 0 ORDER BY position ASC, created_at ASC';
    const rows = this.db.prepare(sql).all(collection.id) as unknown as RecordRow[];
    return { collection, records: rows.map(toRecord) };
  }

  create(input: z.infer<typeof CREATE_COLLECTION_SCHEMA>, now: Date = new Date()): Collection {
    const preset: CollectionPreset = input.preset ?? 'crm';
    const tpl = COLLECTION_PRESETS[preset];
    const id = `col:${randomUUID()}`;
    const baseSlug = slugify(input.slug ?? input.title);
    let slug = baseSlug;
    let suffix = 2;
    while (this.db.prepare('SELECT 1 FROM collections WHERE slug = ?').get(slug)) {
      slug = `${baseSlug}-${suffix++}`;
    }
    const nowIso = now.toISOString();
    const stageOptions = input.stageOptions?.length ? input.stageOptions : tpl.stageOptions;
    const columns = input.columns?.length ? input.columns : tpl.columns;
    const actions = input.actions?.length ? input.actions : tpl.actions;
    this.db
      .prepare(
        `INSERT INTO collections
         (id, slug, title, description, preset, project_id, default_view, stage_options_json, columns_json, actions_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        slug,
        input.title,
        input.description ?? null,
        preset,
        input.projectId ?? null,
        input.defaultView ?? 'table',
        JSON.stringify(stageOptions),
        JSON.stringify(columns),
        JSON.stringify(actions),
        nowIso,
        nowIso,
      );
    return this.resolve(id)!;
  }

  update(idOrSlug: string, patch: z.infer<typeof UPDATE_COLLECTION_SCHEMA>, now: Date = new Date()): Collection | null {
    const existing = this.resolve(idOrSlug);
    if (!existing) return null;
    const nowIso = now.toISOString();
    this.db
      .prepare(
        `UPDATE collections SET
           title = ?, description = ?, project_id = ?, default_view = ?,
           stage_options_json = ?, columns_json = ?, actions_json = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        patch.title ?? existing.title,
        patch.description !== undefined ? patch.description : existing.description,
        patch.projectId !== undefined ? patch.projectId : existing.projectId,
        patch.defaultView ?? existing.defaultView,
        JSON.stringify(patch.stageOptions ?? existing.stageOptions),
        JSON.stringify(patch.columns ?? existing.columns),
        JSON.stringify(patch.actions ?? existing.actions),
        nowIso,
        existing.id,
      );
    return this.resolve(existing.id);
  }

  delete(idOrSlug: string): boolean {
    const existing = this.resolve(idOrSlug);
    if (!existing) return false;
    this.db.prepare('DELETE FROM collection_records WHERE collection_id = ?').run(existing.id);
    const res = this.db.prepare('DELETE FROM collections WHERE id = ?').run(existing.id);
    return Number(res.changes) > 0;
  }

  addColumn(idOrSlug: string, input: z.infer<typeof ADD_COLUMN_SCHEMA>, now: Date = new Date()): Collection | null {
    const existing = this.resolve(idOrSlug);
    if (!existing) return null;
    const rawId = input.id ?? slugify(input.name).replace(/-/g, '_');
    let colId = rawId || `col_${existing.columns.length + 1}`;
    let n = 2;
    while (existing.columns.some((c) => c.id === colId)) {
      colId = `${rawId}_${n++}`;
    }
    const nextCol: CollectionColumn = {
      id: colId,
      name: input.name,
      type: input.type ?? 'text',
      visibleInTable: input.visibleInTable ?? true,
      ...(input.options?.length ? { options: input.options } : {}),
      ...(input.currency ? { currency: input.currency } : {}),
    };
    return this.update(existing.id, { columns: [...existing.columns, nextCol] }, now);
  }

  updateColumn(
    idOrSlug: string,
    colId: string,
    patch: z.infer<typeof UPDATE_COLUMN_SCHEMA>,
    now: Date = new Date(),
  ): Collection | null {
    const existing = this.resolve(idOrSlug);
    if (!existing) return null;
    if (!existing.columns.some((c) => c.id === colId)) return null;
    const nextCols = existing.columns.map((c) =>
      c.id === colId
        ? {
            ...c,
            name: patch.name ?? c.name,
            type: patch.type ?? c.type,
            visibleInTable: patch.visibleInTable ?? c.visibleInTable,
            options: patch.options !== undefined ? patch.options : c.options,
            currency: patch.currency !== undefined ? patch.currency : c.currency,
          }
        : c,
    );
    return this.update(existing.id, { columns: nextCols }, now);
  }

  removeColumn(idOrSlug: string, colId: string, now: Date = new Date()): Collection | null {
    const existing = this.resolve(idOrSlug);
    if (!existing) return null;
    const nextCols = existing.columns.filter((c) => c.id !== colId);
    return this.update(existing.id, { columns: nextCols }, now);
  }

  getRecord(collectionId: string, recordId: string): CollectionRecord | null {
    const row = this.db
      .prepare('SELECT * FROM collection_records WHERE collection_id = ? AND id = ?')
      .get(collectionId, recordId) as RecordRow | undefined;
    return row ? toRecord(row) : null;
  }

  upsertRecords(
    idOrSlug: string,
    inputs: Array<z.infer<typeof UPSERT_RECORD_SCHEMA>>,
    now: Date = new Date(),
  ): CollectionRecord[] | null {
    const collection = this.resolve(idOrSlug);
    if (!collection) return null;
    const nowIso = now.toISOString();
    const maxRow = this.db
      .prepare('SELECT COALESCE(MAX(position), -1) AS max_pos FROM collection_records WHERE collection_id = ?')
      .get(collection.id) as { max_pos: number } | undefined;
    let nextPos = (maxRow?.max_pos ?? -1) + 1;
    const results: CollectionRecord[] = [];

    for (const item of inputs) {
      const matchedRow = item.id
        ? null
        : (this.db
            .prepare('SELECT * FROM collection_records WHERE collection_id = ? AND lower(title) = lower(?) AND archived = 0 LIMIT 1')
            .get(collection.id, item.title) as unknown as RecordRow | undefined);
      const existing = item.id
        ? this.getRecord(collection.id, item.id)
        : matchedRow
          ? toRecord(matchedRow)
          : null;

      if (existing) {
        const updated = this.updateRecord(
          collection.id,
          existing.id,
          {
            title: item.title,
            done: item.done !== undefined ? item.done : existing.done,
            stage: item.stage !== undefined ? item.stage : existing.stage,
            fields: item.fields,
            notes: item.notes !== undefined && item.notes !== '' ? item.notes : existing.notes,
            activity: item.activity,
          },
          now,
        );
        if (updated) results.push(updated);
        continue;
      }

      const id = item.id ?? `rec:${randomUUID()}`;
      const activities: CollectionActivity[] = item.activity
        ? [{ id: `act:${randomUUID()}`, at: nowIso, actor: item.activity.actor, kind: item.activity.kind, text: item.activity.text }]
        : [];
      const defaultStage = item.stage !== undefined ? item.stage : collection.stageOptions[0] ?? null;
      this.db
        .prepare(
          `INSERT INTO collection_records
           (id, collection_id, title, done, stage, fields_json, notes, activities_json, position, archived, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
        )
        .run(
          id,
          collection.id,
          item.title,
          item.done ? 1 : 0,
          defaultStage,
          JSON.stringify(item.fields ?? {}),
          item.notes ?? '',
          JSON.stringify(activities),
          nextPos++,
          nowIso,
          nowIso,
        );
      results.push(this.getRecord(collection.id, id)!);
    }

    this.db.prepare('UPDATE collections SET updated_at = ? WHERE id = ?').run(nowIso, collection.id);
    return results;
  }

  updateRecord(
    idOrSlug: string,
    recordId: string,
    patch: z.infer<typeof UPDATE_RECORD_SCHEMA>,
    now: Date = new Date(),
  ): CollectionRecord | null {
    const collection = this.resolve(idOrSlug);
    if (!collection) return null;
    const existing = this.getRecord(collection.id, recordId);
    if (!existing) return null;
    const nowIso = now.toISOString();

    const mergedFields: Record<string, unknown> = { ...existing.fields };
    if (patch.fields) {
      for (const [k, v] of Object.entries(patch.fields)) {
        if (v === null || v === undefined || v === '') {
          delete mergedFields[k];
        } else {
          mergedFields[k] = v;
        }
      }
    }

    const activities = [...existing.activities];
    if (patch.stage !== undefined && patch.stage !== existing.stage && !patch.activity) {
      activities.unshift({
        id: `act:${randomUUID()}`,
        at: nowIso,
        actor: 'user',
        kind: 'status',
        text: `Statut → ${patch.stage ?? 'Aucun'}`,
      });
    }
    if (patch.activity) {
      activities.unshift({
        id: `act:${randomUUID()}`,
        at: nowIso,
        actor: patch.activity.actor,
        kind: patch.activity.kind,
        text: patch.activity.text,
      });
    }

    this.db
      .prepare(
        `UPDATE collection_records SET
           title = ?, done = ?, stage = ?, fields_json = ?, notes = ?,
           activities_json = ?, archived = ?, updated_at = ?
         WHERE collection_id = ? AND id = ?`,
      )
      .run(
        patch.title ?? existing.title,
        patch.done !== undefined ? (patch.done ? 1 : 0) : existing.done ? 1 : 0,
        patch.stage !== undefined ? patch.stage : existing.stage,
        JSON.stringify(mergedFields),
        patch.notes !== undefined ? patch.notes : existing.notes,
        JSON.stringify(activities.slice(0, 60)),
        patch.archived !== undefined ? (patch.archived ? 1 : 0) : existing.archived ? 1 : 0,
        nowIso,
        collection.id,
        existing.id,
      );
    this.db.prepare('UPDATE collections SET updated_at = ? WHERE id = ?').run(nowIso, collection.id);
    return this.getRecord(collection.id, existing.id);
  }

  deleteRecord(idOrSlug: string, recordId: string): boolean {
    const collection = this.resolve(idOrSlug);
    if (!collection) return false;
    const res = this.db
      .prepare('DELETE FROM collection_records WHERE collection_id = ? AND id = ?')
      .run(collection.id, recordId);
    return Number(res.changes) > 0;
  }
}

function maskCollectionForObserver(detail: CollectionDetail): CollectionDetail {
  return {
    collection: {
      ...detail.collection,
      title: isCareerText(detail.collection.title) ? 'Private collection' : detail.collection.title,
      description: detail.collection.description && isCareerText(detail.collection.description) ? null : detail.collection.description,
    },
    records: detail.records.map((rec) => {
      const text = [rec.title, rec.notes, ...Object.values(rec.fields).map((v) => String(v ?? ''))].join(' ');
      if (!isCareerText(text)) return rec;
      return {
        ...rec,
        title: 'Private entry',
        fields: {},
        notes: '',
        activities: [],
      };
    }),
  };
}

export function registerCollectionRoutes(
  app: Hono,
  service: BoardService,
  options: {
    ownerOnly: (c: Context) => Response | null;
    isObserverRequest?: (c: Context) => boolean;
  },
) {
  const store = new CollectionsStore(service.store.db);

  // REST API for UI
  app.get('/api/collections', (c) => {
    const list = store.list();
    if (options.isObserverRequest?.(c)) {
      return c.json({
        collections: list.map((item) =>
          isCareerText(item.title) ? { ...item, title: 'Private collection', description: null } : item,
        ),
        presets: Object.values(COLLECTION_PRESETS),
      });
    }
    return c.json({ collections: list, presets: Object.values(COLLECTION_PRESETS) });
  });

  app.post('/api/collections', async (c) => {
    const refused = options.ownerOnly(c);
    if (refused) return refused;
    const body = await c.req.json().catch(() => null);
    const parsed = CREATE_COLLECTION_SCHEMA.safeParse(body);
    if (!parsed.success) return c.json({ error: 'INVALID_COLLECTION', details: parsed.error.flatten() }, 400);
    const collection = store.create(parsed.data);
    return c.json({ collection }, 201);
  });

  app.get('/api/collections/:id', (c) => {
    const detail = store.getDetail(c.req.param('id'), c.req.query('archived') === '1');
    if (!detail) return c.json({ error: 'COLLECTION_NOT_FOUND' }, 404);
    if (options.isObserverRequest?.(c)) return c.json(maskCollectionForObserver(detail));
    return c.json(detail);
  });

  app.patch('/api/collections/:id', async (c) => {
    const refused = options.ownerOnly(c);
    if (refused) return refused;
    const body = await c.req.json().catch(() => null);
    const parsed = UPDATE_COLLECTION_SCHEMA.safeParse(body);
    if (!parsed.success) return c.json({ error: 'INVALID_COLLECTION_PATCH', details: parsed.error.flatten() }, 400);
    const collection = store.update(c.req.param('id'), parsed.data);
    if (!collection) return c.json({ error: 'COLLECTION_NOT_FOUND' }, 404);
    return c.json({ collection });
  });

  app.delete('/api/collections/:id', (c) => {
    const refused = options.ownerOnly(c);
    if (refused) return refused;
    if (!store.delete(c.req.param('id'))) return c.json({ error: 'COLLECTION_NOT_FOUND' }, 404);
    return c.json({ deleted: true });
  });

  app.post('/api/collections/:id/columns', async (c) => {
    const refused = options.ownerOnly(c);
    if (refused) return refused;
    const body = await c.req.json().catch(() => null);
    const parsed = ADD_COLUMN_SCHEMA.safeParse(body);
    if (!parsed.success) return c.json({ error: 'INVALID_COLUMN', details: parsed.error.flatten() }, 400);
    const collection = store.addColumn(c.req.param('id'), parsed.data);
    if (!collection) return c.json({ error: 'COLLECTION_NOT_FOUND' }, 404);
    return c.json({ collection }, 201);
  });

  app.patch('/api/collections/:id/columns/:colId', async (c) => {
    const refused = options.ownerOnly(c);
    if (refused) return refused;
    const body = await c.req.json().catch(() => null);
    const parsed = UPDATE_COLUMN_SCHEMA.safeParse(body);
    if (!parsed.success) return c.json({ error: 'INVALID_COLUMN_PATCH', details: parsed.error.flatten() }, 400);
    const collection = store.updateColumn(c.req.param('id'), c.req.param('colId'), parsed.data);
    if (!collection) return c.json({ error: 'COLUMN_NOT_FOUND' }, 404);
    return c.json({ collection });
  });

  app.delete('/api/collections/:id/columns/:colId', (c) => {
    const refused = options.ownerOnly(c);
    if (refused) return refused;
    const collection = store.removeColumn(c.req.param('id'), c.req.param('colId'));
    if (!collection) return c.json({ error: 'COLLECTION_NOT_FOUND' }, 404);
    return c.json({ collection });
  });

  app.post('/api/collections/:id/records', async (c) => {
    const refused = options.ownerOnly(c);
    if (refused) return refused;
    const body = await c.req.json().catch(() => null);
    const arr = Array.isArray(body?.records) ? body.records : [body];
    const parsed = z.array(UPSERT_RECORD_SCHEMA).min(1).max(250).safeParse(arr);
    if (!parsed.success) return c.json({ error: 'INVALID_RECORDS', details: parsed.error.flatten() }, 400);
    const records = store.upsertRecords(c.req.param('id'), parsed.data);
    if (!records) return c.json({ error: 'COLLECTION_NOT_FOUND' }, 404);
    return c.json({ records, record: records[0] }, 201);
  });

  app.patch('/api/collections/:id/records/:recordId', async (c) => {
    const refused = options.ownerOnly(c);
    if (refused) return refused;
    const body = await c.req.json().catch(() => null);
    const parsed = UPDATE_RECORD_SCHEMA.safeParse(body);
    if (!parsed.success) return c.json({ error: 'INVALID_RECORD_PATCH', details: parsed.error.flatten() }, 400);
    const record = store.updateRecord(c.req.param('id'), c.req.param('recordId'), parsed.data);
    if (!record) return c.json({ error: 'RECORD_NOT_FOUND' }, 404);
    return c.json({ record });
  });

  app.delete('/api/collections/:id/records/:recordId', (c) => {
    const refused = options.ownerOnly(c);
    if (refused) return refused;
    if (!store.deleteRecord(c.req.param('id'), c.req.param('recordId'))) {
      return c.json({ error: 'RECORD_NOT_FOUND' }, 404);
    }
    return c.json({ deleted: true });
  });

  // MCP Tool endpoint (`board_collection` -> POST /input-api/collection)
  app.post('/input-api/collection', async (c) => {
    const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body || typeof body.action !== 'string') {
      return c.json({ error: 'MISSING_ACTION', message: 'Pass action: list | create | get | update_schema | add_column | update_column | remove_column | upsert_records | update_record | delete_record | delete_collection' }, 400);
    }
    const action = body.action;
    if (action === 'list') {
      return c.json({ collections: store.list(), presets: Object.keys(COLLECTION_PRESETS) });
    }
    if (action === 'create') {
      const parsed = CREATE_COLLECTION_SCHEMA.safeParse(body);
      if (!parsed.success) return c.json({ error: 'INVALID_COLLECTION', details: parsed.error.flatten() }, 400);
      const collection = store.create(parsed.data);
      let records: CollectionRecord[] = [];
      if (Array.isArray(body.records) && body.records.length > 0) {
        const recParsed = z.array(UPSERT_RECORD_SCHEMA).max(250).safeParse(body.records);
        if (recParsed.success) records = store.upsertRecords(collection.id, recParsed.data) ?? [];
      }
      return c.json({ collection, records, url: `/collections/${collection.slug}` });
    }
    const targetId = String(body.id ?? body.collectionId ?? body.slug ?? '').trim();
    if (!targetId) return c.json({ error: 'MISSING_COLLECTION_ID' }, 400);

    if (action === 'get') {
      const detail = store.getDetail(targetId, Boolean(body.includeArchived));
      if (!detail) return c.json({ error: 'COLLECTION_NOT_FOUND' }, 404);
      const stageFilter = typeof body.stage === 'string' ? body.stage.toLowerCase() : null;
      const doneFilter = typeof body.done === 'boolean' ? body.done : null;
      const query = typeof body.query === 'string' ? body.query.trim().toLowerCase() : null;
      const filtered = detail.records.filter((r) => {
        if (stageFilter && (r.stage ?? '').toLowerCase() !== stageFilter) return false;
        if (doneFilter !== null && r.done !== doneFilter) return false;
        if (query) {
          const hay = `${r.title} ${r.notes} ${JSON.stringify(r.fields)}`.toLowerCase();
          if (!hay.includes(query)) return false;
        }
        return true;
      });
      return c.json({ collection: detail.collection, records: filtered, url: `/collections/${detail.collection.slug}` });
    }
    if (action === 'update_schema') {
      const parsed = UPDATE_COLLECTION_SCHEMA.safeParse(body);
      if (!parsed.success) return c.json({ error: 'INVALID_COLLECTION_PATCH', details: parsed.error.flatten() }, 400);
      const collection = store.update(targetId, parsed.data);
      if (!collection) return c.json({ error: 'COLLECTION_NOT_FOUND' }, 404);
      return c.json({ collection });
    }
    if (action === 'add_column') {
      const parsed = ADD_COLUMN_SCHEMA.safeParse(body.column ?? body);
      if (!parsed.success) return c.json({ error: 'INVALID_COLUMN', details: parsed.error.flatten() }, 400);
      const collection = store.addColumn(targetId, parsed.data);
      if (!collection) return c.json({ error: 'COLLECTION_NOT_FOUND' }, 404);
      return c.json({ collection });
    }
    if (action === 'update_column') {
      const colId = String(body.columnId ?? '').trim();
      const parsed = UPDATE_COLUMN_SCHEMA.safeParse(body.column ?? body);
      if (!colId || !parsed.success) return c.json({ error: 'INVALID_COLUMN_PATCH' }, 400);
      const collection = store.updateColumn(targetId, colId, parsed.data);
      if (!collection) return c.json({ error: 'COLUMN_NOT_FOUND' }, 404);
      return c.json({ collection });
    }
    if (action === 'remove_column') {
      const colId = String(body.columnId ?? '').trim();
      if (!colId) return c.json({ error: 'MISSING_COLUMN_ID' }, 400);
      const collection = store.removeColumn(targetId, colId);
      if (!collection) return c.json({ error: 'COLLECTION_NOT_FOUND' }, 404);
      return c.json({ collection });
    }
    if (action === 'upsert_records') {
      const rawArr = Array.isArray(body.records) ? body.records : body.record ? [body.record] : [];
      const parsed = z.array(UPSERT_RECORD_SCHEMA).min(1).max(250).safeParse(rawArr);
      if (!parsed.success) return c.json({ error: 'INVALID_RECORDS', details: parsed.error.flatten() }, 400);
      const records = store.upsertRecords(targetId, parsed.data);
      if (!records) return c.json({ error: 'COLLECTION_NOT_FOUND' }, 404);
      return c.json({ count: records.length, records });
    }
    if (action === 'update_record') {
      const recordId = String(body.recordId ?? '').trim();
      const parsed = UPDATE_RECORD_SCHEMA.safeParse(body.patch ?? body);
      if (!recordId || !parsed.success) return c.json({ error: 'INVALID_RECORD_PATCH' }, 400);
      const record = store.updateRecord(targetId, recordId, parsed.data);
      if (!record) return c.json({ error: 'RECORD_NOT_FOUND' }, 404);
      return c.json({ record });
    }
    if (action === 'delete_record') {
      const recordId = String(body.recordId ?? '').trim();
      if (!recordId || !store.deleteRecord(targetId, recordId)) return c.json({ error: 'RECORD_NOT_FOUND' }, 404);
      return c.json({ deleted: true });
    }
    if (action === 'delete_collection') {
      if (!store.delete(targetId)) return c.json({ error: 'COLLECTION_NOT_FOUND' }, 404);
      return c.json({ deleted: true });
    }
    return c.json({ error: 'UNKNOWN_ACTION', action }, 400);
  });

  return store;
}
