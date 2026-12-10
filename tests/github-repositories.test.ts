import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { GithubSource, GITHUB_SYNC_MS } from '../server/github';
import { ConfigSchema, configuredRepositories } from '../server/config';
import { resolveWorkTicket, WorkStore, WorkMutationSchema } from '../server/work-store';
import { requestTicketReferences } from '../server/ticket-references';
import { ticketPrFacts } from '../server/github-work-reconcile';
import { closesTicket } from '../server/work-reconcile-rules';
import { ticketDocument } from '../scripts/ticket-question.mjs';
import { demoSnapshot } from '../server/demo';
import { buildEntries } from '../server/catalogue';
import { repositoryState, ticketLabel } from '../shared/ticket-repositories';
import { ticketByRef } from '../src/lib/ticketRef';
import { statusKind } from '../src/lib/status';
import { boardEntries } from '../src/lib/ticketBoard';
import { BoardService } from '../server/service';
import { BoardStore } from '../server/store';
import type { InputRequest } from '../shared/attention';
import type { WorkspaceSnapshot } from '../shared/contracts';

const PRIMARY = 'sample/engine', EXTRA = 'other/board';
const EPOCH = Date.parse('2026-10-15T10:00:00Z');
async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'github-repositories-'));
  let time = EPOCH;
  const rows = new Map([PRIMARY, EXTRA].map((repository, i) => [repository, {
    id: `ISSUE_${i}`, title: `Synthetic issue ${i}`, state: 'open', issuesOffline: false, projectsOffline: false, reads: 0, project: i === 0, projectStatus: 'Todo',
  }]));
  const runtime = { home: directory, dataDir: directory, demo: false, port: 1,
    config: ConfigSchema.parse({ github: { owner: 'sample', project: 4, repository: PRIMARY, repositories: [EXTRA] } }) };
  let writes = 0;
  const run = async (_command: string, args: string[]) => {
    assert.equal(_command, 'gh');
    if (args[0] === 'project' && args[1] === 'item-edit') {
      writes++;
      const item = args[args.indexOf('--id') + 1], option = args[args.indexOf('--single-select-option-id') + 1];
      const row = [...rows.values()].find(row => `ITEM_${row.id}` === item)!;
      row.projectStatus = option === 'DONE' ? 'Done' : 'Todo';
      return {};
    }
    if (args[0] !== 'api' || args.includes('-X')) { writes++; throw Error('Read-only fixture'); }
    if (args.some(arg => arg.includes('node(id:$id)'))) {
      const id = args.find(arg => arg.startsWith('id='))!.slice(3);
      const row = [...rows.values()].find(row => `ITEM_${row.id}` === id)!;
      return { data: { node: { id, status: { name: row.projectStatus } } } };
    }
    const rest = /^repos\/([^/]+\/[^/]+)\/issues\?/.exec(args[1]);
    if (rest) {
      const row = rows.get(rest[1])!;
      row.reads++;
      if (row.issuesOffline) throw Error('Synthetic issue read failure');
      return [{ node_id: row.id, number: 1, title: row.title, state: row.state, body: '',
        html_url: `https://github.com/${rest[1]}/issues/1`, updated_at: new Date(time).toISOString() }];
    }
    if (args.some(arg => arg.includes('nodes(ids:$ids)'))) return { data: { nodes: [{ id: 'PROJECT', fields: { nodes: [
      { id: 'FIELD', name: 'Status', options: [{ id: 'TODO', name: 'Todo' }, { id: 'DONE', name: 'Done' }] },
    ] } }] } };
    const repository = `${args.find(a => a.startsWith('owner='))!.slice(6)}/${args.find(a => a.startsWith('repo='))!.slice(5)}`;
    const row = rows.get(repository)!;
    if (row.projectsOffline) throw Error('Synthetic project read failure');
    return { data: { repository: { issues: { nodes: [{ id: row.id, projectItems: { totalCount: row.project ? 1 : 0, nodes: row.project ? [
      { id: `ITEM_${row.id}`, project: { id: 'PROJECT', number: 4, title: 'Synthetic project', url: 'https://github.com/orgs/sample/projects/4' }, status: { name: row.projectStatus } },
    ] : [] } }], pageInfo: { hasNextPage: false } } } } };
  };
  const source = new GithubSource(runtime, run, () => time);
  return { source, runtime, run, rows, writes: () => writes, now: () => time, advance: (ms = GITHUB_SYNC_MS) => { time += ms; },
    snapshot: async (): Promise<WorkspaceSnapshot> => ({ ...demoSnapshot(), ...await source.get(), sessions: [], threads: [], warnings: [], demo: false }),
    close: async () => { source.stop(); await rm(directory, { recursive: true, force: true }); } };
}

