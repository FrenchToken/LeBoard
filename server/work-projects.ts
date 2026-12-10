import { createHash, randomUUID } from 'node:crypto';
import { statSync } from 'node:fs';
import { basename, isAbsolute, normalize } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type {
  LocalProject, LocalProjectCounts, LocalProjectRef, ProjectChild, ProjectHome, ProjectHomeTask, ProjectLink, ProjectLinkKind, ProjectSubTask, WorkProjects,
  ProjectAudit, ProjectRefs, ProjectTimeline,
} from '../shared/work-projects';
import type { ProjectPlan } from '../shared/project-plan';
import { PROJECT_BODY_MAX, PROJECT_LINK_KINDS, WORK_MODES, isWorkMode, type WorkMode, localTaskRequest, projectHeader, projectRef, projectSlug, workColumn } from '../shared/work-projects';
import type { Ticket } from '../shared/contracts';
import { isLate, parisDayOf, type BoardRequest } from '../shared/work-board';
import { AREA_IDS, isAreaId, type AreaId } from '../shared/work-areas';
import { artifactId } from './artifacts';

/** A refusal with a stable code. `detail` carries extra fields, such as the current revision of a stale edit. */
export class WorkProjectError extends Error {
  constructor(readonly code: string, readonly status: 400 | 403 | 404 | 409 = 400, readonly detail?: Record<string, unknown>) { super(code); }
}

const projectTitle = z.string().trim().min(1).max(180);
export const PROJECT_DESCRIPTION_MAX = 4000;
export { PROJECT_BODY_MAX } from '../shared/work-projects';
/** `PATCH /api/work/projects/:id`. `description` is the old name of the body: it replaces the body. */
export const ProjectPatchSchema = z.object({
  hidden: z.boolean().optional(), area: z.enum(AREA_IDS).nullable().optional(), title: projectTitle.optional(), description: z.string().max(PROJECT_DESCRIPTION_MAX).optional(),
  body: z.string().max(PROJECT_BODY_MAX).optional(), private: z.boolean().optional(), expectedRevision: z.number().int().positive().optional(),
  parent: z.string().trim().min(1).max(200).nullable().optional(),
  /** Chantier 3: the project's work mode, or null to clear it. No revision: title and body stay as they are. */
  workMode: z.enum(WORK_MODES).nullable().optional(),
}).strict();
/** `POST /api/work/projects/:id/links` and `board_project link`. */
export const ProjectLinkSchema = z.object({
  kind: z.enum(PROJECT_LINK_KINDS), ref: z.string().min(1).max(2000), title: projectTitle.optional(), requestId: z.string().uuid(),
}).strict();

type Row = { id: string; title: string; created_at: string; slug: string; description: string; body: string; private: number; revision: number; updated_at: string | null; parent_id: string | null; work_mode: string | null };
type LinkRow = { id: string; project_id: string; kind: ProjectLinkKind; ref: string; title: string; added_by: string; added_at: string };
const project = (row: Row): LocalProject => ({ id: row.id, title: row.title, createdAt: row.created_at, slug: row.slug,
  description: row.description, body: row.body, private: row.private === 1, revision: row.revision, updatedAt: row.updated_at, parentId: row.parent_id ?? null,
  workMode: isWorkMode(row.work_mode) ? row.work_mode : null });
const link = (row: LinkRow): ProjectLink => ({ linkId: row.id, projectId: row.project_id, kind: row.kind, ref: row.ref, title: row.title,
  addedBy: row.added_by, addedAt: row.added_at });
const COLUMNS = 'id,title,created_at,slug,description,body,private,revision,updated_at,parent_id,work_mode';
/** Chantier 3: A, B, C or null; anything else is a 400. */
function workModeOf(value: unknown): WorkMode | null {
  if (value === null || value === undefined) return null;
  if (!isWorkMode(value)) throw new WorkProjectError('PROJECT_WORK_MODE_INVALID', 400, { allowed: [...WORK_MODES, null] });
  return value;
}
const ZERO = (): LocalProjectCounts => ({ tasks: 0, open: 0, dueToday: 0, late: 0, pages: 0, files: 0 });
const addCounts = (into: LocalProjectCounts, from: LocalProjectCounts) => {
  for (const key of Object.keys(into) as (keyof LocalProjectCounts)[]) into[key] += from[key];
  return into;
};

