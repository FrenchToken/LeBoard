import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { createApi } from '../server/app';
import { ownerPrefix, ownsTask, TASK_OWNER_MIGRATION, WorkBoardStore } from '../server/work-board';
import { addDays, focusOrder, isHisOpenTask, parisDayOf, todayRequests, type BoardRequest } from '../shared/work-board';
import { homeCounts } from '../src/lib/projectHome';
import { hisTasks } from '../src/lib/tasks';
import { projectTool } from '../scripts/project-tools.mjs';
import { Nouveau } from '../server/nouveau';
import type { NouveauItem, NouveauSnapshot } from '../shared/nouveau';

/*
 * #365: a task has an owner (him or an agent); an agent starts, finishes and drops only its own tasks; why, origin and
 * done-when are fields; his group is capped at five; his Inbox lists his open tasks; the 17 Nov prefixes migrate once.
 * Generic titles and agent names only. Nothing touches ~/.claude, ~/.codex or the real Board.
 */
const ORIGIN = 'http://127.0.0.1:47831';
const browser = { Origin: ORIGIN, 'X-Master-Board-Action': 'local', 'Content-Type': 'application/json' };
const HIS = { owner: 'owner', why: 'The venue needs a signed form.', doneWhen: 'The signed form is sent.', origin: { by: 'Owner', at: '2026-11-17', quote: 'envoie le formulaire' } };
const MINE = { owner: 'me', why: 'The press note needs a first draft.', doneWhen: 'A draft page is published.' };

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'task-owner-'));
  mkdirSync(join(root, 'learning'), { recursive: true });
  const store = new BoardStore(join(root, 'board.sqlite'));
  const service = new BoardService({ home: root, dataDir: root, port: 47831, demo: false, config: { sessionRoots: [], personal: { learningRoot: join(root, 'learning'), agentsEnabled: false, reader: { enabled: false } } } }, store);
  service.github.forView = async () => ({ tickets: [], project: {}, statuses: [], fetchedAt: new Date().toISOString(), stale: false }) as never;
  let token = ((service.inputCredential as unknown as { token: Buffer | null }).token)?.toString('hex');
  if (!token) { token = randomBytes(32).toString('hex'); writeFileSync(service.inputCredential.file, JSON.stringify({ url: ORIGIN, token })); }
  const app = createApi(service);
  const call = (method: string, path: string, body?: unknown) => app.request(`${ORIGIN}${path}`, { method, headers: browser, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const json = async (response: Response | Promise<Response>, status = 200) => {
    const r = await response, text = await r.text();
    assert.equal(r.status, status, text);
    return JSON.parse(text);
  };
  // A synthetic native transcript: the Board proves a shared-credential call from its own tool_use row.
  const transcripts = join(root, '.claude/projects/synthetic-projects');
  mkdirSync(transcripts, { recursive: true });
  const rows = new Map<string, string[]>();
  const tool = (sessionId: string, input: unknown) => {
    const toolUseId = `toolu_${randomUUID().replaceAll('-', '')}`, path = join(transcripts, `${sessionId}.jsonl`), list = rows.get(path) ?? [];
    list.push(JSON.stringify({ type: 'assistant', uuid: `u-${toolUseId}`, sessionId, timestamp: new Date().toISOString(),
      message: { content: [{ type: 'tool_use', id: toolUseId, name: 'mcp__master_board__board_project', input }] } }));
    rows.set(path, list); writeFileSync(path, list.join('\n') + '\n');
    return app.request(`${ORIGIN}/input-api/project`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ identity: { provider: 'claude', parentSessionId: sessionId, toolUseId }, input }) });
  };
  return { root, store, service, call, json, tool, async close() {
    service.workflowSettings.stop(); service.inputDelivery.stop(); service.workDelivery.stop(); service.channel.stop();
    await Promise.all([service.personalAgents.shutdown(), service.personalAgentInputs.shutdown(), service.personalReaderJobs.shutdown(), service.nightBlockRoutine.shutdown()]);
    store.close(); rmSync(root, { recursive: true, force: true });
  } };
}

