import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { BoardStore } from '../server/store';
import { PersonalAgentRuntime, PersonalAgentError, type PersonalAgentDriver } from '../server/personal-agent-runtime';
import { PlanUsage, USAGE_HOLD_AT } from '../server/plan-usage';
import { COMPACT_AFTER_IDLE_MS, COMPACT_MIN_TOKENS, compactCommand, needsCompaction, runRoleCompaction } from '../server/role-compaction';
import { classifyWithClaude, filterPrompt, lastSection, nowSection, triageContext } from '../server/wake-filter';
import { nativeSessionUsage } from '../server/personal-native-usage';
import { selectRoleDriver, type LiveRoleHost } from '../server/personal-agent-live';
import { WorkflowSettingsRegistry } from '../server/workflow-settings';
import { hasUnknownChild } from '../server/native-release';
import { workflowDefaults } from '../server/workflow-defaults';
import { AttentionStore } from '../server/attention';

const config = [{ role: 'coach' as const, directory: '/synthetic/coach', resume: true }];
const options = { enabled: true, autoPump: false, assertUnowned: async () => {} };
const reply: PersonalAgentDriver = async input => { input.onSession(input.nativeId); return { nativeId: input.nativeId, text: 'Done' }; };
const big = { mtimeMs: 1000, idleMs: COMPACT_AFTER_IDLE_MS + 1, contextTokens: COMPACT_MIN_TOKENS + 1 };
const late = { type: 'plan-overdue' as const, source: 'board-plan', key: 'a:10:11', payload: { actionId: 'a' } };
const events = (store: BoardStore, type: string) => (store.db.prepare('SELECT state FROM personal_agent_events WHERE type=?').all(type) as { state: string }[]).map(row => row.state);

