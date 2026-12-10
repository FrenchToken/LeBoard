import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AttentionStore } from '../server/attention';
import { BoardStore } from '../server/store';
import { QuestionAnswers } from '../server/question-answers';
import { linkedDocumentIds, linkedPageIds, linkedReaders, linkedStep, pageVersion, readerStep } from '../shared/page-questions';
import type { InputRequest, QuestionDocument } from '../shared/attention';
import { densityOf, reconcileRead } from '../src/lib/attention';
import { inboxListQuery, inboxReader } from '../src/lib/pageQuestions';
import { onReaderChange, readerChanged } from '../src/lib/readerChanges';

const caller = { sessionId: 'claude:synthetic-reader', parent: 'synthetic-reader', toolUseId: 'toolu_reader', attribution: 'confirmed-transcript' as const };
const card = (context: string) => ({ text: 'Read the synthetic context.', context, document: null });
const document = (): QuestionDocument => ({ schema: 'board.question/1', format: 'open', purpose: 'decision',
  title: 'Four synthetic settings', ask: 'Review the four settings.', accepts: { text: true },
  comesFrom: 'Keep the synthetic service available.', standsNow: 'Review the four related settings.',
  context: [{ type: 'text', md: '[Read the settings](/artifacts/synthetic-reader?v=3#second)' }],
  parts: Array.from({ length: 4 }, (_, i) => ({ id: `p${i + 1}`, ask: `Describe setting ${i + 1}.`, step: i === 1 ? 'second' : `step-${i + 1}` })) });

test('reader links retain the exact page version and step in plain, Markdown and structured links', () => {
  const request = card('See /artifacts/one, then [its step](/artifacts/one?v=2#decision). Also /bibliotheque/one?revision=old&question=q3#b-prose.');
  assert.deepEqual(linkedPageIds(request), ['one']);
  assert.deepEqual(linkedDocumentIds(request), ['one']);
  assert.equal(linkedStep(request, 'one'), 'decision');
  assert.deepEqual(linkedReaders(request), [
    { store: 'page', id: 'one', version: 2, step: 'decision' },
    { store: 'artifact', id: 'one', query: '?revision=old&question=q3', step: 'b-prose' },
  ]);
  assert.deepEqual(linkedReaders({ ...card(''), document: document() }), [{ store: 'page', id: 'synthetic-reader', version: 3, step: 'second' }]);
  assert.deepEqual(linkedReaders(card('/artifacts/one?v=2&amp;read=1#decision'))[0], { store: 'page', id: 'one', version: 2, step: 'decision' });
  assert.deepEqual(linkedReaders(card('/artifacts/one?v=2 then /artifacts/one#decision'))[0], { store: 'page', id: 'one', version: 2, step: 'decision' });
  assert.equal(pageVersion('0'), null); assert.equal(pageVersion('-1'), null); assert.equal(pageVersion('2.5'), null);
  assert.equal(pageVersion('9007199254740992'), null); assert.equal(pageVersion('2'), 2);
});

test('Inbox reading parameters preserve filters and never reinterpret identities', () => {
  const request = { ...card('/artifacts/one?v=2#second'), id: 'input:synthetic' } as InputRequest;
  assert.deepEqual(inboxReader(request, '?tab=answered&v=3', 'explicit'), { store: 'page', id: 'one', version: 3, step: 'explicit' });
  assert.equal(inboxListQuery('?tab=answered&q=setting&v=3&revision=old'), '?tab=answered&q=setting');
  assert.deepEqual(inboxReader(request, '', ''), { store: 'page', id: 'one', version: 2, step: 'second' });
  const doc = { ...request, context: '/bibliotheque/one?revision=old&question=original#b-prose' };
  assert.deepEqual(inboxReader(doc, '?tab=answered&revision=new&question=selected', ''), { store: 'artifact', id: 'one', query: '?revision=new&question=selected', step: 'b-prose' });
  assert.equal(inboxReader({ ...request, context: null }, '', ''), null);
  assert.equal(inboxReader({ ...request, context: '/artifacts/one' }, '', '')?.step, 'q-input:synthetic');
});

test('an explicit anchor wins; a multi-part card otherwise lands at its first declared step', () => {
  const request = { ...card(''), document: document() };
  const reference = linkedReaders(request)[0];
  assert.equal(readerStep(request, reference), 'second');
  request.document.context = [{ type: 'text', md: '/artifacts/synthetic-reader' }];
  assert.equal(readerStep(request, linkedReaders(request)[0]), 'step-1');
  request.context = '/artifacts/other';
  assert.equal(readerStep(request, linkedReaders(request).find(ref => ref.id === 'synthetic-reader')!), null, 'a part is never guessed onto another page');
});

