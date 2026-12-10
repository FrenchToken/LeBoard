import { wallTimeInstants } from './zoned-time';
import { boardTimezone, boardSettings }  from './board-settings';
import { z } from 'zod';
import { isCareerText } from './private-text';

/*
 * Focus: the project of the week or weekend (issue #156). The Coach owns `<learningRoot>/coach/projects.json`
 * (contract in docs/focus.md). The Board reads it, derives what is missed, and writes only Owner's own clicks
 * (Done, Drop, a new slot) through the locked helper scripts/focus-step.py.
 *
 * `missed` is never stored: an open step whose slot has ended is missed now, for him and for the agents.
 */

/** An ISO time with its offset (`2026-11-07T20:00:00+01:00` or `…Z`). A local time without offset is ambiguous. */
const isoWithOffset = z.string().max(40)
  .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/, 'an ISO time with its offset')
  .refine(value => Number.isFinite(Date.parse(value)), 'a real time');
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'a YYYY-MM-DD day').refine(value => Number.isFinite(Date.parse(`${value}T12:00:00Z`)), 'a real day');
const id = z.string().min(1).max(160);

export const FocusSlotSchema = z.object({ start: isoWithOffset, end: isoWithOffset })
  .refine(slot => Date.parse(slot.end) >= Date.parse(slot.start), 'a slot that ends after it starts');
export const FocusStepSchema = z.object({
  id,
  title: z.string().min(1).max(500),
  /** `owner` (any case) for his own steps; any other name is an agent (`Coach`, `Tutor`, `agent`…). */
  owner: z.string().min(1).max(80),
  state: z.enum(['open', 'done', 'dropped']),
  slot: FocusSlotSchema.nullable().default(null),
  /** A link or a short note that proves it: kept as written. */
  evidence: z.string().max(2000).nullable().default(null),
  doneAt: isoWithOffset.nullable().default(null),
});
export const FocusProjectSchema = z.object({
  id,
  title: z.string().min(1).max(300),
  horizon: z.enum(['weekend', 'week', 'month']),
  start: day,
  end: day,
  /** Domains only: health, learning, presence, acme… */
  tags: z.array(z.string().min(1).max(40)).max(12).default([]),
  private: z.boolean().optional(),
  status: z.enum(['active', 'done', 'dropped']),
  why: z.string().max(1000).default(''),
  steps: z.array(FocusStepSchema).max(60),
  next: id.nullable().default(null),
}).superRefine((project, context) => {
  if (project.end < project.start) context.addIssue({ code: 'custom', path: ['end'], message: 'an end on or after the start' });
  const seen = new Set<string>();
  project.steps.forEach((step, index) => {
    if (seen.has(step.id)) context.addIssue({ code: 'custom', path: ['steps', index, 'id'], message: 'a step id used once in its project' });
    seen.add(step.id);
  });
});
export const ProjectsFileSchema = z.object({
  v: z.literal(1),
  updatedAt: isoWithOffset.nullable().optional(),
  /** The Coach's own revision label. The Board's concurrency check is the file's SHA-256, not this field. */
  revision: z.string().max(120).nullable().optional(),
  projects: z.array(FocusProjectSchema).max(200),
}).superRefine((file, context) => {
  const seen = new Set<string>();
  file.projects.forEach((project, index) => {
    if (seen.has(project.id)) context.addIssue({ code: 'custom', path: ['projects', index, 'id'], message: 'a project id used once' });
    seen.add(project.id);
  });
});

export type FocusSlot = z.infer<typeof FocusSlotSchema>;
export type FocusStep = z.infer<typeof FocusStepSchema>;
export type FocusHorizon = 'weekend' | 'week' | 'month';
export interface FocusProject extends Omit<z.infer<typeof FocusProjectSchema>, 'private'> { private: boolean }
export type ProjectsFile = z.infer<typeof ProjectsFileSchema>;

