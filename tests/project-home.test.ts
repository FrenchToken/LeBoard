import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { createApi } from '../server/app';
import { projectSlug } from '../shared/work-projects';
import { parisDayOf, addDays } from '../shared/work-board';
import { projectTool } from '../scripts/project-tools.mjs';
import { ACCUEIL_EMPTY_NEXT } from '../server/project-tool';
import { INPUT_TOOL_NAMES } from '../scripts/install-input-tools.mjs';

const ORIGIN = 'http://127.0.0.1:47831';
/** #365: add_task needs an owner, why and doneWhen; his task also needs origin. */
const HIS_TASK = { owner: 'owner', why: 'A sample reason.', doneWhen: 'The sample check passes.', origin: { by: 'Owner', at: '2026-11-17' } };
const browser = { Origin: ORIGIN, 'X-Master-Board-Action': 'local', 'Content-Type': 'application/json' };
const page = { project: 'none', purpose: 'explain', origin: 'work', reason: 'asked', answers: 'What does a synthetic launch need?', html: '<!doctype html><html><body><h1>Launch notes</h1></body></html>' };

/** A temp HOME and database. The demo runtime starts no provider; nothing touches ~/.claude, ~/.codex or the real Board. */
function fixture({ demo = true, todoLabels }: { demo?: boolean; todoLabels?: string[] } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'project-home-'));
  mkdirSync(join(root, 'learning'), { recursive: true });
  const store = new BoardStore(join(root, 'board.sqlite'));
  // demo: false has no demo cards, so a test card is the only card on Today. Agents and the Reader stay off; GitHub is stubbed.
  const service = new BoardService({ home: root, dataDir: root, port: 47831, demo, config: { sessionRoots: [], ...(todoLabels ? { todoLabels } : {}), personal: { learningRoot: join(root, 'learning'), ...(demo ? {} : { agentsEnabled: false, reader: { enabled: false } }) } } }, store);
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

test('slugs: accents stripped, symbols to dashes, a clash takes -2', () => {
  assert.equal(projectSlug('Défense'), 'defense');
  assert.equal(projectSlug('Launch review!'), 'launch-review');
  assert.equal(projectSlug('Launch review', new Set(['launch-review'])), 'launch-review-2');
  assert.equal(projectSlug('Launch review', new Set(['launch-review', 'launch-review-2'])), 'launch-review-3');
  assert.equal(projectSlug('!!!'), 'project');
});

