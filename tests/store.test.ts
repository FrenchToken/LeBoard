import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BoardStore } from '../server/store';

test('work threads and explicit links survive reopening the database', () => {
  const dir = mkdtempSync(join(tmpdir(), 'master-board-store-'));
  let store = new BoardStore(join(dir, 'state.sqlite'));
  try {
    const ticket = store.createTask('Préparer une revue', 'Une tâche existe sans agent.');
    const { thread } = store.createThread('Revue du parcours', [ticket.id], []);
    store.linkSession(thread.id, 'codex:session-a');
    store.linkSession(thread.id, 'codex:session-a');
    store.addEvent(thread.id, 'note', 'Vérifier le parcours clavier.');
    store.close();
    store = new BoardStore(join(dir, 'state.sqlite'));
    const saved = store.detail(thread.id)!;
    assert.deepEqual(saved.thread.ticketIds, [ticket.id]);
    assert.deepEqual(saved.thread.sessionIds, ['codex:session-a']);
    assert.equal(saved.events.filter(e => e.type === 'session-linked').length, 1);
    assert.equal(saved.events.at(-1)?.text, 'Vérifier le parcours clavier.');
    assert.equal(store.tasks()[0].body, 'Une tâche existe sans agent.');
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('a send identity cannot launch twice or be reused for a different payload', () => {
  const store = new BoardStore(':memory:');
  try {
    assert.deepEqual(store.claimSend('request-a', 'session-a', 'Bonjour'), { claimed: true });
    assert.deepEqual(store.claimSend('request-a', 'session-a', 'Bonjour'), { claimed: false });
    assert.equal(store.claimSend('request-a', 'session-b', 'Bonjour').conflict, true);
    assert.equal(store.claimSend('request-a', 'session-a', 'Autre texte').conflict, true);
    const receipt = { ok: true, message: 'Accepté par le pont', receiptId: 'request-a' };
    store.finishSend('request-a', receipt);
    assert.deepEqual(store.claimSend('request-a', 'session-a', 'Bonjour').result, receipt);
  } finally { store.close(); }
});
