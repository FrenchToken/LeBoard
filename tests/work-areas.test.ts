import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { WorkBoardStore } from '../server/work-board';
import { WorkProjectsStore, ProjectPatchSchema } from '../server/work-projects';
import { areaFromDomain, configProjectArea, inArea, markMirrorProject, projectArea, readableThreadTitle, todoArea, TO_SORT, type AreaSources } from '../shared/work-areas';
import { setBoardSettings } from '../shared/board-settings';
import { stripAgents, workingCount } from '../src/lib/workStrip';
import { entryPrivacyFields, splitPrivate, visibleByDone, withoutTicketTwins, workProjectOf } from '../src/lib/workAreas';
import { boardEntries } from '../src/lib/ticketBoard';
import { privateRow } from '../src/lib/todayPage';
import { setPrivateWords, emptyPrivateWords } from '../shared/private-text';
import type { WorkAgent, WorkSession, WorkSnapshot, WorkTicket } from '../shared/work';
import type { BoardRequest } from '../shared/work-board';
import type { Ticket, TicketProject } from '../shared/contracts';

/* #209 (Work: areas above projects, agents strip, compact rows, readable thread titles). Synthetic data only. */
const NOW = Date.parse('2026-11-13T11:00:00.000Z');
const iso = (minutes: number) => new Date(NOW + minutes * 60_000).toISOString();
const notes = { snapshot: () => ({ notes: [] }) };

test('old to-do domains map to areas; unknown text goes to To sort', () => {
  assert.equal(areaFromDomain('Personal'), 'personal');
  assert.equal(areaFromDomain('perso'), 'personal');
  assert.equal(areaFromDomain('Work'), 'work');
  assert.equal(areaFromDomain('Business'), 'business');
  assert.equal(areaFromDomain('Learning'), 'learning');
  assert.equal(areaFromDomain('Médias'), 'media');
  assert.equal(areaFromDomain('sample'), null);
  assert.equal(areaFromDomain(''), null);
});

test('stored to-dos migrate once from their domain and keep every item and value', () => {
  const db = new DatabaseSync(':memory:');
  const first = new WorkBoardStore(db, () => new Date(NOW));
  const personal = first.write({ action: 'create', requestId: randomUUID(), title: 'Call the sample plumber', domain: 'Personal' }, notes);
  const sample = first.write({ action: 'create', requestId: randomUUID(), title: 'Read the sample', domain: 'sample-repo' }, notes);
  // Rows saved before #209 have no area key at all.
  for (const row of first.list()) {
    const { area: _area, ...old } = row as BoardRequest & { ticketId: string | null };
    db.prepare('UPDATE work_board_requests SET payload=? WHERE id=?').run(JSON.stringify(old), row.id);
  }
  assert.equal(Object.hasOwn(new WorkBoardStore(db, () => new Date(NOW)).list()[0], 'area'), true);
  const rows = new WorkBoardStore(db, () => new Date(NOW)).list();
  assert.equal(rows.length, 2, 'no item lost');
  assert.equal(rows.find(row => row.id === personal.id)?.area, 'personal');
  assert.equal(rows.find(row => row.id === personal.id)?.domain, 'Personal', 'the old domain stays');
  assert.equal(rows.find(row => row.id === sample.id)?.area, null);
  assert.equal(rows.find(row => row.id === sample.id)?.domain, 'sample-repo');
  // A second start rewrites nothing: an explicit choice survives.
  const store = new WorkBoardStore(db, () => new Date(NOW));
  store.write({ action: 'update', requestId: randomUUID(), id: sample.id, expectedRevision: sample.revision, area: 'learning' }, notes);
  assert.equal(new WorkBoardStore(db, () => new Date(NOW)).list().find(row => row.id === sample.id)?.area, 'learning');
  db.close();
});

test('a new to-do keeps the area it was given, else To sort', () => {
  const db = new DatabaseSync(':memory:');
  const store = new WorkBoardStore(db, () => new Date(NOW));
  assert.equal(store.write({ action: 'create', requestId: randomUUID(), title: 'Sample errand', area: 'media' }, notes).area, 'media');
  assert.equal(store.write({ action: 'create', requestId: randomUUID(), title: 'Sample errand two' }, notes).area, null);
  db.close();
});

