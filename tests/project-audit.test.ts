import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { createApi } from '../server/app';
import { PROJECT_PREVIEW_MAX } from '../shared/work-projects';

/* #286: the project's audit page, the file preview and Reveal in Finder, and "a NOW was done". Synthetic data in a temp HOME. */
const ORIGIN = 'http://127.0.0.1:47831';
const browser = { Origin: ORIGIN, 'X-Master-Board-Action': 'local', 'Content-Type': 'application/json' };
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');

function fixture(at?: string, file?: string) {
  const root = at ?? realpathSync(mkdtempSync(join(tmpdir(), 'project-audit-')));
  mkdirSync(join(root, 'learning'), { recursive: true });
  const store = new BoardStore(file ?? join(root, 'board.sqlite'));
  const service = new BoardService({ home: root, dataDir: root, port: 47831, demo: true, config: { sessionRoots: [], personal: { learningRoot: join(root, 'learning') } } }, store);
  const revealed: string[] = [];
  service.revealPath = async path => { revealed.push(path); };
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
  const transcripts = join(root, '.claude/projects/synthetic-audit');
  mkdirSync(transcripts, { recursive: true });
  const rows = new Map<string, string[]>();
  const tool = (sessionId: string, input: unknown) => {
    const toolUseId = `toolu_${randomUUID().replaceAll('-', '')}`;
    const path = join(transcripts, `${sessionId}.jsonl`), list = rows.get(path) ?? [];
    list.push(JSON.stringify({ type: 'assistant', uuid: `u-${toolUseId}`, sessionId, timestamp: new Date().toISOString(),
      message: { content: [{ type: 'tool_use', id: toolUseId, name: 'mcp__master_board__board_project', input }] } }));
    rows.set(path, list); writeFileSync(path, list.join('\n') + '\n');
    return app.request(`${ORIGIN}/input-api/project`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ identity: { provider: 'claude', parentSessionId: sessionId, toolUseId }, input }) });
  };
  return { root, store, service, call, json, tool, revealed, async close() {
    service.workflowSettings.stop(); service.inputDelivery.stop(); service.workDelivery.stop(); service.channel.stop();
    await Promise.all([service.personalAgents.shutdown(), service.personalAgentInputs.shutdown(), service.personalReaderJobs.shutdown(), service.nightBlockRoutine.shutdown()]);
    store.close(); rmSync(root, { recursive: true, force: true });
  } };
}

const html = (text: string) => `<!doctype html><html><body><h1>Why</h1><p>${text}</p></body></html>`;

test('board_project audit: designates an existing page, links it, and the home shows its date, author and latest note', async () => {
  const f = fixture();
  try {
    const agent = randomUUID();
    const project = f.store.workProjects.create('Synthetic audit');
    const page = f.service.pages.publish({ title: 'Synthetic why', html: html('one'), project: 'none', purpose: 'explain', origin: 'work', reason: 'asked' } as never, { provider: 'claude', sessionId: agent, path: null });
    f.service.pages.publish({ id: page.id, title: 'Synthetic why', html: html('two'), project: 'none', purpose: 'explain', origin: 'work', reason: 'asked', note: 'Added the gap chart' } as never, { provider: 'claude', sessionId: agent, path: null });
    assert.equal((await f.json(f.call('GET', `/api/work/projects/${project.slug}/home`))).audit, null, 'no audit page until an agent sets one');
    assert.equal((await f.json(f.tool(agent, { action: 'audit', project: project.slug, page: 'no-such-page' }), 404)).code, 'PAGE_NOT_FOUND');
    const set = await f.json(f.tool(agent, { action: 'audit', project: project.slug, page: page.id }));
    assert.equal(set.audit.pageId, page.id);
    assert.equal(set.audit.changed, 'Added the gap chart');
    assert.equal(set.audit.by, 'Agent', 'an unknown session shows as Agent');
    assert.match(set.url, new RegExp(`/projects/${project.slug}$`));
    const home = await f.json(f.call('GET', `/api/work/projects/${project.slug}/home`));
    assert.deepEqual([home.audit.pageId, home.audit.exists, home.audit.read, home.audit.changed], [page.id, true, false, 'Added the gap chart']);
    assert.deepEqual(home.pages.map((item: { id: string }) => item.id), [page.id], 'the audit page is a linked page of the project');
    // The same call twice keeps one link.
    await f.json(f.tool(agent, { action: 'audit', project: project.slug, page: page.id }));
    assert.equal(f.store.workProjects.links(project.id).length, 1);
    assert.equal((await f.json(f.tool(agent, { action: 'audit', project: project.slug, page: null }))).audit, null, 'null clears it');
    assert.equal(f.store.workProjects.links(project.id).length, 1, 'clearing keeps the page linked');
  } finally { await f.close(); }
});

