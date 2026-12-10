import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { BoardStore } from '../server/store';
import { PersonalAgentRuntime, PersonalAgentError } from '../server/personal-agent-runtime';
import type { PersonalAgentRun, PersonalRole } from '../shared/personal-agents';

const at = Date.parse('2026-11-03T21:00:00Z');
const roles = [{ role: 'coach' as const, directory: '/synthetic' }, { role: 'tutor' as const, directory: '/synthetic' }];
const opts = { enabled: true, autoPump: false, now: () => at, ownerAlive: () => false };
const success = async (input: { nativeId: string }) => ({ nativeId: input.nativeId, text: 'Synthetic result' });

function stale(store: BoardStore, runtime: PersonalAgentRuntime, role: PersonalRole, over: Partial<PersonalAgentRun> = {}) {
  const event = runtime.enqueue(role, { type: 'reader-observations', source: 'synthetic', key: randomUUID(), payload: {} });
  const run: PersonalAgentRun = { id: randomUUID(), role, nativeId: runtime.snapshot(role).nativeId, eventIds: [event.id], status: 'retrying',
    startedAt: new Date(at - 86400_000).toISOString(), finishedAt: null, reply: '', error: 'PERSONAL_NATIVE_FAILED',
    ownerId: 'previous-service', ownerPid: 10101, childPid: null, nextRetryAt: new Date(at - 120_001).toISOString(), ...over };
  store.db.prepare('INSERT INTO personal_agent_runs VALUES(?,?,?,?)').run(run.id, role, run.status, JSON.stringify(run));
  store.db.prepare('UPDATE personal_agent_events SET run_id=? WHERE id=?').run(run.id, event.id);
  return run;
}

for (const role of ['coach', 'tutor'] as const) for (const startup of [true, false]) {
  test(`${role}: overdue retry from a dead owner recovers at ${startup ? 'startup' : 'pump'}`, async () => {
    const store = new BoardStore(':memory:');
    let calls = 0;
    let redelivered: string[] | undefined;
    const driver = async (input: { nativeId: string; redelivered?: string[] }) => { calls++; redelivered = input.redelivered; return success(input); };
    let runtime = new PersonalAgentRuntime(store.db, roles, driver, opts);
    try {
      const old = stale(store, runtime, role);
      if (startup) { await runtime.shutdown(); runtime = new PersonalAgentRuntime(store.db, roles, driver, opts); }
      await Promise.all([runtime.pump(role), runtime.pump(role)]);
      assert.equal(calls, 1);
      assert.deepEqual(redelivered, old.eventIds, 'the role checks earlier partial work before repeating an event');
      const state = runtime.snapshot(role);
      assert.equal(state.runs.find(run => run.id === old.id)?.status, 'resolved');
      assert.equal(state.lastRun?.status, 'completed');
      assert.equal(state.pendingCount, 0);
      assert.equal(state.events[0].state, 'completed');
    } finally { await runtime.shutdown(); store.close(); }
  });
}

test('startup recovery protects a live owner, live child, future retry and the two minute grace period', async () => {
  for (const variant of ['owner', 'child', 'future', 'grace'] as const) {
    const store = new BoardStore(':memory:');
    let runtime = new PersonalAgentRuntime(store.db, roles, success, opts);
    try {
      const old = stale(store, runtime, 'tutor', { childPid: variant === 'child' ? 20202 : null,
        ...(variant === 'future' ? { nextRetryAt: new Date(at + 1).toISOString() } : {}),
        ...(variant === 'grace' ? { nextRetryAt: new Date(at - 120_000).toISOString() } : {}) });
      await runtime.shutdown();
      runtime = new PersonalAgentRuntime(store.db, roles, success, { ...opts, ownerAlive: pid => pid === (variant === 'owner' ? 10101 : variant === 'child' ? 20202 : -1) });
      assert.equal(runtime.snapshot('tutor').runs.find(run => run.id === old.id)?.status, 'retrying', variant);
    } finally { await runtime.shutdown(); store.close(); }
  }
});

