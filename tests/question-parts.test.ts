import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { BoardStore } from '../server/store';
import { AttentionStore, QuestionSchema } from '../server/attention';
import { QuestionAnswers } from '../server/question-answers';
import { ticketDocument, ticketFields } from '../scripts/ticket-question.mjs';
import type { InputRequest, PartInput, QuestionDocument } from '../shared/attention';
import { createApi } from '../server/app';
import { BoardService } from '../server/service';
import { restoreAttempt, densityOf } from '../src/lib/attention';
import { isSmallCard } from '../src/lib/cardGroups';
import { bandCard } from '../server/band';

const caller = { sessionId: 'claude:synthetic-parts', parent: 'synthetic', toolUseId: 'toolu_parts', attribution: 'confirmed-transcript' as const };
const document = (): QuestionDocument => ({ schema: 'board.question/1', format: 'choose', purpose: 'decision',
  title: 'Six synthetic settings', ask: 'Set these six related limits.', comesFrom: 'Keep the synthetic upload service available.', standsNow: 'Review its six settings.',
  accepts: { text: true }, parts: Array.from({ length: 6 }, (_, i) => ({ id: `q${i + 1}`, ask: `Keep synthetic limit ${i + 1}?`,
    options: [{ id: 'keep', label: 'Keep it', recommended: { reason: 'It covers delayed reports.' } }, { id: 'remove', label: 'Remove it' }] })) });
const input = (q: InputRequest, parts: PartInput[]) => ({ requestId: randomUUID(), revision: q.revision, contentHash: q.contentHash, route: 'tool-response' as const, parts });
const all = (): PartInput[] => Array.from({ length: 6 }, (_, i) => ({ id: `q${i + 1}`, choice: 'keep', text: `Synthetic note ${i + 1}` }));

test('six parts validate; errors name the part; ordinary cards keep their shape', () => {
  const doc = document(); assert.deepEqual(QuestionSchema.parse(doc), doc);
  const invalid = (edit: (d: QuestionDocument) => void, pattern: RegExp) => { const d = document(); edit(d); assert.throws(() => QuestionSchema.parse(d), (error: any) => pattern.test(error.issues.map((i: any) => i.message).join(' ')));  };
  invalid(d => { d.parts![2].options![1].id = 'keep'; }, /Part "q3".*unique/);
  invalid(d => { d.parts![2].options![0].label = ''; }, /Part "q3"/);
  invalid(d => { d.parts![1].id = 'q1'; }, /Part "q1".*Duplicate/);
  invalid(d => { d.parts![2].step = 'step3'; }, /Part "q3".*linked/);
  invalid(d => { d.parts![2].ask = 'word '.repeat(250); }, /Part "q3"/);
  invalid(d => { d.purpose = 'practice'; }, /Part "q1".*recommendations/);
  invalid(d => { d.options = d.parts![0].options; }, /per-part/);
  invalid(d => { d.accepts.code = true; }, /per-part/);
  assert.throws(() => QuestionSchema.parse({ ...doc, parts: doc.parts!.slice(0, 1) }));
  assert.throws(() => QuestionSchema.parse({ ...doc, parts: [...doc.parts!, ...doc.parts!, ...doc.parts!] }));
  const { parts: _parts, ...old } = doc;
  const ordinary = { ...old, options: doc.parts![0].options };
  assert.deepEqual(QuestionSchema.parse(ordinary), ordinary);
  assert.equal('parts' in QuestionSchema.parse(ordinary), false);
  const db = new BoardStore(':memory:'), store = new AttentionStore(db.db);
  try { const q = store.ask(caller, { requestId: randomUUID(), document: ordinary });
    assert.equal('parts' in store.answer(q.id, { ...input(q, all()), parts: undefined, choice: 'keep' }).answer!, false);
  } finally { db.close(); }
});

