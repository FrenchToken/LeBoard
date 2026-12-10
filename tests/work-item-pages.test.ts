import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { createApi } from '../server/app';
import { GithubSource } from '../server/github';
import { WorkItemStore, bodyRevision } from '../server/work-items';
import { workItemId } from '../shared/work-items';
import { projectTool, workItemTool } from '../scripts/project-tools.mjs';
import { INPUT_TOOL_NAMES } from '../scripts/install-input-tools.mjs';
import { FakeGithub } from './fake-github';

/* 15/11: a Work item and a local project are pages. Synthetic data in a temp HOME; GitHub is the fake. */
const ORIGIN = 'http://127.0.0.1:47831';
const browser = { Origin: ORIGIN, 'X-Master-Board-Action': 'local', 'Content-Type': 'application/json' };
const BODY = '## Problem\n\nThe board hides the agent.\n\n| Check | State |\n| --- | --- |\n| Agent shows | Open |\n\n- one\n- two\n';

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'work-item-pages-'));
  mkdirSync(join(root, 'learning'), { recursive: true });
  const store = new BoardStore(join(root, 'board.sqlite'));
  const service = new BoardService({ home: root, dataDir: root, port: 47831, demo: true, config: { sessionRoots: [], personal: { learningRoot: join(root, 'learning') } } }, store);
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
  // A synthetic native transcript: the Board proves a shared-credential call from its own tool_use row.
  const transcripts = join(root, '.claude/projects/synthetic-items');
  mkdirSync(transcripts, { recursive: true });
  const rows = new Map<string, string[]>();
  const tool = (route: 'project' | 'work-item', sessionId: string, input: unknown, { logged = true, query = '' } = {}) => {
    const toolUseId = `toolu_${randomUUID().replaceAll('-', '')}`;
    if (logged) {
      const path = join(transcripts, `${sessionId}.jsonl`), list = rows.get(path) ?? [];
      list.push(JSON.stringify({ type: 'assistant', uuid: `u-${toolUseId}`, sessionId, timestamp: new Date().toISOString(),
        message: { content: [{ type: 'tool_use', id: toolUseId, name: `mcp__master_board__${route === 'project' ? 'board_project' : 'board_work_item'}`, input }] } }));
      rows.set(path, list); writeFileSync(path, list.join('\n') + '\n');
    }
    return app.request(`${ORIGIN}/input-api/${route}${query}`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ identity: { provider: 'claude', parentSessionId: sessionId, toolUseId }, input }) });
  };
  return { root, store, service, call, json, tool, async close() {
    service.workflowSettings.stop(); service.inputDelivery.stop(); service.workDelivery.stop(); service.channel.stop();
    await Promise.all([service.personalAgents.shutdown(), service.personalAgentInputs.shutdown(), service.personalReaderJobs.shutdown(), service.nightBlockRoutine.shutdown()]);
    store.close(); rmSync(root, { recursive: true, force: true });
  } };
}

test('an item key from the board or the list names its canonical id', () => {
  assert.equal(workItemId('PVT_1::github:I_7'), 'github:I_7');
  assert.equal(workItemId('todo-row:todo:abc'), 'todo:abc');
  assert.equal(workItemId('local:1234'), 'local:1234');
  assert.equal(workItemId('todo:abc'), 'todo:abc');
});

