import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { buildGraph, type GraphDeps } from '../server/workflow-graph';
import { cronText } from '../server/workflow-claude-tasks';
import { BoardStore } from '../server/store';
import { AttentionStore } from '../server/attention';
import { WorkflowRepair } from '../server/workflow-repair';
import type { RegistryStep } from '../shared/workflow-graph';
import type { RoutineSummary } from '../shared/workflow-details';
import './fixtures/private-routines';

/** A fake home: task folders, Claude's task registry and run sessions. Never the real ~/.claude. */
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'claude-tasks-'));
  const put = (rel: string, text: string, mtime?: string) => {
    const p = join(root, rel); mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, text);
    if (mtime) utimesSync(p, new Date(mtime), new Date(mtime));
    return p;
  };
  const org = join('Library/Application Support/Claude/claude-code-sessions', randomUUID(), randomUUID());
  const task = (id: string) => put(`.claude/scheduled-tasks/${id}/SKILL.md`, `---\nname: ${id}\ndescription: Weekly.\n---\nPROMPT_SENTINEL do the secret work.`);
  const output = (id: string, at: string) => {
    const day = at.slice(0, 10), dir = join(root, `.claude/scheduled-tasks/${id}/outputs/${day}`);
    put(`.claude/scheduled-tasks/${id}/outputs/${day}/report.md`, 'Report.', at);
    utimesSync(dir, new Date(at), new Date(at)); utimesSync(dirname(dir), new Date(at), new Date(at));
  };
  const registry = (tasks: Record<string, unknown>[], folder = org) =>
    put(join(folder, 'scheduled-tasks.json'), JSON.stringify({ scheduledTasks: tasks, recordedSkips: {} }));
  const entry = (id: string, more: Record<string, unknown> = {}) => ({ id, displayName: `${id} name`, cronExpression: '30 20 * * 0', enabled: true,
    filePath: join(root, `.claude/scheduled-tasks/${id}/SKILL.md`), createdAt: 1, lastRunAt: null, lastScheduledFor: null, cwd: root, notifySessionId: 'x', ...more });
  const session = (taskId: string, started: string, finished: string | null, category: string | null, more: Record<string, unknown> = {}, folder = org, sessionId = 'local_' + randomUUID()) => {
    put(join(folder, sessionId + '.json'), JSON.stringify({ sessionId, cliSessionId: randomUUID(), scheduledTaskId: taskId, title: 'Run', cwd: root,
      createdAt: Date.parse(started), ...(finished ? { lastTurnEdgeAt: Date.parse(finished) } : {}),
      postTurnSummary: category ? { status_category: category, status_detail: `Run ${category}.`, needs_action: category === 'blocked' ? 'Approve the tool call.' : '', summarizes_uuid: randomUUID() } : null,
      promptAppendSnapshot: 'PROMPT_SENTINEL', ...more }));
    return sessionId;
  };
  const registryDir = join(root, 'projects/learning/workflows');
  const workflow = (steps: Partial<RegistryStep>[], id = 'teaching-review') => put(`projects/learning/workflows/${id}.json`, JSON.stringify({ id, title: 'Teaching review', purpose: 'Review the week.',
    steps: steps.map(s => ({ title: s.id, actor: 'model:claude-opus-5-5', trigger: 'Sunday', reads: [], writes: [], ...s })) }));
  return { root, org, put, task, output, registry, entry, session, workflow, registryDir, close: () => rmSync(root, { recursive: true, force: true }) };
}
const deps = (f: ReturnType<typeof fixture>, now: string, more: Partial<GraphDeps> = {}): GraphDeps =>
  ({ home: f.root, registryDir: f.registryDir, launchctl: async () => '', now: () => new Date(now), ...more });

test('cron lines read in plain English', () => {
  assert.equal(cronText('30 20 * * 0'), 'Every Sun at 20:30');
  assert.equal(cronText('0 8 * * *'), 'Every day at 08:00');
  assert.equal(cronText('0 9 * * 1-5'), 'Every Mon, Tue, Wed, Thu, Fri at 09:00');
  assert.equal(cronText('0 9 * * 0-6'), 'Every day at 09:00');
  assert.equal(cronText('*/15 * * * *'), 'Every 15 minutes');
  assert.equal(cronText('0 */6 * * *'), 'Every 6 hours');
  assert.equal(cronText('0 0 1 * *'), 'Custom schedule');
  assert.equal(cronText(null), null);
});