test('#381 #450 board_project home and audit: two slots; home is what Accueil shows, the audit keeps its own tab', async () => {
  const f = fixture();
  try {
    const agent = randomUUID();
    const project = f.store.workProjects.create('Synthetic living page');
    const page = f.service.pages.publish({ title: 'Synthetic home', html: html('one'), project: 'none', purpose: 'explain', origin: 'work', reason: 'asked' } as never, { provider: 'claude', sessionId: agent, path: null });
    assert.equal((await f.json(f.tool(agent, { action: 'home', project: project.slug, page: 'no-such-page' }), 404)).code, 'PAGE_NOT_FOUND');
    const set = await f.json(f.tool(agent, { action: 'home', project: project.slug, page: page.id }));
    assert.equal(set.home.pageId, page.id);
    assert.match(set.url, new RegExp(`/projects/${project.slug}$`));
    let home = await f.json(f.call('GET', `/api/work/projects/${project.slug}/home`));
    assert.deepEqual([home.home.pageId, home.home.exists, home.audit], [page.id, true, null], 'home sets the page the Accueil tab shows, and no audit');
    assert.deepEqual(home.pages.map((item: { id: string }) => item.id), [page.id], 'home links the page too');
    // #450: audit is its own slot: it never replaces the Home page, and clearing one keeps the other.
    const audit = f.service.pages.publish({ title: 'Synthetic audit', html: html('two'), project: 'none', purpose: 'explain', origin: 'work', reason: 'asked' } as never, { provider: 'claude', sessionId: agent, path: null });
    assert.equal((await f.json(f.tool(agent, { action: 'audit', project: project.slug, page: audit.id }))).audit.pageId, audit.id);
    home = await f.json(f.call('GET', `/api/work/projects/${project.slug}/home`));
    assert.deepEqual([home.home.pageId, home.audit.pageId], [page.id, audit.id], 'two slots');
    assert.equal((await f.json(f.tool(agent, { action: 'home', project: project.slug, page: null }))).home, null, 'null clears the Home page');
    home = await f.json(f.call('GET', `/api/work/projects/${project.slug}/home`));
    assert.deepEqual([home.home, home.audit.pageId], [null, audit.id], 'the audit stays, and does not become the Home page');
    assert.equal((await f.json(f.tool(agent, { action: 'home', project: project.slug }), 400)).code, 'INVALID_INPUT', 'page is required, as for audit');
  } finally { await f.close(); }
});

