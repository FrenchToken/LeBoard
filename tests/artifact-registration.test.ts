import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BoardStore } from '../server/store';
import { ArtifactStore } from '../server/artifacts';
import { prepareRegistration } from '../server/artifact-registration';

const tutor = 'aaaaaaaa-1111-4111-8111-111111111111', coach = 'bbbbbbbb-2222-4222-8222-222222222222';
const base = { schema: 'master-board.artifact/1', id: 'reg-fixture', title: 'Fixture', kind: 'explanation', summary: '', externalUrl: 'https://example.org/lecture', creator: null, links: [], conceptIds: [], questions: [] };

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'artifact-registration-'));
  const db = new BoardStore(':memory:');
  const store = new ArtifactStore(db.db, { home: root, dataDir: root, port: 47831, demo: true, config: { sessionRoots: [] } });
  return { store, close() { db.close(); rmSync(root, { recursive: true, force: true }); } };
}

test('a new document must declare project, purpose and origin; the refusal lists the values', () => {
  const f = fixture();
  try {
    assert.throws(() => prepareRegistration(f.store, base, {}), /project must be a configured project ID.*purpose must be one of: explain.*origin\.kind must be one of: work, external/);
    const tagged = { ...base, project: 'learning', purpose: 'teach', origin: { kind: 'external' } };
    const prepared = prepareRegistration(f.store, tagged, { CLAUDE_CODE_SESSION_ID: tutor });
    assert.deepEqual(prepared.creator, { provider: 'claude', nativeId: tutor });
    const summary = f.store.summary(f.store.register(prepared).artifact.id);
    assert.deepEqual([summary.project, summary.purpose, summary.creator?.nativeId], ['learning', 'teach', tutor]);
  } finally { f.close(); }
});

test('an existing document re-registers without the tags and keeps its first creator', () => {
  const f = fixture();
  try {
    f.store.register(base);
    assert.equal(f.store.summary('reg-fixture').project, null);
    const again = prepareRegistration(f.store, { ...base, title: 'Fixture v2' }, { CLAUDE_CODE_SESSION_ID: coach });
    assert.deepEqual(again.creator, { provider: 'claude', nativeId: coach });
    f.store.register(again);
    const kept = prepareRegistration(f.store, { ...base, title: 'Fixture v3' }, { CODEX_THREAD_ID: tutor });
    assert.deepEqual(kept.creator, { provider: 'claude', nativeId: coach });
    assert.deepEqual(prepareRegistration(f.store, { ...base, creator: { provider: 'codex', nativeId: tutor } }, {}).creator, { provider: 'codex', nativeId: tutor });
    assert.throws(() => f.store.register({ ...base, project: 'not a slug' }));
  } finally { f.close(); }
});
