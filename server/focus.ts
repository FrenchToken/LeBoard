import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type { PersonalSource } from '../shared/personal';
import {
  FocusStepUpdateSchema, ProjectsFileSchema, firstIssue, focusOwner, isMine, parisDayOf, sameSlot, slotTomorrow, viewProjects,
  type FocusProject, type FocusSlot, type FocusSnapshot, type FocusStep, type FocusStepReceipt,
} from '../shared/projects';

/*
 * Focus (issue #156): the Coach's `coach/projects.json`, read like `coach/today.json` (server/personal.ts) and written
 * only by his own clicks through scripts/focus-step.py (the shared Coach lock, the file's SHA-256 as revision).
 * His Done outlives a stale Coach write, as today's actions do (keepMarks): the mark is kept here and the file repaired.
 */

export class FocusError extends Error {
  constructor(readonly code: string, readonly status: 404 | 409 | 503 = 409) { super(code); }
}
const CODES = ['FOCUS_CONFLICT', 'FOCUS_BUSY', 'FOCUS_STEP_NOT_FOUND', 'FOCUS_STEP_NOT_YOURS'];
const SHA = /^[a-f0-9]{64}$/;
const receiptSchema = z.object({
  projectId: z.string(), stepId: z.string(), state: z.enum(['open', 'done', 'dropped']),
  slot: z.object({ start: z.string(), end: z.string() }).nullable().optional().transform(value => value ?? null),
  doneAt: z.string().nullable().optional().transform(value => value ?? null), revision: z.string().regex(SHA),
});

interface Packet { projectId: string; stepId: string; expectedRevision: string; state: FocusStep['state']; doneAt?: string | null; slot?: FocusSlot | null }

