import type { DatabaseSync } from 'node:sqlite';
import { CALLER_PROVIDERS } from '../shared/contracts';
import { z } from 'zod';
import { CATALOGUE_NEEDS, FACT_FIELDS, type CatalogueFact, type FactField, type FactSource } from '../shared/catalogue';
import type { LibraryAction } from '../shared/library-actions';
import { isFolderDescendant, normalizeFolderPath, parentFolderPath, type LibraryFolderRecord } from '../shared/library-fs';
import { normalizeWorkspaceIcon } from '../shared/workspace-templates';
import { randomUUID } from 'node:crypto';

/*
 * What is known about an Artifacts entry beyond its own fields: the question it
 * answers, its space, subject, ticket, tier, and what replaced it. One row per
 * store-prefixed key. Facts live here, never in a page version, so filing a page
 * adds no version, changes no date, and the Claude Desktop mirror copies nothing.
 * Deleting every row returns everything to rule-based filing.
 *
 * Each value remembers who wrote it. A choice of Owner's is never overwritten by
 * a publish or a migration (the `attachedBy` idea from Karakeep), and clearing a
 * migration leaves what a publish wrote.
 */

const SOURCES = ['publish', 'migration', 'owner'] as const;
export class LibraryActionError extends Error {
  constructor(message: string, readonly status: 404 | 409) { super(message); }
}
const nullable = <T extends z.ZodType>(schema: T) => schema.nullable().optional();

/** One filing fact, without its source and date. Unknown fields are dropped: the import file can carry notes for its author. */
export const FactValuesSchema = z.object({
  archivedAt: nullable(z.string().datetime()),
  kept: nullable(z.boolean()),
  initiative: nullable(z.enum(['asked', 'pushed'])),
  topics: nullable(z.array(z.string().trim().min(1).max(160)).max(12)),
  project: nullable(z.string().trim().min(1).max(100)),
  purpose: nullable(z.enum(['explain', 'teach', 'decide', 'consolidate', 'status'])),
  lead: nullable(z.object({ provider: z.enum(CALLER_PROVIDERS), sessionId: z.string().min(1), label: z.string().optional() }).strict()),
  private: nullable(z.boolean()),
  needs: nullable(z.enum(CATALOGUE_NEEDS)),
  answers: nullable(z.string().trim().min(1).max(280)),
  space: nullable(z.enum(['work', 'harness', 'learning', 'other', 'private'])),
  subjectId: nullable(z.string().trim().min(1).max(160)),
  subjectTitle: nullable(z.string().trim().min(1).max(200)),
  ticketRef: nullable(z.string().trim().min(1).max(200)),
  tier: nullable(z.enum(['thought', 'main', 'fold', 'quiet'])),
  kind: nullable(z.enum(['explanation', 'resource', 'course', 'decision', 'record'])),
  replacedBy: nullable(z.string().trim().min(1).max(250)),
  startHere: nullable(z.boolean()),
  order: nullable(z.number().int().min(1).max(999)),
  folderPath: nullable(z.string().trim().min(1).max(240)),
  parentKey: nullable(z.string().regex(/^(page|artifact):[^\s]{1,200}$/)),
  icon: nullable(z.string().trim().min(1).max(16)),
  customTitle: nullable(z.string().trim().min(1).max(180)),
  sortOrder: nullable(z.number().int().min(0).max(999_999)),
});
export const FactKeySchema = z.string().regex(/^(page|artifact|course):[^\s]{1,200}$/, 'A key is page:<id>, artifact:<id> or course:<id>.');

/** What the table holds: a fact, and who wrote each of its values. */
interface StoredFact extends CatalogueFact { origins?: Partial<Record<FactField, FactSource>> }
const StoredSchema = FactValuesSchema.extend({
  source: z.enum(SOURCES),
  at: z.string(),
  origins: z.record(z.string(), z.enum(SOURCES)).optional(),
});

export class CatalogueFacts {
  constructor(private db: DatabaseSync) {
    db.exec('CREATE TABLE IF NOT EXISTS catalogue_facts (key TEXT PRIMARY KEY, payload TEXT NOT NULL)');
    db.exec('CREATE TABLE IF NOT EXISTS catalogue_action_receipts (id TEXT PRIMARY KEY, input TEXT NOT NULL, changes TEXT NOT NULL, undone INTEGER NOT NULL DEFAULT 0)');
    db.exec('CREATE TABLE IF NOT EXISTS library_folders (id TEXT PRIMARY KEY, project TEXT, path TEXT NOT NULL, created_at TEXT NOT NULL)');
  }

