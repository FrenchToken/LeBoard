import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import {
  emptyPlan, LEARNING_PLAN, PLAN_LIST_MAX, PLAN_RESOURCE_KINDS, PLAN_TEXT_MAX, TRAIN_KINDS,
  type PlanLogEntry, type PlanNote, type PlanPatch, type ProjectPlan,
} from '../shared/project-plan';

/*
 * #275: the store behind a project page's six sections and the Learning page's. One JSON record per page, with a
 * revision: a stale write is refused with the current record (PLAN_STALE). A log of what agents and he did, and his
 * notes from the project's add bar. The record never holds a card, a to-do or a link: those keep their own stores.
 */

export class PlanError extends Error {
  constructor(readonly code: string, readonly status: 400 | 404 | 409 = 400, readonly detail?: Record<string, unknown>) { super(code); }
}

const text = z.string().trim().min(1).max(PLAN_TEXT_MAX);
const short = z.string().trim().max(PLAN_TEXT_MAX);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const id = z.string().trim().min(1).max(120);
/** A Board path or an http(s) address. Never `javascript:` or another scheme. */
const link = z.string().trim().max(2000).refine(value => /^\/(?!\/)/.test(value) || /^https?:\/\//.test(value), 'PLAN_LINK_INVALID');
const list = <T extends z.ZodTypeAny>(item: T) => z.array(item).max(PLAN_LIST_MAX);

/** #450: « But du projet ». */
export const PlanProjectGoalSchema = z.object({ text, due: day.nullable().optional(), source: short.nullable().optional() }).strict();
export const PlanGoalSchema = z.object({
  text, proof: short, due: day.nullable(), source: short,
  progress: z.object({ done: z.number().int().min(0).max(1000), total: z.number().int().min(1).max(1000), label: z.string().trim().min(1).max(80) }).nullable().optional(),
  skill: short.nullable().optional(),
}).strict();
export const PlanNowSchema = z.object({
  text, who: z.string().trim().min(1).max(80), minutes: z.number().int().min(1).max(600).nullable(),
  note: short.nullable().optional(), link: link.nullable().optional(), taskId: id.nullable().optional(), sameAs: id.nullable().optional(),
  then: z.array(z.object({ when: z.string().trim().min(1).max(40), text }).strict()).max(6).optional(),
}).strict();
export const PlanMilestoneSchema = z.object({ id, date: day.nullable(), text, state: z.enum(['planned', 'done']), goal: z.boolean().optional() }).strict();
export const PlanCourseSchema = z.object({ id, code: z.string().trim().min(1).max(40), title: text, state: short, ref: z.string().trim().max(2000).nullable().optional() }).strict();
export const PlanTrainSchema = z.object({ via: text, kind: z.enum(TRAIN_KINDS), ref: z.string().trim().min(1).max(2000), label: z.string().trim().min(1).max(120) }).strict();
export const PlanResourceSchema = z.object({ id, kind: z.enum(PLAN_RESOURCE_KINDS), ref: z.string().trim().min(1).max(2000), title: text, sub: short.nullable().optional() }).strict();
export const PlanFieldsSchema = z.object({
  projectGoal: PlanProjectGoalSchema.nullable().optional(),
  goal: PlanGoalSchema.nullable().optional(), now: PlanNowSchema.nullable().optional(), milestones: list(PlanMilestoneSchema).optional(),
  courses: list(PlanCourseSchema).optional(), trains: list(PlanTrainSchema).optional(), resources: list(PlanResourceSchema).optional(),
  cards: z.array(z.string().trim().min(1).max(200)).max(PLAN_LIST_MAX).optional(),
}).strict();
/** `PATCH /api/plans/:owner`: the fields to replace and the revision read (0 when the page had no record yet). */
export const PlanPatchSchema = PlanFieldsSchema.extend({ expectedRevision: z.number().int().min(0) }).strict();
export const PlanNoteSchema = z.object({ text: z.string().trim().min(1).max(4000), requestId: z.string().uuid() }).strict();
export const PlanLogSchema = z.object({ text, result: short.nullable().optional(), requestId: z.string().uuid() }).strict();

type Row = { owner: string; payload: string; revision: number; updated_at: string | null; updated_by: string | null };
type LogRow = { id: string; owner: string; at: string; who: string; actor: string; text: string; result: string | null };
type NoteRow = { id: string; owner: string; text: string; added_by: string; added_at: string };

export class ProjectPlansStore {
  constructor(private db: DatabaseSync, private clock = () => new Date()) {
    db.exec(`CREATE TABLE IF NOT EXISTS project_plans(owner TEXT PRIMARY KEY,payload TEXT NOT NULL,revision INTEGER NOT NULL,updated_at TEXT,updated_by TEXT);
      CREATE TABLE IF NOT EXISTS project_plan_log(id TEXT PRIMARY KEY,owner TEXT NOT NULL,at TEXT NOT NULL,who TEXT NOT NULL,actor TEXT NOT NULL,text TEXT NOT NULL,result TEXT);
      CREATE INDEX IF NOT EXISTS project_plan_log_owner ON project_plan_log(owner,at);
      CREATE TABLE IF NOT EXISTS project_plan_notes(id TEXT PRIMARY KEY,owner TEXT NOT NULL,text TEXT NOT NULL,added_by TEXT NOT NULL,added_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS project_plan_migrations(id TEXT PRIMARY KEY,at TEXT NOT NULL);`);
  }
  get(owner: string): ProjectPlan {
    const row = this.db.prepare('SELECT * FROM project_plans WHERE owner=?').get(owner) as Row | undefined;
    if (!row) return emptyPlan(owner);
    return { ...emptyPlan(owner), ...JSON.parse(row.payload), owner, revision: row.revision, updatedAt: row.updated_at, updatedBy: row.updated_by };
  }
  all(): ProjectPlan[] {
    return (this.db.prepare('SELECT owner FROM project_plans ORDER BY rowid').all() as { owner: string }[]).map(row => this.get(row.owner));
  }
  /** Replaces the given fields against the revision read. The same content twice changes nothing. */
  write(owner: string, raw: unknown, actor: string): ProjectPlan {
    const { expectedRevision, ...changes } = PlanPatchSchema.parse(raw) as PlanPatch;
    return this.apply(owner, changes, expectedRevision, actor);
  }
  apply(owner: string, changes: Omit<PlanPatch, 'expectedRevision'>, expectedRevision: number, actor: string): ProjectPlan {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const current = this.get(owner);
      if (current.revision !== expectedRevision) throw new PlanError('PLAN_STALE', 409, { revision: current.revision, plan: current });
      const { owner: _o, revision: _r, updatedAt: _u, updatedBy: _b, ...stored } = current;
      const next = { ...stored, ...Object.fromEntries(Object.entries(changes).filter(([, value]) => value !== undefined)) };
      if (JSON.stringify(next) === JSON.stringify(stored)) { this.db.exec('COMMIT'); return current; }
      this.db.prepare('INSERT INTO project_plans VALUES(?,?,?,?,?) ON CONFLICT(owner) DO UPDATE SET payload=excluded.payload,revision=excluded.revision,updated_at=excluded.updated_at,updated_by=excluded.updated_by')
        .run(owner, JSON.stringify(next), current.revision + 1, this.clock().toISOString(), actor);
      this.db.exec('COMMIT');
      return this.get(owner);
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
  /** Moves the record to a new owner key (never used for Learning). */
  remove(owner: string) { this.db.prepare('DELETE FROM project_plans WHERE owner=?').run(owner); }
  /** One entry of Since yesterday. The same id twice keeps the first. */
  log(owner: string, entry: { id?: string; who: string; actor: string; text: string; result?: string | null; at?: string }): PlanLogEntry {
    const row = { id: entry.id ?? randomUUID(), at: entry.at ?? this.clock().toISOString() };
    this.db.prepare('INSERT INTO project_plan_log VALUES(?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING')
      .run(row.id, owner, row.at, entry.who, entry.actor, entry.text, entry.result ?? null);
    const saved = this.db.prepare('SELECT * FROM project_plan_log WHERE id=?').get(row.id) as LogRow;
    if (saved.owner !== owner) throw new PlanError('PLAN_REQUEST_CONFLICT', 409);
    return logEntry(saved);
  }
  logs(owner: string, fromDay?: string): PlanLogEntry[] {
    const rows = this.db.prepare('SELECT * FROM project_plan_log WHERE owner=? ORDER BY at,rowid').all(owner) as LogRow[];
    return rows.map(logEntry).filter(entry => !fromDay || entry.at.slice(0, 10) >= shiftDay(fromDay, -1));
  }
  addNote(owner: string, input: unknown, addedBy: string): PlanNote {
    const { text, requestId } = PlanNoteSchema.parse(input);
    this.db.prepare('INSERT INTO project_plan_notes VALUES(?,?,?,?,?) ON CONFLICT(id) DO NOTHING').run(requestId, owner, text, addedBy, this.clock().toISOString());
    const row = this.db.prepare('SELECT * FROM project_plan_notes WHERE id=?').get(requestId) as NoteRow;
    if (row.owner !== owner || row.text !== text) throw new PlanError('PLAN_REQUEST_CONFLICT', 409);
    return note(row);
  }
  notes(owner: string): PlanNote[] {
    return (this.db.prepare('SELECT * FROM project_plan_notes WHERE owner=? ORDER BY added_at,rowid').all(owner) as NoteRow[]).map(note);
  }
  removeNote(owner: string, noteId: string) {
    if (!this.db.prepare('DELETE FROM project_plan_notes WHERE id=? AND owner=?').run(noteId, owner).changes) throw new PlanError('PLAN_NOTE_NOT_FOUND', 404);
    return { removed: noteId };
  }
  migrated(idValue: string): boolean {
    return Boolean(this.db.prepare('SELECT 1 FROM project_plan_migrations WHERE id=?').get(idValue));
  }
  markMigrated(idValue: string) {
    this.db.prepare('INSERT OR IGNORE INTO project_plan_migrations VALUES(?,?)').run(idValue, this.clock().toISOString());
  }
}

const logEntry = (row: LogRow): PlanLogEntry => ({ id: row.id, at: row.at, who: row.who, actor: row.actor, text: row.text, result: row.result });
const note = (row: NoteRow): PlanNote => ({ id: row.id, text: row.text, addedBy: row.added_by, addedAt: row.added_at });
/** `2026-11-16` and -1 → `2026-11-15`. A margin for UTC timestamps: the exact Paris-day filter is in the view. */
export const shiftDay = (value: string, days: number) => new Date(Date.parse(`${value}T12:00:00Z`) + days * 86400_000).toISOString().slice(0, 10);

export { LEARNING_PLAN };