test('per-part drafts survive reopening SQLite, merge independent edits and never enter agent results', () => {
  const dir = mkdtempSync(join(tmpdir(), 'parts-drafts-')); let db = new BoardStore(join(dir, 'test.sqlite'));
  try {
    let store = new AttentionStore(db.db);
    const q = store.ask(caller, { requestId: randomUUID(), document: document() });
    for (const part of all().slice(0, 4)) store.saveDraft(q.id, { revision: q.revision, contentHash: q.contentHash, part });
    assert.equal(store.get(q.id).answer, null);
    assert.doesNotMatch(JSON.stringify(store.touch(q.id, caller)), /Synthetic note/);
    assert.equal(store.mailbox(caller).unread.length, 0);
    db.close(); db = new BoardStore(join(dir, 'test.sqlite')); store = new AttentionStore(db.db);
    assert.equal(Object.keys(store.draft(q.id).parts).length, 4);
    store.saveDraft(q.id, { revision: 1, contentHash: q.contentHash, part: { id: 'q5', skip: true } });
    store.saveDraft(q.id, { revision: 1, contentHash: q.contentHash, part: { id: 'q6', text: 'A text answer.' } });
    assert.equal(Object.keys(store.draft(q.id).parts).length, 6);
    assert.equal(store.draft(q.id).parts.q1.text, 'Synthetic note 1');
    assert.throws(() => store.saveDraft(q.id, { revision: 1, contentHash: q.contentHash, part: { id: 'q9', text: 'No.' } }), /q9/);
  } finally { db.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('revisions preserve unchanged answers and clear changed or removed parts atomically', () => {
  const db = new BoardStore(':memory:'), store = new AttentionStore(db.db);
  try {
    const doc = document(), q = store.ask(caller, { requestId: randomUUID(), document: doc });
    for (const part of all()) store.saveDraft(q.id, { revision: 1, contentHash: q.contentHash, part });
    doc.parts![2].options![0].label = 'Keep for a week'; doc.parts!.pop();
    const revised = store.revise(q.id, caller, 1, doc), draft = store.draft(q.id);
    assert.equal(draft.revision, 2); assert.equal(draft.contentHash, revised.contentHash);
    assert.deepEqual(Object.keys(draft.parts), ['q1', 'q2', 'q4', 'q5']);
    assert.deepEqual(draft.cleared, ['q3', 'q6']);
    assert.throws(() => store.saveDraft(q.id, { revision: 1, contentHash: q.contentHash, part: all()[0] }), /STALE_QUESTION/);
    assert.throws(() => store.answer(q.id, input(q, all())), /STALE_QUESTION/);
    assert.throws(() => store.answer(q.id, input(revised, all().filter(p => ['q1', 'q2', 'q4', 'q5'].includes(p.id)))), /q3/);
  } finally { db.close(); }
});

test('Send validates each part, saves one answer, delivers one message and returns structured choices in one mailbox entry', async () => {
  const db = new BoardStore(':memory:'); let delivery: QuestionAnswers; const sent: string[] = [];
  const store = new AttentionStore(db.db, { savedInTransaction: r => delivery.enqueueInTransaction(r), committed: () => {}, collectedInTransaction: () => {} });
  delivery = new QuestionAnswers(db.db, store, { managed: () => false, send: async (_target, text) => { sent.push(text); return { state: 'queued', transport: 'native-chat', receiptId: 'one', code: null }; } });
  try {
    const q = store.ask(caller, { requestId: randomUUID(), document: document() });
    assert.throws(() => store.answer(q.id, input(q, all().slice(0, 4))), /q5/);
    assert.throws(() => store.answer(q.id, input(q, [...all().slice(0, 5), all()[0]])), /q1.*once/);
    assert.throws(() => store.answer(q.id, input(q, [...all().slice(0, 5), { id: 'missing', text: 'No.' } ])), /missing/);
    assert.throws(() => store.answer(q.id, input(q, [...all().slice(0, 5), { id: 'q6', choice: 'forged' } ])), /q6/);
    assert.throws(() => store.answer(q.id, input(q, [...all().slice(0, 5), { id: 'q6', skip: true, text: 'Contradiction' } ])), /q6/);
    const parts = all(); parts[4] = { id: 'q5', skip: true }; parts[5] = { id: 'q6', text: 'Use a text answer.' };
    const send = input(q, parts), saved = store.answer(q.id, send);
    assert.equal(saved.answer!.parts!.length, 6);
    assert.deepEqual(saved.answer!.parts![0], { id: 'q1', choice: 'keep', label: 'Keep it', text: 'Synthetic note 1', skipped: false });
    assert.equal(saved.answer!.parts![4].skipped, true);
    assert.deepEqual(store.answer(q.id, send), saved);
    await delivery.deliver(q.id); await delivery.deliver(q.id);
    assert.equal(sent.length, 1); assert.match(sent[0], /6\. \[q6\]/); assert.match(sent[0], /option: keep/);
    assert.equal(store.draft(q.id).parts.q1, undefined);
    assert.throws(() => store.saveDraft(q.id, { revision: 1, contentHash: q.contentHash, part: all()[0] }), /REQUEST_CLOSED/);
    const mail = store.mailbox(caller); assert.equal(mail.unread.length, 1); assert.deepEqual(mail.unread[0].parts, saved.answer!.parts);
    assert.equal(store.collect(q.id, caller, send.requestId).answer!.parts!.length, 6);
  } finally { await delivery.shutdown(); db.close(); }
});

test('ticket tools expose parts, revise them with the same checks and preserve ordinary ticket bytes', () => {
  assert.ok(ticketFields.parts);
  const parts = document().parts!;
  parts[0].options![0].preview = { choice: 'q1=keep' };
  const fields = { stakes: 'blocker', mode: 'design', subject: 'synthetic settings', title: 'Six settings', goal: 'Choose six settings.', answerUse: 'Apply six settings.',
    ask: 'Set these six related limits.', comesFrom: 'Keep uploads available.', standsNow: 'Review the synthetic limits.', competence: 'core:agent-loop', parts };
  const doc = QuestionSchema.parse(ticketDocument(fields)); assert.equal(doc.parts!.length, 6);
  const db = new BoardStore(':memory:'), store = new AttentionStore(db.db);
  try { const q = store.ask(caller, { requestId: randomUUID(), document: doc });
    assert.deepEqual(q.document!.parts![0].options![0].preview, { choice: 'q1=keep' });
    const revised = store.revise(q.id, caller, 1, ticketDocument({ ...fields, title: 'Revised six settings' }), true);
    assert.equal(revised.document!.parts!.length, 6);
    assert.deepEqual(revised.document!.parts![0].options![0].preview, { choice: 'q1=keep' });
    assert.throws(() => ticketDocument({ ...fields, parts: [{ id: 'q1', ask: 'One?' }, { id: 'q1', ask: 'Duplicate?' }] }), /part "q1"/);
    assert.throws(() => ticketDocument({ ...fields, stakes: 'participation' }), /part "q1"/);
  } finally { db.close(); }
});

test('draft HTTP routes require local human writes; observers cannot write and agent snapshots carry no draft', async () => {
  const home = mkdtempSync(join(tmpdir(), 'parts-api-')), db = new BoardStore(':memory:');
  const service = new BoardService({ home, dataDir: home, port: 47831, config: { sessionRoots: [] }, demo: false }, db);
  const app = createApi(service);
  try {
    const q = service.attention.ask(caller, { requestId: randomUUID(), document: document() }), path = `/api/requests/${encodeURIComponent(q.id)}/draft`;
    const body = JSON.stringify({ revision: 1, contentHash: q.contentHash, part: all()[0] });
    const headers = { 'content-type': 'application/json', Origin: 'http://127.0.0.1:47831', 'x-master-board-action': 'local' };
    assert.equal((await app.request(path, { method: 'POST', body })).status, 403);
    assert.equal((await app.request(path + '?observer=1', { method: 'POST', headers: { ...headers, cookie: 'mb_observer=1' }, body })).status, 403);
    assert.equal((await app.request(path, { method: 'POST', headers, body })).status, 200);
    const draft = await (await app.request(path)).json(); assert.equal(draft.parts.q1.choice, 'keep');
    const publicCard = await (await app.request(`/api/requests/${encodeURIComponent(q.id)}`)).json(); assert.equal(publicCard.draft, undefined); assert.equal(publicCard.answer, null);
  } finally { service.inputDelivery.stop(); service.workDelivery.stop(); await service.questionAnswers.shutdown(); db.close(); rmSync(home, { recursive: true, force: true }); }
});

test('multi-part send recovery retains every part and cards avoid single-question shortcuts', () => {
  const db = new BoardStore(':memory:'), store = new AttentionStore(db.db);
  try {
    const q = store.ask(caller, { requestId: randomUUID(), document: document() });
    const send = input(q, all()), raw = JSON.stringify({ questionId: q.id, sendId: send.requestId, input: send });
    assert.deepEqual(restoreAttempt(q.id, raw)!.input.parts, all());
    assert.equal(restoreAttempt(q.id, JSON.stringify({ questionId: q.id, sendId: send.requestId, input: { ...send, parts: 'wrong' } })), null);
    assert.equal(isSmallCard(q.document), false); assert.equal(densityOf(q), 'popup');
    assert.equal(bandCard(q, 'http://127.0.0.1').options.length, 0); assert.match(bandCard(q, 'http://127.0.0.1').detail, /6\. Keep synthetic limit 6/);
  } finally { db.close(); }
});