test('projects carry one area; tickets and to-dos inherit it', () => {
  const db = new DatabaseSync(':memory:');
  const projects = new WorkProjectsStore(db, () => new Date(NOW));
  const home = projects.create('Home move');
  const launch = projects.create('Launch review');
  projects.setArea(home.id, 'personal');
  projects.setArea('config:sample-tools', 'business');
  const sources: AreaSources = { saved: projects.snapshot().areas!, config: [{ id: 'sample-tools' }, { id: 'learning' }, { id: 'other' }] };
  assert.equal(projectArea(home.id, sources), 'personal');
  assert.equal(projectArea(launch.id, sources), null, 'a local project without a choice is To sort');
  assert.equal(projectArea('config:sample-tools', sources), 'business', 'a saved choice wins over the config default');
  assert.equal(projectArea('config:learning', sources), 'learning');
  assert.equal(projectArea('config:other', sources), 'work');
  assert.equal(configProjectArea({ id: 'x', area: 'media' }), 'media');
  assert.equal(configProjectArea({ id: 'x', area: null }), null);
  // A to-do in a project follows the project, even against its old domain.
  assert.equal(todoArea({ projectId: home.id, domain: 'Work', area: 'work' }, sources), 'personal');
  assert.equal(todoArea({ projectId: launch.id, domain: 'Personal', area: 'personal' }, sources), null);
  // Without a project: its own area, then its old domain, then To sort.
  assert.equal(todoArea({ projectId: null, area: 'media', domain: 'Personal' }, sources), 'media');
  assert.equal(todoArea({ domain: 'Personal' }, sources), 'personal');
  assert.equal(todoArea({ projectId: null, area: null, domain: 'Personal' }, sources), null);
  assert.ok(inArea(null, TO_SORT) && inArea('work', 'all') && !inArea('work', 'personal'));
  projects.setArea(home.id, null);
  assert.equal(projectArea(home.id, { ...sources, saved: projects.snapshot().areas! }), null);
  assert.equal(ProjectPatchSchema.safeParse({ area: 'family' }).success, false);
  assert.equal(ProjectPatchSchema.safeParse({ area: null }).success, true);
  db.close();
});

test('a ticket without a GitHub or local project uses its repository project', () => {
  setBoardSettings({ owner: '', timezone: 'Europe/Paris', projects: [{ id: 'sample-tools', label: 'Sample tools', repositories: ['example/sample'] }] });
  const ticket = { repository: 'example/sample' } as Ticket;
  assert.equal(workProjectOf({ projectId: null, ticket }), 'config:sample-tools');
  assert.equal(workProjectOf({ projectId: 'board:1', ticket }), 'board:1');
  assert.equal(workProjectOf({ projectId: null, ticket: { repository: 'example/other' } as Ticket }), null);
  setBoardSettings({ owner: '', timezone: 'Europe/Paris', projects: null });
});

