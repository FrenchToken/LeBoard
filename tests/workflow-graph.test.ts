import { I18nProvider } from '../src/i18n';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import './fixtures/private-routines';
import { WorkflowGraphService, buildGraph, ruleText, type GraphDeps, merge, checkBoardExpectation } from '../server/workflow-graph';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { createApi } from '../server/app';
import type { RoutineSummary } from '../shared/workflow-details';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
const localizedMarkup = (element: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(createElement(I18nProvider, {children:element}));

const NOW = new Date('2026-10-29T15:00:00Z');
function home() {
  const root = mkdtempSync(join(tmpdir(), 'workflow-graph-'));
  const put = (rel: string, text: string) => { const p = join(root, rel); mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, text); return p; };
  return { root, put, registry: join(root, 'projects/learning/workflows'), close: () => rmSync(root, { recursive: true, force: true }) };
}
const automation = (id: string, status: string, extra = '') =>
  `id="${id}"\nkind="cron"\nname="${id} name"\nstatus="${status}"\nmodel="gpt-6-astra"\nrrule="FREQ=DAILY;BYHOUR=7;BYMINUTE=5"\nprompt="PROMPT_SENTINEL secret instructions"\n${extra}`;
const plist = (label: string, extra = '<key>StartInterval</key><integer>3600</integer>') =>
  `<?xml version="1.0"?><plist><dict><key>Label</key><string>${label}</string><key>ProgramArguments</key><array><string>/bin/bash</string><string>ARGS_SENTINEL.sh</string></array>${extra}</dict></plist>`;
const deps = (h: ReturnType<typeof home>, more: Partial<GraphDeps> = {}): GraphDeps =>
  ({ home: h.root, registryDir: h.registry, launchctl: async () => 'PID\tStatus\tLabel\n-\t0\tcom.test.job\n', now: () => NOW, ...more });

test('a job outside the registry appears after refresh, and pausing it shows paused, with no code change', async () => {
  const h = home();
  try {
    const graphs = new WorkflowGraphService(deps(h, { cacheMs: 60_000 }));
    assert.equal((await graphs.get()).workflows.length, 0);
    h.put('.codex/automations/test-automation/automation.toml', automation('test-automation', 'ACTIVE'));
    h.put('Library/LaunchAgents/com.test.job.plist', plist('com.test.job'));
    let graph = await graphs.get(true);
    const auto = graph.workflows.find(w => w.id === 'job-codex-test-automation')!, job = graph.workflows.find(w => w.id === 'job-launchd-com-test-job')!;
    assert.ok(auto && job);
    assert.equal(auto.note, 'Relations not described.');
    assert.equal(job.status, 'ok');
    assert.equal(graph.steps.find(s => s.workflowId === auto.id)!.schedule, 'Every day at 07:05');
    assert.equal(graph.steps.find(s => s.workflowId === auto.id)!.model, 'gpt-6-astra');
    h.put('.codex/automations/test-automation/automation.toml', automation('test-automation', 'PAUSED'));
    graph = await graphs.get(true);
    assert.equal(graph.workflows.find(w => w.id === auto.id)!.status, 'paused');
    assert.ok(graph.blocked.includes(auto.id + '/run'));
  } finally { h.close(); }
});

test('private jobs are hidden and prompts or program arguments never reach the response', async () => {
  const h = home();
  try {
    h.put('.codex/automations/visible/automation.toml', automation('visible', 'ACTIVE'));
    h.put('.codex/automations/sample-zorwatch-watch/automation.toml', automation('sample-zorwatch-watch', 'ACTIVE'));
    h.put('.codex/automations/sample-q/automation.toml', automation('sample-q', 'ACTIVE').replace('name="sample-q name"', 'name="Sample quoklaxia PRIVATE"'));
    h.put('.codex/automations/plixmo-sync/automation.toml', automation('plixmo-sync', 'ACTIVE'));
    h.put('Library/LaunchAgents/com.sample.plixmo-sync.plist', plist('com.sample.plixmo-sync'));
    h.put('Library/LaunchAgents/com.me.blorpix.plist', plist('com.me.blorpix'));
    h.put("Library/LaunchAgents/org.zephrax.vendor1.keystone.agent.plist", plist("org.zephrax.vendor1.keystone.agent"));
    h.put('Library/LaunchAgents/local.service.plist', plist('local.service', '<key>KeepAlive</key><true/>'));
    const graph = await buildGraph(deps(h)), text = JSON.stringify(graph);
    // A `graphShown` word is shown on this page; the other private themes stay hidden.
    assert.deepEqual(graph.workflows.map(w => w.id), ['job-codex-sample-zorwatch-watch', 'job-codex-visible']);
    for (const secret of ['PROMPT_SENTINEL', 'ARGS_SENTINEL', 'quoklaxia', 'plixmo', 'blorpix', 'keystone']) assert.ok(!text.includes(secret), secret);
    assert.ok(graph.coverage.some(c => /4 private jobs are hidden/.test(c)));
    assert.ok(graph.coverage.some(c => /1 always-on launchd services/.test(c)));
  } finally { h.close(); }
});

test('registry steps take the status of their job; undeclared jobs stay separate; shared stores link workflows', async () => {
  const h = home();
  try {
    h.put('.codex/automations/a/automation.toml', automation('a', 'ACTIVE'));
    h.put('Library/LaunchAgents/com.test.job.plist', plist('com.test.job'));
    h.put('Library/LaunchAgents/com.test.broken.plist', plist('com.test.broken'));
    h.put('projects/learning/workflows/one.json', JSON.stringify({ id: 'one', title: 'One', purpose: 'Writes notes.', steps: [
      { id: 'write', title: 'Write', actor: 'script:job', trigger: 'Hourly', reads: [], writes: ['Shared notes'], source: { kind: 'launchd', id: 'com.test.job' } }] }));
    h.put('projects/learning/workflows/two.json', JSON.stringify({ id: 'two', title: 'Two', purpose: 'Reads notes.', steps: [
      { id: 'read', title: 'Read', actor: 'model:gpt-6-luna', trigger: 'Daily', reads: ['Shared notes'], writes: ['Pages'], source: { kind: 'codex', id: 'a' } },
      { id: 'later', title: 'Later', actor: 'agent:coach', trigger: 'Soon', reads: ['Pages'], writes: [], status: 'not built' },
      { id: 'cloud', title: 'Cloud prep', actor: 'agent:claude', trigger: 'Daily', reads: [], writes: ['Pages'], source: { kind: 'cloud', id: 'prep', lastObservedAt: '2026-10-28' } }] }));
    h.put('projects/learning/workflows/bad.json', '{"id":"Bad id"}');
    const graph = await buildGraph(deps(h, { launchctl: async () => '-\t0\tcom.test.job\n-\t1\tcom.test.broken\n' }));
    assert.deepEqual(graph.workflows.map(w => w.id), ['one', 'two', 'job-launchd-com-test-broken']);
    assert.equal(graph.workflows[2].note, 'Relations not described.');
    assert.equal(graph.workflows[2].status, 'failed');
    assert.equal(graph.steps.find(s => s.id === 'one/write')!.status, 'ok');
    assert.equal(graph.steps.find(s => s.id === 'two/later')!.status, 'not-built');
    assert.match(graph.steps.find(s => s.id === 'two/cloud')!.reason!, /coverage not verified.*2026-10-28/);
    assert.equal(graph.steps.find(s => s.id === 'two/read')!.model, 'gpt-6-luna');
    const store = graph.stores.find(s => s.label === 'Shared notes')!;
    assert.ok(graph.edges.some(e => e.from === 'one/write' && e.to === store.id && e.kind === 'writes'));
    assert.ok(graph.edges.some(e => e.from === store.id && e.to === 'two/read' && e.kind === 'reads'));
    assert.equal(graph.registryErrors.length, 1);
    assert.match(graph.registryErrors[0], /^bad\.json/);
  } finally { h.close(); }
});

