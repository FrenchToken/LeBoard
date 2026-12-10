import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { calendarDate } from './calendar-validation';
import { ProjectLinkSchema, PROJECT_BODY_MAX, PROJECT_DESCRIPTION_MAX, WorkProjectError, type ProjectSources, type WorkProjectsStore } from './work-projects';
import { WORK_MODES, projectHeader } from '../shared/work-projects';
import { todoLabels } from '../shared/board-settings';
import { OBSOLETE_REASON_MAX, TASK_LINE_MAX, type BoardRequest, type TodoObsolete, type TodoRecorder } from '../shared/work-board';
import { WorkBoardError, type RecordTaskInput, type TaskStateChange } from './work-board';
import { LEARNING_PLAN, type PlanView } from '../shared/project-plan';
import { PlanError, PlanFieldsSchema, PlanLogSchema, type ProjectPlansStore } from './project-plans';

/*
 * `board_project` (#193): an agent lists, reads, creates and fills Board-owned projects without a browser.
 * It adds dated To-dos rows. No action ticks, completes or edits a to-do: those stay his.
 * 15/11: a project is a page. `body` replaces its Markdown body and `rename` its title, each with the revision read.
 * #275: `plan` writes the page's goal of the week, NOW, milestones, courses, trains, resources and cards, with the plan
 * revision read; `log` adds one row to Since yesterday. `@learning` names the Learning page's record (plan, log, get).
 * #287: `todo_obsolete` takes one of his open project to-dos out of every open and late list, with a reason; it never
 * ticks or deletes it. `todo_restore` puts it back. He sees it folded under "Obsolete" and restores it with one click.
 * #286: `audit` designates the Board page the project page's Audit tab shows (and links it to the project); null clears it.
 * #381: the project's living page, shown first under « Accueil » (Home). #450: `home` and `audit` are two slots: the
 * Home page under Accueil, the audit in its own tab. Without a Home page, Accueil shows the plan, never the audit.
 * #339: `relate` sets the one parent of a project (null removes it). A cycle is refused. The parent's page lists its
 * sub-projects, and its counts, Since yesterday and Work views include their tasks, each marked with its project.
 * #365: `add_task` names who acts (`owner`: his to-do, or the caller's own task) with why, done-when and, for his task,
 * origin. `task_state` starts, finishes (result and proof) or drops the caller's OWN task; the finishing call writes the
 * Since-yesterday row. `done_by_Owner` is the one write on his task: the recording agent notes he did it, with a proof.
 * Chantier 3: `work_mode` sets the project's mode (A, B, C) or clears it (null); `create` takes it too. Never per card.
 */