/** What a project home reads from the other stores. Never a page body. */
export interface ProjectSources {
  tasks(): Ticket[];
  todos(): BoardRequest[];
  /** #286: `note` is the latest version's note and `author` the name of who published it, for the Audit line. */
  page(id: string): { title: string; updatedAt: string; read: boolean; note?: string | null; author?: string | null } | null;
  /** #287: the obsolete To-dos rows. `todos()` never has them. */
  obsolete?(): BoardRequest[];
  /** #336: the To-dos rows he closed as not needed, newest first. `todos()` never has them. */
  closed?(): BoardRequest[];
  /** #339: a project's NOW line, for its parent's Sub-projects block. */
  now?(projectId: string): { text: string; who: string } | null;
  /** #458: a project's plan record, for its goal and its dated milestones on the tree and in « Vue d'ensemble ». */
  plan?(projectId: string): ProjectPlan | null;
}

/** #458: the tree under a page stops at 3 levels: the page, its children, their children. */
export const TREE_DEPTH = 2;
const timelineOf = (plan: ProjectPlan | null | undefined): ProjectTimeline => ({
  end: plan?.projectGoal?.due ?? null,
  milestones: (plan?.milestones ?? []).map(m => ({ id: m.id, date: m.date, text: m.text, state: m.state })),
});

