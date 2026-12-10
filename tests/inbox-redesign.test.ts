import { findAnswerInChat, boardMarker } from '../server/answer-relay';
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { sendInbox } from '../server/inbox-send';
import { createApi } from '../server/app';
import { pageOutline } from '../server/page-outline';
import { pageStepStates, foldedSteps } from '../src/lib/pageSteps';
import type { InputRequest } from '../shared/attention';
import { PageStore } from '../server/page-store';
const owner = (id = randomUUID()) => ({ sessionId: `claude:${id}`, parent: id, toolUseId: 'synthetic_inbox', attribution: 'confirmed-transcript' as const });
function fixture() {
  const home = mkdtempSync(join(tmpdir(), 'inbox-redesign-test-')), db = new BoardStore(':memory:');
  const service = new BoardService({ home, dataDir: home, demo: true, port: 47831, config: { sessionRoots: [] } } as never, db);
  const sent: { to: string; text: string; id: string }[] = [];
  Object.assign((service.questionAnswers as any).deps, { managed: () => false, send: async (to: string, text: string, id: string) => {
    sent.push({ to, text, id }); return { state: 'queued', transport: 'native-chat', receiptId: id, code: null };
  } });
  const owners = [owner(), owner(), owner()];
  const cards = owners.map(caller => service.attention.ask(caller, { requestId: randomUUID(), question: 'Choose a synthetic setting.' }));
  Object.assign((service.noteOutbox as any).deps, { resolve: async (note: any) => ({ target: { store: note.store, id: note.pageId, title: 'Sample page', url: 'http://127.0.0.1:47831/artifacts/sample', latest: '1', creator: owners[0].sessionId },
    route: { to: note.pageId === 'other' ? owners[1].sessionId : owners[0].sessionId, via: 'creator', owner: null } }) });
  const note = (pageId = 'sample', text = 'Synthetic comment') => {
    const created = service.pageNotes.create(pageId, { requestId: randomUUID(), pageVersion: 1, kind: 'comment', text, askAgent: true, anchor: { selector: { exact: 'Synthetic quote' } } }, { kind: 'owner' });
    service.pageNotes.setDelivery(created.id, { to: pageId === 'other' ? owners[1].sessionId : owners[0].sessionId, state: 'blocked', code: 'NATIVE_BUSY' });
    return created;
  };
  const input = (request: InputRequest, text = 'Synthetic answer') => ({ id: request.id, input: { requestId: randomUUID(), revision: request.revision, contentHash: request.contentHash, route: 'tool-response' as const, text } });
  const dispatch = async () => { await Promise.all(service.attention.list().map(request => service.questionAnswers.deliver(request.id))); };
  return { home, db, service, cards, owners, sent, note, input, dispatch, close: async () => { await service.questionAnswers.shutdown(); db.close(); rmSync(home, { recursive: true, force: true }); } };
}
test('three drafts keep distinct answer identities and reach their own askers once', async () => {
  const f = fixture();
  try {
    const batch = { requestId: randomUUID(), answers: f.cards.map(card => f.input(card)) };
    const saved = await sendInbox(f.service, batch); await f.dispatch();
    assert.equal(saved.answers.length, 3); assert.equal(new Set(saved.answers.map(row => row.request!.answer!.requestId)).size, 3);
    assert.deepEqual(new Set(f.sent.map(row => row.to)), new Set(f.owners.map(owner => owner.sessionId)));
    assert.equal(f.sent.length, 3);
    await sendInbox(f.service, batch); await f.dispatch(); assert.equal(f.sent.length, 3);
    await assert.rejects(sendInbox(f.service, { ...batch, answers: [] }), /ANSWER_CONFLICT/);
  } finally { await f.close(); }
});
test('a stale card keeps its draft while the two other answers commit', async () => {
  const f = fixture();
  try {
    const answers = f.cards.map(card => f.input(card)); answers[1].input.revision++;
    const result = await sendInbox(f.service, { requestId: randomUUID(), answers }); await f.dispatch();
    assert.equal(result.answers.filter(row => row.request).length, 2);
    assert.equal(result.answers[1].error, 'STALE_QUESTION'); assert.equal(f.service.attention.get(f.cards[1].id).answer, null); assert.equal(f.sent.length, 2);
  } finally { await f.close(); }
});
test('three saved comments and one answer are claimed atomically and make one delivery with anchors', async () => {
  const f = fixture();
  try {
    const notes = [f.note('sample', 'Comment alpha'), f.note('sample', 'Comment beta'), f.note('sample', 'Comment gamma')];
    const batch = { requestId: randomUUID(), answers: [f.input(f.cards[0])], comments: true };
    await sendInbox(f.service, batch); await f.dispatch();
    assert.equal(f.sent.length, 1); assert.ok(f.sent[0].text.includes('Synthetic answer'));
    for (const note of notes) { assert.ok(f.sent[0].text.includes(note.text)); assert.ok(f.sent[0].text.includes(note.id)); }
    assert.match(f.sent[0].text, /Synthetic quote/); assert.equal((await f.service.noteOutbox.snapshot()).count, 0);
    assert.ok(notes.every(note => f.service.pageNotes.get(note.id).batchId));
    await sendInbox(f.service, batch); assert.equal(f.sent.length, 1);
    f.note(); await sendInbox(f.service, batch); assert.equal((await f.service.noteOutbox.snapshot()).count, 1);
  } finally { await f.close(); }
});
test('two answers to the same asker and its saved notes produce one immutable transport message', async () => {
  const f = fixture();
  try {
    const extra = f.service.attention.ask(f.owners[0], { requestId: randomUUID(), question: 'A second synthetic setting?' }); f.note();
    await sendInbox(f.service, { requestId: randomUUID(), answers: [f.input(f.cards[0], 'First exact answer'), f.input(extra, 'Second exact answer')] });
    await f.dispatch(); assert.equal(f.sent.length, 1); assert.match(f.sent[0].text, /First exact answer/); assert.match(f.sent[0].text, /Second exact answer/);
    const first = f.service.decorateAnswer(f.service.attention.get(f.cards[0].id)).answer!, second = f.service.decorateAnswer(f.service.attention.get(extra.id)).answer!;
    assert.notEqual(first.requestId, second.requestId); assert.equal(first.delivery?.receiptId, second.delivery?.receiptId);
  } finally { await f.close(); }
});
test('notes for agent A and an answer for B never share a message', async () => {
  const f = fixture();
  try {
    f.note('sample', 'Agent A comment');
    Object.assign((f.service.noteOutbox as any).deps, { send: async (to: string, text: string, id: string) => { f.sent.push({ to, text, id }); return { state: 'queued', code: null }; } });
    await sendInbox(f.service, { requestId: randomUUID(), answers: [f.input(f.cards[1], 'Agent B answer')], comments: true }); await f.dispatch();
    assert.equal(f.sent.length, 2);
    assert.match(f.sent.find(row => row.to === f.owners[0].sessionId)!.text, /Agent A comment/);
    assert.doesNotMatch(f.sent.find(row => row.to === f.owners[0].sessionId)!.text, /Agent B answer/);
    assert.doesNotMatch(f.sent.find(row => row.to === f.owners[1].sessionId)!.text, /Agent A comment/);
  } finally { await f.close(); }
});
test('answer and note claims both roll back when a combined message exceeds the transport bound', async () => {
  const f = fixture();
  try {
    const extra = Array.from({ length: 4 }, () => f.service.attention.ask(f.owners[0], { requestId: randomUUID(), question: 'Another synthetic setting?' }));
    const note = f.note();
    await assert.rejects(sendInbox(f.service, { requestId: randomUUID(), answers: extra.map(card => f.input(card, 'a'.repeat(8000))) }), /ANSWER_TOO_LARGE/);
    assert.ok(extra.every(card => !f.service.attention.get(card.id).answer)); assert.equal(f.service.pageNotes.get(note.id).batchId, null);
    assert.equal(f.sent.length, 0);
  } finally { await f.close(); }
});
test('observers and foreign origins cannot send an Inbox batch', async () => {
  const f = fixture();
  try {
    const app = createApi(f.service), data = { requestId: randomUUID(), answers: [f.input(f.cards[0])] };
    for (const headers of ([{ Origin: 'http://127.0.0.1:47831', Cookie: 'mb_observer=1' }, { Origin: 'https://example.invalid' }] as Record<string, string>[])) {
      const response = await app.request('http://127.0.0.1:47831/api/inbox/send', { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
      assert.equal(response.status, 403);
    }
    assert.equal(f.sent.length, 0); assert.equal(f.service.attention.get(f.cards[0].id).answer, null);
  } finally { await f.close(); }
});
const html = (followUp = '') => ['tool-search', 'stop-job', 'subagent', 'compaction-units', 'telemetry', 'parallel'].map(id => `<section id="${id}"><h2>${id}</h2><p>Stable sample prose.</p>${id === 'stop-job' ? followUp : ''}</section>`).join('');
test('outlines are deterministic and a nested follow-up changes only its parent section hash', () => {
  const before = pageOutline(html()), after = pageOutline(html('<details><summary>Follow-up</summary><p>New sample explanation.</p></details>'));
  assert.deepEqual(before, pageOutline(html()));
  assert.deepEqual(after.filter(step => step.hash !== before.find(old => old.id === step.id)?.hash).map(step => step.id), ['stop-job']);
});
test('only open steps stay expanded; an unread follow-up opens and marks its changed block', () => {
  const before = pageOutline(html()), after = pageOutline(html('<p>New sample explanation.</p>'));
  const request = { document: { parts: ['tool-search', 'subagent', 'compaction-units'].map(step => ({ id: step, step })) }, earlierSteps: ['stop-job', 'telemetry', 'parallel'].map(id => ({ id, at: '2026-11-01T12:00:00Z' })) } as InputRequest;
  assert.deepEqual(foldedSteps(pageStepStates(before, before, request, true)), ['stop-job', 'telemetry', 'parallel']);
  const states = pageStepStates(after, before, request, true);
  assert.equal(states.find(step => step.id === 'stop-job')?.state, 'new');
  assert.equal(states.find(step => step.id === 'stop-job')?.changedChild, 2);
  assert.deepEqual(foldedSteps(states), ['telemetry', 'parallel']);
  assert.equal(foldedSteps(pageStepStates(after, before, undefined, false)).length, 0);
  assert.ok(pageStepStates(after, after, undefined, false).every(step => step.state === 'open'));
});
test('page detail preserves outlines by version and the shared read version across reloads', () => {
  const home = mkdtempSync(join(tmpdir(), 'inbox-outlines-'));
  try {
    let pages = new PageStore(home); const source = { provider: 'claude' as const, sessionId: randomUUID(), path: null };
    const publish = (body: string) => pages.publish({ id: 'sample', title: 'Sample', project: 'master-board', purpose: 'explain', origin: 'work', html: body }, source);
    publish(html()); pages.markRead('sample', 1); publish(html('<p>New sample explanation.</p>'));
    pages = new PageStore(home); const detail = pages.get('sample');
    assert.equal(detail.readVersion, 1); assert.equal(detail.read, false); assert.equal(detail.steps?.[1].length, 6);
    assert.notEqual(detail.steps?.[2][1].hash, detail.steps?.[1][1].hash); pages.markRead('sample', 2); assert.equal(pages.get('sample').read, true);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('a single-card retry can correct a stale revision and never claims newer comments on replay', async () => {
  const f = fixture();
  try {
    const app = createApi(f.service), card = f.cards[0], input = f.input(card).input;
    const post = (value: unknown) => app.request(`http://127.0.0.1:47831/api/requests/${encodeURIComponent(card.id)}/answer`, { method: 'POST', headers: { Origin: 'http://127.0.0.1:47831', 'Content-Type': 'application/json', 'X-Master-Board-Action': 'local' }, body: JSON.stringify(value) });
    assert.equal((await post({ ...input, revision: 99 })).status, 409);
    assert.equal((await post(input)).status, 200); await f.dispatch();
    const later = f.note(); assert.equal((await post(input)).status, 200); await f.dispatch();
    assert.equal(f.sent.length, 1); assert.equal(f.service.pageNotes.get(later.id).batchId, null);
  } finally { await f.close(); }
});
test('collecting a bundled answer does not withdraw its saved comments', async () => {
  const f = fixture();
  try {
    const note = f.note(), item = f.input(f.cards[0]);
    await sendInbox(f.service, { requestId: randomUUID(), answers: [item] });
    f.service.attention.collect(item.id, f.owners[0], item.input.requestId);
    await f.dispatch(); assert.equal(f.sent.length, 1); assert.ok(f.sent[0].text.includes(note.text));
    assert.equal((await f.service.noteOutbox.snapshot()).count, 0);
  } finally { await f.close(); }
});
test('retrying a failed group through its second card resends the same message and clears its comment receipt', async () => {
  const f = fixture();
  try {
    const extra = f.service.attention.ask(f.owners[0], { requestId: randomUUID(), question: 'A second sample?' }), note = f.note();
    let fail = true;
    Object.assign((f.service.questionAnswers as any).deps, { send: async (to: string, text: string, id: string) => { f.sent.push({ to, text, id }); return { state: fail ? 'blocked' : 'queued', transport: 'native-chat', receiptId: id, code: fail ? 'NATIVE_BUSY' : null }; } });
    const items = [f.input(f.cards[0]), f.input(extra)];
    await sendInbox(f.service, { requestId: randomUUID(), answers: items }); await f.dispatch();
    assert.equal((await f.service.noteOutbox.snapshot()).count, 1); fail = false;
    f.service.questionAnswers.retry(extra.id, items[1].input.requestId); await f.dispatch();
    assert.equal(f.sent.length, 2); assert.equal(f.sent[0].text, f.sent[1].text); assert.equal(f.sent[0].id, f.sent[1].id);
    assert.equal((await f.service.noteOutbox.snapshot()).count, 0); assert.equal(f.service.pageNotes.get(note.id).delivery?.state, 'queued');
  } finally { await f.close(); }
});
test('a page made private before dispatch blocks its frozen answer-and-comments packet', async () => {
  const f = fixture();
  try {
    f.note(); await sendInbox(f.service, { requestId: randomUUID(), answers: [f.input(f.cards[0])] });
    Object.assign((f.service.noteOutbox as any).deps, { resolve: async () => null }); await f.dispatch();
    assert.equal(f.sent.length, 0); assert.equal(f.service.questionAnswers.read(f.cards[0].id)?.code, 'NOTE_PRIVATE_HIDDEN');
    assert.equal((await f.service.noteOutbox.snapshot()).count, 0);
  } finally { await f.close(); }
});
test('flat heading outlines hash their prose until the next peer heading', () => {
  const before = pageOutline('<h2 id="one">One</h2><p>Stable prose.</p><h2 id="two">Two</h2><p>Other prose.</p>');
  const after = pageOutline('<h2 id="one">One</h2><p>Stable prose.</p><p>Follow-up.</p><h2 id="two">Two</h2><p>Other prose.</p>');
  assert.notEqual(before[0].hash, after[0].hash); assert.equal(before[1].hash, after[1].hash);
});

test('the note outbox Retry action accepts an answer-owned batch and retries its whole message', async () => {
  const f = fixture();
  try {
    f.note(); let fail = true;
    Object.assign((f.service.questionAnswers as any).deps, { send: async (to: string, text: string, id: string) => { f.sent.push({ to, text, id }); return { state: fail ? 'blocked' : 'queued', transport: 'native-chat', receiptId: id, code: fail ? 'NATIVE_BUSY' : null }; } });
    await sendInbox(f.service, { requestId: randomUUID(), answers: [f.input(f.cards[0])] }); await f.dispatch();
    const receipt = (await f.service.noteOutbox.snapshot()).receipts[0]; fail = false;
    const response = await createApi(f.service).request(`http://127.0.0.1:47831/api/note-outbox/${encodeURIComponent(receipt.batchId)}/retry`, { method: 'POST', headers: { Origin: 'http://127.0.0.1:47831', 'X-Master-Board-Action': 'local', 'Content-Type': 'application/json' }, body: JSON.stringify({ destinationId: receipt.id }) });
    assert.equal(response.status, 200); await f.dispatch(); assert.equal(f.sent.length, 2); assert.equal((await f.service.noteOutbox.snapshot()).count, 0);
  } finally { await f.close(); }
});

test('a relay for one answer cannot mark a whole answer-and-comments batch delivered', async () => {
  const f = fixture();
  try {
    f.note(); await sendInbox(f.service, { requestId: randomUUID(), answers: [f.input(f.cards[0])] });
    assert.throws(() => f.service.questionAnswers.markRelayed(f.cards[0].id, { by: f.owners[0].sessionId, at: new Date().toISOString(), quote: 'Synthetic answer', via: 'peer' }, 'synthetic-relay'), /ANSWER_BUNDLE_REQUIRES_RETRY/);
    assert.equal(f.service.questionAnswers.read(f.cards[0].id)?.state, 'pending');
  } finally { await f.close(); }
});


test('partial batch relays keep missing answers and comments retryable', async () => {
  for (const shape of ['peer', 'queued', 'board'] as const) {
    const f = fixture();
    try {
      const extra = f.service.attention.ask(f.owners[0], { requestId: randomUUID(), question: 'A second sample setting?' });
      const note = f.note('sample', 'A saved sample comment.');
      const items = [f.input(f.cards[0], 'First exact answer'), f.input(extra, 'Second exact answer')];
      let accept = false;
      Object.assign((f.service.questionAnswers as any).deps, {
        resolveTarget: async (_asker: string, target: string) => target,
        reached: (target: string, input: Parameters<typeof findAnswerInChat>[2]) => findAnswerInChat(f.home, target, input),
        send: async (to: string, text: string, id: string) => {
          f.sent.push({ to, text, id });
          return { state: accept ? 'delivered' : 'blocked', transport: 'native-chat', receiptId: id, code: accept ? null : 'ANSWER_CHAT_UNREADABLE' };
        },
      });
      await sendInbox(f.service, { requestId: randomUUID(), answers: items }); await f.dispatch();
      assert.equal(f.service.questionAnswers.read(items[0].id)?.state, 'blocked');
      const first = f.service.attention.get(items[0].id).answer!;
      const partial = `${boardMarker(items[0].id, first.revision)}\nFirst exact answer`;
      const peer = `<cross-session-message>${partial}</cross-session-message>`;
      const row = { timestamp: new Date(Date.parse(first.savedAt) + 1).toISOString(), uuid: randomUUID(),
        ...(shape === 'queued' ? { type: 'attachment', attachment: { type: 'queued_command', prompt: peer } }
          : { type: 'user', ...(shape === 'peer' ? { origin: { kind: 'peer', body: peer } } : {}), message: { role: 'user', content: shape === 'peer' ? peer : partial } }) };
      const dir = join(f.home, '.claude', 'projects', '-synthetic-batch'); mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, `${f.owners[0].parent}.jsonl`), JSON.stringify(row) + '\n');
      f.service.questionAnswers.retry(items[0].id, items[0].input.requestId); await f.dispatch();
      for (const item of items) assert.equal(f.service.questionAnswers.read(item.id)?.state, 'blocked', `${shape}: a partial receipt cannot deliver the batch`);
      assert.equal((await f.service.noteOutbox.snapshot()).count, 1, `${shape}: the missing comment stays in the outbox`);
      assert.equal(f.service.pageNotes.get(note.id).delivery?.state, 'blocked');
      assert.equal(f.sent.length, 2, `${shape}: Retry attempts the complete frozen packet`);
      assert.equal(f.sent[1].text, f.sent[0].text);
      assert.match(f.sent[1].text, /Second exact answer/); assert.ok(f.sent[1].text.includes(note.text));
      accept = true;
      await f.service.noteOutbox.retry(f.service.pageNotes.get(note.id).batchId!); await f.dispatch();
      assert.equal(f.sent.length, 3, `${shape}: the missing content remains retryable`);
      for (const item of items) assert.equal(f.service.questionAnswers.read(item.id)?.state, 'delivered');
      assert.equal((await f.service.noteOutbox.snapshot()).count, 0);
    } finally { await f.close(); }
  }
});
