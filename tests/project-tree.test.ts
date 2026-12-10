import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BoardStore } from '../server/store';
import { BacklinkIndex, observerLinkedFrom, pageAddresses } from '../server/backlinks';
import { observerPageDetail, observerProjectHome } from '../server/observer-titles';
import { emptyPlan, type ProjectPlan } from '../shared/project-plan';
import { railOf, refTotal } from '../src/lib/projectTree';
import './private-patterns';

/* #458: projects as pages inside pages. Generic fixtures only. */

test('railOf: milestones at their dates, today on the rail, done, late and the next step', () => {
  const rail = railOf({ end: '2026-11-30', milestones: [
    { id: 'a', date: '2026-11-10', text: 'First', state: 'done' },
    { id: 'b', date: '2026-11-17', text: 'Second', state: 'planned' },
    { id: 'c', date: '2026-11-20', text: 'Third', state: 'planned' },
    { id: 'd', date: null, text: 'Later', state: 'planned' },
  ] }, '2026-11-18')!;
  assert.deepEqual(rail.points.map(p => [p.id, p.left, p.done, p.late]), [['a', 0, true, false], ['b', 35, false, true], ['c', 50, false, false]]);
  assert.equal(rail.today, 40);
  assert.equal(rail.end, 100);
  assert.deepEqual([rail.done, rail.total, rail.late], [1, 4, 1]);
  assert.deepEqual(rail.next, { date: '2026-11-20', text: 'Third' });
  assert.deepEqual(railOf({ end: null, milestones: [{ id: 'x', date: null, text: 'Then', state: 'planned' }] }, '2026-11-18')!.next, { date: null, text: 'Then' }, 'an undated step is next when no dated one is');
  assert.equal(railOf({ end: null, milestones: [] }, '2026-11-18'), null, 'no plan: no rail');
  assert.equal(railOf(undefined, '2026-11-18'), null);
});

test('refTotal counts pages, files and links', () => {
  assert.equal(refTotal({ pages: [{ id: 'p', title: 'P', read: true }], files: [{ linkId: 'f', title: 'F' }], urls: [] }), 2);
  assert.equal(refTotal(undefined), 0);
});

test('pageAddresses: Board pages and projects named in a page text, by path or full address', () => {
  const found = pageAddresses('<a href="/artifacts/sample-page">x</a> <a href="http://127.0.0.1:47831/projects/sample-project?observer=1">y</a> /projects/board:00000000-0000-4000-8000-000000000001 /artifactsno/z');
  assert.deepEqual([...found.pages], ['sample-page']);
  assert.deepEqual([...found.projects].sort(), ['board:00000000-0000-4000-8000-000000000001', 'sample-project']);
});

test('pageAddresses: only Board-relative paths or the Board origin, never another site or a deeper path', () => {
  const found = pageAddresses([
    '<a href="https://example.com/artifacts/other-site">a</a>', '<a href="http://127.0.0.1:9999/artifacts/other-port">b</a>',
    '<a href="/docs/projects/nested-path">c</a>', 'see example.org/projects/bare-host', '<a href="//evil.example/artifacts/protocol-relative">d</a>',
    '<a href="http://localhost:47831/artifacts/board-local">e</a>', "<a href='/projects/quoted-single'>f</a>", '(/artifacts/in-brackets)',
    '<a href="/projects/board%3A00000000-0000-4000-8000-000000000002">g</a>',
  ].join(' '));
  assert.deepEqual([...found.pages].sort(), ['board-local', 'in-brackets']);
  assert.deepEqual([...found.projects].sort(), ['board:00000000-0000-4000-8000-000000000002', 'quoted-single']);
  assert.deepEqual([...pageAddresses('<a href="http://127.0.0.1:5000/artifacts/on-port">x</a>', 5000).pages], ['on-port'], 'the Board origin follows its port');
});

