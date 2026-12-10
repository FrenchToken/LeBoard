import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BoardStore } from '../server/store';
import { AttentionStore } from '../server/attention';
import { WorkflowSettingsRegistry } from '../server/workflow-settings';
import { workflowDefaults } from '../server/workflow-defaults';
import { PIPELINE_DEFAULTS, RoutineStageSettings } from '../server/routine-stage-settings';
import { READER_EFFORT_MIGRATION } from '../server/scheduled-reader-policy';
import { PersonalAgentRuntime } from '../server/personal-agent-runtime';
import { PersonalReader, type ReaderModelInput } from '../server/personal-reader';
import type { Runtime } from '../server/config';
import type { SettingsActor, WorkflowId, WorkflowSettings } from '../shared/workflow-settings';

// 17 Nov, incident 8cc83625: the Reader ran on Haiku 5.5 at effort max. Haiku thought until its output limit and the
// 120 s call limit stopped 25 batches (READER_CALL_TIMEOUT). The work recall had the same runaway (#347).
const human: SettingsActor = { kind: 'human', id: 'Owner' };
const turns = { human: { maxBudgetUsd: 4, maxTurns: 60, maxTimeMs: 900000 }, automatic: { maxBudgetUsd: 4, maxTurns: 20, maxTimeMs: 180000 } };
const seeds = (): Record<'reader' | 'coach' | 'tutor', WorkflowSettings> => ({
  reader: { enabled: true, provider: 'claude', model: 'claude-haiku-5-5', effort: 'max', schedule: { kind: 'daily', times: ['03:00'], timezone: 'Europe/Paris', onWake: true }, limits: { kind: 'calls', maxCallsPerDay: 60, maxTokensPerDay: 2_000_000, maxTimeMs: 120000 } },
  coach: { enabled: true, provider: 'claude', model: 'claude-opus-5-5', effort: null, schedule: { kind: 'interval', minutes: 360, onWake: true }, limits: { kind: 'claude', ...turns, maxBudgetPerDay: null, policy: 'native' } },
  tutor: { enabled: true, provider: 'claude', model: 'claude-opus-5-5', effort: null, schedule: { kind: 'manual' }, limits: { kind: 'claude', ...turns, maxBudgetPerDay: null, policy: 'native' } },
});

test('17 Nov migration: a Reader on Haiku at effort max moves once to medium, recorded as a system change; a later max is kept', () => {
  const root = mkdtempSync(join(tmpdir(), 'reader-effort-')), db = new BoardStore(join(root, 'board.sqlite')), attention = new AttentionStore(db.db);
  try {
    // The live state of 17 Nov: a Board that already had its roles, and a Reader on Haiku at max. The migration is not yet recorded.
    let registry = new WorkflowSettingsRegistry(db.db, seeds(), attention);
    assert.equal(registry.get('reader').settings.effort, 'max', 'a first start keeps its seed');
    db.db.prepare('DELETE FROM workflow_settings_migrations WHERE id=?').run(READER_EFFORT_MIGRATION);
    registry.stop(); registry = new WorkflowSettingsRegistry(db.db, seeds(), attention);
    const migrated = registry.get('reader');
    assert.equal(migrated.version, 2); assert.equal(migrated.settings.effort, 'medium'); assert.equal(migrated.settings.model, 'claude-haiku-5-5');
    assert.deepEqual({ ...migrated.settings, effort: 'max' }, seeds().reader, 'only the effort changes: caps, schedule and 120 s limit are kept');
    const [change] = registry.history('reader').changes;
    assert.deepEqual(change.actor, { kind: 'system', id: READER_EFFORT_MIGRATION }); assert.equal(change.before?.effort, 'max'); assert.match(change.reason, /READER_CALL_TIMEOUT/);
    // Once only.
    registry.stop(); registry = new WorkflowSettingsRegistry(db.db, seeds(), attention);
    assert.equal(registry.get('reader').version, 2);
    // His later choice of max is kept across restarts.
    registry.update('reader', { requestId: randomUUID(), expectedVersion: 2, settings: { ...registry.get('reader').settings, effort: 'max' }, reason: 'Synthetic later choice' }, human);
    registry.stop(); registry = new WorkflowSettingsRegistry(db.db, seeds(), attention);
    assert.equal(registry.get('reader').version, 3); assert.equal(registry.get('reader').settings.effort, 'max');
    registry.stop();
  } finally { db.close(); rmSync(root, { recursive: true, force: true }); }
});