export interface FocusStepView extends FocusStep {
  /** His own step: only these carry buttons. */
  mine: boolean;
  /** Open and its slot has ended. Derived at read time, never stored. */
  missed: boolean;
  /** Its project is private, or its words match the Board's privacy rule: masked until he reveals private text. */
  private: boolean;
}
export interface FocusCounts { total: number; done: number; missed: number; dropped: number; open: number; agent: number }
export interface FocusProjectView extends Omit<FocusProject, 'steps'> {
  steps: FocusStepView[];
  /** Active and its period has not ended: shown on Today. The first one is the band. */
  current: boolean;
  counts: FocusCounts;
  /** His next step: a missed one first, then the Coach's `next`, then his earliest open step. */
  nextStep: { id: string; late: boolean } | null;
}
export type FocusWarning = 'PROJECTS_MISSING' | 'PROJECTS_UNREADABLE';
export interface FocusSnapshot {
  available: boolean;
  /** `PROJECTS_UNREADABLE`: the file exists and fails the schema; Today shows a quiet source warning. */
  warning: FocusWarning | null;
  /** The first schema problem, as a path and a rule (never a value from the file). */
  warningDetail: string | null;
  /** SHA-256 of the file as read: the `expectedRevision` of his next click. */
  revision: string | null;
  coachRevision: string | null;
  updatedAt: string | null;
  generatedAt: string;
  /** Paris day of `generatedAt`. */
  today: string;
  /** Current projects first (shortest horizon first), then the others, latest period first. */
  projects: FocusProjectView[];
}
export type FocusStepAction = 'done' | 'drop' | 'reopen' | 'reschedule-tomorrow' | 'set-slot';
export const FocusStepUpdateSchema = z.object({
  projectId: id,
  expectedRevision: z.string().regex(/^[a-f0-9]{64}$/),
  action: z.enum(['done', 'drop', 'reopen', 'reschedule-tomorrow', 'set-slot']),
  /** Only with `set-slot` (the Undo of a new slot). */
  slot: FocusSlotSchema.optional(),
}).strict().refine(input => (input.action === 'set-slot') === (input.slot !== undefined), 'a slot only with set-slot');
export type FocusStepUpdate = z.infer<typeof FocusStepUpdateSchema>;
export interface FocusStepReceipt { projectId: string; stepId: string; state: FocusStep['state']; slot: FocusSlot | null; doneAt: string | null; revision: string }

const parisDate = () => new Intl.DateTimeFormat('en-CA', { timeZone: boardTimezone() });
export const parisDayOf = (at: Date | number): string => parisDate().format(new Date(at));
export const HORIZON_ORDER: Record<FocusHorizon, number> = { weekend: 0, week: 1, month: 2 };

/** One owner identity for the displayed controls and the locked source writer. */
export const focusOwner = (): string => (boardSettings().owner || (boardSettings().projects === null ? 'owner' : 'you')).trim().toLowerCase();
export const isMine = (step: Pick<FocusStep, 'owner'>): boolean => step.owner.trim().toLowerCase() === focusOwner();
export const isMissed = (step: Pick<FocusStep, 'state' | 'slot'>, now: Date | number): boolean =>
  step.state === 'open' && !!step.slot && Date.parse(step.slot.end) < +now;
export const sameSlot = (a: FocusSlot | null | undefined, b: FocusSlot | null | undefined): boolean =>
  !a || !b ? !a && !b : Date.parse(a.start) === Date.parse(b.start) && Date.parse(a.end) === Date.parse(b.end);

/** The rule of the whole Board (shared/private-text.ts) over every string the row can show, plus the Coach's flag. */
export const projectIsPrivate = (project: Pick<FocusProject, 'private' | 'title' | 'why' | 'tags'>): boolean =>
  project.private === true || [project.title, project.why, ...project.tags].some(isCareerText);
export const stepIsPrivate = (step: Pick<FocusStep, 'title' | 'evidence' | 'owner'>): boolean =>
  [step.title, step.evidence, step.owner].some(isCareerText);

export function counts(steps: readonly FocusStepView[]): FocusCounts {
  const c: FocusCounts = { total: steps.length, done: 0, missed: 0, dropped: 0, open: 0, agent: 0 };
  for (const step of steps) {
    if (!step.mine) c.agent += 1;
    if (step.state === 'done') c.done += 1;
    else if (step.state === 'dropped') c.dropped += 1;
    else if (step.missed) c.missed += 1;
    else c.open += 1;
  }
  return c;
}

const slotStart = (step: FocusStep) => step.slot ? Date.parse(step.slot.start) : Number.POSITIVE_INFINITY;

/** His next step. A missed one is never left silently open: it comes first, with Tomorrow, Drop and Done. */
export function nextFor(steps: readonly FocusStepView[], next: string | null): FocusProjectView['nextStep'] {
  const open = steps.filter(step => step.state === 'open' && step.mine);
  const late = open.filter(step => step.missed).sort((a, b) => slotStart(a) - slotStart(b))[0];
  if (late) return { id: late.id, late: true };
  const chosen = open.find(step => step.id === next) ?? [...open].sort((a, b) => slotStart(a) - slotStart(b))[0];
  return chosen ? { id: chosen.id, late: false } : null;
}