test('Astra: exit 0 with a missing publication shows output missing, never ok', async () => {
  const h = home();
  try {
    h.put('Library/LaunchAgents/com.owner.memory-consolidate.plist', plist('com.owner.memory-consolidate'));
    const log = h.put('memory/.state/consolidate.log', '2026-09-30 12:41:13 published\n2026-10-29 15:26:10 done, publication pending\n2026-10-29 15:26:18 publish FAILED, will retry\n');
    h.put('projects/learning/workflows/memory.json', JSON.stringify({ id: 'memory', title: 'Memory', purpose: 'Publish memory.', steps: [
      { id: 'publish', title: 'Publish', actor: 'script:consolidate.sh', trigger: 'Hourly', reads: [], writes: ['Remote'],
        source: { kind: 'launchd', id: 'com.owner.memory-consolidate' },
        expects: [{ kind: 'log-line', path: '~/memory/.state/consolidate.log', pattern: 'published$', withinHours: 3 },
          { kind: 'git-published', repo: '~/memory', branch: 'main' }] }] }));
    const git = async () => '12\n', launchctl = async () => '-\t0\tcom.owner.memory-consolidate\n';
    let step = (await buildGraph(deps(h, { git, launchctl }))).steps[0];
    assert.equal(step.status, 'missing');
    assert.match(step.reason!, /last seen 29 days ago/);
    assert.match(step.reason!, /publish FAILED/);
    assert.match(step.reason!, /12 local commits are not published/);
    assert.match(step.reason!, /reported success/);
    writeFileSync(log, '2026-10-29 15:30:00 published\n');
    step = (await buildGraph(deps(h, { git: async () => '0\n', launchctl, now: () => new Date('2026-10-29T15:40:00') }))).steps[0];
    assert.equal(step.status, 'ok');
    assert.ok(step.checks.every(c => c.met));
  } finally { h.close(); }
});

test('a fresh-file expectation and a Board routine merged with its native automation', async () => {
  const h = home();
  try {
    h.put('.codex/automations/morning-work-recall/automation.toml', automation('morning-work-recall', 'PAUSED'));
    const journal = h.put('projects/learning/coach/journal/2026-10-27.md', '# old');
    utimesSync(journal, new Date('2026-10-27T10:00:00Z'), new Date('2026-10-27T10:00:00Z'));
    h.put('projects/learning/workflows/coach.json', JSON.stringify({ id: 'coach', title: 'Coach', purpose: 'Decide.', steps: [
      { id: 'turn', title: 'Turn', actor: 'agent:coach', trigger: 'Every 6 h', reads: [], writes: ['Journal'], source: { kind: 'board', id: 'coach' },
        expects: { kind: 'file-fresh', path: '~/projects/learning/coach/journal', withinHours: 12 } }] }));
    const routine = (id: string, outcome: 'complete' | 'failed'): RoutineSummary => ({ id: id as RoutineSummary['id'], title: id, purpose: '', detailHref: '', enabled: true, state: 'idle',
      schedule: { text: null, nextAt: null, timezone: 'Europe/Paris', basis: 'unknown' }, execution: [{ stage: 'x', provider: 'claude', model: 'claude-opus-5-5', effort: null, basis: 'registry' }],
      lastRun: { id: 'r', startedAt: '2026-10-29T08:00:00Z', finishedAt: '2026-10-29T08:05:00Z', outcome, cause: outcome === 'failed' ? 'WORK_MODEL_FAILED' : null, output: null, execution: [] } });
    const graph = await buildGraph(deps(h, { routines: async () => [routine('coach', 'complete'), routine('work-recall', 'failed')],
      settings: () => ({ enabled: true, provider: 'claude', model: 'claude-opus-5-5', effort: null, schedule: { kind: 'interval', minutes: 360, onWake: true }, limits: {} as never }) }));
    const turn = graph.steps.find(s => s.id === 'coach/turn')!;
    assert.equal(turn.status, 'missing');
    assert.match(turn.reason!, /Expected within 12 awake hours/);
    assert.equal(turn.schedule, 'Every 6 hours, catch-up on wake');
    assert.equal(turn.routineHref, '/routines/coach');
    const recall = graph.workflows.filter(w => /work-recall/.test(w.id));
    assert.equal(recall.length, 1, 'the Codex automation folds into its Board routine');
    assert.equal(recall[0].status, 'paused');
  } finally { h.close(); }
});

test('rules read in plain English', () => {
  assert.equal(ruleText('RRULE:FREQ=WEEKLY;BYDAY=SU;BYHOUR=20;BYMINUTE=30'), 'Every Sun at 20:30');
  assert.equal(ruleText('FREQ=MINUTELY;INTERVAL=30'), 'Every 30 minutes');
  assert.equal(ruleText('RRULE:FREQ=WEEKLY;BYHOUR=0;BYMINUTE=0;BYDAY=SU,MO,TU,WE,TH,FR,SA'), 'Every day at 00:00');
});

test('GET /api/workflow-graph serves the graph from the configured registry', async () => {
  const h = home(), dataDir = join(h.root, 'data');
  h.put('.codex/automations/api-test/automation.toml', automation('api-test', 'ACTIVE'));
  mkdirSync(dataDir, { recursive: true });
  const db = new BoardStore(join(dataDir, 'board.sqlite'));
  const service = new BoardService({ home: h.root, dataDir, demo: true, port: 47831, config: { sessionRoots: [], personal: { learningRoot: join(h.root, 'projects/learning'), memoryRoot: join(h.root, 'memory') } } } as never, db);
  try {
    const res = await createApi(service).request('/api/workflow-graph?refresh=1');
    assert.equal(res.status, 200);
    const body = await res.json() as { workflows: { id: string }[] }, text = JSON.stringify(body);
    assert.ok(body.workflows.some(w => w.id === 'job-codex-api-test'));
    assert.ok(body.workflows.some(w => w.id === 'job-board-coach'));
    assert.ok(!text.includes('PROMPT_SENTINEL'));
  } finally {
    service.workflowSettings.stop(); service.inputDelivery.stop();
    await Promise.all([service.personalAgents.shutdown(), service.personalAgentInputs.shutdown(), service.personalReaderJobs.shutdown(), service.nativeChat.shutdown(), service.companion.shutdown(), service.coordination.shutdown(), service.continuations.shutdown()]);
    db.close(); h.close();
  }
});

test('Astra: an undecided mandatory check never reads as ok; its cause is shown', async () => {
  const h = home();
  try {
    h.put('Library/LaunchAgents/com.owner.memory-consolidate.plist', plist('com.owner.memory-consolidate'));
    h.put('projects/learning/workflows/memory.json', JSON.stringify({ id: 'memory', title: 'Memory', purpose: 'Publish memory.', steps: [
      { id: 'publish', title: 'Publish', actor: 'script:consolidate.sh', trigger: 'Hourly', reads: [], writes: ['Remote'],
        source: { kind: 'launchd', id: 'com.owner.memory-consolidate' }, expects: { kind: 'git-published', repo: '~/memory', branch: 'main' } }] }));
    const git = async () => { throw Object.assign(new Error('Command failed'), { stderr: "fatal: ambiguous argument 'refs/remotes/origin/main..refs/heads/main': unknown revision" }); };
    const graph = await buildGraph(deps(h, { git, launchctl: async () => '-\t0\tcom.owner.memory-consolidate\n' }));
    assert.equal(graph.steps[0].status, 'unknown');
    assert.equal(graph.workflows[0].status, 'unknown');
    assert.match(graph.steps[0].reason!, /Could not compare local and remote: fatal: ambiguous argument/);
    assert.equal(graph.steps[0].checks[0].met, null);
  } finally { h.close(); }
});

test('Astra: a private job referenced by a public workflow is absent from the whole response', async () => {
  const h = home();
  try {
    h.put('.codex/automations/plixmo-sync/automation.toml', automation('plixmo-sync', 'ACTIVE'));
    h.put('Library/LaunchAgents/com.test.job.plist', plist('com.test.job'));
    h.put('projects/learning/workflows/public.json', JSON.stringify({ id: 'public', title: 'Public', purpose: 'Public work.', steps: [
      { id: 'sync', title: 'Sync', actor: 'script:sync', trigger: 'Daily', reads: [], writes: ['Plixmo data'], source: { kind: 'codex', id: 'plixmo-sync' } },
      { id: 'run', title: 'Run', actor: 'script:job', trigger: 'Hourly', reads: [], writes: ['Notes'], source: { kind: 'launchd', id: 'com.test.job' } }] }));
    const graph = await buildGraph(deps(h)), text = JSON.stringify(graph);
    assert.ok(!/plixmo/i.test(text), text);
    assert.deepEqual(graph.steps.map(s => s.id), ['public/run']);
  } finally { h.close(); }
});

