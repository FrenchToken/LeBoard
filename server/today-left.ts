import type { InputRequest } from '../shared/attention';
import { isCareerText } from '../shared/private-text';
import { LEARNING_PLAN } from '../shared/project-plan';
import { leftRank, pickResume, sortLeft, type LeftItem, type LeftProject, type ResumeItem, type TodayLeft } from '../shared/today-left';
import { isAgentTask, isHisOpenTask, parisDayOf, type BoardRequest } from '../shared/work-board';
import { projectHidden } from './backlinks';
import { mentionsPage } from './work-board';
import type { LocalProject } from '../shared/work-projects';
import { nowView, type PlanViewDeps } from './plan-view';

/*
 * #449: what Today opens on. One list of what is left for him, ranked by importance (shared/today-left.ts): his open
 * to-dos and the NOW of each active project, each with its project. A project without a NOW (paused) is not in it.
 * And the last thing he started and did not finish: a page opened at a newer version and not read to the end (#450),
 * an open card with a saved draft, a to-do he started.
 */

export interface TodayLeftDeps extends Pick<PlanViewDeps, 'plans' | 'project' | 'projects' | 'hidden' | 'mainProject' | 'now'> {
  /** The Work rows through the Work lists' privacy gate (`workBoardSnapshot().rows`). */
  rows: BoardRequest[];
  /** The to-do ids of private projects: their titles never leave the server. */
  privateRows: Set<string>;
  /** Pages the catalogue marks private. */
  privatePages: Set<string>;
  unfinishedPages(): { id: string; title: string; version: number; since: number; at: string }[];
  savedDrafts(): { request: InputRequest; savedAt: string; parts: number }[];
  /** The Work gate's private tickets and sessions (`workBoardSources`): a card that names one is private. */
  privateTickets?: Set<string>;
  privateSessions?: Set<string>;
  /** An observer never receives a private project's title, slug or NOW text, nor a private page's address. */
  observer?: boolean;
  /**
   * #478: the read comes from his own Board page (`ownerOnly` passes: the Board's action header, same origin, no
   * observer). He gets his own words: a private project's to-do titles and the resume line's title. Each item keeps
   * `private`, and the page masks it under his Show / Hide private switch. Without it (an agent, a script), the
   * private to-do titles and the resume title stay masked, as before #478.
   */
  owner?: boolean;
}

const LEARNING: LeftProject = { id: LEARNING_PLAN, slug: null, title: 'Learning', private: false };
/** A NOW is his when he does it: « You » (the Board's word), or « Toi » / « Vous » typed by an agent. */
export const isHisNow = (who: string) => /^(you|toi|vous|moi|owner)$/i.test(who.trim());
const PRIVATE_TITLE = 'Private';
/** The words of a to-do the Work gate reads (`server/work-board.ts` gate). */
const todoWords = (row: BoardRequest) => [row.title, row.domain, row.thread, row.owner?.name, row.noteLine?.text, row.ticket?.title].join(' ');

const shownShared = (item: LeftItem, owners: Set<string>) => item.kind === 'now' && !!item.now.sharedWith && owners.has(item.now.sharedWith.owner);

