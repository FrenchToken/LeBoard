import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BoardStore } from '../server/store';
import { AttentionStore, type Caller } from '../server/attention';
import { PersonalAgentRuntime } from '../server/personal-agent-runtime';
import { PersonalAgentAnswers } from '../server/personal-agent-answers';
import { bindExistingRoleConversation } from '../server/personal-agent-binding';
import { inputHistory } from '../server/input-history';
import { ownsCard } from '../server/card-owner';
import type { QuestionDocument } from '../shared/attention';
import { cardOwnerFixture } from './card-owner-fixture';

process.env.MASTER_BOARD_NO_JOBS = '1';

/** #464: the real case had two parts (who keeps the wiki, where it lives). Synthetic words only. */
const wikiCard = (): QuestionDocument => ({ schema: 'board.question/1', format: 'choose', purpose: 'decision', title: 'Synthetic wiki: keeper and store',
  ask: 'Who keeps the synthetic wiki, and where does it live?', comesFrom: 'A synthetic wiki plan.', standsNow: 'Two choices are open.', accepts: { text: true },
  parts: [
    { id: 'keeper', ask: 'Who keeps it?', options: [{ id: 'sub', label: 'A synthetic sub-agent' }, { id: 'self', label: 'The role itself' }] },
    { id: 'store', ask: 'Where does it live?', options: [{ id: 'files', label: 'Synthetic markdown files' }, { id: 'db', label: 'A synthetic database' }] },
  ] });
const move = (db: import('node:sqlite').DatabaseSync, from: string, to: string) => bindExistingRoleConversation(db,
  { requestId: randomUUID(), role: 'tutor', expectedNativeId: from, nativeId: to, source: 'provider-continuation', anyMode: true });

test('a Tutor card follows the role: the new session reads and settles it, the old and ordinary sessions cannot', async () => {
  const f = cardOwnerFixture(), A = f.service.personalAgents.snapshot('tutor').nativeId, B = randomUUID(), C = randomUUID();
  try {
    const card = f.service.attention.ask(f.caller(A), { requestId: randomUUID(), document: wikiCard() });
    move(f.service.personalAgents.db, A, B);
    assert.equal(f.service.personalAgents.holderOf(B), 'tutor');
    assert.equal(f.service.personalAgents.holderOf(A), null);

    // The owner answers from the page.
    const answered = await f.api.request(`http://127.0.0.1:47899/api/requests/${encodeURIComponent(card.id)}/answer`, { method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:47899', 'X-Master-Board-Action': 'local' },
      body: JSON.stringify({ requestId: randomUUID(), revision: card.revision, contentHash: card.contentHash, route: 'tool-response',
        parts: [{ id: 'keeper', choice: 'sub' }, { id: 'store', choice: 'files' }] }) });
    assert.equal(answered.status, 200);
    const saved = f.service.attention.get(card.id).answer!;
    assert.equal(saved.text, '');

    // The old session and an ordinary session are not the role: no answer for them, QUESTION_OWNER on settle.
    assert.deepEqual((await f.request('mailbox', A, {})).body.unread, []);
    assert.deepEqual((await f.request('mailbox', C, {})).body.unread, []);
    assert.equal(f.service.attention.get(card.id).answer!.collected, null);

    // B's mailbox lists the answer with both parts.
    const mail = await f.request('mailbox', B, {});
    assert.equal(mail.status, 200);
    const [entry] = mail.body.unread;
    assert.equal(entry.questionId, card.id);
    assert.deepEqual(entry.parts.map((part: { id: string }) => part.id), ['keeper', 'store']);
    assert.match(entry.answer, /A synthetic sub-agent/);assert.match(entry.answer, /Synthetic markdown files/);
    const after = f.service.attention.get(card.id);
    assert.equal(after.answer!.collected?.evidence, 'mailbox');
    assert.deepEqual(after.roleMoves?.map(m => [m.role, m.from, m.to]), [['tutor', `claude:${A}`, `claude:${B}`]]);

    const settle = { questionId: card.id, receiptId: entry.receiptId, state: 'applied', note: 'Synthetic wiki set up.' };
    const refusedOld = await f.request('mailbox', A, { settle });
    assert.equal(refusedOld.body.code, 'QUESTION_OWNER');
    const refusedOrdinary = await f.request('mailbox', C, { settle });
    assert.equal(refusedOrdinary.body.code, 'QUESTION_OWNER');
    const settled = await f.request('mailbox', B, { settle });
    assert.equal(settled.status, 200);assert.equal(settled.body.outcome.state, 'applied');
    assert.equal(f.service.attention.get(card.id).roleMoves?.length, 1, 'the move is logged once');

    // History shows the rendered parts and the move.
    const row = inputHistory(f.service.attention.list()).rows.find(r => r.id === card.id)!;
    assert.match(row.answerText ?? '', /A synthetic sub-agent/);assert.match(row.answerText ?? '', /Synthetic markdown files/);
    assert.equal(row.roleMoves?.[0].to, `claude:${B}`);

    // The role delivery belongs to the role, so the new session's mailbox read closed it.
    const decorated = f.service.personalAgentAnswers.decorate(f.service.attention.get(card.id));
    assert.equal(decorated.answer?.roleDelivery?.role, 'tutor');assert.equal(decorated.answer?.roleDelivery?.state, 'completed');
  } finally { await f.close(); }
});

