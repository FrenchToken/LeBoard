import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

test('a page can explicitly adopt the Board draft from a conflict receipt without adopting it silently', async () => {
  const sent: any[] = [];
  const parent = { postMessage(message: unknown) { sent.push(message); } };
  let receive!: (event: unknown) => void;
  const window: any = { parent, addEventListener(type: string, callback: typeof receive) { if (type === 'message') receive = callback; } };
  runInNewContext(readFileSync(new URL('../public/artifact-bridge.js', import.meta.url), 'utf8'), { window, setTimeout, clearTimeout });
  const identity = { protocol: 'master-board.artifact/1', nonce: 'nonce', artifactId: 'fixture', revision: 'revision' };
  const deliver = (data: unknown) => receive({ source: parent, origin: 'http://127.0.0.1:47831', data: { ...identity, ...data as object } });
  deliver({ type: 'init', questions: ['q'], drafts: [{ questionId: 'q', text: 'First saved draft', version: 1, savedAt: '2026-10-24T10:00:00Z' }], features: { draft: true, state: true } });
  const board = await window.MasterBoardArtifact.connect();
  deliver({ type: 'state', questionId: 'q', draft: { status: 'held', text: 'Text saved in another tab', version: 2, savedAt: '2026-10-24T10:01:00Z' }, reason: 'not-seen' });

  assert.equal(board.saveDraft('q', 'My unfinished change'), true);
  assert.equal(sent.at(-1).baseVersion, 1, 'Receiving a conflict must not silently adopt another version');
  assert.equal(board.adoptDraft('q', 3), false, 'An unreported version cannot be adopted');
  assert.equal(board.adoptDraft('q', 2), true, 'The author can offer an explicit choice after showing the conflicting text');
  assert.equal(board.saveDraft('q', 'My explicit resolution'), true);
  assert.equal(sent.at(-1).baseVersion, 2);
  assert.equal(board.adoptDraft('another-question', 2), false);
});