test('the Board\'s own GitHub project keeps its issues in their configured Work project, area Work, not private', () => {
  // The live shape after PR 234: config `github.project = 2`; every issue of the repository is in that GitHub project.
  // The owner's handle is a private word; only "<owner>/sample" is allowed. The project URL names the owner alone.
  setBoardSettings({ owner: '', timezone: 'Europe/Paris', projects: [{ id: 'sample-tools', label: 'Sample tools', repositories: ['SampleOwner/sample'] }] });
  setPrivateWords({ words: ['SampleOwner', 'Secretword'], phrases: [], allow: ['SampleOwner/sample'] });
  const statuses = ['Backlog', 'To do', 'In progress', 'To validate', 'Done'];
  const github: TicketProject[] = [
    { id: 'PVT_board', title: 'Sample tools', number: 2, url: 'https://github.com/users/SampleOwner/projects/2', statuses, available: true },
    { id: 'PVT_other', title: 'Other plan', number: 3, url: 'https://github.com/users/SampleOwner/projects/3', statuses, available: true },
  ];
  const projects = markMirrorProject(github, { owner: 'SampleOwner', project: 2 })!;
  assert.deepEqual(projects.map(p => Boolean(p.mirror)), [true, false]);
  assert.equal(markMirrorProject(github, { owner: 'SampleOwner' }), github, 'no configured project: nothing marked');
  // The server passes config `github` as it is: `{ owner, repository, project }`.
  assert.ok(markMirrorProject(github, { owner: 'sampleowner', repository: 'SampleOwner/sample', project: 2 } as { owner: string; project?: number })![0].mirror);
  assert.equal(markMirrorProject(github, { owner: 'someone-else', project: 2 })!.some(p => p.mirror), false, 'another owner\'s project 2 is not ours');
  const issue = (n: number, title: string, projectId: string): Ticket => ({
    id: `github:I_${n}`, externalId: `I_${n}`, number: n, title, body: 'Synthetic.', status: 'Ouvert', source: 'github', issueState: 'open',
    repository: 'SampleOwner/sample', url: `https://github.com/SampleOwner/sample/issues/${n}`, labels: [], assignees: [],
    updatedAt: iso(0), threadIds: [], projects: [{ projectId, itemId: `PVTI_${n}`, status: 'Backlog' }],
  } as Ticket);
  const entries = boardEntries([issue(77, 'Rename the sample product', 'PVT_board'), issue(78, 'Secretword plan', 'PVT_board'), issue(79, 'Plan item', 'PVT_other')], projects);
  const sources: AreaSources = { saved: {}, config: [{ id: 'sample-tools' }] };
  const [plain, secret, other] = entries;
  assert.equal(plain.projectId, 'PVT_board', 'moves still use the GitHub project');
  assert.equal(workProjectOf(plain), 'config:sample-tools');
  assert.equal(projectArea(workProjectOf(plain), sources), 'work');
  assert.equal(privateRow(entryPrivacyFields(plain)), false, 'the project URL never masks a card');
  assert.equal(privateRow([plain.ticket, plain.project]), true, 'the old fields masked it (the regression)');
  assert.equal(privateRow(entryPrivacyFields(secret)), true, 'a private word in the title still masks');
  assert.equal(workProjectOf(other), 'PVT_other', 'any other GitHub project stays its own Work project');
  setPrivateWords(emptyPrivateWords());
  setBoardSettings({ owner: '', timezone: 'Europe/Paris', projects: null });
});