test('#450 migration: the one slot of before #450 held his Home pages; its rows move to home once, and the audit slot starts empty', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'project-home-migration-')));
  try {
    const file = join(root, 'board.sqlite');
    // A Board before #450: one slot, work_project_audit, with the page Accueil showed.
    const old = new BoardStore(file);
    const project = old.workProjects.create('Synthetic health');
    const other = old.workProjects.create('Synthetic empty plan');
    old.workProjects.setAudit(project.id, 'synthetic-health-home', 'claude:agent');
    old.workProjects.setAudit(other.id, 'synthetic-refonte-home', 'claude:agent');
    old.db.exec('DROP TABLE work_project_home');
    old.close();
    const f = fixture(root, file);
    try {
      const home = await f.json(f.call('GET', `/api/work/projects/${project.slug}/home`));
      assert.deepEqual([home.home?.pageId, home.audit], ['synthetic-health-home', null], 'the old page is the Home page; no audit (the Audit tab stays hidden)');
      assert.equal((await f.json(f.call('GET', `/api/work/projects/${other.slug}/home`))).home.pageId, 'synthetic-refonte-home');
      // Once: a later start keeps what agents set after the migration.
      f.store.workProjects.setAudit(project.id, 'synthetic-audit', 'claude:agent');
      const again = new BoardStore(file);
      try { assert.deepEqual([again.workProjects.homePage(project.id), again.workProjects.auditPage(project.id)], ['synthetic-health-home', 'synthetic-audit'], 'the move runs once'); }
      finally { again.close(); }
    } finally { await f.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('file preview: only a linked path, for his own Board; each kind as the page draws it', async () => {
  const f = fixture();
  try {
    const project = f.store.workProjects.create('Synthetic files');
    const dir = join(f.root, 'files');
    mkdirSync(join(dir, 'folder', 'sub'), { recursive: true });
    const write = (name: string, data: string | Buffer) => { writeFileSync(join(dir, name), data); return join(dir, name); };
    const paths = { md: write('a.md', '# Title\n'), py: write('b.py', 'print(1)\n'), png: write('c.png', PNG), pdf: write('d.pdf', '%PDF-1.4\n%%EOF\n'),
      bin: write('e.bin', Buffer.from([0, 1, 2, 3])), big: write('f.txt', Buffer.alloc(PROJECT_PREVIEW_MAX + 1, 97)), folder: join(dir, 'folder'), other: write('secret.txt', 'no') };
    write('folder/x.txt', 'x');
    const ids: Record<string, string> = {};
    for (const [key, path] of Object.entries(paths)) if (key !== 'other') ids[key] = f.store.workProjects.addLink(project.id, { kind: 'file', ref: path }, 'owner').linkId;
    const read = (id: string, headers: Record<string, string> = { 'X-Master-Board-Action': 'local' }) => f.call('GET', `/api/work/projects/${project.id}/files/preview?link=${id}`, undefined, headers);
    const kinds = Object.fromEntries(await Promise.all(Object.entries(ids).map(async ([key, id]) => [key, (await f.json(read(id))).kind])));
    assert.deepEqual(kinds, { md: 'markdown', py: 'text', png: 'image', pdf: 'pdf', bin: 'other', big: 'too-large', folder: 'folder' });
    const md = await f.json(read(ids.md));
    assert.deepEqual([md.text, md.path, md.name], ['# Title\n', paths.md, 'a.md']);
    assert.equal(Buffer.from((await f.json(read(ids.png))).data, 'base64').compare(PNG), 0);
    const folder = await f.json(read(ids.folder));
    assert.deepEqual([folder.entries, folder.total], [[{ name: 'sub', folder: true }, { name: 'x.txt', folder: false }], 2]);
    assert.equal((await f.json(read(ids.big))).text, undefined, 'a file over 5 MB is not read');
    // Refusals.
    assert.equal((await f.json(read(randomUUID()), 404)).code, 'PROJECT_FILE_NOT_LINKED');
    const other = f.store.workProjects.create('Other project');
    assert.equal((await f.json(f.call('GET', `/api/work/projects/${other.id}/files/preview?link=${ids.md}`, undefined, { 'X-Master-Board-Action': 'local' }), 404)).code, 'PROJECT_FILE_NOT_LINKED', 'a link of another project');
    assert.equal((await f.json(read(ids.md, {}), 403)).code, 'INVALID_ORIGIN', 'without the Board header');
    assert.equal((await f.json(read(ids.md, { 'X-Master-Board-Action': 'local', Origin: 'http://evil.example' }), 403)).code, 'INVALID_ORIGIN');
    assert.equal((await f.json(read(ids.md, { 'X-Master-Board-Action': 'local', 'Sec-Fetch-Site': 'cross-site' }), 403)).code, 'INVALID_ORIGIN');
    assert.equal((await f.json(read(ids.md, { 'X-Master-Board-Action': 'local', cookie: 'mb_observer=1' }), 403)).code, 'OBSERVER_READ_ONLY');
    assert.equal((await f.json(f.call('GET', `/api/work/projects/${project.id}/files/preview?link=${ids.md}&observer=1`, undefined, { 'X-Master-Board-Action': 'local' }), 403)).code, 'OBSERVER_READ_ONLY');
    assert.equal((await read(ids.md, { 'X-Master-Board-Action': 'local', Origin: ORIGIN, 'Sec-Fetch-Site': 'same-origin' })).status, 200);
  } finally { await f.close(); }
});

test('Reveal in Finder: open -R on the real path of a linked file only', async () => {
  const f = fixture();
  try {
    const project = f.store.workProjects.create('Synthetic reveal');
    const dir = join(f.root, 'files');
    mkdirSync(dir, { recursive: true });
    const linked = join(dir, 'linked.md'), other = join(dir, 'other.md'), alias = join(dir, 'alias.md');
    writeFileSync(linked, '# a'); writeFileSync(other, '# b'); symlinkSync(linked, alias);
    const link = f.store.workProjects.addLink(project.id, { kind: 'file', ref: linked }, 'owner');
    const reveal = (body: unknown, headers: Record<string, string> = browser) => f.call('POST', `/api/work/projects/${project.id}/files/reveal`, body, headers);
    assert.deepEqual(await f.json(reveal({ linkId: link.linkId })), { revealed: true, linkId: link.linkId });
    assert.deepEqual(await f.json(reveal({ path: alias })), { revealed: true, linkId: link.linkId }, 'a symbolic link to a linked file is the same real path');
    assert.equal((await f.json(reveal({ path: other }), 404)).code, 'PROJECT_FILE_NOT_LINKED');
    assert.equal((await f.json(reveal({ path: `${dir}/../files/other.md` }), 404)).code, 'PROJECT_FILE_NOT_LINKED');
    assert.equal((await f.json(reveal({ path: 'linked.md' }), 404)).code, 'PROJECT_FILE_NOT_LINKED', 'a relative path');
    assert.equal((await f.json(reveal({ linkId: link.linkId }, { ...browser, Origin: 'http://evil.example' }), 403)).code, 'INVALID_ORIGIN');
    assert.equal((await f.json(reveal({ linkId: link.linkId }, { ...browser, cookie: 'mb_observer=1' }), 403)).code, 'OBSERVER_READ_ONLY');
    assert.deepEqual(f.revealed, [linked, linked], 'only the two accepted calls ran open -R, on the real path');
  } finally { await f.close(); }
});

test('nowDone: false until a NOW is done on the page, then true even after the agent sets the next NOW', async () => {
  const f = fixture();
  try {
    const project = f.store.workProjects.create('Synthetic now');
    f.store.plans.apply(project.id, { now: { text: 'Predict the score', who: 'You', minutes: 5 } }, 0, 'coach');
    const view = () => f.json(f.call('GET', `/api/plans/${project.slug}`));
    assert.equal((await view()).nowDone, false);
    const started = await f.json(f.call('POST', `/api/plans/${project.slug}/start`, { requestId: randomUUID() }));
    assert.equal(started.view.nowDone, false, 'started is not done');
    // He ticks the row Start made in his To-dos, not with Done on NOW.
    const row = f.service.workBoard.list().find(item => item.id === started.taskId)!;
    f.service.workBoard.write({ action: 'update', requestId: randomUUID(), id: row.id, expectedRevision: row.revision, state: 'done' }, f.service.notes);
    assert.equal((await view()).nowDone, true);
    f.store.plans.apply(project.id, { now: { text: 'Run the benchmark', who: 'You', minutes: 30 } }, f.store.plans.get(project.id).revision, 'coach');
    assert.equal((await view()).nowDone, true, 'the next NOW keeps it');
    // Done on NOW (another project): the log line alone is enough.
    const second = f.store.workProjects.create('Synthetic now two');
    f.store.plans.apply(second.id, { now: { text: 'Read the paper', who: 'You', minutes: 10 } }, 0, 'coach');
    await f.json(f.call('POST', `/api/plans/${second.slug}/start`, { requestId: randomUUID() }));
    assert.equal((await f.json(f.call('POST', `/api/plans/${second.slug}/done`, {}))).nowDone, true);
  } finally { await f.close(); }
});
