import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { PageNotes } from '../server/page-notes';
import { PAGE_NOTES_CORE } from '../server/page-notes-script';
import { foldPieces, resolveQuote } from '../src/lib/textAnchor';
import { figureStateShown, resolveFigurePart, type NoteAuthor } from '../shared/page-notes';

const owner: NoteAuthor = { kind: 'owner' };
const tutor: NoteAuthor = { kind: 'agent', provider: 'claude', sessionId: 'claude:tutor', name: 'Tutor' };
const quote = { selector: { exact: 'KV  cache\n grows', prefix: 'the ', suffix: ' with', start: 4, end: 18 } };

test('a highlight, a comment for the agent and its reply make one thread; nothing is lost on edit', () => {
  const notes = new PageNotes(new DatabaseSync(':memory:'));
  const highlight = notes.create('kv', { requestId: randomUUID(), pageVersion: 1, kind: 'highlight', text: '', anchor: quote }, owner);
  assert.equal(highlight.anchor?.selector?.exact, 'KV cache grows', 'the quote is folded like the page text');
  const edited = notes.edit(highlight.id, { text: 'Why linear?' }, owner);
  assert.equal(edited.kind, 'comment');
  assert.deepEqual(edited.versions.map(v => v.text), ['']);
  const ask = notes.create('kv', { requestId: randomUUID(), pageVersion: 1, kind: 'reply', text: 'Explain it with numbers', replyTo: highlight.id, askAgent: true }, owner);
  notes.setDelivery(ask.id, { to: 'claude:tutor', state: 'queued', code: null });
  assert.equal(notes.awaiting('claude:tutor').length, 1, 'the thread waits for the agent');
  const answer = notes.create('kv', { requestId: randomUUID(), pageVersion: 1, kind: 'reply', text: '2 bytes × layers × tokens', replyTo: highlight.id }, tutor);
  assert.equal(notes.awaiting('claude:tutor').length, 0, 'the agent answered');
  assert.deepEqual(notes.thread(answer.id).map(n => n.id), [highlight.id, ask.id, answer.id]);
  assert.throws(() => notes.edit(answer.id, { text: 'mine now' }, owner), /NOTE_NOT_YOURS/);
});

test('requests are idempotent, kinds are checked, and replies stay one level deep', () => {
  const notes = new PageNotes(new DatabaseSync(':memory:'));
  const requestId = randomUUID();
  const input = { requestId, pageVersion: 2, kind: 'comment', text: 'Source?', anchor: null };
  assert.equal(notes.create('p', input, owner).id, notes.create('p', input, owner).id);
  assert.throws(() => notes.create('p', { ...input, text: 'Other' }, owner), /NOTE_REQUEST_CONFLICT/);
  assert.throws(() => notes.create('p', { requestId: randomUUID(), pageVersion: 2, kind: 'suspicious', text: 'x' }, owner), /NOTE_KIND_NOT_ALLOWED/);
  assert.throws(() => notes.create('p', { requestId: randomUUID(), pageVersion: 2, kind: 'comment', text: 'x' }, tutor), /NOTE_KIND_NOT_ALLOWED/);
  assert.throws(() => notes.create('p', { requestId: randomUUID(), pageVersion: 2, kind: 'highlight', text: '' }, owner), /NOTE_ANCHOR_REQUIRED/);
  const agent = notes.create('p', { requestId: randomUUID(), pageVersion: 2, kind: 'counter-argument', text: 'Chinchilla disagrees', anchor: quote, links: ['https://arxiv.org/abs/2203.15556'] }, tutor);
  const reply = notes.create('p', { requestId: randomUUID(), pageVersion: 2, kind: 'reply', text: 'ok', replyTo: agent.id }, owner);
  assert.throws(() => notes.create('p', { requestId: randomUUID(), pageVersion: 2, kind: 'reply', text: 'deeper', replyTo: reply.id }, owner), /NOTE_REPLY_TARGET_INVALID/);
  assert.throws(() => notes.create('other', { requestId: randomUUID(), pageVersion: 1, kind: 'reply', text: 'cross', replyTo: agent.id }, owner), /NOTE_REPLY_TARGET_INVALID/);
  assert.equal(notes.setStatus(agent.id, { status: 'resolved' }).status, 'resolved');
});