test('the current Tutor settles any card of any earlier Tutor session, and the card is logged on each move', async () => {
  const f = cardOwnerFixture(), A = f.service.personalAgents.snapshot('tutor').nativeId, B = randomUUID(), D = randomUUID();
  try {
    const card = f.service.attention.ask(f.caller(A), { requestId: randomUUID(), question: 'Synthetic older Tutor question?' });
    f.service.attention.answer(card.id, { requestId: randomUUID(), revision: 1, contentHash: card.contentHash, route: 'tool-response', text: 'Synthetic answer.' });
    move(f.service.personalAgents.db, A, B);
    const first = await f.request('mailbox', B, {});
    assert.equal(first.body.unread[0].questionId, card.id);
    move(f.service.personalAgents.db, B, D);
    // D never saw the card unread: it is in D's unsettled list, and D settles it.
    const second = await f.request('mailbox', D, {});
    assert.deepEqual(second.body.unread, []);assert.equal(second.body.unsettled[0].questionId, card.id);
    assert.equal((await f.request('mailbox', B, { settle: { questionId: card.id, receiptId: first.body.unread[0].receiptId, state: 'applied' } })).body.code, 'QUESTION_OWNER');
    const settled = await f.request('mailbox', D, { settle: { questionId: card.id, receiptId: first.body.unread[0].receiptId, state: 'not-needed', note: 'Synthetic: done before.' } });
    assert.equal(settled.status, 200);
    assert.deepEqual(f.service.attention.get(card.id).roleMoves?.map(m => [m.from, m.to]), [[`claude:${A}`, `claude:${B}`], [`claude:${B}`, `claude:${D}`]]);
  } finally { await f.close(); }
});

test('board_await_answer: the new Tutor session collects an old card; the old session token is refused after the move', async () => {
  const f = cardOwnerFixture(), A = f.service.personalAgents.snapshot('tutor').nativeId, B = randomUUID();
  try {
    const asked = await f.request('ask', A, { requestId: randomUUID(), question: 'Synthetic awaited question?' });
    assert.equal(asked.status, 200, JSON.stringify(asked.body));
    const id = asked.body.id, token = asked.body.token;
    assert.ok(token, 'the ask returns its question token');
    const card = f.service.attention.get(id);
    f.service.attention.answer(id, { requestId: randomUUID(), revision: 1, contentHash: card.contentHash, route: 'tool-response', text: 'Synthetic awaited answer.' });
    move(f.service.personalAgents.db, A, B);
    // Before the move the token works for A; after it, the same token is refused.
    const old = await f.request('poll', A, { questionId: id, token });
    assert.equal(old.body.code, 'QUESTION_OWNER');
    assert.equal((await f.request('poll', randomUUID(), { questionId: id })).body.code, 'QUESTION_OWNER');
    const polled = await f.request('poll', B, { questionId: id });
    assert.equal(polled.status, 200, JSON.stringify(polled.body));
    assert.equal(polled.body.id, id);assert.equal(polled.body.answer.text, 'Synthetic awaited answer.');
  } finally { await f.close(); }
});