/** One explicit change of one step. The helper locks, compares and replaces the canonical file atomically. */
export function writeFocusStep(root: string, packet: Packet): Promise<FocusStepReceipt> {
  return new Promise((resolve, reject) => {
    const child = spawn('python3', [fileURLToPath(new URL('../scripts/focus-step.py', import.meta.url)), root], { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '', err = '';
    const timer = setTimeout(() => { child.kill('SIGTERM'); reject(new FocusError('FOCUS_BUSY')); }, 8_000);
    child.stdout.on('data', b => { out += b; if (out.length > 16_000) child.kill(); });
    child.stderr.on('data', b => { err += b; if (err.length > 16_000) child.kill(); });
    child.on('error', () => { clearTimeout(timer); reject(new FocusError('FOCUS_UNAVAILABLE', 503)); });
    child.on('exit', code => {
      clearTimeout(timer);
      if (code !== 0) {
        const reason = err.trim(), known = CODES.includes(reason) ? reason : 'FOCUS_UNAVAILABLE';
        reject(new FocusError(known, known === 'FOCUS_STEP_NOT_FOUND' ? 404 : known === 'FOCUS_UNAVAILABLE' ? 503 : 409));
      } else {
        try { resolve(receiptSchema.parse(JSON.parse(out))); }
        catch { reject(new FocusError('FOCUS_UNAVAILABLE', 503)); }
      }
    });
    child.stdin.on('error', () => undefined);
    // The server supplies this identity; the public mutation schema accepts no owner override.
    child.stdin.end(JSON.stringify({ ...packet, owner: focusOwner() }));
  });
}

interface SourceFile { source: PersonalSource; text: string }
type Read = (path: string, label: string, root: string) => Promise<SourceFile>;
interface Loaded {
  source: PersonalSource; revision: string | null; coachRevision: string | null; updatedAt: string | null;
  projects: FocusProject[]; warning: FocusSnapshot['warning']; warningDetail: string | null;
}
interface Mark { project_id: string; step_id: string; state: FocusStep['state']; slot: string | null; replaced: string | null; at: string }

const digest = (text: string) => createHash('sha256').update(text).digest('hex');
const parseSlot = (value: string | null): FocusSlot | null => { try { return value ? JSON.parse(value) as FocusSlot : null; } catch { return null; } };

export class FocusProjection {
  private cache: { at: number; stamp: string; value: Promise<Loaded> } | null = null;
  private readonly path: string;
  constructor(private root: string, private db: DatabaseSync, private read: Read, private demo = false) {
    db.exec('CREATE TABLE IF NOT EXISTS focus_step_marks(project_id TEXT NOT NULL,step_id TEXT NOT NULL,state TEXT NOT NULL,slot TEXT,replaced TEXT,at TEXT NOT NULL,PRIMARY KEY(project_id,step_id))');
    this.path = join(root, 'coach', 'projects.json');
  }

  /** The file is read again when it changes (size or time) and at least every 15 s, never on every request. */
  private async loaded(): Promise<Loaded> {
    let stamp = 'missing';
    try { const info = await stat(this.path); stamp = `${info.mtimeMs}:${info.size}`; } catch { /* Read below reports it. */ }
    if (!this.cache || this.cache.stamp !== stamp || Date.now() - this.cache.at > 15_000) {
      const value = this.load();
      this.cache = { at: Date.now(), stamp, value };
      value.catch(() => { if (this.cache?.value === value) this.cache = null; });
    }
    return this.cache.value;
  }

  private async load(): Promise<Loaded> {
    const file = await this.read(this.path, 'Coach projects', this.root);
    const empty = { source: file.source, revision: null, coachRevision: null, updatedAt: null, projects: [] };
    if (!file.source.available) return { ...empty, warning: file.source.warning === 'SOURCE_MISSING' ? 'PROJECTS_MISSING' : 'PROJECTS_UNREADABLE', warningDetail: file.source.warning };
    let raw: unknown;
    try { raw = JSON.parse(file.text); } catch { return { ...empty, warning: 'PROJECTS_UNREADABLE', warningDetail: 'file: not JSON' }; }
    const parsed = ProjectsFileSchema.safeParse(raw);
    if (!parsed.success) return { ...empty, warning: 'PROJECTS_UNREADABLE', warningDetail: firstIssue(parsed.error) };
    const projects: FocusProject[] = parsed.data.projects.map(project => ({ ...project, private: project.private === true }));
    const kept = await this.keepMarks(projects, digest(file.text));
    return { source: file.source, revision: kept.revision, coachRevision: parsed.data.revision ?? null, updatedAt: parsed.data.updatedAt ?? null, projects: kept.projects, warning: null, warningDetail: null };
  }

  /**
   * His click outlives a stale write. A Coach turn that read projects.json before his click can write the step back
   * (`open`, his earlier Done or Drop, or the old slot). Only he undoes his Done or Drop; a new slot holds until the
   * Coach plans a different one.
   * The file is repaired through the same locked helper; if it is busy, the view still shows his answer.
   */
  private async keepMarks(projects: FocusProject[], revision: string): Promise<{ projects: FocusProject[]; revision: string }> {
    const marks = this.db.prepare('SELECT project_id,step_id,state,slot,replaced,at FROM focus_step_marks').all() as unknown as Mark[];
    if (!marks.length) return { projects, revision };
    const forget = this.db.prepare('DELETE FROM focus_step_marks WHERE project_id=? AND step_id=?');
    for (const mark of marks) {
      const project = projects.find(item => item.id === mark.project_id), step = project?.steps.find(item => item.id === mark.step_id);
      if (!project || !step) { forget.run(mark.project_id, mark.step_id); continue; }
      let wanted: Partial<FocusStep> | null = null;
      if (mark.state === 'done' || mark.state === 'dropped') {
        if (step.state === mark.state) continue;
        // His latest Done or Drop wins over any other state a stale copy carries, `open` or the other one (Sol, PR 160):
        // Drop, Undo, Done, then a Coach write from the Drop copy must still read Done. Only his Undo clears the mark.
        wanted = { state: mark.state, doneAt: mark.state === 'done' ? mark.at : null };
      } else {
        const slot = parseSlot(mark.slot), replaced = parseSlot(mark.replaced);
        if (step.state !== 'open' || !slot) { forget.run(mark.project_id, mark.step_id); continue; }
        if (sameSlot(step.slot, slot)) continue;
        if (!sameSlot(step.slot, replaced)) { forget.run(mark.project_id, mark.step_id); continue; }
        wanted = { slot };
      }
      try {
        revision = (await writeFocusStep(this.root, {
          projectId: project.id, stepId: step.id, expectedRevision: revision, state: wanted.state ?? step.state,
          ...(wanted.state === 'done' ? { doneAt: wanted.doneAt } : {}), ...('slot' in wanted ? { slot: wanted.slot } : {}),
        })).revision;
      } catch { /* The next read repairs it. */ }
      Object.assign(step, wanted);
    }
    return { projects, revision };
  }

  async snapshot(now = new Date(), observer = false): Promise<FocusSnapshot> {
    const generatedAt = now.toISOString(), today = parisDayOf(now);
    if (this.demo) return { available: false, warning: 'PROJECTS_MISSING', warningDetail: null, revision: null, coachRevision: null, updatedAt: null, generatedAt, today, projects: [] };
    const loaded = await this.loaded();
    let projects = viewProjects(loaded.projects, now);
    // An observer never receives private words, even before the page masks them.
    if (observer) projects = projects.map(project => ({
      ...project, title: project.private ? '' : project.title, why: project.private ? '' : project.why, tags: project.private ? [] : project.tags,
      steps: project.steps.map(step => step.private ? { ...step, title: '', evidence: null } : step),
    }));
    return {
      available: !loaded.warning, warning: loaded.warning, warningDetail: loaded.warningDetail, revision: loaded.revision,
      coachRevision: loaded.coachRevision, updatedAt: loaded.updatedAt, generatedAt, today, projects,
    };
  }

  /** Done, Drop, Reopen (his Undo), a slot tomorrow, or a slot back (the Undo of a new slot). Only on his own steps. */
  async setStep(stepId: string, raw: unknown, now = new Date()): Promise<FocusStepReceipt> {
    const input = FocusStepUpdateSchema.parse(raw);
    if (!stepId || stepId.length > 160) throw new FocusError('FOCUS_STEP_NOT_FOUND', 404);
    if (this.demo) throw new FocusError('FOCUS_UNAVAILABLE', 503);
    this.cache = null;
    const loaded = await this.loaded();
    if (loaded.warning) throw new FocusError('FOCUS_UNAVAILABLE', 503);
    const step = loaded.projects.find(project => project.id === input.projectId)?.steps.find(item => item.id === stepId);
    if (!step) throw new FocusError('FOCUS_STEP_NOT_FOUND', 404);
    if (!isMine(step)) throw new FocusError('FOCUS_STEP_NOT_YOURS');
    const packet: Packet = { projectId: input.projectId, stepId, expectedRevision: input.expectedRevision, state: step.state };
    const previous = step.slot;
    switch (input.action) {
      case 'done': if (step.state === 'dropped') throw new FocusError('FOCUS_CONFLICT'); packet.state = 'done'; packet.doneAt = step.doneAt ?? now.toISOString(); break;
      case 'drop': if (step.state === 'done') throw new FocusError('FOCUS_CONFLICT'); packet.state = 'dropped'; break;
      case 'reopen': packet.state = 'open'; break;
      case 'reschedule-tomorrow':
        if (step.state !== 'open' || !step.slot) throw new FocusError('FOCUS_CONFLICT');
        packet.slot = slotTomorrow(step.slot, now); break;
      case 'set-slot':
        if (step.state !== 'open') throw new FocusError('FOCUS_CONFLICT');
        packet.slot = input.slot!; break;
    }
    const receipt = await writeFocusStep(this.root, packet);
    this.cache = null;
    const mark = this.db.prepare('SELECT replaced FROM focus_step_marks WHERE project_id=? AND step_id=?').get(input.projectId, stepId) as { replaced: string | null } | undefined;
    const save = this.db.prepare('INSERT OR REPLACE INTO focus_step_marks VALUES (?,?,?,?,?,?)');
    const forget = () => this.db.prepare('DELETE FROM focus_step_marks WHERE project_id=? AND step_id=?').run(input.projectId, stepId);
    if (input.action === 'done' || input.action === 'drop') save.run(input.projectId, stepId, receipt.state, null, null, receipt.doneAt ?? now.toISOString());
    else if (input.action === 'reopen') forget();
    else {
      const original = mark?.replaced ? parseSlot(mark.replaced) : previous;
      if (sameSlot(original, receipt.slot)) forget();
      else save.run(input.projectId, stepId, 'open', JSON.stringify(receipt.slot), JSON.stringify(original), now.toISOString());
    }
    return receipt;
  }
}