test('the page script folds text like the claims index and finds a repeated quote by its context', () => {
  const { boardFold, boardResolve } = new Function(`${PAGE_NOTES_CORE}; return { boardFold, boardResolve };`)();
  const p = { block: 'p' }, q = { block: 'q' };
  // Two paragraphs with no whitespace between them still read as two words.
  const folded = boardFold([{ text: '  The KV\n cache ', ...p }, { text: 'grows.', ...p }, { text: 'The KV cache', ...q }, { text: ' shrinks.', ...q }]);
  assert.equal(folded.text, 'The KV cache grows. The KV cache shrinks.');
  assert.deepEqual(boardResolve(folded.text, { exact: 'KV cache', suffix: ' shrinks' }), [24, 32]);
  assert.deepEqual(boardResolve(folded.text, { exact: 'KV cache', start: 3 }), [4, 12]);
  assert.equal(boardResolve(folded.text, { exact: 'KV cache vanishes' }), null, 'a passage gone from the page is not found, never guessed');
  // Each folded character points back to its text piece and offset.
  assert.equal(folded.node[24], 2); assert.equal(folded.off[24], 4);
});

test('page and document threads with the same id stay separate, including retries and replies', () => {
  const db = new DatabaseSync(':memory:'), notes = new PageNotes(db);
  try {
    const input = { requestId: randomUUID(), pageVersion: 1, kind: 'comment', text: 'Synthetic comment' };
    const page = notes.create('same', input, owner);
    const place = { store: 'artifact' as const, revision: 'a'.repeat(64) };
    assert.throws(() => notes.create('same', input, owner, place), /NOTE_REQUEST_CONFLICT/);
    const docInput = { ...input, requestId: randomUUID() };
    const doc = notes.create('same', docInput, owner, place);
    assert.equal(notes.create('same', docInput, owner, place).id, doc.id);
    assert.deepEqual(notes.list('same').map(n => n.id), [page.id]);
    assert.deepEqual(notes.list('same', 'artifact').map(n => n.id), [doc.id]);
    assert.throws(() => notes.create('same', { ...input, requestId: randomUUID(), kind: 'reply', replyTo: doc.id }, owner), /NOTE_REPLY_TARGET_INVALID/);
    assert.throws(() => notes.create('same', { ...input, requestId: randomUUID(), kind: 'reply', replyTo: page.id }, owner, place), /NOTE_REPLY_TARGET_INVALID/);
    const reply = notes.create('same', { ...input, requestId: randomUUID(), kind: 'reply', replyTo: doc.id }, tutor, place);
    assert.deepEqual(notes.thread(doc.id).map(n => n.id), [doc.id, reply.id]);
    assert.equal(notes.get(reply.id).revision, place.revision);
    notes.setDelivery(doc.id, { to: '', state: 'blocked', code: 'NOTE_OWNER_NOT_FOUND' });
    notes.askAgentLater(doc.id, owner);
    assert.equal(notes.get(doc.id).askAgent, true);
    // The first Send for a kept comment and a retry both clear only a definite refusal.
    notes.askAgentLater(doc.id, owner);
    assert.equal(notes.get(doc.id).delivery, null);
    notes.setDelivery(doc.id, { to: 'claude:tutor', state: 'uncertain', code: null });
    assert.equal(notes.askAgentLater(doc.id, owner).delivery?.state, 'uncertain');
  } finally { db.close(); }
});