const ref = z.string().trim().min(1).max(200);
const title = z.string().trim().min(1).max(180);
const revision = z.number().int().positive();
const workMode = z.enum(WORK_MODES).nullable();
const body = z.string().max(PROJECT_BODY_MAX);
// #365: a task's one-line parts, its origin, and the links or paths that prove it.
const taskLine = z.string().trim().min(1).max(TASK_LINE_MAX);
const origin = z.object({ by: z.string().trim().min(1).max(80), at: calendarDate, quote: z.string().trim().min(1).max(600).nullable().optional() }).strict();
/** A proof or a file: an http(s) link, a Board path (/artifacts/<id>) or an absolute local path. */
const linkOrPath = z.string().trim().min(1).max(2000).refine(value => {
  if (/^\/(?!\/)/.test(value)) return !/[\r\n\0]/.test(value);
  try { const url = new URL(value); return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password; } catch { return false; }
}, 'A proof or a file is an http(s) link, a Board path such as /artifacts/<id>, or an absolute path.');
const links = z.array(linkOrPath).max(20);
/** #365: who acts. `owner`: his to-do, he ticks it. `me`: the calling agent's own task. */
export const TASK_OWNERS = ['owner', 'me'] as const;
export const ProjectToolSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('list') }).strict(),
  z.object({ action: z.literal('get'), project: ref }).strict(),
  z.object({ action: z.literal('create'), title, description: z.string().max(PROJECT_DESCRIPTION_MAX).optional(), body: body.optional(), workMode: workMode.optional(), requestId: z.string().uuid() }).strict(),
  z.object({ action: z.literal('describe'), project: ref, description: z.string().max(PROJECT_DESCRIPTION_MAX), expectedRevision: revision }).strict(),
  z.object({ action: z.literal('body'), project: ref, body, expectedRevision: revision }).strict(),
  z.object({ action: z.literal('rename'), project: ref, title, expectedRevision: revision }).strict(),
  z.object({ action: z.literal('add_task'), runMode: z.enum(['direct', 'subagent']).optional(), project: ref, title: z.string().trim().min(1).max(600), due: calendarDate.nullable().optional(), requestId: z.string().uuid(),
    label: z.string().trim().toLowerCase().min(1).max(32).optional(), backlog: z.boolean().optional(),
    owner: z.enum(TASK_OWNERS), why: taskLine, doneWhen: taskLine, origin: origin.optional(), files: links.optional() }).strict(),
  z.object({ action: z.literal('task_state'), project: ref, task: ref, state: z.enum(['start', 'done', 'drop', 'done_by_Owner']),
    result: taskLine.optional(), proof: links.optional(), files: links.optional(), reason: taskLine.optional(), quote: z.string().trim().min(1).max(600).optional() }).strict(),
  ProjectLinkSchema.extend({ action: z.literal('link'), project: ref }).strict(),
  z.object({ action: z.literal('unlink'), project: ref, linkId: z.string().uuid() }).strict(),
  PlanFieldsSchema.extend({ action: z.literal('plan'), project: ref, expectedPlanRevision: z.number().int().min(0) }).strict(),
  PlanLogSchema.extend({ action: z.literal('log'), project: ref }).strict(),
  z.object({ action: z.literal('todo_obsolete'), project: ref, todo: ref, reason: z.string().trim().min(1).max(OBSOLETE_REASON_MAX) }).strict(),
  z.object({ action: z.literal('todo_restore'), project: ref, todo: ref }).strict(),
  z.object({ action: z.literal('audit'), project: ref, page: z.string().trim().min(1).max(80).nullable() }).strict(),
  // #381: `home` is the same action under the tab's name (Accueil / Home).
  z.object({ action: z.literal('home'), project: ref, page: z.string().trim().min(1).max(80).nullable() }).strict(),
  z.object({ action: z.literal('relate'), project: ref, parent: ref.nullable() }).strict(),
  z.object({ action: z.literal('work_mode'), project: ref, workMode }).strict(),
]);

export interface ProjectToolDeps {
  projects: WorkProjectsStore;
  sources: () => ProjectSources;
  link: (project: string, input: z.infer<typeof ProjectLinkSchema>, addedBy: string) => unknown;
  /** Before #365, add_task wrote through this. Unused now: add_task goes through `todos.recordTask`. */
  addTodo?: (input: { action: 'create'; requestId: string; title: string; due?: string | null; projectId: string; label?: string; backlog?: boolean }) => BoardRequest;
  /** #365: the proven caller and its Board name now ("Coach", a main agent's label, its session name). */
  caller?: TodoRecorder;
  /** #337: the configured to-do labels. add_task refuses any other word with this list. */
  labels?: () => readonly string[];
  /** `http://127.0.0.1:<port>`: agents get full addresses. */
  origin: string;
  plans: ProjectPlansStore;
  planView: (ref: string) => PlanView;
  /** The words Since yesterday shows for the caller ("Coach", "Tutor", a main agent's label). */
  agentName: (actor: string) => string;
  /** #339: sets the parent and refreshes the work index. Default: the store alone. */
  relate?: (project: string, parent: string | null) => ReturnType<WorkProjectsStore['setParent']>;
  /** #287: his To-dos rows, obsolete ones included, and the two writes. */
  todos: {
    all(): BoardRequest[];
    markObsolete(id: string, record: Omit<TodoObsolete, 'at'>): BoardRequest;
    restoreObsolete(id: string): BoardRequest;
    /** #365: add_task and task_state. */
    recordTask?(input: RecordTaskInput, recorder: TodoRecorder, owner: { id: string; name: string } | null): BoardRequest;
    taskState?(id: string, change: TaskStateChange, caller: TodoRecorder): { row: BoardRequest; finished: boolean };
  };
}

