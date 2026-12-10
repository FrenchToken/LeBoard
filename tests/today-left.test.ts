import test from 'node:test';
import assert from 'node:assert/strict';
import { todayLeft, isHisNow, type TodayLeftDeps } from '../server/today-left';
import { emptyPlan, LEARNING_PLAN, type PlanNow, type ProjectPlan } from '../shared/project-plan';
import { leftRank, leftShown, pickResume, sortLeft, type ResumeItem } from '../shared/today-left';
import type { BoardRequest } from '../shared/work-board';
import type { InputRequest } from '../shared/attention';
import type { LocalProject } from '../shared/work-projects';
import './private-patterns';

// #449: synthetic data only.
const NOW = new Date('2026-11-18T15:00:00Z');
const project = (id: string, over: Partial<LocalProject> = {}): LocalProject => ({ id, title: `Project ${id}`, createdAt: '2026-11-01T00:00:00Z', slug: id, description: '', body: '',
  private: false, revision: 1, updatedAt: null, parentId: null, ...over } as LocalProject);
const todo = (id: string, over: Partial<BoardRequest> = {}): BoardRequest => ({ id, kind: 'todo', title: `To-do ${id}`, due: null, doneAt: null, state: 'todo', domain: 'work',
  thread: null, ticket: null, owner: null, eta: null, proof: [], noteLine: null, revision: 1, createdAt: '2026-11-10T08:00:00Z', ...over });
const now = (text: string, over: Partial<PlanNow> = {}): PlanNow => ({ text, who: 'You', minutes: 30, ...over });

type Fake = Partial<Omit<TodayLeftDeps, 'plans'>> & { plans?: Record<string, Partial<ProjectPlan>>; list?: LocalProject[] };
function deps(over: Fake = {}): TodayLeftDeps {
  const { list = [], plans = {} as Record<string, Partial<ProjectPlan>>, ...rest } = over;
  return {
    plans: { get: (owner: string) => ({ ...emptyPlan(owner), ...plans[owner] }) } as TodayLeftDeps['plans'],
    project: ref => list.find(p => p.id === ref || p.slug === ref) ?? null,
    projects: () => list, hidden: () => new Set(), mainProject: () => null, now: () => NOW,
    rows: [], privateRows: new Set(), privatePages: new Set(), unfinishedPages: () => [], savedDrafts: () => [],
    ...rest,
  };
}

test('#449: six projects, two paused: no paused project, his to-dos and the active NOWs, ranked', () => {
  const list = ['a', 'b', 'c', 'd', 'e', 'f'].map(id => project(id));
  const result = todayLeft(deps({
    list, mainProject: () => 'c',
    plans: {
      a: { now: now('Write the eval rubric'), goal: { text: 'g', due: '2026-11-22', proof: 'p', source: 'Coach' } },
      b: { now: now('Read the paper', { who: 'You' }), goal: { text: 'g', due: '2026-11-20', proof: 'p', source: 'Coach' } },
      c: { now: now('Run the baseline') },
      d: { now: now('Agents build the batch', { who: 'Board manager' }) },
      // e and f are paused: a goal, no NOW.
      e: { goal: { text: 'Paused since 18/11', due: null, proof: 'p', source: 'Coach' } },
      [LEARNING_PLAN]: { now: now('Lesson 12') },
    },
    rows: [
      todo('late', { due: '2026-11-16', projectId: 'a' }),
      todo('today', { due: '2026-11-18' }),
      todo('later', { due: '2026-11-25', projectId: 'f' }),
      todo('nodate'),
      todo('backlog', { backlog: true }),
      todo('done', { state: 'done', doneAt: '2026-11-18T09:00:00Z' }),
      todo('agent', { kind: 'agent', owner: { id: 'x', name: 'Agent' } }),
    ],
  }));
  const ids = result.items.map(item => item.id);
  assert.deepEqual(ids, ['late', 'today', 'now:c', 'now:b', 'now:a', `now:${LEARNING_PLAN}`, 'later', 'nodate']);
  assert.ok(!ids.includes('now:d'), "an agent's NOW is not his");
  assert.ok(!ids.some(id => id === 'now:e' || id === 'now:f'), 'a paused project has no row');
  const later = result.items.find(item => item.id === 'later');
  assert.equal(later?.project?.id, 'f', 'a to-do of a paused project keeps its project tag');
});