test('a claude-task step takes the last run state and time; prompts never reach the response', async () => {
  const f = fixture();
  try {
    f.task('learning-revue-pedagogique'); f.task('paris-events'); f.task('veille-plixmo');
    f.put('.claude/scheduled-tasks/not-a-task/notes.md', 'No SKILL.md here.');
    f.registry([f.entry('learning-revue-pedagogique', { lastRunAt: '2026-11-15T19:35:06.613Z' }), f.entry('paris-events', { cronExpression: '30 7 * * *' })]);
    f.session('learning-revue-pedagogique', '2026-11-08T19:35:00Z', '2026-11-08T19:41:00Z', 'completed');
    const id = f.session('learning-revue-pedagogique', '2026-11-15T19:35:06.612Z', '2026-11-15T19:42:47Z', 'completed');
    // A migrated copy of the same session in another account folder is one run.
    const other = join('Library/Application Support/Claude/claude-code-sessions', randomUUID(), randomUUID());
    f.session('learning-revue-pedagogique', '2026-11-15T19:35:06.612Z', '2026-11-15T19:40:00Z', 'completed', {}, other, id);
    f.workflow([{ id: 'report', source: { kind: 'claude-task', id: 'learning-revue-pedagogique' } }]);
    const graph = await buildGraph(deps(f, '2026-11-17T18:00:00Z')), text = JSON.stringify(graph);
    const step = graph.steps.find(s => s.id === 'teaching-review/report')!, w = graph.workflows.find(s => s.id === 'teaching-review')!;
    assert.equal(step.status, 'ok');
    assert.equal(step.lastRunAt, '2026-11-15T19:42:47.000Z');
    assert.equal(step.schedule, 'Every Sun at 20:30');
    assert.deepEqual(step.runs!.map(r => [r.startedAt, r.result, r.jobKey]), [
      ['2026-11-15T19:35:06.612Z', 'ok', 'claude-task:learning-revue-pedagogique'], ['2026-11-08T19:35:00.000Z', 'ok', 'claude-task:learning-revue-pedagogique']]);
    assert.deepEqual(w.where, ['claude-task']);
    assert.equal(w.runs[0].at, '2026-11-15T19:42:47.000Z');
    const events = graph.workflows.find(x => x.id === 'job-claude-task-paris-events')!;
    assert.equal(events.purpose, 'A Claude scheduled task found on this Mac.');
    assert.equal(events.title, 'paris-events name');
    assert.equal(events.status, 'unknown'); assert.equal(events.reason, 'No run yet.'); assert.equal(events.trigger, 'Every day at 07:30');
    assert.ok(!graph.workflows.some(x => /not-a-task|plixmo/.test(x.id)), 'no SKILL.md is no task; a private task is hidden');
    assert.ok(graph.coverage.some(c => /2 Claude scheduled tasks/.test(c)));
    assert.ok(graph.coverage.some(c => /1 private jobs are hidden/.test(c)));
    for (const secret of ['PROMPT_SENTINEL', 'secret work']) assert.ok(!text.includes(secret), secret);
  } finally { f.close(); }
});

test('a blocked run fails with its summary, a turned-off task is paused, a missing task says so', async () => {
  const f = fixture();
  try {
    f.task('review'); f.task('off');
    f.registry([f.entry('review'), f.entry('off', { enabled: false })]);
    f.session('review', '2026-11-15T19:35:00Z', '2026-11-15T19:36:00Z', 'blocked');
    f.session('off', '2026-11-15T19:35:00Z', '2026-11-15T19:36:00Z', 'completed');
    f.workflow([{ id: 'report', source: { kind: 'claude-task', id: 'review' } }, { id: 'off', source: { kind: 'claude-task', id: 'off' } },
      { id: 'gone', source: { kind: 'claude-task', id: 'gone' } }]);
    const graph = await buildGraph(deps(f, '2026-11-15T20:00:00Z')), by = (id: string) => graph.steps.find(s => s.id === 'teaching-review/' + id)!;
    assert.equal(by('report').status, 'failed');
    assert.equal(by('report').reason, 'The last run stopped before the end. Run blocked. It needs: Approve the tool call.');
    assert.equal(by('report').runs![0].result, 'failed');
    assert.equal(by('off').status, 'paused'); assert.equal(by('off').reason, 'Turned off in Claude.');
    assert.equal(by('gone').status, 'unknown'); assert.match(by('gone').reason!, /Claude scheduled task gone was not found/);
    assert.equal(graph.workflows[0].status, 'failed');
  } finally { f.close(); }
});