/** One project as Today shows it at `now`. Pure: the client calls it again on its clock and after his clicks. */
export function projectView(project: FocusProject, now: Date | number): FocusProjectView {
  const today = parisDayOf(now), privateProject = projectIsPrivate(project);
  const steps = project.steps.map(step => ({
    id: step.id, title: step.title, owner: step.owner, state: step.state, slot: step.slot, evidence: step.evidence, doneAt: step.doneAt,
    mine: isMine(step), missed: isMissed(step, now), private: privateProject || stepIsPrivate(step),
  }));
  return {
    id: project.id, title: project.title, horizon: project.horizon, start: project.start, end: project.end, tags: project.tags,
    private: privateProject, status: project.status, why: project.why, next: project.next, steps,
    current: project.status === 'active' && project.end >= today,
    counts: counts(steps), nextStep: nextFor(steps, project.next),
  };
}

/**
 * Current projects first: started before planned, then weekend, week, month, then the Coach's own order in the file
 * (the sort is stable). Then past periods, latest first.
 */
export function orderProjects(projects: readonly FocusProjectView[], now: Date | number): FocusProjectView[] {
  const today = parisDayOf(now);
  const current = projects.filter(project => project.current).sort((a, b) =>
    Number(a.start > today) - Number(b.start > today) || HORIZON_ORDER[a.horizon] - HORIZON_ORDER[b.horizon]);
  const others = projects.filter(project => !project.current).sort((a, b) => b.start.localeCompare(a.start) || b.end.localeCompare(a.end));
  return [...current, ...others];
}

/** The fields the Coach wrote, without what the Board derives: the input of projectView. */
export function rawProject(view: FocusProjectView): FocusProject {
  return {
    id: view.id, title: view.title, horizon: view.horizon, start: view.start, end: view.end, tags: view.tags, private: view.private,
    status: view.status, why: view.why, next: view.next,
    steps: view.steps.map(step => ({ id: step.id, title: step.title, owner: step.owner, state: step.state, slot: step.slot, evidence: step.evidence, doneAt: step.doneAt })),
  };
}

export const viewProjects = (projects: readonly FocusProject[], now: Date | number): FocusProjectView[] =>
  orderProjects(projects.map(project => projectView(project, now)), now);

/* ───────────── Slots in Paris time ───────────── */

const PARIS_PARTS = () => new Intl.DateTimeFormat('en-CA', { timeZone: boardTimezone(), year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
function parisParts(at: number) {
  const parts = Object.fromEntries(PARIS_PARTS().formatToParts(new Date(at)).map(part => [part.type, part.value]));
  return { day: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}` };
}
export const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** Paris wall time as an ISO time with its offset. On the autumn change the first occurrence wins. */
export function parisIso(day: string, time: string): string {
  const instant = wallTimeInstants(day, time, boardTimezone())[0];
  if (instant) {
    const offset = (Date.parse(`${day}T${time}:00Z`) - Date.parse(instant)) / 60_000;
    const hours = String(Math.floor(Math.abs(offset) / 60)).padStart(2, '0'), minutes = String(Math.abs(offset) % 60).padStart(2, '0');
    return `${day}T${time}:00${offset < 0 ? '-' : '+'}${hours}:${minutes}`;
  }
  const next = new Date(Date.parse(`${day}T${time}:00Z`) + 3_600_000);
  return parisIso(next.toISOString().slice(0, 10), next.toISOString().slice(11, 16));
}

/**
 * The same clock time and length, the day after the slot's day, and never before tomorrow: a missed slot moves to
 * tomorrow, a later one to the day after it.
 */
export function slotTomorrow(slot: FocusSlot, now: Date): FocusSlot {
  const start = Date.parse(slot.start), length = Math.max(0, Date.parse(slot.end) - start), from = parisParts(start);
  const tomorrow = addDays(parisDayOf(now), 1), after = addDays(from.day, 1);
  const startIso = parisIso(after > tomorrow ? after : tomorrow, from.time);
  const endAt = Date.parse(startIso) + length, end = parisParts(endAt);
  return { start: startIso, end: parisIso(end.day, end.time) };
}

/** The first schema problem as `projects.0.steps.2.slot: an ISO time with its offset`. Never quotes the file. */
export function firstIssue(error: z.ZodError): string {
  const issue = error.issues[0];
  if (!issue) return 'unreadable';
  const path = issue.path.map(String).join('.');
  return `${path || 'file'}: ${issue.message}`.slice(0, 200);
}
