import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { RoutineStageSettings } from '../server/routine-stage-settings';
import { admitScheduledInput, isSmallReader } from '../server/scheduled-reader-policy';
import { runRoutineStage } from '../server/routine-stage-runner';
import { workModel } from '../server/work-brief-native';
import { nativeNewsCall } from '../server/news-native';
import { validateWorkflowSettings } from '../server/workflow-settings';
import { readerCodexCommand } from '../server/reader-native';
import type { RoutineStageModel } from '../shared/workflow-details';

const luna: RoutineStageModel = { provider: 'codex', model: 'gpt-6-luna', effort: 'medium' };
const haiku: RoutineStageModel = { provider: 'claude', model: 'claude-haiku-5-5', effort: 'medium' };
const sol: RoutineStageModel = { provider: 'codex', model: 'gpt-6.1-sol', effort: 'max' };

test('fresh defaults are small; Haiku and legacy Luna reader selections validate', () => {
  const db = new DatabaseSync(':memory:');
  try {
    const settings = new RoutineStageSettings(db), entry = settings.get('work-recall');
    assert.ok(Object.values(entry.stages).every(isSmallReader));
    for (const reader of [haiku, luna]) {
      const current = settings.get('work-recall');
      settings.mutate('work-recall', { requestId: randomUUID(), expectedVersion: current.version,
        reason: 'Synthetic reader choice.', stages: { ...current.stages, readers: reader } });
      assert.deepEqual(settings.get('work-recall').stages.readers, reader);
    }
    for (const id of ['work-recall', 'morning-brief']) for (const model of ['gpt-6.1-sol', 'gpt-6-astra', 'gpt-6-sol']) {
      const current = settings.get(id);
      assert.throws(() => settings.mutate(id, { requestId: randomUUID(), expectedVersion: current.version,
        reason: 'Synthetic refused reader.', stages: { ...current.stages, readers: { ...sol, model } } }), /ROUTINE_BULK_MODEL_REFUSED/);
      assert.equal(settings.get(id).version, current.version);
    }
  } finally { db.close(); }
});

test('rollback cannot readmit a historical strong reader and leaves the journal intact', () => {
  const db = new DatabaseSync(':memory:');
  try {
    const settings = new RoutineStageSettings(db), old = settings.get('work-recall');
    settings.mutate('work-recall', { requestId: randomUUID(), expectedVersion: 1, reason: 'Synthetic next version.', stages: old.stages });
    db.exec("UPDATE routine_stage_settings SET payload=json_set(payload,'$.after.readers.model','claude-opus-5-5') WHERE routine_id='work-recall' AND version=1");
    const history = settings.history('work-recall');
    assert.throws(() => settings.mutate('work-recall', { requestId: randomUUID(), expectedVersion: 2, targetVersion: 1,
      reason: 'Synthetic rollback.' }, 'rollback'), /ROUTINE_BULK_MODEL_REFUSED/);
    assert.deepEqual(settings.history('work-recall'), history);
    assert.equal(new RoutineStageSettings(db).get('work-recall').version, 2);
  } finally { db.close(); }
});

test('a Claude limit on a small reader fails once, and ordinary reader failures never escalate', async () => {
  const models: RoutineStageModel[] = [];
  await assert.rejects(runRoutineStage(haiku, async selection => {
    admitScheduledInput(selection, 'bulk-reader', 'raw transcript'.repeat(10000));
    models.push(selection);
    throw Error('CLAUDE_PLAN_LIMIT_REACHED');
  }), /CLAUDE_PLAN_LIMIT_REACHED/);
  assert.equal(models.length, 1); assert.ok(models.every(isSmallReader));
  let calls = 0;
  await assert.rejects(runRoutineStage(haiku, async () => { calls++; throw Error('WORK_MODEL_SCHEMA'); }), /WORK_MODEL_SCHEMA/);
  assert.equal(calls, 1);
});

test('strong reviewers receive strictly less than 16000 characters; direct workers default to bulk refusal', async () => {
  for (const model of ['gpt-6.1-sol', 'gpt-6-astra', 'gpt-6-sol'] as const) {
    const selection = { ...sol, model };
    admitScheduledInput(selection, 'prepared-summary', 'a'.repeat(15999));
    for (const length of [16000, 16001]) assert.throws(() => admitScheduledInput(selection, 'prepared-summary', 'a'.repeat(length)), /ROUTINE_PREPARED_SUMMARY_TOO_LARGE/);
    // Admission precedes directory creation, cache access and process launch.
    await assert.rejects(workModel('/unused', 'raw', z.object({}), () => {}, undefined, selection), /ROUTINE_BULK_MODEL_REFUSED/);
    await assert.rejects(workModel('/unused', 'a'.repeat(16000), z.object({}), () => {}, undefined, selection, 'prepared-summary'), /ROUTINE_PREPARED_SUMMARY_TOO_LARGE/);
    await assert.rejects(nativeNewsCall({ provider: 'codex', directory: '/unused', prompt: 'raw', schema: z.object({}), onSession: () => {}, selection }), /ROUTINE_BULK_MODEL_REFUSED/);
    assert.throws(() => readerCodexCommand(selection, '/unused'), /READER_BULK_MODEL_REFUSED/);
    assert.throws(() => validateWorkflowSettings('reader', { enabled: true, ...selection,
      schedule: { kind: 'daily', times: ['03:00'], timezone: 'Europe/Paris', onWake: true },
      limits: { kind: 'codex', maxCallsPerDay: 8, maxTokensPerDay: 100000, maxTimeMs: 120000 } }), /WORKFLOW_BULK_MODEL_REFUSED/);
  }
});