test('configuration adds repositories after the existing one and keeps catalogue short refs unique', () => {
  const github = { owner: 'sample', project: 4, repository: PRIMARY };
  assert.deepEqual(configuredRepositories(ConfigSchema.parse({ github })), [PRIMARY]);
  assert.deepEqual(configuredRepositories(ConfigSchema.parse({ github: { ...github, repositories: [EXTRA] } })), [PRIMARY, EXTRA]);
  for (const repositories of [['SAMPLE/ENGINE'], ['other/ENGINE'], ['missing-owner'], Array(11).fill(EXTRA)]) {
    assert.equal(ConfigSchema.safeParse({ github: { ...github, repositories } }).success, false);
  }
});

test('equal numbers have unique ids, exact references and state-based statuses without a project', async () => {
  const f = await fixture();
  try {
    f.rows.get(EXTRA)!.state = 'closed';
    const data = await f.source.get();
    assert.equal(new Set(data.tickets.map(t => t.id)).size, 2);
    assert.deepEqual(data.tickets.map(t => t.repository), [PRIMARY, EXTRA]);
    assert.equal(data.project.repository, PRIMARY);
    assert.equal(data.projects?.[0].id, 'PROJECT');
    assert.equal(data.tickets[0].projects?.[0].status, 'Todo');
    const extra = data.tickets[1];
    assert.deepEqual(extra.projects, []);
    assert.equal(extra.status, data.statuses.find(s => statusKind(s) === 'done'));
    f.rows.get(EXTRA)!.state = 'open'; f.advance();
    const open = (await f.source.get()).tickets[1];
    assert.equal(open.status, data.statuses.find(s => statusKind(s) !== 'done'));
    for (const ticket of data.tickets) {
      for (const ref of [`${ticket.repository}#1`, `${ticket.repository!.split('/')[1]}#1`, ticket.url!, ticket.id]) {
        assert.equal(resolveWorkTicket(ref, data.tickets).id, ticket.id);
      }
      assert.equal(ticketByRef(data.tickets, `${ticket.repository}#1`)?.id, ticket.id);
      assert.equal(ticketLabel(ticket, true), `${ticket.repository!.split('/')[1]}#1`);
      assert.equal(ticketLabel(ticket, false), '#1');
    }
    assert.throws(() => resolveWorkTicket('#1', data.tickets));
    assert.equal(f.writes(), 0);
  } finally { await f.close(); }
});

for (const failing of [PRIMARY, EXTRA]) test(`${failing} failure keeps the other repository fresh through its own retry delay`, async () => {
  const f = await fixture(), healthy = failing === PRIMARY ? EXTRA : PRIMARY;
  try {
    const first = await f.source.get();
    const syncedAt = first.repositories!.find(r => r.repository === failing)!.syncedAt;
    f.rows.get(failing)!.issuesOffline = true;
    for (let attempt = 1; attempt <= 2; attempt++) {
      f.advance(); f.rows.get(healthy)!.title = `Fresh ${attempt}`;
      const data = await f.source.get();
      assert.equal(repositoryState(data, { repository: failing }).stale, true);
      assert.equal(repositoryState(data, { repository: healthy }).stale, false);
      assert.equal(data.tickets.find(t => t.repository === healthy)!.title, `Fresh ${attempt}`);
      assert.equal(data.repositories!.find(r => r.repository === failing)!.syncedAt, syncedAt);
      assert.equal(data.repositories!.find(r => r.repository === healthy)!.syncedAt, new Date(f.now()).toISOString());
      assert.equal(data.stale, failing === PRIMARY);
    }
    const failedReads = f.rows.get(failing)!.reads;
    f.advance(); f.rows.get(healthy)!.title = 'Fresh during backoff';
    const data = await f.source.get();
    assert.equal(f.rows.get(failing)!.reads, failedReads);
    assert.equal(data.tickets.find(t => t.repository === healthy)!.title, 'Fresh during backoff');
    const saved = JSON.parse(await readFile(join(f.runtime.dataDir, 'github-cache.json'), 'utf8'));
    assert.equal(saved.tickets.find((t: any) => t.repository === healthy).title, 'Fresh during backoff');
    f.rows.get(failing)!.issuesOffline = false; f.advance();
    assert.ok((await f.source.get()).repositories!.every(r => !r.stale && r.complete));
    assert.equal(f.writes(), 0);
  } finally { await f.close(); }
});