/** #365: the task as an agent reads it back (add_task, task_state). */
const taskView = (row: BoardRequest) => ({ id: row.id, kind: 'todo' as const, title: row.title, due: row.due, state: row.state, doneAt: row.doneAt,
  owner: row.kind === 'agent' ? row.owner : null, ownerIs: row.kind === 'agent' ? 'agent' as const : 'owner' as const,
  label: row.label ?? null, backlog: !!row.backlog, ...(row.runMode ? { runMode: row.runMode } : {}), createdBy: row.createdBy ?? null, why: row.why ?? null, origin: row.origin ?? null, doneWhen: row.doneWhen ?? null,
  result: row.result ?? null, proof: row.proof, files: row.files ?? [], startedAt: row.startedAt ?? null, closed: row.closed ?? null, doneBy: row.doneBy ?? null });

/**
 * #365: add_task's fields, checked before the schema so the refusal names the fix in one line. Who acts is a field
 * (`owner`), never a title prefix; every task says why, and when it is finished; his task says who asked and when.
 */
function checkTaskFields(raw: unknown) {
  if (!raw || typeof raw !== 'object' || (raw as { action?: unknown }).action !== 'add_task') return;
  const input = raw as Record<string, unknown>;
  const text = (value: unknown) => typeof value === 'string' && value.trim().length > 0;
  const missing = [
    ...(!TASK_OWNERS.includes(input.owner as never) ? ['owner'] : []), ...(!text(input.why) ? ['why'] : []), ...(!text(input.doneWhen) ? ['doneWhen'] : []),
    ...(input.owner === 'owner' && (!input.origin || typeof input.origin !== 'object') ? ['origin'] : []),
  ];
  if (!missing.length) return;
  const parts = { owner: 'owner ("owner" for his to-do, "me" for your own task)', why: 'why (one line: why this task exists)',
    doneWhen: 'doneWhen (one testable line: when it is finished)', origin: 'origin {by, at, quote} (who asked, when, his exact words) because owner is "owner"' };
  throw new WorkProjectError('PROJECT_TASK_FIELDS', 400, { missing,
    hint: `add_task needs ${missing.map(key => parts[key as keyof typeof parts]).join(', ')}. Add ${missing.length === 1 ? 'it' : 'them'} and call again.` });
}

/** #365: one task of this project, his or an agent's, or a refusal that lists the caller's open tasks to pick from. */
function projectTask(deps: ProjectToolDeps, projectId: string, id: string, caller: TodoRecorder) {
  const rows = deps.todos.all().filter(row => row.projectId === projectId && row.id.startsWith('todo:') && !row.deleted);
  const row = rows.find(row => row.id === id);
  if (row) return row;
  const yours = rows.filter(row => row.kind === 'agent' && row.owner && (row.owner.id === caller.sessionId) && row.state !== 'done' && !row.closed)
    .map(row => ({ id: row.id, title: row.title, state: row.state }));
  throw new WorkProjectError('PROJECT_TODO_NOT_FOUND', 404, { tasks: yours,
    hint: yours.length ? 'No task of this project has this id. Pick one of your open tasks in tasks (or read the project with get).' : 'No task of this project has this id. Read the project with get: tasks lists each task with its owner.' });
}