test('migration: each project description becomes its body once, character for character; a second start changes nothing', () => {
  const root = mkdtempSync(join(tmpdir(), 'project-body-'));
  try {
    const path = join(root, 'board.sqlite');
    const description = 'Line one with « guillemets » and émojis 🌱\n\n- a list\n- of two\n' + 'x'.repeat(3900);
    const old = new DatabaseSync(path);
    old.exec("CREATE TABLE work_projects(id TEXT PRIMARY KEY,title TEXT NOT NULL,created_at TEXT NOT NULL,slug TEXT,description TEXT NOT NULL DEFAULT '',private INTEGER NOT NULL DEFAULT 0,revision INTEGER NOT NULL DEFAULT 1,updated_at TEXT)");
    old.prepare('INSERT INTO work_projects VALUES(?,?,?,?,?,?,?,?)').run('board:one', 'Garden', '2026-11-01T10:00:00.000Z', 'garden', description, 0, 4, '2026-11-02T10:00:00.000Z');
    old.prepare('INSERT INTO work_projects VALUES(?,?,?,?,?,?,?,?)').run('board:two', 'Empty', '2026-11-01T10:00:00.000Z', 'empty', '', 0, 1, null);
    old.close();
    const first = new BoardStore(path);
    const [garden, empty] = first.workProjects.snapshot().projects;
    assert.equal(garden.body, description, 'no character lost');
    assert.equal(garden.description, description);
    assert.deepEqual([garden.revision, garden.updatedAt], [4, '2026-11-02T10:00:00.000Z'], 'the migration is not an edit');
    assert.equal(empty.body, '');
    const edited = first.workProjects.edit('board:one', { body: '# New body' }, 4);
    first.close();
    const second = new BoardStore(path);
    assert.equal(second.workProjects.find('board:one')!.body, '# New body', 'a second start keeps the edited body');
    assert.equal(second.workProjects.find('board:one')!.revision, edited.revision);
    second.close();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('project body: the page saves Markdown with its revision; a stale save is 409 with the current body; an observer is refused', async () => {
  const f = fixture();
  try {
    const project = await f.json(f.call('POST', '/api/work/projects', { title: 'Reading' }), 201);
    const saved = await f.json(f.call('PATCH', `/api/work/projects/${project.id}`, { body: BODY, expectedRevision: project.revision }));
    assert.equal(saved.project.body, BODY);
    assert.equal(saved.project.description, BODY, 'older builds read the same text');
    const stale = await f.json(f.call('PATCH', `/api/work/projects/${project.id}`, { body: 'Late', expectedRevision: project.revision }), 409);
    assert.equal(stale.code, 'PROJECT_STALE');
    assert.equal(stale.project.body, BODY);
    assert.equal((await f.json(f.call('PATCH', `/api/work/projects/${project.id}?observer=1`, { body: 'x', expectedRevision: saved.project.revision }), 403)).code, 'OBSERVER_READ_ONLY');
    const home = await f.json(f.call('GET', `/api/work/projects/${project.slug}/home`));
    assert.equal(home.project.body, BODY);
    // The old description field still writes the body.
    const legacy = await f.json(f.call('PATCH', `/api/work/projects/${project.id}`, { description: 'Short', expectedRevision: saved.project.revision }));
    assert.equal(legacy.project.body, 'Short');
  } finally { await f.close(); }
});

test('board_project: body replaces the Markdown body and rename the title, each with its revision; the slug stays', async () => {
  const f = fixture();
  try {
    const agent = randomUUID();
    const created = await f.json(f.tool('project', agent, { action: 'create', title: 'Quokkalab', body: '# Subject one', requestId: randomUUID() }));
    assert.equal(created.project.body, '# Subject one');
    const body = await f.json(f.tool('project', agent, { action: 'body', project: 'quokkalab', body: BODY, expectedRevision: created.project.revision }));
    assert.equal(body.project.body, BODY);
    assert.match(body.url, /\/projects\/quokkalab$/);
    assert.equal((await f.json(f.tool('project', agent, { action: 'body', project: 'quokkalab', body: 'late', expectedRevision: created.project.revision }), 409)).code, 'PROJECT_STALE');
    const renamed = await f.json(f.tool('project', agent, { action: 'rename', project: 'quokkalab', title: 'Quokka research', expectedRevision: body.project.revision }));
    assert.deepEqual([renamed.project.title, renamed.project.slug], ['Quokka research', 'quokkalab']);
    assert.equal((await f.json(f.tool('project', agent, { action: 'rename', project: 'quokkalab', title: 'Other', expectedRevision: body.project.revision }), 409)).code, 'PROJECT_STALE');
    const read = await f.json(f.tool('project', agent, { action: 'get', project: 'quokkalab' }));
    assert.deepEqual([read.project.title, read.project.body], ['Quokka research', BODY]);
    const actions = (projectTool.inputSchema.oneOf as { properties: { action: { const: string } } }[]).map(variant => variant.properties.action.const);
    assert.deepEqual(actions, ['list', 'get', 'create', 'describe', 'body', 'rename', 'add_task', 'task_state', 'link', 'unlink', 'plan', 'log', 'todo_obsolete', 'todo_restore', 'audit', 'home', 'relate', 'work_mode']);
    assert.equal((await f.tool('project', agent, { action: 'body', project: 'quokkalab', body: 'x', expectedRevision: 9 }, { logged: false })).status, 403, 'an unproven caller');
  } finally { await f.close(); }
});

test('item page: a local task and a to-do keep a Markdown body with a revision; a stale save is 409; titles rename; links are checked', async () => {
  const f = fixture();
  try {
    const task = await f.json(f.call('POST', '/api/tasks', { title: 'Sort the photo folder', body: 'Old body' }), 201);
    const page = await f.json(f.call('GET', `/api/work/items/${encodeURIComponent(task.id)}/page`));
    assert.deepEqual([page.kind, page.title, page.body, page.revision], ['local', 'Sort the photo folder', 'Old body', bodyRevision('Old body')]);
    const saved = await f.json(f.call('PATCH', `/api/work/items/${encodeURIComponent(task.id)}`, { body: BODY, expectedRevision: page.revision }));
    assert.equal(saved.body, BODY);
    assert.equal(f.store.tasks().find(t => t.id === task.id)!.body, BODY, 'stored on the local task');
    const stale = await f.json(f.call('PATCH', `/api/work/items/${encodeURIComponent(task.id)}`, { body: 'Late', expectedRevision: page.revision }), 409);
    assert.deepEqual([stale.code, stale.current.body, stale.current.revision], ['WORK_ITEM_STALE', BODY, bodyRevision(BODY)]);
    const renamed = await f.json(f.call('PATCH', `/api/work/items/${encodeURIComponent(task.id)}`, { title: 'Sort the photo backup', expectedTitle: 'Sort the photo folder' }));
    assert.equal(renamed.title, 'Sort the photo backup');
    assert.equal((await f.json(f.call('PATCH', `/api/work/items/${encodeURIComponent(task.id)}`, { title: 'X', expectedTitle: 'Sort the photo folder' }), 409)).code, 'WORK_ITEM_STALE');
    assert.equal((await f.json(f.call('PATCH', `/api/work/items/${encodeURIComponent(task.id)}`, { body: 'no revision' }), 400)).code, 'INVALID_INPUT');

    const todo = f.service.workBoard.write({ action: 'create', requestId: randomUUID(), title: 'Book a dentist appointment', due: null }, f.service.notes);
    const todoPage = await f.json(f.call('GET', `/api/work/items/${encodeURIComponent(todo.id)}/page`));
    assert.deepEqual([todoPage.kind, todoPage.body], ['todo', '']);
    const todoSaved = await f.json(f.call('PATCH', `/api/work/items/${encodeURIComponent(todo.id)}`, { body: '- call before 10\n- bring the card', expectedRevision: todoPage.revision, title: 'Book the dentist', expectedTitle: todo.title }));
    assert.deepEqual([todoSaved.title, todoSaved.body], ['Book the dentist', '- call before 10\n- bring the card']);
    assert.equal(f.service.workBoard.list().find(r => r.id === todo.id)!.title, 'Book the dentist', 'the to-do row is renamed');
    assert.equal((await f.json(f.call('PATCH', `/api/work/items/${encodeURIComponent(todo.id)}`, { body: 'x', expectedRevision: todoPage.revision }), 409)).code, 'WORK_ITEM_STALE');

    // Links: an absolute file path, a URL; the same link twice is the first; removing keeps nothing else.
    const file = join(f.root, 'notes.md'); writeFileSync(file, 'synthetic');
    const linked = await f.json(f.call('POST', `/api/work/items/${encodeURIComponent(task.id)}/links`, { kind: 'file', ref: file, requestId: randomUUID() }));
    assert.equal((await f.json(f.call('POST', `/api/work/items/${encodeURIComponent(task.id)}/links`, { kind: 'file', ref: file }))).linkId, linked.linkId);
    assert.equal((await f.json(f.call('POST', `/api/work/items/${encodeURIComponent(task.id)}/links`, { kind: 'file', ref: 'relative.md' }), 400)).code, 'PROJECT_LINK_PATH_RELATIVE');
    assert.equal((await f.json(f.call('POST', `/api/work/items/${encodeURIComponent(task.id)}/links`, { kind: 'page', ref: 'no-such-page' }), 404)).code, 'PAGE_NOT_FOUND');
    const withLinks = await f.json(f.call('GET', `/api/work/items/${encodeURIComponent(task.id)}/page`));
    assert.deepEqual(withLinks.files.map((item: { title: string; exists: boolean }) => [item.title, item.exists]), [['notes.md', true]]);
    await f.json(f.call('DELETE', `/api/work/items/${encodeURIComponent(task.id)}/links/${linked.linkId}`));
    assert.equal((await f.json(f.call('GET', `/api/work/items/${encodeURIComponent(task.id)}/page`))).files.length, 0);

    // Observer: every write is refused and nothing changes.
    for (const [method, path, body] of [['PATCH', `/api/work/items/${encodeURIComponent(task.id)}?observer=1`, { body: 'x', expectedRevision: bodyRevision(BODY) }],
      ['POST', `/api/work/items/${encodeURIComponent(task.id)}/links?observer=1`, { kind: 'url', ref: 'https://example.org' }]] as const)
      assert.equal((await f.json(f.call(method, path, body), 403)).code, 'OBSERVER_READ_ONLY');
    assert.equal(f.store.tasks().find(t => t.id === task.id)!.body, BODY);
    assert.equal((await f.json(f.call('GET', '/api/work/items/local%3Anone/page'), 404)).code, 'WORK_ITEM_NOT_FOUND');
  } finally { await f.close(); }
});

test('item page: a GitHub issue edit writes back through the issue writer; a live change is 409; a failed write is a 502 sync note', async () => {
  const f = fixture();
  try {
    const ticket = (await f.service.workspaceView.get()).tickets.find(t => t.source === 'github' && t.number !== null)!;
    let live = { title: ticket.title, body: ticket.body }, fail = false;
    const writes: unknown[] = [];
    f.service.github.editIssue = async (_id, check, change) => {
      if (fail) throw Error('GitHub write failed');
      if (!check(live)) return { status: 'stale', live };
      writes.push(change); live = { title: change.title ?? live.title, body: change.body ?? live.body };
      return { status: 'written', live };
    };
    const id = encodeURIComponent(ticket.id);
    const page = await f.json(f.call('GET', `/api/work/items/${id}/page`));
    assert.equal(page.kind, 'github');
    assert.equal(page.source.number, ticket.number);
    const saved = await f.json(f.call('PATCH', `/api/work/items/${id}`, { body: BODY, expectedRevision: page.revision }));
    assert.equal(saved.body, BODY);
    assert.deepEqual(writes, [{ body: BODY }]);
    live = { ...live, body: 'Edited on GitHub' };
    const stale = await f.json(f.call('PATCH', `/api/work/items/${id}`, { body: 'Mine', expectedRevision: saved.revision }), 409);
    assert.equal(stale.current.body, 'Edited on GitHub');
    fail = true;
    assert.equal((await f.json(f.call('PATCH', `/api/work/items/${id}`, { title: 'New', expectedTitle: ticket.title }), 502)).code, 'WORK_ITEM_SYNC_FAILED');
    assert.equal(writes.length, 1, 'nothing more was written');
  } finally { await f.close(); }
});

test('GitHub source: editIssue reads the live issue, writes only when the check passes, and keeps the answer in its cached read', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'board-gh-edit-'));
  try {
    const gh = new FakeGithub();
    const issue = gh.issue(7, 'open', 'Board lanes', 'Old body');
    const source = new GithubSource({ home: dir, dataDir: dir, demo: false, port: 1, config: { sessionRoots: [], github: { owner: gh.owner, repository: gh.repository } } } as never, gh.run);
    const ticket = (await source.get(true)).tickets.find(t => t.number === 7)!;
    const written = await source.editIssue(ticket.id, live => bodyRevision(live.body) === bodyRevision('Old body'), { body: BODY });
    assert.deepEqual(written, { status: 'written', live: { title: 'Board lanes', body: BODY } });
    assert.equal(issue.body, BODY);
    assert.equal((await source.forView()).tickets.find(t => t.number === 7)!.body, BODY, 'the cached read shows the new body');
    issue.body = 'Changed on GitHub';
    const stale = await source.editIssue(ticket.id, live => bodyRevision(live.body) === bodyRevision(BODY), { body: 'Mine' });
    assert.deepEqual(stale, { status: 'stale', live: { title: 'Board lanes', body: 'Changed on GitHub' } });
    assert.equal(issue.body, 'Changed on GitHub', 'a stale check writes nothing');
    gh.failWrites = true;
    await assert.rejects(source.editIssue(ticket.id, () => true, { title: 'Renamed' }));
    assert.equal(issue.title, 'Board lanes');
    assert.deepEqual(gh.writes().map(w => w.label), ['issue 7 body', 'issue 7 title']);
  } finally { await new Promise(resolve => setTimeout(resolve, 50)); await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 }); }
});

