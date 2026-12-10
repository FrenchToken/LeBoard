import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, mkdirSync, writeFileSync, utimesSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildGraph, checkExpectation, checkBoardExpectation, type GraphDeps, type BoardOutputs } from '../server/workflow-graph';
import { BoardStore } from '../server/store';
import { AttentionStore } from '../server/attention';
import { WorkflowRepair } from '../server/workflow-repair';
import type { Expectation } from '../shared/workflow-graph';

const at = (time: string) => new Date(`2026-11-13T${time}:00+01:00`);
const sleep = [{ start: +at('01:12'), end: +at('11:00') }];
function fixture() {
  const home = mkdtempSync(join(tmpdir(), 'workflow-freshness-')), registryDir = join(home, 'registry');
  mkdirSync(registryDir);
  mkdirSync(join(home, 'Library/LaunchAgents'), { recursive: true });
  writeFileSync(join(home, 'Library/LaunchAgents/sample.plist'), '<plist><dict><key>Label</key><string>com.sample.publish</string><key>StartInterval</key><integer>3600</integer></dict></plist>');
  const log = join(home, 'publish.log'), output = join(home, 'output.txt');
  writeFileSync(log, '2026-11-13 00:28:00+01:00 published\n');
  writeFileSync(output, 'Synthetic output.'); utimesSync(output, at('00:28'), at('00:28'));
  const checks: Expectation[] = [{ kind: 'log-line', path: log, pattern: 'published', withinHours: 3 }, { kind: 'file-fresh', path: output, withinHours: 3 }];
  const registry = { id: 'sample', title: 'Sample publication', purpose: 'Publish a synthetic result.', steps: [
    { id: 'publish', title: 'Publication', actor: 'script:sample', trigger: 'Every hour', reads: [], writes: ['Output'],
      source: { kind: 'launchd', id: 'com.sample.publish' }, expects: checks }] };
  writeFileSync(join(registryDir, 'sample.json'), JSON.stringify(registry));
  const deps: GraphDeps = { home, registryDir, now: () => at('03:30'), launchctl: async () => '- 0 com.sample.publish', sleepPeriods: async () => sleep };
  return { home, deps, checks, log, output, registry, close: () => rmSync(home, { recursive: true, force: true }) };
}

test('00:28 result, 01:12–11:00 sleep: 03:30 waits, 14:30 is missing, and a new result recovers', async () => {
  const h = fixture();
  try {
    let graph = await buildGraph(h.deps);
    assert.equal(graph.steps[0].status, 'waiting');
    for (const check of graph.steps[0].checks) {
      assert.notEqual(check.met, false); assert.equal(check.met, null); assert.equal(check.waiting, true);
      assert.match(check.detail, /Waiting: the Mac was asleep.*3 awake hours/);
    }
    assert.equal((await buildGraph({ ...h.deps, now: () => at('13:16') })).steps[0].status, 'waiting', 'exact awake allowance is inclusive');
    graph = await buildGraph({ ...h.deps, now: () => at('14:30') });
    assert.equal(graph.steps[0].status, 'missing');
    assert.ok(graph.steps[0].checks.every(c => c.met === false));
    assert.match(graph.steps[0].reason!, /the Mac slept 9.8 h of it/);
    writeFileSync(h.log, '2026-11-13 11:01:00+01:00 published\n'); utimesSync(h.output, at('11:01'), at('11:01'));
    graph = await buildGraph({ ...h.deps, now: () => at('11:02') });
    assert.equal(graph.steps[0].status, 'ok'); assert.ok(graph.steps[0].checks.every(c => c.met));
  } finally { h.close(); }
});

test('unavailable, failed and empty sleep sources preserve wall-clock failures', async () => {
  const h = fixture();
  try {
    for (const sleepPeriods of [undefined, async () => null, async () => [], async () => { throw Error('not available'); }]) {
      const graph = await buildGraph({ ...h.deps, sleepPeriods });
      assert.equal(graph.steps[0].status, 'missing'); assert.ok(graph.steps[0].checks.every(c => c.met === false));
    }
  } finally { h.close(); }
});

test('sleep never excuses a missing file, missing log match, unpublished commit or failed job', async () => {
  const h = fixture();
  try {
    assert.equal((await checkExpectation(h.deps, { ...h.checks[0], path: join(h.home, 'absent') } as Expectation, at('03:30'))).met, false);
    assert.equal((await checkExpectation(h.deps, { kind: 'log-line', path: h.log, pattern: 'different', withinHours: 3 }, at('03:30'))).met, false);
    assert.equal((await checkExpectation({ ...h.deps, git: async () => '1' }, { kind: 'git-published', repo: h.home, branch: 'main' }, at('03:30'))).met, false);
    assert.equal((await buildGraph({ ...h.deps, launchctl: async () => '- 7 com.sample.publish' })).steps[0].status, 'failed');
    h.registry.steps[0].expects.push({ kind: 'git-published', repo: h.home, branch: 'main' });
    writeFileSync(join(h.deps.registryDir, 'sample.json'), JSON.stringify(h.registry));
    assert.equal((await buildGraph({ ...h.deps, git: async () => '1' })).steps[0].status, 'missing');
  } finally { h.close(); }
});