test('failed project reads qualify only their own repository, including after restart and config removal', async () => {
  const f = await fixture();
  try {
    f.rows.get(EXTRA)!.project = true;
    await f.source.get();
    f.rows.get(EXTRA)!.projectsOffline = true;
    f.advance(); f.rows.get(EXTRA)!.title = 'Current issue, old membership';
    const data = await f.source.get();
    assert.equal(data.stale, false);
    assert.equal(data.repositoryCoverage?.projectsComplete, true);
    assert.equal(repositoryState(data, { repository: EXTRA }).projectsComplete, false);
    assert.equal(data.tickets[1].title, 'Current issue, old membership');
    assert.equal(data.tickets[1].projects?.[0].status, 'Todo');
    const restarted = new GithubSource(f.runtime, f.run, f.now);
    assert.equal(repositoryState(await restarted.get(), { repository: EXTRA }).projectsComplete, false);
    const primaryOnly = new GithubSource({ ...f.runtime, config: { ...f.runtime.config, github: { ...f.runtime.config.github!, repositories: [] } } }, f.run, f.now);
    const view = await primaryOnly.forView(); await primaryOnly.get();
    assert.deepEqual(view.tickets.map(t => t.repository), [PRIMARY]);
    assert.equal(view.repositories!.length, 1);
  } finally { await f.close(); }
});

test('a repository failing on first use stays visible with honest zero coverage', async () => {
  const f = await fixture();
  try {
    f.rows.get(EXTRA)!.issuesOffline = true;
    const data = await f.source.get();
    assert.deepEqual(data.tickets.map(t => t.repository), [PRIMARY]);
    assert.equal(data.repositories![1].complete, false);
    assert.equal(data.repositories![1].stale, true);
    assert.equal(data.repositories![1].total, 0);
    assert.equal(data.repositories![1].syncedAt, null);
  } finally { await f.close(); }
});

test('a move checks its own repository even when a shared project is available through another repository', async () => {
  const f = await fixture();
  try {
    f.rows.get(EXTRA)!.project = true;
    await f.source.get();
    f.rows.get(PRIMARY)!.issuesOffline = true; f.advance();
    const data = await f.source.get();
    assert.equal(data.stale, true);
    assert.equal(data.projects![0].available, true);
    const snapshot = { ...demoSnapshot(), ...data };
    const entries = boardEntries(data.tickets, data.projects!, undefined, snapshot);
    assert.equal(entries.find(e => e.ticket.repository === PRIMARY)!.ticket.movable, false);
    assert.equal(entries.find(e => e.ticket.repository === EXTRA)!.ticket.movable, true);
    const extra = data.tickets.find(t => t.repository === EXTRA)!;
    const moved = await f.source.move(extra.id, 'Done', 'Todo', 'PROJECT');
    assert.equal(moved.outcome, 'confirmed');
    assert.equal(moved.ticket?.repository, EXTRA);
    const primary = data.tickets.find(t => t.repository === PRIMARY)!;
    const refused = await f.source.move(primary.id, 'Done', 'Todo', 'PROJECT');
    assert.equal(refused.outcome, 'failed');
    assert.equal(f.writes(), 1);
  } finally { await f.close(); }
});

