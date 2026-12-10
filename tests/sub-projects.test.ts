import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { createApi } from '../server/app';
import { indexWork, projectTree as indexTree, workEntityView } from '../server/work-index';
import { projectWork } from '../server/work-projection';
import { demoSnapshot } from '../server/demo';
import { parisDayOf, addDays } from '../shared/work-board';
import { homeCounts, projectAncestry, projectTree } from '../src/lib/projectHome';
import { projectTool } from '../scripts/project-tools.mjs';

/*
 * #339: a parent/child relation between local projects. Generic fixtures only ("Parent project", "Child project").
 */
const ORIGIN = 'http://127.0.0.1:47831';
/** #365: add_task needs an owner, why and doneWhen; his task also needs origin. */
const HIS_TASK = { owner: 'owner', why: 'A sample reason.', doneWhen: 'The sample check passes.', origin: { by: 'Owner', at: '2026-11-17' } };
const browser = { Origin: ORIGIN, 'X-Master-Board-Action': 'local', 'Content-Type': 'application/json' };
const page = { project: 'none', purpose: 'explain', origin: 'work', reason: 'asked', answers: 'What does a synthetic launch need?', html: '<!doctype html><html><body><h1>Launch notes</h1></body></html>' };

/** A temp HOME and database. The demo runtime starts no provider; nothing touches ~/.claude, ~/.codex or the real Board. */
function fixture({ demo = true }: { demo?: boolean } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'project-home-'));
  mkdirSync(join(root, 'learning'), { recursive: true });
  const store = new BoardStore(join(root, 'board.sqlite'));
  // demo: false has no demo cards, so a test card is the only card on Today. Agents and the Reader stay off; GitHub is stubbed.
  const service = new BoardService({ home: root, dataDir: root, port: 47831, demo, config: { sessionRoots: [], personal: { learningRoot: join(root, 'learning'), ...(demo ? {} : { agentsEnabled: false, reader: { enabled: false } }) } } }, store);
  if (!demo) service.github.forView = async () => ({ tickets: [], project: {}, statuses: [], fetchedAt: new Date().toISOString(), stale: false }) as never;
  let token = ((service.inputCredential as unknown as { token: Buffer | null }).token)?.toString('hex');
  if (!token) { token = randomBytes(32).toString('hex'); writeFileSync(service.inputCredential.file, JSON.stringify({ url: ORIGIN, token })); }
  const app = createApi(service);
  const call = (method: string, path: string, body?: unknown, headers: Record<string, string> = browser) =>
    app.request(`${ORIGIN}${path}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const json = async (response: Response | Promise<Response>, status = 200) => {
    const r = await response, text = await r.text();
    assert.equal(r.status, status, text);
    return JSON.parse(text);
  };
  const publish = (input: Record<string, unknown>) => app.request(`${ORIGIN}/artifact-api/publish`, { method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ source: { provider: 'claude', sessionId: 'synthetic-writer', path: null }, input: { ...page, ...input } }) });
  // A synthetic native transcript: the Board proves a shared-credential call from its own tool_use row.
  const transcripts = join(root, '.claude/projects/synthetic-projects');
  mkdirSync(transcripts, { recursive: true });
  const rows = new Map<string, string[]>();
  const log = (sessionId: string, toolUseId: string, input: unknown) => {
    const path = join(transcripts, `${sessionId}.jsonl`), list = rows.get(path) ?? [];
    list.push(JSON.stringify({ type: 'assistant', uuid: `u-${toolUseId}`, sessionId, timestamp: new Date().toISOString(),
      message: { content: [{ type: 'tool_use', id: toolUseId, name: 'mcp__master_board__board_project', input }] } }));
    rows.set(path, list); writeFileSync(path, list.join('\n') + '\n');
  };
  const tool = (sessionId: string, input: unknown, { logged = true, query = '', headers = {} }: { logged?: boolean; query?: string; headers?: Record<string, string> } = {}) => {
    const toolUseId = `toolu_${randomUUID().replaceAll('-', '')}`;
    if (logged) log(sessionId, toolUseId, input);
    return app.request(`${ORIGIN}/input-api/project${query}`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...headers },
      body: JSON.stringify({ identity: { provider: 'claude', parentSessionId: sessionId, toolUseId }, input }) });
  };
  return { root, store, service, app, call, json, publish, tool, async close() {
    service.workflowSettings.stop(); service.inputDelivery.stop(); service.workDelivery.stop(); service.channel.stop();
    await Promise.all([service.personalAgents.shutdown(), service.personalAgentInputs.shutdown(), service.personalReaderJobs.shutdown(), service.nightBlockRoutine.shutdown()]);
    store.close(); rmSync(root, { recursive: true, force: true });
  } };
}


test('store: one parent, a cycle or a self-parent is refused, null removes it, and both projects stay intact', () => {
  const root = mkdtempSync(join(tmpdir(), 'sub-projects-'));
  try {
    const store = new BoardStore(join(root, 'board.sqlite'));
    const projects = store.workProjects;
    const parent = projects.create('Parent project', '', 'Parent body');
    const child = projects.create('Child project');
    const grandchild = projects.create('Grandchild project');
    assert.equal(parent.parentId, null);
    const set = projects.setParent(child.slug, parent.id);
    assert.equal(set.parentId, parent.id);
    assert.equal(set.revision, child.revision, 'the relation is not an edit of the title or body');
    projects.setParent(grandchild.id, 'child-project');
    assert.deepEqual(projects.children(parent.id).map(p => p.slug), ['child-project']);
    assert.deepEqual(projects.descendants(parent.id).map(p => p.slug), ['child-project', 'grandchild-project']);

    const refused = (fn: () => unknown, code: string) => assert.throws(fn, (error: { code?: string; status?: number; detail?: { chain?: string[] } }) => {
      assert.equal(error.code, code); return true;
    });
    refused(() => projects.setParent(parent.id, parent.id), 'PROJECT_PARENT_CYCLE');
    refused(() => projects.setParent(parent.id, grandchild.slug), 'PROJECT_PARENT_CYCLE');
    try { projects.setParent(parent.id, grandchild.slug); } catch (error) {
      const detail = (error as { status: number; detail: { chain: string[]; hint: string } });
      assert.equal(detail.status, 409);
      assert.deepEqual(detail.detail.chain, ['parent-project', 'child-project', 'grandchild-project', 'parent-project']);
      assert.match(detail.detail.hint, /cannot be inside itself/);
    }
    refused(() => projects.setParent('no-such-project', parent.id), 'PROJECT_NOT_FOUND');
    refused(() => projects.setParent(child.id, 'no-such-parent'), 'PROJECT_NOT_FOUND');
    assert.equal(projects.find(parent.id)!.parentId, null, 'a refused cycle changes nothing');

    // Move the child to another parent: one parent only.
    const other = projects.create('Other parent');
    projects.setParent(child.id, other.id);
    assert.deepEqual(projects.children(parent.id), []);
    assert.deepEqual(projects.children(other.id).map(p => p.slug), ['child-project']);
    projects.setParent(child.id, null);
    assert.equal(projects.find(child.id)!.parentId, null);
    assert.equal(projects.find(parent.id)!.body, 'Parent body');
    assert.deepEqual(projects.snapshot().projects.map(p => p.slug), ['parent-project', 'child-project', 'grandchild-project', 'other-parent']);
    store.close();
    // The relation is durable.
    const again = new BoardStore(join(root, 'board.sqlite'));
    assert.equal(again.workProjects.find(grandchild.id)!.parentId, child.id);
    again.close();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('board_project relate: get returns parent and children with counts; the parent home counts the children\'s rows', async () => {
  const f = fixture({ demo: false });
  try {
    const agent = randomUUID();
    const make = async (title: string) => (await f.json(f.tool(agent, { action: 'create', title, requestId: randomUUID() }))).project;
    const parent = await make('Parent project');
    const child = await make('Child project');
    const today = parisDayOf(new Date());
    const add = async (project: string, title: string, due: string | null) =>
      (await f.json(f.tool(agent, { action: 'add_task', ...HIS_TASK, project, title, due, requestId: randomUUID() }))).task.id as string;
    await add('parent-project', 'Parent task', addDays(today, 3));
    await add('child-project', 'Child late task', addDays(today, -2));
    await add('child-project', 'Child task today', today);
    await add('child-project', 'Child task later', null);
    await f.json(f.tool(agent, { action: 'plan', project: 'child-project', expectedPlanRevision: 0, now: { text: 'Draft the outline', who: 'You', minutes: 20 } }));

    const related = await f.json(f.tool(agent, { action: 'relate', project: 'child-project', parent: 'parent-project' }));
    assert.equal(related.project.parentId, parent.id);
    assert.equal(related.parent.slug, 'parent-project');
    assert.deepEqual(related.parent.children, ['child-project']);
    assert.match(related.url, /\/projects\/child-project$/);

    const got = await f.json(f.tool(agent, { action: 'get', project: 'parent-project' }));
    assert.equal(got.parent, null);
    assert.equal(got.children.length, 1);
    assert.deepEqual([got.children[0].slug, got.children[0].counts.open, got.children[0].counts.late, got.children[0].counts.dueToday], ['child-project', 3, 1, 1]);
    assert.deepEqual(got.children[0].now, { text: 'Draft the outline', who: 'You' });
    assert.equal(got.tasks.length, 1, 'the parent\'s own tasks stay its own');
    assert.deepEqual(got.subTasks.map((task: { title: string; project: { slug: string } }) => [task.title, task.project.slug]).sort(),
      [['Child late task', 'child-project'], ['Child task later', 'child-project'], ['Child task today', 'child-project']]);
    assert.deepEqual(homeCounts(got, new Date()).open, 4);
    assert.equal(got.plan.tree.total, 4);
    assert.equal(got.plan.tree.subTotal, 3);
    const childGot = await f.json(f.tool(agent, { action: 'get', project: 'child-project' }));
    assert.deepEqual([childGot.parent.slug, childGot.children.length, childGot.subTasks.length], ['parent-project', 0, 0]);

    const listed = await f.json(f.tool(agent, { action: 'list' }));
    const row = (slug: string) => listed.projects.find((p: { slug: string }) => p.slug === slug);
    assert.deepEqual([row('parent-project').counts.open, row('parent-project').treeCounts.open, row('parent-project').treeCounts.late], [1, 4, 1]);
    assert.equal(row('child-project').parentId, parent.id);

    // A cycle is refused with the chain; nothing changes.
    const cycle = await f.json(f.tool(agent, { action: 'relate', project: 'parent-project', parent: 'child-project' }), 409);
    assert.equal(cycle.code, 'PROJECT_PARENT_CYCLE');
    assert.deepEqual(cycle.chain, ['parent-project', 'child-project', 'parent-project']);
    assert.equal((await f.json(f.tool(agent, { action: 'relate', project: 'child-project', parent: 'nothing-here' }), 404)).code, 'PROJECT_NOT_FOUND');

    // HTTP: the projects list carries the relation and the tree counts; {parent: null} removes it.
    const http = await f.json(f.call('GET', '/api/work/projects'));
    assert.equal(http.projects.find((p: { id: string }) => p.id === child.id).parentId, parent.id);
    assert.equal(http.projects.find((p: { id: string }) => p.id === parent.id).treeCounts.open, 4);
    const removed = await f.json(f.call('PATCH', `/api/work/projects/${encodeURIComponent(child.id)}`, { parent: null }));
    assert.equal(removed.projects.find((p: { id: string }) => p.id === child.id).parentId, null);
    assert.equal(removed.projects.find((p: { id: string }) => p.id === parent.id).treeCounts.open, 1);
    const home = await f.json(f.call('GET', '/api/work/projects/parent-project/home'));
    assert.deepEqual([home.children.length, home.subTasks.length, home.tasks.length], [0, 0, 1]);
    assert.equal((await f.json(f.call('GET', '/api/work/projects/child-project/home'))).tasks.length, 3, 'the child keeps its tasks');
    // HTTP set, and the HTTP cycle refusal.
    await f.json(f.call('PATCH', `/api/work/projects/${encodeURIComponent(child.id)}`, { parent: 'parent-project' }));
    assert.equal((await f.json(f.call('PATCH', `/api/work/projects/${encodeURIComponent(parent.id)}`, { parent: child.id }), 409)).code, 'PROJECT_PARENT_CYCLE');
    assert.equal((await f.call('PATCH', `/api/work/projects/${encodeURIComponent(child.id)}?observer=1`, { parent: null })).status, 403);
  } finally { await f.close(); }
});

test('#337 backlog: a child\'s backlog to-do is in no open, late or today count, of the child or of its parents', async () => {
  const f = fixture({ demo: false });
  try {
    const agent = randomUUID(), today = parisDayOf(new Date());
    for (const title of ['Parent project', 'Child project']) await f.json(f.tool(agent, { action: 'create', title, requestId: randomUUID() }));
    await f.json(f.tool(agent, { action: 'relate', project: 'child-project', parent: 'parent-project' }));
    const add = (title: string, due: string | null, backlog = false) =>
      f.json(f.tool(agent, { action: 'add_task', ...HIS_TASK, project: 'child-project', title, due, ...(backlog ? { backlog: true } : {}), requestId: randomUUID() }));
    await add('Child late task', addDays(today, -2));
    await add('Child someday, once late', addDays(today, -5), true);
    await add('Child someday, today', today, true);
    await add('Child someday', null, true);
    const got = await f.json(f.tool(agent, { action: 'get', project: 'parent-project' }));
    assert.deepEqual([got.children[0].counts.tasks, got.children[0].counts.open, got.children[0].counts.late, got.children[0].counts.dueToday], [4, 1, 1, 0]);
    assert.deepEqual([homeCounts(got, new Date()).open, homeCounts(got, new Date()).late, homeCounts(got, new Date()).dueToday], [1, 1, 0], 'the page counts agree');
    const listed = await f.json(f.tool(agent, { action: 'list' }));
    const row = (slug: string) => listed.projects.find((p: { slug: string }) => p.slug === slug);
    assert.deepEqual([row('child-project').counts.open, row('parent-project').treeCounts.open, row('parent-project').treeCounts.late, row('parent-project').treeCounts.dueToday], [1, 1, 1, 0]);
  } finally { await f.close(); }
});

test('Since yesterday and Waiting on the parent include the children\'s rows, each marked with the child', async () => {
  const f = fixture({ demo: false });
  try {
    const agent = randomUUID();
    const projects = f.store.workProjects;
    const parent = projects.create('Parent project'), child = projects.create('Child project'), grandchild = projects.create('Grandchild project');
    projects.setParent(child.id, parent.id);
    projects.setParent(grandchild.id, child.id);
    f.store.plans.log(parent.id, { who: 'Agent', actor: `claude:${agent}`, text: 'Parent step' });
    f.store.plans.log(child.id, { who: 'Agent', actor: `claude:${agent}`, text: 'Child step', result: 'Installed' });
    f.store.plans.log(grandchild.id, { who: 'Agent', actor: `claude:${agent}`, text: 'Grandchild step' });
    const view = await f.json(f.call('GET', `/api/plans/${parent.slug}`));
    const rows = view.since.map((row: { text: string; project?: { slug: string } }) => [row.text, row.project?.slug ?? null]).sort();
    assert.deepEqual(rows, [['Child step', 'child-project'], ['Grandchild step', 'grandchild-project'], ['Parent step', null]]);
    assert.equal(view.tree.projects, 2);
    const childView = await f.json(f.call('GET', `/api/plans/${child.slug}`));
    assert.deepEqual(childView.since.map((row: { text: string }) => row.text).sort(), ['Child step', 'Grandchild step']);
    // Removing the relation removes the rows from the parent.
    projects.setParent(child.id, null);
    const after = await f.json(f.call('GET', `/api/plans/${parent.slug}`));
    assert.deepEqual(after.since.map((row: { text: string }) => row.text), ['Parent step']);
    assert.equal(after.tree, null);
  } finally { await f.close(); }
});

test('work index: the parent relation and the local tasks are indexed; the parent\'s view finds the children\'s tasks', () => {
  const workspace = demoSnapshot();
  workspace.sessions = []; workspace.threads = []; workspace.inputRequests = [];
  const base = workspace.tickets[0];
  workspace.tickets = [
    { ...base, id: 'local:parent-task', source: 'local', title: 'Parent task', localProjectId: 'board:p', repository: undefined, number: undefined, url: undefined, aliases: [] },
    { ...base, id: 'local:child-task', source: 'local', title: 'Child task', localProjectId: 'board:c', repository: undefined, number: undefined, url: undefined, aliases: [] },
    { ...base, id: 'local:secret-task', source: 'local', title: 'Secret task', localProjectId: 'board:s', repository: undefined, number: undefined, url: undefined, aliases: [] },
  ] as never;
  const at = '2026-11-17T10:00:00Z';
  const local = [
    { id: 'board:p', slug: 'parent-project', title: 'Parent project', private: false, parentId: null },
    { id: 'board:c', slug: 'child-project', title: 'Child project', private: false, parentId: 'board:p' },
    { id: 'board:s', slug: 'secret-child', title: 'Secret child', private: true, parentId: 'board:c' },
  ];
  const indexed = indexWork(projectWork(workspace, [], [], at), workspace, [], [], [], undefined, local);
  const parentEdge = indexed.index.relations.filter(r => r.kind === 'parent').map(r => [r.from.id, r.to.id]);
  assert.deepEqual(parentEdge.sort(), [['board:c', 'board:p'], ['board:s', 'board:c']]);
  assert.deepEqual(indexTree(indexed.index, 'board:p'), ['board:p', 'board:c', 'board:s']);
  const secret = indexed.index.entities.find(e => e.id === 'board:s')!;
  assert.equal(secret.label, 'Private project', 'a private project\'s name stays out of the index');
  const view = workEntityView(indexed, 'project', 'board:p')!;
  assert.deepEqual((view.tasks ?? []).map(task => [task.id, task.projectId]).sort(),
    [['local:child-task', 'board:c'], ['local:parent-task', 'board:p'], ['local:secret-task', 'board:s']]);
  assert.deepEqual(view.subProjects, ['board:c', 'board:s']);
  const childView = workEntityView(indexed, 'project', 'board:c')!;
  assert.deepEqual((childView.tasks ?? []).map(task => task.id).sort(), ['local:child-task', 'local:secret-task']);
});

test('client: a scope holds its sub-projects; a count climbs to every parent; a broken chain never loops', () => {
  const projects = [
    { id: 'board:p', parentId: null }, { id: 'board:c', parentId: 'board:p' }, { id: 'board:g', parentId: 'board:c' }, { id: 'board:x', parentId: null },
    { id: 'board:loop-a', parentId: 'board:loop-b' }, { id: 'board:loop-b', parentId: 'board:loop-a' },
  ];
  assert.deepEqual([...projectTree(projects, 'board:p')], ['board:p', 'board:c', 'board:g']);
  assert.deepEqual([...projectTree(projects, 'board:x')], ['board:x']);
  assert.deepEqual([...projectTree(projects, 'all')], ['all']);
  assert.deepEqual(projectAncestry(projects, 'board:g'), ['board:g', 'board:c', 'board:p']);
  assert.deepEqual(projectAncestry(projects, 'github:1'), ['github:1']);
  assert.deepEqual(projectAncestry(projects, 'board:loop-a'), ['board:loop-a', 'board:loop-b']);
  assert.deepEqual([...projectTree(projects, 'board:loop-a')].sort(), ['board:loop-a', 'board:loop-b']);
});

test('tool schema: relate is listed and described', () => {
  const variant = (projectTool.inputSchema.oneOf as { properties: { action: { const: string }; parent?: { type: string[] } }; required: string[] }[])
    .find(item => item.properties.action.const === 'relate')!;
  assert.deepEqual(variant.required, ['action', 'project', 'parent']);
  assert.deepEqual(variant.properties.parent!.type, ['string', 'null']);
  assert.match(projectTool.description, /relate \(#339\)/);
  assert.match(projectTool.description, /PROJECT_PARENT_CYCLE/);
});
