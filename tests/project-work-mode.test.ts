import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { WorkProjectError, WorkProjectsStore } from '../server/work-projects';
import { ProjectToolSchema, runProjectTool, type ProjectToolDeps } from '../server/project-tool';
import { projectTool } from '../scripts/project-tools.mjs';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { createApi } from '../server/app';

/* Chantier 3: the work mode A, B or C is stored once on the project, never per card. Synthetic fixtures only. */

const refused = (run: () => unknown) => assert.throws(run, (error: unknown) => error instanceof WorkProjectError && error.code === 'PROJECT_WORK_MODE_INVALID');

test('store: create with a mode, read it back, change it, clear it, refuse an unknown mode', () => {
  const store = new WorkProjectsStore(new DatabaseSync(':memory:'));
  const created = store.create('Sample garden', '', '', 'B');
  assert.equal(created.workMode, 'B');
  assert.equal(store.find(created.slug)!.workMode, 'B');
  assert.equal(store.snapshot().projects[0].workMode, 'B');
  const before = store.find(created.id)!;
  const changed = store.setWorkMode(created.slug, 'A');
  assert.equal(changed.workMode, 'A');
  assert.equal(changed.revision, before.revision, 'a mode change keeps the revision');
  assert.equal(changed.body, before.body);
  assert.equal(store.setWorkMode(created.id, null).workMode, null);
  refused(() => store.setWorkMode(created.id, 'D'));
  refused(() => store.create('Sample bad', '', '', 'D' as never));
  assert.equal(store.find(created.id)!.workMode, null, 'a refused mode changes nothing');
  assert.equal(store.create('Sample plain').workMode, null, 'no mode by default');
});

test('store: an older database without work_mode is migrated once, its rows read null', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE work_projects(id TEXT PRIMARY KEY,title TEXT NOT NULL,created_at TEXT NOT NULL,slug TEXT,description TEXT NOT NULL DEFAULT '',
    body TEXT,private INTEGER NOT NULL DEFAULT 0,revision INTEGER NOT NULL DEFAULT 1,updated_at TEXT,parent_id TEXT);
    CREATE UNIQUE INDEX work_projects_slug ON work_projects(slug);`);
  db.prepare("INSERT INTO work_projects(id,title,created_at,slug,description,body) VALUES('board:old','Sample old','2026-11-01T00:00:00.000Z','sample-old','Old text','Old text')").run();
  const store = new WorkProjectsStore(db);
  const old = store.find('sample-old')!;
  assert.deepEqual([old.title, old.body, old.revision, old.workMode], ['Sample old', 'Old text', 1, null]);
  assert.ok((db.prepare('PRAGMA table_info(work_projects)').all() as { name: string }[]).some(column => column.name === 'work_mode'));
  new WorkProjectsStore(db);
  assert.equal(store.setWorkMode('sample-old', 'C').workMode, 'C');
  assert.equal(new WorkProjectsStore(db).find('sample-old')!.workMode, 'C', 'a second start keeps the value');
});

test('createOnce: the same request with a mode returns the same project; another mode under it is a conflict', () => {
  const store = new WorkProjectsStore(new DatabaseSync(':memory:'));
  const id = randomUUID();
  const first = store.createOnce(id, 'Sample run', '', undefined, 'B');
  assert.equal(store.createOnce(id, 'Sample run', '', undefined, 'B').id, first.id);
  assert.throws(() => store.createOnce(id, 'Sample run', '', undefined, 'C'), (error: unknown) => error instanceof WorkProjectError && error.code === 'PROJECT_REQUEST_CONFLICT');
  // Without a mode, the fingerprint is the one older builds wrote.
  const plain = randomUUID();
  const made = store.createOnce(plain, 'Sample plain', '');
  assert.equal(store.createOnce(plain, 'Sample plain', '', undefined, null).id, made.id);
});

test('board_project: create with workMode, work_mode sets and clears it, an unknown mode is refused', () => {
  const projects = new WorkProjectsStore(new DatabaseSync(':memory:'));
  const deps = {
    projects, sources: () => ({ tasks: () => [], todos: () => [], page: () => null }), link: () => null, origin: 'http://127.0.0.1:5176',
    plans: { get: () => ({ projectGoal: null, goal: null, now: null, milestones: [] }) }, planView: () => ({}), agentName: () => 'Sample agent',
    todos: { all: () => [], markObsolete: () => { throw Error('unused'); }, restoreObsolete: () => { throw Error('unused'); } },
  } as unknown as ProjectToolDeps;
  const run = (input: unknown) => runProjectTool(input, 'agent:sample', deps) as { project: { slug: string; workMode: string | null } };
  const created = run({ action: 'create', title: 'Sample tool', workMode: 'B', requestId: randomUUID() });
  assert.equal(created.project.workMode, 'B');
  assert.equal(run({ action: 'work_mode', project: created.project.slug, workMode: 'A' }).project.workMode, 'A');
  assert.equal(run({ action: 'work_mode', project: created.project.slug, workMode: null }).project.workMode, null);
  assert.equal(ProjectToolSchema.safeParse({ action: 'work_mode', project: 'sample-tool', workMode: 'D' }).success, false);
  assert.equal(ProjectToolSchema.safeParse({ action: 'create', title: 'Sample', workMode: 'D', requestId: randomUUID() }).success, false);
  const listed = runProjectTool({ action: 'list' }, 'agent:sample', deps) as { projects: { workMode: string | null }[] };
  assert.deepEqual(listed.projects.map(item => item.workMode), [null]);
  // The MCP input schema lists the same action and values.
  const variant = (projectTool.inputSchema.oneOf as { properties: Record<string, { const?: string; enum?: unknown[] }> }[])
    .find(item => item.properties.action.const === 'work_mode')!;
  assert.deepEqual(variant.properties.workMode.enum, ['A', 'B', 'C', null]);
});

test('API: POST and PATCH take workMode without a revision; observer and unknown values are refused', async () => {
  const store = new BoardStore(':memory:');
  const service = new BoardService({ config: { sessionRoots: [] }, dataDir: '/unused', home: '/unused', demo: true, port: 47831 }, store);
  const app = createApi(service);
  const headers = { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:5176', 'X-Master-Board-Action': 'local' };
  const call = (method: string, path: string, body: unknown) => app.request(path, { method, headers, body: JSON.stringify(body) });
  try {
    const created = await call('POST', '/api/work/projects', { title: 'Sample api', workMode: 'B' });
    assert.equal(created.status, 201);
    const project = await created.json();
    assert.equal(project.workMode, 'B');
    const path = `/api/work/projects/${encodeURIComponent(project.id)}`;
    const patched = await call('PATCH', path, { workMode: 'A' });
    assert.equal(patched.status, 200);
    const body = await patched.json();
    assert.deepEqual([body.project.workMode, body.project.revision], ['A', project.revision]);
    assert.equal((await (await call('PATCH', path, { workMode: null })).json()).project.workMode, null);
    assert.equal((await call('PATCH', path, { workMode: 'D' })).status, 400);
    assert.equal((await call('POST', '/api/work/projects', { title: 'Sample bad', workMode: 'D' })).status, 400);
    assert.equal((await call('PATCH', `${path}?observer=1`, { workMode: 'C' })).status, 403);
    assert.equal(store.workProjects.find(project.id)!.workMode, null);
    const home = await (await app.request(`${path}/home`, { headers })).json();
    assert.equal(home.project.workMode, null);
  } finally { store.close(); }
});
