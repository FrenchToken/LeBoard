import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { BoardStore } from '../server/store';
import { AttentionStore } from '../server/attention';
import { buildGraph, type GraphDeps } from '../server/workflow-graph';
import { WorkflowRepair, type RepairDeps } from '../server/workflow-repair';
import type { GraphStep, WorkflowGraph } from '../shared/workflow-graph';
import type { RepairIncident } from '../shared/workflow-repair';

const NOW = new Date('2026-11-03T22:00:00Z');
const saved = '2026-11-01T16:57:00Z';
const met = { label: 'Output saved', met: true, detail: 'The output exists.' };

function fixtureGraph(status: GraphStep['status'] = 'ok', checks: GraphStep['checks'] = [met]): WorkflowGraph {
  const step: GraphStep = { id: 'sample/save', workflowId: 'sample', title: 'Save', does: 'Save the output.', actor: 'board', trigger: '',
    schedule: null, model: null, status, lastRunAt: saved, reason: status === 'ok' ? null : 'The output is missing.',
    source: { kind: 'board', nativeId: 'sample' }, routineHref: null, reads: [], writes: [], checks, checkedAt: NOW.toISOString() };
  return { observedAt: NOW.toISOString(), steps: [step], workflows: [{ id: 'sample', title: 'Sample', purpose: 'Save an output.', status,
    described: true, trigger: null, lastRunAt: saved, reason: step.reason, note: null, stepIds: [step.id],
    runs: [{ at: saved, result: 'unrecorded', document: false }], where: ['board'], routineId: null }],
    stores: [], edges: [], links: [], blocked: [], coverage: [], registryErrors: [], data: {} };
}

function harness(graph = fixtureGraph()) {
  const board = new BoardStore(':memory:'), attention = new AttentionStore(board.db);
  const state = { graph, retries: 0, diagnoses: 0, handoffs: 0, reads: 0 };
  const deps: RepairDeps = { graph: async () => { state.reads++; return state.graph; }, retry: async () => { state.retries++; return 'started'; },
    diagnose: async () => { state.diagnoses++; throw Error('Unexpected diagnosis'); },
    handOff: async () => { state.handoffs++; return { state: 'delivered', code: null }; }, changed: () => undefined };
  const repair = new WorkflowRepair(board.db, attention, deps, () => NOW.toISOString());
  function seed(overrides: Partial<RepairIncident> = {}) {
    const workflow = state.graph.workflows[0];
    const incident: RepairIncident = { id: randomUUID(), jobKey: 'board:sample', workflowId: workflow.id, workflowTitle: workflow.title,
      stepIds: workflow.stepIds, reason: 'The output was missing.', openedAt: '2026-11-03T20:00:00Z', updatedAt: '2026-11-03T20:00:00Z',
      state: 'with-manager', attempts: [{ at: '2026-11-03T21:00:00Z', kind: 'diagnosis', outcome: 'code' }], diagnosis: null,
      handoff: { at: '2026-11-03T21:00:00Z', state: 'delivered', code: null }, cardId: null, closedAt: null, ...overrides };
    board.db.prepare('INSERT INTO workflow_repairs VALUES(?,?,?,?)').run(incident.id, incident.jobKey, 1, JSON.stringify(incident));
    return incident;
  }
  return { board, attention, state, repair, seed };
}

test('each cycle rechecks fixture rows: met outputs close old repairs and their cards without another run', async () => {
  const h = harness();
  try {
    const card = h.attention.askSystemInTransaction({ requestId: randomUUID(), owner: 'board:workflow-repair', ref: 'sample',
      system: { kind: 'workflow-repair', incidentId: 'sample' }, observedAt: NOW.toISOString(),
      document: { schema: 'board.question/1', format: 'open', purpose: 'decision', title: 'Check the output', ask: 'Check the output.', accepts: { text: true } } });
    h.seed({ state: 'needs-owner', cardId: card.id });
    await h.repair.sync();
    await h.repair.sync();
    assert.equal(h.state.reads, 2);
    assert.equal(h.repair.list(true).length, 0);
    assert.equal(h.repair.list(false)[0].state, 'fixed');
    assert.match((h.repair.list(false)[0] as RepairIncident & { resolvedNote?: string }).resolvedNote ?? '', /^Resolved:/);
    assert.equal(h.attention.get(card.id).closed?.by, 'source-resolved');
    assert.deepEqual([h.state.retries, h.state.diagnoses, h.state.handoffs], [0, 0, 0]);
    // A later failure is a new episode, rather than reopening the historical row.
    h.state.graph = fixtureGraph('missing', [{ ...met, met: false }]);
    await h.repair.sync();
    assert.equal(h.repair.list(true).length, 1);
    assert.equal(h.repair.list(false).length, 1);
  } finally { await h.repair.shutdown(); h.board.close(); }
});

