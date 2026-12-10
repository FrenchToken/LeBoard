import type { InputRequest } from '../shared/attention';
import { tabOf } from '../shared/attention';
import { isCareerText } from '../shared/private-text';
import { LEARNING_PLAN, type NowView, type PlanCards, type PlanView, type ProjectPlan, type SinceEntry, type UsedIn, type WaitingCard } from '../shared/project-plan';
import type { WorkAssignment } from '../shared/work';
import type { BoardRequest } from '../shared/work-board';
import { parisDayOf } from '../shared/work-board';
import type { LocalProject, ProjectHome } from '../shared/work-projects';
import { PlanError, shiftDay, type ProjectPlansStore } from './project-plans';

/*
 * #275: a page's six sections as the browser draws them. The stored record (goal, NOW, plan, resources) plus what the
 * Board already knows: his open cards for this page and what happened since yesterday 00:00 (Paris).
 */

export interface PlanViewDeps {
  plans: ProjectPlansStore;
  /** A local project by id or slug. */
  project(ref: string): LocalProject | null;
  projects(): LocalProject[];
  hidden(): Set<string>;
  home(id: string): ProjectHome;
  requests(): InputRequest[];
  todos(): BoardRequest[];
  assignments(): WorkAssignment[];
  /** The Coach's and the Tutor's native session ids. */
  roles(): { coach: string | null; tutor: string | null };
  agentName(sessionId: string): string;
  mainProject(): string | null;
  now(): Date;
}

/** `@learning`, or a local project's id from its id or slug. */
export function planOwner(ref: string, deps: Pick<PlanViewDeps, 'project'>): { owner: string; project: LocalProject | null } {
  if (ref === LEARNING_PLAN) return { owner: LEARNING_PLAN, project: null };
  const project = deps.project(ref);
  if (!project) throw new PlanError('PROJECT_NOT_FOUND', 404);
  return { owner: project.id, project };
}

const SINCE_MAX = 12;

export function planView(ref: string, deps: PlanViewDeps): PlanView {
  const { owner, project } = planOwner(ref, deps);
  const plan = deps.plans.get(owner);
  const now = deps.now();
  const today = parisDayOf(now);
  const yesterday = shiftDay(today, -1);
  const home = project ? deps.home(project.id) : null;
  const taskIds = new Set(home?.tasks.filter(task => task.kind === 'task').map(task => task.id) ?? []);
  const nowShown = nowView(plan, deps);
  // #339: each sub-project's Waiting and Since rows join the parent's, marked with the sub-project.
  const below = project ? descendants(project.id, deps.projects()) : [];
  const subTasks = home?.subTasks ?? [];
  const subWaiting = below.flatMap(child => {
    const ids = new Set(subTasks.filter(task => task.kind === 'task' && task.project.id === child.id).map(task => task.id));
    return waiting(child.id, deps.plans.get(child.id), ids, deps).map(card => ({ ...card, project: rowProject(child) }));
  });
  const subSince = below.flatMap(child => {
    const own = deps.home(child.id);
    const ids = new Set(own.tasks.filter(task => task.kind === 'task').map(task => task.id));
    return since(child.id, own, ids, yesterday, deps).map(row => ({ ...row, id: `${child.id}:${row.id}`, project: rowProject(child) }));
  });
  const own = home?.tasks ?? [];
  const done = (tasks: { state: string }[]) => tasks.filter(task => task.state === 'done').length;
  return {
    plan, owner, title: project?.title ?? 'Learning', slug: project?.slug ?? null, private: project?.private ?? false,
    now: nowShown,
    nowDone: nowDone(owner, nowShown, home, deps),
    waiting: uniqueCards([...waiting(owner, plan, taskIds, deps), ...subWaiting]),
    since: [...since(owner, home, taskIds, yesterday, deps), ...subSince].sort((a, b) => b.at.localeCompare(a.at)).slice(0, SINCE_MAX),
    tree: below.length ? { done: done(own) + done(subTasks), total: own.length + subTasks.length, subDone: done(subTasks), subTotal: subTasks.length, projects: below.length } : null,
    sinceFrom: yesterday,
    notes: deps.plans.notes(owner),
    usedIn: owner === LEARNING_PLAN ? usedIn(deps) : [],
    mainProject: deps.mainProject(),
  };
}

