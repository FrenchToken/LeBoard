import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, realpath, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import type { AgentSession } from '../shared/contracts';
import { demoSnapshot } from '../server/demo';
import { BOARD_JOB_ROOTS, boardJobDirectory, boardJobOf, tagBoardJobs, type BoardJobRoot } from '../server/board-jobs';
import { decorateWorkers } from '../server/personal';
import { agentsApi } from '../server/agents-api';
import { RailHiddenInputSchema, railGroupKey, type RailHiddenItem } from '../shared/agents-layout';
import { buildChatModel, isPrimary, SCHEDULED_KEY, type ChatNode } from '../src/lib/chats';
import { lineageOf, readRosterFilters } from '../src/lib/roster';
import { NO_PREFERENCES } from '../src/state/preferences';
import { applyRailHidden, hiddenGroupKey, withoutHidden } from '../src/lib/railHidden';

const DATA = '/tmp/regie-home/someone/Library/Application Support/Master Board/data';
const at = (directory: string | null, title = 'Chat') => ({ directory, title, nativeTitle: null });

test('#278: every Board job root tags its runs; the real folders of 16 Nov classify', () => {
  for (const root of Object.keys(BOARD_JOB_ROOTS) as BoardJobRoot[]) {
    const job = boardJobOf(at(boardJobDirectory(DATA, root, 'run-1')), [DATA]);
    assert.equal(job?.workflow, BOARD_JOB_ROOTS[root].workflow, root);
    assert.equal(job?.source, 'directory');
  }
  const news = (leaf: string) => boardJobOf(at(`${DATA}/newsroom/runs/news:2026-11-16/1/${leaf}`), [DATA]);
  for (const leaf of ['reader-1', 'analysis-2-r2', 'engineering-2-r2', 'papers-1-r2', 'engineering-1'])
    assert.deepEqual(news(leaf), { workflow: 'morning-news', role: 'News reader', observedAt: null, source: 'directory' }, leaf);
  assert.equal(news('coordinator')?.role, 'Coordinator');
  assert.equal(boardJobOf(at(`${DATA}/work-brief/runs/2026-11-16/reader-1`, 'Claude · reader-1'), [DATA])?.workflow, 'work-recall');
  assert.equal(boardJobOf(at(`${DATA}/newsroom/weekly/2026-11-09`), [DATA])?.role, 'Weekly edition');
  assert.equal(boardJobOf(at(`${DATA}/personal-reader/runs/abc`), [DATA])?.workflow, 'reader');
  assert.equal(boardJobOf(at(`${DATA}/mail/filter-empty`), [DATA])?.workflow, 'mail-triage');
});

test('#278: a folder name alone is never a job; only Board-owned roots and registered first lines are', () => {
  for (const directory of ['/tmp/regie-home/someone/projects/reader-1', '/tmp/regie-home/someone/newsroom/runs/x/1/reader-1', `${DATA}`, `${DATA}/mail`,
    `${DATA}-copy/newsroom/runs/x`, `${DATA}/newsroom`, '/tmp/regie-home/someone/Library/Application Support/Master Board/app', 'newsroom/runs/x', null])
    assert.equal(boardJobOf(at(directory), [DATA]), null, String(directory));
  assert.equal(boardJobOf(at(null, '[MASTER_BOARD_NEWSROOM]\nRead the sources.'), [DATA])?.source, 'title');
  assert.equal(boardJobOf(at('/tmp/regie-home/someone/projects/x', '[MASTER_BOARD_WORK_BRIEF] recall'), [DATA])?.workflow, 'work-recall');
  for (const title of ['[BUG] Fix parser', '[MASTER_BOARD_COMPANION] hello', '[MASTER_BOARD_CONTINUE] more', 'News edition about MASTER_BOARD_NEWSROOM'])
    assert.equal(boardJobOf(at('/tmp/regie-home/someone/projects/x', title), [DATA]), null, title);
});

test('#278: a saved receipt is kept; tagging adds the folder tag only to runs without one', () => {
  const base = demoSnapshot().sessions[0];
  const receipt: AgentSession = { ...base, id: 'a', directory: `${DATA}/newsroom/runs/n/1/papers-1`, worker: { workflow: 'morning-news', role: 'papers', observedAt: '2026-11-16T05:00:00Z' } };
  const retry: AgentSession = { ...base, id: 'b', directory: `${DATA}/newsroom/runs/n/1/papers-1-r2`, worker: undefined };
  const chat: AgentSession = { ...base, id: 'c', directory: '/tmp/regie-home/someone/projects/reader-1', worker: undefined };
  const [a, b, c] = tagBoardJobs([receipt, retry, chat], [DATA]);
  assert.equal(a, receipt);
  assert.equal(b.worker?.workflow, 'morning-news'); assert.equal(b.worker?.source, 'directory');
  assert.equal(c, chat);
});

