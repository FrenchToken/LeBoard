import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { AttentionStore } from '../server/attention';
import { BoardStore } from '../server/store';
import type { InputRequest } from '../shared/attention';
import type { PersonalAgentSnapshot } from '../shared/personal-agents';
import { authorRole, destinationOf, roleTakesWakeup } from '../src/lib/questionCard';

const COACH = '0d6f6a52-2a4e-4c5b-9a43-2d4a8f0e1c11';
const coach = (status: PersonalAgentSnapshot['status']) => ({ role: 'coach', nativeId: COACH, status }) as PersonalAgentSnapshot;

function fixture(sessionId: string) {
  const db = new BoardStore(':memory:'), store = new AttentionStore(db.db);
  const caller = { sessionId, parent: 'synthetic', toolUseId: 'toolu_synthetic', attribution: 'confirmed-transcript' as const };
  const q = store.ask(caller, { requestId: randomUUID(), question: 'Keep the synthetic slot?' });
  const input = { requestId: randomUUID(), revision: q.revision, contentHash: q.contentHash, route: 'tool-response' as const, text: 'Yes.' };
  const saved = store.answer(q.id, input);
  const collected = store.collect(q.id, caller, input.requestId);
  return { db, q, saved, collected };
}

test('the Coach is recognised by its exact native identity, never by a name', () => {
  const { db, q, saved } = fixture(`claude:${COACH}`);
  try {
    assert.equal(authorRole(q, [coach('idle')]), 'coach');
    assert.equal(authorRole(q, null), null);
    const other = { ...q, asker: { ...q.asker, sessionId: 'claude:another-chat-called-coach' } };
    assert.equal(authorRole(other, [coach('idle')]), null);
    // The server's delivery receipt names the role even before the main agents are read.
    const delivered: InputRequest = { ...saved, answer: { ...saved.answer!, roleDelivery: { role: 'tutor', eventId: 'e', state: 'queued', runId: null, queuedAt: saved.askedAt } } };
    assert.equal(authorRole(delivered, null), 'tutor');
  } finally { db.close(); }
});

test('before sending, the line promises a wakeup only to a running role on the tool route', () => {
  const { db, q } = fixture(`claude:${COACH}`);
  try {
    assert.equal(destinationOf(q, 'coach', roleTakesWakeup(coach('idle'))), 'wakes');
    assert.equal(destinationOf(q, 'coach', roleTakesWakeup(coach('manual'))), 'waits');
    assert.equal(destinationOf(q, 'coach', roleTakesWakeup(null)), 'waits');
    assert.equal(destinationOf(q, null, false), 'sendsToChat');
    assert.equal(destinationOf({ ...q, origin: 'native' }, 'coach', true), 'checks');
    const relay = { ...q, routes: [{ kind: 'via-parent' as const, target: 'claude:parent', available: true, reason: null }] };
    assert.equal(destinationOf(relay, null, false), 'viaParent');
    assert.equal(destinationOf({ ...q, kind: 'permission' }, null, false), null);
    assert.equal(destinationOf({ ...q, closed: { at: q.askedAt, by: 'user' } }, 'coach', true), null);
  } finally { db.close(); }
});

test('after sending, only a collection receipt says read; a finished wakeup does not', () => {
  const { db, saved, collected } = fixture(`claude:${COACH}`);
  try {
    assert.equal(destinationOf(saved, 'coach', true), 'notRead');
    const at = (state: 'queued' | 'running' | 'completed' | 'uncertain') =>
      ({ ...saved, answer: { ...saved.answer!, roleDelivery: { role: 'coach' as const, eventId: 'e', state, runId: null, queuedAt: saved.askedAt } } });
    assert.equal(destinationOf(at('queued'), 'coach', true), 'queued');
    assert.equal(destinationOf(at('running'), 'coach', true), 'running');
    assert.equal(destinationOf(at('completed'), 'coach', true), 'done');
    assert.equal(destinationOf(at('uncertain'), 'coach', true), 'uncertain');
    assert.equal(destinationOf(collected, 'coach', true), 'read');
    assert.equal(destinationOf({ ...collected, answer: { ...collected.answer!, roleDelivery: at('completed').answer.roleDelivery } }, 'coach', true), 'read');
  } finally { db.close(); }
});


test('chat acceptance never claims that the asking agent read an answer', () => {
  const {db, saved, collected} = fixture(`codex:${COACH}`);
  try {
    const states = {pending:'chatSending',sending:'chatSending',queued:'chatQueued',delivered:'chatDelivered',blocked:'chatBlocked',uncertain:'chatUncertain'} as const;
    for (const [state, expected] of Object.entries(states)) {
      const delivery = {requestId:saved.answer!.requestId,target:saved.asker.sessionId,state:state as keyof typeof states,transport:'codex-queue' as const,receiptId:null,code:null,updatedAt:saved.askedAt};
      assert.equal(destinationOf({...saved,answer:{...saved.answer!,delivery}},null,false),expected);
      assert.equal(destinationOf({...collected,answer:{...collected.answer!,delivery}},null,false),'read');
    }
    const waiting = {requestId:saved.answer!.requestId,target:saved.asker.sessionId,state:'queued' as const,transport:'native-chat' as const,receiptId:null,code:'NATIVE_HELD_IN_CLAUDE',updatedAt:saved.asker.sessionId};
    assert.equal(destinationOf({...saved,answer:{...saved.answer!,delivery:waiting}},null,false),'chatWaits','it says it waits');
    assert.equal(destinationOf({...collected,answer:{...collected.answer!,delivery:waiting}},null,false),'read');
  } finally {db.close();}
});