test('store home: ancestors, the parent plan, each child with its goal, dated plan, references and own children; 3 levels', () => {
  const root = mkdtempSync(join(tmpdir(), 'project-tree-'));
  try {
    const store = new BoardStore(join(root, 'board.sqlite'));
    const projects = store.workProjects;
    const parent = projects.create('Parent project');
    const child = projects.create('Child project');
    const grandchild = projects.create('Grandchild project');
    const deep = projects.create('Deep project');
    projects.setParent(child.id, parent.id);
    projects.setParent(grandchild.id, child.id);
    projects.setParent(deep.id, grandchild.id);
    projects.addLink(child.id, { kind: 'url', ref: 'https://example.com/a', title: 'A link' }, 'owner');
    projects.addLink(child.id, { kind: 'file', ref: '/tmp/sample.csv' }, 'owner');
    const plans = new Map<string, ProjectPlan>([
      [parent.id, { ...emptyPlan(parent.id), projectGoal: { text: 'The parent goal', due: '2026-12-20' }, milestones: [{ id: 'm', date: '2026-11-21', text: 'Step', state: 'planned' }] }],
      [child.id, { ...emptyPlan(child.id), projectGoal: { text: 'The child goal' } }],
    ]);
    const sources = { tasks: () => [], todos: () => [], page: () => null, now: () => null, plan: (id: string) => plans.get(id) ?? null };
    const top = projects.home(parent.id, sources);
    assert.deepEqual(top.ancestors, []);
    assert.equal(top.parentPlan, null);
    assert.deepEqual(top.timeline, { end: '2026-12-20', milestones: [{ id: 'm', date: '2026-11-21', text: 'Step', state: 'planned' }] });
    assert.equal(top.children.length, 1);
    assert.equal(top.children[0].goal, 'The child goal');
    assert.deepEqual(top.children[0].refs, { pages: [], files: [{ linkId: top.children[0].refs!.files[0].linkId, title: 'sample.csv' }], urls: [{ url: 'https://example.com/a', title: 'A link' }] });
    assert.deepEqual(top.children[0].children!.map(item => item.title), ['Grandchild project'], 'one more level under the child');
    assert.deepEqual(top.children[0].children![0].children, [], 'the tree stops at 3 levels');
    assert.equal(top.children[0].children![0].deeper, 1, 'the last level shown counts what sits lower');
    assert.equal(top.children[0].deeper, 0);
    const low = projects.home(grandchild.id, sources);
    assert.deepEqual(low.ancestors!.map(item => item.title), ['Parent project', 'Child project'], 'the root first');
    assert.deepEqual(low.parentPlan, { goal: 'The child goal', end: null, milestones: [] });
    store.close();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('BacklinkIndex: a parent, a project that links the page, a plan that names it, a page whose text links it', () => {
  const project = (id: string, title: string, parentId: string | null = null, isPrivate = false) =>
    ({ id, title, slug: title.toLowerCase().replace(/ /g, '-'), parentId, private: isPrivate, createdAt: '', description: '', body: '', revision: 1, updatedAt: null });
  const list = [project('board:p', 'Parent project'), project('board:c', 'Child project', 'board:p'), project('board:o', 'Other project'), project('board:s', 'Secret project', null, true)];
  const html: Record<string, string> = { h1: '<a href="/projects/child-project">child</a>', h2: '<a href="/artifacts/page-a">a</a>', h3: 'nothing' };
  let reads = 0;
  const index = new BacklinkIndex({
    projects: () => list,
    links: () => [{ linkId: 'l', projectId: 'board:c', kind: 'page', ref: 'page-a', title: 'A', addedBy: 'owner', addedAt: '' }],
    slots: id => (id === 'board:s' ? ['page-a', null] : [null, null]),
    plan: id => (id === 'board:o' ? { ...emptyPlan(id), resources: [{ id: 'r', kind: 'page', ref: 'page-a', title: 'A' }], now: { text: 'x', who: 'You', minutes: null, sameAs: 'board:c' } } : null),
    pages: () => [{ id: 'page-b', title: 'Page B', sha256: 'h1' }, { id: 'page-c', title: 'Page C', sha256: 'h2' }, { id: 'page-a', title: 'Page A', sha256: 'h3' },
      { id: 'page-d', title: 'Neutral title', sha256: 'h1', private: true }],
    html: sha => { reads++; return Buffer.from(html[sha]); },
  });
  assert.deepEqual(index.linkedFrom({ kind: 'project', id: 'board:c' }).map(item => `${item.kind}:${item.title}:${item.why}`),
    ['project:Parent project:parent', 'project:Other project:plan', 'page:Neutral title:mention', 'page:Page B:mention']);
  assert.equal(index.linkedFrom({ kind: 'project', id: 'board:c' }).find(item => item.id === 'page-d')!.private, true, 'a page private by the Board rule, with a neutral title');
  assert.deepEqual(index.linkedFrom({ kind: 'page', id: 'page-a' }).map(item => `${item.kind}:${item.title}:${item.why}:${item.private}`),
    ['project:Child project:link:false', 'project:Secret project:link:true', 'project:Other project:plan:false', 'page:Page C:mention:false']);
  assert.equal(reads, 3, 'each page text is read once');
});

test('observer copies: no private title, slug, goal, dates or page id leave the server', () => {
  const ref = (id: string, title: string, isPrivate = false) => ({ id, slug: title.toLowerCase().replace(/ /g, '-'), title, private: isPrivate });
  const timeline = { end: '2026-12-01', milestones: [{ id: 'm', date: '2026-11-25', text: 'Hidden step', state: 'planned' as const }] };
  const child = (id: string, title: string, isPrivate = false, children: unknown[] = []): Record<string, unknown> => ({
    ...ref(id, title, isPrivate), counts: { open: 1, late: 0, dueToday: 0 } as never, now: { text: `${title} now`, who: 'You' }, goal: `${title} goal`, timeline: { end: null, milestones: [{ id: 'c', date: null, text: `${title} step`, state: 'planned' as const }] },
    refs: { pages: [{ id: 'p', title: `${title} page`, read: true }], files: [], urls: [] }, children, deeper: 0,
  });
  const home = {
    parent: ref('board:p', "My zephyr move"), ancestors: [ref('board:r', 'Root project'), ref('board:p', "My zephyr move")],
    parentPlan: { goal: 'Parent goal text', ...timeline },
    children: [child('board:a', 'Open child'), child('board:s', 'Sealed child', true, [child('board:g', 'Under sealed')])],
    subTasks: [{ id: 't1', title: 'Open task', project: ref('board:a', 'Open child') }, { id: 't2', title: 'Sealed task', project: ref('board:g', 'Under sealed') }],
    linkedFrom: [{ kind: 'page' as const, id: 'secret-page-id', title: 'Neutral title', private: true, why: 'mention' as const },
      { kind: 'project' as const, id: 'board:s', slug: 'sealed-child', title: 'Sealed child', private: true, why: 'link' as const },
      { kind: 'page' as const, id: 'open-page', title: 'Open page', private: false, why: 'mention' as const }],
  } as never;
  const seen = JSON.stringify(observerProjectHome(home));
  for (const word of ['career', 'Parent goal text', 'Hidden step', 'Sealed', 'sealed', 'Under sealed', 'secret-page-id', 'Neutral title']) assert.ok(!seen.includes(word), `observer JSON leaks ${word}`);
  for (const word of ['Root project', 'Open child goal', 'Open task', 'Open page']) assert.ok(seen.includes(word), `observer JSON keeps ${word}`);
  const masked = observerProjectHome(home) as unknown as { parent: { id: string; slug: string; title: string; private: boolean }; parentPlan: unknown };
  assert.deepEqual(masked.parent, { id: 'board:p', slug: 'board:p', title: '', private: true }, 'a private parent opens by id');
  assert.equal(masked.parentPlan, null);
  assert.deepEqual(observerLinkedFrom([{ kind: 'page', id: 'x', title: 'Neutral', private: true, why: 'mention' }]), [{ kind: 'page', id: '', title: '', private: true, why: 'mention' }]);
  const detail = observerPageDetail({ localProjects: [ref('board:s', 'Sealed child', true)], linkedFrom: [] });
  assert.equal(JSON.stringify(detail).includes('Sealed'), false);
});