test('an ordinary session keeps its own cards; a sub-agent of the role session gets no role cards', async () => {
  const f = cardOwnerFixture(), A = f.service.personalAgents.snapshot('tutor').nativeId, C = randomUUID();
  try {
    const ordinary = f.service.attention.ask(f.caller(C), { requestId: randomUUID(), question: 'Synthetic ordinary question?' });
    const role = f.service.attention.ask(f.caller(A), { requestId: randomUUID(), question: 'Synthetic role question?' });
    const c = await f.service.cardOwners.qualify(f.caller(C));
    assert.equal(ownsCard(c, ordinary.asker.sessionId, ordinary.id), true);
    assert.equal(ownsCard(c, role.asker.sessionId, role.id), false);
    const child: Caller = { sessionId: `claude:${A}:agent:synthetic`, parent: A, toolUseId: 'toolu_child', attribution: 'confirmed-transcript' };
    const qualified = await f.service.cardOwners.qualify(child);
    assert.equal(qualified.role, undefined);assert.equal(ownsCard(qualified, role.asker.sessionId, role.id), false);
  } finally { await f.close(); }
});

test('the role delivery of an old Tutor card runs on the Tutor current session', async () => {
  const root = mkdtempSync(join(tmpdir(), 'role-cards-')), db = new BoardStore(join(root, 'board.sqlite')), sessions: string[] = [];
  const agents = new PersonalAgentRuntime(db.db, [{ role: 'coach', directory: root }, { role: 'tutor', directory: root }],
    async input => { sessions.push(input.nativeId); return { nativeId: input.nativeId, text: 'Synthetic wake' }; }, { enabled: true, autoPump: false, oneThread: true });
  const delivery = new PersonalAgentAnswers(db.db, agents);
  const attention = new AttentionStore(db.db, { savedInTransaction: r => delivery.enqueueInTransaction(r), committed: r => delivery.notify(r), collectedInTransaction: r => delivery.collectedInTransaction(r) });
  try {
    const A = agents.snapshot('tutor').nativeId, B = randomUUID();
    const card = attention.ask({ sessionId: `claude:${A}`, parent: A, toolUseId: 'toolu_a', attribution: 'confirmed-transcript' }, { requestId: randomUUID(), document: wikiCard() });
    move(db.db, A, B);
    attention.answer(card.id, { requestId: randomUUID(), revision: 1, contentHash: card.contentHash, route: 'tool-response', parts: [{ id: 'keeper', choice: 'sub' }, { id: 'store', choice: 'files' }] });
    assert.equal(delivery.decorate(attention.get(card.id)).answer?.roleDelivery?.state, 'queued');
    await agents.pump('tutor');
    for (let i = 0; i < 200 && agents.snapshot('tutor').lastRun?.status !== 'completed'; i++) await new Promise(r => setTimeout(r, 5));
    assert.deepEqual(sessions, [B]);
    const run = agents.snapshot('tutor').lastRun!;
    assert.equal(run.nativeId, B);assert.equal(run.status, 'completed');
    assert.equal(delivery.decorate(attention.get(card.id)).answer?.roleDelivery?.runId, run.id);
  } finally { await agents.shutdown();db.close();rmSync(root, { recursive: true, force: true }); }
});

test('while Desktop holds the Tutor chat, the answers hook tells its current session once about its role answers, including an earlier session card', async () => {
  const f = cardOwnerFixture(), A = f.service.personalAgents.snapshot('tutor').nativeId, B = randomUUID();
  try {
    const card = f.service.attention.ask(f.caller(A), { requestId: randomUUID(), document: wikiCard() });
    move(f.service.personalAgents.db, A, B);
    f.service.attention.answer(card.id, { requestId: randomUUID(), revision: 1, contentHash: card.contentHash, route: 'tool-response', parts: [{ id: 'keeper', choice: 'sub' }, { id: 'store', choice: 'files' }] });
    // Without a Desktop hold the role's own wake delivers it: no second notice.
    assert.equal(await f.service.roleAnswersNotice(f.caller(B)), null);
    // The real case: Claude Desktop holds the Tutor's chat, so its wake waits.
    f.service.personalAgents.heldInClaudeDesktop = role => role === 'tutor';
    const first = await f.service.roleAnswersNotice(f.caller(B));
    assert.deepEqual(first?.questionIds, [card.id]);assert.match(first!.text, /earlier session of this role/);assert.match(first!.text, /board_mailbox/);
    assert.equal(await f.service.roleAnswersNotice(f.caller(B)), null, 'once per answer');
    assert.equal(await f.service.roleAnswersNotice(f.caller(A)), null, 'the old session holds no role');
  } finally { await f.close(); }
});