/** Today's cards: each visible local project with a goal of the week, the main project first, then Learning. */
export function planCards(deps: PlanViewDeps): PlanCards {
  const hidden = deps.hidden();
  const main = deps.mainProject();
  const projects = deps.projects().filter(project => !hidden.has(project.id) && deps.plans.get(project.id).goal)
    .sort((a, b) => Number(isMain(b, main)) - Number(isMain(a, main)));
  const cards = projects.map(project => planView(project.id, deps));
  if (deps.plans.get(LEARNING_PLAN).goal) cards.push(planView(LEARNING_PLAN, deps));
  return { cards };
}
/** #339: every sub-project under a project, from the projects' parent ids. A broken chain never loops. */
function descendants(id: string, projects: LocalProject[]): LocalProject[] {
  const seen = new Set([id]), result: LocalProject[] = [];
  for (let i = -1; i < result.length; i++) {
    const at = i < 0 ? id : result[i].id;
    for (const child of projects) if (child.parentId === at && !seen.has(child.id)) { seen.add(child.id); result.push(child); }
  }
  return result;
}
const rowProject = (project: LocalProject) => ({ id: project.id, slug: project.slug, title: project.title, private: project.private });
/** A card on the parent and on a sub-project shows once, as the parent's own. */
const uniqueCards = (cards: WaitingCard[]) => cards.filter((card, i) => cards.findIndex(other => other.id === card.id) === i);
const isMain = (project: LocalProject, main: string | null) => !!main && (project.id === main || project.slug === main);

export function nowView(plan: ProjectPlan, deps: Pick<PlanViewDeps, 'project' | 'plans' | 'todos'>): NowView | null {
  if (!plan.now) return null;
  let step = plan.now, sharedWith: NowView['sharedWith'] = null;
  if (plan.now.sameAs) {
    const other = deps.project(plan.now.sameAs);
    const theirs = other ? deps.plans.get(other.id).now : null;
    if (other && theirs) {
      step = { ...theirs, then: plan.now.then ?? theirs.then };
      sharedWith = { owner: other.id, slug: other.slug, title: other.title };
    }
  }
  const row = step.taskId ? deps.todos().find(todo => todo.id === step.taskId) : undefined;
  return { ...step, sameAs: plan.now.sameAs ?? null, sharedWith, taskState: row ? row.state : null };
}

/**
 * #286: he finished a NOW on this page once: Done on NOW (logged "Done: …"), the current NOW's row ticked, or a row
 * that Start made ("Started: <its title>") ticked in the To-dos. The project page then opens on Work, not Audit.
 */
function nowDone(owner: string, now: NowView | null, home: ProjectHome | null, deps: PlanViewDeps): boolean {
  if (now?.taskState === 'done') return true;
  const mine = deps.plans.logs(owner).filter(entry => entry.actor === 'owner');
  if (mine.some(entry => entry.text.startsWith('Done: '))) return true;
  const started = new Set(mine.filter(entry => entry.text.startsWith('Started: ')).map(entry => entry.text.slice('Started: '.length)));
  return !!home?.tasks.some(task => task.kind === 'todo' && task.state === 'done' && started.has(task.title));
}

/** The Board's open cards for him: never a native permission or a Board observation. */
const openCard = (request: InputRequest) => tabOf(request) === 'owe' && !request.system && request.kind !== 'permission';