test('board_work and ticket cards target the extra repository rather than the same primary number', async () => {
  const f = await fixture(), db = new DatabaseSync(':memory:');
  try {
    const data = await f.source.get(), ticket = data.tickets[1], work = new WorkStore(db);
    const input = WorkMutationSchema.parse({ action: 'start', requestId: randomUUID(), assignmentId: randomUUID(), expectedRevision: 0,
      sessionId: `codex:${randomUUID()}`, ticket: `${EXTRA}#1` });
    assert.equal(input.action, 'start');
    if (input.action !== 'start') throw Error('Expected a synthetic start.');
    const receipt = work.mutate(input, { kind: 'human', sessionId: null, ref: 'Synthetic local action' }, resolveWorkTicket(input.ticket, data.tickets));
    assert.equal(receipt.assignment.ticketId, ticket.id);
    const document = ticketDocument({ stakes: 'participation', mode: 'understand', subject: 'repository coverage', ticket: `${EXTRA}#1`,
      title: 'Read the repository state', goal: 'Keep each repository current.', answerUse: 'Check the next state.',
      ask: 'Which repository remains current?', competence: 'core:system-design' });
    const result = requestTicketReferences({ document } as InputRequest, data.tickets);
    assert.deepEqual(result.links.map(l => l.ticketId), [ticket.id]);
    const entries = buildEntries({ pages: [], requests: [], paths: [], facts: new Map(), tickets: data.tickets,
      artifacts: data.tickets.map((t, i) => ({ id: `synthetic-${i}`, title: 'Synthetic explanation', summary: '', kind: 'explanation', purpose: 'explain',
        links: [{ kind: 'ticket', id: t.id, label: t.title }], conceptIds: [], questions: [], registeredAt: new Date(EPOCH).toISOString(), readAt: null,
        creator: null, courseId: null } as any)) });
    assert.deepEqual(entries.map(e => e.ticket?.ref), ['engine#1', 'board#1']);
    assert.deepEqual(entries.map(e => e.ticket?.ticketId), data.tickets.map(t => t.id));
  } finally { db.close(); await f.close(); }
});

test('the service exposes extra-repository warnings once and accepts its qualified work declaration', async () => {
  const f = await fixture(), store = new BoardStore(':memory:');
  try {
    const service = new BoardService(f.runtime, store);
    let data = await f.source.get();
    service.github.get = async () => data;
    service.native.list = async () => [];
    service.bridge.list = async () => [];
    const snapshot = await service.snapshot();
    assert.deepEqual(snapshot.repositories, data.repositories);
    const sessionId = `codex:${randomUUID()}`;
    service.snapshot = async () => ({ ...snapshot, sessions: [{ id: sessionId } as any] });
    const receipt = await service.mutateWork({ action: 'start', requestId: randomUUID(), assignmentId: randomUUID(), expectedRevision: 0,
      sessionId, ticket: `${EXTRA}#1` }, { kind: 'human', sessionId: null, ref: 'Synthetic local action' });
    assert.equal(receipt.assignment.ticket.repository, EXTRA);
    // Restore the real snapshot projection, keeping every external read stubbed.
    service.snapshot = BoardService.prototype.snapshot.bind(service);
    f.rows.get(PRIMARY)!.issuesOffline = true;
    f.rows.get(EXTRA)!.issuesOffline = true;
    data = await f.source.get(true);
    const failed = await service.snapshot();
    assert.deepEqual(failed.warnings, [data.warning, `${EXTRA}: ${data.repositories![1].warning}`]);
    assert.equal(failed.connectors[0].state, 'error');
  } finally { store.close(); await f.close(); }
});

test('PR reconciliation queries and bare closing numbers stay within the ticket repository', async () => {
  const f = await fixture();
  try {
    const ticket = (await f.source.get()).tickets[1];
    assert.equal(closesTicket('Closes #1', PRIMARY, ticket), false);
    assert.equal(closesTicket('Closes #1', EXTRA, ticket), true);
    assert.equal(closesTicket(`Closes ${EXTRA}#1`, PRIMARY, ticket), true);
    const calls: string[][] = [];
    const facts = await ticketPrFacts(async (_command, args) => {
      calls.push(args);
      const connection = { nodes: [], pageInfo: { hasNextPage: false } };
      return { data: { repository: { issue: { closedByPullRequestsReferences: connection, timelineItems: connection } } } };
    }, ticket, []);
    assert.equal(facts.complete, true);
    assert.ok(calls.every(args => args.includes('owner=other') && args.includes('repo=board') && args.includes('number=1')));
  } finally { await f.close(); }
});