test('opening a legacy notes database preserves page notes and request identities', () => {
  const db = new DatabaseSync(':memory:');
  try {
    const before = new PageNotes(db), input = { requestId: randomUUID(), pageVersion: 1, kind: 'comment', text: 'Synthetic legacy comment' };
    before.create('legacy', input, owner);
    db.exec('DROP INDEX page_notes_place; ALTER TABLE page_notes DROP COLUMN store; ALTER TABLE page_notes DROP COLUMN revision; ALTER TABLE page_notes DROP COLUMN asked_at; ALTER TABLE page_notes DROP COLUMN send_attempt;');
    const after = new PageNotes(db), note = after.create('legacy', input, owner);
    assert.equal(note.store, 'page'); assert.equal(note.revision, null);
    assert.equal(after.list('legacy', 'artifact').length, 0);
    assert.equal(after.list('legacy').length, 1);
  } finally { db.close(); }
});

test('a late Send and a blocked retry keep the time of that act across a reopen', () => {
  const db = new DatabaseSync(':memory:');
  let at = '2026-11-01T00:00:00Z';
  const notes = new PageNotes(db, () => at);
  try {
    const kept = notes.create('synthetic', { requestId: randomUUID(), pageVersion: 1, kind: 'comment', text: 'Synthetic kept note.' }, owner);
    assert.equal(kept.askedAt, null);
    at = '2026-11-05T00:00:00Z';
    assert.equal(notes.askAgentLater(kept.id, owner).askedAt, at);
    assert.equal(new PageNotes(db).get(kept.id).askedAt, at);
    notes.setDelivery(kept.id, { to: '', state: 'blocked', code: 'NOTE_OWNER_NOT_FOUND' });
    at = '2026-11-05T01:00:00Z';
    assert.equal(notes.askAgentLater(kept.id, owner).askedAt, at);
    assert.equal(notes.get(kept.id).delivery, null);
    notes.setDelivery(kept.id, { to: 'claude:owner', state: 'queued', code: null });
    at = '2026-11-05T02:00:00Z';
    assert.equal(notes.askAgentLater(kept.id, owner).askedAt, '2026-11-05T01:00:00Z', 'a repeated Send is not another act');
  } finally { db.close(); }
});

test('native document anchors match the page script across whitespace and repeated passages', () => {
  const { boardFold, boardResolve } = new Function(`${PAGE_NOTES_CORE}; return { boardFold, boardResolve };`)();
  for (const pieces of [
    [{ text: '  First\n passage ', block: 1 }, { text: 'with inline text.', block: 1 }, { text: 'Second passage.', block: 2 }],
    [{ text: 'same same', block: 1 }, { text: '\t same\n same ', block: 2 }],
    [{ text: 'one', block: 1 }, { text: 'two', block: 2 }, { text: ' three', block: 2 }],
  ]) {
    const folded = foldPieces(pieces);
    assert.deepEqual(folded, boardFold(pieces));
    for (const selector of [{ exact: 'same', start: 12 }, { exact: 'passage', suffix: ' with inline' }, { exact: 'one two' }, { exact: 'missing' }]) {
      assert.deepEqual(resolveQuote(folded.text, selector), boardResolve(folded.text, selector));
    }
  }
});

test('a thread redirected to an owner no longer waits on its earlier recipient', () => {
  const db = new DatabaseSync(':memory:'), notes = new PageNotes(db);
  try {
    const root = notes.create('synthetic', { requestId: randomUUID(), pageVersion: 1, kind: 'comment', text: 'Explain it.', askAgent: true }, owner);
    notes.setDelivery(root.id, { to: 'claude:maker', state: 'queued', code: null });
    const reply = notes.create('synthetic', { requestId: randomUUID(), pageVersion: 1, kind: 'reply', replyTo: root.id, text: 'One more question.', askAgent: true }, owner);
    notes.setDelivery(reply.id, { to: 'claude:owner', state: 'queued', code: null, via: 'owner', owner: 'atlas' });
    assert.equal(notes.awaiting('claude:maker').length, 0);
    assert.equal(notes.awaiting('claude:owner').length, 1);
  } finally { db.close(); }
});