test('running, unknown, scheduled and missing evidence cannot resolve an old repair', async () => {
  for (const graph of [fixtureGraph('ok', []), fixtureGraph('unknown', [{ ...met, met: null }]),
    fixtureGraph('scheduled', [{ ...met, met: null, scheduled: true }]), fixtureGraph('missing', [{ ...met, met: false }])]) {
    const h = harness(graph);
    try {
      h.seed();
      if (!graph.steps[0].checks.length) graph.workflows[0].runs[0] = { at: NOW.toISOString(), result: 'running', document: false };
      await h.repair.sync();
      assert.equal(h.repair.list(true).length, 1, graph.steps[0].status);
    } finally { await h.repair.shutdown(); h.board.close(); }
  }
});

test('an absent workflow is unknown; a renamed workflow is checked by its exact job identity', async () => {
  const h = harness();
  try {
    h.seed();
    h.state.graph = { ...fixtureGraph(), workflows: [], steps: [] };
    await h.repair.sync();
    assert.equal(h.repair.list(true).length, 1, 'discovery failure cannot prove recovery');
    assert.match(h.repair.list(true)[0].observation?.reason??'', /could not be checked/);
    assert.equal(h.repair.list(true)[0].reason,'The output was missing.');
    h.state.graph = fixtureGraph();
    h.state.graph.workflows[0].id = 'renamed';
    h.state.graph.workflows[0].stepIds = ['renamed/save'];
    h.state.graph.steps[0].id = 'renamed/save';
    h.state.graph.steps[0].workflowId = 'renamed';
    await h.repair.sync();
    assert.equal(h.repair.list(true).length, 0);
    assert.equal(h.repair.list(false)[0].workflowId, 'renamed');
  } finally { await h.repair.shutdown(); h.board.close(); }
});

test('an existing journal alarm follows the current held reason on every cycle', async () => {
  const graph = fixtureGraph('waiting', [{ ...met, met: false }]);
  graph.workflows[0].reason = graph.steps[0].reason = 'Claude Desktop holds this conversation. Two events wait for that chat.';
  const h = harness(graph);
  try {
    h.seed({ reason: 'The journal was not updated within 12 h.' });
    await h.repair.sync();
    assert.match(h.repair.list(true)[0].observation?.reason??'', /Claude Desktop holds/);
    assert.match(h.repair.list(true)[0].reason, /12 h/,'the recorded failure stays separate from activity');
    graph.workflows[0].reason = graph.steps[0].reason = 'Claude Desktop holds this conversation. Three events wait for that chat.';
    await h.repair.sync();
    assert.match(h.repair.list(true)[0].observation?.reason??'', /Three events/);
    assert.deepEqual([h.state.retries, h.state.diagnoses, h.state.handoffs], [0, 0, 0]);
  } finally { await h.repair.shutdown(); h.board.close(); }
});

function files() {
  const home = mkdtempSync(join(tmpdir(), 'honest-alarms-'));
  const put = (path: string, value: unknown) => { const file = join(home, path); mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value)); return file; };
  const deps: GraphDeps = { home, registryDir: join(home, 'workflows'), now: () => NOW, launchctl: async () => '-\t0\tcom.owner.memory-consolidate\n', git: async () => '0\n' };
  return { home, put, deps, close: () => rmSync(home, { recursive: true, force: true }) };
}