test('thread titles: agora subject, never a file path; the path stays for the details', () => {
  const agora = readableThreadTitle('Tu participes à l’agora : review the plan. Read /tmp/regie-home/sample/memory/agora/2026-11-13-work-page-redesign.md first.');
  assert.equal(agora.title, 'Agora · Work page redesign');
  assert.deepEqual(agora.paths, ['/tmp/regie-home/sample/memory/agora/2026-11-13-work-page-redesign.md']);
  assert.equal(readableThreadTitle('You are taking part in the agora ~/memory/agora/2026-11-06-review-sample.md').title, 'Agora · Review sample');
  const mission = readableThreadTitle('Fix the sample date picker in /tmp/regie-home/sample/projects/app/src/picker.ts');
  assert.equal(mission.title, 'Fix the sample date picker in');
  assert.ok(!/\/Users\//.test(mission.title));
  assert.equal(readableThreadTitle('Sample planning chat').title, 'Sample planning chat');
  assert.equal(readableThreadTitle('/tmp/regie-home/sample/notes.md').title, 'Thread');
});

const navigation = (sessionId: string) => ({ sessionId, kind: 'unavailable' as const, parentSessionId: null, capabilitiesUrl: null, openUrl: null, target: 'desktop' as const });
function session(sessionId: string, name: string, state: 'working' | 'idle', since: number, expires: number): WorkSession {
  return { sessionId, name, provider: 'claude', navigation: navigation(sessionId), tickets: [], artifacts: [], parent: null,
    root: { sessionId, name, provider: 'claude' },
    runtimeObservation: { sessionId, state, since: iso(since), expiresAt: iso(expires), reason: null, evidence: { source: 'test', ref: 'test', observedAt: iso(0) } } };
}
function ticketWork(id: string, agent: Partial<WorkAgent>): WorkTicket {
  return { ticket: { id, title: 'Sample ticket', number: 7, repository: 'example/sample', url: null, status: 'To do' }, agents: [{
    assignmentId: 'a1', sessionId: 'claude:ticket', name: 'Sample builder', provider: 'claude', role: 'implementer', status: 'working', since: iso(-30), reason: null,
    waitingOn: null, signals: [], retiredDeclaration: null, openRequestIds: [], lastObservationAt: null, lastPresenceAt: null, runtimeObservation: null,
    navigation: navigation('claude:ticket'), assignment: {} as never, coordinator: null, movedTo: null, parent: null, root: { sessionId: 'claude:ticket', name: 'Sample builder', provider: 'claude' },
    ...agent } as WorkAgent], endedAgents: [], requests: [], related: [], artifacts: [], courses: [] };
}
const snapshot = (tickets: WorkTicket[], sessions: WorkSession[]) => ({ observedAt: iso(0), observationMaxAgeMs: 0, tickets, sessions, warnings: [],
  counts: {} as never, index: { entities: [], relations: [], unresolved: [] } }) as WorkSnapshot;

test('agents strip: an active agent without a ticket shows and counts; an expired one never says working', () => {
  const work = snapshot([], [
    session('claude:agora', 'Tu participes à l’agora : /tmp/regie-home/sample/memory/agora/2026-11-13-sample-launch-review.md', 'working', -15, 10),
    session('codex:digest', 'Sample nightly digest', 'working', -50, -5),
    session('claude:chat', 'Sample planning chat', 'idle', -90, 30),
  ]);
  const rows = stripAgents(work, NOW, { scopeTicketIds: null });
  const agora = rows.find(row => row.sessionId === 'claude:agora')!;
  assert.equal(agora.state, 'working');
  assert.equal(agora.name, 'Agora · Sample launch review');
  assert.deepEqual(agora.tickets, []);
  assert.equal(agora.paths.length, 1);
  assert.equal(rows.find(row => row.sessionId === 'codex:digest')?.state, 'unknown');
  assert.equal(rows.find(row => row.sessionId === 'claude:chat')?.state, 'idle');
  assert.equal(workingCount(rows), 1, 'the raw projection counts the working conversation');
});

test('agents strip: a ticket agent shows working only with a live observation', () => {
  const stale = snapshot([ticketWork('t1', { signals: [{ status: 'working', since: iso(-30), evidence: { source: 'x', ref: 'x', observedAt: iso(-30) }, expiresAt: iso(-1), reason: null, waitingOn: null, requestIds: [] }] })], []);
  assert.equal(stripAgents(stale, NOW, { scopeTicketIds: null })[0].state, 'unknown');
  const live = snapshot([ticketWork('t1', { signals: [{ status: 'working', since: iso(-30), evidence: { source: 'x', ref: 'x', observedAt: iso(-1) }, expiresAt: iso(5), reason: null, waitingOn: null, requestIds: [] }] })], []);
  const [row] = stripAgents(live, NOW, { scopeTicketIds: new Set(['t1']) });
  assert.equal(row.state, 'working');
  assert.equal(row.here, true);
  assert.equal(stripAgents(live, NOW, { scopeTicketIds: new Set(['other']) })[0].here, false);
});

test('open items by default; Done behind the toggle', () => {
  const items = [{ id: 1, done: false }, { id: 2, done: true }];
  assert.deepEqual(visibleByDone(items, item => item.done, false).map(item => item.id), [1]);
  assert.deepEqual(visibleByDone(items, item => item.done, true).map(item => item.id), [1, 2]);
});

test('private rows collapse into one counted row', () => {
  const { shown, hidden } = splitPrivate(['a', 'secret 1', 'b', 'secret 2'], item => item.startsWith('secret'));
  assert.deepEqual(shown, ['a', 'b']);
  assert.equal(hidden, 2);
});

test('List and To-dos never show a ticket twice', () => {
  const row = (id: string, over: Partial<BoardRequest> = {}): BoardRequest => ({ id, kind: 'todo', title: id, due: null, doneAt: null, state: 'todo', domain: 'Work',
    thread: null, ticket: null, owner: null, eta: null, proof: [], noteLine: null, revision: 1, createdAt: iso(0), ...over });
  const ticket = { id: 'github:example/sample#7', number: 7, title: 'Sample', url: null, slot: null };
  const { rows, requests } = withoutTicketTwins([
    row('task:local-1'), row('todo:a'),
    row('assignment:1', { kind: 'agent', ticket, owner: { id: 's1', name: 'One' } }),
    row('assignment:2', { kind: 'agent', ticket, owner: { id: 's2', name: 'Two' } }),
  ], new Set(['task:local-1']));
  assert.deepEqual(rows.map(item => item.id), ['todo:a', 'assignment:1']);
  assert.equal(requests.get('assignment:1'), 2);
});

const RAW = /^(claude|codex):|[0-9a-f]{8}-[0-9a-f]{4}/;
test('no title or owner ever shows a session or agent id', async () => {
  const { agentLabel } = await import('../shared/work-areas');
  const { ticketOwner, requestOwner } = await import('../src/lib/workAreas');
  const id = 'claude:b6b5970e-3137-4100-8000-000000000001';
  assert.equal(agentLabel(id, 'claude'), 'Claude conversation');
  assert.equal(agentLabel('codex:1234abcd-0000-4000-8000-000000000000', 'codex'), 'Codex conversation');
  assert.equal(agentLabel(id, 'claude', { ref: 'sample#32', number: 32 }), 'Working on #32');
  assert.equal(agentLabel('Sample builder', 'claude', { number: 32 }), 'Sample builder');
  assert.equal(agentLabel('Tu participes à l’agora /tmp/regie-home/sample/memory/agora/2026-11-13-sample-review.md', 'codex'), 'Agora · Sample review');
  assert.equal(agentLabel(null, 'claude'), 'Claude conversation');
  const work = snapshot([ticketWork('t1', { name: id, sessionId: id })], [session('codex:9f8e7d6c-0000-4000-8000-000000000002', 'codex:9f8e7d6c-0000-4000-8000-000000000002', 'idle', -5, 30)]);
  const names = stripAgents(work, NOW, { scopeTicketIds: null }).map(row => row.name);
  assert.ok(names.length === 2);
  for (const name of names) assert.doesNotMatch(name, RAW);
  assert.ok(names.includes('Working on #7'));
  assert.doesNotMatch(ticketOwner(work.tickets[0], n => `${n} ended`), RAW);
  assert.doesNotMatch(requestOwner({ id, name: id }, 'You'), RAW);
});

test('job threads: human name, no card, counted once as background jobs', async () => {
  const { jobTag, jobName } = await import('../shared/work-areas');
  const { splitJobs } = await import('../src/lib/workStrip');
  assert.equal(jobTag('[MASTER_BOARD_NEWSROOM]\nWrite the edition'), 'MASTER_BOARD_NEWSROOM');
  assert.equal(readableThreadTitle('[MASTER_BOARD_NEWSROOM]\nWrite the edition').title, 'News edition');
  // An unknown bracket tag is not a Board tag: the title stays as written and it is no job.
  assert.equal(readableThreadTitle('[BUG] Fix parser').title, '[BUG] Fix parser');
  assert.equal(jobTag('[BUG] Fix parser'), null);
  assert.equal(jobTag('[MASTER_BOARD_CONTINUE]\nThis is a NEW conversation'), null);
  assert.equal(readableThreadTitle('[MASTER_BOARD_CONTINUE]\nThis is a NEW conversation').title, 'Continued conversation');
  assert.equal(jobName('MASTER_BOARD_WORK_BRIEF'), 'Work recall');
  assert.equal(jobTag('[x] lower case is not a job'), null);
  const work = snapshot([], [
    session('codex:job', '[MASTER_BOARD_NEWSROOM]\nWrite the sample edition', 'idle', -5, -1),
    session('claude:bg', 'Sample reader', 'idle', -5, 30),
    session('claude:chat', 'Sample planning chat', 'idle', -5, 30),
    session('claude:continue', '[MASTER_BOARD_CONTINUE]\nThis is a NEW conversation created at the user request.', 'idle', -6, 30),
    session('claude:bug', '[BUG] Fix parser', 'idle', -7, 30),
  ]);
  const rows = stripAgents(work, NOW, { scopeTicketIds: null, isJob: id => id === 'claude:bg' });
  const { agents, jobs } = splitJobs(rows);
  assert.equal(jobs, 2, 'the newsroom job and the background session');
  assert.deepEqual(agents.map(row => row.name).sort(), ['Continued conversation', 'Sample planning chat', '[BUG] Fix parser']);
  assert.ok(!rows.some(row => row.name.includes('MASTER_BOARD')));
});

test('strip: seen under two minutes ago is observed; older says how long ago; cards in attention order', () => {
  const observed = (sessionId: string, name: string, state: 'working' | 'idle', observedMinutesAgo: number, expires: number) => {
    const item = session(sessionId, name, state, -observedMinutesAgo, expires);
    item.runtimeObservation!.evidence.observedAt = iso(-observedMinutesAgo);
    return item;
  };
  const rows = stripAgents(snapshot([], [
    observed('claude:fresh', 'Sample fresh chat', 'working', 1, -0.5),
    observed('claude:old', 'Sample old chat', 'working', 180, -170),
    observed('claude:idle-early', 'Sample early idle', 'idle', 300, 30),
    observed('claude:idle-late', 'Sample late idle', 'idle', 20, 30),
    observed('claude:run', 'Sample running chat', 'working', 1, 5),
  ]), NOW, { scopeTicketIds: null });
  const by = (id: string) => rows.find(row => row.sessionId === id)!;
  assert.equal(by('claude:fresh').state, 'idle', 'last seen a minute ago: observed, not "not observed"');
  assert.equal(by('claude:old').state, 'unknown');
  assert.equal(by('claude:old').lastSeen, iso(-180));
  assert.deepEqual(rows.map(row => row.sessionId), ['claude:run', 'claude:fresh', 'claude:idle-late', 'claude:idle-early', 'claude:old']);
});

test('owner column: a short label that never reads as a done ticket', async () => {
  const { ticketOwner } = await import('../src/lib/workAreas');
  const work = ticketWork('t1', {});
  const ended = { ...work, endedAgents: work.agents, agents: [] };
  const { workPageEn } = await import('../src/i18n/workPage.en');
  const { workPageFr } = await import('../src/i18n/workPage.fr');
  const label = workPageEn.doneAgents;
  assert.equal(workPageFr.doneAgents(1), '1 agent a fini');
  assert.equal(workPageFr.doneAgents(6), '6 agents ont fini');
  assert.equal(ticketOwner(ended, label), '1 agent finished');
  assert.equal(ticketOwner({ ...ended, endedAgents: Array(6).fill(work.agents[0]) }, label), '6 agents finished');
});

test('a thread with a real name never falls back, whatever path or width renders it', async () => {
  const { ticketOwner } = await import('../src/lib/workAreas');
  // The work snapshot was built before the native sessions were read: its names are fallbacks.
  const early = snapshot([ticketWork('t1', { name: 'Claude conversation' })], [session('claude:chat', 'Claude conversation', 'idle', -5, 30)]);
  const names = new Map([['claude:ticket', 'Sample builder'], ['claude:chat', 'Sample planning chat']]);
  const nameOf = (id: string) => names.get(id) ?? null;
  const render = () => stripAgents(early, NOW, { scopeTicketIds: null, nameOf }).map(row => row.name).sort();
  // One snapshot, one list of names: the 1440 and 390 layouts render the same rows.
  assert.deepEqual(render(), ['Sample builder', 'Sample planning chat']);
  assert.deepEqual(render(), render());
  assert.equal(ticketOwner(early.tickets[0], n => `Done · ${n}`, '—', nameOf), 'Sample builder');
  // Without a real name anywhere, the fallback stays.
  assert.deepEqual(stripAgents(early, NOW, { scopeTicketIds: null }).map(row => row.name).sort(), ['Claude conversation', 'Working on #7']);
});