  /** Persisted custom nested folders (including empty folders created by the owner). */
  listFolders(): LibraryFolderRecord[] {
    const rows = this.db.prepare('SELECT id, project, path, created_at FROM library_folders ORDER BY path ASC').all() as { id: string; project: string | null; path: string; created_at: string }[];
    return rows.map(row => ({ id: row.id, project: row.project ?? null, path: row.path, createdAt: row.created_at }));
  }

  createFolder(project: string | null, rawPath: string): LibraryFolderRecord {
    const path = normalizeFolderPath(rawPath);
    if (!path) throw new LibraryActionError('FOLDER_PATH_INVALID', 409);
    const scope = project?.trim() || null;
    const existing = (scope
      ? this.db.prepare('SELECT id, project, path, created_at FROM library_folders WHERE project=? AND path=?').get(scope, path)
      : this.db.prepare('SELECT id, project, path, created_at FROM library_folders WHERE project IS NULL AND path=?').get(path)) as { id: string; project: string | null; path: string; created_at: string } | undefined;
    if (existing) return { id: existing.id, project: existing.project ?? null, path: existing.path, createdAt: existing.created_at };
    const record: LibraryFolderRecord = { id: randomUUID(), project: scope, path, createdAt: new Date().toISOString() };
    this.db.prepare('INSERT INTO library_folders (id, project, path, created_at) VALUES (?,?,?,?)').run(record.id, record.project, record.path, record.createdAt);
    return record;
  }