test('migration: old project rows gain a unique slug and defaults, once, and keep their id, title and date', () => {
  const root = mkdtempSync(join(tmpdir(), 'project-migration-'));
  try {
    const path = join(root, 'board.sqlite');
    const old = new DatabaseSync(path);
    old.exec('CREATE TABLE work_projects(id TEXT PRIMARY KEY,title TEXT NOT NULL,created_at TEXT NOT NULL)');
    old.prepare('INSERT INTO work_projects VALUES(?,?,?)').run('board:one', 'Équipe café', '2026-11-01T10:00:00.000Z');
    old.prepare('INSERT INTO work_projects VALUES(?,?,?)').run('board:two', 'Launch review', '2026-11-02T10:00:00.000Z');
    old.prepare('INSERT INTO work_projects VALUES(?,?,?)').run('board:three', 'Launch Review', '2026-11-03T10:00:00.000Z');
    old.close();
    const first = new BoardStore(path);
    const projects = first.workProjects.snapshot().projects;
    assert.deepEqual(projects.map(p => [p.id, p.title, p.createdAt, p.slug, p.description, p.private, p.revision, p.updatedAt]), [
      ['board:one', 'Équipe café', '2026-11-01T10:00:00.000Z', 'equipe-cafe', '', false, 1, null],
      ['board:two', 'Launch review', '2026-11-02T10:00:00.000Z', 'launch-review', '', false, 1, null],
      ['board:three', 'Launch Review', '2026-11-03T10:00:00.000Z', 'launch-review-2', '', false, 1, null],
    ]);
    first.close();
    const second = new BoardStore(path);
    assert.deepEqual(second.workProjects.snapshot().projects, projects, 'a second start changes nothing');
    assert.throws(() => second.db.prepare("UPDATE work_projects SET slug='equipe-cafe' WHERE id='board:two'").run(), /UNIQUE/);
    second.close();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('HTTP: counts and the home read both task stores; edits need the revision; links are idempotent and checked', async () => {
  const f = fixture();
  try {
    const project = await f.json(f.call('POST', '/api/work/projects', { title: 'Launch review' }), 201);
    assert.equal(project.slug, 'launch-review');
    const today = parisDayOf(new Date()), yesterday = addDays(today, -1), later = addDays(today, 5);
    // Store 1: a local task (Board, List). Store 2: To-dos rows with this projectId.
    await f.json(f.call('POST', '/api/tasks', { title: 'Book the room', localProjectId: project.id, due: yesterday }), 201);
    for (const [title, due] of [['Draft the agenda', today], ['Send the invite', later], ['Pick a date', null]] as const)
      await f.json(f.call('POST', '/api/work-board/todos', { action: 'create', requestId: randomUUID(), title, due, projectId: project.id }));
    await f.json(f.call('POST', '/api/work-board/todos', { action: 'create', requestId: randomUUID(), title: 'Another project', due: today, projectId: null }));

    const list = await f.json(f.call('GET', '/api/work/projects'));
    const listed = list.projects.find((p: { id: string }) => p.id === project.id);
    assert.deepEqual(listed.counts, { tasks: 4, open: 4, dueToday: 1, late: 1, pages: 0, files: 0 });
    assert.equal(listed.description, ''); assert.equal(listed.private, false); assert.equal(listed.revision, 1);

    for (const ref of ['launch-review', encodeURIComponent(project.id)]) {
      const home = await f.json(f.call('GET', `/api/work/projects/${ref}/home`));
      assert.equal(home.project.id, project.id);
      assert.deepEqual(home.tasks.map((t: { kind: string; title: string }) => [t.kind, t.title]),
        [['task', 'Book the room'], ['todo', 'Draft the agenda'], ['todo', 'Send the invite'], ['todo', 'Pick a date']]);
      assert.deepEqual([home.pages, home.files, home.urls], [[], [], []]);
    }
    const missing = await f.json(f.call('GET', '/api/work/projects/no-such-project/home'), 404);
    assert.equal(missing.code, 'PROJECT_NOT_FOUND');

    // Edits: the revision is required and checked; a rename keeps the slug.
    assert.equal((await f.json(f.call('PATCH', `/api/work/projects/${encodeURIComponent(project.id)}`, { description: 'x' }), 400)).code, 'PROJECT_REVISION_REQUIRED');
    const edited = await f.json(f.call('PATCH', `/api/work/projects/${encodeURIComponent(project.id)}`, { title: 'Launch review 2027', description: 'Done when the room is booked.', expectedRevision: 1 }));
    assert.deepEqual([edited.project.title, edited.project.slug, edited.project.revision, edited.project.description], ['Launch review 2027', 'launch-review', 2, 'Done when the room is booked.']);
    const stale = await f.json(f.call('PATCH', `/api/work/projects/${encodeURIComponent(project.id)}`, { description: 'Old text', expectedRevision: 1 }), 409);
    assert.equal(stale.code, 'PROJECT_STALE'); assert.equal(stale.revision, 2); assert.equal(stale.project.description, 'Done when the room is booked.');
    assert.deepEqual(await f.json(f.call('PATCH', `/api/work/projects/${encodeURIComponent(project.id)}`, { hidden: true })), f.store.workProjects.snapshot(), '{hidden} alone keeps its old answer');
    assert.equal((await f.call('PATCH', '/api/work/projects/board%3Amissing', { title: 'x', expectedRevision: 1 })).status, 404);

    // Links.
    const pageReceipt = await f.json(f.publish({ title: 'Launch checklist explained' }));
    const linkPath = `/api/work/projects/${encodeURIComponent(project.id)}/links`;
    const first = await f.json(f.call('POST', linkPath, { kind: 'page', ref: pageReceipt.id, requestId: randomUUID() }));
    assert.equal(first.title, 'Launch checklist explained'); assert.equal(first.addedBy, 'owner');
    const again = await f.json(f.call('POST', linkPath, { kind: 'page', ref: pageReceipt.id, title: 'Other words', requestId: randomUUID() }));
    assert.deepEqual(again, first, 'the same project, kind and ref returns the first link');
    assert.equal((await f.json(f.call('POST', linkPath, { kind: 'page', ref: 'no-such-page', requestId: randomUUID() }), 404)).code, 'PAGE_NOT_FOUND');
    assert.equal((await f.json(f.call('POST', linkPath, { kind: 'file', ref: 'notes/plan.md', requestId: randomUUID() }), 400)).code, 'PROJECT_LINK_PATH_RELATIVE');
    assert.equal((await f.json(f.call('POST', linkPath, { kind: 'url', ref: 'file:///etc/hosts', requestId: randomUUID() }), 400)).code, 'PROJECT_LINK_INVALID');
    const present = join(f.root, 'plan.md'); writeFileSync(present, 'synthetic');
    const file = await f.json(f.call('POST', linkPath, { kind: 'file', ref: present, requestId: randomUUID() }));
    assert.equal(file.title, 'plan.md');
    await f.json(f.call('POST', linkPath, { kind: 'file', ref: join(f.root, 'gone.md'), requestId: randomUUID() }));
    const url = await f.json(f.call('POST', linkPath, { kind: 'url', ref: 'https://example.com/venue', title: 'Venue', requestId: randomUUID() }));
    const home = await f.json(f.call('GET', '/api/work/projects/launch-review/home'));
    assert.deepEqual(home.pages.map((p: { id: string; read: boolean | null }) => [p.id, p.read]), [[pageReceipt.id, false]]);
    assert.ok(!JSON.stringify(home).includes('<h1>'), 'never a page body');
    assert.deepEqual(home.files.map((x: { title: string; exists: boolean }) => [x.title, x.exists]), [['plan.md', true], ['gone.md', false]]);
    assert.deepEqual(home.urls.map((x: { url: string; title: string }) => [x.url, x.title]), [['https://example.com/venue', 'Venue']]);
    const counted = (await f.json(f.call('GET', '/api/work/projects'))).projects.find((p: { id: string }) => p.id === project.id).counts;
    assert.deepEqual([counted.pages, counted.files], [1, 2]);

    // Removing a link keeps the page in Library.
    assert.deepEqual(await f.json(f.call('DELETE', `${linkPath}/${first.linkId}`, {})), { removed: first.linkId });
    assert.equal((await f.json(f.call('DELETE', `${linkPath}/${first.linkId}`, {}), 404)).code, 'PROJECT_LINK_NOT_FOUND');
    assert.equal((await f.json(f.call('GET', `/api/pages/${pageReceipt.id}`))).id, pageReceipt.id);
    assert.ok((await f.json(f.call('GET', '/api/catalogue'))).entries.some((e: { key: string }) => e.key === `page:${pageReceipt.id}`));
    assert.equal(url.kind, 'url');
  } finally { await f.close(); }
});

test('HTTP: every new write refuses an observer and a foreign origin, and changes nothing', async () => {
  const f = fixture();
  try {
    const project = await f.json(f.call('POST', '/api/work/projects', { title: 'Launch review' }), 201);
    const link = f.store.workProjects.addLink(project.id, { kind: 'url', ref: 'https://example.com/' }, 'owner');
    const id = encodeURIComponent(project.id);
    const writes: [string, string, unknown][] = [
      ['PATCH', `/api/work/projects/${id}`, { description: 'x', expectedRevision: 1 }],
      ['POST', `/api/work/projects/${id}/links`, { kind: 'url', ref: 'https://example.org/', requestId: randomUUID() }],
      ['DELETE', `/api/work/projects/${id}/links/${link.linkId}`, {}],
    ];
    const before = JSON.stringify([f.store.workProjects.snapshot(), f.store.workProjects.links()]);
    for (const [method, path, body] of writes) {
      assert.equal((await f.call(method, `${path}?observer=1`, body)).status, 403, `${method} ${path} ?observer=1`);
      assert.equal((await f.call(method, path, body, { ...browser, cookie: 'mb_observer=1' })).status, 403, `${method} ${path} observer cookie`);
      assert.equal((await f.call(method, path, body, { ...browser, Origin: 'https://example.invalid' })).status, 403, `${method} ${path} foreign origin`);
      assert.equal((await f.call(method, path, body, { 'Content-Type': 'application/json' })).status, 403, `${method} ${path} no origin`);
    }
    assert.equal(JSON.stringify([f.store.workProjects.snapshot(), f.store.workProjects.links()]), before);
  } finally { await f.close(); }
});

test('Library: publish with localProject links the page; the catalogue filters by project and rows name it; the reader links back', async () => {
  const f = fixture();
  try {
    const project = await f.json(f.call('POST', '/api/work/projects', { title: 'Launch review' }), 201);
    const unknown = await f.publish({ title: 'Never published', localProject: 'no-such-project' });
    assert.equal(unknown.status, 404);
    assert.equal(f.service.pages.list().length, 0, 'an unknown project publishes nothing');
    const receipt = await f.json(f.publish({ title: 'Launch checklist explained', localProject: 'launch-review' }));
    assert.equal(receipt.localProject.id, project.id);
    assert.match(receipt.localProject.url, /\/projects\/launch-review$/);
    const again = await f.json(f.publish({ id: receipt.id, title: 'Launch checklist explained', localProject: project.id, html: '<!doctype html><html><body><h1>v2</h1></body></html>' }));
    assert.equal(again.localProject.linkId, receipt.localProject.linkId, 'linking again is a no-op');
    assert.equal(f.store.workProjects.links(project.id).length, 1);
    assert.equal(f.store.workProjects.links(project.id)[0].addedBy, 'claude:synthetic-writer');
    const other = await f.json(f.publish({ title: 'Unrelated page' }));

    const ref = { id: project.id, slug: 'launch-review', title: 'Launch review', private: false };
    const all = (await f.json(f.call('GET', '/api/catalogue'))).entries;
    assert.deepEqual(all.find((e: { id: string }) => e.id === receipt.id).localProjects, [ref]);
    assert.deepEqual(all.find((e: { id: string }) => e.id === other.id).localProjects, []);
    for (const query of [project.id, 'launch-review']) {
      const filtered = (await f.json(f.call('GET', `/api/catalogue?localProject=${encodeURIComponent(query)}`))).entries;
      assert.deepEqual(filtered.map((e: { id: string }) => e.id), [receipt.id]);
    }
    assert.deepEqual((await f.json(f.call('GET', '/api/catalogue?localProject=nothing'))).entries, []);
    assert.deepEqual((await f.json(f.call('GET', `/api/pages/${receipt.id}`))).localProjects, [ref]);
    assert.deepEqual((await f.json(f.call('GET', `/api/pages/${other.id}`))).localProjects, []);
  } finally { await f.close(); }
});

test('private: Today masks the project rows and marks its linked pages private; its home still shows the name', async () => {
  const f = fixture();
  try {
    const project = await f.json(f.call('POST', '/api/work/projects', { title: 'Launch review' }), 201);
    const today = parisDayOf(new Date());
    await f.json(f.call('POST', '/api/work-board/todos', { action: 'create', requestId: randomUUID(), title: 'Draft the agenda', due: today, projectId: project.id }));
    await f.json(f.call('POST', '/api/work-board/todos', { action: 'create', requestId: randomUUID(), title: 'Water the plants', due: today }));
    const receipt = await f.json(f.publish({ title: 'Launch checklist explained', localProject: project.id }));
    const titles = async () => (await f.service.today.snapshot()).workBoard!.due.map(row => row.title).sort();
    assert.deepEqual(await titles(), ['Draft the agenda', 'Water the plants']);
    await f.json(f.call('PATCH', `/api/work/projects/${encodeURIComponent(project.id)}`, { private: true, expectedRevision: 1 }));
    assert.deepEqual(await titles(), ['Private project', 'Water the plants']);
    const snapshot = await f.service.today.snapshot();
    assert.ok(!JSON.stringify(snapshot.workBoard).includes('Draft the agenda'));
    const change = snapshot.sinceLastVisit.find(change => change.id === `page:page:${receipt.id}`);
    assert.equal(change?.private, true, 'the linked page is private on Today');
    const entry = (await f.json(f.call('GET', '/api/catalogue'))).entries.find((e: { id: string }) => e.id === receipt.id);
    assert.equal(entry.localProjects[0].private, true);
    const home = await f.json(f.call('GET', '/api/work/projects/launch-review/home'));
    assert.equal(home.project.title, 'Launch review'); assert.equal(home.project.private, true);
    assert.equal(home.tasks[0].title, 'Draft the agenda');
  } finally { await f.close(); }
});

test('private: a card that names a page of a private project is masked in now, doneToday and the Work lists, before and after its answer (Sol P1)', async () => {
  const f = fixture({ demo: false });
  try {
    const project = await f.json(f.call('POST', '/api/work/projects', { title: 'Launch review' }), 201);
    const receipt = await f.json(f.publish({ title: 'Launch checklist explained', localProject: project.id }));
    const parent = randomUUID();
    const caller = { sessionId: `claude:${parent}`, parent, toolUseId: 'toolu_private_card', attribution: 'confirmed-transcript' as const };
    const card = f.service.attention.ask(caller, { requestId: randomUUID(), question: 'Which room should we book?', context: `See /artifacts/${receipt.id}` });
    const workTexts = async () => JSON.stringify((await f.json(f.call('GET', '/api/work-board'))).rows);
    // Public project: the card shows as usual.
    let today = await f.service.today.snapshot();
    assert.equal(today.now.items.find(item => item.request.id === card.id)?.private, false);
    assert.match(await workTexts(), /Which room should we book/);

    await f.json(f.call('PATCH', `/api/work/projects/${encodeURIComponent(project.id)}`, { private: true, expectedRevision: 1 }));
    today = await f.service.today.snapshot();
    assert.equal(today.now.items.find(item => item.request.id === card.id)?.private, true, 'now: masked before the answer');
    assert.doesNotMatch(await workTexts(), /Which room should we book/, 'Work lists: hidden before the answer');

    f.service.attention.answer(card.id, { requestId: randomUUID(), revision: card.revision, contentHash: card.contentHash, route: 'tool-response', text: 'The small room.' });
    today = await f.service.today.snapshot();
    assert.equal(today.doneToday.find(item => item.request.id === card.id)?.private, true, 'doneToday: masked after the answer');
    assert.doesNotMatch(await workTexts(), /Which room should we book/, 'Work lists: hidden after the answer');
  } finally { await f.close(); }
});

test('board_project: a proven caller lists, creates, describes, adds a dated to-do and links; it can never complete a to-do', async () => {
  const f = fixture();
  try {
    const agent = randomUUID();
    const created = await f.json(f.tool(agent, { action: 'create', title: 'Launch review', description: 'Done when the room is booked.', requestId: '00000000-0000-4000-8000-000000000001' }));
    assert.equal(created.project.slug, 'launch-review');
    const replay = await f.json(f.tool(agent, { action: 'create', title: 'Launch review', description: 'Done when the room is booked.', requestId: '00000000-0000-4000-8000-000000000001' }));
    assert.equal(replay.project.id, created.project.id, 'the same requestId returns the same project');
    assert.equal(f.store.workProjects.snapshot().projects.length, 1);
    assert.equal((await f.json(f.tool(agent, { action: 'create', title: 'Other', requestId: '00000000-0000-4000-8000-000000000001' }), 409)).code, 'PROJECT_REQUEST_CONFLICT');

    const due = addDays(parisDayOf(new Date()), 3);
    const added = await f.json(f.tool(agent, { action: 'add_task', ...HIS_TASK, project: 'launch-review', title: 'Book the room', due, requestId: randomUUID() }));
    assert.equal(added.task.kind, 'todo'); assert.equal(added.task.due, due);
    const row = f.service.workBoard.list().find(r => r.id === added.task.id)!;
    assert.equal(row.projectId, created.project.id); assert.equal(row.kind, 'todo'); assert.equal(row.owner, null);
    await f.json(f.tool(agent, { action: 'add_task', ...HIS_TASK, project: created.project.id, title: 'Draft agenda', due: `${due}T09:30:00+01:00`, requestId: randomUUID() }));
    assert.equal((await f.json(f.tool(agent, { action: 'add_task', ...HIS_TASK, project: 'launch-review', title: 'Bad', due: '2026-02-31', requestId: randomUUID() }), 400)).code, 'INVALID_INPUT');
    for (const action of ['complete', 'update', 'tick'])
      assert.equal((await f.tool(agent, { action, project: 'launch-review', id: added.task.id, state: 'done', requestId: randomUUID() })).status, 400, action);
    assert.equal(f.service.workBoard.list().find(r => r.id === added.task.id)!.state, 'todo', 'the agent cannot complete his to-do');
    const actions = (projectTool.inputSchema.oneOf as { properties: { action: { const: string } } }[]).map(variant => variant.properties.action.const);
    assert.deepEqual(actions, ['list', 'get', 'create', 'describe', 'body', 'rename', 'add_task', 'task_state', 'link', 'unlink', 'plan', 'log', 'todo_obsolete', 'todo_restore', 'audit', 'home', 'relate', 'work_mode']);

    const listed = await f.json(f.tool(agent, { action: 'list' }));
    assert.deepEqual(listed.projects.map((p: { slug: string; counts: { tasks: number } }) => [p.slug, p.counts.tasks]), [['launch-review', 2]]);
    const described = await f.json(f.tool(agent, { action: 'describe', project: 'launch-review', description: 'New text.', expectedRevision: 1 }));
    assert.equal(described.project.revision, 2);
    assert.equal((await f.json(f.tool(agent, { action: 'describe', project: 'launch-review', description: 'Late text.', expectedRevision: 1 }), 409)).code, 'PROJECT_STALE');

    const missing = await f.json(f.tool(agent, { action: 'get', project: 'nothing-here' }), 404);
    assert.equal(missing.code, 'PROJECT_NOT_FOUND'); assert.deepEqual(missing.available, ['launch-review']); assert.match(missing.hint, /launch-review/);

    const pageReceipt = await f.json(f.publish({ title: 'Launch checklist explained' }));
    const linked = await f.json(f.tool(agent, { action: 'link', project: 'launch-review', kind: 'page', ref: pageReceipt.id, requestId: randomUUID() }));
    assert.equal(linked.link.addedBy, `claude:${agent}`);
    assert.equal((await f.json(f.tool(agent, { action: 'link', project: 'launch-review', kind: 'page', ref: 'no-such-page', requestId: randomUUID() }), 404)).code, 'PAGE_NOT_FOUND');
    assert.equal((await f.json(f.tool(agent, { action: 'link', project: 'launch-review', kind: 'file', ref: './relative.md', requestId: randomUUID() }), 400)).code, 'PROJECT_LINK_PATH_RELATIVE');
    const home = await f.json(f.tool(agent, { action: 'get', project: 'launch-review' }));
    assert.deepEqual([home.tasks.length, home.pages.length, home.project.description], [2, 1, 'New text.']);
    assert.deepEqual(await f.json(f.tool(agent, { action: 'unlink', project: 'launch-review', linkId: linked.link.linkId })), { removed: linked.link.linkId });
  } finally { await f.close(); }
});

test('board_project todo_obsolete (#287): a reason is required; the to-do leaves every open and late count; he and the agent can restore it', async () => {
  const f = fixture({ demo: false });
  try {
    const agent = randomUUID();
    const project = (await f.json(f.tool(agent, { action: 'create', title: 'Field study', requestId: randomUUID() }))).project;
    const other = (await f.json(f.tool(agent, { action: 'create', title: 'Garden plan', requestId: randomUUID() }))).project;
    const today = parisDayOf(new Date());
    const add = async (projectRef: string, title: string, due: string | null) =>
      (await f.json(f.tool(agent, { action: 'add_task', ...HIS_TASK, project: projectRef, title, due, requestId: randomUUID() }))).task.id as string;
    const late = await add('field-study', 'Compare two candidate models', addDays(today, -3));
    const open = await add('field-study', 'Write the weekly summary', addDays(today, 2));
    const elsewhere = await add('garden-plan', 'Order the seeds', addDays(today, -1));
    const counts = async () => (await f.json(f.tool(agent, { action: 'list' }))).projects.find((p: { slug: string }) => p.slug === 'field-study').counts;
    assert.deepEqual([(await counts()).open, (await counts()).late], [2, 1]);

    // The reason is required, 1 to 300 characters, and nothing changes on a refusal.
    for (const reason of [undefined, '', '   ', 'x'.repeat(301)]) {
      const response = await f.json(f.tool(agent, { action: 'todo_obsolete', project: 'field-study', todo: late, ...(reason === undefined ? {} : { reason }) }), 400);
      assert.equal(response.code, 'INVALID_INPUT', String(reason?.length));
    }
    // An unknown id, a to-do of another project and a local task are refused with his open to-dos to pick from.
    for (const todo of ['todo:no-such-row', elsewhere, 'local:1']) {
      const missing = await f.json(f.tool(agent, { action: 'todo_obsolete', project: 'field-study', todo, reason: 'Not needed.' }), 404);
      assert.equal(missing.code, 'PROJECT_TODO_NOT_FOUND');
      assert.deepEqual(missing.todos.map((row: { id: string }) => row.id).sort(), [late, open].sort());
      assert.match(missing.hint, /todo/);
    }
    assert.equal(f.service.workBoard.obsoleteRows().length, 0);

    const reason = 'The model was chosen on 12 Nov; this comparison is no longer needed.';
    const marked = await f.json(f.tool(agent, { action: 'todo_obsolete', project: project.id, todo: late, reason: `  ${reason} ` }));
    assert.equal(marked.todo.id, late);
    assert.equal(marked.todo.obsolete.reason, reason);
    assert.equal(marked.todo.obsolete.by, `claude:${agent}`);
    assert.equal(marked.todo.obsolete.name, 'Agent');
    assert.match(marked.url, /\/projects\/field-study$/);
    assert.equal(f.service.workBoard.list().find(row => row.id === late), undefined, 'the row is out of the live list');
    assert.equal(f.service.workBoard.all().find(row => row.id === late)!.state, 'todo', 'it is not ticked');

    // Not in open or late anywhere: board_project list, the project home, the Work board and Today.
    assert.deepEqual([(await counts()).open, (await counts()).late, (await counts()).tasks], [1, 0, 1]);
    const projects = await f.json(f.call('GET', '/api/work/projects'));
    assert.equal(projects.projects.find((p: { id: string }) => p.id === project.id).counts.late, 0);
    const home = await f.json(f.call('GET', `/api/work/projects/${encodeURIComponent(project.id)}/home`));
    assert.deepEqual(home.tasks.map((task: { id: string }) => task.id), [open]);
    assert.deepEqual(home.obsolete.map((row: { id: string; reason: string; by: string }) => [row.id, row.reason, row.by]), [[late, reason, `claude:${agent}`]]);
    const got = await f.json(f.tool(agent, { action: 'get', project: 'field-study' }));
    assert.deepEqual([got.tasks.length, got.obsolete.length], [1, 1]);
    const work = await f.json(f.call('GET', '/api/work-board'));
    assert.equal(work.rows.some((row: { id: string }) => row.id === late), false);
    assert.equal(work.counts.late, 1, 'only the other project\'s late to-do');
    assert.doesNotMatch(JSON.stringify(await f.service.today.snapshot()), /Compare two candidate models/);

    // A ticked to-do cannot be obsolete.
    const row = f.service.workBoard.list().find(r => r.id === open)!;
    await f.json(f.call('POST', '/api/work-board/todos', { action: 'update', requestId: randomUUID(), id: open, expectedRevision: row.revision, state: 'done' }));
    assert.equal((await f.json(f.tool(agent, { action: 'todo_obsolete', project: 'field-study', todo: open, reason: 'Not needed.' }), 409)).code, 'PROJECT_TODO_DONE');

    // His Restore (the page's write path): an observer is refused; a stale revision is refused; then the row is back.
    assert.equal((await f.call('POST', '/api/work-board/todos?observer=1', { action: 'restore', requestId: randomUUID(), id: late, expectedRevision: home.obsolete[0].revision })).status, 403);
    assert.equal((await f.json(f.call('POST', '/api/work-board/todos', { action: 'restore', requestId: randomUUID(), id: late, expectedRevision: 1 }), 409)).code, 'WORK_BOARD_STALE');
    const restored = await f.json(f.call('POST', '/api/work-board/todos', { action: 'restore', requestId: randomUUID(), id: late, expectedRevision: home.obsolete[0].revision }));
    assert.equal(restored.obsolete, undefined);
    assert.equal((await counts()).late, 1, 'late again');

    // The agent's todo_restore does the same.
    await f.json(f.tool(agent, { action: 'todo_obsolete', project: 'field-study', todo: late, reason }));
    const back = await f.json(f.tool(agent, { action: 'todo_restore', project: 'field-study', todo: late }));
    assert.equal(back.todo.obsolete, null);
    assert.equal((await counts()).late, 1);
    assert.equal(other.slug, 'garden-plan');
  } finally { await f.close(); }
});

test('#336 row menu: his postpone and close go through the To-dos write path with a revision; board_project get returns reasons and history', async () => {
  const f = fixture({ demo: false });
  try {
    const agent = randomUUID();
    const project = (await f.json(f.tool(agent, { action: 'create', title: 'Field study', requestId: randomUUID() }))).project;
    const today = parisDayOf(new Date());
    const add = async (title: string, due: string | null) =>
      (await f.json(f.tool(agent, { action: 'add_task', ...HIS_TASK, project: 'field-study', title, due, requestId: randomUUID() }))).task.id as string;
    const late = await add('Compare two sample quotes', addDays(today, -3));
    const other = await add('Call the sample lab', addDays(today, -2));
    const revision = (id: string) => f.service.workBoard.all().find(row => row.id === id)!.revision;
    const write = (input: Record<string, unknown>, query = '') => f.call('POST', `/api/work-board/todos${query}`, { requestId: randomUUID(), ...input });
    const next = addDays(today, 7);

    // An observer is refused and nothing changes.
    assert.equal((await write({ action: 'postpone', id: late, expectedRevision: revision(late), to: next, reason: 'After the review' }, '?observer=1')).status, 403);
    assert.equal((await write({ action: 'close', id: other, expectedRevision: revision(other) }, '?observer=1')).status, 403);
    assert.equal(f.service.workBoard.all().find(row => row.id === late)!.due, addDays(today, -3));
    // A stale revision is refused.
    assert.equal((await f.json(write({ action: 'postpone', id: late, expectedRevision: revision(late) + 5, to: next }), 409)).code, 'WORK_BOARD_STALE');

    const moved = await f.json(write({ action: 'postpone', id: late, expectedRevision: revision(late), to: next, reason: 'After the review' }));
    assert.equal(moved.due, next);
    const closed = await f.json(write({ action: 'close', id: other, expectedRevision: revision(other), reason: 'The lab answered by mail.' }));
    assert.equal(closed.closed.reason, 'The lab answered by mail.');

    // The agent reads both through board_project get, and the counts no longer say late.
    const got = await f.json(f.tool(agent, { action: 'get', project: 'field-study' }));
    const task = got.tasks.find((row: { id: string }) => row.id === late);
    assert.deepEqual(task.postponed.map((entry: { from: string; to: string; reason: string; by: string }) => [entry.from, entry.to, entry.reason, entry.by]),
      [[addDays(today, -3), next, 'After the review', 'owner']]);
    assert.equal(got.tasks.some((row: { id: string }) => row.id === other), false);
    assert.deepEqual(got.closed.map((row: { id: string; reason: string }) => [row.id, row.reason]), [[other, 'The lab answered by mail.']]);
    const counts = (await f.json(f.tool(agent, { action: 'list' }))).projects.find((p: { id: string }) => p.id === project.id).counts;
    assert.deepEqual([counts.open, counts.late], [1, 0]);
    // The To-dos API returns the history and the closed list.
    const work = await f.json(f.call('GET', '/api/work-board'));
    assert.equal(work.rows.find((row: { id: string }) => row.id === late).postponed[0].reason, 'After the review');
    assert.deepEqual(work.closed.map((row: { id: string }) => row.id), [other]);
    // An agent cannot mark his closed to-do obsolete.
    assert.equal((await f.json(f.tool(agent, { action: 'todo_obsolete', project: 'field-study', todo: other, reason: 'Not needed.' }), 409)).code, 'PROJECT_TODO_CLOSED');
    // Restore brings it back; a deleted one is gone for agents until he restores it.
    await f.json(write({ action: 'restore', id: other, expectedRevision: revision(other) }));
    await f.json(write({ action: 'delete', id: other, expectedRevision: revision(other) }));
    assert.equal((await f.json(f.tool(agent, { action: 'todo_obsolete', project: 'field-study', todo: other, reason: 'Not needed.' }), 404)).code, 'PROJECT_TODO_NOT_FOUND');
    const home = await f.json(f.tool(agent, { action: 'get', project: 'field-study' }));
    assert.deepEqual([home.tasks.length, home.closed.length], [1, 0]);
  } finally { await f.close(); }
});

test('#337 board_project add_task: label and backlog from the configured set, the recorder stored; get, list and Work › Asked return them', async () => {
  const f = fixture({ demo: false, todoLabels: ['alpha', 'beta'] });
  try {
    const agent = randomUUID();
    await f.json(f.tool(agent, { action: 'create', title: 'Sample errands', requestId: randomUUID() }));
    const listed = await f.json(f.tool(agent, { action: 'list' }));
    assert.deepEqual(listed.labels, ['alpha', 'beta'], 'list returns his label set');
    const refused = await f.json(f.tool(agent, { action: 'add_task', ...HIS_TASK, project: 'sample-errands', title: 'Bad label', label: 'gamma', requestId: randomUUID() }), 400);
    assert.equal(refused.code, 'PROJECT_TASK_LABEL_UNKNOWN');
    assert.deepEqual(refused.labels, ['alpha', 'beta']);
    assert.match(refused.hint, /alpha, beta/);
    assert.equal(f.service.workBoard.all().length, 0, 'a refused label records nothing');
    const added = await f.json(f.tool(agent, { action: 'add_task', ...HIS_TASK, project: 'sample-errands', title: 'Renew the sample card', label: 'Beta', backlog: true, requestId: randomUUID() }));
    assert.deepEqual([added.task.label, added.task.backlog, added.task.createdBy.sessionId], ['beta', true, `claude:${agent}`]);
    assert.equal(typeof added.task.createdBy.name, 'string');
    const plain = await f.json(f.tool(agent, { action: 'add_task', ...HIS_TASK, project: 'sample-errands', title: 'Call the sample office', requestId: randomUUID() }));
    assert.deepEqual([plain.task.label, plain.task.backlog], [null, false], 'label and backlog stay optional');
    const home = await f.json(f.tool(agent, { action: 'get', project: 'sample-errands' }));
    const task = home.tasks.find((row: { id: string }) => row.id === added.task.id);
    assert.deepEqual([task.label, task.backlog, task.createdBy.sessionId], ['beta', true, `claude:${agent}`]);
    assert.equal(home.project.counts?.late ?? 0, 0);

    const asked = await f.json(f.call('GET', '/api/work-board/asked'));
    assert.deepEqual(asked.labels, ['alpha', 'beta']);
    assert.deepEqual(asked.rows.map((row: { title: string; label: string | null; backlog: boolean; agent: { id: string }; state: string }) => [row.title, row.label, row.backlog, row.agent.id, row.state]),
      [['Call the sample office', null, false, `claude:${agent}`, 'open'], ['Renew the sample card', 'beta', true, `claude:${agent}`, 'open']]);
    // His row menu: retag and out of the backlog, with the revision read; an unknown label is refused.
    const row = f.service.workBoard.all().find(r => r.id === added.task.id)!;
    const retag = await f.json(f.call('POST', '/api/work-board/todos', { action: 'update', requestId: randomUUID(), id: row.id, expectedRevision: row.revision, label: 'alpha', backlog: false }));
    assert.deepEqual([retag.label, retag.backlog], ['alpha', false]);
    assert.equal((await f.json(f.call('POST', '/api/work-board/todos', { action: 'update', requestId: randomUUID(), id: row.id, expectedRevision: retag.revision, label: 'gamma' }), 400)).code, 'WORK_BOARD_LABEL_UNKNOWN');
    assert.equal((await f.call('POST', '/api/work-board/todos?observer=1', { action: 'update', requestId: randomUUID(), id: row.id, expectedRevision: retag.revision, label: 'beta' })).status, 403);
    // The page cannot forge a recorder.
    assert.equal((await f.call('POST', '/api/work-board/todos', { action: 'create', requestId: randomUUID(), title: 'Forged', createdBy: { sessionId: 'claude:x', name: 'X' } })).status, 400);
  } finally { await f.close(); }
});

test('board_project: an unconfirmed caller, a replayed call, an observer and no credential are refused, and nothing changes', async () => {
  const f = fixture();
  try {
    const agent = randomUUID(), input = { action: 'create', title: 'Launch review', requestId: randomUUID() };
    const refused = [
      ['no call in the caller transcript', await f.tool(agent, input, { logged: false }), 'UNCONFIRMED_CALLER'],
      ['the observer query', await f.tool(agent, input, { query: '?observer=1' }), 'OBSERVER_READ_ONLY'],
      ['the observer cookie', await f.tool(agent, input, { headers: { cookie: 'mb_observer=1' } }), 'OBSERVER_READ_ONLY'],
    ] as const;
    for (const [why, response, code] of refused) {
      assert.equal(response.status, 403, why);
      assert.equal((await response.json()).code, code, why);
    }
    const toolUseId = `toolu_${randomUUID().replaceAll('-', '')}`;
    const replay = await f.app.request(`${ORIGIN}/input-api/project`, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ identity: { provider: 'claude', parentSessionId: agent, toolUseId }, input }) });
    assert.equal(replay.status, 403, 'no credential');
    const browserCall = await f.app.request(`${ORIGIN}/input-api/project`, { method: 'POST', headers: { ...browser, authorization: 'Bearer ' + 'a'.repeat(64) },
      body: JSON.stringify({ identity: { provider: 'claude', parentSessionId: agent, toolUseId }, input }) });
    assert.equal(browserCall.status, 403, 'a browser Origin never reaches the tool route');
    assert.equal(f.store.workProjects.snapshot().projects.length, 0);
  } finally { await f.close(); }
});