/** #365: the store's refusals, with the fix in one line for the agent. */
function taskRefusal(error: unknown, row: BoardRequest): never {
  if (!(error instanceof WorkBoardError)) throw error;
  const owner = row.kind === 'agent' ? row.owner?.name ?? 'another agent' : 'Owner';
  const hints: Record<string, [403 | 404 | 409, string]> = {
    TASK_NOT_YOURS: [403, row.kind === 'agent'
      ? `This task belongs to ${owner}. You can start, finish or drop only your own tasks.`
      : 'This is his task: he ticks it in his Inbox or on the project page. If he did it outside the Board, the agent that recorded it can use state done_by_Owner with a proof.'],
    TASK_DONE: [409, 'This task is already done. Add a new task for new work.'],
    TASK_DROPPED: [409, 'This task was dropped. Add a new task if the work is needed again.'],
    WORK_BOARD_TODO_CLOSED: [409, 'He closed this task, or it is obsolete. Leave it.'],
    WORK_BOARD_NOT_FOUND: [404, 'This task no longer exists.'],
  };
  const known = hints[error.code];
  if (!known) throw error;
  throw new WorkProjectError(error.code, known[0], { hint: known[1] });
}

/** #287: one of his To-dos rows in this project, or a refusal that lists the project's open to-dos to pick from. */
function projectTodo(deps: ProjectToolDeps, projectId: string, id: string) {
  // #336: a to-do he deleted is gone for agents.
  const rows = deps.todos.all().filter(row => row.projectId === projectId && row.kind === 'todo' && !row.deleted);
  const row = rows.find(row => row.id === id);
  if (row) return row;
  const open = rows.filter(row => !row.obsolete && !row.closed && row.state !== 'done').map(row => ({ id: row.id, title: row.title, due: row.due }));
  throw new WorkProjectError('PROJECT_TODO_NOT_FOUND', 404, { todos: open,
    hint: open.length ? 'No to-do of his in this project has this id. Pick an id from todos (or read the project with get: tasks of kind todo).'
      : 'This project has no open to-do of his. A local task (local:…) is not a to-do.' });
}
const obsoleteView = (row: BoardRequest) => ({ id: row.id, title: row.title, due: row.due, state: row.state, revision: row.revision, obsolete: row.obsolete ?? null });

/**
 * #472: a project opens on « Accueil », which shows its Home page, else its plan; the Markdown body is only under « Notes ».
 * While Accueil has neither, create and get tell the agent what to fill next.
 */
export const ACCUEIL_EMPTY_NEXT = 'Accueil is empty: call plan (projectGoal, goal, now, milestones) or home';
function accueilNext(deps: ProjectToolDeps, projectId: string): { next?: string } {
  if (deps.projects.homePage(projectId)) return {};
  const plan = deps.plans.get(projectId);
  return plan.projectGoal || plan.goal || plan.now || plan.milestones.length ? {} : { next: ACCUEIL_EMPTY_NEXT };
}

