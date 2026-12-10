import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { NotesError, NotesStore, consolidationMessage, type StartConversation } from '../server/notes';
import { noteChanged } from '../shared/notes';

function fixture() {
  let at = new Date('2026-10-29T08:00:00Z');
  const db = new DatabaseSync(':memory:');
  const store = new NotesStore(db, () => at);
  const sent: Parameters<StartConversation>[0][] = [];
  const start: StartConversation = input => { sent.push(input); return { conversation: { id: `conv-${input.requestId}` }, turn: { id: `turn-${input.requestId}` } }; };
  const tick = () => { at = new Date(at.getTime() + 60_000); };
  const add = (text: string) => { const note = store.create({ requestId: randomUUID(), text }); tick(); return note; };
  const get = (id: string) => store.snapshot().notes.find(n => n.id === id)!;
  return { store, sent, start, add, get, tick };
}
const code = (expected: string) => (error: unknown) => error instanceof NotesError && error.code === expected;

test('a note is created once per request and saved at its displayed revision', () => {
  const { store, get } = fixture();
  const requestId = randomUUID();
  const note = store.create({ requestId, text: '' });
  assert.equal(store.create({ requestId, text: '' }).id, note.id);
  assert.throws(() => store.create({ requestId, text: 'autre texte' }), code('NOTE_REQUEST_CONFLICT'));
  assert.equal(noteChanged(note), false, 'an empty note waits for nothing');

  store.update(note.id, { expectedRevision: 1, text: 'Atlas\nzoom, dessin, questions à l’IA' });
  assert.equal(get(note.id).revision, 2);
  assert.equal(noteChanged(get(note.id)), true);
  assert.throws(() => store.update(note.id, { expectedRevision: 1, text: 'stale' }), code('NOTE_REVISION_CONFLICT'));
  assert.equal(store.update(note.id, { expectedRevision: 2, text: 'Atlas\nzoom, dessin, questions à l’IA' }).revision, 2, 'same text keeps the revision');
  assert.throws(() => store.remove(note.id, { expectedRevision: 1 }), code('NOTE_REVISION_CONFLICT'));
  store.remove(note.id, { expectedRevision: 2 });
  assert.equal(store.snapshot().notes.length, 0);
});

test('consolidation sends the displayed revisions oldest first; an edited note waits again', () => {
  const { store, sent, start, add, get, tick } = fixture();
  const first = add('Banque\nRendez-vous jeudi 10h');
  const second = add('Atlas\nl’ingénieur zoome et pose des questions');
  const requestId = randomUUID();
  const input = { requestId, notes: [{ id: second.id, revision: 1 }, { id: first.id, revision: 1 }], provider: 'claude', model: 'claude-opus-5-5' };

  const receipt = store.consolidate(input, start);
  assert.equal(receipt.replayed, false);
  assert.deepEqual(receipt.consolidation.notes, [{ id: first.id, revision: 1 }, { id: second.id, revision: 1 }]);
  assert.equal(receipt.consolidation.conversationId, `conv-${requestId}`);
  assert.equal(sent[0].model, 'claude-opus-5-5');
  assert.ok(sent[0].text.indexOf('Rendez-vous jeudi') < sent[0].text.indexOf('l’ingénieur zoome'));
  assert.match(sent[0].text, /calendar_propose/);
  assert.equal(noteChanged(get(first.id)), false);

  // A retry replays the receipt; a new request cannot resend the same revision.
  assert.equal(store.consolidate(input, start).replayed, true);
  assert.equal(sent.length, 1);
  assert.throws(() => store.consolidate({ ...input, provider: 'codex' }, start), code('NOTE_REQUEST_CONFLICT'));
  assert.throws(() => store.consolidate({ ...input, requestId: randomUUID() }, start), code('NOTE_ALREADY_SENT'));

  // The note stays editable; its new version waits for the next consolidation.
  tick();
  const edited = store.update(first.id, { expectedRevision: 1, text: 'Banque\nRendez-vous déplacé à vendredi' });
  assert.equal(noteChanged(edited), true);
  store.consolidate({ requestId: randomUUID(), notes: [{ id: first.id, revision: 2 }], provider: 'claude' }, start);
  assert.match(sent[1].text, /déjà envoyée une fois, version modifiée\nBanque\nRendez-vous déplacé à vendredi/);
});

test('a stale revision, an empty note or a failed start changes nothing', () => {
  const { store, sent, start, add, get } = fixture();
  const note = add('v1');
  store.update(note.id, { expectedRevision: 1, text: 'v2' });
  assert.throws(() => store.consolidate({ requestId: randomUUID(), notes: [{ id: note.id, revision: 1 }], provider: 'claude' }, start), code('NOTE_REVISION_CONFLICT'));
  const empty = add('   ');
  assert.throws(() => store.consolidate({ requestId: randomUUID(), notes: [{ id: empty.id, revision: 1 }], provider: 'claude' }, start), code('NOTE_EMPTY'));

  const requestId = randomUUID();
  assert.throws(() => store.consolidate({ requestId, notes: [{ id: note.id, revision: 2 }], provider: 'claude' }, () => { throw new Error('COMPANION_STOPPING'); }));
  assert.equal(get(note.id).consolidatedRevision, null);
  assert.equal(store.snapshot().consolidations.length, 0);
  store.consolidate({ requestId, notes: [{ id: note.id, revision: 2 }], provider: 'claude' }, start);
  assert.equal(sent.length, 1);
});

test('a failed resend restores the earlier consolidation of each note', () => {
  const { store, start, add, get } = fixture();
  const note = add('idée');
  const firstId = randomUUID();
  store.consolidate({ requestId: firstId, notes: [{ id: note.id, revision: 1 }], provider: 'claude' }, start);
  store.update(note.id, { expectedRevision: 1, text: 'idée précisée' });
  assert.throws(() => store.consolidate({ requestId: randomUUID(), notes: [{ id: note.id, revision: 2 }], provider: 'claude' }, () => { throw new Error('down'); }));
  assert.equal(get(note.id).consolidatedRevision, 1);
  assert.equal(get(note.id).consolidationId, firstId);
});

test('a consolidation longer than one assistant message is refused before anything is sent', () => {
  const { store, sent, start, add, get } = fixture();
  const notes = Array.from({ length: 4 }, () => add('x'.repeat(3900)));
  assert.throws(() => store.consolidate({ requestId: randomUUID(), notes: notes.map(n => ({ id: n.id, revision: 1 })), provider: 'claude' }, start), code('NOTES_TOO_LONG'));
  assert.equal(sent.length, 0);
  assert.ok(notes.every(n => get(n.id).consolidatedRevision === null));
});

test('the message keeps each note verbatim with its Paris writing time', () => {
  const message = consolidationMessage([{ text: '  demain : appeler Léa  ', created_at: '2026-10-29T08:00:00Z', updated_at: '2026-10-29T08:00:00Z', consolidated_revision: null }]);
  assert.match(message, /Consolide mes 1 note ci-dessous/);
  assert.match(message, /--- Note 1 · écrite le .*09:00\ndemain : appeler Léa$/);
});