test('#472: create and get say what to fill while Accueil is empty; the hint goes after plan or home', async () => {
  const f = fixture();
  try {
    const agent = randomUUID();
    assert.equal(ACCUEIL_EMPTY_NEXT, 'Accueil is empty: call plan (projectGoal, goal, now, milestones) or home');
    const created = await f.json(f.tool(agent, { action: 'create', title: 'Garden plan', body: '# Plan\nThe whole plan in the body.', requestId: randomUUID() }));
    assert.equal(created.next, ACCUEIL_EMPTY_NEXT, 'create on an empty project names the next call');
    assert.equal((await f.json(f.tool(agent, { action: 'get', project: 'garden-plan' }))).next, ACCUEIL_EMPTY_NEXT, 'get repeats it while Accueil is empty');
    await f.json(f.tool(agent, { action: 'plan', project: 'garden-plan', projectGoal: { text: 'A garden that feeds four people.', due: null, source: 'Coach, 18 Nov' }, expectedPlanRevision: 0 }));
    assert.equal((await f.json(f.tool(agent, { action: 'get', project: 'garden-plan' }))).next, undefined, 'a project goal fills Accueil');

    await f.json(f.tool(agent, { action: 'create', title: 'Shed', requestId: randomUUID() }));
    const page = await f.json(f.publish({ title: 'Shed explained' }));
    await f.json(f.tool(agent, { action: 'home', project: 'shed', page: page.id }));
    assert.equal((await f.json(f.tool(agent, { action: 'get', project: 'shed' }))).next, undefined, 'a Home page fills Accueil');
  } finally { await f.close(); }
});

test('#472: the board_project text says the body is Notes and the status lives in the Home page or the plan', () => {
  const text = projectTool.description;
  assert.doesNotMatch(text, /status in a separate page/);
  assert.doesNotMatch(text, /write it in the project body/);
  assert.match(text, /opens on « Accueil »: its Home page \(home\), else its plan \(plan\)/);
  assert.match(text, /The status lives in the Home page or the plan, never in the body\./);
  assert.match(text, /Right after create, fill plan \(projectGoal, goal, now, milestones\) or publish a Home page/);
});

test('the MCP tool list names board_project and the install list carries it', () => {
  assert.equal(projectTool.name, 'board_project');
  assert.ok(INPUT_TOOL_NAMES.includes('board_project'));
});