export function todayLeft(deps: TodayLeftDeps): TodayLeft {
  const now = deps.now(), main = deps.mainProject(), hidden = deps.hidden();
  const projects = deps.projects();
  const byId = new Map(projects.map(project => [project.id, project]));
  const todos = deps.rows;
  const planDeps = { plans: deps.plans, project: deps.project, todos: () => todos };
  const items: LeftItem[] = [];
  const nowTasks = new Map<string, string | null>();
  // #458's rule: a project is hidden when it is private or its title holds a career word. An observer gets neither its
  // title nor its slug nor its id; the owner gets them with `private`, and the page masks them.
  const tag = (project: LocalProject): LeftProject => projectHidden(project)
    ? deps.observer ? { id: '', slug: null, title: PRIVATE_TITLE, private: true } : { id: project.id, slug: project.slug, title: project.title, private: true }
    : { id: project.id, slug: project.slug, title: project.title, private: false };

  const owners: { owner: string; project: LeftProject; main: boolean }[] = projects
    .filter(project => !hidden.has(project.id))
    .map(project => ({ owner: project.id, project: tag(project), main: !!main && (project.id === main || project.slug === main) }));
  owners.push({ owner: LEARNING_PLAN, project: LEARNING, main: false });
  for (const { owner, project, main: isMain } of owners) {
    const shown = nowView(deps.plans.get(owner), planDeps);
    if (!shown || shown.taskState === 'done' || !isHisNow(shown.who)) continue;
    if (shown.taskId) nowTasks.set(shown.taskId, shown.link ?? null);
    const goal = deps.plans.get(owner).goal;
    const shared = shown.sharedWith ? byId.get(shown.sharedWith.owner) : null;
    const isPrivate = project.private || isCareerText([shown.text, shown.note].join(' ')) || !!shared && projectHidden(shared);
    const masked = deps.observer && isPrivate
      ? { ...shown, text: PRIVATE_TITLE, note: null, link: null, then: [], sharedWith: shown.sharedWith && { owner: '', slug: '', title: PRIVATE_TITLE } }
      : shown;
    // #478: an observer's row id of a private project's NOW names no project id either.
    const hideOwner = !!deps.observer && project.private;
    items.push({ kind: 'now', id: hideOwner ? `now:private-${items.length}` : `now:${owner}`, owner: hideOwner ? '' : owner, now: masked, goalDue: goal?.due ?? null, project, private: isPrivate,
      rank: leftRank({ kind: 'now', now: shown, main: isMain }, now) });
  }
  // One step shared by two pages (`sameAs`) is one row, under the page that owns it.
  const nowOwners = new Set(items.map(item => item.kind === 'now' ? item.owner : ''));
  const kept = items.filter(item => item.kind !== 'now' || !shownShared(item, nowOwners));

  const todoPrivate = (row: BoardRequest, owner: LocalProject | null) => deps.privateRows.has(row.id) || !!owner && projectHidden(owner) || isCareerText(todoWords(row));
  // #478: his own page gets every title; the page masks it under his switch.
  const own = !deps.observer && !!deps.owner;
  // #478: a masked row keeps no words of its own either: its four parts, files, proof, label, reasons and recorder go;
  // an observer's row names no project id.
  const maskRow = (row: BoardRequest): BoardRequest => {
    const { createdBy: _by, doneBy: _done, obsolete: _obsolete, closed: _closed, ...rest } = row;
    return { ...rest, title: PRIVATE_TITLE, domain: PRIVATE_TITLE, noteLine: null, thread: null, threadIds: [], ticket: null, owner: row.owner && { id: '', name: PRIVATE_TITLE },
      why: null, origin: null, doneWhen: null, result: null, files: [], proof: [], label: null,
      ...(row.postponed ? { postponed: row.postponed.map(entry => ({ ...entry, reason: null })) } : {}),
      ...(deps.observer && row.projectId !== undefined ? { projectId: null } : {}) };
  };
  for (const row of todos) {
    const deadline = row.kind === 'agent' && !isAgentTask(row) && row.state !== 'done' && !!row.due && parisDayOf(row.due) === parisDayOf(now);
    if (!(isHisOpenTask(row) || deadline) || nowTasks.has(row.id)) continue;
    const owner = row.projectId ? byId.get(row.projectId) ?? null : null;
    const isPrivate = todoPrivate(row, owner);
    // A private project's row is masked here for an agent or a script; a career word in his own to-do stays his (the
    // page masks it, the Work gate's `ownTodo`); an observer never gets either. #478: his own page gets both.
    kept.push({ kind: 'todo', id: row.id, row: isPrivate && !own && (deps.observer || deps.privateRows.has(row.id) || !!owner && projectHidden(owner)) ? maskRow(row) : row,
      project: owner ? tag(owner) : null, private: isPrivate, rank: deadline ? 2 : leftRank({ kind: 'todo', row }, now), ...(deadline ? { deadline: true } : {}) });
  }

  const candidates: ResumeItem[] = [];
  for (const page of deps.unfinishedPages()) {
    const isPrivate = deps.privatePages.has(page.id) || isCareerText(page.title);
    candidates.push({ kind: 'page', id: deps.observer && isPrivate ? '' : page.id, title: isPrivate && !own ? PRIVATE_TITLE : page.title,
      href: deps.observer && isPrivate ? null : `/artifacts/${encodeURIComponent(page.id)}?reprendre=1`, at: page.at, project: null, private: isPrivate });
  }
  for (const { request, savedAt, parts } of deps.savedDrafts()) {
    const title = request.document?.title ?? request.document?.ask ?? request.text;
    // The Inbox's mask: its strings, its asker, its ticket and any private page it names (server/nouveau.ts).
    const isPrivate = !!request.document?.ticket?.private || isCareerText([title, request.document?.ask, request.document?.standsNow, request.context, request.text].filter(Boolean).join(' '))
      || mentionsPage(request, deps.privatePages) || !!request.ticketId && !!deps.privateTickets?.has(request.ticketId) || !!deps.privateSessions?.has(request.asker?.sessionId ?? '');
    candidates.push({ kind: 'card', id: deps.observer && isPrivate ? '' : request.id, title: isPrivate && !own ? PRIVATE_TITLE : title,
      href: deps.observer && isPrivate ? null : `/inbox/${encodeURIComponent(request.id)}`, at: savedAt, count: parts, project: null, private: isPrivate });
  }
  for (const row of todos) {
    if (!isHisOpenTask(row) || row.state !== 'in-progress') continue;
    const owner = row.projectId ? byId.get(row.projectId) ?? null : null;
    const isPrivate = todoPrivate(row, owner);
    const link = nowTasks.get(row.id);
    candidates.push({ kind: 'todo', id: deps.observer && isPrivate ? '' : row.id, title: isPrivate && !own ? PRIVATE_TITLE : row.title,
      href: deps.observer && isPrivate ? null : link && /^\/(?!\/)/.test(link) ? link : `/work/item/${encodeURIComponent(row.id)}`,
      at: row.startedAt ?? row.createdAt, project: owner ? tag(owner) : null, private: isPrivate });
  }
  return { items: sortLeft(kept), resume: pickResume(candidates), generatedAt: now.toISOString() };
}