test('Astra: a job hidden by its name stays hidden when a public workflow references its neutral id', async () => {
  const h = home();
  try {
    h.put('.codex/automations/daily-sync/automation.toml', automation('daily-sync', 'ACTIVE').replace('name="daily-sync name"', 'name="Plixmo sync"'));
    h.put('Library/LaunchAgents/com.test.job.plist', plist('com.test.job'));
    h.put('projects/learning/workflows/public.json', JSON.stringify({ id: 'public', title: 'Public', purpose: 'Public work.', steps: [
      { id: 'sync', title: 'Daily sync', actor: 'script:sync', trigger: 'Daily', reads: [], writes: ['Sync output'], source: { kind: 'codex', id: 'daily-sync' } },
      { id: 'run', title: 'Run', actor: 'script:job', trigger: 'Hourly', reads: [], writes: ['Notes'], source: { kind: 'launchd', id: 'com.test.job' } }] }));
    const graph = await buildGraph(deps(h)), text = JSON.stringify(graph);
    assert.deepEqual(graph.steps.map(s => s.id), ['public/run']);
    for (const leak of ['daily-sync', 'Plixmo sync', 'Sync output', 'Daily sync']) assert.ok(!text.includes(leak), leak);
  } finally { h.close(); }
});

const summary = (id: string, outcome: 'complete' | 'failed' = 'complete'): RoutineSummary => ({ id: id as RoutineSummary['id'], title: id, purpose: '', detailHref: '', enabled: true, state: 'idle',
  schedule: { text: null, nextAt: null, timezone: 'Europe/Paris', basis: 'unknown' }, execution: [{ stage: 'x', provider: 'claude', model: 'claude-opus-5-5', effort: null, basis: 'registry' }],
  lastRun: { id: 'r', startedAt: '2026-10-29T08:00:00Z', finishedAt: '2026-10-29T08:05:00Z', outcome, cause: null, output: null, execution: [] } });

test('every routine file in the learning registry loads with the current schema', {skip: process.env.REGIE_EXTERNAL_TESTS !== '1'}, async (t) => {
  const real = join(process.env.HOME ?? '', 'projects/learning/workflows');
  const { readRegistry } = await import('../server/workflow-graph');
  const { workflows, errors } = await readRegistry(real);
  if (errors.length === 1 && /No registry folder/.test(errors[0])) { t.skip('no learning registry on this machine'); return; }
  assert.deepEqual(errors, []);
  const ids = workflows.map(w => w.id);
  for (const id of ['reader', 'tutor', 'coach', 'memory-consolidation', 'evening-course', 'teaching-review', 'morning-brief', 'work-recall', 'weekly-preferences', 'veille', 'source-ingest', 'session-prep', 'weekly-review', 'harness-coordination'])
    assert.ok(ids.includes(id), id);
  assert.ok(!ids.includes('learning'), 'the old learning workflow is split into Reader and Tutor');
});

test('the Tutor in manual mode with queued batches reads as waiting, never ok', async () => {
  const h = home();
  try {
    h.put('projects/learning/workflows/tutor.json', JSON.stringify({ id: 'tutor', title: 'Tutor', trigger: 'On Board events', purpose: 'Teach.', steps: [
      { id: 'triage', title: 'Triage', actor: 'agent:tutor', trigger: 'On events', reads: ['Reader observations'], writes: ['Learn pages'], source: { kind: 'board', id: 'tutor' } }] }));
    const queued = Array.from({ length: 8 }, () => ({ type: 'reader-observations', state: 'queued' }));
    const graph = await buildGraph(deps(h, { routines: async () => [summary('tutor')],
      agents: () => [{ role: 'tutor', mode: 'manual', enabled: true, pendingCount: 9, events: [...queued, { type: 'human-message', state: 'queued' }, { type: 'reader-observations', state: 'completed' }] }] }));
    const step = graph.steps.find(s => s.id === 'tutor/triage')!, wf = graph.workflows.find(w => w.id === 'tutor')!;
    assert.equal(step.status, 'waiting');
    assert.match(step.reason!, /Manual mode: 8 Reader batches and 1 other event waiting/);
    assert.equal(wf.status, 'waiting');
    assert.equal(wf.trigger, 'On Board events');
    assert.match(wf.reason!, /8 Reader batches/);
    assert.ok(graph.blocked.includes('tutor/triage'));
  } finally { h.close(); }
});

test('a Tutor whose retry waits for Claude Desktop says so, not "retry after an error" (3 Nov)', async () => {
  const h = home();
  try {
    h.put('projects/learning/workflows/tutor.json', JSON.stringify({ id: 'tutor', title: 'Tutor', trigger: 'On Board events', purpose: 'Teach.', steps: [
      { id: 'triage', title: 'Triage', actor: 'agent:tutor', trigger: 'On events', reads: ['Reader observations'], writes: ['Learn pages'], source: { kind: 'board', id: 'tutor' } }] }));
    const waits = { ...summary('tutor'), state: 'retrying' as const, waitsForClaude: { since: '2026-11-02T17:28:56.020Z', count: 17 } };
    let graph = await buildGraph(deps(h, { routines: async () => [waits] }));
    let wf = graph.workflows.find(w => w.id === 'tutor')!;
    assert.equal(wf.status, 'waiting');
    assert.match(wf.reason!, /Claude Desktop holds this conversation since 2026-11-02 17:28 UTC, so 17 events wait, with a retry after an error/);
    graph = await buildGraph(deps(h, { routines: async () => [{ ...waits, state: 'held', hold: { owner: 'desktop', since: '2026-11-03T21:00:00Z', queuedCount: 17, oldestQueuedAt: '2026-11-02T17:28:56.020Z', oldestAgeMs: 28 * 3600_000 } }] }));
    wf = graph.workflows.find(w => w.id === 'tutor')!;
    assert.equal(wf.status, 'waiting'); assert.match(wf.reason!, /Claude Desktop holds.*17 events wait/);
    graph = await buildGraph(deps(h, { routines: async () => [{ ...waits, waitsForClaude: null }] }));
    wf = graph.workflows.find(w => w.id === 'tutor')!;
    assert.match(wf.reason!, /Waiting to retry after an error/);
    graph = await buildGraph(deps(h, { routines: async () => [{ ...summary('tutor'), state: 'uncertain' as const }] }));
    wf = graph.workflows.find(w => w.id === 'tutor')!;
    assert.equal(wf.status, 'failed');assert.match(wf.reason!, /every later turn waits until it is checked/);
  } finally { h.close(); }
});

test('overview edges come from data one workflow writes and another reads; designed steps do not link', async () => {
  const h = home();
  try {
    const wf = (id: string, steps: object[]) => h.put(`projects/learning/workflows/${id}.json`, JSON.stringify({ id, title: id, purpose: 'p', steps }));
    wf('reader', [{ id: 'notes', title: 'Notes', actor: 'model:luna', trigger: 't', reads: ['Conversations'], writes: ['Reader observations', 'Shared'] },
      { id: 'feed', title: 'Feed', actor: 'script:x', trigger: 't', reads: [], writes: ['Coach events'], status: 'not built' }]);
    wf('tutor', [{ id: 'triage', title: 'Triage', actor: 'agent:tutor', trigger: 't', reads: ['Reader observations', 'Shared'], writes: ['Memory inbox'] }]);
    wf('coach', [{ id: 'turn', title: 'Turn', actor: 'agent:coach', trigger: 't', reads: ['Coach events'], writes: ['Memory inbox'] }]);
    wf('memory', [{ id: 'consolidate', title: 'Consolidate', actor: 'script:c', trigger: 't', reads: ['Memory inbox'], writes: ['Memory notes'] }]);
    const graph = await buildGraph(deps(h));
    const links = Object.fromEntries(graph.links.map(l => [l.id, l.data]));
    assert.deepEqual(links, { 'reader>tutor': ['Reader observations', 'Shared'], 'tutor>memory': ['Memory inbox'], 'coach>memory': ['Memory inbox'] });
  } finally { h.close(); }
});