test('#449: a hidden project, a done NOW and a NOW row that is also a to-do show once', () => {
  const list = [project('a'), project('h')];
  const result = todayLeft(deps({
    list, hidden: () => new Set(['h']),
    plans: { a: { now: now('Start the run', { taskId: 'todo:1' }) }, h: { now: now('Hidden step') } },
    rows: [todo('todo:1', { state: 'in-progress', projectId: 'a' })],
  }));
  assert.deepEqual(result.items.map(item => item.id), ['now:a']);
  assert.equal(result.items[0].rank, 1, 'a started NOW ranks with started work');
  const done = todayLeft(deps({ list, plans: { a: { now: now('Start the run', { taskId: 'todo:1' }) } }, rows: [todo('todo:1', { state: 'done', doneAt: NOW.toISOString() })] }));
  assert.deepEqual(done.items, []);
});

test('#449: a private project masks its to-do title on the server and its NOW for an observer', () => {
  const list = [project('p', { private: true })];
  const base = { list, plans: { p: { now: now('Secret step') } }, rows: [todo('t1', { projectId: 'p', title: 'Secret to-do' })] };
  const owner = todayLeft(deps(base));
  const row = owner.items.find(item => item.kind === 'todo');
  assert.equal(row?.kind === 'todo' && row.row.title, 'Private');
  assert.ok(owner.items.every(item => item.private));
  const observer = todayLeft(deps({ ...base, observer: true }));
  const nowRow = observer.items.find(item => item.kind === 'now');
  assert.equal(nowRow?.kind === 'now' && nowRow.now.text, 'Private');
  assert.ok(!JSON.stringify(observer).includes('Secret'));
});

test('#449: Reprendre: the most recent unfinished page, card draft or started to-do', () => {
  const card = { id: 'card-1', text: 'Pick the limits', document: { title: 'Three upload decisions' } } as InputRequest;
  const list = [project('a')];
  const result = todayLeft(deps({
    list,
    unfinishedPages: () => [{ id: 'page-1', title: 'Upload design', version: 3, since: 2, at: '2026-11-18T14:00:00Z' }],
    savedDrafts: () => [{ request: card, savedAt: '2026-11-18T14:30:00Z', parts: 2 }],
    rows: [todo('todo:s', { state: 'in-progress', projectId: 'a', createdAt: '2026-11-17T10:00:00Z' })],
  }));
  assert.deepEqual(result.resume && { kind: result.resume.kind, href: result.resume.href, count: result.resume.count }, { kind: 'card', href: '/inbox/card-1', count: 2 });
  const page = todayLeft(deps({ unfinishedPages: () => [{ id: 'page-1', title: 'Upload design', version: 3, since: 2, at: '2026-11-18T14:00:00Z' }] }));
  assert.equal(page.resume?.href, '/artifacts/page-1?reprendre=1');
  const started = todayLeft(deps({ list, rows: [todo('todo:s', { state: 'in-progress', projectId: 'a' })] }));
  assert.equal(started.resume?.href, '/work/item/todo%3As');
  assert.equal(todayLeft(deps()).resume, null);
});

test('#449: rank, order and resume helpers', () => {
  assert.equal(leftRank({ kind: 'todo', row: { due: '2026-11-17', state: 'todo' } }, NOW), 0);
  assert.equal(leftRank({ kind: 'todo', row: { due: null, state: 'in-progress' } }, NOW), 1);
  assert.equal(leftRank({ kind: 'todo', row: { due: '2026-11-18', state: 'todo' } }, NOW), 2);
  assert.equal(leftRank({ kind: 'now', now: { taskState: null }, main: true }, NOW), 2);
  assert.equal(leftRank({ kind: 'now', now: { taskState: null }, main: false }, NOW), 3);
  assert.equal(leftRank({ kind: 'todo', row: { due: '2026-11-30', state: 'todo' } }, NOW), 4);
  assert.equal(leftRank({ kind: 'todo', row: { due: null, state: 'todo' } }, NOW), 5);
  assert.equal(leftRank({ kind: 'todo', row: { due: '2026-11-10', state: 'todo' } }, NOW), 6, 'late by a week or more goes last');
  assert.deepEqual(sortLeft([]), []);
  const r = (kind: ResumeItem['kind'], at: string): ResumeItem => ({ kind, id: kind, title: kind, href: '/', at, project: null, private: false });
  assert.equal(pickResume([r('todo', '2026-11-18T10:00:00Z'), r('page', '2026-11-18T10:00:00Z')])?.kind, 'page');
  assert.ok(isHisNow('You') && isHisNow(' toi ') && !isHisNow('Board manager'));
});