test('#365 ownerPrefix: the three 17 Nov prefixes, in capitals; a plain title or a lower-case word is left alone', () => {
  assert.deepEqual(ownerPrefix('À TOI · Send the form'), { title: 'Send the form', agent: null, paused: false });
  assert.deepEqual(ownerPrefix('AGENT Writer · Draft the note'), { title: 'Draft the note', agent: 'Writer', paused: false });
  assert.deepEqual(ownerPrefix('AGENT Sample helper · Sort files'), { title: 'Sort files', agent: 'Sample helper', paused: false });
  assert.deepEqual(ownerPrefix('EN PAUSE · Plan the event'), { title: 'Plan the event', agent: null, paused: true });
  assert.deepEqual(ownerPrefix('EN PAUSE · À TOI · Plan the event'), { title: 'Plan the event', agent: null, paused: true });
  for (const title of ['Send the form', 'Agent loop · read the paper', 'à toi · lower case', 'Read À TOI · later']) assert.equal(ownerPrefix(title), null, title);
});

test('#365 migration on a COPY of a store: prefixes stripped, owners set, EN PAUSE in the backlog; no row, tick, label or date lost; it runs once', t => {
  const dir = mkdtempSync(join(tmpdir(), 'task-owner-migration-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const original = join(dir, 'original.sqlite'), copy = join(dir, 'copy.sqlite');
  // The store as it was before #365: the same table and payloads, written directly (the shapes of 17 Nov, generic titles).
  const legacy = new DatabaseSync(original);
  legacy.exec('CREATE TABLE work_board_requests(id TEXT PRIMARY KEY,payload TEXT NOT NULL)');
  const writer = { sessionId: `claude:${randomUUID()}`, name: 'Writer' };
  const row = (title: string, over: Partial<BoardRequest> = {}): BoardRequest => ({ id: `todo:${randomUUID()}`, kind: 'todo', title, due: null, doneAt: null, state: 'todo',
    domain: 'Personal', area: null, thread: null, ticket: null, owner: null, eta: null, proof: [], noteLine: null, revision: 3, createdAt: '2026-11-10T09:00:00.000Z',
    projectId: 'board:sample', ...over });
  const rows = [
    row('À TOI · Call the sample venue', { due: '2026-11-15', label: 'admin', createdBy: writer }),
    row('À TOI · Pick the launch date', { state: 'done', doneAt: '2026-11-12T10:00:00.000Z' }),
    row('EN PAUSE · Plan the evening event', { label: 'project' }),
    row('AGENT Writer · Draft the press note', { due: '2026-11-17', createdBy: writer }),
    row('AGENT Reviewer · Check the budget sums', { createdBy: writer, postponed: [{ from: '2026-11-14', to: '2026-11-16', reason: 'Later.', at: '2026-11-14T08:00:00.000Z', by: 'owner' }] }),
    row('AGENT Writer · Sort the photo folder', { state: 'done', doneAt: '2026-11-16T10:00:00.000Z' }),
    row('Book the sample photographer', { due: '2026-11-22' }),
    row('À TOI · Old obsolete row', { obsolete: { reason: 'Gone.', by: writer.sessionId, name: 'Writer', at: '2026-11-17T21:00:00.000Z' } }),
  ];
  const insert = legacy.prepare('INSERT INTO work_board_requests VALUES(?,?)');
  for (const item of rows) insert.run(item.id, JSON.stringify(item));
  legacy.close();
  const before = readFileSync(original);
  copyFileSync(original, copy);

  const db = new DatabaseSync(copy);
  const board = new WorkBoardStore(db, () => new Date('2026-11-18T08:00:00.000Z'));
  const after = new Map(board.all().map(item => [item.id, item]));
  assert.equal(after.size, rows.length, 'no row lost');
  const at = (index: number) => after.get(rows[index].id)!;
  assert.deepEqual([at(0).title, at(0).kind, at(0).owner, at(0).label, at(0).due], ['Call the sample venue', 'todo', null, 'admin', '2026-11-15']);
  assert.deepEqual([at(1).title, at(1).state, at(1).doneAt], ['Pick the launch date', 'done', '2026-11-12T10:00:00.000Z'], 'his tick is kept');
  assert.deepEqual([at(2).title, at(2).kind, at(2).backlog, at(2).label], ['Plan the evening event', 'todo', true, 'project'], 'EN PAUSE: his, in the backlog');
  assert.deepEqual([at(3).title, at(3).kind, at(3).owner], ['Draft the press note', 'agent', { id: writer.sessionId, name: 'Writer' }], 'the recorder owns it');
  assert.deepEqual([at(4).title, at(4).kind, at(4).owner, at(4).postponed?.length], ['Check the budget sums', 'agent', { id: 'agent:Reviewer', name: 'Reviewer' }, 1], 'bound by name');
  assert.deepEqual([at(5).kind, at(5).state, at(5).doneAt], ['agent', 'done', '2026-11-16T10:00:00.000Z'], 'an agent row keeps its tick');
  assert.deepEqual([at(6).title, at(6).kind, at(6).owner, at(6).why ?? null], ['Book the sample photographer', 'todo', null, null], 'no prefix: his, why to be stated');
  assert.equal(at(7).title, 'Old obsolete row'); assert.ok(at(7).obsolete, 'a shelved row keeps its record');
  assert.ok(board.all().every(item => item.revision >= 3));
  assert.ok(db.prepare('SELECT 1 FROM workflow_settings_migrations WHERE id=?').get(TASK_OWNER_MIGRATION), 'the run is recorded');
  // Recorded once: a prefix written after the run is never migrated by a restart.
  db.prepare('UPDATE work_board_requests SET payload=? WHERE id=?').run(JSON.stringify({ ...at(6), title: 'À TOI · Book the sample photographer' }), rows[6].id);
  assert.equal(new WorkBoardStore(db).migrateOwnersOnce(), 'done');
  assert.equal(new WorkBoardStore(db).all().find(item => item.id === rows[6].id)!.title, 'À TOI · Book the sample photographer');
  db.close();
  assert.deepEqual(readFileSync(original), before, 'the original store is untouched');
});

test('#365 add_task: owner, why and doneWhen are required; his task needs origin; each refusal names the fix and writes nothing', async () => {
  const f = fixture();
  try {
    const agent = randomUUID();
    await f.json(f.tool(agent, { action: 'create', title: 'Sample launch', requestId: randomUUID() }));
    const base = { action: 'add_task', project: 'sample-launch', title: 'Send the form', requestId: randomUUID() };
    const cases: [Record<string, unknown>, string[]][] = [
      [{}, ['owner', 'why', 'doneWhen']],
      [{ owner: 'me', why: 'A reason.' }, ['doneWhen']],
      [{ owner: 'owner', doneWhen: 'Sent.' , why: '  ' }, ['why', 'origin']],
      [{ owner: 'owner', why: 'A reason.', doneWhen: 'Sent.' }, ['origin']],
      [{ owner: 'Coach', why: 'A reason.', doneWhen: 'Sent.' }, ['owner']],
    ];
    for (const [fields, missing] of cases) {
      const refused = await f.json(f.tool(agent, { ...base, ...fields, requestId: randomUUID() }), 400);
      assert.equal(refused.code, 'PROJECT_TASK_FIELDS', JSON.stringify(fields));
      assert.deepEqual(refused.missing, missing);
      assert.ok(!refused.hint.includes('\n') && refused.hint.length < 400, 'one line');
      for (const key of missing) assert.match(refused.hint, new RegExp(key));
    }
    assert.match((await f.json(f.tool(agent, { ...base, owner: 'owner', why: 'x', doneWhen: 'y' }), 400)).hint, /origin \{by, at, quote\}/);
    assert.equal(f.service.workBoard.all().length, 0, 'nothing recorded');
    // With the fields: his task keeps origin and quote; the agent's own task gets "you, now" as origin.
    const his = (await f.json(f.tool(agent, { ...base, ...HIS }))).task;
    assert.deepEqual([his.ownerIs, his.owner, his.why, his.doneWhen, his.origin.quote], ['owner', null, HIS.why, HIS.doneWhen, 'envoie le formulaire']);
    const mine = (await f.json(f.tool(agent, { ...base, ...MINE, title: 'Draft the press note', requestId: randomUUID() }))).task;
    assert.equal(mine.ownerIs, 'agent'); assert.equal(mine.owner.id, `claude:${agent}`); assert.equal(mine.origin.by, mine.owner.name);
    const schema = (projectTool.inputSchema.oneOf as { properties: { action: { const: string } }; required: string[] }[]).find(variant => variant.properties.action.const === 'add_task')!;
    assert.deepEqual(schema.required, ['action', 'project', 'title', 'owner', 'why', 'doneWhen', 'requestId']);
  } finally { await f.close(); }
});

test('#365 an agent starts and finishes its own task with a proof: Aux agents shows it done with the proof, one Since-yesterday row, never in his late count', async () => {
  const f = fixture();
  try {
    const agent = randomUUID(), today = parisDayOf(new Date());
    const project = (await f.json(f.tool(agent, { action: 'create', title: 'Sample launch', requestId: randomUUID() }))).project;
    const task = (await f.json(f.tool(agent, { action: 'add_task', project: 'sample-launch', title: 'Draft the press note', due: addDays(today, -2), ...MINE, requestId: randomUUID() }))).task;
    // Late by date, yet never in his late, open or due counts: not on the project, the Work board or Today.
    const counts = async () => (await f.json(f.tool(agent, { action: 'list' }))).projects[0].counts;
    assert.deepEqual([(await counts()).tasks, (await counts()).open, (await counts()).late], [1, 0, 0]);
    const board = await f.json(f.call('GET', '/api/work-board'));
    assert.equal(board.counts.late, 0);
    assert.equal(todayRequests(board.rows, new Date()).late.length + todayRequests(board.rows, new Date()).due.length, 0);
    const started = await f.json(f.tool(agent, { action: 'task_state', project: 'sample-launch', task: task.id, state: 'start' }));
    assert.equal(started.task.state, 'in-progress'); assert.equal(started.logged, null);
    // Done needs a result and a proof or a file.
    for (const fields of [{}, { result: 'Draft published.' }, { proof: ['/artifacts/sample-draft'] }]) {
      const refused = await f.json(f.tool(agent, { action: 'task_state', project: 'sample-launch', task: task.id, state: 'done', ...fields }), 400);
      assert.equal(refused.code, 'PROJECT_TASK_FIELDS');
    }
    const done = await f.json(f.tool(agent, { action: 'task_state', project: 'sample-launch', task: task.id, state: 'done', result: 'Draft published.', proof: ['/artifacts/sample-draft'] }));
    assert.deepEqual([done.task.state, done.task.result, done.task.proof], ['done', 'Draft published.', ['/artifacts/sample-draft']]);
    assert.equal(done.logged.text, 'Done: Draft the press note');
    // A retry finishes nothing new and writes no second row.
    const again = await f.json(f.tool(agent, { action: 'task_state', project: 'sample-launch', task: task.id, state: 'done', result: 'Draft published.', proof: ['/artifacts/sample-draft'] }));
    assert.equal(again.logged, null);
    assert.equal(f.store.plans.logs(project.id).filter(entry => entry.text === 'Done: Draft the press note').length, 1, 'one Since-yesterday row');
    const home = await f.json(f.call('GET', `/api/work/projects/${encodeURIComponent(project.id)}/home`));
    const row = home.tasks.find((item: { id: string }) => item.id === task.id);
    assert.deepEqual([row.owner.id, row.state, row.proof, row.result], [`claude:${agent}`, 'done', ['/artifacts/sample-draft'], 'Draft published.']);
    assert.equal(homeCounts(home, new Date()).late, 0);
    assert.equal(hisTasks(home.tasks).length, 0, 'not in his group');
  } finally { await f.close(); }
});

test('#365 TASK_NOT_YOURS: an agent cannot tick, start or drop his task, nor another agent\'s; his to-do stays as it was', async () => {
  const f = fixture();
  try {
    const recorder = randomUUID(), other = randomUUID();
    await f.json(f.tool(recorder, { action: 'create', title: 'Sample launch', requestId: randomUUID() }));
    const his = (await f.json(f.tool(recorder, { action: 'add_task', project: 'sample-launch', title: 'Send the form', ...HIS, requestId: randomUUID() }))).task;
    const theirs = (await f.json(f.tool(recorder, { action: 'add_task', project: 'sample-launch', title: 'Draft the press note', ...MINE, requestId: randomUUID() }))).task;
    for (const [who, task, state, extra] of [
      [recorder, his.id, 'done', { result: 'Sent.', proof: ['https://example.org/sent'] }], [recorder, his.id, 'start', {}], [recorder, his.id, 'drop', { reason: 'Not needed.' }],
      [other, theirs.id, 'start', {}], [other, theirs.id, 'done', { result: 'Done.', proof: ['/artifacts/x'] }],
      [other, his.id, 'done_by_Owner', { result: 'Sent.', proof: ['https://example.org/sent'] }],
    ] as const) {
      const refused = await f.json(f.tool(who, { action: 'task_state', project: 'sample-launch', task, state, ...extra }), 403);
      assert.equal(refused.code, 'TASK_NOT_YOURS', `${state} ${task === his.id ? 'his' : 'theirs'}`);
      assert.match(refused.hint, /own tasks|his task/);
    }
    const stored = f.service.workBoard.all().find(row => row.id === his.id)!;
    assert.deepEqual([stored.state, stored.doneAt, stored.closed ?? null, stored.revision], ['todo', null, null, 1]);
    assert.equal(f.service.workBoard.all().find(row => row.id === theirs.id)!.state, 'todo');
  } finally { await f.close(); }
});

test('#365 done_by_Owner: the agent that recorded his task closes it with a proof and his words; he sees the note; it leaves his lists', async () => {
  const f = fixture();
  try {
    const recorder = randomUUID();
    const project = (await f.json(f.tool(recorder, { action: 'create', title: 'Sample launch', requestId: randomUUID() }))).project;
    const his = (await f.json(f.tool(recorder, { action: 'add_task', project: 'sample-launch', title: 'Send the form', ...HIS, requestId: randomUUID() }))).task;
    assert.equal((await f.json(f.tool(recorder, { action: 'task_state', project: 'sample-launch', task: his.id, state: 'done_by_Owner', result: 'He sent it.' }), 400)).code, 'PROJECT_TASK_FIELDS');
    const done = await f.json(f.tool(recorder, { action: 'task_state', project: 'sample-launch', task: his.id, state: 'done_by_Owner', result: 'He sent it.',
      proof: ['https://example.org/sent-mail'], quote: "c'est envoyé" }));
    assert.deepEqual([done.task.state, done.task.doneBy.quote, done.task.doneBy.by], ['done', "c'est envoyé", `claude:${recorder}`]);
    assert.equal(done.logged.who, 'You');
    const board = await f.json(f.call('GET', '/api/work-board'));
    assert.equal(board.rows.filter((row: BoardRequest) => isHisOpenTask(row)).length, 0, 'out of his open list, so out of « Tes tâches »');
    const home = await f.json(f.call('GET', `/api/work/projects/${encodeURIComponent(project.id)}/home`));
    assert.equal(home.tasks.find((item: { id: string }) => item.id === his.id).doneBy.quote, "c'est envoyé");
  } finally { await f.close(); }
});

test('#365 his work-board rows and his project group read the same row: a tick in one is a tick in the other; his group shows five, late and dated first', async () => {
  const f = fixture();
  try {
    const agent = randomUUID(), today = parisDayOf(new Date());
    const project = (await f.json(f.tool(agent, { action: 'create', title: 'Sample launch', requestId: randomUUID() }))).project;
    const dues = [null, addDays(today, 4), addDays(today, -1), today, null, addDays(today, 1), null, addDays(today, -3)];
    for (const [index, due] of dues.entries())
      await f.json(f.tool(agent, { action: 'add_task', project: 'sample-launch', title: `Sample step ${index}`, due, ...HIS, requestId: randomUUID() }));
    await f.json(f.tool(agent, { action: 'add_task', project: 'sample-launch', title: 'Agent step', due: addDays(today, -5), ...MINE, requestId: randomUUID() }));
    const board = await f.json(f.call('GET', '/api/work-board'));
    const open = board.rows.filter((row: BoardRequest) => isHisOpenTask(row));
    assert.equal(open.length, 8, 'his eight tasks, never the agent\'s');
    const focus = focusOrder<BoardRequest>(open, new Date());
    assert.deepEqual(focus.shown.map(row => row.title), ['Sample step 7', 'Sample step 2', 'Sample step 3', 'Sample step 5', 'Sample step 1']);
    assert.equal(focus.more.length, 3);
    // He ticks from the Inbox (the To-dos write route): the project page reads the same row as done.
    const first = focus.shown[0];
    await f.json(f.call('POST', '/api/work-board/todos', { action: 'update', requestId: randomUUID(), id: first.id, expectedRevision: first.revision, state: 'done' }));
    const home = await f.json(f.call('GET', `/api/work/projects/${encodeURIComponent(project.id)}/home`));
    assert.equal(home.tasks.find((item: { id: string }) => item.id === first.id).state, 'done');
    assert.equal(hisTasks<{ owner: null; state: string }>(home.tasks).filter(task => task.state !== 'done').length, 7);
    // The page's tick on an agent task is refused: only his rows take a tick.
    const agentRow = f.service.workBoard.all().find(row => row.kind === 'agent')!;
    assert.equal((await f.call('POST', '/api/work-board/todos', { action: 'update', requestId: randomUUID(), id: agentRow.id, expectedRevision: agentRow.revision, state: 'done' })).status, 403);
  } finally { await f.close(); }
});

test('#365 store: drop needs the owner and leaves every list; a name-bound task is claimed by the caller with that Board name; Asked lists the agent task without his menu', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const board = new WorkBoardStore(db, () => new Date('2026-11-18T08:00:00.000Z'));
  const writer = { sessionId: `claude:${randomUUID()}`, name: 'Writer' };
  const task = (title: string, owner: { id: string; name: string } | null) => board.recordTask({ requestId: randomUUID(), title, projectId: 'board:sample',
    why: 'A reason.', doneWhen: 'A check.', origin: { by: 'Writer', at: '2026-11-18' } }, writer, owner);
  const own = task('Sort the folder', { id: writer.sessionId, name: 'Writer' });
  const bound = task('Check the sums', { id: 'agent:Reviewer', name: 'Reviewer' });
  assert.equal(ownsTask(bound.owner!, { sessionId: 'claude:x', name: 'Agent' }), false, 'the fallback name never claims');
  assert.throws(() => board.taskState(bound.id, { state: 'start' }, writer), { code: 'TASK_NOT_YOURS' });
  const reviewer = { sessionId: `claude:${randomUUID()}`, name: 'reviewer' };
  const claimed = board.taskState(bound.id, { state: 'start' }, reviewer).row;
  assert.deepEqual(claimed.owner, { id: reviewer.sessionId, name: 'Reviewer' }, 'bound to the caller\'s session at the first write');
  board.taskState(own.id, { state: 'drop', reason: 'No longer needed.' }, writer);
  assert.equal(board.list().some(row => row.id === own.id), false, 'dropped: in no list');
  assert.throws(() => board.taskState(own.id, { state: 'start' }, writer), { code: 'TASK_DROPPED' });
  assert.throws(() => board.write({ action: 'restore', requestId: randomUUID(), id: own.id, expectedRevision: board.all().find(row => row.id === own.id)!.revision },
    { snapshot: () => ({ notes: [] }) }), { code: 'WORK_BOARD_OWNER' }, 'he cannot restore an agent\'s drop');
  const asked = board.asked({ work: { sessions: [] } as never, tickets: [], cards: [], assignments: [] });
  const row = asked.find(item => item.id === claimed.id)!;
  assert.deepEqual([row.revision, row.owner?.name], [null, 'Reviewer']);
});

/*
 * #443 replaced the #376 Inbox › Activity chip with « Nouveau » (the bell and the Inbox tab). The same facts hold on the
 * new list: tasks agents recorded and tickets agents started appear; reading marks nothing; a ticked task never shows;
 * marks; no badge moves. Changed by #443: the list is newest first (no « his own first »), a ticket keeps one row (no
 * « started » / « finished » rows), and a finished task's result is on the task itself, not on its row.
 */
test('#443 « Nouveau » (was #376 Activity): tasks added and tickets started since his last mark; reading marks nothing; a ticked task never shows; marks; no badge moves', async () => {
  const f = fixture();
  try {
    const agent = randomUUID(), today = parisDayOf(new Date());
    await f.json(f.tool(agent, { action: 'create', title: 'Sample launch', requestId: randomUUID() }));
    const his = (await f.json(f.tool(agent, { action: 'add_task', project: 'sample-launch', title: 'Send the form', ...HIS, requestId: randomUUID() }))).task;
    const plain = (await f.json(f.tool(agent, { action: 'add_task', project: 'sample-launch', title: 'Read the venue notes', owner: 'owner', why: 'The venue sent notes.', doneWhen: 'He read them.',
      origin: { by: 'Owner', at: today }, requestId: randomUUID() }))).task;
    const mine = (await f.json(f.tool(agent, { action: 'add_task', project: 'sample-launch', title: 'Draft the press note', ...MINE, requestId: randomUUID() }))).task;
    await f.json(f.call('POST', '/api/work-board/todos', { action: 'create', requestId: randomUUID(), title: 'His own sample capture' }));
    // A ticket an agent started with board_work, then finished with a PR.
    const ticket = { id: 'github:example/sample#41', title: 'Sample export keeps its filters', number: 41, externalId: 'I_41', body: '', status: 'In progress', source: 'github' as const,
      repository: 'example/sample', url: 'https://github.com/example/sample/issues/41', labels: [], assignees: [], updatedAt: new Date().toISOString(), threadIds: [], issueState: 'open' as const };
    const started = f.service.work.mutate({ action: 'start', requestId: randomUUID(), assignmentId: randomUUID(), expectedRevision: 0, ticket: ticket.id },
      { kind: 'agent', sessionId: `claude:${agent}`, ref: 'Synthetic start' }, ticket as never).assignment;
    const badge = async () => (await f.json(f.call('GET', '/api/requests'))).counts;
    const before = await badge();
    const read = async () => await f.json(f.call('GET', '/api/nouveau')) as NouveauSnapshot;
    const titles = (items: NouveauItem[]) => items.map(item => `${item.kind}:${item.title}`).sort();
    let view = await read();
    assert.deepEqual(titles(view.items), ['task:Draft the press note', 'task:Read the venue notes', 'task:Send the form', 'ticket:#41 Sample export keeps its filters']);
    assert.deepEqual(view.items.filter(item => item.forYou).map(item => item.title).sort(), ['Read the venue notes', 'Send the form'], 'his tasks are « pour toi »');
    assert.equal(view.items.find(item => item.kind === 'task')?.project?.label, 'Sample launch', 'a task is grouped under its project');
    // #517 (part of #508): the bell counts only rows for him (his two tasks); `unseenAll` counts agent activity too.
    assert.deepEqual([view.unseen, view.unseenAll], [2, 4]);
    assert.deepEqual([(await read()).unseen, (await read()).unseenAll], [2, 4], 'reading marks nothing');
    assert.equal(titles(view.items).some(title => title.includes('His own sample capture')), false, 'his own capture is not news');
    // His tick: the task leaves. The agent finishes its own task: « Tâche finie ». The ticket ends: its row stays.
    const stored = f.service.workBoard.all().find(item => item.id === plain.id)!;
    await f.json(f.call('POST', '/api/work-board/todos', { action: 'update', requestId: randomUUID(), id: stored.id, expectedRevision: stored.revision, state: 'done' }));
    await f.json(f.tool(agent, { action: 'task_state', project: 'sample-launch', task: mine.id, state: 'done', result: 'Draft published.', proof: ['/artifacts/sample-draft'] }));
    f.service.work.mutate({ action: 'end', requestId: randomUUID(), assignmentId: started.id, expectedRevision: started.revision, endReason: 'completed',
      result: { summary: 'Filters kept on export.', prs: ['https://github.com/example/sample/pull/42'] } }, { kind: 'agent', sessionId: `claude:${agent}`, ref: 'Synthetic end' }, ticket as never);
    view = await read();
    assert.deepEqual(titles(view.items), ['task-done:Draft the press note', 'task:Send the form', 'ticket:#41 Sample export keeps its filters'], 'a ticked task never shows; a finished task is « done »');
    // He opens one row: it is seen; « Tout marquer vu » marks the rest; a new task is new again.
    assert.equal((await f.call('POST', '/api/nouveau/seen?observer=1', { ids: [`added:${his.id}`] })).status, 403, 'an observer cannot mark');
    await f.json(f.call('POST', '/api/nouveau/seen', { ids: [`added:${his.id}`] }));
    view = await read();
    // His open task stays in « À toi d'agir », greyed: « Vu » does not do it for him (#443).
    assert.ok(view.items.find(item => item.id === `added:${his.id}`)?.seenAt, 'his task is seen and stays');
    assert.deepEqual([view.unseen, view.unseenAll], [0, 2]);
    await f.json(f.call('POST', '/api/nouveau/seen', { all: true }));
    view = await read();
    assert.deepEqual([titles(view.items), view.unseen], [['task:Send the form'], 0], 'only his open task stays, greyed');
    assert.ok(view.seen.length >= 2, 'the marked rows are in the seen list');
    await new Promise(done => setTimeout(done, 5));
    await f.json(f.tool(agent, { action: 'add_task', project: 'sample-launch', title: 'Book the sample room', ...HIS, requestId: randomUUID() }));
    view = await read();
    assert.deepEqual([titles(view.items), view.unseen, view.unseenAll], [['task:Book the sample room', 'task:Send the form'], 1, 1]);
    assert.deepEqual(await badge(), before, 'no attention count or sidebar badge moved');
  } finally { await f.close(); }
});

test('#443 « Nouveau » store (was #376): before a first « Tout marquer vu » it looks 7 days back; seen rows are the last 30; the #376 marks hold', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const now = Date.parse('2026-11-18T08:00:00.000Z');
  // A mark made on the #376 Activity chip, in its table, before #443.
  db.exec('CREATE TABLE inbox_activity_seen(id TEXT PRIMARY KEY,at TEXT NOT NULL)');
  db.prepare('INSERT INTO inbox_activity_seen VALUES(?,?)').run('added:todo:1', '2026-11-17T20:00:00.000Z');
  // The one-time baseline (#443) is written at the store's first start: 30 days ago here, so the 7-day floor decides.
  let clock = now - 30 * 86_400_000;
  const store = new Nouveau(db, () => new Date(clock));
  clock = now;
  const asked = Array.from({ length: 40 }, (_, index) => ({ id: `todo:${index}`, kind: 'todo' as const, title: `Sample ${index}`, label: null, backlog: false, state: 'open' as const,
    projectId: null, ticketId: null, ticket: null, agent: { id: 'claude:x', name: 'Writer' }, askedAt: new Date(now - index * 6 * 3600_000).toISOString(), due: null, revision: 1, owner: { id: 'claude:x', name: 'Writer' } }));
  const sources = { asked, cards: [], entries: [], deliveries: [], doneReads: {}, assignments: [], projects: [] };
  const view = store.snapshot(sources);
  // #517 (part of #508): these rows are an agent's own tasks, so they are activity: the bell counts none; `unseenAll` still counts them.
  assert.equal(view.unseenAll, 27, 'rows of the last 7 days (every 6 h): 28, less the one marked on the Activity chip');
  assert.equal(view.unseen, 0, 'agent activity never counts in the bell');
  assert.equal(view.seen[0].id, 'added:todo:1');
  store.mark({ ids: asked.slice(0, 35).map(row => `added:${row.id}`) });
  assert.equal(store.snapshot(sources).seen.length, 30);
  assert.throws(() => store.mark({ ids: [] }));
});