test('Board results: a weekly review never saved and a partial edition are missing, a complete recall is met', async () => {
  const h = home();
  try {
    h.put('projects/learning/workflows/news.json', JSON.stringify({ id: 'news', title: 'News', purpose: 'p', steps: [
      { id: 'edition', title: 'Edition', actor: 'model:opus', trigger: 't', reads: [], writes: ['Edition'], boardExpects: { output: 'news-edition', due: '07:45' } },
      { id: 'weekly', title: 'Weekly', actor: 'model:luna', trigger: 't', reads: [], writes: ['Prefs'], boardExpects: { output: 'news-weekly', due: 'SU 18:00' } },
      { id: 'recall', title: 'Recall', actor: 'model:sol', trigger: 't', reads: [], writes: ['Topics'], boardExpects: { output: 'work-recall', due: '08:00' } }] }));
    const graph = await buildGraph(deps(h, { outputs: async () => ({ today: '2026-10-29', newsEdition: { date: '2026-10-29', status: 'partial' }, newsWeekly: null,
      workRecall: { date: '2026-10-29', status: 'complete', topics: 3, error: null } }) }));
    const by = (id: string) => graph.steps.find(s => s.id === 'news/' + id)!;
    assert.equal(by('edition').status, 'missing'); assert.match(by('edition').reason!, /partial, not complete/);
    assert.equal(by('weekly').status, 'missing'); assert.match(by('weekly').reason!, /No weekly review has ever been saved/);
    assert.equal(by('recall').status, 'ok');
    // An unknown Board result is refused at load, like any other expectation.
    h.put('projects/learning/workflows/news.json', JSON.stringify({ id: 'news', title: 'News', purpose: 'p', steps: [
      { id: 'x', title: 'X', actor: 'model:x', trigger: 't', reads: [], writes: [], boardExpects: { output: 'nope' } }] }));
    assert.equal((await buildGraph(deps(h))).registryErrors.length, 1);
  } finally { h.close(); }
});

test('work recall accepts partial coverage with topics and shows warnings in the result detail', async () => {
  const h = home();
  try {
    const warnings = ['RECORDS_UNREADABLE', 'WORK_UNQUALIFIED_GITHUB_REFERENCES'];
    const output = { date: '2026-10-29', status: 'partial', topics: 11, error: null as string | null, warnings };
    const check = (workRecall = output) => checkBoardExpectation(deps(h), { output: 'work-recall', due: '08:00' }, NOW,
      async () => ({ today: '2026-10-29', newsEdition: null, newsWeekly: null, workRecall }));
    const result = await check();
    assert.equal(result.met, true);
    assert.match(result.detail, /11 topics written/);
    for (const warning of warnings) assert.ok(result.detail.includes(warning));
    for (const workRecall of [{ ...output, topics: 0 }, { ...output, status: 'failed' }, { ...output, status: 'interrupted' },
      { ...output, status: 'running' }, { ...output, error: 'WORK_MODEL_FAILED' }, { ...output, date: '2026-10-28' }]) {
      assert.equal((await check(workRecall)).met, false);
    }
  } finally { h.close(); }
});

test('with the real registry, a private job stays absent from the whole response', {skip: process.env.REGIE_EXTERNAL_TESTS !== '1'}, async (t) => {
  const real = join(process.env.HOME ?? '', 'projects/learning/workflows');
  const h = home();
  try {
    const { readdirSync, readFileSync } = await import('node:fs');
    let files: string[] = [];
    try { files = readdirSync(real).filter(f => f.endsWith('.json')); } catch { t.skip('no learning registry on this machine'); return; }
    for (const f of files) h.put(`projects/learning/workflows/${f}`, readFileSync(join(real, f), 'utf8'));
    h.put('.codex/automations/sample-q/automation.toml', automation('sample-q', 'PAUSED').replace('name="sample-q name"', 'name="Sample quoklaxia PRIVATE"'));
    h.put('Library/LaunchAgents/com.sample.plixmo-sync.plist', plist('com.sample.plixmo-sync'));
    h.put('.codex/automations/learning-revue-p-dagogique/automation.toml', automation('learning-revue-p-dagogique', 'ACTIVE'));
    const graph = await buildGraph(deps(h, { routines: async () => ['reader', 'tutor', 'coach'].map(id => summary(id)),
      agents: () => [{ role: 'tutor', mode: 'manual', enabled: true, pendingCount: 2, events: [] }] }));
    const text = JSON.stringify(graph);
    for (const secret of ['PROMPT_SENTINEL', 'ARGS_SENTINEL', 'quoklaxia', 'sample-q', 'plixmo', 'PRIVATE']) assert.ok(!new RegExp(`\\b${secret}\\b`).test(text), secret);
    assert.deepEqual(graph.registryErrors, []);
    assert.ok(graph.workflows.filter(w => w.described).length >= 14);
    assert.notEqual(graph.workflows.find(w => w.id === 'tutor')!.status, 'ok');
    assert.ok(graph.links.some(l => l.from === 'reader' && l.to === 'tutor' && l.data.includes('Reader observations')));
  } finally { h.close(); }
});

test('Astra: a Board result is not missing before its due time plus grace; after it, it is', async () => {
  const h = home();
  try {
    h.put('projects/learning/workflows/news.json', JSON.stringify({ id: 'news', title: 'News', purpose: 'p', steps: [
      { id: 'edition', title: 'Edition', actor: 'model:opus', trigger: 't', reads: [], writes: ['Edition'], boardExpects: { output: 'news-edition', due: '07:45', graceMinutes: 75 } },
      { id: 'weekly', title: 'Weekly', actor: 'model:luna', trigger: 't', reads: [], writes: ['Prefs'], boardExpects: { output: 'news-weekly', due: 'SU 18:00', graceMinutes: 120 } }] }));
    const outputs = (today: string) => async () => ({ today, newsEdition: null, newsWeekly: { createdAt: '2026-10-25T17:30:00Z' }, workRecall: null });
    const at = async (iso: string, today: string) => buildGraph(deps(h, { now: () => new Date(iso), outputs: outputs(today) }));
    // 06:00 Paris, edition due 07:45 + 75 min: scheduled, not blocked.
    let graph = await at('2026-10-29T05:00:00Z', '2026-10-29');
    let edition = graph.steps.find(s => s.id === 'news/edition')!;
    assert.equal(edition.status, 'scheduled'); assert.match(edition.reason!, /Due 07:45 Paris time/);
    assert.ok(!graph.blocked.includes('news/edition'));
    // 09:30 Paris, still no edition: missing and blocked.
    graph = await at('2026-10-29T08:30:00Z', '2026-10-29');
    edition = graph.steps.find(s => s.id === 'news/edition')!;
    assert.equal(edition.status, 'missing'); assert.ok(graph.blocked.includes('news/edition'));
    // Sunday 01/11 18:30 Paris (inside the grace): last week's review counts, nothing blocks.
    graph = await at('2026-11-01T17:30:00Z', '2026-11-01');
    assert.equal(graph.steps.find(s => s.id === 'news/weekly')!.status, 'ok');
    assert.ok(!graph.blocked.includes('news/weekly'));
    assert.equal(graph.steps.find(s => s.id === 'news/weekly')!.checks[0].met, true);
    // Sunday 20:30 Paris, this week's review not saved: missing.
    graph = await at('2026-11-01T19:30:00Z', '2026-11-01');
    assert.equal(graph.steps.find(s => s.id === 'news/weekly')!.status, 'missing');
    // A weekly result without a day, or a daily one with a day, is refused at load.
    h.put('projects/learning/workflows/news.json', JSON.stringify({ id: 'news', title: 'News', purpose: 'p', steps: [
      { id: 'x', title: 'X', actor: 'model:x', trigger: 't', reads: [], writes: [], boardExpects: { output: 'news-weekly', due: '18:00' } }] }));
    assert.equal((await buildGraph(deps(h))).registryErrors.length, 1);
  } finally { h.close(); }
});

test('due slots are read in Paris time', async () => {
  const { lastSlot } = await import('../server/workflow-graph');
  assert.equal(lastSlot('07:45', new Date('2026-10-29T05:00:00Z')).toISOString(), '2026-10-29T06:45:00.000Z');
  assert.equal(lastSlot('07:45', new Date('2026-10-29T08:00:00Z')).toISOString(), '2026-10-29T06:45:00.000Z');
  assert.equal(lastSlot('SU 18:00', new Date('2026-11-01T17:30:00Z')).toISOString(), '2026-11-01T17:00:00.000Z');
  assert.equal(lastSlot('SU 18:00', new Date('2026-11-01T16:30:00Z')).toISOString(), '2026-10-25T17:00:00.000Z');
});

