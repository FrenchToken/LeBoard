import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { createApi } from '../server/app';
import { noteMessage } from '../server/note-message';
import { PageNotes } from '../server/page-notes';
import { BoardService } from '../server/service';
import { BoardStore } from '../server/store';
import { NOTE_TEXT_MAX, type FeedbackItem, type NoteAuthor, type PageNote } from '../shared/page-notes';
import { feedbackStatus, matchesFeedback, passageEditRequest, pendingAskTurn, selectionShortcut } from '../src/lib/noteInteractions';
import { appendDictation, dictationLocale } from '../src/lib/voiceDictation';

const owner: NoteAuthor = { kind: 'owner' };
const agent: NoteAuthor = { kind: 'agent', name: 'Sample maker', provider: 'claude', sessionId: 'claude:sample' };
const anchor = { selector: { exact: 'Earlier values are cached.' } };
const create = (notes: PageNotes, pageId = 'sample') => notes.create(pageId, {
  requestId: randomUUID(), pageVersion: 1, kind: 'ask', text: 'Why cache values?', anchor,
}, owner);
const answer = (notes: PageNotes, root: PageNote, text = '**Reuse them** at the next step.') => notes.create(root.pageId, {
  requestId: randomUUID(), pageVersion: root.pageVersion, kind: 'reply', replyTo: root.id, text,
}, agent);

test('owner can promote an answered Ask in place and retry the same save', async () => {
  const home = await mkdtemp(join(tmpdir(), 'page-notes-promote-'));
  const store = new BoardStore(':memory:');
  const service = new BoardService({ home, dataDir: home, demo: true, port: 0, config: { sessionRoots: [] } }, store);
  const app = createApi(service);
  const notes = service.pageNotes;
  const origin = 'http://127.0.0.1:5176';
  const post = (id: string, headers = { Origin: origin, 'X-Master-Board-Action': 'local' }, suffix = '') =>
    app.request(`/api/page-notes/${id}/promote${suffix}`, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: '{}' });
  try {
    const page = service.pages.publish({ id: 'promote-sample', title: 'Cache sample', project: 'master-board', purpose: 'explain', origin: 'work', html: '<p>Earlier values are cached.</p>' }, { provider: 'claude', sessionId: randomUUID(), path: null });
    const root = create(notes, page.id);
    assert.equal((await post(root.id)).status, 409, 'an answer must exist');
    answer(notes, root);
    const followUp = notes.create(page.id, { requestId: randomUUID(), pageVersion: 1, kind: 'reply',
      replyTo: root.id, text: 'Which part?', askAgent: true }, owner);
    notes.setDelivery(followUp.id, { state: 'blocked', code: 'NOTE_OWNER_NOT_FOUND', to: '' });
    assert.equal((await service.noteOutbox.snapshot()).count, 0, 'a blocked inline follow-up stays out of the comments outbox');
    notes.setDelivery(followUp.id, { state: 'queued', code: null, to: agent.sessionId });
    const reply = answer(notes, root);
    const priorTurns = notes.thread(root.id).slice(1);
    assert.equal((await post(root.id, undefined, '?observer=1')).status, 403);
    assert.equal((await post(root.id, { Origin: 'https://example.invalid', 'X-Master-Board-Action': 'local' })).status, 403);
    assert.equal((await post(reply.id)).status, 400);
    assert.equal((await post(randomUUID())).status, 404);
    const response = await post(root.id);
    assert.equal(response.status, 200);
    const saved = await response.json() as PageNote;
    assert.equal(saved.kind, 'comment');
    assert.equal(saved.promotedAsk, true);
    assert.equal(saved.id, root.id);
    assert.deepEqual(saved.anchor, anchor);
    assert.deepEqual(notes.thread(root.id), [saved, ...priorTurns]);
    assert.deepEqual(await (await post(root.id)).json(), saved);
    assert.throws(() => notes.dismiss(root.id), /NOTE_KIND_NOT_ALLOWED/);
    const plain = notes.create(page.id, { requestId: randomUUID(), pageVersion: 1, kind: 'comment', text: 'A kept comment' }, owner);
    assert.equal((await post(plain.id)).status, 400);
  } finally {
    store.close();
    await rm(home, { recursive: true, force: true });
  }
});