test('#449: a step Learning shares with a project (`sameAs`) is one row, under the project', () => {
  const list = [project('a')];
  const result = todayLeft(deps({ list, plans: { a: { now: now('Predict the score') }, [LEARNING_PLAN]: { now: now('Predict the score', { sameAs: 'a' }) } } }));
  assert.deepEqual(result.items.map(item => item.id), ['now:a']);
});

test('#449 round 3: an observer gets no private project title, slug or id (to-do tag, resume line, NOW, sharedWith)', () => {
  const secret = project('p', { private: true, title: 'Secret venture', slug: 'secret-venture' });
  const career = project('c', { title: "Synthetic zephyr tracker", slug: 'job-application-tracker' });
  const base = {
    list: [secret, career, project('l')],
    plans: { p: { now: now('Secret step') }, c: { now: now('Prepare the pitch') }, l: { now: now('Shared step', { sameAs: 'p' }) } },
    rows: [todo('t1', { projectId: 'p', title: 'Plain to-do' }), todo('t2', { projectId: 'c', state: 'in-progress', title: 'Plain started to-do' })],
  };
  const observer = JSON.stringify(todayLeft(deps({ ...base, observer: true })));
  for (const word of ['Secret venture', 'secret-venture', "Synthetic zephyr tracker", 'job-application-tracker', 'Secret step', 'Shared step']) assert.ok(!observer.includes(word), word);
  const owner = todayLeft(deps(base));
  assert.ok(owner.items.filter(item => item.project?.id === 'c').every(item => item.project!.private), "a zephyr-word project is private (#458 projectHidden)");
});

test('#449 round 3: the resume line masks a career to-do and a card that names a private page, for him too', () => {
  const card = { id: 'card-1', text: 'Choose', asker: { sessionId: 's' }, document: { title: 'Pick the layout', context: 'See /artifacts/hidden-page-1' } } as unknown as InputRequest;
  const viaPage = todayLeft(deps({ privatePages: new Set(['hidden-page-1']), savedDrafts: () => [{ request: card, savedAt: '2026-11-18T14:00:00Z', parts: 1 }] }));
  assert.equal(viaPage.resume?.private, true);
  assert.equal(viaPage.resume?.title, 'Private');
  const viaTicket = todayLeft(deps({ privateTickets: new Set(['issue:9']), savedDrafts: () => [{ request: { ...card, document: { title: 'Plain' }, ticketId: 'issue:9' } as unknown as InputRequest, savedAt: '2026-11-18T14:00:00Z', parts: 1 }] }));
  assert.equal(viaTicket.resume?.private, true);
  const career = todayLeft(deps({ rows: [todo('t', { state: 'in-progress', title: "Prepare the job zephyr" })] }));
  assert.equal(career.resume?.private, true);
  assert.equal(career.resume?.title, 'Private');
  assert.equal(career.items[0].private, true, 'the list row is private too; the owner keeps his words for the page mask');
  const page = todayLeft(deps({ observer: true, privatePages: new Set(['pg']), unfinishedPages: () => [{ id: 'pg', title: 'Plain', version: 2, since: 1, at: '2026-11-18T14:00:00Z' }] }));
  assert.equal(page.resume?.href, null, 'an observer gets no address for a private page');
  assert.ok(!JSON.stringify(page).includes('pg"'));
});