test('a run with no summary is running for three hours, then unrecorded; a start without a session record is unrecorded', async () => {
  const f = fixture();
  try {
    f.task('review'); f.task('lost');
    f.registry([f.entry('review'), f.entry('lost', { lastRunAt: '2026-11-15T19:35:00Z' })]);
    f.session('review', '2026-11-15T19:35:00Z', null, null);
    f.workflow([{ id: 'report', source: { kind: 'claude-task', id: 'review' } }, { id: 'lost', source: { kind: 'claude-task', id: 'lost' } }]);
    let graph = await buildGraph(deps(f, '2026-11-15T20:00:00Z'));
    assert.equal(graph.steps[0].reason, 'Running now.'); assert.equal(graph.steps[0].runs![0].result, 'running');
    assert.equal(graph.steps[1].status, 'unknown'); assert.match(graph.steps[1].reason!, /started a run at 2026-11-15 19:35 UTC; its session record was not found/);
    graph = await buildGraph(deps(f, '2026-11-16T00:00:00Z'));
    assert.equal(graph.steps[0].status, 'unknown'); assert.equal(graph.steps[0].reason, 'The last run has no recorded outcome.');
  } finally { f.close(); }
});

test('withinHours: without Claude records the outputs folder decides; with records the last successful run does', async () => {
  const f = fixture();
  try {
    f.task('review'); f.output('review', '2026-11-08T19:40:00Z');
    f.workflow([{ id: 'report', source: { kind: 'claude-task', id: 'review', withinHours: 192 } }]);
    let graph = await buildGraph(deps(f, '2026-11-17T18:00:00Z'));
    assert.equal(graph.steps[0].status, 'missing');
    assert.match(graph.steps[0].reason!, /Successful run in the last 192 h: Expected within 192 awake hours; last output 9 days ago/);
    assert.match(graph.steps[0].checks[0].detail, /2026-11-08 19:40 UTC/);
    f.output('review', '2026-11-15T19:42:00Z');
    graph = await buildGraph(deps(f, '2026-11-17T18:00:00Z'));
    assert.equal(graph.steps[0].status, 'ok', 'a fresh output is the evidence when no run record can be read');
    assert.match(graph.steps[0].checks[0].detail, /Outputs updated 46 h ago; Claude's run records cannot be read/);
    // Claude's records exist: a fresh output alone no longer proves a successful run.
    f.registry([f.entry('review', { lastRunAt: '2026-11-15T19:35:00Z' })]);
    f.session('review', '2026-11-15T19:35:00Z', '2026-11-15T19:42:00Z', 'blocked');
    graph = await buildGraph(deps(f, '2026-11-17T18:00:00Z'));
    assert.equal(graph.steps[0].status, 'failed');
    assert.equal(graph.steps[0].checks[0].detail, 'No successful run is recorded.');
    f.session('review', '2026-11-16T19:35:00Z', '2026-11-16T19:42:00Z', 'review_ready');
    graph = await buildGraph(deps(f, '2026-11-17T18:00:00Z'));
    assert.equal(graph.steps[0].status, 'ok'); assert.match(graph.steps[0].checks[0].detail, /Last successful run 22 h ago/);
  } finally { f.close(); }
});

test('withinHours belongs to claude-task sources only', async () => {
  const f = fixture();
  try {
    f.workflow([{ id: 'report', source: { kind: 'codex', id: 'x', withinHours: 3 } }]);
    const graph = await buildGraph(deps(f, '2026-11-17T18:00:00Z'));
    assert.equal(graph.workflows.length, 0);
    assert.match(graph.registryErrors[0], /withinHours applies only to a claude-task source/);
  } finally { f.close(); }
});

test('a Claude task that starts a Board routine fills in what the Board does not record', async () => {
  const f = fixture();
  try {
    f.task('learning-revue-pedagogique');
    f.registry([f.entry('learning-revue-pedagogique', { lastRunAt: '2026-11-15T19:35:00Z' })]);
    f.session('learning-revue-pedagogique', '2026-11-15T19:35:00Z', '2026-11-15T19:42:00Z', 'completed');
    f.workflow([{ id: 'report', source: { kind: 'codex', id: 'learning-revue-p-dagogique' } }, { id: 'deliver', source: { kind: 'claude-task', id: 'learning-revue-pedagogique' } }]);
    const routine = (id: string, outcome: 'unknown' | 'complete'): RoutineSummary => ({ id: id as RoutineSummary['id'], title: id, purpose: '', detailHref: '', enabled: true, state: 'idle',
      schedule: { text: null, nextAt: null, timezone: 'Europe/Paris', basis: 'unknown' }, execution: [],
      lastRun: { id: 'report-2026-11-08', startedAt: null, finishedAt: null, outcome, cause: null, output: null, execution: [] },
      recentRuns: [{ id: 'report-2026-11-15', at: '2026-11-15', outcome, document: true }, { id: 'report-2026-11-08', at: '2026-11-08', outcome, document: true }] });
    let graph = await buildGraph(deps(f, '2026-11-17T18:00:00Z', { routines: async () => [routine('teaching-review', 'unknown')] }));
    const review = graph.workflows.filter(w => /teaching-review/.test(w.id));
    assert.equal(review.length, 1, 'the Claude task folds into its Board routine');
    assert.deepEqual(review[0].where, ['claude-task', 'codex'], 'the task runs it now; the routine keeps its Codex identity');
    assert.equal(review[0].status, 'ok');
    assert.deepEqual(graph.steps.map(s => s.status), ['ok', 'ok'], 'the old Codex identity and the Claude task are one job');
    assert.deepEqual(review[0].runs.map(r => [r.at, r.result]), [['2026-11-15T19:42:00.000Z', 'ok'], ['2026-11-08', 'unrecorded']], 'one square per day');
    assert.ok(graph.coverage.some(c => /1 Claude scheduled tasks/.test(c)));
    // The Board records outcomes itself: its record stands.
    graph = await buildGraph(deps(f, '2026-11-17T18:00:00Z', { routines: async () => [routine('teaching-review', 'complete')] }));
    assert.deepEqual(graph.workflows[0].runs.map(r => r.at), ['2026-11-15', '2026-11-08']);
  } finally { f.close(); }
});

function repairHarness(f: ReturnType<typeof fixture>, start: string) {
  const store = new BoardStore(':memory:'), attention = new AttentionStore(store.db);
  let clock = Date.parse(start); const handoffs: string[] = []; let retries = 0;
  const now = () => new Date(clock).toISOString();
  const repair = new WorkflowRepair(store.db, attention, {
    graph: () => buildGraph(deps(f, now())), retry: async () => { retries++; return null; },
    diagnose: async () => ({ diagnosis: { cause: 'The weekly run did not happen.', evidence: [], fixKind: 'config', plan: 'Check the task in Claude.' }, nativeId: null, costUsd: 0 }),
    handOff: async text => { handoffs.push(text); return { state: 'queued', code: null }; }, changed: () => undefined,
  }, now);
  return { repair, store, handoffs, retries: () => retries, at: (iso: string) => { clock = Date.parse(iso); } };
}

test('repair: a missing run past withinHours opens an incident; a fresh successful run closes it', async () => {
  const f = fixture();
  try {
    f.task('review'); f.output('review', '2026-11-06T19:40:00Z');
    f.registry([f.entry('review', { lastRunAt: '2026-11-06T19:35:00Z' })]);
    f.session('review', '2026-11-06T19:35:00Z', '2026-11-06T19:41:00Z', 'completed');
    f.workflow([{ id: 'report', source: { kind: 'claude-task', id: 'review', withinHours: 192 } }]);
    const h = repairHarness(f, '2026-11-15T12:00:00Z');
    await h.repair.sync();
    const [open] = h.repair.list(true);
    assert.equal(open.jobKey, 'claude-task:review');
    assert.match(open.reason, /Successful run in the last 192 h: Expected within 192 awake hours; last successful run 9 days ago/);
    assert.equal(h.retries(), 1, 'the retry policy refuses a Claude task: no re-run is started');
    assert.equal(h.handoffs.length, 1);
    // Sunday's run happens and writes its report.
    f.session('review', '2026-11-15T19:35:00Z', '2026-11-15T19:42:00Z', 'completed'); f.output('review', '2026-11-15T19:42:00Z');
    h.at('2026-11-15T20:00:00Z'); await h.repair.sync();
    assert.equal(h.repair.list(true).length, 0);
    assert.equal(h.repair.list()[0].resolvedNote, 'Resolved: the current checks confirm recovery.');
  } finally { f.close(); }
});

test('repair: a failed run opens an incident with the run summary', async () => {
  const f = fixture();
  try {
    f.task('review'); f.registry([f.entry('review')]);
    f.session('review', '2026-11-15T19:35:00Z', '2026-11-15T19:36:00Z', 'blocked');
    f.workflow([{ id: 'report', source: { kind: 'claude-task', id: 'review' } }]);
    const h = repairHarness(f, '2026-11-15T20:00:00Z');
    await h.repair.sync();
    const [open] = h.repair.list(true);
    assert.equal(open.reason, 'The last run stopped before the end. Run blocked. It needs: Approve the tool call.');
    assert.match(h.handoffs[0], /claude-task:review/);
  } finally { f.close(); }
});

test('repair: a stale incident of the old Codex job follows its steps to the Claude task and closes on its fresh run', async () => {
  const f = fixture();
  try {
    f.task('learning-revue-pedagogique');
    f.registry([f.entry('learning-revue-pedagogique')]);
    const steps = (kind: 'codex' | 'claude-task', id: string) => [{ id: 'context', source: { kind, id } },
      { id: 'report', source: { kind, id }, expects: { kind: 'file-fresh' as const, path: '~/.claude/scheduled-tasks/learning-revue-pedagogique/outputs', withinHours: 192, label: 'Weekly report written' } }];
    f.output('learning-revue-pedagogique', '2026-11-01T19:40:00Z');
    f.put('.codex/automations/learning-revue-p-dagogique/automation.toml', 'id="learning-revue-p-dagogique"\nname="Revue"\nstatus="ACTIVE"\nrrule="FREQ=WEEKLY;BYDAY=SU;BYHOUR=20;BYMINUTE=30"\nprompt="PROMPT_SENTINEL"\n');
    f.workflow(steps('codex', 'learning-revue-p-dagogique'));
    const h = repairHarness(f, '2026-11-09T21:00:00Z');
    await h.repair.sync();
    const [open] = h.repair.list(true);
    assert.equal(open.jobKey, 'codex:learning-revue-p-dagogique'); assert.deepEqual(open.stepIds, ['teaching-review/report']);
    // 15 Nov: the Claude task runs; 17 Nov: the registry moves the steps to it.
    f.session('learning-revue-pedagogique', '2026-11-15T19:35:00Z', '2026-11-15T19:42:00Z', 'completed'); f.output('learning-revue-pedagogique', '2026-11-15T19:42:00Z');
    f.workflow(steps('claude-task', 'learning-revue-pedagogique'));
    h.at('2026-11-17T18:00:00Z'); await h.repair.sync();
    assert.equal(h.repair.list(true).length, 0);
    const [closed] = h.repair.list();
    assert.equal(closed.id, open.id);
    assert.equal(closed.jobKey, 'claude-task:learning-revue-pedagogique');
    assert.equal(closed.resolvedNote, 'Resolved: the current checks confirm recovery.');
    assert.match(closed.observation!.reason!, /moved these steps from codex:learning-revue-p-dagogique to claude-task:learning-revue-pedagogique/);
    assert.equal((h.store.db.prepare('SELECT job_key FROM workflow_repairs WHERE id=?').get(open.id) as { job_key: string }).job_key, 'claude-task:learning-revue-pedagogique');
  } finally { f.close(); }
});

test('repair: when the new job already has an open episode, the moved one is superseded', async () => {
  const f = fixture();
  try {
    f.task('review'); f.registry([f.entry('review')]);
    f.session('review', '2026-11-15T19:35:00Z', '2026-11-15T19:36:00Z', 'blocked');
    f.put('Library/LaunchAgents/com.test.review.plist', '<plist><dict><key>Label</key><string>com.test.review</string><key>StartInterval</key><integer>3600</integer></dict></plist>');
    f.workflow([{ id: 'report', source: { kind: 'launchd', id: 'com.test.review' } }]);
    f.workflow([{ id: 'run', source: { kind: 'claude-task', id: 'review' } }], 'other');
    const store = new BoardStore(':memory:'), attention = new AttentionStore(store.db), now = () => '2026-11-15T20:00:00.000Z';
    const repair = new WorkflowRepair(store.db, attention, { graph: () => buildGraph(deps(f, now(), { launchctl: async () => '-\t1\tcom.test.review\n' })), retry: async () => null,
      diagnose: async () => ({ diagnosis: { cause: 'x', evidence: [], fixKind: 'config', plan: 'y' }, nativeId: null, costUsd: 0 }),
      handOff: async () => ({ state: 'queued', code: null }), changed: () => undefined }, now);
    await repair.sync();
    assert.deepEqual(repair.list(true).map(i => i.jobKey).sort(), ['claude-task:review', 'launchd:com.test.review']);
    f.workflow([{ id: 'report', source: { kind: 'claude-task', id: 'review' } }]);
    rmSync(join(f.root, 'Library/LaunchAgents/com.test.review.plist'));
    await repair.sync();
    const open = repair.list(true), closed = repair.list().find(i => i.closedAt)!;
    assert.deepEqual(open.map(i => i.jobKey), ['claude-task:review']);
    assert.equal(closed.resolvedNote, 'Superseded: the open episode of claude-task:review now tracks these steps.');
  } finally { f.close(); }
});