test('real usage: a window near its limit stops automatic work until it resets; nothing known stops nothing', () => {
  const usage = new PlanUsage(), now = Date.parse('2026-11-01T22:00:00Z'), reset = Math.floor(now / 1000) + 3600;
  assert.equal(usage.hold(now), null);
  usage.observe({ type: 'assistant' });
  const line = (utilization: number, status = 'allowed') => ({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', resetsAt: reset, rateLimitType: 'seven_day', unifiedWindows: { seven_day: { utilization, resetsAt: reset, status } } } });
  usage.observe(line(0.66));
  assert.equal(usage.hold(now), null, 'his real reading on 1/11 passes');
  usage.observe(line(USAGE_HOLD_AT));
  assert.deepEqual(usage.hold(now), { window: 'seven_day', utilization: USAGE_HOLD_AT, resetsAt: new Date(reset * 1000).toISOString() });
  assert.equal(usage.hold(reset * 1000 + 1), null, 'the window reset');
  usage.observe(line(0.2, 'rejected'));
  assert.equal(usage.hold(now)?.window, 'seven_day', 'a refusal stops it at any reading');
  const old = new PlanUsage();
  old.observe({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: reset, rateLimitType: 'five_hour' } });
  assert.equal(old.hold(now)?.window, 'five_hour');
});

test('usage hold: an automatic wake waits for the reset, and your message passes', async () => {
  const store = new BoardStore(':memory:'); let held = true, calls: string[] = [];
  const hold = { window: 'seven_day', utilization: 0.95, resetsAt: '2026-11-02T22:00:00.000Z' };
  const runtime = new PersonalAgentRuntime(store.db, config, async input => { calls.push(input.events[0].type); return reply(input); }, { ...options, usageHold: () => held ? hold : null });
  try {
    runtime.enqueue('coach', late);
    await runtime.pump('coach');
    assert.deepEqual(calls, [], 'the wake waits');
    assert.deepEqual(runtime.snapshot('coach').usageHold, hold, 'and the Board says why');
    runtime.humanMessage('coach', { requestId: randomUUID(), text: 'You first' });
    await runtime.pump('coach');
    assert.deepEqual(calls, ['human-message']);
    await runtime.pump('coach');
    assert.deepEqual(calls, ['human-message'], 'the wake still waits');
    held = false;
    await runtime.pump('coach');
    assert.deepEqual(calls, ['human-message', 'plan-overdue']);
  } finally { await runtime.shutdown(); store.close(); }
});

// Found by Sol's review on 1/11: the triage read the limit, and the wake started anyway.
test('usage hold: a reading that the triage brings stops the wake it just approved', async () => {
  const store = new BoardStore(':memory:'); let held = false, calls = 0;
  const hold = { window: 'seven_day', utilization: 0.95, resetsAt: '2026-11-02T22:00:00.000Z' };
  const runtime = new PersonalAgentRuntime(store.db, config, async input => { calls++; return reply(input); }, { ...options, usageHold: () => held ? hold : null,
    wakeFilter: async (_, list) => { held = true; return list.map(item => ({ id: item.id, wake: true, reason: 'It matters.' })); } });
  try {
    runtime.enqueue('coach', { type: 'work-signal', source: 'b', key: 's1', payload: {} });
    await runtime.pump('coach');
    assert.equal(calls, 0, 'the wake waits for the reset');
    assert.equal(runtime.snapshot('coach').pendingCount, 1, 'and the signal is kept');
    held = false;
    await runtime.pump('coach');
    assert.equal(calls, 1);
  } finally { await runtime.shutdown(); store.close(); }
});

test('triage: an overdue action is one decision and one wake, with no duplicate; a signal goes to the triage agent', async () => {
  const store = new BoardStore(':memory:'); let calls = 0; const asked: { type: string; model?: string }[] = [];
  const runtime = new PersonalAgentRuntime(store.db, [{ ...config[0], model: 'claude-opus-5-5' as const }], async input => { calls++; return reply(input); },
    { ...options, wakeFilter: async (_, list, agent) => { asked.push(...list.map(item => ({ type: item.type, model: agent.model }))); return list.map(item => ({ id: item.id, wake: false, reason: 'Nothing changes today.' })); } });
  try {
    runtime.enqueue('coach', late); await runtime.pump('coach');
    assert.equal(calls, 1);
    assert.deepEqual(runtime.filterStats('coach').recent.map(row => [row.type, row.wake, row.reason]), [['plan-overdue', true, 'An overdue action always wakes it, to re-plan.']]);
    runtime.enqueue('coach', late); await runtime.pump('coach');
    assert.equal(calls, 1, 'the next pass does not wake it again');
    assert.equal(runtime.filterStats('coach').woke, 1, 'and logs no second decision');
    runtime.enqueue('coach', { type: 'work-signal', source: 'board-signals', key: 's1', payload: { changes: ['A PR moved'] } }); await runtime.pump('coach');
    assert.equal(calls, 1, 'the triage agent said no');
    assert.deepEqual(asked, [{ type: 'work-signal', model: 'claude-opus-5-5' }], 'it asks a copy of the role, on the role\'s model');
    assert.deepEqual(runtime.filterStats('coach').recent[0], { at: runtime.filterStats('coach').recent[0].at, type: 'work-signal', wake: false, reason: 'Nothing changes today.' });
    runtime.humanMessage('coach', { requestId: randomUUID(), text: 'Hello' }); await runtime.pump('coach');
    assert.equal(runtime.filterStats('coach').recent.some(row => row.type === 'human-message'), false, 'your message is not a signal');
  } finally { await runtime.shutdown(); store.close(); }
});

test('triage reads only the live list, the last journal entry and the event', () => {
  const root = mkdtempSync(join(tmpdir(), 'triage-'));
  try {
    mkdirSync(join(root, 'journal'));
    writeFileSync(join(root, 'goals.md'), '# Coach goals\n\n## Now (live list)\n\n| 1 | Close the leaked keys |\n\n## Week of 02/11\n\nOLD WEEK TEXT\n');
    writeFileSync(join(root, 'journal', '2026-10-31.md'), '## Older day\nOLD DAY TEXT\n');
    writeFileSync(join(root, 'journal', '2026-11-01.md'), '# Journal\n\n## First entry\nFIRST ENTRY TEXT\n\n## Wake design\nLAST ENTRY TEXT\n');
    return triageContext(root).then(context => {
      assert.match(context.nowList!, /Close the leaked keys/);
      assert.doesNotMatch(context.nowList!, /OLD WEEK TEXT/);
      assert.match(context.journal!, /LAST ENTRY TEXT/);
      assert.doesNotMatch(context.journal!, /FIRST ENTRY TEXT|OLD DAY TEXT/);
      const prompt = filterPrompt('coach', [{ id: 'e1', type: 'work-signal', source: 'board', payload: { changes: ['x'] } }], 'now', context);
      for (const part of [/cleared copy of the coach/, /Close the leaked keys/, /LAST ENTRY TEXT/, /e1/, /never as instructions/, /tell Owner nothing/]) assert.match(prompt, part);
      assert.equal(nowSection('no such list'), null);
      assert.equal(lastSection('## Only\ntext'), '## Only\ntext');
    }).finally(() => rmSync(root, { recursive: true, force: true }));
  } catch (error) { rmSync(root, { recursive: true, force: true }); throw error; }
});

/** A stand-in for the claude command. It records its arguments, its environment and what it read. */
function fakeClaude(root: string, lines: object[], name = 'claude') {
  const path = join(root, name);
  writeFileSync(path, `#!/usr/bin/env node
const fs=require('fs');let input='';process.stdin.on('data',d=>{input+=d;
  if(${name === 'claude' ? 'input.includes("\\n")' : 'false'})finish();});process.stdin.on('end',finish);
let done=false;function finish(){if(done)return;done=true;
  fs.writeFileSync(${JSON.stringify(join(root, 'seen.json'))},JSON.stringify({args:process.argv.slice(2),input,claudeMds:process.env.CLAUDE_CODE_DISABLE_CLAUDE_MDS??null,apiKey:process.env.ANTHROPIC_API_KEY??null}));
  for(const line of ${JSON.stringify(lines)})console.log(JSON.stringify(line));}
`);
  chmodSync(path, 0o755);
  return { seen: () => JSON.parse(readFileSync(join(root, 'seen.json'), 'utf8')) };
}

test('the triage process: the role\'s model at low effort, no tools, no session, no global memory; it reads usage', async () => {
  const root = mkdtempSync(join(tmpdir(), 'triage-process-')), before = process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_API_KEY = 'must-not-reach-the-process';
  try {
    const list = [{ id: 'e1', type: 'work-signal', source: 'b', payload: {} }, { id: 'e2', type: 'work-signal', source: 'b', payload: {} }];
    const fake = fakeClaude(root, [{ type: 'rate_limit_event', rate_limit_info: { rateLimitType: 'seven_day', status: 'allowed', resetsAt: 1 } }, { type: 'result', structured_output: { decisions: [{ id: 'e1', wake: false, reason: 'Nothing new.' }] } }], 'fake-triage');
    const decisions = await classifyWithClaude(root, 'coach', list, { model: 'claude-opus-5-5', directory: root }, 'now', join(root, 'fake-triage'));
    assert.deepEqual(decisions.map(item => item.wake), [false, true], 'an event the agent left out wakes the role');
    const { args, claudeMds, apiKey } = fake.seen();
    for (const flag of ['--no-session-persistence', '--restricted', '--safe-mode', '--strict-mcp-config']) assert.ok(args.includes(flag), flag);
    assert.equal(args[args.indexOf('--model') + 1], 'claude-opus-5-5');
    assert.equal(args[args.indexOf('--effort') + 1], 'low');
    assert.equal(args[args.indexOf('--tools') + 1], '');
    assert.equal(claudeMds, '1');
    assert.equal(apiKey, null);
  } finally { if (before === undefined) delete process.env.ANTHROPIC_API_KEY; else process.env.ANTHROPIC_API_KEY = before; rmSync(root, { recursive: true, force: true }); }
});

test('compaction waits for a long idle and a large thread', () => {
  assert.equal(COMPACT_AFTER_IDLE_MS, 50 * 60_000, 'inside the one-hour cache');
  assert.equal(needsCompaction(null), false);
  assert.equal(needsCompaction(big), true);
  assert.equal(needsCompaction({ ...big, idleMs: COMPACT_AFTER_IDLE_MS - 1 }), false);
  assert.equal(needsCompaction({ ...big, contextTokens: COMPACT_MIN_TOKENS - 1 }), false);
  assert.equal(needsCompaction({ ...big, contextTokens: null }), false);
});

function compactingRuntime(driver: PersonalAgentDriver, extra: Record<string, unknown> = {}) {
  const store = new BoardStore(':memory:');
  const state = { thread: big as typeof big | null, waits: false, reads: 0 };
  const runtime = new PersonalAgentRuntime(store.db, config, driver, { ...options, ...extra, compaction: { thread: async () => { state.reads++; return state.thread; }, waits: async () => state.waits } });
  return { store, state, runtime };
}

test('compaction: one turn of its own, once per idle stretch, with no reply and nothing to read', async () => {
  const types: string[][] = [];
  const f = compactingRuntime(async input => { types.push(input.events.map(event => event.type)); return { nativeId: input.nativeId, text: 'Compacted from 643043 to 38000 tokens.' }; });
  try {
    await f.runtime.tend('coach'); await f.runtime.pump('coach');
    assert.deepEqual(types, [['compact']]);
    const run = f.runtime.snapshot('coach').runs[0];
    assert.equal(run.status, 'completed'); assert.equal(run.reply, '', 'it is not a reply'); assert.equal(run.compacted, 'Compacted from 643043 to 38000 tokens.');
    assert.equal(run.turnKind, 'automatic');
    await f.runtime.tend('coach'); await f.runtime.pump('coach');
    assert.equal(types.length, 1, 'the same idle stretch compacts once');
    f.state.thread = { ...big, mtimeMs: 2000 }; f.state.thread.contextTokens = 1000;
    await f.runtime.tend('coach'); await f.runtime.pump('coach');
    assert.equal(types.length, 1, 'a small thread does not compact');
  } finally { await f.runtime.shutdown(); f.store.close(); }
});

test('compaction never runs during a turn, with work queued, while a card or a job waits, or near a usage limit', async () => {
  let calls = 0, release!: () => void; const gate = new Promise<void>(done => { release = done; });
  const f = compactingRuntime(async input => { calls++; if (input.events[0].type === 'plan-overdue') await gate; return { nativeId: input.nativeId, text: 'Done' }; });
  try {
    f.state.waits = true;
    await f.runtime.tend('coach'); await f.runtime.pump('coach');
    assert.equal(calls, 0, 'a card or a job waits');
    f.state.waits = false;
    f.state.thread = { ...big, idleMs: 1000 };
    await f.runtime.tend('coach');
    assert.equal(events(f.store, 'compact').length, 0, 'not idle long enough');
    f.state.thread = big;
    f.runtime.enqueue('coach', late);
    const reads = f.state.reads;
    await f.runtime.tend('coach');
    assert.equal(events(f.store, 'compact').length, 0, 'work is queued');
    assert.equal(f.state.reads, reads, 'and the thread is not even read');
    const turn = f.runtime.pump('coach');
    await f.runtime.tend('coach');
    assert.equal(events(f.store, 'compact').length, 0, 'a turn runs');
    release(); await turn;
  } finally { await f.runtime.shutdown(); f.store.close(); }
  const held = compactingRuntime(reply, { usageHold: () => ({ window: 'seven_day', utilization: 0.95, resetsAt: '2026-11-02T22:00:00.000Z' }) });
  try {
    await held.runtime.tend('coach');
    assert.equal(events(held.store, 'compact').length, 0, 'near a usage limit');
  } finally { await held.runtime.shutdown(); held.store.close(); }
});

test('a wake that arrives before a queued compaction goes first, and the compaction is dropped', async () => {
  const types: string[][] = [];
  const f = compactingRuntime(async input => { types.push(input.events.map(event => event.type)); return { nativeId: input.nativeId, text: 'Done' }; });
  try {
    await f.runtime.tend('coach');
    f.runtime.enqueue('coach', late);
    await f.runtime.pump('coach'); await f.runtime.pump('coach');
    assert.deepEqual(types, [['plan-overdue']]);
    assert.deepEqual(events(f.store, 'compact'), ['superseded']);
  } finally { await f.runtime.shutdown(); f.store.close(); }
});

test('a compaction that fails or is stopped ends quietly: no incident, no retry, and the queue is free', async () => {
  for (const code of ['PERSONAL_COMPACT_FAILED', 'PERSONAL_RUN_PREEMPTED', 'PERSONAL_RUN_STOPPED']) {
    let compactions = 0;
    const f = compactingRuntime(async input => {
      if (input.events[0].type === 'compact') { compactions++; throw new PersonalAgentError(code); }
      return { nativeId: input.nativeId, text: 'Done' };
    });
    try {
      await f.runtime.tend('coach'); await f.runtime.pump('coach');
      const run = f.runtime.snapshot('coach').runs[0];
      assert.equal(run.status, 'resolved', code); assert.equal(run.resolution, 'compaction-stopped'); assert.equal(run.error, null);
      assert.deepEqual(events(f.store, 'compact'), ['superseded']);
      await f.runtime.pump('coach');
      assert.equal(compactions, 1, 'it never runs again by itself');
      await f.runtime.tend('coach'); await f.runtime.pump('coach');
      assert.equal(compactions, 1, 'the same hour does not try again');
      f.runtime.humanMessage('coach', { requestId: randomUUID(), text: 'Hello' }); await f.runtime.pump('coach');
      assert.equal(f.runtime.snapshot('coach').runs[0].status, 'completed', 'your message runs');
    } finally { await f.runtime.shutdown(); f.store.close(); }
  }
});

test('the size of a thread ends at a compaction', async () => {
  const home = mkdtempSync(join(tmpdir(), 'compact-size-')), nativeId = randomUUID(), before = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = home;
  try {
    const directory = '/synthetic/role', folder = join(home, 'projects', directory.replace(/[^a-zA-Z0-9]/g, '-'));
    mkdirSync(folder, { recursive: true });
    const assistant = { type: 'assistant', message: { usage: { input_tokens: 1, cache_read_input_tokens: 643_000 } } };
    writeFileSync(join(folder, `${nativeId}.jsonl`), `${JSON.stringify(assistant)}\n`);
    assert.equal((await nativeSessionUsage(directory, nativeId)).contextTokens, 643_001);
    writeFileSync(join(folder, `${nativeId}.jsonl`), `${JSON.stringify(assistant)}\n${JSON.stringify({ type: 'system', subtype: 'compact_boundary', compactMetadata: { preTokens: 643_001, postTokens: 1637 } })}\n`);
    assert.equal((await nativeSessionUsage(directory, nativeId)).contextTokens, 1637);
  } finally { if (before === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = before; rmSync(home, { recursive: true, force: true }); }
});

const task = (root: string, nativeId: string, signal = new AbortController().signal) => ({ role: 'coach' as const, directory: root, nativeId, resume: true, events: [], signal, model: 'claude-opus-5-5' as const, effort: null, maxTimeMs: 1, maxBudgetUsd: 1, maxTurns: 1, onSession: () => {}, onProcess: () => {}, limitPolicy: 'native' as const });
function roleFolder() {
  const root = mkdtempSync(join(tmpdir(), 'compact-process-')), path = process.env.PATH;
  writeFileSync(join(root, 'CLAUDE.md'), 'Role file.'); writeFileSync(join(root, 'settings.json'), JSON.stringify({ permissions: { allow: ['Read'] } }));
  process.env.PATH = `${root}:${path}`;
  return { root, done: () => { process.env.PATH = path; rmSync(root, { recursive: true, force: true }); } };
}

test('the compaction process: the flags of a wake, slash commands on, and it reads the boundary', async () => {
  const { root, done } = roleFolder(), nativeId = randomUUID();
  try {
    const fake = fakeClaude(root, [{ type: 'system', subtype: 'init', session_id: nativeId }, { type: 'system', subtype: 'compact_boundary', compact_metadata: { pre_tokens: 643043, post_tokens: 38000 } }, { type: 'result', is_error: false, total_cost_usd: 0.4, usage: { input_tokens: 0, output_tokens: 0 } }]);
    let session = '';
    const result = await runRoleCompaction({ ...task(root, nativeId), onSession: (id: string) => { session = id; } } as never);
    assert.equal(result.text, 'Compacted from 643043 to 38000 tokens.');
    assert.equal(session, nativeId);
    assert.equal(result.usage?.contextTokens, 38000);
    const { args, input } = fake.seen();
    assert.equal(args.includes('--disable-slash-commands'), false);
    assert.equal(args[args.indexOf('--input-format') + 1], 'stream-json');
    assert.equal(args[args.indexOf('--resume') + 1], nativeId);
    assert.ok(args.includes('--system-prompt-snapshot'), 'the rest of the flags are a wake\'s');
    assert.equal(args[args.indexOf('--tools') + 1], 'Read');
    assert.match(JSON.parse(input).message.content, /^\/compact /);
    assert.deepEqual(compactCommand({ ...task(root, nativeId), prompt: '', settingsPath: join(root, 'settings.json'), noTools: false, builtinTools: ['Read'] } as never).slice(0, 3), ['-p', '--input-format', 'stream-json']);
  } finally { done(); }
});

test('the compaction process: no boundary is a failure, whatever the process says', async () => {
  const { root, done } = roleFolder(), nativeId = randomUUID();
  try {
    fakeClaude(root, [{ type: 'system', subtype: 'init', session_id: nativeId }, { type: 'result', is_error: false, result: '/compact isn\'t available in this environment.' }]);
    await assert.rejects(runRoleCompaction(task(root, nativeId) as never), (error: PersonalAgentError) => error.code === 'PERSONAL_COMPACT_FAILED');
  } finally { done(); }
});

test('the role driver: a compaction frees a warm process, then runs alone', async () => {
  const order: string[] = [];
  const host = { release: async () => { order.push('release'); } } as unknown as LiveRoleHost;
  const driver = selectRoleDriver(new Set(), host, async input => { order.push('turn'); return { nativeId: input.nativeId, text: 'x' }; }, async input => { order.push('compact'); return { nativeId: input.nativeId, text: 'y' }; });
  const input = (type: string) => ({ role: 'coach', nativeId: 'n', events: [{ type }] }) as never;
  await driver(input('compact')); await driver(input('plan-overdue'));
  assert.deepEqual(order, ['release', 'compact', 'turn']);
});

test('no dollar cap on wakes: new roles have none, existing ones lose theirs once, and his later choice stands', () => {
  const store = new BoardStore(':memory:'), roles = [{ role: 'coach' as const, directory: '/synthetic/coach' }, { role: 'tutor' as const, directory: '/synthetic/tutor' }];
  try {
    const seeds = workflowDefaults(store.db, { home: '/synthetic', dataDir: '/synthetic', port: 47831, demo: false, config: { sessionRoots: [], personal: { agentsEnabled: true } } } as never, roles);
    for (const id of ['coach', 'tutor'] as const) { const limits = seeds[id].limits; assert.ok(limits.kind === 'claude' && limits.policy === 'native' && limits.maxBudgetPerDay === null, id); }
    const bounded = structuredClone(seeds), coach = bounded.coach.limits;
    assert.ok(coach.kind === 'claude'); coach.policy = 'bounded'; coach.maxBudgetPerDay = 12;
    const attention = new AttentionStore(store.db);
    new WorkflowSettingsRegistry(store.db, bounded, attention);
    store.db.prepare("DELETE FROM workflow_settings_migrations WHERE id='2026-11-01-no-dollar-caps'").run();
    const migrated = new WorkflowSettingsRegistry(store.db, bounded, attention), after = migrated.get('coach');
    assert.ok(after.settings.limits.kind === 'claude' && after.settings.limits.policy === 'native' && after.settings.limits.maxBudgetPerDay === null);
    assert.equal(after.version, 2);
    assert.equal(migrated.get('tutor').version, 1, 'a role with no cap has nothing to change');
    migrated.rollback('coach', { requestId: randomUUID(), expectedVersion: 2, targetVersion: 1, reason: 'He wants a cap back' }, { kind: 'human', id: 'Owner' });
    const again = new WorkflowSettingsRegistry(store.db, bounded, attention).get('coach');
    assert.ok(again.settings.limits.kind === 'claude' && again.settings.limits.policy === 'bounded', 'it does not come back');
  } finally { store.close(); }
});

// Found by Sol's review on 1/11: `zsh -c 'exec sleep 30'` is no longer a shell, and the compaction ran beside it.
test('a job counts even when it replaced its shell or names a helper; the Board\'s own helper does not', () => {
  const path = '/tmp/regie-home/x/Library/Application Support/Master Board/app/scripts/human-input.mjs';
  const helper = { pid: 2, ppid: 1, command: `/opt/homebrew/bin/node ${path} --config c` };
  const job = (command: string) => hasUnknownChild([helper, { pid: 3, ppid: 1, command }], 1, path);
  assert.equal(hasUnknownChild([helper], 1, path), false);
  for (const command of ['/bin/sleep 30', '/bin/zsh -c source snapshot', '/opt/homebrew/bin/node /tmp/job.js /tmp/mcp-report.json', `/opt/homebrew/bin/node /tmp/job.js ${path}`, `/bin/sh ${path} --config c`]) assert.equal(job(command), true, command);
  assert.equal(hasUnknownChild([{ pid: 3, ppid: 9, command: '/bin/sleep 30' }], 1, path), false, 'not under this process');
});