test('directory freshness and accepted no-change receipts use the same awake allowance', async () => {
  const h = fixture();
  try {
    const dir = join(h.home, 'results'); mkdirSync(dir); writeFileSync(join(dir, 'result.txt'), 'Synthetic result.');
    utimesSync(join(dir, 'result.txt'), at('00:28'), at('00:28'));
    assert.equal((await checkExpectation(h.deps, { kind: 'file-fresh', path: dir, withinHours: 3 }, at('03:30'))).waiting, true);
    writeFileSync(h.log, '2026-11-13 00:28:00+01:00 no change\n');
    assert.equal((await checkExpectation(h.deps, h.checks[0], at('03:30'), true)).waiting, true);
    assert.equal((await checkExpectation(h.deps, h.checks[0], at('14:30'), true)).met, false);
    writeFileSync(h.log, '2026-11-13 11:01:00+01:00 no change\n');
    assert.equal((await checkExpectation(h.deps, h.checks[0], at('11:02'), true)).met, true);
  } finally { h.close(); }
});

test('no repair incident or job starts while waiting; awake expiry still opens an incident', async () => {
  const h = fixture(), store = new BoardStore(':memory:'), attention = new AttentionStore(store.db);
  let now = at('03:30'), actions = 0;
  const repair = new WorkflowRepair(store.db, attention, {
    graph: () => buildGraph({ ...h.deps, now: () => now }), retry: async () => { actions++; return null; },
    diagnose: async () => { actions++; return { diagnosis: { cause: 'Synthetic failure.', evidence: [], fixKind: 'code', plan: 'Inspect synthetic data.' }, nativeId: null, costUsd: null }; },
    handOff: async () => { actions++; return { state: 'blocked', code: 'NO_BOARD_MANAGER' }; }, changed: () => {},
  }, () => now.toISOString());
  try {
    await repair.sync(); now = at('11:01'); await repair.sync();
    assert.deepEqual(repair.list(), []); assert.equal(actions, 0); assert.equal(attention.list().length, 0);
    now = at('14:30'); await repair.sync();
    assert.equal(repair.list(true).length, 1); assert.ok(actions > 0);
  } finally { await repair.shutdown(); store.close(); h.close(); }
});

test('daily Board grace counts awake minutes and preserves confirmed outcomes', async () => {
  const h = fixture();
  const outputs: BoardOutputs = { today: '2026-11-13', newsEdition: null, newsWeekly: null, workRecall: null };
  try {
    for (const output of ['news-edition', 'work-recall'] as const) {
      const check = (time: string, out = outputs) => checkBoardExpectation(h.deps, { output, due: '08:00', graceMinutes: 90 }, at(time), async () => out);
      assert.equal((await check('07:00')).scheduled, true);
      assert.equal((await check('11:30')).waiting, true);
      assert.equal((await check('12:30')).met, false);
      const good = { ...outputs, newsEdition: { date: outputs.today, status: 'complete' }, workRecall: { date: outputs.today, status: 'complete', topics: 2, error: null } };
      assert.equal((await check('11:30', good)).met, true);
      assert.equal((await check('11:30', { ...good, newsEdition: { date: outputs.today, status: 'failed' }, workRecall: { ...good.workRecall, status: 'failed' } })).met, false);
    }
  } finally { h.close(); }
});

test('weekly grace counts sleep but never excuses an already missing previous review', async () => {
  const h = fixture();
  const outputs: BoardOutputs = { today: '2026-11-13', newsEdition: null, newsWeekly: { createdAt: '2026-11-06T08:00:00+01:00' }, workRecall: null };
  try {
    const check = (time: string, out = outputs) => checkBoardExpectation(h.deps, { output: 'news-weekly', due: 'FR 08:00', graceMinutes: 90 }, at(time), async () => out);
    assert.equal((await check('11:30')).waiting, true);
    assert.equal((await check('12:30')).met, false);
    assert.equal((await check('11:30', { ...outputs, newsWeekly: null })).met, false);
    assert.equal((await check('11:30', { ...outputs, newsWeekly: { createdAt: '2026-11-13T11:01:00+01:00' } })).met, true);
  } finally { h.close(); }
});