test('the existing early weekly rule resolves the persisted 16:57 save alarm without a later Codex run', async () => {
  const f = files();
  try {
    f.put('.codex/automations/morning-intelligence-weekly-preferences/automation.toml', 'id="morning-intelligence-weekly-preferences"\nname="Weekly preferences"\nstatus="ACTIVE"\n');
    f.put('workflows/weekly.json', { id: 'weekly-preferences', title: 'Weekly preferences', purpose: 'Save weekly preferences.', steps: [
      { id: 'save', title: 'Save', actor: 'agent:codex', trigger: 'Sunday', reads: [], writes: ['Preferences'],
        source: { kind: 'codex', id: 'morning-intelligence-weekly-preferences' }, boardExpects: { output: 'news-weekly', due: 'SU 18:00' } }] });
    f.deps.outputs = async () => ({ today: '2026-11-03', newsEdition: null, newsWeekly: { createdAt: saved }, workRecall: null });
    const h = harness(await buildGraph(f.deps));
    try {
      assert.equal(h.state.graph.steps[0].checks[0].met, true, 'the early-save rule already accepts this exact timestamp');
      h.seed({ jobKey: 'codex:morning-intelligence-weekly-preferences', reason: 'Expected after 2026-11-01 17:00 UTC; last saved 2026-11-01 16:57 UTC.' });
      await h.repair.sync();
      assert.equal(h.repair.list(true).length, 0);
      // A previous week's save must still fail the next weekly check.
      f.deps.now = () => new Date('2026-11-09T12:00:00Z');
      h.state.graph = await buildGraph(f.deps);
      await h.repair.sync();
      assert.equal(h.repair.list(true).length, 1);
    } finally { await h.repair.shutdown(); h.board.close(); }
  } finally { f.close(); }
});

test('a fresh successful memory no-change receipt satisfies the existing publication check and closes its fixture row', async () => {
  const f = files();
  try {
    const source = { kind: 'launchd', id: 'com.owner.memory-consolidate' };
    f.put('Library/LaunchAgents/com.owner.memory-consolidate.plist', '<plist><dict><key>Label</key><string>com.owner.memory-consolidate</string><key>StartInterval</key><integer>3600</integer></dict></plist>');
    f.put('workflows/memory.json', { id: 'memory', title: 'Memory', purpose: 'Consolidate memory.', steps: [
      { id: 'publish', title: 'Publish', actor: 'script:memory', trigger: 'Hourly', reads: [], writes: ['Memory'], source,
        expects: [{ kind: 'log-line', path: '~/memory/.state/consolidate.log', pattern: 'published$', withinHours: 3, label: 'Publication in the log' },
          { kind: 'git-published', repo: '~/memory', branch: 'main' }] }] });
    const published = '2026-11-02 12:00:00Z published\n';
    f.put('memory/.state/consolidate.log', published + '2026-11-03 20:26:56Z no change\n');
    const h = harness(await buildGraph(f.deps));
    try {
      assert.equal(h.state.graph.steps[0].status, 'ok');
      assert.match(h.state.graph.steps[0].checks[0].detail, /no change/i);
      h.seed({ jobKey: 'launchd:com.owner.memory-consolidate', reason: 'Publication in the log was last seen a day ago.' });
      await h.repair.sync();
      assert.equal(h.repair.list(true).length, 0);
      f.deps.git = async () => '1\n';
      assert.equal((await buildGraph(f.deps)).steps[0].status, 'missing', 'no change never hides unpublished commits');
      f.deps.git = async () => '0\n';
      f.put('memory/.state/consolidate.log', published + '2026-11-03 18:00:00Z no change\n');
      assert.equal((await buildGraph(f.deps)).steps[0].status, 'missing', 'an old no-change run is not fresh');
      f.put('memory/.state/consolidate.log', published + '2026-11-03 20:26:56Z no change\n2026-11-03 21:00:00Z publish FAILED, will retry\n');
      assert.equal((await buildGraph(f.deps)).steps[0].status, 'missing', 'a later failure takes precedence over no change');
      f.put('memory/.state/consolidate.log', published + '2026-11-03 20:26:56Z aborted: no change\n');
      assert.equal((await buildGraph(f.deps)).steps[0].status, 'missing', 'only an exact no-change success receipt counts');
    } finally { await h.repair.shutdown(); h.board.close(); }
  } finally { f.close(); }
});
