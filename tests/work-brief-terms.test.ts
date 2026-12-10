import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { BoardStore } from '../server/store';
import { WorkBriefStore } from '../server/work-brief-store';
import { RoutineStageSettings } from '../server/routine-stage-settings';
import { WorkReadSchema, prepareWorkBrief } from '../server/work-brief-pipeline';
import { mergeWorkTerms } from '../server/work-brief-terms';
import { workChunks, WORK_READER_BYTES, WORK_READER_SESSIONS, type WorkPacket } from '../server/work-brief-source';
import type { Runtime } from '../server/config';

const text = { en: 'Synthetic result.', fr: 'Résultat synthétique.' };
const note = (sessionId: string) => ({ sessionId, summary: text, outcomes: [], decisions: [], nextStep: text, recall: [], githubIds: [] });
const packet = (count: number): WorkPacket => ({
  sources: Array.from({ length: count }, (_, i) => ({
    session: { id: `codex:${i}`, nativeId: String(i), provider: 'codex' as const, title: 'Synthetic conversation', cwd: '/synthetic',
      parentId: null, lastInteractionAt: '2026-11-07T12:00:00Z', messages: 1, readState: 'read' as const, summary: null },
    messages: [{ id: `m${i}`, at: '2026-11-07T12:00:00Z', role: 'user' as const, text: ('漢字 "\\\n').repeat(600) }], githubIds: [],
  })), github: [], coverage: { filesScanned: count, messages: count, skippedRecords: 0, excludedInternal: 0, warnings: [] },
});

test('reader terms validate with bounded weights and kinds; old notes still validate', () => {
  assert.ok(WorkReadSchema.safeParse({ sessions: [note('S1')] }).success);
  const withTerms = { ...note('S1'), terms: [{ term: 'compaction', weight: 4, kind: 'concept' }] };
  assert.ok(WorkReadSchema.safeParse({ sessions: [withTerms] }).success);
  for (const invalid of [{ term: '', weight: 4, kind: 'concept' }, { term: 'x', weight: 6, kind: 'tool' }, { term: 'x', weight: 2, kind: 'unknown' }]) {
    assert.equal(WorkReadSchema.safeParse({ sessions: [{ ...note('S1'), terms: [invalid] }] }).success, false);
  }
  assert.equal(WorkReadSchema.safeParse({ sessions: [{ ...withTerms, terms: Array(16).fill(withTerms.terms[0]) }] }).success, false);
});

test('topic terms merge aliases and keep their exact supporting sessions', () => {
  const merged = mergeWorkTerms([
    { sessionId: 'one', terms: [{ term: 'compaction', weight: 2, kind: 'concept' }] },
    { sessionId: 'two', terms: [{ term: ' Context compaction ', weight: 5, kind: 'concept' }] },
    { sessionId: 'one', terms: [{ term: 'COMPACTION', weight: 3, kind: 'concept' }] },
  ]);
  assert.deepEqual(merged, [{ term: 'compaction', weight: 5, kind: 'concept', sessionIds: ['one', 'two'] }]);
});

test('190 conversations and a long escaped Unicode message fit every serialized reader payload', () => {
  const input = packet(190);
  input.sources[0].messages[0].text = input.sources[0].messages[0].text.repeat(30);
  const chunks = workChunks(input);
  assert.ok(chunks.length >= Math.ceil(190 / WORK_READER_SESSIONS));
  for (const chunk of chunks) {
    assert.ok(Buffer.byteLength(JSON.stringify(chunk), 'utf8') <= WORK_READER_BYTES);
    assert.ok(chunk.length <= WORK_READER_SESSIONS);
  }
  for (const source of input.sources) assert.equal(chunks.flat().filter(s => s.session.id === source.session.id)
    .flatMap(s => s.messages.map(m => m.text)).join(''), source.messages[0].text);
});