test('board_work_item: a proven caller reads, writes the body with its revision, and renames; an unproven one changes nothing', async () => {
  const f = fixture();
  try {
    const agent = randomUUID();
    const task = await f.json(f.call('POST', '/api/tasks', { title: 'Write the spec', body: '' }), 201);
    const read = await f.json(f.tool('work-item', agent, { action: 'get', item: task.id }));
    assert.equal(read.item.body, '');
    assert.match(read.url, new RegExp(`/work/item/${encodeURIComponent(task.id)}$`));
    const written = await f.json(f.tool('work-item', agent, { action: 'body', item: task.id, body: BODY, expectedRevision: read.item.revision }));
    assert.equal(written.item.body, BODY);
    assert.equal((await f.json(f.tool('work-item', agent, { action: 'body', item: task.id, body: 'late', expectedRevision: read.item.revision }), 409)).code, 'WORK_ITEM_STALE');
    const renamed = await f.json(f.tool('work-item', agent, { action: 'rename', item: task.id, title: 'Write the full spec', expectedTitle: 'Write the spec' }));
    assert.equal(renamed.item.title, 'Write the full spec');
    assert.equal((await f.tool('work-item', agent, { action: 'body', item: task.id, body: 'x', expectedRevision: bodyRevision(BODY) }, { logged: false })).status, 403);
    assert.equal((await f.tool('work-item', agent, { action: 'body', item: task.id, body: 'x', expectedRevision: bodyRevision(BODY) }, { query: '?observer=1' })).status, 403);
    assert.equal(f.store.tasks().find(t => t.id === task.id)!.body, BODY);
    assert.equal(workItemTool.name, 'board_work_item');
    assert.ok(INPUT_TOOL_NAMES.includes('board_work_item'));
  } finally { await f.close(); }
});

test('to-do body store: compare and set by revision', () => {
  const store = new WorkItemStore(new DatabaseSync(':memory:'));
  assert.equal(store.writeBody('todo:a', 'first', bodyRevision('')), 'first');
  assert.equal(store.writeBody('todo:a', 'second', bodyRevision('')), null);
  assert.equal(store.body('todo:a'), 'first');
});