test('#449 round 3: nothing due today is folded; a deadline he set on an agent ticket today is listed', () => {
  const rows = Array.from({ length: 10 }, (_, i) => todo(`d${i}`, { due: '2026-11-18' }));
  const agent = todo('assignment:1', { kind: 'agent', owner: { id: 'x', name: 'Builder' }, due: '2026-11-18' });
  const result = todayLeft(deps({ rows: [...rows, agent, todo('later', { due: '2026-11-30' })] }));
  assert.equal(leftShown(result.items), 11, 'all 10 due today and the deadline stay above the fold');
  const deadline = result.items.find(item => item.id === 'assignment:1');
  assert.ok(deadline?.kind === 'todo' && deadline.deadline && deadline.rank === 2);
});

test('#478: his own page gets his private titles; an agent or a script keeps them masked; an observer never gets them', () => {
  const secret = project('p', { private: true, title: 'Secret venture', slug: 'secret-venture' });
  const card = { id: 'card-9', text: 'Choose', document: { title: 'Pick the secret layout', context: 'See /artifacts/hidden-page-1' } } as unknown as InputRequest;
  const base = {
    list: [secret, project('a')],
    plans: { p: { now: now('Secret step') } },
    privatePages: new Set(['hidden-page-1']),
    rows: [todo('todo:t1', { projectId: 'p', title: 'Secret to-do', ticket: { id: 'issue:4', number: 4, title: 'Secret ticket', url: null, slot: null },
      why: 'Secret why', doneWhen: 'Secret done-when', origin: { by: 'Owner', at: '2026-11-18', quote: 'Secret quote' }, files: ['/artifacts/secret-file'],
      postponed: [{ from: null, to: '2026-11-19', reason: 'Secret reason', at: '2026-11-18T10:00:00Z', by: 'owner' }] }),
      todo('todo:t2', { state: 'in-progress', title: "Prepare the job zephyr", createdAt: '2026-11-18T14:10:00Z' })],
    savedDrafts: () => [{ request: card, savedAt: '2026-11-18T14:00:00Z', parts: 1 }],
  };
  // His page: real titles, project and ticket; every private item keeps `private` so the page can mask it.
  const own = todayLeft(deps({ ...base, owner: true }));
  const t1 = own.items.find(item => item.id === 'todo:t1');
  assert.ok(t1?.kind === 'todo');
  assert.equal(t1.row.title, 'Secret to-do');
  assert.equal(t1.row.ticket?.title, 'Secret ticket');
  assert.equal(t1.row.why, 'Secret why', 'his page gets the four parts for the peek');
  assert.deepEqual([t1.private, t1.project?.title, t1.project?.slug, t1.project?.private], [true, 'Secret venture', 'secret-venture', true]);
  assert.equal(own.resume?.title, "Prepare the job zephyr");
  assert.equal(own.resume?.private, true);
  assert.equal(own.resume?.href, '/work/item/todo%3At2');
  // An agent or a script (no owner header): unchanged since #449.
  const api = todayLeft(deps(base));
  const a1 = api.items.find(item => item.id === 'todo:t1');
  assert.ok(a1?.kind === 'todo');
  assert.equal(a1.row.title, 'Private');
  assert.equal(a1.row.ticket, null);
  assert.ok(!JSON.stringify(api).match(/Secret (why|done-when|quote|reason)|secret-file/), 'a masked row keeps no words of its own');
  assert.equal(api.resume?.title, 'Private');
  // An observer, even when a request also carries the owner flag: no private title, slug or id.
  for (const observer of [todayLeft(deps({ ...base, observer: true })), todayLeft(deps({ ...base, observer: true, owner: true }))]) {
    const json = JSON.stringify(observer);
    for (const word of ['Secret venture', 'secret-venture', 'Secret to-do', 'Secret ticket', 'Secret step', "job zephyr", 'secret layout', 'hidden-page-1', '"owner":"p"', '"id":"p"', '"now:p"', '"projectId":"p"', 'Secret why', 'Secret done-when', 'Secret quote', 'Secret reason', 'secret-file'])
      assert.ok(!json.includes(word), `observer JSON holds no ${word}`);
  }
});