test('a multi-part card renders six numbered questions, six free-text fields and one Send with recommendations hidden', async () => {
  const { createElement } = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { I18nProvider } = await import('../src/i18n');
  const { WorkspaceProvider } = await import('../src/state/workspace');
  const { AnswerForm } = await import('../src/components/AnswerForm');
  const { QuestionContent } = await import('../src/components/Question');
  const db = new BoardStore(':memory:'), store = new AttentionStore(db.db);
  try {
    const parts = Array.from({ length: 6 }, (_, i) => ({ id: `q${i + 1}`, ask: `Keep synthetic limit ${i + 1}?`, options: [
      { id: 'keep', label: 'Keep it', recommended: { reason: 'A hidden synthetic reason.' } }, { id: 'remove', label: 'Remove it' },
    ] }));
    // #463 (Owner, 20/11): « the hint and recommendation should be hidden first and then I should see it ». Every card hides them
    // at load, whatever its learning level; the high-learning card is checked first and the low-learning card at the end.
    const request = store.ask({ sessionId: 'claude:synthetic-parts-ui', parent: 'synthetic', toolUseId: 'toolu_parts_ui', attribution: 'confirmed-transcript' }, {
      requestId: randomUUID(), document: { schema: 'board.question/1', format: 'choose', purpose: 'decision', learning: 'high', title: 'Six related limits', ask: 'Set these six limits.',
        comesFrom: 'Keep the synthetic service available.', standsNow: 'Review its six settings.', parts, accepts: { text: true } },
    });
    const html = renderToStaticMarkup(createElement(I18nProvider, null, createElement(WorkspaceProvider, null,
      createElement(QuestionContent, { request, asker: null }), createElement(AnswerForm, { request, asker: null, variant: 'full' }))));
    assert.equal((html.match(/data-part="q[1-6]"/g) ?? []).length, 6);
    assert.equal((html.match(/<legend /g) ?? []).length, 6);
    assert.equal((html.match(/<textarea /g) ?? []).length, 6);
    assert.equal((html.match(/qform__send/g) ?? []).length, 1);
    assert.equal((html.match(/Skip this question/g) ?? []).length, 6);
    assert.ok(html.includes('0 of 6 answered')); assert.ok(html.includes('Loading draft'));
    assert.ok(html.indexOf('Keep the synthetic service available.') < html.indexOf('data-part="q1"'));
    assert.ok(html.indexOf('Review its six settings.') < html.indexOf('data-part="q1"'));
    assert.doesNotMatch(html, /A hidden synthetic reason\./);
    store.close(request.id,request.revision,request.contentHash);
    const closed=store.get(request.id);
    const read=renderToStaticMarkup(createElement(I18nProvider,null,createElement(WorkspaceProvider,null,createElement(QuestionContent,{request:closed,asker:null,showOptions:true}))));
    assert.equal((read.match(/class="qpart-read"/g)??[]).length,6,'closed cards keep every question readable');
    assert.doesNotMatch(read,/A hidden synthetic reason\./);
    // #463 (Owner, 20/11): the same six questions on a card with low learning hide the agent's view too, behind one button per part.
    const low = store.ask({ sessionId: 'claude:synthetic-parts-ui', parent: 'synthetic', toolUseId: 'toolu_parts_ui_low', attribution: 'confirmed-transcript' }, {
      requestId: randomUUID(), document: { schema: 'board.question/1', format: 'choose', purpose: 'decision', learning: 'low', title: 'Six related limits, low learning', ask: 'Set these six limits.',
        comesFrom: 'Keep the synthetic service available.', standsNow: 'Review its six settings.', parts, accepts: { text: true } },
    });
    const open = renderToStaticMarkup(createElement(I18nProvider, null, createElement(WorkspaceProvider, null,
      createElement(AnswerForm, { request: low, asker: null, variant: 'full' }))));
    assert.doesNotMatch(open, /A hidden synthetic reason\./, 'a low-learning card hides every recommendation at load');
    assert.equal((open.match(/Show the recommendation/g) ?? []).length, 6, 'one button per part; the click is asserted in scripts/e2e/view-hidden-463.ts');
    assert.equal((html.match(/Show the recommendation/g) ?? []).length, 6, 'a high-learning card has the same six buttons');
  } finally { db.close(); }
});