test('an orphaned live transport stays fenced while its child process is alive', async () => {
  for (const role of ['coach', 'tutor'] as const) {
    const store = new BoardStore(':memory:'); let calls = 0;
    const runtime = new PersonalAgentRuntime(store.db, roles, async input => { calls++; return success(input); }, { ...opts, ownerAlive: pid => pid === 20202 });
    try {
      stale(store, runtime, role, { transport: 'live', childPid: 20202 });
      await runtime.pump(role);
      assert.equal(calls, 0);
      assert.equal(runtime.snapshot(role).lastRun?.status, 'retrying');
    } finally { await runtime.shutdown(); store.close(); }
  }
});

test('recovery preserves settled events and completed work', async () => {
  const store = new BoardStore(':memory:');
  const runtime = new PersonalAgentRuntime(store.db, roles, success, opts);
  try {
    const old = stale(store, runtime, 'coach');
    for (const state of ['completed', 'filtered', 'superseded']) {
      const event = runtime.enqueue('coach', { type: 'evidence', source: 'synthetic', key: state, payload: {} });
      store.db.prepare('UPDATE personal_agent_events SET state=?,run_id=? WHERE id=?').run(state, old.id, event.id);
    }
    await runtime.pump('coach');
    for (const state of ['completed', 'filtered', 'superseded']) assert.equal(runtime.snapshot('coach').events.find(event => event.key === state)?.state, state);
  } finally { await runtime.shutdown(); store.close(); }
});

test('two runtimes recover one retry and admit only one active turn', async () => {
  const store = new BoardStore(':memory:');
  let finish!: () => void, calls = 0;
  const done = new Promise<void>(resolve => { finish = resolve; });
  const driver = async (input: { nativeId: string }) => { calls++; await done; return success(input); };
  const first = new PersonalAgentRuntime(store.db, roles, driver, opts);
  stale(store, first, 'coach');
  const second = new PersonalAgentRuntime(store.db, roles, driver, opts);
  const pumps = Promise.all([first.pump('coach'), second.pump('coach')]);
  try {
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(calls, 1);
    assert.equal(store.db.prepare("SELECT count(*) n FROM personal_agent_runs WHERE status='running'").get()?.n, 1);
    finish(); await pumps;
    assert.equal(first.snapshot('coach').lastRun?.status, 'completed');
  } finally { finish(); await pumps; await first.shutdown(); await second.shutdown(); store.close(); }
});

test('wake decisions log one safe line for held, ran, retry and withdrawn', async t => {
  const lines: string[] = [];
  t.mock.method(console, 'log', (line: string) => lines.push(line));
  const store = new BoardStore(':memory:');
  let held = true, fail = false, checks = 0, race = false;
  const runtime = new PersonalAgentRuntime(store.db, roles, async input => {
    if (fail) throw new PersonalAgentError('PERSONAL_NATIVE_FAILED');
    return success(input);
  }, { ...opts, oneThread: true, assertUnowned: async () => {
    checks++;
    if (held || (race && checks % 2 === 0)) { const error = new PersonalAgentError('NATIVE_OWNED_ELSEWHERE'); error.owner = 'desktop'; throw error; }
  } });
  try {
    runtime.enqueue('coach', { type: 'evidence', source: 'synthetic', key: 'one', payload: { text: 'synthetic-private-text' } });
    await runtime.pump('coach');
    held = false; runtime.threadFreed(runtime.snapshot('coach').nativeId);
    await runtime.pump('coach');
    fail = true;
    runtime.enqueue('coach', { type: 'evidence', source: 'synthetic', key: 'two', payload: {} });
    await runtime.pump('coach');
    await runtime.pump('coach'); // The failed turn now waits for its retry deadline.
    checks = 0; race = true;
    runtime.enqueue('tutor', { type: 'evidence', source: 'synthetic', key: 'race', payload: {} });
    await runtime.pump('tutor');
    const logs = lines.map(line => JSON.parse(line));
    assert.deepEqual(logs.map(line => line.decision), ['held', 'ran', 'ran', 'retry', 'withdrawn']);
    assert.ok(logs.every(line => ['coach', 'tutor'].includes(line.role) && typeof line.reason === 'string' && line.queuedCount === 1));
    assert.ok(!lines.join('').includes('synthetic-private-text'));
    assert.ok(!lines.join('').includes(runtime.snapshot('coach').nativeId));
  } finally { await runtime.shutdown(); store.close(); }
});