test('#278: decorateWorkers tags runs in the data folder, also through its real path', async () => {
  const home = await mkdtemp(join(tmpdir(), 'mb-jobs-')), real = join(home, 'real'), linked = join(home, 'linked'), db = new DatabaseSync(':memory:');
  try {
    await mkdir(real); await symlink(real, linked);
    // A native session records the physical folder it ran in.
    const physical = await realpath(real), base = demoSnapshot().sessions[0];
    const sessions: AgentSession[] = [
      { ...base, id: 'reader', worker: undefined, directory: join(physical, 'newsroom', 'runs', 'news:2026-11-16', '1', 'reader-1') },
      { ...base, id: 'recall', worker: undefined, directory: join(linked, 'work-brief', 'runs', '2026-11-16', 'reader-0') },
      { ...base, id: 'chat', worker: undefined, directory: join(home, 'projects', 'reader-1') },
    ];
    const result = await decorateWorkers(db, sessions, linked);
    assert.equal(result[0].worker?.workflow, 'morning-news', 'the real path of a symlinked data folder');
    assert.equal(result[1].worker?.workflow, 'work-recall');
    assert.equal(result[2].worker, undefined);
    assert.equal((await decorateWorkers(db, sessions))[0].worker, undefined, 'no data folder, no folder tag');
  } finally { db.close(); await rm(home, { recursive: true, force: true }); }
});