  private folderScopeContext(): {
    localKeysByProject: Map<string, Set<string>>;
    allLocalKeys: Set<string>;
    artifactProjects: Map<string, string>;
  } {
    const localKeysByProject = new Map<string, Set<string>>();
    const allLocalKeys = new Set<string>();
    const artifactProjects = new Map<string, string>();
    const hasTable = (name: string) => Boolean(
      this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name),
    );
    if (hasTable('work_project_links')) {
      const rows = this.db.prepare("SELECT project_id, ref FROM work_project_links WHERE kind='page'").all() as { project_id: string; ref: string }[];
      for (const row of rows) {
        const key = row.ref.startsWith('artifact:') || row.ref.startsWith('page:') ? row.ref : `page:${row.ref}`;
        allLocalKeys.add(key);
        let set = localKeysByProject.get(row.project_id);
        if (!set) { set = new Set<string>(); localKeysByProject.set(row.project_id, set); }
        set.add(key);
      }
    }
    if (hasTable('artifacts')) {
      const rows = this.db.prepare(
        "SELECT id, json_extract(payload, '$.manifest.project') AS project FROM artifacts WHERE json_extract(payload, '$.manifest.project') IS NOT NULL",
      ).all() as { id: string; project: string | null }[];
      for (const row of rows) {
        if (row.project && typeof row.project === 'string') {
          artifactProjects.set(`artifact:${row.id}`, row.project.trim());
        }
      }
    }
    return { localKeysByProject, allLocalKeys, artifactProjects };
  }

  private entryMatchesFolderScope(
    key: string,
    fact: CatalogueFact,
    scope: string | null,
    ctx: ReturnType<CatalogueFacts['folderScopeContext']>,
    scopedKeys?: ReadonlySet<string>,
  ): boolean {
    if (scopedKeys) return scopedKeys.has(key);
    const normalizedScope = scope?.trim() || null;
    if (!normalizedScope || normalizedScope === 'none') {
      if (ctx.allLocalKeys.has(key)) return false;
      const proj = fact.project?.trim() || ctx.artifactProjects.get(key) || null;
      return !proj || proj === 'none';
    }
    if (normalizedScope.startsWith('local:')) {
      const projectId = normalizedScope.slice('local:'.length);
      return ctx.localKeysByProject.get(projectId)?.has(key) ?? false;
    }
    const sysProject = normalizedScope.startsWith('project:') ? normalizedScope.slice('project:'.length) : normalizedScope;
    if (ctx.allLocalKeys.has(key)) return false;
    const proj = fact.project?.trim() || ctx.artifactProjects.get(key) || null;
    return proj === sysProject;
  }

  renameFolder(project: string | null, rawOldPath: string, rawNewPath: string, scopedKeys?: ReadonlySet<string>): { updatedEntries: number } {
    const oldPath = normalizeFolderPath(rawOldPath);
    const newPath = normalizeFolderPath(rawNewPath);
    if (!oldPath || !newPath) throw new LibraryActionError('FOLDER_PATH_INVALID', 409);
    if (oldPath === newPath) return { updatedEntries: 0 };
    if (isFolderDescendant(newPath, oldPath)) throw new LibraryActionError('FOLDER_CYCLE', 409);
    const scope = project?.trim() || null;
    let updatedEntries = 0;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const scopeCtx = this.folderScopeContext();
      for (const folder of this.listFolders()) {
        if ((folder.project ?? null) !== scope) continue;
        if (!isFolderDescendant(folder.path, oldPath)) continue;
        const nextPath = folder.path === oldPath ? newPath : `${newPath}${folder.path.slice(oldPath.length)}`;
        this.db.prepare('UPDATE library_folders SET path=? WHERE id=?').run(nextPath, folder.id);
      }
      // Ensure the target folder exists even if it was only implicit before
      const hasExact = this.listFolders().some(f => (f.project ?? null) === scope && f.path === newPath);
      if (!hasExact) {
        this.db.prepare('INSERT INTO library_folders (id, project, path, created_at) VALUES (?,?,?,?)').run(randomUUID(), scope, newPath, new Date().toISOString());
      }
      for (const [key, fact] of this.list()) {
        if (!fact.folderPath || !isFolderDescendant(fact.folderPath, oldPath)) continue;
        if (!this.entryMatchesFolderScope(key, fact, scope, scopeCtx, scopedKeys)) continue;
        const nextPath = fact.folderPath === oldPath ? newPath : `${newPath}${fact.folderPath.slice(oldPath.length)}`;
        this.merge(key, { folderPath: nextPath, source: 'owner' });
        updatedEntries += 1;
      }
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    return { updatedEntries };
  }

  deleteFolder(project: string | null, rawPath: string, scopedKeys?: ReadonlySet<string>): { updatedEntries: number } {
    const path = normalizeFolderPath(rawPath);
    if (!path) throw new LibraryActionError('FOLDER_PATH_INVALID', 409);
    const scope = project?.trim() || null;
    const parent = parentFolderPath(path);
    let updatedEntries = 0;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const scopeCtx = this.folderScopeContext();
      for (const folder of this.listFolders()) {
        if ((folder.project ?? null) !== scope) continue;
        if (isFolderDescendant(folder.path, path)) {
          this.db.prepare('DELETE FROM library_folders WHERE id=?').run(folder.id);
        }
      }
      for (const [key, fact] of this.list()) {
        if (!fact.folderPath || !isFolderDescendant(fact.folderPath, path)) continue;
        if (!this.entryMatchesFolderScope(key, fact, scope, scopeCtx, scopedKeys)) continue;
        this.merge(key, { folderPath: parent, source: 'owner' });
        updatedEntries += 1;
      }
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    return { updatedEntries };
  }

  libraryActionKeys(id: string): string[] {
    const row = this.db.prepare('SELECT input FROM catalogue_action_receipts WHERE id=?').get(id) as { input: string } | undefined;
    if (!row) throw new LibraryActionError('LIBRARY_UNDO_NOT_FOUND', 404);
    return JSON.parse(row.input).keys;
  }

  /** One batch, one receipt. A repeated request never reapplies an old action. */
  libraryAction(id: string, keys: string[], action: LibraryAction): void {
    const input = JSON.stringify({ keys: [...keys].sort(), action });
    const existing = this.db.prepare('SELECT input FROM catalogue_action_receipts WHERE id=?').get(id) as { input: string } | undefined;
    if (existing) { if (existing.input !== input) throw new LibraryActionError('LIBRARY_ACTION_CONFLICT', 409); return; }
    const payload = (key: string) => (this.db.prepare('SELECT payload FROM catalogue_facts WHERE key=?').get(key) as { payload: string } | undefined)?.payload ?? null;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const changes = keys.map(key => {
        const before = payload(key);
        const values = action === 'archive' ? { archivedAt: new Date().toISOString() } : action === 'keep' ? { kept: true }
          : action === 'restore' ? { archivedAt: null, ...(this.get(key)?.tier === 'quiet' ? { tier: null } : {}) } : { initiative: action };
        this.merge(key, { ...values, source: 'owner' });
        // An action has an identity even when its values and timestamp match a prior action.
        // Ordinary fact writes strip this internal stamp, so Undo also detects equal-value later edits.
        const stamped = { ...JSON.parse(payload(key)!), libraryActionId: id };
        this.db.prepare('UPDATE catalogue_facts SET payload=? WHERE key=?').run(JSON.stringify(stamped), key);
        return { key, before, after: payload(key) };
      });
      this.db.prepare('INSERT INTO catalogue_action_receipts (id,input,changes) VALUES (?,?,?)').run(id, input, JSON.stringify(changes));
      this.db.exec('COMMIT');
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }

  /** Undo restores exactly the prior facts, and refuses to overwrite a later edit. */
  undoLibraryAction(id: string): void {
    const row = this.db.prepare('SELECT changes,undone FROM catalogue_action_receipts WHERE id=?').get(id) as { changes: string; undone: number } | undefined;
    if (!row) throw new LibraryActionError('LIBRARY_UNDO_NOT_FOUND', 404);
    if (row.undone) return;
    const changes = JSON.parse(row.changes) as { key: string; before: string | null; after: string }[];
    this.db.exec('BEGIN IMMEDIATE');
    try {
      for (const change of changes) {
        const current = this.db.prepare('SELECT payload FROM catalogue_facts WHERE key=?').get(change.key) as { payload: string } | undefined;
        if (current?.payload !== change.after) throw new LibraryActionError('LIBRARY_UNDO_CONFLICT', 409);
      }
      for (const change of changes) {
        if (change.before === null) this.db.prepare('DELETE FROM catalogue_facts WHERE key=?').run(change.key);
        else this.db.prepare('UPDATE catalogue_facts SET payload=? WHERE key=?').run(change.before, change.key);
      }
      this.db.prepare('UPDATE catalogue_action_receipts SET undone=1 WHERE id=?').run(id);
      this.db.exec('COMMIT');
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }

  /** A row that cannot be read counts as no fact: filing never fails on it. */
  private parse(payload: string): StoredFact | null {
    try {
      const parsed = StoredSchema.safeParse(JSON.parse(payload));
      return parsed.success ? parsed.data as StoredFact : null;
    } catch { return null; }
  }

  list(): Map<string, CatalogueFact> {
    const rows = this.db.prepare('SELECT key, payload FROM catalogue_facts').all() as { key: string; payload: string }[];
    return new Map(rows.flatMap(row => { const fact = this.parse(row.payload); return fact ? [[row.key, fact] as const] : []; }));
  }

  get(key: string): CatalogueFact | null {
    const row = this.db.prepare('SELECT payload FROM catalogue_facts WHERE key=?').get(key) as { payload: string } | undefined;
    return row ? this.parse(row.payload) : null;
  }

  /** Adds these values. A value of Owner's stays, unless Owner writes it. */
  merge(key: string, fact: Partial<Record<FactField, unknown>> & { source: FactSource; at?: string }): CatalogueFact {
    FactKeySchema.parse(key);
    const normalizedFact: Record<string, unknown> = { ...fact };
    if ('folderPath' in normalizedFact && typeof normalizedFact.folderPath === 'string') {
      normalizedFact.folderPath = normalizeFolderPath(normalizedFact.folderPath);
    }
    if ('icon' in normalizedFact && typeof normalizedFact.icon === 'string') {
      normalizedFact.icon = normalizeWorkspaceIcon(normalizedFact.icon);
    }
    if ('customTitle' in normalizedFact && typeof normalizedFact.customTitle === 'string') {
      const trimmed = normalizedFact.customTitle.trim();
      normalizedFact.customTitle = trimmed ? trimmed.slice(0, 180) : null;
    }
    const values = FactValuesSchema.parse(normalizedFact) as Partial<CatalogueFact>;
    const current = this.get(key) as StoredFact | null;
    const next: Record<string, unknown> = { ...current };
    const origins: Partial<Record<FactField, FactSource>> = { ...current?.origins };
    for (const field of FACT_FIELDS) {
      const value = values[field];
      if (value === undefined) continue;
      if ((origins[field] ?? (current?.[field] !== undefined ? current?.source : undefined)) === 'owner' && fact.source !== 'owner') continue;
      next[field] = value;
      origins[field] = fact.source;
    }
    const stored = { ...next, origins, source: Object.values(origins).includes('owner') ? 'owner' : fact.source, at: fact.at ?? new Date().toISOString() } as StoredFact;
    this.db.prepare('INSERT INTO catalogue_facts VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET payload=excluded.payload').run(key, JSON.stringify(stored));
    return stored;
  }

  /** Removes the values of one source. A row left with none goes away. Returns how many rows changed. */
  clear(source: FactSource): number {
    let changed = 0;
    for (const [key, fact] of this.list()) {
      const stored = fact as StoredFact;
      const origins: Partial<Record<FactField, FactSource>> = { ...stored.origins };
      const owned = FACT_FIELDS.filter(field => stored[field] !== undefined && (origins[field] ?? stored.source) === source);
      if (!owned.length) continue;
      changed += 1;
      const next: Record<string, unknown> = { ...stored };
      for (const field of owned) { delete next[field]; delete origins[field]; }
      if (FACT_FIELDS.some(field => next[field] !== undefined)) {
        const left = Object.values(origins);
        this.db.prepare('UPDATE catalogue_facts SET payload=? WHERE key=?').run(JSON.stringify({ ...next, origins, source: left.includes('owner') ? 'owner' : left[0] ?? stored.source }), key);
      } else this.db.prepare('DELETE FROM catalogue_facts WHERE key=?').run(key);
    }
    return changed;
  }
}
