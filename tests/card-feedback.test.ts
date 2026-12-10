import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AttentionStore, type Caller } from '../server/attention';
import { BoardStore } from '../server/store';
import { BoardService } from '../server/service';
import { createApi } from '../server/app';
import { sideBySide } from '../src/components/OptionsCompare';
import type { InputRequest, QuestionDocument } from '../shared/attention';

const parent = '1ad6dc0b-2ab0-45d8-91b5-649bda9c3936', other = '2bd6dc0b-2ab0-45d8-91b5-649bda9c3937';
const asker: Caller = { sessionId: `claude:${parent}`, parent, toolUseId: 'toolu_1', attribution: 'confirmed-transcript' };
const stranger: Caller = { sessionId: `claude:${other}`, parent: other, toolUseId: 'toolu_2', attribution: 'confirmed-transcript' };

test('#605 card form-feedback was replaced by output votes: mailbox carries no feedback or feedbackInstruction', () => {
  const db = new BoardStore(':memory:'), store = new AttentionStore(db.db);
  try {
    const q = store.ask(asker, { requestId: randomUUID(), question: 'Keep the synthetic filter?' });
    const sent = store.addFeedback(q.id, { requestId: randomUUID(), revision: q.revision, text: 'Historical note.' });
    assert.equal(sent.feedback?.length, 1);
    const mail = store.mailbox(asker) as Record<string, unknown>;
    assert.equal(mail.feedback, undefined, 'mailbox no longer carries card form feedback');
    assert.equal(mail.feedbackInstruction, undefined, 'mailbox no longer carries feedbackInstruction');
    assert.equal((store.mailbox(stranger) as Record<string, unknown>).feedback, undefined);
  } finally { db.close(); }
});

test('#605 the old card feedback route is removed (404) while stored historical feedback remains observer-safe', async () => {
  const home = mkdtempSync(join(tmpdir(), 'card-feedback-')), db = new BoardStore(':memory:');
  const service = new BoardService({ home, dataDir: home, port: 47831, config: { sessionRoots: [] }, demo: false }, db);
  const app = createApi(service);
  try {
    const q = service.attention.ask(asker, { requestId: randomUUID(), question: 'Keep the synthetic filter?' });
    const path = `/api/requests/${encodeURIComponent(q.id)}/feedback`;
    const body = JSON.stringify({ requestId: randomUUID(), revision: 1, text: 'This card is unclear.' });
    const headers = { 'content-type': 'application/json', Origin: 'http://127.0.0.1:47831', 'x-master-board-action': 'local' };
    assert.equal((await app.request(path, { method: 'POST', headers, body })).status, 404);

    // Historical feedback records still mask words for an observer.
    service.attention.addFeedback(q.id, { requestId: randomUUID(), revision: 1, text: 'Historical note.' });
    const one = `/api/requests/${encodeURIComponent(q.id)}`;
    const obs = await (await app.request(`${one}?observer=1`)).json() as InputRequest;
    assert.equal(obs.feedback?.length, 1);
    assert.equal(obs.feedback![0].text, '');
  } finally { db.close(); rmSync(home, { recursive: true, force: true }); }
});

const card = (document: Partial<QuestionDocument> | null, extra: Partial<InputRequest> = {}) => ({ kind: 'question', text: 'A?', context: null,
  document: document && { schema: 'board.question/1', format: 'choose', purpose: 'decision', title: 'A', ask: 'A?', accepts: { text: true }, ...document }, ...extra }) as InputRequest;

test('#463 options read side by side when they carry a consequence or a cost, two to four of them', () => {
  const doc = (options: QuestionDocument['options'], extra: Partial<QuestionDocument> = {}) => card({ options, subject: 'system', ...extra }).document;
  const two = [{ id: 'a', label: 'A', consequence: 'Faster.' }, { id: 'b', label: 'B', cost: '2 days' }];
  assert.equal(sideBySide(doc(two), two), true);
  const bare = [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }];
  assert.equal(sideBySide(doc(bare), bare), false, 'labels alone stay compact buttons');
  const five = ['a', 'b', 'c', 'd', 'e'].map(id => ({ id, label: id, consequence: 'x' }));
  assert.equal(sideBySide(doc(five), five), false, 'five options keep the list');
  assert.equal(sideBySide(doc(two, { purpose: 'practice' }), two), false);
  assert.equal(sideBySide(doc(two, { decision: {} as never }), two), false, 'a decision comparison keeps its own table');
  // #492: the table is for a real comparison only.
   
  assert.equal(sideBySide(doc(two, { subject: 'ui' }), two), false, 'a screen decision shows plain buttons');
  assert.equal(sideBySide(doc(two, { subject: 'other' }), two), false, 'another subject keeps plain buttons');
  assert.equal(sideBySide(doc(two, { subject: undefined }), two), false, 'no subject keeps plain buttons');
  assert.equal(sideBySide(doc(two, { kind: 'fact' }), two), false, 'a fact question is never the table');
});

test('#463 Today stays sealed: with `sealed` (AnswerForm hideRecommendations) a low-learning decision shows no agent row and no reason', async () => {
  const { createElement } = await import('react');
  const { renderToString } = await import('react-dom/server');
  const { DecisionComparison } = await import('../src/components/DecisionCard');
  const { decisionFixture } = await import('../scripts/e2e/inbox-card-fixture');
  const { I18nProvider } = await import('../src/i18n');
  const request = { id: 'synthetic-today', revision: 1, kind: 'question', text: 'A?', context: null, document: { ...decisionFixture, learning: 'low' } } as unknown as InputRequest;
  const render = (sealed: boolean) => renderToString(createElement(I18nProvider, null, createElement(DecisionComparison, { request, options: decisionFixture.options!, chosen: null, disabled: false, onPick: () => {}, sealed })));
  const reason = decisionFixture.decision!.agentView.reason;
  const inbox = render(false);
  assert.ok(!inbox.includes(reason) && inbox.includes('Show the recommendation'), 'the Inbox hides the view at load, even on a low-learning card (Owner, 20/11)');
  const today = render(true);
  assert.ok(!today.includes(reason) && !today.includes('decision-agent') && !today.includes('Reveal'), 'Today shows neither the view nor a Reveal');
});

test('#492 a fact question shows no Blocks line unless it says so', async () => {
  const { shownStakes } = await import('../shared/question-stakes');
  const base = { schema: 'board.question/1', format: 'choose', purpose: 'decision', title: 'T', ask: 'Where is it?', accepts: { text: true } };
  const labels = [{ id: 'a', label: 'In the repo' }, { id: 'b', label: 'On the disk' }];
  const fact = (options: unknown[], extra: object = {}) => ({ document: { ...base, kind: 'fact', options, ...extra } }) as never;
  assert.equal(shownStakes(fact(labels)), null, 'no Blocks line by default');
  assert.equal(shownStakes(fact(labels, { blocks: true })), 'blocker', 'unless the agent says it blocks');
  assert.equal(shownStakes({ document: { ...base, options: labels } } as never), 'blocker', 'a choice still blocks');
});