test('a running wake is logged before its native driver completes', async t => {
  const lines: string[] = [];
  t.mock.method(console, 'log', (line: string) => lines.push(line));
  const store = new BoardStore(':memory:');
  let finish!: () => void;
  const done = new Promise<void>(resolve => { finish = resolve; });
  const runtime = new PersonalAgentRuntime(store.db, roles, async input => { await done; return success(input); }, opts);
  runtime.enqueue('coach', { type: 'evidence', source: 'synthetic', key: 'pending-driver', payload: {} });
  const pump = runtime.pump('coach');
  try {
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(runtime.snapshot('coach').lastRun?.status, 'running');
    assert.equal(lines.length, 1, 'a slow or stalled driver cannot hide the wake decision');
    assert.equal(JSON.parse(lines[0]).decision, 'ran');
    finish(); await pump;
    assert.equal(lines.length, 1, 'completion does not log the same wake twice');
  } finally { finish(); await pump; await runtime.shutdown(); store.close(); }
});

test('held snapshots count every queued event and record its oldest age without taking ownership', async () => {
  const store = new BoardStore(':memory:'); let owner = 'desktop', releases = 0;
  const runtime = new PersonalAgentRuntime(store.db, roles, success, { ...opts, oneThread: true, releaseDesktop: async () => { releases++; return true; },
    assertUnowned: async () => { if (owner) { const error = new PersonalAgentError('NATIVE_OWNED_ELSEWHERE'); error.owner = owner; throw error; } } });
  try {
    const run = stale(store, runtime, 'coach', { ownerPid: process.pid, nextRetryAt: new Date(at + 60_000).toISOString() });
    store.db.prepare('UPDATE personal_agent_events SET created_at=? WHERE run_id=?').run(new Date(at - 27 * 3600_000).toISOString(), run.id);
    await runtime.inspectHold('coach');
    const state = runtime.snapshot('coach');
    assert.equal(state.status, 'held');
    assert.equal(state.hold?.owner, 'desktop');
    assert.equal(state.hold?.queuedCount, 1);
    assert.equal(state.hold?.oldestAgeMs, 27 * 3600_000);
    assert.equal(releases, 0);
    owner = 'terminal'; await runtime.inspectHold('coach');
    assert.equal(runtime.snapshot('coach').hold?.owner, 'terminal', 'a real outside owner still holds queued work');
    owner = ''; await runtime.inspectHold('coach');
    assert.equal(runtime.snapshot('coach').hold, null);
  } finally { await runtime.shutdown(); store.close(); }
});