function waiting(owner: string, plan: ProjectPlan, taskIds: Set<string>, deps: PlanViewDeps): WaitingCard[] {
  const listed = new Set(plan.cards);
  const roles = owner === LEARNING_PLAN ? deps.roles() : { coach: null, tutor: null };
  const matches = (request: InputRequest) => {
    if (listed.has(request.id)) return true;
    if (owner !== LEARNING_PLAN) return !!request.ticketId && taskIds.has(request.ticketId);
    const document = request.document;
    if (document?.purpose === 'practice' || document?.activityContext === 'study') return true;
    const asker = request.asker.sessionId.replace(/^(?:claude|codex|gemini):/, '');
    if (roles.tutor && asker === roles.tutor) return true;
    return !!roles.coach && asker === roles.coach && (request.document?.learning ?? request.learning) === 'high';
  };
  return deps.requests().filter(request => openCard(request) && matches(request))
    .sort((a, b) => a.askedAt.localeCompare(b.askedAt))
    .map(request => {
      const document = request.document;
      const title = document?.title ?? document?.ask ?? request.text;
      const context = document?.standsNow ?? document?.why ?? request.context ?? null;
      const options = (document?.options ?? request.options).slice(0, 3).map(option => ({ id: option.id, label: option.label }));
      return { id: request.id, title, context, options, private: isCareerText([title, context].join(' ')) };
    });
}

function since(owner: string, home: ProjectHome | null, taskIds: Set<string>, yesterday: string, deps: PlanViewDeps): SinceEntry[] {
  const recent = (at: string | null | undefined): at is string => !!at && parisDayOf(at) >= yesterday;
  const rows: SinceEntry[] = deps.plans.logs(owner, yesterday).filter(entry => recent(entry.at)).map(entry => ({
    id: `log:${entry.id}`, at: entry.at, who: entry.who, mine: entry.actor === 'owner', text: entry.text, result: entry.result ?? null, link: null,
  }));
  for (const note of deps.plans.notes(owner)) if (note.addedBy === 'owner' && recent(note.addedAt))
    rows.push({ id: `note:${note.id}`, at: note.addedAt, who: 'You', mine: true, text: `Note: ${clip(note.text)}`, result: null, link: null });
  if (home) {
    for (const task of home.tasks) if (task.kind === 'todo' && task.state === 'done' && recent(task.doneAt))
      rows.push({ id: `done:${task.id}`, at: task.doneAt!, who: 'You', mine: true, text: `Done: ${clip(task.title)}`, result: null, link: null });
    for (const [kind, items] of [['file', home.files], ['url', home.urls], ['page', home.pages]] as const)
      for (const item of items) if (item.addedBy === 'owner' && recent(item.addedAt))
        rows.push({ id: `link:${item.linkId}`, at: item.addedAt, who: 'You', mine: true, text: `Added ${kind === 'url' ? 'a link' : kind === 'file' ? 'a file' : 'a page'}: ${clip(item.title)}`, result: null, link: null });
    for (const assignment of deps.assignments()) {
      if (!taskIds.has(assignment.ticketId)) continue;
      const who = deps.agentName(assignment.sessionId);
      if (recent(assignment.createdAt)) rows.push({ id: `start:${assignment.id}`, at: assignment.createdAt, who, mine: false, text: `Started: ${clip(assignment.ticket.title)}`, result: null, link: null });
      if (recent(assignment.endedAt)) rows.push({ id: `end:${assignment.id}`, at: assignment.endedAt!, who, mine: false, text: `Ended: ${clip(assignment.ticket.title)}`,
        result: assignment.result?.summary ? clip(assignment.result.summary, 140) : assignment.endReason, link: null });
    }
  }
  return rows.sort((a, b) => b.at.localeCompare(a.at)).slice(0, SINCE_MAX);
}

function usedIn(deps: PlanViewDeps): UsedIn[] {
  const hidden = deps.hidden();
  const found = new Map<string, UsedIn>();
  for (const project of deps.projects()) {
    if (hidden.has(project.id)) continue;
    for (const train of deps.plans.get(project.id).trains) {
      const key = `${train.kind}:${train.ref}`;
      const entry = found.get(key) ?? { kind: train.kind, ref: train.ref, label: train.label, projects: [] };
      if (!entry.projects.some(item => item.id === project.id)) entry.projects.push({ id: project.id, slug: project.slug, title: project.title, private: project.private });
      found.set(key, entry);
    }
  }
  return [...found.values()];
}

const clip = (value: string, max = 90) => (value.length > max ? `${value.slice(0, max - 1)}…` : value);