test('Astra: Board results unavailable before the due time are never read and leave no unhandled rejection', async () => {
  const h = home();
  const rejections: unknown[] = [], onRejection = (r: unknown) => { rejections.push(r); };
  process.on('unhandledRejection', onRejection);
  try {
    h.put('projects/learning/workflows/news.json', JSON.stringify({ id: 'news', title: 'News', purpose: 'p', steps: [
      { id: 'edition', title: 'Edition', actor: 'model:opus', trigger: 't', reads: [], writes: ['Edition'], boardExpects: { output: 'news-edition', due: '07:45' } },
      { id: 'recall', title: 'Recall', actor: 'model:sol', trigger: 't', reads: [], writes: ['Topics'], boardExpects: { output: 'work-recall', due: '08:00' } }] }));
    let reads = 0;
    const failing = async () => { reads++; throw new Error('store locked'); };
    // 06:00 Paris: nothing is due, so the store is not read at all.
    let graph = await buildGraph(deps(h, { now: () => new Date('2026-10-29T05:00:00Z'), outputs: failing }));
    assert.equal(reads, 0);
    assert.deepEqual(graph.steps.map(s => s.status), ['scheduled', 'scheduled']);
    // 10:00 Paris: both are due, the store fails once, both read as unknown with the cause, nothing blocks.
    graph = await buildGraph(deps(h, { now: () => new Date('2026-10-29T09:00:00Z'), outputs: failing }));
    assert.equal(reads, 1);
    for (const s of graph.steps) { assert.equal(s.status, 'unknown'); assert.match(s.reason!, /could not be read: store locked/); }
    assert.deepEqual(graph.blocked, []);
    await new Promise(r => setTimeout(r, 20));
    assert.deepEqual(rejections, [], 'no unhandled rejection');
  } finally { process.off('unhandledRejection', onRejection); h.close(); }
});

/* ---------- Workflows v5 (29/10): list, data map, one page per workflow ---------- */

type V5Graph = import('../shared/workflow-graph').WorkflowGraph;
function v5Graph(): V5Graph {
  const w = (id: string, status: string, extra: Record<string, unknown> = {}) => ({ id, title: id[0].toUpperCase() + id.slice(1), purpose: `Purpose of ${id}.`, status, described: true, note: null,
    stepIds: [], trigger: 'Every day at 07:45', lastRunAt: null, reason: status === 'ok' ? null : `Reason for ${id}.`, runs: [], where: ['board'], routineId: null, ...extra });
  const step = (workflowId: string, id: string, reads: string[], writes: string[], status = 'ok') => ({ id: `${workflowId}/${id}`, workflowId, title: `Step ${id}`, does: `Does ${id}.`, actor: 'model:gpt-6-luna',
    trigger: '', schedule: null, model: 'gpt-6-luna', status, lastRunAt: null, reason: null, source: null, routineHref: null, reads, writes, checks: [] });
  return {
    observedAt: '2026-10-29T15:00:00Z', stores: [], edges: [], blocked: [], coverage: ['c'], registryErrors: [], links: [],
    data: {
      'Reader observations': { label: 'Reader notes', what: 'Short technical notes.', example: 'An unaided design proposal (27/10).' },
      'Reader notes': { label: 'Reader notes', what: 'Short technical notes.', example: 'An unaided design proposal (27/10).' },
      'MEMORY.md': { label: 'Shared memory', what: 'One file of facts every agent reads when it starts.', example: 'Answer in English.', everyAgent: true },
      'Tutor triage': { label: 'Notes worth a page', what: 'What the Tutor keeps.', example: null },
    },
    workflows: [
      w('reader', 'ok', { runs: [{ at: '2026-10-29T03:00:00Z', result: 'ok', document: true }, { at: '2026-10-28T03:00:00Z', result: 'failed', document: true }], routineId: 'reader' }),
      w('tutor', 'waiting', { routineId: 'tutor' }),
      w('memory', 'failed', { where: ['launchd'], runs: [{ at: '2026-10-29T10:00:00Z', result: 'unrecorded', document: false }] }),
      w('watch', 'unknown', { where: ['launchd', 'cloud'], runs: [{ at: '2026-10-29', result: 'unrecorded', document: true }], routineId: 'watch' }),
      w('prefs', 'paused', { where: ['codex'] }),
      w('job-codex-x', 'unknown', { described: false, where: ['codex'] }),
    ],
    steps: [
      step('reader', 'export', ['Conversations'], ['Batches']), step('reader', 'notes', ['Batches'], ['Reader notes']), step('reader', 'deliver', ['Reader notes'], ['Reader observations']),
      step('tutor', 'triage', ['Reader observations'], ['Tutor triage'], 'waiting'), step('tutor', 'pages', ['Tutor triage'], ['Memory inbox']),
      step('memory', 'merge', ['Memory inbox'], ['MEMORY.md'], 'failed'),
      step('watch', 'run', ['Plan'], ['Digest']),
      step('prefs', 'review', ['Edition'], ['Preferences']),
      step('job-codex-x', 'run', [], []),
    ],
  } as unknown as V5Graph;
}
const withWindow = async <T>(fn: () => Promise<T> | T): Promise<T> => {
  const g = globalThis as { window?: unknown };
  const had = 'window' in g, old = g.window;
  g.window = { location: { pathname: '/workflows', search: '' }, addEventListener() {}, removeEventListener() {}, dispatchEvent() { return true; } };
  try { return await fn(); } finally { if (had) g.window = old; else delete g.window; }
};

test('v5 server: runs, where it runs, the routine behind it and the data dictionary; _data.json is not a workflow file', async () => {
  const h = home();
  try {
    const log = h.put('logs/job.log', 'done');
    h.put('Library/LaunchAgents/com.test.job.plist', plist('com.test.job', `<key>StartInterval</key><integer>3600</integer><key>StandardOutPath</key><string>${log}</string>`));
    h.put('.codex/automations/a/automation.toml', automation('a', 'ACTIVE'));
    h.put('.codex/automations/a/memory.md', 'free text');
    h.put('projects/learning/workflows/_data.json', JSON.stringify({ v: 1, data: {
      'Shared notes': { label: 'Notes', what: 'Notes both read.', example: null },
      'MEMORY.md': { label: 'Shared memory', what: 'Facts.', example: 'x', everyAgent: true },
      'Quoklaxia slots': { label: 'Quoklaxia slots', what: 'Private.', example: null },
    } }));
    h.put('projects/learning/workflows/one.json', JSON.stringify({ id: 'one', title: 'One', purpose: 'Writes notes.', steps: [
      { id: 'write', title: 'Write', actor: 'script:job', trigger: 'Hourly', reads: [], writes: ['Shared notes'], source: { kind: 'launchd', id: 'com.test.job' } },
      { id: 'cloud', title: 'Cloud', actor: 'agent:claude', trigger: 'Daily', reads: [], writes: [], source: { kind: 'cloud', id: 'prep' } }] }));
    h.put('projects/learning/workflows/coach.json', JSON.stringify({ id: 'coach', title: 'Coach', purpose: 'Decide.', steps: [
      { id: 'turn', title: 'Turn', actor: 'agent:coach', trigger: 'Every 6 h', reads: ['Shared notes'], writes: [], source: { kind: 'board', id: 'coach' } }] }));
    const routine: RoutineSummary = { id: 'coach', title: 'Coach', purpose: '', detailHref: '', enabled: true, state: 'idle',
      schedule: { text: null, nextAt: null, timezone: 'Europe/Paris', basis: 'unknown' }, execution: [], lastRun: null,
      recentRuns: [{ at: '2026-10-29T08:00:00Z', outcome: 'complete', document: true }, { at: '2026-10-28T08:00:00Z', outcome: 'partial', document: false },
        { at: '2026-10-27T08:00:00Z', outcome: 'unknown', document: true }, { at: null, outcome: 'running', document: false }] };
    const graph = await buildGraph(deps(h, { routines: async () => [routine], launchctl: async () => '-\t0\tcom.test.job\n' }));
    assert.deepEqual(graph.registryErrors, [], '_data.json is skipped by the registry');
    const one = graph.workflows.find(w => w.id === 'one')!, coach = graph.workflows.find(w => w.id === 'coach')!;
    assert.deepEqual(one.where, ['launchd', 'cloud']);
    assert.equal(one.runs.length, 1); assert.equal(one.runs[0].result, 'ok', 'launchd exit 0 is a result');
    assert.equal(one.routineId, null);
    assert.equal(coach.routineId, 'coach'); assert.deepEqual(coach.where, ['board']);
    assert.deepEqual(coach.runs.map(r => r.result), ['ok', 'partial', 'unrecorded', 'unrecorded']);
    assert.equal(coach.runs[2].document, true);
    const codex = graph.workflows.find(w => w.id === 'job-codex-a')!;
    assert.deepEqual(codex.runs.map(r => r.result), ['unrecorded'], 'a Codex note is free text: run seen, result not recorded');
    assert.deepEqual(codex.where, ['codex']);
    assert.equal(graph.data['Shared notes'].label, 'Notes');
    assert.equal(graph.data['MEMORY.md'].everyAgent, true);
    assert.ok(!JSON.stringify(graph).includes('Quoklaxia'), 'a private data entry never reaches the response');
  } finally { h.close(); }
});