test('#278: every job launcher builds its folder with boardJobDirectory', async () => {
  for (const file of ['server/news-pipeline.ts', 'server/work-brief-pipeline.ts', 'server/mail.ts', 'server/wake-filter.ts', 'server/workflow-repair-native.ts', 'server/service.ts', 'scripts/course-evening.ts']) {
    const source = await readFile(new URL(`../${file}`, import.meta.url), 'utf8');
    assert.match(source, /boardJobDirectory\(/, file);
  }
  const news = await readFile(new URL('../server/news-pipeline.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(news, /join\(runtime\.dataDir,'newsroom','runs'/, 'no newsroom run folder outside the registry');
});

/* ───────────── The rail: jobs apart, hidden apart ───────────── */

const row = (id: string, extra: Partial<AgentSession> = {}): AgentSession => ({ ...demoSnapshot().sessions[0], id, nativeId: id, title: id, nativeName: id, nativeTitle: null, identity: undefined,
  registration: null, preferences: { ...NO_PREFERENCES }, archived: null, spawnedBy: null, worker: undefined, nativeActions: undefined,
  directory: '/tmp/regie-home/someone/projects/app', project: { id: 'app', name: 'app', root: '/tmp/regie-home/someone/projects/app', source: 'cwd' }, ...extra });
const child = (id: string, parent: AgentSession) => row(id, { spawnedBy: { parentSessionId: parent.id, parentNativeId: parent.nativeId!, childRef: id, address: 'conversation', relation: 'spawn', source: 'Synthetic' } });
const env = (sessions: AgentSession[]) => ({ sessions, lineage: lineageOf(sessions, new Map(sessions.map(s => [s.id, s]))), needsOf: () => 0, providerLabel: (s: AgentSession) => s.provider, keep: new Set<string>() });
const ids = (nodes: ChatNode[]): string[] => nodes.flatMap(n => [n.session.id, ...ids(n.children)]);

test('#278: tagged news readers leave the project groups for Scheduled tasks and the count of his conversations', () => {
  const readers = ['reader-1', 'analysis-2-r2', 'engineering-2-r2'].map(leaf => {
    const directory = `${DATA}/newsroom/runs/news:2026-11-16/1/${leaf}`;
    return row(`claude:${leaf}`, { title: '[MASTER_BOARD_NEWSROOM]', directory, project: { id: leaf, name: leaf, root: directory, source: 'cwd' } });
  });
  const mine = row('mine'), tagged = tagBoardJobs([mine, ...readers], [DATA]);
  const model = buildChatModel(env(tagged), readRosterFilters(''), new Map());
  assert.deepEqual(ids(model.groups.flatMap(g => g.nodes)), ['mine']);
  assert.equal(model.scheduled?.key, SCHEDULED_KEY);
  assert.deepEqual(new Set(ids(model.scheduled!.nodes)), new Set(readers.map(r => r.id)));
  assert.equal(model.total, 4); assert.equal(model.scheduledTotal, 3, 'Other conversations counts 4 - 3 = 1');
  assert.ok(tagged.slice(1).every(s => !isPrimary(s)));
});

test('#278: hiding a conversation takes its sub-agents; hiding a group takes the group; showing again restores', () => {
  const parent = row('parent'), kid = child('kid', parent), grandkid = child('grandkid', kid), other = row('other'), solo = row('solo', { directory: '/tmp/regie-home/someone/projects/solo', project: { id: 'solo', name: 'solo', root: '/x', source: 'cwd' } });
  const model = buildChatModel(env([parent, kid, grandkid, other, solo]), readRosterFilters(''), new Map());
  const groups = model.groups.map(g => ({ key: g.key, label: g.name, nodes: g.nodes, count: ids(g.nodes).length }));
  const app = groups.find(g => g.key === 'app')!;
  assert.equal(app.count, 4);

  const nested = withoutHidden(app.nodes, new Set(['kid']));
  assert.deepEqual(ids(nested.nodes).sort(), ['other', 'parent']);
  assert.deepEqual(nested.removed.map(n => n.session.id), ['kid']); assert.equal(nested.count, 2, 'kid and grandkid');
  assert.equal(withoutHidden(app.nodes, new Set()).nodes[0], app.nodes[0], 'nothing hidden keeps the same rows');

  const item = (key: string, kind: RailHiddenItem['kind']): RailHiddenItem => ({ key, kind, label: null, hiddenAt: '2026-11-16T09:00:00Z' });
  const hidden = applyRailHidden(groups, [item('parent', 'conversation'), item(railGroupKey('solo'), 'group')]);
  assert.deepEqual(hidden.groups.map(g => g.key), ['app']);
  assert.equal(hidden.groups[0].count, 1); assert.deepEqual(ids(hidden.groups[0].nodes), ['other']);
  assert.deepEqual(hidden.hiddenGroups.map(g => g.key), ['solo']);
  assert.deepEqual(hidden.hiddenRows.map(n => n.session.id), ['parent']);
  assert.equal(hidden.hiddenCount, 4, 'parent, kid, grandkid and the solo group');
  const emptied = applyRailHidden(groups, [item('solo', 'conversation')]);
  assert.ok(!emptied.groups.some(g => g.key === 'solo'), 'a group left empty leaves the rail');
  assert.deepEqual(applyRailHidden(groups, []).groups, groups, 'showing everything again restores the rail as it was');
  assert.equal(hiddenGroupKey(item(railGroupKey(''), 'group')), '', 'the No project group');
  assert.equal(hiddenGroupKey(item('parent', 'conversation')), null);
});

test('#278: the Board keeps what he hid, per Board; showing again removes it; observers cannot change it', async () => {
  const db = new DatabaseSync(':memory:'), app = new Hono();
  agentsApi(app, { store: { db } } as any);
  const read = async () => (await app.request('/api/agents/hidden')).json();
  const send = (body: unknown, query = '') => app.request(`/api/agents/hidden${query}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  assert.deepEqual(await read(), { items: [] });
  assert.equal((await send({ key: 'claude:abc', kind: 'conversation', hidden: true })).status, 200);
  await send({ key: 'group:name:reader-1', kind: 'group', label: 'reader-1', hidden: true });
  const first = (await read()).items;
  assert.deepEqual(first.map((i: RailHiddenItem) => [i.key, i.kind, i.label]), [['claude:abc', 'conversation', null], ['group:name:reader-1', 'group', 'reader-1']]);
  await send({ key: 'claude:abc', kind: 'conversation', hidden: true });
  assert.equal((await read()).items[0].hiddenAt, first[0].hiddenAt, 'hiding twice keeps the first time');
  assert.deepEqual((await (await send({ key: 'claude:abc', kind: 'conversation', hidden: false })).json()).items.map((i: RailHiddenItem) => i.key), ['group:name:reader-1']);
  assert.equal((await send({ key: 'claude:x', kind: 'conversation', hidden: true }, '?observer=1')).status, 403);
  assert.deepEqual((await read()).items.map((i: RailHiddenItem) => i.key), ['group:name:reader-1']);
  assert.equal(RailHiddenInputSchema.safeParse({ key: 'claude:x', kind: 'group', hidden: true }).success, false, 'a group key starts with group:');
  assert.equal(RailHiddenInputSchema.safeParse({ key: 'group:x', kind: 'conversation', hidden: true }).success, false);
  assert.equal(RailHiddenInputSchema.safeParse({ key: 'claude:x', kind: 'conversation', hidden: true, extra: 1 }).success, false);
});