test('page-backed questions open fully; short page-less questions retain their compact interaction', () => {
  const db = new BoardStore(':memory:'), attention = new AttentionStore(db.db);
  try {
    const small = attention.ask(caller, { requestId: randomUUID(), question: 'Keep this setting?' });
    const backed = attention.ask(caller, { requestId: randomUUID(), question: 'Keep this setting?', context: '/artifacts/synthetic-reader?v=3#second' });
    assert.equal(densityOf(small), 'inline'); assert.equal(densityOf(backed), 'full');
    assert.equal(inboxReader(backed, '', '')?.store, 'page');
    assert.equal(attention.list().length, 2, 'resolving and opening content creates no question');
  } finally { db.close(); }
});

test('both routes restore four drafts and competing sends accept one answer and one receipt', async () => {
  const home = mkdtempSync(join(tmpdir(), 'inbox-reader-')), path = join(home, 'board.sqlite');
  let db = new BoardStore(path), attention = new AttentionStore(db.db);
  let answers: QuestionAnswers | undefined;
  try {
    const request = attention.ask(caller, { requestId: randomUUID(), document: document() });
    const parts = document().parts!.map((part, i) => ({ id: part.id, text: `Synthetic answer ${i + 1}.` }));
    for (const part of parts) attention.saveDraft(request.id, { revision: request.revision, contentHash: request.contentHash, part });
    db.close(); db = new BoardStore(path);
    attention = new AttentionStore(db.db, { savedInTransaction: request => answers!.enqueueInTransaction(request), committed: () => {}, collectedInTransaction: () => {} });
    const sent: string[] = [];
    answers = new QuestionAnswers(db.db, attention, { managed: () => false, send: async (_target, text) => {
      sent.push(text); return { state: 'uncertain', transport: 'native-chat', receiptId: 'synthetic-receipt', code: null };
    } });
    assert.deepEqual(Object.keys(attention.draft(request.id).parts), ['p1', 'p2', 'p3', 'p4']);
    const input = { requestId: randomUUID(), revision: request.revision, contentHash: request.contentHash, route: 'tool-response' as const, parts };
    const [first, second] = await Promise.allSettled([
      Promise.resolve().then(() => attention.answer(request.id, input)),
      Promise.resolve().then(() => attention.answer(request.id, { ...input, requestId: randomUUID() })),
    ]);
    assert.equal(first.status, 'fulfilled'); assert.equal(second.status, 'rejected');
    await answers.deliver(request.id); await answers.deliver(request.id);
    const saved = answers.decorate(attention.get(request.id));
    assert.equal(saved.answer?.parts?.length, 4); assert.equal(sent.length, 1);
    assert.equal(attention.mailbox(caller).unread.length, 1);
    assert.equal(saved.answer?.delivery?.state, 'uncertain', 'both routes show the same uncertain delivery');
    assert.equal(reconcileRead({ request: saved, at: 1 }, { request, at: 2 }).request.answer?.requestId, input.requestId, 'a late Inbox read cannot restore the open state');
    assert.throws(() => attention.answer(request.id, { ...input, revision: request.revision + 1 }), /STALE|CONFLICT|ANSWERED/);
  } finally { await answers?.shutdown(); db.close(); rmSync(home, { recursive: true, force: true }); }
});

test('tab invalidations carry ids only and preserve the page/document boundary', () => {
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const previousStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const target = new EventTarget(), writes: { key: string; value: string }[] = [], reads: string[] = [];
  Object.defineProperty(globalThis, 'window', { configurable: true, value: target });
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { setItem(key: string, value: string) { writes.push({ key, value }); } } });
  const stop = onReaderChange('page-notes', 'same', id => reads.push(id));
  try {
    readerChanged('page-notes', 'same');
    const send = (value: string) => target.dispatchEvent(Object.assign(new Event('storage'), { key: writes[0].key, newValue: value }));
    send(JSON.stringify({ kind: 'artifact-notes', id: 'same' }));
    send(JSON.stringify({ kind: 'page-notes', id: 'other' })); send('{bad');
    assert.deepEqual(reads, []);
    send(writes[0].value); assert.deepEqual(reads, ['same']);
    assert.deepEqual(Object.keys(JSON.parse(writes[0].value)).sort(), ['id', 'kind', 'nonce']);
    stop(); send(writes[0].value); assert.deepEqual(reads, ['same']);
  } finally {
    stop(); if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow); else Reflect.deleteProperty(globalThis, 'window');
    if (previousStorage) Object.defineProperty(globalThis, 'localStorage', previousStorage); else Reflect.deleteProperty(globalThis, 'localStorage');
  }
});