test('v5 list squares: hollow means a run without a recorded result, empty means no run seen', async () => {
  const { runSquares, runWords } = await import('../src/lib/workflowGraph');
  const squares = runSquares([{ at: '2026-10-29T08:00:00Z', result: 'ok', document: true }, { at: '2026-10-28', result: 'unrecorded', document: true },
    { at: '2026-10-27T08:00:00Z', result: 'partial', document: false }, { at: '2026-10-26T08:00:00Z', result: 'failed', document: false }]);
  assert.deepEqual(squares.map(s => s.kind), ['empty', 'empty', 'empty', 'failed', 'amber', 'hollow', 'ok'], 'oldest left, newest right');
  assert.equal(squares[0].title, 'No run seen');
  assert.match(squares[5].title, /Document available · result not recorded/);
  assert.equal(runWords({ at: null, result: 'unrecorded', document: false }), 'Run seen · result not recorded');
  assert.deepEqual(runSquares([]).map(s => s.kind), Array(7).fill('empty'));
  assert.equal(runSquares(Array.from({ length: 9 }, () => ({ at: null, result: 'ok' as const, document: false }))).length, 7);
});

test('v5 routes: one Workflows entry; /routines redirects to /workflows, keeping the document', async () => {
  const { parseRoute, paths, routineRedirect } = await import('../src/router');
  assert.deepEqual(parseRoute('/workflows'), { view: 'workflowGraph', tab: 'list', focus: null, only: null });
  assert.deepEqual(parseRoute('/workflows?tab=map&focus=data%3AShared%20memory&only=reader'), { view: 'workflowGraph', tab: 'map', focus: 'data:Shared memory', only: 'reader' });
  assert.deepEqual(parseRoute('/workflows/reader?document=pass-x'), { view: 'workflows', id: 'reader', document: 'pass-x' });
  assert.deepEqual(parseRoute('/routines'), { view: 'legacy-routine', id: null, query: '' });
  const legacy = parseRoute('/routines/brief?document=edition-1') as { id: string; query: string };
  assert.equal(routineRedirect(legacy.id, legacy.query), '/workflows/morning-brief?document=edition-1');
  assert.equal(routineRedirect('watch', ''), '/workflows/watch');
  assert.equal(routineRedirect(null, ''), '/workflows');
  assert.equal(paths.workflows('coach'), '/workflows/coach');
  assert.equal(paths.workflowGraph({ tab: 'map', focus: 'tutor' }), '/workflows?tab=map&focus=tutor');
  const { SIDEBAR_PAGES } = await import('../src/lib/sidebarPreferences');
  assert.ok(!(SIDEBAR_PAGES as readonly string[]).includes('workflows'), 'Routines is gone from the navigation');
  const { findWorkflow } = await import('../src/lib/workflowGraph');
  assert.equal(findWorkflow(v5Graph(), 'watch')?.id, 'watch');
  assert.equal(findWorkflow(v5Graph(), 'nothing'), null);
});