for (const role of ['coach', 'tutor'] as const) for (const live of [false, true]) {
  test(`${role}: inspecting queued work during a ${live ? 'live' : 'one-shot'} Board turn never reports an outside owner`, async () => {
    const store = new BoardStore(':memory:');
    let finish!: () => void, started!: () => void, active = false, inspections = 0;
    const done = new Promise<void>(resolve => { finish = resolve; });
    const entered = new Promise<void>(resolve => { started = resolve; });
    const runtime = new PersonalAgentRuntime(store.db, roles, async input => {
      active = true; input.onProcess(20202); started();
      await done; active = false; return success(input);
    }, { ...opts, oneThread: true, ownerAlive: pid => pid === 20202, assertUnowned: async () => {
      inspections++;
      if (active) { const error = new PersonalAgentError('NATIVE_OWNED_ELSEWHERE'); error.owner = 'terminal'; throw error; }
    }, ...(live ? { live: { enabled: () => true, active: () => active, preempt: () => false, release: async () => {},
      pids: () => new Set(active ? [20202] : []), shutdown: async () => {} } } : {}) });
    runtime.enqueue(role, { type: 'evidence', source: 'synthetic', key: 'first', payload: {} });
    const pump = runtime.pump(role);
    try {
      await entered;
      const checked = inspections;
      const queued = runtime.enqueue(role, { type: 'evidence', source: 'synthetic', key: 'during-turn', payload: {} });
      await runtime.inspectHold(role);
      const snapshot = runtime.snapshot(role);
      assert.equal(snapshot.status, 'running');
      assert.ok(snapshot.activeRunId, 'the role Stop control has an active run');
      assert.equal(snapshot.hold, null, 'the Board driver is not an outside terminal');
      assert.ok(!snapshot.waitsForClaude);
      assert.equal(snapshot.events.find(event => event.id === queued.id)?.state, 'queued');
      assert.equal(inspections, checked, 'a known Board job needs no outside-owner inspection');
    } finally { finish(); await pump; await runtime.shutdown(); store.close(); }
  });
}

test('an ownership read started before a Board turn cannot add a stale hold after that turn starts', async () => {
  const store = new BoardStore(':memory:');
  let finish!: () => void, started!: () => void, inspected!: () => void, reject!: (error: Error) => void, checks = 0;
  const done = new Promise<void>(resolve => { finish = resolve; });
  const entered = new Promise<void>(resolve => { started = resolve; });
  const checking = new Promise<void>(resolve => { inspected = resolve; });
  const ownership = new Promise<void>((_resolve, fail) => { reject = fail; });
  const runtime = new PersonalAgentRuntime(store.db, roles, async input => { started(); await done; return success(input); }, {
    ...opts, oneThread: true, assertUnowned: async () => { if (++checks === 1) { inspected(); await ownership; } },
  });
  runtime.enqueue('coach', { type: 'evidence', source: 'synthetic', key: 'first', payload: {} });
  const inspection = runtime.inspectHold('coach');
  await checking;
  const pump = runtime.pump('coach');
  try {
    await entered;
    runtime.enqueue('coach', { type: 'evidence', source: 'synthetic', key: 'during-turn', payload: {} });
    const error = new PersonalAgentError('NATIVE_OWNED_ELSEWHERE'); error.owner = 'terminal'; reject(error);
    await inspection;
    assert.equal(runtime.snapshot('coach').hold, null);
    assert.equal(runtime.snapshot('coach').status, 'running');
  } finally { reject(Error('Test ended')); finish(); await inspection; await pump; await runtime.shutdown(); store.close(); }
});

for (const role of ['coach', 'tutor'] as const) {
  test(`${role}: a held role accepts an explicit human message and exposes it queued in snapshot.events`, async () => {
    const store = new BoardStore(':memory:'); let releases = 0;
    const runtime = new PersonalAgentRuntime(store.db, roles, success, { ...opts, oneThread: true,
      releaseDesktop: async () => { releases++; return true; },
      assertUnowned: async () => { const error = new PersonalAgentError('NATIVE_OWNED_ELSEWHERE'); error.owner = 'desktop'; throw error; } });
    try {
      runtime.enqueue(role, { type: 'evidence', source: 'synthetic', key: 'background', payload: {} });
      await runtime.inspectHold(role);
      assert.equal(runtime.snapshot(role).status, 'held');
      const message = { requestId: randomUUID(), text: 'Synthetic message' };
      const receipt = runtime.humanMessage(role, message);
      assert.equal(receipt.state, 'queued');
      assert.deepEqual(runtime.humanMessage(role, message), receipt, 'a retry retains the same queued event');
      assert.deepEqual(runtime.snapshot(role).events.find(event => event.id === receipt.id), { ...receipt, sourcePolicyError: null });
      assert.equal(releases, 0, 'admission alone starts no process and releases no owner');
    } finally { await runtime.shutdown(); store.close(); }
  });
}