/** Board-owned projects and visibility. GitHub remains the owner of its projects. */
export class WorkProjectsStore {
  constructor(private db: DatabaseSync, private clock = () => new Date()) {
    // #450: the Home slot is new. Until #450 `home` was an alias of `audit`, and that one slot held the page Accueil
    // showed: the page he used as each project's Home. Its first creation moves every row there, once; the audit slot
    // then starts empty and fills only through `board_project audit`.
    const homeIsNew = !db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='work_project_home'").get();
    db.exec(`CREATE TABLE IF NOT EXISTS work_projects(id TEXT PRIMARY KEY,title TEXT NOT NULL,created_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS work_project_visibility(id TEXT PRIMARY KEY,hidden INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS work_project_areas(id TEXT PRIMARY KEY,area TEXT,updated_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS local_task_receipts(id TEXT PRIMARY KEY,fingerprint TEXT NOT NULL,payload TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS local_task_details(task_id TEXT PRIMARY KEY REFERENCES local_tasks(id),project_id TEXT REFERENCES work_projects(id),due TEXT,revision INTEGER NOT NULL DEFAULT 1,done_at TEXT);
      CREATE TABLE IF NOT EXISTS work_project_links(id TEXT PRIMARY KEY,project_id TEXT NOT NULL REFERENCES work_projects(id),kind TEXT NOT NULL CHECK(kind IN ('page','file','url')),ref TEXT NOT NULL,title TEXT NOT NULL,added_by TEXT NOT NULL,added_at TEXT NOT NULL,UNIQUE(project_id,kind,ref));
      CREATE TABLE IF NOT EXISTS work_project_receipts(id TEXT PRIMARY KEY,fingerprint TEXT NOT NULL,project_id TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS work_project_audit(project_id TEXT PRIMARY KEY REFERENCES work_projects(id),page_id TEXT NOT NULL,set_by TEXT NOT NULL,set_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS work_project_home(project_id TEXT PRIMARY KEY REFERENCES work_projects(id),page_id TEXT NOT NULL,set_by TEXT NOT NULL,set_at TEXT NOT NULL);`);
    if (homeIsNew) {
      db.exec('BEGIN IMMEDIATE');
      try {
        db.exec('INSERT INTO work_project_home(project_id,page_id,set_by,set_at) SELECT project_id,page_id,set_by,set_at FROM work_project_audit; DELETE FROM work_project_audit;');
        db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    }
    const columns = db.prepare('PRAGMA table_info(local_task_details)').all() as { name: string }[];
    if (!columns.some((column) => column.name === 'done_at')) {
      db.exec('BEGIN IMMEDIATE');
      try {
        db.exec('ALTER TABLE local_task_details ADD COLUMN done_at TEXT');
        // Freeze the date the old projection displayed. Earlier completion times cannot be reconstructed.
        const tasks = db
          .prepare('SELECT t.id,t.status,t.updated_at FROM local_tasks t JOIN local_task_details d ON d.task_id=t.id')
          .all() as { id: string; status: string; updated_at: string }[];
        const save = db.prepare('UPDATE local_task_details SET done_at=? WHERE task_id=?');
        for (const task of tasks) if (workColumn(task.status) === 'done') save.run(task.updated_at, task.id);
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    }
    this.migrateHome();
    this.migrateBody();
    this.migrateParent();
    this.migrateWorkMode();
  }
  /** Chantier 3: one optional work mode per project. Idempotent; existing rows read null. */
  private migrateWorkMode() {
    const names = new Set((this.db.prepare('PRAGMA table_info(work_projects)').all() as { name: string }[]).map(column => column.name));
    if (!names.has('work_mode')) this.db.exec('ALTER TABLE work_projects ADD COLUMN work_mode TEXT DEFAULT NULL');
  }
  /** #339: one optional parent per project. Idempotent; no existing row changes. */
  private migrateParent() {
    const names = new Set((this.db.prepare('PRAGMA table_info(work_projects)').all() as { name: string }[]).map(column => column.name));
    if (!names.has('parent_id')) this.db.exec('ALTER TABLE work_projects ADD COLUMN parent_id TEXT');
  }
  /**
   * 15/11: a project is a page. The plain description becomes the Markdown body once, character for character.
   * Idempotent: a row that already has a body keeps it. The description column stays for older builds.
   */
  private migrateBody() {
    const names = new Set((this.db.prepare('PRAGMA table_info(work_projects)').all() as { name: string }[]).map(column => column.name));
    if (names.has('body') && !(this.db.prepare('SELECT count(*) AS n FROM work_projects WHERE body IS NULL').get() as { n: number }).n) return;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (!names.has('body')) this.db.exec('ALTER TABLE work_projects ADD COLUMN body TEXT');
      this.db.exec('UPDATE work_projects SET body=description WHERE body IS NULL');
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
  /** #193: slug, description, private and revision. Idempotent; existing rows keep their id, title and date. */
  private migrateHome() {
    const names = new Set((this.db.prepare('PRAGMA table_info(work_projects)').all() as { name: string }[]).map(column => column.name));
    const missing = [
      ['slug', 'slug TEXT'], ['description', "description TEXT NOT NULL DEFAULT ''"], ['private', 'private INTEGER NOT NULL DEFAULT 0'],
      ['revision', 'revision INTEGER NOT NULL DEFAULT 1'], ['updated_at', 'updated_at TEXT'],
    ].filter(([name]) => !names.has(name));
    const unslugged = names.has('slug') ? (this.db.prepare('SELECT count(*) AS n FROM work_projects WHERE slug IS NULL').get() as { n: number }).n : 1;
    const indexed = (this.db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE type='index' AND name='work_projects_slug'").get() as { n: number }).n;
    if (!missing.length && !unslugged && indexed) return;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      for (const [, definition] of missing) this.db.exec(`ALTER TABLE work_projects ADD COLUMN ${definition}`);
      const taken = new Set((this.db.prepare('SELECT slug FROM work_projects WHERE slug IS NOT NULL').all() as { slug: string }[]).map(row => row.slug));
      const rows = this.db.prepare('SELECT id,title FROM work_projects WHERE slug IS NULL ORDER BY rowid').all() as { id: string; title: string }[];
      const save = this.db.prepare('UPDATE work_projects SET slug=? WHERE id=?');
      for (const row of rows) { const slug = projectSlug(row.title, taken); taken.add(slug); save.run(slug, row.id); }
      this.db.exec('CREATE UNIQUE INDEX IF NOT EXISTS work_projects_slug ON work_projects(slug)');
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
  private rows(): Row[] {
    return this.db.prepare(`SELECT ${COLUMNS} FROM work_projects ORDER BY rowid`).all() as unknown as Row[];
  }
  snapshot(): WorkProjects {
    return {
      projects: this.rows().map(project),
      hiddenIds: (
        this.db.prepare('SELECT id FROM work_project_visibility WHERE hidden=1').all() as { id: string }[]
      ).map((row) => row.id),
      areas: this.areas(),
    };
  }
  /** #209: saved areas by project id. A row with a null area is an explicit "To sort". */
  areas(): Record<string, AreaId | null> {
    const rows = this.db.prepare('SELECT id,area FROM work_project_areas ORDER BY rowid').all() as { id: string; area: string | null }[];
    return Object.fromEntries(rows.map(row => [row.id, isAreaId(row.area) ? row.area : null]));
  }
  /** Saves one project's area. Any project id: local (`board:`), GitHub, or configured (`config:<id>`). */
  setArea(id: string, area: AreaId | null) {
    if (!id || id.length > 300) throw new WorkProjectError('PROJECT_NOT_FOUND', 404);
    this.db.prepare('INSERT INTO work_project_areas VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET area=excluded.area,updated_at=excluded.updated_at')
      .run(id, area, this.clock().toISOString());
    return this.snapshot();
  }
  /** A local project by its id (`board:<uuid>`) or its slug. */
  find(ref: string): LocalProject | null {
    const row = this.db.prepare(`SELECT ${COLUMNS} FROM work_projects WHERE id=? OR slug=?`).get(ref, ref) as Row | undefined;
    return row ? project(row) : null;
  }
  /** Like find, but a missing project is a 404 that names the available slugs (for agents). */
  resolve(ref: string): LocalProject {
    const found = this.find(ref);
    if (!found) throw new WorkProjectError('PROJECT_NOT_FOUND', 404, { available: this.rows().map(row => row.slug) });
    return found;
  }
  /** `body` defaults to the description: an old caller's description becomes the page body. */
  create(title: string, description = '', body = description, workMode: WorkMode | null = null): LocalProject {
    const mode = workModeOf(workMode);
    const taken = new Set(this.rows().map(row => row.slug));
    const row = { id: `board:${randomUUID()}`, title, createdAt: this.clock().toISOString(), slug: projectSlug(title, taken) };
    this.db.prepare('INSERT INTO work_projects(id,title,created_at,slug,description,body,private,revision,updated_at,work_mode) VALUES(?,?,?,?,?,?,0,1,NULL,?)')
      .run(row.id, row.title, row.createdAt, row.slug, legacyDescription(body), body, mode);
    return this.find(row.id)!;
  }
  /** `board_project create`: the same requestId returns the same project; another input under it is a conflict. */
  createOnce(requestId: string, title: string, description = '', body?: string, workMode?: WorkMode | null): LocalProject {
    // An absent work mode keeps the fingerprint of builds before Chantier 3.
    const parts: unknown[] = body === undefined ? [title, description] : [title, description, body];
    if (workMode !== undefined && workMode !== null) parts.push({ workMode });
    const fingerprint = createHash('sha256').update(JSON.stringify(parts)).digest('hex');
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const prior = this.db.prepare('SELECT fingerprint,project_id FROM work_project_receipts WHERE id=?').get(requestId) as { fingerprint: string; project_id: string } | undefined;
      if (prior) {
        if (prior.fingerprint !== fingerprint) throw new WorkProjectError('PROJECT_REQUEST_CONFLICT', 409);
        this.db.exec('COMMIT');
        return this.resolve(prior.project_id);
      }
      const created = this.create(title, description, body ?? description, workMode ?? null);
      this.db.prepare('INSERT INTO work_project_receipts VALUES(?,?,?)').run(requestId, fingerprint, created.id);
      this.db.exec('COMMIT');
      return created;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
  visibility(id: string, hidden: boolean) {
    this.db
      .prepare('INSERT INTO work_project_visibility VALUES(?,?) ON CONFLICT(id) DO UPDATE SET hidden=excluded.hidden')
      .run(id, Number(hidden));
    return this.snapshot();
  }
  /**
   * Title, body and private, with the revision the editor saw. A rename keeps the slug.
   * `description` is the old name of the body: it replaces the body. The description column keeps the body's first 4000 characters.
   */
  edit(id: string, changes: { title?: string; description?: string; body?: string; private?: boolean }, expectedRevision: number): LocalProject {
    const current = this.find(id);
    if (!current || current.id !== id) throw new WorkProjectError('PROJECT_NOT_FOUND', 404);
    const stale = (now: LocalProject) => new WorkProjectError('PROJECT_STALE', 409, { revision: now.revision, project: projectHeader(now) });
    if (current.revision !== expectedRevision) throw stale(current);
    const body = changes.body ?? changes.description ?? current.body;
    const next = { title: changes.title ?? current.title, body, private: changes.private ?? current.private };
    if (next.title === current.title && next.body === current.body && next.private === current.private) return current;
    const changed = this.db.prepare('UPDATE work_projects SET title=?,description=?,body=?,private=?,revision=revision+1,updated_at=? WHERE id=? AND revision=?')
      .run(next.title, next.body === current.body ? current.description : legacyDescription(next.body), next.body, Number(next.private), this.clock().toISOString(), id, expectedRevision).changes;
    if (!changed) throw stale(this.find(id)!);
    return this.find(id)!;
  }
  /**
   * #339 `board_project relate`: sets (or removes, with null) the one parent of a project. A project cannot be its own
   * parent or the parent of one of its ancestors: that cycle is refused with PROJECT_PARENT_CYCLE and the chain.
   * Nothing else changes: both projects keep their tasks, pages, revision and address.
   */
  setParent(ref: string, parentRef: string | null): LocalProject {
    const child = this.resolve(ref);
    if (parentRef === null) {
      this.db.prepare('UPDATE work_projects SET parent_id=NULL WHERE id=?').run(child.id);
      return this.find(child.id)!;
    }
    const parent = this.resolve(parentRef);
    const chain = [child.slug];
    for (let at: LocalProject | null = parent; at; at = at.parentId ? this.find(at.parentId) : null) {
      chain.push(at.slug);
      if (at.id === child.id || chain.length > 200)
        throw new WorkProjectError('PROJECT_PARENT_CYCLE', 409, { chain: chain.reverse(),
          hint: `"${parent.slug}" is "${child.slug}" or one of its sub-projects. A project cannot be inside itself.` });
    }
    this.db.prepare('UPDATE work_projects SET parent_id=? WHERE id=?').run(parent.id, child.id);
    return this.find(child.id)!;
  }
  /**
   * Chantier 3 `board_project work_mode` and `PATCH {workMode}`: sets (or clears, with null) the project's work mode.
   * No revision: title, body and revision stay as they are. Any value but A, B, C or null is PROJECT_WORK_MODE_INVALID.
   */
  setWorkMode(ref: string, workMode: unknown): LocalProject {
    const found = this.resolve(ref);
    this.db.prepare('UPDATE work_projects SET work_mode=? WHERE id=?').run(workModeOf(workMode), found.id);
    return this.find(found.id)!;
  }
  /** #339: the direct sub-projects of a project, by title. */
  children(projectId: string): LocalProject[] {
    return this.rows().filter(row => row.parent_id === projectId).map(project).sort((a, b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
  }
  /** #339: every sub-project under a project (children, their children…), depth first. Never the project itself. */
  descendants(projectId: string): LocalProject[] {
    const all = this.rows().map(project), seen = new Set([projectId]), result: LocalProject[] = [];
    const walk = (id: string) => {
      for (const child of all.filter(item => item.parentId === id).sort((a, b) => a.title.localeCompare(b.title))) {
        if (seen.has(child.id)) continue;
        seen.add(child.id);
        result.push(child);
        walk(child.id);
      }
    };
    walk(projectId);
    return result;
  }
  /** #339: each project's counts plus all its sub-projects' counts. */
  treeCounts(counts: Map<string, LocalProjectCounts>): Map<string, LocalProjectCounts> {
    const result = new Map<string, LocalProjectCounts>();
    for (const id of counts.keys()) {
      const total = addCounts(ZERO(), counts.get(id)!);
      for (const child of this.descendants(id)) if (counts.has(child.id)) addCounts(total, counts.get(child.id)!);
      result.set(id, total);
    }
    return result;
  }
  links(projectId?: string): ProjectLink[] {
    const rows = projectId === undefined
      ? this.db.prepare('SELECT * FROM work_project_links ORDER BY added_at,rowid').all()
      : this.db.prepare('SELECT * FROM work_project_links WHERE project_id=? ORDER BY added_at,rowid').all(projectId);
    return (rows as unknown as LinkRow[]).map(link);
  }
  /**
   * Add a link. `page`: the caller checked the page exists. `file`: an absolute path, read only to show it to Owner (#286). `url`: http or https.
   * The same project, kind and ref twice returns the first link unchanged.
   */
  addLink(projectId: string, input: { kind: ProjectLinkKind; ref: string; title?: string }, addedBy: string, pageTitle?: string): ProjectLink {
    const ref = linkRef(input.kind, input.ref);
    const select = () => this.db.prepare('SELECT * FROM work_project_links WHERE project_id=? AND kind=? AND ref=?').get(projectId, input.kind, ref) as LinkRow | undefined;
    const existing = select();
    if (existing) return link(existing);
    const title = input.title?.trim() || (input.kind === 'page' ? pageTitle : input.kind === 'file' ? basename(ref) : ref) || ref;
    this.db.prepare('INSERT INTO work_project_links VALUES(?,?,?,?,?,?,?) ON CONFLICT(project_id,kind,ref) DO NOTHING')
      .run(randomUUID(), projectId, input.kind, ref, title, addedBy, this.clock().toISOString());
    return link(select()!);
  }
  /** Removes the link only. A linked page stays in Library. */
  removeLink(projectId: string, linkId: string): { removed: string } {
    const removed = this.db.prepare('DELETE FROM work_project_links WHERE id=? AND project_id=?').run(linkId, projectId).changes;
    if (!removed) throw new WorkProjectError('PROJECT_LINK_NOT_FOUND', 404);
    return { removed: linkId };
  }
  /** Removes all local-project `page` links for a page/artifact key, optionally preserving one target project. */
  removePageLinks(rawRef: string, keepProjectId?: string): number {
    const ref = linkRef('page', rawRef);
    const changes = keepProjectId
      ? this.db.prepare("DELETE FROM work_project_links WHERE kind='page' AND ref=? AND project_id<>?").run(ref, keepProjectId).changes
      : this.db.prepare("DELETE FROM work_project_links WHERE kind='page' AND ref=?").run(ref).changes;
    return Number(changes ?? 0);
  }
  /** #286: the Board page designated as the project's audit, or null. */
  auditPage(projectId: string): string | null { return this.designated('work_project_audit', projectId); }
  /** #286 `board_project audit`: designates (or clears, with null) the project's audit page. The caller checked the page exists. */
  setAudit(projectId: string, pageId: string | null, by: string): string | null { return this.designate('work_project_audit', projectId, pageId, by); }
  /** #450: the project's Home page, its own slot (the rows of the one slot before #450 moved here once, see the constructor). */
  homePage(projectId: string): string | null { return this.designated('work_project_home', projectId); }
  setHome(projectId: string, pageId: string | null, by: string): string | null { return this.designate('work_project_home', projectId, pageId, by); }
  private designated(table: 'work_project_audit' | 'work_project_home', projectId: string): string | null {
    return (this.db.prepare(`SELECT page_id FROM ${table} WHERE project_id=?`).get(projectId) as { page_id: string } | undefined)?.page_id ?? null;
  }
  private designate(table: 'work_project_audit' | 'work_project_home', projectId: string, pageId: string | null, by: string): string | null {
    if (pageId === null) this.db.prepare(`DELETE FROM ${table} WHERE project_id=?`).run(projectId);
    else this.db.prepare(`INSERT INTO ${table} VALUES(?,?,?,?) ON CONFLICT(project_id) DO UPDATE SET page_id=excluded.page_id,set_by=excluded.set_by,set_at=excluded.set_at`)
      .run(projectId, linkRef('page', pageId), by, this.clock().toISOString());
    return this.designated(table, projectId);
  }
  /** Each linked page's projects, keyed as the catalogue keys pages (`page:<id>`). */
  pageProjects(): Map<string, LocalProjectRef[]> {
    const projects = new Map(this.rows().map(row => [row.id, project(row)]));
    const result = new Map<string, LocalProjectRef[]>();
    for (const item of this.links().filter(item => item.kind === 'page')) {
      const owner = projects.get(item.projectId);
      if (!owner) continue;
      const key = item.ref.startsWith('artifact:') || item.ref.startsWith('page:') ? item.ref : `page:${item.ref}`;
      result.set(key, [...result.get(key) ?? [], { id: owner.id, slug: owner.slug, title: owner.title, private: owner.private }]);
    }
    return result;
  }
  /** The tasks of one project, from both stores, in one shape. */
  tasks(projectId: string, sources: Pick<ProjectSources, 'tasks' | 'todos'>): ProjectHomeTask[] {
    const local = sources.tasks().filter(task => task.source === 'local' && task.localProjectId === projectId && task.revision !== undefined).map(task => {
      const row = localTaskRequest(task);
      return { id: row.id, kind: 'task' as const, title: row.title, due: row.due, state: row.state, doneAt: row.doneAt, owner: null, revision: row.revision };
    });
    const todos = sources.todos().filter(row => row.projectId === projectId).map(row => ({
      id: row.id, kind: 'todo' as const, title: row.title, due: row.due, state: row.state, doneAt: row.doneAt, owner: row.owner ?? null,
      revision: row.revision, ...(row.postponed?.length ? { postponed: row.postponed } : {}),
      // #337: its label, its bucket and the agent that recorded it.
      label: row.label ?? null, ...(row.backlog ? { backlog: true } : {}), ...(row.createdBy ? { createdBy: row.createdBy } : {}),
      // #365: the four parts, the proof and the files. Null: « à préciser » on an old row.
      why: row.why ?? null, origin: row.origin ?? null, doneWhen: row.doneWhen ?? null, result: row.result ?? null,
      files: row.files ?? [], proof: row.proof ?? [], ...(row.startedAt ? { startedAt: row.startedAt } : {}), ...(row.doneBy ? { doneBy: row.doneBy } : {}),
    }));
    return [...local, ...todos].sort((a, b) => (a.due ?? '9999').localeCompare(b.due ?? '9999') || a.id.localeCompare(b.id));
  }
  /** Counts for every project at once, from both task stores. */
  counts(sources: Pick<ProjectSources, 'tasks' | 'todos'>, now = this.clock()): Map<string, LocalProjectCounts> {
    const result = new Map<string, LocalProjectCounts>(this.rows().map(row => [row.id, ZERO()]));
    const today = parisDayOf(now);
    const add = (projectId: string | null | undefined, task: { due: string | null; state: string; backlog?: boolean; kind?: string }) => {
      const counts = projectId ? result.get(projectId) : undefined;
      if (!counts) return;
      counts.tasks++;
      // #337: a backlog to-do is someday: never open, late or due today, here and in a parent's tree counts (#339).
      // #365: an agent's task is the agent's: never in his open, late or due-today counts.
      if (task.state === 'done' || task.backlog || task.kind === 'agent') return;
      counts.open++;
      if (isLate(task.due, now)) counts.late++;
      else if (task.due && parisDayOf(task.due) === today) counts.dueToday++;
    };
    for (const task of sources.tasks()) if (task.source === 'local' && task.revision !== undefined) add(task.localProjectId, localTaskRequest(task));
    for (const row of sources.todos()) add(row.projectId, row);
    for (const item of this.links()) {
      const counts = result.get(item.projectId);
      if (counts && item.kind === 'page') counts.pages++;
      if (counts && item.kind === 'file') counts.files++;
    }
    return result;
  }
  home(ref: string, sources: ProjectSources): ProjectHome {
    const found = this.find(ref);
    if (!found) throw new WorkProjectError('PROJECT_NOT_FOUND', 404);
    const links = this.links(found.id);
    const slot = (pageId: string | null): ProjectAudit | null => {
      if (!pageId) return null;
      const page = sources.page(pageId);
      return { pageId, title: page?.title ?? pageId, exists: !!page, updatedAt: page?.updatedAt ?? null,
        by: page?.author ?? null, changed: page?.note?.trim() || null, read: page ? page.read : null };
    };
    return {
      project: projectHeader(found),
      home: slot(this.homePage(found.id)),
      audit: slot(this.auditPage(found.id)),
      tasks: this.tasks(found.id, sources),
      obsolete: (sources.obsolete?.() ?? []).filter(row => row.projectId === found.id && row.obsolete)
        .map(row => ({ id: row.id, title: row.title, due: row.due, revision: row.revision, ...row.obsolete! }))
        .sort((a, b) => b.at.localeCompare(a.at) || a.id.localeCompare(b.id)),
      closed: (sources.closed?.() ?? []).filter(row => row.projectId === found.id && row.closed)
        .map(row => ({ id: row.id, title: row.title, due: row.due, revision: row.revision, reason: row.closed!.reason, at: row.closed!.at,
          ...(row.postponed?.length ? { postponed: row.postponed } : {}), ...(row.kind === 'agent' && row.owner ? { droppedBy: row.owner.name } : {}) }))
        .sort((a, b) => b.at.localeCompare(a.at) || a.id.localeCompare(b.id)),
      pages: links.filter(item => item.kind === 'page').map(item => {
        const page = sources.page(item.ref);
        return { linkId: item.linkId, id: item.ref, title: page?.title ?? item.title, updatedAt: page?.updatedAt ?? null, read: page ? page.read : null, addedBy: item.addedBy, addedAt: item.addedAt };
      }),
      files: links.filter(item => item.kind === 'file').map(item => ({ linkId: item.linkId, path: item.ref, title: item.title, exists: pathExists(item.ref), addedBy: item.addedBy, addedAt: item.addedAt })),
      urls: links.filter(item => item.kind === 'url').map(item => ({ linkId: item.linkId, url: item.ref, title: item.title, addedBy: item.addedBy, addedAt: item.addedAt })),
      ...this.tree(found, sources),
    };
  }
  /** #458: every project above this one, the root first. A broken chain (a missing parent) stops there. */
  ancestors(project: LocalProject): LocalProject[] {
    const chain: LocalProject[] = [], seen = new Set([project.id]);
    for (let at = project.parentId ? this.find(project.parentId) : null; at && !seen.has(at.id); at = at.parentId ? this.find(at.parentId) : null) {
      seen.add(at.id);
      chain.unshift(at);
    }
    return chain;
  }
  /** #458: a project's pages, files and links, as its parent's tree folds them under its row. */
  refs(projectId: string, sources: Pick<ProjectSources, 'page'>): ProjectRefs {
    const links = this.links(projectId);
    return {
      pages: links.filter(item => item.kind === 'page').map(item => { const page = sources.page(item.ref); return { id: item.ref, title: page?.title ?? item.title, read: page ? page.read : null }; }),
      files: links.filter(item => item.kind === 'file').map(item => ({ linkId: item.linkId, title: item.title })),
      urls: links.filter(item => item.kind === 'url').map(item => ({ url: item.ref, title: item.title })),
    };
  }
  /**
   * #339: the parent, the children with their tree counts and NOW, and every sub-project's tasks marked with its project.
   * #458: each child also brings its goal, its dated plan, its pages, files and links, and its own children (3 levels in
   * all); the page brings its ancestors (the breadcrumb), its parent's goal and plan (« Vue d'ensemble ») and its own plan.
   */
  private tree(found: LocalProject, sources: ProjectSources): Pick<ProjectHome, 'parent' | 'children' | 'subTasks' | 'ancestors' | 'parentPlan' | 'timeline'> {
    const parent = found.parentId ? this.find(found.parentId) : null;
    const parentRecord = parent ? sources.plan?.(parent.id) ?? null : null;
    const head = {
      parent: parent ? projectRef(parent) : null,
      ancestors: this.ancestors(found).map(projectRef),
      parentPlan: parent ? { goal: parentRecord?.projectGoal?.text ?? null, ...timelineOf(parentRecord) } : null,
      timeline: timelineOf(sources.plan?.(found.id)),
    };
    const below = this.descendants(found.id);
    if (!below.length) return { ...head, children: [], subTasks: [] };
    const tree = this.treeCounts(this.counts(sources));
    const seen = new Set([found.id]);
    const child = (item: LocalProject, depth: number): ProjectChild => {
      seen.add(item.id);
      const record = sources.plan?.(item.id) ?? null;
      return {
        ...projectRef(item), counts: tree.get(item.id) ?? ZERO(), now: sources.now?.(item.id) ?? null,
        goal: record?.projectGoal?.text ?? null, timeline: timelineOf(record), refs: this.refs(item.id, sources),
        children: depth < TREE_DEPTH ? this.children(item.id).filter(next => !seen.has(next.id)).map(next => child(next, depth + 1)) : [],
        // #458 round 3: past 3 levels, how many sub-projects sit lower (« + N sous-projets plus profonds »).
        deeper: depth < TREE_DEPTH ? 0 : this.descendants(item.id).filter(next => !seen.has(next.id)).length,
      };
    };
    const children: ProjectChild[] = this.children(found.id).map(item => child(item, 1));
    const subTasks: ProjectSubTask[] = below.flatMap(item => this.tasks(item.id, sources).map(task => ({ ...task, project: projectRef(item) })));
    return { ...head, children, subTasks };
  }
}

/** What an older build reads as the description: the body's first 4000 characters. */
const legacyDescription = (body: string) => body.slice(0, PROJECT_DESCRIPTION_MAX);

/** A stat only. The file itself is read only by its preview (#286, server/project-files.ts). */
function pathExists(path: string): boolean {
  try { statSync(path); return true; } catch { return false; }
}

/** The stored form of a link's ref, or a 400 refusal. */
export function linkRef(kind: ProjectLinkKind, raw: string): string {
  const value = raw.trim();
  if (!value || value.length > 2000 || /[\0\r\n]/.test(value)) throw new WorkProjectError('PROJECT_LINK_INVALID', 400);
  if (kind === 'page') {
    if (value.startsWith('artifact:')) {
      if (!artifactId.safeParse(value.slice('artifact:'.length)).success) throw new WorkProjectError('PROJECT_LINK_INVALID', 400);
      return value;
    }
    const pageId = value.startsWith('page:') ? value.slice('page:'.length) : value;
    if (!/^[a-z0-9][a-z0-9-]{0,79}$/.test(pageId)) throw new WorkProjectError('PROJECT_LINK_INVALID', 400);
    return pageId;
  }
  if (kind === 'file') {
    if (!isAbsolute(value) || !value.startsWith('/')) throw new WorkProjectError('PROJECT_LINK_PATH_RELATIVE', 400);
    return normalize(value).replace(/(.)\/+$/, '$1');
  }
  let url: URL;
  try { url = new URL(value); } catch { throw new WorkProjectError('PROJECT_LINK_INVALID', 400); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new WorkProjectError('PROJECT_LINK_INVALID', 400);
  return url.href;
}