test('Ask follow-ups reuse one anchor and include the previous exchange in the inline reply prompt', () => {
  const notes = new PageNotes(new DatabaseSync(':memory:'));
  const root = create(notes);
  const input = { requestId: randomUUID(), pageVersion: 1, kind: 'reply', replyTo: root.id, text: 'What about the keys?', askAgent: true };
  assert.throws(() => notes.create(root.pageId, input, owner), /NOTE_REPLY_TARGET_INVALID/);
  const first = answer(notes, root);
  const followUp = notes.create(root.pageId, input, owner);
  assert.equal(pendingAskTurn(root, [first, followUp]), followUp);
  assert.equal(notes.create(root.pageId, input, owner).id, followUp.id);
  assert.throws(() => notes.create(root.pageId, { ...input, requestId: randomUUID() }, owner), /NOTE_REPLY_TARGET_INVALID/);
  assert.throws(() => notes.promote(root.id), /NOTE_ANSWER_REQUIRED/);
  const prompt = noteMessage({ store: 'page', id: root.pageId, title: 'Cache sample', creator: null, url: 'http://127.0.0.1:1/artifacts/sample', latest: '1' },
    followUp, notes.thread(root.id), { to: 'claude:sample', via: 'creator', owner: null });
  for (const part of [anchor.selector.exact, root.text, first.text, followUp.text, 'Answer him inline', root.id]) assert.ok(prompt.includes(part), part);
  const next = answer(notes, root, 'The keys are cached too.');
  assert.equal(pendingAskTurn(root, [first, followUp, next]), null);
  assert.equal(notes.promote(root.id).kind, 'comment');
});

test('shortcut keys leave typing and modified events to the focused control', () => {
  assert.deepEqual(['H', 'a', 'c', 'F', 'Escape', 'o'].map(key => selectionShortcut(key, false, false, false)),
    ['highlight', 'ask', 'comment', 'feedback', 'dismiss', null]);
  assert.equal(selectionShortcut('h', true, false, false), null);
  assert.equal(selectionShortcut('a', false, true, false), null);
  assert.equal(selectionShortcut('f', false, false, true), null);
});

test('dictation uses the Board language with a matching browser locale and appends within the draft limit', () => {
  assert.equal(dictationLocale('fr', ['en-GB', 'fr-CA']), 'fr-CA');
  assert.equal(dictationLocale('en', ['fr-FR', 'en-GB']), 'en-GB');
  assert.equal(dictationLocale('fr', ['en-US']), 'fr-FR');
  assert.equal(appendDictation('Ask:', '  hello ', 8), 'Ask: hel');
  assert.equal(appendDictation('Ask?', ' ', 20), 'Ask?');
  assert.equal(appendDictation('Ask?', 'hello', 4), 'Ask?');
});

test('feedback matches accent-insensitive words across fields and groups fixed items as reviewed', () => {
  const note = create(new PageNotes(new DatabaseSync(':memory:')));
  const item: FeedbackItem = { note, page: { id: 'sample', store: 'page', url: '/', title: 'Mémoire de calcul' }, state: 'open' };
  assert.equal(feedbackStatus(item), 'open');
  assert.equal(feedbackStatus({ ...item, state: 'fixed' }), 'reviewed');
  assert.ok(matchesFeedback(item, 'memoire CACHED format', ['Format']));
  assert.ok(!matchesFeedback(item, 'unrelated'));
});

test('passage edit retains the instruction and question in the note budget', () => {
  const text = passageEditRequest('Edit the passage.', 'Why cache values?', 'A'.repeat(NOTE_TEXT_MAX));
  assert.ok(text.startsWith('Edit the passage.\n\nWhy cache values?\n\n'));
  assert.equal(text.length, NOTE_TEXT_MAX);
});