/** Runs one proven call. `actor` is the caller's board id; it is recorded on links. */
export function runProjectTool(raw: unknown, actor: string, deps: ProjectToolDeps) {
  checkTaskFields(raw);
  const input = ProjectToolSchema.parse(raw);
  const caller: TodoRecorder = deps.caller ?? { sessionId: actor, name: deps.agentName(actor) };
  const url = (slug: string) => `${deps.origin}/projects/${encodeURIComponent(slug)}`;
  const learnUrl = `${deps.origin}/apprendre/progres`;
  // The Learning record is a page, not a project: it takes get, plan and log only.
  if ('project' in input && input.project === LEARNING_PLAN) {
    if (input.action === 'get') return { plan: deps.planView(LEARNING_PLAN), url: learnUrl };
    if (input.action !== 'plan' && input.action !== 'log') throw new PlanError('PLAN_LEARNING_ACTION', 400);
  }
  switch (input.action) {
    case 'list': {
      const counts = deps.projects.counts(deps.sources()), tree = deps.projects.treeCounts(counts);
      return { projects: deps.projects.snapshot().projects.map(project => ({ id: project.id, slug: project.slug, title: project.title,
        private: project.private, parentId: project.parentId, workMode: project.workMode ?? null, counts: counts.get(project.id)!, treeCounts: tree.get(project.id)!, url: url(project.slug) })),
        labels: [...(deps.labels ?? todoLabels)()] };
    }
    case 'relate': {
      const project = (deps.relate ?? ((child, parent) => deps.projects.setParent(child, parent)))(input.project, input.parent);
      const home = deps.projects.home(project.id, deps.sources());
      const parent = home.parent ? deps.projects.home(home.parent.id, deps.sources()) : null;
      return { project: projectHeader(project), parent: home.parent && { ...home.parent, url: url(home.parent.slug), children: parent!.children.map(child => child.slug) },
        children: home.children, url: url(project.slug) };
    }
    case 'get': {
      const project = deps.projects.resolve(input.project);
      return { ...deps.projects.home(project.id, deps.sources()), plan: deps.planView(project.id), url: url(project.slug), ...accueilNext(deps, project.id) };
    }
    case 'create': {
      const project = deps.projects.createOnce(input.requestId, input.title, input.description ?? '', input.body, input.workMode);
      return { project: projectHeader(project), url: url(project.slug), ...accueilNext(deps, project.id) };
    }
    case 'work_mode': {
      const project = deps.projects.setWorkMode(input.project, input.workMode);
      return { project: projectHeader(project), url: url(project.slug) };
    }
    case 'describe': {
      const project = deps.projects.resolve(input.project);
      return { project: projectHeader(deps.projects.edit(project.id, { description: input.description }, input.expectedRevision)) };
    }
    case 'body': {
      const project = deps.projects.resolve(input.project);
      return { project: projectHeader(deps.projects.edit(project.id, { body: input.body }, input.expectedRevision)), url: url(project.slug) };
    }
    case 'rename': {
      // The slug stays: a link to the project keeps working after a rename.
      const project = deps.projects.resolve(input.project);
      return { project: projectHeader(deps.projects.edit(project.id, { title: input.title }, input.expectedRevision)), url: url(project.slug) };
    }
    case 'add_task': {
      const project = deps.projects.resolve(input.project);
      const labels = (deps.labels ?? todoLabels)();
      if (input.label !== undefined && !labels.includes(input.label)) throw new WorkProjectError('PROJECT_TASK_LABEL_UNKNOWN', 400, { labels: [...labels],
        hint: `No label "${input.label}". Use one of: ${labels.join(', ')}. Owner sets the list in his local config.` });
      if (!deps.todos.recordTask) throw new WorkProjectError('PROJECT_TASK_UNAVAILABLE', 409);
      // #365: his task records who asked; the agent's own task defaults to "you, now".
      const origin = input.origin ? { by: input.origin.by, at: input.origin.at, ...(input.origin.quote ? { quote: input.origin.quote } : {}) }
        : { by: caller.name, at: new Date().toISOString() };
      const row = deps.todos.recordTask({ ...(input.runMode ? { runMode: input.runMode } : {}), requestId: input.requestId, title: input.title, ...(input.due !== undefined ? { due: input.due } : {}), projectId: project.id,
        ...(input.label !== undefined ? { label: input.label } : {}), ...(input.backlog ? { backlog: true } : {}), why: input.why, doneWhen: input.doneWhen, origin,
        ...(input.files?.length ? { files: input.files } : {}) }, caller, input.owner === 'me' ? { id: caller.sessionId, name: caller.name } : null);
      return { task: taskView(row), project: project.slug, url: url(project.slug) };
    }
    case 'task_state': {
      if (!deps.todos.taskState) throw new WorkProjectError('PROJECT_TASK_UNAVAILABLE', 409);
      const project = deps.projects.resolve(input.project);
      const row = projectTask(deps, project.id, input.task.trim(), caller);
      const needs = (missing: string[], hint: string) => { if (missing.length) throw new WorkProjectError('PROJECT_TASK_FIELDS', 400, { missing, hint }); };
      const proof = input.proof ?? [], files = input.files ?? [];
      let change: TaskStateChange;
      if (input.state === 'start') change = { state: 'start' };
      else if (input.state === 'drop') {
        needs(input.reason ? [] : ['reason'], 'drop needs reason (one line: why the task is no longer needed).');
        change = { state: 'drop', reason: input.reason! };
      } else {
        needs([...(input.result ? [] : ['result']), ...(proof.length || files.length ? [] : ['proof'])],
          `${input.state} needs result (one line: what was done) and at least one proof or file (a PR, a page, a file path).`);
        change = input.state === 'done' ? { state: 'done', result: input.result!, proof, files }
          : { state: 'done_by_Owner', result: input.result!, proof, files, quote: input.quote ?? null };
      }
      let saved: { row: BoardRequest; finished: boolean };
      try { saved = deps.todos.taskState(row.id, change, caller); } catch (error) { taskRefusal(error, row); }
      // #365: a finished task writes its own Since-yesterday row, once: the agent does not write a second one.
      const logged = saved.finished ? deps.plans.log(project.id, { id: `task-done:${row.id}`, who: input.state === 'done_by_Owner' ? 'You' : caller.name, actor,
        text: `Done: ${saved.row.title}`, result: input.state === 'done_by_Owner' ? `${input.result} · noted by ${caller.name}` : input.result ?? null }) : null;
      return { task: taskView(saved.row), logged, project: project.slug, url: url(project.slug) };
    }
    case 'link': {
      const { action: _action, project: projectRef, ...link } = input;
      const project = deps.projects.resolve(projectRef);
      return { link: deps.link(project.id, link, actor) };
    }
    case 'unlink': {
      const project = deps.projects.resolve(input.project);
      return deps.projects.removeLink(project.id, input.linkId);
    }
    case 'plan': {
      const { action: _action, project: projectRef, expectedPlanRevision, ...fields } = input;
      const owner = projectRef === LEARNING_PLAN ? LEARNING_PLAN : deps.projects.resolve(projectRef).id;
      if (fields.now?.sameAs && !deps.projects.find(fields.now.sameAs)) throw new PlanError('PLAN_SAME_AS_UNKNOWN', 400);
      deps.plans.apply(owner, fields, expectedPlanRevision, actor);
      return { plan: deps.planView(owner), url: owner === LEARNING_PLAN ? learnUrl : url(deps.projects.resolve(owner).slug) };
    }
    case 'log': {
      const owner = input.project === LEARNING_PLAN ? LEARNING_PLAN : deps.projects.resolve(input.project).id;
      return { entry: deps.plans.log(owner, { id: input.requestId, who: deps.agentName(actor), actor, text: input.text, result: input.result ?? null }) };
    }
    case 'todo_obsolete': {
      const project = deps.projects.resolve(input.project);
      const row = projectTodo(deps, project.id, input.todo.trim());
      if (row.closed) throw new WorkProjectError('PROJECT_TODO_CLOSED', 409, { hint: 'He closed this to-do himself as not needed (get: closed, with his reason). Leave it.' });
      if (!row.obsolete && row.state === 'done') throw new WorkProjectError('PROJECT_TODO_DONE', 409, { hint: 'He already ticked this to-do. Only an open to-do can be obsolete.' });
      return { todo: obsoleteView(deps.todos.markObsolete(row.id, { reason: input.reason, by: actor, name: deps.agentName(actor) })), url: url(project.slug) };
    }
    case 'audit':
    case 'home': {
      const project = deps.projects.resolve(input.project);
      // The page must exist; it becomes a linked page of the project too (the same link twice keeps the first).
      if (input.page !== null) deps.link(project.id, { kind: 'page', ref: input.page, requestId: randomUUID() }, actor);
      // #450: two slots. home is what Accueil shows; audit has its own tab and never shows under Accueil.
      if (input.action === 'home') deps.projects.setHome(project.id, input.page, actor);
      else deps.projects.setAudit(project.id, input.page, actor);
      const home = deps.projects.home(project.id, deps.sources());
      return input.action === 'home' ? { home: home.home, url: url(project.slug) } : { audit: home.audit, url: url(project.slug) };
    }
    case 'todo_restore': {
      const project = deps.projects.resolve(input.project);
      const row = projectTodo(deps, project.id, input.todo.trim());
      return { todo: obsoleteView(deps.todos.restoreObsolete(row.id)), url: url(project.slug) };
    }
  }
}