test('v5 list: rows link to their page, filters by status and place, paused and undescribed jobs fold at the end', async () => {
  const { WorkflowList, AttentionLine } = await import('../src/components/WorkflowList');
  const { groupWorkflows } = await import('../src/lib/workflowGraph');
  const graph = v5Graph(), noop = () => {};
  await withWindow(() => {
    const line = renderToStaticMarkup(createElement(AttentionLine, { graph }));
    assert.match(line, /2 workflows need attention:/);
    assert.match(line, /href="\/workflows\/memory"/);
    const all = localizedMarkup(createElement(WorkflowList, { graph, filters: { status: 'all', place: 'all' }, groups: new Set<'paused' | 'other'>(), onToggleGroup: noop }));
    assert.deepEqual([...all.matchAll(/class="wg-row__title">([^<]+)/g)].map(m => m[1]), ['Memory', 'Tutor', 'Reader', 'Watch'], 'need first; paused and other folded');
    assert.match(all, /Paused \(1\)/); assert.match(all, /Other jobs on this Mac \(1\)/);
    assert.match(all, /href="\/workflows\/reader"/);
    assert.match(all, /Mac job \+ Cloud/);
    assert.match(all, /Result not recorded/); assert.ok(!/>Unknown</.test(all), 'no grey mystery word');
    assert.equal((all.match(/class="wg-sq /g) ?? []).length, 28, '7 squares per shown row');
    assert.match(all, /wg-sq--hollow" title="[^"]*Document available · result not recorded/);
    assert.ok(!all.includes('Reason for reader'), 'no reason on a working row');
  });
  assert.deepEqual(groupWorkflows(graph, { status: 'attention', place: 'all' }).main.map(w => w.id), ['memory', 'tutor']);
  assert.deepEqual(groupWorkflows(graph, { status: 'works', place: 'all' }).main.map(w => w.id), ['reader']);
  const unrecorded = groupWorkflows(graph, { status: 'unrecorded', place: 'all' });
  assert.deepEqual([...unrecorded.main, ...unrecorded.other].map(w => w.id), ['watch', 'job-codex-x']);
  const mac = groupWorkflows(graph, { status: 'all', place: 'launchd' });
  assert.deepEqual(mac.main.map(w => w.id), ['memory', 'watch']);
  assert.deepEqual(groupWorkflows(graph, { status: 'all', place: 'codex' }).paused.map(w => w.id), ['prefs']);
});

test('v5 data map: shared data only, focus lights direct links, "show only" keeps one workflow and its neighbours, layout fits', async () => {
  const { sharedData, mapGraph, layoutMap, focusOf } = await import('../src/lib/workflowGraph');
  const graph = v5Graph();
  const shared = sharedData(graph);
  assert.deepEqual(shared.map(d => d.label).sort(), ['Memory inbox', 'Reader notes', 'Shared memory'], 'internal data (Batches, Notes worth a page) stays inside its workflow');
  const notes = shared.find(d => d.label === 'Reader notes')!;
  assert.deepEqual(notes.writers, ['reader']); assert.deepEqual(notes.readers, ['tutor'], 'two names with one label are one pill');
  const all = mapGraph(graph);
  assert.ok(!all.nodes.some(n => n.id === 'job-codex-x'), 'undescribed jobs are not on the map');
  const lit = focusOf(all.edges, 'tutor')!;
  assert.deepEqual([...lit.nodes].sort(), ['data:Memory inbox', 'data:Reader notes', 'tutor']);
  const only = mapGraph(graph, 'memory');
  assert.deepEqual(only.nodes.map(n => n.id).sort(), ['data:Memory inbox', 'data:Shared memory', 'memory', 'tutor']);
  for (const width of [1100, 600]) {
    const layout = layoutMap(all, width);
    assert.equal(layout.nodes.length, all.nodes.length);
    for (const p of layout.nodes) assert.ok(p.x >= 0 && p.x + p.w <= width + 0.5, `${p.node.id} inside ${width}px`);
    for (const a of layout.nodes) for (const b of layout.nodes) if (a !== b) assert.ok(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y, `${a.node.id} overlaps ${b.node.id}`);
    const y = (id: string) => layout.nodes.find(p => p.node.id === id)!.y;
    assert.ok(y('reader') < y('data:Reader notes') && y('data:Reader notes') < y('tutor'), 'writer above data above reader');
    const rows = new Map<number, Set<string>>();
    for (const p of layout.nodes) rows.set(p.layer, (rows.get(p.layer) ?? new Set()).add(p.node.kind));
    assert.ok([...rows.values()].every(k => k.size === 1), 'a row holds workflows or data, never both');
  }
});

test('v5 data panel uses _data.json: definition, example, written by, read by; Shared memory adds every agent', async () => {
  const { DataPanel, WorkflowPanel } = await import('../src/components/DataMap');
  const { sharedData } = await import('../src/lib/workflowGraph');
  const graph = v5Graph(), byId = (id: string) => graph.workflows.find(w => w.id === id)!;
  const memory = sharedData(graph).find(d => d.label === 'Shared memory')!;
  const html = await withWindow(() => renderToStaticMarkup(createElement(DataPanel, { data: memory, writers: [byId('memory')], readers: [], onFocus: () => {} })));
  assert.match(html, /<h2[^>]*>Shared memory<\/h2>/);
  assert.match(html, /One file of facts every agent reads when it starts\./);
  assert.match(html, /Example<\/span>Answer in English\./);
  assert.match(html, /Written by<\/h3><ul[^>]*><li><button[^>]*>.*Memory<\/button>/);
  assert.match(html, /Every agent, when it starts\./);
  const notes = sharedData(graph).find(d => d.label === 'Reader notes')!;
  const two = await withWindow(() => renderToStaticMarkup(createElement(DataPanel, { data: notes, writers: [byId('reader')], readers: [byId('tutor')], onFocus: () => {} })));
  assert.ok(!two.includes('every agent'));
  const wf = await withWindow(() => localizedMarkup(createElement(WorkflowPanel, { graph, workflow: byId('tutor'), onOnly: () => {} })));
  assert.match(wf, /Waiting/); assert.match(wf, /Reason for tutor\./); assert.match(wf, /<li>Step triage<\/li><li>Step pages<\/li>/);
  assert.match(wf, /href="\/workflows\/tutor"[^>]*>Open workflow/);
});

test('v5 workflow page: header, steps with plain data labels, runs in words, settings folded; no runs × steps grid', async () => {
  const { WorkflowPage } = await import('../src/components/WorkflowPage');
  const { I18nProvider } = await import('../src/i18n');
  const graph = v5Graph(), tutor = graph.workflows.find(w => w.id === 'tutor')!, watch = graph.workflows.find(w => w.id === 'watch')!;
  const html = await withWindow(() => renderToStaticMarkup(createElement(I18nProvider, null, createElement(WorkflowPage, { graph, workflow: tutor, document: null, detail: null }))));
  assert.match(html, /<h1[^>]*>Tutor<\/h1>/); assert.match(html, /Purpose of tutor\./); assert.match(html, /Waiting/); assert.match(html, /Reason for tutor\./);
  assert.match(html, /Every day at 07:45/); assert.match(html, /Board agent/);
  assert.deepEqual([...html.matchAll(/wp-step__title">([^<]+)/g)].map(m => m[1]), ['Step triage', 'Step pages']);
  assert.match(html, /title="What the Tutor keeps\.">Notes worth a page</, 'internal data shows its plain label and definition');
  assert.match(html, /Starts from[\s\S]*href="\/workflows\?tab=map&amp;focus=data%3AReader\+notes">Reader notes</, 'shared data links to the map');
  const order = ['aria-label="Steps"', 'aria-label="Runs"', '<details class="wp-section wp-settings"'].map(s => html.indexOf(s));
  assert.ok(order.every(i => i > 0) && order[0] < order[1] && order[1] < order[2], 'steps, then runs, then settings folded');
  assert.ok(!/<details[^>]*open/.test(html), 'settings start closed');
  assert.ok(!/wp-grid|runs ×|grid-template-rows/.test(html), 'no runs × steps grid');
  const page = await withWindow(() => renderToStaticMarkup(createElement(I18nProvider, null, createElement(WorkflowPage, { graph, workflow: watch, document: null, detail: null }))));
  assert.match(page, /Document available · result not recorded/);
  // A run with a document but no recorded result, from the routine detail.
  const detail = { runs: [{ id: 'report-2026-10-29', startedAt: null, finishedAt: null, outcome: 'unknown', cause: 'Document disponible ; heures et résultat du processus non enregistrés.', output: { label: 'Veille', href: '/routines/watch?document=report-2026-10-29', kind: 'document' }, execution: [] },
    { id: 'process-1', startedAt: null, finishedAt: '2026-10-28T05:06:00Z', outcome: 'failed', cause: 'VEILLE_EXIT_1', output: null, execution: [] }],
    sources: { items: [], editable: false, version: null, reason: null }, settings: { registryId: null, editable: false, entry: null, reason: null }, stages: [], execution: [], schedule: { text: null, nextAt: null } } as never;
  const withRuns = await withWindow(() => renderToStaticMarkup(createElement(I18nProvider, null, createElement(WorkflowPage, { graph, workflow: watch, document: null, detail }))));
  assert.match(withRuns, /Thu 29 Oct<\/span><span class="wp-run__result">Document available · result not recorded/);
  assert.match(withRuns, /Open document/);
  assert.match(withRuns, /Failed[^<]*<\/span>.*The program exited with code 1\./);
  assert.ok(!withRuns.includes('Document disponible'), 'server notes in French are not shown as causes');
});

test('v5: no private name in the graph response, even from the data dictionary or a run', async () => {
  const h = home();
  try {
    h.put('projects/learning/workflows/_data.json', JSON.stringify({ v: 1, data: { 'Plixmo log': { label: 'Plixmo', what: 'x', example: null }, Notes: { label: 'Notes', what: 'Blorpixed back', example: null } } }));
    h.put('projects/learning/workflows/one.json', JSON.stringify({ id: 'one', title: 'One', purpose: 'p', steps: [{ id: 's', title: 'S', actor: 'script:x', trigger: 't', reads: ['Notes'], writes: ['Plixmo log'] }] }));
    h.put('.codex/automations/plixmo-sync/automation.toml', automation('plixmo-sync', 'ACTIVE'));
    h.put('.codex/automations/plixmo-sync/memory.md', 'x');
    const text = JSON.stringify(await buildGraph(deps(h)));
    for (const secret of ['Plixmo', 'plixmo', 'Blorpix', 'PROMPT_SENTINEL']) assert.ok(!text.includes(secret), secret);
  } finally { h.close(); }
});

test('Astra: a _data.json symlinked outside the registry folder is not read', async () => {
  const h = home();
  try {
    const outside = h.put('elsewhere/data.json', JSON.stringify({ v: 1, data: { Notes: { label: 'OUTSIDE_REGISTRY_SENTINEL', what: 'OUTSIDE_REGISTRY_SENTINEL', example: null } } }));
    h.put('projects/learning/workflows/one.json', JSON.stringify({ id: 'one', title: 'One', purpose: 'p', steps: [{ id: 's', title: 'S', actor: 'script:x', trigger: 't', reads: ['Notes'], writes: [] }] }));
    const { symlinkSync } = await import('node:fs');
    symlinkSync(outside, join(h.registry, '_data.json'));
    const graph = await buildGraph(deps(h));
    assert.deepEqual(graph.data, {});
    assert.ok(!JSON.stringify(graph).includes('OUTSIDE_REGISTRY_SENTINEL'));
  } finally { h.close(); }
});

test('Astra: a deep link /routines/<key>?document=<id> opens that document once the runs arrive', async () => {
  const { parseRoute, routineRedirect } = await import('../src/router');
  const legacy = parseRoute('/routines/watch?document=report-2026-10-29') as { id: string; query: string };
  const to = routineRedirect(legacy.id, legacy.query);
  assert.equal(to, '/workflows/watch?document=report-2026-10-29');
  const route = parseRoute(to) as { view: string; id: string; document: string };
  assert.deepEqual(route, { view: 'workflows', id: 'watch', document: 'report-2026-10-29' });
  const { openRunId, WorkflowPage } = await import('../src/components/WorkflowPage');
  // Before the runs load there is nothing to open; when they arrive, the named run opens without a click.
  assert.equal(openRunId([], undefined, route.document), null);
  const rows = [{ id: 'process-1', documentId: null }, { id: 'report-2026-10-29', documentId: 'report-2026-10-29' }];
  assert.equal(openRunId(rows, undefined, route.document), 'report-2026-10-29');
  assert.equal(openRunId(rows, null, route.document), null, 'a click that closes it wins');
  assert.equal(openRunId(rows, undefined, null), null);
  const graph = v5Graph(), watch = graph.workflows.find(w => w.id === 'watch')!;
  const detail = { runs: [{ id: 'report-2026-10-29', startedAt: null, finishedAt: null, outcome: 'unknown', cause: null, output: { label: 'Veille', href: '/routines/watch?document=report-2026-10-29', kind: 'document' }, execution: [] }],
    sources: { items: [], editable: false, version: null, reason: null }, settings: { registryId: null, editable: false, entry: null, reason: null }, stages: [], execution: [], schedule: { text: null, nextAt: null } } as never;
  const { I18nProvider } = await import('../src/i18n');
  const html = await withWindow(() => renderToStaticMarkup(createElement(I18nProvider, null, createElement(WorkflowPage, { graph, workflow: watch, document: route.document, detail }))));
  assert.match(html, /aria-expanded="true"[^>]*>Open document/);
  assert.match(html, /class="wp-run__detail"/, 'the document view is rendered, so its request starts');
});

test('Astra: a launchd job still running (PID 12345, last exit 0, log present) reads "Running now", never a success', async () => {
  const h = home();
  try {
    const log = h.put('logs/job.log', 'started');
    h.put('Library/LaunchAgents/com.test.job.plist', plist('com.test.job', `<key>StartInterval</key><integer>3600</integer><key>StandardOutPath</key><string>${log}</string>`));
    const graph = await buildGraph(deps(h, { launchctl: async () => '12345\t0\tcom.test.job\n' }));
    const job = graph.workflows.find(w => w.id === 'job-launchd-com-test-job')!;
    assert.deepEqual(job.runs, [{ at: null, result: 'running', document: false }]);
    assert.ok(!job.runs.some(r => r.result === 'ok'), 'no success claimed for a run in progress');
    const { runSquares, outcomeResult } = await import('../src/lib/workflowGraph');
    const last = runSquares(job.runs).at(-1)!;
    assert.deepEqual(last, { kind: 'running', title: 'Running now' });
    assert.equal(outcomeResult('running'), 'running');
    // Once the run ends (no PID), the last exit code is its result.
    const done = await buildGraph(deps(h, { launchctl: async () => '-\t0\tcom.test.job\n' }));
    assert.equal(done.workflows.find(w => w.id === 'job-launchd-com-test-job')!.runs[0].result, 'ok');
  } finally { h.close(); }
});

test('Astra: a ?document= that no listed run produced (a Reader batch) is requested and shown; a private one is not available', async () => {
  const { strayDocument, DocumentPanelView, WorkflowPage } = await import('../src/components/WorkflowPage');
  const rows = [{ documentId: 'pass-abc' }];
  assert.equal(strayDocument(rows, 'batch-xyz'), 'batch-xyz');
  assert.equal(strayDocument(rows, 'pass-abc'), null, 'a run document opens in its run');
  assert.equal(strayDocument(rows, null), null);
  // The page renders the panel, so its request starts: the reader detail lists one run, not the batch.
  const graph = v5Graph(), reader = graph.workflows.find(w => w.id === 'reader')!;
  const detail = { runs: [{ id: 'r1', startedAt: '2026-10-29T03:00:00Z', finishedAt: '2026-10-29T03:05:00Z', outcome: 'complete', cause: null, output: { label: 'Bilan', href: '/routines/reader?document=pass-abc', kind: 'document' }, execution: [] }],
    sources: { items: [], editable: false, version: null, reason: null }, settings: { registryId: null, editable: false, entry: null, reason: null }, stages: [], execution: [], schedule: { text: null, nextAt: null } } as never;
  const { I18nProvider } = await import('../src/i18n');
  const html = await withWindow(() => renderToStaticMarkup(createElement(I18nProvider, null, createElement(WorkflowPage, { graph, workflow: reader, document: 'batch-xyz', detail }))));
  assert.match(html, /<h2 class="wp-h">Runs<\/h2><section class="wp-doc"[^>]*><p class="wp-quiet">Reading the document…/);
  const shown = await withWindow(() => renderToStaticMarkup(createElement(I18nProvider, null, createElement(DocumentPanelView, { doc: { title: 'Observations du Lecteur', markdown: '# Observations\n\nOne note.', redacted: false, truncated: false }, failed: false }))));
  assert.match(shown, /Observations du Lecteur/); assert.match(shown, /One note\./);
  const missing = renderToStaticMarkup(createElement(DocumentPanelView, { doc: null, failed: true }));
  assert.match(missing, /This document is not available\./);
});

test('Astra: the document API returns 404 for a private Reader batch and serves a visible one', async () => {
  const h = home(), dataDir = join(h.root, 'data');
  mkdirSync(dataDir, { recursive: true });
  const db = new BoardStore(join(dataDir, 'board.sqlite'));
  const service = new BoardService({ home: h.root, dataDir, demo: true, port: 47831, config: { sessionRoots: [], personal: { learningRoot: join(h.root, 'projects/learning'), memoryRoot: join(h.root, 'memory') } } } as never, db);
  try {
    const put = (id: string, text: string) => db.db.prepare('INSERT INTO personal_reader_batches (id, input_hash, state, payload) VALUES (?, ?, ?, ?)').run(id, 'h-' + id, 'delivered', JSON.stringify({ id, observations: [{ nature: 'attempt', text, sources: [] }] }));
    put('batch-public', 'A visible note.'); put('batch-private', 'Sample quoklaxia note.');
    const api = createApi(service), key = (id: string) => 'batch-' + Buffer.from(id).toString('base64url');
    const ok = await api.request('/api/workflows/reader/documents/' + key('batch-public'));
    assert.equal(ok.status, 200); assert.match(JSON.stringify(await ok.json()), /A visible note\./);
    const hidden = await api.request('/api/workflows/reader/documents/' + key('batch-private'));
    assert.equal(hidden.status, 404);
    assert.ok(!(await hidden.text()).includes('quoklaxia'));
  } finally {
    service.workflowSettings.stop(); service.inputDelivery.stop();
    await Promise.all([service.personalAgents.shutdown(), service.personalAgentInputs.shutdown(), service.personalReaderJobs.shutdown(), service.nativeChat.shutdown(), service.companion.shutdown(), service.coordination.shutdown(), service.continuations.shutdown()]);
    db.close(); h.close();
  }
});

test('a native job that says nothing about its run does not hide what the Board observed', () => {
  const job = (status: string, plainReason: string | null) => ({ status, plainReason, schedule: null, model: null, lastRunAt: null, runs: [] }) as never;
  const merged = merge(job('ok', null), job('unknown', 'Its run notes are free text.'));
  assert.equal(merged.status, 'ok');
  assert.equal(merged.plainReason, null);
  assert.equal(merge(job('ok', null), job('failed', 'It failed.')).status, 'failed', 'a native failure still shows');
  assert.equal(merge(job('ok', null), job('paused', 'Paused.')).status, 'paused');
});

// 1/11: the weekly review was saved at 17:57 Paris for the Sunday 18:00 slot and counted as missing all week.
test('a weekly review saved a few minutes before its slot counts for that week, and last week\'s does not', async () => {
  const e = { output: 'news-weekly', due: 'SU 18:00' } as never;
  const now = new Date('2026-11-01T22:00:00Z');
  const check = (createdAt: string) => checkBoardExpectation({} as never, e, now, async () => ({ today: '2026-11-01', newsEdition: null, newsWeekly: { createdAt }, workRecall: null }));
  assert.equal((await check('2026-11-01T16:57:53Z')).met, true);
  assert.equal((await check('2026-10-25T17:30:00Z')).met, false);
});

test('local privacy rules guard independent workflow steps, data definitions and stray documents', async () => {
  const { WorkflowPage, DocumentPanelView } = await import('../src/components/WorkflowPage');
  const { I18nProvider } = await import('../src/i18n');
  const { setPrivateWords, setPrivateWordsReader, emptyPrivateWords } = await import('../shared/private-text');
  const rules = { words: ["Zorbax"], phrases: [], allow: [] };
  setPrivateWordsReader(() => rules);
  setPrivateWords(rules);
  try {
    const graph = v5Graph(), workflow = graph.workflows.find(item => item.id === 'watch')!;
    const render = () => withWindow(() => renderToStaticMarkup(createElement(I18nProvider, null, createElement(WorkflowPage, { graph, workflow, document: null, detail: null }))));
    const step = graph.steps.find(item => item.workflowId === workflow.id)!;
    step.title = "Zorbax step";
    assert.doesNotMatch(await render(), /Zorbax/);
    step.title = 'Safe step';
    const key = step.reads[0] ?? step.writes[0];
    if (key) {
      graph.data[key] = { label: 'Safe data', what: "Zorbax data definition", example: null };
      assert.doesNotMatch(await render(), /Zorbax/);
    }
    const html = renderToStaticMarkup(createElement(I18nProvider, null, createElement(DocumentPanelView, { doc: { title: 'Safe document', markdown: "Zorbax notes", redacted: false, truncated: false }, failed: false })));
    assert.doesNotMatch(html, /Zorbax/);
  } finally { const empty = emptyPrivateWords(); setPrivateWordsReader(() => empty); setPrivateWords(empty); }
});