test('#538: a label inside a figure is found again by its text, prefix and suffix in the figure\'s own text', () => {
  const { boardFold, boardResolve, boardStateShown } = new Function(`${PAGE_NOTES_CORE}; return { boardFold, boardResolve, boardStateShown };`)();
  // Each SVG <text> is a block of its own: two labels never run together.
  const pieces = [{ text: '{"observation": "ok", "tokens": 412}', block: 'pre' }, { text: 'Tokens: ', block: 'p' }, { text: '1,284', block: 'p' },
    { text: 'action: 150', block: 'text1' }, { text: 'cap: 2,000 ', block: 'text2' }, { text: '(assumed)', block: 'text2' }, { text: 'cap: 150', block: 'text3' }];
  const folded = boardFold(pieces).text;
  assert.equal(folded, '{"observation": "ok", "tokens": 412} Tokens: 1,284 action: 150 cap: 2,000 (assumed) cap: 150');
  const part = { text: 'cap: 150', prefix: 'cap: 2,000 (assumed) ', suffix: '', start: folded.indexOf('cap: 150') };
  const at = resolveFigurePart(folded, part)!;
  assert.deepEqual([folded.slice(...at), at[0]], ['cap: 150', folded.lastIndexOf('cap: 150')], 'the prefix tells the repeated label apart');
  assert.equal(resolveFigurePart(folded, { text: 'a label that was removed', prefix: '', suffix: '' }), null, 'a label the figure no longer has is not found, never guessed');
  assert.equal(resolveFigurePart(folded, null), null);
  for (const p of [part, { text: '1,284', prefix: 'Tokens: ', suffix: ' action' }, { text: 'cap', prefix: '', suffix: ': 150' }]) {
    assert.deepEqual(boardResolve(folded, { exact: p.text, prefix: p.prefix, suffix: p.suffix }), resolveFigurePart(folded, p), 'the page script and the shared helper agree');
  }
  // State: a note with no state, or a figure with no state, always shows; otherwise the states must be equal.
  for (const [note, now, shown] of [[null, '2', true], [undefined, null, true], ['1', '1', true], ['1', '2', false], ['1', null, false], [null, null, true]] as const) {
    assert.equal(figureStateShown(note, now), shown, `note ${note} at figure ${now}`);
    assert.equal(boardStateShown(note, now), shown, `script: note ${note} at figure ${now}`);
  }
});

test('#538: a figure label with its state is stored and read back; an old whole-figure anchor stays readable', () => {
  const notes = new PageNotes(new DatabaseSync(':memory:'));
  const whole = { id: 'fig-a', index: 0, hash: 'abc', tag: 'figure', label: 'One turn' };
  const withPart = { ...whole, part: { text: '1,284', prefix: 'Tokens: ', suffix: ' of 8,000', start: 20 }, state: '3' };
  const old = notes.create('p', { requestId: randomUUID(), pageVersion: 1, kind: 'highlight', text: '', anchor: { figure: whole } }, owner);
  const label = notes.create('p', { requestId: randomUUID(), pageVersion: 1, kind: 'highlight', text: '', anchor: { figure: withPart } }, owner);
  assert.deepEqual(notes.get(old.id)?.anchor?.figure, whole);
  assert.deepEqual(notes.get(label.id)?.anchor?.figure, withPart, 'the maker reads the figure id, the label, its context and the state');
  assert.throws(() => notes.create('p', { requestId: randomUUID(), pageVersion: 1, kind: 'highlight', text: '', anchor: { figure: { ...whole, part: { text: '', prefix: '', suffix: '' } } } }, owner), 'an empty label is refused');
  assert.throws(() => notes.create('p', { requestId: randomUUID(), pageVersion: 1, kind: 'highlight', text: '', anchor: { figure: { ...whole, extra: 1 } as never } }, owner), 'unknown fields stay refused');
});