test('Haiku reads each chunk once; topic words share the recall pass and survive edition storage', async () => {
  const db = new BoardStore(':memory:'), store = new WorkBriefStore(db.db), input = packet(190);
  const settings = new RoutineStageSettings(db.db), entry = settings.get('work-recall');
  settings.mutate('work-recall', { requestId: randomUUID(), expectedVersion: entry.version, reason: 'Synthetic Haiku selection.',
    stages: { ...entry.stages, readers: { provider: 'claude', model: 'claude-haiku-5-5', effort: 'medium' } } });
  let reads = 0, summaries = 0;
  try {
    const edition = await prepareWorkBrief({ home: '/synthetic', dataDir: '/synthetic', demo: true } as Runtime, store, '2026-11-08', {
      collect: async () => input, github: async (ref: WorkPacket['github'][number]) => ref,
      model: async (_dir: string, prompt: string, schema: unknown, _on: unknown, _validate: unknown, selection: { model: string }) => {
        if (schema === WorkReadSchema) {
          reads++; assert.equal(selection.model, 'claude-haiku-5-5');
          const chunk = JSON.parse(prompt.split('DATA:\n').at(-1)!);
          return { sessions: chunk.map((source: any) => ({ ...note(source.session.id), terms: [{ term: 'context compaction', weight: 4, kind: 'concept' }] })) };
        }
        summaries++; assert.ok(!prompt.includes('漢字'));
        // The synthesis reads the small notes only, without the topic words: they are grouped afterwards.
        assert.ok(!prompt.includes('"terms"') && !prompt.includes('context compaction'));
        return { summary: text, topics: [{ id: 'topic', title: text, summary: text, outcomes: [], decisions: [], nextStep: text,
          sessionIds: input.sources.map(s => s.session.id), githubIds: [], resumeSessionId: null }], recall: [], priorityTopicIds: ['topic'] };
      },
    } as any);
    assert.equal(edition.status, 'complete');
    assert.equal(reads, workChunks(input).length); assert.equal(summaries, 1);
    assert.equal(edition.topics[0].terms?.length, 1);
    assert.equal(edition.topics[0].terms![0].sessionIds.length, 190);
    assert.deepEqual(store.get('2026-11-08')!.topics, edition.topics);
  } finally { db.close(); }
});

test('legacy strong readers fail before a model call; a strong synthesis reads the notes shortened under 16,000 characters', async () => {
  for (const stage of ['readers', 'synthesis']) {
    const db = new BoardStore(':memory:'), store = new WorkBriefStore(db.db), input = packet(1);
    new RoutineStageSettings(db.db);
    db.db.prepare(`UPDATE routine_stage_settings SET payload=json_set(payload,'$.after.${stage}.model','gpt-6-astra') WHERE routine_id='work-recall'`).run();
    const recorded = new RoutineStageSettings(db.db).get('work-recall');
    let calls = 0, synthesisChars = 0;
    try {
      const edition = await prepareWorkBrief({ home: '/synthetic', dataDir: '/synthetic', demo: true } as Runtime, store, '2026-11-08', {
        collect: async () => input, github: async (ref: WorkPacket['github'][number]) => ref,
        model: async (_dir: string, prompt: string) => {
          if (++calls === 1) return { sessions: [{ ...note('S1'), summary: { en: 'a'.repeat(16000), fr: 'résumé' } }] };
          synthesisChars = prompt.length;
          return { summary: text, topics: [{ id: 'topic', title: text, summary: text, outcomes: [], decisions: [], nextStep: text, sessionIds: ['S1'], githubIds: [], resumeSessionId: null }], recall: [], priorityTopicIds: ['topic'] };
        },
      } as any);
      // 17 Nov: the 16,000-character note no longer fails the recall; the writer gets it shortened.
      assert.equal(edition.status, stage === 'readers' ? 'failed' : 'complete');
      assert.equal(edition.error, stage === 'readers' ? 'ROUTINE_BULK_MODEL_REFUSED' : null);
      assert.equal(calls, stage === 'readers' ? 0 : 2);
      if (stage === 'synthesis') assert.ok(synthesisChars > 0 && synthesisChars < 16_000);
      assert.equal(edition.stageSettingsVersion, recorded.version);
      assert.deepEqual(edition.stageModels, recorded.stages);
      assert.deepEqual(new RoutineStageSettings(db.db).get('work-recall'), recorded);
    } finally { db.close(); }
  }
});

test('equal weights rank the word more conversations share first', () => {
  const merged = mergeWorkTerms([
    { sessionId: 'one', terms: [{ term: 'alpha', weight: 3, kind: 'concept' }, { term: 'retry', weight: 3, kind: 'concept' }] },
    { sessionId: 'two', terms: [{ term: 'Retry', weight: 2, kind: 'concept' }, { term: 'launch review', weight: 5, kind: 'ticket' }] },
  ]);
  assert.deepEqual(merged.map(term => [term.term, term.weight, term.sessionIds.length]), [['launch review', 5, 1], ['retry', 3, 2], ['alpha', 3, 1]]);
});

test('the synthesis input stays a prepared summary: no terms, under 16,000 characters for a small day', async () => {
  const { labelWorkNotes, workLabels } = await import('../server/work-brief-pipeline');
  const notes = Array.from({ length: 10 }, (_, i) => ({ ...note(`codex:${i}`), terms: Array.from({ length: 15 }, (_, j) => ({ term: `word ${j}`, weight: 3, kind: 'concept' as const })) }));
  const labels = workLabels(notes.map(n => n.sessionId)), body = JSON.stringify(labelWorkNotes(notes, [], labels));
  assert.ok(!body.includes('"terms"'));
  assert.ok(body.length < 16_000);
});