test('17 Nov migration: the morning brief readers on Haiku at max move once to medium; synthesis and a later max are kept', () => {
  const board = new BoardStore(':memory:');
  try {
    let settings = new RoutineStageSettings(board.db); const fresh = settings.get('morning-brief');
    assert.deepEqual(fresh.stages.readers, { provider: 'claude', model: 'claude-haiku-5-5', effort: 'medium' }, 'a new Board starts bounded');
    // The state left by the 15/11 migration: Luna max became Haiku max.
    const haikuMax = { provider: 'claude' as const, model: 'claude-haiku-5-5' as const, effort: 'max' as const };
    settings.mutate('morning-brief', { requestId: randomUUID(), expectedVersion: fresh.version, stages: { ...fresh.stages, readers: haikuMax }, reason: 'Synthetic 15/11 state' });
    board.db.prepare('DELETE FROM workflow_settings_migrations WHERE id=?').run(READER_EFFORT_MIGRATION + ':morning-brief');
    settings = new RoutineStageSettings(board.db);
    const migrated = settings.get('morning-brief');
    assert.equal(migrated.stages.readers.effort, 'medium'); assert.deepEqual(migrated.stages.synthesis, fresh.stages.synthesis);
    const [change] = settings.history('morning-brief').changes;
    assert.equal(change.actor, 'system'); assert.equal(change.before?.readers.effort, 'max'); assert.match(change.reason, /Haiku 5\.5/);
    assert.equal(new RoutineStageSettings(board.db).get('morning-brief').version, migrated.version, 'once only');
    settings.mutate('morning-brief', { requestId: randomUUID(), expectedVersion: migrated.version, stages: { ...migrated.stages, readers: haikuMax }, reason: 'His later choice' });
    assert.equal(new RoutineStageSettings(board.db).get('morning-brief').stages.readers.effort, 'max');
  } finally { board.close(); }
});

test('with no settings, the Haiku Reader runs at effort medium; new Boards seed medium', async () => {
  const root = mkdtempSync(join(tmpdir(), 'reader-default-effort-')), db = new BoardStore(':memory:');
  const agents = new PersonalAgentRuntime(db.db, [{ role: 'tutor', directory: root }], async () => { throw Error('No real model call'); }, { enabled: false });
  const calls: ReaderModelInput[] = [];
  const reader = new PersonalReader(db.db, agents, async input => { calls.push(input); return { observations: [] }; });
  try {
    reader.register({ batchId: 'synthetic', messages: [{ provider: 'claude', sessionId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', messageIndex: 0, at: '2026-11-17T02:00:00Z', author: 'owner', text: 'Explain the build cache.' }] });
    await reader.consume('synthetic');
    assert.deepEqual(calls.map(c => [c.provider, c.model, c.effort, c.maxTimeMs]), [['claude', 'claude-haiku-5-5', 'medium', 120_000]]);
    const runtime = { config: { sessionRoots: [] }, dataDir: root, home: root, demo: false, port: 47831 } as Runtime;
    assert.equal(workflowDefaults(db.db, runtime, []).reader.effort, 'medium');
    assert.equal(PIPELINE_DEFAULTS['morning-brief'].readers.effort, 'medium');
  } finally { await reader.shutdown(); await agents.shutdown(); db.close(); rmSync(root, { recursive: true, force: true }); }
});
